"""Private lab helper, never install. No real BlueZ or PipeWire."""
import json,os,re,signal,sys,time
from pathlib import Path
idle=os.environ.get("HANDOFF_TEST_IDLE_VIEW")=="1"
media=os.environ.get("HANDOFF_TEST_MEDIA")=="1"
assert sys.argv[1:]==['--watch','--bound-stdin']+(['--local-media-demand'] if media else [])+(['--local-idle-view'] if idle else [])
data=json.loads(sys.stdin.buffer.readline(256))
assert set(data)=={'schema','owner','path'} and data['schema']==1
assert re.fullmatch(r':[0-9]+\.[0-9]+',data['owner'])
assert data['path'] in ('/org/bluez/hci900/dev_02_00_00_00_00_42','/org/bluez/hci900/dev_02_00_00_00_00_43')
log=Path(os.environ['HANDOFF_TEST_CHILD_LOG'])
old=log.read_text().splitlines() if log.exists() else []
if old:
    try:os.kill(int(old[-1]),0)
    except ProcessLookupError:pass
    else:raise RuntimeError('overlapping children')
with log.open('a') as out:print(os.getpid(),file=out)
frame=dict(schema=1,attachment='connected',local_playback='airpods',
           local_capture='same-pair',local_communication='observed',iphone_state='unknown')
def emit(obj): print(json.dumps(obj,separators=(',',':')),flush=True)
def revoked(*_):
    try:emit(dict(frame,local_playback='other'))
    finally:sys.exit(0)
signal.signal(signal.SIGTERM,revoked)
if idle:
    from runpy import run_path
    audio=Path(__file__).resolve().parents[2]/"audio"
    sys.path.insert(0,str(audio))
    actual=run_path(str(audio/"fedora-observations.py"))
    exact=data["path"]
    def node(i, kind, info):
        return dict(id=i,type="PipeWire:Interface:"+kind,info=info)
    normal=[node(0,"Core",dict(cookie=42)),
            node(1,"Device",dict(props={"device.api":"bluez5","media.class":"Audio/Device","api.bluez5.path":exact})),
            node(2,"Node",dict(props={"device.api":"bluez5","media.class":"Audio/Sink","device.id":1,
                                      "api.bluez5.profile":"a2dp-sink"},state="idle"))]
    def reading(g):
        lab=actual["local_idle_view"](g,exact)
        return dict(frame,schema=3,local_playback="none",local_capture="none",local_communication="unknown",local_idle_view=lab)
    unlabelled=node(3,"Node",dict(props={"media.class":"Stream/Output/Audio"},state="running"))
    signal.signal(signal.SIGUSR1,lambda *_:emit(reading(normal+[unlabelled])))
    signal.signal(signal.SIGUSR2,lambda *_:emit(reading(normal[:2])))
    emit(reading(normal))
elif media:
    current=dict(frame,schema=2,local_capture="none",local_communication="unknown",local_media_demand="observed")
    invalid=dict(current,local_media_demand="call")
    signal.signal(signal.SIGUSR1,lambda *_:emit(invalid))
    emit(current)
elif os.environ.get("HANDOFF_TEST_ADMISSION")=="1":
    playback=dict(frame,local_capture="none",local_communication="unknown")
    capture=dict(frame,local_playback="none",local_communication="unknown")
    inconsistent=dict(playback,local_communication="observed")
    states=iter((capture,inconsistent,playback))
    signal.signal(signal.SIGUSR1,lambda *_:emit(next(states,playback)))
    emit(playback)
elif os.environ.get("HANDOFF_TEST_PROVIDER")=="1":
    emit(frame)
elif len(old)==1:
    emit(dict(frame,iphone_state='call'))
elif len(old)==2:
    print('x'*300,flush=True)
elif len(old)==3:
    emit(dict(frame,local_playback='none'))
else:emit(frame)
time.sleep(5)
