"""Real native daemon on a private bus; provider and BlueZ entirely fake."""
import json,os,subprocess,sys,tempfile,threading,time
from pathlib import Path
from gi.repository import Gio,GLib
V=GLib.Variant
busaddr=os.environ["DBUS_SESSION_BUS_ADDRESS"]
assert busaddr.startswith("nonce-tcp:host=127.0.0.1,")
args=sys.argv[2:]
mode=args[0]
handback=os.getenv("TEST_HANDBACK","")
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
transfer_capture=private/"capture"
transfer_capture.write_text("quiet")
SD="org.freedesktop.systemd1"
MANAGER=SD+".Manager"
SD_PATH="/org/freedesktop/systemd1"
UNIT_PATH=SD_PATH+"/unit/pipewire_2eservice"
state=dict(address="02:00:00:00:00:42",stock=mode=="transfer",pid=424243,player="Playing",track="/fixture/song",pause_report=True,device_connected=True)
player_calls=[]

config=dict(listen_delay=False,listening="anc",allow_mode=True,drop_mode=False,listen_reply=True,ca="on",ca_response=True,epoch=51,other_epoch=False,bad=False,wear=("unknown","unknown",1,20))
EV=PROVIDER+".LabReadbackEvents1"
def call(c,service,path,iface,member,args=None):
    return c.call_sync(service,path,iface,member,args,None,Gio.DBusCallFlags.NO_AUTO_START,9000,None).unpack()
def own(c,n,yes=True):
    method,arg=("RequestName",V("(su)",(n,4))) if yes else ("ReleaseName",V("(s)",(n,)))
    assert call(c,DB,"/org/freedesktop/DBus",DB,method,arg)==(1,)
own(b,BLUE);own(ui,SHELL)
if not mode.startswith("transfer"):own(ext,PROVIDER)
def bluez_props():
    dev={"Name":V("s","Fixture AirPods"),"Connected":V("b",state["device_connected"]),"Paired":V("b",True),"Blocked":V("b",False),
         "UUIDs":V("as",["0000110b-0000-1000-8000-00805f9b34fb","74ec2172-0bad-4d01-8f77-997b2be0722a"]),
         "ServicesResolved":V("b",True),"Adapter":V("o",adapter),"Address":V("s",state["address"])}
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
        rows={device:{DEV:dev},adapter:{AD:ad}}
        if mode.startswith("transfer"):
            svc=device+"/service900"
            rows[svc]={BLUE+".GattService1":{"UUID":V("s","0000180a-0000-1000-8000-00805f9b34fb"),"Primary":V("b",True),"Device":V("o",device)}}
            rows[svc+"/char900"]={BLUE+".GattCharacteristic1":{"UUID":V("s","00002a24-0000-1000-8000-00805f9b34fb"),"Service":V("o",svc),"Value":V("ay",list(b"A3047"))}}
        inv.return_value(V("(a{oa{sa{sv}}})",(rows,)))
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
      "GetSelectedListeningModes":V("(tass)",(e,(["anc","adaptive","transparency"] if mode.startswith("dynamic") else ["anc","adaptive"]) if config["allow_mode"] else ["anc"],config["listening"] if not config["bad"] else "OTHER")),
      "CheckSelectedWear":V("(tssyu)",(e,*config["wear"])),
      "GetSelectedBattery":V("(ta(sysu))",(e+int(config["other_epoch"]),[("case",72,"charging",15)])),
      "GetSelectedConversationAwareness":V("(tsss)",(e,"supported",config["ca"],"unknown")),
    }
    inv.return_value(replies[method])
def mock_binding(c,sender,path,iface,method,arg,inv):
    if method!="SetTrialListeningMode":return mock_provider(c,sender,path,iface,method,arg,inv)
    assert sender==call(ext,DB,"/org/freedesktop/DBus",DB,"GetNameOwner",V("(s)",(OBSERVER,)))[0]
    assert arg.unpack()==(device,adapter,51,"adaptive","b"*32)
    assert config["listening"]=="anc" and config["allow_mode"]
    calls.append(method)
    config["listening"]="adaptive"
    inv.return_value(V("(b)",(True,)))
binding_methods=[(method,["s","s"],out) for method,out in (
 ("CheckSelectedBinding",["b","t"]),("GetSelectedListeningModes",["t","as","s"]),
 ("CheckSelectedWear",["t","s","s","y","u"]),("GetSelectedBattery",["t","a(sysu)"]),
 ("GetSelectedConversationAwareness",["t","s","s","s"]))]
