"""Real native daemon on a private bus; provider and BlueZ entirely fake."""
import json,os,subprocess,sys,tempfile,threading,time
from pathlib import Path
from gi.repository import Gio,GLib
V=GLib.Variant
busaddr=os.environ["DBUS_SESSION_BUS_ADDRESS"]
assert busaddr.startswith("nonce-tcp:host=127.0.0.1,")
args=sys.argv[2:]
mode=args[0]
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
def bluez_props():
    dev={"Name":V("s","Fixture AirPods"),"Connected":V("b",True),"Paired":V("b",True),
         "ServicesResolved":V("b",True),"Adapter":V("o",adapter),"Address":V("s","02:00:00:00:00:42")}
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
        inv.return_value(V("(a{oa{sa{sv}}})",({device:{DEV:dev},adapter:{AD:ad}},)))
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
def mock_provider(_c,sender,_path,_iface,method,arg,inv):
    assert sender==call(ext,DB,"/org/freedesktop/DBus",DB,"GetNameOwner",V("(s)",(OBSERVER,)))[0]
    assert arg.unpack()==(device,adapter)
    calls.append(method)
    e=config["epoch"]
    replies={
      "CheckSelectedBinding":V("(bt)",(True,e)),
      "GetSelectedListeningModes":V("(tass)",(e,["anc","adaptive"],"anc" if not config["bad"] else "OTHER")),
      "CheckSelectedWear":V("(tssyu)",(e,*config["wear"])),
      "GetSelectedBattery":V("(ta(sysu))",(e+int(config["other_epoch"]),[("case",72,"charging",15)])),
      "GetSelectedConversationAwareness":V("(tsss)",(e,"supported","on","unknown")),
    }
    inv.return_value(replies[method])
register(ext,"/PlasmaPods/LabBinding",LAB,[(method,["s","s"],out) for method,out in (
 ("CheckSelectedBinding",["b","t"]),("GetSelectedListeningModes",["t","as","s"]),
 ("CheckSelectedWear",["t","s","s","y","u"]),("GetSelectedBattery",["t","a(sysu)"]),
 ("GetSelectedConversationAwareness",["t","s","s","s"]))],mock_provider)
if mode in ("graph","autopause","resume"):
    own(sd,SD)
    def mock_sd(_c,_sender,_path,_iface,method,arg,iv):
        kind,=arg.unpack()
        systemd_calls.append((method,kind))
        if method=="GetUnit":
            assert kind=="pipewire.service"
            iv.return_value(V("(o)",(UNIT_PATH,)));return
        assert method=="GetAll"
        if kind==SD+".Unit":
            props={"Id":V("s","pipewire.service"),"FragmentPath":V("s","/usr/lib/systemd/user/pipewire.service"),
                   "ActiveState":V("s","active" if state["stock"] else "inactive"),"SubState":V("s","running")}
        else:
            assert kind==SD+".Service"
            props={"MainPID":V("u",state["pid"])}
        iv.return_value(V("(a{sv})",(props,)))
    register(sd,SD_PATH,MANAGER,[("GetUnit",["s"],["o"])],mock_sd)
    register(sd,UNIT_PATH,DB+".Properties",[("GetAll",["s"],["a{sv}"])],mock_sd)
