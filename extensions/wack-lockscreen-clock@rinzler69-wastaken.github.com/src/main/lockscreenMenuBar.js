import { forgetWallpaper } from './brightWall.js';
import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import NM from 'gi://NM';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import { getInputSourceManager } from 'resource:///org/gnome/shell/ui/status/keyboard.js';

const BATTERY = 2;
const CHARGING = [1, 5];

const isLockscreen = () => {
    const mode = Main.sessionMode?.currentMode;
    return mode === 'unlock-dialog' || mode === 'gdm';
};

// The right corner of the lock and login screens as in macOS: the input language, the
// battery (if there is one), the network and, before logging in, the power button.
//
// These are items of their own. The items of the desktop's menu bar are only hidden
// meanwhile, never restyled, so there is nothing to undo after unlocking.
export class LockscreenMenuBarManager {
    constructor(extension) {
        this._extension = extension;
        this._isActive = false;
        this._hidden = new Map();
        this._boxSignals = [];
        this._idleId = 0;
        this._row = null;
        this._menus = [];
        this._cancellable = null;
    }

    setup() {
        if (this._isActive)
            return;
        this._isActive = true;
        this._cancellable = new Gio.Cancellable();
        Main.sessionMode.connectObject('updated', () => this._sync(), this);
        for (const box of this._boxes()) {
            this._boxSignals.push([box, box.connect('child-added', () => this._queueSync())]);
        }
        this._sync();
    }

    _boxes() {
        return [Main.panel?._leftBox, Main.panel?._centerBox, Main.panel?._rightBox].filter(Boolean);
    }