if mode in ("listening","listening-invalid"):binding_methods+=[("SetTrialListeningMode",["s","s","t","s","s"],["b"])]
register(ext,"/PlasmaPods/LabBinding",LAB,binding_methods,mock_binding)

CA=PROVIDER+".LabConversationWrite1"
control_calls=[]
def mock_control(_c,sender,_path,_iface,method,arg,inv):
    assert sender==call(ext,DB,"/org/freedesktop/DBus",DB,"GetNameOwner",V("(s)",(OBSERVER,)))[0]
    d,a,epoch,*rest=arg.unpack()
    assert (d,a,epoch)==(device,adapter,config["epoch"])
    control_calls.append(method)
    if method=="PrepareTrialConversationAwareness":
        assert rest in (["on"],["off"]) and rest[0]!=config["ca"]
        inv.return_value(V("(s)",("a"*32,)));return
    if method=="CancelTrialConversationAwareness":
        assert rest==["a"*32];inv.return_value(V("(b)",(True,)));return
    assert method=="ConfirmTrialConversationAwareness" and rest[1:]==["a"*32] and rest[0]!=config["ca"]
    config["ca"]=rest[0] # false may still reflect a change, must remain unconfirmed.
    inv.return_value(V("(b)",(config["ca_response"],)))
if mode in ("ca","interactive","interactive-missing"):
    register(ext,"/PlasmaPods/LabBinding",CA,[
        ("PrepareTrialConversationAwareness",["s","s","t","s"],["s"]),
        ("ConfirmTrialConversationAwareness",["s","s","t","s","s"],["b"]),
        ("CancelTrialConversationAwareness",["s","s","t","s"],["b"])],mock_control)

DYNAMIC=PROVIDER+".LabListeningWrite1"
listening_calls=[]
def mock_dynamic(_c,sender,_path,_iface,method,arg,inv):
    assert sender==call(ext,DB,"/org/freedesktop/DBus",DB,"GetNameOwner",V("(s)",(OBSERVER,)))[0]
    d,a,e,*rest=arg.unpack()
    assert (d,a,e)==(device,adapter,config["epoch"])
    listening_calls.append(method)
    if method=="PrepareTrialListeningMode":
        assert len(rest)==1 and rest[0]!=config["listening"]
        if config["drop_mode"]:config["allow_mode"]=False
        inv.return_value(V("(s)",("e"*32,)));return
    if method=="CancelTrialListeningMode":
        assert rest==["e"*32]
        inv.return_value(V("(b)",(True,)));return
    assert method=="ConfirmTrialListeningMode" and rest[1:]==["e"*32] and rest[0]!=config["listening"]
    config["listening"]=rest[0]
    if config["listen_delay"]:
        def complete():
            inv.return_value(V("(b)",(config["listen_reply"],)));return False
        GLib.timeout_add(300,complete)
    else:inv.return_value(V("(b)",(config["listen_reply"],)))
if mode in ("dynamic","interactive"):
    register(ext,"/PlasmaPods/LabBinding",DYNAMIC,[
        ("PrepareTrialListeningMode",["s","s","t","s"],["s"]),
        ("ConfirmTrialListeningMode",["s","s","t","s","s"],["b"]),
        ("CancelTrialListeningMode",["s","s","t","s"],["b"])],mock_dynamic)
if mode in ("graph","autopause","transfer"):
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
if mode in ("autopause","transfer"):
    PLAYER="org.mpris.MediaPlayer2.Player"
    NAME="org.mpris.MediaPlayer2.Test"
    MEDIA="/org/mpris/MediaPlayer2"
    own(media,NAME)
    def mock_media(_c,_sender,_p,ifi,member,arg,iv):
        if member in ("Pause","Play"):
            player_calls.append(member)
            assert ifi==PLAYER
            if mode=="transfer" and state["pause_report"]:
                state["player"]="Paused" if member=="Pause" else "Playing"
                media.emit_signal(None,MEDIA,DB+".Properties","PropertiesChanged",V("(sa{sv}as)",
                    (PLAYER,{"PlaybackStatus":V("s",state["player"])},[])))
            if state.get("hold_ack",False):
                state["held"]=iv
                return
            iv.return_value(V("()",()));return
        if member=="GetAll":
            assert arg.unpack()==(PLAYER,)
            iv.return_value(V("(a{sv})",({"PlaybackStatus":V("s",state["player"]),"CanPlay":V("b",True),
                "CanPause":V("b",True),"CanControl":V("b",True),
                "Metadata":V("a{sv}",{"mpris:trackid":V("o",state["track"])})},)));return
        group,key=arg.unpack()
        assert group==PLAYER and key in ("PlaybackStatus","CanPause","CanControl")
        player_calls.append(key)
        iv.return_value(V("(v)",(V("s",state["player"]) if key=="PlaybackStatus" else V("b",True),)))
    register(media,MEDIA,PLAYER,[("Pause",[],[]),("Play",[],[])],mock_media)
    register(media,MEDIA,DB+".Properties",[("Get",["s","s"],["v"]),("GetAll",["s"],["a{sv}"])],mock_media)
