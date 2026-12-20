import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gvc from 'gi://Gvc';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Slider from 'resource:///org/gnome/shell/ui/slider.js';
import {t} from './mac_i18n.js';

// BlueZ exposes connection and optional battery state. Device-specific
// listening modes are only offered when a backend can actually set them.
const unpack = value => {
    if (value instanceof GLib.Variant) return unpack(value.deep_unpack());
    if (Array.isArray(value)) return value.map(unpack);
    if (value && typeof value === 'object')
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, unpack(v)]));
    return value;
};

// Optional LinuxPods session service. BlueZ alone cannot change AirPods ANC.
const PODS = 'io.github.Explor3Universe.LinuxPods';
const PODS_PATH = '/io/github/Explor3Universe/LinuxPods';
const PODS_IFACE = PODS + '.Manager';
const properties = ['Connected', 'BluetoothAddress', 'NoiseControlMode',
    'ConversationalAwareness', 'LeftBatteryAvailable', 'LeftBatteryLevel',
    'RightBatteryAvailable', 'RightBatteryLevel', 'CaseBatteryAvailable',
    'CaseBatteryLevel', 'HeadsetBatteryAvailable', 'HeadsetBatteryLevel'];

const AirPodsButton = GObject.registerClass(
class AirPodsButton extends PanelMenu.Button {
    _init(path) {
        super._init(0.5, 'AirPods');
        this._path = path;
        const icon = new St.Icon({
            gicon: new Gio.FileIcon({file: Gio.File.new_for_path(path + '/icons/airpods-symbolic.svg')}),
            icon_size: 19,
            style_class: 'system-status-icon',
        });
        this.add_child(icon);
        this._devices = [];
        this._pods = null;
        this._podsSerial = 0;
        this._session = Gio.DBus.session;
        this._podsWatch = Gio.bus_watch_name_on_connection(this._session, PODS,
            Gio.BusNameWatcherFlags.NONE, () => this._refreshPods(), () => {
                this._podsSerial++;
                this._pods = null;
                if (this.menu.isOpen) this._populate();
            });
        this._podsSignal = this._session.signal_subscribe(PODS, 'org.freedesktop.DBus.Properties',
            'PropertiesChanged', PODS_PATH, PODS_IFACE, Gio.DBusSignalFlags.NONE,
            () => this._queuePods());
        this._control = new Gvc.MixerControl({name: 'macW1Y AirPods'});
        this._controlSignals = [
            this._control.connect('state-changed', () => {
                if (this._devices.length) this._populate();
            }),
            this._control.connect('default-sink-changed', () => {
                if (this._devices.length) this._populate();
            }),
        ];
        this._control.open();
        this._serial = 0;
        this._bus = Gio.DBus.system;
        this._subscriptions = [];
        this._subscriptions.push(this._bus.signal_subscribe('org.bluez',
            'org.freedesktop.DBus.ObjectManager', null, null, null,
            Gio.DBusSignalFlags.NONE, () => this._queueRefresh()));
        this._subscriptions.push(this._bus.signal_subscribe('org.bluez',
            'org.freedesktop.DBus.Properties', 'PropertiesChanged', null, null,
            Gio.DBusSignalFlags.NONE, (_bus, _sender, _path, _iface, _signal, params) => {
                const [iface, changed, invalidated] = unpack(params);
                if (!['org.bluez.Device1', 'org.bluez.Battery1'].includes(iface)) return;
                const keys = [...Object.keys(changed), ...invalidated];
                if (keys.some(k => ['Connected', 'Name', 'Alias', 'Percentage'].includes(k)))
                    this._queueRefresh();
            }));
        this._watch = Gio.bus_watch_name_on_connection(this._bus, 'org.bluez',
            Gio.BusNameWatcherFlags.NONE, () => this._queueRefresh(), () => {
                this._serial++;
                this._devices = [];
                this._setConnected(false);
            });
        this.menu.connect('open-state-changed', (_menu, open) => {
            if (open) this._populate();
        });
        this._queueRefresh();
    }

    _queuePods() {
        if (this._podsPending) return;
        this._podsPending = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._podsPending = 0;
            this._refreshPods();
            return GLib.SOURCE_REMOVE;
        });
    }

    _refreshPods() {
        if (this._destroyed) return;
        const serial = ++this._podsSerial;
        const values = {};
        let remaining = properties.length;
        for (const key of properties) {
            this._session.call(PODS, PODS_PATH, 'org.freedesktop.DBus.Properties', 'Get',
                new GLib.Variant('(ss)', [PODS_IFACE, key]), null, Gio.DBusCallFlags.NO_AUTO_START,
                2000, null, (bus, result) => {
                    try { values[key] = unpack(bus.call_finish(result))[0]; } catch (_) {}
                    if (--remaining || serial !== this._podsSerial) return;
                    const changed = JSON.stringify(values) !== JSON.stringify(this._pods);
                    this._pods = values.Connected ? values : null;
                    if (changed && this._devices.length) this._populate();
                });
        }
    }

    _setPods(method, value, type) {
        this._session.call(PODS, PODS_PATH, PODS_IFACE, method,
            new GLib.Variant('(' + type + ')', [value]), null, Gio.DBusCallFlags.NO_AUTO_START,
            2000, null, (bus, result) => {
                try { bus.call_finish(result); } catch (error) {
                    console.error('macW1Y AirPods:', error);
                }
                this._refreshPods();
            });
    }

    _queueRefresh() {
        if (this._pending) return;
        this._pending = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._pending = 0;
            const serial = ++this._serial;
            this._bus.call('org.bluez', '/', 'org.freedesktop.DBus.ObjectManager', 'GetManagedObjects',
                null, null, Gio.DBusCallFlags.NO_AUTO_START, 2000, null, (bus, result) => {
                    try {
                        const [objects] = unpack(bus.call_finish(result));
                        if (serial !== this._serial) return;
                        const batteries = new Map();
                        for (const [path, interfaces] of Object.entries(objects)) {
                            const battery = interfaces['org.bluez.Battery1'];
                            if (battery && Number.isInteger(battery.Percentage)) {
                                const parent = battery.Device || path;
                                const list = batteries.get(parent) || [];
                                list.push({name: battery.Identifier || '', percent: battery.Percentage});
                                batteries.set(parent, list);
                            }
                        }
                        const devices = Object.entries(objects).flatMap(([path, interfaces]) => {
                            const dev = interfaces['org.bluez.Device1'];
                            const name = dev?.Alias || dev?.Name || '';
                            return dev?.Connected && /airpods/i.test(name + ' ' + (dev?.Name || ''))
                                ? [{path, name, batteries: batteries.get(path) || []}] : [];
                        });
                        const changed = JSON.stringify(devices) !== JSON.stringify(this._devices);
                        this._devices = devices;
                        this._setConnected(devices.length > 0);
                        if (!devices.length) this.menu.close();
                        else if (changed) this._populate();
                    } catch (_) {}
                });
            return GLib.SOURCE_REMOVE;
        });
    }

    _setConnected(connected) {
        // PanelMenu wraps the button in a St.Bin. Hiding the button during
        // construction can leave the wrapper with a cached zero width.
        if (connected) {
            this.container.set_width(this.get_preferred_width(-1)[1]);
            this.container.show();
        } else {
            this.container.hide();
        }
    }

    _populate() {
        this.menu.removeAll();
        const control = this._control;
        const sink = control?.get_default_sink?.();
        const icon = (name, size) => new St.Icon({
            gicon: new Gio.FileIcon({file: Gio.File.new_for_path(this._path + '/icons/' + name + '.svg')}),
            icon_size: size,
        });
        this.menu.addMenuItem(new PopupMenu.PopupMenuItem(t('sound', 'Sound'), {reactive: false}));
        if (sink) {
            const row = new PopupMenu.PopupBaseMenuItem({activate: false, can_focus: false});
            row.add_child(new St.Icon({icon_name: 'audio-volume-high-symbolic', style_class: 'popup-menu-icon'}));
            const normal = control.get_vol_max_norm() || 65536;
            const volume = new Slider.Slider(Math.min(1, sink.get_volume() / normal));
            volume.x_expand = true;
            volume.connect('notify::value', () => {
                sink.set_volume(Math.round(volume.value * normal));
                sink.push_volume();
            });
            row.add_child(volume);
            this.menu.addMenuItem(row);
        }
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem(t('audio_output', 'Output')));
        for (const stream of control?.get_sinks?.() || []) {
            const item = new PopupMenu.PopupMenuItem(stream.get_description() || stream.get_name());
            if (/airpods/i.test((stream.get_description() || '') + ' ' + (stream.get_name() || '')))
                item.insert_child_at_index(icon('airpods-color', 28), 0);
            if (sink && stream.get_id() === sink.get_id())
                item.setOrnament(PopupMenu.Ornament.CHECK);
            item.connect('activate', () => control.set_default_sink(stream));
            this.menu.addMenuItem(item);
        }
        for (const device of this._devices) {
            const pods = this._pods;
            const matches = pods && device.path.toUpperCase().endsWith('/DEV_' +
                (pods.BluetoothAddress || '').toUpperCase().replaceAll(':', '_'));
            const levels = matches ? ['Left', 'Right', 'Case', 'Headset']
                .filter(part => pods[part + 'BatteryAvailable'])
                .map(part => ({name: part === 'Left' ? 'L' : part === 'Right' ? 'R' : '',
                    percent: pods[part + 'BatteryLevel']})) : [];
            const battery = (levels.length ? levels : device.batteries)
                .map(b => (b.name ? b.name + ' ' : '') + b.percent + '%').join(' · ');
            this.menu.addMenuItem(new PopupMenu.PopupMenuItem(device.name + (battery ? '  ' + battery : ''), {reactive: false}));
        }
        const pods = this._pods;
        const matches = pods && this._devices.some(device =>
            device.path.toUpperCase().endsWith('/DEV_' +
                (pods.BluetoothAddress || '').toUpperCase().replaceAll(':', '_')));
        if (matches) {
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem(t('airpods_listening', 'Listening Mode')));
            for (const [mode, key, fallback, image] of [
                [2, 'airpods_transparency', 'Transparency', 'airpods-transparency'],
                [3, 'airpods_adaptive', 'Adaptive', 'airpods-adaptive'],
                [1, 'airpods_noise_cancellation', 'Noise Cancellation', 'airpods-noise'],
                [0, 'off', 'Off', null],
            ]) {
                const item = new PopupMenu.PopupMenuItem(t(key, fallback));
                if (image) item.insert_child_at_index(icon(image, 18), 0);
                if (pods.NoiseControlMode === mode) item.setOrnament(PopupMenu.Ornament.CHECK);
                item.connect('activate', () => this._setPods('SetNoiseControlMode', mode, 'i'));
                this.menu.addMenuItem(item);
            }
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem(t('airpods_conversation', 'Conversation Awareness')));
            const conversation = new PopupMenu.PopupSwitchMenuItem(
                t('airpods_conversation', 'Conversation Awareness'), !!pods.ConversationalAwareness);
            conversation.connect('toggled', (_item, enabled) =>
                this._setPods('SetConversationalAwareness', enabled, 'b'));
            this.menu.addMenuItem(conversation);
        }
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const bluetooth = new PopupMenu.PopupMenuItem(t('bluetooth_settings', 'Bluetooth Settings…'));
        bluetooth.connect('activate', () => {
            try { Gio.Subprocess.new(['gnome-control-center', 'bluetooth'], Gio.SubprocessFlags.NONE); } catch (_) {}
        });
        this.menu.addMenuItem(bluetooth);
        const settings = new PopupMenu.PopupMenuItem(t('sound_settings', 'Sound Settings…'));
        settings.connect('activate', () => {
            try { Gio.Subprocess.new(['gnome-control-center', 'sound'], Gio.SubprocessFlags.NONE); } catch (_) {}
        });
        this.menu.addMenuItem(settings);
    }

    destroy() {
        this._destroyed = true;
        this._serial++;
        this._podsSerial++;
        if (this._pending) GLib.source_remove(this._pending);
        if (this._podsPending) GLib.source_remove(this._podsPending);
        for (const id of this._subscriptions) this._bus.signal_unsubscribe(id);
        if (this._watch) Gio.bus_unwatch_name(this._watch);
        if (this._podsWatch) Gio.bus_unwatch_name(this._podsWatch);
        this._session.signal_unsubscribe(this._podsSignal);
        for (const id of this._controlSignals) this._control.disconnect(id);
        this._control?.close();
        super.destroy();
    }
});

export function installAirPods(path) {
    const button = new AirPodsButton(path);
    const right = Main.panel._rightBox.get_children();
    const center = Main.panel.statusArea['ydotool-trigger-button'] ??
        Main.panel.statusArea.quickSettings;
    const index = right.indexOf(center?.container);
    Main.panel.addToStatusArea('macw1y-airpods', button, Math.max(0, index), 'right');
    button._setConnected(false);
    return () => button.destroy();
}
