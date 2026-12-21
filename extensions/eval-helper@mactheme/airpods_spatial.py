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

PROFILE_NAME = "airpods-spatial-profile.json"
DEFAULT_PROFILE = {
    "version": 1,
    "name": "Default",
    "renderer": "hrtfhq-compatible-sofa",
    "is_spatial_enabled": True,
    "speaker_angle_deg": 30.0,
    "distance_m": 1.0,
    "reverb_blend": 0.0,
    "volume": 1.0,
    "gain_multiplier": 1.0,
    "effect_mix": 1.0,
    "hrtf": {"file": "HRIR_L2702.sofa"},
    "quality": {"blocksize": 64, "tailsize": 512,
                "interpolation_step_deg": 2.0},
    "stage": {"left_azimuth_deg": 30.0, "right_azimuth_deg": 330.0,
              "elevation_deg": 0.0, "gain": 0.55},
}


def _number(value, fallback, low, high):
    try:
        value = float(value)
    except (TypeError, ValueError):
        return fallback
    return max(low, min(high, value))


def load_profile():
    """Load the single macW1Y HRTF profile."""
    profile = json.loads(json.dumps(DEFAULT_PROFILE))
    candidates = []
    override = os.environ.get("MACW1Y_AIRPODS_PROFILE")
    if override:
        candidates.append(Path(override).expanduser())
    candidates.extend((Path.home() / ".config/macw1y" / PROFILE_NAME,
                       Path(__file__).with_name(PROFILE_NAME),
                       Path("/usr/share/mactheme/config") / PROFILE_NAME))
    source = next((path for path in candidates if path.is_file()), None)
    if source:
        try:
            loaded = json.loads(source.read_text())
            if isinstance(loaded, dict):
                profile.update({key: value for key, value in loaded.items()
                                if key in ("version", "name", "renderer",
                                           "is_spatial_enabled", "speaker_angle_deg",
                                           "distance_m", "reverb_blend", "volume",
                                           "gain_multiplier", "effect_mix", "hrtf",
                                           "quality", "stage")})
        except (OSError, ValueError, TypeError):
            pass
    profile["name"] = str(profile.get("name", "Default"))[:80] or "Default"
    profile["renderer"] = "hrtfhq-compatible-sofa"
    profile["is_spatial_enabled"] = bool(profile.get("is_spatial_enabled", True))
    profile["speaker_angle_deg"] = _number(profile.get("speaker_angle_deg"), 30.0, 15.0, 60.0)
    profile["distance_m"] = _number(profile.get("distance_m"), 1.0, 0.25, 10.0)
    profile["reverb_blend"] = _number(profile.get("reverb_blend"), 0.0, 0.0, 0.03)
    profile["volume"] = _number(profile.get("volume"), 1.0, 0.0, 1.0)
    profile["gain_multiplier"] = _number(profile.get("gain_multiplier"), 1.0, 0.25, 2.0)
    profile["effect_mix"] = _number(profile.get("effect_mix"), 1.0, 0.0, 1.0)
    quality = profile.get("quality") if isinstance(profile.get("quality"), dict) else {}
    profile["quality"] = {
        "blocksize": int(_number(quality.get("blocksize"), 64, 32, 256)),
        "tailsize": int(_number(quality.get("tailsize"), 512, 64, 1024)),
        "interpolation_step_deg": _number(
            quality.get("interpolation_step_deg"), 2.0, 1.0, 10.0),
    }
    stage = profile.get("stage") if isinstance(profile.get("stage"), dict) else {}
    angle = profile["speaker_angle_deg"]
    profile["stage"] = {
        "left_azimuth_deg": _number(stage.get("left_azimuth_deg"), angle, 0.0, 359.9),
        "right_azimuth_deg": _number(stage.get("right_azimuth_deg"), 360.0 - angle, 0.0, 359.9),
        "elevation_deg": _number(stage.get("elevation_deg"), 0.0, -45.0, 45.0),
        "gain": _number(stage.get("gain"), 0.55, 0.25, 1.0) * profile["gain_multiplier"],
    }
    hrtf = profile.get("hrtf") if isinstance(profile.get("hrtf"), dict) else {}
    profile["hrtf"] = {"file": Path(str(hrtf.get("file", DEFAULT_PROFILE["hrtf"]["file"]))).name}
    return profile


