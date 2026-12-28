// SPDX-License-Identifier: GPL-3.0-or-later





import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gvc from 'gi://Gvc';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {_makeGlassStack, isPanelOpen} from './tahoeControlCenter.js';
import { t } from './mac_i18n.js';
import {isNCOpen as isNCPanelOpen} from './tahoeNotifications.js';
import {getTopbarInk} from './tahoeInk.js';
import {resolveExtPath, resolveExtUri} from './extPath.js';




let ensureGlassAllocated = () => {};
let setClipIfChanged = () => {};
let syncGlassCaptureClip = () => {};
let addGlassWakeListener = () => {};
let removeGlassWakeListener = () => {};
let isActorNearGlass = () => true;
let glassRefreshDue = () => true;
let glassRefreshDone = () => {};
let glassForceRefresh = () => {};
import(resolveExtUri('liquid-glass@thinkingcoding1231.gmail.com', 'dist/utils.js') + '?v=fix4').then(m => {
    if (m.ensureGlassAllocated)
        ensureGlassAllocated = m.ensureGlassAllocated;
    if (m.setClipIfChanged)
        setClipIfChanged = m.setClipIfChanged;
    if (m.syncGlassCaptureClip)
        syncGlassCaptureClip = m.syncGlassCaptureClip;
    if (m.addGlassWakeListener)
        addGlassWakeListener = m.addGlassWakeListener;
    if (m.removeGlassWakeListener)
        removeGlassWakeListener = m.removeGlassWakeListener;
    if (m.isActorNearGlass)
        isActorNearGlass = m.isActorNearGlass;
    if (m.glassRefreshDue)
        glassRefreshDue = m.glassRefreshDue;
    if (m.glassRefreshDone)
        glassRefreshDone = m.glassRefreshDone;
    if (m.glassForceRefresh)
        glassForceRefresh = m.glassForceRefresh;
}).catch(e => console.warn(`[tahoe-osd] liquid-glass utils unavailable: ${e}`));

const OSD_W = 280;
const OSD_H = 64;
const MAX_TITLE_W = OSD_W - 32;
const HIDE_MS = 1800;
const OSD_PAD = 20;
const OSD_RADIUS = 32;

function _setTitleText(text) {
    if (!_title)
        return;
    _title.text = text;
    try {
        _title.set_width(MAX_TITLE_W);
        if (_title.clutter_text) {
            _title.clutter_text.set_width(MAX_TITLE_W);
            _title.clutter_text.single_line_mode = true;
            _title.clutter_text.line_wrap = false;
            _title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            const layout = _title.clutter_text.get_layout();
            if (layout) {
                layout.set_width(MAX_TITLE_W * Pango.SCALE);
                layout.set_ellipsize(Pango.EllipsizeMode.END);
            }
        }
    } catch (_) {}
}

function _getAccentColor() {
    try {
        const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        const name = iface.get_string('accent-color') || 'blue';
        const ACCENT_MAP = {
            'blue':   [0.05, 0.56, 1.00],
            'teal':   [0.13, 0.56, 0.64],
            'green':  [0.20, 0.78, 0.35],
            'yellow': [1.00, 0.80, 0.00],
            'orange': [1.00, 0.58, 0.00],
            'red':    [1.00, 0.23, 0.19],
            'pink':   [1.00, 0.18, 0.33],
            'purple': [0.69, 0.32, 0.87],
            'slate':  [0.56, 0.56, 0.58],
        };
        return ACCENT_MAP[name] || ACCENT_MAP['blue'];
    } catch (_) {
        return [0.05, 0.56, 1.00];
    }
}

function _isOverampAllowed() {
    try {
        const soundSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.sound'});
        return soundSettings.get_boolean('allow-volume-above-100-percent');
    } catch (_) {
        return false;
    }
}



const TahoeSegSlider = GObject.registerClass({
    GTypeName: `TahoeSegSlider_${Date.now()}_${Math.floor(Math.random() * 100000)}`,
}, class TahoeSegSlider extends St.DrawingArea {
    _init() {
        super._init({reactive: false, height: 32});
        this._v = 0;
        this._isOveramp = false;
        this.connect('repaint', () => {
            try {
                this._paint();
            } catch (_) {}
        });
    }

    setValue(v, isOveramp = false) {
        const nv = Math.max(0, Math.min(1.53, v));
        const noa = !!isOveramp;
        if (Math.abs(nv - this._v) < 0.0005 && this._isOveramp === noa)
            return;
        this._v = nv;
        this._isOveramp = noa;
        try {
            this.queue_repaint();
        } catch (_) {}
    }

    _rr(cr, x, y, w, h, r) {
        cr.newSubPath();
        cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
        cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
        cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
        cr.arc(x + r, y + r, r, Math.PI, Math.PI * 1.5);
        cr.closePath();
    }

    _paint() {
        const cr = this.get_context();
        try {
            const [sw, sh] = this.get_surface_size();
            if (sw <= 0 || sh <= 0)
                return;
            const w = this.width || sw, h = this.height || sh;
            const k = sw / (w || 1);
            cr.save();
            cr.scale(k, k);
            let v = this._v;
            const isOveramp = this._isOveramp || v > 1.0001;

            const n = 16;
            const gap = 1.0;
            const barH = 5;
            const barY = Math.round((h - barH) / 2);
            const r = barH / 2;


            cr.setSourceRGBA(1, 1, 1, 0.22);
            this._rr(cr, 0, barY, w, barH, r);
            cr.fill();


            const RED = [1.00, 0.23, 0.19];
            const WHITE = [1.00, 1.00, 1.00];
            const [colorR, colorG, colorB] = isOveramp ? RED : WHITE;

            const stepIdx = Math.max(0, Math.min(n, Math.round(v * n)));
            const activeCount = isOveramp ? n : stepIdx;

            if (activeCount > 0) {
                const fillW = (w / n) * activeCount;
                cr.save();
                this._rr(cr, 0, barY, w, barH, r);
                cr.clip();
                cr.setSourceRGBA(colorR, colorG, colorB, 1.0);
                cr.rectangle(0, barY, fillW, barH);
                cr.fill();
                cr.restore();
            }


            cr.setOperator(0);
            const segW = w / n;
            for (let i = 1; i < n; i++) {
                const gx = Math.round(i * segW) - gap / 2.0;
                cr.rectangle(gx, barY - 1, gap, barH + 2);
                cr.fill();
            }
            cr.setOperator(2);

            cr.restore();
        } finally {
            try {
                cr.$dispose();
            } catch (_) {}
        }
    }
});

let _box = null;
let _osdShadow = null;
let _title = null;
let _iconL = null;
let _iconR = null;
let _slider = null;
let _hideId = 0;
let _glass = null;
let _osdTickId = 0;
let _osdWakeUnsub = null;
let _control = null;
let _sinkIds = [];
let _sinkReady = false;
let _brightScale = null;
let _brightIds = [];
let _brightReady = false;
let _screenProxy = null;
let _origShowOsdWindow = null;
let _lastKnownPanelH = 34;
let _trackedSignals = [];

