"""Real daemon; synthetic isolated bus only. No actual radio/audio."""
import json,os,re,signal,sys,subprocess,tempfile,threading,time
from gi.repository import Gio,GLib
V=GLib.Variant
address=os.environ["DBUS_SESSION_BUS_ADDRESS"]
assert address.startswith("nonce-tcp:host=127.0.0.1,")
F=Gio.DBusConnectionFlags
def connection():
    return Gio.DBusConnection.new_for_address_sync(address,F.AUTHENTICATION_CLIENT|F.MESSAGE_BUS_CONNECTION,None,None)
def call(bus,service,path,iface,method,args=None):
    return bus.call_sync(service,path,iface,method,args,None,Gio.DBusCallFlags.NO_AUTO_START,11000,None).unpack()
DB="org.freedesktop.DBus"
API="org.airpodsnative.Observer1"
HAND="org.airpodsnative.Handoff1"
HPATH="/org/airpodsnative/Handoff1"
SHELL="org.gnome.Shell"
BLUE="org.bluez"
DEV=BLUE+".Device1"
AD=BLUE+".Adapter1"
a="/org/bluez/hci900"
b="/org/bluez/hci901"
d=a+"/dev_02_00_00_00_00_42"
e=b+"/dev_02_00_00_00_00_42"
manager,ui,other,replacement=(connection() for _ in range(4))
record=[]
GS=BLUE+".GattService1"
GC=BLUE+".GattCharacteristic1"
gs=d+"/service900"
gc=gs+"/char901"
uuid=lambda n:f"0000{n}-0000-1000-8000-00805f9b34fb"
options=dict(two=False,powered=True,blocked=False,connected=True,owner_loss=False,model=None)
def own(c,name,yes=True):
    method,arg=("RequestName",V("(su)",(name,4))) if yes else ("ReleaseName",V("(s)",(name,)))
    assert call(c,DB,"/org/freedesktop/DBus",DB,method,arg)==(1,)
own(manager,BLUE)
own(ui,SHELL)
def objmgr(_conn,_sender,_path,_iface,_name,_args,inv):
    def local(address):
        return {AD:{"Address":V("s",address),"Powered":V("b",options["powered"])}}
    def pair(parent,label="Fixture AirPods"):
        return {DEV:{"Name":V("s",label),"Alias":V("s","arbitrary"),
          "Connected":V("b",options["connected"]),"Paired":V("b",True),"Blocked":V("b",options["blocked"]),
          "Address":V("s","02:00:00:00:00:42"),"Adapter":V("o",parent),"ServicesResolved":V("b",True),
          "UUIDs":V("as",["0000110b-0000-1000-8000-00805f9b34fb"])}}
    rows={a:local("02:00:00:00:00:90"),d:pair(a)}
    if options["model"] is not None:
        rows[gs]={GS:{"UUID":V("s",uuid("180a")),"Primary":V("b",True),"Device":V("o",d)}}
        rows[gc]={GC:{"UUID":V("s",uuid("2a24")),"Service":V("o",gs),"Value":V("ay",options["model"].encode("ascii"))}}
    if options["two"]:
        rows.update({b:local("02:00:00:00:00:91"),e:pair(b)})
    inv.return_value(V("(a{oa{sa{sv}}})",(rows,)))
def connect(_conn,_sender,path,_iface,name,_args,inv):
    record.append((path,name))
    assert path==d and name=="Disconnect"
    if options["owner_loss"]:
        own(manager,BLUE,False)
        own(replacement,BLUE)
    inv.return_value(V("()",()))
o=Gio.DBusNodeInfo.new_for_xml('<node><interface name="org.freedesktop.DBus.ObjectManager"><method name="GetManagedObjects"><arg type="a{oa{sa{sv}}}" direction="out"/></method></interface></node>')
i=Gio.DBusNodeInfo.new_for_xml('<node><interface name="org.bluez.Device1"><method name="Disconnect"/></interface></node>')
for c in (manager,replacement):
    c.register_object("/",o.interfaces[0],objmgr,None,None)
    c.register_object(d,i.interfaces[0],connect,None,None)
enabled=len(sys.argv)>2
temporary=tempfile.TemporaryDirectory()
pidfile=temporary.name+"/worker"
proc=subprocess.Popen([sys.argv[1],"daemon",*(["--local-release","--local-observations","--local-idle-view"] if enabled else [])],
    env=dict(os.environ,DBUS_SYSTEM_BUS_ADDRESS=address,HANDOFF_TEST_LOCAL="1",
      HANDOFF_TEST_CHILD_LOG=pidfile,HANDOFF_TEST_IDLE_VIEW="1"))
