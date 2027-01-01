"""Inert D-Bus name holder; no provider process, radio or service method."""
import os,subprocess,sys
from gi.repository import Gio,GLib
assert os.environ["DBUS_SESSION_BUS_ADDRESS"].startswith("nonce-tcp:host=127.0.0.1,")
bus=Gio.bus_get_sync(Gio.BusType.SESSION)
name="io.github.Lucenx9.PlasmaPods"
V=GLib.Variant
db="org.freedesktop.DBus"
path="/org/freedesktop/DBus"
def invoke(method,body):
    return bus.call_sync(db,path,db,method,body,None,Gio.DBusCallFlags.NO_AUTO_START,1000,None).unpack()
assert invoke("RequestName",V("(su)",(name,4)))==(1,)
subprocess.run([sys.argv[1],"--exact","managed_provider::tests::private_bus_missing_pid"],timeout=8,check=True,
    env=dict(os.environ,AIRPODS_TEST_MANAGED_PRIVATE_TCP="1"))
assert invoke("GetNameOwner",V("(s)",(name,)))==(bus.get_unique_name(),)
print("private D-Bus exact owner without kernel PID denied, foreign claimant untouched")