TRANS=PROVIDER+".LabWearTransition1"
record=None
queries=[]
def transition(_c,sender,_path,_iface,method,arg,inv):
    assert sender==call(ext,DB,"/org/freedesktop/DBus",DB,"GetNameOwner",V("(s)",(OBSERVER,)))[0]
    d,a,floor=arg.unpack()
    assert (d,a)==(device,adapter)
    queries.append(floor)
    values=(0,0,False,255,255,2**32-1,2**32-1)
    if record and record[0]>floor:
        serial,old,new,at=record
        age=int((time.monotonic()-at)*1000)
        if age<2000:values=(51,serial,True,old,new,5000+age,age)
    inv.return_value(V("(ttbyyuu)",values))
if mode.startswith("session"):
    register(ext,"/PlasmaPods/LabBinding",TRANS,[("GetLastWearTransition",["s","s","t"],["t","t","b","y","y","u","u"])],transition)
launch=["--provider-readback"] if mode!="default" and not mode.startswith("transfer") else []
if mode=="transfer":
    launch+=["--local-active-transfer"]
    if handback:launch+=["--local-connect","--manual-return-resume"]
    if os.getenv("TRANSFER_COEXIST")=="1":
        launch+=["--provider-readback","--provider-interactive-control","--managed-interactive-provider",
                 "--return-shortcut","--phone-advisory","--notice-release","--local-idle-view","--local-connect","--local-release"]
# Coexistence handback mode already has local-connect; keep flags unique.
launch=list(dict.fromkeys(launch))
if mode.startswith("transfer"):
    def disconnect(_c,_s,p,_i,method,_arg,inv):
        assert p==device and (method=="Disconnect" or handback and method=="Connect")
        player_calls.append(method)
        state["device_connected"]=method=="Connect"
        inv.return_value(V("()",()))
        b.emit_signal(None,device,DB+".Properties","PropertiesChanged",V("(sa{sv}as)",(DEV,{"Connected":V("b",state["device_connected"])},[])))
    register(b,device,DEV,[("Disconnect",[],[])]+([("Connect",[],[])] if handback else []),disconnect)
if mode.startswith("session"):launch+=["--lab-provider-ear-session"]
if mode in ("events","graph","autopause") or mode.startswith("session"):launch+=["--provider-readback-events"]
if mode in ("graph","autopause"):launch+=["--provider-graph-evidence"]
if mode in ("listening","listening-invalid"):launch+=["--provider-listening-control"]
if mode.startswith("interactive"):launch+=["--provider-interactive-control"]
if mode.startswith("dynamic"):launch+=["--provider-dynamic-listening-control"]
if mode in ("ca","ca-unavailable"):launch+=["--provider-conversation-control"]
if mode=="autopause":launch+=["--provider-ear-autopause"]
proc=subprocess.Popen([sys.argv[1],"daemon",*launch],env=dict(os.environ,DBUS_SYSTEM_BUS_ADDRESS=busaddr,
    HANDOFF_TEST_GRAPH_ACTIVE=str(test_graph_kind),HANDOFF_TEST_GRAPH_LOG=str(test_graph_log),
    HANDOFF_TRANSFER_CAPTURE=str(transfer_capture),
    HANDOFF_TEST_GRAPH_PLAYER=media.get_unique_name()),stdin=subprocess.PIPE)

if mode!="default" and not mode.startswith("transfer"):
    pid=424241 if mode=="wrong-pin" else 424242
    proc.stdin.write(f"{ext.get_unique_name()} {pid}\n".encode())
    if mode=="listening":proc.stdin.write(("listening adaptive "+"b"*32+"\n").encode())
    if mode=="listening-invalid":proc.stdin.write(("listening adaptive "+"B"*32+"\n").encode())
proc.stdin.close()

def visible():
    raw,=call(ui,OBSERVER,HP,HAND,"GetStatus")
    s=json.loads(raw)
    assert s["provider_guard"]["status"]==("clear" if mode.startswith("transfer") else "foreign-provider-present")
    if os.getenv("TRANSFER_COEXIST")!="1":assert s["local_observation"]["helper_active"] is False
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


