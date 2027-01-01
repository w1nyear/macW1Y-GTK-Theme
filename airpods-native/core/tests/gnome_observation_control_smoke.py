"""Integration against disposable local D-Bus; no real GNOME, BlueZ or audio."""
import json
import os
import signal
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from gi.repository import Gio, GLib

V = GLib.Variant
dbus = "org.freedesktop.DBus"
shell = "org.gnome.Shell"
foreign_name = "io.github.Lucenx9.PlasmaPods"
dbpath = "/org/freedesktop/DBus"
api = "org.airpodsnative.Observer1"
handoff = "org.airpodsnative.Handoff1"
path = "/org/airpodsnative/Handoff1"
bluez = "org.bluez"
device = bluez + ".Device1"
adapter = "/org/bluez/hci900"
pair = adapter + "/dev_02_00_00_00_00_42"
ctx = GLib.MainContext.default()
address = os.environ["DBUS_SESSION_BUS_ADDRESS"]
assert address.startswith("nonce-tcp:host=127.0.0.1,")
connected = True

def connect():
    return Gio.DBusConnection.new_for_address_sync(
        address, Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT |
        Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, None, None)

def call(bus, dest, p, iface, method, args=None):
    return bus.call_sync(dest, p, iface, method, args, None,
                         Gio.DBusCallFlags.NO_AUTO_START, 1500, None).unpack()

def own(bus, name, acquire=True):
    method, args = ("RequestName", V("(su)", (name, 4))) if acquire else ("ReleaseName", V("(s)", (name,)))
    assert call(bus, dbus, dbpath, dbus, method, args) == (1,)

def wait(fn):
    stop = time.monotonic() + 2
    while time.monotonic() < stop:
        while ctx.pending():
            ctx.iteration(False)
        result = fn()
        if result:
            return result
        time.sleep(.01)
    raise AssertionError("private fixture condition did not arrive")

def set_connected(value):
    global connected
    connected = value
    manager.emit_signal(None, pair, dbus + ".Properties", "PropertiesChanged",
                        V("(sa{sv}as)", (device, {"Connected": V("b", value)}, [])))

def snapshot(_, sender, p, iface, method, args, inv):
    values = {
        adapter: {bluez + ".Adapter1": {"Address": V("s", "02:00:00:00:00:90")}},
        pair: {device: {"Name": V("s", "Test AirPods"), "Connected": V("b", connected),
              "Paired": V("b", True), "Address": V("s", "02:00:00:00:00:42"),
              "Adapter": V("o", adapter)}},
    }
    inv.return_value(V("(a{oa{sa{sv}}})", (values,)))

manager, ui, other = (connect() for _ in range(3))
info = Gio.DBusNodeInfo.new_for_xml(
    '<node><interface name="org.freedesktop.DBus.ObjectManager"><method name="GetManagedObjects">'
    '<arg type="a{oa{sa{sv}}}" direction="out"/></method></interface></node>')
manager.register_object("/", info.interfaces[0], snapshot, None, None)
own(manager, bluez)
own(ui, shell)

def running_status():
    try:
        payload = json.loads(call(other, api, path, handoff, "GetStatus")[0])
    except GLib.Error:
        return None
    assert payload["iphone_state"] == "unknown" and payload["route_plan"] is None
    return payload

def established():
    s = running_status()
    return s if s and s["lease_epoch"] else None

def mode(name, active):
    s = running_status()
    return s and s["local_observation"] == dict(source=name, helper_active=active) and s

def set_enabled(bus, value, expected=None):
    if expected is None:
        expected = (running_status().get("lease_epoch") or "") if value else ""
    return call(bus, api, path, handoff, "SetLocalObservationEnabled", V("(sb)", (expected, value)))[0]

def stale(bus, expected):
    try:
        set_enabled(bus, True, expected)
    except GLib.Error as err:
        assert Gio.DBusError.get_remote_error(err) == handoff+".Error.StaleEpoch", err
    else:
        raise AssertionError("stale enable request changed observation")

def denied(bus):
    try:
        set_enabled(bus, True)
    except GLib.Error as err:
        assert Gio.DBusError.get_remote_error(err) == dbus+".Error.AccessDenied", err
    else:
        raise AssertionError("non-owner changed helper request")

