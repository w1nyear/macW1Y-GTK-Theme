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
gc=gs+"/char901"; gf=gs+"/char902"
uuid=lambda n:f"0000{n}-0000-1000-8000-00805f9b34fb"
options=dict(modalias="bluetooth:v004Cp2024d242F",two=False,powered=True,blocked=False,connected=True,owner_loss=False,model=None,firmware="9B47")
def own(c,name,yes=True):
    method,arg=("RequestName",V("(su)",(name,4))) if yes else ("ReleaseName",V("(s)",(name,)))
    assert call(c,DB,"/org/freedesktop/DBus",DB,method,arg)==(1,)
own(manager,BLUE)
own(ui,SHELL)
def live_rows():
    def local(address):
        return {AD:{"Address":V("s",address),"Powered":V("b",options["powered"])}}
    def pair(parent,label="Fixture AirPods"):
        return {DEV:{"Modalias":V("s",options["modalias"]),"Name":V("s",label),"Alias":V("s","arbitrary"),
          "Connected":V("b",options["connected"]),"Paired":V("b",True),"Blocked":V("b",options["blocked"]),
          "Address":V("s","02:00:00:00:00:42"),"Adapter":V("o",parent),"ServicesResolved":V("b",True),
          "UUIDs":V("as",["0000110b-0000-1000-8000-00805f9b34fb","74ec2172-0bad-4d01-8f77-997b2be0722a"])}}
    rows={a:local("02:00:00:00:00:90"),d:pair(a)}
    if options["model"] is not None:
        rows[gs]={GS:{"UUID":V("s",uuid("180a")),"Primary":V("b",True),"Device":V("o",d)}}
        rows[gc]={GC:{"UUID":V("s",uuid("2a24")),"Service":V("o",gs),"Value":V("ay",options["model"].encode("ascii"))}}
        rows[gf]={GC:{"UUID":V("s",uuid("2a26")),"Service":V("o",gs),"Value":V("ay",options["firmware"].encode("ascii"))}}
    if options["two"]:
        rows.update({b:local("02:00:00:00:00:91"),e:pair(b)})
    return rows
def objmgr(_conn,_sender,_path,_iface,_name,_args,inv):
    inv.return_value(V("(a{oa{sa{sv}}})",(live_rows(),)))
def props(_conn,_sender,path,_iface,_name,args,inv):
    iface,=args.unpack()
    inv.return_value(V("(a{sv})",(live_rows()[path][iface],)))
def connect(_conn,_sender,path,_iface,name,_args,inv):
    record.append((path,name))
    assert path==d and name=="Disconnect"
    if options["owner_loss"]:
        own(manager,BLUE,False)
        own(replacement,BLUE)
    inv.return_value(V("()",()))
o=Gio.DBusNodeInfo.new_for_xml('<node><interface name="org.freedesktop.DBus.ObjectManager"><method name="GetManagedObjects"><arg type="a{oa{sa{sv}}}" direction="out"/></method></interface></node>')
i=Gio.DBusNodeInfo.new_for_xml('<node><interface name="org.bluez.Device1"><method name="Disconnect"/></interface></node>')
p=Gio.DBusNodeInfo.new_for_xml('<node><interface name="org.freedesktop.DBus.Properties"><method name="GetAll"><arg type="s" direction="in"/><arg type="a{sv}" direction="out"/></method></interface></node>')
for c in (manager,replacement):
    for path in (a,d):
        assert c.register_object(path,p.interfaces[0],props,None,None)
    c.register_object("/",o.interfaces[0],objmgr,None,None)
    c.register_object(d,i.interfaces[0],connect,None,None)
options["model"]="A3047"
mode=sys.argv[2] if len(sys.argv)>2 else "default"
temp=tempfile.TemporaryDirectory()
args=[] if mode=="default" else ["--provider-readback","--provider-interactive-control","--managed-interactive-provider"]
events=mode=="events"
ear=mode=="ear"
hd=mode=="hd"
if hd:args=["--managed-hd-trial-provider"]
if events:args=["--provider-readback","--provider-readback-events","--managed-readback-events-provider"]
if ear:args=["--provider-readback","--provider-readback-events","--lab-provider-ear-session","--managed-ear-session-provider"]
fence=os.getenv("TEST_EAR_WRITE_FENCE","")
if fence:assert ear;args+=["--local-active-transfer","--local-connect","--manual-return-resume","--return-shortcut","--phone-advisory"]
report=tempfile.TemporaryDirectory()
graph=Path(report.name)/"graph";graphlog=Path(report.name)/"graphlog";hdlog=Path(report.name)/"hdlog"
graph.write_text("exact")
sd,media=(connection() for _ in range(2))
SD="org.freedesktop.systemd1";ROOT="/org/freedesktop/systemd1";UNIT=ROOT+"/unit/pipewire";MEDIA="/org/mpris/MediaPlayer2";PLAYER="org.mpris.MediaPlayer2.Player"
effects=[]
play=dict(state="Playing")
xmls=[]
def method_register(c,path,iface,items,callback):
    xmls.append(Gio.DBusNodeInfo.new_for_xml('<node><interface name="'+iface+'">'+''.join(
      '<method name="'+name+'">'+''.join('<arg direction="in" type="'+k+'"/>' for k in inp)+''.join('<arg direction="out" type="'+k+'"/>' for k in out)+'</method>' for name,inp,out in items)+'</interface></node>'))
    assert c.register_object(path,xmls[-1].interfaces[0],callback,None,None)
