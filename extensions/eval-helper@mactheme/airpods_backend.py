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
import sys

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
        transport.settimeout(8)
        transport.connect((address, 0x1001))
        transport.sendall(HANDSHAKE)
        transport.settimeout(None)
        emit({"Connected": True, "BluetoothAddress": address})
        incoming = b""
        while True:
            ready, _, _ = select.select([transport, sys.stdin], [], [])
            if transport in ready:
                packet = transport.recv(4096)
                if not packet:
                    break
                if packet.startswith(bytes.fromhex("01000400")):
                    transport.sendall(FEATURES)
                elif packet.startswith(bytes.fromhex("040004002b00")):
                    transport.sendall(NOTIFICATIONS)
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
                        elif method == "SetConversationalAwareness" and type(value) is bool:
                            transport.sendall(command(0x28, 1 if value else 2))
                            transport.sendall(NOTIFICATIONS)
                            emit({"RequestedConversationalAwareness": value})
                    except (ValueError, KeyError, TypeError):
                        continue
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1]))
    except (OSError, IndexError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
