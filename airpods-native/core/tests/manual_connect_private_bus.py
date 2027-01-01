"""Real daemon; synthetic isolated bus only. No actual radio/audio."""
import json,os,re,sys,subprocess,threading,time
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
options=dict(two=False,powered=True,blocked=False,connected=False,owner_loss=False)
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
          "Address":V("s","02:00:00:00:00:42"),"Adapter":V("o",parent),
          "UUIDs":V("as",["0000110b-0000-1000-8000-00805f9b34fb"])}}
    rows={a:local("02:00:00:00:00:90"),d:pair(a)}
    if options["two"]:
        rows.update({b:local("02:00:00:00:00:91"),e:pair(b)})
    inv.return_value(V("(a{oa{sa{sv}}})",(rows,)))
def connect(_conn,_sender,path,_iface,name,_args,inv):
    record.append((path,name))
    assert path==d and name=="Connect"
    if options["owner_loss"]:
        own(manager,BLUE,False)
        own(replacement,BLUE)
    inv.return_value(V("()",()))
o=Gio.DBusNodeInfo.new_for_xml('<node><interface name="org.freedesktop.DBus.ObjectManager"><method name="GetManagedObjects"><arg type="a{oa{sa{sv}}}" direction="out"/></method></interface></node>')
i=Gio.DBusNodeInfo.new_for_xml('<node><interface name="org.bluez.Device1"><method name="Connect"/></interface></node>')
for c in (manager,replacement):
    c.register_object("/",o.interfaces[0],objmgr,None,None)
    c.register_object(d,i.interfaces[0],connect,None,None)
enabled=len(sys.argv)>2
proc=subprocess.Popen([sys.argv[1],"daemon",*(["--local-connect"] if enabled else [])],env=dict(os.environ,DBUS_SYSTEM_BUS_ADDRESS=address))
def request(w,m,args=None):
    return call(w,API,HPATH,HAND,m,args)[0]
def prepare(selector="auto",caller=ui):
    return request(caller,"PrepareLocalConnect",V("(s)",(selector,)))
def confirm(token,selector="auto",caller=ui):
    return request(caller,"ConfirmLocalConnect",V("(ss)",(selector,token)))
def change(key,value,path=d,iface=DEV):
    manager.emit_signal(None,path,DB+".Properties","PropertiesChanged",V("(sa{sv}as)",(iface,{key:V("b",value)},[])))
def scenarios():
    for _ in range(100):
        try:status=json.loads(request(ui,"GetStatus"));break
        except GLib.Error:time.sleep(.025)
    else:raise AssertionError("daemon unavailable")
    assert status["lease_epoch"] is None and status["route_plan"] is None and status["iphone_state"]=="unknown"
    xml,=call(ui,API,HPATH,DB+".Introspectable","Introspect")
    definition=Gio.DBusNodeInfo.new_for_xml(xml).lookup_interface(HAND)
    assert bool(definition.lookup_method("PrepareLocalConnect"))==enabled
    if not enabled:return
    try:prepare(caller=other)
    except GLib.Error as er:assert Gio.DBusError.get_remote_error(er)==DB+".Error.AccessDenied"
    else:raise AssertionError("wrong caller")
    assert prepare("bad")=="" and confirm("wrong")=="refused"
    token=prepare("0b05:17cb")
    assert re.fullmatch("[0-9a-f]{32}",token) and not record
    assert confirm(token,"auto")=="refused"
    assert request(ui,"CancelLocalConnect") and confirm(token,"0b05:17cb")=="refused"
    options["two"]=True
    assert prepare()=="" and not record
    token=prepare("0b05:17cb")
    assert token and confirm(token,"0b05:17cb")=="accepted-unverified"
    assert confirm(token,"0b05:17cb")=="refused" and record==[(d,"Connect")]
    options["two"]=False
    token=prepare()
    assert token
    options["powered"]=False;change("Powered",False,a,AD)
    assert confirm(token)=="refused" and len(record)==1
    options["powered"]=True;change("Powered",True,a,AD)
    options["blocked"]=True;assert prepare()==""
    options["blocked"]=False
    options["connected"]=True;assert prepare()==""
    options["connected"]=False
    token=prepare()
    own(ui,SHELL,False);own(other,SHELL)
    assert confirm(token,caller=other)=="refused" and len(record)==1
    own(other,SHELL,False);own(ui,SHELL)
    token=prepare();assert token
    options["owner_loss"]=True
    assert confirm(token)=="uncertain" and len(record)==2
    assert confirm(token)=="refused" and len(record)==2
    print("private Connect: exact selected paired target only, stale/ambiguous/cancel/replay denied, owner loss uncertain")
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
    if not enabled:print("default daemon exposes no Connect methods")
finally:
    proc.terminate();proc.wait(timeout=3)
