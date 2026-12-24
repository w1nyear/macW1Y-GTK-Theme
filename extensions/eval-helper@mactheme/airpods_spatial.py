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
    "tracking_step_deg": 1.0,
    "elevation_step_deg": 1.0,
    "yaw_scale": 0.85,
    "hrtf": {"file": "HRIR_L2702.sofa"},
    "quality": {"blocksize": 32, "tailsize": 128},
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
                                           "quality", "stage", "tracking_step_deg",
                                           "elevation_step_deg", "yaw_scale")})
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
    profile["tracking_step_deg"] = _number(profile.get("tracking_step_deg"), 1.0, 0.5, 30.0)
    profile["elevation_step_deg"] = _number(profile.get("elevation_step_deg"), 1.0, 0.5, 10.0)
    profile["yaw_scale"] = _number(profile.get("yaw_scale"), 0.85, 0.5, 1.5)
    quality = profile.get("quality") if isinstance(profile.get("quality"), dict) else {}
    profile["quality"] = {
        "blocksize": int(_number(quality.get("blocksize"), 32, 16, 256)),
        "tailsize": int(_number(quality.get("tailsize"), 128, 64, 1024)),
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


def _output_gain(profile):
    """Keep two-speaker HRTF summing below digital full scale."""
    stage = profile.get("stage", {})
    return _number(stage.get("gain", 0.55) * profile.get("volume", 1.0),
                   0.55, 0.0, 1.0)


def _snap_angle(angle, step=10.0):
    """Switch between discrete HRTF sectors without interpolating movement."""
    snapped = round((float(angle) % 360.0) / step) * step
    return snapped % 360.0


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


def motion_samples(packet):
    """Return [(quat_wxyz, gravity_xyz), ...] from a SensorDataWX packet."""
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
                q = (math.sqrt(max(0, 1 - norm)), x, y, z)
                result.append((q, gravity))
    except (ValueError, struct.error):
        return []
    return result


def motion_quaternions(packet):
    return [q for q, _ in motion_samples(packet)]


def _qmul(q1, q2):
    w1, x1, y1, z1 = q1
    w2, x2, y2, z2 = q2
    return (
        w1*w2 - x1*x2 - y1*y2 - z1*z2,
        w1*x2 + x1*w2 + y1*z2 - z1*y2,
        w1*y2 - x1*z2 + y1*w2 + z1*x2,
        w1*z2 + x1*y2 - y1*x2 + z1*w2,
    )


def _qconj(q):
    return (q[0], -q[1], -q[2], -q[3])


def _qrotate(q, v):
    vx, vy, vz = v
    _, rx, ry, rz = _qmul(_qmul(q, (0.0, vx, vy, vz)), _qconj(q))
    return (rx, ry, rz)


def _dot(a, b):
    return a[0]*b[0] + a[1]*b[1] + a[2]*b[2]


def _cross(a, b):
    return (
        a[1]*b[2] - a[2]*b[1],
        a[2]*b[0] - a[0]*b[2],
        a[0]*b[1] - a[1]*b[0],
    )


def _norm3(v):
    mag = math.sqrt(v[0]*v[0] + v[1]*v[1] + v[2]*v[2])
    if mag < 1e-9:
        return (0.0, 0.0, 1.0)
    return (v[0]/mag, v[1]/mag, v[2]/mag)


def qslerp(q1, q2, t):
    """Shortest-path spherical linear interpolation between unit quaternions."""
    t = max(0.0, min(1.0, float(t)))
    dot = q1[0]*q2[0] + q1[1]*q2[1] + q1[2]*q2[2] + q1[3]*q2[3]
    if dot < 0.0:
        q2 = (-q2[0], -q2[1], -q2[2], -q2[3])
        dot = -dot
    if dot > 0.9995:
        res = (
            q1[0] + t * (q2[0] - q1[0]),
            q1[1] + t * (q2[1] - q1[1]),
            q1[2] + t * (q2[2] - q1[2]),
            q1[3] + t * (q2[3] - q1[3]),
        )
    else:
        theta0 = math.acos(min(1.0, dot))
        sin0 = math.sin(theta0)
        theta = theta0 * t
        s0 = math.cos(theta) - dot * math.sin(theta) / sin0
        s1 = math.sin(theta) / sin0
        res = (
            s0 * q1[0] + s1 * q2[0],
            s0 * q1[1] + s1 * q2[1],
            s0 * q1[2] + s1 * q2[2],
            s0 * q1[3] + s1 * q2[3],
        )
    mag = math.sqrt(res[0]*res[0] + res[1]*res[1] + res[2]*res[2] + res[3]*res[3])
    if mag < 1e-9:
        return q2
    return (res[0]/mag, res[1]/mag, res[2]/mag, res[3]/mag)


def pose_basis(q0, g0):
    """Build world-up horizontal basis (invert_q, e1, e2, u_world) from gravity."""
    ga = _norm3(_qrotate(q0, g0))
    gb = _norm3(_qrotate(_qconj(q0), g0))
    invert_q = max(abs(c) for c in gb) > max(abs(c) for c in ga)
    g_world = gb if invert_q else ga
    u_world = (-g_world[0], -g_world[1], -g_world[2])
    ref = (1.0, 0.0, 0.0) if abs(u_world[0]) < 0.8 else (0.0, 1.0, 0.0)
    e1 = _norm3(_cross(ref, u_world))
    e2 = _norm3(_cross(u_world, e1))
    return (invert_q, e1, e2, u_world)


def relative_pose(q, origin, basis=None):
    """Return horizontal yaw around true gravity and gimbal-lock-free pitch."""
    if basis is None:
        invert_q = False
        e1, e2, u_world = (1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0)
    else:
        invert_q, e1, e2, u_world = basis
    q_eff = _qconj(q) if invert_q else q
    o_eff = _qconj(origin) if invert_q else origin
    q_rel = _qmul(q_eff, _qconj(o_eff))
    f = _qrotate(q_rel, e1)
    yaw = math.degrees(math.atan2(_dot(f, e2), _dot(f, e1)))
    pitch = math.degrees(math.asin(max(-1.0, min(1.0, _dot(f, u_world)))))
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
    """Create a symmetric full-band two-speaker SOFA renderer."""
    profile = profile or load_profile()
    stage = profile["stage"]
    quality = profile["quality"]
    gain = _output_gain(profile)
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
        { type = sofa name = leftSpeaker label = spatializer config = { filename = %s blocksize = %d tailsize = %d } control = { Azimuth = %.2f Elevation = %.2f } }
        { type = sofa name = rightSpeaker label = spatializer config = { filename = %s blocksize = %d tailsize = %d } control = { Azimuth = %.2f Elevation = %.2f } }
        { type = builtin name = mixL label = mixer control = { "Gain 1" = %.3f "Gain 2" = %.3f } }
        { type = builtin name = mixR label = mixer control = { "Gain 1" = %.3f "Gain 2" = %.3f } }
      ]
      links = [
        { output = "copyL:Out" input = "leftSpeaker:In" }
        { output = "copyR:Out" input = "rightSpeaker:In" }
        { output = "leftSpeaker:Out L" input = "mixL:In 1" }
        { output = "rightSpeaker:Out L" input = "mixL:In 2" }
        { output = "leftSpeaker:Out R" input = "mixR:In 1" }
        { output = "rightSpeaker:Out R" input = "mixR:In 2" }
      ]
      inputs = [ "copyL:In" "copyR:In" ]
      outputs = [ "mixL:Out" "mixR:Out" ]
    }
    capture.props = { node.name = "%s" node.icon = "audio-headphones-bluetooth" device.icon-name = "audio-headphones-bluetooth" media.class = Audio/Sink audio.channels = 2 audio.position = [ FL FR ] node.latency = "64/48000" }
    playback.props = { node.name = "%s.output" node.icon = "audio-headphones-bluetooth" device.icon-name = "audio-headphones-bluetooth" node.passive = true audio.channels = 2 audio.position = [ FL FR ] target.object = %s node.dont-fallback = true node.latency = "64/48000" }
  } }
]
""" % (quote(sofa), quality["blocksize"], quality["tailsize"], _snap_angle(stage["left_azimuth_deg"]), stage["elevation_deg"],
       quote(sofa), quality["blocksize"], quality["tailsize"], _snap_angle(stage["right_azimuth_deg"]), stage["elevation_deg"],
       gain, gain, gain, gain,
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
        self.tracking_step = self.profile["tracking_step_deg"]
        self.elevation_step = self.profile["elevation_step_deg"]
        self.yaw_scale = self.profile["yaw_scale"]
        self.output_gain = _output_gain(self.profile)
        self._last_pose = None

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
            pname = str(output_port.get("port.name", ""))
            channel = "FR" if pname.upper().endswith(("FR", "_2", ":2", "_R", "RIGHT")) else "FL"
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
        if not force and (now - self.last_update) < 0.015:
            return
        scaled_yaw = yaw * self.yaw_scale
        left = (self.left_azimuth - scaled_yaw) % 360
        right = (self.right_azimuth - scaled_yaw) % 360
        elevation = max(-90.0, min(90.0, self.elevation - pitch))
        pose = (_snap_angle(left, self.tracking_step), _snap_angle(right, self.tracking_step),
                round(elevation / self.elevation_step) * self.elevation_step)
        if not force and pose == self._last_pose:
            return
        self.last_update = now
        self._last_pose = pose
        message = ('s %d Props { params = [ "leftSpeaker:Azimuth" %.2f '
                   '"rightSpeaker:Azimuth" %.2f '
                   '"leftSpeaker:Elevation" %.2f '
                   '"rightSpeaker:Elevation" %.2f ] }\n'
                   % (self.node, pose[0], pose[1], pose[2], pose[2]))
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