function _trackSignal(object, signalName, callback) {
    if (!object || typeof object.connect !== 'function')
        return;
    try {
        const id = object.connect(signalName, callback);
        _trackedSignals.push({ object, id });
    } catch (_) {}
}

function _disconnectTrackedSignals() {
    for (const { object, id } of _trackedSignals) {
        try {
            object.disconnect(id);
        } catch (_) {}
    }
    _trackedSignals = [];
}

function _anchorX(monitor, kind = 'volume') {
    try {
        const candidates = [
            Main.panel?.statusArea?.['ydotool-trigger-button'],
            Main.panel?.statusArea?.['quickSettings'],
            Main.panel?.statusArea?.['macVolume'],
        ];
        for (const btn of candidates) {
            if (!btn)
                continue;
            const actor = btn.actor ?? btn;
            if (actor && actor.visible && (typeof actor.is_mapped !== 'function' || actor.is_mapped())) {
                const [x] = actor.get_transformed_position();
                const w = actor.width || 0;
                if (typeof x === 'number' && !isNaN(x) && x > 0 && w > 0)
                    return Math.round(x + w / 2);
            }
        }
    } catch (_) {}
    return Math.round(monitor.x + monitor.width - (OSD_W / 2 + 24));
}

function _isFullscreenOrPanelHidden(monitor, fsOverride = null) {
    if (fsOverride === true)
        return true;
    if (fsOverride === false)
        return false;
    try {
        if (monitor && monitor.inFullscreen)
            return true;
        if (global.display?.get_monitor_in_fullscreen && monitor &&
            global.display.get_monitor_in_fullscreen(monitor.index))
            return true;
        const focusWin = global.display?.focus_window;
        if (focusWin && focusWin.is_fullscreen() && (!monitor || focusWin.get_monitor() === monitor.index))
            return true;
        const ws = global.workspace_manager?.get_active_workspace();
        if (ws && ws.list_windows().some(w => w.is_fullscreen() && !w.minimized && (!monitor || w.get_monitor() === monitor.index)))
            return true;
        const panel = Main.panel;
        const panelBox = Main.layoutManager?.panelBox;
        if (!panel || !panel.visible || panel.opacity === 0 || panel.translation_y < -5 || panel.y < -5)
            return true;
        if (panelBox && (!panelBox.visible || panelBox.opacity === 0 || panelBox.translation_y < -5 || panelBox.y < -5 || panelBox.height === 0))
            return true;
    } catch (_) {}
    return false;
}

function _computeTargetCoordinates(fsOverride = null, kind = 'volume') {
    let monitor = Main.layoutManager.primaryMonitor;
    try {
        const currentMonIdx = global.display?.get_current_monitor ? global.display.get_current_monitor() : -1;
        const focusWin = global.display?.focus_window;
        if (focusWin && (fsOverride === true || focusWin.is_fullscreen())) {
            const winMonIndex = focusWin.get_monitor();
            const winMon = Main.layoutManager.monitors[winMonIndex];
            if (winMon)
                monitor = winMon;
        } else if (currentMonIdx >= 0 && Main.layoutManager.monitors[currentMonIdx]) {
            const currentMon = Main.layoutManager.monitors[currentMonIdx];
            if (currentMon && (currentMon.inFullscreen || (global.display.get_monitor_in_fullscreen && global.display.get_monitor_in_fullscreen(currentMonIdx)))) {
                monitor = currentMon;
            }
        }
    } catch (_) {}
    if (!monitor)
        return null;

    const curPanelH = Main.layoutManager.panelBox?.height;
    if (typeof curPanelH === 'number' && curPanelH > 20)
        _lastKnownPanelH = Math.round(curPanelH);
    const panelH = _lastKnownPanelH || 34;

    let targetX;
    if (_isFullscreenOrPanelHidden(monitor, fsOverride)) {

        targetX = Math.round(monitor.x + (monitor.width - OSD_W) / 2);
    } else {

        const anchorCenter = _anchorX(monitor, kind);
        const margin = 16;
        const cx = Math.round(anchorCenter - OSD_W / 2);

        targetX = Math.max(monitor.x + margin, Math.min(monitor.x + monitor.width - OSD_W - margin, cx));
    }
    const targetY = monitor.y + panelH + 12;
    return { monitor, targetX, targetY };
}

let _animTimerId = 0;

function _cancelAnim() {
    if (_animTimerId) {
        try { global.compositor.get_laters().remove(_animTimerId); }
        catch (_) { try { GLib.Source.remove(_animTimerId); } catch (_) {} }
        _animTimerId = 0;
    }
}

function _animateReposition(targetX, targetY) {
    _cancelAnim();
    if (!_box)
        return;

    const startX = _box.x;
    const startY = _box.y;
    if (startX === targetX && startY === targetY) {
        _syncGlass();
        return;
    }

    const startTime = GLib.get_monotonic_time();
    const durationUs = 200 * 1000;

    const scheduleNextFrame = (callback) => {
        try {
            return global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, callback);
        } catch (_) {
            const intervalMs = Math.max(4, Math.round((globalThis._macGlassIntervalUs || 16667) / 1000));
            return GLib.timeout_add(GLib.PRIORITY_DEFAULT, intervalMs, callback);
        }
    };

    const step = () => {
        const elapsed = GLib.get_monotonic_time() - startTime;
        const progress = Math.min(1.0, elapsed / durationUs);
        const easeP = 1 - Math.pow(1 - progress, 3);
        const curX = Math.round(startX + (targetX - startX) * easeP);
        const curY = Math.round(startY + (targetY - startY) * easeP);

        if (_box)
            _box.set_position(curX, curY);
        if (_osdShadow)
            _osdShadow.set_position(curX, curY);
        _syncGlass();

        if (progress >= 1.0) {
            if (_box)
                _box.set_position(targetX, targetY);
            if (_osdShadow)
                _osdShadow.set_position(targetX, targetY);
            _syncGlass();
            _animTimerId = 0;
            return GLib.SOURCE_REMOVE;
        }
        _animTimerId = scheduleNextFrame(step);
        return GLib.SOURCE_REMOVE;
    };

    _animTimerId = scheduleNextFrame(step);
}

function _applyPredictedPosition(smoothIfVisible = true, fsOverride = null) {
    if (!_box || _box.visible)
        return;
    const coords = _computeTargetCoordinates(fsOverride);
    if (!coords)
        return;

    const { targetX, targetY } = coords;

    if (_box.visible) {
        if (smoothIfVisible) {
            _animateReposition(targetX, targetY);
        } else {
            _cancelAnim();
            _box.set_position(targetX, targetY);
            if (_osdShadow)
                _osdShadow.set_position(targetX, targetY);
            if (_glass)
                _syncGlass();
        }
    } else {
        _cancelAnim();
        _box.set_position(targetX, targetY);
        if (_osdShadow) {
            _osdShadow.set_position(targetX, targetY);
            _osdShadow.set_width(OSD_W);
            _osdShadow.set_height(_box.height > 0 ? _box.height : OSD_H);
        }
        if (_glass) {
            _syncGlass();
        }
    }
}