def sofa_file(profile=None):
    profile = profile or load_profile()
    requested = profile["hrtf"]["file"]
    roots = [str(Path.home() / ".local/share")]
    roots.extend(os.environ.get("XDG_DATA_DIRS", "/usr/local/share:/usr/share").split(":"))
    for root in roots:
        for suffix in ("libmysofa/" + requested,):
            path = Path(root) / suffix
            if path.is_file():
                return str(path)
    bundled = Path(__file__).with_name("hrtf") / requested
    if bundled.is_file():
        return str(bundled)
    return None


def _angle_bracket(angle, step):
    """Return neighbouring SOFA azimuths and the linear interpolation weight."""
    step = max(1.0, float(step))
    angle = float(angle) % 360.0
    lower = math.floor(angle / step) * step
    upper = lower + step
    if upper >= 360.0:
        upper = 0.0
    weight = (angle - lower) / step
    return lower, upper, max(0.0, min(1.0, weight))


def _output_gain(profile):
    """Keep two-speaker HRTF summing below digital full scale."""
    stage = profile.get("stage", {})
    return _number(stage.get("gain", 0.55) * profile.get("volume", 1.0),
                   0.55, 0.0, 1.0)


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


def relative_pose(q, origin):
    """Return head yaw and pitch relative to the centered starting pose."""
    w, x, y, z = q
    a, b, c, d = origin
    rw = w*a + x*b + y*c + z*d
    rx = -w*b + x*a - y*d + z*c
    ry = -w*c + x*d + y*a - z*b
    rz = -w*d - x*c + y*b + z*a
    yaw = math.degrees(math.atan2(2*(rw*rz + rx*ry), 1-2*(ry*ry + rz*rz)))
    pitch = math.degrees(math.asin(max(-1.0, min(1.0, 2*(rw*ry - rz*rx)))))
    return yaw, pitch


def _run(args, timeout=3):
    return subprocess.check_output(args, text=True, timeout=timeout, stderr=subprocess.DEVNULL)


def _nodes():
    return json.loads(_run(["pw-dump"]))


def _default_id():
    match = re.search(r"\bid (\d+),", _run(["wpctl", "inspect", "@DEFAULT_AUDIO_SINK@"]))
    return int(match.group(1)) if match else None


def _volume(node_id):
    if node_id is None:
        return None
    try:
        match = re.search(r"Volume:\s*([0-9]+(?:\.[0-9]+)?)",
                          _run(["wpctl", "get-volume", str(node_id)]))
        value = float(match.group(1)) if match else None
        return max(0.0, min(1.0, value)) if value is not None else None
    except (OSError, subprocess.SubprocessError, ValueError):
        return None


def _parent_death_signal():
    # Prevent an orphaned filter if GNOME Shell exits unexpectedly.
    parent = os.getppid()
    libc = ctypes.CDLL(None)
    libc.prctl(1, signal.SIGTERM, 0, 0, 0)  # PR_SET_PDEATHSIG
    if os.getppid() != parent:
        os._exit(1)


