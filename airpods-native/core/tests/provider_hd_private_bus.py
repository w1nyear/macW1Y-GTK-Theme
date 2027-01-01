"""Real native daemon on a private bus; provider and BlueZ entirely fake."""
import json,os,subprocess,sys,tempfile,threading,time
from pathlib import Path
from gi.repository import Gio,GLib
V=GLib.Variant
busaddr=os.environ["DBUS_SESSION_BUS_ADDRESS"]
assert busaddr.startswith("nonce-tcp:host=127.0.0.1,")
mode=sys.argv[2] if len(sys.argv)>2 else "enabled"
F=Gio.DBusConnectionFlags
def conn():
    return Gio.DBusConnection.new_for_address_sync(busaddr,F.AUTHENTICATION_CLIENT|F.MESSAGE_BUS_CONNECTION,None,None)
b,ui,wrong,ext,sd,media=(conn() for _ in range(6))
DB="org.freedesktop.DBus"; BLUE="org.bluez"; SHELL="org.gnome.Shell"
DEV=BLUE+".Device1"; AD=BLUE+".Adapter1"
PROVIDER="io.github.Lucenx9.PlasmaPods"; LAB=PROVIDER+".LabBinding1"
OBSERVER="org.airpodsnative.Observer1"; HAND="org.airpodsnative.Handoff1"; HP="/org/airpodsnative/Handoff1"
device="/org/bluez/hci900/dev_02_00_00_00_00_42"; adapter="/org/bluez/hci900"
calls=[]
systemd_calls=[]
temporary=tempfile.TemporaryDirectory()
private=Path(temporary.name)
test_graph_kind=private/"kind"
test_graph_kind.write_text("exact")
test_graph_log=private/"calls"
SD="org.freedesktop.systemd1"
MANAGER=SD+".Manager"
SD_PATH="/org/freedesktop/systemd1"
UNIT_PATH=SD_PATH+"/unit/pipewire_2eservice"
state=dict(stock=False,pid=424243,player="Playing",track="/fixture/track1",order="before")
player_calls=[]

config=dict(epoch=51,other_epoch=False,bad=False,wear=("unknown","unknown",1,20))
EV=PROVIDER+".LabReadbackEvents1"
def call(c,service,path,iface,member,args=None):
    return c.call_sync(service,path,iface,member,args,None,Gio.DBusCallFlags.NO_AUTO_START,9000,None).unpack()
def own(c,n,yes=True):
    method,arg=("RequestName",V("(su)",(n,4))) if yes else ("ReleaseName",V("(s)",(n,)))
    assert call(c,DB,"/org/freedesktop/DBus",DB,method,arg)==(1,)
own(b,BLUE);own(ui,SHELL);own(ext,PROVIDER)
OTHER="io.github.anoryth.EarPort"
if mode=="conflict-bootstrap":own(media,OTHER)
GS=BLUE+".GattService1"; GC=BLUE+".GattCharacteristic1"
gs=device+"/service01"; gm=gs+"/char02"; gf=gs+"/char03"
def uuid(short):return "0000"+short+"-0000-1000-8000-00805f9b34fb"
what={"model":"A3047","firmware":"9B47","connected":True}
def bluez_props():
    dev={"Name":V("s","Fixture AirPods"),"Connected":V("b",what["connected"]),"Blocked":V("b",False),"Paired":V("b",True),
         "ServicesResolved":V("b",True),"Adapter":V("o",adapter),"Address":V("s","02:00:00:00:00:42"),"UUIDs":V("as",["74ec2172-0bad-4d01-8f77-997b2be0722a",uuid("110b")])}
    ad={"Address":V("s","02:00:00:00:00:90"),"Powered":V("b",True)}
    return dev,ad
def mock_blue(_conn,_sender,path,iface,method,arg,inv):
    dev,ad=bluez_props()
    if method=="GetAll":
        interface,=arg.unpack()
        assert (path,interface) in ((device,DEV),(adapter,AD))
        inv.return_value(V("(a{sv})",(dev if interface==DEV else ad,)))
    else:
        assert method=="GetManagedObjects"
        inv.return_value(V("(a{oa{sa{sv}}})",({device:{DEV:dev},adapter:{AD:ad},
            gs:{GS:{"UUID":V("s",uuid("180a")),"Device":V("o",device),"Primary":V("b",True)}},
            gm:{GC:{"UUID":V("s",uuid("2a24")),"Service":V("o",gs),"Value":V("ay",what["model"].encode())}},
            gf:{GC:{"UUID":V("s",uuid("2a26")),"Service":V("o",gs),"Value":V("ay",what["firmware"].encode())}}
            },)))