if mode in ("autopause","resume"):
    PLAYER="org.mpris.MediaPlayer2.Player"
    NAME="org.mpris.MediaPlayer2.Test"
    MEDIA="/org/mpris/MediaPlayer2"
    own(media,NAME)
    def mock_media(_c,_sender,_p,ifi,member,arg,iv):
        if member=="Pause":
            player_calls.append("Pause")
            assert ifi==PLAYER
            if mode=="resume":
                state["player"]="Paused"
                def paused():
                    media.emit_signal(None,MEDIA,DB+".Properties","PropertiesChanged",
                       V("(sa{sv}as)",(PLAYER,{"PlaybackStatus":V("s","Paused")},[])))
                    return False
                if state["order"]=="before":paused()
                else:GLib.timeout_add(100,paused)
            iv.return_value(V("()",()));return
        if member=="Play":
            assert mode=="resume" and state["player"]=="Paused"
            player_calls.append("Play")
            state["player"]="Playing"
            iv.return_value(V("()",()));return
        if member=="GetAll":
            assert arg.unpack()==(PLAYER,) and mode=="resume"
            iv.return_value(V("(a{sv})",({"PlaybackStatus":V("s",state["player"]),"CanControl":V("b",True),
               "CanPlay":V("b",True),"Metadata":V("a{sv}",{"mpris:trackid":V("o",state["track"])})},)))
            return
        group,key=arg.unpack()
        assert group==PLAYER and key in ("PlaybackStatus","CanPause","CanControl")
        player_calls.append(key)
        iv.return_value(V("(v)",(V("s",state["player"]) if key=="PlaybackStatus" else V("b",True),)))
    register(media,MEDIA,PLAYER,[("Pause",[],[]),("Play",[],[])],mock_media)
    register(media,MEDIA,DB+".Properties",[("Get",["s","s"],["v"]),("GetAll",["s"],["a{sv}"])],mock_media)
launch=["--provider-readback"] if mode!="default" else []
if mode in ("events","graph","autopause","resume"):launch+=["--provider-readback-events"]
if mode in ("graph","autopause","resume"):launch+=["--provider-graph-evidence"]
if mode in ("autopause","resume"):launch+=["--provider-ear-autopause"]
if mode=="resume":launch+=["--lab-provider-ear-resume"]
combined=mode=="resume" and os.environ.get("AIRPODS_FIXTURE_COMBINED")=="1"
if combined:launch+=["--notice-release","--phone-advisory","--local-observations","--local-idle-view"]
proc=subprocess.Popen([sys.argv[1],"daemon",*launch],env=dict(os.environ,DBUS_SYSTEM_BUS_ADDRESS=busaddr,
    HANDOFF_TEST_GRAPH_ACTIVE=str(test_graph_kind),HANDOFF_TEST_GRAPH_LOG=str(test_graph_log),
    HANDOFF_TEST_GRAPH_PLAYER=media.get_unique_name()),stdin=subprocess.PIPE)

if mode!="default":
    pid=424241 if mode=="wrong-pin" else 424242
    proc.stdin.write(f"{ext.get_unique_name()} {pid}\n".encode())
proc.stdin.close()

def visible():
    raw,=call(ui,OBSERVER,HP,HAND,"GetStatus")
    s=json.loads(raw)
    assert s["provider_guard"]["status"]=="foreign-provider-present" or not ext
    assert s["local_observation"]["helper_active"] is False
    assert s["iphone_state"]=="unknown" and s["route_plan"] is None
    assert device not in raw and adapter not in raw and "424242" not in raw
    return s
def wait(fn):
    end=time.monotonic()+5
    while time.monotonic()<end:
        try:
            s=visible()
            result=fn(s)
            if result:return result
        except GLib.Error:pass
        time.sleep(.025)
    raise AssertionError("Timed out")
def refresh(epoch,who=ui):
    return call(who,OBSERVER,HP,HAND,"RefreshProviderReadback",V("(s)",(epoch,)))[0]
def send_event(serial,epoch=51,kind="wear",who=ext):
    receiver=call(ui,DB,"/org/freedesktop/DBus",DB,"GetNameOwner",V("(s)",(OBSERVER,)))[0]
    who.emit_signal(receiver,"/PlasmaPods/LabBinding",EV,"ReadbackChanged",V("(tst)",(epoch,kind,serial)))