function _hideStockOsd() {
    try {
        const mgr = Main.osdWindowManager;
        if (mgr) {
            if (typeof mgr.hideAll === 'function')
                mgr.hideAll();
            for (const w of (mgr._osdWindows || [])) {
                try {
                    w.cancel?.();
                    w.hide?.();
                    w.opacity = 0;
                } catch (_) {}
            }
        }
    } catch (_) {}
}

function _interceptStockOsd() {
    const mgr = Main.osdWindowManager;
    if (!mgr)
        return;
    if (mgr._showOsdWindow && mgr._showOsdWindow._isTahoeOSD)
        return;
    if (_origShowOsdWindow)
        return;

    _origShowOsdWindow = mgr._showOsdWindow;
    _hideStockOsd();

    for (const w of (mgr._osdWindows || [])) {
        if (w && !w._origShow) {
            w._origShow = w.show;
            w.show = function() {
                try {
                    this.opacity = 0;
                    this.hide();
                } catch (_) {}
            };
        }
    }

    const handler = function(monitorIndex, icon, label, level, maxLevel) {
        try {
            if (this._osdWindows && this._osdWindows[monitorIndex]) {
                const w = this._osdWindows[monitorIndex];
                w.cancel?.();
                w.hide?.();
                w.opacity = 0;
            }
        } catch (_) {}

        const handled = _handleOsdCall(monitorIndex, icon, label, level, maxLevel);
        if (!handled && _origShowOsdWindow) {
            return _origShowOsdWindow.call(this, monitorIndex, icon, label, level, maxLevel);
        }
    };
    handler._isTahoeOSD = true;
    mgr._showOsdWindow = handler;
}

function _restoreStockOsd() {
    const mgr = Main.osdWindowManager;
    if (!mgr)
        return;
    if (_origShowOsdWindow) {
        mgr._showOsdWindow = _origShowOsdWindow;
        _origShowOsdWindow = null;
    }
    for (const w of (mgr._osdWindows || [])) {
        if (w && w._origShow) {
            w.show = w._origShow;
            delete w._origShow;
        }
    }
}

function _getAudioDeviceTitle() {
    try {
        const ctrl = (_control && _control.get_state() === Gvc.MixerControlState.READY)
            ? _control
            : (Main.panel.statusArea.quickSettings?._volumeOutput?._control ?? null);

        if (ctrl) {
            const sink = ctrl.get_default_sink();
            if (sink) {
                let desc = '';
                if (typeof sink.get_description === 'function')
                    desc = (sink.get_description() ?? '').toString().trim();
                if (!desc && sink.description)
                    desc = (sink.description ?? '').toString().trim();

                if (!desc) {
                    try {
                        const port = sink.get_port ? sink.get_port() : null;
                        if (port)
                            desc = (port.human_name || port.port || '').toString().trim();
                    } catch (_) {}
                }

                if (desc)
                    return desc;
            }
        }
    } catch (_) {}
    return t('speakers', 'Динаміки');
}

function _isHeadphoneOrSpeakerActive() {
    try {
        const ctrl = (_control && _control.get_state() === Gvc.MixerControlState.READY)
            ? _control
            : (Main.panel.statusArea.quickSettings?._volumeOutput?._control ?? null);
        if (ctrl) {
            const sink = ctrl.get_default_sink();
            if (sink) {
                const name = (sink.get_name ? sink.get_name() : (sink.name || '')).toLowerCase();
                const desc = (sink.get_description ? sink.get_description() : (sink.description || '')).toLowerCase();
                const icon = (sink.get_icon_name ? sink.get_icon_name() : (sink.icon_name || '')).toLowerCase();

                let portName = '';
                try {
                    const port = sink.get_port ? sink.get_port() : null;
                    if (port)
                        portName = ((port.port || '') + ' ' + (port.human_name || '')).toLowerCase();
                } catch (_) {}

                const combined = `${name} ${desc} ${icon} ${portName}`;

                if (combined.includes('headphone') || combined.includes('headset') ||
                    combined.includes('airpod') || combined.includes('buds') ||
                    combined.includes('earphone') || combined.includes('earbud') ||
                    combined.includes('handsfree') || combined.includes('навушник') ||
                    combined.includes('casque') || combined.includes('auriculares') ||
                    combined.includes('kopfhörer') || combined.includes('słuchawk')) {
                    return true;
                }

                if (combined.includes('bluez') || icon.includes('bluetooth') || name.includes('bluez')) {
                    return true;
                }

                if (combined.includes('jbl') || combined.includes('soundbar') ||
                    combined.includes('lineout') || combined.includes('line-out') ||
                    combined.includes('колонк') ||
                    (combined.includes('usb') && (combined.includes('audio') || combined.includes('speaker') || combined.includes('dac')))) {
                    return true;
                }
            }
        }
    } catch (_) {}
    return false;
}

function _handleOsdCall(monitorIndex, icon, label, level, maxLevel) {
    let iconName = '';
    if (icon) {
        if (typeof icon.to_string === 'function')
            iconName = icon.to_string();
        if (!iconName && typeof icon.get_names === 'function') {
            const names = icon.get_names();
            if (names && names.length > 0)
                iconName = names[0];
        }
    }
    iconName = (iconName || '').toLowerCase();

    const isVolume = iconName.includes('audio') || iconName.includes('volume') ||
                     iconName.includes('speaker') || iconName.includes('headphone') ||
                     iconName.includes('sound');
    const isBrightness = iconName.includes('brightness') || iconName.includes('display');

    if (!isVolume && !isBrightness)
        return false;

    if (isBrightness) {
        let val = 0.5;
        if (level !== undefined && level !== null) {
            val = (maxLevel && maxLevel > 0) ? (level / maxLevel) : level;
        } else if (_brightScale?.value !== undefined) {
            val = _brightScale.value;
        }
        val = Math.max(0, Math.min(1, val));
        _show('brightness', t('display', 'Дисплей'),
            'display-brightness-symbolic',
            'display-brightness-symbolic',
            val);
        return true;
    }

    if (isVolume) {
        let val = 0;
        let isMuted = iconName.includes('muted');
        const overampAllowed = _isOverampAllowed();
        const maxLimit = overampAllowed ? 1.53 : 1.0;

        if (level !== undefined && level !== null) {
            if (maxLevel && maxLevel > 0) {
                val = maxLevel === 150 ? (level / 100) : (level / maxLevel);
            } else {
                val = level;
            }
            if (val <= 0)
                isMuted = true;
        } else if (_control && _control.get_state() === Gvc.MixerControlState.READY && _control.get_default_sink()) {
            const sink = _control.get_default_sink();
            const maxNorm = _control.get_vol_max_norm() || 65536;
            val = sink.volume / maxNorm;
            isMuted = !!sink.is_muted;
        }
        val = Math.max(0, Math.min(maxLimit, val));
        const title = _getAudioDeviceTitle();
        const isHeadphoneOrSpeaker = _isHeadphoneOrSpeakerActive() ||
                                     iconName.includes('headphone') || iconName.includes('headset') ||
                                     iconName.includes('bluetooth') || iconName.includes('airpod');
        const volIcon = isHeadphoneOrSpeaker
            ? 'audio-headphones-symbolic'
            : (isMuted ? 'audio-volume-muted-symbolic' : (val > 1.0001 ? 'audio-volume-overamplified-symbolic' : 'audio-volume-high-symbolic'));
        _show('volume', title, volIcon, volIcon, isMuted ? 0 : val);
        return true;
    }

    return false;
}

