"""Recovered single-owner Handoff1 against private synthetic BlueZ."""
import json
from pathlib import Path
import tempfile
import os
import subprocess
import sys
from gi.repository import Gio, GLib

address = os.environ['DBUS_SESSION_BUS_ADDRESS']
assert address.startswith('nonce-tcp:host=127.0.0.1,')
V = GLib.Variant
session_bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
source = None
if os.environ.get('EPOCH_TEST_SYSTEM_CONF'):
    source = subprocess.Popen(['dbus-daemon', '--nofork', '--print-address=1',
                               '--config-file='+os.environ['EPOCH_TEST_SYSTEM_CONF']],
                              stdout=subprocess.PIPE, text=True)
    address = source.stdout.readline().strip()
    assert address.startswith('nonce-tcp:host=127.0.0.1,')
    bus = Gio.DBusConnection.new_for_address_sync(
        address, Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT |
        Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, None, None)
else:
    bus = session_bus
dbus = 'org.freedesktop.DBus'
obj, props = dbus + '.ObjectManager', dbus + '.Properties'
api, api_path = 'org.airpodsnative.Observer1', '/org/airpodsnative/Observer1'
handoff, handoff_path = 'org.airpodsnative.Handoff1', '/org/airpodsnative/Handoff1'
d1, a1 = 'org.bluez.Device1', 'org.bluez.Adapter1'
adapter = '/org/bluez/hci900'
macs = ('02:00:00:00:00:42', '02:00:00:00:00:43')
paths = [adapter + '/dev_' + mac.replace(':', '_') for mac in macs]
phases = [(True, False), (False, True), (False, False),
          (False, True), (True, True), (True, False)]
phase = 0
stop_active = os.environ.get("HANDOFF_TEST_STOP_ACTIVE")=="1"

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
        if not stop_active: own(False)
        return False
    for i, connected in enumerate(phases[phase]):
        if connected != prior[i]:
            bus.emit_signal(None, paths[i], props, 'PropertiesChanged',
                            V('(sa{sv}as)', (d1, {'Connected': V('b', connected)}, [])))
    return False

def snapshot(conn, sender, path, interface, method, params, inv):
    entries = {adapter: {a1: {'Address': V('s', '02:00:00:00:00:90')}}}
    for i, connected in enumerate(phases[phase]):
        entries[paths[i]] = {d1: {'Name': V('s', 'Test AirPods'), 'Connected': V('b', connected),
                                   'Paired': V('b', True), 'Address': V('s', macs[i]),
                                   'Adapter': V('o', adapter)}}
    inv.return_value(V('(a{oa{sa{sv}}})', (entries,)))
    if source is None:
        GLib.timeout_add(220, advance)

xml = '<node><interface name="'+obj+'"><method name="GetManagedObjects"><arg type="a{oa{sa{sv}}}" direction="out"/></method></interface></node>'
info = Gio.DBusNodeInfo.new_for_xml(xml)
bus.register_object('/', info.interfaces[0], snapshot, None, None)
own()
records = []
mode = sys.argv[2]
assert mode == 'daemon' and source is None
handoff_rows=[]
read_checks=[]
def on_handoff(conn,sender,p,iface,name,params,data):
    handoff_rows.append((sender,json.loads(params.unpack()[0])))
    if len(handoff_rows)==1:
        def check():
            no=Gio.DBusCallFlags.NO_AUTO_START
            bus_path='/org/freedesktop/DBus'
            owner,=conn.call_sync(dbus,bus_path,dbus,'GetNameOwner',V('(s)',(api,)),None,no,1500,None).unpack()
            direct,=conn.call_sync(owner,handoff_path,handoff,'GetStatus',None,None,no,1500,None).unpack()
            baseline,=conn.call_sync(owner,api_path,api,'GetStatus',None,None,no,1500,None).unpack()
            other,=conn.call_sync(dbus,bus_path,dbus,'NameHasOwner',V('(s)',(handoff,)),None,no,1500,None).unpack()
            assert owner==sender and not other
            assert json.loads(direct)['lease_epoch']==json.loads(baseline)['connected_airpods_epoch']=='1'
            try:
                conn.call_sync(owner,handoff_path,handoff,'RequestSwitch',None,None,no,1500,None)
            except GLib.Error as err:
                assert Gio.DBusError.get_remote_error(err)==dbus+'.Error.UnknownMethod'
            else:
                raise AssertionError('Handoff1 exposed a mutation')
            read_checks.append(True)
            return False
        GLib.idle_add(check)
