// SPDX-License-Identifier: GPL-3.0-or-later



import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import Cairo from 'cairo';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import {getTopbarInk, watchInk} from './tahoeInk.js';

let _batteryButton = null;
let _batteryBox = null;
let _batteryLabel = null;
let _batteryDrawingArea = null;
let _batteryProxy = null;
let _batteryChangedId = 0;
let _clickId = 0;
let _searchButton = null;
let _interfaceSettings = null;
let _interfaceChangedId = 0;
let _currentBatteryPercentage = 100;
let _currentBatteryState = 2;
let _inkUnwatch = null;

function _onBatteryRepaint(area) {
    if (!area)
        return;
    const cr = area.get_context();
    const [sw, sh] = area.get_surface_size();
    const aw = area.width || 27;
    const ah = area.height || 16;
    if (!sw || !sh) {
        cr.$dispose();
        return;
    }

    cr.save();
    cr.scale(sw / aw, sh / ah);
    cr.setOperator(Cairo.Operator.CLEAR);
    cr.paint();
    cr.setOperator(Cairo.Operator.OVER);

    const percentage = _currentBatteryPercentage;
    const state = _currentBatteryState;
    const charging = (state === 1 || state === 5);
    const pct = Math.max(0, Math.min(1.0, percentage / 100.0));

    let isDarkInk = false;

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
    if (isDarkInk) {
        cr.setSourceRGBA(0.0, 0.0, 0.0, 0.28);
    } else {
        cr.setSourceRGBA(1.0, 1.0, 1.0, 0.40);
    }
    cr.fill();


    cr.newSubPath();
    cr.arc(nx + nw - nr, ny + nr, nr, -Math.PI / 2, 0);
    cr.arc(nx + nw - nr, ny + nh - nr, nr, 0, Math.PI / 2);
    cr.lineTo(nx, ny + nh);
    cr.lineTo(nx, ny);
    cr.closePath();
    if (isDarkInk) {
        cr.setSourceRGBA(0.0, 0.0, 0.0, 0.28);
    } else {
        cr.setSourceRGBA(1.0, 1.0, 1.0, 0.40);
    }
    cr.fill();


    if (pct > 0.005) {
        cr.save();
        roundedRect(bx, by, bw, bh, br);
        cr.clip();

        const fillW = bw * pct;
        cr.rectangle(bx, by, fillW, bh);

        if (charging) {
            cr.setSourceRGBA(1.0, 1.0, 1.0, 1.0);
        } else if (pct <= 0.10) {
            cr.setSourceRGBA(255 / 255, 59 / 255, 48 / 255, 1.0);
        } else if (pct <= 0.20) {
            cr.setSourceRGBA(255 / 255, 204 / 255, 0 / 255, 1.0);
        } else if (isDarkInk) {
            cr.setSourceRGBA(0.0, 0.0, 0.0, 1.0);
        } else {
            cr.setSourceRGBA(1.0, 1.0, 1.0, 1.0);
        }
        cr.fill();
        cr.restore();
    }


    if (charging && _boltAlpha > 0.01) {
        cr.save();
        const cx = bx + bw / 2.0;
        const cy = by + bh / 2.0;

        const boltPath = () => {
            cr.newPath();
            cr.moveTo(cx + 0.4, cy - 7.0);
            cr.lineTo(cx - 3.6, cy - 0.6);
            cr.lineTo(cx + 0.2, cy + 0.8);
            cr.lineTo(cx - 0.4, cy + 7.0);
            cr.lineTo(cx + 3.6, cy + 0.6);
            cr.lineTo(cx - 0.2, cy - 0.8);
            cr.closePath();
        };

        boltPath();
        cr.setLineWidth(1.0);
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        cr.setSourceRGBA(0.0, 0.0, 0.0, 0.20 * _boltAlpha);
        cr.stroke();

        boltPath();
        cr.setSourceRGBA(40 / 255, 205 / 255, 65 / 255, _boltAlpha);
        cr.fill();

        cr.restore();
    }

    cr.restore();
    cr.$dispose();
}

