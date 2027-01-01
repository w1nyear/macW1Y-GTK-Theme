#!/bin/sh
set -eu
test "$#" -eq 2
root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
conf=$(mktemp); info=$(mktemp); pid=''
trap 'test -z "$pid" || kill "$pid"; rm -f "$conf" "$info"' EXIT
cat >"$conf" <<'EOT'
<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>nonce-tcp:host=127.0.0.1</listen><auth>DBUS_COOKIE_SHA1</auth>
<policy context="default"><allow send_destination="*"/><allow receive_sender="*"/><allow own="*"/></policy></busconfig>
EOT
dbus-daemon --config-file="$conf" --fork --print-address=1 --print-pid=1 >"$info"
pid=$(sed -n 2p "$info")
DBUS_SESSION_BUS_ADDRESS="$(head -n1 "$info")" /usr/bin/python3 "$root/provider_conversation_private_bus.py" "$1" "$2"
