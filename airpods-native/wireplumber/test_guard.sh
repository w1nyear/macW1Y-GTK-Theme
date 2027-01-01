#!/usr/bin/bash
# Private PipeWire + WirePlumber with two null sinks. No hardware, no live session.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
if [ "${1:-}" != inner ]; then
  tmp=$(mktemp -d /tmp/airpods-guard.XXXXXXXX)
  trap 'rm -rf "$tmp"' EXIT
  mkdir -p "$tmp"/{run,home,data/wireplumber/scripts,config/wireplumber/wireplumber.conf.d}
  chmod 700 "$tmp/run"
  cp "$here/airpods-guard.lua" "$tmp/data/wireplumber/scripts/"
  cp "$here/90-airpods-guard.conf" "$tmp/config/wireplumber/wireplumber.conf.d/"
  printf 'wireplumber.profiles = { main = { hardware.audio = disabled, hardware.bluetooth = disabled, hardware.video-capture = disabled, support.reserve-device = disabled, support.logind = disabled, support.portal-permissionstore = disabled } }\n' \
    > "$tmp/config/wireplumber/wireplumber.conf.d/99-isolate.conf"
  env -i PATH=/usr/bin HOME="$tmp/home" XDG_RUNTIME_DIR="$tmp/run" XDG_DATA_HOME="$tmp/data" \
    XDG_CONFIG_HOME="$tmp/config" XDG_STATE_HOME="$tmp/home/state" \
    dbus-run-session -- "$here/test_guard.sh" inner
  exit
fi
tmp=$(dirname "$XDG_RUNTIME_DIR")
pipewire >"$tmp/pw.log" 2>&1 & pw=$!
trap 'kill ${wp:-} $pw 2>/dev/null || :' EXIT
sleep 1
WIREPLUMBER_DEBUG=2,s-airpods-guard:4 wireplumber >"$tmp/wp.log" 2>&1 & wp=$!
sleep 2
kill -0 $wp || { cat "$tmp/wp.log"; exit 1; }
AIR=bluez_output.AA_BB_CC_DD_EE_FF.1
for name in $AIR local_speakers easyeffects_sink; do
  pw-cli create-node adapter "{ factory.name=support.null-audio-sink node.name=$name media.class=Audio/Sink object.linger=true audio.position=[FL FR] }" >/dev/null
done
sleep 1
pw-metadata 0 default.configured.audio.sink "{\"name\":\"$AIR\"}" Spa:String:JSON >/dev/null
sleep 1
head -c 768000 /dev/zero > "$tmp/silence.raw"   # 4 s of silence
play() { pw-play --raw --format=s16 --rate=48000 --channels=2 "$@" "$tmp/silence.raw" >/dev/null 2>&1; }
linked() { pw-link -l | grep -A3 '^pw-play:output_FL' | grep -o '|-> [^:]*' | head -1 | cut -c5-; }
fail=0
check() { # label, expected sink or "none", play args...
  local label=$1 want=$2; shift 2
  play "$@" & local p=$!
  sleep 1
  local got; got=$(linked || :); got=${got:-none}
  kill $p 2>/dev/null || :; wait $p 2>/dev/null || :
  if [ "$got" = "$want" ]; then echo "ok   $label -> $got"; else echo "FAIL $label -> $got (want $want)"; fail=1; fi
  sleep 6   # let the sink leave "running"
}
check 'notification, AirPods quiet'        none           --media-role Notification
check 'event, AirPods quiet'               none           -P '{ media.role = event }'
check 'music role, AirPods quiet'          "$AIR"         --media-role Music
check 'no role, AirPods quiet'             "$AIR"         -P '{ node.name = pw-play }'
check 'notification aimed at speakers'     local_speakers --media-role Notification --target local_speakers
check 'notification aimed at AirPods'      none           --media-role Notification --target "$AIR"
# Fedora already playing through AirPods: the alert may mix in.
play -P '{ node.name = music }' --media-role Music & m=$!
sleep 1
check 'notification while Fedora plays'    "$AIR"         --media-role Notification
kill $m 2>/dev/null || :; sleep 6
pw-metadata 0 airpods-native.alone true >/dev/null
check 'notification, no other host'        "$AIR"         --media-role Notification
pw-metadata -d 0 airpods-native.alone >/dev/null
check 'notification, flag removed again'   none           --media-role Notification
check 'notification via EasyEffects to AirPods' none    --media-role Notification --target easyeffects_sink
pw-metadata 0 default.configured.audio.sink '{"name":"local_speakers"}' Spa:String:JSON >/dev/null; sleep 1
check 'EasyEffects while default is speakers'   easyeffects_sink --media-role Notification --target easyeffects_sink
pw-metadata 0 default.configured.audio.sink "{\"name\":\"$AIR\"}" Spa:String:JSON >/dev/null; sleep 1
pw-metadata 0 airpods-native.hold true >/dev/null
check 'music role, unattended'             none           --media-role Music
check 'no role, unattended'                none           -P '{ node.name = pw-play }'
check 'call, unattended'                   "$AIR"         --media-role Communication
check 'music to speakers, unattended'      local_speakers --media-role Music --target local_speakers
pw-metadata -d 0 airpods-native.hold >/dev/null
check 'music role, user back'              "$AIR"         --media-role Music

kill -0 $wp && echo 'ok   wireplumber alive' || fail=1
grep -E 'refusing|[EW] .*(airpods|s-linking|wp-lua)' "$tmp/wp.log" | cut -c1-200 | head -12
exit $fail