defs=[]
def register(c,path,interface,methods,fn):
    node='<node><interface name="'+interface+'">'
    for name,ins,outs in methods:
        node+='<method name="'+name+'">'+''.join('<arg type="'+x+'" direction="in"/>' for x in ins)+''.join('<arg type="'+x+'" direction="out"/>' for x in outs)+'</method>'
    parsed=Gio.DBusNodeInfo.new_for_xml(node+"</interface></node>")
    defs.append(parsed)
    c.register_object(path,parsed.interfaces[0],fn,None,None)
register(b,"/",DB+".ObjectManager",[("GetManagedObjects",[],["a{oa{sa{sv}}}"])],mock_blue)
for p in (device,adapter):
    register(b,p,DB+".Properties",[("GetAll",["s"],["a{sv}"])],mock_blue)
regpath="/PlasmaPods/LabBinding"
uuid_secret="b"*32
set_calls=[]
def mock_lab(_c,_s,_p,_i,method,args,iv):
    input=args.unpack()
    if method=="CheckSelectedBinding":
        assert input==(device,adapter)
        iv.return_value(V("(bt)",(True,51)));return
    assert method=="SetTrialHd" and input[:3]==(device,adapter,51)
    flag,secret=input[3:]
    assert secret==(uuid_secret if flag else "")
    set_calls.append(flag)
    iv.return_value(V("(b)",(True,)))
def mock_source(_c,_s,_p,_i,method,args,iv):
    assert method=="GetTrialHdSource" and args.unpack()==(device,adapter)
    iv.return_value(V("(tuuts)",(0,0,0,0,"")))
register(ext,regpath,LAB,[("CheckSelectedBinding",["s","s"],["b","t"]),("SetTrialHd",["s","s","t","b","s"],["b"])],mock_lab)
register(ext,regpath,PROVIDER+".LabHdSource1",[("GetTrialHdSource",["s","s"],["t","u","u","t","s"])],mock_source)
own(sd,SD)
def mock_sd(_c,_s,_p,_i,member,arg,iv):
    target,=arg.unpack()
    if member=="GetUnit":
        assert target=="pipewire.service";iv.return_value(V("(o)",(UNIT_PATH,)));return
    props={"MainPID":V("u",424243)} if target==SD+".Service" else {
        "Id":V("s","pipewire.service"),"FragmentPath":V("s","/usr/lib/systemd/user/pipewire.service"),
        "ActiveState":V("s","active"),"SubState":V("s","running")}
    iv.return_value(V("(a{sv})",(props,)))
register(sd,SD_PATH,MANAGER,[("GetUnit",["s"],["o"])],mock_sd)
register(sd,UNIT_PATH,DB+".Properties",[("GetAll",["s"],["a{sv}"])],mock_sd)
graph=private/"hd-graph"
graph.write_text("yes")
proc=subprocess.Popen([sys.argv[1],"daemon",*(["--provider-hd-trial"] if mode!="default" else [])],
    env=dict(os.environ,DBUS_SYSTEM_BUS_ADDRESS=busaddr,AIRPODS_HD_TEST_GRAPH=str(graph)),
    stdin=subprocess.PIPE)
if mode!="default":
    proc.stdin.write(f"{ext.get_unique_name()} 10950 {os.getuid()} {uuid_secret}\n".encode())
proc.stdin.close()

def req(n,args=None,caller=ui):return call(caller,OBSERVER,HP,HAND,n,args)[0]
def visible():
    raw=req("GetStatus")
    assert uuid_secret not in raw and device not in raw and adapter not in raw
    return json.loads(raw)
def wait(predicate):
    deadline=time.monotonic()+5
    while time.monotonic()<deadline:
        try:
            if answer:=predicate(visible()):return answer
        except GLib.Error:pass
        time.sleep(.015)
    raise AssertionError("timeout")