def listening_scenarios(epoch):
    def rpc(name,args=None):return call(ui,OBSERVER,HP,HAND,name,args)[0]
    prep=lambda val:rpc("PrepareProviderListening",V("(ss)",(epoch,val)))
    send=lambda val,c:rpc("ConfirmProviderListening",V("(sss)",(epoch,val,c)))
    if mode=="listening-invalid":
        assert not refresh(epoch) and not calls
        print("invalid inherited listening consent fails closed before provider");return
    assert refresh(epoch) and visible()["provider_listening_control"]["desired"]=="adaptive"
    assert not prep("anc") and not prep("off") and not prep("transparency")
    token=prep("adaptive")
    assert token and rpc("CancelProviderListening") and send("adaptive",token)=="refused"
    assert "SetTrialListeningMode" not in calls
    token=prep("adaptive")
    assert token and send("adaptive",token)=="confirmed"
    assert refresh(epoch) and visible()["provider_listening_control"]["desired"] is None
    assert not prep("adaptive") and send("adaptive",token)=="refused"
    assert calls.count("SetTrialListeningMode")==1
    print("native listening: one static bound mode only, canceled challenge inert, actual matched setter/confirmed report, no replay")

def dynamic_scenarios(epoch):
    def rpc(name,args=None,caller=ui):return call(caller,OBSERVER,HP,HAND,name,args)[0]
    prep=lambda val,key=epoch:rpc("PrepareProviderListening",V("(ss)",(key,val)))
    send=lambda val,t:rpc("ConfirmProviderListening",V("(sss)",(epoch,val,t)))
    assert not prep("adaptive") and not listening_calls
    assert refresh(epoch)
    if mode=="dynamic-unavailable":
        assert visible()["provider_listening_control"]["choices"]==[]
        assert not prep("adaptive") and not listening_calls
        print("dynamic GJS-facing provider ABI absent: no choice, no IPC");return
    assert visible()["provider_listening_control"]["choices"]==["adaptive","transparency"]
    assert not prep("anc") and not prep("off") and not prep("unknown") and not prep("adaptive","999")
    try:rpc("PrepareProviderListening",V("(ss)",(epoch,"adaptive")),wrong)
    except GLib.Error as er:assert Gio.DBusError.get_remote_error(er)==DB+".Error.AccessDenied"
    else:raise AssertionError("wrong Shell")
    t=prep("adaptive")
    assert t and not listening_calls and rpc("CancelProviderListening")
    assert send("adaptive",t)=="refused" and not listening_calls
    t=prep("adaptive");config["drop_mode"]=True
    assert t and send("adaptive",t)=="refused"
    assert listening_calls==["PrepareTrialListeningMode","CancelTrialListeningMode"]
    config["drop_mode"]=False;config["allow_mode"]=True
    t=prep("adaptive")
    assert t and send("adaptive",t)=="confirmed"
    assert send("adaptive",t)=="refused"
    assert not prep("anc") # Must refresh after a confirmed change.
    assert refresh(epoch) and visible()["provider_listening_control"]["choices"]==["anc","transparency"]
    t=prep("transparency")
    assert t and send("transparency",t)=="confirmed"
    assert refresh(epoch)
    config["listen_reply"]=False
    t=prep("anc")
    assert t and send("anc",t)=="unconfirmed" and refresh(epoch)
    assert visible()["provider_listening_control"]==dict(state="unconfirmed",choices=[],scope="supervised-dynamic-listening-only")
    assert not prep("transparency") and listening_calls.count("ConfirmTrialListeningMode")==3
    print("dynamic listening: two independently confirmed changes; stale/no-op/cancel/drift/replay denied; uncertainty hard-lock")

