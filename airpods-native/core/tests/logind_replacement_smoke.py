"""One private bus: absent, still-asleep, displaced stale reply, malformed and awake."""
import json
import os
import subprocess
import sys
from gi.repository import Gio, GLib

address = os.environ['DBUS_SESSION_BUS_ADDRESS']
assert address.startswith('nonce-tcp:host=127.0.0.1,')
V = GLib.Variant
bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
bus_iface = 'org.freedesktop.DBus'
objects = bus_iface + '.ObjectManager'
props = bus_iface + '.Properties'
login = 'org.freedesktop.login1'
manager = login + '.Manager'
login_path = '/org/freedesktop/login1'
api = 'org.airpodsnative.Observer1'
api_path = '/org/airpodsnative/Observer1'
phase = 'awake'
probes = []
snapshots = []
statuses = []

def client():
    return Gio.DBusConnection.new_for_address_sync(address,
        Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT |
        Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION,None,None)

def own(c,name,acquire=True):
    method = 'RequestName' if acquire else 'ReleaseName'
    args = V('(su)',(name,4)) if acquire else V('(s)',(name,))
    assert c.call_sync(bus_iface,'/org/freedesktop/DBus',bus_iface,method,args,
                       None,Gio.DBusCallFlags.NONE,1000,None).unpack()==(1,)

def edge(c,value):
    c.emit_signal(None,login_path,manager,'PrepareForSleep',V('(b)',(value,)))

def logout(c):
    own(c,login,False)

def change(target, name, previous=None):
    global phase
    if previous:
        logout(previous)
    phase=name
    own(target,login)
    return False

def sleep():
    global phase
    phase='asleep'
    edge(first,True)
    logout(first)
    edge(adversary,False)
    return False

def property_get(c,sender,path,iface,method,params,inv):
    label=labels[c.get_unique_name()]
    assert (path,iface,method,params.unpack())==(login_path,props,'Get',(manager,'PreparingForSleep'))
    probes.append(label)
    if label=='stale':
        GLib.timeout_add(20,change,malformed,'malformed',stale)
        GLib.timeout_add(140,lambda:(inv.return_value(V('(v)',(V('b',False),))),False)[1])
    elif label=='malformed':
        inv.return_value(V('(v)',(V('s','false'),)))
    else:
        inv.return_value(V('(v)',(V('b',label=='asleep'),)))

def snapshot(c,sender,path,iface,method,params,inv):
    snapshots.append(phase)
    adapter='/org/bluez/hci900'
    device=adapter+'/dev_02_00_00_00_00_42'
    entries={adapter:{'org.bluez.Adapter1':{'Address':V('s','02:00:00:00:00:90')}},
            device:{'org.bluez.Device1':{'Name':V('s','Test AirPods'),'Connected':V('b',True),
                'Paired':V('b',True),'Address':V('s','02:00:00:00:00:42'),'Adapter':V('o',adapter)}}}
    inv.return_value(V('(a{oa{sa{sv}}})',(entries,)))

i=Gio.DBusNodeInfo.new_for_xml('<node><interface name="'+objects+'"><method name="GetManagedObjects"><arg type="a{oa{sa{sv}}}" direction="out"/></method></interface></node>')
bus.register_object('/',i.interfaces[0],snapshot,None,None)
j=Gio.DBusNodeInfo.new_for_xml('<node><interface name="'+props+'"><method name="Get"><arg type="s"/><arg type="s"/><arg type="v" direction="out"/></method></interface></node>')
first, adversary, asleep, stale, malformed, recovered = [client() for _ in range(6)]
labels={}
for c,label in ((asleep,'asleep'),(stale,'stale'),(malformed,'malformed'),(recovered,'awake')):
    labels[c.get_unique_name()]=label
    c.register_object(login_path,j.interfaces[0],property_get,None,None)
own(bus,'org.bluez')
own(first,login)
mode=sys.argv[2]
if mode=='daemon':
    def changed(c,s,p,i,n,args,data):
        statuses.append(json.loads(args.unpack()[0]))
    bus.signal_subscribe(api,api,'StatusChanged',api_path,None,Gio.DBusSignalFlags.NONE,changed,None)
child=subprocess.Popen([sys.argv[1],mode],text=True,stdout=subprocess.PIPE,
                       env=dict(os.environ,DBUS_SYSTEM_BUS_ADDRESS=address))
loop=GLib.MainLoop()
GLib.timeout_add(250,sleep)
GLib.timeout_add(520,change,asleep,'replacement_asleep')
GLib.timeout_add(770,change,stale,'stale',asleep)
GLib.timeout_add(1200,change,recovered,'replacement_awake',malformed)
GLib.timeout_add(1690,lambda:(loop.quit(),False)[1])
try:
    loop.run()
finally:
    child.terminate()
    output=child.communicate(timeout=2)[0]
if mode=='watch':
    statuses=[json.loads(line) for line in output.splitlines()]
assert probes==['asleep','stale','malformed','awake'],probes
assert snapshots==['awake','replacement_awake'],(snapshots,statuses)
assert [(x['available'],x['connected_airpods_epoch']) for x in statuses]==[(True,'1'),(False,None),(True,'2')],statuses
print(mode,'absent, asleep, stale displaced reply, invalid reply blocked; recovery only after valid awake replacement')