def fixture():
    epoch=wait(lambda s:s["lease_epoch"])
    xml,=call(ui,OBSERVER,HP,DB+".Introspectable","Introspect")
    if mode=="default":
        assert "PrepareHdTrial" not in xml and "hd_trial" not in visible();return
    assert "PrepareHdTrial" in xml and "RefreshProviderReadback" not in xml and "PrepareEarSession" not in xml
    for absent in ("PrepareReturnShortcut","PrepareNoticeRelease","PrepareLocalConnect",
        "PrepareLocalRelease","PrepareActiveTransfer","PrepareReturnedPlayback","PrepareProposalReview",
        "PrepareManagedProvider","PrepareProviderConversation","PrepareProviderListening","PrepareWearAutoPause"):
        assert absent not in xml
    print("HD standalone exposes no local/handback/managed grants")
    if mode=="conflict-bootstrap":
        time.sleep(.12)
        assert visible()["hd_trial"]["state"]=="unavailable" and not set_calls
        assert not req("PrepareHdTrial",V("(s)",(epoch,)))
        print("standalone conflicting provider already present: no bootstrap authority")
        return
    if mode=="deny-kernel":
        time.sleep(.1)
        assert visible()["hd_trial"]["state"]=="unavailable" and not set_calls
        print("HD requires real kernel PID when no fixture seam is compiled")
        return
    wait(lambda s:s["hd_trial"]["state"]=="available")
    def prep(e=epoch,who=ui):return req("PrepareHdTrial",V("(s)",(e,)),who)
    if mode.startswith("conflict-"):
        if mode!="conflict-prepare":
            token=prep();assert token
            if mode=="conflict-active":
                assert req("ConfirmHdTrial",V("(ss)",(epoch,token))) and set_calls==[True]
        own(media,OTHER)
        if mode=="conflict-prepare":
            assert not prep() and not set_calls,"standalone Prepare admitted a known competing provider"
        elif mode=="conflict-confirm":
            assert not req("ConfirmHdTrial",V("(ss)",(epoch,token))) and not set_calls
        else:
            wait(lambda s:s["hd_trial"]["state"]=="stopped")
            assert set_calls==[True,False],"must STOP only own scoped provider exactly once"
            assert not req("RefreshHdTrial",V("(s)",(epoch,)))
        assert call(media,DB,"/org/freedesktop/DBus",DB,"GetNameOwner",V("(s)",(OTHER,)))[0]==media.get_unique_name()
        own(media,OTHER,False)
        assert not prep(),"competitor departure must not resurrect old authority"
        print("standalone "+mode+": deny/revoke without touching competitor, no automatic rearm")
        return
    if mode=="pinned-owner-loss":
        token=prep();assert token and req("ConfirmHdTrial",V("(ss)",(epoch,token)))
        own(ext,PROVIDER,False)
        own(media,PROVIDER)
        wait(lambda s:s["hd_trial"]["state"]=="stop-unconfirmed")
        assert set_calls==[True] and not req("RefreshHdTrial",V("(s)",(epoch,))) and not prep()
        assert call(media,DB,"/org/freedesktop/DBus",DB,"GetNameOwner",V("(s)",(PROVIDER,)))[0]==media.get_unique_name()
        print("standalone pinned owner loss: consumed scope, no STOP to replacement")
        return
    try:prep(who=wrong)
    except GLib.Error:pass
    else:raise AssertionError("wrong Shell owner accepted")
    assert prep("99")==""
    what["firmware"]="3A22";assert prep()==""
    what["firmware"]="9B47"
    nonce=prep();assert len(nonce)==32 and not set_calls
    assert not req("ConfirmHdTrial",V("(ss)",(epoch,"a"*32))) and not set_calls
    graph.write_text("no")
    assert not req("ConfirmHdTrial",V("(ss)",(epoch,nonce))) and not set_calls
    graph.write_text("yes")
    nonce=prep();assert len(nonce)==32 and req("ConfirmHdTrial",V("(ss)",(epoch,nonce)))
    assert set_calls==[True]
    assert not req("ConfirmHdTrial",V("(ss)",(epoch,nonce)))
    assert not req("RefreshHdTrial",V("(s)",(epoch,)))
    assert visible()["hd_trial"]=={"state":"armed-unverified","source":"unknown","physical_duplex_verified":False}
    assert not req("StopHdTrial",V("(s)",("99",))) and set_calls==[True]
    if mode=="loss":
        what["connected"]=False
        b.emit_signal(None,device,DB+".Properties","PropertiesChanged",
            V("(sa{sv}as)",(DEV,{"Connected":V("b",False)},[])))
        wait(lambda s:s["hd_trial"]["state"]=="stopped")
    else:assert req("StopHdTrial",V("(s)",(epoch,)))
    assert set_calls==[True,False] and not req("StopHdTrial",V("(s)",(epoch,))) and prep()==""
    print("HD fake: exact Shell/epoch/firmware + graph, one Set true only after consent, unknown source, one empty-token Stop and no retry")
fail=[]
def run():
    try:fixture()
    except BaseException as e:fail.append(e)
worker=threading.Thread(target=run,daemon=True)
worker.start()
try:
    ctx=GLib.MainContext.default()
    while worker.is_alive():
        while ctx.pending():ctx.iteration(False)
        time.sleep(.003)
    if fail:raise fail[0]
finally:
    proc.terminate();proc.wait(timeout=3);temporary.cleanup()
