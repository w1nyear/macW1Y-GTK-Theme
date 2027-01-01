"""Inert isolated bus name fixture. No real provider, IPC or BlueZ device command."""
import os,sys,time
from gi.repository import Gio,GLib
V=GLib.Variant
addr=os.environ["DBUS_SESSION_BUS_ADDRESS"]
assert addr.startswith("nonce-tcp:host=127.0.0.1,")
line=sys.stdin.read()
assert line.startswith(":") and line.split("\t")[1:]==[
    "/org/bluez/hci900","/org/bluez/hci900/dev_02_00_00_00_00_42\n"]
bus=Gio.bus_get_sync(Gio.BusType.SESSION)
db="org.freedesktop.DBus"
xml=Gio.DBusNodeInfo.new_for_xml("<node><interface name='org.airpodsnative.Test'><method name='Pid'><arg type='u' direction='out'/></method></interface></node>")
def pid(_c,_s,_p,_i,method,_a,iv):
    assert method=="Pid"
    iv.return_value(V("(u)",(os.getpid(),)))
assert bus.register_object("/org/airpodsnative/Test",xml.interfaces[0],pid,None,None)
assert bus.call_sync(db,"/org/freedesktop/DBus",db,"RequestName",
  V("(su)",("io.github.Lucenx9.PlasmaPods",4)),None,Gio.DBusCallFlags.NO_AUTO_START,1000,None).unpack()==(1,)
mode=os.environ["AIRPODS_FIXTURE_MODE"]
assert os.environ.get("PLASMAPODS_LAB_SUPERVISED_SCOPE")=="1"
assert (os.environ.get("PLASMAPODS_LAB_COMBINED_CONTROL")=="1")==(mode=="interactive")
assert (os.environ.get("PLASMAPODS_LAB_READBACK_EVENTS")=="1")==(mode in ("readback-events","ear-session"))
assert (os.environ.get("PLASMAPODS_LAB_WEAR_TRANSITIONS")=="1")==(mode=="ear-session")
if mode in ("readback-events","ear-session"):
    lab="io.github.Lucenx9.PlasmaPods.LabBinding1"
    output={"CheckSelectedBinding":["b","t"],"GetSelectedListeningModes":["t","as","s"],
        "CheckSelectedWear":["t","s","s","y","u"],"GetSelectedBattery":["t","a(sysu)"],
        "GetSelectedConversationAwareness":["t","s","s","s"]}
    def method(n,k):
        return '<method name="'+n+'"><arg type="s" direction="in"/><arg type="s" direction="in"/>'+''.join('<arg type="'+t+'" direction="out"/>' for t in k)+'</method>'
    node=Gio.DBusNodeInfo.new_for_xml('<node><interface name="'+lab+'">'+''.join(method(k,v) for k,v in output.items())+'</interface></node>')
    state=dict(wear=1,scheduled=False,caller=None,record=None,reads=0)
    def handle(_c,sender,_p,_i,method,params,iv):
        assert params.unpack()==("/org/bluez/hci900/dev_02_00_00_00_00_42","/org/bluez/hci900")
        state["reads"]+=1;state["caller"]=sender
        e=51;count=state["wear"];side="unknown" if count==1 else "in-ear"
        if mode=="readback-events" and method=="CheckSelectedBinding" and not state["scheduled"]:
            state["scheduled"]=True
            def emit():
                state["wear"]=2
                bus.emit_signal(sender,"/PlasmaPods/LabBinding","io.github.Lucenx9.PlasmaPods.LabReadbackEvents1",
                    "ReadbackChanged",V("(tst)",(e,"wear",1)))
                return False
            GLib.timeout_add(550,emit)
        values={"CheckSelectedBinding":V("(bt)",(True,e)),
                "GetSelectedListeningModes":V("(tass)",(e,["anc"],"anc")),
                "CheckSelectedWear":V("(tssyu)",(e,side,side,count,20)),
                "GetSelectedBattery":V("(ta(sysu))",(e,[])),
                "GetSelectedConversationAwareness":V("(tsss)",(e,"unknown","unknown","unknown"))}
        iv.return_value(values[method])
    assert bus.register_object("/PlasmaPods/LabBinding",node.interfaces[0],handle,None,None)