let _batteryLastShowPercentage = undefined;
let _boltAlpha = 1.0;
let _boltAnimId = 0;
let _lastChargingState = null;

function _stopBoltAnim() {
    if (_boltAnimId) {
        try { GLib.source_remove(_boltAnimId); } catch (_) {}
        _boltAnimId = 0;
    }
}

function _startBoltFadeIn() {
    _stopBoltAnim();
    _boltAlpha = 0.0;
    const startUs = GLib.get_monotonic_time();
    const durationUs = 280000;
    _boltAnimId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 8, () => {
        const elapsed = GLib.get_monotonic_time() - startUs;
        const t = Math.max(0.0, Math.min(1.0, elapsed / durationUs));
        _boltAlpha = 1.0 - Math.pow(1.0 - t, 3);
        try { _batteryDrawingArea?.queue_repaint(); } catch (_) {}
        if (t >= 1.0) {
            _boltAlpha = 1.0;
            _boltAnimId = 0;
            return GLib.SOURCE_REMOVE;
        }
        return GLib.SOURCE_CONTINUE;
    });
}

function _syncBatteryPercentageVisibility() {
    if (!_batteryLabel && _batteryButton) {
        try {
            const box = _batteryButton.get_child_at_index(0);
            _batteryLabel = box?.get_children?.()?.find(c => c instanceof St.Label) || null;
        } catch (_) {}
    }
    if (!_batteryLabel && Main.panel.statusArea['kiwi-wifi-button']) {
        try {
            const box = Main.panel.statusArea['kiwi-wifi-button'].get_child_at_index(0);
            _batteryLabel = box?.get_children?.()?.find(c => c instanceof St.Label) || null;
        } catch (_) {}
    }
    if (!_batteryLabel)
        return;
    let showPercentage = false;
    try {
        if (!_interfaceSettings)
            _interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
        showPercentage = _interfaceSettings.get_boolean('show-battery-percentage');
    } catch (_) {
        showPercentage = false;
    }

    const box = _batteryLabel.get_parent();
    if (box && box.spacing !== 0) {
        box.spacing = 0;
    }

    if (_batteryLastShowPercentage === undefined) {
        _batteryLastShowPercentage = showPercentage;
        _batteryLabel.clip_to_allocation = true;
        _batteryLabel.visible = showPercentage;
        _batteryLabel.opacity = showPercentage ? 255 : 0;
        _batteryLabel.margin_right = showPercentage ? 6 : 0;
        _batteryLabel.width = showPercentage ? -1 : 0;
        if (!showPercentage) {
            _batteryLabel.text = '';
        } else if (_currentBatteryPercentage !== null) {
            _batteryLabel.text = `${Math.round(_currentBatteryPercentage)}%`;
        }
        return;
    }

    if (_batteryLastShowPercentage === showPercentage) {
        if (!showPercentage) {
            _batteryLabel.visible = false;
            _batteryLabel.opacity = 0;
            _batteryLabel.width = 0;
            _batteryLabel.margin_right = 0;
            _batteryLabel.text = '';
        }
        return;
    }

    _batteryLastShowPercentage = showPercentage;
    _batteryLabel.remove_all_transitions();
    _batteryLabel.clip_to_allocation = true;

    if (showPercentage) {
        _batteryLabel.visible = true;
        _batteryLabel.opacity = 0;
        _batteryLabel.width = 0;
        _batteryLabel.margin_right = 0;
        if (_currentBatteryPercentage !== null) {
            _batteryLabel.text = `${Math.round(_currentBatteryPercentage)}%`;
        }

        let [, natW] = _batteryLabel.get_preferred_width(-1);
        if (natW <= 0) natW = 39;

        _batteryLabel.ease({
            width: natW,
            margin_right: 6,
            opacity: 255,
            duration: 350,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                if (_batteryLabel)
                    _batteryLabel.width = -1;
            }
        });
    } else {
        const curW = _batteryLabel.width > 0 ? _batteryLabel.width : _batteryLabel.get_preferred_width(-1)[1];
        _batteryLabel.width = curW;

        _batteryLabel.ease({
            width: 0,
            margin_right: 0,
            opacity: 0,
            duration: 300,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                if (_batteryLabel) {
                    _batteryLabel.visible = false;
                    _batteryLabel.width = 0;
                    _batteryLabel.margin_right = 0;
                    _batteryLabel.text = '';
                }
            }
        });
    }
}