function _osdSurf() {
    let tintStrength = 0.15;
    let tintColor = [0.05, 0.05, 0.07];
    try {
        const confPath = GLib.build_filenamev([GLib.get_user_config_dir(), 'mac-styling', 'styling.json']);
        if (GLib.file_test(confPath, GLib.FileTest.EXISTS)) {
            const [ok, bytes] = GLib.file_get_contents(confPath);
            if (ok && bytes) {
                const data = JSON.parse(new TextDecoder().decode(bytes));
                if (typeof data.osd_tint === 'number')
                    tintStrength = Math.max(0.0, Math.min(1.0, data.osd_tint / 100.0));
            }
        }
    } catch (_) {}
    try {
        const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        if (iface.get_string('color-scheme') === 'prefer-dark')
            tintColor = [0.05, 0.05, 0.07];
        else
            tintColor = [0.88, 0.88, 0.90];
    } catch (_) {}
    return {c: tintColor, a: tintStrength};
}

function _osdBlur() {
    let blur = 25;
    try {
        const confPath = GLib.build_filenamev([GLib.get_user_config_dir(), 'mac-styling', 'styling.json']);
        if (GLib.file_test(confPath, GLib.FileTest.EXISTS)) {
            const [ok, bytes] = GLib.file_get_contents(confPath);
            if (ok && bytes) {
                const data = JSON.parse(new TextDecoder().decode(bytes));
                if (typeof data.osd_blur === 'number')
                    blur = Math.max(1, Math.min(50, data.osd_blur));
            }
        }
    } catch (_) {}
    return blur;
}

function _osdShadowValue() {
    let shadow = 25;
    try {
        const confPath = GLib.build_filenamev([GLib.get_user_config_dir(), 'mac-styling', 'styling.json']);
        if (GLib.file_test(confPath, GLib.FileTest.EXISTS)) {
            const [ok, bytes] = GLib.file_get_contents(confPath);
            if (ok && bytes) {
                const data = JSON.parse(new TextDecoder().decode(bytes));
                if (typeof data.osd_shadow === 'number')
                    shadow = Math.max(0, Math.min(100, data.osd_shadow));
                else if (typeof data.spotlight_shadow === 'number')
                    shadow = Math.max(0, Math.min(100, data.spotlight_shadow));
            }
        }
    } catch (_) {}
    return shadow;
}

function _applyOsdShadowStyle() {
    if (!_osdShadow)
        return;
    const shadowVal = _osdShadowValue() / 100.0;
    if (shadowVal <= 0.02) {
        _osdShadow.set_style('box-shadow: none !important; border: none !important; background-color: transparent !important;');
        return;
    }
    const sAlpha = (shadowVal * 0.35).toFixed(2);
    const sBlur = Math.round(shadowVal * 28);
    const sY = Math.round(shadowVal * 8);
    _osdShadow.set_style(`border-radius: 9999px !important; background-color: transparent !important; border: none !important; box-shadow: 0 ${sY}px ${sBlur}px rgba(0, 0, 0, ${sAlpha}) !important;`);
}

function _startOsdTick() {
    if (_osdTickId || !_box || !_box.visible)
        return;
    const tick = () => {
        _osdTickId = 0;
        if (!_box || !_box.visible || _box.opacity <= 0 || !_glass) {
            if (_glass?.bgActor?.visible)
                _glass.bgActor.hide();
            return GLib.SOURCE_REMOVE;
        }
        try {
            _syncGlass();
        } catch (_) {}
        const isAnimating = !!(
            _box.get_transition?.('opacity') ||
            _box.get_transition?.('scale-x') ||
            _box.get_transition?.('scale-y') ||
            _box.get_transition?.('translation-y')
        );
        if (isAnimating && _box && _box.visible && _box.opacity > 0 && _glass) {
            _osdTickId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, tick);
        }
        return GLib.SOURCE_REMOVE;
    };
    try {
        _osdTickId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, tick);
    } catch (_) {
        _osdTickId = 0;
    }
}

function _stopOsdTick() {
    if (_osdTickId) {
        try { global.compositor.get_laters().remove(_osdTickId); } catch (_) {}
        _osdTickId = 0;
    }
}

function _hookOsdWake() {
    if (_osdWakeUnsub)
        return;
    _osdWakeUnsub = (damagedActor, reason) => {
        if (!_box || !_box.visible || !_glass)
            return;
        if (['restacked', 'fullscreen', 'overview', 'layout', 'overview-scroll', 'overview-transition', 'window-moved'].includes(reason)) {
            glassForceRefresh?.(_glass.bgActor);
            try { _glass.wcm?.rebuildClones?.(); } catch (_) {}
            try { _glass.uiSampler?.rebindSelf?.(); } catch (_) {}
            try { _glass.effect?.markBackdropDirty?.(); } catch (_) {}
            _startOsdTick();
            return;
        }
        if (!damagedActor || isActorNearGlass(damagedActor, _box) || isActorNearGlass(damagedActor, _glass.bgActor)) {
            glassForceRefresh?.(_glass.bgActor);
            try { _glass.effect?.markBackdropDirty?.(); } catch (_) {}
            _startOsdTick();
        }
    };
    try {
        addGlassWakeListener(_osdWakeUnsub);
    } catch (_) {}
}

function _unhookOsdWake() {
    if (_osdWakeUnsub) {
        try {
            removeGlassWakeListener(_osdWakeUnsub);
        } catch (_) {}
        _osdWakeUnsub = null;
    }
}