if ear or hd:
    own(sd,SD)
    if ear:own(media,"org.mpris.MediaPlayer2.Test")
    def stock(_c,_s,_p,_i,method,arg,iv):
        if method=="GetUnit":
            assert arg.unpack()==("pipewire.service",)
            iv.return_value(V("(o)",(UNIT,)));return
        kind,=arg.unpack()
        props={"MainPID":V("u",424243)} if kind==SD+".Service" else {
            "Id":V("s","pipewire.service"),"FragmentPath":V("s","/usr/lib/systemd/user/pipewire.service"),
            "ActiveState":V("s","active"),"SubState":V("s","running")}
        iv.return_value(V("(a{sv})",(props,)))
    method_register(sd,ROOT,SD+".Manager",[("GetUnit",["s"],["o"])],stock)
    method_register(sd,UNIT,DB+".Properties",[("GetAll",["s"],["a{sv}"])],stock)
    def player(_c,_s,_p,_i,method,arg,iv):
        if method in ("Pause","Play"):
            effects.append(method)
            if fence==method.lower() or fence==method.lower()+"-timeout":
                play["held"]=iv
                return
            play["state"]="Paused" if method=="Pause" else "Playing"
            media.emit_signal(None,MEDIA,DB+".Properties","PropertiesChanged",V("(sa{sv}as)",(PLAYER,{"PlaybackStatus":V("s",play["state"])},[])))
            iv.return_value(V("()",()));return
        props={"CanPause":V("b",True),"CanPlay":V("b",True),"CanControl":V("b",True),
               "Metadata":V("a{sv}",{"mpris:trackid":V("o","/fixture/track")}),"PlaybackStatus":V("s",play["state"])}
        if method=="Get":
            key=arg.unpack()[1];iv.return_value(V("(v)",(props[key],)));return
        iv.return_value(V("(a{sv})",(props,)))
    method_register(media,MEDIA,PLAYER,[("Pause",[],[]),("Play",[],[])],player)
    method_register(media,MEDIA,DB+".Properties",[("Get",["s","s"],["v"]),("GetAll",["s"],["a{sv}"])],player)

proc=subprocess.Popen([sys.argv[1],"daemon",*args],
    env=dict(os.environ,DBUS_SYSTEM_BUS_ADDRESS=address,AIRPODS_FIXTURE_MANAGED_HOME=temp.name,
      HANDOFF_TEST_GRAPH_ACTIVE=str(graph),HANDOFF_TEST_GRAPH_LOG=str(graphlog),
      HANDOFF_TEST_GRAPH_PLAYER=media.get_unique_name(),AIRPODS_FIXTURE_HD_LOG=str(hdlog)))
Pn="io.github.Lucenx9.PlasmaPods"
def request(m,args=None,c=ui):return call(c,API,HPATH,HAND,m,args)[0]
def current():return json.loads(request("GetStatus"))
def wait(fn):
    until=time.monotonic()+5
    while time.monotonic()<until:
        try:
            if out:=fn():return out
        except GLib.Error:pass
        time.sleep(.025)
    raise AssertionError(("timeout",current()))
def prep(epoch,adapter="0b05:17cb",caller=ui):
    return request("PrepareManagedProvider",V("(ss)",(adapter,epoch)),caller)
def confirm(epoch,token):
    return request("ConfirmManagedProvider",V("(sss)",("0b05:17cb",epoch,token)))
