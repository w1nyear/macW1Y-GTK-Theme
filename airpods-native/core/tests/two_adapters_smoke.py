"""Drive the real observer against two synthetic adapters on a fresh private bus."""
import json
import os
import subprocess
import sys
from gi.repository import Gio, GLib

address = os.environ['DBUS_SESSION_BUS_ADDRESS']
assert address.startswith('nonce-tcp:host=127.0.0.1,'), 'expected isolated localhost nonce-tcp bus'
bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
V = GLib.Variant
dbus = 'org.freedesktop.DBus'
obj = dbus+'.ObjectManager'
props = dbus+'.Properties'
a1, d1, t1, b1 = ['org.bluez.'+n for n in ('Adapter1','Device1','MediaTransport1','Battery1')]
broadcom, realtek = '/synthetic/broadcom', '/synthetic/realtek'
b_pods, r_pods, keyboard = broadcom+'/pods', realtek+'/pods', realtek+'/keyboard'
stream, case = '/synthetic/opaque_transport', '/synthetic/opaque_component'
api = 'org.airpodsnative.Observer1'
api_path = '/org/airpodsnative/Observer1'

def ownership(method, signature, values):
    return bus.call_sync(dbus, '/org/freedesktop/DBus', dbus, method,
                         V(signature,values), None, Gio.DBusCallFlags.NONE, 1500, None).unpack()

assert ownership('RequestName','(su)',('org.bluez',4))[0] == 1, 'private BlueZ name already owned'
mode = sys.argv[2] if len(sys.argv)>2 else 'watch'
assert mode in ('watch','daemon')
phases = [(True,'idle',70), (True,'pending',70), (True,'active',67),
          (False,None,None), (True,'idle',65), (True,'active',64)]
position = 0
inbound = []
def incoming(conn,message,is_incoming,data):
    if is_incoming and message.get_message_type()==Gio.DBusMessageType.METHOD_CALL:
        if message.get_destination() in ('org.bluez',bus.get_unique_name()):
            inbound.append((message.get_path(),message.get_interface(),message.get_member()))
    return message.copy()
filter_id = bus.add_filter(incoming,None)

def advanced():
    global position
    position += 1
    if position >= len(phases):
        return False
    connected, transport, _ = phases[position]
    if position in (3,4):
        bus.emit_signal(None,b_pods,props,'PropertiesChanged',
                        V('(sa{sv}as)',(d1,{'Connected':V('b',connected)},[])))
    else:
        bus.emit_signal(None,stream,props,'PropertiesChanged',
                        V('(sa{sv}as)',(t1,{'State':V('s',transport)},[])))
    return False

def snapshot(conn,sender,path,iface,method,args,invocation):
    assert (path,iface,method)==('/',obj,'GetManagedObjects')
    connected, transport, percent = phases[position]
    def device(adapter,name,is_connected):
        return {d1:{'Adapter':V('o',adapter),'Name':V('s',name),
                    'Paired':V('b',True),'Connected':V('b',is_connected)}}
    entries = {
      broadcom:{a1:{'Alias':V('s','Synthetic Broadcom'),'Powered':V('b',True)}},
      realtek:{a1:{'Alias':V('s','Synthetic Realtek'),'Powered':V('b',True)}},
      b_pods:device(broadcom,'Synthetic AirPods',connected),
      r_pods:device(realtek,'Synthetic AirPods',False),
      keyboard:device(realtek,'Synthetic Keyboard',True),
      # Stale component still in registry while disconnected; must not be output.
      case:{b1:{'Device':V('o',b_pods),'Identifier':V('s','case'),
                'Percentage':V('y',percent if percent is not None else 67),
                'Charging':V('b',False)}}
    }
    if transport is not None:
        entries[stream]={t1:{'Device':V('o',b_pods),'State':V('s',transport)}}
    invocation.return_value(V('(a{oa{sa{sv}}})',(entries,)))
    GLib.timeout_add(220,advanced)

xml = '<node><interface name="'+obj+'"><method name="GetManagedObjects"><arg type="a{oa{sa{sv}}}" direction="out"/></method></interface></node>'
info=Gio.DBusNodeInfo.new_for_xml(xml)
bus.register_object('/',info.interfaces[0],snapshot,None,None)
signals=[]
if mode=='daemon':
    def monitor(conn,sender,path,iface,member,params,data):
        signals.append(json.loads(params.unpack()[0]))
    sid=bus.signal_subscribe(api,api,'StatusChanged',api_path,None,Gio.DBusSignalFlags.NONE,monitor,None)
child=subprocess.Popen([sys.argv[1],mode],env=dict(os.environ,DBUS_SYSTEM_BUS_ADDRESS=address),
                       stdout=subprocess.PIPE,text=True)
loop=GLib.MainLoop()
def stop():
    child.terminate()
    loop.quit()
    return False
GLib.timeout_add(2600,stop)
loop.run()
out=child.communicate(timeout=2)[0]
actual=signals if mode=='daemon' else [json.loads(l) for l in out.splitlines()]
expected=[]
for connected,state,percent in phases:
    off={'connected':False,'battery_percent':None,'transport_state':'unknown','adapter_usb_id':None}
    primary=off if not connected else {'connected':True,'battery_percent':None,'transport_state':state,
      'adapter_usb_id':None,'battery_components':{'case':{'percentage':percent,'charging':False}}}
    expected.append({'available':True,'paired_airpods':[off,primary],'device_information':None,'connected_airpods_epoch':None})
assert actual==expected,(actual,expected)
assert inbound==[('/',obj,'GetManagedObjects')]*len(phases),inbound
bus.remove_filter(filter_id)
print(mode+': six synthetic snapshots, reconnect, case charge, unrelated keyboard excluded, 6 reads / 0 writes')
