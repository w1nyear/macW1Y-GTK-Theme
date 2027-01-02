# SPDX-License-Identifier: AGPL-3.0-only
# Adapted from B-Divyesh/librepods 09d3b54 linux-rust/src/{handoff,bluetooth/le}.rs
import json
import os
from pathlib import Path
import subprocess
import select
import signal
import threading
import time

from gi.repository import Gio, GLib
import mpris_local as media
from routing import Routing
from intent_game import unmanaged_key, unmanaged_role

STATE = Path.home() / '.local/state/airpods-native'
SERVICE = 'org.airpodsnative.Observer1'
HAND = 'org.airpodsnative.Handoff1'
BLUE = 'org.bluez'
DEVICE = BLUE + '.Device1'
ADAPTER = BLUE + '.Adapter1'
PROPS = 'org.freedesktop.DBus.Properties'


def audio(*args):
    return subprocess.check_output(['pactl', *args], timeout=2, stderr=subprocess.DEVNULL).decode().strip()


class SoundCache:
    """Keep sound server answers until it reports a change.

    Asking several times a second started a process each time and kept the
    whole sound stack busy. Without a live subscription nothing is cached.
    """
    MAX_AGE = 3

    def __init__(self):
        self.lock = threading.Lock()
        self.rows = {}
        self.epoch = 0
        self.live = False
        threading.Thread(target=self.watch, daemon=True).start()

    def clear(self):
        with self.lock:
            self.epoch += 1
            self.rows.clear()

    def watch(self):
        while True:
            try:
                child = subprocess.Popen(['pactl', 'subscribe'], stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL, text=True, bufsize=1, env={**os.environ, 'LC_ALL': 'C'})
                self.clear()
                self.live = True
                for line in child.stdout:
                    if ' on client ' not in line:
                        self.clear()
                child.wait()
            except (OSError, ValueError):
                pass
            self.live = False
            self.clear()
            time.sleep(5)

    def get(self, key, ask):
        with self.lock:
            row, epoch = self.rows.get(key), self.epoch
        if self.live and row and time.monotonic()-row[0] < self.MAX_AGE:
            return row[1]
        text = ask()
        with self.lock:
            if self.live and epoch == self.epoch:
                self.rows[key] = time.monotonic(), text
        return text


sound = None


def cached(key, ask):
    return sound.get(key, ask) if sound else ask()


def nodes(kind):
    return json.loads(cached(kind, lambda: audio('-f', 'json', 'list', kind)))


def stream_owned_by(stream, pid):
    props = stream.get('properties', {})
    direct = props.get('application.process.id')
    if direct is not None:
        return str(pid)==str(direct)
    serial = props.get('object.serial')
    client = props.get('client.id')
    if not serial or not client:
        return False
    graph = json.loads(subprocess.check_output(['pw-dump'], timeout=2))
    owners = {str(node['id']): node['info']['props'].get('pipewire.sec.pid')
              for node in graph if node['type']=='PipeWire:Interface:Client'}
    return str(owners.get(str(client)))==str(pid) and any(
        node['type']=='PipeWire:Interface:Node'
        and str(node['info']['props'].get('object.serial'))==str(serial)
        and str(node['info']['props'].get('client.id'))==str(client)
        for node in graph)


def _canonical_id(value, minimum=1, maximum=2**64-1):
    if isinstance(value, str):
        if not 0 < len(value) <= 20 or not value.isascii() or not value.isdecimal():
            return None
        value = int(value)
    if type(value) is not int or not minimum <= value <= maximum:
        return None
    return str(value)


def process_owned_by_user(pid):
    """A live process of this uid; no reliance on a client-provided app name."""
    pid = _canonical_id(pid, 1, 2**31-1)
    if pid is None:
        return False
    try:
        proc = Path('/proc') / pid
        return proc.stat().st_uid == os.getuid() and (proc/'exe').resolve(strict=True).is_file()
    except (OSError, RuntimeError):
        return False


def pipewire_pulse_proxy(pid):
    if not process_owned_by_user(pid):
        return False
    try:
        installed = Path('/usr/bin/pipewire-pulse').resolve(strict=True)
        proc = Path('/proc') / str(pid)
        info = installed.stat()
        # Fedora may install pipewire-pulse as a link to the pipewire executable.
        return (installed.is_file() and info.st_uid == 0 and not info.st_mode & 0o022
                and bool(info.st_mode & 0o111)
                and (proc/'comm').read_text().rstrip('\n') == 'pipewire-pulse'
                and proc.stat().st_uid == os.getuid()
                and (proc/'exe').samefile(installed))
    except (OSError, RuntimeError):
        return False


def verified_stream_pid(pulse_props, node_props, client_props):
    secure = _canonical_id(client_props.get('pipewire.sec.pid'), 1, 2**31-1)
    if secure is None:
        return None
    sources = (pulse_props, node_props, client_props)
    if client_props.get('client.api') == 'pipewire-pulse':
        if client_props.get('pulse.server.type') != 'unix':
            return None
        # Pulse application's pid is distinct from the authenticated proxy pid.
        # Accept only one agreeing app PID in all three matching objects.
        if any(p.get('pulse.server.type', 'unix') != 'unix'
               or p.get('client.api', 'pipewire-pulse') != 'pipewire-pulse' for p in sources):
            return None
        pids = [_canonical_id(p.get('application.process.id'), 1, 2**31-1) for p in sources]
        if (pids[0] is None or len(set(pids)) != 1 or pids[0] == secure
                or not pipewire_pulse_proxy(secure) or not process_owned_by_user(pids[0])):
            return None
        return pids[0]
    if any(p.get('client.api') == 'pipewire-pulse' or 'pulse.server.type' in p for p in sources):
        return None
    if any('application.process.id' in p and _canonical_id(p['application.process.id'], 1, 2**31-1) != secure for p in sources):
        return None
    return secure


def stream_identity(stream, graph, sinks):
    """Resolve an exact stream identity and observed node/output states."""
    props = stream.get('properties', {})
    if not isinstance(props, dict):
        return None
    serial = _canonical_id(props.get('object.serial'))
    client = _canonical_id(props.get('client.id'))
    index = _canonical_id(stream.get('index'), 0, 2**32-1)
    sink_id = _canonical_id(stream.get('sink'), 0, 2**32-1)
    if None in (serial, client, index, sink_id):
        return None
    outputs = [r for r in sinks if _canonical_id(r.get('index'), 0, 2**32-1) == sink_id]
    nodes_for_stream = [node.get('info', {}) for node in graph
        if node.get('type') == 'PipeWire:Interface:Node'
        and _canonical_id(node.get('info', {}).get('props', {}).get('object.serial')) == serial
        and _canonical_id(node.get('info', {}).get('props', {}).get('client.id')) == client]
    owners = [node.get('info', {}).get('props', {}) for node in graph
        if node.get('type') == 'PipeWire:Interface:Client'
        and _canonical_id(node.get('id')) == client]
    if len(outputs) != 1 or len(nodes_for_stream) != 1 or len(owners) != 1:
        return None
    node = nodes_for_stream[0]
    graph_props = node.get('props', {})
    pid = verified_stream_pid(props, graph_props, owners[0])
    if pid is None:
        return None
    roles = set()
    for source in (props, graph_props):
        if source.get('media.role') not in (None, ''):
            role = unmanaged_role({'properties': source})
            if role is None:  # explicit event/notification/system/unknown, etc.
                return None
            roles.add(role)
    if len(roles) > 1:
        return None
    node_state = str(node.get('state', '')).lower()
    output_state = str(outputs[0].get('state', '')).lower()
    if not roles:
        key = ('stream', serial, pid, 'roleless')
    else:
        role = next(iter(roles))
        key = unmanaged_key({**stream, 'properties': {**props, 'media.role': role}}, pid)
    return (key, node_state, output_state) if key else None


def running_stream_key(stream, graph, sinks):
    """False: known inactive; None: missing/conflicting proof; otherwise a live key.

    Roleless keys require the verified YTM compatibility path in intent_candidate.
    """
    if stream.get('corked') is True or stream.get('mute') is True:
        return False
    if stream.get('corked') is not False or stream.get('mute') is not False:
        return None
    proof = stream_identity(stream, graph, sinks)
    if not proof:
        return None
    key, node_state, output_state = proof
    if node_state in ('idle', 'suspended') or output_state in ('idle', 'suspended'):
        return False
    if node_state != 'running' or output_state != 'running':
        return None
    return key


