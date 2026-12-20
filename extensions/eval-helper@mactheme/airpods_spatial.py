# SPDX-License-Identifier: GPL-3.0-or-later
"""Opt-in PipeWire binaural stereo and AirPods SensorDataWX support.

Sensor framing and quaternion layout adapted from MousePods, Apache-2.0:
https://github.com/starman-tech/mousepods (airpods_mouse_controller.py,
opentrack_out.py). See docs/airpods.md for attribution and limitations.
"""
import ctypes
import ctypes.util
import json
import math
import os
from pathlib import Path
import re
import shutil
import signal
import struct
import subprocess
import tempfile
import time

NAME = "macw1y_spatial"
WX = bytes.fromhex("04000400170000001000")


def sofa_file():
    roots = os.environ.get("XDG_DATA_DIRS", "/usr/local/share:/usr/share").split(":")
    for root in roots:
        for suffix in ("libmysofa/default.sofa", "libmysofa/MIT_KEMAR_normal_pinna.sofa"):
            path = Path(root) / suffix
            if path.is_file():
                return str(path)
    return None


def available():
    return bool(sofa_file() and ctypes.util.find_library("mysofa") and
                all(shutil.which(x) for x in ("pipewire", "pw-dump", "pw-cli", "wpctl")))


def sensor_request(sequence, service, interval):
    body = bytes((8, sequence & 127, 0x42, 0x0b, 8, service, 0x10, 2,
                  0x1a, 5, 1)) + struct.pack("<I", interval)
    return WX + struct.pack("<H", len(body)) + body


def _fields(data):
    """Read the limited protobuf wire types used by SensorDataWX."""
    pos = 0

    def varint():
        nonlocal pos
        value = 0
        for shift in range(0, 70, 7):
            if pos >= len(data):
                raise ValueError("truncated varint")
            byte = data[pos]
            pos += 1
            value |= (byte & 127) << shift
            if byte < 128:
                return value
        raise ValueError("oversized varint")

    while pos < len(data):
        tag = varint()
        wire = tag & 7
        if wire == 0:
            value = varint()
        elif wire in (1, 2, 5):
            size = varint() if wire == 2 else (8 if wire == 1 else 4)
            if size > len(data) - pos:
                raise ValueError("truncated field")
            value = data[pos:pos + size]
            pos += size
        else:
            raise ValueError("unsupported wire type")
        yield tag >> 3, value


def motion_quaternions(packet):
    if not packet.startswith(WX) or len(packet) < 12:
        return []
    size = struct.unpack_from("<H", packet, 10)[0]
    result = []
    try:
        for field, value in _fields(packet[12:12 + size]):
            if field != 7 or not isinstance(value, bytes):
                continue
            fields = dict(_fields(value))
            block = fields.get(3)
            if fields.get(1) not in (0x0e, 0x10, 15) or not isinstance(block, bytes) or len(block) < 50:
                continue
            x, y, z = (v / 32768.0 for v in struct.unpack_from("<hhh", block, 20))
            norm = x*x + y*y + z*z
            gravity = struct.unpack_from("<hhh", block, 44)
            if sum(v*v for v in gravity) > 10000 and norm < 1.01:
                result.append((math.sqrt(max(0, 1 - norm)), x, y, z))
    except (ValueError, struct.error):
        return []
    return result


def relative_yaw(q, origin):
    """World-vertical rotation from the initial pose, in degrees."""
    w, x, y, z = q
    a, b, c, d = origin
    rw = w*a + x*b + y*c + z*d
    rx = -w*b + x*a - y*d + z*c
    ry = -w*c + x*d + y*a - z*b
    rz = -w*d - x*c + y*b + z*a
    return math.degrees(math.atan2(2*(rw*rz + rx*ry), 1-2*(ry*ry + rz*rz)))


def _run(args, timeout=3):
    return subprocess.check_output(args, text=True, timeout=timeout, stderr=subprocess.DEVNULL)


def _nodes():
    return json.loads(_run(["pw-dump"]))


def _default_id():
    match = re.search(r"\bid (\d+),", _run(["wpctl", "inspect", "@DEFAULT_AUDIO_SINK@"]))
    return int(match.group(1)) if match else None


def _parent_death_signal():
    # Prevent an orphaned filter if GNOME Shell exits unexpectedly.
    parent = os.getppid()
    libc = ctypes.CDLL(None)
    libc.prctl(1, signal.SIGTERM, 0, 0, 0)  # PR_SET_PDEATHSIG
    if os.getppid() != parent:
        os._exit(1)


