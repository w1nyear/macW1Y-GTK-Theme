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
        mode, origin, basis, tracking_deadline, sequence = 0, None, None, None, 64
        recenter_anchor, recenter_hold_start, recenter_anim = None, None, None
        latest_sample = None

        def sensor(service, interval):
            nonlocal sequence
            sequence = (sequence + 1) & 127
            transport.sendall(spatial.sensor_request(sequence, service, interval))

        try:
          while True:
            timeout = 0.016 if recenter_anim is not None else 0.25
            ready, _, _ = select.select([transport, sys.stdin], [], [], timeout)
            now = time.monotonic()
            if recenter_anim is not None and mode == 2 and latest_sample is not None:
                start_t, dur, start_q, target_q, target_g = recenter_anim
                t = (now - start_t) / dur
                if t >= 1.0:
                    origin = target_q
                    basis = spatial.pose_basis(origin, target_g)
                    recenter_anim = None
                    recenter_anchor = None
                    recenter_hold_start = None
                else:
                    smooth_t = t * t * (3.0 - 2.0 * t)
                    origin = spatial.qslerp(start_q, target_q, smooth_t)
                yaw, pitch = spatial.relative_pose(latest_sample[0], origin, basis)
                engine.update_pose(yaw, pitch, force=True)
            if tracking_deadline and time.monotonic() > tracking_deadline:
                tracking_deadline = None
                mode = 0
                sensor(0x10, 0)
                emit({"SpatialMode": 0, "HeadTrackingAvailable": False})
            if transport in ready:
                packets = []
                first = transport.recv(4096)
                if not first:
                    break
                packets.append(first)
                while True:
                    try:
                        newer = transport.recv(4096)
                    except BlockingIOError:
                        break
                    if not newer:
                        packets = []
                        break
                    packets.append(newer)
                if not packets:
                    break
                latest_sample = None
                for packet in packets:
                    if packet.startswith(bytes.fromhex("01000400")):
                        transport.sendall(FEATURES)
                    elif packet.startswith(bytes.fromhex("040004002b00")):
                        transport.sendall(NOTIFICATIONS)
                    if mode == 2:
                        samples = spatial.motion_samples(packet)
                        if samples:
                            latest_sample = samples[-1]
                    state = parse_state(packet)
                    if state:
                        emit(state)
                if mode == 2 and latest_sample is not None:
                    latest_quat, latest_gravity = latest_sample
                    if origin is None:
                        origin = latest_quat
                        basis = spatial.pose_basis(origin, latest_gravity)
                        tracking_deadline = None
                        recenter_anchor = None
                        recenter_hold_start = None
                        recenter_anim = None
                        emit({"HeadTrackingAvailable": True})
                    yaw, pitch = spatial.relative_pose(latest_quat, origin, basis)
                    engine.update_pose(yaw, pitch)
                    now = time.monotonic()
                    if recenter_anim is None:
                        if abs(yaw) > 8.0 or abs(pitch) > 8.0:
                            if (recenter_anchor is None or
                                    abs(yaw - recenter_anchor[0]) > 5.0 or
                                    abs(pitch - recenter_anchor[1]) > 5.0):
                                recenter_anchor = (yaw, pitch)
                                recenter_hold_start = now
                            elif recenter_hold_start is not None and (now - recenter_hold_start) >= 5.0:
                                recenter_anim = (now, 0.9, origin, latest_quat, latest_gravity)
                        else:
                            recenter_anchor = None
                            recenter_hold_start = None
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
                            origin, basis, tracking_deadline = None, None, None
                            recenter_anchor, recenter_hold_start, recenter_anim = None, None, None
                            latest_sample = None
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