if mode=="ear-session":
    transition="io.github.Lucenx9.PlasmaPods.LabWearTransition1"
    args='<arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="t" direction="in"/>'
    outs=''.join('<arg type="'+k+'" direction="out"/>' for k in "ttbyyuu")
    node_transition=Gio.DBusNodeInfo.new_for_xml('<node><interface name="'+transition+'"><method name="GetLastWearTransition">'+args+outs+'</method></interface></node>')
    def get(_c,sender,_p,_i,method,params,iv):
        d,a,floor=params.unpack()
        assert method=="GetLastWearTransition" and sender==state["caller"]
        assert (d,a)==("/org/bluez/hci900/dev_02_00_00_00_00_42","/org/bluez/hci900")
        value=(0,0,False,255,255,2**32-1,2**32-1)
        if state["record"]:
            serial,old,new,at=state["record"]
            age=int((time.monotonic()-at)*1000)
            if serial>floor and age<2000:value=(51,serial,True,old,new,3500+age,age)
        iv.return_value(V("(ttbyyuu)",value))
    assert bus.register_object("/PlasmaPods/LabBinding",node_transition.interfaces[0],get,None,None)
    fixture_node=Gio.DBusNodeInfo.new_for_xml('<node><interface name="org.airpodsnative.TestWorn"><method name="Transition"><arg type="t" direction="in"/><arg type="y" direction="in"/><arg type="y" direction="in"/></method><method name="Reads"><arg type="u" direction="out"/></method></interface></node>')
    def inject(_c,_s,_p,_i,method,params,iv):
        if method=="Reads":iv.return_value(V("(u)",(state["reads"],)));return
        seq,old,new=params.unpack()
        state["record"]=(seq,old,new,time.monotonic())
        state["wear"]=new
        assert state["caller"]
        bus.emit_signal(state["caller"],"/PlasmaPods/LabBinding","io.github.Lucenx9.PlasmaPods.LabReadbackEvents1",
            "ReadbackChanged",V("(tst)",(51,"wear",seq)))
        iv.return_value(V("()",()))
    assert bus.register_object("/org/airpodsnative/TestWorn",fixture_node.interfaces[0],inject,None,None)
if mode=="hd-trial":
    import re
    from pathlib import Path
    lab="io.github.Lucenx9.PlasmaPods.LabBinding1"
    src="io.github.Lucenx9.PlasmaPods.LabHdSource1"
    token=os.environ["PLASMAPODS_LAB_HD_CONSENT"]
    assert re.fullmatch("[0-9a-f]{32}",token) and os.environ.get("PLASMAPODS_EXPERIMENTAL_FDK_LAB")=="1"
    assert os.environ.get("PLASMAPODS_LAB_READBACK_EVENTS") is None
    assert Path("../plasmapods-fdk-lab/flv-eld-pcm").is_file()
    def tags(direction,args):
        return ''.join('<arg direction="'+direction+'" type="'+k+'"/>' for k in args)
    b='<node><interface name="'+lab+'">'
    for method,inp,out in (("CheckSelectedBinding","ss","bt"),("SetTrialHd","sstbs","b")):
        b+='<method name="'+method+'">'+tags('in',inp)+tags('out',out)+'</method>'
    abi=Gio.DBusNodeInfo.new_for_xml(b+'</interface></node>')
    s=Gio.DBusNodeInfo.new_for_xml('<node><interface name="'+src+'"><method name="GetTrialHdSource">'+
        tags('in','ss')+tags('out','tuuts')+'</method></interface></node>')
    def dispatch(_c,_s,_p,_i,method,args,iv):
        input=args.unpack()
        assert input[:2]==("/org/bluez/hci900/dev_02_00_00_00_00_42","/org/bluez/hci900")
        if method=="CheckSelectedBinding":
            iv.return_value(V("(bt)",(True,51)));return
        if method=="GetTrialHdSource":
            iv.return_value(V("(tuuts)",(0,0,0,0,"")));return
        assert method=="SetTrialHd"
        e,on,provided=input[2:]
        assert e==51 and provided==(token if on else "")
        with open(os.environ["AIRPODS_FIXTURE_HD_LOG"],"a") as f:
            print("ARM" if on else "STOP",file=f)
        iv.return_value(V("(b)",(True,)))
    for iface in (abi,s):
        assert bus.register_object("/PlasmaPods/LabBinding",iface.interfaces[0],dispatch,None,None)
GLib.MainLoop().run()