def fixture_hd(epoch,xml):
    assert "PrepareManagedProvider" in xml and "PrepareHdTrial" in xml and "RefreshProviderReadback" not in xml
    for absent in ("PrepareReturnedPlayback","PrepareActiveTransfer","PrepareReturnShortcut",
      "PrepareNoticeRelease","PrepareLocalConnect","PrepareLocalRelease","PrepareProposalReview"):
        assert absent not in xml
    print("managed HD exposes no local/handback grants")
    assert current()["managed_provider"]=={"state":"off","family_attestation_eligible":False,"mode":"hd-trial"}
    assert current()["hd_trial"]["state"]=="unavailable"
    assert request("PrepareHdTrial",V("(s)",(epoch,)))==""
    options["firmware"]="3A22";assert prep(epoch)=="";options["firmware"]="9B47"
    old=Path(temp.name)/"plasmapods-fdk-lab"
    old.mkdir(mode=0o700)
    (old/"sentinel").write_text("unrelated")
    t=prep(epoch);assert t and not confirm(epoch,t)
    assert (old/"sentinel").read_text()=="unrelated" and not hdlog.exists()
    (old/"sentinel").unlink();old.rmdir()
    t=prep(epoch);assert t and confirm(epoch,t)
    wait(lambda:current()["managed_provider"]["state"]=="managed")
    fresh=current()["lease_epoch"]
    assert int(fresh)>int(epoch)
    assert not hdlog.exists() and current()["hd_trial"]["state"]=="available"
    assert request("PrepareHdTrial",V("(s)",(epoch,)))==""
    assert not request("ConfirmHdTrial",V("(ss)",(fresh,t)))
    ear_token=request("PrepareHdTrial",V("(s)",(fresh,)))
    assert ear_token and not hdlog.exists()
    assert request("ConfirmHdTrial",V("(ss)",(fresh,ear_token)))
    assert hdlog.read_text().splitlines()==["ARM"]
    assert not request("ConfirmHdTrial",V("(ss)",(fresh,ear_token)))
    assert request("StopHdTrial",V("(s)",(fresh,)))
    wait(lambda:current()["managed_provider"]["state"]=="off")
    assert hdlog.read_text().splitlines()==["ARM","STOP"] and not old.exists()
    again=wait(lambda:current()["lease_epoch"])
    t=prep(again);assert t and confirm(again,t)
    wait(lambda:current()["managed_provider"]["state"]=="managed")
    fresh=current()["lease_epoch"]
    ear_token=request("PrepareHdTrial",V("(s)",(fresh,)));assert ear_token
    original=old/"flv-eld-pcm"; moved=old/"other-copy"
    original.rename(moved); original.write_bytes(b"foreign")
    assert not request("ConfirmHdTrial",V("(ss)",(fresh,ear_token)))
    assert request("StopManagedProvider")
    assert original.read_bytes()==b"foreign" and moved.exists()
    assert hdlog.read_text().splitlines()==["ARM","STOP"] and not record
    print("managed HD: fixed FDK conflict/replace refused, post-rotation HD pin no arm, new explicit mic consent one ARM/STOP, owned-only cleanup")