def events_scenarios(epoch):
    assert not calls and visible()["provider_readback"] is None
    send_event(1)
    time.sleep(.12)
    assert not calls
    assert refresh(epoch)
    initial=visible()["provider_readback"]
    assert initial["sample"]=="1" and initial["wear"]["count"]==1
    assert len(calls)==6
    for ex in ((2,50,"wear",ext),(2,51,"other",ext),(2,51,"wear",wrong)):
        send_event(*ex)
    time.sleep(.2)
    assert len(calls)==6
    config["wear"]=("in-ear","in-ear",2,20)
    for serial in (2,2,3,4):send_event(serial)
    event=wait(lambda s:s.get("provider_readback") and s["provider_readback"]["wear"]["count"]==2 and s["provider_readback"])
    assert event["sample"]=="2" and event["battery"][0]["percent"]==72
    assert calls[6:]==["CheckSelectedBinding","CheckSelectedWear","CheckSelectedBinding"]
    time.sleep(.4)
    assert len(calls)==9
    send_event(3);send_event(4)
    time.sleep(.13)
    assert len(calls)==9
    wait(lambda s:s["provider_readback"] is None)
    config["wear"]=("out","out",0,20)
    send_event(5)
    event=wait(lambda s:s.get("provider_readback") and s["provider_readback"]["wear"]["count"]==0 and s["provider_readback"])
    assert event["battery"]==[] and event["listening"]=={"allowed":[],"current":"unknown"}
    assert event["conversation"]=={"capability":"unknown","configured":"unknown","activity":"unknown"}
    count=len(calls)
    assert call(ui,OBSERVER,HP,HAND,"StopProviderReadbackEvents",V("(s)",(epoch,)))==(True,)
    send_event(6)
    time.sleep(.2)
    assert len(calls)==count and visible()["provider_readback"] is None
    assert refresh(epoch)
    count=len(calls)
    config["epoch"]=52
    send_event(1,52)
    wait(lambda s:s["provider_readback"] is None)
    assert len(calls)==count
    print("events: no unsolicited/stale/duplicate/direct reads, coalesced exact wear reread, independent age, Stop/new epoch clear")
def graph_scenarios(epoch):
    # No helper starts before a successful manual read or while stock PW is absent.
    assert not calls and not test_graph_log.exists() and not systemd_calls
    assert refresh(epoch)
    assert visible()["provider_graph_evidence"] is None and not systemd_calls
    config["wear"]=("in-ear","in-ear",2,20)
    send_event(1)
    wait(lambda s:s.get("provider_readback") and s["provider_readback"]["wear"]["count"]==2)
    assert systemd_calls and not test_graph_log.exists() and visible()["provider_graph_evidence"] is None
    state["stock"]=True
    config["wear"]=("unknown","unknown",1,20)
    send_event(2)
    data=wait(lambda s:s.get("provider_graph_evidence"))
    assert data["epoch"]==epoch and data["media"]=="observed" and data["wear"]=="count-decreased"
    assert 0<data["expires_in_ms"]<=1500 and test_graph_log.read_text().splitlines()==["exact"]
    assert set(m for m,_ in systemd_calls)=={"GetUnit","GetAll"}
    # An otherwise exact player plus an extra unlabeled native stream is unknown.
    test_graph_kind.write_text("unlabelled")
    config["wear"]=("out","out",0,20)
    send_event(3)
    data=wait(lambda s:s.get("provider_graph_evidence") and s["provider_graph_evidence"]["media"]=="unknown" and s["provider_graph_evidence"])
    assert data["epoch"]==epoch and test_graph_log.read_text().splitlines()==["exact","unlabelled"]
    assert test_graph_log.read_text().splitlines().count("unlabelled")==1
    assert call(ui,OBSERVER,HP,HAND,"StopProviderReadbackEvents",V("(s)",(epoch,)))==(True,)
    send_event(4)
    time.sleep(.2)
    assert visible()["provider_graph_evidence"] is None and len(test_graph_log.read_text().splitlines())==2
    print("graph-only witness: inert before consent/stock PipeWire running; exact PID/route positive, unlabeled extra stream unknown, Stop revokes")