def request(w,m,args=None):
    return call(w,API,HPATH,HAND,m,args)[0]
def prepare(epoch,selector="0b05:17cb",caller=ui):
    return request(caller,"PrepareLocalRelease",V("(ss)",(selector,epoch)))
def confirm(token,epoch,selector="0b05:17cb",caller=ui):
    return request(caller,"ConfirmLocalRelease",V("(sss)",(selector,epoch,token)))
def status():
    raw=json.loads(request(ui,"GetStatus"))
    assert raw["route_plan"] is None and raw["iphone_state"]=="unknown"
    return raw
def wait(fn):
    limit=time.monotonic()+4
    while time.monotonic()<limit:
        try:
            value=fn(status())
            if value:return value
        except GLib.Error:pass
        time.sleep(.025)
    raise AssertionError("fixture timeout")
def scenario_signal(key,value,path=d,iface=DEV,kind="b"):
    manager.emit_signal(None,path,DB+".Properties","PropertiesChanged",V("(sa{sv}as)",(iface,{key:V(kind,value)},[])))
def scenarios():
    first=wait(lambda s:s["lease_epoch"])
    xml,=call(ui,API,HPATH,DB+".Introspectable","Introspect")
    definition=Gio.DBusNodeInfo.new_for_xml(xml).lookup_interface(HAND)
    assert bool(definition.lookup_method("PrepareLocalRelease"))==enabled
    assert definition.lookup_method("PrepareLocalConnect") is None
    if not enabled:return
    wait(lambda s:s["local_idle_view"]=="quiet-view")
    assert prepare(first)=="" # No exact public DIS model.
    options["model"]="A3048";assert prepare(first)==""
    options["model"]="A3047"
    try:prepare(first,caller=other)
    except GLib.Error as er:assert Gio.DBusError.get_remote_error(er)==DB+".Error.AccessDenied"
    else:raise AssertionError("wrong caller")
    assert prepare(first,"auto")=="" and prepare("999")==""
    token=prepare(first)
    assert re.fullmatch("[0-9a-f]{32}",token) and not record
    assert confirm(token,first,"0bda:a728")=="refused"
    assert request(ui,"CancelLocalRelease") and confirm(token,first)=="refused"
    options["two"]=True
    assert prepare(first)=="" and not record
    options["two"]=False
    token=prepare(first)
    assert token and confirm(token,first)=="accepted-unverified"
    assert confirm(token,first)=="refused" and record==[(d,"Disconnect")]
    token=prepare(first)
    assert token
    with open(pidfile) as f:pid=int(f.readlines()[-1])
    os.kill(pid,signal.SIGUSR1)
    wait(lambda s:s["local_idle_view"]=="visible-busy")
    assert confirm(token,first)=="refused" and prepare(first)=="" and len(record)==1
    os.kill(pid,signal.SIGUSR2)
    wait(lambda s:s["local_idle_view"]=="unknown")
    assert prepare(first)=="" and len(record)==1
    options["connected"]=False;scenario_signal("Connected",False)
    wait(lambda s:s["lease_epoch"] is None)
    options["connected"]=True;scenario_signal("Connected",True)
    fresh=wait(lambda s:s["lease_epoch"] and s["local_idle_view"]=="quiet-view" and s["lease_epoch"])
    assert fresh!=first and not prepare(first)
    token=prepare(fresh);assert token
    options["owner_loss"]=True
    assert confirm(token,fresh)=="uncertain" and len(record)==2
    assert confirm(token,fresh)=="refused" and len(record)==2
    print("private Release: exact A3047 and quiet epoch, no default/auto, owner loss uncertain")
result=[]
def worker():
    try:scenarios()
    except BaseException as er:result.append(er)
    finally:result.append(None)
th=threading.Thread(target=worker,daemon=True)
th.start()
try:
    context=GLib.MainContext.default()
    while th.is_alive():
        while context.pending():context.iteration(False)
        time.sleep(.003)
    if result[0] is not None:raise result[0]
    if not enabled:print("default daemon exposes no Release methods")
finally:
    proc.terminate();proc.wait(timeout=3);temporary.cleanup()