def interactive_scenarios(epoch):
    def rpc(name,args=None):return call(ui,OBSERVER,HP,HAND,name,args)[0]
    prep=lambda kind,val:rpc("PrepareProvider"+kind,V("(ss)",(epoch,val)))
    send=lambda kind,val,t:rpc("ConfirmProvider"+kind,V("(sss)",(epoch,val,t)))
    assert refresh(epoch)
    if mode=="interactive-missing":
        assert visible()["provider_listening_control"]["choices"]==[]
        assert visible()["provider_conversation_control"]["desired"] is None
        assert not prep("Conversation","off") and not prep("Listening","adaptive")
        assert not listening_calls and not control_calls
        print("interactive requires both provider ABIs before showing any control");return
    assert visible()["provider_listening_control"]["choices"]==["adaptive"]
    assert visible()["provider_conversation_control"]["desired"]=="off"
    t=prep("Listening","adaptive")
    assert t and not listening_calls and not control_calls
    assert visible()["provider_conversation_control"]["state"]=="busy-other"
    assert not prep("Conversation","off")
    assert send("Conversation","off",t)=="refused"
    assert rpc("CancelProviderConversation") is False
    assert visible()["provider_listening_control"]["state"]=="confirmation-required"
    # Exercise contention during a real asynchronous D-Bus reply, not only an offer.
    config["listen_delay"]=True
    results=[]
    def action():results.append(send("Listening","adaptive",t))
    th=threading.Thread(target=action);th.start()
    wait(lambda s:s["provider_listening_control"]["state"]=="checking")
    assert not refresh(epoch) and not prep("Conversation","off")
    assert rpc("CancelProviderConversation") is False
    th.join(timeout=4);assert results==["confirmed"] and not control_calls
    assert refresh(epoch)
    t=prep("Conversation","off")
    assert t and not prep("Listening","anc") and rpc("CancelProviderListening") is False
    assert send("Conversation","off",t)=="confirmed"
    assert refresh(epoch)
    t=prep("Listening","anc")
    config["listen_reply"]=False
    assert t and send("Listening","anc",t)=="unconfirmed"
    assert rpc("CancelProviderConversation") is True and rpc("CancelProviderListening") is True
    assert refresh(epoch)
    r=visible()
    assert r["provider_listening_control"]["state"]=="unconfirmed" and r["provider_listening_control"]["choices"]==[]
    assert r["provider_conversation_control"]["state"]=="unconfirmed" and r["provider_conversation_control"]["desired"] is None
    assert not prep("Conversation","on") and not prep("Listening","adaptive")
    assert listening_calls.count("ConfirmTrialListeningMode")==2 and control_calls.count("ConfirmTrialConversationAwareness")==1
    print("interactive: cross-kind offer/worker/cancel gate; serialized two kinds confirmed; uncertain setter locks both")
def conversation_scenarios(epoch):
    def rpc(name,args=None,caller=ui):return call(caller,OBSERVER,HP,HAND,name,args)[0]
    prep=lambda val,key=epoch:rpc("PrepareProviderConversation",V("(ss)",(key,val)))
    send=lambda val,c:rpc("ConfirmProviderConversation",V("(sss)",(epoch,val,c)))
    if mode=="ca-unavailable":
        assert refresh(epoch)
        assert visible()["provider_conversation_control"]["desired"] is None
        assert not prep("off") and not control_calls
        print("unsupported provider has no selectable conversation control");return
    assert not prep("off") and not control_calls
    assert refresh(epoch)
    assert visible()["provider_conversation_control"]["desired"]=="off"
    assert not prep("on") and not prep("off","999")
    try:rpc("PrepareProviderConversation",V("(ss)",(epoch,"off")),wrong)
    except GLib.Error as er:assert Gio.DBusError.get_remote_error(er)==DB+".Error.AccessDenied"
    else:raise AssertionError("wrong shell owner")
    tok=prep("off")
    assert len(tok)==32 and not control_calls
    assert rpc("CancelProviderConversation") and send("off",tok)=="refused" and not control_calls
    tok=prep("off")
    config["ca"]="off"
    assert send("off",tok)=="refused" and not control_calls
    config["ca"]="on"
    tok=prep("off")
    assert tok and send("off",tok)=="confirmed"
    assert send("off",tok)=="refused"
    assert control_calls==["PrepareTrialConversationAwareness","ConfirmTrialConversationAwareness"]
    assert refresh(epoch)
    assert visible()["provider_conversation_control"]["desired"]=="on"
    config["ca_response"]=False
    tok=prep("on")
    assert tok and send("on",tok)=="unconfirmed"
    assert refresh(epoch)
    assert visible()["provider_conversation_control"]==dict(state="unconfirmed",desired=None,scope="supervised-conversation-only")
    assert not prep("off")
    assert control_calls==["PrepareTrialConversationAwareness","ConfirmTrialConversationAwareness"]*2
    print("native CA: deliberate exact provider prepare/confirm, no-op/stale/cancel/replay denied; false readback locks out repeat")

