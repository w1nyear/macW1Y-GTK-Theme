import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import NM from 'gi://NM';
import UPowerGlib from 'gi://UPowerGlib';
import GnomeBluetooth from 'gi://GnomeBluetooth?version=3.0';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';
import Cairo from 'cairo';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import { Slider } from 'resource:///org/gnome/shell/ui/slider.js';
import { getMixerControl } from 'resource:///org/gnome/shell/ui/status/volume.js';
import * as Util from 'resource:///org/gnome/shell/misc/util.js';
import { buildNotificationCard, MacNotificationGroup } from './notifications_v4.js';
import { MacInputSwitcher } from './mac_input_switcher_v11.js';
import { MacFeatheredBackdropBlur } from './mac_feathered_backdrop_blur.js';
import { t, tf } from './mac_i18n.js';

// GNOME 51 keeps input controllers in these fields; older shells keep booleans.
function setMenuMuted(boxPointer, key, muted) {
    const current = boxPointer[key];
    if (current && typeof current === 'object')
        current.enabled = muted;
    else
        boxPointer[key] = muted;
}
import {
    populateUniversalWifiContent,
    populateUniversalBluetoothContent,
} from './mac_menus_shared_v5.js';

function resolveCCIcon() {
    const home = GLib.get_home_dir();
    const candidates = [
        `${home}/.themes/macW1Y-Dark/icons/control-center.png`,
        `${home}/.themes/macW1Y-Dark-solid/icons/control-center.png`,
        `${home}/.themes/macW1Y-Dark/icons/control-center.png`,
        `${home}/.local/share/icons/hicolor/scalable/apps/control-center.png`,
        `/usr/share/themes/macW1Y-Dark/icons/control-center.png`,
        `${home}/macW1Y/icons/control-center.png`,
        `${home}/MACTHEMEFILES/icons/control-center.png`,
    ];
    for (const p of candidates) {
        if (GLib.file_test(p, GLib.FileTest.EXISTS)) return p;
    }
    return `${home}/.themes/macW1Y-Dark/icons/control-center.png`;
}

const CC_PNG_PATH = resolveCCIcon();
const _UID = Math.floor(Math.random() * 100000000);

const ACCENT_COLOR_MAP = {
    'blue': '#3579f7',
    'teal': '#30b0c7',
    'green': '#78b956',
    'yellow': '#f6c844',
    'orange': '#e9893a',
    'red': '#ec5f5d',
    'pink': '#e45c9c',
    'purple': '#9a54a3',
    'slate': '#8c8b8c',
    'brown': '#a27447',
};

function getSystemAccentColor() {
    try {
        const Gio = imports.gi.Gio;
        const settings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
        const name = settings.get_string('accent-color');
        return ACCENT_COLOR_MAP[name] || ACCENT_COLOR_MAP['blue'];
    } catch (_e) {
        return ACCENT_COLOR_MAP['blue'];
    }
}

