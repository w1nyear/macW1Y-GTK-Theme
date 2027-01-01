"""Real daemon; synthetic isolated bus only. No actual radio/audio."""
import json,os,re,sys,subprocess,threading,time,importlib.util
from pathlib import Path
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
GS=BLUE+".GattService1"; GC=BLUE+".GattCharacteristic1"
gs=d+"/service900"; gc=gs+"/char901"
uuid=lambda n:f"0000{n}-0000-1000-8000-00805f9b34fb"
options=dict(two=False,ambiguous=False,powered=True,blocked=False,connected=False,owner_loss=False,model=None)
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
          "Address":V("s","02:00:00:00:00:42"),"Adapter":V("o",parent),"ServicesResolved":V("b",False),
          "UUIDs":V("as",["0000110b-0000-1000-8000-00805f9b34fb"])}}
    rows={a:local("02:00:00:00:00:90"),d:pair(a)}
    if options["model"] is not None:
        rows[gs]={GS:{"UUID":V("s",uuid("180a")),"Primary":V("b",True),"Device":V("o",d)}}
        rows[gc]={GC:{"UUID":V("s",uuid("2a24")),"Service":V("o",gs),"Value":V("ay",options["model"].encode("ascii"))}}
    if options["two"]:
        rows.update({b:local("02:00:00:00:00:91"),e:pair(b)})
    if options["ambiguous"]:
        rows[a+"/dev_02_00_00_00_00_43"]=pair(a)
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
combined=enabled and os.environ.get("RETURN_FIXTURE_COMBINED")=="1"
spec=importlib.util.spec_from_file_location("advisory_writer",Path(__file__).resolve().parents[2]/"advisory-writer"/"phone-advisory.py")
writer=importlib.util.module_from_spec(spec);spec.loader.exec_module(writer)
os.umask(0o077)
runtime=Path(os.environ["RETURN_TEST_RUNTIME"])
inbox=runtime/writer.DIR
ssh={"SSH_CONNECTION":"192.0.2.1 12345 192.0.2.2 22"}
proc=subprocess.Popen([sys.argv[1],"daemon",*(["--return-shortcut","--phone-advisory","--local-connect"] if enabled else []),*(["--notice-release","--local-idle-view","--local-release","--proposal-review","--phone-review-advisory"] if combined else [])],env=dict(os.environ,DBUS_SYSTEM_BUS_ADDRESS=address))
def request(w,m,args=None):return call(w,API,HPATH,HAND,m,args)[0]
def prepare(selector="0b05:17cb",caller=ui):return request(caller,"PrepareReturnShortcut",V("(s)",(selector,)))
def confirm(token,selector="0b05:17cb",caller=ui):return request(caller,"ConfirmReturnShortcut",V("(ss)",(selector,token)))
def status():return json.loads(request(ui,"GetStatus"))
def wait(fn):
    limit=time.monotonic()+4
    while time.monotonic()<limit:
        try:
            if fn(status()):return
        except GLib.Error:pass
        time.sleep(.025)
    raise AssertionError("fixture timeout")
def change(key,value,path=d,iface=DEV):
    manager.emit_signal(None,path,DB+".Properties","PropertiesChanged",V("(sa{sv}as)",(iface,{key:V("b",value)},[])))
def submit():
    a=writer.receive_v2(runtime,dict(ssh,SSH_ORIGINAL_COMMAND="prepare "+writer.EVENT_V4),writer.now,4)
    return writer.receive_v2(runtime,dict(ssh,SSH_ORIGINAL_COMMAND=writer.EVENT_V4+" "+a["token"]),writer.now,4)
def assert_refused(fn):
    try:fn()
    except (writer.Refused, OSError):return
    raise AssertionError("writer should refuse")
def arm():
    token=prepare()
    assert re.fullmatch("[0-9a-f]{32}",token)
    assert confirm(token) is True
    assert confirm(token) is False
    return (inbox/"return-v4.grant").read_bytes()