def ear_session_scenarios(epoch):
    global record
    def rpc(name,args,who=ui):return call(who,OBSERVER,HP,HAND,name,args)[0]
    ep=V("(s)",(epoch,))
    stat=lambda:visible()["provider_ear_session"]["state"]
    wire=lambda:[v for v in player_calls if v in ("Pause","Play")]
    if mode=="session-no-pid":
        assert not refresh(epoch) and not rpc("PrepareEarSession",ep) and not queries and not wire()
        print("optimized session bridge missing trusted kernel PID cannot admit");return
    assert not rpc("PrepareEarSession",ep) and not queries
    assert refresh(epoch)
    try:rpc("PrepareEarSession",ep,wrong)
    except GLib.Error as er:assert Gio.DBusError.get_remote_error(er)==DB+".Error.AccessDenied"
    else:raise AssertionError("wrong GNOME caller")
    token=rpc("PrepareEarSession",ep)
    assert token and len(token)==32
    assert rpc("StopProviderReadbackEvents",ep)
    assert rpc("ConfirmEarSession",V("(ss)",(epoch,token))) is True
    assert not rpc("ConfirmEarSession",V("(ss)",(epoch,token)))
    wait(lambda s:s["provider_ear_session"]["state"]=="armed")
    assert rpc("StopProviderReadbackEvents",ep) # popup closes; explicit lease survives
    assert stat()=="armed" and not queries
    def change(seq,old,new,observed=True):
        global record
        record=(seq,old,new,time.monotonic()) if observed else None
        send_event(seq)
    for serial in (1,3):
        time.sleep(2.17)
        change(serial,2,1)
        wait(lambda s:s["provider_ear_session"]["state"]=="paused")
        assert wire()[-1]=="Pause"
        before=len(queries)
        send_event(serial) # old unicast serial never starts any read or action
        time.sleep(2.17)
        assert len(queries)==before
        change(serial+1,1,2)
        wait(lambda s:s["provider_ear_session"]["state"]=="armed")
        assert wire()[-1]=="Play"
    assert wire()==["Pause","Play","Pause","Play"]
    time.sleep(.55)
    test_graph_kind.write_text("new-stream")
    change(5,2,1)
    wait(lambda s:s["provider_ear_session"]["state"]=="refused")
    assert wire()==["Pause","Play","Pause","Play"]
    test_graph_kind.write_text("exact")
    assert refresh(epoch)
    t=rpc("PrepareEarSession",ep)
    assert t and rpc("ConfirmEarSession",V("(ss)",(epoch,t)))
    wait(lambda s:s["provider_ear_session"]["state"]=="armed")
    change(6,2,1,False)
    wait(lambda s:s["provider_ear_session"]["state"]=="refused")
    assert wire()==["Pause","Play","Pause","Play"]
    assert refresh(epoch)
    t=rpc("PrepareEarSession",ep)
    assert t and rpc("ConfirmEarSession",V("(ss)",(epoch,t)))
    wait(lambda s:s["provider_ear_session"]["state"]=="armed")
    send_event(7,52)
    wait(lambda s:s["provider_ear_session"]["state"]=="off")
    assert len(wire())==4
    print("ongoing session: two long-dwell Pause/Play cycles, popup stop inert, wrong caller/replay/no route/unknown/provider epoch denied")