bus.signal_subscribe(api,handoff,'StatusChanged',handoff_path,None,
                     Gio.DBusSignalFlags.NONE,on_handoff,None)
if mode == 'daemon':
    def on_status(conn, sender, p, iface, name, params, data):
        records.append(json.loads(params.unpack()[0]))
        if source is not None and len(records) == 1:
            source.terminate()
    session_bus.signal_subscribe(api, api, 'StatusChanged', api_path, None,
                         Gio.DBusSignalFlags.NONE, on_status, None)

temporary=tempfile.TemporaryDirectory(prefix='recovered-handoff-test-')
pid_file=Path(temporary.name)/'children'
child = subprocess.Popen([sys.argv[1], mode, '--local-observations'], text=True, stdout=subprocess.PIPE,
                         env=dict(os.environ, DBUS_SYSTEM_BUS_ADDRESS=address,HANDOFF_TEST_CHILD_LOG=str(pid_file)))
loop = GLib.MainLoop()
GLib.timeout_add(2300, lambda: (loop.quit(), False)[1])
try:
    loop.run()
finally:
    alive = child.poll() is None
    if alive:
        child.terminate()
    out = child.communicate(timeout=2)[0]
    if source is not None:
        if source.poll() is None:
            source.terminate()
        source.wait(timeout=2)
if mode == 'watch':
    records = [json.loads(line) for line in out.splitlines()]
epochs = [r['connected_airpods_epoch'] for r in records]
if source is not None:
    assert mode == 'daemon' and alive, (mode, alive)
    assert epochs == ['1', None] and records[-1]['available'] is False, records
    print('daemon: system source bus closed; session observer remained live and revoked epoch')
    sys.exit(0)
assert [x for x in epochs if x is not None] == ['1', '2', '3', '4'], records
before, replacement = [r for r in records if r['connected_airpods_epoch']][:2]
assert before['paired_airpods'] == replacement['paired_airpods'], records
assert any(r['connected_airpods_epoch'] is None and not any(x['connected'] for x in r['paired_airpods'])
           for r in records if r['available']), records
assert any(r['connected_airpods_epoch'] is None and sum(x['connected'] for x in r['paired_airpods']) == 2
           for r in records), records
if not stop_active:
    assert records[-1] == dict(available=False, paired_airpods=[], device_information=None, connected_airpods_epoch=None), records
assert '/org/bluez/' not in json.dumps(records) and not any(m in json.dumps(records) for m in macs)
assert read_checks==[True],read_checks
assert len({owner for owner,_ in handoff_rows})==1,handoff_rows
hp=[r for _,r in handoff_rows]
assert list(dict.fromkeys(r['lease_epoch'] for r in hp if r['lease_epoch'] is not None))==['1','2','3','4'],hp
assert all(r['iphone_state']=='unknown' and r['route_plan'] is None for r in hp),hp
assert all(r['policy']['authorized_intent'] is False and r['local_playback']!='other' for r in hp),hp
assert [r['lease_epoch'] for r in hp if r['local_communication']=='observed']==['1','4'],hp
assert [r['lease_epoch'] for r in hp if r['policy']['local_route']=='fedora-airpods']==['1'],hp
if not stop_active:
    assert hp[-1]['observer_available'] is False and hp[-1]['lease_epoch'] is None,hp
pids=[int(x) for x in pid_file.read_text().splitlines()]
assert len(pids)==4,pids
for pid in pids:
    try:os.kill(pid,0)
    except ProcessLookupError:pass
    else:raise AssertionError(f'unreaped fixture worker {pid}')
temporary.cleanup()
print('Recovered opt-in exact epoch: no stale/invalid/oversized data, no route inference from capture, single helper/reap')
