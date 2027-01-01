"""Only run on a fresh private bus; verifies frontend-visible stale case retention and owner loss."""
import json, os, subprocess, sys
from gi.repository import Gio, GLib
assert os.environ.get('DBUS_SESSION_BUS_ADDRESS')
bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
dbus = 'org.freedesktop.DBus'; obj = dbus+'.ObjectManager'; props = dbus+'.Properties'
api = 'org.airpodsnative.Observer1'; path = '/org/airpodsnative/Observer1'
adapter = '/org/bluez/hci900'; dev = adapter+'/dev_02_00_00_00_00_42'; tp = dev+'/transport'
d1 = 'org.bluez.Device1'; b1 = 'org.bluez.Battery1'; t1 = 'org.bluez.MediaTransport1'
V = GLib.Variant
def owner(method, sig, args):
    return bus.call_sync(dbus, '/org/freedesktop/DBus', dbus, method, V(sig,args), None, Gio.DBusCallFlags.NONE, 1500, None).unpack()
assert owner('RequestName','(su)',('org.bluez',4))[0] == 1
battery_test = len(sys.argv)>3 and sys.argv[3] == 'battery'
states = ['active']*4 if battery_test else ['idle','pending','active','idle']
battery_values = [30,14,101,0] if battery_test else [42]*4
i = 0; calls = 0
def change():
    global i
    i += 1
    if i == len(states):
        owner('ReleaseName','(s)',('org.bluez',))
    elif battery_test:
        bus.emit_signal(None,dev,props,'PropertiesChanged',V('(sa{sv}as)',(b1,{'Percentage':V('y',battery_values[i])},[])))
    else:
        bus.emit_signal(None,tp,props,'PropertiesChanged',V('(sa{sv}as)',(t1,{'State':V('s',states[i])},[])))
    return False
def method(conn, sender, p, iface, name, args, invocation):
    global calls
    calls += 1
    entries = {dev:{d1:{'Paired':V('b',True),'Name':V('s','Test AirPods'),'Connected':V('b',True),'Address':V('s','02:00:00:00:00:42'),'Adapter':V('o',adapter)},
                    b1:{'Percentage':V('y',battery_values[i])}},
               adapter:{'org.bluez.Adapter1':{'Address':V('s','02:00:00:00:00:90')}},
               tp:{t1:{'Device':V('o',dev),'State':V('s',states[i])}}}
    def add(suffix, parent, identifier, pct=None, charging=None):
        val = {'Device': V('o', parent), 'Identifier': V('s', identifier)}
        if pct is not None: val['Percentage'] = V('y',pct)
        if charging is not None: val['Charging'] = V('b', charging)
        entries['/fixture/opaque/'+suffix] = {b1:val}
    if i < 3:
        add('valid', dev, 'left', 43)
        add('case0', dev, 'case', 27, charging=False)
        add('right0', dev, 'right', 55)
        add('right1', dev, 'right', 56)
        add('wrong_parent', '/fixture/not_this', 'left', 99)
        add('wrong_id', dev, 'LEFT', 77)
    else:
        add('invalid', dev, 'left', 101)
    invocation.return_value(V('(a{oa{sa{sv}}})',(entries,)))
    GLib.timeout_add(220,change)
xml = '<node><interface name="'+obj+'"><method name="GetManagedObjects"><arg type="a{oa{sa{sv}}}" direction="out"/></method></interface></node>'
info = Gio.DBusNodeInfo.new_for_xml(xml)
bus.register_object('/',info.interfaces[0],method,None,None)
signals = []
mode = sys.argv[2] if len(sys.argv)>2 else 'watch'
if mode == 'daemon':
    def on_signal(conn, sender, p, iface, member, params, data):
        signals.append(json.loads(params.unpack()[0]))
    sub = bus.signal_subscribe(api,api,'StatusChanged',path,None,Gio.DBusSignalFlags.NONE,on_signal,None)
child = subprocess.Popen([sys.argv[1],mode],env=dict(os.environ,DBUS_SYSTEM_BUS_ADDRESS=os.environ['DBUS_SESSION_BUS_ADDRESS']),stdout=subprocess.PIPE,text=True)
loop = GLib.MainLoop()
def stop():
    child.terminate()
    loop.quit()
    return False
GLib.timeout_add(2400,stop)
loop.run()
out=child.communicate(timeout=2)[0]
actual=signals if mode=='daemon' else [json.loads(s) for s in out.splitlines()]
expected=[{'available':True,'paired_airpods':[{'connected':True,'battery_percent':b if b<=100 else None,'transport_state':s,'adapter_usb_id':None}]} for s,b in zip(states,battery_values)]
for e in expected[:3]:
    e['paired_airpods'][0]['battery_components'] = {'left':{'percentage':43,'charging':None},'case':{'percentage':27,'charging':False}}
expected[3]['paired_airpods'][0]['battery_components'] = {'case':{'percentage':27,'charging':None,'stale':True}}
for e in expected:
    e['device_information']=None
    e['connected_airpods_epoch']='1'
assert actual==expected+[{'available':False,'paired_airpods':[],'device_information':None,'connected_airpods_epoch':None}],actual
assert calls==4,calls
print(mode+': component battery merge, nullable fields, conflicts and disappearance passed')