def autopause_scenarios(epoch):
    state["stock"]=True
    def rpc(method,args):
        return call(ui,OBSERVER,HP,HAND,method,args)[0]
    def status(s):return s["provider_ear_autopause"]["state"]
    def arm():
        challenge=rpc("PrepareWearAutoPause",V("(s)",(epoch,)))
        assert len(challenge)==32
        assert not rpc("ConfirmWearAutoPause",V("(ss)",(epoch,"wrong")))
        challenge=rpc("PrepareWearAutoPause",V("(s)",(epoch,)))
        assert len(challenge)==32 and rpc("ConfirmWearAutoPause",V("(ss)",(epoch,challenge))
        )
        assert not rpc("ConfirmWearAutoPause",V("(ss)",(epoch,challenge)))
        assert status(visible())=="armed"
    def graph_event(serial,wear):
        prior=visible().get("provider_graph_evidence")
        previous=int(prior["sample"]) if prior else 0
        config["wear"]=wear
        send_event(serial)
        wait(lambda s:s.get("provider_graph_evidence") and int(s["provider_graph_evidence"]["sample"])>previous)
    assert rpc("PrepareWearAutoPause",V("(s)",(epoch,)))==""
    assert refresh(epoch)
    # A real hint without separate grant can never pause.
    graph_event(1,("in-ear","in-ear",2,20))
    assert not player_calls
    arm()
    graph_event(2,("in-ear","in-ear",2,20))
    assert not player_calls
    config["wear"]=("unknown","unknown",1,20);send_event(3)
    wait(lambda s:status(s)=="pause-accepted-unverified")
    assert player_calls.count("Pause")==1
    assert set(player_calls)=={"PlaybackStatus","CanPause","CanControl","Pause"}
    send_event(3)
    time.sleep(.15)
    assert player_calls.count("Pause")==1
    arm()
    graph_event(4,("in-ear","in-ear",2,20))
    # The existing legitimate player now reported manual PlaybackStatus drift.
    media.emit_signal(None,MEDIA,DB+".Properties","PropertiesChanged",
       V("(sa{sv}as)",(PLAYER,{"PlaybackStatus":V("s","Paused")},[])))
    wait(lambda s:status(s)=="refused")
    config["wear"]=("unknown","unknown",1,20);send_event(5)
    time.sleep(.4)
    assert player_calls.count("Pause")==1
    arm()
    graph_event(6,("in-ear","in-ear",2,20))
    test_graph_kind.write_text("new-stream")
    config["wear"]=("unknown","unknown",1,20);send_event(7)
    wait(lambda s:status(s)=="refused")
    assert player_calls.count("Pause")==1
    assert rpc("StopWearAutoPause",V("(s)",(epoch,)))
    send_event(8)
    time.sleep(.2)
    assert player_calls.count("Pause")==1
    print("private auto-pause: one exact fake Player.Pause, no unsolicited/replay/manual/changed-stream dispatch, no resume")
def resume_scenarios(epoch):
    state["stock"]=True
    serial=0
    for order,block in (("before",None),("after",None),("before","changed-track"),("before","speaker"),("before","seek")):
        state.update(order=order,player="Playing",track="/fixture/track1")
        players_before=player_calls.count("Play");pauses_before=player_calls.count("Pause")
        test_graph_kind.write_text("exact")
        config["wear"]=("in-ear","in-ear",2,20)
        assert refresh(epoch)
        def rpc(method,args): return call(ui,OBSERVER,HP,HAND,method,args)[0]
        challenge=rpc("PrepareWearPauseAndResume",V("(s)",(epoch,)))
        assert len(challenge)==32
        assert rpc("ConfirmWearPauseAndResume",V("(ss)",(epoch,challenge)))
        def status(s):return s["provider_ear_autopause"]["state"]
        serial+=1;send_event(serial)
        wait(lambda s:s.get("provider_graph_evidence") and s["provider_graph_evidence"]["media"]=="observed")
        config["wear"]=("unknown","unknown",1,20)
        serial+=1;send_event(serial)
        wait(lambda s:status(s)=="resume-armed")
        assert player_calls.count("Pause")==pauses_before+1
        assert player_calls.count("Play")==players_before
        if block=="changed-track":state["track"]="/fixture/track2"
        if block=="speaker":test_graph_kind.write_text("speaker")
        if block=="seek":
            media.emit_signal(None,MEDIA,PLAYER,"Seeked",V("(x)",(0,)))
            wait(lambda s:status(s)=="refused")
        config["wear"]=("in-ear","in-ear",2,20)
        serial+=1;send_event(serial)
        wait(lambda s:status(s)==("refused" if block else "resume-accepted-unverified"))
        assert player_calls.count("Play")==players_before+(block is None)
        send_event(serial)
        time.sleep(.15)
        assert player_calls.count("Play")==players_before+(block is None)
    print("private Pause→Play: signal before and after ACK both work; same TrackID/selected route/seek losses and replay refuse")