def transfer_scenarios(epoch):
    def rpc(name,args=None,who=ui):return call(who,OBSERVER,HP,HAND,name,args)[0]
    def prep(k=epoch,adapter="0b05:17cb",caller=ui):return rpc("PrepareActiveTransfer",V("(ss)",(adapter,k)),caller)
    def confirm(t):return rpc("ConfirmActiveTransfer",V("(sss)",("0b05:17cb",epoch,t)))
    def actions():return [x for x in player_calls if x in ("Pause","Play","Disconnect")]
    def stat(want):return wait(lambda s:s["active_transfer"]["state"]==want)
    assert not prep("999") and not prep(adapter="0bda:a728")
    try:prep(caller=wrong)
    except GLib.Error as er:assert Gio.DBusError.get_remote_error(er)==DB+".Error.AccessDenied"
    else:raise AssertionError("wrong shell")
    if os.getenv("TRANSFER_COEXIST")=="1":
        scope=V("(ss)",("0b05:17cb",epoch)); selector=V("(s)",("0b05:17cb",))
        # Use deliberate silent fixture changes to keep the local epoch and
        # present an otherwise valid disconnected Return scope versus Transfer.
        state["device_connected"]=False
        old=rpc("PrepareReturnShortcut",selector);assert old
        assert rpc("ConfirmReturnShortcut",V("(ss)",("0b05:17cb",old)))
        state["device_connected"]=True
        assert not prep() and not rpc("PrepareManagedProvider",scope)
        assert rpc("CancelReturnShortcut") and not rpc("ConfirmReturnShortcut",V("(ss)",("0b05:17cb",old)))
        managed=rpc("PrepareManagedProvider",scope);assert managed and not prep()
        assert rpc("StopManagedProvider")
        token=prep();assert token
        assert not rpc("PrepareManagedProvider",scope)
        assert not rpc("PrepareNoticeRelease",scope)
        assert rpc("CancelNoticeRelease") is False
        state["device_connected"]=False
        assert not rpc("PrepareReturnShortcut",selector) and not rpc("PrepareLocalConnect",selector)
        state["device_connected"]=True
        assert rpc("CancelActiveTransfer") and not confirm(token) and not actions()
        # Revocation after dispatch must keep every other write blocked until
        # the bounded Pause reply retires, even though Transfer is now inactive.
        state["hold_ack"]=True
        tok=prep();assert tok and confirm(tok)
        wait(lambda _:state.get("held"))
        assert rpc("CancelActiveTransfer") and rpc("PrepareManagedProvider",scope)==""
        assert rpc("PrepareNoticeRelease",scope)==""
        state.pop("held").return_value(V("()",()))
        state["hold_ack"]=False
        state["player"]="Playing"
        assert wait(lambda _:rpc("PrepareManagedProvider",scope)) and rpc("StopManagedProvider")
        assert actions()==["Pause"];player_calls.clear()
        print("integrated reciprocal live consent: Return/managed offer block Transfer; Transfer blocks managed, Notice, Return and Connect; no action or grant resurrection")
    test_graph_kind.write_text("bad-pid")
    assert not prep() and not actions()
    test_graph_kind.write_text("exact")
    tok=prep();assert tok and rpc("CancelActiveTransfer") and not confirm(tok) and not actions()
    tok=prep();assert tok
    media.emit_signal(None,MEDIA,DB+".Properties","PropertiesChanged",V("(sa{sv}as)",(PLAYER,{"Metadata":V("a{sv}",{})},[])))
    stat("refused");assert not confirm(tok) and not actions()
    tok=prep()
    state["track"]="/fixture/other"
    assert tok and confirm(tok);stat("refused");assert not actions()
    tok=prep();state["pause_report"]=False
    assert tok and confirm(tok);stat("pause-uncertain");assert actions()==["Pause"]
    state["pause_report"]=True
    transfer_capture.write_text("capture")
    tok=prep()
    assert tok and confirm(tok);stat("paused-not-disconnected");assert actions()==["Pause","Pause"]
    state["player"]="Playing"
    transfer_capture.write_text("quiet")
    tok=prep()
    assert tok and confirm(tok) and not confirm(tok)
    stat("disconnect-accepted-unverified")
    assert actions()==["Pause","Pause","Pause","Disconnect"]
    assert not confirm(tok)
    print("explicit active transfer: private exactly one Pause+Disconnect, no Play; wrong actor/epoch/graph, Cancel, track drift, missing Paused and capture denied")
