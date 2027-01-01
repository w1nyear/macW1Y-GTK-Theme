#!/usr/bin/python3
"""Explicit, read-only discovery and single-target local MPRIS actions."""
from dataclasses import asdict, dataclass
import argparse
import json
import re

PREFIX = 'org.mpris.MediaPlayer2.'
DBUS = 'org.freedesktop.DBus'
OBJ = '/org/mpris/MediaPlayer2'
IFACE = 'org.mpris.MediaPlayer2.Player'
VALID_OWNER = re.compile(r'^:[0-9]+\.[0-9]+$')


@dataclass(frozen=True)
class Target:
    name: str
    owner: str
    state: str
    can_pause: bool
    can_play: bool


class Guard(Exception):
    pass


class GioSession:
    def __init__(self):
        from gi.repository import Gio, GLib
        self.Gio, self.GLib = Gio, GLib
        self.bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)

    def call(self, dest, obj, iface, method, signature=None, args=()):
        # No implicit player autostart, and no unbounded synchronous wait.
        body = self.GLib.Variant(signature, args) if signature else None
        return self.bus.call_sync(dest, obj, iface, method, body, None,
                                  self.Gio.DBusCallFlags.NO_AUTO_START, 1500, None).unpack()

    def names(self):
        return self.call(DBUS, '/org/freedesktop/DBus', DBUS, 'ListNames')[0]

    def owner(self, name):
        return self.call(DBUS, '/org/freedesktop/DBus', DBUS, 'GetNameOwner', '(s)', (name,))[0]

    def prop(self, owner, key):
        return self.call(owner, OBJ, DBUS+'.Properties', 'Get', '(ss)', (IFACE, key))[0]

    def action(self, owner, method):
        return self.call(owner, OBJ, IFACE, method)


def inspect(bus, name):
    if not name.startswith(PREFIX):
        raise Guard('invalid player')
    owner = bus.owner(name)
    if not VALID_OWNER.fullmatch(owner):
        raise Guard('invalid player owner')
    if bus.prop(owner, 'CanControl') is not True:
        raise Guard('player cannot be controlled')
    state = bus.prop(owner, 'PlaybackStatus')
    if state not in ('Playing', 'Paused'):
        raise Guard('player is neither playing nor paused')
    pause = bus.prop(owner, 'CanPause') is True
    play = bus.prop(owner, 'CanPlay') is True
    if bus.owner(name) != owner:
        raise Guard('player changed')
    return Target(name, owner, state, pause, play)


def list_targets(bus, transient_errors=()):
    rows = []
    for name in sorted(n for n in bus.names() if n.startswith(PREFIX)):
        try:
            rows.append(inspect(bus, name))
        except (Guard, *transient_errors):
            continue
    return rows


def apply(bus, action, name, owner):
    if action not in ('pause', 'play'):
        raise Guard('invalid action')
    target = inspect(bus, name)
    if owner != target.owner:
        raise Guard('player changed; refresh and select again')
    if action == 'pause':
        if not (target.state == 'Playing' and target.can_pause):
            raise Guard('selected player cannot pause now')
        method = 'Pause'
    else:
        if not (target.state == 'Paused' and target.can_play):
            raise Guard('selected player cannot play now')
        method = 'Play'
    # Target the unique D-Bus connection, never the rebindable service name.
    bus.action(target.owner, method)


def main(argv=None):
    p = argparse.ArgumentParser()
    cmds = p.add_subparsers(dest='command', required=True)
    cmds.add_parser('list')
    for action in ('play', 'pause'):
        command = cmds.add_parser(action)
        command.add_argument('--player', required=True)
        command.add_argument('--owner', required=True)
    a = p.parse_args(argv)
    from gi.repository import GLib
    try:
        bus = GioSession()
        if a.command == 'list':
            print(json.dumps({'available': True, 'players': [asdict(t) for t in list_targets(bus, (GLib.Error,))]}))
        else:
            apply(bus, a.command, a.player, a.owner)
            print(json.dumps({'sent': True}))
    except Guard as e:
        print(json.dumps({'sent': False, 'reason': str(e)}))
        return 3
    except GLib.Error:
        print(json.dumps({'available':False,'reason':'D-Bus or player unavailable'}))
        return 4
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