def valid_media_track(track):
    track_id, _, title = track
    return (isinstance(track_id, str) and track_id.startswith('/')
            and track_id != '/' and not track_id.rstrip('/').endswith('/NoTrack')
            and isinstance(title, str) and bool(title.strip()))


def player_track(bus, target):
    meta = bus.prop(target.owner, 'Metadata')
    return meta.get('mpris:trackid'), meta.get('xesam:url'), meta.get('xesam:title')


def notify(title, body):
    subprocess.run(['notify-send', '-a', 'AirPods Native', '-i', 'audio-headphones-symbolic',
                    title, body], timeout=3, check=False)


CALL = {6, 7, 9}
AVAILABLE = {0, 4, 5}


def player_stream(stream, pid, name):
    """Match MPRIS apps including separate renderer and browser audio processes."""
    if not name.startswith(media.PREFIX):
        return False
    props = stream.get('properties', {})
    if str(props.get('media.role','')).lower() in ('event','notification','phone','communication','game'):
        return False
    if stream_owned_by(stream, pid):
        return True
    child = str(props.get('application.process.id', ''))
    if not child.isdecimal() or not str(pid).isdecimal():
        return False
    try:
        root = Path('/proc') / str(pid)
        for _ in range(6):
            proc = Path('/proc') / child
            if proc.stat().st_uid != root.stat().st_uid:
                return False
            info = (proc/'stat').read_text().rsplit(')',1)[1].split()
            child = info[1]
            if child == str(pid):
                return True
            if child in ('0','1'):
                return False
    except (OSError, IndexError):
        return False
    return False


def voice_transport(rows, device):
    for row in rows.values():
        t = row.get('org.bluez.MediaTransport1', {})
        if t.get('Device') == device and t.get('State') in ('pending', 'active'):
            if t.get('UUID', '').lower().split('-')[0] in {
                    '00001108', '00001112', '0000111e', '0000111f'}:
                return True
    return False


def local_call():
    if any(r['state']=='RUNNING' and not r['name'].endswith('.monitor')
           for r in nodes('sources')):
        return True
    for kind in ('sink-inputs', 'source-outputs'):
        for r in nodes(kind):
            props = r.get('properties', {})
            if str(props.get('media.role','')).lower() in (
                    'phone','call','communication','voice','voip','voicechat'):
                return True
    return False


class Idle:
    def __init__(self):
        self.since = None
        self.last = None
        self.media = False

    def tick(self, now, quiet):
        if self.last is not None and now-self.last > 5:
            self.media = False
        if not quiet or self.last is None or now-self.last > 5:
            self.since = None
        self.last = now
        if not quiet:
            return False
        if self.since is None:
            self.since = now
        if now-self.since < (1.6 if self.media else 120):
            return False
        self.since = None
        return True


def advert(data):
    # The worker verifies ownership before this status can trigger a takeover.
    if len(data)!=27 or bytes(data[:3])!=bytes([7,25,1]):
        return None
    if int.from_bytes(bytes(data[3:5]), 'little') not in (0x2024, 0x2027):
        return None
    return bool(data[5] & 0x0a), data[10] & 15


class CaseOpen:
    """One connection attempt per verified lid edge. Ignore repeated broadcasts."""
    def __init__(self):
        self.counter = None
        self.opened = False
        self.pending = None
        self.last_attempt = None
        self.idle_since = None

    def observe(self, now, data, state):
        in_case = bool(data[5] & 0x44)
        if state != 0:
            self.pending = None
        if not in_case:
            self.pending = None
            return False
        counter = data[8] & 7
        opened = not (data[8] & 8)
        edge = opened and (not self.opened or self.counter != counter)
        self.counter, self.opened = counter, opened
        if not opened:
            self.pending = None
        elif edge and state == 0:
            self.pending = now
        return edge

    def ready(self, now, advert):
        if self.pending is None:
            return False
        age = now-self.pending
        if age>12 or not advert or advert[1] != (False, 0):
            self.pending = None
            return False
        if age<5 or advert[0]-self.pending<5 or now-advert[0]>1.5:
            return False
        self.pending = None
        if self.last_attempt is not None and now-self.last_attempt<10:
            return False
        self.last_attempt = now
        return True