function _ensureGlass() {
    if (_glass)
        return true;
    try {
        const oldGlassActors = Main.layoutManager.uiGroup.get_children().filter(c =>
            c.name && c.name === 'liquid-glass-bg-actor-osd'
        );
        for (const g of oldGlassActors) {
            try { g.destroy(); } catch (_) {}
        }
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return false;
        const s = _makeGlassStack(monitor, OSD_RADIUS, 'osd', false);
        if (typeof s.effect.setShapeType === 'function')
            s.effect.setShapeType(0.0);
        else if (typeof s.effect._setFloat === 'function')
            s.effect._setFloat('shape_type', 0.0);
        s.effect.setCornerRadius(OSD_RADIUS);
        Main.layoutManager.uiGroup.add_child(s.bgActor);
        try {
            s.bgActor.hide();
        } catch (_) {}
        if (_osdShadow) {
            try {
                Main.layoutManager.uiGroup.set_child_below_sibling(_osdShadow, s.bgActor);
            } catch (_) {}
            try {
                s.uiSampler.addExclusion(_osdShadow);
            } catch (_) {}
        }
        try {
            Main.layoutManager.uiGroup.set_child_below_sibling(s.bgActor, _box);
        } catch (_) {}
        try {
            s.uiSampler.addExclusion(_box);
        } catch (_) {}
        s.wcm.rebuildClones();
        s.uiSampler.rebindSelf();
        s.uiSampler.refresh();
        _glass = s;
        _hookOsdWake();
        return true;
    } catch (_) {
        _glass = null;
        return false;
    }
}

function _syncGlass() {
    const s = _glass;
    if (!s || !_box)
        return false;
    try {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return false;
        const uiGroup = Main.layoutManager.uiGroup;
        const bx = (uiGroup?.x ?? 0) + _box.x;
        const by = (uiGroup?.y ?? 0) + _box.y;
        const bw = _box.width > 0 ? _box.width : OSD_W;
        const bh = _box.height > 0 ? _box.height : OSD_H;
        if (typeof bx !== 'number' || typeof by !== 'number' || !Number.isFinite(bx) || !Number.isFinite(by) || bx <= 0 || by <= 0)
            return false;
        if (typeof bw !== 'number' || typeof bh !== 'number' || !Number.isFinite(bw) || !Number.isFinite(bh) || bw <= 0 || bh <= 0)
            return false;

        if (_osdShadow) {
            _osdShadow.set_position(bx, by);
            _osdShadow.set_size(bw, bh);
            try {
                Main.layoutManager.uiGroup.set_child_below_sibling(_osdShadow, s.bgActor);
                Main.layoutManager.uiGroup.set_child_below_sibling(s.bgActor, _box);
            } catch (_) {}
        }

        s.bgActor.set_position(monitor.x, monitor.y);
        if (_box.visible) {
            if (!s.bgActor.visible)
                s.bgActor.show();
        }
        if (_box.opacity === 0 && !_box.get_transition('opacity')) {
            s.bgActor.opacity = 0;
        } else if (_box.opacity === 255 && !_box.get_transition('opacity')) {
            s.bgActor.opacity = 255;
        }
        const rx = (bx - monitor.x) - OSD_PAD;
        const ry = (by - monitor.y) - OSD_PAD;
        const surf = _osdSurf();
        const blurRad = _osdBlur();
        try {
            s.effect.setBlurRadius(blurRad);
        } catch (_) {}

        const radius = Math.round(bh / 2);
        if (typeof s.effect.setShapeType === 'function')
            s.effect.setShapeType(0.0);
        else if (typeof s.effect._setFloat === 'function')
            s.effect._setFloat('shape_type', 0.0);
        s.effect.setCornerRadius(radius);
        s.effect.setGlassRegions([{
            x: rx, y: ry, w: bw + OSD_PAD * 2, h: bh + OSD_PAD * 2,
            tintR: surf.c[0], tintG: surf.c[1], tintB: surf.c[2],
            baseStrength: surf.a,
        }]);
        s.effect.setResolution(monitor.width, monitor.height);
        s.liquidBox.set_position(0, 0);
        s.liquidBox.set_size(monitor.width, monitor.height);
        setClipIfChanged(s.bgActor, rx - 100, ry - 100,
            bw + OSD_PAD * 2 + 200, bh + OSD_PAD * 2 + 200);

        const extraH = ((Math.round(rx * 4) * 73856093) ^ (Math.round(ry * 4) * 19349663) ^
            (Math.round(bw * 4) * 83492791) ^ (Math.round(bh * 4) * 2654435761)) | 0;

        if (!glassRefreshDue?.(s.bgActor, extraH))
            return true;

        s.wcm.setOffset(-monitor.x, -monitor.y);
        syncGlassCaptureClip({
            cloneContainer: s.cloneContainer,
            effect: s.effect,
            originX: monitor.x,
            originY: monitor.y,
            uiSampler: s.uiSampler,
            windowCloneManager: s.wcm,
        });
        ensureGlassAllocated(s.bgActor);
        s.uiSampler.refresh();
        s.uiSampler.sync(monitor.x, monitor.y, monitor.width, monitor.height);
        s.wcm.sync();
        s.effect?.markBackdropDirty?.();
        glassRefreshDone?.(s.bgActor, extraH);
        return true;
    } catch (_) {}
    return false;
}

function _destroyGlass() {
    _stopOsdTick();
    _unhookOsdWake();
    const s = _glass;
    _glass = null;
    if (s) {
        try {
            s.effect?.cleanup?.();
        } catch (_) {}
        try {
            s.uiSampler?.destroy?.();
        } catch (_) {}
        try {
            s.wcm?.destroy?.();
        } catch (_) {}
        try {
            s.bgActor?.destroy?.();
        } catch (_) {}
    }
    try {
        const leftovers = Main.layoutManager.uiGroup.get_children().filter(c =>
            c.name && c.name === 'liquid-glass-bg-actor-osd'
        );
        for (const l of leftovers) {
            try { l.destroy(); } catch (_) {}
        }
    } catch (_) {}
}

function _setCcOsdIcon(iconName) {
    try {
        if (typeof globalThis._macSetControlCenterOsdIcon === 'function') {
            globalThis._macSetControlCenterOsdIcon(iconName);
            return;
        }
        const ydoBtn = Main.panel?.statusArea?.['ydotool-trigger-button'];
        if (ydoBtn?._setOsdOverride) {
            ydoBtn._setOsdOverride(iconName);
            return;
        }
        if (ydoBtn) {
            const icon = ydoBtn.get_first_child ? ydoBtn.get_first_child() : null;
            if (icon && (icon instanceof St.Icon || icon.icon_name !== undefined)) {
                ydoBtn.add_style_pseudo_class('checked');
                ydoBtn._isOsdIconActive = true;
                icon.remove_all_transitions?.();
                icon.ease?.({
                    opacity: 0,
                    duration: 100,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: () => {
                        icon.gicon = null;
                        icon.icon_name = iconName;
                        icon.ease?.({
                            opacity: 255,
                            duration: 100,
                            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                        });
                    }
                });
            }
        }
        const qs = Main.panel?.statusArea?.quickSettings;
        if (qs && qs.visible) {
            const ccIcon = qs.get_children?.().find(c => c.has_style_class_name && c.has_style_class_name('mac-control-center-icon'));
            if (ccIcon) {
                qs.add_style_pseudo_class('checked');
                qs._isOsdIconActive = true;
                ccIcon.remove_all_transitions?.();
                ccIcon.ease?.({
                    opacity: 0,
                    duration: 100,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: () => {
                        ccIcon.gicon = null;
                        ccIcon.icon_name = iconName;
                        ccIcon.ease?.({
                            opacity: 255,
                            duration: 100,
                            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                        });
                    }
                });
            }
        }
    } catch (_) {}
}