def scenarios():
    epoch=wait(lambda s:s["lease_epoch"])
    xml,=call(ui,OBSERVER,HP,DB+".Introspectable","Introspect")
    introspect=Gio.DBusNodeInfo.new_for_xml(xml).lookup_interface(HAND)
    assert bool(introspect.lookup_method("RefreshProviderReadback"))==(mode!="default")
    assert not calls
    assert bool(introspect.lookup_method("StopProviderReadbackEvents"))==(mode in ("events","graph","autopause","resume"))
    assert bool(introspect.lookup_method("PrepareWearAutoPause"))==(mode in ("autopause","resume"))
    assert bool(introspect.lookup_method("PrepareWearPauseAndResume"))==(mode=="resume")
    assert bool(introspect.lookup_method("PrepareNoticeRelease"))==combined
    if combined:
        assert call(ui,OBSERVER,HP,HAND,"PrepareNoticeRelease",V("(ss)",("0b05:17cb",epoch)))==("",)
        print("combined flags / provider present: notice consent denied")
    if mode=="events":
        events_scenarios(epoch);return
    if mode=="graph":
        graph_scenarios(epoch);return
    if mode=="resume":
        resume_scenarios(epoch);return
    if mode=="autopause":
        autopause_scenarios(epoch);return
    if mode=="default":
        assert "provider_readback" not in visible()
        print("default no provider queries and no readback method");return
    assert visible()["provider_readback"] is None
    if mode in ("wrong-pin","no-debug-pid"):
        assert not refresh(epoch) and not calls
        print("missing/wrong pinned kernel PID fails closed before provider");return
    try:refresh(epoch,wrong)
    except GLib.Error as er:assert Gio.DBusError.get_remote_error(er)==DB+".Error.AccessDenied"
    else:raise AssertionError("wrong Shell owner")
    assert not refresh("999") and not calls
    assert refresh(epoch)
    data=visible()["provider_readback"]
    assert data["epoch"]==epoch and data["sample"]=="1" and 0<data["expires_in_ms"]<=2000
    assert data["listening"]==dict(current="anc",allowed=["anc","adaptive"])
    assert data["wear"]==dict(left="unknown",right="unknown",count=1)
    assert data["battery"][0]["component"]=="case" and data["battery"][0]["percent"]==72
    assert data["conversation"]==dict(capability="supported",configured="on",activity="unknown")
    assert calls==["CheckSelectedBinding","GetSelectedListeningModes","CheckSelectedWear",
                   "GetSelectedBattery","GetSelectedConversationAwareness","CheckSelectedBinding"]
    wait(lambda s:s["provider_readback"] is None)
    config["other_epoch"]=True
    assert not refresh(epoch) and visible()["provider_readback"] is None
    config["other_epoch"]=False
    config["bad"]=True
    assert not refresh(epoch) and visible()["provider_readback"] is None
    config["bad"]=False
    assert refresh(epoch)
    own(ext,PROVIDER,False)
    end=time.monotonic()+4
    while time.monotonic()<end:
        raw,=call(ui,OBSERVER,HP,HAND,"GetStatus")
        if json.loads(raw)["provider_readback"] is None:break
        time.sleep(.025)
    else:raise AssertionError("owner loss did not clear")
    print("readback: exact provider method allowlist; expiry, wrong scope, malformed and owner loss; debug-only fake PID")
res=[]
def worker():
    try:scenarios();res.append(None)
    except BaseException as err:res.append(err)
th=threading.Thread(target=worker,daemon=True);th.start()
try:
    ctx=GLib.MainContext.default()
    while th.is_alive():
        while ctx.pending():ctx.iteration(False)
        time.sleep(.003)
    if res[0] is not None:raise res[0]
finally:
    proc.terminate();proc.wait(timeout=3);temporary.cleanup()