function _openPowerSettings() {

    try {
        GLib.spawn_command_line_async('gnome-control-center power');
        return;
    } catch (_) {

    }
    try {
        Gio.AppInfo.launch_default_for_uri('settings://power', null);
    } catch (_) {

    }
}

function _iconForLevel(percentage, state) {


    const charging = state === 1 || state === 5;
    const full = state === 4 || percentage >= 99.5;
    if (full)
        return charging ? 'battery-level-100-charged-symbolic' : 'battery-level-100-charged-symbolic';
    let level = Math.round(percentage / 10) * 10;
    level = Math.max(0, Math.min(90, level));
    if (charging)
        return `battery-level-${level}-charging-symbolic`;
    return `battery-level-${level}-symbolic`;
}

function _updateBattery() {
    try {
        if (!_batteryProxy || !_batteryLabel || !_batteryDrawingArea)
            return;
        // Desktop PCs have no battery of their own (mice and headphones do not count)
        const present = _batteryProxy.get_cached_property('IsPresent')?.unpack() ?? false;
        const supply = _batteryProxy.get_cached_property('PowerSupply')?.unpack() ?? false;
        if (_batteryButton) {
            _batteryButton.visible = present && supply;
            if (!_batteryButton.visible)
                return;
        }
        _syncBatteryPercentageVisibility();
        const pctProp = _batteryProxy.get_cached_property('Percentage');
        const stateProp = _batteryProxy.get_cached_property('State');
        if (!pctProp || !stateProp)
            return;
        const percentage = pctProp.unpack();
        const state = stateProp.unpack();
        const charging = (state === 1 || state === 5);
        if (_lastChargingState === null) {
            _boltAlpha = charging ? 1.0 : 0.0;
        } else if (charging && !_lastChargingState) {
            _startBoltFadeIn();
        } else if (!charging && _lastChargingState) {
            _stopBoltAnim();
            _boltAlpha = 0.0;
        }
        _lastChargingState = charging;
        _currentBatteryPercentage = percentage;
        _currentBatteryState = state;
        let showPercentage = false;
        try {
            if (!_interfaceSettings)
                _interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
            showPercentage = _interfaceSettings.get_boolean('show-battery-percentage');
        } catch (_) {
            showPercentage = false;
        }
        if (showPercentage) {
            _batteryLabel.text = `${Math.round(percentage)}%`;
        } else {
            _batteryLabel.text = '';
            _batteryLabel.visible = false;
            _batteryLabel.opacity = 0;
            _batteryLabel.width = 0;
            _batteryLabel.margin_right = 0;
        }
        _batteryDrawingArea.queue_repaint();
    } catch (_) {

    }
}

