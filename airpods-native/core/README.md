# AirPods Native Core
Read-only observer backed by native GLib/GIO D-Bus. No external Rust crates.
Build: cargo build --release --offline. Usage: airpods-native-core status, watch, or daemon.
Status returns 3 if BlueZ is unavailable. The daemon exports org.airpodsnative.Observer1 at /org/airpodsnative/Observer1, method GetStatus returning JSON string, and signal StatusChanged with the same string. One daemon per user session; the optional unit is not automatically enabled.
Rows contain Bluetooth connected flag, optional aggregate battery, public MediaTransport1 state (unknown when ambiguous), and optional USB vendor:product model ID (not unique across identical dongles). Device matching uses paired BlueZ records and AirPods name/alias; these are not exposed, and multiple rows can be the same hardware. No ownership inferred for a remote operating system; no routing, recording or Bluetooth writes.

If BlueZ already exposes experimental component Battery1 objects, a connected paired
row may have `battery_components`: a map keyed by `left`, `right`, or `case`.
Each value carries nullable `percentage` (0–100) and nullable `charging` (boolean).
Components are joined by the explicit parent Device reference, never by interpreting
object paths. Conflicting readings for an identifier are suppressed and the entire
field is omitted when no usable component exists. The observer does not enable
experimental BlueZ support or estimate charge.

Case only: after an authoritative case component disappears, watch/daemon can
report the most recent bounded case percentage for exactly the same paired
Device1 and Adapter1. It is marked stale, with charging null, expires after
15 monotonic minutes, and is never an alert input. Fresh measurements replace
this state; absent identity, pair removal, ambiguity and BlueZ restart clear it.
The one-shot status command has no history. No persisted cache or device IDs
in output.

`connected_airpods_epoch` is null unless exactly one connected AirPods row
has a valid paired Device1/Adapter1 identity. A non-null value is an opaque
decimal string, for equality comparison only within the same running
Observer1 instance. Invalidate derived UI state on any epoch transition or
loss/replacement of the Observer1 owner. For the CLI use one continuous
watch process; values from independent invocations are not comparable.
No Bluetooth addresses or paths are exposed by this field.

The packaged session D-Bus activation descriptor registers Observer1 without
enabling the systemd user unit. A client may explicitly request activation
once when opened. Subsequent status requests should use the unique owner and
must not auto-start the service. A systemd-aware session bus delegates to
the existing user unit; other session buses may launch the packaged Exec
directly. Closing the UI unsubscribes it; the read-only observer can remain
available until session shutdown or an explicit service stop. A failed
observer is not relaunched in a loop; opening the UI again may make a
fresh activation request. No audio
monitor, Bluetooth writes or additional settings are enabled by activation.

`device_information` is null unless the sole exact connected paired AirPods
row is ServicesResolved and BlueZ already has cached standard Device
Information (0x180A) data. The object contains nullable `model_number`
(Apple A-number format) and `firmware_revision` (bounded release form), and
`source: "bluez-gatt-cache"`. These are cached values, not a live firmware
check or a claim that AirPods expose these characteristics. The observer
does not initiate discovery, reads, notifications, pairing or cache writes.
A disconnect, ambiguity, source loss or service/characteristic disappearance
clears the affected information; no values are retained by this feature.
Only the model and firmware characteristics are decoded, never serial,
System ID or vendor-specific UUIDs.

On a systemd-logind session, the observer listens to the system-bus
`PrepareForSleep` notification. It publishes unavailable during sleep,
discards the connection epoch and previous-case display cache, and
coalesces one fresh BlueZ snapshot after resume even if BlueZ did not signal.
This resets derived UI activity before an exact pair is republished. It
does not request an inhibitor, touch the radio, initiate reconnection,
or poll. On systems without login1 the usual BlueZ event path is unchanged.

If login1 changes owner during a known sleep transition, the observer makes
one event-triggered read of `PreparingForSleep` from the current unique
system-bus owner. A verified false value permits a fresh BlueZ read; true,
absence, invalid/failed responses, or invalidated older replies do not.
There is no polling or service auto-start. Without an accepted resume
signal or valid replacement read, the state stays unavailable until a
later valid edge or observer relaunch. Systems without login1 continue
using the ordinary BlueZ path when no sleep edge has been observed.