def filter_config(sofa, target, profile=None):
    """Create a SOFA renderer with explicit neighbouring-IR interpolation.

    PipeWire's sofa nodes perform the convolution.  Two nodes per virtual
    speaker are kept at the neighbouring measured directions and their
    binaural outputs are mixed with ``(1 - t, t)``.  This makes the spatial
    interpolation explicit in the graph instead of jumping between samples.
    """
    profile = profile or load_profile()
    stage = profile["stage"]
    quality = profile["quality"]
    gain = _output_gain(profile)
    step = quality["interpolation_step_deg"]
    left_lo, left_hi, left_t = _angle_bracket(stage["left_azimuth_deg"], step)
    right_lo, right_hi, right_t = _angle_bracket(stage["right_azimuth_deg"], step)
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
        { type = builtin name = copyL label = copy }
        { type = builtin name = copyR label = copy }
        { type = sofa name = leftLo label = spatializer config = { filename = %s blocksize = %d tailsize = %d } control = { Azimuth = %.2f Elevation = %.2f } }
        { type = sofa name = leftHi label = spatializer config = { filename = %s blocksize = %d tailsize = %d } control = { Azimuth = %.2f Elevation = %.2f } }
        { type = sofa name = rightLo label = spatializer config = { filename = %s blocksize = %d tailsize = %d } control = { Azimuth = %.2f Elevation = %.2f } }
        { type = sofa name = rightHi label = spatializer config = { filename = %s blocksize = %d tailsize = %d } control = { Azimuth = %.2f Elevation = %.2f } }
        # HRTF only; no EQ or biquad tone shaping.  Gains are the SOFA-IR interpolation weights.
        { type = builtin name = mixL label = mixer control = { "Gain 1" = %.3f "Gain 2" = %.3f "Gain 3" = %.3f "Gain 4" = %.3f } }
        { type = builtin name = mixR label = mixer control = { "Gain 1" = %.3f "Gain 2" = %.3f "Gain 3" = %.3f "Gain 4" = %.3f } }
      ]
      links = [
        { output = "copyL:Out" input = "leftLo:In" }
        { output = "copyL:Out" input = "leftHi:In" }
        { output = "copyR:Out" input = "rightLo:In" }
        { output = "copyR:Out" input = "rightHi:In" }
        { output = "leftLo:Out L" input = "mixL:In 1" }
        { output = "leftHi:Out L" input = "mixL:In 2" }
        { output = "rightLo:Out L" input = "mixL:In 3" }
        { output = "rightHi:Out L" input = "mixL:In 4" }
        { output = "leftLo:Out R" input = "mixR:In 1" }
        { output = "leftHi:Out R" input = "mixR:In 2" }
        { output = "rightLo:Out R" input = "mixR:In 3" }
        { output = "rightHi:Out R" input = "mixR:In 4" }
      ]
      inputs = [ "copyL:In" "copyR:In" ]
      outputs = [ "mixL:Out" "mixR:Out" ]
    }
    capture.props = { node.name = "%s" node.icon = "audio-headphones-bluetooth" device.icon-name = "audio-headphones-bluetooth" media.class = Audio/Sink audio.channels = 2 audio.position = [ FL FR ] node.latency = "128/48000" }
    playback.props = { node.name = "%s.output" node.icon = "audio-headphones-bluetooth" device.icon-name = "audio-headphones-bluetooth" node.passive = true audio.channels = 2 audio.position = [ FL FR ] target.object = %s node.dont-fallback = true node.latency = "128/48000" }
  } }
]
""" % (quote(sofa), quality["blocksize"], quality["tailsize"], left_lo, stage["elevation_deg"],
       quote(sofa), quality["blocksize"], quality["tailsize"], left_hi, stage["elevation_deg"],
       quote(sofa), quality["blocksize"], quality["tailsize"], right_lo, stage["elevation_deg"],
       quote(sofa), quality["blocksize"], quality["tailsize"], right_hi, stage["elevation_deg"],
       gain * (1.0 - left_t), gain * left_t, gain * (1.0 - right_t), gain * right_t,
       gain * (1.0 - left_t), gain * left_t, gain * (1.0 - right_t), gain * right_t,
       NAME, NAME, quote(target))


class SpatialEngine:
    def __init__(self):
        self.process = None
        self.cli = None
        self.tmp = None
        self.node = None
        self.previous = None
        self.previous_name = None
        self.previous_volume = None
        self._moved_links = []
        self.activated = False
        self.last_update = 0
        self.profile = load_profile()
        stage = self.profile["stage"]
        self.left_azimuth = stage["left_azimuth_deg"]
        self.right_azimuth = stage["right_azimuth_deg"]
        self.elevation = stage["elevation_deg"]
        self.interpolation_step = self.profile["quality"]["interpolation_step_deg"]
        self.output_gain = _output_gain(self.profile)

    def _move_active_streams(self, previous, spatial):
        """Move live application links to the spatial sink without restarting them."""
        if previous is None or spatial is None:
            return
        try:
            objects = _nodes()
        except (OSError, subprocess.SubprocessError, ValueError, json.JSONDecodeError):
            return
        nodes, ports, links = {}, {}, []
        for obj in objects:
            info = obj.get("info", {})
            props = info.get("props", {})
            obj_id = obj.get("id")
            if obj_id is not None:
                if obj.get("type", "").endswith("Node"):
                    nodes[obj_id] = props
                elif obj.get("type", "").endswith("Port"):
                    ports[obj_id] = props
            if "link.output.node" in props and "link.input.node" in props:
                links.append((obj_id, props))
        spatial_ports = {}
        for props in ports.values():
            if props.get("node.id") == spatial and props.get("port.direction") == "in":
                spatial_ports[props.get("port.name")] = (
                    nodes.get(spatial, {}).get("node.name", NAME),
                    props.get("port.name"))
        for link_id, props in links:
            if props.get("link.input.node") != previous:
                continue
            output_node = props.get("link.output.node")
            output_props = nodes.get(output_node, {})
            if not output_props.get("media.class", "").startswith("Stream/Output/Audio"):
                continue
            # Do not move the spatial filter's own playback adapter.  It is
            # already connected to the real AirPods sink; treating it as an
            # application stream creates macw1y_spatial.output ->
            # macw1y_spatial feedback and results in silence.
            if output_props.get("node.name") in (NAME, NAME + ".output"):
                continue
            output_port = ports.get(props.get("link.output.port"), {})
            input_port = ports.get(props.get("link.input.port"), {})
            output_name = "%s:%s" % (output_props.get("node.name", ""),
                                      output_port.get("port.name", ""))
            old_name = "%s:%s" % (nodes.get(previous, {}).get("node.name", ""),
                                   input_port.get("port.name", ""))
            channel = "FR" if str(output_port.get("port.name", "")).endswith("FR") else "FL"
            new_node, new_port = spatial_ports.get("playback_" + channel, (None, None))
            if not output_name or not old_name or not new_port:
                continue
            new_name = "%s:%s" % (new_node, new_port)
            # Connect the new route first. Disconnecting the old route before
            # creating the replacement can make PipeWire-Pulse destroy a
            # short-lived application stream, which presents as silence or a
            # stopped player when spatial mode is selected.
            connected = subprocess.run(
                ["pw-link", output_name, new_name],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
            if connected:
                disconnected = subprocess.run(["pw-link", "-d", str(link_id)],
                                              stdout=subprocess.DEVNULL,
                                              stderr=subprocess.DEVNULL).returncode == 0
                self._moved_links.append((output_name, old_name, new_name))
                if not disconnected:
                    subprocess.run(["pw-link", "-d", output_name, new_name],
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                    self._moved_links.pop()
            else:
                # Keep the original route if the replacement cannot be made.
                subprocess.run(["pw-link", output_name, old_name],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def _restore_active_streams(self):
        for output_name, old_name, new_name in reversed(self._moved_links):
            # Restore the old route before removing spatial, so a player never
            # observes a sink with no links and stops its stream.
            restored = subprocess.run(["pw-link", output_name, old_name],
                                      stdout=subprocess.DEVNULL,
                                      stderr=subprocess.DEVNULL).returncode == 0
            if restored:
                subprocess.run(["pw-link", "-d", output_name, new_name],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self._moved_links = []

    def _connect_filter_output(self, target_id, target_name):
        """Ensure both HRTF output channels reach the real Bluetooth sink."""
        objects = _nodes()
        nodes, ports, links = {}, {}, []
        for obj in objects:
            props = obj.get("info", {}).get("props", {})
            obj_id = obj.get("id")
            if obj_id is not None and obj.get("type", "").endswith("Node"):
                nodes[obj_id] = props
            elif obj_id is not None and obj.get("type", "").endswith("Port"):
                ports[obj_id] = props
            if "link.output.node" in props and "link.input.node" in props:
                links.append(props)
        output_id = next((node_id for node_id, props in nodes.items()
                          if props.get("node.name") == NAME + ".output"), None)
        if output_id is None:
            raise RuntimeError("PipeWire spatial output unavailable")
        linked = {(p.get("link.output.node"), p.get("link.output.port"),
                   p.get("link.input.node"), p.get("link.input.port")) for p in links}
        for port_id, props in ports.items():
            if props.get("node.id") != output_id or props.get("port.direction") != "out":
                continue
            port_name = props.get("port.name", "")
            channel = "FR" if port_name.endswith("FR") else "FL"
            target_port = next((pid for pid, p in ports.items()
                                if p.get("node.id") == target_id and
                                p.get("port.direction") == "in" and
                                p.get("port.name") == "playback_" + channel), None)
            if target_port is None:
                raise RuntimeError("AirPods playback port unavailable")
            if (output_id, port_id, target_id, target_port) in linked:
                continue
            output_name = "%s:%s" % (NAME + ".output", port_name)
            input_name = "%s:%s" % (target_name, "playback_" + channel)
            result = subprocess.run(["pw-link", output_name, input_name],
                                    stdout=subprocess.DEVNULL,
                                    stderr=subprocess.DEVNULL)
            if result.returncode != 0:
                raise RuntimeError("Could not connect spatial output to AirPods")

    def start(self, address, activate=True):
        if self.process:
            return
        if not available():
            raise RuntimeError("Spatial dependencies unavailable")
        address = address.replace(":", "_").upper()
        self.profile = load_profile()
        stage = self.profile["stage"]
        self.left_azimuth = stage["left_azimuth_deg"]
        self.right_azimuth = stage["right_azimuth_deg"]
        self.elevation = stage["elevation_deg"]
        self.interpolation_step = self.profile["quality"]["interpolation_step_deg"]
        self.output_gain = _output_gain(self.profile)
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
        target_id = next((obj.get("id") for obj in nodes
                          if obj.get("info", {}).get("props", {}).get("node.name") == target), None)
        if target_id is None:
            raise RuntimeError("AirPods audio sink id unavailable")
        self.previous = _default_id()
        node_by_id = {obj.get("id"): obj.get("info", {}).get("props", {}) for obj in nodes}
        if self.previous not in node_by_id:
            self.previous = next((obj.get("id") for obj in nodes
                                  if obj.get("info", {}).get("props", {}).get("node.name") == target), None)
        for obj in nodes:
            if obj.get("id") == self.previous:
                self.previous_name = obj.get("info", {}).get("props", {}).get("node.name")
        self.previous_volume = _volume(self.previous)
        try:
            self.tmp = tempfile.TemporaryDirectory(prefix="macw1y-spatial-")
            config = Path(self.tmp.name) / "spatial.conf"
            config.write_text(filter_config(sofa_file(self.profile), target, self.profile))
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
                # Build the complete downstream route before moving a live
                # player.  Moving first leaves the new sink without an
                # output for a short interval; PipeWire-Pulse may then reset
                # the stream, which appears as a restart followed by silence.
                self._connect_filter_output(target_id, target)
                # The physical AirPods sink already owns the user's volume.
                # Keeping the virtual sink at unity avoids applying that
                # volume twice after the stream is moved through HRTF.
                _run(["wpctl", "set-volume", str(self.node), "1.0"])
                self._move_active_streams(self.previous, self.node)
                _run(["wpctl", "set-default", str(self.node)])
                self.activated = True
            self.cli = subprocess.Popen(["pw-cli"], stdin=subprocess.PIPE,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, preexec_fn=_parent_death_signal)
        except Exception:
            self.close()
            raise

    def update_pose(self, yaw, pitch, force=False):
        now = time.monotonic()
        if not self.cli or self.cli.poll() is not None:
            return
        self.last_update = now
        left = (self.left_azimuth - yaw) % 360
        right = (self.right_azimuth - yaw) % 360
        elevation = max(-90.0, min(90.0, self.elevation - pitch))
        left_lo, left_hi, left_t = _angle_bracket(left, self.interpolation_step)
        right_lo, right_hi, right_t = _angle_bracket(right, self.interpolation_step)
        message = ('s %d Props { params = [ "leftLo:Azimuth" %.2f '
                   '"leftHi:Azimuth" %.2f "rightLo:Azimuth" %.2f '
                   '"rightHi:Azimuth" %.2f "leftLo:Elevation" %.2f '
                   '"leftHi:Elevation" %.2f "rightLo:Elevation" %.2f '
                   '"rightHi:Elevation" %.2f "mixL:Gain 1" %.5f '
                   '"mixL:Gain 2" %.5f "mixL:Gain 3" %.5f '
                   '"mixL:Gain 4" %.5f "mixR:Gain 1" %.5f '
                   '"mixR:Gain 2" %.5f "mixR:Gain 3" %.5f '
                   '"mixR:Gain 4" %.5f ] }\n'
                   % (self.node, left_lo, left_hi, right_lo, right_hi,
                      elevation, elevation, elevation, elevation,
                      self.output_gain * (1.0 - left_t),
                      self.output_gain * left_t,
                      self.output_gain * (1.0 - right_t),
                      self.output_gain * right_t,
                      self.output_gain * (1.0 - left_t),
                      self.output_gain * left_t,
                      self.output_gain * (1.0 - right_t),
                      self.output_gain * right_t))
        try:
            self.cli.stdin.write(message.encode())
            self.cli.stdin.flush()
        except (BrokenPipeError, OSError):
            pass

    def update_yaw(self, yaw, force=False):
        self.update_pose(yaw, 0.0, force=force)

    def close(self):
        self._restore_active_streams()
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
        self.previous_volume = None
        self.activated = False
        if self.tmp:
            self.tmp.cleanup()
            self.tmp = None