function _initBatteryProxy() {
    try {
        const upower = new Gio.DBusProxy({
            g_connection: Gio.DBus.system,
            g_interface_name: 'org.freedesktop.UPower',
            g_object_path: '/org/freedesktop/UPower',
            g_name: 'org.freedesktop.UPower',
            g_flags: Gio.DBusProxyFlags.NONE,
        });
        upower.init_async(GLib.PRIORITY_DEFAULT, null, (proxy, res) => {
            let batteryPath = null;
            try {
                proxy.init_finish(res);
                let devices = [];
                try {
                    const variant = proxy.call_sync('EnumerateDevices', null, Gio.DBusCallFlags.NONE, -1, null);
                    if (variant)
                        devices = variant.deep_unpack ? variant.deep_unpack()[0] : [];
                } catch (_) {
                    devices = [];
                }
                if (Array.isArray(devices) && devices.length)
                    batteryPath = devices.find(p => /battery_BAT\d+/i.test(p)) || null;
            } catch (_) {
                batteryPath = null;
            }
            if (!batteryPath)
                batteryPath = '/org/freedesktop/UPower/devices/battery_BAT0';

            const makeDevice = path => {
                try {
                    const dev = new Gio.DBusProxy({
                        g_connection: Gio.DBus.system,
                        g_interface_name: 'org.freedesktop.UPower.Device',
                        g_object_path: path,
                        g_name: 'org.freedesktop.UPower',
                        g_flags: Gio.DBusProxyFlags.NONE,
                    });
                    dev.init_async(GLib.PRIORITY_DEFAULT, null, (dp, dr) => {
                        try {
                            dp.init_finish(dr);
                            _batteryProxy = dp;
                            _updateBattery();
                            try {
                                if (_batteryChangedId && _batteryProxy)
                                    _batteryProxy.disconnect(_batteryChangedId);
                            } catch (_) {   }
                            _batteryChangedId = 0;
                            try {
                                _batteryChangedId = _batteryProxy.connect('g-properties-changed', _updateBattery);
                            } catch (_) {
                                _batteryChangedId = 0;
                            }
                        } catch (_) {

                            if (path.endsWith('BAT0'))
                                makeDevice('/org/freedesktop/UPower/devices/battery_BAT1');
                        }
                    });
                } catch (_) {

                }
            };
            makeDevice(batteryPath);
        });
    } catch (_) {

    }
}

function _toggleSpotlight() {
    try {
        if (typeof globalThis._macSpotlightToggle === 'function') {
            globalThis._macSpotlightToggle();
            return;
        }
        if (typeof globalThis.toggleMacSpotlight === 'function') {
            globalThis.toggleMacSpotlight();
            return;
        }
    } catch (_) {

    }
    try {
        Main.overview.toggle();
    } catch (_) {

    }
}