function _restoreCcIcon() {
    try {
        if (typeof globalThis._macRestoreControlCenterIcon === 'function') {
            globalThis._macRestoreControlCenterIcon();
            return;
        }
        const ydoBtn = Main.panel?.statusArea?.['ydotool-trigger-button'];
        if (ydoBtn?._clearOsdOverride) {
            ydoBtn._clearOsdOverride();
            return;
        }
        if (ydoBtn && ydoBtn._isOsdIconActive) {
            ydoBtn._isOsdIconActive = false;
            ydoBtn.remove_style_pseudo_class('checked');
            const icon = ydoBtn.get_first_child ? ydoBtn.get_first_child() : null;
            if (icon) {
                icon.remove_all_transitions?.();
                icon.ease?.({
                    opacity: 0,
                    duration: 100,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: () => {
                        icon.icon_name = null;
                        const lightPath = '/usr/share/mactheme/icons/controlcenter.png';
                        const chosenPath = lightPath;
                        if (GLib.file_test(chosenPath, GLib.FileTest.EXISTS)) {
                            icon.gicon = new Gio.FileIcon({ file: Gio.File.new_for_path(chosenPath) });
                        }
                        icon.ease?.({
                            opacity: 255,
                            duration: 100,
                            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                        });
                    }
                });
            }
        }
        const qs = Main.panel?.statusArea?.quickSettings;
        if (qs && qs._isOsdIconActive) {
            qs._isOsdIconActive = false;
            qs.remove_style_pseudo_class('checked');
            const ccIcon = qs.get_children?.().find(c => c.has_style_class_name && c.has_style_class_name('mac-control-center-icon'));
            if (ccIcon) {
                ccIcon.remove_all_transitions?.();
                ccIcon.ease?.({
                    opacity: 0,
                    duration: 100,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: () => {
                        ccIcon.icon_name = null;
                        const home = GLib.get_home_dir();
                        const candidates = [
                            `${home}/.themes/macW1Y-Dark/icons/control-center.png`,
                            `${home}/.themes/macW1Y-Dark/icons/control-center.png`,
                            `/usr/share/mactheme/icons/controlcenter.png`
                        ];
                        let found = null;
                        for (const p of candidates) {
                            if (GLib.file_test(p, GLib.FileTest.EXISTS)) { found = p; break; }
                        }
                        if (found) {
                            ccIcon.gicon = new Gio.FileIcon({ file: Gio.File.new_for_path(found) });
                        } else {
                            ccIcon.icon_name = 'preferences-system-symbolic';
                        }
                        ccIcon.ease?.({
                            opacity: 255,
                            duration: 100,
                            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                        });
                    }
                });
            }
        }
    } catch (_) {}
}

function _hideNow() {
    _hideId = 0;
    _stopOsdTick();
    _cancelAnim();
    _restoreCcIcon();
    if (_glass?.bgActor) {
        try {
            _glass.bgActor.ease({
                opacity: 0,
                duration: 200,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    try {
                        if (_glass?.bgActor)
                            _glass.bgActor.hide();
                    } catch (_) {}
                },
            });
        } catch (_) {
            try {
                _glass.bgActor.hide();
            } catch (_) {}
        }
    }
    if (_osdShadow) {
        try {
            _osdShadow.ease({
                opacity: 0,
                duration: 200,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    try {
                        if (_osdShadow)
                            _osdShadow.hide();
                    } catch (_) {}
                },
            });
        } catch (_) {
            try {
                _osdShadow.hide();
            } catch (_) {}
        }
    }
    if (!_box)
        return GLib.SOURCE_REMOVE;
    try {
        _box.ease({
            opacity: 0,
            duration: 200,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                try {
                    if (_box)
                        _box.hide();
                } catch (_) {}
            },
        });
    } catch (_) {
        try {
            _box.hide();
        } catch (_) {}
    }
    return GLib.SOURCE_REMOVE;
}