class Session:
    def __init__(self):
        self.bus = media.GioSession()
        self.system = Gio.bus_get_sync(Gio.BusType.SYSTEM)
        self.radio, self.address = (STATE/'automatic-pair').read_text().split()
        self.tag = self.address.replace(':','_')
        self.device = None
        self.idle = Idle()
        self.alerts = set()
        self.epoch = None
        self.previous = None
        self.paused = None
        self.last_advert = None
        self.playing = None
        self.pending_player = None
        self.intent_previous = None
        self.mpris_seen = {}
        self.mpris_play_edges = {}
        self.bus.bus.signal_subscribe(None, PROPS, 'PropertiesChanged', media.OBJ,
            media.IFACE, Gio.DBusSignalFlags.NONE, self.player_changed)
        self.last_sample = None
        self.scanning = None
        self.adapter = None
        self.last_tick = None
        self.release_time = None
        self.codec_checked = None
        self.voice = False
        self.interrupted = None
        self.ring = None
        self.stall = None
        self.phone_busy = False
        self.clear_since = None
        self.scan_after = 0
        self.proximity = subprocess.Popen(
            [str(STATE/'paired-proximity'),'--paired-proximity'], stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,text=True,bufsize=1)
        self.routing = Routing(self.radio)
        self.routing.listen(STATE/'paired-proximity')
        GLib.io_add_watch(self.routing.sock.fileno(), GLib.PRIORITY_DEFAULT,
                          GLib.IO_IN, self.routing_event)
        self.last_match = 0
        self.announced = False
        self.case = CaseOpen()
        self.last_popup = 0
        self.system.signal_subscribe(media.DBUS,media.DBUS,'NameOwnerChanged',
            '/org/freedesktop/DBus',BLUE,Gio.DBusSignalFlags.NONE,self.bluez_changed)
        self.system.signal_subscribe(BLUE, 'org.freedesktop.DBus.ObjectManager',
            'InterfacesAdded',None,None,Gio.DBusSignalFlags.NONE,self.added)
        self.system.signal_subscribe(BLUE, PROPS, 'PropertiesChanged', None, DEVICE,
                                     Gio.DBusSignalFlags.NONE, self.changed)

        interface = Gio.DBusNodeInfo.new_for_xml("""
          <node><interface name="org.airpodsnative.Output1">
          <method name="SelectAirPods"><arg direction="out" type="s"/></method>
          <method name="SelectMonitor"><arg direction="out" type="s"/></method>
          </interface></node>""").interfaces[0]
        self.bus.bus.register_object('/org/airpodsnative/Output1',interface,self.select_output,None,None)
        self.output_owner = Gio.bus_own_name_on_connection(self.bus.bus,'org.airpodsnative.Output1',
                              Gio.BusNameOwnerFlags.NONE,None,None)

    def select_output(self, bus, sender, path, iface, method, args, invocation):
        result = 'unavailable'
        try:
            if self.bus.owner('org.gnome.Shell')==sender:
                if method=='SelectAirPods':
                    result = self.choose_pods()
                elif method=='SelectMonitor':
                    monitors=[r for r in nodes('sinks') if r['name'].startswith('alsa_output.')
                              and 'EA294WMi' in r.get('description','')]
                    if len(monitors)==1:
                        result = self.set_output(monitors[0]['name'])
            else:
                result = 'denied'
        except GLib.Error as exc:
            print('Output request failed:', Gio.DBusError.get_remote_error(exc),flush=True)
        except (ValueError,KeyError,OSError,subprocess.SubprocessError) as exc:
            print('Output request failed:',type(exc).__name__,flush=True)
        print('Tray',method,result,flush=True)
        invocation.return_value(GLib.Variant('(s)',(result,)))

    def set_output(self, name):
        self.idle=Idle()
        self.paused=None
        audio('set-default-sink',name)
        for _ in range(10):
            if audio('get-default-sink')==name:
                return 'ok'
            time.sleep(.12)
        return 'route'

    def choose_pods(self):
        self.case.idle_since = self.case.pending = None
        connected, resolved = self.pair()
        if connected is None:
            return 'unavailable'
        if self.blocked() or self.interrupted:
            return 'busy'
        if connected and not resolved and self.half_linked():
            self.drop_half_link()
            connected = False
        if not connected:
            # A deliberate click can bootstrap the paired device before LE enrollment.
            # Automatic takeover still requires a fresh, verified advertisement.
            if (self.last_advert and self.last_advert[1][1] in CALL
                    and not self.call_denied(time.monotonic(), self.last_advert[1][1])):
                return 'busy'
            self.scan(False)
            self.scan_after = 0
            self.call(self.device,DEVICE,'Connect',12000)
        for _ in range(25):
            sinks=[r for r in nodes('sinks') if r['name'].upper().startswith('BLUEZ_OUTPUT.'+self.tag+'.')]
            if len(sinks)==1 and self.pair()==(True,True):
                if self.blocked():
                    return 'busy'
                return self.set_output(sinks[0]['name'])
            time.sleep(.2)
        return 'route'

    def half_linked(self):
        """Connected without services: BlueZ stays so after a failed handover, and then
        the control session and the output wait for ever. Never cut live sound."""
        if self.blocked() or self.ring or self.interrupted or self.pair() != (True, False):
            return False
        sink = self.airpods_sink()
        return not sink or not any(r.get('sink') == sink.get('index') and r.get('corked') is False
                                   for r in nodes('sink-inputs'))

    def drop_half_link(self):
        print('AirPods are linked without services, linking them again', flush=True)
        self.relinked_half = time.monotonic()
        self.half_since = None
        self.last_advert = None
        self.call(self.device, DEVICE, 'Disconnect', 12000)
        time.sleep(1)

    half_since = None
    relinked_half = -600

    def heal_half_link(self, now, connected, resolved):
        if not connected or resolved:
            self.half_since = None
            return False
        self.half_since = self.half_since or now
        if now-self.half_since < 30 or now-self.relinked_half < 600 or not self.half_linked():
            return False
        self.drop_half_link()
        self.scan(False)
        self.scan_after = 0
        self.call(self.device, DEVICE, 'Connect', 12000)
        return True

    def call(self, path, iface, method, timeout=2000):
        return self.system.call_sync(BLUE, path, iface, method, None, None,
            Gio.DBusCallFlags.NO_AUTO_START, timeout, None).unpack()

    def managed_rows(self):
        """BlueZ objects except other devices.

        Unpacking every device seen nearby took most of this service's time.
        """
        reply = self.system.call_sync(BLUE, '/', 'org.freedesktop.DBus.ObjectManager',
            'GetManagedObjects', None, None, Gio.DBusCallFlags.NO_AUTO_START, 2000, None)
        objects = reply.get_child_value(0)
        rows, skipped = {}, []
        for i in range(objects.n_children()):
            entry = objects.get_child_value(i)
            path = entry.get_child_value(0).get_string()
            if any(path.startswith(other) for other in skipped):
                continue
            faces = entry.get_child_value(1)
            device = faces.lookup_value(DEVICE, None)
            if device is not None:
                address = device.lookup_value('Address', None)
                if address is None or address.get_string() != self.address:
                    skipped.append(path+'/')
                    continue
            rows[path] = faces.unpack()
        return rows

    def pair(self):
        rows = self.managed_rows()
        for path, row in rows.items():
            dev = row.get(DEVICE,{})
            adapter = rows.get(dev.get('Adapter'),{}).get(ADAPTER,{})
            if (dev.get('Address')==self.address and dev.get('Paired') and not dev.get('Blocked',True)
                    and adapter.get('Address')==self.radio and adapter.get('Powered')):
                self.adapter = dev["Adapter"]
                self.device = path
                self.voice = voice_transport(rows, path)
                return dev.get('Connected'), dev.get('ServicesResolved')
        self.device = None
        self.last_advert = self.playing = None
        return None, False

    def scan(self, wanted):
        if self.scanning and (not wanted or self.adapter!=self.scanning):
            path, self.scanning = self.scanning, None
            self.call(path,ADAPTER,'StopDiscovery')
        if wanted and not self.scanning and time.monotonic()>=self.scan_after:
            self.scan_after = time.monotonic()+30
            filters = {'Transport': GLib.Variant('s','le'), 'DuplicateData': GLib.Variant('b',True)}
            self.system.call_sync(BLUE,self.adapter,ADAPTER,'SetDiscoveryFilter',
                GLib.Variant('(a{sv})',(filters,)),None,Gio.DBusCallFlags.NO_AUTO_START,2000,None)
            self.call(self.adapter,ADAPTER,'StartDiscovery')
            self.scanning = self.adapter

    def routing_event(self, fd, condition):
        try:
            event = self.routing.receive()
            self.observe_borrow(time.monotonic())
            group = 'hosts' if event in ('two hosts', 'local only', 'unconfirmed hosts') else 'activity'
            if event and event != self.routing.last_events.get(group):
                self.routing.last_events[group] = event
                print('Smart Routing:', event, flush=True)
            if event == 'route request':
                self.yield_media(event)
            elif self.routing.remote_started(event):
                self.yield_media('remote playback')
            if event == 'remote playback':
                self.expect_stall(time.monotonic())
        except (GLib.Error, media.Guard, ValueError, KeyError, OSError, subprocess.SubprocessError) as exc:
            print('Routing report skipped', type(exc).__name__, flush=True)
        return True

    def stalled_player(self):
        """Player whose audio another host has just taken from the AirPods.

        Browsers set no media.role, so current_media() cannot name them. Pausing
        is allowed only while our output is no longer running, so audio that is
        still flowing is never cut off.
        """
        sink = self.airpods_sink()
        if not sink or sink.get('state') == 'RUNNING':
            return
        return self.airpods_player(sink)

    def airpods_player(self, sink):
        """The single MPRIS player behind the single live stream on the AirPods."""
        rows = [r for r in nodes('sink-inputs') if r.get('corked') is False
                and r.get('mute') is False and r.get('sink') == sink.get('index')]
        if len(rows) != 1:
            return
        targets = self.observe_intent_targets()
        if not targets:
            return
        graph = json.loads(subprocess.check_output(['pw-dump'], timeout=2))
        proof = stream_identity(rows[0], graph, [sink])
        if not proof or proof[0][3] not in ('roleless', 'music', 'video', 'movie'):
            return
        matching = [t for t in targets if t.state == 'Playing' and proof[0][2] == _canonical_id(
            self.bus.call(media.DBUS, '/org/freedesktop/DBus', media.DBUS,
                          'GetConnectionUnixProcessID', '(s)', (t.owner,))[0], 1, 2**31-1)]
        if len(matching) == 1 and self.bus.owner(matching[0].name) == matching[0].owner:
            return matching[0]

    def expect_stall(self, now):
        """Remember who was playing when another host took the AirPods.

        Our output leaves RUNNING a moment after this report, so the pause is
        retried from tick() for a few seconds.
        """
        owners = {t.owner for t in self.observe_intent_targets() or () if t.state == 'Playing'}
        self.stall = (now+8, owners) if owners else None

    stall = None

    def pause_stalled(self, now):
        if not self.stall:
            return
        until, owners = self.stall
        if (now > until or self.routing.source != (self.routing.peer, 2) or self.routing.peer is None
                or self.ring or self.blocked() or self.pair() != (True, True)):
            self.stall = None
            return
        # A player that stopped since the report may have been restarted by the user.
        owners &= {t.owner for t in self.observe_intent_targets() or () if t.state == 'Playing'}
        target = self.stalled_player()
        if target and target.owner in owners:
            media.apply(self.bus, 'pause', target.name, target.owner)
            self.note_paused(target, time.monotonic())
            self.stall = None
            print('Paused player after another device took the AirPods', flush=True)

    seen = call_ticket = call_over = None
    resume_until = 0

    def remember_player(self, now):
        source = self.routing.source
        if not source or source[0] != self.routing.local:
            return
        sink = self.airpods_sink()
        target = sink and self.airpods_player(sink)
        if target:
            self.seen = now, target, player_track(self.bus, target)

    def call_watch(self, now):
        """Pause the browser or player a phone call interrupted; resume it afterwards.

        The call is what the AirPods themselves report (peer, state 1).
        """
        in_call = bool(self.routing.peer) and self.routing.source == (self.routing.peer, 1)
        if in_call:
            self.call_over = None
            seen, self.seen = self.seen, None
            if self.call_ticket or not seen or now-seen[0] > 3:
                return
            _, target, track = seen
            if self.bus.owner(target.name) != target.owner or player_track(self.bus, target) != track:
                return
            if self.bus.prop(target.owner, 'PlaybackStatus') == 'Playing':
                media.apply(self.bus, 'pause', target.name, target.owner)
            self.call_ticket = now+7200, target, track
            print('Phone call: holding the interrupted player', flush=True)
            return
        if not self.call_ticket:
            return
        expires, target, track = self.call_ticket
        if (now > expires or self.bus.owner(target.name) != target.owner
                or player_track(self.bus, target) != track
                or self.bus.prop(target.owner, 'PlaybackStatus') != 'Paused'):
            self.call_ticket = self.call_over = None  # the user moved on
            return
        self.call_over = self.call_over or now
        if now-self.call_over < 3:
            return
        self.call_ticket = self.call_over = None  # one attempt only
        if self.voice or local_call() or self.pair() != (True, True):
            return
        self.resume_until = now+5
        self.publish_hold()
        media.apply(self.bus, 'play', target.name, target.owner)
        print('Phone call ended: resumed the interrupted player', flush=True)

    def browser_media(self):
        """Browsers carry no media.role, so current_media() cannot name them."""
        sink = self.airpods_sink()
        target = sink and self.airpods_player(sink)
        return (target, player_track(self.bus, target)) if target else None

    # A notification or charging chime on another host borrows the AirPods for
    # a moment. Longer playback there is the user's own choice and stays.
    BORROW_S = 20
    borrowed = None
    ours_at = -10

    def observe_borrow(self, now):
        source = self.routing.source
        if not source:
            return
        if source == (self.routing.local, 2):
            self.ours_at = now
        elif self.routing.peer and source == (self.routing.peer, 2):
            if not self.borrowed and now-self.ours_at < 3:
                self.borrowed = {'at': now, 'idle': None, 'paused': None, 'seen': True}
            elif self.borrowed:
                self.borrowed['seen'] = True

    def note_paused(self, target, now):
        if not self.borrowed and now-self.ours_at < 3:
            self.borrowed = {'at': now, 'idle': None, 'paused': None, 'seen': False}
        if self.borrowed:
            self.borrowed['paused'] = target, player_track(self.bus, target)

    def return_borrowed(self, now):
        self.observe_borrow(now)
        loan, source = self.borrowed, self.routing.source
        if not loan or not source:
            return
        address, state = source
        if (now-loan['at'] > self.BORROW_S or state == 1
                or (loan['seen'] and source == (self.routing.local, 2))):
            self.borrowed = None
            return
        if state != 0:
            loan['idle'] = None
            return
        loan['idle'] = loan['idle'] or now
        if now-loan['idle'] < .5:
            return
        self.borrowed = None  # one attempt only
        if (self.ring or self.blocked() or self.pair() != (True, True)
                or self.other_output_chosen()):
            return
        sink = self.airpods_sink()
        live = bool(sink) and any(r.get('sink') == sink.get('index') and r.get('corked') is False
                                  and r.get('mute') is False for r in nodes('sink-inputs'))
        resume = None
        if loan['paused']:
            target, track = loan['paused']
            if (self.bus.owner(target.name) == target.owner and player_track(self.bus, target) == track
                    and self.bus.prop(target.owner, 'PlaybackStatus') == 'Paused'):
                resume = target
        if not live and not resume:
            return
        print('Short sound on another device ended: taking the AirPods back', flush=True)
        self.claimed_at = now
        self.routing.command(self.bus, True)
        if resume:
            self.resume_until = now+5
            self.publish_hold()
            media.apply(self.bus, 'play', resume.name, resume.owner)
        # The pods confirm ownership within about 200 ms of the request.
        GLib.timeout_add(500, self.restart_output)

    claimed_at = -5
    pinned = False
    was_other = None
    chosen_checked = -1

    def watch_choice(self, now):
        """Pin the AirPods to Fedora when the user switches the output to them.

        Only a change from another output counts: the AirPods staying the default
        is the normal state. Another output or putting them away ends the pin.
        """
        if now-self.chosen_checked < 1:
            return
        self.chosen_checked = now
        other = self.other_output_chosen()
        connected = self.pair()[0] is True
        if self.pinned and (other or not connected):
            self.pinned = False
            print('AirPods unpinned from Fedora', flush=True)
        elif self.was_other and not other and connected:
            self.pinned = True
            print('AirPods chosen by hand: pinned to Fedora', flush=True)
        self.was_other = other

    def keep_local_call(self, now):
        """A conversation on Fedora, or a manual choice, outranks playback elsewhere.

        A call on the other host (source state 1) still wins.
        """
        if (not self.routing.peer or self.routing.source != (self.routing.peer, 2)
                or now-self.claimed_at < 2 or self.pair() != (True, True)):
            return
        if not self.pinned:
            if not local_call():
                return
            sink = self.airpods_sink()
            if not sink or not any(r.get('sink') == sink.get('index') and r.get('corked') is False
                                   for r in nodes('sink-inputs')):
                return  # the conversation plays somewhere else
        self.claimed_at = now
        print('Taking the AirPods back to Fedora', flush=True)
        self.routing.command(self.bus, True)
        # Restart our stream only after the pods have had time to hand it over;
        # restarted at once it runs but stays silent.
        GLib.timeout_add(1200, self.restart_output)

    def restart_output(self, flag='1'):
        sink = self.airpods_sink()
        if sink:
            subprocess.run(['pactl', 'suspend-sink', sink['name'], flag],
                           stderr=subprocess.DEVNULL, timeout=2, check=False)
            if flag == '1':
                GLib.timeout_add(300, self.restart_output, '0')
            else:
                # an errored output stays asleep until a new link: feed it silence
                subprocess.Popen(['timeout', '1', 'pw-play', '--raw', '--format=s16',
                    '--rate=48000', '--channels=2', '--target', sink['name'],
                    '-P', '{ media.role = Communication }', '/dev/zero'],
                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return False

    def yield_media(self, event):
        if self.interrupted or self.ring or self.pair() != (True, True) or self.blocked():
            return
        if not self.routing.ready(time.monotonic()):
            return
        selected = self.current_media()
        if selected:
            target, _ = selected
            media.apply(self.bus, 'pause', target.name, target.owner)
            self.note_paused(target, time.monotonic())
        elif target := self.stalled_player():
            media.apply(self.bus, 'pause', target.name, target.owner)
            self.note_paused(target, time.monotonic())
            print('Paused player after another device took the AirPods', flush=True)
        elif not self.quiet():
            return
        self.case.pending = self.case.idle_since = None
        self.playing = self.pending_player = None
        self.routing.last_playing = None
        if event == 'route request' and self.pair() == (True, True) and not self.blocked():
            if self.routing.source != (self.routing.peer, 2):
                self.routing.command(self.bus, False)

    def reset_intent(self):
        self.intent_previous = None
        self.mpris_seen = {}
        self.mpris_play_edges = {}
        self.pending_player = None
        self.playing = None
        self.routing.last_playing = None

    def confirm_intent(self, candidate, now):
        """Require known silence followed by the same verified live stream twice."""
        previous = self.intent_previous
        pending, self.pending_player = self.pending_player, None
        if candidate is None:
            self.reset_intent()
            return None
        if candidate is False:
            self.intent_previous = False
            self.playing = self.routing.last_playing = False
            return None
        key, _, target, _, _ = candidate
        self.intent_previous = key
        self.playing = self.routing.last_playing = True
        dwell = .06 if target else .25
        if previous is False:
            self.pending_player = (key, now)
            GLib.timeout_add(75 if target else 300, self.check_play)
            return None
        if not pending or previous != key or pending[0] != key or not 0 <= now-pending[1] <= 2:
            return None
        if now-pending[1] < dwell:
            self.pending_player = pending
            GLib.timeout_add(75 if target else 300, self.check_play)
            return None
        if key[3] == 'roleless':
            edge = self.mpris_play_edges.pop(target.owner, None) if target else None
            if edge is None or not 0 <= time.monotonic()-edge <= 2:
                return None
        return candidate

    def observe_intent_targets(self):
        targets = media.list_targets(self.bus,(GLib.Error,))
        stamp = time.monotonic()
        states = {}
        for target in targets:
            if self.bus.owner(target.name) != target.owner:
                return None
            if target.state == 'Playing' and self.mpris_seen.get(target.owner) in ('Paused', 'Stopped'):
                self.mpris_play_edges[target.owner] = stamp
            states[target.owner] = target.state
        self.mpris_seen = states
        self.mpris_play_edges = {owner: edge for owner, edge in self.mpris_play_edges.items()
                                 if states.get(owner) == 'Playing' and 0 <= stamp-edge <= 2}
        return targets

    def intent_candidate(self, expected_output=None, *, airpods_only=False):
        """One conservative snapshot: Pulse stream/sink, graph identity and MPRIS owner."""
        targets = self.observe_intent_targets()
        if targets is None:
            return None
        rows = nodes('sink-inputs')
        live = [r for r in rows if r.get('corked') is not True and r.get('mute') is not True]
        if not live:
            return False
        sinks = nodes('sinks')
        if airpods_only:
            expected = [r for r in sinks if self.is_airpods_sink(r)]
        else:
            expected_output = expected_output if expected_output is not None else audio('get-default-sink')
            expected = [r for r in sinks if r.get('name') == expected_output]
        if len(expected) != 1:
            return None
        graph = json.loads(subprocess.check_output(['pw-dump'], timeout=2))
        found = []
        for row in live:
            key = running_stream_key(row, graph, sinks)
            if key is False:
                continue
            # Never infer a fresh activation from unavailable/ambiguous capture evidence.
            if key is None or row.get('sink') != expected[0].get('index'):
                return None
            found.append((key, row))
        if not found:
            return False
        if len(found) != 1:
            return None
        key, row = found[0]
        pid = key[2]
        matching = []
        for target in targets:
            target_pid = self.bus.call(media.DBUS,'/org/freedesktop/DBus',media.DBUS,
                                       'GetConnectionUnixProcessID','(s)',(target.owner,))[0]
            if self.bus.owner(target.name) != target.owner:
                return None
            if _canonical_id(target_pid, 1, 2**31-1) == pid:
                matching.append(target)
        if matching:
            if len(matching) != 1 or matching[0].state != 'Playing' or key[3] == 'game':
                return None
            target = matching[0]
            track = player_track(self.bus, target)
            if not valid_media_track(track) or self.bus.owner(target.name) != target.owner:
                return None
            if key[3] == 'roleless' and (target.name != 'org.mpris.MediaPlayer2.ytm_rs' or len(live) != 1):
                return None
            key = (*key, target.owner, track[0])
        else:
            # A playing MPRIS owner with a different PID is not proof for this stream.
            if key[3] == 'roleless' or any(t.state == 'Playing' for t in targets):
                return None
            target = None
        return key, row, target, pid, len(live) == 1

    def local_play_edge(self):
        if (not self.routing.ready(time.monotonic()) or self.paused or self.interrupted
                or self.ring or self.blocked() or self.pair() != (True, True)):
            self.reset_intent()
            return
        confirmed = self.confirm_intent(self.intent_candidate(airpods_only=True), time.monotonic())
        if not confirmed or self.routing.source == (self.routing.local, 2):
            return
        if (not self.blocked() and self.pair() == (True, True)
                and self.routing.ready(time.monotonic())):
            self.routing.command(self.bus, True)

    def bluez_changed(self,*args):
        self.routing.reset()
        self.reset_intent()
        self.interrupted = self.ring = None
        self.case = CaseOpen()
        self.scanning = self.last_advert = self.playing = None
        self.paused = self.previous = None
        self.scan_after = 0
        self.idle = Idle()

    def added(self,bus,sender,path,iface,signal,args):
        obj, interfaces = args.unpack()
        self.advertisement(obj,interfaces.get(DEVICE,{}))

    def changed(self,bus,sender,path,iface,signal,args):
        _, fields, invalid = args.unpack()
        if path==self.device and fields.get('Connected') is False:
            self.routing.reset()
        if path==self.device and ('Connected' in fields or 'ManufacturerData' in invalid):
            self.reset_intent()
            self.codec_checked = None
            self.last_advert = None
            self.playing = None
            self.idle = Idle()
        self.advertisement(path,fields)

    def advertisement(self,path,fields):
        if not self.scanning or not path.startswith(self.scanning+'/dev_'):
            return
        data = fields.get('ManufacturerData',{}).get(76,[])
        info = advert(data)
        if info is None:
            return
        address = path.rsplit('dev_',1)[1].replace('_',':')
        if len(address)!=17:
            return
        self.proximity.stdin.write(json.dumps([address,list(data)])+'\n')
        self.proximity.stdin.flush()
        if not select.select([self.proximity.stdout],[],[],.25)[0]:
            self.proximity.kill()
            return
        reading = self.proximity.stdout.readline()
        if not reading:
            return
        levels = json.loads(reading)
        if levels is None:
            return
        now = time.monotonic()
        if now-self.last_match>5:
            print('Recognised paired AirPods nearby',flush=True)
        self.last_match = now
        self.observe_activity(now, info)
        show = self.case.observe(now,data,info[1])
        self.battery([{'component':key,'percent':level[0],
                       'indicator':'charging' if level[1] else 'no-indicator'}
                      for key,level in zip(('left','right','case'),levels) if level],show)

    def observe_activity(self, now, info):
        previous = self.last_advert
        self.last_advert = now, info
        state = info[1]
        if state == 7 and not self.phone_busy:
            self.ring = now
            print('Incoming ring advertised by AirPods',flush=True)
        if state != 7:
            self.ring = None
        if self.interrupted and (not info[0] or state not in (4,6,7,9)):
            self.interrupted = None
        in_call = state in CALL and not self.call_denied(now, state)
        if in_call:
            self.reset_intent()
            if not self.phone_busy:
                print('AirPods call detected, handoff locked', flush=True)
            self.phone_busy = True
            self.playing = None
            self.idle = Idle()
        if in_call or self.peer_calling(now):
            self.clear_since = None
        elif self.phone_busy:
            # Only a call may keep the lock. The pods also send codes we cannot name
            # (8 for hours after a call); those just need a longer quiet stretch.
            if self.clear_since is None or not previous or now-previous[0]>4:
                self.clear_since = now
            elif now-self.clear_since >= (2 if state in AVAILABLE else 10):
                self.phone_busy = False
                self.clear_since = None
                print('AirPods call ended, handoff unlocked', flush=True)

    def call_denied(self, now, state):
        """The adverts say 6 or 9 during plain playback from this computer too. While
        the control link is alive its audio source report decides. A ring always counts."""
        return (state != 7 and bool(self.routing.source) and self.routing.source[1] != 1
                and self.link_quiet(now) <= 45)

    def peer_calling(self, now):
        """The pods themselves report a call on the other host, and the report is fresh."""
        return bool(self.routing.peer and self.routing.source == (self.routing.peer, 1)
                    and self.link_quiet(now) <= 45)

    def expire_call_lock(self, now):
        """Adverts are rare: do not wait for one to say a (possibly false) call ended."""
        if (self.phone_busy and (not self.last_advert or now-self.last_advert[0] > 10)
                and not self.peer_calling(now)):
            self.phone_busy = False
            self.clear_since = None
            print('AirPods call lock expired', flush=True)

    def blocked(self):
        return self.phone_busy or self.voice or local_call()

    def prefer_aac(self):
        outputs = [s for s in nodes('sinks') if self.tag in s['name'].upper()]
        if len(outputs)!=1:
            return False
        props = outputs[0]['properties']
        codec = props.get('api.bluez5.codec', props.get('bluetooth.codec','')).lower()
        if codec == 'aac':
            print('AirPods A2DP AAC confirmed',flush=True)
            return True
        for card in nodes('cards'):
            if (card['name'].upper() != 'BLUEZ_CARD.'+self.tag
                    or not card['active_profile'].startswith('a2dp-sink')):
                continue
            for name, profile in card['profiles'].items():
                if (name in ('a2dp-sink-aac','a2dp-sink')
                        and (name.endswith('-aac') or 'AAC' in profile.get('description','').upper())
                        and profile.get('available') not in (False,'no')
                        and name != card['active_profile']):
                    if self.blocked() or self.pair()!=(True,True):
                        return False
                    audio('set-card-profile',card['name'],name)
                    print('Requested AirPods A2DP AAC',flush=True)
                    return True
            print('AAC not confirmed, retaining current A2DP codec',flush=True)
            return True
        return False

    def is_airpods_sink(self, sink):
        return str(sink.get('name', '')).upper().startswith('BLUEZ_OUTPUT.'+self.tag.upper()+'.')

    def airpods_sink(self):
        sinks = [s for s in nodes('sinks') if self.is_airpods_sink(s)]
        return sinks[0] if len(sinks) == 1 else None

    def route(self, previous_output=None, target=None):
        sinks = [s for s in nodes('sinks') if self.tag in s['name'].upper()]
        if len(sinks)!=1:
            return None
        sink = sinks[0]
        selected = audio('get-default-sink')
        if selected==sink['name']:
            return sink
        if previous_output is None or previous_output!=selected or self.pair()!=(True,True):
            return None
        streams = [row for row in nodes('sink-inputs') if not row.get('corked', False)]
        if streams and not (target and target.name.startswith(media.PREFIX)
                            and self.bus.owner(target.name) == target.owner
                            and self.paused_music(streams, target.name)):
            return None
        self.was_other = False  # our own switch is not the user's choice
        audio('set-default-sink',sink['name'])
        return sink if audio('get-default-sink')==sink['name'] else None

    def paused_music(self, streams, name='org.mpris.MediaPlayer2.ytm_rs'):
        if len(streams)!=1:
            return False
        if name not in self.bus.names():
            return False
        player = media.inspect(self.bus,name)
        if player.state!='Paused':
            return False
        pid = self.bus.call(media.DBUS,'/org/freedesktop/DBus',media.DBUS,
                            'GetConnectionUnixProcessID','(s)',(player.owner,))[0]
        return player_stream(streams[0],pid,name) and self.bus.owner(name)==player.owner

    def quiet(self):
        sink = self.airpods_sink()
        if not sink:
            self.idle = Idle()
            return False
        if self.blocked():
            return False
        streams = [r for r in nodes('sink-inputs') if not r.get('corked',False) and r['sink']==sink['index']]
        if streams:
            if self.paused_music(streams):
                return True
            roles = {str(r.get('properties',{}).get('media.role','')).lower() for r in streams}
            if sink['state']=='RUNNING' and (roles & {'music','video','movie'} or self.players()):
                self.idle.media = True
            return False
        return sink['state'] in ('IDLE','SUSPENDED')

    def players(self):
        return [p for p in media.list_targets(self.bus,(GLib.Error,)) if p.state=='Playing']

    def current_media(self, *, include_key=False):
        candidate = self.intent_candidate(airpods_only=True)
        if not candidate or candidate[2] is None:
            return
        key, _, target, _, _ = candidate
        track = player_track(self.bus, target)
        if not valid_media_track(track) or track[0] != key[-1] or self.bus.owner(target.name) != target.owner:
            return
        return (target, track, key) if include_key else (target, track)

    def incoming(self, now):
        # Only a new ring may release local media. Never release an active call.
        ring, self.ring = self.ring, None
        if (ring is None or now-ring>3 or self.voice or local_call() or self.paused
                or not self.last_advert or self.last_advert[1]!=(True,7)):
            return
        selected = self.current_media(include_key=True)
        if not selected or self.pair()!=(True,True) or self.voice or local_call():
            return
        target, track, key = selected
        if time.monotonic()-ring>3:
            return
        media.apply(self.bus,'pause',target.name,target.owner)
        if self.voice or local_call() or self.players():
            return
        self.release('incoming ring')
        # Recovery authority belongs only to this verified, interrupted stream.
        self.interrupted = target, track, now+7200, audio('get-default-sink'), key

    def interrupted_player_valid(self, ticket):
        target, track, _, _, key = ticket
        if (not isinstance(track, tuple) or len(track) != 3 or not valid_media_track(track)
                or not isinstance(key, tuple) or len(key) != 6 or key[-2:] != (target.owner, track[0])
                or self.voice or local_call() or self.players()
                or self.bus.owner(target.name) != target.owner
                or player_track(self.bus, target) != track
                or self.bus.prop(target.owner, 'PlaybackStatus') != 'Paused'):
            return False
        pid = self.bus.call(media.DBUS, '/org/freedesktop/DBus', media.DBUS,
                            'GetConnectionUnixProcessID', '(s)', (target.owner,))[0]
        return _canonical_id(pid, 1, 2**31-1) == key[2]

    def paused_interrupted_route(self, ticket):
        """Verify the same original paused stream and the exact current paired sink."""
        sinks = nodes('sinks')
        paired = [row for row in sinks if self.is_airpods_sink(row)]
        rows = nodes('sink-inputs')
        if len(paired) != 1 or not rows or any(row.get('corked') is not True for row in rows):
            return None
        graph = json.loads(subprocess.check_output(['pw-dump'], timeout=2))
        expected_key = ticket[4][:4]
        matches = []
        for row in rows:
            proof = stream_identity(row, graph, sinks)
            if proof and proof[0] == expected_key and proof[1] in ('idle','suspended','running'):
                matches.append(row)
        if len(matches) != 1:
            return None
        return matches[0], paired[0]

    def resume_interrupted(self, ticket, *, allow_move=False):
        if (self.pair() != (True,True) or self.blocked() or self.ring
                or not self.interrupted_player_valid(ticket)):
            return False
        route = self.paused_interrupted_route(ticket)
        if not route:
            return False
        row, sink = route
        target_sink = _canonical_id(sink.get('index'), 0, 2**32-1)
        same_sink = _canonical_id(row.get('sink'), 0, 2**32-1) == target_sink
        if target_sink is None:
            return False
        if not same_sink:
            # Only the recovery initiated after confirmed hangup may retarget its
            # original, still corked stream. Never change system default output.
            if (not allow_move or audio('get-default-sink') not in (ticket[3], sink['name'])
                    or self.pair() != (True,True) or self.blocked() or self.ring
                    or not self.interrupted_player_valid(ticket)):
                return False
            index = _canonical_id(row.get('index'), 0, 2**32-1)
            if index is None:
                return False
            audio('move-sink-input', index, sink['name'])
        # Verify the actual post-move route (or unchanged paired route) again
        # before asking the unique owner to Play. Fail closed if recreated/absent.
        route = self.paused_interrupted_route(ticket)
        if (not route or self.pair() != (True,True) or self.blocked() or self.ring
                or not self.interrupted_player_valid(ticket)
                or _canonical_id(route[0].get('sink'), 0, 2**32-1) != target_sink
                or _canonical_id(route[1].get('index'), 0, 2**32-1) != target_sink
                or route[1]['name'] != sink['name']):
            return False
        target = ticket[0]
        media.apply(self.bus, 'play', target.name, target.owner)
        print('Resumed interrupted player on AirPods', flush=True)
        return True

    def connect_player(self, ticket):
        # One-use recovery only; no automatic MPRIS Play fallback calls this.
        if (self.pair()[0] is not False or self.blocked() or self.ring
                or not self.interrupted_player_valid(ticket)
                or audio('get-default-sink') != ticket[3]
                or any(row.get('corked') is not True for row in nodes('sink-inputs'))):
            return
        self.last_advert = None
        try:
            self.scan(False)
            self.scan_after = 0
            self.call(self.device, DEVICE, 'Connect', 15000)
        except GLib.Error:
            notify('AirPods Pro', 'Не удалось подключить наушники. Воспроизведение приостановлено.')
            return
        deadline = time.monotonic()+6
        for _ in range(76):
            if time.monotonic() >= deadline or self.blocked() or self.ring:
                return
            if self.pair() == (True,True) and self.resume_interrupted(ticket, allow_move=True):
                return
            time.sleep(.08)
        notify('AirPods Pro', 'Проверь выход звука. Воспроизведение приостановлено.')

    def return_after_call(self, now, connected, resolved):
        ticket = self.interrupted
        if (not isinstance(ticket, tuple) or len(ticket) != 5 or connected is None
                or now > ticket[2] or not self.interrupted_player_valid(ticket)):
            self.interrupted = None
            return
        if self.phone_busy:
            return
        self.interrupted = None  # consumed exactly once after hangup
        if (not self.last_advert or now-self.last_advert[0] > 3
                or self.last_advert[1] != (True,4) or self.blocked() or self.ring):
            return
        if connected and resolved:
            self.resume_interrupted(ticket)
        elif not connected and audio('get-default-sink') == ticket[3]:
            print('Call ended, returning to interrupted media', flush=True)
            self.connect_player(ticket)

    def wear(self, count):
        if count is None or count==self.previous:
            return
        prev, self.previous = self.previous, count
        self.last_wear = count
        print('In ear:',count,flush=True)
        if prev is None:
            return
        if count < prev and not self.paused:
            selected = self.current_media() or self.browser_media()
            if not selected:
                return
            target, track = selected
            media.apply(self.bus,'pause',target.name,target.owner)
            self.paused = target, track, prev, time.monotonic()+90
            print('Paused own player',flush=True)
        elif self.paused and count>=self.paused[2]:
            target, track, _, until = self.paused
            self.paused = None
            if (time.monotonic()<until and self.airpods_sink() and self.pair()==(True,True)
                    and not self.blocked() and not self.players()
                    and self.bus.owner(target.name)==target.owner and player_track(self.bus,target)==track):
                media.apply(self.bus,'play',target.name,target.owner)
                print('Resumed own player',flush=True)

    def process(self, status):
        epoch = status.get('lease_epoch')
        if self.epoch!=epoch:
            self.previous = self.paused = self.last_sample = None
            self.epoch = epoch
        sample = status.get('provider_readback')
        if not sample or sample['epoch']!=epoch or self.last_sample==sample['sample']:
            return
        self.last_sample = sample['sample']
        self.wear(sample['wear']['count'])
        rows = sample['battery']
        if rows:
            self.battery(rows,not self.announced)
            self.announced = True

    def battery(self, rows, show=False):
        labels = {'left':'Л', 'right':'П', 'case':'Кейс'}
        levels = {}
        low = {}
        for row in rows:
            key, level = row['component'], row['percent']
            if key not in labels or type(level) is not int or not 0 <= level <= 100:
                continue
            levels[key] = level
            if level > 25:
                self.alerts.discard(key)
            if level <= 20 and key not in self.alerts and row['indicator'] != 'charging':
                low[key] = level
        now = time.monotonic()
        if not levels or not (low or (show and now-self.last_popup > 15)):
            return
        self.last_popup = now
        self.alerts.update(low)
        values = low or levels
        label = ' · '.join(f'{text} {values[key]}%' for key,text in labels.items() if key in values)
        if low:
            label = 'Низкий заряд · ' + label
        buds = [values[key] for key in ('left','right') if key in values]
        percent = min(buds or values.values())
        try:
            available = self.bus.call(media.DBUS,'/org/freedesktop/DBus',media.DBUS,
                                      'NameHasOwner','(s)',('org.airpodsnative.BatteryOSD1',))[0]
            if available is True:
                self.bus.bus.emit_signal(None,'/org/airpodsnative/Output1',
                    'org.airpodsnative.Output1','BatteryLevel',GLib.Variant('(si)',(label,percent)))
                return
        except GLib.Error:
            pass
        notify('AirPods Pro', label)

    def status(self):
        return json.loads(self.bus.call(SERVICE,'/org/airpodsnative/Handoff1',HAND,'GetStatus')[0])

    def release(self, reason):
        self.call(self.device,DEVICE,'Disconnect',12000)
        self.release_time = time.monotonic()
        self.paused = self.previous = self.playing = self.last_advert = None
        self.idle = Idle()
        print('Released after',reason,flush=True)

    def from_case(self, now):
        if not self.case.ready(now,self.last_advert):
            return False
        if (self.phone_busy or self.interrupted or self.ring is not None
                or (self.release_time is not None and now-self.release_time<6)
                or self.pair()[0] is not False or self.blocked()):
            return False
        # Do not change the user's selected output, start music or steal a busy pair.
        self.playing = None
        self.release_time = None
        print('Verified case opened, connecting idle AirPods',flush=True)
        self.scan(False)
        self.scan_after = 0
        self.call(self.device,DEVICE,'Connect',10000)
        self.case.idle_since = time.monotonic()
        return True

    def player_changed(self, bus, sender, path, iface, signal, args):
        _, changed, _ = args.unpack()
        state = changed.get('PlaybackStatus')
        if state in ('Playing', 'Paused', 'Stopped') and isinstance(sender, str) and media.VALID_OWNER.fullmatch(sender):
            # This sender can only authorize itself after exact owner and PID revalidation.
            if state == 'Playing' and self.mpris_seen.get(sender) in ('Paused', 'Stopped'):
                self.mpris_play_edges[sender] = time.monotonic()
            elif state != 'Playing':
                self.mpris_play_edges.pop(sender, None)
            self.mpris_seen[sender] = state
        if state == 'Playing':
            # Wake only; Playing is not proof of a live playback path.
            GLib.idle_add(self.check_play)

    def check_play(self):
        if self.intent_previous is False or self.pending_player:
            self.tick()
        return False

    last_wear = None  # unknown; only a reported 0 means "not worn"
    lost = None
    RETRY = (8, 30, 60, 120, 300, 600)  # then every five minutes

    def keep_connected(self, now, connected):
        """Link after start or a drop, unless the buds were reported out of the ears.

        Wear is only known while linked (and not always then), so a drop counts as
        worn unless the last report said otherwise.
        """
        if connected:
            self.lost = None
            return False
        if connected is not False or self.last_wear == 0:
            return False
        since, tries = self.lost or (now, 0)
        self.lost = since, tries
        last = len(self.RETRY)-1
        due = self.RETRY[tries] if tries <= last else self.RETRY[last]+300*(tries-last)
        if now-since < due or self.blocked():
            return False
        self.lost = since, tries+1
        print('AirPods not linked, connecting Fedora', flush=True)
        self.scan(False)
        self.scan_after = 0
        try:
            self.call(self.device, DEVICE, 'Connect', 10000)
        except GLib.Error:
            pass  # out of range or already back in the case
        return True

    def other_output_chosen(self):
        """The user picked a different output in the sound settings.

        The configured default keeps naming the AirPods while they are merely
        disconnected, so only an explicit other choice differs.
        """
        out = cached('configured-sink', lambda: str(subprocess.check_output(
            ['pw-metadata', '0', 'default.configured.audio.sink'], timeout=2, text=True)))
        return "value:'" in out and ('bluez_output.'+self.tag).lower() not in out.lower()

    def takeover(self, now):
        if (self.release_time is not None and now-self.release_time < 1
                or not self.last_advert or now-self.last_advert[0] > 4):
            self.reset_intent()
            return
        worn, state = self.last_advert[1]
        if not worn or state not in AVAILABLE or self.blocked() or self.ring or self.interrupted:
            self.reset_intent()
            return
        if self.other_output_chosen():
            self.reset_intent()
            return
        output = audio('get-default-sink')
        confirmed = self.confirm_intent(self.intent_candidate(output), now)
        if not confirmed:
            return
        key, row, target, pid, sole = confirmed
        if (self.pair()[0] is not False or self.blocked() or self.ring or self.interrupted
                or time.monotonic()-self.last_advert[0] > 4):
            return
        print('Verified local media started, requesting AirPods', flush=True)
        self.transfer_stream(row, output, sole, target, pid, expected_key=key)

    def transfer_stream(self, stream, previous_output, sole_stream, target=None, pid=None, *, expected_key=None):
        # The only automatic capture path accepts a recently confirmed, exact live key.
        if (expected_key is None or self.intent_previous != expected_key
                or self.pair()[0] is not False or self.blocked() or self.ring or self.interrupted):
            return False
        def same_on(output):
            candidate = self.intent_candidate(output)
            return candidate if candidate and candidate[0] == expected_key else None
        def available_now():
            return (self.last_advert is not None and time.monotonic()-self.last_advert[0] <= 4
                    and self.last_advert[1][0] and self.last_advert[1][1] in AVAILABLE
                    and not self.blocked() and not self.ring and not self.interrupted
                    and self.pair()[0] is False)
        candidate = same_on(previous_output)
        if not candidate or not available_now():
            return False
        index = _canonical_id(candidate[1].get('index'), 0, 2**32-1)
        if index is None:
            return False
        name = 'airpods_wait_' + index
        module = audio('load-module', 'module-null-sink', 'sink_name='+name,
                       'sink_properties=device.description=AirPods-Connecting')
        try:
            candidate = same_on(previous_output)
            if (not candidate or _canonical_id(candidate[1].get('index'), 0, 2**32-1) != index
                    or not available_now()):
                return True
            audio('move-sink-input', index, name)
            if not same_on(name) or not available_now():
                return True
            self.scan(False)
            self.scan_after = 0
            self.last_advert = None
            started = time.monotonic()
            self.system.call(BLUE, self.device, DEVICE, 'Connect', None, None,
                             Gio.DBusCallFlags.NO_AUTO_START, 15000, None, None, None)
            while time.monotonic()-started < 15:
                if self.blocked() or self.ring or self.interrupted:
                    return True
                outputs = [row for row in nodes('sinks') if self.tag in row['name'].upper()]
                if len(outputs) == 1 and self.pair() == (True, True):
                    if audio('get-default-sink') not in (previous_output, outputs[0]['name'], name):
                        return True
                    current = same_on(name)
                    if not current or self.blocked() or self.ring or self.interrupted:
                        return True
                    current_index = _canonical_id(current[1].get('index'), 0, 2**32-1)
                    if current_index is None:
                        return True
                    # Do not expose every later notification to the AirPods by changing default.
                    audio('move-sink-input', current_index, outputs[0]['name'])
                    print('Live music routed in', round(time.monotonic()-started, 2), 's', flush=True)
                    return True
                time.sleep(.05)
            notify('AirPods Pro', 'Не удалось переключить звук за 15 секунд.')
            return True
        finally:
            audio('unload-module', module)

    def publish_alone(self, now, connected):
        """Tell the WirePlumber guard whether no other host shares the AirPods."""
        alone = bool(connected and self.routing.alone is True and now-self.routing.host_time <= 20)
        sent, at = getattr(self, 'alone_sent', (False, 0))
        if alone == sent and (not alone or now-at < 30):
            return
        args = ('0', 'airpods-native.alone', 'true') if alone else ('-d', '0', 'airpods-native.alone')
        try:
            subprocess.run(['pw-metadata', *args], stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, timeout=2, check=True)
        except (OSError, subprocess.SubprocessError):
            return
        self.alone_sent = alone, now

    def publish_hold(self, connected=True):
        """Refuse new sound during another host's call, or its playback when nobody is here."""
        hold = False
        source = self.routing.source
        connected = connected and time.monotonic() >= self.resume_until
        peer = self.routing.peer if connected else None
        # A report from a silent link says nothing about what the phone does now.
        playing = bool(peer and source and source[0] == peer and source[1] != 0
                       and self.link_quiet(time.monotonic()) <= 45)
        if playing and source[1] == 1:
            hold = True  # a call keeps the AirPods even while the user is here
        elif playing:
            try:
                idle = self.bus.call('org.gnome.Mutter.IdleMonitor',
                    '/org/gnome/Mutter/IdleMonitor/Core', 'org.gnome.Mutter.IdleMonitor',
                    'GetIdletime')[0]
                hold = idle > 10000 and not self.pinned and not local_call()
            except GLib.Error:
                pass  # unknown means do not block
        if hold != self.held:
            args = ('0', 'airpods-native.hold', 'true') if hold else ('-d', '0', 'airpods-native.hold')
            try:
                subprocess.run(['pw-metadata', *args], stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL, timeout=2, check=True)
            except (OSError, subprocess.SubprocessError):
                return
            self.held = hold

    held = False
    relinked = linked_at = None

    def link_quiet(self, now):
        """Seconds since the AirPods last reported their hosts or audio source."""
        return now-max(self.routing.host_time, self.routing.source_time)

    def revive_link(self, now):
        """Reports come every 15 s. When they stop, wear, battery and routing are
        blind, so open the control session again; Bluetooth audio stays connected."""
        # A dead link never reports the end of a call, so that flag only holds it back for a while.
        # Without a single report yet, count from the moment the pods were linked.
        quiet = self.link_quiet(now) if self.routing.host_time else now-(self.linked_at or now)
        held = self.blocked()
        if held and quiet >= 300:
            # Only a call on this computer may still hold a link this long silent.
            held = getattr(self, 'voice', False) or local_call()
        if (quiet < 75 or held
                or (self.relinked is not None and now-self.relinked < 600)):
            return False
        self.relinked = now
        print('AirPods control link is silent, opening it again', flush=True)
        subprocess.run(['systemctl', '--user', '--no-block', 'restart',
                        'airpods-native-observer.service'], stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, timeout=5, check=True)
        return True

    def hold_tick(self):
        self.publish_hold()
        try:
            self.call_watch(time.monotonic())
            self.watch_choice(time.monotonic())
            self.keep_local_call(time.monotonic())
            self.return_borrowed(time.monotonic())
        except (GLib.Error, media.Guard, ValueError, KeyError, OSError, subprocess.SubprocessError) as exc:
            print('Call watch skipped', type(exc).__name__, flush=True)
        return True

    def tick(self):
        if self.proximity.poll() is not None:
            self.loop.quit()
            return False
        try:
            self.pause_stalled(time.monotonic())
            self.remember_player(time.monotonic())
        except (GLib.Error, media.Guard, ValueError, KeyError, OSError, subprocess.SubprocessError) as exc:
            print('Stalled pause skipped', type(exc).__name__, flush=True)
        try:
            now = time.monotonic()
            stamp = time.clock_gettime(time.CLOCK_BOOTTIME)
            if self.last_tick and stamp-self.last_tick>5:
                # A pre-suspend lid event cannot authorize a new connection
                # or disconnect an existing one after resume.
                self.routing.reset()
                self.reset_intent()
                self.case.pending = self.case.idle_since = None
                self.codec_checked = None
                self.interrupted = self.ring = None
                self.paused = self.previous = self.playing = self.last_advert = None
                self.idle = Idle()
            self.last_tick = stamp
            self.expire_call_lock(now)
            connected, resolved = self.pair()
            self.linked_at = (self.linked_at or now) if connected and resolved else None
            self.publish_alone(now, connected)
            if connected is None or self.interrupted or self.ring is not None:
                self.reset_intent()
            self.scan(connected is not None)
            if connected is not False:
                self.case.pending = None
            if self.interrupted:
                self.return_after_call(now,connected,resolved)
                self.playing = None
                return True
            self.ring = None  # calls are handled by call_watch(), without disconnecting
            if self.case.idle_since is not None:
                if not connected or self.blocked() or self.paused:
                    self.case.idle_since = None
                elif resolved:
                    sinks = [r for r in nodes('sinks') if self.tag in r['name'].upper()]
                    if any(r['state']=='RUNNING' for r in sinks):
                        self.case.idle_since = None
                    elif (len(sinks)==1 and now-self.case.idle_since>=5
                          and self.pair()==(True,True) and not self.blocked()
                          and not any(r['sink']==sinks[0]['index'] and not r.get('corked',False)
                                      for r in nodes('sink-inputs'))):
                        self.case.idle_since = None
            if connected and self.blocked():
                self.reset_intent()
                self.idle = Idle()
                self.previous = self.paused = self.playing = None
                if resolved:
                    self.revive_link(now)  # a dead link cannot report that the call is over
                return True
            if self.heal_half_link(now, connected, resolved):
                return True
            if connected:
                self.keep_connected(now, connected)
            if connected is False:
                if self.keep_connected(now, connected) or self.from_case(now):
                    self.reset_intent()
                else:
                    self.takeover(now)
            if not connected or not resolved:
                self.codec_checked = None
                self.announced = False
                self.epoch = self.previous = self.paused = None
                self.idle = Idle()
                return True
            if self.release_time is not None:
                print('Bluetooth reconnected without local playback request after',
                      round(now-self.release_time,1),'seconds',flush=True)
                self.release_time = None
            self.playing = None
            status = self.status()
            if (status.get('managed_provider') or {}).get('state')!='managed':
                self.reset_intent()
                self.paused = self.previous = None
                self.idle = Idle()
                self.revive_link(now)  # the observer does not reopen a session it has stopped
                return True
            if self.revive_link(now):
                return True
            if self.codec_checked is None and self.prefer_aac():
                self.codec_checked = True
            self.process(status)
            self.local_play_edge()
            if self.paused and now>=self.paused[3]:
                self.paused = None
            if self.paused:
                self.idle.tick(now,False)
                return True
            # Silence alone is not a handoff request. Keep the Bluetooth link.
            return True
        except (GLib.Error,media.Guard,ValueError,KeyError,OSError,subprocess.SubprocessError) as exc:
            self.reset_intent()
            self.idle = Idle()
            self.interrupted = self.ring = None
            self.playing = self.paused = None
            print('Observation unavailable:',type(exc).__name__,flush=True)
        return True


if __name__=='__main__':
    sound = SoundCache()
    session = Session()
    GLib.timeout_add(800,session.tick)
    session.held = True  # first check clears a flag left by a killed run
    GLib.timeout_add(250,session.hold_tick)
    session.loop = GLib.MainLoop()
    session.alone_sent = True, 0  # first tick clears a flag left by a killed run
    GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, session.loop.quit)
    try:
        session.loop.run()
    finally:
        session.publish_alone(time.monotonic()+60, False)
        session.publish_hold(False)
    raise SystemExit(1)
