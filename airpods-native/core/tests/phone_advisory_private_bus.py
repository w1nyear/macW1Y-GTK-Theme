"""Real Rust daemon and real writer with synthetic SSH context, never actual sshd."""
import json,os,subprocess,sys,time
from pathlib import Path
from runpy import run_path
from gi.repository import Gio,GLib

binary=Path(sys.argv[1]); root=Path(sys.argv[2]); mode=sys.argv[4]
producer=run_path(sys.argv[3])
assert os.environ['DBUS_SESSION_BUS_ADDRESS'].startswith('nonce-tcp:host=127.0.0.1,')
bus=Gio.bus_get_sync(Gio.BusType.SESSION,None)
ctx=GLib.MainContext.default()
dest='org.airpodsnative.Observer1'
iface='org.airpodsnative.Handoff1'
path='/org/airpodsnative/Handoff1'
updates=[]
def projection(raw):
    obj=json.loads(raw)
    assert obj['iphone_state']=='unknown' and obj['route_plan'] is None
    assert obj['policy']['authorized_intent'] is False
    assert '192.0.2.' not in raw and 'nonce' not in raw and 'expires' not in raw
    return obj['phone_bluetooth_advisory']
def signal(_c,_s,_p,_i,_n,v,_d): updates.append(projection(v.unpack()[0]))
bus.signal_subscribe(dest,iface,'StatusChanged',path,None,Gio.DBusSignalFlags.NONE,signal,None)
proc=subprocess.Popen([str(binary),'daemon',*(['--phone-advisory'] if mode=='opt-in' else [])],
    env=dict(os.environ,DBUS_SYSTEM_BUS_ADDRESS=f'unix:path={root}/no-system-bus'))
def get():
    raw,=bus.call_sync(dest,path,iface,'GetStatus',None,None,Gio.DBusCallFlags.NO_AUTO_START,1000,None).unpack()
    return projection(raw)
def eventually(expected):
    limit=time.monotonic()+2
    while time.monotonic()<limit:
        while ctx.pending():ctx.iteration(False)
        try:
            if get()==expected:return
        except GLib.Error:pass
        time.sleep(.02)
    raise AssertionError((expected,updates,get()))
event='report-phone-bluetooth-connected'
def write(cmd):
    env=dict(SSH_CONNECTION='192.0.2.10 40000 192.0.2.20 22',SSH_ORIGINAL_COMMAND=cmd)
    return producer['receive'](root,env,producer['now'])
wanted=dict(verification='reported-not-verified',origin='configured-shortcut-report',suppresses_future_autonomous_reclaim=True)
try:
    eventually(None)
    token=write('prepare '+event)['token']
    time.sleep(.10)
    eventually(None)
    write(event+' '+token)
    f=root/'airpods-native-phone-advisory'/'state.json'
    if mode=='default':
        time.sleep(.12);eventually(None)
        assert wanted not in updates
        print('default no advisory monitor even with genuine writer runtime record')
    else:
        eventually(wanted)
        snapshot=f.read_bytes()
        try:write(event+' '+token)
        except producer['Refused']:pass
        else:raise AssertionError('replayed')
        assert f.read_bytes()==snapshot
        # Exact schema fixture with short valid deadline; no sleep hardware test.
        stamp=producer['now']()
        payload=dict(schema=1,kind='phone-bluetooth-connected',origin='configured-shortcut-report',
                     issued=stamp,expires=stamp+450)
        tmp=f.with_name('test.next')
        fd=os.open(tmp,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
        with os.fdopen(fd,'w') as out:json.dump(payload,out)
        tmp.replace(f)
        eventually(None)
        assert wanted in updates and None in updates and json.loads(f.read_bytes())==payload
        # Exact well-formed report on unsafe symlink must never reappear.
        f.unlink()
        outside=root/'external.json'
        payload['issued']=producer['now']()
        payload['expires']=payload['issued']+2000
        outside.write_text(json.dumps(payload))
        outside.chmod(0o600)
        f.symlink_to(outside)
        time.sleep(.12);eventually(None)
        assert f.is_symlink()
        print('opt-in actual daemon: advisory only, replay unchanged, BOOTTIME timer clears without consuming, no-follow')
finally:
    proc.terminate()
    proc.wait(timeout=3)
