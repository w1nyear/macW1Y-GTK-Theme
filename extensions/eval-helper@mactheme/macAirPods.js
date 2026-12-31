import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gvc from 'gi://Gvc';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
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
const properties = ['Connected', 'BluetoothAddress', 'NoiseControlMode', 'AdaptiveNoiseLevel',
    'ConversationalAwareness', 'LeftBatteryAvailable', 'LeftBatteryLevel',
    'RightBatteryAvailable', 'RightBatteryLevel', 'CaseBatteryAvailable',
    'CaseBatteryLevel', 'HeadsetBatteryAvailable', 'HeadsetBatteryLevel'];

export const MacW1YAirPodsButton = GObject.registerClass(
class MacW1YAirPodsButton extends PanelMenu.Button {
    _init(path) {
        super._init(0.5, 'AirPods');
        this._path = path;
        this._expanded = true;
        this.menu.actor.add_style_class_name('mac-airpods-menu');
        this.menu.box.add_style_class_name('mac-airpods-content');
        const icon = new St.Icon({
            gicon: new Gio.FileIcon({file: Gio.File.new_for_path(path + '/icons/airpods-symbolic.svg')}),
            icon_size: 19,
            style_class: 'system-status-icon',
        });
        this.add_child(icon);
        this._devices = [];
        this._pods = null;
        this._backend = null;
        this._backendState = null;
        this._podsSerial = 0;
        this._session = Gio.DBus.session;
        this._podsWatch = Gio.bus_watch_name_on_connection(this._session, PODS,
            Gio.BusNameWatcherFlags.NONE, () => this._refreshPods(), () => {
                this._podsSerial++;
                this._pods = null;
                this._syncBackend();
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
            'org.freedesktop.DBus.Properties', 'PropertiesChanged', null, 'org.bluez.Battery1',
            Gio.DBusSignalFlags.NONE, () => this._queueRefresh()));
        this._subscriptions.push(this._bus.signal_subscribe('org.bluez',
            'org.freedesktop.DBus.Properties', 'PropertiesChanged', null, 'org.bluez.Device1',
            Gio.DBusSignalFlags.NONE, (_bus, _sender, _path, _iface, _signal, params) => {
                // Every device around reports its signal strength here several times a
                // second, so nothing is unpacked before it is known to matter
                const changed = params.get_child_value(1);
                if (['Connected', 'Name', 'Alias'].some(k => changed.lookup_value(k, null)))
                    this._queueRefresh();
            }));
        this._watch = Gio.bus_watch_name_on_connection(this._bus, 'org.bluez',
            Gio.BusNameWatcherFlags.NONE, () => this._queueRefresh(), () => {
                this._serial++;
                this._devices = [];
                this._stopBackend();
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
                    this._syncBackend();
                    if (changed && this._devices.length) this._populate();
                });
        }
    }

    _syncBackend() {
        const device = this._devices[0];
        // Keep the local transport alive even when LinuxPods is present:
        // LinuxPods handles ANC/conversation state, while spatial HRTF and
        // SensorDataWX are implemented by macW1Y's backend.
        const address = device?.address ||
            device?.path?.split('/dev_').at(-1)?.replaceAll('_', ':');
        if (this._backend && this._backendAddress === address) return;
        this._stopBackend();
        if (!address || this._destroyed) return;
        try {
            const process = Gio.Subprocess.new(
                ['/usr/bin/python3', this._path + '/airpods_backend.py', address],
                Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE |
                Gio.SubprocessFlags.STDERR_SILENCE);
            this._backend = process;
            this._backendAddress = address;
            const input = new Gio.DataInputStream({base_stream: process.get_stdout_pipe()});
            const read = () => input.read_line_async(GLib.PRIORITY_DEFAULT, null, (stream, result) => {
                if (this._backend !== process) return;
                try {
                    const [line] = stream.read_line_finish_utf8(result);
                    if (line === null) throw new Error('AirPods transport closed');
                    const state = JSON.parse(line);
                    this._backendState = {...this._backendState, ...state};
                    for (const key of ['NoiseControlMode', 'ConversationalAwareness']) {
                        if (key in state)
                            delete this._backendState['Requested' + key];
                    }
                    if ('RequestedNoiseControlMode' in state || 'RequestedConversationalAwareness' in state) {
                        if (this._requestTimeout) GLib.source_remove(this._requestTimeout);
                        this._requestTimeout = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 8, () => {
                            this._requestTimeout = 0;
                            if (this._backendState) {
                                delete this._backendState.RequestedNoiseControlMode;
                                delete this._backendState.RequestedConversationalAwareness;
                                if (this.menu.isOpen) this._populate();
                            }
                            return GLib.SOURCE_REMOVE;
                        });
                    }
                    if (this.menu.isOpen) this._populate();
                    read();
                } catch (error) {
                    this._stopBackend();
                    if (this.menu.isOpen) this._populate();
                    if (!this._destroyed && (this._devices[0]?.address || this._devices[0]?.path?.split('/dev_').at(-1)?.replaceAll('_', ':')) === address) {
                        this._backendRetry = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 30, () => {
                            this._backendRetry = 0;
                            this._syncBackend();
                            return GLib.SOURCE_REMOVE;
                        });
                    }
                }
            });
            read();
        } catch (error) {
            console.error('macW1Y AirPods transport:', error);
        }
    }

    _stopBackend() {
        if (this._requestTimeout) GLib.source_remove(this._requestTimeout);
        this._requestTimeout = 0;
        if (this._backendRetry) GLib.source_remove(this._backendRetry);
        this._backendRetry = 0;
        try { this._backend?.send_signal(15); } catch (_) {}
        this._backend = null;
        this._backendAddress = null;
        this._backendState = null;
    }

    _setPods(method, value, type) {
        const localOnly = method === 'SetSpatialMode';
        if ((localOnly || !this._pods) && this._backendState?.Connected) {
            try {
                const bytes = new TextEncoder().encode(JSON.stringify({method, value}) + '\n');
                this._backend.get_stdin_pipe().write_all(bytes, null);
            } catch (error) {
                console.error('macW1Y AirPods:', error);
            }
            return;
        }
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
        // Reading all devices takes several ms: once for a burst of changes
        this._pending = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, 400, () => {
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
                                ? [{path, name, address: dev.Address, batteries: batteries.get(path) || []}] : [];
                        });
                        const changed = JSON.stringify(devices) !== JSON.stringify(this._devices);
                        this._devices = devices;
                        this._syncBackend();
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
        populateAirPodsMenu(this);
    }

    destroy() {
        this._destroyed = true;
        this._stopBackend();
        releaseVolumeBinding(this);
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

function releaseVolumeBinding(button) {
    if (!button._volumeBinding) return;
    const [sink, ids] = button._volumeBinding;
    for (const id of ids) sink.disconnect(id);
    button._volumeBinding = null;
}

export function populateAirPodsMenu(button) {
    const menu = button.menu;
    releaseVolumeBinding(button);
    menu.removeAll();
    const control = button._control;
    const sink = control?.get_default_sink?.();
    const pods = button._pods || button._backendState;
    const spatialMode = button._backendState?.SpatialMode || 0;
    const spatialAvailable = !!button._backendState?.SpatialAvailable;
    const devices = button._devices;
    const matches = pods && devices.some(device => device.path.toUpperCase().endsWith(
        '/DEV_' + (pods.BluetoothAddress || '').toUpperCase().replaceAll(':', '_')));
    const icon = (name, size = 18) => new St.Icon({
        gicon: new Gio.FileIcon({file: Gio.File.new_for_path(button._path + '/icons/' + name + '.svg')}),
        icon_size: size,
        y_align: Clutter.ActorAlign.CENTER,
    });
    const label = (text, style = 'mac-airpods-label', expand = false) => new St.Label({
        text, style_class: style, x_expand: expand, y_align: Clutter.ActorAlign.CENTER,
    });
    const row = (style, reactive = false) => {
        const item = new PopupMenu.PopupBaseMenuItem({
            reactive, activate: reactive, can_focus: false, style_class: style,
        });
        item._ornamentIcon.hide();
        menu.addMenuItem(item);
        return item;
    };
    const rule = () => row('mac-airpods-rule');
    const heading = (text, unavailable = false) => {
        const item = row('mac-airpods-heading');
        item.add_child(label(text, 'mac-airpods-caption', true));
        if (unavailable) item.add_child(label(t('about_unavailable', 'Unavailable'), 'mac-airpods-caption'));
        return item;
    };
    const option = (text, image, selected, action) => {
        const item = row('mac-airpods-option', !!action);
        if (!action) item.add_style_pseudo_class('insensitive');
        item.add_child(selected ? icon('airpods-check', 16) : new St.Widget({width: 16}));
        item.add_child(image ? icon(image, 20) : new St.Widget({width: 20}));
        item.add_child(label(text, 'mac-airpods-label', true));
        if (action) item.activate = () => action();
        return item;
    };
    const header = row('mac-airpods-heading');
    header.add_child(label(t('sound', 'Sound'), 'mac-airpods-title', true));
    if (sink?.get_channel_map?.()?.get_num_channels?.() === 2) {
        header.add_child(label(t('airpods_stereo', 'Stereo'), 'mac-airpods-caption'));
        header.add_child(icon('airpods-music', 17));
    }
    if (sink) {
        const normal = control.get_vol_max_norm() || 65536;
        const item = row('mac-airpods-slider-row');
        item.add_child(icon('airpods-volume', 17));
        const readVolume = () => sink.get_is_muted?.() ? 0 : Math.min(1, sink.get_volume() / normal);
        const slider = new Slider.Slider(readVolume());
        slider.add_style_class_name('mac-airpods-slider');
        slider.accessible_name = t('sound', 'Sound');
        slider.x_expand = true;
        let syncing = false;
        slider.connect('notify::value', () => {
            if (syncing) return;
            const value = slider.value;
            if (value > 0 && sink.get_is_muted?.()) sink.change_is_muted(false);
            sink.set_volume(Math.round(value * normal));
            sink.push_volume();
        });
        if (sink.connect) {
            const sync = () => {
                syncing = true;
                slider.value = readVolume();
                syncing = false;
            };
            const volumeId = sink.connect('notify::volume', sync);
            const muteId = sink.connect('notify::is-muted', sync);
            button._volumeBinding = [sink, [volumeId, muteId]];
        }
        item.add_child(slider);
        item.add_child(icon('airpods-volume-high', 19));
        if (matches && pods.NoiseControlMode === 3 && Number.isFinite(pods.AdaptiveNoiseLevel)) {
            const adaptive = row('mac-airpods-slider-row');
            adaptive.add_child(icon('airpods-adaptive', 17));
            const level = new Slider.Slider(Math.max(0, Math.min(1, pods.AdaptiveNoiseLevel / 100)));
            level.add_style_class_name('mac-airpods-slider');
            level.x_expand = true;
            level.accessible_name = t('airpods_adaptive_level', 'Adaptive noise level');
            level.connect('drag-end', () => button._setPods('SetAdaptiveNoiseLevel', Math.round(level.value * 100), 'i'));
            adaptive.add_child(level);
        }
    }
    rule();
    heading(t('airpods_output', 'Output'));
    let shownPods = false;
    for (const stream of control?.get_sinks?.() || []) {
        const name = stream.get_description() || stream.get_name();
        if (/macW1Y Spatial/i.test(name + ' ' + (stream.get_name() || ''))) continue;
        const isPods = /airpods/i.test(name + ' ' + (stream.get_name() || ''));
        const selectedOutput = stream.get_id() === sink?.get_id() || (isPods && spatialMode > 0);
        if (!isPods && /HDMI|DisplayPort/i.test(name) && stream.get_id() !== sink?.get_id()) continue;
        const item = row('mac-airpods-device', true);
        const outputIcon = new St.Bin({
            style_class: selectedOutput ? 'mac-airpods-output-current' : null,
            width: 27,
            height: 27,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        outputIcon.set_child(icon(isPods ? 'airpods-color' : 'airpods-computer', 21));
        item.add_child(outputIcon);
        const text = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        const nameLabel = label(name);
        nameLabel.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        text.add_child(nameLabel);
        if (isPods) {
            shownPods = true;
            const levels = matches ? ['Left', 'Right', 'Case', 'Headset']
                .filter(part => pods[part + 'BatteryAvailable'])
                .map(part => pods[part + 'BatteryLevel'] + '%') : [];
            const battery = levels.length ? levels.join('  ·  ') :
                devices.flatMap(device => device.batteries.map(b => b.percent + '%')).join('  ·  ');
            if (battery) text.add_child(label(battery, 'mac-airpods-caption'));
        }
        item.add_child(text);
        if (isPods)
            item.add_child(icon(button._expanded ? 'airpods-chevron-down' : 'airpods-chevron-right', 16));
        // PopupBaseMenuItem normally emits activate and closes the menu.
        // Route every output without emitting that signal.
        item.activate = () => {
            if (!selectedOutput) {
                button._expanded = true;
                if (spatialMode) button._setPods('SetSpatialMode', 0, 'i');
                control.set_default_sink(stream);
            } else if (isPods) {
                button._expanded = !button._expanded;
            }
            button._populate();
        };
    }
    if (!shownPods) {
        for (const device of devices) {
            const item = row('mac-airpods-device');
            item.add_child(icon('airpods-color', 27));
            item.add_child(label(device.name));
        }
    }
    if (button._expanded) {
        rule();
        heading(t('airpods_listening', 'Listening Mode'), !matches);
        for (const [mode, key, fallback, image] of [
            [2, 'airpods_transparency', 'Transparency', 'airpods-transparency'],
            [3, 'airpods_adaptive', 'Adaptive', 'airpods-adaptive'],
            [1, 'airpods_noise_cancellation', 'Noise Cancellation', 'airpods-noise'],
        ]) {
            option(t(key, fallback), image, !!matches && (pods.RequestedNoiseControlMode ?? pods.NoiseControlMode) === mode,
                matches ? () => button._setPods('SetNoiseControlMode', mode, 'i') : null);
        }
        if (matches && pods.NoiseControlMode === 0)
            option(t('off', 'Off'), null, true, () => button._setPods('SetNoiseControlMode', 0, 'i'));
        rule();
        heading(t('airpods_spatial', 'Spatialise Stereo'),
            !spatialAvailable);
        for (const [mode, key, fallback, image] of [
            [0, 'off', 'Off', 'airpods-spatial'],
            [1, 'airpods_fixed', 'Fixed', 'airpods-spatial'],
            [2, 'airpods_head_tracked', 'Head Tracked', 'airpods-head'],
        ])
            option(t(key, fallback), image, spatialAvailable && spatialMode === mode,
                spatialAvailable && !(mode === 2 && button._backendState?.HeadTrackingAvailable === false)
                    ? () => button._setPods('SetSpatialMode', mode, 'i') : null);
        rule();
        heading(t('airpods_conversation', 'Conversation Awareness'), !matches);
        for (const enabled of [false, true])
            option(t(enabled ? 'on' : 'off', enabled ? 'On' : 'Off'), 'airpods-conversation',
                !!matches && (pods.RequestedConversationalAwareness ?? pods.ConversationalAwareness) === enabled,
                matches ? () => button._setPods('SetConversationalAwareness', enabled, 'b') : null);
    }
    rule();
    for (const [title, page] of [
        [t('airpods_settings', 'AirPods Settings…'), 'bluetooth'],
        [t('sound_settings', 'Sound Settings…'), 'sound'],
    ]) {
        const item = row('mac-airpods-footer', true);
        item.add_child(label(title, 'mac-airpods-label', true));
        item.connect('activate', () => {
            try { Gio.Subprocess.new(['gnome-control-center', page], Gio.SubprocessFlags.NONE); } catch (_) {}
        });
    }
}

export function installAirPods(path) {
    const button = new MacW1YAirPodsButton(path);
    const right = Main.panel._rightBox.get_children();
    const center = Main.panel.statusArea['ydotool-trigger-button'] ??
        Main.panel.statusArea.quickSettings;
    const index = right.indexOf(center?.container);
    Main.panel.addToStatusArea('macw1y-airpods', button, Math.max(0, index), 'right');
    button._setConnected(false);
    return () => button.destroy();
}