def filter_config(sofa, target):
    quote = json.dumps
    return """
context.properties = { log.level = 0 }
context.spa-libs = {
  audio.convert.* = audioconvert/libspa-audioconvert
  support.* = support/libspa-support
}
context.modules = [
  { name = libpipewire-module-protocol-native }
  { name = libpipewire-module-client-node }
  { name = libpipewire-module-adapter }
  { name = libpipewire-module-filter-chain args = {
    node.description = "macW1Y Spatial"
    media.name = "macW1Y Spatial"
    filter.graph = {
      nodes = [
        { type = sofa name = left label = spatializer config = { filename = %s blocksize = 128 tailsize = 128 } control = { Azimuth = 30.0 } }
        { type = sofa name = right label = spatializer config = { filename = %s blocksize = 128 tailsize = 128 } control = { Azimuth = 330.0 } }
        { type = builtin name = mixL label = mixer control = { "Gain 1" = 0.58 "Gain 2" = 0.58 } }
        { type = builtin name = mixR label = mixer control = { "Gain 1" = 0.58 "Gain 2" = 0.58 } }
        { type = builtin name = bassL label = bq_lowshelf control = { "Freq" = 150.0 "Q" = 0.70 "Gain" = -2.0 } }
        { type = builtin name = bassR label = bq_lowshelf control = { "Freq" = 150.0 "Q" = 0.70 "Gain" = -2.0 } }
        { type = builtin name = airL label = bq_highshelf control = { "Freq" = 6500.0 "Q" = 0.70 "Gain" = 1.0 } }
        { type = builtin name = airR label = bq_highshelf control = { "Freq" = 6500.0 "Q" = 0.70 "Gain" = 1.0 } }
      ]
      links = [
        { output = "left:Out L" input = "mixL:In 1" }
        { output = "right:Out L" input = "mixL:In 2" }
        { output = "left:Out R" input = "mixR:In 1" }
        { output = "right:Out R" input = "mixR:In 2" }
        { output = "mixL:Out" input = "bassL:In" }
        { output = "bassL:Out" input = "airL:In" }
        { output = "mixR:Out" input = "bassR:In" }
        { output = "bassR:Out" input = "airR:In" }
      ]
      inputs = [ "left:In" "right:In" ]
      outputs = [ "airL:Out" "airR:Out" ]
    }
    capture.props = { node.name = "%s" media.class = Audio/Sink audio.channels = 2 audio.position = [ FL FR ] node.latency = "128/48000" }
    playback.props = { node.name = "%s.output" node.passive = true audio.channels = 2 audio.position = [ FL FR ] target.object = %s node.dont-fallback = true node.latency = "128/48000" }
  } }
]
""" % (quote(sofa), quote(sofa), NAME, NAME, quote(target))


class SpatialEngine:
    def __init__(self):
        self.process = None
        self.cli = None
        self.tmp = None
        self.node = None
        self.previous = None
        self.previous_name = None
        self.activated = False
        self.last_update = 0

    def start(self, address, activate=True):
        if self.process:
            return
        if not available():
            raise RuntimeError("Spatial dependencies unavailable")
        address = address.replace(":", "_").upper()
        nodes = _nodes()
        target = None
        for obj in nodes:
            props = obj.get("info", {}).get("props", {})
            name = props.get("node.name", "")
            normalized = name.upper().replace(":", "_")
            if (props.get("media.class") == "Audio/Sink" and
                    normalized.startswith("BLUEZ_OUTPUT.") and address in normalized):
                target = name
                break
        if not target:
            raise RuntimeError("AirPods audio sink unavailable")
        self.previous = _default_id()
        for obj in nodes:
            if obj.get("id") == self.previous:
                self.previous_name = obj.get("info", {}).get("props", {}).get("node.name")
        try:
            self.tmp = tempfile.TemporaryDirectory(prefix="macw1y-spatial-")
            config = Path(self.tmp.name) / "spatial.conf"
            config.write_text(filter_config(sofa_file(), target))
            self.process = subprocess.Popen(["pipewire", "-c", str(config)],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, preexec_fn=_parent_death_signal)
            deadline = time.monotonic() + 4
            while time.monotonic() < deadline and self.process.poll() is None:
                for obj in _nodes():
                    if obj.get("info", {}).get("props", {}).get("node.name") == NAME:
                        self.node = obj["id"]
                        break
                if self.node is not None:
                    break
                time.sleep(0.15)
            if self.node is None:
                raise RuntimeError("PipeWire spatial filter could not start")
            if activate:
                _run(["wpctl", "set-default", str(self.node)])
                self.activated = True
            self.cli = subprocess.Popen(["pw-cli"], stdin=subprocess.PIPE,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, preexec_fn=_parent_death_signal)
        except Exception:
            self.close()
            raise

    def update_yaw(self, yaw, force=False):
        now = time.monotonic()
        if not self.cli or self.cli.poll() is not None or (not force and now - self.last_update < 0.025):
            return
        self.last_update = now
        left, right = (30 - yaw) % 360, (330 - yaw) % 360
        message = ('s %d Props { params = [ "left:Azimuth" %.2f "right:Azimuth" %.2f ] }\n'
                   % (self.node, left, right))
        try:
            self.cli.stdin.write(message.encode())
            self.cli.stdin.flush()
        except (BrokenPipeError, OSError):
            pass

    def close(self):
        if self.activated and self.previous is not None:
            try:
                if _default_id() == self.node:
                    for obj in _nodes():
                        props = obj.get("info", {}).get("props", {})
                        if obj.get("id") == self.previous and props.get("node.name") == self.previous_name:
                            _run(["wpctl", "set-default", str(self.previous)])
                            break
            except (OSError, subprocess.SubprocessError, ValueError):
                pass
        for process in (self.cli, self.process):
            if process and process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
        self.cli = self.process = None
        self.node = self.previous = None
        self.previous_name = None
        self.activated = False
        if self.tmp:
            self.tmp.cleanup()
            self.tmp = None
