"""Verify passive Device Information projection on a private synthetic BlueZ ObjectManager."""
import json
import os
import subprocess
import sys
from gi.repository import Gio, GLib

address = os.environ['DBUS_SESSION_BUS_ADDRESS']
assert address.startswith('nonce-tcp:host=127.0.0.1,')
V = GLib.Variant
session_bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
bus = session_bus
dbus = 'org.freedesktop.DBus'
obj, props = dbus + '.ObjectManager', dbus + '.Properties'
api, api_path = 'org.airpodsnative.Observer1', '/org/airpodsnative/Observer1'
d1, a1 = 'org.bluez.Device1', 'org.bluez.Adapter1'
adapter = '/org/bluez/hci900'
macs = ('02:00:00:00:00:42', '02:00:00:00:00:43')
paths = [adapter + '/dev_' + mac.replace(':', '_') for mac in macs]
phases = [(True, False), (True, False), (True, False),
          (False, False), (True, False), (True, True)]
svc = 'org.bluez.GattService1'
char = 'org.bluez.GattCharacteristic1'
def uuid(number):
    return f'0000{number}-0000-1000-8000-00805f9b34fb'
phase = 0

def own(acquire=True):
    method = 'RequestName' if acquire else 'ReleaseName'
    args = V('(su)', ('org.bluez', 4)) if acquire else V('(s)', ('org.bluez',))
    assert bus.call_sync(dbus, '/org/freedesktop/DBus', dbus, method, args, None,
                         Gio.DBusCallFlags.NONE, 1000, None).unpack() == (1,)

def advance():
    global phase
    prior = phases[phase]
    phase += 1
    if phase == len(phases):
        own(False)
        return False
    if phase in (1,2):
        bus.emit_signal(None, paths[0], props, 'PropertiesChanged',
                        V('(sa{sv}as)', (d1, {'ServicesResolved': V('b',phase != 2)}, [])))
    else:
        for i, connected in enumerate(phases[phase]):
            if connected != prior[i]:
                bus.emit_signal(None, paths[i], props, 'PropertiesChanged',
                                V('(sa{sv}as)', (d1, {'Connected': V('b', connected)}, [])))
    return False

def snapshot(conn, sender, path, interface, method, params, inv):
    entries = {adapter: {a1: {'Address': V('s', '02:00:00:00:00:90')}}}
    for i, connected in enumerate(phases[phase]):
        entries[paths[i]] = {d1: {'Name': V('s', 'Test AirPods'), 'Connected': V('b', connected),
                                   'ServicesResolved':V('b',phase != 2), 'Paired': V('b', True), 'Address': V('s', macs[i]),
                                   'Adapter': V('o', adapter)}}
    for i,pair in enumerate(paths):
        service = f'/opaque/service{i}'
        entries[service] = {svc:{'UUID':V('s',uuid('180a')),'Device':V('o',pair),'Primary':V('b',True)}}
        rows = [('2a24', b'A3047' if i==0 else b'A9999'), ('2a26', b'7E93'),
                ('2a25', b'SENSITIVE-SERIAL'), ('2a23', b'SENSITIVE-SYSTEM-ID')]
        if i == 0 and phase == 1:
            rows += [('2a26', b'9Z99')]
        for j,(number,value) in enumerate(rows):
            entries[f'/opaque/char_{i}_{j}'] = {char:{'Service':V('o',service),
                'UUID':V('s',uuid(number)), 'Value':V('ay',value)}}
    inv.return_value(V('(a{oa{sa{sv}}})', (entries,)))
    GLib.timeout_add(220, advance)

xml = '<node><interface name="'+obj+'"><method name="GetManagedObjects"><arg type="a{oa{sa{sv}}}" direction="out"/></method></interface></node>'
info = Gio.DBusNodeInfo.new_for_xml(xml)
bus.register_object('/', info.interfaces[0], snapshot, None, None)
own()
records = []
mode = sys.argv[2]
if mode == 'daemon':
    def on_status(conn, sender, p, iface, name, params, data):
        records.append(json.loads(params.unpack()[0]))
    session_bus.signal_subscribe(api, api, 'StatusChanged', api_path, None,
                         Gio.DBusSignalFlags.NONE, on_status, None)

child = subprocess.Popen([sys.argv[1], mode], text=True, stdout=subprocess.PIPE,
                         env=dict(os.environ, DBUS_SYSTEM_BUS_ADDRESS=address))
loop = GLib.MainLoop()
GLib.timeout_add(2300, lambda: (loop.quit(), False)[1])
try:
    loop.run()
finally:
    alive = child.poll() is None
    if alive:
        child.terminate()
    out = child.communicate(timeout=2)[0]
if mode == 'watch':
    records = [json.loads(line) for line in out.splitlines()]
readings = [r['device_information'] for r in records]
base = dict(source='bluez-gatt-cache', model_number='A3047', firmware_revision='7E93')
partial = dict(base,firmware_revision=None)
assert [r for r in readings if r is not None] == [base, partial, base], records
assert any(r['connected_airpods_epoch'] is not None and r['device_information'] is None
           for r in records), records
assert records[-1] == dict(available=False, paired_airpods=[], device_information=None, connected_airpods_epoch=None), records
encoded = json.dumps(records)
assert all(x not in encoded for x in ('SENSITIVE', 'A9999', '/opaque', '/org/bluez', *macs))
print(mode, 'DIS cache only: exact parent, duplicate suppression, unresolved/disconnect/reconnect, no identifiers')
