"""Real daemon; synthetic isolated bus only. No actual radio/audio."""
from pathlib import Path
import importlib.util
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
spec=importlib.util.spec_from_file_location("advisory_writer",Path(__file__).resolve().parents[2]/"advisory-writer"/"phone-advisory.py")
writer=importlib.util.module_from_spec(spec);spec.loader.exec_module(writer)
sd=connection()
SD="org.freedesktop.systemd1"
SD_PATH="/org/freedesktop/systemd1"
UNIT_PATH=SD_PATH+"/unit/pipewire"
own(sd,SD)
def reg(path,iface,member,arg,ret,cb):
    definition=Gio.DBusNodeInfo.new_for_xml(f'<node><interface name="{iface}"><method name="{member}"><arg type="{arg}" direction="in"/><arg type="{ret}" direction="out"/></method></interface></node>')
    sd.register_object(path,definition.interfaces[0],cb,None,None)
def unit(_c,_s,_p,_i,_m,arg,iv):
    assert arg.unpack()==("pipewire.service",)
    iv.return_value(V("(o)",(UNIT_PATH,)))
def prop(_c,_s,_p,_i,_m,arg,iv):
    props={"MainPID":V("u",10950)}
    if arg.unpack()==(SD+".Unit",):
        props={"Id":V("s","pipewire.service"),"FragmentPath":V("s","/usr/lib/systemd/user/pipewire.service"),"ActiveState":V("s","active"),"SubState":V("s","running")}
    iv.return_value(V("(a{sv})",(props,)))
reg(SD_PATH,SD+".Manager","GetUnit","s","o",unit)
reg(UNIT_PATH,DB+".Properties","GetAll","s","a{sv}",prop)
enabled=len(sys.argv)>2
temporary=tempfile.TemporaryDirectory()
pidfile=temporary.name+"/worker"
graph=Path(temporary.name)/"graph"
graph.write_text("quiet")
runtime=Path(os.environ["NOTICE_TEST_RUNTIME"])
inbox=runtime/writer.DIR
ssh={"SSH_CONNECTION":"192.0.2.1 12345 192.0.2.2 22"}
def submit(version):
    event=writer.EVENT_V3 if version==3 else writer.EVENT
    a=writer.receive_v2(runtime,dict(ssh,SSH_ORIGINAL_COMMAND="prepare "+event),writer.now,version)
    return writer.receive_v2(runtime,dict(ssh,SSH_ORIGINAL_COMMAND=event+" "+a["token"]),writer.now,version)
combined=enabled and os.environ.get("AIRPODS_FIXTURE_COMBINED")=="1"
readback_flags=["--provider-readback","--provider-readback-events","--provider-graph-evidence",
                "--provider-ear-autopause","--lab-provider-ear-resume"] if combined else []
proc=subprocess.Popen([sys.argv[1],"daemon",*readback_flags,*(["--notice-release","--phone-advisory","--proposal-review","--phone-review-advisory","--local-observations","--local-idle-view"] if enabled else [])],
    env=dict(os.environ,DBUS_SYSTEM_BUS_ADDRESS=address,HANDOFF_TEST_LOCAL="1",
      HANDOFF_TEST_CHILD_LOG=pidfile,NOTICE_MOCK_GRAPH=str(graph),HANDOFF_TEST_IDLE_VIEW="1"))
def request(w,m,args=None):
    return call(w,API,HPATH,HAND,m,args)[0]
def prepare(epoch,selector="0b05:17cb",caller=ui):
    return request(caller,"PrepareNoticeRelease",V("(ss)",(selector,epoch)))
def confirm(token,epoch,selector="0b05:17cb",caller=ui):
    return request(caller,"ConfirmNoticeRelease",V("(sss)",(selector,epoch,token)))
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
    assert bool(definition.lookup_method("PrepareNoticeRelease"))==enabled
    assert definition.lookup_method("PrepareLocalConnect") is None
    assert bool(definition.lookup_method("PrepareWearPauseAndResume"))==combined
    if combined:
        assert request(ui,"PrepareWearPauseAndResume",V("(s)",(first,)))==""
        print("combined flags / provider clear: notice only can acquire consent")
    if not enabled:return
    wait(lambda s:s["local_idle_view"]=="quiet-view")
    assert not prepare(first) # no actual exact public model
    options["model"]="A3047"
    try:prepare(first,caller=other)
    except GLib.Error as er:assert Gio.DBusError.get_remote_error(er)==DB+".Error.AccessDenied"
    else:raise AssertionError("wrong caller")
    def arm(epoch=first):
        token=prepare(epoch)
        assert re.fullmatch("[0-9a-f]{32}",token)
        assert confirm(token,epoch) is True
        assert confirm(token,epoch) is False
    review=request(ui,"PrepareProposalReview",V("(s)",(first,)))
    assert review and request(ui,"ConfirmProposalReview",V("(ss)",(first,review)))
    assert submit(2)["scope"]=="local-review-only"
    wait(lambda s:s["phone_review_advisory"])
    assert not record
    graph.write_text("capture")
    arm();assert submit(3)["scope"]=="local-account-trigger-only"
    wait(lambda s:s["notice_release"]["state"]=="refused");assert not record
    graph.write_text("late")
    arm();submit(3)
    wait(lambda s:s["notice_release"]["state"]=="refused");assert not record
    graph.write_text("unknown")
    arm();submit(3)
    wait(lambda s:s["notice_release"]["state"]=="refused");assert not record
    # Current GNOME Shell owner changes after the consent; old versioned advisory cannot act.
    arm()
    old=(inbox/"notice-v3.grant").read_bytes().split(b"\t")
    own(ui,SHELL,False);own(other,SHELL)
    wait(lambda s:s["notice_release"]["state"]=="off")
    (inbox/"notice-v3.receipt").write_bytes(b"\t".join(old))
    time.sleep(.1);assert not record
    own(other,SHELL,False);own(ui,SHELL)
    graph.write_text("quiet")
    arm();submit(3)
    wait(lambda s:s["notice_release"]["state"]=="accepted-unverified")
    assert record==[(d,"Disconnect")]
    os.utime(inbox/"notice-v3.receipt",None)
    time.sleep(.15);assert len(record)==1
    arm()
    old=(inbox/"notice-v3.grant").read_bytes().split(b"\t")
    options["connected"]=False;scenario_signal("Connected",False)
    wait(lambda s:s["lease_epoch"] is None)
    # Matching old nonce cannot resurrect a revoked in-memory grant.
    old[4]=str(writer.now()).encode("ascii")
    (inbox/"notice-v3.receipt").write_bytes(b"\t".join(old))
    time.sleep(.15);assert len(record)==1
    print("native NoticeRelease: exact A3047 + separate grant/writer, legacy no action, fresh quiet only once, expired sample/capture/replay/epoch loss denied")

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