export function enable() {
    if (!_batteryButton && !Main.panel.statusArea['kiwi-wifi-button']) {
        if (!_interfaceSettings) {
            try {
                _interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
            } catch (_) {}
        }
        let initialShowPct = false;
        try {
            initialShowPct = _interfaceSettings ? _interfaceSettings.get_boolean('show-battery-percentage') : false;
        } catch (_) {}

        _batteryButton = new PanelMenu.Button(0.0, 'Battery', true);
        _batteryBox = new St.BoxLayout({
            style_class: 'kiwi-battery-box',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        _batteryLabel = new St.Label({
            style_class: 'kiwi-battery-label',
            text: '',
            visible: initialShowPct,
            opacity: initialShowPct ? 255 : 0,
            width: initialShowPct ? -1 : 0,
            margin_right: initialShowPct ? 6 : 0,
            y_align: Clutter.ActorAlign.CENTER,
        });
        _batteryDrawingArea = new St.DrawingArea({
            width: 27,
            height: 16,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'kiwi-battery-icon',
        });
        _batteryDrawingArea.connect('repaint', () => _onBatteryRepaint(_batteryDrawingArea));
        _batteryBox.add_child(_batteryLabel);
        _batteryBox.add_child(_batteryDrawingArea);
        _batteryButton.add_child(_batteryBox);
        _clickId = _batteryButton.connect('button-press-event', () => {
            _openPowerSettings();
            return Clutter.EVENT_STOP;
        });


        Main.panel.addToStatusArea('kiwi-wifi-button', _batteryButton, 0, 'right');
        if (!_interfaceSettings) {
            try {
                _interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
            } catch (_) {}
        }
        if (_interfaceSettings && !_interfaceChangedId) {
            _interfaceChangedId = _interfaceSettings.connect('changed::show-battery-percentage', () => {
                _syncBatteryPercentageVisibility();
            });
        }
        if (!_inkUnwatch) {
            try {
                _inkUnwatch = watchInk(() => {
                    _batteryDrawingArea?.queue_repaint();
                });
            } catch (_) {
                _inkUnwatch = null;
            }
        }
        _syncBatteryPercentageVisibility();
        _initBatteryProxy();
        _updateBattery();
    } else if (!_batteryButton && Main.panel.statusArea['kiwi-wifi-button']) {
        _batteryButton = Main.panel.statusArea['kiwi-wifi-button'];
        try {
            _batteryBox = _batteryButton.get_child_at_index(0);
            const children = _batteryBox?.get_children?.() || [];
            _batteryLabel = children.find(c => c instanceof St.Label) || null;
            const oldIcon = children.find(c => c instanceof St.Icon);
            if (oldIcon) {
                try { _batteryBox.remove_child(oldIcon); oldIcon.destroy(); } catch (_) {}
            }
            _batteryDrawingArea = children.find(c => c instanceof St.DrawingArea) || null;
            if (!_batteryDrawingArea) {
                _batteryDrawingArea = new St.DrawingArea({
                    width: 27,
                    height: 16,
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                    style_class: 'kiwi-battery-icon',
                });
                _batteryDrawingArea.connect('repaint', () => _onBatteryRepaint(_batteryDrawingArea));
                _batteryBox.add_child(_batteryDrawingArea);
            }
        } catch (_) {}
        if (!_interfaceSettings) {
            try {
                _interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
            } catch (_) {}
        }
        if (_interfaceSettings && !_interfaceChangedId) {
            _interfaceChangedId = _interfaceSettings.connect('changed::show-battery-percentage', () => {
                _syncBatteryPercentageVisibility();
            });
        }
        if (!_inkUnwatch) {
            try {
                _inkUnwatch = watchInk(() => {
                    _batteryDrawingArea?.queue_repaint();
                });
            } catch (_) {
                _inkUnwatch = null;
            }
        }
        _syncBatteryPercentageVisibility();
        _initBatteryProxy();
        _updateBattery();
    }


    if (Main.panel.statusArea['kiwi-search-button']) {
        try {
            Main.panel.statusArea['kiwi-search-button'].destroy();
        } catch (_) {}
    }
    _searchButton = null;
}

export function disable() {
    _stopBoltAnim();
    _lastChargingState = null;
    if (_inkUnwatch) {
        try { _inkUnwatch(); } catch (_) {}
        _inkUnwatch = null;
    }
    if (_interfaceChangedId && _interfaceSettings) {
        try {
            _interfaceSettings.disconnect(_interfaceChangedId);
        } catch (_) {}
        _interfaceChangedId = 0;
    }
    _interfaceSettings = null;

    if (_batteryChangedId && _batteryProxy) {
        try {
            _batteryProxy.disconnect(_batteryChangedId);
        } catch (_) {

        }
    }
    _batteryChangedId = 0;
    _batteryProxy = null;
    if (_batteryButton) {
        try {
            if (_clickId)
                _batteryButton.disconnect(_clickId);
        } catch (_) {

        }
        _clickId = 0;
        try {
            _batteryButton.destroy();
        } catch (_) {

        }
        _batteryButton = null;
    }
    _batteryBox = null;
    _batteryLabel = null;
    _batteryLastShowPercentage = undefined;
    if (_batteryDrawingArea) {
        try { _batteryDrawingArea.destroy(); } catch (_) {}
        _batteryDrawingArea = null;
    }
    if (_searchButton) {
        try {
            _searchButton.destroy();
        } catch (_) {

        }
        _searchButton = null;
    }
    if (Main.panel.statusArea['kiwi-search-button']) {
        try {
            Main.panel.statusArea['kiwi-search-button'].destroy();
        } catch (_) {}
    }
}
