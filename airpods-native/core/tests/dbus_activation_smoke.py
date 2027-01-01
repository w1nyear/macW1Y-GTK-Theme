"""Exercise Observer activation using the packaged binary on a fresh private bus only."""
import configparser
import json
import os
from pathlib import Path
import signal
import shlex
import subprocess
import sys
import tempfile
import time
from xml.sax.saxutils import escape

from gi.repository import Gio, GLib

NAME = 'org.airpodsnative.Observer1'
PATH = '/org/airpodsnative/Observer1'
DBUS = 'org.freedesktop.DBus'
DESCRIPTOR = Path(__file__).resolve().parents[1] / 'data' / (NAME + '.service')
UNIT = DESCRIPTOR.with_name('airpods-native-observer.service')
V = GLib.Variant
NONE = Gio.DBusCallFlags.NO_AUTO_START

def call(conn, dest, path, iface, method, params=None):
    return conn.call_sync(dest, path, iface, method, params, None, NONE, 2500, None).unpack()

def bus_call(conn, method, params=None):
    return call(conn, DBUS, '/org/freedesktop/DBus', DBUS, method, params)

def expect_remote(error, operation):
    try:
        operation()
    except GLib.Error as exc:
        assert Gio.DBusError.get_remote_error(exc) == DBUS + '.Error.' + error, exc
    else:
        raise AssertionError(f'expected private bus error {error}')

def has_owner(conn):
    return bus_call(conn, 'NameHasOwner', V('(s)', (NAME,))) == (True,)

def lifecycle(directory, binary, phase):
    services = directory / 'services'
    config = directory / 'bus.conf'
    config.write_text(f'''<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>nonce-tcp:host=127.0.0.1</listen>
 <auth>ANONYMOUS</auth><allow_anonymous/><servicedir>{escape(str(services))}</servicedir>
 <policy context="default"><allow send_destination="*"/><allow receive_sender="*"/><allow own="*"/></policy>
</busconfig>''')
    env = dict(os.environ, DBUS_SYSTEM_BUS_ADDRESS=f'unix:path={directory}/no-system-bus')
    env.pop('DBUS_SESSION_BUS_ADDRESS', None)
    daemon = subprocess.Popen(['dbus-daemon','--nofork','--print-address=1',
                               '--config-file='+str(config)], stdout=subprocess.PIPE,
                              text=True, env=env)
    pidfd = None
    try:
        address = daemon.stdout.readline().strip()
        assert address.startswith('nonce-tcp:host=127.0.0.1,'), address
        conn = Gio.DBusConnection.new_for_address_sync(
            address, Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT |
            Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, None, None)
        assert not has_owner(conn)
        # A read made with NO_AUTO_START must not launch even when the descriptor exists.
        expect_remote('NameHasNoOwner', lambda: call(conn, NAME, PATH, NAME, 'GetStatus'))
        assert not has_owner(conn)
        if phase != 'installed':
            expect_remote('ServiceUnknown', lambda: bus_call(conn, 'StartServiceByName', V('(su)', (NAME, 0))))
            assert not has_owner(conn)
            return
        gjs_observer = os.environ.get('AIRPODS_EXTRACTED_GJS_OBSERVER')
        if gjs_observer:
            script = Path(__file__).resolve().parents[2] / 'gnome/tests/activation-live.js'
            gjs_env = dict(env, DBUS_SESSION_BUS_ADDRESS=address, AIRPODS_PRIVATE_ACTIVATION_SMOKE='1')
            subprocess.run(['gjs', '-m', script, gjs_observer], env=gjs_env, check=True, timeout=6)
        else:
            assert bus_call(conn, 'StartServiceByName', V('(su)', (NAME, 0))) == (1,)
        owner, = bus_call(conn, 'GetNameOwner', V('(s)', (NAME,)))
        pid, = map(int, (directory/'activated-pid').read_text().splitlines())
        assert Path(f'/proc/{pid}/exe').resolve(strict=True).samefile(binary)
        pidfd = os.pidfd_open(pid)
        assert bus_call(conn, 'StartServiceByName', V('(su)', (NAME, 0))) == (2,)
        assert bus_call(conn, 'GetNameOwner', V('(s)', (NAME,))) == (owner,)
        assert (directory/'activated-pid').read_text().splitlines() == [str(pid)]
        raw, = call(conn, owner, PATH, NAME, 'GetStatus')
        assert json.loads(raw) == {'available': False, 'paired_airpods': [], 'device_information': None, 'connected_airpods_epoch': None}
        # Removing the descriptor alone must not kill an already running service.
        (services / DESCRIPTOR.name).unlink()
        bus_call(conn, 'ReloadConfig')
        assert bus_call(conn, 'GetNameOwner', V('(s)', (NAME,))) == (owner,)
        signal.pidfd_send_signal(pidfd, signal.SIGTERM)
        deadline = time.monotonic() + 2
        while has_owner(conn) and time.monotonic() < deadline:
            time.sleep(0.02)
        assert not has_owner(conn)
        expect_remote('ServiceUnknown', lambda: bus_call(conn, 'StartServiceByName', V('(su)', (NAME, 0))))
        assert not has_owner(conn)
    finally:
        if pidfd is not None:
            try:
                signal.pidfd_send_signal(pidfd, signal.SIGTERM)
            except ProcessLookupError:
                pass
            finally:
                os.close(pidfd)
        daemon.terminate()
        daemon.wait(timeout=2)

def main(binary):
    binary = Path(binary).resolve(strict=True)
    descriptor = configparser.ConfigParser()
    descriptor.read(DESCRIPTOR)
    unit = configparser.ConfigParser()
    unit.read(UNIT)
    assert descriptor['D-BUS Service']['Name'] == unit['Service']['BusName'] == NAME
    assert descriptor['D-BUS Service']['SystemdService'] == UNIT.name
    assert descriptor['D-BUS Service']['Exec'] == unit['Service']['ExecStart'] == '/usr/bin/airpods-native-core daemon'
    assert unit['Service']['Type'] == 'dbus'
    assert unit['Service']['Restart'] == 'no'
    with tempfile.TemporaryDirectory(prefix='airpods-dbus-activation-') as tmp:
        root = Path(tmp)
        services = root / 'services'
        services.mkdir()
        staged = services / DESCRIPTOR.name
        lifecycle(root, binary, 'before installation')
        # The cloud sandbox cannot open UNIX sockets; the TCP test bus can't
        # prove peer PID. A private test wrapper records its PID then replaces
        # itself with the actual extracted RPM binary; arguments are unchanged.
        launcher = root / 'launch'
        launcher.write_text('#!/bin/sh\nprintf "%s\\n" "$$" >> '
                            + shlex.quote(str(root/'activated-pid'))
                            + '\nexec ' + shlex.quote(str(binary)) + ' "$@"\n')
        launcher.chmod(0o700)
        staged.write_text(DESCRIPTOR.read_text().replace('/usr/bin/airpods-native-core', str(launcher), 1))
        lifecycle(root, binary, 'installed')
        lifecycle(root, binary, 'after removal')
    print('private session bus: absent → explicit activation → removal; no implicit activation; one matching real observer')

if __name__ == '__main__':
    main(sys.argv[1])