    _queueSync() {
        if (this._idleId)
            return;
        this._idleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._idleId = 0;
            this._sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    _sync() {
        if (!this._isActive)
            return;
        if (!isLockscreen()) {
            this._removeRow();
            this._showDesktopItems();
            return;
        }

        for (const box of this._boxes()) {
            for (const child of box.get_children()) {
                if (child === this._row || this._hidden.has(child))
                    continue;
                // other extensions hide their items on the way to the lock screen as well,
                // so what the desktop looked like was noted down just before
                const wasVisible = globalThis._macPanelLook?.get(child) ?? child.visible;
                const keepHidden = child.connect('notify::visible', () => {
                    if (child.visible && isLockscreen())
                        child.hide();
                });
                const destroyId = child.connect('destroy', () => this._hidden.delete(child));
                this._hidden.set(child, { wasVisible, ids: [keepHidden, destroyId] });
                child.hide();
            }
        }
        if (!this._row)
            this._buildRow();
    }

    _showDesktopItems() {
        for (const [child, { wasVisible, ids }] of this._hidden) {
            ids.forEach(id => child.disconnect(id));
            child.visible = wasVisible;
        }
        this._hidden.clear();
    }

    _buildRow() {
        this._row = new St.BoxLayout({
            name: 'wack-lock-status',
            style_class: 'wack-lock-status',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._menuManager = new PopupMenu.PopupMenuManager(Main.panel);
        this._addLanguage();
        this._addBattery();
        this._addNetwork();
        if (Main.sessionMode.currentMode === 'gdm')
            this._addPower();
        Main.panel._rightBox.add_child(this._row);
    }

    _removeRow() {
        if (!this._row)
            return;
        getInputSourceManager().disconnectObject(this);
        this._battery?.disconnectObject(this);
        this._battery = null;
        this._batteryArea = null;
        this._nm?.disconnectObject(this);
        this._ap?.disconnectObject(this);
        this._ap = null;
        this._nm = null;
        for (const menu of this._menus)
            menu.destroy();
        this._menus = [];
        this._menuManager = null;
        this._row.destroy();
        this._row = null;
        forgetWallpaper();
    }

    _button(child, name) {
        const button = new St.Button({
            style_class: 'wack-lock-status-button',
            child,
            can_focus: true,
            accessible_name: name,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._row.add_child(button);
        return button;
    }

    _menuFor(button, fill) {
        const menu = new PopupMenu.PopupMenu(button, 0.5, St.Side.TOP);
        Main.uiGroup.add_child(menu.actor);
        menu.actor.hide();
        this._menuManager.addMenu(menu);
        this._menus.push(menu);
        button.connect('clicked', () => {
            if (!menu.isOpen) {
                menu.removeAll();
                fill(menu);
            }
            menu.toggle();
        });
    }

    _addLanguage() {
        const box = new St.BoxLayout({ style_class: 'wack-lock-language' });
        const label = new St.Label({ y_align: Clutter.ActorAlign.CENTER });
        const keys = new St.DrawingArea({ width: 19, height: 13, y_align: Clutter.ActorAlign.CENTER });
        keys.connect('repaint', () => this._drawKeyboard(keys));
        box.add_child(label);
        box.add_child(keys);
        const button = this._button(box, 'Keyboard');

        const sources = getInputSourceManager();
        const short = source => {
            const id = (source?.id ?? '').split('+')[0];
            if (!source || /^(us|gb|en|au|ca|ie|nz|za)$/.test(id) || /^en/.test(source.shortName ?? ''))
                return 'ABC';
            return ({ ua: 'uk' })[id] ?? (source.shortName || id).replace(/[₁₂₃₄]/g, '').slice(0, 3);
        };
        const update = () => (label.text = short(sources.currentSource));
        sources.connectObject('current-source-changed', update, 'sources-changed', update, this);
        update();

        this._menuFor(button, menu => {
            for (const source of Object.values(sources.inputSources)) {
                const item = new PopupMenu.PopupMenuItem(source.displayName);
                item.setOrnament(source === sources.currentSource
                    ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
                item.connect('activate', () => source.activate(true));
                menu.addMenuItem(item);
            }
        });
    }

    _drawKeyboard(area) {
        const ink = inkOf(area);
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        cr.scale(w / 19, h / 13);
        cr.setSourceRGBA(ink, ink, ink, 0.95);
        cr.setLineWidth(1.2);
        roundedRect(cr, 0.9, 0.9, 17.2, 11.2, 2.6);
        cr.stroke();
        for (const [y, from, count] of [[3.1, 3.2, 6], [5.7, 3.2, 6]]) {
            for (let i = 0; i < count; i++)
                cr.rectangle(from + i * 2.25, y, 1.35, 1.35);
        }
        cr.rectangle(5.4, 8.4, 8.2, 1.35);
        cr.fill();
        cr.$dispose();
    }

    _addBattery() {
        const area = new St.DrawingArea({ width: 27, height: 16, y_align: Clutter.ActorAlign.CENTER });
        area.connect('repaint', () => this._drawBattery(area));
        const holder = new St.Bin({
            style_class: 'wack-lock-status-button',
            child: area,
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._row.add_child(holder);
        this._batteryArea = area;
        this._desktop ??= new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });

        Gio.DBusProxy.new_for_bus(Gio.BusType.SYSTEM, Gio.DBusProxyFlags.NONE, null,
            'org.freedesktop.UPower', '/org/freedesktop/UPower/devices/DisplayDevice',
            'org.freedesktop.UPower.Device', this._cancellable, (_o, result) => {
                try {
                    const proxy = Gio.DBusProxy.new_for_bus_finish(result);
                    if (this._batteryArea !== area)
                        return;
                    this._battery = proxy;
                    const update = () => {
                        holder.visible = this._batteryValue('IsPresent') === true &&
                            this._batteryValue('Type') === BATTERY;
                        area.queue_repaint();
                    };
                    proxy.connectObject('g-properties-changed', update, this);
                    update();
                } catch (e) {
                    if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.warn(`[WACK] battery: ${e.message}`);
                }
            });
    }

    _batteryValue(name) {
        return this._battery?.get_cached_property(name)?.unpack() ?? null;
    }

    _drawBattery(area) {
        const ink = inkOf(area);
        const cr = area.get_context();
        const [sw, sh] = area.get_surface_size();
        cr.scale(sw / 27, sh / 16);
        const percent = this._batteryValue('Percentage') ?? 100;
        const charging = CHARGING.includes(this._batteryValue('State'));
        const withNumber = this._desktop.get_boolean('show-battery-percentage');
        const [x, y, w, h] = [1, 2.25, 22, 11.5];

        cr.setSourceRGBA(ink, ink, ink, 0.4);
        roundedRect(cr, x, y, w, h, 3.6);
        cr.fill();
        roundedRect(cr, x + w + 1.2, y + 3.35, 1.6, 4.8, 0.8);
        cr.fill();

        cr.save();
        roundedRect(cr, x, y, w, h, 3.6);
        cr.clip();
        if (charging)
            cr.setSourceRGB(0.16, 0.80, 0.25);
        else if (percent <= 10)
            cr.setSourceRGB(1, 0.23, 0.19);
        else if (percent <= 20)
            cr.setSourceRGB(1, 0.8, 0);
        else
            cr.setSourceRGB(ink, ink, ink);
        cr.rectangle(x, y, w * Math.max(0, Math.min(1, percent / 100)), h);
        cr.fill();
        cr.restore();

        if (withNumber) {
            // the number is cut out of the battery, the wallpaper shows through it
            const layout = PangoCairo.create_layout(cr);
            layout.set_font_description(Pango.FontDescription.from_string('Default, Inter, Sans Bold 9.5px'));
            layout.set_text(String(Math.round(percent)), -1);
            const [, logical] = layout.get_pixel_extents();
            cr.moveTo(x + (w - logical.width) / 2 - logical.x, y + (h - logical.height) / 2);
            cr.setOperator(Cairo.Operator.DEST_OUT);
            cr.setSourceRGBA(0, 0, 0, 0.85);
            PangoCairo.show_layout(cr, layout);
        } else if (charging) {
            const [cx, cy] = [x + w / 2, y + h / 2];
            cr.moveTo(cx + 0.2, cy - 4.6);
            for (const [dx, dy] of [[-2.6, 0.6], [-0.2, 0.6], [-0.2, 4.6], [2.6, -0.6], [0.2, -0.6]])
                cr.lineTo(cx + dx, cy + dy);
            cr.closePath();
            cr.setOperator(Cairo.Operator.DEST_OUT);
            cr.setSourceRGBA(0, 0, 0, 0.85);
            cr.fill();
        }
        cr.$dispose();
    }

    _addNetwork() {
        const icon = new St.Icon({ icon_name: 'network-wireless-symbolic', icon_size: 17 });
        const button = this._button(icon, 'Network');
        if (globalThis._macOpenNetworkMenu) {
            // the very menu that Wi-Fi opens in the Control Center
            button.connect('clicked', () => globalThis._macOpenNetworkMenu(button, this._nm));
        } else {
            // the login screen has no Control Center
            this._menuFor(button, menu => this._fillNetworkMenu(menu));
        }

        NM.Client.new_async(this._cancellable, (_o, result) => {
            try {
                const client = NM.Client.new_finish(result);
                if (!this._row || icon.get_parent() !== button)
                    return;
                this._nm = client;
                const update = () => this._updateNetwork(icon);
                client.connectObject('notify::primary-connection', update,
                    'notify::wireless-enabled', update, 'notify::state', update, this);
                update();
            } catch (e) {
                if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    console.warn(`[WACK] network: ${e.message}`);
            }
        });
    }

    _updateNetwork(icon) {
        const wifi = this._nm.get_devices().find(d => d.get_device_type() === NM.DeviceType.WIFI);
        const ap = wifi?.get_active_access_point() ?? null;
        if (ap !== this._ap) {
            this._ap?.disconnectObject(this);
            this._ap = ap;
            ap?.connectObject('notify::strength', () => this._updateNetwork(icon), this);
        }
        const wired = this._nm.get_primary_connection()?.get_connection_type() === '802-3-ethernet';
        if (ap) {
            const strength = ap.get_strength();
            const level = strength > 75 ? 'excellent' : strength > 50 ? 'good' : strength > 25 ? 'ok' : 'weak';
            icon.icon_name = `network-wireless-signal-${level}-symbolic`;
        } else if (wired) {
            icon.icon_name = 'network-wired-symbolic';
        } else {
            icon.icon_name = this._nm.wireless_enabled
                ? 'network-wireless-offline-symbolic' : 'network-wireless-disabled-symbolic';
        }
    }

    _fillNetworkMenu(menu) {
        const client = this._nm;
        const wifi = client?.get_devices().find(d => d.get_device_type() === NM.DeviceType.WIFI);
        for (const active of client?.get_active_connections() ?? []) {
            if (active.get_connection_type() !== '802-3-ethernet')
                continue;
            const item = new PopupMenu.PopupMenuItem(active.get_id());
            item.setOrnament(PopupMenu.Ornament.CHECK);
            menu.addMenuItem(item);
        }
        if (!wifi)
            return;

        const toggle = new PopupMenu.PopupSwitchMenuItem('Wi-Fi', client.wireless_enabled);
        toggle.connect('toggled', (_item, on) => (client.wireless_enabled = on));
        menu.addMenuItem(toggle);
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // only networks it already knows: nobody is logged in who could enter a password
        const known = client.get_connections();
        const shown = new Set();
        const points = wifi.get_access_points().sort((a, b) => b.get_strength() - a.get_strength());
        for (const ap of points) {
            const ssid = ap.get_ssid() ? NM.utils_ssid_to_utf8(ap.get_ssid().get_data()) : null;
            const [connection] = ap.filter_connections(known);
            if (!ssid || !connection || shown.has(ssid))
                continue;
            shown.add(ssid);
            const item = new PopupMenu.PopupMenuItem(ssid);
            item.setOrnament(wifi.get_active_access_point() === ap
                ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
            item.connect('activate', () =>
                client.activate_connection_async(connection, wifi, ap.get_path(), null, null));
            menu.addMenuItem(item);
        }
    }

    _addPower() {
        const button = this._button(new St.Icon({ icon_name: 'system-shutdown-symbolic', icon_size: 16 }), 'Power');
        this._menuFor(button, menu => {
            const actions = SystemActions.getDefault();
            actions.forceUpdate();
            for (const [id, available, run] of [
                ['suspend', actions.can_suspend, () => actions.activateSuspend()],
                ['restart', actions.can_restart, () => actions.activateRestart()],
                ['power-off', actions.can_power_off, () => actions.activatePowerOff()],
            ]) {
                if (available)
                    menu.addAction(actions.getName(id), run);
            }
        });
    }

    teardown() {
        if (!this._isActive)
            return;
        this._isActive = false;
        this._cancellable.cancel();
        Main.sessionMode.disconnectObject(this);
        for (const [box, id] of this._boxSignals)
            box.disconnect(id);
        this._boxSignals = [];
        if (this._idleId)
            GLib.source_remove(this._idleId);
        this._idleId = 0;
        this._removeRow();
        this._showDesktopItems();
    }
}

/** White, or black on a bright wallpaper. */
function inkOf(area) {
    return area.get_theme_node().get_foreground_color().red / 255;
}

function roundedRect(cr, x, y, w, h, r) {
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, Math.PI * 1.5);
    cr.closePath();
}
