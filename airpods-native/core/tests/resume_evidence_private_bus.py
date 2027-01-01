#!/usr/bin/python3
"""Run the Rust probe against inert GetAll on a disposable D-Bus session."""
import os, subprocess, sys
from gi.repository import Gio, GLib
V=GLib.Variant
bus=Gio.bus_get_sync(Gio.BusType.SESSION)
name="org.mpris.MediaPlayer2.AirPodsNativeResumeFixture"
player="org.mpris.MediaPlayer2.Player"
path="/org/mpris/MediaPlayer2"
xml="""<node><interface name='org.freedesktop.DBus.Properties'><method name='GetAll'>
 <arg type='s' direction='in'/><arg type='a{sv}' direction='out'/>
 </method></interface></node>"""
reads=[]
def getall(_bus,_sender,_path,_iface,method,args,iv):
    assert method=="GetAll" and args.unpack()==(player,)
    reads.append(method)
    iv.return_value(V("(a{sv})",({"PlaybackStatus":V("s","Paused"),"CanControl":V("b",True),
        "CanPlay":V("b",True),"Metadata":V("a{sv}",{"mpris:trackid":V("o","/private/fixture")})},)))
node=Gio.DBusNodeInfo.new_for_xml(xml)
reg=bus.register_object(path,node.interfaces[0],getall,None,None)
assert reg
bus.call_sync("org.freedesktop.DBus","/org/freedesktop/DBus","org.freedesktop.DBus","RequestName",
              V("(su)",(name,4)),None,Gio.DBusCallFlags.NONE,1000,None)
p=subprocess.Popen([sys.argv[1],"--exact","resume_evidence::tests::private_bus_fixture","--nocapture"],
    env=dict(os.environ,AIRPODS_TEST_PRIVATE_RESUME_PID=str(os.getpid())))
ctx=GLib.MainContext.default()
import time
until=time.monotonic()+8
while p.poll() is None and time.monotonic()<until:
    while ctx.pending():ctx.iteration(False)
    time.sleep(.01)
if p.poll() is None:p.kill()
assert p.wait()==0 and len(reads)==(0 if os.environ["DBUS_SESSION_BUS_ADDRESS"].startswith("nonce-tcp:host=127.0.0.1,") else 2)