def resume_after_return(old):
    def rpc(name,args=None,who=ui):return call(who,OBSERVER,HP,HAND,name,args)[0]
    def one(x):return V("(s)",(x,))
    sel="0b05:17cb"
    def actions():return [v for v in player_calls if v in ("Pause","Disconnect","Connect","Play")]
    challenge=rpc("PrepareActiveTransfer",V("(ss)",(sel,old)))
    assert challenge and rpc("ConfirmActiveTransfer",V("(sss)",(sel,old,challenge)))
    wait(lambda s:s.get("active_transfer",{}).get("state")=="disconnect-accepted-unverified" and not s.get("lease_epoch"))
    assert actions()==["Pause","Disconnect"] and not rpc("PrepareReturnedPlayback",one(old))
    if handback=="spontaneous":
        state["device_connected"]=True
        b.emit_signal(None,device,DB+".Properties","PropertiesChanged",V("(sa{sv}as)",(DEV,{"Connected":V("b",True)},[])))
    else:
        t=rpc("PrepareLocalConnect",one(sel));assert t
        assert rpc("ConfirmLocalConnect",V("(ss)",(sel,t)))=="accepted-unverified"
    new=wait(lambda s:s.get("lease_epoch"))
    assert new!=old and "Play" not in player_calls
    if handback=="spontaneous":
        assert not rpc("PrepareReturnedPlayback",one(new)) and actions()==["Pause","Disconnect"]
        print("returned playback: spontaneous reconnect gives no authority");return
    assert actions()==["Pause","Disconnect","Connect"]
    test_graph_kind.write_text({"wrong-route":"speaker","wrong-stream":"new-stream"}.get(handback,"new-a2dp-route"))
    assert not rpc("PrepareReturnedPlayback",one(old))
    try:rpc("PrepareReturnedPlayback",one(new),wrong)
    except GLib.Error as er:assert Gio.DBusError.get_remote_error(er)==DB+".Error.AccessDenied"
    else:raise AssertionError("wrong shell")
    if handback=="wrong-pair":
        # Same object path, different real peer; the current canonical snapshot
        # must reject it even if a PropertiesChanged edge has not arrived.
        state["address"]="02:00:00:00:00:44"
        assert not rpc("PrepareReturnedPlayback",one(new)) and "Play" not in player_calls
        print("returned playback: wrong exact pair refused despite same path");return
    if handback=="wrong-track":
        state["track"]="/fixture/replacement"
        assert not rpc("PrepareReturnedPlayback",one(new)) and "Play" not in player_calls
        print("returned playback: quiet track changes invalidate");return
    token=rpc("PrepareReturnedPlayback",one(new));assert token and not rpc("ConfirmReturnedPlayback",V("(ss)",(new,"f"*32)))
    if os.getenv("TRANSFER_COEXIST")=="1":
        assert not rpc("PrepareActiveTransfer",V("(ss)",(sel,new)))
        assert not rpc("PrepareManagedProvider",V("(ss)",(sel,new)))
        assert not rpc("PrepareNoticeRelease",V("(ss)",(sel,new)))
        assert not rpc("PrepareLocalRelease",V("(ss)",(sel,new)))
        state["device_connected"]=False
        assert not rpc("PrepareReturnShortcut",one(sel))
        assert not rpc("PrepareLocalConnect",one(sel))
        state["device_connected"]=True
        assert actions()==["Pause","Disconnect","Connect"]
        print("returned playback offer excludes fresh Transfer, managed launch, Notice, Release, Return and Connect, including silent drift")
    if handback=="intervention":
        media.emit_signal(None,MEDIA,PLAYER,"Seeked",V("(x)",(420000,)))
        wait(lambda s:s["returned_playback"]["state"]=="off")
        assert not rpc("ConfirmReturnedPlayback",V("(ss)",(new,token))) and "Play" not in player_calls
        print("returned playback: observed seek makes consent inert");return
    assert rpc("ConfirmReturnedPlayback",V("(ss)",(new,token))) and not rpc("ConfirmReturnedPlayback",V("(ss)",(new,token)))
    if handback=="good":
        wait(lambda s:s["returned_playback"]["state"]=="play-accepted-unverified")
        assert actions()==["Pause","Disconnect","Connect","Play"]
        print("returned playback: explicit own native return + separate consent + recreated A2DP links and same stream allow one Play")
    else:
        wait(lambda s:s["returned_playback"]["state"]=="refused")
        assert "Play" not in player_calls
        print("returned playback: refuses "+handback)
def scenarios():
    epoch=wait(lambda s:s["lease_epoch"])
    xml,=call(ui,OBSERVER,HP,DB+".Introspectable","Introspect")
    introspect=Gio.DBusNodeInfo.new_for_xml(xml).lookup_interface(HAND)
    if mode.startswith("transfer"):
        assert bool(introspect.lookup_method("PrepareActiveTransfer"))==(mode=="transfer")
        assert bool(introspect.lookup_method("PrepareReturnedPlayback"))==bool(handback)
        if handback:resume_after_return(epoch)
        elif mode=="transfer":transfer_scenarios(epoch)
        else:assert "active_transfer" not in visible();print("active transfer default absent")
        return
    assert bool(introspect.lookup_method("RefreshProviderReadback"))==(mode!="default")
    assert not calls
    assert bool(introspect.lookup_method("PrepareEarSession"))==mode.startswith("session")
    if mode.startswith("session"):ear_session_scenarios(epoch);return
    assert bool(introspect.lookup_method("PrepareProviderConversation"))==(mode in ("ca","ca-unavailable") or mode.startswith("interactive"))
    assert bool(introspect.lookup_method("PrepareProviderListening"))==(mode in ("listening","listening-invalid") or mode.startswith("dynamic") or mode.startswith("interactive"))
    if mode.startswith("interactive"):interactive_scenarios(epoch);return
    if mode.startswith("dynamic"):dynamic_scenarios(epoch);return
    if mode in ("listening","listening-invalid"):listening_scenarios(epoch);return
    if mode in ("ca","ca-unavailable"):conversation_scenarios(epoch);return
    assert bool(introspect.lookup_method("StopProviderReadbackEvents"))==(mode in ("events","graph","autopause"))
    assert bool(introspect.lookup_method("PrepareWearAutoPause"))==(mode=="autopause")
    if mode=="events":
        events_scenarios(epoch);return
    if mode=="graph":
        graph_scenarios(epoch);return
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
