# SPDX-License-Identifier: AGPL-3.0-only
"""Read bounded AACP routing reports from the supervised AirPods provider."""
import os
from pathlib import Path
import socket
import struct
import time

TIMESTAMP_NS = getattr(socket, "SO_TIMESTAMPNS", 35)  # Linux x86_64


def request(data):
    """Decode a flat OPACK dictionary. Reject ambiguous or partial requests."""
    pos = 0
    refs = []

    def take(n):
        nonlocal pos
        if n > len(data)-pos:
            raise ValueError
        pos += n
        return data[pos-n:pos]

    def number(n):
        return int.from_bytes(take(n), 'little')

    def atom():
        tag = number(1)
        if tag in (1, 2):
            return tag == 1
        if 8 <= tag <= 47:
            return tag-8
        if 0x30 <= tag <= 0x33:
            value = number(1 << (tag-0x30))
        elif 0x40 <= tag <= 0x60:
            value = take(tag-0x40)
        elif 0x61 <= tag <= 0x63:
            value = take(number(1 << (tag-0x61)))
        elif 0xa0 <= tag < 0xa0+len(refs):
            return refs[tag-0xa0]
        else:
            raise ValueError
        if value not in refs:
            refs.append(value)
        return value

    try:
        count = number(1)-0xe0
        if not 2 <= count <= 14:
            return False
        fields = {}
        for _ in range(count):
            key = atom()
            if not isinstance(key, bytes) or key in fields:
                return False
            fields[key] = atom()
    except ValueError:
        return False
    if pos != len(data) or fields.get(b'audioRoutingSetOwnershipToFalse') is not True:
        return False
    reason = fields.get(b'reason')
    return reason == b'RoutedToBluetooth' or (
        reason == b'Hijackv2' and type(fields.get(b'audioRoutingScore')) is int)


class Routing:
    def __init__(self, radio):
        self.local = bytes.fromhex(radio.replace(':',''))
        self.reset()

    def reset(self):
        self.peer = None
        self.source = None
        self.sender = None
        self.host_time = self.source_time = 0
        self.owns = None
        self.last_command = None
        self.last_playing = None
        self.remote_reported = False
        self.last_events = {}
        self.alone = False

    def ready(self, now):
        if not self.peer or not self.source:
            return False
        address, state = self.source
        return (0 <= now-self.host_time <= 20 and 0 <= now-self.source_time <= 20
                and state in (0, 2) and address in (bytes(6), self.peer, self.local))

    def remote_started(self, event):
        # Reports can arrive in either order. Only a transition may pause a
        # player; a periodic snapshot of the same stream is not a new Play.
        if event not in ('two hosts', 'remote playback'):
            return False
        now = time.monotonic()
        if (self.remote_reported or not self.ready(now) or
                self.source != (self.peer, 2) or now-self.source_time > 2):
            return False
        self.remote_reported = True
        return True

    def command(self, bus, local):
        now = time.monotonic()
        if not self.ready(now):
            return
        if self.last_command and now-self.last_command[0] < 1 and self.last_command[1] == local:
            return
        self.last_command = now, local
        sent = bus.call('io.github.Lucenx9.PlasmaPods','/PlasmaPods/Controls',
                        'org.airpodsnative.Controls1','RouteAudio','(b)',(local,))[0]
        print('Smart Routing request', 'Fedora' if local else 'peer',
              'sent' if sent else 'declined', flush=True)

    def listen(self, executable):
        self.executable = executable
        path = Path(os.environ['XDG_RUNTIME_DIR'])/'airpods-native-routing.sock'
        path.unlink(missing_ok=True)
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
        self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_PASSCRED, 1)
        self.sock.setsockopt(socket.SOL_SOCKET, TIMESTAMP_NS, 1)
        self.sock.setblocking(False)
        self.sock.bind(str(path))

    def receive(self):
        frame, ancillary, flags, _ = self.sock.recvmsg(1024, 128)
        if flags:
            return
        meta = {key: value for level,key,value in ancillary if level == socket.SOL_SOCKET}
        pid, uid, _ = struct.unpack('3i',meta[socket.SCM_CREDENTIALS])
        sec, ns = struct.unpack('ll',meta[TIMESTAMP_NS])
        if uid != os.getuid() or not 0 <= time.time_ns()-sec*10**9-ns < 10**9:
            return
        if not self.executable.samefile(f'/proc/{pid}/exe'):
            return
        if pid != self.sender:
            self.reset()
            self.sender = pid
        return self.parse(frame)

    def reset_evidence(self):
        self.source = self.last_playing = self.last_command = self.owns = None
        self.remote_reported = False
        self.source_time = 0

    def parse(self, data):
        if not 6 <= len(data) <= 1024 or data[:4] != bytes([4,0,4,0]):
            return
        opcode = int.from_bytes(data[4:6],'little')
        if opcode == 9 and len(data)==11 and data[6]==6 and data[7] in (0,1) and not any(data[8:]):
            self.owns = bool(data[7])
            return 'local ownership' if self.owns else 'peer ownership'
        if opcode == 0x2e:
            previous = self.peer
            self.host_time = time.monotonic()
            self.peer = None
            self.alone = False
            if len(data)<9 or data[8]>2 or len(data)!=9+8*data[8]:
                self.reset_evidence()
                return
            hosts = [data[i:i+6] for i in range(9,len(data),8) if data[i+6]==2]
            if len(hosts)==2 and hosts.count(self.local)==1:
                hosts.remove(self.local)
                if any(hosts[0]):
                    if previous is not None and previous != hosts[0]:
                        self.reset_evidence()
                    self.peer = hosts[0]
                    return 'two hosts'
            self.reset_evidence()
            # The WirePlumber guard trusts only a report that lists nobody else at all.
            self.alone = data[8] == 1 and hosts == [self.local]
            return 'local only' if hosts == [self.local] else 'unconfirmed hosts'
        if opcode == 0x0e and len(data)==13:
            address = data[6:12][::-1]
            if self.source != (address, data[12]):
                self.remote_reported = False
            self.source = address, data[12]
            self.source_time = time.monotonic()
            if not any(address) or data[12]==0:
                return 'idle'
            if address == self.local:
                return 'local source'
            if address == self.peer and data[12]==2:
                return 'remote playback'
            return 'other source'
        if opcode == 0x11 and len(data)>=16 and data[14]==1:
            if int.from_bytes(data[12:14],'little') != len(data)-14:
                return
            if self.peer and data[6:12] in (self.peer,self.peer[::-1]) and request(data[15:]):
                return 'route request'
            return 'other relay'