def fixture():
    epoch=wait(lambda:current()["lease_epoch"])
    xml,=call(ui,API,HPATH,DB+".Introspectable","Introspect")
    if mode=="default":
        assert "PrepareManagedProvider" not in xml and "managed_provider" not in current();return
    if mode=="family":
        options["model"]=None
        assert "ConfirmManagedProviderFamily" in xml and current()["managed_provider"]["family_attestation_eligible"]
        ack="I CONFIRM THIS EXACT CONNECTED PAIR IS MY AIRPODS PRO 2 MODEL A3047"
        def confirm_family(e,token,answer=ack,caller=ui):
            return request("ConfirmManagedProviderFamily",V("(ssss)",("0b05:17cb",e,token,answer)),caller)
        token=prep(epoch);assert token and not confirm(epoch,token) and not confirm_family(epoch,token,"NO")
        try:confirm_family(epoch,token,caller=other)
        except GLib.Error:pass
        else:raise AssertionError("unauthorized sender")
        assert not confirm_family("99",token)
        options["modalias"]="bluetooth:v004Cp2023d242F"
        assert not confirm_family(epoch,token)
        assert request("StopManagedProvider") and not prep(epoch)
        options["modalias"]="bluetooth:v004Cp2024d242F"
        options["model"]="A9999"
        assert not current()["managed_provider"]["family_attestation_eligible"] and not prep(epoch)
        options["model"]=None
        token=prep(epoch);assert token and confirm_family(epoch,token)
        assert not confirm_family(epoch,token)
        wait(lambda:current()["managed_provider"]["state"]=="managed")
        fresh=current()["lease_epoch"]
        assert int(fresh)>int(epoch) and current().get("provider_readback") is None
        assert request("StopManagedProvider")
        wait(lambda:not any(Path(temp.name).iterdir()))
        assert not record
        print("ordinary family: exact consent and local scope, rejects old path/wrong owner/wrong epoch/wrong family/conflicting model, one inert provider, no readback or BlueZ mutations")
        return
    if hd:return fixture_hd(epoch,xml)
    assert "PrepareManagedProvider" in xml and current()["managed_provider"]=={"state":"off","family_attestation_eligible":False,"mode":"ear-session" if ear else "readback-events" if events else "interactive"}
    assert prep(epoch,"0bda:a728")==""
    try:prep(epoch,caller=other)
    except GLib.Error:pass
    else:raise AssertionError("unauthorized sender")
    options["model"]="A9999"
    assert prep(epoch)==""
    options["model"]="A3047"
    token=prep(epoch)
    assert token and not confirm(epoch,"f"*32) and confirm(epoch,token)
    assert not confirm(epoch,token)
    wait(lambda:current()["managed_provider"]["state"]=="managed")
    fresh=current()["lease_epoch"]
    assert int(fresh)>int(epoch) and current().get("provider_readback") is None
    if mode=="duration":
        time.sleep(31)
        assert current()["managed_provider"]["state"]=="managed"
        assert current().get("provider_readback") is None
        options["connected"]=False
        manager.emit_signal(None,d,DB+".Properties","PropertiesChanged",V("(sa{sv}as)",(DEV,{"Connected":V("b",False)},[])))
        wait(lambda:current()["managed_provider"]["state"]!="managed" and not any(Path(temp.name).iterdir()))
        assert current()["managed_provider"]["stop_reason"]=="bluetooth-scope-changed"
        assert not record
        print("ordinary managed child survives former 30s cutoff; exact pair loss immediately reaps with sanitized reason")
        return
    if events:
        assert "PrepareProviderListening" not in xml and "PrepareProviderConversation" not in xml and "PrepareWearAutoPause" not in xml
        assert not request("RefreshProviderReadback",V("(s)",(epoch,)))
        assert request("RefreshProviderReadback",V("(s)",(fresh,)))
        assert current()["provider_readback"]["wear"]["count"]==1
        wait(lambda:current().get("provider_readback",{}).get("wear",{}).get("count")==2)
        assert request("StopProviderReadbackEvents",V("(s)",(fresh,)))
        assert current().get("provider_readback") is None
        print("managed scoped events: wrong epoch refuses, explicit fresh Refresh arms first receipt, own unicast second, Stop clears; no settings or Pause methods")
    if ear:
        assert "PrepareProviderListening" not in xml and "PrepareProviderConversation" not in xml
        assert "PrepareWearAutoPause" not in xml and "PrepareWearPauseAndResume" not in xml
        old=V("(s)",(epoch,));new=V("(s)",(fresh,))
        assert "PrepareEarSession" in xml and current()["provider_ear_session"]["state"]=="off"
        assert call(ui,Pn,"/org/airpodsnative/TestWorn","org.airpodsnative.TestWorn","Reads")== (0,)
        assert not request("PrepareEarSession",old) and not request("PrepareEarSession",new)
        assert not request("RefreshProviderReadback",old)
        assert request("RefreshProviderReadback",new)
        assert current()["provider_ear_session"]["eligible"] and not effects
        pre=request("PrepareEarSession",new);assert pre
        assert not request("ConfirmEarSession",V("(ss)",(epoch,pre)))
        assert request("ConfirmEarSession",V("(ss)",(fresh,pre)))
        modecheck=lambda key:current()["provider_ear_session"]["state"]==key
        wait(lambda:modecheck("armed"))
        assert request("StopProviderReadbackEvents",new) and modecheck("armed")
        def send(seq,old_count,new_count):
            call(ui,Pn,"/org/airpodsnative/TestWorn","org.airpodsnative.TestWorn","Transition",
                 V("(tyy)",(seq,old_count,new_count)))
        if fence:
            if fence.startswith("play"):
                send(1,2,1);wait(lambda:modecheck("paused"))
                time.sleep(.56);send(2,1,2)
            else:send(1,2,1)
            wait(lambda:play.get("held"))
            # Release the exact owned child, resetting provider, epoch and ear UI
            # while a separate MPRIS service still has not answered the write.
            assert request("StopManagedProvider")
            e=wait(lambda:current()["lease_epoch"] if current()["provider_guard"]["status"]=="clear" else None)
            assert e!=fresh and modecheck("off")
            scope=V("(ss)",("0b05:17cb",e)); selector=V("(s)",("0b05:17cb",))
            assert not prep(e),"managed prepare overlapped old ear write"
            # This background ear Pause/Play must never create manual handback
            # authority, even after provider ownership and epoch rotate.
            assert not request("PrepareReturnedPlayback",V("(s)",(e,)))
            assert not request("ConfirmReturnedPlayback",V("(ss)",(e,"a"*32)))
            assert current()["returned_playback"]["state"]=="off"
            assert not current()["returned_playback"]["eligible"]
            # Exercise the disconnected Return eligible case without introducing
            # an extra unrelated epoch invalidation into the fixture.
            options["connected"]=False
            assert not request("PrepareReturnShortcut",selector),"Return overlapped old ear write"
            assert not request("PrepareLocalConnect",selector),"Connect overlapped old ear write"
            options["connected"]=True
            play["state"]="Playing"
            assert not request("PrepareActiveTransfer",scope),"Transfer overlapped old ear write"
            if not fence.endswith("-timeout"):play.pop("held").return_value(V("()",()))
            # Even when the old reply arrives after timeout, no old authority
            # is reinstated. This permits a fresh local grant, never a write.
            fresh_offer=wait(lambda:prep(e));assert fresh_offer and request("StopManagedProvider")
            options["connected"]=False
            t=request("PrepareReturnShortcut",selector);assert t and request("CancelReturnShortcut")
            options["connected"]=True
            t=request("PrepareActiveTransfer",scope);assert t and request("CancelActiveTransfer")
            if fence.endswith("-timeout"):play.pop("held").return_value(V("()",()))
            assert modecheck("off") and effects==(["Pause"] if fence.startswith("pause") else ["Pause","Play"])
            assert not request("PrepareReturnedPlayback",V("(s)",(e,)))
            assert not request("ConfirmReturnedPlayback",V("(ss)",(e,"a"*32)))
            assert current()["returned_playback"]["state"]=="off" and not current()["returned_playback"]["eligible"]
            assert not record
            print("Ear "+fence+": old write receipt survives owner loss/revoke; managed, Return, Connect and Transfer blocked; fresh grants only after ACK/timeout; ear receipt creates no handback authority")
            return
        time.sleep(2.14)
        send(1,2,1);wait(lambda:modecheck("paused"));assert effects==["Pause"]
        time.sleep(2.14)
        send(2,1,2);wait(lambda:modecheck("armed"));assert effects==["Pause","Play"]
        print("managed ear: no implicit read, new epoch and PID/UID/inode, separate Refresh + native grant, one long-dwell Pause/Play, popup Stop inert")
    assert request("StopManagedProvider")
    wait(lambda:current()["managed_provider"]["state"]=="off")
    if ear:assert current()["provider_ear_session"]["state"]=="off" and effects==["Pause","Play"]
    own(other,Pn)
    wait(lambda:current()["managed_provider"]["state"]=="unavailable")
    assert prep(wait(lambda:current()["lease_epoch"]))==""
    assert request("StopManagedProvider")
    assert call(other,DB,"/org/freedesktop/DBus",DB,"GetNameOwner",V("(s)",(Pn,)))[0]==other.get_unique_name()
    own(other,Pn,False)
    own(other,"io.github.anoryth.EarPort")
    wait(lambda:current()["lease_epoch"] is not None)
    assert prep(current()["lease_epoch"])==""
    own(other,"io.github.anoryth.EarPort",False)
    wait(lambda:current()["lease_epoch"] is not None and current()["managed_provider"]["state"]=="off")
    epoch=current()["lease_epoch"]
    token=prep(epoch);assert token and confirm(epoch,token)
    wait(lambda:current()["managed_provider"]["state"]=="managed")
    options["connected"]=False
    manager.emit_signal(None,d,DB+".Properties","PropertiesChanged",V("(sa{sv}as)",(DEV,{"Connected":V("b",False)},[])))
    wait(lambda:current()["managed_provider"]["state"]!="managed" and not any(Path(temp.name).iterdir()))
    assert not record
    print("managed fake child: exact consent, normal epoch rotation, no automatic Refresh, explicit stop, foreign no takeover, pair loss reaps")
failure=[]
def run():
    try:fixture()
    except BaseException as e:failure.append(e)
t=threading.Thread(target=run,daemon=True);t.start()
try:
    ctx=GLib.MainContext.default()
    while t.is_alive():
        while ctx.pending():ctx.iteration(False)
        time.sleep(.003)
    if failure:raise failure[0]
finally:
    proc.terminate();proc.wait(timeout=3);temp.cleanup();report.cleanup()