function createMacToggleSwitch(initialState, onToggle) {
    let state = Boolean(initialState);
    const accent = getSystemAccentColor();

    const switchBtn = new St.Button({
        style_class: 'mac-cc-switch-btn',
        style: 'width: 44px !important; height: 22px !important; padding: 0 !important; margin: 0 !important; background: transparent !important; background-color: transparent !important; border: none !important; box-shadow: none !important;',
        reactive: true,
        can_focus: true,
        x_align: Clutter.ActorAlign.END,
        y_align: Clutter.ActorAlign.CENTER,
    });

    const track = new St.Widget({
        style_class: 'mac-cc-switch-track',
        style: `width: 44px !important; height: 22px !important; border-radius: 11px !important; background-color: ${state ? accent : 'rgba(255, 255, 255, 0.22)'} !important;`,
        clip_to_allocation: true,
        width: 44,
        height: 22,
    });
    switchBtn.set_child(track);

    const thumb = new St.Widget({
        style_class: 'mac-cc-switch-thumb',
        style: 'width: 24px !important; height: 18px !important; border-radius: 9px !important; background-color: #ffffff !important; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25) !important;',
        x: 2,
        y: 2,
        width: 24,
        height: 18,
        translation_x: state ? 16 : 0,
    });
    track.add_child(thumb);

    const updateVisuals = (newState, animate = true) => {
        state = newState;
        const curAccent = getSystemAccentColor();
        track.style = `width: 44px !important; height: 22px !important; border-radius: 11px !important; background-color: ${state ? curAccent : 'rgba(255, 255, 255, 0.22)'} !important;`;
        const targetTransX = state ? 16 : 0;
        if (animate) {
            thumb.ease({
                translation_x: targetTransX,
                duration: 180,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        } else {
            thumb.translation_x = targetTransX;
        }
    };

    switchBtn.connect('clicked', () => {
        const newState = !state;
        updateVisuals(newState, true);
        if (onToggle) onToggle(newState);
    });

    return {
        actor: switchBtn,
        getState: () => state,
        setState: (val, animate = false) => updateVisuals(val, animate),
    };
}

function getBluetoothDeviceIcon(iconName, deviceName) {
    const name = (deviceName || '').toLowerCase();
    const icon = (iconName || '').toLowerCase();
    if (icon.includes('head') || icon.includes('audio') || name.includes('head') || name.includes('b40') || name.includes('airpod') || name.includes('bud') || name.includes('sound') || name.includes('wh-') || name.includes('wf-')) {
        return 'audio-headphones-symbolic';
    }
    if (icon.includes('mouse') || name.includes('mouse') || name.includes('rztk') || name.includes('mx master')) {
        return 'input-mouse-symbolic';
    }
    if (icon.includes('keyboard') || name.includes('keyboard') || name.includes('keychron')) {
        return 'input-keyboard-symbolic';
    }
    if (icon.includes('gaming') || icon.includes('gamepad') || name.includes('playstation') || name.includes('dualshock') || name.includes('dualsense') || name.includes('xbox') || name.includes('controller')) {
        return 'input-gaming-symbolic';
    }
    return 'bluetooth-active-symbolic';
}

function createCircleBadge(iconName, isActive = false, iconSize = 14) {
    const accent = getSystemAccentColor();
    const badge = new St.Widget({
        layout_manager: new Clutter.BinLayout(),
        style_class: isActive ? 'mac-menu-circle-badge-accent' : 'mac-menu-circle-badge',
        style: isActive ? `background-color: ${accent} !important;` : '',
        y_align: Clutter.ActorAlign.CENTER,
    });
    const icon = new St.Icon({
        icon_name: iconName,
        icon_size: iconSize,
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
        x_expand: true,
        y_expand: true,
    });
    if (isActive) {
        icon.style = 'color: #ffffff;';
    }
    badge.add_child(icon);
    return badge;
}

function _roundedBadgeRect(cr, x, y, w, h, r) {
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, Math.PI * 1.5);
    cr.closePath();
}

function createMacMenuBadge(text, isDark = false) {
    const bin = new St.Bin({
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
        width: 28,
        height: 20,
        style: 'margin-right: 10px;',
    });

    const area = new St.DrawingArea({
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
    });

    const fontDesc = new Pango.FontDescription();
    fontDesc.set_family('Default, default, system-ui, sans-serif, sans-serif');
    fontDesc.set_weight(Pango.Weight.BOLD);
    fontDesc.set_size(10 * Pango.SCALE);

    const fontmap = PangoCairo.FontMap.get_default();
    const measureLayout = Pango.Layout.new(fontmap.create_context());
    measureLayout.set_font_description(fontDesc);
    measureLayout.set_text(text, -1);
    const [ink] = measureLayout.get_pixel_extents();

    const padX = 5;
    const padY = 3;
    const radius = 5;
    const wantW = Math.max(18, ink.width + padX * 2);
    const wantH = Math.max(18, ink.height + padY * 2);
    area.set_size(wantW, wantH);

    area.connect('repaint', () => {
        const cr = area.get_context();
        const [sw, sh] = area.get_surface_size();
        const aw = area.width || wantW;
        const ah = area.height || wantH;

        cr.save();
        cr.scale(sw / aw, sh / ah);
        cr.setOperator(Cairo.Operator.CLEAR);
        cr.paint();

        if (text && text.length > 0) {
            const layout = PangoCairo.create_layout(cr);
            layout.set_font_description(fontDesc);
            layout.set_text(text, -1);
            const [layoutInk] = layout.get_pixel_extents();

            if (!isDark) {

                cr.setOperator(Cairo.Operator.SOURCE);
                cr.setSourceRGBA(1.0, 1.0, 1.0, 0.95);
                _roundedBadgeRect(cr, 0.5, 0.5, aw - 1, ah - 1, radius);
                cr.fill();


                cr.setOperator(Cairo.Operator.DEST_OUT);
                const textX = (aw - layoutInk.width) / 2 - layoutInk.x;
                const textY = (ah - layoutInk.height) / 2 - layoutInk.y;
                cr.moveTo(textX, textY);
                PangoCairo.show_layout(cr, layout);
            } else {

                cr.setOperator(Cairo.Operator.SOURCE);
                cr.setSourceRGBA(1.0, 1.0, 1.0, 0.15);
                _roundedBadgeRect(cr, 0.5, 0.5, aw - 1, ah - 1, radius);
                cr.fill();

                cr.setOperator(Cairo.Operator.OVER);
                cr.setSourceRGBA(1.0, 1.0, 1.0, 0.90);
                const textX = (aw - layoutInk.width) / 2 - layoutInk.x;
                const textY = (ah - layoutInk.height) / 2 - layoutInk.y;
                cr.moveTo(textX, textY);
                PangoCairo.show_layout(cr, layout);
            }
        }
        cr.restore();
        cr.$dispose();
    });

    bin.set_child(area);
    return bin;
}

function setupMacMenuItem(item) {
    if (!item) return;
    item.can_focus = false;
    item.style = 'padding: 4px 10px 4px 4px !important;';
    item.connectObject('notify::hover', () => {
        if (!item.hover) {
            item.remove_style_pseudo_class('selected');
            item.remove_style_pseudo_class('focus');
            item.remove_style_pseudo_class('active');
            if (item.has_key_focus?.()) {
                global.stage.set_key_focus(null);
            }
        }
    }, item);
}

function createMacSectionHeader(title) {
    const item = new PopupMenu.PopupBaseMenuItem({
        reactive: false,
        can_focus: false,
    });
    item.style = 'margin: 2px 4px !important; padding: 4px 6px 2px 4px !important; min-height: 18px !important; background: transparent !important;';
    if (item._ornamentLabel) {
        try { item.remove_child(item._ornamentLabel); } catch (_) {}
        item._ornamentLabel.destroy();
        item._ornamentLabel = null;
    }
    const label = new St.Label({
        text: title,
        style_class: 'mac-menu-section-label',
        style: 'font-size: 11px !important; font-weight: 600 !important; color: rgba(255, 255, 255, 0.45) !important; padding: 0 !important; margin: 0 !important;',
        y_align: Clutter.ActorAlign.CENTER,
    });
    item.add_child(label);
    return item;
}

function createMacStatusText(text) {
    const item = new PopupMenu.PopupBaseMenuItem({
        reactive: false,
        can_focus: false,
    });
    item.style = 'margin: 2px 4px !important; padding: 4px 6px 4px 4px !important; min-height: 20px !important; background: transparent !important;';
    if (item._ornamentLabel) {
        try { item.remove_child(item._ornamentLabel); } catch (_) {}
        item._ornamentLabel.destroy();
        item._ornamentLabel = null;
    }
    const label = new St.Label({
        text: text,
        style_class: 'mac-menu-status-text',
        style: 'font-size: 11px !important; font-weight: 400 !important; color: rgba(255, 255, 255, 0.45) !important; padding: 0 !important; margin: 0 !important;',
        y_align: Clutter.ActorAlign.CENTER,
    });
    item.add_child(label);
    return item;
}

function setupMacMenuHoverCleanup(menu) {
    if (menu?.actor && !menu._macHoverCleanupHooked) {
        menu._macHoverCleanupHooked = true;
        menu.actor.connectObject('leave-event', () => {
            for (const item of menu._getMenuItems()) {
                if (item && item.reactive) {
                    item.remove_style_pseudo_class('selected');
                    item.remove_style_pseudo_class('focus');
                    item.remove_style_pseudo_class('hover');
                    item.remove_style_pseudo_class('active');
                    if (item.has_key_focus?.()) {
                        global.stage.set_key_focus(null);
                    }
                }
            }
        }, menu.actor);
    }
}




const WifiButton = GObject.registerClass({
    GTypeName: `MacWifiButton_${_UID}`,
}, class WifiButton extends PanelMenu.Button {
    _init() {
        super._init(0.5, 'Wi-Fi');

        this._icon = new St.Icon({
            style_class: 'system-status-icon',
            icon_size: 16,
            icon_name: 'network-wireless-signal-excellent-symbolic',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.add_child(this._icon);

        this._nmClient = null;
        this._wifiDevice = null;
        this._currentAp = null;

        try {
            this._nmClient = NM.Client.new(null);
            this._findWifiDevice();
            this._nmClient.connectObject(
                'notify::wireless-enabled', () => this._sync(),
                'notify::connectivity', () => this._sync(),
                'device-added', () => { this._findWifiDevice(); this._sync(); },
                'device-removed', () => { this._findWifiDevice(); this._sync(); },
                this
            );
        } catch (e) {
            console.error(`[MenuBar] NM.Client error: ${e}`);
        }

        this.menu.connectObject('open-state-changed', (_m, open) => {
            if (open) {
                this._populateMenu();
                if (this._wifiDevice) {
                    try { this._wifiDevice.request_scan_async(null, null); } catch (_e) {}
                }
            }
        }, this);

        this.connect('destroy', () => {
            if (this._pollTimerId) {
                GLib.source_remove(this._pollTimerId);
                this._pollTimerId = 0;
            }
            if (this._currentAp) {
                try { this._currentAp.disconnectObject(this); } catch (_e) {}
                this._currentAp = null;
            }
        });

        this._sync();
        try { this._populateMenu(); } catch (_) {}
    }

    _connectAp() {
        if (this._currentAp) {
            try { this._currentAp.disconnectObject(this); } catch (_e) {}
            this._currentAp = null;
        }
        if (this._wifiDevice) {
            this._currentAp = this._wifiDevice.get_active_access_point();
            if (this._currentAp) {
                this._currentAp.connectObject(
                    'notify::strength', () => this._sync(),
                    this
                );
            }
        }
    }

    _findWifiDevice() {
        if (!this._nmClient) return;
        const devices = this._nmClient.get_devices() || [];
        this._wifiDevice = devices.find(d => d.get_device_type() === NM.DeviceType.WIFI) || null;
        if (this._wifiDevice) {
            this._wifiDevice.connectObject(
                'notify::active-access-point', () => {
                    this._connectAp();
                    this._sync();
                },
                'state-changed', () => this._sync(),
                this
            );
            this._connectAp();
        }
    }

    _sync() {
        if (!this._icon) return;
        const setIcon = name => {
            if (this._icon.icon_name !== name)
                this._icon.icon_name = name;
        };

        if (!this._nmClient || !this._nmClient.wireless_enabled) {
            setIcon('network-wireless-disabled-symbolic');
            return;
        }
        if (!this._wifiDevice) {
            setIcon('network-wireless-offline-symbolic');
            return;
        }

        const ap = this._wifiDevice.get_active_access_point();
        if (ap) {
            if (ap !== this._currentAp)
                this._connectAp();
            const strength = ap.get_strength();
            if (strength > 75)
                setIcon('network-wireless-signal-excellent-symbolic');
            else if (strength > 50)
                setIcon('network-wireless-signal-good-symbolic');
            else if (strength > 25)
                setIcon('network-wireless-signal-ok-symbolic');
            else
                setIcon('network-wireless-signal-weak-symbolic');
        } else if (this._wifiDevice.get_state() === NM.DeviceState.ACTIVATING) {
            setIcon('network-wireless-acquiring-symbolic');
        } else {
            setIcon('network-wireless-offline-symbolic');
        }
    }

    _populateMenu() {
        this.menu.removeAll();
        this.menu.box.style = 'width: 296px !important; min-width: 296px !important; max-width: 296px !important;';

        const isEnabled = Boolean(this._nmClient?.wireless_enabled);
        populateUniversalWifiContent(this.menu, {
            nmClient: this._nmClient,
            wifiDevice: this._wifiDevice,
            isEnabled,
            onToggle: (newState) => {
                if (this._nmClient) {
                    this._nmClient.wireless_enabled = newState;
                }
                GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
                    this._populateMenu();
                    this._sync();
                    return GLib.SOURCE_REMOVE;
                });
            },
            isControlCenter: false,
            onClose: () => this.menu.close(),
            onOpenSettings: (panel) => this._openSettings(panel),
        });

        setupMacMenuHoverCleanup(this.menu);
    }

    _openSettings(panel) {
        try {
            GLib.spawn_command_line_async(`gnome-control-center ${panel}`);
        } catch (_e) {}
    }
});




const BluetoothButton = GObject.registerClass({
    GTypeName: `MacBluetoothButton_${_UID}`,
}, class BluetoothButton extends PanelMenu.Button {
    _init() {
        super._init(0.5, 'Bluetooth');

        this._icon = new St.Icon({
            style_class: 'system-status-icon',
            icon_size: 16,
            icon_name: 'bluetooth-active-symbolic',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.add_child(this._icon);

        try {
            this._btClient = new GnomeBluetooth.Client();
            this._btClient.connectObject(
                'notify::default-adapter-powered', () => this._sync(),
                'notify::default-adapter-state', () => this._sync(),
                this
            );
        } catch (e) {
            console.error(`[MenuBar] GnomeBluetooth error: ${e}`);
        }

        this.menu.connectObject('open-state-changed', (_m, open) => {
            if (open)
                this._populateMenu();
        }, this);

        this.connect('destroy', () => {
            if (this._pollTimerId) {
                GLib.source_remove(this._pollTimerId);
                this._pollTimerId = 0;
            }
        });

        this._sync();
        try { this._populateMenu(); } catch (_) {}
    }

    _sync() {
        const powered = Boolean(this._btClient?.default_adapter_powered);
        const name = powered ? 'bluetooth-active-symbolic' : 'bluetooth-disabled-symbolic';
        if (this._icon && this._icon.icon_name !== name)
            this._icon.icon_name = name;
    }

    _populateMenu() {
        this.menu.removeAll();
        this.menu.box.style = 'width: 296px !important; min-width: 296px !important; max-width: 296px !important;';

        const powered = Boolean(this._btClient?.default_adapter_powered);
        populateUniversalBluetoothContent(this.menu, {
            btClient: this._btClient,
            isPowered: powered,
            onToggle: (newState) => {
                if (this._btClient) {
                    this._btClient.default_adapter_powered = newState;
                }
                GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
                    this._populateMenu();
                    this._sync();
                    return GLib.SOURCE_REMOVE;
                });
            },
            isControlCenter: false,
            onClose: () => this.menu.close(),
            onOpenSettings: (_panel) => {
                try {
                    GLib.spawn_command_line_async('gnome-control-center bluetooth');
                } catch (_) {}
            },
        });

        setupMacMenuHoverCleanup(this.menu);
    }
});




const VolumeButton = GObject.registerClass({
    GTypeName: `MacVolumeButton_${_UID}`,
}, class VolumeButton extends PanelMenu.Button {
    _init() {
        super._init(0.5, 'Sound');

        this._icon = new St.Icon({
            style_class: 'system-status-icon',
            icon_size: 16,
            icon_name: 'audio-volume-high-symbolic',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.add_child(this._icon);

        this._control = getMixerControl();
        this._currentSink = null;
        this._connectSink = () => {
            if (this._currentSink) {
                try { this._currentSink.disconnectObject(this); } catch (_e) {}
                this._currentSink = null;
            }
            this._currentSink = this._control.get_default_sink();
            if (this._currentSink) {
                this._currentSink.connectObject(
                    'notify::volume', () => this._sync(),
                    'notify::is-muted', () => this._sync(),
                    this
                );
            }
        };

        this._control.connectObject(
            'state-changed', () => this._sync(),
            'default-sink-changed', () => {
                this._connectSink();
                this._sync();
            },
            'stream-changed', () => this._sync(),
            this
        );
        this._connectSink();

        this.connect('scroll-event', (_actor, event) => {
            const sink = this._control.get_default_sink();
            if (!sink) return Clutter.EVENT_PROPAGATE;

            const max = this._control.get_vol_max_norm();
            const step = max * 0.05;
            let current = sink.get_volume();

            const dir = event.get_scroll_direction();
            if (dir === Clutter.ScrollDirection.UP) {
                current = Math.min(max, current + step);
            } else if (dir === Clutter.ScrollDirection.DOWN) {
                current = Math.max(0, current - step);
            } else if (dir === Clutter.ScrollDirection.SMOOTH) {
                const [, dy] = event.get_scroll_delta();
                current = Math.max(0, Math.min(max, current - dy * step));
            }

            sink.set_volume(current);
            sink.push_volume();
            this._sync();
            return Clutter.EVENT_STOP;
        });

        this.menu.connectObject('open-state-changed', (_m, open) => {
            if (open)
                this._populateMenu();
        }, this);

        this.connect('destroy', () => {
            if (this._pollTimerId) {
                GLib.source_remove(this._pollTimerId);
                this._pollTimerId = 0;
            }
            if (this._currentSink) {
                try { this._currentSink.disconnectObject(this); } catch (_e) {}
                this._currentSink = null;
            }
        });

        this._sync();
        try { this._populateMenu(); } catch (_) {}
    }

    _sync() {
        const sink = this._control.get_default_sink();
        if (sink !== this._currentSink) {
            this._connectSink();
        }
        if (!this._icon) return;
        const setIcon = name => {
            if (this._icon.icon_name !== name)
                this._icon.icon_name = name;
        };

        if (!sink) {
            setIcon('audio-volume-muted-symbolic');
            return;
        }

        const max = this._control.get_vol_max_norm();
        const vol = sink.get_volume() / (max || 1);
        const isMuted = sink.get_is_muted();

        if (isMuted || vol <= 0.01) {
            setIcon('audio-volume-muted-symbolic');
        } else if (vol < 0.34) {
            setIcon('audio-volume-low-symbolic');
        } else if (vol < 0.67) {
            setIcon('audio-volume-medium-symbolic');
        } else {
            setIcon('audio-volume-high-symbolic');
        }
    }

    _populateMenu() {
        this.menu.removeAll();
        this.menu.box.style = 'width: 296px !important; min-width: 296px !important; max-width: 296px !important;';

        const sink = this._control.get_default_sink();
        const max = this._control.get_vol_max_norm() || 1;
        const currentVol = sink ? sink.get_volume() / max : 0.5;


        const sliderCard = new PopupMenu.PopupBaseMenuItem({
            reactive: false,
            can_focus: false,
            style_class: 'mac-menu-header-card mac-menu-slider-card',
        });

        const sliderBox = new St.BoxLayout({
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
            style: 'spacing: 12px;',
        });
        sliderCard.add_child(sliderBox);

        const volIcon = new St.Icon({
            icon_name: sink?.get_is_muted() ? 'audio-volume-muted-symbolic' : 'audio-volume-high-symbolic',
            icon_size: 16,
            reactive: true,
            can_focus: true,
            style_class: 'mac-menu-toggle-icon',
        });
        volIcon.connect('button-press-event', () => {
            if (sink) {
                sink.change_is_muted(!sink.get_is_muted());
                this._populateMenu();
                this._sync();
            }
            return Clutter.EVENT_STOP;
        });
        sliderBox.add_child(volIcon);

        const slider = new Slider(sink?.get_is_muted() ? 0 : currentVol);
        slider.x_expand = true;

        const percentLabel = new St.Label({
            text: `${Math.round(currentVol * 100)}%`,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'mac-slider-percent-label',
        });

        slider.connect('notify::value', () => {
            const val = slider.value;
            percentLabel.text = `${Math.round(val * 100)}%`;
            if (sink) {
                if (sink.get_is_muted() && val > 0)
                    sink.change_is_muted(false);
                sink.set_volume(Math.round(val * max));
                sink.push_volume();
                this._sync();
            }
        });
        slider.connect('drag-end', () => {
            try {
                global.display.get_sound_player().play_from_theme('audio-volume-change', 'Volume', null);
            } catch (_e) {}
        });

        sliderBox.add_child(slider);
        sliderBox.add_child(percentLabel);
        this.menu.addMenuItem(sliderCard);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());


        const secHeader = createMacSectionHeader(t('output_device', 'Output Device'));
        this.menu.addMenuItem(secHeader);

        const sinks = this._control.get_sinks() || [];
        for (const s of sinks) {
            const isDefault = sink && s.get_id() === sink.get_id();
            const sinkItem = new PopupMenu.PopupBaseMenuItem({
                reactive: true,
                can_focus: false,
                style_class: isDefault ? 'mac-menu-item-row mac-menu-item-active' : 'mac-menu-item-row',
            });
            setupMacMenuItem(sinkItem);

            const devIconName = s.get_name()?.toLowerCase()?.includes('headphone') ? 'audio-headphones-symbolic' : 'audio-speakers-symbolic';
            const icon = new St.Icon({
                icon_name: devIconName,
                icon_size: 15,
                style_class: 'popup-menu-icon',
            });
            sinkItem.add_child(icon);

            const desc = new St.Label({
                text: s.get_description() || t('audio_output', 'Audio Output'),
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            desc.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            desc.clutter_text.line_wrap = false;
            sinkItem.add_child(desc);

            if (isDefault) {
                const check = new St.Icon({
                    icon_name: 'emblem-ok-symbolic',
                    icon_size: 14,
                    style_class: 'popup-menu-icon-suffix',
                });
                sinkItem.add_child(check);
            }

            sinkItem.connect('activate', () => {
                this._control.set_default_sink(s);
                this.menu.close();
            });

            this.menu.addMenuItem(sinkItem);
        }

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const settingsItem = new PopupMenu.PopupMenuItem(t('sound_settings', 'Sound Settings…'), { style_class: 'mac-menu-footer-button' });
        setupMacMenuItem(settingsItem);
        settingsItem.connect('activate', () => {
            this.menu.close();
            GLib.spawn_command_line_async('gnome-control-center sound');
        });
        this.menu.addMenuItem(settingsItem);

        setupMacMenuHoverCleanup(this.menu);
    }
});




const BatteryWidget = GObject.registerClass({
    GTypeName: `MacBatteryWidget_${_UID}`,
}, class BatteryWidget extends PanelMenu.Button {
    _init() {
        super._init(0.5, 'Battery');

        this.reactive = true;
        this.can_focus = true;
        this.track_hover = true;
        this.add_style_class_name('mac-battery-indicator');

        this._box = new St.BoxLayout({
            style_class: 'panel-status-indicators-box',
            y_align: Clutter.ActorAlign.CENTER,
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._box.spacing = 0;
        this.add_child(this._box);

        let showPctInitial = false;
        try {
            this._interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
            showPctInitial = this._interfaceSettings.get_boolean('show-battery-percentage');
            this._interfaceSettings.connectObject('changed::show-battery-percentage', () => this._sync(), this);
        } catch (_e) {}

        this._label = new St.Label({
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'mac-battery-percentage',
            text: '',
            visible: showPctInitial,
            opacity: showPctInitial ? 255 : 0,
            width: showPctInitial ? -1 : 0,
            margin_right: showPctInitial ? 6 : 0,
        });
        this._label.clip_to_allocation = true;
        this._box.add_child(this._label);
        this._lastShowPercentage = undefined;

        this._drawingArea = new St.DrawingArea({
            width: 27,
            height: 16,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'system-status-icon kiwi-battery-icon',
        });
        this._drawingArea.connect('repaint', () => this._onRepaint());
        this._box.add_child(this._drawingArea);

        try {
            this._upowerClient = UPowerGlib.Client.new_full(null);
            this._upowerClient.connectObject(
                'device-added', () => this._sync(),
                'device-removed', () => this._sync(),
                this
            );
            this._upowerDevice = this._upowerClient.get_display_device();
            if (this._upowerDevice) {
                this._upowerDevice.connectObject(
                    'notify::percentage', () => this._sync(),
                    'notify::state', () => this._sync(),
                    'notify::icon-name', () => this._sync(),
                    'notify::is-present', () => this._sync(),
                    this
                );
            }
        } catch (e) {
            console.error(`[MenuBar] UPower error: ${e}`);
        }

        try {
            this._interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
            this._interfaceSettings.connectObject('changed::show-battery-percentage', () => this._sync(), this);
        } catch (_e) {}

        this.menu.connectObject('open-state-changed', (_m, open) => {
            if (open) {
                this._populateMenu();
                this._refreshPowerProfile();
            }
        }, this);

        this.connect('destroy', () => {
            this._macPowerProfileCancelled?.cancel();
            if (this._pollTimerId) {
                GLib.source_remove(this._pollTimerId);
                this._pollTimerId = 0;
            }
        });

        this._sync();
    }

    _refreshPowerProfile() {
        if (this._macPowerProfileCancelled)
            return;
        try {
            const proc = Gio.Subprocess.new(['powerprofilesctl', 'get'],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            const cancellable = new Gio.Cancellable();
            this._macPowerProfileCancelled = cancellable;
            proc.communicate_utf8_async(null, cancellable, (p, result) => {
                this._macPowerProfileCancelled = null;
                try {
                    const [, stdout] = p.communicate_utf8_finish(result);
                    const profile = stdout?.trim();
                    if (profile !== this._macPowerProfile) {
                        this._macPowerProfile = profile;
                        if (this.menu.isOpen)
                            this._populateMenu();
                    }
                } catch (_) {}
            });
        } catch (_) {}
    }

    _onRepaint() {
        if (!this._drawingArea)
            return;
        const cr = this._drawingArea.get_context();
        const [sw, sh] = this._drawingArea.get_surface_size();
        const aw = this._drawingArea.width || 27;
        const ah = this._drawingArea.height || 16;

        cr.save();
        cr.scale(sw / aw, sh / ah);
        cr.setOperator(Cairo.Operator.CLEAR);
        cr.paint();
        cr.setOperator(Cairo.Operator.OVER);

        const percentage = this._upowerDevice ? this._upowerDevice.percentage : 100;
        const state = this._upowerDevice ? this._upowerDevice.state : UPowerGlib.DeviceState.DISCHARGING;
        const charging = (
            state === UPowerGlib.DeviceState.CHARGING ||
            state === UPowerGlib.DeviceState.PENDING_CHARGE
        );
        const pct = Math.max(0, Math.min(1.0, percentage / 100.0));

        const bw = 22.0;
        const bh = 11.5;
        const br = 3.6;
        const bx = 1.0;
        const by = (ah - bh) / 2.0;

        const gap = 1.2;
        const nw = 1.6;
        const nh = 4.8;
        const nr = 0.8;
        const nx = bx + bw + gap;
        const ny = by + (bh - nh) / 2.0;

        function roundedRect(x, y, w, h, r) {
            cr.newSubPath();
            cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
            cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
            cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
            cr.arc(x + r, y + r, r, Math.PI, Math.PI * 1.5);
            cr.closePath();
        }


        roundedRect(bx, by, bw, bh, br);
        cr.setSourceRGBA(1.0, 1.0, 1.0, 0.40);
        cr.fill();


        cr.newSubPath();
        cr.arc(nx + nw - nr, ny + nr, nr, -Math.PI / 2, 0);
        cr.arc(nx + nw - nr, ny + nh - nr, nr, 0, Math.PI / 2);
        cr.lineTo(nx, ny + nh);
        cr.lineTo(nx, ny);
        cr.closePath();
        cr.setSourceRGBA(1.0, 1.0, 1.0, 0.40);
        cr.fill();


        if (pct > 0.005) {
            cr.save();
            roundedRect(bx, by, bw, bh, br);
            cr.clip();

            const fillW = bw * pct;
            cr.rectangle(bx, by, fillW, bh);

            if (charging) {

                cr.setSourceRGBA(40 / 255, 205 / 255, 65 / 255, 1.0);
            } else if (pct <= 0.10) {
                cr.setSourceRGBA(255 / 255, 59 / 255, 48 / 255, 1.0);
            } else if (pct <= 0.20) {
                cr.setSourceRGBA(255 / 255, 204 / 255, 0 / 255, 1.0);
            } else {
                cr.setSourceRGBA(1.0, 1.0, 1.0, 1.0);
            }
            cr.fill();
            cr.restore();
        }


        if (charging) {
            cr.save();
            const cx = bx + bw / 2.0;
            const cy = by + bh / 2.0;

            const boltPath = () => {
                cr.newPath();
                cr.moveTo(cx + 0.2, cy - 4.6);
                cr.lineTo(cx - 2.5, cy - 0.5);
                cr.lineTo(cx + 0.1, cy + 0.7);
                cr.lineTo(cx - 0.2, cy + 4.6);
                cr.lineTo(cx + 2.5, cy + 0.5);
                cr.lineTo(cx - 0.1, cy - 0.7);
                cr.closePath();
            };


            boltPath();
            cr.setLineWidth(1.2);
            cr.setLineJoin(Cairo.LineJoin.ROUND);
            cr.setSourceRGBA(0.0, 0.0, 0.0, 0.75);
            cr.stroke();


            boltPath();
            cr.setSourceRGBA(1.0, 1.0, 1.0, 1.0);
            cr.fill();

            cr.restore();
        }

        cr.restore();
        cr.$dispose();
    }

    _sync() {
        if (!this._upowerDevice || !this._drawingArea) return;
        this._drawingArea.queue_repaint();

        let showPercentage = false;
        try {
            if (this._interfaceSettings)
                showPercentage = this._interfaceSettings.get_boolean('show-battery-percentage');
        } catch (_e) {}

        if (showPercentage) {
            const pctText = `${Math.round(this._upowerDevice.percentage)}%`;
            if (this._label.text !== pctText)
                this._label.text = pctText;
        } else {
            this._label.text = '';
            this._label.visible = false;
            this._label.opacity = 0;
            this._label.width = 0;
            this._label.margin_right = 0;
        }

        const box = this._label.get_parent();
        if (box && box.spacing !== 0)
            box.spacing = 0;

        if (this._lastShowPercentage === undefined) {
            this._lastShowPercentage = showPercentage;
            this._label.clip_to_allocation = true;
            this._label.visible = showPercentage;
            this._label.opacity = showPercentage ? 255 : 0;
            this._label.margin_right = showPercentage ? 6 : 0;
            this._label.width = showPercentage ? -1 : 0;
            if (!showPercentage) {
                this._label.text = '';
            }
        } else if (this._lastShowPercentage !== showPercentage) {
            this._lastShowPercentage = showPercentage;
            this._label.remove_all_transitions();
            this._label.clip_to_allocation = true;

            if (showPercentage) {
                this._label.visible = true;
                this._label.opacity = 0;
                this._label.width = 0;
                this._label.margin_right = 0;

                const pctText = `${Math.round(this._upowerDevice.percentage)}%`;
                this._label.text = pctText;

                let [, natW] = this._label.get_preferred_width(-1);
                if (natW <= 0) natW = 39;

                this._label.ease({
                    width: natW,
                    margin_right: 6,
                    opacity: 255,
                    duration: 350,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    onComplete: () => {
                        this._label.width = -1;
                    }
                });
            } else {
                const curW = this._label.width > 0 ? this._label.width : this._label.get_preferred_width(-1)[1];
                this._label.width = curW;

                this._label.ease({
                    width: 0,
                    margin_right: 0,
                    opacity: 0,
                    duration: 300,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    onComplete: () => {
                        this._label.visible = false;
                        this._label.width = 0;
                        this._label.margin_right = 0;
                        this._label.text = '';
                    }
                });
            }
        }

        const isCharging = (
            this._upowerDevice.state === UPowerGlib.DeviceState.CHARGING ||
            this._upowerDevice.state === UPowerGlib.DeviceState.FULLY_CHARGED ||
            this._upowerDevice.state === UPowerGlib.DeviceState.PENDING_CHARGE
        );
        if (this._lastChargingState !== undefined && this._lastChargingState !== isCharging) {
            try {
                const snd = isCharging ? 'power-plug' : 'power-unplug';
                global.display.get_sound_player().play_from_theme(snd, 'Power state change', null);
            } catch (_e) {}
        }
        this._lastChargingState = isCharging;

        this.visible = this._upowerDevice.is_present;
    }

    _populateMenu() {
        this.menu.removeAll();
        this.menu.box.style = 'width: 296px !important; min-width: 296px !important; max-width: 296px !important;';

        const pct = this._upowerDevice ? Math.round(this._upowerDevice.percentage) : 100;
        const isCharging = this._upowerDevice && (
            this._upowerDevice.state === UPowerGlib.DeviceState.CHARGING ||
            this._upowerDevice.state === UPowerGlib.DeviceState.FULLY_CHARGED ||
            this._upowerDevice.state === UPowerGlib.DeviceState.PENDING_CHARGE
        );


        const headerItem = new PopupMenu.PopupBaseMenuItem({
            reactive: false,
            can_focus: false,
            style_class: 'mac-menu-header-row',
        });

        const headerBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        headerItem.add_child(headerBox);

        const topRow = new St.BoxLayout({
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });
        headerBox.add_child(topRow);

        const titleLbl = new St.Label({
            text: t('battery', 'Battery'),
            style_class: 'mac-menu-header-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        topRow.add_child(titleLbl);

        const pctLbl = new St.Label({
            text: `${pct} %`,
            style_class: 'mac-menu-header-value',
            y_align: Clutter.ActorAlign.CENTER,
        });
        topRow.add_child(pctLbl);

        const powerSourceText = isCharging
            ? t('power_source_adapter', 'Power Source: Power Adapter')
            : t('power_source_battery', 'Power Source: Battery');
        const subLbl = new St.Label({
            text: powerSourceText,
            style_class: 'mac-menu-header-subtitle',
        });
        headerBox.add_child(subLbl);
        this.menu.addMenuItem(headerItem);


        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());


        const pwrModeHeader = createMacSectionHeader(t('energy_mode', 'Energy Mode'));
        this.menu.addMenuItem(pwrModeHeader);


        const isPowerSaver = this._macPowerProfile === 'power-saver';

        const saverItem = new PopupMenu.PopupBaseMenuItem({
            reactive: true,
            can_focus: false,
            style_class: isPowerSaver ? 'mac-menu-item-row mac-menu-item-active' : 'mac-menu-item-row',
        });
        setupMacMenuItem(saverItem);

        const badgeBox = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            style_class: isPowerSaver ? 'mac-menu-squircle-badge-dark mac-menu-squircle-badge-active' : 'mac-menu-squircle-badge-dark',
            y_align: Clutter.ActorAlign.CENTER,
        });
        const batIcon = new St.Icon({
            icon_name: 'battery-level-100-symbolic',
            icon_size: 13,
            style: isPowerSaver ? 'color: #000000;' : 'color: #ffffff;',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        badgeBox.add_child(batIcon);
        saverItem.add_child(badgeBox);

        const saverLbl = new St.Label({
            text: t('low_power_mode', 'Low Power Mode'),
            style_class: 'mac-menu-item-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        saverItem.add_child(saverLbl);

        if (isPowerSaver) {
            const checkIcon = new St.Icon({
                icon_name: 'emblem-ok-symbolic',
                icon_size: 13,
                style: 'color: #ffffff;',
                y_align: Clutter.ActorAlign.CENTER,
            });
            saverItem.add_child(checkIcon);
        }

        saverItem.connect('activate', () => {
            this.menu.close();
            const targetProfile = isPowerSaver ? 'balanced' : 'power-saver';
            Util.spawnCommandLine(`powerprofilesctl set ${targetProfile}`);
        });
        this.menu.addMenuItem(saverItem);


        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());


        const statusItem = createMacStatusText(t('no_apps_using_energy', 'No Apps Using Significant Energy'));
        this.menu.addMenuItem(statusItem);


        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());


        const settingsItem = new PopupMenu.PopupMenuItem(t('battery_settings', 'Battery Settings…'), {
            style_class: 'mac-menu-footer-button',
            can_focus: false,
        });
        setupMacMenuItem(settingsItem);
        settingsItem.connect('activate', () => {
            this.menu.close();
            GLib.spawn_command_line_async('gnome-control-center power');
        });
        this.menu.addMenuItem(settingsItem);

        setupMacMenuHoverCleanup(this.menu);
    }
});




const _MAC_PRIVACY_PILL_BASE_STYLE =
    'border-radius: 9999px !important; width: 34px !important; height: 21px !important; ' +
    'min-width: 34px !important; min-height: 21px !important; padding: 0 !important; margin: 0 !important;';

function _resolveMacPrivacyCamGicon() {
    const home = GLib.get_home_dir();
    const candidates = [
        `${home}/.local/share/gnome-shell/extensions/blur-my-shell@aunetx/icons/hicolor/scalable/status/mac-privacy-cam.svg`,
        '/usr/share/gnome-shell/extensions/blur-my-shell@aunetx/icons/hicolor/scalable/status/mac-privacy-cam.svg',
    ];
    for (const p of candidates) {
        try {
            if (GLib.file_test(p, GLib.FileTest.EXISTS)) {
                return new Gio.FileIcon({ file: Gio.File.new_for_path(p) });
            }
        } catch (_) {}
    }
    return null;
}

function _parsePrivacyCamApp(out) {
    try {
        const SKIP = new Set(['pipewire', 'wireplumber', 'pipewire-pulse',
            'xdg-desktop-portal', 'xdg-desktop-por', 'gnome-shell']);
        const seen = new Set();
        const ids = (out ?? '').match(/\d+/g) ?? [];
        for (const id of ids) {
            if (seen.has(id))
                continue;
            seen.add(id);
            let comm = '';
            try {
                const f = Gio.File.new_for_path(`/proc/${id}/comm`);
                const [, bytes] = f.load_contents(null);
                comm = new TextDecoder().decode(bytes).trim();
            } catch (_) {
                continue;
            }
            if (!comm || SKIP.has(comm))
                continue;
            return comm.charAt(0).toUpperCase() + comm.slice(1);
        }
    } catch (_) {}
    return '';
}

const PrivacyIndicator = GObject.registerClass({
    GTypeName: `MacPrivacyIndicator_${_UID}`,
}, class PrivacyIndicator extends PanelMenu.Button {
    _init() {
        super._init(0.5, 'Privacy');

        this._camApp = '';
        this._camPollId = 0;
        this._camPollInFlight = false;
        this._destroyed = false;
        this._isShown = false;
        this._fadeGen = 0;
        this.opacity = 0;

        this.set_y_align(Clutter.ActorAlign.CENTER);

        this._box = new St.BoxLayout({
            style_class: 'panel-status-indicators-box',
            y_align: Clutter.ActorAlign.CENTER,
            x_align: Clutter.ActorAlign.CENTER,
            style: 'spacing: 0 !important; padding: 0 !important; margin: 0 !important;',
        });
        this.add_child(this._box);

        this._micPill = new St.Bin({
            style_class: 'mac-privacy-pill mac-privacy-pill-mic',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
            style: `${_MAC_PRIVACY_PILL_BASE_STYLE} background-color: #ff9500 !important;`,
        });
        this._micIcon = new St.Icon({
            icon_name: 'audio-input-microphone-symbolic',
            icon_size: 14,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'color: #ffffff !important; margin: 0 !important; padding: 0 !important;',
        });
        this._micPill.set_child(this._micIcon);
        this._box.add_child(this._micPill);

        this._camPill = new St.Bin({
            style_class: 'mac-privacy-pill mac-privacy-pill-cam',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
            style: `${_MAC_PRIVACY_PILL_BASE_STYLE} background-color: #28cd41 !important;`,
        });
        const camGicon = _resolveMacPrivacyCamGicon();
        this._camIcon = new St.Icon(camGicon ? {
            gicon: camGicon,
            icon_size: 15,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'color: #ffffff !important; margin: 0 !important; padding: 0 !important;',
        } : {
            icon_name: 'camera-web-symbolic',
            icon_size: 15,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'color: #ffffff !important; margin: 0 !important; padding: 0 !important;',
        });
        this._camPill.set_child(this._camIcon);
        this._box.add_child(this._camPill);

        this._control = getMixerControl();
        this._control.connectObject(
            'stream-added', () => this._sync(),
            'stream-removed', () => this._sync(),
            'stream-changed', () => this._sync(),
            'state-changed', () => this._sync(),
            this
        );

        try {
            if (Shell.CameraMonitor) {
                this._camMon = new Shell.CameraMonitor();
                this._camMon.connectObject('notify::cameras-in-use', () => this._sync(), this);
            }
        } catch (_) {
            this._camMon = null;
        }

        const cam = Main.panel.statusArea.quickSettings?._camera?._cameraMonitor;
        if (cam) {
            cam.connectObject('notify::cameras-in-use', () => this._sync(), this);
        }

        this.menu.connectObject('open-state-changed', (_m, open) => {
            if (open)
                this._populateMenu();
        }, this);

        this._pollCameraDevices();
        this._camPollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2500, () => {
            if (this._destroyed) {
                this._camPollId = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._pollCameraDevices();
            return GLib.SOURCE_CONTINUE;
        });

        this._sync();
    }

    _pollCameraDevices() {
        if (this._camPollInFlight || this._destroyed)
            return;
        try {
            const devs = [];
            for (let i = 0; i < 10; i++) {
                const dev = `/dev/video${i}`;
                try {
                    if (GLib.file_test(dev, GLib.FileTest.EXISTS))
                        devs.push(dev);
                } catch (_) {}
            }
            if (!devs.length) {
                if (this._camApp) {
                    this._camApp = '';
                    this._sync();
                }
                return;
            }
            this._camPollInFlight = true;
            const proc = Gio.Subprocess.new(
                ['fuser', ...devs],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE
            );
            proc.communicate_utf8_async(null, null, (proc_, res) => {
                this._camPollInFlight = false;
                if (this._destroyed)
                    return;
                let detected = '';
                try {
                    const [, out] = proc_.communicate_utf8_finish(res);
                    detected = _parsePrivacyCamApp(out ?? '');
                } catch (_) {
                    detected = '';
                }
                if (detected !== this._camApp) {
                    this._camApp = detected;
                    this._sync();
                }
            });
        } catch (_) {
            this._camPollInFlight = false;
        }
    }

    _isCameraInUse() {
        const qsCam = Main.panel.statusArea.quickSettings?._camera?._cameraMonitor;
        return Boolean(this._camMon?.cameras_in_use || qsCam?.cameras_in_use || this._camApp);
    }

    _sync() {
        if (this._destroyed)
            return;
        const outputs = this._control?.get_source_outputs() || [];
        const isMicRecording = outputs.length > 0;
        const isCamActive = this._isCameraInUse();

        // macOS Tahoe behavior: green camera pill takes priority when camera is active,
        // orange microphone pill shows when only microphone is active; dropdown still lists both.
        this._camPill.visible = isCamActive;
        this._micPill.visible = !isCamActive && isMicRecording;

        const hasAny = isMicRecording || isCamActive;
        const _collapseHidden = () => {
            this.visible = false;
            this.style = 'margin: 0 !important; padding: 0 !important; width: 0 !important; min-width: 0 !important; -natural-hpadding: 0 !important; -minimum-hpadding: 0 !important;';
            if (this.container) {
                this.container.visible = false;
                this.container.style = 'margin: 0 !important; padding: 0 !important; width: 0 !important; min-width: 0 !important; -natural-hpadding: 0 !important; -minimum-hpadding: 0 !important;';
            }
        };

        if (hasAny) {
            const wasShown = this._isShown;
            this._isShown = true;
            this._fadeGen++;
            this.visible = true;
            this.style = 'margin: 0 9px 0 0 !important; padding: 0 !important; height: 28px !important; min-height: 28px !important; min-width: 0 !important; width: auto !important; -natural-hpadding: 0 !important; -minimum-hpadding: 0 !important; background: transparent !important;';
            if (this.container) {
                this.container.visible = true;
                this.container.style = 'margin: 0 !important; padding: 0 !important; height: 28px !important; min-height: 28px !important; width: auto !important;';
                this.container.set_y_align?.(Clutter.ActorAlign.CENTER);
                if (Main.panel?._rightBox) {
                    try {
                        Main.panel._rightBox.set_child_at_index(this.container, 0);
                    } catch (_) {}
                }
            }
            if (!wasShown || this.opacity < 255) {
                try {
                    this.remove_transition?.('opacity');
                    if (!wasShown && this.opacity >= 255)
                        this.opacity = 0;
                    this.ease({
                        opacity: 255,
                        duration: 220,
                        mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                        onComplete: () => {
                            if (!this._destroyed && this._isShown)
                                this.opacity = 255;
                        },
                    });
                } catch (_) {
                    this.opacity = 255;
                }
            }
        } else {
            if (this._isShown) {
                this._isShown = false;
                const gen = ++this._fadeGen;
                try {
                    this.remove_transition?.('opacity');
                    this.ease({
                        opacity: 0,
                        duration: 220,
                        mode: Clutter.AnimationMode.EASE_IN_OUT_CUBIC,
                        onComplete: () => {
                            if (this._destroyed || this._fadeGen !== gen || this._isShown)
                                return;
                            _collapseHidden();
                        },
                    });
                } catch (_) {
                    this.opacity = 0;
                    _collapseHidden();
                }
            } else if (!this.get_transition?.('opacity')) {
                this.opacity = 0;
                _collapseHidden();
            }
        }
    }

    isRecordingOrCamActive() {
        const outputs = this._control?.get_source_outputs() || [];
        return (outputs.length > 0) || this._isCameraInUse();
    }

    destroy() {
        this._destroyed = true;
        if (this._camPollId) {
            try { GLib.source_remove(this._camPollId); } catch (_) {}
            this._camPollId = 0;
        }
        try { this._camMon?.disconnectObject?.(this); } catch (_) {}
        this._camMon = null;
        super.destroy();
    }

    _populateMenu() {
        this.menu.removeAll();

        const header = new PopupMenu.PopupBaseMenuItem({
            reactive: false,
            can_focus: false,
            style_class: 'mac-menu-header-row',
        });
        if (header._ornamentLabel) {
            try { header.remove_child(header._ornamentLabel); } catch (_) {}
            header._ornamentLabel.destroy();
            header._ornamentLabel = null;
        }
        const titleLbl = new St.Label({
            text: t('privacy', 'Privacy'),
            style_class: 'mac-menu-header-title',
            y_align: Clutter.ActorAlign.CENTER,
        });
        header.add_child(titleLbl);
        this.menu.addMenuItem(header);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const outputs = this._control.get_source_outputs() || [];
        const isCamActive = this._isCameraInUse();

        if (outputs.length > 0) {
            const micSec = createMacSectionHeader(t('mic_in_use', 'Microphone In Use'));
            this.menu.addMenuItem(micSec);

            for (const out of outputs) {
                const appName = out.get_name() || out.get_application_id() || t('application', 'Application');
                const item = new PopupMenu.PopupBaseMenuItem({ reactive: false });
                item.add_style_class_name('mac-menu-item-row');
                const icon = new St.Icon({
                    icon_name: 'audio-input-microphone-symbolic',
                    icon_size: 14,
                    style_class: 'popup-menu-icon',
                });
                item.add_child(icon);
                const lbl = new St.Label({
                    text: `${appName}`,
                    x_expand: true,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                item.add_child(lbl);
                this.menu.addMenuItem(item);
            }
        }

        if (isCamActive) {
            const camSec = createMacSectionHeader(t('cam_in_use', 'Camera In Use'));
            this.menu.addMenuItem(camSec);

            const camItem = new PopupMenu.PopupBaseMenuItem({ reactive: false });
            camItem.add_style_class_name('mac-menu-item-row');
            const cIcon = new St.Icon({
                icon_name: 'camera-web-symbolic',
                icon_size: 14,
                style_class: 'popup-menu-icon',
            });
            camItem.add_child(cIcon);
            const cLbl = new St.Label({
                text: this._camApp || t('app_using_webcam', 'Application Using Webcam'),
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            camItem.add_child(cLbl);
            this.menu.addMenuItem(camItem);
        }
    }
});




const CC_LAMP_DURATION_OPEN = 320;
const CC_LAMP_DURATION_CLOSE = 260;

export const ControlCenterMagicLampEffect = GObject.registerClass({
    GTypeName: `ControlCenterMagicLampEffect_${_UID}`,
}, class ControlCenterMagicLampEffect extends Clutter.DeformEffect {
    _init(params = {}) {
        super._init();
        this.button = params.button ?? null;
        this.isOpening = params.isOpening ?? true;
        this.isSlave = params.isSlave ?? false;
        this.slaveEffect = params.slaveEffect ?? null;
        this.duration = params.duration ?? (this.isOpening ? CC_LAMP_DURATION_OPEN : CC_LAMP_DURATION_CLOSE);
        this.surface = params.surface ?? null;
        this.onComplete = params.onComplete ?? null;

        this.timeline = null;
        this.newFrameId = null;
        this.completedId = null;
        this.initialized = false;

        this.winW = 0;
        this.winH = 0;
        this.iconX = 0;
        this.iconY = 0;
        this.iconW = 0;
        this.iconH = 0;

        this.pY = 0;
        this.pX = 0;
    }

    vfunc_set_actor(actor) {
        super.vfunc_set_actor(actor);
        if (!this.actor || this.initialized)
            return;

        this.initialized = true;
        this.set_n_tiles(14, 14);

        this._setupGeometry();

        if (this.isSlave) {

            return;
        }

        this.timeline = new Clutter.Timeline({
            actor: this.actor,
            duration: this.duration,
        });

        this.newFrameId = this.timeline.connect('new-frame', () => this._onTick());
        this.completedId = this.timeline.connect('completed', () => this._onCompleted());

        this._onTick();
        this.timeline.start();
    }

    _setupGeometry() {
        if (!this.actor) return;

        [this.winW, this.winH] = this.actor.get_size();
        if (this.winW <= 0 || this.winH <= 0) {
            try {
                const [, , natW, natH] = this.actor.get_preferred_size();
                if (this.winW <= 0) this.winW = natW;
                if (this.winH <= 0) this.winH = natH;
            } catch (_e) {}
        }
        this.winW = Math.max(100, this.winW || 400);
        this.winH = Math.max(100, this.winH || 500);

        if (this.button) {
            try {
                const [btnStageX] = this.button.get_transformed_position();
                const [btnW] = this.button.get_transformed_size();
                const [actorStageX] = this.actor.get_transformed_position();

                this.iconW = Math.max(16, btnW || 34);
                this.iconX = btnStageX - actorStageX;
                if (isNaN(this.iconX) || this.iconX < 0 || this.iconX > this.winW) {
                    this.iconX = this.winW - this.iconW - 8;
                }
                this.iconY = 0;
                this.iconH = 0;
            } catch (_e) {
                this.iconW = 34;
                this.iconX = this.winW - 42;
                this.iconY = 0;
                this.iconH = 0;
            }
        } else {
            this.iconW = 34;
            this.iconX = this.winW - 42;
            this.iconY = 0;
            this.iconH = 0;
        }
    }

    _easeMac(t) {




        const clampedT = Math.max(0, Math.min(1, t));
        const t2 = clampedT * clampedT;
        const t3 = t2 * clampedT;
        const t4 = t3 * clampedT;
        return 6 * t2 - 8 * t3 + 3 * t4;
    }

    _updateProgress(t) {
        if (!this.actor)
            return;
        try {
            if (!this.actor.get_parent?.())
                return;
        } catch (_e) {
            return;
        }

        const easedT = this._easeMac(t);
        this.pY = this.isOpening ? easedT : (1.0 - easedT);



        let pxNorm = 0;
        if (t <= 1 / 3) {
            pxNorm = 0;
        } else if (t >= 2 / 3) {
            pxNorm = 1.0;
        } else {
            const u = (t - 1 / 3) * 3;
            pxNorm = (1.0 - Math.cos(u * Math.PI)) / 2.0;
        }

        this.pX = this.isOpening ? pxNorm : (1.0 - pxNorm);

        const alpha = Math.min(1, Math.max(0, this.pY));
        const easedAlpha = this.isOpening
            ? Math.sin((alpha * Math.PI) / 2)
            : Math.pow(alpha, 1.2);
        const currentOpacity = Math.round(easedAlpha * 255);

        this.actor.opacity = currentOpacity;

        if (this.surface) {
            try {
                this.surface.update_surface_opacity(currentOpacity);
            } catch (_e) {}
        }

        try {
            this.actor.get_parent()?.queue_redraw();
            this.invalidate();
        } catch (_e) {}
    }

    _onTick() {
        if (!this.actor || !this.timeline)
            return;

        const t = this.timeline.get_progress();
        this._updateProgress(t);

        if (this.slaveEffect) {
            try {
                this.slaveEffect.syncProgress(t);
            } catch (_e) {}
        }
    }

    syncProgress(t) {
        if (!this.actor)
            return;
        this._updateProgress(t);
    }

    vfunc_deform_vertex(w, h, v) {
        if (!this.initialized || this.winH <= 0 || this.winW <= 0)
            return;

        const propX = w / this.winW;
        const propY = h / this.winH;


        const curH = Math.max(1, this.winH * this.pY);
        const y = curH * v.ty;



        const ratio = 1.0 - v.ty;


        const xNorm = v.tx * this.winW;
        const xIcon = this.iconX + v.tx * this.iconW;


        const pinch = ratio * (1.0 - this.pX);
        const xBase = xNorm + pinch * (xIcon - xNorm);


        const wave = Math.sin((0.5 - ratio) * 2 * Math.PI) *
                     (xNorm - xIcon) * 0.12 * (1.0 - this.pX);

        v.x = (xBase + wave) * propX;
        v.y = y * propY;
    }

    vfunc_modify_paint_volume(_pv) {
        return false;
    }

    _onCompleted() {
        if (this.slaveEffect) {
            try { this.slaveEffect.destroy(); } catch (_e) {}
            this.slaveEffect = null;
        }
        const onComplete = this.onComplete;
        this.destroy();
        if (onComplete)
            onComplete();
    }

    destroy() {
        if (this.slaveEffect) {
            try { this.slaveEffect.destroy(); } catch (_e) {}
            this.slaveEffect = null;
        }

        if (this.timeline) {
            if (this.newFrameId) {
                this.timeline.disconnect(this.newFrameId);
                this.newFrameId = null;
            }
            if (this.completedId) {
                this.timeline.disconnect(this.completedId);
                this.completedId = null;
            }
            this.timeline.stop();
            this.timeline = null;
        }

        const actor = this.get_actor();
        if (actor) {
            try {
                actor.remove_effect(this);
            } catch (_e) {}
        }
    }
});




export const ItemMagicLampEffect = GObject.registerClass({
    GTypeName: `ItemMagicLampEffect_${_UID}`,
}, class ItemMagicLampEffect extends Clutter.DeformEffect {
    _init(params = {}) {
        super._init();
        this.targetX = isNaN(params.targetX) ? 0 : params.targetX;
        this.targetY = isNaN(params.targetY) ? 0 : params.targetY;
        this.isOpening = params.isOpening ?? true;
        this.itemW = params.itemW ?? 100;
        this.itemH = params.itemH ?? 40;
        this.pY = 0;
        this.pX = 0;
        this.initialized = false;
    }

    vfunc_set_actor(actor) {
        super.vfunc_set_actor(actor);
        if (!this.actor || this.initialized)
            return;
        this.initialized = true;
        this.set_n_tiles(8, 8);
    }

    updateProgress(pY, pX) {
        this.pY = pY;
        this.pX = pX;
        if (!this.actor)
            return;

        const alpha = Math.min(1, Math.max(0, this.pY));
        const easedAlpha = this.isOpening
            ? Math.sin((alpha * Math.PI) / 2)
            : Math.pow(alpha, 1.2);
        this.actor.opacity = Math.round(easedAlpha * 255);
        this.invalidate();
    }

    vfunc_deform_vertex(w, h, v) {
        if (!this.initialized || w <= 0 || h <= 0)
            return;

        const restX = v.tx * w;
        const restY = v.ty * h;



        const lagFactor = 0.30 * (1.0 - v.ty);
        const effPY = Math.pow(Math.max(0, Math.min(1, this.pY)), 1.0 + lagFactor);
        const curY = this.targetY + (restY - this.targetY) * effPY;



        const neckX = this.targetX + (v.tx - 0.5) * Math.min(16, w * 0.15);


        const ratio = 1.0 - v.ty;
        const pinch = ratio * (1.0 - this.pX);
        const xBase = restX + pinch * (neckX - restX);


        const wave = Math.sin((0.5 - ratio) * 2 * Math.PI) *
                     (restX - this.targetX) * 0.12 * (1.0 - this.pX);

        v.x = isNaN(xBase + wave) ? restX : (xBase + wave);
        v.y = isNaN(curY) ? restY : curY;
    }

    vfunc_modify_paint_volume(_pv) {
        return false;
    }

    destroy() {
        const actor = this.get_actor();
        if (actor) {
            try {
                actor.remove_effect(this);
            } catch (_e) {}
        }
    }
});

export class ElementsAnimationController {
    constructor(params = {}) {
        this.button = params.button;
        this.menu = params.menu;
        this.boxPointer = params.boxPointer;
        this.surface = params.surface ?? null;
        this.surfaceActor = params.surfaceActor ?? null;
        this.isOpening = params.isOpening ?? true;
        this.duration = params.duration ?? (this.isOpening ? CC_LAMP_DURATION_OPEN : CC_LAMP_DURATION_CLOSE);
        this.onComplete = params.onComplete ?? null;

        this.timeline = null;
        this.effects = [];
        this._newFrameId = null;
        this._completedId = null;

        this._setup();
    }

    _setup() {
        if (!this.button || !this.boxPointer) return;


        const items = [];
        const grid = this.menu?._grid;
        if (grid) {
            for (const c of grid.get_children()) {
                if (!c || !c.visible) continue;
                if (grid.layout_manager?._placeholderActor && c === grid.layout_manager._placeholderActor)
                    continue;
                const [w, h] = c.get_size();
                if (w <= 0 && h <= 0) {
                    try {
                        const [, , natW, natH] = c.get_preferred_size();
                        if ((natW || 0) <= 0 && (natH || 0) <= 0) continue;
                    } catch (_e) {
                        continue;
                    }
                }
                items.push(c);
            }
        }
        if (this.menu?.box) {
            for (const c of this.menu.box.get_children()) {
                if (!c || !c.visible || c === grid) continue;
                items.push(c);
            }
        }

        if (items.length === 0) return;


        let btnCenterX = 0;
        let btnCenterY = 0;
        try {
            const [btnStageX, btnStageY] = this.button.get_transformed_position();
            const [btnW, btnH] = this.button.get_transformed_size();
            btnCenterX = btnStageX + (btnW || 34) / 2;
            btnCenterY = btnStageY + (btnH || 28) / 2;
        } catch (_e) {
            const monitor = Main.layoutManager.primaryMonitor;
            btnCenterX = monitor ? (monitor.x + monitor.width - 30) : 1890;
            btnCenterY = 16;
        }

        let [bpStageX, bpStageY] = [0, 0];
        try {
            [bpStageX, bpStageY] = this.boxPointer.get_transformed_position();
        } catch (_e) {}

        for (const item of items) {
            let [itemStageX, itemStageY] = [0, 0];
            try {
                [itemStageX, itemStageY] = item.get_transformed_position();
            } catch (_e) {}

            let [itemW, itemH] = item.get_transformed_size();
            if (itemW <= 0 || itemH <= 0) {
                try {
                    const [, , natW, natH] = item.get_preferred_size();
                    if (itemW <= 0) itemW = natW;
                    if (itemH <= 0) itemH = natH;
                } catch (_e) {}
            }
            itemW = Math.max(20, itemW || 100);
            itemH = Math.max(20, itemH || 40);

            if (isNaN(itemStageX) || itemStageX <= 0) {
                itemStageX = (bpStageX || 0) + item.x;
                itemStageY = (bpStageY || 0) + item.y;
            }

            const targetX = btnCenterX - itemStageX;
            const targetY = btnCenterY - itemStageY;

            try {
                const effect = new ItemMagicLampEffect({
                    targetX,
                    targetY,
                    isOpening: this.isOpening,
                    itemW,
                    itemH,
                });

                item.add_effect_with_name('cc-item-lamp-effect', effect);
                this.effects.push({ item, effect });
            } catch (e) {
                console.error(`[MenuBar] Error attaching item lamp effect: ${e}`);
            }
        }

        this.timeline = new Clutter.Timeline({
            actor: this.boxPointer,
            duration: this.duration,
        });

        this._newFrameId = this.timeline.connect('new-frame', () => this._onTick());
        this._completedId = this.timeline.connect('completed', () => this._onCompleted());

        this._onTick();
        this.timeline.start();
    }

    _onTick() {
        if (!this.timeline) return;

        const t = this.timeline.get_progress();
        const clampedT = Math.max(0, Math.min(1, t));


        const t2 = clampedT * clampedT;
        const t3 = t2 * clampedT;
        const t4 = t3 * clampedT;
        const easedT = 6 * t2 - 8 * t3 + 3 * t4;

        const pY = this.isOpening ? easedT : (1.0 - easedT);


        let pxNorm = 0;
        if (t <= 1 / 3) {
            pxNorm = 0;
        } else if (t >= 2 / 3) {
            pxNorm = 1.0;
        } else {
            const u = (t - 1 / 3) * 3;
            pxNorm = (1.0 - Math.cos(u * Math.PI)) / 2.0;
        }
        const pX = this.isOpening ? pxNorm : (1.0 - pxNorm);


        const bgAlpha = this.isOpening
            ? Math.sin((easedT * Math.PI) / 2)
            : Math.pow(1.0 - easedT, 1.2);
        const bgOpacity = Math.round(bgAlpha * 255);

        if (this.surface) {
            try { this.surface.update_surface_opacity(bgOpacity); } catch (_e) {}
        }
        if (this.surfaceActor) {
            this.surfaceActor.opacity = bgOpacity;
        }


        for (const { effect } of this.effects) {
            effect.updateProgress(pY, pX);
        }
    }

    _onCompleted() {
        const onComplete = this.onComplete;
        this.destroy();
        if (onComplete)
            onComplete();
    }

    destroy() {
        if (this.timeline) {
            if (this._newFrameId) {
                this.timeline.disconnect(this._newFrameId);
                this._newFrameId = null;
            }
            if (this._completedId) {
                this.timeline.disconnect(this._completedId);
                this._completedId = null;
            }
            this.timeline.stop();
            this.timeline = null;
        }

        for (const { item, effect } of this.effects) {
            try {
                item.remove_effect_by_name('cc-item-lamp-effect');
                effect.destroy();
            } catch (_e) {}
            try {
                item.opacity = 255;
            } catch (_e) {}
        }
        this.effects = [];
    }
}

class MenuHoverTracker {
    constructor(menu) {
        this._menu = menu;
        this._pill = null;
        this._itemSignals = [];
        this._hideTimeoutId = 0;
        this._activeItem = null;

        if (menu && menu.box) {
            this._setup();
        }
    }

    _setup() {
        this._menu.connectObject('open-state-changed', (_m, open) => {
            if (open) {
                this._ensurePill();
                this._updateItems();
            } else {
                this._hidePill(true);
            }
        }, this);

        if (this._menu.box) {
            this._menu.box.add_style_class_name('mac-menu-hover-glide-active');
            this._menu.box.connectObject(
                'child-added', () => this._updateItems(),
                'child-removed', () => this._updateItems(),
                this
            );
        }

        if (this._menu.isOpen) {
            this._ensurePill();
            this._updateItems();
        }
    }

    _ensurePill() {
        const hoverBg = 'rgba(255, 255, 255, 0.16)';
        if (this._pill && this._pill.get_parent()) {
            this._pill.style = `background-color: ${hoverBg} !important; border-radius: 8px !important; box-shadow: none !important;`;
            return;
        }
        const box = this._menu.box;
        const parent = box ? box.get_parent() : null;
        if (!parent) return;

        for (const c of parent.get_children()) {
            if (c !== this._pill && c.name === 'mac-menu-hover-pill') {
                try { c.destroy(); } catch (_) {}
            }
        }

        this._pill = new St.Widget({
            name: 'mac-menu-hover-pill',
            style_class: 'mac-menu-hover-pill',
            style: `background-color: ${hoverBg} !important; border-radius: 8px !important; box-shadow: none !important;`,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.START,
            x_expand: false,
            y_expand: false,
            opacity: 0,
            reactive: false,
        });
        try {
            parent.insert_child_below(this._pill, box);
        } catch (_e) {
            try { parent.add_child(this._pill); } catch (_e2) {}
        }
    }

    _updateItems() {
        this._cleanupItemSignals();
        const box = this._menu.box;
        if (!box) return;

        const children = box.get_children();
        for (const child of children) {
            if (!child || !child.reactive || child.sensitive === false) continue;
            if (child.has_style_class_name && (
                child.has_style_class_name('popup-separator-menu-item') ||
                child.has_style_class_name('appmenu-separator-menu-item') ||
                child.has_style_class_name('popup-inactive-menu-item') ||
                child.has_style_class_name('popup-sub-menu') ||
                child.has_style_class_name('mac-menu-section-label') ||
                child.has_style_class_name('mac-menu-hover-pill')
            )) continue;

            if (child.menu && !child.menu._hasHoverTracker && child.menu.box) {
                child.menu._hasHoverTracker = true;
                new MenuHoverTracker(child.menu);
            }

            const hoverId = child.connect('notify::hover', () => this._onItemState(child));
            const activeId = child.connect('notify::active', () => this._onItemState(child));
            this._itemSignals.push({ actor: child, id: hoverId });
            this._itemSignals.push({ actor: child, id: activeId });
        }
    }

    _onItemState(child) {
        if (child.hover || child.active) {
            if (this._hideTimeoutId) {
                GLib.source_remove(this._hideTimeoutId);
                this._hideTimeoutId = 0;
            }
            this._glideTo(child);
        } else {
            if (!this._hideTimeoutId) {
                this._hideTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => {
                    this._hideTimeoutId = 0;
                    const box = this._menu.box;
                    const anyActive = box && box.get_children().some(c => c && c.reactive && (c.hover || c.active));
                    if (!anyActive) {
                        this._hidePill(false);
                    }
                    return GLib.SOURCE_REMOVE;
                });
            }
        }
    }

    _glideTo(child) {
        if (!child.visible || !child.get_stage()) return;
        this._ensurePill();
        if (!this._pill) return;
        const parent = this._menu.box?.get_parent();
        if (!parent || !parent.get_stage()) return;

        try {
            const [px, py] = parent.get_transformed_position();
            const [cx, cy] = child.get_transformed_position();
            if (isNaN(cx) || isNaN(cy) || isNaN(px) || isNaN(py)) return;

            const ab = child.get_allocation_box ? child.get_allocation_box() : null;
            let w = (ab && ab.x2 > ab.x1) ? (ab.x2 - ab.x1) : child.width;
            let h = (ab && ab.y2 > ab.y1) ? (ab.y2 - ab.y1) : child.height;
            if (w <= 0 || h <= 0) return;


            const pillAb = this._pill.get_allocation_box ? this._pill.get_allocation_box() : null;
            const originX = (pillAb && pillAb.x2 >= pillAb.x1) ? pillAb.x1 : 0;
            const originY = (pillAb && pillAb.y2 >= pillAb.y1) ? pillAb.y1 : 0;

            const tx = (cx - px) - originX;
            const ty = (cy - py) - originY;

            this._activeItem = child;
            this._pill.remove_all_transitions();

            if (this._pill.opacity === 0) {
                this._pill.translation_x = tx;
                this._pill.translation_y = ty;
                this._pill.width = w;
                this._pill.height = h;
                this._pill.scale_x = 0.95;
                this._pill.scale_y = 0.95;
                this._pill.ease({
                    opacity: 255,
                    scale_x: 1.0,
                    scale_y: 1.0,
                    duration: 100,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            } else {
                this._pill.ease({
                    translation_x: tx,
                    translation_y: ty,
                    width: w,
                    height: h,
                    opacity: 255,
                    scale_x: 1.0,
                    scale_y: 1.0,
                    duration: 130,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            }
        } catch (_e) {}
    }

    _hidePill(immediate = false) {
        this._activeItem = null;
        if (this._hideTimeoutId) {
            GLib.source_remove(this._hideTimeoutId);
            this._hideTimeoutId = 0;
        }
        if (!this._pill) return;
        this._pill.remove_all_transitions();
        if (immediate) {
            this._pill.opacity = 0;
        } else {
            this._pill.ease({
                opacity: 0,
                duration: 120,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }

        if (this._menu.box) {
            for (const c of this._menu.box.get_children()) {
                if (c && c.remove_style_pseudo_class) {
                    c.remove_style_pseudo_class('selected');
                    c.remove_style_pseudo_class('active');
                    c.remove_style_pseudo_class('focus');
                }
            }
        }
    }

    _cleanupItemSignals() {
        for (const s of this._itemSignals) {
            try { s.actor.disconnect(s.id); } catch (_) {}
        }
        this._itemSignals = [];
    }

    destroy() {
        try { this._cleanupItemSignals(); } catch (_) {}
        if (this._hideTimeoutId) {
            try { GLib.source_remove(this._hideTimeoutId); } catch (_) {}
            this._hideTimeoutId = 0;
        }
        if (this._pill) {
            try { this._pill.destroy(); } catch (_) {}
            this._pill = null;
        }
        try {
            if (this._menu) {
                delete this._menu._macHoverTracker;
                delete this._menu._hasHoverTracker;
                if (this._menu.box) {
                    this._menu.box.remove_style_class_name('mac-menu-hover-glide-active');
                    this._menu.box.disconnectObject(this);
                }
            }
        } catch (_) {}
        try { this._menu?.disconnectObject(this); } catch (_) {}
    }
}

function sanitizeQuickSettings(qs) {
    if (!qs) return;
    try {
        const grid = qs.menu?._grid;
        if (grid) {
            grid.visible = false;
            grid.hide();
            grid.style = 'margin: 0 !important; padding: 0 !important; width: 0px !important; min-width: 0px !important; height: 0px !important; min-height: 0px !important;';
            for (const child of grid.get_children()) {
                if (!child) continue;
                try {
                    if (Object.prototype.toString.call(child).includes('DISPOSED')) {
                        grid.remove_child(child);
                        continue;
                    }
                    if (child.has_style_class_name && child.has_style_class_name('quick-settings-system-item')) {
                        if (child._powerToggle) {
                            try {
                                if (Object.prototype.toString.call(child._powerToggle).includes('DISPOSED')) {
                                    child._powerToggle = {
                                        set: () => {},
                                        destroy: () => {},
                                        visible: false,
                                        reactive: false,
                                        add_style_class_name: () => {},
                                        remove_style_class_name: () => {},
                                        bind_property: () => ({ unbind: () => {} }),
                                        connect: () => 0,
                                        connectObject: () => {},
                                        disconnect: () => {},
                                        disconnectObject: () => {}
                                    };
                                }
                            } catch (_) {
                                child._powerToggle = {
                                    set: () => {},
                                    destroy: () => {},
                                    visible: false,
                                    reactive: false,
                                    add_style_class_name: () => {},
                                    remove_style_class_name: () => {},
                                    bind_property: () => ({ unbind: () => {} }),
                                    connect: () => 0,
                                    connectObject: () => {},
                                    disconnect: () => {},
                                    disconnectObject: () => {}
                                };
                            }
                        }
                    }
                } catch (_) {}
            }
        }
        if (qs._system) {
            try {
                if (qs._system._systemItem?._powerToggle && Object.prototype.toString.call(qs._system._systemItem._powerToggle).includes('DISPOSED')) {
                    qs._system._systemItem._powerToggle = {
                        set: () => {},
                        destroy: () => {},
                        visible: false,
                        reactive: false,
                        add_style_class_name: () => {},
                        remove_style_class_name: () => {},
                        bind_property: () => ({ unbind: () => {} }),
                        connect: () => 0,
                        connectObject: () => {},
                        disconnect: () => {},
                        disconnectObject: () => {}
                    };
                }
            } catch (_) {}
        }
    } catch (_) {}
}

function sanitizeDateMenu(dm) {
    if (!dm) return;
    try {
        if (dm._eventsItem) {
            try {
                if (Object.prototype.toString.call(dm._eventsItem).includes('DISPOSED')) {
                    dm._eventsItem = { setDate: () => {}, setEventSource: () => {}, destroy: () => {}, visible: false };
                }
            } catch (_) {
                dm._eventsItem = { setDate: () => {}, setEventSource: () => {}, destroy: () => {}, visible: false };
            }
        }
        if (dm._clocksItem) {
            try {
                if (Object.prototype.toString.call(dm._clocksItem).includes('DISPOSED')) {
                    dm._clocksItem = { setDate: () => {}, destroy: () => {}, visible: false };
                }
            } catch (_) {
                dm._clocksItem = { setDate: () => {}, destroy: () => {}, visible: false };
            }
        }
        if (dm._weatherItem) {
            try {
                if (Object.prototype.toString.call(dm._weatherItem).includes('DISPOSED')) {
                    dm._weatherItem = { setDate: () => {}, destroy: () => {}, visible: false };
                }
            } catch (_) {
                dm._weatherItem = { setDate: () => {}, destroy: () => {}, visible: false };
            }
        }
        if (dm._calendar) {
            try {
                if (Object.prototype.toString.call(dm._calendar).includes('DISPOSED')) {
                    dm._calendar = { setDate: () => {}, updateTimeZone: () => {}, destroy: () => {}, visible: false, connect: () => 0 };
                }
            } catch (_) {
                dm._calendar = { setDate: () => {}, updateTimeZone: () => {}, destroy: () => {}, visible: false, connect: () => 0 };
            }
        }
        if (dm._date) {
            try {
                if (Object.prototype.toString.call(dm._date).includes('DISPOSED')) {
                    dm._date = { setDate: () => {}, destroy: () => {}, visible: false };
                }
            } catch (_) {
                dm._date = { setDate: () => {}, destroy: () => {}, visible: false };
            }
        }
    } catch (_) {}
}




export const MenuBarController = class MenuBarController {
    constructor(connections, settings, effects_manager, popupBlur = null) {
        this.connections = connections;
        this.settings = settings;
        this.effects_manager = effects_manager;
        this.popupBlur = popupBlur;
        this.enabled = false;
        this._origDateMenuParent = null;
        this._origIndicatorsParent = null;
        this._origQsReposition = null;
        this._origQsOpen = null;
        this._origQsClose = null;
        this._activeLampOpenEffect = null;
        this._activeLampCloseEffect = null;
        this._activeSurfaceLampEffect = null;
        this._activeElementsController = null;
        this._waiting_startup = false;

        this._wifiButton = null;
        this._bluetoothButton = null;
        this._volumeButton = null;
        this._batteryWidget = null;
        this._privacyIndicator = null;
        this._ccIcon = null;
        this._childAddedId = null;
        this._stylingMonitor = null;
        this._notifCenterActor = null;
        this._notifCenterLabel = null;
        this._notifCenterOpen = false;
        this._isNotifCenterClosing = false;
        this._notifOutsideClickId = null;
        this._notifEscapeKeyId = null;
        this._macInputSwitcher = null;
    }

    _getControlCenterAnimationMode() {
        try {
            const confFile = Gio.File.new_for_path(GLib.build_filenamev([
                GLib.get_user_config_dir(), 'mac-styling', 'control-center-animation.json'
            ]));
            if (confFile.query_exists(null)) {
                const [ok, bytes] = confFile.load_contents(null);
                if (ok) {
                    const decoder = new TextDecoder('utf-8');
                    const text = decoder.decode(bytes);
                    const data = JSON.parse(text);
                    if (data.mode === 'elements' || data.mode === 'window')
                        return data.mode;
                }
            }
        } catch (_e) {}

        return 'window';
    }

    _setupLaunchpadHandler() {
        try {
            const toggleLaunchpad = () => {
                const now = Date.now();
                if (globalThis._lastLaunchpadToggle && (now - globalThis._lastLaunchpadToggle < 300)) {
                    return;
                }
                globalThis._lastLaunchpadToggle = now;
                if (typeof globalThis.toggleMacApplications === 'function') {
                    globalThis.toggleMacApplications();
                } else if (typeof globalThis._macSpotlightToggle === 'function') {
                    globalThis._macSpotlightToggle('apps');
                } else {
                    const extHome = GLib.get_home_dir();
                    import(`file://${extHome}/.local/share/gnome-shell/extensions/appmenu@ChathurangaBW.github.io/searchDialog.js`)
                        .then(mod => mod.toggleSearchDialog('apps'))
                        .catch(() => {
                            if (Main.overview.visible) Main.overview.hide();
                            else Main.overview.showApps();
                        });
                }
            };

            if (!Shell.App.prototype._origActivate) {
                Shell.App.prototype._origActivate = Shell.App.prototype.activate;
                Shell.App.prototype.activate = function(...args) {
                    if (this.get_id() === 'launchpad.desktop') {
                        toggleLaunchpad();
                        return;
                    }
                    return Shell.App.prototype._origActivate.apply(this, args);
                };
            }

            const hookDockIconProto = (proto) => {
                if (!proto || proto._origDockActivate) return;
                proto._origDockActivate = proto._activate;
                proto._activate = function(params) {
                    if (this.app?.get_id() === 'launchpad.desktop') {
                        toggleLaunchpad();
                        return;
                    }
                    return proto._origDockActivate.call(this, params);
                };
            };

            const findAndHookDock = () => {
                try {
                    const dock = Main.layoutManager.uiGroup.get_children().find(c => c.constructor.name === 'DashToDock');
                    const box = (dock?.dash?._boxContainer || dock?.dash?._box)?.get_children?.()?.[0];
                    const item = box?.get_children?.()?.find(c => (c.app?.get_id?.() || c.child?.app?.get_id?.()) === 'launchpad.desktop' || c.child?.app || c.app);
                    const icon = item?.child || item;
                    if (icon) {
                        let cur = Object.getPrototypeOf(icon);
                        while (cur && cur !== Object.prototype) {
                            if (typeof cur._activate === 'function') {
                                hookDockIconProto(cur);
                            }
                            cur = Object.getPrototypeOf(cur);
                        }
                    }
                } catch (_err) {}
            };

            findAndHookDock();

            try {
                const extHome = GLib.get_home_dir();
                import(`file://${extHome}/.local/share/gnome-shell/extensions/dash-to-dock@micxgx.gmail.com/appIcons.js`)
                    .then(mod => {
                        if (mod?.DockAbstractAppIcon?.prototype) {
                            hookDockIconProto(mod.DockAbstractAppIcon.prototype);
                        }
                        if (mod?.DockAppIcon?.prototype) {
                            hookDockIconProto(mod.DockAppIcon.prototype);
                        }
                    }).catch(() => {});
            } catch (_err) {}

            try {
                import('resource:///org/gnome/shell/ui/appFavorites.js').then(({ getAppFavorites }) => {
                    const favs = getAppFavorites();
                    if (favs) {
                        const proto = Object.getPrototypeOf(favs);
                        favs.removeFavorite = function(appId) {
                            if (appId === 'launchpad.desktop') return;
                            return proto.removeFavorite.call(this, appId);
                        };

                        favs.moveFavoriteToPos = function(appId, pos) {
                            globalThis._isMovingFavorite = true;
                            try {
                                return proto.moveFavoriteToPos.call(this, appId, pos);
                            } finally {
                                globalThis._isMovingFavorite = false;
                            }
                        };
                    }
                }).catch(() => {});
            } catch (_err) {}

            GLib.timeout_add(GLib.PRIORITY_LOW, 2000, () => {
                findAndHookDock();
                return GLib.SOURCE_REMOVE;
            });
        } catch (e) {
            console.error('[MenuBar] Launchpad activate hook error:', e);
        }
    }

    _setupStylingMonitor() {
        try {
            const confDir = GLib.build_filenamev([GLib.get_user_config_dir(), 'mac-styling']);
            GLib.mkdir_with_parents(confDir, 0o755);
            const confPath = GLib.build_filenamev([confDir, 'styling.json']);
            const confFile = Gio.File.new_for_path(confPath);

            this._applyStylingRealtime();

            this._stylingMonitor = confFile.monitor_file(Gio.FileMonitorFlags.NONE, null);
            this._stylingMonitor.connect('changed', (_m, _f, _of, eventType) => {
                if (eventType === Gio.FileMonitorEvent.CHANGES_DONE_HINT ||
                    eventType === Gio.FileMonitorEvent.CHANGED ||
                    eventType === Gio.FileMonitorEvent.CREATED) {
                    this._applyStylingRealtime();
                }
            });

                    } catch (e) {
            console.error('[MenuBarController] Error setting up styling monitor:', e);
        }
    }

    _applyStylingRealtime() {
        try {
            const confPath = GLib.build_filenamev([
                GLib.get_user_config_dir(), 'mac-styling', 'styling.json'
            ]);
            const confFile = Gio.File.new_for_path(confPath);
            if (!confFile.query_exists(null))
                return;

            const [ok, bytes] = confFile.load_contents(null);
            if (!ok) return;

            let text = new TextDecoder('utf-8').decode(bytes);
            text = text.replace(/:\s*(\d+),(\d+)/g, ': $1.$2');
            const data = JSON.parse(text);


            if (typeof data.panel_tint === 'number' && Main.panel) {
                if (data.panel_tint <= 0.001) {
                    Main.panel.set_style('background-color: transparent !important; background: transparent !important; background-gradient-start: transparent !important; background-gradient-end: transparent !important;');
                } else {
                    Main.panel.set_style(`background-color: transparent !important; background-gradient-direction: vertical !important; background-gradient-start: rgba(0, 0, 0, ${data.panel_tint.toFixed(2)}) !important; background-gradient-end: rgba(0, 0, 0, 0.0) !important;`);
                }
            }


            const dTint = (typeof data.dock_tint === 'number') ? data.dock_tint : 0.10;
            const dRad = (typeof data.dock_radius === 'number') ? data.dock_radius : 28;
            this._updateDockRealtime(dTint, dRad);


            const nTint = (typeof data.notif_tint === 'number') ? data.notif_tint : 0.15;
            const nRad = (typeof data.notif_radius === 'number') ? data.notif_radius : 18;
            this._updateNotifRealtime(nTint, nRad);


            const pTint = (typeof data.popup_tint === 'number') ? data.popup_tint : 0.10;
            const pRad = (typeof data.popup_radius === 'number') ? data.popup_radius : 14;
            this._updatePopupRealtime(pTint, pRad);


            this._patchAppIndicatorClickDelay();


            this._setupOverviewMenuBarAnimation();
        } catch (e) {
            console.error('[MenuBarController] Error applying realtime styling:', e);
        }
    }

    _setupOverviewMenuBarAnimation() {



    }

    _updatePopupRealtime(tint, radius = 20) {
        try {
            const style = `background-color: transparent !important; background: transparent !important; background-image: none !important; border: none !important; box-shadow: none !important; min-width: 140px !important; max-width: 480px !important; width: auto !important;`;
            const found = [];
            const walk = (actor) => {
                if (!actor) return;
                if (actor.has_style_class_name && actor.has_style_class_name('popup-menu-content') && !actor.has_style_class_name('quick-settings')) {
                    found.push(actor);
                }
                if (actor.get_children) {
                    const ch = actor.get_children();
                    for (let i = 0; i < ch.length; i++) walk(ch[i]);
                }
            };
            walk(Main.uiGroup);
            for (const menu of found) {
                menu.set_style(style);
            }
        } catch (e) {
            console.error('[MenuBarController] Error updating popup realtime:', e);
        }
    }

    _patchAppIndicatorClickDelay() {
        try {
            const patchProto = (proto) => {
                if (!proto || proto._macInstantClickPatched) return;
                proto._macInstantClickPatched = true;
                proto._waitForDoubleClick = async function() {
                    this.menu?.toggle();
                };
                const origBtn = proto.vfunc_button_press_event;
                proto.vfunc_button_press_event = function(event) {
                    if (this._waitDoubleClickPromise) {
                        try { this._waitDoubleClickPromise.cancel(); } catch (_) {}
                    }
                    if (event.get_button() === 2) {
                        if (Main.panel?.menuManager?.activeMenu)
                            Main.panel.menuManager._closeMenu(true, Main.panel.menuManager.activeMenu);
                        this._indicator?.secondaryActivate(event.get_time(), ...event.get_coords());
                        return 1;
                    }
                    if (event.get_button() === 3 || (event.get_button() === 1 && this.menu?.numMenuItems > 0)) {
                        this.menu?.toggle();
                        return 1;
                    }
                    return origBtn ? origBtn.call(this, event) : 0;
                };
            };

            const patchChild = (child) => {
                if (!child) return;
                const fc = child.get_first_child ? child.get_first_child() : null;
                const d = (fc && fc._delegate) || child._delegate;
                if (d && d.constructor && d.constructor.name === 'IndicatorStatusIcon') {
                    patchProto(Object.getPrototypeOf(d));
                }
            };

            if (Main.panel?._rightBox) {
                for (const child of Main.panel._rightBox.get_children()) {
                    patchChild(child);
                }
                if (!this._appIndicatorAddedSig) {
                    this._appIndicatorAddedSig = Main.panel._rightBox.connect('child-added', (_box, child) => {
                        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                            patchChild(child);
                            return GLib.SOURCE_REMOVE;
                        });
                    });
                }
            }

            try {
                const ext = Main.extensionManager?.lookup('ubuntu-appindicators@ubuntu.com');
                const uri = ext?.dir ? (ext.dir.get_uri() + '/indicatorStatusIcon.js') : 'file:///usr/share/gnome-shell/extensions/ubuntu-appindicators@ubuntu.com/indicatorStatusIcon.js';
                import(uri).then(mod => {
                    if (mod?.IndicatorStatusIcon?.prototype) {
                        patchProto(mod.IndicatorStatusIcon.prototype);
                    }
                }).catch(() => {});
            } catch (_) {}
        } catch (e) {
            console.error('[MenuBarController] Error patching AppIndicator delay:', e);
        }
    }

    _updateDockRealtime(tint, radius) {
        try {
            const style = 'background-color: transparent !important; background: transparent !important; border: none !important; box-shadow: none !important;';
            const found = [];
            const walk = (actor) => {
                if (!actor) return;
                if (actor.has_style_class_name && actor.has_style_class_name('dash-background')) {
                    found.push(actor);
                }
                if (actor.get_children) {
                    const ch = actor.get_children();
                    for (let i = 0; i < ch.length; i++) walk(ch[i]);
                }
            };
            walk(Main.uiGroup);
            for (const bg of found) {
                bg.set_style(style);
                bg.opacity = 0;
                bg.visible = true;
            }
        } catch (e) {
            console.error('[MenuBarController] Error updating dock realtime:', e);
        }
    }

    _updateNotifRealtime(tint = 0.20, radius = 18) {
        try {
            if (typeof globalThis._macSyncNotificationStyling === 'function') {
                globalThis._macSyncNotificationStyling();
            }
            const style = (typeof globalThis._macGetNotifCardStyle === 'function')
                ? globalThis._macGetNotifCardStyle()
                : `background-color: rgba(25, 28, 35, ${(tint * 0.40).toFixed(2)}) !important; border: 1px solid rgba(255, 255, 255, 0.16) !important; border-top: 1px solid rgba(255, 255, 255, 0.22) !important; border-radius: ${radius}px !important; box-shadow: 0 4px 14px rgba(0, 0, 0, 0.25) !important; padding: 0 !important;`;
            const found = [];
            const walk = (actor) => {
                if (!actor) return;
                if (actor.has_style_class_name && (
                    actor.has_style_class_name('mac-notification-banner') ||
                    actor.has_style_class_name('notification-banner')
                )) {
                    found.push(actor);
                }
                if (actor.get_children) {
                    const ch = actor.get_children();
                    for (let i = 0; i < ch.length; i++) walk(ch[i]);
                }
            };
            walk(Main.uiGroup);
            for (const banner of found) {
                banner.set_style(style);
            }
            if (this._notifGlass && !this._notifGlass.is_finalized?.()) {
                const { tintVal, tintStrength, blurRadius } = this._getNotifThemeParams();
                this._notifGlass.setTintStrength(tintStrength);
                this._notifGlass.setTintColor(tintVal, tintVal, tintVal);
                this._notifGlass.setBrightness(1.0);
                this._notifGlass.setIsDock(false);
                this._notifGlass.setCornerRadius(radius);
                if (blurRadius) this._notifGlass.setBlurRadius(blurRadius);
            }
        } catch (e) {
            console.error('[MenuBarController] Error updating notif realtime:', e);
        }
    }

    _getCcBlurSurface() {
        return null;
    }

    _getCcBlurActor() {
        if (!this._ccBackdropBlur) {
            this._ccBackdropBlur = new MacFeatheredBackdropBlur('mac-control-center-feathered-blur');
            const qsMenuActor = Main.panel?.statusArea?.quickSettings?.menu?.actor;
            if (qsMenuActor) {
                Main.layoutManager.uiGroup.insert_child_below(this._ccBackdropBlur.actor, qsMenuActor);
            } else {
                Main.layoutManager.uiGroup.add_child(this._ccBackdropBlur.actor);
            }
        }
        return this._ccBackdropBlur.actor;
    }

    _syncCcBackdropBlur() {
        if (!this._ccBackdropBlur) {
            this._getCcBlurActor();
        }
        if (!this._ccBackdropBlur) return;
        const bp = Main.panel?.statusArea?.quickSettings?.menu?._boxPointer;
        if (!bp || bp.is_finalized?.()) return;

        const bpW = bp.width || (bp.get_transformed_size ? bp.get_transformed_size()[0] : 358);
        const bpH = bp.height || (bp.get_transformed_size ? bp.get_transformed_size()[1] : 418);
        const bpX = Number.isFinite(bp.x) ? bp.x : (bp.get_transformed_position ? bp.get_transformed_position()[0] - (bp.translation_x || 0) : 1550);
        const bpY = Number.isFinite(bp.y) ? bp.y : (bp.get_transformed_position ? bp.get_transformed_position()[1] - (bp.translation_y || 0) : 34);
        if (bpW <= 0 || bpH <= 0 || !Number.isFinite(bpX) || !Number.isFinite(bpY)) return;

        this._ccBackdropBlur.updateGeometry(bpX, bpY, bpW, bpH);

        const qsMenuActor = Main.panel?.statusArea?.quickSettings?.menu?.actor;
        if (this._ccBackdropBlur.actor.get_parent() !== Main.layoutManager.uiGroup) {
            if (this._ccBackdropBlur.actor.get_parent()) {
                this._ccBackdropBlur.actor.get_parent().remove_child(this._ccBackdropBlur.actor);
            }
            if (qsMenuActor) {
                Main.layoutManager.uiGroup.insert_child_below(this._ccBackdropBlur.actor, qsMenuActor);
            } else {
                Main.layoutManager.uiGroup.add_child(this._ccBackdropBlur.actor);
            }
        }
    }

    _getNotifBlurActor() {
        if (!this._notifBackdropBlur) {
            this._notifBackdropBlur = new MacFeatheredBackdropBlur('mac-notif-center-feathered-blur');
            if (this._notifCenterActor) {
                Main.layoutManager.uiGroup.insert_child_below(this._notifBackdropBlur.actor, this._notifCenterActor);
            } else {
                Main.layoutManager.uiGroup.add_child(this._notifBackdropBlur.actor);
            }
        }
        return this._notifBackdropBlur.actor;
    }

    _syncNotifBackdropBlur() {
        if (!this._notifBackdropBlur) {
            this._getNotifBlurActor();
        }
        if (!this._notifBackdropBlur || !this._notifCenterActor || this._notifCenterActor.is_finalized?.()) return;

        const cW = this._notifCenterActor.width || (this._notifCenterActor.get_transformed_size ? this._notifCenterActor.get_transformed_size()[0] : 460);
        const cH = this._notifCenterActor.height || (this._notifCenterActor.get_transformed_size ? this._notifCenterActor.get_transformed_size()[1] : 200);
        const cX = Number.isFinite(this._notifCenterActor.x) ? this._notifCenterActor.x : (this._notifCenterActor.get_transformed_position ? this._notifCenterActor.get_transformed_position()[0] - (this._notifCenterActor.translation_x || 0) : 1448);
        const cY = Number.isFinite(this._notifCenterActor.y) ? this._notifCenterActor.y : (this._notifCenterActor.get_transformed_position ? this._notifCenterActor.get_transformed_position()[1] - (this._notifCenterActor.translation_y || 0) : 40);
        if (cW <= 0 || cH <= 0 || !Number.isFinite(cX) || !Number.isFinite(cY)) return;

        this._notifBackdropBlur.updateGeometry(cX, cY, cW, cH);

        if (this._notifBackdropBlur.actor.get_parent() !== Main.layoutManager.uiGroup) {
            if (this._notifBackdropBlur.actor.get_parent()) {
                this._notifBackdropBlur.actor.get_parent().remove_child(this._notifBackdropBlur.actor);
            }
            Main.layoutManager.uiGroup.insert_child_below(this._notifBackdropBlur.actor, this._notifCenterActor);
        }
    }

    _removeStrayCcBlur(bp) {
        try {
            const qs = Main.panel?.statusArea?.quickSettings;
            if (!bp)
                bp = qs?.menu?._boxPointer;
            const menuActor = qs?.menu?.actor;

            const checkAndKill = (parent) => {
                if (!parent?.get_children) return;
                const children = parent.get_children();
                for (const child of children) {
                    if (child && (
                        child.name === 'bms-popup-blurred-widget' ||
                        (child.has_style_class_name && child.has_style_class_name('bms-popup-blurred-widget'))
                    )) {
                        let isCc = false;
                        if (bp && (child === bp || (bp.contains && bp.contains(child))))
                            isCc = true;
                        if (menuActor && (child === menuActor || (menuActor.contains && menuActor.contains(child))))
                            isCc = true;
                        if (!isCc && bp) {
                            try {
                                const bpExt = bp.get_transformed_extents ? bp.get_transformed_extents() : null;
                                const chExt = child.get_transformed_extents ? child.get_transformed_extents() : null;
                                if (bpExt && chExt) {
                                    if (Math.abs(chExt.x1 - bpExt.x1) < 30 && Math.abs(chExt.y1 - bpExt.y1) < 50)
                                        isCc = true;
                                }
                            } catch (_) {}
                        }
                        if (isCc) {
                            try {
                                parent.remove_child(child);
                                child.destroy();
                            } catch (_e) {}
                        }
                    }
                }
            };

            if (Main.uiGroup)
                checkAndKill(Main.uiGroup);
            if (bp?.get_parent())
                checkAndKill(bp.get_parent());
            if (menuActor?.get_parent())
                checkAndKill(menuActor.get_parent());
        } catch (_e) {}
    }

    _cleanupActiveEffects() {
        if (this._activeElementsController) {
            try { this._activeElementsController.destroy(); } catch (_e) {}
            this._activeElementsController = null;
        }
        if (this._activeLampOpenEffect) {
            try { this._activeLampOpenEffect.destroy(); } catch (_e) {}
            this._activeLampOpenEffect = null;
        }
        if (this._activeLampCloseEffect) {
            try { this._activeLampCloseEffect.destroy(); } catch (_e) {}
            this._activeLampCloseEffect = null;
        }
        if (this._activeSurfaceLampEffect) {
            try { this._activeSurfaceLampEffect.destroy(); } catch (_e) {}
            this._activeSurfaceLampEffect = null;
        }
        const bp = Main.panel?.statusArea?.quickSettings?.menu?._boxPointer;
        if (bp) {
            try { bp.remove_effect_by_name('cc-magic-lamp-effect'); } catch (_e) {}
        }
        const surfaceActor = this._getCcBlurActor();
        if (surfaceActor) {
            try { surfaceActor.remove_effect_by_name('cc-magic-lamp-surface-effect'); } catch (_e) {}
        }
    }

    async _ensureLiquidGlassLoaded() {
        try {
            const lgUuid = 'liquid-glass@thinkingcoding1231.gmail.com';
            // Pure blur / low-spec mode check: do not load or force-enable liquid-glass
            // when pure blur is enabled for older/integrated GPUs (e.g. Intel HD 520)
            const pureBlurUser = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_home_dir(), '.config', 'macW1Y', 'pure-blur']));
            const pureBlurSys = Gio.File.new_for_path('/etc/macW1Y/pure-blur');
            if (pureBlurUser.query_exists(null) || pureBlurSys.query_exists(null) || globalThis._macPureBlurMode) {
                console.log('[MenuBarController] Pure blur mode is active: skipping liquid-glass load');
                return;
            }

            try {
                const shellSettings = new Gio.Settings({ schema_id: 'org.gnome.shell' });
                const enabledExts = shellSettings.get_strv('enabled-extensions') || [];
                if (!enabledExts.includes(lgUuid)) {
                    console.log('[MenuBarController] liquid-glass is not enabled in GNOME Shell: skipping auto-enable');
                    return;
                }
            } catch (_) {}

            if (Main.extensionManager) {
                let ext = Main.extensionManager.lookup(lgUuid);
                if (!ext) {
                    const dir = Gio.File.new_for_path(GLib.build_filenamev([global.userdatadir, 'extensions', lgUuid]));
                    if (dir.query_exists(null)) {
                        ext = Main.extensionManager.createExtensionObject(lgUuid, dir, 1);
                        await Main.extensionManager.loadExtension(ext);
                        console.log('[MenuBarController] Successfully dynamically loaded liquid-glass extension!');
                    }
                }
                ext = Main.extensionManager.lookup(lgUuid);
                if (ext && ext.state !== 1) {
                    await Main.extensionManager._callExtensionEnable(lgUuid);
                    console.log('[MenuBarController] Successfully enabled liquid-glass extension!');
                }
            }


            try {
                const schemaDir = Gio.File.new_for_path(GLib.build_filenamev([global.userdatadir, 'extensions', lgUuid, 'schemas']));
                if (schemaDir.query_exists(null)) {
                    const schemaSource = Gio.SettingsSchemaSource.new_from_directory(schemaDir.get_path(), Gio.SettingsSchemaSource.get_default(), false);
                    const schema = schemaSource.lookup(lgUuid, true);
                    if (schema) {
                        const lgSettings = new Gio.Settings({ settings_schema: schema });
                        lgSettings.set_string('panel-menu-tint-color', '#000000');
                        lgSettings.set_double('panel-menu-tint-strength', 0.08);
                        lgSettings.set_double('panel-menu-brightness', 1.0);
                        lgSettings.set_int('panel-menu-blur-radius', 20);
                        lgSettings.set_string('menu-tint-color', '#000000');
                        lgSettings.set_double('menu-tint-strength', 0.08);
                        lgSettings.set_double('menu-brightness', 1.0);
                        lgSettings.set_int('menu-blur-radius', 20);
                    }
                }
            } catch (err) {
                console.error('[MenuBarController] Error configuring liquid-glass panel-menu settings:', err);
            }
        } catch (e) {
            console.error('[MenuBarController] Error dynamically loading/enabling liquid-glass:', e);
        }
    }

    enable() {
        if (this.enabled)
            return;

        const dateMenu = Main.panel?.statusArea?.dateMenu;
        const quickSettings = Main.panel?.statusArea?.quickSettings;

        if (!dateMenu?.container || !quickSettings?.container) {
            if (!this._waiting_startup) {
                this._waiting_startup = true;
                this.connections.connect(Main.layoutManager, 'startup-complete', () => {
                    this._waiting_startup = false;
                    this.enable();
                });
            }
            return;
        }

        this.enabled = true;
        globalThis._macNotificationCenter = this;


        this._setupStylingMonitor();


        this._setupLaunchpadHandler();


        try {
            this._macInputSwitcher = new MacInputSwitcher();
            this._macInputSwitcher.enable().catch(e => {
                console.error('[MenuBar] MacInputSwitcher enable promise error:', e);
            });
        } catch (e) {
            console.error('[MenuBar] MacInputSwitcher enable error:', e);
        }


        this._ensureLiquidGlassLoaded();


        this._setupControlCenterButton(quickSettings);


        this._hideUserSwitcher();


        ['macPrivacy', 'macWifi', 'macBluetooth', 'macVolume', 'macBattery'].forEach(role => {
            const ind = Main.panel.statusArea[role];
            if (ind) {
                try { ind.destroy(); } catch (_e) {}
                delete Main.panel.statusArea[role];
            }
        });


        this._batteryWidget = new BatteryWidget();
        this._volumeButton = new VolumeButton();
        this._bluetoothButton = new BluetoothButton();
        this._wifiButton = new WifiButton();
        this._privacyIndicator = new PrivacyIndicator();

        Main.panel.addToStatusArea('macPrivacy', this._privacyIndicator, 0, 'right');
        Main.panel.addToStatusArea('macWifi', this._wifiButton, 1, 'right');
        Main.panel.addToStatusArea('macBluetooth', this._bluetoothButton, 2, 'right');
        Main.panel.addToStatusArea('macVolume', this._volumeButton, 3, 'right');
        Main.panel.addToStatusArea('macBattery', this._batteryWidget, 4, 'right');


        if (this._wifiButton?.container) this._wifiButton.container.visible = false;
        if (this._bluetoothButton?.container) this._bluetoothButton.container.visible = false;
        if (this._volumeButton?.container) this._volumeButton.container.visible = false;


        this._applyDateMenu(dateMenu);


        this._reorderRightBox();
        globalThis._macMenuBarReady = true;


        this._setupMenuHoverGlide();


        this._setupKeyboardMenu();


        if (Main.panel?._rightBox) {
            this._childAddedId = Main.panel._rightBox.connect('child-added', () => {
                if (this.enabled)
                    this._scheduleReorder();
            });
        }


        this._setupMenubarActorAnimations();
    }

    _setupKeyboardMenu() {
        try {
            let kb = Main.panel.statusArea?.keyboard;
            if (!kb || !kb.menu) {
                const bins = Main.panel._rightBox ? Main.panel._rightBox.get_children() : [];
                const kbBin = bins.find(b => b.get_first_child?.()?.constructor?.name === 'InputSourceIndicator');
                kb = kbBin?.get_first_child();
            }
            if (!kb || !kb.menu) return;


            if (!kb._macSafePatched) {
                kb._macSafePatched = true;
                kb._buildPropSection = function() {};
                kb._setSourceAsActive = function(source) {
                    try {
                        const ism = this._inputSourceManager;
                        const currentSource = ism?.currentSource || source || this._getCurrentSource?.();
                        if (this._indicatorLabels) {
                            const activeIdx = this._calculateSourceIndicatorIndex ? this._calculateSourceIndicatorIndex(currentSource) : currentSource?.index;
                            for (const key of Object.keys(this._indicatorLabels)) {
                                const lbl = this._indicatorLabels[key];
                                if (!lbl || lbl._destroyed) continue;
                                if (String(key) === String(activeIdx)) {
                                    lbl.show();
                                } else {
                                    lbl.hide();
                                }
                            }
                        }
                    } catch (_) {}
                };
                kb._setSourceAsInactive = function() {};
                kb._currentSourceChanged = function(manager, oldSource) {
                    try {
                        const newSource = this._getCurrentSource ? this._getCurrentSource() : this._inputSourceManager?.currentSource;
                        if (newSource) {
                            this._setSourceAsActive(newSource);
                        }
                    } catch (_) {}
                };
                kb._keymapChanged = function() {
                    try {
                        const newSource = this._getCurrentSource ? this._getCurrentSource() : this._inputSourceManager?.currentSource;
                        if (newSource) {
                            this._setSourceAsActive(newSource);
                        }
                    } catch (_) {}
                };
            }

            kb.menu.disconnectObject(this);
            kb.menu.connectObject('open-state-changed', (_m, open) => {
                if (open) {
                    this._populateKeyboardMenu(kb);
                }
            }, this);
            try { this._populateKeyboardMenu(kb); } catch (_) {}
        } catch (e) {
            console.error('[MenuBarController] Error setting up keyboard menu:', e);
        }
    }

    _populateKeyboardMenu(kb) {
        if (!kb?.menu) return;
        if (kb._menuItems) {
            kb._menuItems = [];
        }
        kb.menu.removeAll();

        const ism = kb._inputSourceManager;
        const currentSource = ism?.currentSource;
        const sources = ism?.inputSources ? Object.values(ism.inputSources) : [];


        for (const s of sources) {
            const isActive = currentSource && (currentSource.id === s.id || currentSource.index === s.index);
            const item = new PopupMenu.PopupBaseMenuItem({
                reactive: true,
                can_focus: false,
                style_class: isActive ? 'mac-menu-item-row mac-menu-item-active' : 'mac-menu-item-row',
            });
            setupMacMenuItem(item);


            const checkSlot = new St.Label({
                text: isActive ? '✓' : '',
                style_class: 'mac-menu-check-slot',
                y_align: Clutter.ActorAlign.CENTER,
            });
            item.add_child(checkSlot);


            const id = (s.id || '').toLowerCase();
            const short = (s.shortName || '').toLowerCase();
            let badgeText = 'A';
            let displayTitle = s.displayName || s.id;

            if (id.includes('us') || id.includes('en') || short.includes('en')) {
                badgeText = 'A';
                displayTitle = 'ABC';
            } else if (id.includes('ua') || id.includes('uk') || short.includes('uk')) {
                badgeText = 'ук';
                displayTitle = 'Українська';
            } else if (id.includes('ru') || short.includes('ru')) {
                badgeText = 'ру';
                displayTitle = 'Русская';
            } else if (id.includes('by') || short.includes('by')) {
                badgeText = 'бе';
                displayTitle = 'Беларуская';
            } else if (id.includes('pl') || short.includes('pl')) {
                badgeText = 'pl';
                displayTitle = 'Polski';
            } else if (id.includes('de') || short.includes('de')) {
                badgeText = 'de';
                displayTitle = 'Deutsch';
            } else if (id.includes('fr') || short.includes('fr')) {
                badgeText = 'fr';
                displayTitle = 'Français';
            } else if (id.includes('es') || short.includes('es')) {
                badgeText = 'es';
                displayTitle = 'Español';
            } else if (id.includes('it') || short.includes('it')) {
                badgeText = 'it';
                displayTitle = 'Italiano';
            } else {
                badgeText = (s.shortName || id.slice(0, 2)).toLowerCase();
            }

            const badge = createMacMenuBadge(badgeText, false);
            item.add_child(badge);

            const nameLbl = new St.Label({
                text: displayTitle,
                style_class: 'mac-menu-item-title',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            item.add_child(nameLbl);

            item.connect('activate', () => {
                kb.menu.close();
                try { s.activate(); } catch (_) {}
            });

            kb.menu.addMenuItem(item);
        }


        kb.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());


        const emojiItem = new PopupMenu.PopupBaseMenuItem({
            reactive: true,
            can_focus: false,
            style_class: 'mac-menu-item-row',
        });
        setupMacMenuItem(emojiItem);

        const emojiCheck = new St.Label({
            text: '',
            style_class: 'mac-menu-check-slot',
            y_align: Clutter.ActorAlign.CENTER,
        });
        emojiItem.add_child(emojiCheck);

        const emojiBadge = createMacMenuBadge('⌘', true);
        emojiItem.add_child(emojiBadge);

        const emojiLbl = new St.Label({
            text: t('show_emoji_and_symbols', 'Show Emoji & Symbols'),
            style_class: 'mac-menu-item-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        emojiItem.add_child(emojiLbl);

        emojiItem.connect('activate', () => {
            kb.menu.close();
            GLib.spawn_command_line_async('gnome-characters');
        });
        kb.menu.addMenuItem(emojiItem);


        const layoutItem = new PopupMenu.PopupBaseMenuItem({
            reactive: true,
            can_focus: false,
            style_class: 'mac-menu-item-row',
        });
        setupMacMenuItem(layoutItem);

        const layoutCheck = new St.Label({
            text: '',
            style_class: 'mac-menu-check-slot',
            y_align: Clutter.ActorAlign.CENTER,
        });
        layoutItem.add_child(layoutCheck);

        const layoutBadge = createMacMenuBadge('⌨', true);
        layoutItem.add_child(layoutBadge);

        const layoutLbl = new St.Label({
            text: t('show_keyboard_viewer', 'Show Keyboard Viewer'),
            style_class: 'mac-menu-item-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        layoutItem.add_child(layoutLbl);

        layoutItem.connect('activate', () => {
            kb.menu.close();
            try {
                if (typeof kb._showLayout === 'function') {
                    kb._showLayout();
                } else {
                    GLib.spawn_command_line_async('gkbd-keyboard-display');
                }
            } catch (_) {}
        });
        kb.menu.addMenuItem(layoutItem);


        kb.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());


        const showNameItem = new PopupMenu.PopupBaseMenuItem({
            reactive: true,
            can_focus: false,
            style_class: 'mac-menu-item-row',
        });
        setupMacMenuItem(showNameItem);

        const showNameCheck = new St.Label({
            text: '',
            style_class: 'mac-menu-check-slot',
            y_align: Clutter.ActorAlign.CENTER,
        });
        showNameItem.add_child(showNameCheck);

        const showNameLbl = new St.Label({
            text: t('show_input_source_name', 'Show Input Source Name'),
            style_class: 'mac-menu-item-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        showNameItem.add_child(showNameLbl);

        showNameItem.connect('activate', () => {
            kb.menu.close();
        });
        kb.menu.addMenuItem(showNameItem);


        kb.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());


        const settingsItem = new PopupMenu.PopupBaseMenuItem({
            reactive: true,
            can_focus: false,
            style_class: 'mac-menu-item-row',
        });
        setupMacMenuItem(settingsItem);

        const settingsCheck = new St.Label({
            text: '',
            style_class: 'mac-menu-check-slot',
            y_align: Clutter.ActorAlign.CENTER,
        });
        settingsItem.add_child(settingsCheck);

        const settingsLbl = new St.Label({
            text: t('keyboard_settings', 'Keyboard Settings…'),
            style_class: 'mac-menu-item-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        settingsItem.add_child(settingsLbl);

        settingsItem.connect('activate', () => {
            kb.menu.close();
            GLib.spawn_command_line_async('gnome-control-center keyboard');
        });
        kb.menu.addMenuItem(settingsItem);

        setupMacMenuHoverCleanup(kb.menu);
    }

    _hideUserSwitcher() {
        try {
            if (Main.panel.statusArea?.userSwitcher?.container) {
                Main.panel.statusArea.userSwitcher.container.visible = false;
                Main.panel.statusArea.userSwitcher.container.hide();
            }
        } catch (_e) {}
    }

    _setupControlCenterButton(quickSettings) {
        if (!quickSettings) return;


        if (quickSettings._indicators) {
            try {
                if (quickSettings._indicators.get_parent() !== quickSettings) {
                    if (quickSettings._indicators.get_parent()) {
                        quickSettings._indicators.get_parent().remove_child(quickSettings._indicators);
                    }
                    quickSettings.add_child(quickSettings._indicators);
                }
            } catch (_) {}
            quickSettings._indicators.visible = false;
            quickSettings._indicators.style = 'margin: 0 !important; padding: 0 !important; width: 0px !important; min-width: 0px !important; height: 0px !important; min-height: 0px !important;';
        }


        if (this._ccIcon) {
            try {
                if (this._ccIcon.get_parent() === quickSettings)
                    quickSettings.remove_child(this._ccIcon);
                this._ccIcon.destroy();
            } catch (_e) {}
            this._ccIcon = null;
        }


        try {
            if (GLib.file_test(CC_PNG_PATH, GLib.FileTest.EXISTS)) {
                const ccFile = Gio.File.new_for_path(CC_PNG_PATH);
                const ccFileIcon = new Gio.FileIcon({ file: ccFile });
                this._ccIcon = new St.Icon({
                    gicon: ccFileIcon,
                    style_class: 'system-status-icon mac-control-center-icon',
                    icon_size: 18,
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                });
            } else {
                this._ccIcon = new St.Icon({
                    icon_name: 'preferences-system-symbolic',
                    style_class: 'system-status-icon mac-control-center-icon',
                    icon_size: 18,
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                });
            }
            this._ccIcon.visible = true;
            this._ccIcon.show();

            quickSettings.insert_child_at_index(this._ccIcon, 0);
        } catch (e) {
            console.error(`[MenuBar] Error creating CC icon: ${e}`);
        }



        quickSettings.vfunc_allocate = function(box) {
            this.set_allocation(box);
            const availWidth = box.x2 - box.x1;
            const availHeight = box.y2 - box.y1;
            const childBox = new Clutter.ActorBox();
            childBox.x1 = 0;
            childBox.x2 = availWidth;
            childBox.y1 = 0;
            childBox.y2 = availHeight;
            for (const child of this.get_children()) {
                if (child && child.visible)
                    child.allocate(childBox);
            }
        };


        if (quickSettings.container) {
            try {
                if (!Main.panel._rightBox.contains(quickSettings.container)) {
                    const curParent = quickSettings.container.get_parent ? quickSettings.container.get_parent() : null;
                    if (curParent) curParent.remove_child(quickSettings.container);
                    Main.panel._rightBox.add_child(quickSettings.container);
                }
            } catch (_e) {}
            quickSettings.container.name = 'quickSettings';
            quickSettings.container.add_style_class_name('mac-control-center-button');
            quickSettings.container.visible = true;
            quickSettings.container.show();
            quickSettings.container.style = 'margin: 2px 4px !important; padding: 0 !important; width: 34px !important; height: 28px !important; min-width: 34px !important; min-height: 28px !important;';
        }


        quickSettings.name = 'quickSettings';
        quickSettings.add_style_class_name('mac-control-center-button');
        quickSettings.visible = true;
        quickSettings.show();
        quickSettings.reactive = true;
        quickSettings.can_focus = true;
        quickSettings.track_hover = true;
        quickSettings._minHPadding = 0;
        quickSettings._natHPadding = 0;
        quickSettings.style = 'margin: 0 !important; padding: 0 !important; width: 34px !important; height: 28px !important; min-width: 34px !important; min-height: 28px !important;';

        if (!quickSettings._macStyleConnected) {
            quickSettings._macStyleConnected = true;
            quickSettings.connect('style-changed', () => {
                quickSettings._minHPadding = 0;
                quickSettings._natHPadding = 0;
            });
        }


        if (!quickSettings._directClickConnected) {
            quickSettings._directClickConnected = true;
            quickSettings.connect('button-press-event', (_actor, event) => {
                if (event.get_button() === 1) {
                    try {
                        sanitizeQuickSettings(quickSettings);
                        quickSettings.menu?.toggle();
                    } catch (e) {
                        console.error('[MenuBar] Error toggling quickSettings:', e);
                    }
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            });
            quickSettings.connect('touch-event', (_actor, event) => {
                if (event.type() === Clutter.EventType.TOUCH_BEGIN) {
                    try {
                        sanitizeQuickSettings(quickSettings);
                        quickSettings.menu?.toggle();
                    } catch (e) {
                        console.error('[MenuBar] Error toggling quickSettings:', e);
                    }
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            });
        }



        if (this._macControlCenter) {
            try { this._macControlCenter.destroy(); } catch (_) {}
            this._macControlCenter = null;
        }
        if (quickSettings.menu?._grid) {
            quickSettings.menu._grid.visible = false;
            quickSettings.menu._grid.hide();
            quickSettings.menu._grid.style = 'margin: 0 !important; padding: 0 !important; width: 0px !important; min-width: 0px !important; height: 0px !important; min-height: 0px !important; opacity: 0 !important;';
        }
        return;


        if (quickSettings.menu?._boxPointer) {
            const bp = quickSettings.menu._boxPointer;
            bp._arrowAlignment = 1.0;
            if (typeof bp.setSourceAlignment === 'function')
                bp.setSourceAlignment(1.0);


            bp._reposition = function(allocationBox) {
                try {
                    Object.getPrototypeOf(bp)._reposition.call(this, allocationBox);
                } catch (_e) {}
                const monitor = Main.layoutManager.primaryMonitor;
                if (monitor && allocationBox) {
                    try {
                        const [, natWidth] = this.get_preferred_width(-1);
                        const w = Math.max(natWidth || 0, this.width || 0, 346);
                        const targetX = monitor.x + monitor.width - w - 12;
                        const curOrigin = allocationBox.get_origin();
                        allocationBox.set_origin(Math.floor(targetX), Math.floor(curOrigin[1]));
                    } catch (_e) {}
                }
            };

            const self = this;

            this.connections.connect(quickSettings.menu, 'open-state-changed', (_m, open) => {
                if (open) {
                    if (quickSettings.menu._grid) {
                        quickSettings.menu._grid.visible = false;
                        quickSettings.menu._grid.hide();
                    }
                    if (bp) {
                        sanitizeQuickSettings(quickSettings);
                        const monitor = Main.layoutManager.primaryMonitor;
                        if (monitor) {
                            const [, natWidth] = bp.get_preferred_width(-1);
                            const w = Math.max(natWidth || 0, bp.width || 0, 346);
                            bp.x = monitor.x + monitor.width - w - 12;
                            bp.y = monitor.y + 36;
                        }


                        bp.style = 'background-color: transparent !important; background: none !important; border: none !important; box-shadow: none !important; padding: 0 !important; margin: 0 !important;';
                        if (bp.bin)
                            bp.bin.style = 'background-color: transparent !important; background: none !important; border: none !important; box-shadow: none !important; padding: 0 !important; margin: 0 !important;';
                        if (quickSettings.menu?.box)
                            quickSettings.menu.box.style = 'background-color: transparent !important; background: none !important; border: none !important; box-shadow: none !important; padding: 0 !important; margin: 0 !important;';

                        self._syncCcBackdropBlur();
                        if (self._ccBackdropBlur) {
                            self._ccBackdropBlur.show();
                            self._ccBackdropBlur.actor.opacity = 255;
                            self._ccBackdropBlur.actor.translation_x = 0;
                        }


                        bp.remove_all_transitions();
                        bp.translation_x = 220;
                        bp.opacity = 0;
                        bp.ease({
                            translation_x: 0,
                            opacity: 255,
                            duration: 240,
                            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                        });
                        if (self._ccBackdropBlur) {
                            self._ccBackdropBlur.animateSlideIn(220, 240);
                        }
                    }


                    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        if (self._macControlCenter) {
                            self._macControlCenter.syncAll();
                            if (self._macControlCenter._currentSubmenu) {
                                self._macControlCenter.closeSubmenu();
                            }
                        }
                        return GLib.SOURCE_REMOVE;
                    });
                } else {
                    if (self._ccBackdropBlur) {
                        self._ccBackdropBlur.hide();
                    }
                    if (bp) {
                        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 210, () => {
                            if (!quickSettings.menu.isOpen && bp) {
                                bp.hide();
                                bp.translation_x = 0;
                                bp.opacity = 0;
                            }
                            return GLib.SOURCE_REMOVE;
                        });
                    }
                }
                self._removeStrayCcBlur(bp);
            });

            if (bp && !bp._ccAllocConnId) {
                bp._ccAllocConnId = bp.connect('notify::allocation', () => {
                    if (quickSettings.menu?.isOpen) {
                        self._syncCcBackdropBlur();
                    }
                });
            }


            bp.open = function(animate, onComplete) {
                sanitizeQuickSettings(quickSettings);
                const isAnimated = (animate !== false && animate !== 0);
                self._cleanupActiveEffects();
                self._removeStrayCcBlur(bp);

                const monitor = Main.layoutManager.primaryMonitor;
                if (monitor) {
                    const [, natWidth] = bp.get_preferred_width(-1);
                    const w = Math.max(natWidth || 0, bp.width || 0, 346);
                    bp.x = monitor.x + monitor.width - w - 12;
                    bp.y = monitor.y + 36;
                }

                setMenuMuted(bp, '_muteKeys', false);
                setMenuMuted(bp, '_muteInput', false);
                bp.show();
                if (quickSettings.menu?.actor) quickSettings.menu.actor.show();
                if (quickSettings.menu?.box) quickSettings.menu.box.show();
                if (bp.bin) bp.bin.show();

                const surface = self._getCcBlurSurface();
                const surfaceActor = surface?.actor || self._getCcBlurActor();
                self._syncCcBackdropBlur();
                if (surface) {
                    try { surface.show_actors(); } catch (_e) {}
                    surface.update_surface_opacity(255);
                } else if (surfaceActor) {
                    surfaceActor.show();
                    surfaceActor.opacity = 255;
                }
                if (surfaceActor && surfaceActor !== bp) {
                    surfaceActor.translation_x = 220;
                    surfaceActor.remove_all_transitions();
                    surfaceActor.ease({
                        translation_x: 0,
                        duration: 240,
                        mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    });
                }

                if (!isAnimated) {
                    bp.translation_x = 0;
                    bp.opacity = 255;
                    onComplete?.();
                    return;
                }

                bp.translation_x = 220;
                bp.opacity = 0;
                bp.remove_all_transitions();
                bp.ease({
                    translation_x: 0,
                    opacity: 255,
                    duration: 240,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    onComplete: () => {
                        bp.translation_x = 0;
                        bp.opacity = 255;
                        onComplete?.();
                    },
                });
            };


            bp.close = function(animate, onComplete) {
                if (!bp.visible) {
                    onComplete?.();
                    return;
                }

                const isAnimated = (animate !== false && animate !== 0);
                self._cleanupActiveEffects();

                setMenuMuted(bp, '_muteInput', true);
                setMenuMuted(bp, '_muteKeys', true);

                const surface = self._getCcBlurSurface();
                const surfaceActor = surface?.actor || self._getCcBlurActor();

                let completed = false;
                const finish = () => {
                    if (completed) return;
                    completed = true;
                    bp.hide();
                    bp.translation_x = 0;
                    bp.opacity = 0;
                    if (surface) {
                        try { surface.update_surface_opacity(0); surface.hide_actors(); } catch (_) {}
                    }
                    if (surfaceActor && surfaceActor !== bp) {
                        surfaceActor.opacity = 0;
                        surfaceActor.translation_x = 220;
                        surfaceActor.hide();
                    }
                    onComplete?.();
                };

                if (!isAnimated) {
                    finish();
                    return;
                }

                if (surfaceActor && surfaceActor !== bp) {
                    surfaceActor.remove_all_transitions();
                    surfaceActor.ease({
                        translation_x: 220,
                        duration: 200,
                        mode: Clutter.AnimationMode.EASE_IN_CUBIC,
                        onComplete: () => {
                            if (surface) surface.update_surface_opacity(0);
                            surfaceActor.hide();
                        },
                    });
                }

                bp.remove_all_transitions();
                bp.ease({
                    translation_x: 220,
                    opacity: 0,
                    duration: 200,
                    mode: Clutter.AnimationMode.EASE_IN_CUBIC,
                    onComplete: finish,
                });


                GLib.timeout_add(GLib.PRIORITY_DEFAULT, 210, () => {
                    finish();
                    return GLib.SOURCE_REMOVE;
                });
            };
        }
    }

    _applyDateMenu(dateMenu) {
        if (!dateMenu) return;
        const container = dateMenu.container;
        const currentParent = container.get_parent ? container.get_parent() : null;

        if (!Main.panel._rightBox.contains(container)) {
            this._origDateMenuParent = currentParent;
            if (currentParent)
                currentParent.remove_child(container);
            Main.panel._rightBox.add_child(container);
        } else {
            try { Main.panel._rightBox.set_child_above_sibling(container, null); } catch (_e) {}
        }


        if (dateMenu._directClickId) {
            try { dateMenu.disconnect(dateMenu._directClickId); } catch (_) {}
            dateMenu._directClickId = null;
        }
        if (dateMenu._directTouchId) {
            try { dateMenu.disconnect(dateMenu._directTouchId); } catch (_) {}
            dateMenu._directTouchId = null;
        }

        dateMenu.reactive = true;
        dateMenu.can_focus = true;
        dateMenu.track_hover = true;


        if (container && container !== dateMenu) {
            container.reactive = true;
            if (container._clickConnId) {
                try { container.disconnect(container._clickConnId); } catch (_) {}
            }
            container._clickConnId = container.connect('button-press-event', (_actor, event) => {



                try {
                    const kiwiNow = Main.extensionManager.lookup('kiwi@kemma');
                    if (kiwiNow && kiwiNow.state === 1)
                        return Clutter.EVENT_PROPAGATE;
                } catch (_) {}
                if (event.get_button() === 1) {
                    this._toggleNotificationCenter();
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            });
        }




        const qs = Main.panel?.statusArea?.quickSettings;
        if (qs) {
            if (this._qsHoverSwitchId) {
                try { qs.disconnect(this._qsHoverSwitchId); } catch (_) {}
                this._qsHoverSwitchId = null;
            }

            if (qs.menu && !qs.menu._macNotifCloseConn) {
                qs.menu._macNotifCloseConn = qs.menu.connect('open-state-changed', (_m, open) => {
                    if (open && this._notifCenterOpen) {
                        this._closeNotificationCenter();
                    }
                });
            }
        }

        if (this._dmHoverSwitchId) {
            try { dateMenu.disconnect(this._dmHoverSwitchId); } catch (_) {}
            this._dmHoverSwitchId = null;
        }

        if (container && container !== dateMenu) {
            if (this._dmContainerHoverSwitchId) {
                try { container.disconnect(this._dmContainerHoverSwitchId); } catch (_) {}
                this._dmContainerHoverSwitchId = null;
            }
        }







        if (Main.panel?.menuManager) {
            const pmm = Main.panel.menuManager;
            if (!pmm._macOrigChangeMenu) {
                pmm._macOrigChangeMenu = pmm._changeMenu;
                pmm._changeMenu = function(newMenu) {
                    const active = this.activeMenu;
                    const qsMenu = Main.panel?.statusArea?.quickSettings?.menu;
                    const dmMenu = Main.panel?.statusArea?.dateMenu?.menu;
                    const notifOpen = Boolean(globalThis._macNotificationCenter?._notifCenterOpen || globalThis._tahoeNCOpen);
                    const qsOpen = Boolean(qsMenu?.isOpen || globalThis._tahoeQSOpen);


                    if (active === qsMenu || active === dmMenu || notifOpen || qsOpen || newMenu === qsMenu || newMenu === dmMenu) {
                        return;
                    }

                    return this._macOrigChangeMenu(newMenu);
                };
            }

            if (!pmm._macOrigOnCapturedEvent && typeof pmm._onCapturedEvent === 'function') {
                pmm._macOrigOnCapturedEvent = pmm._onCapturedEvent;
                pmm._onCapturedEvent = function(actor, event) {
                    const menu = actor?._delegate;
                    const targetActor = global.stage.get_event_actor(event);
                    const qsMenu = Main.panel?.statusArea?.quickSettings?.menu;
                    const dmMenu = Main.panel?.statusArea?.dateMenu?.menu;
                    const notifOpen = Boolean(globalThis._macNotificationCenter?._notifCenterOpen || globalThis._tahoeNCOpen);
                    const qsOpen = Boolean(qsMenu?.isOpen || globalThis._tahoeQSOpen);


                    if (event.type() === Clutter.EventType.ENTER) {
                        if (menu === qsMenu || menu === dmMenu || notifOpen || qsOpen) {
                            return Clutter.EVENT_PROPAGATE;
                        }
                    }


                    if ((event.type() === Clutter.EventType.BUTTON_PRESS ||
                         event.type() === Clutter.EventType.TOUCH_BEGIN) &&
                        targetActor && actor && !actor.contains(targetActor)) {

                        const clickedMenu = this._findMenuForSource(targetActor);
                        if (clickedMenu && clickedMenu !== menu) {


                            menu.close(BoxPointer.PopupAnimation.FADE);
                            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                                if (clickedMenu.isOpen) {
                                    clickedMenu.close(BoxPointer.PopupAnimation.FADE);
                                } else {
                                    clickedMenu.open(BoxPointer.PopupAnimation.FADE);
                                }
                                return GLib.SOURCE_REMOVE;
                            });
                            return Clutter.EVENT_STOP;
                        }
                    }

                    return this._macOrigOnCapturedEvent(actor, event);
                };


                const rewireMenus = () => {
                    for (const m of (pmm._menus || [])) {
                        if (m && m.actor) {
                            try {
                                m.actor.disconnectObject(pmm);
                                m.actor.connectObject('captured-event',
                                    pmm._onCapturedEvent.bind(pmm), pmm);
                            } catch (_) {}
                        }
                        if (m && !m._macCloseNotifConnected) {
                            m._macCloseNotifConnected = true;
                            m.connectObject('open-state-changed', (_menu, open) => {
                                if (open && globalThis._macNotificationCenter?._notifCenterOpen && _menu !== dateMenu?.menu) {
                                    globalThis._macNotificationCenter._closeNotificationCenter();
                                }
                            }, pmm);
                        }
                    }
                };
                rewireMenus();
                GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
                    rewireMenus();
                    return GLib.SOURCE_REMOVE;
                });
            }
        }

        const kiwiExt = Main.extensionManager.lookup('kiwi@kemma');
        const isKiwiActive = kiwiExt && kiwiExt.state === 1;
        if (isKiwiActive) {

            return;
        }

        const menu = dateMenu.menu;
        if (menu) {
            try {
                if (menu.isOpen) menu.close();
            } catch (_) {}

            if (!menu._origOpen) menu._origOpen = menu.open;
            if (!menu._origToggle) menu._origToggle = menu.toggle;
            if (!menu._origClose) menu._origClose = menu.close;

            menu.open = () => {
                this._openNotificationCenter();
            };
            menu.toggle = () => {
                this._toggleNotificationCenter();
            };
            menu.close = () => {
                this._closeNotificationCenter();
            };

            Object.defineProperty(menu, 'isOpen', {
                get: () => this._notifCenterOpen,
                set: (val) => {
                    this._notifCenterOpen = !!val;
                },
                configurable: true,
            });

            if (menu.box && menu.box._macHeader) {
                try { menu.box._macHeader.destroy(); } catch (_) {}
                delete menu.box._macHeader;
            }
            if (menu.box && menu.box._macBottom) {
                try { menu.box._macBottom.destroy(); } catch (_) {}
                delete menu.box._macBottom;
            }
            if (menu._boxPointer) {
                try {
                    menu._boxPointer.hide();
                    menu._boxPointer.opacity = 0;
                    menu._boxPointer.remove_all_transitions();
                } catch (_) {}
            }
        }

        if (Main.messageTray) {
            Main.messageTray.bannerAlignment = Clutter.ActorAlign.END;
        }
    }

    _createNotificationCenterActor() {
        if (this._notifCenterActor && !this._notifCenterActor.is_finalized?.()) {
            return this._notifCenterActor;
        }

        const monitor = Main.layoutManager.primaryMonitor;
        const availableHeight = monitor ? monitor.height - 70 : 800;

        const container = new St.Widget({
            name: 'macNotificationCenterRoot',
            style_class: 'mac-notif-center-root',
            layout_manager: new Clutter.BinLayout(),
            style: 'background-color: transparent !important; background: transparent !important; box-shadow: none !important; border: none !important; padding: 0 !important; margin: 0 !important; width: 460px !important;',
            reactive: true,
            can_focus: false,
            visible: false,
            clip_to_allocation: true,
        });


        const bgContainer = new St.Widget({
            name: 'macNotificationCenterGradientBlurBg',
            style_class: 'mac-notif-center-bg',
            reactive: false,
        });
        container.add_child(bgContainer);


        const contentBox = new St.BoxLayout({
            name: 'macNotificationCenterContentBox',
            ...('orientation' in St.BoxLayout.prototype
                ? { orientation: Clutter.Orientation.VERTICAL }
                : { orientation: Clutter.Orientation.VERTICAL }),
            x_expand: true,
            y_expand: false,
            reactive: true,
            clip_to_allocation: true,
        });
        container.add_child(contentBox);


        const headerBox = new St.BoxLayout({
            name: 'macNotificationCenterHeaderBox',
            ...('orientation' in St.BoxLayout.prototype
                ? { orientation: Clutter.Orientation.HORIZONTAL }
                : { orientation: Clutter.Orientation.HORIZONTAL }),
            style: 'padding: 4px 8px 10px 8px; margin: 0; background: transparent !important;',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const label = new St.Label({
            text: t('notification_center', 'Notification Center'),
            style_class: 'mac-notif-center-title',
            style: 'font-family: "Default Display", "Default", default, system-ui, sans-serif, sans-serif !important; font-size: 20px !important; font-weight: 700 !important; color: #ffffff !important; text-shadow: 0 0 14px rgba(255, 255, 255, 0.55), 0 0 24px rgba(0, 0, 0, 0.8), 0 2px 12px rgba(0, 0, 0, 0.9) !important; background: transparent !important; margin: 0 !important; padding: 0 !important;',
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });
        headerBox.add_child(label);

        const clearBtn = new St.Button({
            style_class: 'mac-notif-clear-btn',
            label: t('clear_all', 'Clear All'),
            can_focus: true,
            reactive: true,
            y_align: Clutter.ActorAlign.CENTER,
            x_align: Clutter.ActorAlign.END,
            visible: false,
        });
        try {
            let BlurModule = null;
            try {
                BlurModule = globalThis.imports?.gi?.Blur;
            } catch (_) {}
            if (BlurModule?.BlurEffect) {
                clearBtn.add_effect(new BlurModule.BlurEffect({
                    mode: BlurModule.BlurMode?.BACKGROUND ?? 1,
                    radius: 3,
                    corner_radius: 9999,
                }));
            } else {
                clearBtn.add_effect(new Shell.BlurEffect({
                    mode: Shell.BlurMode.BACKGROUND,
                    radius: 3,
                }));
            }
        } catch (e) {
            console.warn(`[MenuBarController] Error adding blur to clearBtn: ${e}`);
        }
        clearBtn.connect('clicked', () => {
            this._clearAllNotifications();
        });
        headerBox.add_child(clearBtn);
        contentBox.add_child(headerBox);


        const scrollWrapper = new St.Widget({
            name: 'macNotificationCenterScrollWrapper',
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: false,
            clip_to_allocation: true,
        });

        const cardsBox = new St.BoxLayout({
            ...('orientation' in St.BoxLayout.prototype
                ? { orientation: Clutter.Orientation.VERTICAL }
                : { orientation: Clutter.Orientation.VERTICAL }),
            style: 'spacing: 10px; padding: 0 16px 16px 8px; background: transparent !important;',
            x_expand: true,
            y_expand: false,
        });
        cardsBox.connect('notify::height', () => {
            if (this._notifCenterOpen && !this._isCardAnimating) {
                this._updateNotificationCenterGeometry();
            }
        });


        const scrollView = new St.ScrollView({
            style_class: 'mac-notif-center-scroll',
            style: 'background: transparent !important; border: none !important; padding: 0 !important;',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            x_expand: true,
            y_expand: false,
            enable_mouse_scrolling: true,
        });
        scrollView.set_overlay_scrollbars(true);
        scrollView.set_child(cardsBox);
        scrollWrapper.add_child(scrollView);
        contentBox.add_child(scrollWrapper);

        const updateFades = () => {};

        globalThis._macOnCardTargetHeightChange = (card, targetH, currentH, isExpanding) => {
            if (this._notifCenterOpen) {
                this._handleCardTargetHeightChange(card, targetH, currentH, isExpanding);
            }
        };

        globalThis._macOnCardAnimationComplete = (card) => {
            this._isCardAnimating = false;
            if (this._notifCenterOpen) {
                this._updateNotificationCenterGeometry();
                this._syncNotifGlassRegions();
            }
        };

        globalThis._macEnsureCardVisible = (card) => {
            if (this._notifCenterOpen) {
                this._ensureCardVisible(card);
            }
        };


        const emptyLabel = new St.Label({
            text: t('no_new_notifications', 'No New Notifications'),
            style_class: 'mac-notif-empty-label',
            style: 'font-family: "Default", default, system-ui, sans-serif, sans-serif !important; font-size: 14px !important; color: rgba(255, 255, 255, 0.6) !important; text-shadow: 0 0 10px rgba(255, 255, 255, 0.45), 0 0 18px rgba(0, 0, 0, 0.85), 0 2px 10px rgba(0, 0, 0, 0.7) !important; text-align: center; padding: 36px 10px !important; margin: 0 !important;',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        contentBox.add_child(emptyLabel);

        Main.layoutManager.uiGroup.add_child(container);

        container.connect('notify::translation-x', () => {
            if (this._notifCenterOpen || this._isNotifCenterClosing) {
                this._syncNotifGlassRegions();
                if (this._notifBackdropBlur?.actor) {
                    this._notifBackdropBlur.actor.translation_x = container.translation_x;
                }
            }
        });
        container.connect('notify::opacity', () => {
            if (this._notifGlass && !this._notifGlass.is_finalized?.()) {
                this._notifGlass.opacity = container.opacity;
            }
            if (this._notifBackdropBlur?.actor) {
                this._notifBackdropBlur.actor.opacity = container.opacity;
            }
        });
        container.connect('notify::allocation', () => {
            if (this._notifCenterOpen) {
                this._syncNotifBackdropBlur();
            }
        });
        container.connect('notify::height', () => {
            if (this._notifCenterOpen) {
                this._syncNotifBackdropBlur();
            }
        });
        if (scrollView?.vadjustment) {
            scrollView.vadjustment.connect('notify::value', () => {
                if (this._notifCenterOpen || this._isNotifCenterClosing) this._syncNotifGlassRegions();
            });
        }

        this._notifCenterActor = container;
        this._notifCenterBg = bgContainer;
        this._notifContentBox = contentBox;
        this._notifHeaderBox = headerBox;
        this._notifCenterLabel = label;
        this._notifClearBtn = clearBtn;
        this._notifScrollWrapper = scrollWrapper;
        this._notifScrollView = scrollView;
        this._notifCardsBox = cardsBox;
        this._notifEmptyLabel = emptyLabel;
        this._notifTopFade = null;
        this._notifBottomFade = null;
        this._updateNotifFades = updateFades;
        this._notifCenterOpen = false;
        this._isCardAnimating = false;

        this._initNotifGlass();

        return container;
    }

    _getNotifThemeParams() {
        let isDark = true;
        try {
            const iface = new Gio.Settings({ schema: 'org.gnome.desktop.interface' });
            const scheme = iface.get_string('color-scheme');
            if (scheme === 'prefer-dark') isDark = true;
            else if (scheme === 'prefer-light') isDark = false;
            else {
                const gtk = iface.get_string('gtk-theme') || '';
                isDark = gtk.toLowerCase().includes('dark');
            }
        } catch (_) {
            isDark = true;
        }

        let tintVal = isDark ? 0.0 : 1.0;
        let baseStrength = 0.02;
        let tintStrength = 0.20;
        let blurRadius = 15.0;
        try {
            const f = Gio.File.new_for_path(GLib.get_home_dir() + '/.config/mac-styling/styling.json');
            if (f.query_exists(null)) {
                const [ok, b] = f.load_contents(null);
                if (ok) {
                    const d = JSON.parse(new TextDecoder().decode(b));
                    if (d.notification_tint !== undefined) tintStrength = Number(d.notification_tint) / 100.0;
                    if (d.notification_blur !== undefined) blurRadius = Number(d.notification_blur);
                }
            }
        } catch (_) {}
        baseStrength = tintStrength;
        return { isDark, tintVal, baseStrength, tintStrength, blurRadius };
    }

    async _initNotifGlass() {
        if (this._notifGlass && !this._notifGlass.is_finalized?.()) return;
        try {
            const ext = Main.extensionManager.lookup('liquid-glass@thinkingcoding1231.gmail.com');
            const path = ext?.path || `${GLib.get_user_data_dir()}/gnome-shell/extensions/liquid-glass@thinkingcoding1231.gmail.com`;
            const mod = await import(`file://${path}/dist/rendering/backdropGlass.js`);
            const BackdropGlass = mod.BackdropGlass;

            this._notifGlass = new BackdropGlass({
                extensionPath: path,
                settings: ext?.stateObj?._settings || null,
                logger: null,
                owner: 'notification-center',
                excludeActors: this._notifCenterActor ? [this._notifCenterActor] : [],
            });
            const { tintVal, tintStrength } = this._getNotifThemeParams();
            this._notifGlass.setIsDock(false);
            this._notifGlass.setMultiRegionMode(true);
            this._notifGlass.setCornerRadius(18.0);
            this._notifGlass.setBlurRadius(24.0);
            this._notifGlass.setTintStrength(tintStrength);
            this._notifGlass.setTintColor(tintVal, tintVal, tintVal);
            this._notifGlass.setBrightness(1.0);
            this._notifGlass.setSaturation(1.0);
            this._notifGlass.setContrast(1.0);
            this._notifGlass.setPadding(0);
            try {
                this._notifGlass._renderer.uniforms.set('shadow_intensity', 0.0);
                this._notifGlass._renderer.uniforms.set('shadow_radius', 0.0);
                this._notifGlass._renderer.uniforms.set('shadow_max_radius', 0.0);
            } catch (_) {}
            this._notifGlass.hide();

            if (this._notifCenterActor) {
                try {
                    this._notifGlass.addExclusion?.(this._notifCenterActor);
                    this._notifGlass._uiSampler?.addExclusion?.(this._notifCenterActor);
                } catch (_) {}
                Main.layoutManager.uiGroup.insert_child_below(this._notifGlass, this._notifCenterActor);
            }
        } catch (e) {
            console.error(`[MenuBarController] Error initializing notif glass: ${e}`);
        }
    }

    _syncNotifGlassRegions() {
        this._syncNotifBackdropBlur();
        if (!this._notifGlass || this._notifGlass.is_finalized?.() || (!this._notifCenterOpen && !this._isNotifCenterClosing)) {
            if (this._notifGlass && !this._notifGlass.is_finalized?.() && this._notifGlass.visible)
                this._notifGlass.hide();
            return;
        }

        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor) return;

        this._notifGlass.set_position(monitor.x, monitor.y);
        this._notifGlass.set_size(monitor.width, monitor.height);
        this._notifGlass.setResolution(monitor.width, monitor.height);

        if (!this._notifCardsBox || !this._notifScrollView) {
            this._notifGlass.hide();
            return;
        }

        const [scrollX, scrollY] = this._notifScrollView.get_transformed_position();
        const [scrollW, scrollH] = this._notifScrollView.get_transformed_size();

        const cards = this._notifCardsBox.get_children();
        const regions = [];
        const { tintVal, baseStrength, tintStrength } = this._getNotifThemeParams();

        const addRegionForCard = (cardActor, extraBottom = 0) => {
            if (!cardActor.visible || cardActor.opacity === 0) return;
            const [cardX, cardY] = cardActor.get_transformed_position();
            const [cardW, cardH] = cardActor.get_transformed_size();
            if (cardW <= 0 || cardH <= 0 || !Number.isFinite(cardX) || !Number.isFinite(cardY)) return;

            const visibleTop = Math.max(cardY, scrollY);
            const visibleBottom = Math.min(cardY + cardH + extraBottom, scrollY + scrollH);
            const visibleH = visibleBottom - visibleTop;

            if (visibleH < 6) return;

            regions.push({
                x: Math.round(cardX - monitor.x),
                y: Math.round(visibleTop - monitor.y),
                w: Math.round(cardW),
                h: Math.round(visibleH),
                tintR: tintVal,
                tintG: tintVal,
                tintB: tintVal,
                baseStrength: baseStrength,
            });
        };

        for (const child of cards) {
            if (child._macGroup) {
                const grp = child._macGroup;
                if (!grp.isExpanded) {
                    const top = grp.items[0];
                    if (top && top.banner.visible) {
                        const extraBottom = (grp.items.length >= 3) ? 14 : (grp.items.length >= 2 ? 8 : 0);
                        addRegionForCard(top.banner, extraBottom);
                    }
                } else {
                    for (const it of grp.items) {
                        if (it.banner.visible) addRegionForCard(it.banner);
                    }
                }
            } else if (typeof child.getGlassSubcards === 'function') {
                for (const sub of child.getGlassSubcards()) {
                    addRegionForCard(sub);
                }
            } else {
                addRegionForCard(child);
            }
        }

        if (regions.length > 0) {
            let nRad = 18.0;
            try {
                const f = Gio.File.new_for_path(GLib.get_home_dir() + '/.config/mac-styling/styling.json');
                if (f.query_exists(null)) {
                    const [ok, b] = f.load_contents(null);
                    if (ok) {
                        const d = JSON.parse(new TextDecoder().decode(b));
                        if (typeof d.notif_radius === 'number') nRad = Number(d.notif_radius);
                    }
                }
            } catch (_) {}
            this._notifGlass.setCornerRadius(nRad);
            this._notifGlass.setTintColor(tintVal, tintVal, tintVal);
            this._notifGlass.setTintStrength(tintStrength);
            this._notifGlass.setBrightness(1.0);
            this._notifGlass.setIsDock(false);
            this._notifGlass.setGlassRegions(regions);
            if (this._notifCenterActor) {
                try {
                    this._notifGlass.addExclusion?.(this._notifCenterActor);
                    this._notifGlass._uiSampler?.addExclusion?.(this._notifCenterActor);
                } catch (_) {}
            }
            if (this._notifGlass) {
                this._notifGlass.syncSources();
            }
            if (!this._notifGlass.visible)
                this._notifGlass.show();
        } else {
            this._notifGlass.hide();
        }
    }

    get isOpen() {
        return !!this._notifCenterOpen;
    }

    _toggleNotificationCenter() {
        if (this._notifCenterOpen) {
            this._closeNotificationCenter();
        } else {
            this._openNotificationCenter();
        }
    }

    _setupCardGeometryTracking(card) {
        if (!card || card._geoTrackConnected) return;
        card._geoTrackConnected = true;
        card.connect('notify::height', () => {
            if (this._notifCenterOpen || this._isNotifCenterClosing) {
                this._updateNotificationCenterGeometry();
                this._syncNotifGlassRegions();
            }
        });
        card.connect('notify::translation-x', () => {
            if (this._notifCenterOpen || this._isNotifCenterClosing) this._syncNotifGlassRegions();
        });
        card.connect('notify::translation-y', () => {
            if (this._notifCenterOpen || this._isNotifCenterClosing) this._syncNotifGlassRegions();
        });
        card.connect('notify::opacity', () => {
            if (this._notifCenterOpen || this._isNotifCenterClosing) this._syncNotifGlassRegions();
        });
    }

    _populateNotificationCards(activeBanners = []) {
        if (!this._notifCardsBox) return [];

        for (const child of this._notifCardsBox.get_children()) {
            if (child._macGroup) {
                child._macGroup.destroy();
            } else {
                child.remove_all_transitions();
                try { child.destroy(); } catch (_) {}
            }
        }
        this._notifCardsBox.remove_all_children();

        const sources = Main.messageTray ? Main.messageTray.getSources() : [];
        const allItems = [];


        const activeNotifs = new Set(activeBanners.map(b => b.notification));


        for (const b of activeBanners) {
            allItems.push({ source: b.source, notification: b.notification, activeBanner: b });
        }


        for (const source of sources) {
            for (const notification of (source.notifications || [])) {
                if (!activeNotifs.has(notification)) {
                    allItems.push({ source, notification });
                }
            }
        }


        allItems.sort((a, b) => {
            const timeA = a.notification.datetime?.to_unix ? a.notification.datetime.to_unix() : 0;
            const timeB = b.notification.datetime?.to_unix ? b.notification.datetime.to_unix() : 0;
            return timeB - timeA;
        });


        const groupsMap = new Map();
        for (const item of allItems) {
            const groupKey = item.source?.id || item.source?.title || 'app';
            if (!groupsMap.has(groupKey)) {
                groupsMap.set(groupKey, []);
            }
            groupsMap.get(groupKey).push(item);
        }

        const reservedCards = [];

        for (const [groupKey, groupItems] of groupsMap) {
            if (groupItems.length === 1) {
                const item = groupItems[0];
                const { source, notification, activeBanner } = item;
                const builder = globalThis._macBuildNotificationCard || buildNotificationCard;
                const cardData = builder(source, notification, {
                    sigma: 30,
                    isBanner: false,
                    onClose: (data) => {
                        const card = data.banner;
                        card.remove_all_transitions();
                        card.ease({
                            translation_x: 480,
                            opacity: 0,
                            duration: 220,
                            mode: Clutter.AnimationMode.EASE_IN_CUBIC,
                            onComplete: () => {
                                if (card.get_parent() === this._notifCardsBox)
                                    this._notifCardsBox.remove_child(card);
                                card.destroy();
                                try { notification.destroy(2); } catch (_) {}
                                this._updateEmptyState(this._notifCardsBox.get_children().length);
                                this._updateNotificationCenterGeometry();
                                this._syncNotifGlassRegions();
                            },
                        });
                    },
                    onClick: () => {
                        try { notification.activate(); } catch (e) { logError(e); }
                        this._closeNotificationCenter();
                    },
                });

                cardData.banner._notification = notification;
                cardData.banner._titleLabel = cardData.titleLabel;
                cardData.banner._bodyLabel = cardData.bodyLabel;

                this._setupCardGeometryTracking(cardData.banner);
                cardData.banner.x_align = Clutter.ActorAlign.CENTER;

                if (activeBanner) {
                    cardData.banner.opacity = 0;
                    reservedCards.push({ card: cardData.banner, activeBanner });
                }

                this._notifCardsBox.add_child(cardData.banner);
            } else {

                const GroupClass = globalThis._macNotificationGroup || MacNotificationGroup;
                const group = new GroupClass(groupKey, {
                    sigma: 30,
                    isBanner: false,
                    onGeometryChanged: () => {
                        this._syncNotifGlassRegions();
                        this._updateNotificationCenterGeometry();
                    },
                    onExpand: () => {
                        this._syncNotifGlassRegions();
                        this._updateNotificationCenterGeometry();
                    },
                    onCollapse: () => {
                        this._syncNotifGlassRegions();
                        this._updateNotificationCenterGeometry();
                    },
                    onEmpty: () => {
                        if (group.actor.get_parent() === this._notifCardsBox) {
                            this._notifCardsBox.remove_child(group.actor);
                        }
                        this._updateEmptyState(this._notifCardsBox.get_children().length);
                        this._updateNotificationCenterGeometry();
                        this._syncNotifGlassRegions();
                    },
                });

                for (const item of groupItems) {
                    group.addNotification(item.source, item.notification, false);
                }

                this._setupCardGeometryTracking(group.actor);
                group.actor.x_align = Clutter.ActorAlign.CENTER;
                this._notifCardsBox.add_child(group.actor);
            }
        }

        this._updateEmptyState(this._notifCardsBox.get_children().length);
        this._updateNotificationCenterGeometry();
        if (this._updateNotifFades) {
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                if (this._updateNotifFades) this._updateNotifFades();
                return GLib.SOURCE_REMOVE;
            });
        }

        return reservedCards;
    }

    addNotificationAnimated(source, notification) {
        if (!this._notifCardsBox || !this._notifCenterOpen)
            return;

        const groupKey = source?.id || source?.title || 'app';
        const children = this._notifCardsBox.get_children();


        const existingGroupActor = children.find(c => c._macGroup && c._macGroup.groupKey === groupKey);
        if (existingGroupActor) {
            existingGroupActor._macGroup.addNotification(source, notification, true);
            this._updateNotificationCenterGeometry();
            this._syncNotifGlassRegions();
            return;
        }


        const singleCard = children.find(c => c._notification && ((c._notification.source?.id && c._notification.source.id === source?.id) || (c._notification.source?.title && c._notification.source.title === source?.title)));
        if (singleCard) {
            const oldNotif = singleCard._notification;
            const oldSource = singleCard._notification.source || source;
            const cardIdx = children.indexOf(singleCard);
            this._notifCardsBox.remove_child(singleCard);
            singleCard.destroy();

            const GroupClass = MacNotificationGroup;
            const group = new GroupClass(groupKey, {
                sigma: 30,
                isBanner: false,
                onGeometryChanged: () => {
                    this._syncNotifGlassRegions();
                    this._updateNotificationCenterGeometry();
                },
                onExpand: () => {
                    this._syncNotifGlassRegions();
                    this._updateNotificationCenterGeometry();
                },
                onCollapse: () => {
                    this._syncNotifGlassRegions();
                    this._updateNotificationCenterGeometry();
                },
                onEmpty: () => {
                    if (group.actor.get_parent() === this._notifCardsBox) {
                        this._notifCardsBox.remove_child(group.actor);
                    }
                    this._updateEmptyState(this._notifCardsBox.get_children().length);
                    this._updateNotificationCenterGeometry();
                    this._syncNotifGlassRegions();
                },
            });

            this._setupCardGeometryTracking(group.actor);
            group.actor.x_align = Clutter.ActorAlign.CENTER;
            this._notifCardsBox.insert_child_at_index(group.actor, cardIdx >= 0 ? cardIdx : 0);

            group.addNotification(oldSource, oldNotif, false);
            group.addNotification(source, notification, true);

            this._updateEmptyState(this._notifCardsBox.get_children().length);
            this._updateNotificationCenterGeometry();
            this._syncNotifGlassRegions();
            return;
        }


        const builder = globalThis._macBuildNotificationCard || buildNotificationCard;
        const cardData = builder(source, notification, {
            sigma: 30,
            isBanner: false,
            onClose: (data) => {
                const card = data.banner;
                card.remove_all_transitions();
                card.ease({
                    translation_x: 480,
                    opacity: 0,
                    duration: 220,
                    mode: Clutter.AnimationMode.EASE_IN_CUBIC,
                    onComplete: () => {
                        if (card.get_parent() === this._notifCardsBox)
                            this._notifCardsBox.remove_child(card);
                        card.destroy();
                        try { notification.destroy(2); } catch (_) {}
                        this._updateEmptyState(this._notifCardsBox.get_children().length);
                        this._updateNotificationCenterGeometry();
                        this._syncNotifGlassRegions();
                    },
                });
            },
            onClick: () => {
                try { notification.activate(); } catch (e) { logError(e); }
                this._closeNotificationCenter();
            },
        });

        cardData.banner._notification = notification;
        cardData.banner._titleLabel = cardData.titleLabel;
        cardData.banner._bodyLabel = cardData.bodyLabel;

        this._setupCardGeometryTracking(cardData.banner);
        cardData.banner.x_align = Clutter.ActorAlign.CENTER;

        this._notifCardsBox.insert_child_at_index(cardData.banner, 0);
        this._updateEmptyState(this._notifCardsBox.get_children().length);
        this._updateNotificationCenterGeometry();

        cardData.banner.opacity = 0;
        cardData.banner.translation_y = -55;
        cardData.banner.scale_x = 0.98;
        cardData.banner.scale_y = 0.98;
        cardData.banner.remove_all_transitions();
        cardData.banner.ease({
            opacity: 255,
            translation_y: 0,
            scale_x: 1.0,
            scale_y: 1.0,
            duration: 320,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                this._syncNotifGlassRegions();
            },
        });

        if (this._notifScrollView?.vadjustment) {
            this._notifScrollView.vadjustment.value = 0;
        }

        if (this._updateNotifFades) {
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                if (this._updateNotifFades) this._updateNotifFades();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    addNotificationQuiet(source, notification) {
        if (!this._notifCardsBox || !this._notifCenterOpen)
            return;

        const groupKey = source?.id || source?.title || 'app';
        const children = this._notifCardsBox.get_children();

        const existingGroupActor = children.find(c => c._macGroup && c._macGroup.groupKey === groupKey);
        if (existingGroupActor) {
            existingGroupActor._macGroup.addNotification(source, notification, true);
            this._updateNotificationCenterGeometry();
            this._syncNotifGlassRegions();
            return;
        }

        const singleCard = children.find(c => c._notification && ((c._notification.source?.id && c._notification.source.id === source?.id) || (c._notification.source?.title && c._notification.source.title === source?.title)));
        if (singleCard) {
            const oldNotif = singleCard._notification;
            const oldSource = singleCard._notification.source || source;
            const cardIdx = children.indexOf(singleCard);
            this._notifCardsBox.remove_child(singleCard);
            singleCard.destroy();

            const GroupClass = globalThis._macNotificationGroup || MacNotificationGroup;
            const group = new GroupClass(groupKey, {
                sigma: 30,
                isBanner: false,
                onGeometryChanged: () => {
                    this._syncNotifGlassRegions();
                    this._updateNotificationCenterGeometry();
                },
                onExpand: () => {
                    this._syncNotifGlassRegions();
                    this._updateNotificationCenterGeometry();
                },
                onCollapse: () => {
                    this._syncNotifGlassRegions();
                    this._updateNotificationCenterGeometry();
                },
                onEmpty: () => {
                    if (group.actor.get_parent() === this._notifCardsBox) {
                        this._notifCardsBox.remove_child(group.actor);
                    }
                    this._updateEmptyState(this._notifCardsBox.get_children().length);
                    this._updateNotificationCenterGeometry();
                    this._syncNotifGlassRegions();
                },
            });

            this._setupCardGeometryTracking(group.actor);
            group.actor.x_align = Clutter.ActorAlign.CENTER;
            this._notifCardsBox.insert_child_at_index(group.actor, cardIdx >= 0 ? cardIdx : 0);

            group.addNotification(oldSource, oldNotif, false);
            group.addNotification(source, notification, false);

            this._updateEmptyState(this._notifCardsBox.get_children().length);
            this._updateNotificationCenterGeometry();
            this._syncNotifGlassRegions();
            return;
        }

        const builder = globalThis._macBuildNotificationCard || buildNotificationCard;
        const cardData = builder(source, notification, {
            sigma: 30,
            isBanner: false,
            onClose: (data) => {
                const card = data.banner;
                card.remove_all_transitions();
                card.ease({
                    translation_x: 480,
                    opacity: 0,
                    duration: 220,
                    mode: Clutter.AnimationMode.EASE_IN_CUBIC,
                    onComplete: () => {
                        if (card.get_parent() === this._notifCardsBox)
                            this._notifCardsBox.remove_child(card);
                        card.destroy();
                        try { notification.destroy(2); } catch (_) {}
                        this._updateEmptyState(this._notifCardsBox.get_children().length);
                        this._updateNotificationCenterGeometry();
                        this._syncNotifGlassRegions();
                    },
                });
            },
            onClick: () => {
                try { notification.activate(); } catch (e) { logError(e); }
                this._closeNotificationCenter();
            },
        });

        cardData.banner._notification = notification;
        cardData.banner._titleLabel = cardData.titleLabel;
        cardData.banner._bodyLabel = cardData.bodyLabel;

        this._setupCardGeometryTracking(cardData.banner);
        cardData.banner.x_align = Clutter.ActorAlign.CENTER;

        cardData.banner.opacity = 255;
        this._notifCardsBox.insert_child_at_index(cardData.banner, 0);
        this._updateEmptyState(this._notifCardsBox.get_children().length);
        this._updateNotificationCenterGeometry();
        this._syncNotifGlassRegions();
    }

    _rebuildGradientBlur(w, h) {
        if (!this._notifCenterBg) return;
        this._notifCenterBg.destroy_all_children();
        this._blurSlices = [];
        this._blurCenterSlice = null;
    }

    _ensureCardVisible(card) {
        if (!card || !this._notifScrollView?.vadjustment) return;
        try {
            const vAdj = this._notifScrollView.vadjustment;
            const [_, cardY] = card.get_transformed_position();
            const [__, scrollY] = this._notifScrollView.get_transformed_position();
            const cardTop = cardY - scrollY + vAdj.value;
            const cardBottom = cardTop + card.height;
            const visibleHeight = this._notifScrollView.height;
            const visibleBottom = vAdj.value + visibleHeight;

            if (card.height >= visibleHeight || cardTop < vAdj.value) {
                vAdj.value = Math.max(0, cardTop - 8);
            } else if (cardBottom > visibleBottom) {
                const maxVal = Math.max(0, vAdj.upper - vAdj.page_size);
                vAdj.value = Math.min(maxVal, cardBottom - visibleHeight + 8);
            }
        } catch (_) {}
    }

    _handleCardTargetHeightChange(card, targetH, currentH, isExpanding) {
        if (!this._notifCenterOpen || !this._notifCardsBox || !this._notifScrollView) return;

        this._isCardAnimating = true;

        const targetW = 460;
        const monitor = Main.layoutManager.primaryMonitor;
        const topY = this._notifCenterActor.y || 40;
        const maxCenterH = monitor ? Math.max(260, (monitor.y + monitor.height) - topY - 28) : 750;

        const [hdrMin, hdrNat] = this._notifHeaderBox ? this._notifHeaderBox.get_preferred_height(targetW) : [0, 44];
        const headerH = Math.max(36, Math.round(hdrNat || 44));
        const maxScrollH = Math.max(120, maxCenterH - headerH - 16);


        const children = this._notifCardsBox.get_children();
        let finalCardsH = 0;
        const spacing = 10;
        for (let i = 0; i < children.length; i++) {
            const ch = children[i];
            let chH = 0;
            if (ch === card) {
                chH = targetH;
            } else {
                chH = ch.height > 0 ? ch.height : Math.round(ch.get_preferred_height(targetW)[1]);
            }
            finalCardsH += chH;
            if (i > 0) finalCardsH += spacing;
        }
        finalCardsH += 16;


        const willNeedScroll = finalCardsH > maxScrollH;

        if (willNeedScroll) {
            this._notifScrollView.vscrollbar_policy = St.PolicyType.AUTOMATIC;
            const actualScrollH = maxScrollH;
            this._notifScrollView.height = actualScrollH;
            if (this._notifScrollWrapper) {
                this._notifScrollWrapper.height = actualScrollH;
            }
            const actualTotalH = Math.min(maxCenterH, headerH + actualScrollH + 16);
            this._notifCenterActor.height = actualTotalH;
            this._notifContentBox.height = actualTotalH;
            if (this._notifCenterBg) {
                this._notifCenterBg.height = actualTotalH;
            }
        } else {

            this._notifScrollView.vscrollbar_policy = St.PolicyType.NEVER;
            const actualScrollH = Math.max(50, finalCardsH);
            const actualTotalH = Math.min(maxCenterH, headerH + actualScrollH + 16);
            this._notifScrollView.height = actualScrollH;
            if (this._notifScrollWrapper) {
                this._notifScrollWrapper.height = actualScrollH;
            }
            this._notifCenterActor.height = actualTotalH;
            this._notifContentBox.height = actualTotalH;
            if (this._notifCenterBg) {
                this._notifCenterBg.height = actualTotalH;
            }
        }
    }

    _updateNotificationCenterGeometry() {
        if (!this._notifCenterActor || !this._notifContentBox) return;

        const targetW = 460;
        const monitor = Main.layoutManager.primaryMonitor;
        const topY = this._notifCenterActor.y || 40;
        const maxCenterH = monitor ? Math.max(260, (monitor.y + monitor.height) - topY - 28) : 750;

        const [hdrMin, hdrNat] = this._notifHeaderBox ? this._notifHeaderBox.get_preferred_height(targetW) : [0, 44];
        const headerH = Math.max(36, Math.round(hdrNat || 44));

        const hasCards = Boolean(this._notifCardsBox && this._notifCardsBox.get_n_children() > 0);

        let actualTotalH = 90;

        if (!hasCards) {
            const [emptyMin, emptyNat] = this._notifEmptyLabel ? this._notifEmptyLabel.get_preferred_height(targetW) : [0, 90];
            const emptyH = Math.max(70, Math.round(emptyNat || 90));
            actualTotalH = headerH + emptyH + 16;

            if (this._notifScrollWrapper) {
                this._notifScrollWrapper.height = 0;
                this._notifScrollWrapper.hide();
            }
            if (this._notifScrollView) {
                this._notifScrollView.height = 0;
            }
        } else {
            if (this._notifScrollWrapper) {
                this._notifScrollWrapper.show();
            }
            const maxScrollH = Math.max(120, maxCenterH - headerH - 16);
            let cardsH = 0;
            if (this._notifCardsBox) {
                for (const c of this._notifCardsBox.get_children()) {
                    if (!c.visible) continue;
                    let chH = 0;
                    if (c._macGroup) {
                        if (c._macGroup.isExpanded) {
                            let totalExpH = 0;
                            if (c._macGroup.expandedCardsBox && c._macGroup.expandedCardsBox.height > 0) {
                                totalExpH = c._macGroup.expandedCardsBox.height;
                            } else {
                                for (const it of c._macGroup.items) {
                                    let bH = 78;
                                    if (it.banner) {
                                        let [_, bNat] = it.banner.get_preferred_height(targetW);
                                        if (bNat > 30 && bNat < 500) bH = bNat;
                                        else if (it.banner.height > 30 && it.banner.height < 500) bH = it.banner.height;
                                    }
                                    totalExpH += Math.round(bH) + 8;
                                }
                                totalExpH += 36;
                            }
                            chH = totalExpH;
                        } else {
                            let topH = 78;
                            if (c._macGroup.topCardBox) {
                                let [_, tNat] = c._macGroup.topCardBox.get_preferred_height(targetW);
                                if (tNat > 0 && tNat < 300) topH = tNat;
                                else if (c._macGroup.topCardBox.height > 0 && c._macGroup.topCardBox.height < 300) topH = c._macGroup.topCardBox.height;
                            }
                            const extra = (c._macGroup.items.length >= 3) ? 16 : (c._macGroup.items.length >= 2 ? 8 : 0);
                            chH = Math.min(160, Math.max(50, topH + extra));
                        }
                    } else {
                        let [_, cNat] = c.get_preferred_height(targetW);
                        chH = (cNat > 0 && cNat < 300) ? cNat : (c.height || 78);
                        chH = Math.min(250, Math.max(50, chH));
                    }
                    cardsH += Math.round(chH) + 10;
                }
            }
            const actualScrollH = Math.min(maxScrollH, Math.max(50, cardsH));

            if (this._notifScrollView) {
                if (cardsH > maxScrollH) {
                    this._notifScrollView.vscrollbar_policy = St.PolicyType.AUTOMATIC;
                } else {
                    this._notifScrollView.vscrollbar_policy = St.PolicyType.NEVER;
                }
                this._notifScrollView.height = actualScrollH;
            }
            if (this._notifScrollWrapper) {
                this._notifScrollWrapper.height = actualScrollH;
            }
            actualTotalH = headerH + actualScrollH + 16;
        }

        actualTotalH = Math.min(maxCenterH, Math.max(90, Math.round(actualTotalH)));

        if (this._lastCenterW === targetW && this._lastCenterH === actualTotalH && this._notifCenterActor.height === actualTotalH) {
            if (this._notifCenterOpen) {
                this._syncNotifGlassRegions();
            }
            return;
        }
        this._lastCenterW = targetW;
        this._lastCenterH = actualTotalH;

        this._notifCenterActor.width = targetW;
        this._notifCenterActor.height = actualTotalH;
        this._notifContentBox.width = targetW;
        this._notifContentBox.height = actualTotalH;

        if (this._notifCenterBg) {
            this._notifCenterBg.width = targetW;
            this._notifCenterBg.height = actualTotalH;
            if (!this._blurCenterSlice) {
                this._rebuildGradientBlur(targetW, actualTotalH);
            } else {
                if (this._blurRebuildTimeout) {
                    GLib.source_remove(this._blurRebuildTimeout);
                    this._blurRebuildTimeout = 0;
                }
                this._blurRebuildTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 40, () => {
                    this._blurRebuildTimeout = 0;
                    if (this._notifCenterOpen && this._notifCenterBg) {
                        this._rebuildGradientBlur(this._notifCenterBg.width, this._notifCenterBg.height);
                    }
                    return GLib.SOURCE_REMOVE;
                });
            }
        }

        if (this._notifCenterOpen) {
            this._syncNotifBackdropBlur();
            this._syncNotifGlassRegions();
        }
    }

    _updateEmptyState(count) {
        if (count > 0) {
            this._notifEmptyLabel.hide();
            this._notifScrollWrapper.show();
            this._notifClearBtn.show();
        } else {
            this._notifEmptyLabel.show();
            this._notifScrollWrapper.hide();
            this._notifClearBtn.hide();
        }
        this._updateNotificationCenterGeometry();
    }

    _clearAllNotifications() {
        const sources = Main.messageTray ? Main.messageTray.getSources() : [];
        for (const source of sources) {
            const notifs = (source.notifications || []).slice();
            for (const notif of notifs) {
                try { notif.destroy(2); } catch (_) {}
            }
        }
        if (this._notifCardsBox) {
            for (const child of this._notifCardsBox.get_children()) {
                if (child._macGroup) {
                    child._macGroup.destroy();
                } else {
                    child.remove_all_transitions();
                    try { child.destroy(); } catch (_) {}
                }
            }
            this._notifCardsBox.remove_all_children();
        }
        if (this._notifEmptyLabel)
            this._updateEmptyState(0);
        this._updateNotificationCenterGeometry();
    }

    _openNotificationCenter() {

        const notifCtrl = globalThis._macNotificationsController ||
            Main.extensionManager?.lookup?.('blur-my-shell@aunetx')?.stateObj?._notifications_controller;
        const activeBanners = (notifCtrl && typeof notifCtrl.takeActiveBanners === 'function')
            ? notifCtrl.takeActiveBanners()
            : [];


        const qs = Main.panel?.statusArea?.quickSettings;
        if (qs?.menu?.isOpen) {
            qs.menu.close(BoxPointer.PopupAnimation.FADE);
        }
        if (globalThis._tahoeQSOpen && typeof globalThis._tahoeQSToggle === 'function') {
            globalThis._tahoeQSToggle();
        }
        if (Main.panel?.menuManager?.activeMenu && Main.panel.menuManager.activeMenu !== Main.panel?.statusArea?.dateMenu?.menu) {
            Main.panel.menuManager.activeMenu.close(BoxPointer.PopupAnimation.FADE);
        }

        const container = this._createNotificationCenterActor();
        if (!container) return;

        this._isNotifCenterClosing = false;
        this._notifCenterOpen = true;

        const reservedCards = this._populateNotificationCards(activeBanners);

        const dateMenu = Main.panel?.statusArea?.dateMenu;
        const [dmX, dmY] = dateMenu ? dateMenu.get_transformed_position() : [0, 0];
        const [dmW, dmH] = dateMenu ? dateMenu.get_transformed_size() : [0, 32];
        const monitor = Main.layoutManager.primaryMonitor;

        const targetW = 460;
        container.width = targetW;
        container.x = monitor.x + monitor.width - targetW - 12;
        container.y = (dmY || 0) + (dmH || 32) + 8;
        this._updateNotificationCenterGeometry();
        this._getNotifBlurActor();
        this._syncNotifBackdropBlur();
        if (this._notifBackdropBlur) {
            this._notifBackdropBlur.animateSlideIn(480, 320);
        }
        container.translation_x = 480;
        container.opacity = 0;
        container.visible = true;
        container.show();
        this._initNotifGlass().then(() => {
            if (this._notifGlass && !this._notifGlass.is_finalized?.()) {
                this._notifGlass._backdropLocked = false;
                if (typeof this._notifGlass.forceRefresh === 'function') {
                    this._notifGlass.forceRefresh(1);
                }
            }
            if (this._notifCenterOpen) this._syncNotifGlassRegions();
        });

        container.remove_all_transitions();
        container.ease({
            translation_x: 0,
            opacity: 255,
            duration: 320,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                this._syncNotifGlassRegions();
                if (this._notifGlass && !this._notifGlass.is_finalized?.()) {
                    this._notifGlass.wakeFrameSync?.();
                }
            },
        });


        if (reservedCards && reservedCards.length > 0) {
            const headerH = this._notifHeaderBox
                ? (this._notifHeaderBox.get_preferred_height(targetW)[1] || 42)
                : 42;
            const slotTargetX = container.x + Math.round((targetW - 395) / 2);

            let accumulatedSlotY = container.y + headerH + 4;
            for (let k = 0; k < reservedCards.length; k++) {
                const { card, activeBanner } = reservedCards[k];
                const bannerActor = activeBanner.banner;
                const slotTargetY = accumulatedSlotY;
                const cardH = card.get_preferred_height(395)[1] || 70;
                accumulatedSlotY += cardH + 10;

                const [bannerCurX, bannerCurY] = bannerActor.get_transformed_position();
                const startY = Number.isFinite(bannerCurY) ? bannerCurY : (container.y - 10);
                const startX = Number.isFinite(bannerCurX) ? bannerCurX : slotTargetX;

                const deltaY = slotTargetY - startY;
                const deltaX = slotTargetX - startX;

                bannerActor.remove_all_transitions();
                bannerActor.ease({
                    translation_y: deltaY,
                    translation_x: deltaX,
                    duration: 320,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    onComplete: () => {
                        card.opacity = 255;
                        if (bannerActor.get_parent()) {
                            bannerActor.get_parent().remove_child(bannerActor);
                        }
                        bannerActor.destroy();
                        if (notifCtrl && typeof notifCtrl._updateVisibility === 'function') {
                            notifCtrl._updateVisibility();
                        }
                    },
                });
            }
        }

        this._notifOpenedAt = Date.now();
        this._connectNotifCenterListeners();

        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            if (this._updateNotifFades) this._updateNotifFades();
            return GLib.SOURCE_REMOVE;
        });
    }

    _closeNotificationCenter() {
        if (!this._notifCenterActor || !this._notifCenterOpen) return;

        this._notifCenterOpen = false;
        this._isNotifCenterClosing = true;
        if (this._notifGlass && !this._notifGlass.is_finalized?.()) {
            this._notifGlass._backdropLocked = false;
        }
        this._lastCenterW = null;
        this._lastCenterH = null;
        this._lastBlurW = null;
        this._lastBlurH = null;
        if (this._blurRebuildTimeout) {
            GLib.source_remove(this._blurRebuildTimeout);
            this._blurRebuildTimeout = 0;
        }
        this._disconnectNotifCenterListeners();
        if (this._notifBackdropBlur) {
            this._notifBackdropBlur.animateSlideOut(480, 260);
        }

        const container = this._notifCenterActor;
        container.remove_all_transitions();
        container.ease({
            translation_x: 480,
            opacity: 0,
            duration: 260,
            mode: Clutter.AnimationMode.EASE_IN_CUBIC,
            onComplete: () => {
                this._isNotifCenterClosing = false;
                if (this._notifStageLoopId) {
                    try { global.stage.disconnect(this._notifStageLoopId); } catch (_) {}
                    this._notifStageLoopId = 0;
                }
                if (!this._notifCenterOpen) {
                    container.hide();
                    container.translation_x = 0;
                    if (this._notifGlass && !this._notifGlass.is_finalized?.()) {
                        this._notifGlass.hide();
                    }
                    if (this._notifBackdropBlur) {
                        this._notifBackdropBlur.hide();
                    }
                }
            },
        });
    }

    _connectNotifCenterListeners() {
        this._disconnectNotifCenterListeners();

        const container = this._notifCenterActor;
        if (!container) return;


        try {
            this._notifGrab = Main.pushModal(container, {
                actionMode: Shell.ActionMode.POPUP,
            });
        } catch (e) {
            console.error(`[MenuBar] pushModal error: ${e}`);
        }

        const handleOutsideOrKeyEvent = (_actor, event) => {
            if (!this._notifCenterOpen || !this._notifCenterActor) {
                return Clutter.EVENT_PROPAGATE;
            }

            const evType = event.type();

            if (evType === Clutter.EventType.KEY_PRESS) {
                if (event.get_key_symbol() === Clutter.KEY_Escape) {
                    this._closeNotificationCenter();
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            }

            if (evType === Clutter.EventType.BUTTON_PRESS || evType === Clutter.EventType.TOUCH_BEGIN) {

                if (this._notifOpenedAt && (Date.now() - this._notifOpenedAt < 250)) {
                    return Clutter.EVENT_PROPAGATE;
                }

                const targetActor = global.stage.get_event_actor(event);


                if (targetActor && (targetActor === container || container.contains(targetActor))) {
                    return Clutter.EVENT_PROPAGATE;
                }

                const [clickX, clickY] = event.get_coords();
                const [cx, cy] = container.get_transformed_position();
                const [cw, ch] = container.get_transformed_size();
                if (clickX >= cx && clickX <= cx + cw && clickY >= cy && clickY <= cy + ch) {
                    return Clutter.EVENT_PROPAGATE;
                }


                const dateMenu = Main.panel?.statusArea?.dateMenu;
                if (dateMenu) {
                    const [dx, dy] = dateMenu.get_transformed_position();
                    const [dw, dh] = dateMenu.get_transformed_size();
                    if (clickX >= dx && clickX <= dx + dw && clickY >= dy && clickY <= dy + dh) {
                        this._closeNotificationCenter();
                        return Clutter.EVENT_STOP;
                    }
                }


                const pmm = Main.panel?.menuManager;
                const clickedMenu = targetActor ? pmm?._findMenuForSource(targetActor) : null;

                this._closeNotificationCenter();

                if (clickedMenu && clickedMenu !== dateMenu?.menu) {
                    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        if (clickedMenu.isOpen) {
                            clickedMenu.close(BoxPointer.PopupAnimation.FADE);
                        } else {
                            clickedMenu.open(BoxPointer.PopupAnimation.FADE);
                        }
                        return GLib.SOURCE_REMOVE;
                    });
                    return Clutter.EVENT_STOP;
                }

                return Clutter.EVENT_STOP;
            }

            return Clutter.EVENT_PROPAGATE;
        };

        this._notifContainerCapturedId = container.connect('captured-event', handleOutsideOrKeyEvent);
        this._notifStageCapturedId = global.stage.connect('captured-event', handleOutsideOrKeyEvent);
    }

    _disconnectNotifCenterListeners() {
        if (this._notifGrab) {
            try {
                Main.popModal(this._notifGrab);
            } catch (_) {}
            this._notifGrab = null;
        }
        if (this._notifContainerCapturedId && this._notifCenterActor) {
            try {
                this._notifCenterActor.disconnect(this._notifContainerCapturedId);
            } catch (_) {}
            this._notifContainerCapturedId = 0;
        }
        if (this._notifStageCapturedId) {
            try {
                global.stage.disconnect(this._notifStageCapturedId);
            } catch (_) {}
            this._notifStageCapturedId = 0;
        }
        if (this._notifOutsideClickId) {
            try {
                global.stage.disconnect(this._notifOutsideClickId);
            } catch (_) {}
            this._notifOutsideClickId = 0;
        }
        if (this._notifEscapeKeyId) {
            try {
                global.stage.disconnect(this._notifEscapeKeyId);
            } catch (_) {}
            this._notifEscapeKeyId = 0;
        }
    }

    _setupDateMenuLayout(dateMenu) {
        if (!dateMenu?.menu?.box) return;
        try {
            const menuBox = dateMenu.menu.box;
            if (menuBox && menuBox._macHeader) {
                try { menuBox._macHeader.destroy(); } catch (_) {}
                delete menuBox._macHeader;
            }
            if (menuBox && menuBox._macBottom) {
                try { menuBox._macBottom.destroy(); } catch (_) {}
                delete menuBox._macBottom;
            }
        } catch (_) {}
    }

    _alignMenuRight(dateMenu) {

    }

    _scheduleReorder() {
        if (this._reorderTimeoutId) {
            GLib.source_remove(this._reorderTimeoutId);
            this._reorderTimeoutId = null;
        }
        if (this._initTimeoutId) {
            GLib.source_remove(this._initTimeoutId);
            this._initTimeoutId = null;
        }
        this._reorderTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, 50, () => {
            this._reorderTimeoutId = null;
            if (this.enabled) {
                if (Main.sessionMode?.isLocked || Main.sessionMode?.currentMode === 'unlock-dialog' || Main.screenShield?.locked || Main.screenShield?.active)
                    return GLib.SOURCE_REMOVE;
                this._reorderRightBox();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _reorderRightBox() {
        if (!Main.panel?._rightBox || !this.enabled) return;
        if (Main.sessionMode?.isLocked || Main.sessionMode?.currentMode === 'unlock-dialog' || Main.screenShield?.locked || Main.screenShield?.active) return;
        const rightBox = Main.panel._rightBox;
        const dateMenu = Main.panel.statusArea?.dateMenu;
        const quickSettings = Main.panel.statusArea?.quickSettings;

        const isAlive = (actor) => {
            if (!actor || actor._macIsExiting) return false;
            try {
                if (Object.prototype.toString.call(actor).includes('DISPOSED')) return false;
                const _ = actor.visible;
                return true;
            } catch (_e) {
                return false;
            }
        };

        const ensureInRightBox = (actor) => {
            if (!isAlive(actor) || actor._macIsExiting) return false;
            try {
                if (!rightBox.contains(actor)) {
                    const parent = actor.get_parent ? actor.get_parent() : null;
                    if (parent) parent.remove_child(actor);
                    rightBox.add_child(actor);
                }
                actor.visible = true;
                actor.show();
                return true;
            } catch (_e) {
                return false;
            }
        };

        const ccBtn = Main.panel.statusArea?.['ydotool-trigger-button']?.container
            || Main.panel.statusArea?.['ydotool-trigger-button'];

        const isMyContainer = (child) => {
            if (!child) return false;
            if (child === ccBtn || (ccBtn && child.contains && child.contains(ccBtn))) return true;
            if (child === quickSettings || child === quickSettings?.container || child?.name === 'quickSettings') return true;
            if (child === dateMenu || child === dateMenu?.container || child?.name === 'dateMenu') return true;
            if (child === this._privacyIndicator?.container || child === this._privacyIndicator) return true;
            if (child === this._wifiButton?.container || child === this._wifiButton) return true;
            if (child === this._bluetoothButton?.container || child === this._bluetoothButton) return true;
            if (child === this._volumeButton?.container || child === this._volumeButton) return true;
            if (child === this._batteryWidget?.container || child === this._batteryWidget) return true;
            if (child === Main.panel.statusArea?.['macw1y-airpods']?.container) return true;
            return false;
        };


        const externalIndicators = [];
        try {
            for (const child of rightBox.get_children()) {
                if (!isAlive(child)) continue;

                if (!isMyContainer(child)) {
                    try {
                        const role = Object.entries(Main.panel.statusArea || {}).find(([_, v]) => {
                            try { return v?.container === child || v === child; } catch (_e) { return false; }
                        })?.[0] || '';
                        const delName = child._delegate?.constructor?.name || '';
                        if (role.toLowerCase().includes('user') || delName.toLowerCase().includes('user') || (child.name && child.name.toLowerCase().includes('user'))) {
                            child.visible = false;
                            child.hide();
                            continue;
                        }


                        const castInd = Main.panel.statusArea?.['macScreenCast'];
                        const isCastActive = Boolean(castInd && (castInd.visible || castInd._isRecording || castInd._isSharing || Main.screenshotUI?.screencast_in_progress));
                        if (role === 'macScreenCast' && isCastActive) {
                            child.visible = true;
                            child.show();
                            child.set_width?.(-1);
                            const f = child.get_first_child?.();
                            if (f) f.visible = true;
                        }
                        const isHiddenSystem = ['tiling-assistant', 'unattended_upgrade', 'livepatch', 'software_update', 'screenRecording', 'screenSharing', 'dwellClick', 'a11y', 'macWifi', 'macBluetooth', 'macVolume', 'macBattery'].some(s => role.includes(s)) || (role === 'macScreenCast' && !isCastActive);
                        const isAppIndicator = role.startsWith('appindicator-') && !isHiddenSystem;
                        const isSubVisible = (c) => {
                            if (!c.visible) return false;
                            if (c.get_first_child) {
                                const f = c.get_first_child();
                                if (f && !f.visible) return false;
                            }
                            return true;
                        };

                        if (isHiddenSystem || (!isAppIndicator && !isSubVisible(child))) {
                            child.visible = false;
                            child.style = 'margin: 0 !important; padding: 0 !important; width: 0 !important; min-width: 0 !important; -natural-hpadding: 0 !important; -minimum-hpadding: 0 !important;';
                            continue;
                        }

                        if (child !== Main.panel.statusArea?.keyboard?.container) {
                            externalIndicators.push(child);
                        }
                    } catch (_e) {}
                }
            }
        } catch (_e) {}



        const desiredOrder = [];

        const castIndTop = Main.panel.statusArea?.['macScreenCast'];
        const isCastTopActive = Boolean(castIndTop && (castIndTop.visible || castIndTop._isRecording || castIndTop._isSharing || Main.screenshotUI?.screencast_in_progress));
        const macScreenCastBtn = castIndTop?.container || castIndTop;
        if (macScreenCastBtn && isCastTopActive && ensureInRightBox(macScreenCastBtn)) {
            macScreenCastBtn.y_align = Clutter.ActorAlign.CENTER;
            macScreenCastBtn.style = 'margin: 0 !important; padding: 0 !important;';
            macScreenCastBtn.set_width?.(-1);
            desiredOrder.push(macScreenCastBtn);
        }

        if (this._privacyIndicator?.container && isAlive(this._privacyIndicator.container)) {
            try {
                if (!rightBox.contains(this._privacyIndicator.container)) {
                    rightBox.add_child(this._privacyIndicator.container);
                }
                desiredOrder.push(this._privacyIndicator.container);
            } catch (_) {}
        }

        for (const ext of externalIndicators) {
            try {
                const role = Object.entries(Main.panel.statusArea || {}).find(([_, v]) => {
                    try { return v?.container === ext || v === ext; } catch (_e) { return false; }
                })?.[0] || '';
                if (role.includes('ydotool') || ext.accessible_name === 'Ydotool Trigger' || role.includes('run-cmd')) {
                    continue;
                }
                if (role.includes('kiwi-wifi-button') || role.includes('kiwi-search-button') ||
                    role.includes('macWifi') || role.includes('macBluetooth') || role.includes('macVolume') || role.includes('macBattery') || role === 'macScreenCast') {
                    continue;
                }
                if (ensureInRightBox(ext) && ext !== Main.panel.statusArea?.keyboard?.container) {
                    desiredOrder.push(ext);
                }
            } catch (_e) {}
        }


        // Which of these show is chosen in System Settings › Menu Bar.
        for (const [key, button] of [
            ['menubar-bluetooth', this._bluetoothButton],
            ['menubar-wifi', this._wifiButton],
            ['menubar-sound', this._volumeButton],
        ]) {
            const box = button?.container;
            if (!box)
                continue;
            const on = Boolean(globalThis._macTahoeSettings?.get_boolean(key));
            box.visible = on;
            button.visible = on;
            if (on && ensureInRightBox(box))
                desiredOrder.push(box);
        }

        if (ensureInRightBox(Main.panel.statusArea?.keyboard?.container)) {
            desiredOrder.push(Main.panel.statusArea.keyboard.container);
        }

        const spotlightBtn = Main.panel.statusArea?.['kiwi-search-button']?.container
            || Main.panel.statusArea?.['kiwi-search-button']
            || Main.panel.statusArea?.['spotlight']?.container
            || Main.panel.statusArea?.['spotlight'];
        if (spotlightBtn && ensureInRightBox(spotlightBtn)) {
            desiredOrder.push(spotlightBtn);
        }

        const kiwiBattery = Main.panel.statusArea?.['kiwi-wifi-button']?.container
            || Main.panel.statusArea?.['kiwi-wifi-button'];
        if (kiwiBattery && ensureInRightBox(kiwiBattery)) {
            desiredOrder.push(kiwiBattery);
            if (this._batteryWidget?.container) {
                this._batteryWidget.container.visible = false;
                this._batteryWidget.container.hide();
            }
        } else if (ensureInRightBox(this._batteryWidget?.container)) {
            desiredOrder.push(this._batteryWidget.container);
        }

        const airPods = Main.panel.statusArea?.['macw1y-airpods']?.container;
        if (airPods && rightBox.contains(airPods)) desiredOrder.push(airPods);

        if (ccBtn && ensureInRightBox(ccBtn)) {
            ccBtn.visible = true;
            ccBtn.show();
            desiredOrder.push(ccBtn);
            if (quickSettings?.container) {
                quickSettings.container.visible = false;
                quickSettings.container.hide();
            }
        } else if (ensureInRightBox(quickSettings?.container)) {
            desiredOrder.push(quickSettings.container);
        }

        if (ensureInRightBox(dateMenu?.container))
            desiredOrder.push(dateMenu.container);

        for (let i = 0; i < desiredOrder.length; i++) {
            try {
                rightBox.set_child_at_index(desiredOrder[i], i);
            } catch (_e) {}
        }

        this._patchAppIndicatorClickDelay();
        this._fixIndicatorShapes();
    }

    _fixIndicatorShapes() {
        const rightBox = Main.panel?._rightBox;
        if (!rightBox) return;

        const quickSettings = Main.panel.statusArea?.quickSettings;
        const dateMenu = Main.panel.statusArea?.dateMenu;

        try {
            for (const child of rightBox.get_children()) {
                if (child === Main.panel.statusArea?.['macw1y-airpods']?.container)
                    continue;
                try {

                    const ccBtn = Main.panel.statusArea?.['ydotool-trigger-button']?.container
                        || Main.panel.statusArea?.['ydotool-trigger-button'];
                    if (child === this._privacyIndicator?.container || child === this._privacyIndicator) {
                        this._privacyIndicator._sync?.();
                        continue;
                    }
                    if (child === ccBtn || (ccBtn && child.contains && child.contains(ccBtn))) {
                        child.visible = true;
                        child.show();
                        child.style = 'margin: 0 !important; padding: 0 !important; height: 28px !important; min-height: 28px !important; width: auto !important;';
                        const inner = child.get_first_child ? child.get_first_child() : child;
                        if (inner && inner.style !== undefined) {
                            inner.visible = true;
                            inner.show();
                            inner.style = 'margin: 2px 2px 2px 3px !important; padding: 0 6px !important; height: 28px !important; min-height: 28px !important; min-width: 28px !important; width: auto !important; -natural-hpadding: 6px !important; -minimum-hpadding: 6px !important;';
                        }
                        continue;
                    }
                    if (child === quickSettings || child === quickSettings?.container || child?.name === 'quickSettings' || (child.contains && child.contains(quickSettings))) {
                        if (ccBtn) {
                            child.visible = false;
                            child.hide();
                            continue;
                        }
                        child.visible = true;
                        child.show();
                        continue;
                    }
                    if (child === dateMenu || child === dateMenu?.container || child?.name === 'dateMenu') {
                        child.visible = true;
                        child.show();
                        child.style = 'margin: 0 !important; padding: 0 !important; height: 28px !important;';
                        const inner = child.get_first_child ? child.get_first_child() : child;
                        if (inner && inner.style !== undefined) {
                            inner.visible = true;
                            inner.show();
                            inner.style = 'margin: 0 !important; padding: 0 !important; height: 28px !important; min-width: auto !important;';
                        }
                        if (dateMenu?._clockDisplay) {
                            dateMenu._clockDisplay.style = 'padding-left: 6px !important; padding-right: 6px !important;';
                        }
                        continue;
                    }


                    const role = Object.entries(Main.panel.statusArea || {}).find(([_, v]) => {
                        try { return v?.container === child || v === child; } catch (_e) { return false; }
                    })?.[0] || '';

                    const castIndRow = Main.panel.statusArea?.['macScreenCast'];
                    const isCastRowActive = Boolean(castIndRow && (castIndRow.visible || castIndRow._isRecording || castIndRow._isSharing || Main.screenshotUI?.screencast_in_progress));
                    if (role === 'macScreenCast' && isCastRowActive) {
                        child.visible = true;
                        child.show();
                        child.set_width?.(-1);
                        const f = child.get_first_child?.();
                        if (f) f.visible = true;
                    }
                    const isHiddenSystem = ['tiling-assistant', 'unattended_upgrade', 'livepatch', 'software_update', 'screenRecording', 'screenSharing', 'dwellClick', 'a11y', 'macWifi', 'macBluetooth', 'macVolume', 'macBattery'].some(s => role.includes(s)) || (role === 'macScreenCast' && !isCastRowActive);
                    const isAppIndicator = role.startsWith('appindicator-') && !isHiddenSystem;

                    const isSubVisible = (c) => {
                        if (!c.visible) return false;
                        if (c.get_first_child) {
                            const f = c.get_first_child();
                            if (f && !f.visible) return false;
                        }
                        return true;
                    };

                    if (isHiddenSystem || (!isAppIndicator && !isSubVisible(child))) {
                        child.visible = false;
                        child.hide();
                        child.style = 'margin: 0 !important; padding: 0 !important; width: 0 !important; min-width: 0 !important; max-width: 0 !important; -natural-hpadding: 0 !important; -minimum-hpadding: 0 !important;';
                        continue;
                    }


                    child.visible = true;
                    child.clip_to_allocation = false;
                    child.width = -1;
                    if (!child.get_transition('opacity')) {
                        child.opacity = 255;
                    }
                    if (child !== quickSettings?.container) {
                        child.style = 'margin: 0 !important; padding: 0 !important; height: 28px !important; min-height: 28px !important; width: auto !important;';
                    }
                    child.set_y_align(Clutter.ActorAlign.CENTER);

                    const btn = child.get_first_child ? child.get_first_child() : child;
                    if (btn && btn.style !== undefined) {
                        if (btn.has_style_class_name && btn.has_style_class_name('clock-display')) {
                            btn.style = 'margin: 0 !important; padding: 0 !important; height: 28px !important; min-width: auto !important;';
                            if (dateMenu?._clockDisplay) {
                                dateMenu._clockDisplay.style = 'padding-left: 6px !important; padding-right: 6px !important;';
                            }
                        } else {
                            btn.style = 'margin: 2px 3px !important; padding: 0 7px !important; height: 28px !important; min-height: 28px !important; min-width: 30px !important; width: auto !important; -natural-hpadding: 7px !important; -minimum-hpadding: 7px !important;';
                        }
                    }


                    if (child.get_children) {
                        for (const sub of child.get_children()) {
                            try {
                                sub.set_x_align(Clutter.ActorAlign.CENTER);
                                sub.set_y_align(Clutter.ActorAlign.CENTER);

                                if (sub.has_style_class_name && sub.has_style_class_name('system-status-icon')) {
                                    sub.style = 'padding: 0 !important; margin: 0 !important;';
                                }

                                if (sub instanceof St.BoxLayout) {
                                    sub.spacing = 0;
                                    for (const item of sub.get_children()) {
                                        try {
                                            item.set_x_align(Clutter.ActorAlign.CENTER);
                                            item.set_y_align(Clutter.ActorAlign.CENTER);
                                            if (item.has_style_class_name && item.has_style_class_name('system-status-icon')) {
                                                item.style = 'padding: 0 !important; margin: 0 !important;';
                                            }

                                            if (item instanceof St.Label && (!item.text || item.text.trim() === '')) {
                                                item.visible = false;
                                                item.width = 0;
                                            }
                                        } catch (_e) {}
                                    }
                                }
                            } catch (_e) {}
                        }
                    }
                } catch (_e) {}
            }
        } catch (_e) {}


        try {
            if (dateMenu?.container) {
                dateMenu.container.visible = true;
                dateMenu.container.show();
                dateMenu.container.style = 'margin: 0 !important; padding: 0 !important; height: 28px !important;';
            }
            if (dateMenu) {
                dateMenu.style = 'margin: 0 !important; padding: 0 !important; height: 28px !important;';
                if (dateMenu._clockDisplay) {
                    dateMenu._clockDisplay.style = 'padding-left: 6px !important; padding-right: 6px !important;';
                }
            }
        } catch (_e) {}


        try {
            const ccBtn = Main.panel.statusArea?.['ydotool-trigger-button']?.container
                || Main.panel.statusArea?.['ydotool-trigger-button'];
            if (ccBtn) {
                ccBtn.visible = true;
                ccBtn.show();
                ccBtn.style = 'margin: 0 !important; padding: 0 !important; height: 28px !important; min-height: 28px !important; width: auto !important;';
                const inner = ccBtn.get_first_child ? ccBtn.get_first_child() : ccBtn;
                if (inner) {
                    inner.visible = true;
                    inner.show();
                    inner.style = 'margin: 2px 2px 2px 3px !important; padding: 0 6px !important; height: 28px !important; min-height: 28px !important; min-width: 28px !important; width: auto !important; -natural-hpadding: 6px !important; -minimum-hpadding: 6px !important;';
                }
                if (quickSettings) {
                    quickSettings.visible = false;
                    quickSettings.hide();
                    if (quickSettings.container) {
                        quickSettings.container.visible = false;
                        quickSettings.container.hide();
                    }
                }
            } else if (quickSettings) {
                quickSettings.visible = true;
                quickSettings.show();
                quickSettings._minHPadding = 0;
                quickSettings._natHPadding = 0;
                quickSettings.style = 'margin: 0 !important; padding: 0 !important; height: 28px !important; min-height: 28px !important;';
                if (quickSettings.container) {
                    quickSettings.container.visible = true;
                    quickSettings.container.show();
                    quickSettings.container.style = 'margin: 0 !important; padding: 0 !important; height: 28px !important; min-height: 28px !important;';
                }
                if (this._ccIcon) {
                    this._ccIcon.visible = true;
                    this._ccIcon.show();
                }
            }
        } catch (_e) {}
    }

    _setupMenubarActorAnimations() {
        this._cleanupMenubarActorAnimations();
        this._menubarAnimSignalIds = [];

        const hookChild = (child, isInitial = false) => {
            if (!child || child._macAnimHooked) return;
            child._macAnimHooked = true;


            if (isInitial) {
                child._macEntranceDone = true;
                child.clip_to_allocation = false;
                child.width = -1;
                child.opacity = 255;
                return;
            }


            const triggerEntrance = () => {
                if (!child || child._destroyed || child._macEntranceDone)
                    return;
                child._macEntranceDone = true;
                child.clip_to_allocation = false;
                child.width = -1;
                child.opacity = 0;

                child.ease({
                    opacity: 255,
                    duration: 260,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: () => {
                        if (!child._destroyed) {
                            child.opacity = 255;
                            child.width = -1;
                            child.clip_to_allocation = false;
                        }
                    },
                    onStopped: () => {
                        if (!child._destroyed) {
                            child.opacity = 255;
                            child.width = -1;
                            child.clip_to_allocation = false;
                        }
                    }
                });
            };

            if (child.visible) {
                triggerEntrance();
            } else {
                const sigId = child.connect('notify::visible', () => {
                    if (child.visible && !child._macEntranceDone) {
                        triggerEntrance();
                    }
                });
                this._menubarAnimSignalIds.push({ actor: child, id: sigId });
            }
        };

        if (Main.panel?._rightBox) {
            Main.panel._rightBox.get_children().forEach(c => hookChild(c, true));
            const rightId = Main.panel._rightBox.connect('child-added', (_box, child) => {
                if (this.enabled) hookChild(child, false);
            });
            this._menubarAnimSignalIds.push({ actor: Main.panel._rightBox, id: rightId });
        }

        if (Main.panel?._leftBox) {
            Main.panel._leftBox.get_children().forEach(c => hookChild(c, true));
            const leftId = Main.panel._leftBox.connect('child-added', (_box, child) => {
                if (this.enabled) hookChild(child, false);
            });
            this._menubarAnimSignalIds.push({ actor: Main.panel._leftBox, id: leftId });
        }
    }

    _cleanupMenubarActorAnimations() {
        if (this._menubarAnimSignalIds) {
            for (const item of this._menubarAnimSignalIds) {
                try {
                    if (item.actor && !item.actor._destroyed) {
                        item.actor.disconnect(item.id);
                    }
                } catch (_) {}
            }
            this._menubarAnimSignalIds = [];
        }
    }

    disable() {
        if (!this.enabled)
            return;
        this.enabled = false;
        globalThis._macMenuBarReady = false;
        this._cleanupMenubarActorAnimations();
        if (globalThis._macNotificationCenter === this) {
            globalThis._macNotificationCenter = null;
        }

        if (this._reorderTimeoutId) {
            GLib.source_remove(this._reorderTimeoutId);
            this._reorderTimeoutId = null;
        }


        const customWidgets = [
            this._privacyIndicator,
            this._wifiButton,
            this._bluetoothButton,
            this._volumeButton,
            this._batteryWidget,
        ];

        for (const w of customWidgets) {
            if (w) {
                try {
                    const c = w.container || w;
                    const p = c.get_parent ? c.get_parent() : null;
                    if (p) p.remove_child(c);
                } catch (_e) {}
                try {
                    w.destroy();
                } catch (_e) {}
            }
        }
        this._privacyIndicator = null;
        this._wifiButton = null;
        this._bluetoothButton = null;
        this._volumeButton = null;
        this._batteryWidget = null;


        try {
            Main.panel.statusArea?.keyboard?.menu?.disconnectObject(this);
        } catch (_e) {}


        const quickSettings = Main.panel?.statusArea?.quickSettings;
        if (quickSettings) {
            if (this._macControlCenter) {
                try { this._macControlCenter.destroy(); } catch (_) {}
                this._macControlCenter = null;
            }
            if (quickSettings.menu?._grid) {
                quickSettings.menu._grid.visible = true;
                quickSettings.menu._grid.show();
                quickSettings.menu._grid.style = null;
            }
            if (this._ccIcon) {
                try {
                    quickSettings.remove_child(this._ccIcon);
                    this._ccIcon.destroy();
                } catch (_e) {}
                this._ccIcon = null;
            }
            if (quickSettings._indicators) {
                quickSettings._indicators.visible = true;
                if (quickSettings._indicators.get_parent() !== quickSettings) {
                    quickSettings.insert_child_at_index(quickSettings._indicators, 0);
                }
            }
            quickSettings.remove_style_class_name('mac-control-center-button');
            quickSettings.style = null;

            if (quickSettings.menu?._boxPointer) {
                const bp = quickSettings.menu._boxPointer;
                delete bp.open;
                delete bp.close;
                delete bp._reposition;
            }
            this._cleanupActiveEffects();
        }


        const dateMenu = Main.panel?.statusArea?.dateMenu;
        if (dateMenu?.container) {
            if (dateMenu._directClickId) {
                try { dateMenu.disconnect(dateMenu._directClickId); } catch (_) {}
                dateMenu._directClickId = null;
            }
            if (dateMenu._directTouchId) {
                try { dateMenu.disconnect(dateMenu._directTouchId); } catch (_) {}
                dateMenu._directTouchId = null;
            }
            const container = dateMenu.container;
            const currentParent = container.get_parent();
            if (currentParent)
                currentParent.remove_child(container);

            const targetParent = this._origDateMenuParent || Main.panel._centerBox;
            if (targetParent)
                targetParent.add_child(container);

            if (container._clickConnId) {
                try { container.disconnect(container._clickConnId); } catch (_) {}
                container._clickConnId = null;
            }

            if (dateMenu.menu) {
                if (dateMenu.menu._origOpen) {
                    dateMenu.menu.open = dateMenu.menu._origOpen;
                    delete dateMenu.menu._origOpen;
                }
                if (dateMenu.menu._origToggle) {
                    dateMenu.menu.toggle = dateMenu.menu._origToggle;
                    delete dateMenu.menu._origToggle;
                }
                if (dateMenu.menu._origClose) {
                    dateMenu.menu.close = dateMenu.menu._origClose;
                    delete dateMenu.menu._origClose;
                }
                dateMenu.menu._arrowAlignment = 0.5;
                if (typeof dateMenu.menu.setSourceAlignment === 'function')
                    dateMenu.menu.setSourceAlignment(0.5);
            }
        }

        this._disconnectNotifCenterListeners?.();
        if (this._notifStageLoopId) {
            try { global.stage.disconnect(this._notifStageLoopId); } catch (_) {}
            this._notifStageLoopId = 0;
        }
        if (this._notifGlass) {
            try { this._notifGlass.destroy(); } catch (_) {}
            this._notifGlass = null;
        }
        if (this._notifCenterActor) {
            try { this._notifCenterActor.destroy(); } catch (_) {}
            this._notifCenterActor = null;
        }
        if (this._ccBackdropBlur) {
            try { this._ccBackdropBlur.destroy(); } catch (_) {}
            this._ccBackdropBlur = null;
        }
        if (this._notifBackdropBlur) {
            try { this._notifBackdropBlur.destroy(); } catch (_) {}
            this._notifBackdropBlur = null;
        }

        if (this._qsHoverSwitchId && Main.panel?.statusArea?.quickSettings) {
            try { Main.panel.statusArea.quickSettings.disconnect(this._qsHoverSwitchId); } catch (_) {}
            this._qsHoverSwitchId = null;
        }
        if (Main.panel?.statusArea?.quickSettings?.menu?._macNotifCloseConn) {
            try { Main.panel.statusArea.quickSettings.menu.disconnect(Main.panel.statusArea.quickSettings.menu._macNotifCloseConn); } catch (_) {}
            delete Main.panel.statusArea.quickSettings.menu._macNotifCloseConn;
        }
        if (this._dmHoverSwitchId && Main.panel?.statusArea?.dateMenu) {
            try { Main.panel.statusArea.dateMenu.disconnect(this._dmHoverSwitchId); } catch (_) {}
            this._dmHoverSwitchId = null;
        }
        if (this._dmContainerHoverSwitchId && Main.panel?.statusArea?.dateMenu?.container) {
            try { Main.panel.statusArea.dateMenu.container.disconnect(this._dmContainerHoverSwitchId); } catch (_) {}
            this._dmContainerHoverSwitchId = null;
        }

        if (Main.panel?.menuManager?._macOrigChangeMenu) {
            Main.panel.menuManager._changeMenu = Main.panel.menuManager._macOrigChangeMenu;
            delete Main.panel.menuManager._macOrigChangeMenu;
        }

        if (this._stylingMonitor) {
            try { this._stylingMonitor.cancel(); } catch (_e) {}
            this._stylingMonitor = null;
        }

        if (this._appIndicatorAddedSig && Main.panel?._rightBox) {
            try { Main.panel._rightBox.disconnect(this._appIndicatorAddedSig); } catch (_) {}
            this._appIndicatorAddedSig = null;
        }

        if (this._macInputSwitcher) {
            try { this._macInputSwitcher.disable(); } catch (_e) {}
            this._macInputSwitcher = null;
        }

        if (typeof this.connections?.disconnect_all === 'function') {
            this.connections.disconnect_all();
        } else if (Array.isArray(this.connections)) {
            for (const c of this.connections) {
                if (typeof c?.disconnect_all === 'function') c.disconnect_all();
            }
        }
        this._cleanupMenuHoverGlide();
    }

    _setupMenuHoverGlide() {
        this._cleanupMenuHoverGlide();
        this._trackedMenus = new Set();
        this._hoverGlideDisposed = false;

        const attachToMenu = (menu) => {
            if (this._hoverGlideDisposed || !menu || !menu.box || menu._hasHoverTracker || menu._macHoverTracker) return;
            const isQuickSettings = menu.constructor.name === 'QuickSettingsMenu' || !!menu._grid;
            if (isQuickSettings) return;
            menu._hasHoverTracker = true;
            try {
                const tracker = new MenuHoverTracker(menu);
                menu._macHoverTracker = tracker;
                this._trackedMenus.add(tracker);
            } catch (_) {}
        };

        for (const m of (Main.panel.menuManager?._menus || [])) {
            attachToMenu(m);
        }

        for (const key of Object.keys(Main.panel.statusArea || {})) {
            const btn = Main.panel.statusArea[key];
            if (btn?.menu) {
                attachToMenu(btn.menu);
            }
        }

        if (!this._origPopupMenuInit) {
            const origInit = PopupMenu.PopupMenu.prototype._init;
            this._origPopupMenuInit = origInit;
            const self = this;
            const initWrapper = function(...args) {
                origInit.apply(this, args);
                if (!self._hoverGlideDisposed) {
                    try { attachToMenu(this); } catch (_) {}
                }
            };
            this._popupMenuInitWrapper = initWrapper;
            PopupMenu.PopupMenu.prototype._init = initWrapper;
        }

        if (!this._origPopupMenuOpen) {
            const origOpen = PopupMenu.PopupMenu.prototype.open;
            this._origPopupMenuOpen = origOpen;
            const self = this;
            const openWrapper = function(animate) {
                if (!self._hoverGlideDisposed) {
                    try { attachToMenu(this); } catch (_) {}
                }
                return origOpen.call(this, animate);
            };
            this._popupMenuOpenWrapper = openWrapper;
            PopupMenu.PopupMenu.prototype.open = openWrapper;
        }

        if (Main.panel.menuManager && !this._origMenuManagerAdd) {
            const origMenuAdd = Main.panel.menuManager.addMenu;
            this._origMenuManagerAdd = origMenuAdd;
            const self = this;
            const addWrapper = function(menu, position) {
                if (!self._hoverGlideDisposed) {
                    try { attachToMenu(menu); } catch (_) {}
                }
                return origMenuAdd.call(this, menu, position);
            };
            this._menuManagerAddWrapper = addWrapper;
            Main.panel.menuManager.addMenu = addWrapper;
        }
    }

    _cleanupMenuHoverGlide() {
        this._hoverGlideDisposed = true;
        if (this._origPopupMenuInit) {
            try {
                if (PopupMenu.PopupMenu.prototype._init === this._popupMenuInitWrapper)
                    PopupMenu.PopupMenu.prototype._init = this._origPopupMenuInit;
            } catch (_) {}
            this._origPopupMenuInit = null;
            this._popupMenuInitWrapper = null;
        }
        if (this._origPopupMenuOpen) {
            try {
                if (PopupMenu.PopupMenu.prototype.open === this._popupMenuOpenWrapper)
                    PopupMenu.PopupMenu.prototype.open = this._origPopupMenuOpen;
            } catch (_) {}
            this._origPopupMenuOpen = null;
            this._popupMenuOpenWrapper = null;
        }
        if (this._origMenuManagerAdd && Main.panel.menuManager) {
            try {
                if (Main.panel.menuManager.addMenu === this._menuManagerAddWrapper)
                    Main.panel.menuManager.addMenu = this._origMenuManagerAdd;
            } catch (_) {}
            this._origMenuManagerAdd = null;
            this._menuManagerAddWrapper = null;
        }
        if (this._trackedMenus) {
            for (const t of this._trackedMenus) {
                try { t.destroy(); } catch (_) {}
            }
            this._trackedMenus.clear();
        }
    }
};
