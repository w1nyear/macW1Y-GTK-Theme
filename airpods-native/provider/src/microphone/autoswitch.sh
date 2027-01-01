#!/bin/sh
# Embedded by the daemon. The control pipe closes even if the daemon crashes.
set -eu
export LC_ALL=C
key=bluetooth.autoswitch-to-headset-profile
control() { timeout -k 1 2 wpctl settings "$key" "$@" </dev/null; }

# Retry transient connection errors as well as a missing key reported with exit 0.
setting() {
    for attempt in 1 2 3; do
        value=$(control) || continue
        if [ "$value" != "Setting '$key' not found" ]; then
            printf '%s\n' "$value"
            return
        fi
    done
    return 1
}

change() {
    for attempt in 1 2 3; do
        # A user may have changed either the runtime or the saved value.
        if [ "$attempt" != 1 ] && [ "$(setting)" != "$2" ]; then return 0; fi
        if [ "$1" = false ]; then trap restore EXIT; fi
        result=$(control "$1") || return 1
        [ "$result" = "Failed to set setting '$key' to: $1" ] || return 0
        # A refused write left no override to undo. A timeout is ambiguous.
        trap - EXIT
    done
    return 1
}

# Serialize cleanup against a new request. Keep the helper alive through
# systemd's group SIGTERM until the daemon closes its end of the pipe.
trap '' HUP INT TERM PIPE
exec 9>>"${XDG_RUNTIME_DIR:?}/plasmapods-autoswitch.lock"
flock -w 4 9
# Leave an existing opt-out alone without polling for a loopback WirePlumber omits.
current=$(setting)
case "$current" in
    "Value: false"|"Value: false (Saved: "*")")
        printf 'ready\n'
        exit 0
        ;;
    "Value: true"|"Value: true (Saved: "*")") ;;
    *) exit 1 ;;
esac
# Releases up to 0.5.21 can crash when the pause removes autoswitch hooks while
# one of their events is queued (fixed upstream in 40f4423). Fail closed.
version=$(timeout -k 1 2 wireplumber --version </dev/null 2>/dev/null) || exit 1
version=$(printf '%s\n' "$version" |
    sed -n 's/^Linked with libwireplumber \([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)$/\1/p')
printf '0.5.22\n%s\n' "$version" | sort -C -V || exit 1
printf 'locked\n'
read -r action && [ "$action" = pause ] || exit 0
initial=$(setting)
case "$initial" in
    "Value: true"|"Value: true (Saved: "*")")
        expected="Value: false${initial#Value: true}"
        restore() {
            if [ "$(setting)" = "$expected" ]; then
                change true "$expected"
            fi
        }
        change false "$initial"
        [ "$(setting)" = "$expected" ]
        ;;
    "Value: false"|"Value: false (Saved: "*")") ;;
    *) exit 1 ;;
esac
printf 'ready\n'
read -r end || :