def gone(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return True
    return False

with tempfile.TemporaryDirectory(prefix="airpods-gnome-control-") as temp:
    logfile = Path(temp) / "workers"
    guard_mode = sys.argv[2] if len(sys.argv)>2 and sys.argv[2].startswith("--guard-") else None
    cli = sys.argv[2:] == ["--cli"] or guard_mode in ("--guard-cli","--guard-busy-cli")
    if guard_mode:
        foreign=connect()
        received=[]
        def see(conn,msg,incoming,_):
            if incoming and msg.get_message_type()==Gio.DBusMessageType.METHOD_CALL:
                received.append(msg.get_member())
            return msg
        foreign.add_filter(see,None)
        if guard_mode=="--guard-busy-cli":
            own(foreign,foreign_name)
        def provider(status,restart):
            s=running_status()
            return s if s and s["provider_guard"]==dict(status=status,cli_restart_required=restart) else None
        def blocked():
            try:set_enabled(ui,True)
            except GLib.Error as err:
                assert Gio.DBusError.get_remote_error(err)==handoff+".Error.ProviderConflict",err
            else:raise AssertionError("helper was allowed during conflict or CLI latch")
    admission = sys.argv[2:] == ["--admission"]
    media = sys.argv[2:] == ["--media"]
    linked = sys.argv[2:] == ["--phone-review-advisory"]
    review = linked or sys.argv[2:] == ["--proposal-review"]
    idle = review or sys.argv[2:] == ["--idle-view"]
    if admission:
        advisory_dir=Path(os.environ["HANDOFF_FIXTURE_RUNTIME"])/"airpods-native-phone-advisory"
        advisory_dir.mkdir(mode=0o700)
        record=advisory_dir/"state.json"
        def write_advisory(ttl):
            stamp=time.clock_gettime_ns(time.CLOCK_BOOTTIME)//1_000_000
            data=dict(schema=1,kind="phone-bluetooth-connected",origin="configured-shortcut-report",
                      issued=stamp,expires=stamp+ttl)
            fd=os.open(record,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
            with os.fdopen(fd,"w") as fp:json.dump(data,fp)
            return data
        def assert_admission(reason, capture):
            s=running_status()
            assert s["policy"]["authorized_intent"] is False
            return s if s["admission"]==dict(reason=reason,local_capture_protection=capture,
               automatic_fedora_reclaim="blocked",manual_session="independent-review-required") else False
    bin_args = [sys.argv[1], "daemon"] + (["--local-observations"] if cli else [])
    if admission: bin_args+=["--phone-advisory"]
    if media: bin_args+=["--local-media-demand"]
    if idle: bin_args+=["--local-idle-view"]
    if review: bin_args+=["--proposal-review"]
    if linked: bin_args+=["--phone-advisory","--phone-review-advisory"]
    d = subprocess.Popen(bin_args, env=dict(os.environ, DBUS_SYSTEM_BUS_ADDRESS=address,
                         HANDOFF_TEST_CHILD_LOG=str(logfile),HANDOFF_TEST_ADMISSION=str(int(admission)),HANDOFF_TEST_MEDIA=str(int(media)),HANDOFF_TEST_PROVIDER=str(int(bool(guard_mode))),HANDOFF_TEST_IDLE_VIEW=str(int(idle))))
    def pids():
        return [int(val) for val in logfile.read_text().splitlines()] if logfile.exists() else []
    try:
        first = wait(established)["lease_epoch"]
        denied(other)
        xml,=call(other,api,path,dbus+".Introspectable","Introspect")
        method=Gio.DBusNodeInfo.new_for_xml(xml).lookup_interface(handoff).lookup_method("SetLocalObservationEnabled")
        assert [arg.signature for arg in method.in_args]==["s","b"]
        assert [arg.signature for arg in method.out_args]==["b"]
        piface=Gio.DBusNodeInfo.new_for_xml(xml).lookup_interface(handoff)
        assert bool(piface.lookup_method("PrepareProposalReview"))==review
        if review:
            assert wait(lambda: mode("cli",True) and running_status()["local_idle_view"]=="quiet-view" and pids())
            def prepare(who=ui,epoch=first):
                return call(who,api,path,handoff,"PrepareProposalReview",V("(s)",(epoch,)))[0]
            def confirm(token,who=ui,epoch=first):
                return call(who,api,path,handoff,"ConfirmProposalReview",V("(ss)",(epoch,token)))[0]
            def cancel(who=ui):
                return call(who,api,path,handoff,"CancelProposalReview")[0]
            if linked:
                from runpy import run_path
                runtime=Path(os.environ["HANDOFF_FIXTURE_RUNTIME"])
                producer=run_path(str(Path(__file__).resolve().parents[2]/"advisory-writer"/"phone-advisory.py"))
                event=producer['EVENT']
                def write(cmd):
                    return producer["receive_v2"](runtime,dict(SSH_CONNECTION="192.0.2.10 40000 192.0.2.20 22",
                        SSH_ORIGINAL_COMMAND=cmd),producer["now"])
                def refused(fn):
                    try:fn()
                    except (producer["Refused"],FileNotFoundError):pass
                    else:raise AssertionError("v2 write incorrectly accepted")
                refused(lambda:write("prepare "+event))
                assert running_status()["phone_review_advisory"] is None
            token=prepare()
            assert len(token)==32 and not prepare() and not prepare(ui,"stale")
            try:confirm(token,other)
            except GLib.Error as err:assert Gio.DBusError.get_remote_error(err)==dbus+".Error.AccessDenied"
            else:raise AssertionError("wrong caller")
            assert not confirm("wrong") and confirm(token) and not confirm(token)
            if linked:
                remote=write("prepare "+event)["token"]
                assert remote!=token
                assert write(event+" "+remote)["status"]=="recorded"
                wanted={"verification":"reported-not-verified","scope":"local-review-only"}
                wait(lambda:running_status()["phone_review_advisory"]==wanted)
                assert running_status()["phone_bluetooth_advisory"] is None
                refused(lambda:write(event+" "+remote))
                f=runtime/"airpods-native-phone-advisory"/"review-v2.receipt"
                original=f.read_bytes()
                f.unlink()
                wait(lambda:running_status()["phone_review_advisory"] is None)
                refused(lambda:write("prepare "+event))
                fd=os.open(f,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
                with os.fdopen(fd,"wb") as stream:stream.write(original)
                for _ in range(10):
                    while ctx.pending():ctx.iteration(False)
                    assert running_status()["phone_review_advisory"] is None
                    time.sleep(.02)
            assert cancel() and not confirm(token)
            if linked:
                refused(lambda:write("prepare "+event))
                assert running_status()["phone_review_advisory"] is None
            token=prepare()
            os.kill(pids()[0],signal.SIGUSR1)
            wait(lambda: running_status()["local_idle_view"]=="visible-busy")
            assert not confirm(token) and not prepare()
            set_connected(False)
            wait(lambda: not running_status()["lease_epoch"])
            set_connected(True)
            fresh=wait(established)["lease_epoch"]
            wait(lambda: running_status()["local_idle_view"]=="quiet-view")
            assert fresh!=first and not prepare()
            token=prepare(ui,fresh)
            assert token
            own(ui,shell,False);own(other,shell)
            assert not confirm(token,other,fresh)
            assert running_status()["policy"]["authorized_intent"] is False
            print("review only: exact current caller/epoch, replay, cancel, activity and owner invalidation")
        elif guard_mode:
            if guard_mode!="--guard-busy-cli":
                assert provider("clear",False)
                if not cli:
                    assert mode("off",False) and not pids()
                    # A session client cannot spoof a bus-daemon NameOwnerChanged.
                    other.emit_signal(None,dbpath,dbus,"NameOwnerChanged",
                                      V("(sss)",(foreign_name,"",other.get_unique_name())))
                    assert set_enabled(ui,True)
                wait(lambda: pids() and mode("cli" if cli else "gnome-session",True))
                initial=pids()[0]
                own(foreign,foreign_name)
                wait(lambda: provider("foreign-provider-present",cli) and gone(initial))
            else:
                assert provider("foreign-provider-present",True) and not pids()
            assert running_status()["local_playback"]=="unknown"
            blocked()
            assert call(foreign,dbus,dbpath,dbus,"GetNameOwner",V("(s)",(foreign_name,)))==(foreign.get_unique_name(),)
            count=len(pids())
            own(foreign,foreign_name,False)
            wait(lambda: provider("clear",cli) and established() and established()["lease_epoch"]!=first)
            assert mode("cli" if cli else "off",False) and len(pids())==count
            if cli:
                blocked()
                set_connected(False)
                wait(lambda: not running_status()["lease_epoch"])
                set_connected(True)
                wait(established)
                assert mode("cli",False) and len(pids())==count
            else:
                stale(ui,first)
                assert mode("off",False) and len(pids())==count
                assert set_enabled(ui,True)
                wait(lambda: len(pids())==count+1 and mode("gnome-session",True))
            assert received==[],received
        elif idle:
            assert wait(lambda: mode("cli",True) and running_status()["local_idle_view"]=="quiet-view" and pids())
            assert running_status()["admission"]["automatic_fedora_reclaim"]=="blocked"
            os.kill(pids()[0],signal.SIGUSR1)
            wait(lambda: running_status()["local_idle_view"]=="visible-busy")
            os.kill(pids()[0],signal.SIGUSR2)
            wait(lambda: running_status()["local_idle_view"]=="unknown")
            set_connected(False)
            wait(lambda: not running_status()["lease_epoch"] and running_status()["local_idle_view"]=="unknown" and gone(pids()[0]))
        elif media:
            present=wait(lambda: mode("cli",True) and running_status()["local_media_demand"]=="observed" and pids())
            assert present
            assert running_status()["admission"]["automatic_fedora_reclaim"]=="blocked"
            os.kill(pids()[0],signal.SIGUSR1)
            wait(lambda: mode("cli",False) and running_status()["local_media_demand"]=="unknown" and gone(pids()[0]))
            set_connected(False)
            wait(lambda: not running_status()["lease_epoch"])
            set_connected(True)
            wait(lambda: len(pids())==2 and mode("cli",True) and running_status()["local_media_demand"]=="observed")
            set_connected(False)
            wait(lambda: not running_status()["lease_epoch"] and running_status()["local_media_demand"]=="unknown" and gone(pids()[1]))
        elif admission:
            assert mode("off",False) and not pids()
            assert assert_admission("local-evidence-unknown","unknown")
            assert set_enabled(ui,True)
            s=wait(lambda: assert_admission("remote-state-unknown","not-observed"))
            assert s["local_playback"]=="airpods"
            report=write_advisory(650)
            s=wait(lambda: assert_admission("fresh-unverified-phone-advisory","not-observed"))
            assert s["phone_bluetooth_advisory"]["verification"]=="reported-not-verified"
            s=wait(lambda: assert_admission("remote-state-unknown","not-observed"))
            assert s["phone_bluetooth_advisory"] is None and json.loads(record.read_text())==report
            pid=pids()[0]
            os.kill(pid,signal.SIGUSR1)
            s=wait(lambda: assert_admission("local-capture-active","active"))
            assert s["local_playback"]=="none" and s["local_communication"]=="unknown"
            os.kill(pid,signal.SIGUSR1)
            wait(lambda: assert_admission("contradictory-local-evidence","contradictory"))
            os.kill(pid,signal.SIGUSR1)
            wait(lambda: assert_admission("remote-state-unknown","not-observed"))
            set_connected(False)
            wait(lambda: assert_admission("no-exact-pair","unknown") and gone(pid))
        elif cli:
            wait(lambda: mode("cli", True) and pids())
            assert set_enabled(ui, False) is True
            own(ui, shell, False)
            denied(ui)
            assert mode("cli", True)["local_media_demand"]=="unknown"
        else:
            assert mode("off", False) and not pids()
            assert set_enabled(ui, False) is False
            assert set_enabled(ui, True) is True
            wait(lambda: mode("gnome-session", True) and pids())
            assert set_enabled(ui, True) is True and len(pids()) == 1
            assert set_enabled(ui, False) is False
            assert mode("off", False)["local_playback"] == "unknown"
            wait(lambda: gone(pids()[0]))
            assert set_enabled(ui, True) is True
            wait(lambda: len(pids()) == 2)
            own(ui, shell, False)
            wait(lambda: mode("off", False) and gone(pids()[1]))
            denied(ui)
            own(other, shell)
            # Stale sender cannot re-enable; new owner needs explicit action.
            denied(ui)
            assert mode("off", False) and len(pids()) == 2
            assert set_enabled(other, True)
            wait(lambda: len(pids()) == 3)
            set_connected(False)
            wait(lambda: mode("off", False) and gone(pids()[2]) and not running_status()["lease_epoch"])
            stale(other, first)
            set_connected(True)
            wait(lambda: established() and established()["lease_epoch"] != first)
            assert mode("off", False) and len(pids()) == 3
            stale(other, first)
            assert mode("off", False) and len(pids()) == 3
            assert set_enabled(other, True)
            wait(lambda: len(pids()) == 4)
    finally:
        if d.poll() is None:
            d.terminate()
        d.wait(timeout=3)
        for pid in pids():
            assert gone(pid), pid
if guard_mode: print("private provider guard passed: "+guard_mode)
elif idle: print("private bus exact scope: actual Python classifier quiet-view / unlabelled busy / unknown; no action or proposal")
elif media: print("private bus: exact schema2 observed; invalid enum clears/reaps; only a current pair epoch may publish")
elif admission: print("private bus: playback-only blocks; advisory expires to remote unknown; capture-only protects; contradiction and epoch loss fail closed")
else: print("private bus: " + ("CLI pinned; unauthorized calls ignored; child reaped at shutdown" if cli else
      "default off; explicit owner-only opt in/off; stale sender/ownership and epoch revoke; exact shutdown reap"))