def scenarios():
    wait(lambda s:s["lease_epoch"] is None and s["iphone_state"]=="unknown")
    xml,=call(ui,API,HPATH,DB+".Introspectable","Introspect")
    definition=Gio.DBusNodeInfo.new_for_xml(xml).lookup_interface(HAND)
    assert bool(definition.lookup_method("PrepareReturnShortcut"))==enabled
    assert bool(definition.lookup_method("PrepareNoticeRelease"))==combined
    if not enabled:
        assert "return_shortcut" not in status()
        return
    try:prepare(caller=other)
    except GLib.Error as er:assert Gio.DBusError.get_remote_error(er)==DB+".Error.AccessDenied"
    else:raise AssertionError("wrong caller")
    assert prepare("auto")=="" and prepare()==""
    options["model"]="A3048";assert prepare()==""
    options["model"]="A3047"
    options["connected"]=True;assert prepare()==""
    options["connected"]=False
    options["powered"]=False;assert prepare()==""
    options["powered"]=True
    options["ambiguous"]=True;assert prepare()==""
    options["ambiguous"]=False
    options["blocked"]=True;assert prepare()==""
    options["blocked"]=False
    assert_refused(submit)
    old=arm();assert not record and prepare()==""
    if combined:
        assert status()["return_shortcut"]["state"]=="armed"
        assert request(ui,"ConfirmNoticeRelease",V("(sss)",("0b05:17cb","1","0"*32))) is False
        assert request(ui,"CancelNoticeRelease") is True
        assert status()["return_shortcut"]["state"]=="armed" and not record
        assert_refused(lambda:writer.receive_v2(runtime,dict(ssh,SSH_ORIGINAL_COMMAND="prepare "+writer.EVENT_V3),writer.now,3))
        assert_refused(lambda:writer.receive_v2(runtime,dict(ssh,SSH_ORIGINAL_COMMAND="prepare "+writer.EVENT),writer.now,2))
    # Forced-command writer cannot complete the same challenge from different peer context.
    a1=writer.receive_v2(runtime,dict(ssh,SSH_ORIGINAL_COMMAND="prepare "+writer.EVENT_V4),writer.now,4)
    assert_refused(lambda:writer.receive_v2(runtime,dict(ssh,SSH_CONNECTION="192.0.2.3 12345 192.0.2.2 22",SSH_ORIGINAL_COMMAND=writer.EVENT_V4+" "+a1["token"]),writer.now,4))
    assert not record
    assert request(ui,"CancelReturnShortcut")
    assert_refused(submit)
    # Even same-UID notice receipts from older grant or a different profile cannot act.
    (inbox/"return-v4.receipt").write_bytes(old)
    time.sleep(.1);assert not record
    old=arm()
    v3=old.replace(b"4\t",b"3\t",1)
    (inbox/"return-v4.receipt").write_bytes(v3)
    time.sleep(.15);assert not record
    (inbox/"notice-v3.receipt").write_bytes(v3)
    time.sleep(.1);assert not record
    (inbox/"return-v4.receipt").unlink()
    assert submit()["scope"]=="local-account-user-operated-return-only"
    wait(lambda s:s["return_shortcut"]["state"]=="accepted-unverified")
    assert record==[(d,"Connect")]
    assert_refused(submit)
    os.utime(inbox/"return-v4.receipt",None);time.sleep(.12);assert len(record)==1
    # Any observed pair/scope change invalidates even if restored.
    old=arm()
    options["connected"]=True;change("Connected",True)
    time.sleep(.12);options["connected"]=False;change("Connected",False)
    wait(lambda s:s["return_shortcut"]["state"]=="off")
    (inbox/"return-v4.receipt").write_bytes(old)
    time.sleep(.12);assert len(record)==1
    old=arm();own(ui,SHELL,False);own(other,SHELL)
    wait(lambda s:s["return_shortcut"]["state"]=="off")
    (inbox/"return-v4.receipt").write_bytes(old)
    time.sleep(.12);assert len(record)==1
    own(other,SHELL,False);own(ui,SHELL)
    old=arm();options["model"]="A3048" # unobserved drift still refused at dispatch
    # Real writer submit (no actual SSH).
    submit()
    wait(lambda s:s["return_shortcut"]["state"]=="refused")
    assert len(record)==1;options["model"]="A3047"
    old=arm()
    # Verify real timerfd expiration, not forged timestamp arithmetic.
    deadline=int(old.strip().split(b"\t")[-1])
    limit=time.monotonic()+33
    while time.monotonic()<limit and writer.now()<=deadline+50:time.sleep(.04)
    wait(lambda s:s["return_shortcut"]["state"]=="off")
    assert_refused(submit);assert len(record)==1
    old=arm();options["owner_loss"]=True;submit()
    wait(lambda s:s["return_shortcut"]["state"]=="uncertain")
    assert record==[(d,"Connect"),(d,"Connect")]
    if combined:print("combined ReturnShortcut + NoticeRelease + proposal review: legacy, v2 and v3 actions cannot reuse v4 authorization")
    print("private ReturnShortcut: strict model + adapter, one manual account request per grant, cancellation/replay/old profile/drift/real expiry/owner loss denied or uncertain")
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
    if not enabled:print("default daemon exposes no ReturnShortcut methods")
finally:
    proc.terminate();proc.wait(timeout=3)
