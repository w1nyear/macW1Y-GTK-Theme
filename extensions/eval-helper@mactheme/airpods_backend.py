#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Small AACP transport for a connected AirPods device.

Packet formats derived from LinuxPods (Explor3Universe, GPL-3.0-or-later),
src/airpods_packets.h and src/BasicControlCommand.hpp. No pairing or key storage.
"""
import json
import os
import re
import select
import socket
import signal
import struct
import subprocess
import time
import sys
sys.dont_write_bytecode = True
import airpods_spatial as spatial

HANDSHAKE = bytes.fromhex("00000400010002000000000000000000")
FEATURES = bytes.fromhex("040004004d00d700000000000000")
NOTIFICATIONS = bytes.fromhex("040004000f00ffffffffff")
CONTROL = bytes.fromhex("040004000900")


def command(identifier, value):
    return CONTROL + bytes((identifier, value, 0, 0, 0))


def parse_state(packet):
    if not packet.startswith(CONTROL) or len(packet) < 8:
        return {}
    identifier, value = packet[6:8]
    if identifier == 0x0D and 1 <= value <= 4:
        return {"NoiseControlMode": value - 1}
    if identifier == 0x28 and value in (1, 2):
        return {"ConversationalAwareness": value == 1}
    return {}


def emit(state):
    print(json.dumps(state), flush=True)


def main(address):
    if not re.fullmatch(r"(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}", address):
        return 2
    with socket.socket(socket.AF_BLUETOOTH, socket.SOCK_SEQPACKET,
                       socket.BTPROTO_L2CAP) as transport:
        # The larger receive MTU exposes SensorDataWX on supported AirPods.
        try:
            transport.setsockopt(274, 4, struct.pack("BB", 2, 0))
            options = bytearray(transport.getsockopt(6, 1, 12))
            struct.pack_into("<H", options, 2, 2582)
            transport.setsockopt(6, 1, bytes(options))
        except OSError:
            pass
        transport.settimeout(8)
        transport.connect((address, 0x1001))
        transport.sendall(HANDSHAKE)
        transport.settimeout(None)
        transport.setblocking(False)
        emit({"Connected": True, "BluetoothAddress": address,
              "SpatialAvailable": spatial.available(), "SpatialMode": 0})
        incoming = b""
        engine = spatial.SpatialEngine()
        mode, origin, tracking_deadline, sequence = 0, None, None, 64

        def sensor(service, interval):
            nonlocal sequence
            sequence = (sequence + 1) & 127
            transport.sendall(spatial.sensor_request(sequence, service, interval))

        try:
          while True:
            ready, _, _ = select.select([transport, sys.stdin], [], [], 0.25)
            if tracking_deadline and time.monotonic() > tracking_deadline:
                tracking_deadline = None
                mode = 0
                sensor(0x10, 0)
                emit({"SpatialMode": 0, "HeadTrackingAvailable": False})
            if transport in ready:
                # Bluetooth can queue several SensorDataWX frames while the
                # renderer is handling one. Drop stale poses and render only
                # the newest frame; otherwise pw-cli receives old orientations
                # and head tracking visibly lags behind by hundreds of ms.
                packet = transport.recv(4096)
                while True:
                    try:
                        newer = transport.recv(4096)
                    except BlockingIOError:
                        break
                    if not newer:
                        packet = b""
                        break
                    packet = newer
                if not packet:
                    break
                if packet.startswith(bytes.fromhex("01000400")):
                    transport.sendall(FEATURES)
                elif packet.startswith(bytes.fromhex("040004002b00")):
                    transport.sendall(NOTIFICATIONS)
                if mode == 2:
                    # A single Bluetooth frame may contain a history of
                    # quaternions. Render only the newest pose; sending the
                    # whole history to PipeWire makes a fast turn visibly
                    # catch up instead of following the head immediately.
                    quaternions = spatial.motion_quaternions(packet)
                    if quaternions:
                        quaternion = quaternions[-1]
                        if origin is None:
                            origin = quaternion
                            tracking_deadline = None
                            emit({"HeadTrackingAvailable": True})
                        yaw, pitch = spatial.relative_pose(quaternion, origin)
                        engine.update_pose(yaw, pitch)
                state = parse_state(packet)
                if state:
                    emit(state)
            if sys.stdin in ready:
                chunk = os.read(sys.stdin.fileno(), 4096)
                if not chunk:
                    break
                incoming += chunk
                if len(incoming) > 65536:
                    raise ValueError("Command buffer too large")
                while b"\n" in incoming:
                    line, incoming = incoming.split(b"\n", 1)
                    try:
                        request = json.loads(line)
                        method, value = request["method"], request["value"]
                        if method == "SetNoiseControlMode" and type(value) is int and 0 <= value <= 3:
                            transport.sendall(command(0x0D, value + 1))
                            transport.sendall(NOTIFICATIONS)
                            emit({"RequestedNoiseControlMode": value})
                        elif method == "SetSpatialMode" and type(value) is int and value in (0, 1, 2):
                            if mode == 2:
                                sensor(0x10, 0)
                            origin, tracking_deadline = None, None
                            try:
                                if value:
                                    engine.start(address)
                                    if value == 1:
                                        engine.update_pose(0, 0, force=True)
                                else:
                                    engine.close()
                                mode = value
                                if mode == 2:
                                    # 0x10 is AirPods devmotion6, the actual
                                    # IMU stream used for head tracking.
                                    # 0x0e is only the activity classifier;
                                    # starting/stopping it here can cancel or
                                    # disturb the motion stream on some firmware.
                                    sensor(0x10, 10000)
                                    tracking_deadline = time.monotonic() + 5
                                emit({"SpatialMode": mode, "SpatialError": False})
                            except (OSError, RuntimeError, subprocess.SubprocessError, ValueError):
                                engine.close()
                                mode = 0
                                emit({"SpatialMode": 0, "SpatialError": True})
                        elif method == "SetConversationalAwareness" and type(value) is bool:
                            transport.sendall(command(0x28, 1 if value else 2))
                            transport.sendall(NOTIFICATIONS)
                            emit({"RequestedConversationalAwareness": value})
                    except (ValueError, KeyError, TypeError):
                        continue
        finally:
            if mode == 2:
                try:
                    sensor(0x10, 0)
                except OSError:
                    pass
            engine.close()
    return 0


if __name__ == "__main__":
    def terminate(_signum, _frame):
        raise SystemExit(0)
    signal.signal(signal.SIGTERM, terminate)
    try:
        sys.exit(main(sys.argv[1]))
    except (OSError, IndexError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