function _show(kind, title, iconL, iconR, value) {
    if (!_box)
        return;


    try {
        const ccOpen = !!globalThis._tahoeQSOpen || (typeof isPanelOpen === 'function' && isPanelOpen());
        const ncOpen = !!globalThis._tahoeNCOpen || (typeof isNCPanelOpen === 'function' && isNCPanelOpen());
        if (ccOpen || ncOpen) {
            _restoreCcIcon();
            if (_box.visible) {
                try {
                    _box.hide();
                } catch (_) {}
            }
            if (_osdShadow?.visible) {
                try {
                    _osdShadow.hide();
                } catch (_) {}
            }
            if (_glass) {
                try {
                    _glass.bgActor.hide();
                } catch (_) {}
            }
            return;
        }
    } catch (_) {}

    _hideStockOsd();

    const isOveramp = (kind === 'volume' && value > 1.0001);

    const safeIconName = (ic) => {
        if (!ic) return '';
        if (typeof ic === 'string') return ic;
        try {
            if (typeof ic.get_names === 'function') {
                let names = ic.get_names();
                if (names && names.length) return String(names[0]);
            }
            if (ic.name) return String(ic.name);
        } catch (_) {}
        return '';
    };

    let nameL = safeIconName(iconL);
    let nameR = safeIconName(iconR);


    let dynamicIcon = 'audio-volume-high-symbolic';
    let isHeadphoneOrSpeaker = false;
    if (kind === 'volume') {
        const isMuted = (value <= 0.001 || nameL.includes('muted') || nameR.includes('muted'));
        isHeadphoneOrSpeaker = _isHeadphoneOrSpeakerActive() ||
                               nameL.includes('headphone') || nameR.includes('headphone') ||
                               nameL.includes('headset') || nameR.includes('headset') ||
                               nameL.includes('bluetooth') || nameR.includes('bluetooth') ||
                               nameL.includes('airpod') || nameR.includes('airpod');

        if (isHeadphoneOrSpeaker) {
            dynamicIcon = 'audio-headphones-symbolic';
        } else if (isMuted) {
            dynamicIcon = 'audio-volume-muted-symbolic';
        } else if (isOveramp) {
            dynamicIcon = 'audio-volume-overamplified-symbolic';
        } else if (value <= 0.33) {
            dynamicIcon = 'audio-volume-low-symbolic';
        } else if (value <= 0.67) {
            dynamicIcon = 'audio-volume-medium-symbolic';
        } else {
            dynamicIcon = 'audio-volume-high-symbolic';
        }
    } else if (kind === 'brightness') {
        dynamicIcon = 'display-brightness-symbolic';
    } else {
        dynamicIcon = iconL || 'display-brightness-symbolic';
    }

    try {
        if (_iconL) {
            if (isHeadphoneOrSpeaker) {
                const customIconPath = resolveExtPath('kiwi@kemma', 'icons/audio-headphones-symbolic.svg');
                if (GLib.file_test(customIconPath, GLib.FileTest.EXISTS)) {
                    _iconL.gicon = new Gio.FileIcon({ file: Gio.File.new_for_path(customIconPath) });
                } else {
                    _iconL.gicon = null;
                    _iconL.icon_name = 'audio-headphones-symbolic';
                }
            } else {
                _iconL.gicon = null;
                _iconL.icon_name = dynamicIcon;
            }
        }
        if (_iconR) {
            _iconR.gicon = null;
            _iconR.icon_name = dynamicIcon;
        }
        if (_slider)
            _slider.setValue(value, isOveramp);
    } catch (_) {}

    try {
        _setCcOsdIcon(dynamicIcon);
    } catch (_) {}

    try {
        let boxX, boxY;
        if (_box.visible) {

            boxX = _box.x;
            boxY = _box.y;
        } else {
            const coords = _computeTargetCoordinates(null, kind);
            if (!coords)
                return;

            boxX = coords.targetX;
            boxY = coords.targetY;
            _cancelAnim();
            _box.set_position(boxX, boxY);
            if (_osdShadow) {
                _osdShadow.set_position(boxX, boxY);
                _osdShadow.set_width(OSD_W);
                _osdShadow.set_height(OSD_H);
                _applyOsdShadowStyle();
            }
        }

        const firstShow = !_box.visible;
        try {
            if (_ensureGlass())
                _syncGlass();
        } catch (_) {}

        if (firstShow) {
            _applyOsdShadowStyle();
            _box.opacity = 0;
            _box.show();
            if (_osdShadow) {
                _osdShadow.opacity = 0;
                _osdShadow.show();
            }
            if (_glass?.bgActor) {
                _glass.bgActor.opacity = 0;
                _glass.bgActor.show();
            }
            let tries = 0;
            const step = () => {
                let ok = false;
                try {
                    ok = _syncGlass();
                } catch (_) {}
                tries++;
                try {
                    if ((ok || tries > 20) && _box && _box.visible) {
                        _box.ease({
                            opacity: 255, duration: 150,
                            mode: Clutter.AnimationMode.EASE_OUT_QUAD
                        });
                        if (_osdShadow && _osdShadow.visible) {
                            _osdShadow.ease({
                                opacity: 255, duration: 150,
                                mode: Clutter.AnimationMode.EASE_OUT_QUAD
                            });
                        }
                        if (_glass?.bgActor && _glass.bgActor.visible) {
                            _glass.bgActor.ease({
                                opacity: 255, duration: 150,
                                mode: Clutter.AnimationMode.EASE_OUT_QUAD
                            });
                        }
                        _startOsdTick();
                        return GLib.SOURCE_REMOVE;
                    }
                } catch (_) {
                    return GLib.SOURCE_REMOVE;
                }
                return GLib.SOURCE_CONTINUE;
            };
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(4, Math.round((globalThis._macGlassIntervalUs || 16667) / 1000)), step);
        } else {
            _box.remove_all_transitions();
            if (_osdShadow)
                _osdShadow.remove_all_transitions();
            if (_glass?.bgActor)
                _glass.bgActor.remove_all_transitions();
            if (_box.opacity < 255) {
                try {
                    _box.ease({opacity: 255, duration: 100, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
                } catch (_) {}
            }
            if (_osdShadow) {
                if (!_osdShadow.visible)
                    _osdShadow.show();
                if (_osdShadow.opacity < 255) {
                    try {
                        _osdShadow.ease({opacity: 255, duration: 100, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
                    } catch (_) {}
                }
            }
            if (_glass?.bgActor) {
                if (!_glass.bgActor.visible)
                    _glass.bgActor.show();
                if (_glass.bgActor.opacity < 255) {
                    try {
                        _glass.bgActor.ease({opacity: 255, duration: 100, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
                    } catch (_) {}
                }
            }
            try {
                GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    try {
                        _syncGlass();
                        _startOsdTick();
                    } catch (_) {}
                    return GLib.SOURCE_REMOVE;
                });
            } catch (_) {}
        }
    } catch (_) {}

    try {
        if (_hideId)
            GLib.Source.remove(_hideId);
    } catch (_) {}
    _hideId = 0;
    try {
        _hideId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, HIDE_MS, _hideNow);
    } catch (_) {
        _hideId = 0;
    }
}

function _onVolume() {
    try {
        if (!_control || _control.get_state() !== Gvc.MixerControlState.READY)
            return;
        const sink = _control.get_default_sink();
        if (!sink)
            return;
        const maxNorm = _control.get_vol_max_norm() || 65536;
        const overampAllowed = _isOverampAllowed();
        const maxLimit = overampAllowed ? 1.53 : 1.0;
        const v = Math.max(0, Math.min(maxLimit, sink.volume / maxNorm));
        if (!_sinkReady) {
            _sinkReady = true;
            return;
        }
        const muted = !!sink.is_muted;
        _show('volume', '', '', '', muted ? 0 : v);
    } catch (_) {}
}

function _hookSink(sink) {
    for (const id of _sinkIds) {
        try {
            sink.disconnect(id);
        } catch (_) {}
    }
    _sinkIds = [];
    if (!sink)
        return;
    try {
        _sinkIds.push(sink.connect('notify::volume', _onVolume));
        _sinkIds.push(sink.connect('notify::mute', _onVolume));
    } catch (_) {}
}

function _onBrightness(v) {
    if (!_brightReady) {
        _brightReady = true;
        return;
    }
    try {
        _show('brightness', t('display', 'Дисплей'),
            'display-brightness-symbolic',
            'display-brightness-symbolic', v);
    } catch (_) {}
}

export function enable() {
    disable();
    try {
        const oldShadows = Main.layoutManager.uiGroup.get_children().filter(c =>
            c.has_style_class_name && c.has_style_class_name('tahoe-osd-shadow')
        );
        for (const s of oldShadows) {
            try { s.destroy(); } catch (_) {}
        }
        const oldBoxes = Main.layoutManager.uiGroup.get_children().filter(c =>
            c.has_style_class_name && c.has_style_class_name('tahoe-osd')
        );
        for (const b of oldBoxes) {
            try { b.destroy(); } catch (_) {}
        }
        const oldGlassActors = Main.layoutManager.uiGroup.get_children().filter(c =>
            c.name && c.name === 'liquid-glass-bg-actor-osd'
        );
        for (const g of oldGlassActors) {
            try { g.destroy(); } catch (_) {}
        }
    } catch (_) {}
    try {
        _osdShadow = new St.Widget({
            style_class: 'tahoe-osd-shadow',
            visible: false,
            opacity: 0,
            reactive: false,
        });
        _osdShadow.set_width(OSD_W);
        _osdShadow.set_height(OSD_H);
        Main.layoutManager.uiGroup.add_child(_osdShadow);

        _box = new St.BoxLayout({
            style_class: 'tahoe-osd',
            orientation: Clutter.Orientation.HORIZONTAL,
            visible: false,
            opacity: 0,
            reactive: false,
            style: 'padding-left: 20px !important; padding-right: 32px !important; padding-top: 14px !important; padding-bottom: 14px !important; box-shadow: none !important;',
        });
        _box.set_width(OSD_W);
        _box.set_height(OSD_H);

        _iconL = new St.Icon({
            style_class: 'tahoe-osd-icon',
            icon_size: 28,
            style: 'margin-right: 14px !important;',
            y_align: Clutter.ActorAlign.CENTER,
            x_align: Clutter.ActorAlign.CENTER,
        });

        _slider = new TahoeSegSlider();
        _slider.x_expand = true;
        _slider.y_align = Clutter.ActorAlign.CENTER;
        _slider.set_style('margin-right: 0px !important;');
        try {
            _slider.reactive = false;
            _slider.can_focus = false;
        } catch (_) {}

        _box.add_child(_iconL);
        _box.add_child(_slider);

        Main.layoutManager.uiGroup.add_child(_box);
    } catch (_) {
        _box = null;
        return;
    }

    _interceptStockOsd();
    globalThis._hideTahoeOSD = _hideNow;


    try {
        _control = new Gvc.MixerControl({name: 'Tahoe OSD'});
        _control.open();
        const id = _control.connect('state-changed', () => {
            try {
                if (_control.get_state() !== Gvc.MixerControlState.READY)
                    return;
                _control.disconnect(id);
                _hookSink(_control.get_default_sink());
                _control.connect('default-sink-changed', () => {
                    try {
                        _hookSink(_control.get_default_sink());
                    } catch (_) {}
                    _onVolume();
                });
                _onVolume();
            } catch (_) {}
        });
    } catch (_) {
        _control = null;
    }


    try {
        const bm = Main.brightnessManager;
        if (bm?.globalScale) {
            _brightScale = bm.globalScale;
            _brightIds.push(_brightScale.connect('notify::value', () => {
                try {
                    _onBrightness(_brightScale.value);
                } catch (_) {}
            }));
        }
    } catch (_) {}


    if (!_brightScale) {
        try {
            _screenProxy = Gio.DBusProxy.new_sync(
                Gio.DBus.session, Gio.DBusProxyFlags.NONE, null,
                'org.gnome.SettingsDaemon.Power',
                '/org/gnome/SettingsDaemon/Power/Screen',
                'org.gnome.SettingsDaemon.Power.Screen', null);
            if (_screenProxy) {
                _brightIds.push(_screenProxy.connect('g-properties-changed', () => {
                    try {
                        const b = _screenProxy.get_cached_property('Brightness');
                        if (b !== null)
                            _onBrightness(b.unpack() / 100);
                    } catch (_) {}
                }));
            }
        } catch (_) {
            _screenProxy = null;
        }
    }


    _trackSignal(global.display, 'in-fullscreen-changed', () => _applyPredictedPosition(true));
    _trackSignal(global.display, 'notify::focus-window', () => _applyPredictedPosition(true));
    _trackSignal(global.window_manager, 'size-changed', () => _applyPredictedPosition(true));
    _trackSignal(global.window_manager, 'switch-workspace', () => _applyPredictedPosition(true));
    _trackSignal(global.window_manager, 'size-change', (wm, actor, whichChange) => {
        if (whichChange === Meta.SizeChange.FULLSCREEN)
            _applyPredictedPosition(true, true);
        else if (whichChange === Meta.SizeChange.UNFULLSCREEN)
            _applyPredictedPosition(true, false);
        else
            _applyPredictedPosition(true);
    });
    if (Main.panel) {
        _trackSignal(Main.panel, 'notify::visible', () => _applyPredictedPosition(true));
        _trackSignal(Main.panel, 'notify::translation-y', () => _applyPredictedPosition(true));
    }
    if (Main.layoutManager?.panelBox) {
        _trackSignal(Main.layoutManager.panelBox, 'notify::visible', () => _applyPredictedPosition(true));
        _trackSignal(Main.layoutManager.panelBox, 'notify::translation-y', () => _applyPredictedPosition(true));
    }
    _trackSignal(Main.layoutManager, 'monitors-changed', () => _applyPredictedPosition(true));

    _trackSignal(global.display, 'window-created', (d, win) => {
        if (win) {
            _trackSignal(win, 'notify::fullscreen', () => _applyPredictedPosition(true));
        }
    });

    try {
        const ws = global.workspace_manager?.get_active_workspace();
        if (ws) {
            for (const win of ws.list_windows()) {
                _trackSignal(win, 'notify::fullscreen', () => _applyPredictedPosition(true));
            }
        }
    } catch (_) {}

    _applyPredictedPosition(false);
}

export function disable() {
    _restoreCcIcon();
    if (globalThis._hideTahoeOSD === _hideNow) {
        delete globalThis._hideTahoeOSD;
    }
    _cancelAnim();
    _disconnectTrackedSignals();
    _restoreStockOsd();
    _destroyGlass();
    if (_hideId) {
        try {
            GLib.Source.remove(_hideId);
        } catch (_) {}
        _hideId = 0;
    }
    for (const id of _sinkIds) {
        try {
            _control?.get_default_sink()?.disconnect(id);
        } catch (_) {}
    }
    _sinkIds = [];
    for (const id of _brightIds) {
        try {
            _brightScale?.disconnect(id);
        } catch (_) {}
        try {
            _screenProxy?.disconnect(id);
        } catch (_) {}
    }
    _brightIds = [];
    _brightScale = null;
    _screenProxy = null;
    try {
        _control?.close?.();
    } catch (_) {}
    _control = null;
    _sinkReady = false;
    _brightReady = false;
    if (_box) {
        try {
            _box.destroy();
        } catch (_) {}
        _box = null;
    }
    if (_osdShadow) {
        try {
            _osdShadow.destroy();
        } catch (_) {}
        _osdShadow = null;
    }
    _title = null;
    _iconL = null;
    _iconR = null;
    _slider = null;
}

export function showTest(kind = 'volume', title = 'Raptor Lake-P/U/H cAVS Speaker', iconL = 'audio-volume-low-symbolic', iconR = 'audio-volume-high-symbolic', val = 0.35) {
    _show(kind, title, iconL, iconR, val);
}
