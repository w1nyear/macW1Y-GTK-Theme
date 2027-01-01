"""Debug-only private graph fixture; no actual PipeWire, MPRIS or BlueZ access."""
import json,os,sys
from pathlib import Path
if sys.argv[1:]==["--once","--bound-stdin","--private-hd-graph"]:
    row=json.loads(sys.stdin.readline())
    assert set(row)=={"schema","owner","path","claim"} and row["claim"] is None
    if Path(os.environ["HANDOFF_TEST_GRAPH_ACTIVE"]).read_text()=="exact":
        print("hd-exact-graph",flush=True);sys.exit(0)
    sys.exit(2)
paused=sys.argv[6:]==["--private-paused-player","org.mpris.MediaPlayer2.Test"]
assert (paused or len(sys.argv)==6)
assert sys.argv[1:6]==["--once","--bound-stdin","--local-media-demand","--strict-sole-media","--private-exact-target"]
audio=Path(__file__).resolve().parents[2]/"audio"
sys.path.insert(0,str(audio))
from mpris_demand import Playing,exact_target,paused_target
from test_mpris_demand import graph
from test_exact_mic import o
binding=json.loads(sys.stdin.readline())
assert set(binding)=={"schema","owner","path"} and binding["schema"]==1
assert os.environ["PIPEWIRE_REMOTE"]=="pipewire-0"
select=Path(os.environ["HANDOFF_TEST_GRAPH_ACTIVE"])
kind=select.read_text().strip()
with Path(os.environ["HANDOFF_TEST_GRAPH_LOG"]).open("a") as f:print(kind,file=f)
pid=10950
g=graph(pid,"wrong-pid" if kind=="bad-pid" else "exact")
g[1]["info"]["props"]["api.bluez5.path"]=binding["path"]
if kind=="unlabelled":
    g.append(o("Node",8,{"media.class":"Stream/Output/Audio"},state="running"))
for row in g:
    if row["type"].endswith(("Device","Port","Link")) or row["id"]==3:
        row["info"].setdefault("props",{})["object.serial"]=100+row["id"]
if kind=="new-stream":g[2]["info"]["props"]["object.serial"]=190
if kind=="new-a2dp-route":
    for row in g:
        if row["type"].endswith(("Device","Link")) or row["id"]==3:
            row["info"]["props"]["object.serial"]+=100
fake=frozenset({Playing("org.mpris.MediaPlayer2.Test",os.environ.get("HANDOFF_TEST_GRAPH_PLAYER",":1.19"),pid)})
attached={"attachment":"connected","local_capture":"none","local_communication":"unknown"}
if paused:
    g[2]["info"]["state"]="idle";g[3]["info"]["state"]="idle"
    g[3]["info"]["props"]["node.name"]="bluez_output.synthetic.1"
    md=o("Metadata",17,{"metadata.name":"default"})
    md["metadata"]=[dict(subject=0,key="default.audio.sink",type="Spa:String:JSON",
        value={"name":"bluez_output.synthetic.1" if kind!="speaker" else "alsa_output.speaker"})]
    g.append(md)
    target=paused_target(g,binding["path"],attached,fake,fake)
else: target=exact_target(g,binding["path"],attached,fake,fake)
if paused:
    if not target:sys.exit(2)
    print("retained-paused-route",flush=True)
else:
    print(json.dumps(dict(attached,schema=2,local_playback="airpods",iphone_state="unknown",
        local_media_demand="observed" if target else "unknown"),separators=(",",":")),flush=True)
if target:
    print("\t".join(map(str,target[:-1]+tuple(x for route in target[-1] for x in route))),flush=True)
