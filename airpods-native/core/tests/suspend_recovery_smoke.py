"""Synthetic logind suspend/resume, and silent BlueZ changes, on a private bus."""
import json
import os
import subprocess
import sys
from gi.repository import Gio, GLib

address = os.environ['DBUS_SESSION_BUS_ADDRESS']
assert address.startswith('nonce-tcp:host=127.0.0.1,')
bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
other_bus = Gio.DBusConnection.new_for_address_sync(
    address, Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT |
    Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, None, None)
dbus = 'org.freedesktop.DBus'
obj, props = dbus + '.ObjectManager', dbus + '.Properties'
login, login_path = 'org.freedesktop.login1', '/org/freedesktop/login1'
api, api_path = 'org.airpodsnative.Observer1', '/org/airpodsnative/Observer1'
adapter = '/org/bluez/hci900'
device = adapter + '/dev_02_00_00_00_00_42'
a1, d1, b1 = ('org.bluez.' + x for x in ('Adapter1','Device1','Battery1'))
V = GLib.Variant
stage = 'awake'
inflight = os.environ.get('SLEEP_TEST_INFLIGHT') == '1'
reads = []
statuses = []

def own(name):
    assert bus.call_sync(dbus, '/org/freedesktop/DBus', dbus, 'RequestName',
                         V('(su)', (name, 4)), None,
                         Gio.DBusCallFlags.NONE, 1000, None).unpack() == (1,)

def sleep_edge(sleeping):
    bus.emit_signal(None, login_path, login + '.Manager',
                    'PrepareForSleep', V('(b)', (sleeping,)))

def suspend():
    global stage
    stage = 'asleep'
    sleep_edge(True)
    return False

def bluez_noise():
    # May happen while asleep. It must not restore a stale snapshot.
    bus.emit_signal(None, device, props, 'PropertiesChanged',
                    V('(sa{sv}as)', (d1, {}, [])))
    return False

def request_delayed_pre_sleep_scan():
    global stage
    stage = 'pending_reply'
    return bluez_noise()

def resume():
    global stage
    stage = 'resumed'
    sleep_edge(False)
    return False

def resume_only():
    global stage
    stage = 'resume_without_enter'
    sleep_edge(False)
    return False

def wrong_publisher():
    other_bus.emit_signal(None, login_path, login + '.Manager',
                         'PrepareForSleep', V('(b)', (True,)))
    return False

def snapshot(conn, sender, path, interface, method, params, inv):
    reads.append(stage)
    connected = stage != 'resumed'
    entries = {
        adapter: {a1: {'Address': V('s','02:00:00:00:00:90')}},
        device: {
            d1: {'Name':V('s','Test AirPods'),'Connected':V('b',connected),
                 'Paired':V('b',True),'Address':V('s','02:00:00:00:00:42'),
                 'Adapter':V('o',adapter)},
            b1: {'Percentage':V('y',42 if stage=='awake' else 99 if stage=='pending_reply' else 65)},
        },
    }
    reply = V('(a{oa{sa{sv}}})', (entries,))
    if stage == 'pending_reply':
        GLib.timeout_add(20,suspend)
        GLib.timeout_add(180,lambda: (inv.return_value(reply),False)[1])
    else:
        inv.return_value(reply)

xml = '<node><interface name="'+obj+'"><method name="GetManagedObjects"><arg type="a{oa{sa{sv}}}" direction="out"/></method></interface></node>'
info = Gio.DBusNodeInfo.new_for_xml(xml)
bus.register_object('/',info.interfaces[0],snapshot,None,None)
own('org.bluez')
own(login)
mode = sys.argv[2]
if mode == 'daemon':
    def on_status(conn, sender, path, iface, name, params, data):
        statuses.append(json.loads(params.unpack()[0]))
    bus.signal_subscribe(api, api, 'StatusChanged', api_path, None,
                         Gio.DBusSignalFlags.NONE, on_status, None)
child = subprocess.Popen([sys.argv[1],mode], text=True, stdout=subprocess.PIPE,
                         env=dict(os.environ, DBUS_SYSTEM_BUS_ADDRESS=address))
loop = GLib.MainLoop()
if inflight:
    GLib.timeout_add(230,request_delayed_pre_sleep_scan)
    GLib.timeout_add(590,bluez_noise)
else:
    GLib.timeout_add(300,suspend)
    GLib.timeout_add(470,bluez_noise)
GLib.timeout_add(820,resume)
GLib.timeout_add(1220,resume_only)
GLib.timeout_add(1500,wrong_publisher)
GLib.timeout_add(1700,lambda: (loop.quit(),False)[1])
try:
    loop.run()
finally:
    child.terminate()
    output = child.communicate(timeout=2)[0]
if mode == 'watch':
    statuses = [json.loads(line) for line in output.splitlines()]
expected_reads = ['awake'] + (['pending_reply'] if inflight else []) + ['resumed','resume_without_enter']
assert reads == expected_reads, (reads,statuses)
assert len(statuses) == 5, statuses
a, sleeping, resumed, revoke, recovered = statuses
assert sleeping == revoke == dict(available=False, paired_airpods=[], device_information=None, connected_airpods_epoch=None), statuses
assert a['connected_airpods_epoch']=='1' and a['paired_airpods'][0]['battery_percent']==42
assert resumed['connected_airpods_epoch'] is None and not resumed['paired_airpods'][0]['connected']
assert recovered['connected_airpods_epoch']=='2' and recovered['paired_airpods'][0]['battery_percent']==65
print(mode, 'suspend invalidation, no asleep scan, silent BlueZ resume, fresh epoch without enter',
      '-- delayed stale snapshot suppressed' if inflight else '')
