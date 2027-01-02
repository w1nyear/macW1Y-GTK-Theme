// SPDX-License-Identifier: GPL-3.0-or-later










import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GnomeBluetooth from 'gi://GnomeBluetooth';
import GObject from 'gi://GObject';
import Gvc from 'gi://Gvc';
import Meta from 'gi://Meta';
import NM from 'gi://NM';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';
import {getPanelInk, watchInk, notePanelRect} from './tahoeInk.js';
import {resolveExtPath, resolveExtUri, resolveStylingFile} from './extPath.js';
import { t, tf } from './mac_i18n.js';
import {closeAllCenters} from './centerManager.js';
import {dismissible} from './dismiss.js';

const ACCENT_COLOR_MAP = {
    'blue':   '#3579f7',
    'teal':   '#30b0c7',
    'green':  '#78b956',
    'yellow': '#f6c844',
    'orange': '#e9893a',
    'red':    '#ec5f5d',
    'pink':   '#e45c9c',
    'purple': '#9a54a3',
    'slate':  '#8c8b8c',
    'brown':  '#a27447',
};

function getSystemAccentColor() {
    try {
        const settings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
        const name = settings.get_string('accent-color');
        return ACCENT_COLOR_MAP[name] || ACCENT_COLOR_MAP['blue'];
    } catch (_e) {
        return ACCENT_COLOR_MAP['blue'];
    }
}





let _ccStyling = { blur: 16, tint: 12 };
let _ccStylingLoaded = false;
let _ccStylingMonitor = null;

function _loadCCStyling() {
    try {
        const confPath = resolveStylingFile('styling.json');
        if (GLib.file_test(confPath, GLib.FileTest.EXISTS)) {
            const [ok, bytes] = GLib.file_get_contents(confPath);
            if (ok) {
                const data = JSON.parse(new TextDecoder().decode(bytes));
                if (typeof data.cc_blur === 'number')
                    _ccStyling.blur = Math.max(0, Math.min(50, data.cc_blur));
                if (typeof data.cc_tint === 'number')
                    _ccStyling.tint = Math.max(0, Math.min(100, data.cc_tint));
            }
        }
        _ccStylingLoaded = true;
    } catch (_) {}
}

function _applyCCStylingToActiveStacks() {
    _loadCCStyling();
    try {
        if (_panel?.glass?.stacks) {
            for (const s of _panel.glass.stacks) {
                if (s && s.group !== 'backdrop' && s.effect) {
                    s.effect.setBlurRadius?.(_ccStyling.blur);
                    s.effect.setTintColor?.(0.0, 0.0, 0.0);
                    s.effect.setTintStrength?.(_ccStyling.tint / 100.0);
                    s._appliedCcBlur = _ccStyling.blur;
                    s._appliedCcTint = _ccStyling.tint;
                    s.effect.queue_repaint?.();
                    queueGlassRedraw(s.bgActor);
                }
            }
        }
        if (_submenuGlassStack && _submenuGlassStack.effect) {
            _submenuGlassStack.effect.setBlurRadius?.(_ccStyling.blur);
            _submenuGlassStack.effect.setTintColor?.(0.0, 0.0, 0.0);
            _submenuGlassStack.effect.setTintStrength?.(_ccStyling.tint / 100.0);
            _submenuGlassStack.effect.queue_repaint?.();
            queueGlassRedraw(_submenuGlassStack.liquidBox, _submenuGlassStack.bgActor);
        }
    } catch (_) {}
}

function _ensureCCStylingMonitor() {
    if (_ccStylingMonitor) return;
    try {
        const confPath = GLib.build_filenamev([GLib.get_user_config_dir(), 'mac-styling', 'styling.json']);
        const file = Gio.File.new_for_path(confPath);
        _ccStylingMonitor = file.monitor_file(Gio.FileMonitorFlags.NONE, null);
        _ccStylingMonitor.connect('changed', (_mon, _f, _other, eventType) => {
            if (eventType === Gio.FileMonitorEvent.CHANGED ||
                eventType === Gio.FileMonitorEvent.CREATED ||
                eventType === Gio.FileMonitorEvent.CHANGES_DONE_HINT) {
                _applyCCStylingToActiveStacks();
            }
        });
    } catch (_) {}
}

let LiquidEffect = null;
let UnpickableActor = null;
let UILayerSampler = null;
let WindowCloneManager = null;
let setClipIfChanged = () => {};
let getTransformedRect = a => {
    const [x, y] = a.get_transformed_position();
    return [x, y, a.width, a.height];
};
let ensureGlassAllocated = () => {};
let glassRefreshDue = null;
let glassRefreshDone = null;
let glassMarkDirty = null;
let glassNeedsStructureSync = null;
let glassForceRefresh = null;
let addGlassWakeListener = null;
let removeGlassWakeListener = null;
let isActorNearGlass = null;
let queueGlassRedraw = () => {};
let syncGlassCaptureClip = () => {};
let reportFrameLoopError = (ctx, e) => console.error(`[${ctx}] ${e}`);
const _LG_BASE = resolveExtUri('liquid-glass@thinkingcoding1231.gmail.com', 'dist');
import(_LG_BASE + '/liquidEffect.js').then(m => {
    if (m.LiquidEffect)
        LiquidEffect = m.LiquidEffect;
}).catch(e => console.warn(`[tahoe-qs] liquidEffect unavailable: ${e}`));
import(_LG_BASE + '/utils.js').then(m => {
    if (m.UnpickableActor)
        UnpickableActor = m.UnpickableActor;
    if (m.UILayerSampler)
        UILayerSampler = m.UILayerSampler;
    if (m.WindowCloneManager)
        WindowCloneManager = m.WindowCloneManager;
    if (m.setClipIfChanged)
        setClipIfChanged = m.setClipIfChanged;
    if (m.getTransformedRect)
        getTransformedRect = m.getTransformedRect;
    if (m.ensureGlassAllocated)
        ensureGlassAllocated = m.ensureGlassAllocated;
    if (m.syncGlassCaptureClip)
        syncGlassCaptureClip = m.syncGlassCaptureClip;
    if (m.reportFrameLoopError)
        reportFrameLoopError = m.reportFrameLoopError;
    if (m.glassRefreshDue)
        glassRefreshDue = m.glassRefreshDue;
    if (m.glassRefreshDone)
        glassRefreshDone = m.glassRefreshDone;
    if (m.glassMarkDirty)
        glassMarkDirty = m.glassMarkDirty;
    if (m.glassNeedsStructureSync)
        glassNeedsStructureSync = m.glassNeedsStructureSync;
    if (m.glassForceRefresh)
        glassForceRefresh = m.glassForceRefresh;
    if (m.addGlassWakeListener)
        addGlassWakeListener = m.addGlassWakeListener;
    if (m.removeGlassWakeListener)
        removeGlassWakeListener = m.removeGlassWakeListener;
    if (m.isActorNearGlass)
        isActorNearGlass = m.isActorNearGlass;
    if (m.queueGlassRedraw)
        queueGlassRedraw = m.queueGlassRedraw;
}).catch(e => console.warn(`[tahoe-qs] liquid-glass utils unavailable: ${e}`));
let _cachedSharedMod = null;
async function _getSharedMenusMod() {
    if (_cachedSharedMod)
        return _cachedSharedMod;
    _cachedSharedMod = await import(`${resolveExtUri('blur-my-shell@aunetx', 'components/mac_menus_shared_v5.js')}?v=${Date.now()}`);
    return _cachedSharedMod;
}

function _lgReady() {
    return !!(LiquidEffect && UnpickableActor && UILayerSampler && WindowCloneManager);
}

export async function ensureLgReady() {
    if (_lgReady())
        return true;
    try {
        const [m1, m2] = await Promise.all([
            import(_LG_BASE + '/liquidEffect.js'),
            import(_LG_BASE + '/utils.js'),
        ]);
        if (m1?.LiquidEffect) LiquidEffect = m1.LiquidEffect;
        if (m2?.UnpickableActor) UnpickableActor = m2.UnpickableActor;
        if (m2?.UILayerSampler) UILayerSampler = m2.UILayerSampler;
        if (m2?.WindowCloneManager) WindowCloneManager = m2.WindowCloneManager;
        if (m2?.setClipIfChanged) setClipIfChanged = m2.setClipIfChanged;
        if (m2?.getTransformedRect) getTransformedRect = m2.getTransformedRect;
        if (m2?.ensureGlassAllocated) ensureGlassAllocated = m2.ensureGlassAllocated;
        if (m2?.syncGlassCaptureClip) syncGlassCaptureClip = m2.syncGlassCaptureClip;
        if (m2?.reportFrameLoopError) reportFrameLoopError = m2.reportFrameLoopError;
        if (m2?.glassRefreshDue) glassRefreshDue = m2.glassRefreshDue;
        if (m2?.glassRefreshDone) glassRefreshDone = m2.glassRefreshDone;
        if (m2?.glassMarkDirty) glassMarkDirty = m2.glassMarkDirty;
        if (m2?.glassNeedsStructureSync) glassNeedsStructureSync = m2.glassNeedsStructureSync;
        if (m2?.glassForceRefresh) glassForceRefresh = m2.glassForceRefresh;
        if (m2?.addGlassWakeListener) addGlassWakeListener = m2.addGlassWakeListener;
        if (m2?.removeGlassWakeListener) removeGlassWakeListener = m2.removeGlassWakeListener;
        if (m2?.isActorNearGlass) isActorNearGlass = m2.isActorNearGlass;
    } catch (e) {
        console.warn(`[tahoe-qs] ensureLgReady error: ${e}`);
    }
    return _lgReady();
}

// Measured on Tahoe: a grid of 63 pt cells 12 pt apart, its edge 18 pt from the
// screen's and 12 pt below the menu bar
// On recordings of macOS 26 and 27 the panel stays where it is, at full size,
// and only its opacity changes
const OPEN_MS = 200;
const CLOSE_MS = 250;
const PANEL_W = 316;
const PAD = 14;
const COLGAP = 12;
const COL_W = (PANEL_W - PAD * 2 - COLGAP) / 2;
const GAP = 12;
const PILL_H = 63;
const CIRCLE = 63;
const MUSIC_H = PILL_H * 2 + GAP;
const CARD_H = 63;
const EDIT_H = 24;

const LG_SCHEMA = 'org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com';
const SHADER_PADDING = 20;
const GLASS_EXPAND = 0;
const CLIP_PADDING = 200;



const SURF_LIGHT = {c: [1, 1, 1], a: 0.04};
const SURF_DARK = {c: [1, 1, 1], a: 0.04};
const CIRCLE_ON = {c: [1, 1, 1], a: 0.35};




const GLASS_GROUPS = [
    // A light blur with soft edges under the whole panel, as in macOS 27
    {name: 'backdrop', radius: 28},
    // Half the height: anything above it turns the capsule into a lens
    {name: 'pill', radius: PILL_H / 2},
    {name: 'disc', radius: CIRCLE / 2},
    {name: 'card', radius: 24},
    {name: 'music', radius: 30},
    {name: 'priv', radius: 18},

    {name: 'edit', radius: EDIT_H / 2},
];
export const BACKDROP_PAD = 60;
export const BACKDROP_REGION = 60;
const BACKDROP_BLUR = 14;
export const BACKDROP_REGION_Y = 60;


const ICON_DIR = resolveExtPath('kiwi@kemma', 'icons');
function _fileGicon(name) {
    try {
        const path = `${ICON_DIR}/${name}`;
        const f = Gio.File.new_for_path(path);
        if (f.query_exists(null))
            return new Gio.FileIcon({ file: f });
        return null;
    } catch (_) {
        return null;
    }
}
let _G = null;
function _gicons() {



    // The symbols are white on this glass whatever lies behind it, as the text is
    const light = false;
    if (!_G || _G._light !== light) {
        const suf = light ? '-light' : '';
        _G = {
            _light: light,
            focus: _fileGicon(`tahoe-focus${suf}.svg`),
            focusOn: _fileGicon('tahoe-focus-active.svg'),
            mute: _fileGicon(`tahoe-mute${suf}.svg`),
            play: _fileGicon(`tahoe-play${suf}.svg`),
            pause: _fileGicon(`tahoe-pause${suf}.svg`),
            prev: _fileGicon(`tahoe-prev${suf}.svg`),
            next: _fileGicon(`tahoe-next${suf}.svg`),

            shot: _fileGicon(`tahoe-shot4${suf}.png`),

            logout: _fileGicon(`tahoe-logout${suf}.png`),
            logoutActive: _fileGicon('tahoe-logout-light.png'),
            stagemanager: _fileGicon(`tahoe-logout${suf}.png`),
            stagemanagerActive: _fileGicon('tahoe-logout-light.png'),


            theme: _fileGicon(`tahoe-theme${suf}.png`),
            themeDark: _fileGicon('tahoe-theme-light.png'),
            lock: _fileGicon(`tahoe-lock2${suf}.png`),
        };
    }
    return _G;
}


function _qsGlassBlur() {
    try {
        return _settings?.get_int?.('tahoe-qs-glass-blur') ?? 8;
    } catch (_) {
        return 8;
    }
}
function _qsGlassBrightness() {
    try {
        return (_settings?.get_int?.('tahoe-qs-glass-brightness') ?? 100) / 100;
    } catch (_) {
        return 1.0;
    }
}

let _lastBrightnessWarnMs = 0;
function _notifyBrightnessUnavailable() {
    const now = Date.now();
    if (now - _lastBrightnessWarnMs < 3000)
        return;
    _lastBrightnessWarnMs = now;
    try {
        Main.notify(
            t('brightness_unavailable_title', 'Display Brightness Unavailable'),
            t('brightness_unavailable_body', 'Brightness control is not supported on this monitor.')
        );
    } catch (_) {}
}

function _qsInt(key, dflt) {
    try {
        return _settings?.get_int?.(key) ?? dflt;
    } catch (_) {
        return dflt;
    }
}
function _qsGlassSaturation() {
    try {
        return (_settings?.get_int?.('tahoe-qs-glass-saturation') ?? 85) / 100;
    } catch (_) {
        return 0.85;
    }
}
function _qsGlassTint() {
    try {
        return (_settings?.get_int?.('tahoe-qs-glass-tint') ?? 12) / 100;
    } catch (_) {
        return 0.12;
    }
}
function _qsGlassRefraction() {
    try {
        return ((_settings?.get_int?.('tahoe-qs-glass-refraction') ?? 117) / 100) * 78.5;
    } catch (_) {
        return 92;
    }
}
function _qsGlassGlare() {
    try {
        return (_settings?.get_int?.('tahoe-qs-glass-glare') ?? 0) / 100;
    } catch (_) {
        return 0;
    }
}

function _qsPanelShadow() {
    let blur = 22, op = 15, glow = 70;
    try {
        blur = _settings?.get_int?.('tahoe-qs-shadow-blur') ?? 22;
        op = _settings?.get_int?.('tahoe-qs-shadow-opacity') ?? 15;
        glow = _settings?.get_int?.('tahoe-qs-shadow-glow') ?? 70;
    } catch (_) {

    }
    const a1 = (op / 100).toFixed(2);
    let shadow = `box-shadow: 0 4px ${blur}px rgba(0, 0, 0, ${a1})`;
    if (glow > 0) {
        const a2 = (op * 0.67 / 100).toFixed(2);
        shadow += `, 0 ${Math.round(glow / 6)}px ${glow}px rgba(0, 0, 0, ${a2})`;
    }
    return shadow + '; border: none !important; border-top: none !important; border-bottom: none !important; border-left: none !important; border-right: none !important;';
}

let _enabled = false;
let _settings = null;

let _ = (m) => m;
let _ourOpen = null;
let _origOpen = null;
let _origClose = null;
let _origToggle = null;
let _monitorsChangedId = 0;
let _panel = null;
let _cachedPanel = null;
let _closing = false;
let _panelOpening = false;
let _editMode = false;
let _editMod = null;
let _activeSubmenu = null;

function _syncSubmenuStack(subStack, monitor, x, y, w, h, radius) {
    if (!subStack || !monitor)
        return;
    try {
        subStack.bgActor.set_position(monitor.x, monitor.y);
        subStack.bgActor.set_size(monitor.width, monitor.height);
        if (subStack.liquidBox) {
            subStack.liquidBox.set_position(0, 0);
            subStack.liquidBox.set_size(monitor.width, monitor.height);
        }
        subStack.effect?.setResolution?.(monitor.width, monitor.height);
        ensureGlassAllocated?.(subStack.bgActor);
        if (!subStack.bgActor.visible)
            subStack.bgActor.show();
        if (subStack.mirror) {
            subStack.mirror.set_position(-monitor.x, -monitor.y);
            subStack.mirror.set_size(global.stage.width, global.stage.height);
        }
        if (subStack.widgetClone) {
            subStack.widgetClone.set_position(-monitor.x, -monitor.y);
            subStack.widgetClone.set_size(global.stage.width, global.stage.height);
        }
        subStack.wcm?.setOffset?.(-monitor.x, -monitor.y);
        if (!subStack._clonesBuilt) {
            subStack._clonesBuilt = true;
            try { subStack.wcm?.rebuildClones?.(); } catch (_) {}
        }
        subStack.wcm?.sync?.();

        const mx = GLASS_EXPAND + SHADER_PADDING;
        const rx = (x - monitor.x) - mx;
        const ry = (y - monitor.y) - mx;
        const rw = w + mx * 2;
        const rh = h + mx * 2;
        setClipIfChanged(
            subStack.bgActor,
            rx - CLIP_PADDING,
            ry - CLIP_PADDING,
            rw + CLIP_PADDING * 2,
            rh + CLIP_PADDING * 2
        );

        if (!_ccStylingLoaded) _loadCCStyling();
        _ensureCCStylingMonitor();
        const effBlur = _ccStyling.blur;
        const effTint = _ccStyling.tint / 100.0;
        const surf = _surf();
        subStack.effect.setSurfaceLightEnabled?.(true);
        subStack.effect.setCornerRadius(radius);
        subStack.effect.setBlurRadius(effBlur);
        subStack.effect.setTintColor(0.0, 0.0, 0.0);
        subStack.effect.setTintStrength(effTint);
        subStack.effect.setBrightness?.(1.03);
        subStack.effect.setContrast?.(1.02);
        subStack.effect.setSaturation?.(1.45);
        subStack.effect.setGlassRegions([{
            x: rx,
            y: ry,
            w: rw,
            h: rh,
            tintR: surf.c[0],
            tintG: surf.c[1],
            tintB: surf.c[2],
            baseStrength: surf.a,
        }]);
        syncGlassCaptureClip({
            cloneContainer: subStack.cloneContainer,
            effect: subStack.effect,
            originX: monitor.x,
            originY: monitor.y,
            uiSampler: subStack.uiSampler,
            windowCloneManager: subStack.wcm,
        });
        subStack.uiSampler?.refresh?.();
        subStack.effect.markBackdropDirty?.();
        queueGlassRedraw(subStack.liquidBox, subStack.bgActor);
    } catch (e) {
        console.warn(`[tahoe-cc] _syncSubmenuStack error: ${e}`);
    }
}

function _syncSubmenuBackdrop(subBd, monitor, x, y, w, h, radius) {
    if (!subBd || !monitor)
        return;
    try {
        subBd.bgActor.set_position(monitor.x, monitor.y);
        subBd.bgActor.set_size(monitor.width, monitor.height);
        if (subBd.liquidBox) {
            subBd.liquidBox.set_position(0, 0);
            subBd.liquidBox.set_size(monitor.width, monitor.height);
        }
        subBd.effect?.setResolution?.(monitor.width, monitor.height);
        ensureGlassAllocated?.(subBd.bgActor);
        if (!subBd.bgActor.visible)
            subBd.bgActor.show();
        if (subBd.mirror) {
            subBd.mirror.set_position(-monitor.x, -monitor.y);
            subBd.mirror.set_size(global.stage.width, global.stage.height);
        }
        if (subBd.widgetClone) {
            subBd.widgetClone.set_position(-monitor.x, -monitor.y);
            subBd.widgetClone.set_size(global.stage.width, global.stage.height);
        }
        subBd.wcm?.setOffset?.(-monitor.x, -monitor.y);
        if (!subBd._clonesBuilt) {
            subBd._clonesBuilt = true;
            try { subBd.wcm?.rebuildClones?.(); } catch (_) {}
        }
        subBd.wcm?.sync?.();

        const mx = BACKDROP_REGION;
        const my = BACKDROP_REGION_Y;
        let rx = (x - monitor.x) - mx;
        let ry = (y - monitor.y) - my;
        let rw = w + mx * 2;
        let rh = h + my * 2;
        let topEdge = 0;
        try {
            topEdge = Math.round(Main.layoutManager.panelBox?.height ?? 34) + 4;
        } catch (_) {
            topEdge = 38;
        }
        if (ry < topEdge) {
            const cut = topEdge - ry;
            ry = topEdge;
            rh = Math.max(1, rh - cut);
        }
        setClipIfChanged(
            subBd.bgActor,
            rx - CLIP_PADDING,
            ry - CLIP_PADDING,
            rw + CLIP_PADDING * 2,
            rh + CLIP_PADDING * 2
        );
        if (!subBd._groupUniformsInit) {
            subBd._groupUniformsInit = true;
            try {
                subBd.effect._setFloat('edge_smoothing', BACKDROP_PAD);
                subBd.effect._setFloat('displacement_scale', 0);
                subBd.effect._setFloat('surface_light_enabled', 0.0);
            } catch (_) {}
        }
        subBd.effect.setCornerRadius(radius);
        subBd.effect.setBlurRadius(24.0);
        subBd.effect.setTintColor(0, 0, 0);
        subBd.effect.setTintStrength(0);
        subBd.effect.setGlassRegions([{
            x: rx,
            y: ry,
            w: rw,
            h: rh,
            tintR: 0,
            tintG: 0,
            tintB: 0,
            baseStrength: 0,
        }]);
        syncGlassCaptureClip({
            cloneContainer: subBd.cloneContainer,
            effect: subBd.effect,
            originX: monitor.x,
            originY: monitor.y,
            uiSampler: subBd.uiSampler,
            windowCloneManager: subBd.wcm,
        });
        subBd.uiSampler?.refresh?.();
        subBd.effect.markBackdropDirty?.();
        queueGlassRedraw(subBd.liquidBox, subBd.bgActor);
    } catch (_) {}
}

function _destroySubmenuStack(subStack) {
    if (!subStack)
        return;
    if (subStack._pulseId) {
        try { GLib.source_remove(subStack._pulseId); } catch (_) {}
        subStack._pulseId = 0;
    }
    try { subStack.wcm?.destroy?.(); } catch (_) {}
    try { subStack.uiSampler?.destroy?.(); } catch (_) {}
    try { subStack.bgActor?.destroy?.(); } catch (_) {}
}

function _restorePanelFromSubmenu() {
    const p = _panel || _cachedPanel;
    if (!p || p.box?.is_finalized?.() || p.overlay?.is_finalized?.()) {
        _openPanel();
        return;
    }
    _panel = p;
    globalThis._tahoeQSPanel = _panel;
    _cachedPanel = null;
    _closing = false;
    _panelOpening = false;
    globalThis._tahoeQSOpen = true;

    const monitor = Main.layoutManager.primaryMonitor;
    const panelH = Main.layoutManager.panelBox?.height ?? 32;
    const W = PANEL_W;
    const X = monitor.x + monitor.width - W - 12;
    const Y = monitor.y + panelH + 10;

    try {
        p.overlay.set_clip(monitor.x, monitor.y, monitor.width, monitor.height);
        p.overlay.set_size(global.stage.width, global.stage.height);
        p.panelBg.set_position(X, Y);
        p.box.set_position(X, Y);
        if (p.overlay.get_parent() !== Main.layoutManager.uiGroup) {
            Main.layoutManager.uiGroup.add_child(p.overlay);
        }
        try {
            Main.layoutManager.uiGroup.set_child_below_sibling(p.overlay, Main.layoutManager.panelBox);
        } catch (_) {}

        p.overlay.show();
        p.panelBg.show();
        p.box.show();
        p.box.translation_x = 0;
        p.box.translation_y = 0;
        p.box.scale_x = 1.0;
        p.box.scale_y = 1.0;
        p.panelBg.translation_x = 0;
        p.panelBg.translation_y = 0;
        p.panelBg.scale_x = 1.0;
        p.panelBg.scale_y = 1.0;

        p.panelBg.remove_all_transitions();
        p.box.remove_all_transitions();
        p.panelBg.opacity = 0;
        p.box.opacity = 0;

        if (p.glass?.stacks) {
            for (const s of p.glass.stacks) {
                try {
                    s.bgActor.show();
                    s.bgActor.remove_all_transitions();
                    s.bgActor.opacity = 0;
                } catch (_) {}
            }
            try { _invalidateCCGlass(p, true); } catch (_) {}
            try { p.glass.ensureTick?.(); } catch (_) {}
            for (const s of p.glass.stacks) {
                try {
                    s.bgActor.ease({
                        opacity: 255,
                        duration: 200,
                        delay: 40,
                        mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    });
                } catch (_) {}
            }
        }
        p.panelBg.ease({
            opacity: 255,
            duration: 200,
            delay: 40,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
        p.box.ease({
            opacity: 255,
            duration: 200,
            delay: 40,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                if (_panel === p) _finishCCPanelOpen(p);
            },
        });
    } catch (_) {
        _openPanel();
    }
}

function _closeActiveSubmenu(opts = {}) {
    if (_activeSubmenu) {
        const sub = _activeSubmenu;
        _activeSubmenu = null;
        try { sub._cancelMorph?.(); } catch (_) {}
        if (sub._outsideClickId) {
            try { global.stage.disconnect(sub._outsideClickId); } catch (_) {}
            sub._outsideClickId = 0;
        }
        if (sub._clickCatcher) {
            try { sub._clickCatcher.destroy(); } catch (_) {}
            sub._clickCatcher = null;
        }
        const subStack = sub._subStack;
        sub._subStack = null;
        const subBd = sub._subBackdropStack;
        sub._subBackdropStack = null;
        const mgr = sub._liquidGlassUIManager;
        let closed = false;
        const cleanup = () => {
            if (closed) return;
            closed = true;
            _destroySubmenuStack(subStack);
            _destroySubmenuStack(subBd);
            try { sub.close(); sub.destroy(); } catch (_) {}
        };
        if (mgr?.bgActor) {
            try {
                mgr.bgActor.hide();
                mgr.bgActor.opacity = 0;
            } catch (_) {}
        }

        const mo = opts?.returnToControlCenter ? sub._morphOrigin : null;
        if (mo) {
            _restorePanelFromSubmenu();
            for (const ch of sub.box?.get_children?.() || []) {
                try {
                    ch.remove_all_transitions();
                    ch.ease({
                        opacity: 0,
                        duration: 120,
                        mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    });
                } catch (_) {}
            }
            const startUs = GLib.get_monotonic_time();
            const MORPH_US = 260000;
            let revLaterId = 0;
            const revStep = () => {
                revLaterId = 0;
                const t = Math.min(1.0, Math.max(0.0, (GLib.get_monotonic_time() - startUs) / MORPH_US));
                const e = 1.0 - Math.pow(1.0 - t, 3);
                const curX = Math.round(mo.dstX + (mo.srcX - mo.dstX) * e);
                const curY = Math.round(mo.dstY + (mo.srcY - mo.dstY) * e);
                const curW = Math.round(mo.dstW + (mo.srcW - mo.dstW) * e);
                const curH = Math.round(mo.dstH + (mo.srcH - mo.dstH) * e);
                const curR = mo.targetCornerR + (mo.srcR - mo.targetCornerR) * e;
                const fadeT = t > 0.55 ? Math.min(1.0, (t - 0.55) / 0.45) : 0.0;
                const curOp = Math.round(255 * (1.0 - fadeT));

                try {
                    sub.actor.set_position(curX - mo.padX, curY - mo.padY);
                    sub.actor.set_clip(mo.padX, mo.padY, curW, curH);
                    sub.actor.opacity = curOp;
                    if (subBd) {
                        _syncSubmenuBackdrop(subBd, mo.monitor, curX, curY, curW, curH, curR);
                        if (subBd.bgActor) subBd.bgActor.opacity = curOp;
                    }
                    if (subStack) {
                        _syncSubmenuStack(subStack, mo.monitor, curX, curY, curW, curH, curR);
                        if (subStack.bgActor) subStack.bgActor.opacity = curOp;
                    }
                } catch (_) {}

                if (t >= 1.0) {
                    cleanup();
                    return GLib.SOURCE_REMOVE;
                }
                try {
                    revLaterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, revStep);
                } catch (_) {
                    cleanup();
                }
                return GLib.SOURCE_REMOVE;
            };
            try {
                revLaterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, revStep);
            } catch (_) {
                cleanup();
            }
            return;
        }

        if (subBd?.bgActor) {
            try {
                subBd.bgActor.remove_all_transitions();
                subBd.bgActor.ease({
                    opacity: 0,
                    duration: 150,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            } catch (_) {}
        }
        if (subStack?.bgActor) {
            try {
                subStack.bgActor.remove_all_transitions();
                subStack.bgActor.ease({
                    opacity: 0,
                    duration: 150,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    onComplete: cleanup,
                });
            } catch (_) {
                cleanup();
            }
        }
        try {
            sub.actor.remove_all_transitions();
            sub.actor.set_pivot_point(0.5, 0.5);
            sub.actor.ease({
                opacity: 0,
                scale_x: 0.96,
                scale_y: 0.96,
                duration: 150,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: cleanup,
            });
        } catch (_) {
            cleanup();
        }
        if (!subStack?.bgActor && !sub.actor) {
            cleanup();
        }
        if (_panel?.glass?.stacks) {
            for (const s of _panel.glass.stacks) {
                try { s.uiSampler?.rebindSelf?.(); } catch (_) {}
            }
        }
    }
}

function _getContextMenuGlassParams() {
    let s = null;
    try {
        const ext = Main.extensionManager.lookup('liquid-glass@thinkingcoding1231.gmail.com');
        s = ext?.stateObj?._settings || new Gio.Settings({ schema_id: 'org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com' });
    } catch (_) {}

    let stJson = null;
    try {
        const confPath = GLib.build_filenamev([GLib.get_user_config_dir(), 'mac-styling', 'styling.json']);
        const f = Gio.File.new_for_path(confPath);
        if (f.query_exists(null)) {
            const [ok, bytes] = f.load_contents(null);
            if (ok) stJson = JSON.parse(new TextDecoder().decode(bytes));
        }
    } catch (_) {}

    const tintColorStr = s?.get_string('menu-tint-color') ?? s?.get_string('desktop-menu-tint-color') ?? (stJson?.menu_tint_mode === 'light' ? '#ffffff' : '#000000');
    const tintStrength = s?.get_double('menu-tint-strength') ?? s?.get_double('desktop-menu-tint-strength') ?? (stJson?.menu_tint_strength ?? (typeof stJson?.menu_tint === 'number' ? stJson.menu_tint / 100.0 : 0.15));
    const blurRadius = s?.get_int('menu-blur-radius') ?? s?.get_int('desktop-menu-blur-radius') ?? (stJson?.menu_blur ?? 5);
    const brightness = s?.get_double('menu-brightness') ?? s?.get_double('desktop-menu-brightness') ?? 0.93;
    const contrast = s?.get_double('menu-contrast') ?? s?.get_double('desktop-menu-contrast') ?? 1.02;
    const saturation = s?.get_double('menu-saturation') ?? s?.get_double('desktop-menu-saturation') ?? 1.15;
    const cornerRadius = s?.get_double('menu-corner-radius') ?? s?.get_double('desktop-menu-corner-radius') ?? 20.0;
    const shadowIntensity = s?.get_double('shadow-intensity') ?? (typeof stJson?.menu_shadow_strength === 'number' ? stJson.menu_shadow_strength / 100.0 : 0.30);
    const shadowRadius = s?.get_double('shadow-radius') ?? (stJson?.menu_shadow_blur ?? 51.0);

    let hex = tintColorStr.replace('#', '');
    if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
    const r = parseInt(hex.substring(0, 2), 16) / 255;
    const g = parseInt(hex.substring(2, 4), 16) / 255;
    const b = parseInt(hex.substring(4, 6), 16) / 255;

    return {
        tintColor: [r, g, b],
        tintStrength,
        blurRadius,
        brightness,
        contrast,
        saturation,
        cornerRadius,
        shadowIntensity,
        shadowRadius,
    };
}

function _createSubmenuPopup(PopupMenu, sourceActor) {
    const useDetached = Boolean(_panel && _panel.overlay?.mapped && sourceActor && sourceActor.mapped);
    let anchor = sourceActor;
    if (useDetached) {
        const [sx, sy] = sourceActor.get_transformed_position();
        anchor = new St.Widget({
            width: 1,
            height: 1,
            opacity: 0,
            reactive: false,
            x: Math.round(sx),
            y: Math.round(sy),
        });
        Main.uiGroup.add_child(anchor);
    }
    const menu = new PopupMenu.PopupMenu(anchor, 0.0, St.Side.TOP);
    menu._sourceActor = sourceActor;
    menu._anchor = useDetached ? anchor : null;
    if (useDetached) {
        menu.connect('destroy', () => {
            try { anchor.destroy(); } catch (_) {}
        });
    }
    return menu;
}

async function _attachSubmenuGlass(menu, owner = 'submenu') {
    try {
        menu.actor.name = 'tahoe-submenu-popup';
        if (menu.actor._border) {
            menu.actor._drawBorder = () => {};
            menu.actor._border.opacity = 0;
        }

        const pGlass = _getContextMenuGlassParams();
        const targetCornerR = pGlass.cornerRadius || 20.0;

        menu.actor.add_style_class_name('tahoe-submenu-glass-popup');
        menu.actor.style = 'background: none !important; background-color: transparent !important; box-shadow: none !important; border: none !important;';

        menu.box.add_style_class_name('tahoe-submenu-glass-box');
        menu.box.style = `width: 290px !important; min-width: 290px !important; max-width: 290px !important; border-radius: ${targetCornerR}px !important; background-color: transparent !important; background: none !important; color: #ffffff !important; box-shadow: none !important; border: none !important; padding: 8px 10px !important;`;

        const srcActor = menu._sourceActor;
        const ccPanel = _panel;
        const canMorph = Boolean(
            ccPanel && !_closing && ccPanel.overlay?.mapped &&
            srcActor && srcActor.mapped && !srcActor._isDestroyed
        );
        let srcX = 0, srcY = 0, srcW = 160, srcH = 56, srcR = 24.0;
        if (canMorph) {
            const [sx, sy] = srcActor.get_transformed_position();
            const [sw, sh] = srcActor.get_transformed_size();
            srcX = Math.round(sx);
            srcY = Math.round(sy);
            srcW = Math.max(44, Math.round(sw));
            srcH = Math.max(36, Math.round(sh));
            srcR = Math.min(28.0, Math.max(16.0, srcH * 0.45));
            if (menu._boxPointer) {
                menu._boxPointer.setPosition = () => {};
                menu._boxPointer._reposition = () => {};
                menu._boxPointer._sourceActor = null;
            }
            menu.actor.set_position(srcX, srcY);
        }

        menu.actor.opacity = canMorph ? 255 : 0;
        menu.box.opacity = 255;
        const BoxPointer = await import('resource:///org/gnome/shell/ui/boxpointer.js');
        menu.open(BoxPointer.PopupAnimation.NONE);
        if (canMorph && menu._boxPointer) {
            menu._boxPointer._sourceActor = null;
        }

        // Disable PopupMenu's built-in liquid-glass manager so only our submenu glass stack renders
        const mgr = menu._liquidGlassUIManager;
        if (mgr) {
            mgr._syncGeometry = () => {
                if (mgr.bgActor) {
                    mgr.bgActor.hide();
                    mgr.bgActor.opacity = 0;
                }
            };
            if (mgr.bgActor) {
                mgr.bgActor.hide();
                mgr.bgActor.opacity = 0;
            }
        }

        const monitor = Main.layoutManager.findMonitorForActor(srcActor || menu.actor) || Main.layoutManager.primaryMonitor;
        let subStack = null;
        let subBd = null;
        let pulseMs = 16;
        try {
            let lgFps = Number(globalThis._macGlassRefreshRateHz) || 0;
            try {
                const confPath = GLib.build_filenamev([GLib.get_user_config_dir(), 'mac-styling', 'styling.json']);
                const f = Gio.File.new_for_path(confPath);
                if (f.query_exists(null)) {
                    const [ok, bytes] = f.load_contents(null);
                    if (ok) {
                        const j = JSON.parse(new TextDecoder().decode(bytes));
                        if (typeof j.liquid_fps === 'number' && j.liquid_fps >= 15)
                            lgFps = j.liquid_fps;
                    }
                }
            } catch (_) {}
            if (lgFps >= 15 && lgFps <= 360)
                pulseMs = Math.max(4, Math.round(1000 / lgFps));
            else if (globalThis._macGlassIntervalUs > 0)
                pulseMs = Math.max(4, Math.round(globalThis._macGlassIntervalUs / 1000));
        } catch (_) {}

        try {
            const catcher = new St.Widget({
                reactive: true,
                opacity: 0,
                x: monitor.x,
                y: monitor.y,
                width: monitor.width,
                height: monitor.height,
            });
            catcher.connect('button-press-event', () => {
                _closeActiveSubmenu();
                return Clutter.EVENT_STOP;
            });
            Main.uiGroup.add_child(catcher);
            Main.uiGroup.set_child_below_sibling(catcher, menu.actor);
            menu._clickCatcher = catcher;

            subBd = null; // no blurred halo around the submenu either
            if (subBd?.bgActor) {
                Main.uiGroup.add_child(subBd.bgActor);
                Main.uiGroup.set_child_below_sibling(subBd.bgActor, menu.actor);
                subBd.bgActor.opacity = canMorph ? 255 : 0;
                subBd.bgActor.show();
                subBd.uiSampler?.addExclusion?.(menu.actor);
                subBd.uiSampler?.addExclusion?.(subBd.bgActor);
                subBd.uiSampler?.addExclusion?.(catcher);
                if (mgr?.bgActor) subBd.uiSampler?.addExclusion?.(mgr.bgActor);
                if (_panel?.overlay) subBd.uiSampler?.addExclusion?.(_panel.overlay);
                if (_panel?.box) subBd.uiSampler?.addExclusion?.(_panel.box);
                if (_panel?.panelBg) subBd.uiSampler?.addExclusion?.(_panel.panelBg);
                if (_panel?.glass?.stacks) {
                    for (const s of _panel.glass.stacks) {
                        if (s.bgActor) subBd.uiSampler?.addExclusion?.(s.bgActor);
                    }
                }
                subBd.uiSampler?.rebindSelf?.();
            }
            menu._subBackdropStack = subBd;

            subStack = _makeGlassStack(monitor, targetCornerR, 'submenu', false, 0);
            if (subStack?.bgActor) {
                Main.uiGroup.add_child(subStack.bgActor);
                Main.uiGroup.set_child_below_sibling(subStack.bgActor, menu.actor);
                if (subBd?.bgActor)
                    Main.uiGroup.set_child_below_sibling(subBd.bgActor, subStack.bgActor);
                subStack.bgActor.opacity = canMorph ? 255 : 0;
                subStack.bgActor.show();
                subStack.uiSampler?.addExclusion?.(menu.actor);
                subStack.uiSampler?.addExclusion?.(subStack.bgActor);
                subStack.uiSampler?.addExclusion?.(catcher);
                if (subBd?.bgActor) {
                    subBd.uiSampler?.addExclusion?.(subStack.bgActor);
                    subBd.uiSampler?.rebindSelf?.();
                    subStack.uiSampler?.addExclusion?.(subBd.bgActor);
                }
                if (mgr?.bgActor) subStack.uiSampler?.addExclusion?.(mgr.bgActor);
                if (_panel?.overlay) subStack.uiSampler?.addExclusion?.(_panel.overlay);
                if (_panel?.box) subStack.uiSampler?.addExclusion?.(_panel.box);
                if (_panel?.panelBg) subStack.uiSampler?.addExclusion?.(_panel.panelBg);
                if (_panel?.glass?.stacks) {
                    for (const s of _panel.glass.stacks) {
                        if (s.bgActor) subStack.uiSampler?.addExclusion?.(s.bgActor);
                    }
                }
                subStack.uiSampler?.rebindSelf?.();
                subStack._pulseId = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, pulseMs, () => {
                    if (_activeSubmenu !== menu || !menu._subStack)
                        return GLib.SOURCE_REMOVE;
                    if (!menu._morphRect) {
                        const [bx, by] = menu.box.get_transformed_position();
                        const [bw, bh] = menu.box.get_transformed_size();
                        if (bw > 0 && bh > 0) {
                            if (subBd)
                                _syncSubmenuBackdrop(subBd, monitor, bx, by, bw, bh, targetCornerR);
                            _syncSubmenuStack(subStack, monitor, bx, by, bw, bh, targetCornerR);
                        }
                    }
                    return GLib.SOURCE_CONTINUE;
                });
            }
            menu._subStack = subStack;
        } catch (e) {
            console.warn(`[tahoe-cc] submenu _makeGlassStack error: ${e}`);
        }

        // Close submenu when clicking outside or pressing Escape
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            if (_activeSubmenu !== menu)
                return GLib.SOURCE_REMOVE;
            menu._outsideClickId = global.stage.connect('captured-event', (_s, ev) => {
                if (_activeSubmenu !== menu)
                    return Clutter.EVENT_PROPAGATE;
                const et = ev.type();
                if (et === Clutter.EventType.KEY_PRESS && ev.get_key_symbol() === Clutter.KEY_Escape) {
                    _closeActiveSubmenu();
                    return Clutter.EVENT_STOP;
                }
                if (et === Clutter.EventType.BUTTON_PRESS) {
                    const target = global.stage.get_event_actor(ev);
                    if (target && (menu.actor.contains(target) || menu.actor === target))
                        return Clutter.EVENT_PROPAGATE;
                    _closeActiveSubmenu();
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            });
            return GLib.SOURCE_REMOVE;
        });

        if (!canMorph) {
            const [bx, by] = menu.box.get_transformed_position();
            const [bw, bh] = menu.box.get_transformed_size();
            if (subBd) {
                _syncSubmenuBackdrop(subBd, monitor, bx, by, bw || 290, bh || 220, targetCornerR);
                subBd.bgActor.ease({
                    opacity: 255,
                    duration: 200,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            }
            if (subStack) {
                _syncSubmenuStack(subStack, monitor, bx, by, bw || 290, bh || 220, targetCornerR);
                subStack.bgActor.ease({
                    opacity: 255,
                    duration: 200,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            }
            menu.actor.set_pivot_point(0.5, 0.5);
            menu.actor.scale_x = 0.96;
            menu.actor.scale_y = 0.96;
            menu.actor.ease({
                opacity: 255,
                scale_x: 1.0,
                scale_y: 1.0,
                duration: 200,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
            return;
        }

        // Target top-right position under the menubar
        const panelH = Main.layoutManager.panelBox?.height ?? 32;
        const dstW = Math.max(290, Math.round(menu.box.width || menu.actor.width || 290));
        const dstH = Math.max(120, Math.round(menu.box.height || menu.actor.height || 260));
        const dstX = monitor.x + monitor.width - dstW - 12;
        const dstY = monitor.y + panelH + 10;

        const [actorX, actorY] = menu.actor.get_transformed_position();
        const [boxX, boxY] = menu.box.get_transformed_position();
        const padX = Math.round(boxX - actorX);
        const padY = Math.round(boxY - actorY);

        // Fade out Control Center synchronously without touching srcActor size or children
        _closing = true;
        if (ccPanel.glass?.stacks) {
            for (const s of ccPanel.glass.stacks) {
                try {
                    s.bgActor.remove_all_transitions();
                    s.bgActor.ease({
                        opacity: 0,
                        duration: 180,
                        mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    });
                } catch (_) {}
            }
            ccPanel.glass.ensureTick?.();
        }
        try {
            ccPanel.box.remove_all_transitions();
            ccPanel.panelBg.remove_all_transitions();
            ccPanel.panelBg.ease({
                opacity: 0,
                duration: 180,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
            ccPanel.box.ease({
                opacity: 0,
                duration: 180,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: () => {
                    if (_panel === ccPanel)
                        _hidePanel(ccPanel);
                },
            });
        } catch (_) {}

        // Bind clicking on submenu title label to return to Control Center with reverse morph
        try {
            const bindTitle = (actor) => {
                if (!actor) return false;
                if (actor.has_style_class_name?.('mac-menu-header-title')) {
                    actor.reactive = true;
                    actor.connect('button-press-event', () => Clutter.EVENT_STOP);
                    actor.connect('button-release-event', () => {
                        if (_activeSubmenu === menu)
                            _closeActiveSubmenu({ returnToControlCenter: true });
                        return Clutter.EVENT_STOP;
                    });
                    return true;
                }
                for (const ch of actor.get_children?.() || []) {
                    if (bindTitle(ch)) return true;
                }
                return false;
            };
            if (!bindTitle(menu.box)) {
                const firstRow = menu.box.get_children?.()?.[0];
                if (firstRow && !firstRow.reactive) {
                    const lbl = firstRow.get_children?.()?.find(c => c instanceof St.Label);
                    if (lbl) {
                        lbl.reactive = true;
                        lbl.connect('button-press-event', () => Clutter.EVENT_STOP);
                        lbl.connect('button-release-event', () => {
                            if (_activeSubmenu === menu)
                                _closeActiveSubmenu({ returnToControlCenter: true });
                            return Clutter.EVENT_STOP;
                        });
                    }
                }
            }
        } catch (_) {}

        // Morph the submenu glass card from module rect to top-right under menubar
        menu._morphOrigin = { srcX, srcY, srcW, srcH, srcR, dstX, dstY, dstW, dstH, targetCornerR, padX, padY, monitor };
        menu._morphRect = { x: srcX, y: srcY, w: srcW, h: srcH, r: srcR, opacity: 255 };
        menu.actor.set_position(srcX - padX, srcY - padY);
        menu.actor.set_clip(padX, padY, srcW, srcH);
        menu.actor.opacity = 255;
        menu.box.opacity = 255;
        if (subBd) {
            _syncSubmenuBackdrop(subBd, monitor, srcX, srcY, srcW, srcH, srcR);
        }
        if (subStack) {
            _syncSubmenuStack(subStack, monitor, srcX, srcY, srcW, srcH, srcR);
        }
        for (const ch of menu.box.get_children()) {
            try {
                ch.remove_all_transitions();
                ch.opacity = 0;
                ch.ease({
                    opacity: 255,
                    duration: 200,
                    delay: 40,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            } catch (_) {}
        }

        let morphLaterId = 0;
        let morphDone = false;
        const startUs = GLib.get_monotonic_time();
        const MORPH_US = 260000;

        const finishMorph = () => {
            if (morphDone) return;
            morphDone = true;
            if (morphLaterId) {
                try { global.compositor.get_laters().remove(morphLaterId); } catch (_) {}
                morphLaterId = 0;
            }
            menu._morphRect = null;
            try {
                menu.actor.remove_clip();
                menu.actor.set_position(dstX - padX, dstY - padY);
                menu.actor.opacity = 255;
                menu.box.opacity = 255;
                if (subBd) {
                    _syncSubmenuBackdrop(subBd, monitor, dstX, dstY, dstW, dstH, targetCornerR);
                }
                if (subStack) {
                    _syncSubmenuStack(subStack, monitor, dstX, dstY, dstW, dstH, targetCornerR);
                }
            } catch (_) {}
        };

        menu._cancelMorph = () => {
            finishMorph();
        };

        const morphStep = () => {
            morphLaterId = 0;
            if (morphDone || _activeSubmenu !== menu) {
                finishMorph();
                return GLib.SOURCE_REMOVE;
            }
            const t = Math.min(1.0, Math.max(0.0, (GLib.get_monotonic_time() - startUs) / MORPH_US));
            const e = 1.0 - Math.pow(1.0 - t, 3);
            const curX = Math.round(srcX + (dstX - srcX) * e);
            const curY = Math.round(srcY + (dstY - srcY) * e);
            const curW = Math.round(srcW + (dstW - srcW) * e);
            const curH = Math.round(srcH + (dstH - srcH) * e);
            const curR = srcR + (targetCornerR - srcR) * e;

            menu._morphRect = { x: curX, y: curY, w: curW, h: curH, r: curR, opacity: 255 };
            try {
                menu.actor.set_position(curX - padX, curY - padY);
                menu.actor.set_clip(padX, padY, curW, curH);
                if (subBd) {
                    _syncSubmenuBackdrop(subBd, monitor, curX, curY, curW, curH, curR);
                }
                if (subStack) {
                    _syncSubmenuStack(subStack, monitor, curX, curY, curW, curH, curR);
                }
            } catch (_) {}

            if (t >= 1.0) {
                finishMorph();
                return GLib.SOURCE_REMOVE;
            }
            try {
                morphLaterId = global.compositor.get_laters().add(
                    Meta.LaterType.BEFORE_REDRAW, morphStep);
            } catch (_) {
                finishMorph();
            }
            return GLib.SOURCE_REMOVE;
        };

        try {
            morphLaterId = global.compositor.get_laters().add(
                Meta.LaterType.BEFORE_REDRAW, morphStep);
        } catch (_) {
            finishMorph();
        }
    } catch (e) {
        console.warn(`[tahoe-cc] _attachSubmenuGlass error: ${e}`);
    }
}

export function getActiveSubmenuInfo() {
    if (!_activeSubmenu) return null;
    const mgr = _activeSubmenu._liquidGlassUIManager;
    return {
        hasMenu: true,
        menuActorVis: _activeSubmenu.actor?.visible,
        menuActorOp: _activeSubmenu.actor?.opacity,
        hasUIManager: !!mgr,
        hasBgActor: !!mgr?.bgActor,
        bgActorVis: mgr?.bgActor?.visible,
        bgActorOp: mgr?.bgActor?.opacity,
    };
}

export async function testOpenWifiSubmenu() {
    if (_panel && _panel.wifi && _panel.wifi.btn) {
        await _openWifiSubmenu(_panel.wifi.btn, _panel.state);
        return true;
    }
    return false;
}

export async function testOpenBluetoothSubmenu() {
    if (_panel && _panel.bt && _panel.bt.btn) {
        await _openBluetoothSubmenu(_panel.bt.btn, _panel.state);
        return true;
    }
    return false;
}

export async function testOpenSoundSubmenu() {
    if (_panel && _panel.snd && _panel.snd.box) {
        await _openSoundSubmenu(_panel.snd.box, _panel.state);
        return true;
    }
    return false;
}

export async function testOpenDisplaySubmenu() {
    if (_panel && _panel.disp && _panel.disp.box) {
        await _openDisplaySubmenu(_panel.disp.box, _panel.state);
        return true;
    }
    return false;
}

export async function testOpenPowerModeSubmenu() {
    if (_panel && _panel.mode && _panel.mode.btn) {
        await _openPowerModeSubmenu(_panel.mode.btn, _panel.state);
        return true;
    }
    return false;
}

// For buttons outside of the Control Center, e.g. the one on the lock screen
export function openNetworkMenu(sourceActor, nmClient) {
    return _openWifiSubmenu(sourceActor, { nm: nmClient ?? null });
}
globalThis._macOpenNetworkMenu = openNetworkMenu;

async function _openWifiSubmenu(sourceActor, state) {
    if (_activeSubmenu) {
        const wasOpen = _activeSubmenu._sourceActor === sourceActor;
        _closeActiveSubmenu();
        if (wasOpen) return;
    }

    try {
        const PopupMenu = await import('resource:///org/gnome/shell/ui/popupMenu.js');
        const BoxPointer = await import('resource:///org/gnome/shell/ui/boxpointer.js');
        const sharedMod = await _getSharedMenusMod();

        const menu = _createSubmenuPopup(PopupMenu, sourceActor);
        menu.actor.name = 'tahoe-submenu-popup';
        Main.uiGroup.add_child(menu.actor);

        if (menu.actor._border) {
            menu.actor._drawBorder = () => {};
            menu.actor._border.opacity = 0;
        }

        const pGlass = _getContextMenuGlassParams();
        const targetCornerR = pGlass.cornerRadius || 20.0;

        menu.actor.add_style_class_name('tahoe-submenu-glass-popup');
        menu.actor.style = 'background: none !important; background-color: transparent !important; box-shadow: none !important; border: none !important;';

        menu.box.add_style_class_name('tahoe-submenu-glass-box');
        menu.box.style = `width: 290px !important; min-width: 290px !important; max-width: 290px !important; border-radius: ${targetCornerR}px !important; background-color: transparent !important; background: none !important; color: #ffffff !important; box-shadow: none !important; border: none !important; padding: 8px 10px !important;`;

        let nmClient = state.nm;
        if (!nmClient) {
            nmClient = NM.Client.new(null);
            state.nm = nmClient;
        }
        const devices = nmClient.get_devices() || [];
        const wifiDevice = devices.find(d => d.get_device_type() === NM.DeviceType.WIFI) || null;

        sharedMod.populateUniversalWifiContent(menu, {
            nmClient,
            wifiDevice,
            isEnabled: Boolean(nmClient?.wireless_enabled),
            onToggle: (newState) => {
                try {
                    const qs = Main.panel.statusArea.quickSettings;
                    const wifiToggle = qs?._network?.quickSettingsItems?.find(it => it.constructor?.name === 'NMWirelessToggle');
                    if (wifiToggle && typeof wifiToggle.activate === 'function' && wifiToggle.checked !== newState) {
                        wifiToggle.activate();
                    } else if (nmClient) {
                        nmClient.wireless_enabled = newState;
                    }
                } catch (_) {}
                if (_panel?.wifi) _refreshWifi(_panel.wifi);
            },
            isControlCenter: false,
            onClose: () => _closeActiveSubmenu(),
            // no way into the settings past the lock screen
            onOpenSettings: Main.sessionMode.isLocked || Main.sessionMode.isGreeter ? null : (p) => {
                try { GLib.spawn_command_line_async('gnome-control-center ' + p); } catch (_) {}
                _closeActiveSubmenu();
                _closePanel();
            },
        });

        _activeSubmenu = menu;
        await _attachSubmenuGlass(menu, 'wifi');
    } catch (e) {
        console.error(`[tahoe-cc] _openWifiSubmenu error: ${e}`);
    }
}

async function _openBluetoothSubmenu(sourceActor, state) {
    if (_activeSubmenu) {
        const wasOpen = _activeSubmenu._sourceActor === sourceActor;
        _closeActiveSubmenu();
        if (wasOpen) return;
    }

    try {
        const PopupMenu = await import('resource:///org/gnome/shell/ui/popupMenu.js');
        const BoxPointer = await import('resource:///org/gnome/shell/ui/boxpointer.js');
        const sharedMod = await _getSharedMenusMod();

        const menu = _createSubmenuPopup(PopupMenu, sourceActor);
        menu.actor.name = 'tahoe-submenu-popup';
        Main.uiGroup.add_child(menu.actor);

        if (menu.actor._border) {
            menu.actor._drawBorder = () => {};
            menu.actor._border.opacity = 0;
        }

        const pGlass = _getContextMenuGlassParams();
        const targetCornerR = pGlass.cornerRadius || 20.0;

        menu.actor.add_style_class_name('tahoe-submenu-glass-popup');
        menu.actor.style = 'background: none !important; background-color: transparent !important; box-shadow: none !important; border: none !important;';

        menu.box.add_style_class_name('tahoe-submenu-glass-box');
        menu.box.style = `width: 290px !important; min-width: 290px !important; max-width: 290px !important; border-radius: ${targetCornerR}px !important; background-color: transparent !important; background: none !important; color: #ffffff !important; box-shadow: none !important; border: none !important; padding: 8px 10px !important;`;

        const qsBt = Main.panel.statusArea.quickSettings?._bluetooth;
        const btClient = qsBt?._client || state.bt;
        state.bt = btClient;
        const isPowered = Boolean(btClient?.active ?? btClient?.default_adapter_powered);

        sharedMod.populateUniversalBluetoothContent(menu, {
            btClient,
            isPowered,
            onToggle: (newState) => {
                try {
                    if (btClient && typeof btClient.toggleActive === 'function') {
                        if (btClient.active !== newState) btClient.toggleActive();
                    } else if (btClient) {
                        btClient.default_adapter_powered = newState;
                    }
                } catch (_) {}
                if (_panel?.bt) _refreshBt(_panel.bt);
            },
            isControlCenter: false,
            onClose: () => _closeActiveSubmenu(),
            onOpenSettings: (p) => {
                try { GLib.spawn_command_line_async('gnome-control-center ' + p); } catch (_) {}
                _closeActiveSubmenu();
                _closePanel();
            },
        });

        _activeSubmenu = menu;
        await _attachSubmenuGlass(menu, 'bluetooth');
    } catch (e) {
        console.error(`[tahoe-cc] _openBluetoothSubmenu error: ${e}`);
    }
}

async function _openSoundSubmenu(sourceActor, state) {
    if (_activeSubmenu) {
        const wasOpen = _activeSubmenu._sourceActor === sourceActor;
        _closeActiveSubmenu();
        if (wasOpen) return;
    }

    try {
        const PopupMenu = await import('resource:///org/gnome/shell/ui/popupMenu.js');
        const BoxPointer = await import('resource:///org/gnome/shell/ui/boxpointer.js');
        const sharedMod = await _getSharedMenusMod();

        const menu = _createSubmenuPopup(PopupMenu, sourceActor);
        menu.actor.name = 'tahoe-submenu-popup';
        Main.uiGroup.add_child(menu.actor);

        if (menu.actor._border) {
            menu.actor._drawBorder = () => {};
            menu.actor._border.opacity = 0;
        }

        const pGlass = _getContextMenuGlassParams();
        const targetCornerR = pGlass.cornerRadius || 20.0;

        menu.actor.add_style_class_name('tahoe-submenu-glass-popup');
        menu.actor.style = 'background: none !important; background-color: transparent !important; box-shadow: none !important; border: none !important;';

        menu.box.add_style_class_name('tahoe-submenu-glass-box');
        menu.box.style = `width: 290px !important; min-width: 290px !important; max-width: 290px !important; border-radius: ${targetCornerR}px !important; background-color: transparent !important; background: none !important; color: #ffffff !important; box-shadow: none !important; border: none !important; padding: 8px 10px !important;`;

        const control = state.control;
        const currentSink = control?.get_default_sink();


        menu.addMenuItem(sharedMod.createMacSectionHeader(t('output_device', 'Вихідний пристрій')));

        const sinks = control?.get_sinks() || [];
        for (const s of sinks) {
            const isDefault = currentSink && s.get_id() === currentSink.get_id();
            const item = new PopupMenu.PopupBaseMenuItem({
                reactive: true,
                can_focus: false,
                style_class: isDefault ? 'mac-menu-item-row mac-menu-item-active' : 'mac-menu-item-row',
            });
            sharedMod.setupMacMenuItem(item);

            const sName = (s.get_name() || '').toLowerCase();
            const iconName = (sName.includes('headphone') || sName.includes('headset') || sName.includes('buds') || sName.includes('airpods'))
                ? 'audio-headphones-symbolic'
                : 'audio-speakers-symbolic';
            item.add_child(sharedMod.createCircleBadge(iconName, isDefault, 14));

            const desc = new St.Label({
                text: s.get_description() || t('audio_output', 'Аудіовихід'),
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
                style: isDefault ? 'font-size: 13px; font-weight: 500; color: #ffffff;' : 'font-size: 13px; font-weight: 400; color: rgba(255, 255, 255, 0.72);',
            });
            desc.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            item.add_child(desc);

            const selectSink = () => {
                try {
                    control.set_default_sink(s);
                } catch (_) {}
                _closeActiveSubmenu();
            };
            item.connect('activate', selectSink);
            item.connect('button-press-event', () => {
                selectSink();
                return Clutter.EVENT_STOP;
            });

            menu.addMenuItem(item);
        }

        menu.addMenuItem(sharedMod.createMacSeparator());

        menu.addMenuItem(sharedMod.createMacFooterButton(t('sound_settings', 'Sound Settings…'), () => {
            try { GLib.spawn_command_line_async('gnome-control-center sound'); } catch (_) {}
            _closeActiveSubmenu();
            _closePanel();
        }, false));

        _activeSubmenu = menu;
        await _attachSubmenuGlass(menu, 'sound');
    } catch (e) {
        console.error(`[tahoe-cc] _openSoundSubmenu error: ${e}`);
    }
}

export async function _openDisplaySubmenu(sourceActor, state) {
    if (_activeSubmenu) {
        const wasOpen = _activeSubmenu._sourceActor === sourceActor;
        _closeActiveSubmenu();
        if (wasOpen) return;
    }

    try {
        const PopupMenu = await import('resource:///org/gnome/shell/ui/popupMenu.js');
        const BoxPointer = await import('resource:///org/gnome/shell/ui/boxpointer.js');
        const sharedMod = await _getSharedMenusMod();

        const menu = _createSubmenuPopup(PopupMenu, sourceActor);
        menu.actor.name = 'tahoe-submenu-popup';
        Main.uiGroup.add_child(menu.actor);

        if (menu.actor._border) {
            menu.actor._drawBorder = () => {};
            menu.actor._border.opacity = 0;
        }

        const pGlass = _getContextMenuGlassParams();
        const targetCornerR = pGlass.cornerRadius || 20.0;

        menu.actor.add_style_class_name('tahoe-submenu-glass-popup');
        menu.actor.style = 'background: none !important; background-color: transparent !important; box-shadow: none !important; border: none !important;';

        menu.box.add_style_class_name('tahoe-submenu-glass-box');
        menu.box.style = `width: 290px !important; min-width: 290px !important; max-width: 290px !important; border-radius: ${targetCornerR}px !important; background-color: transparent !important; background: none !important; color: #ffffff !important; box-shadow: none !important; border: none !important; padding: 8px 10px !important;`;


        const secHeader = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        const headerLbl = new St.Label({
            text: t('display_header', 'Дисплей'),
            style: 'font-family: "Default Display", "Default", default, system-ui, sans-serif, sans-serif !important; font-size: 11px !important; font-weight: 700 !important; color: rgba(255, 255, 255, 0.6) !important; letter-spacing: -0.1px !important; margin: 4px 8px !important;',
        });
        try { headerLbl.clutter_text.ellipsize = Pango.EllipsizeMode.NONE; } catch (_) {}
        secHeader.add_child(headerLbl);
        menu.addMenuItem(secHeader);


        const sliderItem = new PopupMenu.PopupBaseMenuItem({reactive: true, can_focus: false, activate: false});
        sliderItem.style = 'padding: 8px 10px !important; margin: 2px 0 !important;';
        const sliderRow = new St.BoxLayout({ x_expand: true, y_align: Clutter.ActorAlign.CENTER });
        const iconL = new St.Icon({
            icon_name: 'display-brightness-symbolic',
            icon_size: 15,
            style: 'color: rgba(255, 255, 255, 0.7); margin-right: 8px;',
        });
        const curVal = state.brightScale ? (state.brightScale.value ?? 0.5) : 0.5;
        const subSlider = new TahoeSlider(curVal);
        subSlider.x_expand = true;
        subSlider.y_align = Clutter.ActorAlign.CENTER;
        const hasSubBrightness = !!(state.brightScale || state.screen);
        if (hasSubBrightness) {
            subSlider.connect('notify::value', () => {
                if (state.brightScale) {
                    try { state.brightScale.value = subSlider.value; } catch (_) {}
                } else if (state.screen) {
                    try {
                        state.screen.call(
                            'org.freedesktop.DBus.Properties.Set',
                            new GLib.Variant('(ssv)', [
                                'org.gnome.SettingsDaemon.Power.Screen',
                                'Brightness',
                                GLib.Variant.new_int32(Math.round(subSlider.value * 100)),
                            ]),
                            Gio.DBusCallFlags.NONE,
                            -1,
                            null,
                            null);
                    } catch (_) {}
                }
            });
        } else {
            sliderRow.opacity = 150;
            subSlider.reactive = false;
            subSlider.can_focus = false;
            sliderItem.connect('button-press-event', () => {
                _notifyBrightnessUnavailable();
                return Clutter.EVENT_STOP;
            });
        }
        sliderRow.add_child(iconL);
        sliderRow.add_child(subSlider);
        sliderItem.add_child(sliderRow);
        menu.addMenuItem(sliderItem);

        menu.addMenuItem(sharedMod.createMacSeparator());


        const iface = _ifaceSettings();
        const isDark = iface ? (iface.get_string('color-scheme') === 'prefer-dark') : true;
        const darkItem = new PopupMenu.PopupBaseMenuItem({
            reactive: true,
            can_focus: false,
            style_class: isDark ? 'mac-menu-item-row mac-menu-item-active' : 'mac-menu-item-row',
        });
        sharedMod.setupMacMenuItem(darkItem);

        const darkCheck = new St.Icon({
            icon_name: 'emblem-ok-symbolic',
            icon_size: 14,
            style: 'color: #ffffff !important; margin-right: 8px;',
            opacity: isDark ? 255 : 0,
            y_align: Clutter.ActorAlign.CENTER,
        });
        darkItem.add_child(darkCheck);

        const darkIcon = new St.Icon({
            icon_name: 'weather-clear-night-symbolic',
            icon_size: 16,
            style: 'margin-right: 8px; color: #ffffff !important;',
            y_align: Clutter.ActorAlign.CENTER,
        });
        darkItem.add_child(darkIcon);
        const darkLbl = new St.Label({
            text: t('dark_mode', 'Темне оформлення'),
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'color: #ffffff !important;',
        });
        darkItem.add_child(darkLbl);
        darkItem.connect('activate', () => {
            if (iface) {
                iface.set_string('color-scheme', isDark ? 'prefer-light' : 'prefer-dark');
            }
            _closeActiveSubmenu();
        });
        menu.addMenuItem(darkItem);


        let colorSettings = null;
        try {
            colorSettings = new Gio.Settings({ schema_id: 'org.gnome.settings-daemon.plugins.color' });
        } catch (_) {}
        const isNightLight = colorSettings ? colorSettings.get_boolean('night-light-enabled') : false;
        const nightItem = new PopupMenu.PopupBaseMenuItem({
            reactive: true,
            can_focus: false,
            style_class: isNightLight ? 'mac-menu-item-row mac-menu-item-active' : 'mac-menu-item-row',
        });
        sharedMod.setupMacMenuItem(nightItem);

        const nightCheck = new St.Icon({
            icon_name: 'emblem-ok-symbolic',
            icon_size: 14,
            style: 'color: #ffffff !important; margin-right: 8px;',
            opacity: isNightLight ? 255 : 0,
            y_align: Clutter.ActorAlign.CENTER,
        });
        nightItem.add_child(nightCheck);

        const nightIcon = new St.Icon({
            icon_name: 'night-light-symbolic',
            icon_size: 16,
            style: 'margin-right: 8px; color: #ffffff !important;',
            y_align: Clutter.ActorAlign.CENTER,
        });
        nightItem.add_child(nightIcon);
        const nightLbl = new St.Label({
            text: t('night_shift', 'Нічне світло (Night Shift)'),
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'color: #ffffff !important;',
        });
        nightItem.add_child(nightLbl);
        nightItem.connect('activate', () => {
            if (colorSettings) {
                colorSettings.set_boolean('night-light-enabled', !isNightLight);
            }
            _closeActiveSubmenu();
        });
        menu.addMenuItem(nightItem);

        menu.addMenuItem(sharedMod.createMacSeparator());


        const settItem = new PopupMenu.PopupBaseMenuItem({reactive: true, can_focus: false, style_class: 'mac-menu-item-row'});
        sharedMod.setupMacMenuItem(settItem);
        const settLbl = new St.Label({
            text: t('display_settings', 'Параметри дисплеїв…'),
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'color: #ffffff !important;',
        });
        settItem.add_child(settLbl);
        settItem.connect('activate', () => {
            try { GLib.spawn_command_line_async('gnome-control-center display'); } catch (_) {}
            _closeActiveSubmenu();
            _closePanel();
        });
        menu.addMenuItem(settItem);

        _activeSubmenu = menu;
        await _attachSubmenuGlass(menu, 'display');
    } catch (e) {
        console.error(`[tahoe-cc] _openDisplaySubmenu error: ${e}`);
    }
}

function _applyDisplayLayout(serial, logicalSpecs) {
    const lmArr = logicalSpecs.map(lm => [
        lm.x | 0,
        lm.y | 0,
        Number(lm.scale || 1.0),
        lm.transform >>> 0,
        Boolean(lm.primary),
        lm.monitors.map(m => [String(m.connector), String(m.modeId), {}]),
    ]);
    const sig = '(uua(iiduba(ssa{sv}))a{sv})';
    try {
        Gio.DBus.session.call_sync(
            'org.gnome.Mutter.DisplayConfig',
            '/org/gnome/Mutter/DisplayConfig',
            'org.gnome.Mutter.DisplayConfig',
            'ApplyMonitorsConfig',
            new GLib.Variant(sig, [serial >>> 0, 2, lmArr, {}]),
            null,
            Gio.DBusCallFlags.NONE,
            -1,
            null
        );
    } catch (_e) {
        Gio.DBus.session.call_sync(
            'org.gnome.Mutter.DisplayConfig',
            '/org/gnome/Mutter/DisplayConfig',
            'org.gnome.Mutter.DisplayConfig',
            'ApplyMonitorsConfig',
            new GLib.Variant(sig, [serial >>> 0, 1, lmArr, {}]),
            null,
            Gio.DBusCallFlags.NONE,
            -1,
            null
        );
    }
}

function _pickMonitorMode(modes, preferCurrent = true) {
    if (!modes || !modes.length)
        return null;
    if (preferCurrent) {
        const cur = modes.find(m => m[6]?.['is-current']);
        if (cur) return cur;
    }
    const pref = modes.find(m => m[6]?.['is-preferred']);
    return pref || modes[0];
}

function _findCommonMirrorModes(monitors) {
    if (!monitors.length) return null;
    const resMapList = monitors.map(mon => {
        const map = new Map();
        for (const m of mon.modes) {
            const key = `${m[1]}x${m[2]}`;
            const prev = map.get(key);
            if (!prev || m[6]?.['is-preferred'] || m[3] > prev[3])
                map.set(key, m);
        }
        return map;
    });
    const commonKeys = [...resMapList[0].keys()].filter(k => resMapList.every(mp => mp.has(k)));
    if (!commonKeys.length)
        return null;
    commonKeys.sort((a, b) => {
        const [aw, ah] = a.split('x').map(Number);
        const [bw, bh] = b.split('x').map(Number);
        return (bw * bh) - (aw * ah);
    });
    const bestKey = commonKeys[0];
    return monitors.map((mon, idx) => ({
        connector: mon.connector,
        mode: resMapList[idx].get(bestKey),
    }));
}

export async function _openScreenMirrorSubmenu(sourceActor, state) {
    if (_activeSubmenu) {
        const wasOpen = _activeSubmenu._sourceActor === sourceActor;
        _closeActiveSubmenu();
        if (wasOpen) return;
    }

    try {
        const PopupMenu = await import('resource:///org/gnome/shell/ui/popupMenu.js');
        const sharedMod = await _getSharedMenusMod();

        const menu = _createSubmenuPopup(PopupMenu, sourceActor);
        menu.actor.name = 'tahoe-submenu-popup';
        Main.uiGroup.add_child(menu.actor);

        if (menu.actor._border) {
            menu.actor._drawBorder = () => {};
            menu.actor._border.opacity = 0;
        }

        menu.actor.add_style_class_name('tahoe-submenu-glass-popup');
        menu.actor.style = 'background: none !important; background-color: transparent !important; box-shadow: none !important; border: none !important;';

        menu.box.add_style_class_name('tahoe-submenu-glass-box');
        menu.box.style = 'width: 300px !important; min-width: 300px !important; max-width: 300px !important; border-radius: 28px !important; background-color: transparent !important; background: none !important; color: #ffffff !important; box-shadow: none !important; border: none !important; padding: 10px !important;';

        const secHeader = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        const headerLbl = new St.Label({
            text: t('screen_mirror_header', 'Показ екрана'),
            style: 'font-family: "Default Display", "Default", default, system-ui, sans-serif !important; font-size: 11px !important; font-weight: 700 !important; color: rgba(255, 255, 255, 0.6) !important; letter-spacing: -0.1px !important; margin: 4px 8px !important;',
        });
        try { headerLbl.clutter_text.ellipsize = Pango.EllipsizeMode.NONE; } catch (_) {}
        secHeader.add_child(headerLbl);
        menu.addMenuItem(secHeader);

        let serial = 0;
        let monitors = [];
        let logicalMonitors = [];
        try {
            const res = Gio.DBus.session.call_sync(
                'org.gnome.Mutter.DisplayConfig',
                '/org/gnome/Mutter/DisplayConfig',
                'org.gnome.Mutter.DisplayConfig',
                'GetCurrentState',
                null,
                new GLib.VariantType('(ua((ssss)a(siiddada{sv})a{sv})a(iiduba(ssss)a{sv})a{sv})'),
                Gio.DBusCallFlags.NONE,
                -1,
                null
            );
            const unpacked = res.recursiveUnpack();
            serial = unpacked[0] >>> 0;
            const rawMonitors = unpacked[1] || [];
            logicalMonitors = unpacked[2] || [];
            monitors = rawMonitors.map(([spec, modes, props]) => {
                const connector = spec[0];
                const displayName = props?.['display-name'] || connector;
                const isBuiltin = Boolean(props?.['is-builtin']) || /^eDP|^LVDS/i.test(connector);
                const mode = _pickMonitorMode(modes, true);
                return { connector, displayName, isBuiltin, modes, mode };
            });
        } catch (e) {
            console.error(`[tahoe-cc] GetCurrentState failed: ${e}`);
        }

        const addModeRow = (iconName, labelText, active, onActivate, enabled = true) => {
            const row = new PopupMenu.PopupBaseMenuItem({
                reactive: enabled,
                can_focus: false,
                style_class: active ? 'mac-menu-item-row mac-menu-item-active' : 'mac-menu-item-row',
            });
            sharedMod.setupMacMenuItem(row);
            if (!enabled)
                row.opacity = 140;

            const check = new St.Icon({
                icon_name: 'emblem-ok-symbolic',
                icon_size: 14,
                style: 'color: #ffffff !important; margin-right: 8px;',
                opacity: active ? 255 : 0,
                y_align: Clutter.ActorAlign.CENTER,
            });
            row.add_child(check);

            const ico = new St.Icon({
                icon_name: iconName,
                icon_size: 16,
                style: 'margin-right: 8px; color: #ffffff !important;',
                y_align: Clutter.ActorAlign.CENTER,
            });
            row.add_child(ico);

            const lbl = new St.Label({
                text: labelText,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
                style: 'color: #ffffff !important;',
            });
            row.add_child(lbl);

            if (enabled && onActivate) {
                row.connect('activate', () => {
                    try { onActivate(); } catch (err) { console.error(`[tahoe-cc] Display mode apply failed: ${err}`); }
                    _closeActiveSubmenu();
                });
            }
            menu.addMenuItem(row);
        };

        if (monitors.length >= 2) {
            const activeConnectors = new Set();
            for (const lm of logicalMonitors) {
                for (const mSpec of (lm[5] || []))
                    activeConnectors.add(mSpec[0]);
            }
            const isMirror = logicalMonitors.length === 1 && (logicalMonitors[0][5]?.length ?? 0) >= 2;
            const isExtend = logicalMonitors.length >= 2;
            const singleConnector = logicalMonitors.length === 1 && (logicalMonitors[0][5]?.length ?? 0) === 1
                ? logicalMonitors[0][5][0][0]
                : null;
            const singleMon = singleConnector ? monitors.find(m => m.connector === singleConnector) : null;
            const isBuiltinOnly = Boolean(singleMon && singleMon.isBuiltin);
            const isExternalOnly = Boolean(singleMon && !singleMon.isBuiltin);

            const builtinMon = monitors.find(m => m.isBuiltin) || monitors[0];
            const externalMons = monitors.filter(m => m.connector !== builtinMon.connector);

            const commonMirror = _findCommonMirrorModes(monitors);
            addModeRow(
                'view-dual-symbolic',
                t('mirror_displays', 'Дублювання екранів'),
                isMirror,
                () => {
                    if (!commonMirror) return;
                    const primaryScale = commonMirror[0].mode?.[4] || 1.0;
                    _applyDisplayLayout(serial, [{
                        x: 0,
                        y: 0,
                        scale: primaryScale,
                        transform: 0,
                        primary: true,
                        monitors: commonMirror.map(cm => ({ connector: cm.connector, modeId: cm.mode[0] })),
                    }]);
                },
                Boolean(commonMirror)
            );

            addModeRow(
                'video-display-symbolic',
                t('extend_displays', 'Розширення екранів'),
                isExtend,
                () => {
                    let xOffset = 0;
                    const ordered = [builtinMon, ...externalMons];
                    const specs = ordered.filter(m => m.mode).map((m, idx) => {
                        const scale = m.mode[4] || 1.0;
                        const logicalW = Math.round(m.mode[1] / scale);
                        const spec = {
                            x: xOffset,
                            y: 0,
                            scale,
                            transform: 0,
                            primary: idx === 0,
                            monitors: [{ connector: m.connector, modeId: m.mode[0] }],
                        };
                        xOffset += logicalW;
                        return spec;
                    });
                    if (specs.length >= 2)
                        _applyDisplayLayout(serial, specs);
                }
            );

            if (builtinMon && builtinMon.mode) {
                addModeRow(
                    'computer-symbolic',
                    t('builtin_only', 'Лише вбудований екран'),
                    isBuiltinOnly,
                    () => {
                        _applyDisplayLayout(serial, [{
                            x: 0,
                            y: 0,
                            scale: builtinMon.mode[4] || 1.0,
                            transform: 0,
                            primary: true,
                            monitors: [{ connector: builtinMon.connector, modeId: builtinMon.mode[0] }],
                        }]);
                    }
                );
            }

            if (externalMons.length && externalMons[0].mode) {
                const ext = externalMons[0];
                addModeRow(
                    'video-joined-displays-symbolic',
                    t('external_only', 'Лише зовнішній екран'),
                    isExternalOnly,
                    () => {
                        _applyDisplayLayout(serial, [{
                            x: 0,
                            y: 0,
                            scale: ext.mode[4] || 1.0,
                            transform: 0,
                            primary: true,
                            monitors: [{ connector: ext.connector, modeId: ext.mode[0] }],
                        }]);
                    }
                );
            }
        } else {
            const mon = monitors[0];
            if (mon) {
                addModeRow('computer-symbolic', mon.displayName, true, () => {}, true);
            }
            const infoItem = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
            const infoLbl = new St.Label({
                text: t('no_external_display', 'Зовнішній дисплей не підключено'),
                style: 'font-size: 12px !important; color: rgba(255, 255, 255, 0.58) !important; margin: 2px 8px !important;',
            });
            infoItem.add_child(infoLbl);
            menu.addMenuItem(infoItem);
        }

        menu.addMenuItem(sharedMod.createMacSeparator());

        const settItem = new PopupMenu.PopupBaseMenuItem({reactive: true, can_focus: false, style_class: 'mac-menu-item-row'});
        sharedMod.setupMacMenuItem(settItem);
        const settLbl = new St.Label({
            text: t('display_settings', 'Параметри дисплеїв…'),
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'color: #ffffff !important;',
        });
        settItem.add_child(settLbl);
        settItem.connect('activate', () => {
            try { GLib.spawn_command_line_async('gnome-control-center display'); } catch (_) {}
            _closeActiveSubmenu();
            _closePanel();
        });
        menu.addMenuItem(settItem);

        _activeSubmenu = menu;
        await _attachSubmenuGlass(menu, 'screenmirror');
    } catch (e) {
        console.error(`[tahoe-cc] _openScreenMirrorSubmenu error: ${e}`);
    }
}

function _ifaceSettings() {
    try {
        return new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    } catch (_) {
        return null;
    }
}

function _lgSettings() {
    try {
        return new Gio.Settings({schema_id: LG_SCHEMA});
    } catch (_) {


    }
    try {
        const dir = resolveExtPath('liquid-glass@thinkingcoding1231.gmail.com', 'schemas');
        const source = Gio.SettingsSchemaSource.new_from_directory(
            dir, Gio.SettingsSchemaSource.get_default(), false);
        const schema = source?.lookup(LG_SCHEMA, false);
        if (schema)
            return new Gio.Settings({settings_schema: schema});
    } catch (_) {

    }
    return null;
}

function _isDark() {


    try {
        const mode = _settings?.get_string('tahoe-theme') ?? 'auto';
        if (mode === 'dark')
            return true;
        if (mode !== 'light') {
            const iface = _ifaceSettings();
            const scheme = iface?.get_string('color-scheme') ?? 'default';
            const gtkTheme = iface?.get_string('gtk-theme') ?? '';
            const themeIsLight = (/light/i.test(gtkTheme) && !/dark/i.test(gtkTheme)) ||
                gtkTheme === 'Adwaita' || gtkTheme === 'Default';
            if (scheme === 'prefer-light')
                return false;
            if (scheme === 'prefer-dark')
                return !themeIsLight;
        }
        return false;
    } catch (_) {
        return false;
    }
}

const _surf = () => (_isDark() ? SURF_DARK : SURF_LIGHT);


function _setActive(widget, on) {
    try {
        if (on)
            widget.add_style_class_name('tahoe-qs-on');
        else
            widget.remove_style_class_name('tahoe-qs-on');
    } catch (_) {

    }
}




// Names run over two lines, as in Tahoe; a label knows its lines only at a given width
const PILL_TEXT_W = COL_W - 14 - 36 - 6 - 8;
function _fitLines(label) {
    try {
        const text = label.clutter_text;
        text.line_wrap = true;
        text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        text.ellipsize = Pango.EllipsizeMode.NONE;
        label.set_height(-1);
        const line = text.get_preferred_height(-1)[1];
        const all = text.get_preferred_height(PILL_TEXT_W)[1];
        text.ellipsize = Pango.EllipsizeMode.END;
        label.set_height(Math.ceil(Math.min(all, line * 2)));
    } catch (_) {}
}
// Pango has no Cyrillic hyphenation, so the long titles carry their own breaks
function _softHyphens(text) {
    return text.replace('Фокусирование', 'Фокуси\u00adрование')
        .replace('Зосередження', 'Зосере\u00adдження');
}
function _wrapLabel(label) {
    label.set_width(PILL_TEXT_W);
    label.connect('notify::text', () => _fitLines(label));
    label.connect('style-changed', () => _fitLines(label));
    _fitLines(label);
}

function _makePill(iconName, title, subtitle, expandTexts = true, withEndBtn = false) {
    const btn = new St.Button({
        style_class: 'tahoe-qs-pill',
        reactive: true,
        can_focus: true,
        x_expand: true,
        height: PILL_H,
    });
    const box = new St.BoxLayout({
        y_align: Clutter.ActorAlign.CENTER,




        x_align: Clutter.ActorAlign.START,
        x_expand: true,
    });


    const icon = new St.Icon({
        style_class: 'tahoe-qs-pill-glyph',
        icon_name: iconName,
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
    });
    const circle = new St.Button({
        style_class: 'tahoe-qs-pill-circle',
        child: icon,
        reactive: true,
        can_focus: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    box.add_child(circle);
    const texts = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: expandTexts});

    const spTop = new St.BoxLayout({y_expand: true});
    texts.add_child(spTop);
    const t = new St.Label({
        style_class: 'tahoe-qs-title',
        text: title || '',
        x_align: Clutter.ActorAlign.START,
    });
    try {
        t.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    } catch (_) {

    }
    texts.add_child(t);
    let s = null;
    if (subtitle !== null) {
        s = new St.Label({
            style_class: 'tahoe-qs-subtitle',
            text: subtitle ?? '',
            x_align: Clutter.ActorAlign.START,
        });
        try {
            s.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        } catch (_) {

        }
        texts.add_child(s);
        _wrapLabel(s);
    }
    const spBot = new St.BoxLayout({y_expand: true});
    texts.add_child(spBot);
    box.add_child(texts);

    let endBtn = null;

    btn.set_child(box);
    return {btn, icon, circle, title: t, subtitle: s, box, texts, endBtn};
}


function _makePrivPill(iconName, dotClass) {
    const pill = _makePill(iconName, '', null);
    pill.btn.visible = false;
    pill.btn.x_expand = false;
    pill.btn.set_height(28);
    pill.btn.add_style_class_name('tahoe-qs-pill-priv');
    pill.circle.add_style_class_name(dotClass);
    return pill;
}



function _makeComboPrivPill() {
    const pill = _makePrivPill('camera-web-symbolic', 'tahoe-qs-priv-green');
    const extras = [];
    for (let i = 0; i < 2; i++) {
        const icon = new St.Icon({
            style_class: 'tahoe-qs-pill-glyph tahoe-qs-priv-glyph',
            icon_name: 'audio-input-microphone-symbolic',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const dot = new St.Bin({
            style_class: 'tahoe-qs-pill-circle tahoe-qs-privdot',
            child: icon,
            visible: false,
        });
        pill.box.insert_child_at_index(dot, 1 + i);
        extras.push({dot, icon});
    }
    pill.dots = extras;
    return pill;
}

function _setPrivDot(ref, cls, iconName) {
    const COLORS = ['tahoe-qs-priv-green', 'tahoe-qs-priv-orange', 'tahoe-qs-priv-blue'];
    try {
        for (const c of COLORS) {
            try {
                (ref.dot ?? ref.circle).remove_style_class_name(c);
            } catch (_) {

            }
        }
        (ref.dot ?? ref.circle).add_style_class_name(cls);
    } catch (_) {

    }
    try {
        ref.icon.icon_name = iconName;
    } catch (_) {

    }
}


function _makeCircle(iconName) {
    const btn = new St.Button({
        style_class: 'tahoe-qs-circle',
        reactive: true,
        can_focus: true,
        height: CIRCLE,
        width: CIRCLE,
    });
    const icon = new St.Icon({
        style_class: 'tahoe-qs-circle-icon',
        icon_name: iconName,
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
    });
    btn.set_child(icon);
    return {btn, icon};
}


function _makeGlyph(iconName) {
    const btn = new St.Button({
        style_class: 'tahoe-qs-glyphbtn',
        reactive: true,
        can_focus: true,
        x_expand: true,
    });
    const icon = new St.Icon({
        style_class: 'tahoe-qs-glyphicon',
        icon_name: iconName,
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
    });
    btn.set_child(icon);
    return {btn, icon};
}





// Monitors without a backlight of their own take brightness over DDC/CI
const _ddc = {bus: null, connector: '', value: -1, busy: false, next: -1, timer: 0};
function _ddcRun(args, done) {
    try {
        const proc = Gio.Subprocess.new(['ddcutil', ...args],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        proc.communicate_utf8_async(null, null, (p, res) => {
            let out = '';
            try {
                out = p.communicate_utf8_finish(res)[1] ?? '';
            } catch (_) {}
            done(out);
        });
    } catch (_) {
        done('');
    }
}
function _ddcPrimaryConnector() {
    try {
        return global.backend.get_monitor_manager().get_logical_monitors()
            .find(l => l.get_number() === Main.layoutManager.primaryIndex)
            .get_monitors()[0].get_connector();
    } catch (_) {
        return '';
    }
}
function _ddcRead(done) {
    const connector = _ddcPrimaryConnector();
    const get = () => _ddcRun(['getvcp', '10', '--brief', '--bus', _ddc.bus], out => {
        const m = out.match(/VCP 10 C (\d+) (\d+)/);
        _ddc.value = m && Number(m[2]) > 0 ? Number(m[1]) / Number(m[2]) : -1;
        _ddc.max = m ? Number(m[2]) : 100;
        done(_ddc.value);
    });
    if (_ddc.bus && _ddc.connector === connector) {
        get();
        return;
    }
    _ddcRun(['detect', '--brief'], out => {
        // The kernel calls HDMI-A-2 what Mutter calls HDMI-2
        const found = out.split(/\n\s*\n/).find(b =>
            b.match(/DRM connector:\s+card\d+-(\S+)/)?.[1].replace(/^HDMI-[AB]-/, 'HDMI-') === connector);
        _ddc.bus = found?.match(/\/dev\/i2c-(\d+)/)?.[1] ?? null;
        _ddc.connector = connector;
        if (_ddc.bus)
            get();
        else
            done(-1);
    });
}
function _ddcWrite(value) {
    _ddc.next = value;
    if (_ddc.busy || !_ddc.bus)
        return;
    _ddc.busy = true;
    const step = () => {
        const v = _ddc.next;
        _ddc.next = -1;
        _ddc.value = v;
        _ddcRun(['setvcp', '10', `${Math.round(v * _ddc.max)}`, '--bus', _ddc.bus, '--noverify'], () => {
            if (_ddc.next >= 0)
                step();
            else
                _ddc.busy = false;
        });
    };
    step();
}

const TahoeSlider = GObject.registerClass({
    GTypeName: `TahoeSlider_${Date.now()}_${Math.floor(Math.random() * 100000)}`,
}, class TahoeSlider extends Slider {

    _init(value) {
        super._init(value);
        this._isOveramp = false;
        this._handleRadius = 0;
        this._isDragging = false;
        this.height = 20;

        this.connect('drag-begin', () => {
            this._isDragging = true;
            this.queue_repaint();
        });
        this.connect('drag-end', () => {
            this._isDragging = false;
            this.queue_repaint();
        });
    }

    setOveramp(isOveramp) {
        const noa = !!isOveramp;
        if (this._isOveramp !== noa) {
            this._isOveramp = noa;
            this.queue_repaint();
        }
    }

    _rr(cr, x, y, w, h, r) {
        cr.newSubPath();
        cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
        cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
        cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
        cr.arc(x + r, y + r, r, Math.PI, Math.PI * 1.5);
        cr.closePath();
    }

    vfunc_button_press_event(event) {
        if (event.get_button() === 1) {
            const [x, y] = event.get_coords();
            const [success, localX] = this.transform_stage_point(x, y);
            if (success) {
                this._moveHandle(localX, 0);
            }
        }
        this._isDragging = true;
        this.queue_repaint();
        return super.vfunc_button_press_event(event);
    }

    vfunc_button_release_event(event) {
        this._isDragging = false;
        this.queue_repaint();
        return super.vfunc_button_release_event(event);
    }

    _moveHandle(x, _y) {
        const rtl = this.get_text_direction() === Clutter.TextDirection.RTL;
        const width = this.width || this._barLevelWidth || 1;
        let relX = x;
        if (rtl)
            relX = width - relX;
        let newvalue = Math.max(0, Math.min(1, relX / width));
        this._unsnappedValue = newvalue * this._maxValue;
        this.value = this._snapToMark ? this._snapToMark(this._unsnappedValue) : this._unsnappedValue;
    }

    vfunc_repaint() {
        if (!this.get_stage()) return;

        const cr = this.get_context();
        try {
            const [sw, sh] = this.get_surface_size();
            if (sw <= 0 || sh <= 0) return;
            const w = this.width || sw, h = this.height || sh;
            const k = sw / (w || 1);
            cr.save();
            cr.scale(k, k);

            let v = Math.max(0, Math.min(1.53, this._value / (this._maxValue || 1)));
            const isOveramp = this._isOveramp || v > 1.0001;

            let isDark = true;
            try {
                isDark = _isDark();
            } catch (_) {
                const themeNode = this.get_theme_node();
                const fg = themeNode?.get_foreground_color();
                if (fg)
                    isDark = (fg.red > 0.4 && fg.green > 0.4 && fg.blue > 0.4);
            }


            const barH = 4, barY = (h - barH) / 2;
            const r = barH / 2;
            cr.setSourceRGBA(1.0, 1.0, 1.0, 0.30);
            this._rr(cr, 0, barY, w, barH, r);
            cr.fill();


            const RED = [1.00, 0.23, 0.19];
            const WHITE = [1.00, 1.00, 1.00];
            const [colorR, colorG, colorB] = isOveramp ? RED : WHITE;


            const n = 16;
            const stepIdx = Math.max(0, Math.min(n, Math.round(v * n)));
            if (v <= 1.0001 && Math.abs(v - stepIdx / n) <= 0.038)
                v = stepIdx / n;


            const dotXs = [];
            for (let i = 0; i <= n; i++) {
                dotXs.push(r + i * (w - 2 * r) / n);
            }


            let fillW = 0;
            if (isOveramp) {
                fillW = w;
                cr.setSourceRGBA(colorR, colorG, colorB, 1.0);
                this._rr(cr, 0, barY, fillW, barH, r);
                cr.fill();
            } else if (v > 0.001) {
                if (!this._isDragging && Math.abs(v - stepIdx / n) < 0.001) {
                    fillW = (stepIdx === n) ? w : dotXs[stepIdx];
                } else {
                    fillW = Math.max(barH, Math.min(w, Math.round(r + v * (w - 2 * r))));
                }
                cr.setSourceRGBA(colorR, colorG, colorB, 1.0);
                this._rr(cr, 0, barY, fillW, barH, r);
                cr.fill();
            }


            cr.restore();
        } finally {
            try {
                cr.$dispose();
            } catch (_) {}
        }
    }

    _getPreferredHeight() {
        return 20;
    }
});





function _makeSliderCard(title, leftIcon, rightIcon, withEndBtn) {
    const outer = new St.BoxLayout({style_class: 'tahoe-qs-card', orientation: Clutter.Orientation.VERTICAL});
    outer.set_height(CARD_H);

    const headRow = new St.BoxLayout({
        style_class: 'tahoe-osd-head tahoe-qs-card-head',
        x_expand: true,
    });
    const label = new St.Label({
        style_class: 'tahoe-osd-title tahoe-qs-card-label',
        text: title || '',
        x_align: Clutter.ActorAlign.START,
        x_expand: true,
    });
    try {
        if (label.clutter_text) {
            label.clutter_text.single_line_mode = true;
            label.clutter_text.line_wrap = false;
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        }
    } catch (_) {}
    headRow.add_child(label);

    let endBtn = null;
    let endIcon = null;
    outer.add_child(headRow);

    const row = new St.BoxLayout({style_class: 'tahoe-osd-bar tahoe-qs-card-row', x_expand: true});
    const li = new St.Icon({
        style_class: 'tahoe-osd-endicon tahoe-qs-endicon-small',
        icon_name: leftIcon,
        icon_size: 15,
        y_align: Clutter.ActorAlign.CENTER,
    });
    row.add_child(li);

    const slider = new TahoeSlider(0);
    slider.add_style_class_name('tahoe-qs-slider');
    slider.x_expand = true;
    slider.y_align = Clutter.ActorAlign.CENTER;
    row.add_child(slider);

    const ri = new St.Icon({
        style_class: 'tahoe-osd-endicon-big tahoe-qs-endicon',
        icon_name: rightIcon,
        icon_size: 17,
        y_align: Clutter.ActorAlign.CENTER,
    });
    row.add_child(ri);

    outer.add_child(row);
    return {box: outer, slider, iconL: li, icon: ri, iconR: ri, label, endBtn, endIcon};
}


function _makeSpacerRow(left, right) {
    const row = new St.BoxLayout({style_class: 'tahoe-qs-row', x_expand: true});
    const spacer = new St.BoxLayout({x_expand: true});
    row.add_child(left);
    row.add_child(spacer);
    row.add_child(right);
    return row;
}


function _buildPanel() {
    const monitor = Main.layoutManager.primaryMonitor;
    const panelH = Main.layoutManager.panelBox?.height ?? 32;
    const W = PANEL_W;
    const slideOffset = PANEL_W + 30;
    const X = monitor.x + monitor.width - W - 4;
    const Y = monitor.y + panelH - 2;

    const overlay = new Clutter.Actor({
        name: 'tahoe-control-center-overlay',
        reactive: true,
        x: 0, y: 0,
        width: global.stage.width, height: global.stage.height,
    });
    overlay.set_clip(monitor.x, monitor.y, monitor.width, monitor.height);
    overlay.connect('button-press-event', (actor, event) => {
        if (_activeSubmenu) {
            _closeActiveSubmenu();
        }
        try {
            if (global.stage.get_event_actor(event) !== actor)
                return Clutter.EVENT_PROPAGATE;
        } catch (_) {
            return Clutter.EVENT_PROPAGATE;
        }


        _closePanel();
        return Clutter.EVENT_PROPAGATE;
    });

    const isDark = _isDark();
    const darkCls = isDark ? ' tahoe-qs-dark' : '';


    const panelBg = new St.Widget({style_class: `tahoe-qs-panelbg${darkCls}`});
    try {
        panelBg.set_style(_qsPanelShadow());
    } catch (_) {

    }
    panelBg.set_position(X, Y);
    panelBg.width = W;
    panelBg.set_pivot_point(0.5, 0.5);
    panelBg.translation_x = 0;
    panelBg.translation_y = 0;
    panelBg.scale_x = 1.0;
    panelBg.scale_y = 1.0;
    panelBg.opacity = 0;
    overlay.add_child(panelBg);

    const box = new St.BoxLayout({style_class: `tahoe-qs-panel${darkCls}`, orientation: Clutter.Orientation.VERTICAL});

    try {
        if (getPanelInk() === 'light')
            box.add_style_class_name('tahoe-qs-inklight');
    } catch (_) {

    }
    box.set_position(X, Y);
    box.width = W;
    box.set_pivot_point(0.5, 0.5);
    box.translation_x = 0;
    box.translation_y = 0;
    box.scale_x = 1.0;
    box.scale_y = 1.0;
    box.opacity = 0;
    box.set_style('border: none !important; border-top: none !important; border-bottom: none !important; border-left: none !important; border-right: none !important;');
    overlay.add_child(box);

    const state = {control: null, nm: null, bt: null,
        mpris: null, mprisTimer: 0, regions: [], brightScale: null,
        sink: null, sinkGuard: false, dispGuard: false, sndGuard: false,
        micApp: '', camApp: '', privTimer: 0, camMon: null, camId: 0,
        shareInd: null, shareId: 0, racHandles: null, micViaPW: false, micLogged: false};




    overlay.connect('key-press-event', (_a, event) => {
        if (event.get_key_symbol() === Clutter.KEY_Escape) {
            _closePanel();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    });



    const privPill = _makeComboPrivPill();
    const privRow = new St.BoxLayout({x_expand: true});
    privRow.add_child(new St.BoxLayout({x_expand: true}));
    privRow.add_child(privPill.btn);
    privRow.add_child(new St.BoxLayout({x_expand: true}));
    box.add_child(privRow);
    privPill.btn.bind_property('visible', privRow, 'visible', GObject.BindingFlags.SYNC_CREATE);


    const cols = new St.BoxLayout({style_class: 'tahoe-qs-cols'});
    box.add_child(cols);
    const leftCol = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'tahoe-qs-col', x_expand: true});
    const rightCol = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'tahoe-qs-col', x_expand: true});
    leftCol.set_width(COL_W);
    rightCol.set_width(COL_W);
    cols.add_child(leftCol);
    cols.add_child(rightCol);


    const wifi = _makePill('network-wireless-symbolic', t('wifi', 'Wi-Fi'), '…', true, true);
    const _toggleWifi = () => {
        try {
            const qs = Main.panel.statusArea.quickSettings;
            const wifiToggle = qs?._network?.quickSettingsItems?.find(it => it.constructor?.name === 'NMWirelessToggle');
            if (wifiToggle && typeof wifiToggle.activate === 'function') {
                wifiToggle.activate();
            } else if (state.nm) {
                state.nm.wireless_enabled = !state.nm.wireless_enabled;
            }
        } catch (_) {}
        _refreshWifi(wifi);
    };
    wifi.circle.connect('clicked', _toggleWifi);
    wifi.circle.connect('button-press-event', (_actor, event) => {
        if (event.get_button() === 1) {
            _toggleWifi();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    });
    wifi.btn.connect('clicked', () => {
        const qs = Main.panel.statusArea.quickSettings;
        const wifiToggle = qs?._network?.quickSettingsItems?.find(it => it.constructor?.name === 'NMWirelessToggle');
        const on = !!(wifiToggle ? wifiToggle.checked : state.nm?.wireless_enabled);
        if (!on) {
            _toggleWifi();
        } else {
            _openWifiSubmenu(wifi.btn, state);
        }
    });
    wifi.btn.connect('button-press-event', (_actor, event) => {
        if (event.get_button() === 3) {
            _openWifiSubmenu(wifi.btn, state);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    });
    if (wifi.endBtn) {
        wifi.endBtn.connect('clicked', () => {
            _openWifiSubmenu(wifi.btn, state);
        });
    }
    leftCol.add_child(wifi.btn);

    const btPill = _makePill('bluetooth-active-symbolic', t('bluetooth', 'Bluetooth'), '…', true, true);
    btPill.btn.add_style_class_name('tahoe-qs-pill-bt');
    const _toggleBt = () => {
        try {
            const qs = Main.panel.statusArea.quickSettings;
            const btClient = qs?._bluetooth?._client;
            if (btClient && typeof btClient.toggleActive === 'function') {
                btClient.toggleActive();
            } else if (state.bt) {
                state.bt.default_adapter_powered = !state.bt.default_adapter_powered;
            }
        } catch (_) {}
        _refreshBt(btPill);
    };
    btPill.circle.connect('clicked', _toggleBt);
    btPill.circle.connect('button-press-event', (_actor, event) => {
        if (event.get_button() === 1) {
            _toggleBt();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    });
    btPill.btn.connect('clicked', () => {
        const qs = Main.panel.statusArea.quickSettings;
        const btClient = qs?._bluetooth?._client;
        const on = !!(btClient?.active ?? state.bt?.default_adapter_powered);
        if (!on) {
            _toggleBt();
        } else {
            _openBluetoothSubmenu(btPill.btn, state);
        }
    });
    btPill.btn.connect('button-press-event', (_actor, event) => {
        if (event.get_button() === 3) {
            _openBluetoothSubmenu(btPill.btn, state);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    });
    if (btPill.endBtn) {
        btPill.endBtn.connect('clicked', () => {
            _openBluetoothSubmenu(btPill.btn, state);
        });
    }
    leftCol.add_child(btPill.btn);

    const modePill = _makePill('power-profile-balanced-symbolic', t('power_mode_short', 'Режим'), t('power_balanced', 'Баланс'), true, true);
    modePill.circle.connect('clicked', () => _cyclePowerMode(state));
    modePill.circle.connect('button-press-event', (_actor, event) => {
        if (event.get_button() === 1) {
            _cyclePowerMode(state);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    });
    modePill.btn.connect('clicked', () => {
        _openPowerModeSubmenu(modePill.btn, state);
    });
    modePill.btn.connect('button-press-event', (_actor, event) => {
        if (event.get_button() === 3) {
            _openPowerModeSubmenu(modePill.btn, state);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    });
    if (modePill.endBtn) {
        modePill.endBtn.connect('clicked', () => {
            _openPowerModeSubmenu(modePill.btn, state);
        });
    }
    leftCol.add_child(modePill.btn);
    _refreshPowerMode(modePill);
    const air = modePill;


    const music = new St.Button({style_class: 'tahoe-qs-music', reactive: true, x_expand: true});
    music.set_height(MUSIC_H);
    const mbox = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'tahoe-qs-music-box'});
    music.set_child(mbox);

    const artWrap = new St.BoxLayout({x_expand: true});
    const artIcon = new St.Icon({
        style_class: 'tahoe-qs-music-articon',
        icon_name: 'audio-x-generic-symbolic',
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
    });
    const art = new St.Bin({
        style_class: 'tahoe-qs-music-art',
        x_expand: false,
        x_align: Clutter.ActorAlign.START,
        width: 40,
        height: 40,
        child: artIcon,
    });
    artWrap.add_child(art);
    mbox.add_child(artWrap);
    const mTitle = new St.Label({
        style_class: 'tahoe-qs-music-title',
        text: t('not_playing', 'Не відтворюється'),
        x_align: Clutter.ActorAlign.START,
    });
    try {
        mTitle.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    } catch (_) {

    }
    mbox.add_child(mTitle);
    const mArtist = new St.Label({
        style_class: 'tahoe-qs-music-artist',
        text: '',
        x_align: Clutter.ActorAlign.START,
        visible: false,
    });
    try {
        mArtist.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    } catch (_) {

    }
    mbox.add_child(mArtist);

    mbox.add_child(new St.BoxLayout({y_expand: true}));
    const mctl = new St.BoxLayout({style_class: 'tahoe-qs-music-ctl'});
    const prev = _makeGlyph('media-skip-backward-symbolic');
    const play = _makeGlyph('media-playback-start-symbolic');
    const next = _makeGlyph('media-skip-forward-symbolic');
    try {
        const g = _gicons();
        if (g.prev)
            prev.icon.gicon = g.prev;
        if (g.play)
            play.icon.gicon = g.play;
        if (g.next)
            next.icon.gicon = g.next;
    } catch (_) {

    }
    prev.btn.connect('clicked', () => _mprisCall(state, 'Previous'));
    play.btn.connect('clicked', () => _mprisCall(state, 'PlayPause'));
    next.btn.connect('clicked', () => _mprisCall(state, 'Next'));
    mctl.add_child(prev.btn);
    mctl.add_child(play.btn);
    mctl.add_child(next.btn);
    mbox.add_child(mctl);
    rightCol.add_child(music);

    const dark = _makeCircle('weather-clear-night-symbolic');
    dark.btn.connect('clicked', () => {
        try {
            const iface = _ifaceSettings();
            if (!iface)
                return;
            const cur = iface.get_string('color-scheme');
            iface.set_string('color-scheme',
                cur === 'prefer-dark' ? 'prefer-light' : 'prefer-dark');
            _refreshDarkCircle(dark);
        } catch (_) {

        }
    });
    const lock = _makeCircle('video-display-symbolic');
    lock.btn.add_style_class_name('tahoe-qs-circle-lock');
    lock.btn.connect('clicked', () => {
        _openScreenMirrorSubmenu(lock.btn, state);
    });
    try {
        const g0 = _gicons();
        if (g0.theme)
            dark.icon.gicon = g0.theme;
        if (g0.lock)
            lock.icon.gicon = g0.lock;
    } catch (_) {

    }
    _refreshDarkCircle(dark);


    const rowd = new St.BoxLayout({style_class: 'tahoe-qs-rowd'});
    box.add_child(rowd);

    const STAGE_MANAGER_UUID = 'stage-manager@gnome-stage-manager';
    const _isStageManagerActive = () => {
        try {
            const ext = Main.extensionManager.lookup(STAGE_MANAGER_UUID);
            if (ext && ext.state === 1) return true;
            if (globalThis._stageManagerEnabled) return true;
            const shellSettings = new Gio.Settings({ schema_id: 'org.gnome.shell' });
            return shellSettings.get_strv('enabled-extensions').includes(STAGE_MANAGER_UUID);
        } catch (_) {
            return false;
        }
    };
    const _refreshStageManager = (sm) => {
        try {
            const active = _isStageManagerActive();
            _setActive(sm.btn, active);
            const g = _gicons();
            if (active && g.stagemanagerActive)
                sm.icon.gicon = g.stagemanagerActive;
            else if (g.stagemanager)
                sm.icon.gicon = g.stagemanager;
        } catch (_) {}
    };

    const stagemanager = _makeCircle('system-log-out-symbolic');
    stagemanager.btn.add_style_class_name('tahoe-qs-circle-logout');
    stagemanager.btn.add_style_class_name('tahoe-qs-circle-stagemanager');
    _refreshStageManager(stagemanager);

    stagemanager.btn.connect('clicked', () => {
        try {
            const active = _isStageManagerActive();
            const shellSettings = new Gio.Settings({ schema_id: 'org.gnome.shell' });
            let enabled = shellSettings.get_strv('enabled-extensions');
            let disabled = shellSettings.get_strv('disabled-extensions');

            if (active) {
                if (enabled.includes(STAGE_MANAGER_UUID)) {
                    enabled = enabled.filter(id => id !== STAGE_MANAGER_UUID);
                    shellSettings.set_strv('enabled-extensions', enabled);
                }
                if (!disabled.includes(STAGE_MANAGER_UUID)) {
                    disabled.push(STAGE_MANAGER_UUID);
                    shellSettings.set_strv('disabled-extensions', disabled);
                }
                Main.extensionManager.disableExtension(STAGE_MANAGER_UUID);
            } else {
                if (disabled.includes(STAGE_MANAGER_UUID)) {
                    disabled = disabled.filter(id => id !== STAGE_MANAGER_UUID);
                    shellSettings.set_strv('disabled-extensions', disabled);
                }
                if (!enabled.includes(STAGE_MANAGER_UUID)) {
                    enabled.push(STAGE_MANAGER_UUID);
                    shellSettings.set_strv('enabled-extensions', enabled);
                }
                Main.extensionManager.enableExtension(STAGE_MANAGER_UUID);
            }
            _refreshStageManager(stagemanager);
            try { _panel?.glass?.queue_repaint?.(); } catch (_) {}
        } catch (e) {
            console.error(`[tahoe-qs] toggle Stage Manager failed: ${e}`);
        }
    });
    try {
        _refreshStageManager(stagemanager);
    } catch (_) {

    }
    const logout = stagemanager;
    const shot = _makeCircle('camera-photo-symbolic');
    try {
        if (_gicons().shot)
            shot.icon.gicon = _gicons().shot;
    } catch (_) {

    }
    shot.btn.connect('clicked', () => {
        _closePanel();
        _systemAction('screenshot');
    });
    const stageRow = _makeSpacerRow(stagemanager.btn, lock.btn);
    rightCol.add_child(stageRow);
    const leftRow = _makeSpacerRow(dark.btn, shot.btn);
    leftRow.x_expand = false;
    leftRow.set_width(COL_W);
    rowd.add_child(leftRow);

    const focus = _makePill('weather-clear-night-symbolic', _softHyphens(t('focus', 'Зосередження')), t('off', 'Вимкнено'), false, false);
    if (_gicons().focus)
        focus.icon.gicon = _gicons().focus;

    const toggleFocusDnd = () => {
        try {
            const s = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
            s.set_boolean('show-banners', !s.get_boolean('show-banners'));
            _refreshFocus(focus);
        } catch (_) {}
    };

    if (focus.circle) {
        focus.circle.connect('clicked', toggleFocusDnd);
    }

    focus.btn.connect('clicked', toggleFocusDnd);

    focus.btn.x_expand = false;
    focus.btn.set_width(COL_W);
    focus.btn.add_style_class_name('tahoe-qs-pill-focus');
    focus.box.set_width(COL_W - 22);
    _wrapLabel(focus.title);
    rowd.add_child(focus.btn);
    _refreshFocus(focus);


    const disp = _makeSliderCard(t('display', 'Дисплей'),
        'display-brightness-symbolic', 'display-brightness-symbolic', true);
    disp.box.reactive = true;
    disp.box.connect('button-press-event', (_actor, event) => {
        if (event.get_button() === 3) {
            _openDisplaySubmenu(disp.box, state);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    });
    if (disp.endBtn) {
        disp.endBtn.connect('clicked', () => {
            _openDisplaySubmenu(disp.box, state);
        });
        disp.endBtn.connect('button-press-event', (_actor, event) => {
            _openDisplaySubmenu(disp.box, state);
            return Clutter.EVENT_STOP;
        });
    }
    box.add_child(disp.box);


    let haveBrightness = false;
    try {
        const bm = Main.brightnessManager;
        if (bm?.globalScale) {
            haveBrightness = true;
            state.brightScale = bm.globalScale;
            disp.slider.value = state.brightScale.value ?? 0.5;
            const upd = () => {
                if (state.dispGuard || !_panel)
                    return;
                try {
                    state.dispGuard = true;
                    if (disp.slider && !disp.slider.is_finalized?.())
                        disp.slider.value = state.brightScale.value;
                } finally {
                    state.dispGuard = false;
                }
            };
            try {
                state.brightScaleId = state.brightScale.connect('notify::value', upd);
            } catch (_) {
                state.brightScaleId = 0;
            }
            disp.slider.connect('notify::value', () => {
                if (state.dispGuard || !state.brightScale)
                    return;
                try {
                    state.brightScale.value = disp.slider.value;
                } catch (_) {

                }
            });
        }
    } catch (_) {

    }

    if (!haveBrightness) {
        try {
            const proxy = Gio.DBusProxy.new_sync(
                Gio.DBus.session,
                Gio.DBusProxyFlags.NONE,
                null,
                'org.gnome.SettingsDaemon.Power',
                '/org/gnome/SettingsDaemon/Power/Screen',
                'org.gnome.SettingsDaemon.Power.Screen',
                null);
            const b = proxy ? proxy.get_cached_property('Brightness') : null;
            const bVal = b !== null ? b.unpack() : -1;
            if (proxy && proxy.get_name_owner() && b !== null && bVal >= 0) {
                haveBrightness = true;
                state.screen = proxy;
                disp.slider.value = bVal / 100;
                disp.slider.connect('notify::value', () => {
                    if (state.dispGuard)
                        return;
                    try {
                        proxy.call(
                            'org.freedesktop.DBus.Properties.Set',
                            new GLib.Variant('(ssv)', [
                                'org.gnome.SettingsDaemon.Power.Screen',
                                'Brightness',
                                GLib.Variant.new_int32(Math.round(disp.slider.value * 100)),
                            ]),
                            Gio.DBusCallFlags.NONE,
                            -1,
                            null,
                            null);
                    } catch (_) {

                    }
                });
                try {
                    state.screenPropId = proxy.connect('g-properties-changed', () => {
                        if (!_panel || state.dispGuard)
                            return;
                        try {
                            const v = proxy.get_cached_property('Brightness');
                            if (v !== null && disp.slider && !disp.slider.is_finalized?.()) {
                                state.dispGuard = true;
                                disp.slider.value = v.unpack() / 100;
                                state.dispGuard = false;
                            }
                        } catch (_) {

                        }
                    });
                } catch (_) {
                    state.screenPropId = 0;
                }
            }
        } catch (_) {

        }
    }
    if (!haveBrightness && GLib.find_program_in_path('ddcutil')) {
        haveBrightness = true;
        disp.slider.value = Math.max(0, _ddc.value);
        disp.slider.connect('notify::value', () => {
            if (!state.dispGuard)
                _ddcWrite(disp.slider.value);
        });
        state.readBrightness = () => {
            if (_ddc.busy)
                return;
            _ddcRead(v => {
                if (disp.slider.is_finalized?.() || _ddc.busy)
                    return;
                disp.box.opacity = v < 0 ? 165 : 255;
                disp.slider.reactive = v >= 0;
                state.dispGuard = true;
                disp.slider.value = Math.max(0, v);
                state.dispGuard = false;
            });
        };
        state.readBrightness();
    }
    if (haveBrightness) {
        const stepBrightness = (delta) => {
            try {
                const cur = typeof disp.slider.value === 'number' ? disp.slider.value : 0.5;
                disp.slider.value = Math.max(0.05, Math.min(1.0, Math.round((cur + delta) * 100) / 100));
            } catch (_) {}
        };
        if (disp.iconL) {
            disp.iconL.reactive = true;
            disp.iconL.connect('button-press-event', () => {
                stepBrightness(-0.10);
                return Clutter.EVENT_STOP;
            });
        }
        if (disp.iconR) {
            disp.iconR.reactive = true;
            disp.iconR.connect('button-press-event', () => {
                stepBrightness(0.10);
                return Clutter.EVENT_STOP;
            });
        }
    } else {
        disp.box.opacity = 165;
        try {
            disp.slider.reactive = false;
            disp.slider.can_focus = false;
        } catch (_) {}
        const onUnavailableClick = (_actor, event) => {
            if (event && event.get_button && event.get_button() !== 1)
                return Clutter.EVENT_PROPAGATE;
            _notifyBrightnessUnavailable();
            return Clutter.EVENT_STOP;
        };
        disp.box.connect('button-press-event', onUnavailableClick);
        if (disp.iconL) {
            disp.iconL.reactive = true;
            disp.iconL.connect('button-press-event', onUnavailableClick);
        }
        if (disp.iconR) {
            disp.iconR.reactive = true;
            disp.iconR.connect('button-press-event', onUnavailableClick);
        }
    }


    const snd = _makeSliderCard(t('sound', 'Звук'),
        'audio-volume-low-symbolic', 'audio-volume-high-symbolic', true);
    snd.box.reactive = true;
    snd.box.connect('button-press-event', (_actor, event) => {
        if (event.get_button() === 3) {
            _openSoundSubmenu(snd.box, state);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    });
    const setSinkMuted = (sink, muted) => {
        if (!sink) return;
        if (typeof sink.change_is_muted === 'function')
            sink.change_is_muted(muted);
        else
            sink.is_muted = muted;
    };
    const stepVolume = (delta) => {
        try {
            if (!state.sink || !state.control)
                return;
            const max = state.control.get_vol_max_norm() || 65536;
            const cur = state.sink.is_muted ? 0 : (state.sink.volume / max);
            const next = Math.max(0, Math.min(1, Math.round((cur + delta) * 100) / 100));
            if (next <= 0.001) {
                state.sink.volume = 0;
                setSinkMuted(state.sink, true);
            } else {
                if (state.sink.is_muted)
                    setSinkMuted(state.sink, false);
                state.sink.volume = Math.round(next * max);
            }
            state.sink.push_volume();
            snd.slider.value = next;
        } catch (_) {}
    };
    if (snd.iconL) {
        snd.iconL.reactive = true;
        snd.iconL.connect('button-press-event', () => {
            stepVolume(-0.05);
            return Clutter.EVENT_STOP;
        });
    }
    const outBtn = new St.Button({
        style_class: 'tahoe-qs-output',
        reactive: true,
        can_focus: true,
        y_align: Clutter.ActorAlign.CENTER,
        accessible_name: t('sound', 'Звук'),
        child: new St.Icon({style_class: 'tahoe-qs-output-icon', gicon: _fileGicon('tahoe-airplay-audio-symbolic.svg')}),
    });
    outBtn.connect('clicked', () => _openSoundSubmenu(snd.box, state));
    snd.iconR.get_parent().replace_child(snd.iconR, outBtn);
    snd.iconR.destroy();
    snd.iconR = snd.icon = null;
    if (snd.endBtn) {
        snd.endBtn.connect('clicked', () => {
            _openSoundSubmenu(snd.box, state);
        });
        snd.endBtn.connect('button-press-event', (_actor, event) => {
            _openSoundSubmenu(snd.box, state);
            return Clutter.EVENT_STOP;
        });
    }
    box.add_child(snd.box);


    try {
        const control = new Gvc.MixerControl({name: 'Tahoe Quick Settings'});
        state.control = control;
        control.open();
        const id = control.connect('state-changed', () => {
            try {
                if (control.get_state() !== Gvc.MixerControlState.READY)
                    return;
                control.disconnect(id);
                if (!_panel)
                    return;
                const sink = control.get_default_sink();
                if (!sink)
                    return;
                state.sink = sink;

                const updateSinkTitle = () => {
                    let desc = '';
                    try {
                        if (typeof sink.get_description === 'function')
                            desc = (sink.get_description() ?? '').toString().trim();
                        if (!desc && sink.description)
                            desc = (sink.description ?? '').toString().trim();
                        if (!desc) {
                            const port = sink.get_port ? sink.get_port() : null;
                            if (port)
                                desc = (port.human_name || port.port || '').toString().trim();
                        }
                    } catch (_) {}
                    // Tahoe names the output only in the menu; the glyphs tell which kind it is
                    const icon = `${sink.get_icon_name?.() ?? ''} ${sink.get_port?.()?.port ?? ''} ${desc}`;
                    state.onHeadphones = /head(phone|set)|bluez|bluetooth|airpods|buds/i.test(icon);
                    outBtn[state.onHeadphones ? 'add_style_class_name' : 'remove_style_class_name']('tahoe-qs-on');
                };

                const syncVol = () => {
                    if (!_panel || state.sndGuard)
                        return;
                    try {
                        state.sndGuard = true;
                        updateSinkTitle();
                        const max = control.get_vol_max_norm() || 65536;
                        const rawVal = sink.volume / max;
                        const isOveramp = (rawVal > 1.0001);
                        snd.slider.setOveramp?.(isOveramp);
                        const isMuted = sink.is_muted || rawVal <= 0.0001;
                        snd.slider.value = isMuted ? 0 : Math.max(0, Math.min(1, rawVal));

                        const iconLName = isMuted
                            ? 'audio-volume-muted-symbolic'
                            : (isOveramp ? 'audio-volume-overamplified-symbolic'
                                : state.onHeadphones ? 'audio-headphones-symbolic' : 'audio-volume-high-symbolic');
                        const iconRName = isMuted
                            ? 'audio-volume-muted-symbolic'
                            : (isOveramp ? 'audio-volume-overamplified-symbolic' : 'audio-volume-high-symbolic');

                        if (snd.iconL)
                            snd.iconL.icon_name = iconLName;
                        if (snd.iconR)
                            snd.iconR.icon_name = iconRName;
                        if (snd.endIcon)
                            snd.endIcon.opacity = sink.is_muted ? 120 : 255;
                    } finally {
                        state.sndGuard = false;
                    }
                };
                try {
                    sink.connect('notify::volume', syncVol);
                    sink.connect('notify::mute', syncVol);
                    control.connect('default-sink-changed', () => {
                        try {
                            state.sink = control.get_default_sink();
                        } catch (_) {

                        }
                        updateSinkTitle();
                        syncVol();
                    });
                } catch (_) {

                }
                snd.slider.connect('notify::value', () => {
                    if (state.sndGuard || !state.sink)
                        return;
                    try {
                        const max = control.get_vol_max_norm() || 65536;
                        state.sink.volume = Math.round(snd.slider.value * max);
                        if (state.sink.is_muted && snd.slider.value > 0)
                            setSinkMuted(state.sink, false);
                        state.sink.push_volume();
                    } catch (_) {

                    }
                });
                syncVol();
            } catch (_) {

            }
        });
    } catch (_) {
        snd.box.visible = false;
    }



    const edit = new St.Button({
        style_class: 'tahoe-qs-edit tahoe-qs-pill-priv',
        reactive: true,
        can_focus: true,
        label: t('edit_controls', 'Редагувати елементи керування'),
        height: EDIT_H,
    });
    edit.connect('clicked', () => _setEditMode(!_editMode));

    const editRow = new St.BoxLayout({x_expand: true});
    const esp1 = new St.BoxLayout({x_expand: true});
    const esp2 = new St.BoxLayout({x_expand: true});
    editRow.add_child(esp1);
    editRow.add_child(edit);
    editRow.add_child(esp2);
    box.add_child(editRow);


    const setg = _makePill('preferences-system-symbolic', t('settings', 'Параметри'), null);
    setg.btn.visible = false;
    setg.btn.connect('clicked', () => {
        _closePanel();
        try {
            Shell.AppSystem.get_default()
                .lookup_app('org.gnome.Settings.desktop')?.activate();
        } catch (_) {   }
    });


    state.leftCol = leftCol;
    state.rightCol = rightCol;
    state.editRow = editRow;
    state.edit = edit;
    state.homes = {left: leftCol, right: rightCol, box, leftRow, stageRow, rowd};
    state.units = [
        {id: 'wifi', actor: wifi.btn, kind: 'pill', home: leftCol, wide: false},
        {id: 'bt', actor: btPill.btn, kind: 'pill', home: leftCol, wide: false},
        {id: 'air', actor: air.btn, kind: 'pill', home: leftCol, wide: false},
        {id: 'music', actor: music, kind: 'music', home: rightCol, wide: false},
        {id: 'dark', actor: dark.btn, kind: 'circle', home: leftRow, wide: false},
        {id: 'lock', actor: lock.btn, kind: 'circle', home: stageRow, wide: false},
        {id: 'logout', actor: logout.btn, kind: 'circle', home: stageRow, wide: false},
        {id: 'shot', actor: shot.btn, kind: 'circle', home: leftRow, wide: false},
        {id: 'focus', actor: focus.btn, kind: 'pill', home: rowd, wide: false},
        {id: 'display', actor: disp.box, kind: 'card', home: box, wide: true},
        {id: 'sound', actor: snd.box, kind: 'card', home: box, wide: true},
        {id: 'settings', actor: setg.btn, kind: 'pill', home: leftCol, wide: false, hidden: true},
    ];
    for (const u of state.units) {
        try {
            u.actor.connect('button-press-event', (_a, ev) => _editPress(u, ev));
        } catch (_) {   }
    }
    _loadLayout(state);

    Main.layoutManager.uiGroup.add_child(overlay);
    dismissible(overlay, () => _closePanel());
    try {
        Main.layoutManager.uiGroup.set_child_below_sibling(overlay, Main.layoutManager.panelBox);
    } catch (_) {

    }
    for (const child of Main.layoutManager.uiGroup.get_children()) {
        if (child && (child.has_style_class_name?.('corner-decoration') || child.name?.includes('corner'))) {
            try { Main.layoutManager.uiGroup.set_child_above_sibling(child, overlay); } catch (_) {}
        }
    }

    try {
        const [, natH] = box.get_preferred_height(W);
        const initialH = Math.max(480, Math.ceil(natH || 520));
        panelBg.set_size(W, initialH);
        box.set_size(W, initialH);
    } catch (_) {}

    _panel = {overlay, box, panelBg, state, wifi, bt: btPill, air: modePill, mode: modePill, focus, dark, lock, shot, logout, stagemanager, disp, snd,
        music, mTitle, mArtist, mPlayIcon: play.icon, mPrevIcon: prev.icon,
        mNextIcon: next.icon, artBin: art, artIcon, artUrl: '',
        priv: privPill, glass: null};
    globalThis._tahoeQSPanel = _panel;






    const circleSurf = actor => {
        try {
            if (actor?.has_style_class_name?.('tahoe-qs-on'))
                return {c: [1, 1, 1], a: 1.0};
        } catch (_) {}
        return _surf();
    };
    const stageSurf = () => {
        try {
            if (_isStageManagerActive())
                return {c: [1, 1, 1], a: 1.0};
        } catch (_) {}
        return _surf();
    };
    state.regions = [
        {g: 'pill', actor: wifi.btn, colorFn: _surf},
        {g: 'pill', actor: btPill.btn, colorFn: _surf},
        {g: 'pill', actor: air.btn, colorFn: _surf},
        {g: 'pill', actor: setg.btn, colorFn: _surf},
        {g: 'priv', actor: privPill.btn, colorFn: _surf},
        {g: 'disc', actor: focus.btn, colorFn: _surf},
        {g: 'edit', actor: edit, colorFn: _surf},
        {g: 'disc', actor: dark.btn, colorFn: _surf},
        {g: 'disc', actor: lock.btn, colorFn: () => circleSurf(lock.btn)},
        {g: 'disc', actor: stagemanager.btn, colorFn: () => stageSurf()},
        {g: 'disc', actor: shot.btn, colorFn: () => circleSurf(shot.btn)},
        {g: 'music', actor: music, colorFn: _surf},
        {g: 'card', actor: disp.box, colorFn: _surf},
        {g: 'card', actor: snd.box, colorFn: _surf},

        {g: 'backdrop', actor: box, colorFn: () => ({c: [0, 0, 0], a: 0})},
    ];


    try {
        NM.Client.new_async(null, (o, res) => {
            try {
                const client = NM.Client.new_finish(res);
                if (!_panel)
                    return;
                state.nm = client;
                const sync = () => _refreshWifi(wifi);
                try {
                    client.connect('notify::wireless-enabled', sync);
                    client.connect('notify::primary-connection', sync);
                    client.connect('notify::active-connections', sync);
                } catch (_) {

                }
                _refreshWifi(wifi);
            } catch (_) {

            }
        });
    } catch (_) {

    }

    try {
        const qs = Main.panel.statusArea.quickSettings;
        const wifiToggle = qs?._network?.quickSettingsItems?.find(it => it.constructor?.name === 'NMWirelessToggle');
        if (wifiToggle) {
            wifiToggle.connectObject('notify::checked', () => _refreshWifi(wifi), wifi.btn);
            wifiToggle.connectObject('notify::subtitle', () => _refreshWifi(wifi), wifi.btn);
        }
    } catch (_) {}

    try {
        const qs = Main.panel.statusArea.quickSettings;
        const qsBt = qs?._bluetooth;
        const btClient = qsBt?._client;
        const btItem = qsBt?.quickSettingsItems?.[0];
        state.bt = btClient || new GnomeBluetooth.Client();
        const bsync = () => _refreshBt(btPill);
        if (btClient) {
            try { btClient.connectObject('notify::active', bsync, btPill.btn); } catch (_) {}
            try { btClient.connectObject('devices-changed', bsync, btPill.btn); } catch (_) {}
        }
        if (btItem) {
            try { btItem.connectObject('notify::checked', bsync, btPill.btn); } catch (_) {}
        }
        if (state.bt && typeof state.bt.connect === 'function') {
            try {
                state.bt.connect('notify::default-adapter-powered', bsync);
                state.bt.connect('notify::default-adapter', bsync);
            } catch (_) {}
        }
        _refreshBt(btPill);
    } catch (_) {
        _refreshBt(btPill);
    }


    _mprisSync(state);
    try {
        state.mprisTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => {
            if (!_panel)
                return GLib.SOURCE_REMOVE;
            _mprisSync(state);
            return GLib.SOURCE_CONTINUE;
        });
    } catch (_) {
        state.mprisTimer = 0;
    }


    _privacyStart(state);


    try {
        const allocId = box.connect('notify::allocation', () => {
            if (box.width > 0 && box.height > 0) {
                try {
                    panelBg.set_position(box.x, box.y);
                    panelBg.set_size(box.width, box.height);
                } catch (_) {

                }
            }
            if (_panel?.inkSampleDone)
                return;
            if (box.height <= 0)
                return;
            _panel.inkSampleDone = true;


            try {
                const px = box.x;
                const py = box.y;
                notePanelRect({x: px, y: py, w: box.width, h: box.height});
            } catch (_) {

            }
            _applyPanelInk();
            try {
                if (state.inkUnwatch)
                    state.inkUnwatch();
            } catch (_) {

            }
            try {
                state.inkUnwatch = watchInk(() => _applyPanelInk());
            } catch (_) {
                state.inkUnwatch = null;
            }
            _scheduleFocusFix();
        });
        _panel.allocId = allocId;
    } catch (_) {}
    box.set_pivot_point(0.5, 0.5);
    box.scale_x = 1.0;
    box.scale_y = 1.0;
    box.translation_x = 0;
    box.translation_y = 0;
    panelBg.set_pivot_point(0.5, 0.5);
    panelBg.scale_x = 1.0;
    panelBg.scale_y = 1.0;
    panelBg.translation_x = 0;
    panelBg.translation_y = 0;

    _panelOpening = false;
    _closing = false;

    // Initialize glass stacks synchronously at settled coordinates before zooming in
    _startGlass(0);

    _panelOpening = true;
    box.translation_x = 0;
    box.translation_y = 0;
    box.scale_x = 1.0;
    box.scale_y = 1.0;
    box.opacity = 0;
    panelBg.translation_x = 0;
    panelBg.translation_y = 0;
    panelBg.scale_x = 1.0;
    panelBg.scale_y = 1.0;
    panelBg.opacity = 0;

    if (_panel?.glass?.stacks) {
        const [pivX, pivY] = _computeCCStackPivot(_panel, Main.layoutManager.primaryMonitor);
        for (const s of _panel.glass.stacks) {
            try {
                s.bgActor.show();
                s.bgActor.remove_all_transitions();
                s.bgActor.set_pivot_point(pivX, pivY);
                s.bgActor.translation_x = 0;
                s.bgActor.translation_y = 0;
                s.bgActor.scale_x = 1.0;
                s.bgActor.scale_y = 1.0;
                s.bgActor.opacity = 0;
                s.bgActor.ease({
                    translation_x: 0,
                    translation_y: 0,
                    scale_x: 1.0,
                    scale_y: 1.0,
                    opacity: 255,
                    duration: OPEN_MS,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            } catch (_) {}
        }
        _panel.glass.ensureTick?.();
    }

    box.ease({
        translation_x: 0,
        translation_y: 0,
        scale_x: 1.0,
        scale_y: 1.0,
        opacity: 255,
        duration: OPEN_MS,
        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        onComplete: () => _finishCCPanelOpen(_panel),
    });
    panelBg.ease({
        translation_x: 0,
        translation_y: 0,
        scale_x: 1.0,
        scale_y: 1.0,
        opacity: 255,
        duration: OPEN_MS,
        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
    });
}



function _applyPanelInk() {
    const p = _panel;
    if (!p)
        return;
    try {
        if (getPanelInk() === 'light')
            p.box.add_style_class_name('tahoe-qs-inklight');
        else
            p.box.remove_style_class_name('tahoe-qs-inklight');
    } catch (_) {

    }

    try {
        _refreshFocus(p.focus);
    } catch (_) {

    }
    try {
        if (p.snd?.endIcon)
            p.snd.endIcon.gicon = _gicons().mute;
    } catch (_) {

    }
    try {
        if (p.mPlayIcon) {
            const g = _gicons();
            p.mPlayIcon.gicon = p.state?.playing ? (g.pause ?? g.play) : g.play;
        }
    } catch (_) {

    }
    try {
        _refreshPowerMode(p.mode || p.air);
    } catch (_) {

    }
    try {
        const g = _gicons();
        if (p.mPrevIcon && g.prev)
            p.mPrevIcon.gicon = g.prev;
        if (p.mNextIcon && g.next)
            p.mNextIcon.gicon = g.next;
    } catch (_) {

    }
    try {
        const g = _gicons();
        try {
            _refreshDarkCircle(p.dark);
        } catch (_) {
            if (p.dark?.icon && g.theme)
                p.dark.icon.gicon = g.theme;
        }
        if (p.lock?.icon && g.lock)
            p.lock.icon.gicon = g.lock;
        if (p.shot?.icon && g.shot)
            p.shot.icon.gicon = g.shot;
        try {
            const sm = p.stagemanager || p.logout;
            if (sm) {
                const active = _isStageManagerActive();
                _setActive(sm.btn, active);
                if (active && g.stagemanagerActive)
                    sm.icon.gicon = g.stagemanagerActive;
                else if (g.stagemanager)
                    sm.icon.gicon = g.stagemanager;
            }
        } catch (_) {}
    } catch (_) {

    }
}



function _syncCapsuleRadii() {
    try {
        const p = _panel;
        if (!p || !p.glass)
            return;
        const pillH = Math.round(p.wifi.btn.height || 0);
        const discH = Math.round(p.dark.btn.height || 0);
        for (const s of p.glass.stacks) {
            try {
                if (s.group === 'pill' && pillH > 0)
                    s.effect.setCornerRadius(pillH / 2);
                else if (s.group === 'disc' && discH > 0)
                    s.effect.setCornerRadius(discH / 2);
            } catch (_) {

            }
        }
    } catch (_) {

    }
}



function _dumpGeometry() {
    try {
        const p = _panel;
        if (!p)
            return;
        const pos = a => {
            try {
                const [x, y] = a.get_transformed_position();
                return `${Math.round(x)},${Math.round(y)} ${Math.round(a.width)}x${Math.round(a.height)}`;
            } catch (_) {
                return '?';
            }
        };
        let dir = '?';
        try {
            dir = `${p.box.text_direction} dflt=${Clutter.get_default_text_direction()}`;
        } catch (_) {

        }
        console.log(`[tahoe-qs-geo] dir=${dir} box=${pos(p.box)}`);
        console.log(`[tahoe-qs-geo] wifi=${pos(p.wifi.btn)} music=${pos(p.music)}`);
        console.log(`[tahoe-qs-geo] focus=${pos(p.focus.btn)} title='${p.focus.title.text}' sub=${p.focus.subtitle ? `'${p.focus.subtitle.text}'` : 'null'}`);
        try {
            const [cx] = p.focus.circle.get_transformed_position();
            const [tx] = p.focus.title.get_transformed_position();
            console.log(`[tahoe-qs-geo] focusCircleX=${Math.round(cx)} focusTextX=${Math.round(tx)} circleW=${Math.round(p.focus.circle.width)} textsW=${Math.round(p.focus.title.width)}`);
            console.log(`[tahoe-qs-geo] focusBox=${pos(p.focus.box)} wifiBox=${pos(p.wifi.box)}`);
        } catch (_) {

        }
    } catch (_) {

    }
}

function _scheduleFocusFix() {

    for (const ms of [60, 350, 600]) {
        try {
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                if (!_panel)
                    return GLib.SOURCE_REMOVE;
                _syncCapsuleRadii();
                if (ms === 600)
                    _dumpGeometry();
                return GLib.SOURCE_REMOVE;
            });
        } catch (_) {

        }
    }
}


function _refreshWifi(wifi) {
    if (!wifi) return;
    try {
        const qs = Main.panel.statusArea.quickSettings;
        const wifiToggle = qs?._network?.quickSettingsItems?.find(it => it.constructor?.name === 'NMWirelessToggle');
        const s = _panel?.state?.nm || wifiToggle?._client;
        const on = !!(wifiToggle ? wifiToggle.checked : s?.wireless_enabled);
        let name = t('off', 'Вимкнено');
        if (on) {
            if (wifiToggle?.subtitle) {
                name = wifiToggle.subtitle;
            } else {
                // The name of a cable connection doesn't belong under Wi-Fi
                const c = s?.get_active_connections?.()?.find(
                    a => a.get_connection_type?.() === '802-11-wireless');
                const id = c?.get_id?.();
                if (id) name = id;
                else name = t('on', 'Увімкнено');
            }
        }
        if (wifi.subtitle) wifi.subtitle.text = name;
        _setActive(wifi.btn, on);
        if (wifi.icon) {
            wifi.icon.icon_name = on
                ? 'network-wireless-symbolic'
                : 'network-wireless-disabled-symbolic';
        }
    } catch (_) {}
}

function _refreshBt(pill) {
    if (!pill) return;
    try {
        const qs = Main.panel.statusArea.quickSettings;
        const btClient = qs?._bluetooth?._client;
        const btItem = qs?._bluetooth?.quickSettingsItems?.[0];
        const on = !!(btClient?.active ?? btItem?.checked ?? _panel?.state?.bt?.default_adapter_powered);
        let name = t('off', 'Вимкнено');
        if (on) {
            let connectedName = null;
            let connectedCount = 0;
            if (btClient && typeof btClient.getDevices === 'function') {
                for (const d of btClient.getDevices()) {
                    if (d.connected) {
                        connectedCount++;
                        if (!connectedName) connectedName = d.alias || d.name;
                    }
                }
            }
            if (connectedCount === 1 && connectedName) {
                name = connectedName;
            } else if (connectedCount > 1) {
                name = `${connectedCount} ${t('connected', 'підключено')}`;
            } else {
                name = t('on', 'Увімкнено');
            }
        }
        if (pill.subtitle) pill.subtitle.text = name;
        _setActive(pill.btn, on);
        if (pill.icon) {
            pill.icon.icon_name = on
                ? 'bluetooth-active-symbolic'
                : 'bluetooth-disabled-symbolic';
        }
    } catch (_) {}
}

export function _getPowerProfile() {
    try {
        const res = Gio.DBus.system.call_sync(
            'net.hadess.PowerProfiles',
            '/net/hadess/PowerProfiles',
            'org.freedesktop.DBus.Properties',
            'Get',
            new GLib.Variant('(ss)', ['net.hadess.PowerProfiles', 'ActiveProfile']),
            new GLib.VariantType('(v)'),
            Gio.DBusCallFlags.NONE,
            1000,
            null
        );
        if (res) {
            const unpacked = res.deep_unpack();
            if (unpacked && unpacked[0]) {
                return String(unpacked[0].deep_unpack());
            }
        }
    } catch (_) {}
    return 'balanced';
}

export function _setPowerProfile(profile) {
    try {
        Gio.DBus.system.call(
            'net.hadess.PowerProfiles',
            '/net/hadess/PowerProfiles',
            'org.freedesktop.DBus.Properties',
            'Set',
            new GLib.Variant('(ssv)', ['net.hadess.PowerProfiles', 'ActiveProfile', new GLib.Variant('s', profile)]),
            null,
            Gio.DBusCallFlags.NONE,
            -1,
            null,
            null
        );
    } catch (_) {
        try { GLib.spawn_command_line_async(`powerprofilesctl set ${profile}`); } catch (_) {}
    }

    try {
        let modeCmd = 'balanced';
        if (profile === 'performance') modeCmd = 'on';
        else if (profile === 'power-saver') modeCmd = 'quiet';
        GLib.spawn_command_line_async(`pkexec /usr/local/bin/mac-gamemode ${modeCmd}`);
    } catch (_) {}

    const p = _panel;
    if (p?.mode || p?.air) {
        _refreshPowerMode(p.mode || p.air);
    }
}

function _cyclePowerMode(state) {
    const cur = _getPowerProfile();
    let next = 'balanced';
    if (cur === 'balanced') next = 'performance';
    else if (cur === 'performance') next = 'power-saver';
    else if (cur === 'power-saver') next = 'balanced';
    _setPowerProfile(next);
}

function _refreshPowerMode(pill) {
    if (!pill) return;
    try {
        const profile = _getPowerProfile();
        let subtitle = t('power_balanced', 'Баланс');
        let iconName = 'power-profile-balanced-symbolic';
        let isActive = false;

        if (profile === 'performance') {
            subtitle = t('power_performance', 'Швидкодія');
            iconName = 'power-profile-performance-symbolic';
            isActive = true;
        } else if (profile === 'power-saver') {
            subtitle = t('power_saver', 'Заощадження');
            iconName = 'power-profile-power-saver-symbolic';
            isActive = false;
        } else {
            subtitle = t('power_balanced', 'Баланс');
            iconName = 'power-profile-balanced-symbolic';
            isActive = false;
        }

        if (pill.title) pill.title.text = t('power_mode_short', 'Режим');
        if (pill.subtitle) pill.subtitle.text = subtitle;
        if (pill.icon) pill.icon.icon_name = iconName;
        _setActive(pill.btn, isActive);
    } catch (_) {}
}

export async function _openPowerModeSubmenu(sourceActor, state) {
    if (_activeSubmenu) {
        const wasOpen = _activeSubmenu._sourceActor === sourceActor;
        _closeActiveSubmenu();
        if (wasOpen) return;
    }

    try {
        const PopupMenu = await import('resource:///org/gnome/shell/ui/popupMenu.js');
        const BoxPointer = await import('resource:///org/gnome/shell/ui/boxpointer.js');
        const sharedMod = await _getSharedMenusMod();

        const menu = _createSubmenuPopup(PopupMenu, sourceActor);
        menu.actor.name = 'tahoe-submenu-popup';
        Main.uiGroup.add_child(menu.actor);

        if (menu.actor._border) {
            menu.actor._drawBorder = () => {};
            menu.actor._border.opacity = 0;
        }

        const pGlass = _getContextMenuGlassParams();
        const targetCornerR = pGlass.cornerRadius || 20.0;

        menu.actor.add_style_class_name('tahoe-submenu-glass-popup');
        menu.actor.style = 'background: none !important; background-color: transparent !important; box-shadow: none !important; border: none !important;';

        menu.box.add_style_class_name('tahoe-submenu-glass-box');
        menu.box.style = `width: 290px !important; min-width: 290px !important; max-width: 290px !important; border-radius: ${targetCornerR}px !important; background-color: transparent !important; background: none !important; color: #ffffff !important; box-shadow: none !important; border: none !important; padding: 8px 10px !important;`;

        const curProfile = _getPowerProfile();


        const secHeader = new PopupMenu.PopupBaseMenuItem({
            reactive: false,
            can_focus: false,
            style_class: 'mac-menu-header-row',
        });
        try { secHeader.setOrnament?.(PopupMenu.Ornament.NONE); } catch (_) {}
        try { secHeader._ornamentIcon?.hide?.(); } catch (_) {}
        secHeader.style = 'padding: 2px 6px 4px 6px !important; margin: 0 !important; min-height: 26px !important; background: transparent !important;';
        const headerLbl = new St.Label({
            text: t('power_mode', 'Режим живлення'),
            style_class: 'mac-menu-header-title',
            style: 'font-family: "Default Display", "Default", default, system-ui, sans-serif !important; font-size: 13px !important; font-weight: 700 !important; color: #ffffff !important;',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        try { headerLbl.clutter_text.ellipsize = Pango.EllipsizeMode.NONE; } catch (_) {}
        secHeader.add_child(headerLbl);
        menu.addMenuItem(secHeader);

        const modes = [
            {
                id: 'performance',
                title: t('power_performance', 'Швидкодія'),
                desc: t('power_performance_desc', 'Висока швидкодія та споживання енергії'),
                icon: 'power-profile-performance-symbolic',
            },
            {
                id: 'balanced',
                title: t('power_balanced', 'Баланс'),
                desc: t('power_balanced_desc', 'Стандартна швидкодія та споживання енергії'),
                icon: 'power-profile-balanced-symbolic',
            },
            {
                id: 'power-saver',
                title: t('power_saver', 'Заощадження'),
                desc: t('power_saver_desc', 'Знижена швидкодія та споживання енергії'),
                icon: 'power-profile-power-saver-symbolic',
            },
        ];

        for (const m of modes) {
            const isSelected = (curProfile === m.id);
            const item = new PopupMenu.PopupBaseMenuItem({
                reactive: true,
                can_focus: false,
                style_class: isSelected ? 'mac-menu-item-row mac-menu-item-active' : 'mac-menu-item-row',
            });
            sharedMod.setupMacMenuItem(item);

            const check = new St.Icon({
                icon_name: 'emblem-ok-symbolic',
                icon_size: 14,
                style: 'color: #ffffff !important; margin-right: 8px;',
                opacity: isSelected ? 255 : 0,
                y_align: Clutter.ActorAlign.CENTER,
            });
            item.add_child(check);

            const icon = new St.Icon({
                icon_name: m.icon,
                icon_size: 16,
                style: 'margin-right: 8px; color: #ffffff !important;',
                y_align: Clutter.ActorAlign.CENTER,
            });
            item.add_child(icon);

            const textBox = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_align: Clutter.ActorAlign.CENTER });
            const titleLbl = new St.Label({
                text: m.title,
                style: `font-family: "Default Display", "Default", default, system-ui, sans-serif, sans-serif !important; font-size: 13px !important; font-weight: ${isSelected ? '700' : '500'} !important; color: #ffffff !important;`,
            });
            const descLbl = new St.Label({
                text: m.desc,
                style: 'font-family: "Default", "Default Display", default, system-ui, sans-serif, sans-serif !important; font-size: 10px !important; color: rgba(255, 255, 255, 0.6) !important; margin-top: -1px;',
            });
            textBox.add_child(titleLbl);
            textBox.add_child(descLbl);
            item.add_child(textBox);

            item.connect('activate', () => {
                _setPowerProfile(m.id);
                _closeActiveSubmenu();
            });

            menu.addMenuItem(item);
        }

        menu.addMenuItem(sharedMod.createMacSeparator());


        const settItem = new PopupMenu.PopupBaseMenuItem({reactive: true, can_focus: false, style_class: 'mac-menu-item-row'});
        sharedMod.setupMacMenuItem(settItem);
        const settLbl = new St.Label({
            text: t('power_settings', 'Параметри живлення…'),
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'font-family: "Default", "Default Display", default, system-ui, sans-serif, sans-serif !important; font-size: 13px !important; color: #ffffff !important;',
        });
        settItem.add_child(settLbl);
        settItem.connect('activate', () => {
            try { GLib.spawn_command_line_async('gnome-control-center power'); } catch (_) {}
            _closeActiveSubmenu();
            _closePanel();
        });
        menu.addMenuItem(settItem);

        _activeSubmenu = menu;
        await _attachSubmenuGlass(menu, 'power');
    } catch (e) {
        console.error(`[tahoe-cc] _openPowerModeSubmenu error: ${e}`);
    }
}

function _refreshFocus(focus) {
    try {
        const s = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        const dnd = !s.get_boolean('show-banners');
        if (focus.subtitle)
            focus.subtitle.text = dnd ? t('on', 'Увімкнено') : t('off', 'Вимкнено');
        if (focus.subtitle)
            focus.subtitle.visible = dnd;
        _setActive(focus.btn, dnd);

        try {
            const g = _gicons();
            if (g.focus && g.focusOn)
                focus.icon.gicon = dnd ? g.focusOn : g.focus;
        } catch (_) {

        }
    } catch (_) {

    }
}

function _refreshDarkCircle(dark) {
    try {
        const iface = _ifaceSettings();
        const isDark = iface ? iface.get_string('color-scheme') === 'prefer-dark' : _isDark();
        _setActive(dark.btn, isDark);



        try {
            const g = _gicons();
            if (g.theme)
                dark.icon.gicon = g.theme;
        } catch (_) {

        }
    } catch (_) {

    }
}

function _systemAction(kind) {
    try {
        if (kind === 'lock') {
            Gio.DBus.session.call('org.gnome.ScreenSaver', '/org/gnome/ScreenSaver',
                'org.gnome.ScreenSaver', 'Lock', null, null,
                Gio.DBusCallFlags.NONE, -1, null, null);
        } else if (kind === 'logout') {
            Gio.DBus.session.call('org.gnome.SessionManager', '/org/gnome/SessionManager',
                'org.gnome.SessionManager', 'Logout',
                new GLib.Variant('(u)', [0]), null,
                Gio.DBusCallFlags.NONE, -1, null, null);
        } else if (kind === 'shutdown') {
            Gio.DBus.session.call('org.gnome.SessionManager', '/org/gnome/SessionManager',
                'org.gnome.SessionManager', 'Shutdown', null, null,
                Gio.DBusCallFlags.NONE, -1, null, null);
        } else if (kind === 'screenshot') {

            Gio.DBus.session.call('org.gnome.Shell.Screenshot', '/org/gnome/Shell/Screenshot',
                'org.gnome.Shell.Screenshot', 'InteractiveScreenshot', null, null,
                Gio.DBusCallFlags.NONE, -1, null, null);
        }
    } catch (_) {

    }
}







function _findShareIndicator() {
    try {
        const area = Main.panel.statusArea ?? {};
        for (const k in area) {
            try {
                if (area[k]?.has_style_class_name?.('screen-sharing-indicator'))
                    return area[k];
            } catch (_) {

            }
        }
    } catch (_) {

    }
    return null;
}



function _streamName(app, bin) {
    try {
        const base = (bin ?? '').split('/').pop() ?? '';
        if (base && !/^(chromium|chrome|google-chrome|firefox|electron)$/i.test(base))
            return base.charAt(0).toUpperCase() + base.slice(1);
        if (app)
            return app;
        if (base)
            return base.charAt(0).toUpperCase() + base.slice(1);
    } catch (_) {

    }
    return '';
}

function _parseMicApp(out) {
    try {
        const blocks = (out ?? '').split(/^Source Output #/m);
        for (let i = 1; i < blocks.length; i++) {
            const b = blocks[i];
            let m = b.match(/application\.name\s*=\s*"([^"]+)"/);
            const app = m?.[1] ?? '';
            m = b.match(/application\.process\.binary\s*=\s*"([^"]+)"/);
            const name = _streamName(app, m?.[1] ?? '');
            if (name && !/^pactl$/i.test(name))
                return name;
        }
    } catch (_) {

    }
    return '';
}

function _parseCamApp(out) {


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
    } catch (_) {

    }
    return '';
}

function _privacyCamPoll() {
    try {
        const devs = [];
        for (let i = 0; i < 10; i++) {
            const dev = `/dev/video${i}`;
            try {
                if (GLib.file_test(dev, GLib.FileTest.EXISTS))
                    devs.push(dev);
            } catch (_) {

            }
        }
        if (!devs.length)
            return;
        const proc = Gio.Subprocess.new(['fuser', ...devs],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        proc.communicate_utf8_async(null, null, (proc_, res) => {
            try {
                const [, out] = proc_.communicate_utf8_finish(res);
                const p = _panel;
                if (!p)
                    return;
                p.state.camApp = _parseCamApp(out ?? '');
            } catch (_) {

                const p = _panel;
                if (p)
                    p.state.camApp = '';
            }
            _privacySync();
        });
    } catch (_) {

    }
}

function _privacySync() {
    const p = _panel;
    if (!p || !p.priv)
        return;
    try {
        const st = p.state;
        const mp = Main.panel?.statusArea?.macPrivacy;
        let mic = st.micApp || '';
        if (!mic && mp?._micPill?.visible) {
            mic = mp._micApp || '';
            if (!mic) mic = '__generic__';
        }
        const share = !!(st.shareInd ? st.shareInd.visible
            : (st.racHandles?.size > 0));

        let camApp = st.camApp || '';
        let camMon = false;
        try {
            camMon = !!st.camMon?.cameras_in_use || !!Main.panel?.statusArea?.quickSettings?._camera?._cameraMonitor?.cameras_in_use;
        } catch (_) {
            camMon = false;
        }
        if (!camApp && mp?._camPill?.visible) {
            camApp = mp._camApp || '';
            camMon = true;
        }
        const act = [];
        if (camApp || camMon) {
            const vLabel = (camApp && camApp !== 'Camera')
                ? `${t('video', 'Video')} - ${camApp}`
                : t('video', 'Video');
            act.push({cls: 'tahoe-qs-priv-green', icon: 'camera-web-symbolic', label: vLabel});
        }
        if (mic) {
            const mLabel = (mic !== '__generic__' && mic !== 'Microphone')
                ? `${t('microphone', 'Microphone')} - ${mic}`
                : t('microphone', 'Microphone');
            act.push({cls: 'tahoe-qs-priv-orange', icon: 'audio-input-microphone-symbolic', label: mLabel});
        }
        if (share)
            act.push({cls: 'tahoe-qs-priv-blue', icon: 'screen-shared-symbolic', label: t('screen_sharing', 'Спільний екран')});
        const priv = p.priv;
        if (!act.length) {
            priv.btn.visible = false;
            return;
        }

        _setPrivDot(priv, act[0].cls, act[0].icon);
        for (let i = 0; i < priv.dots.length; i++) {
            const slot = priv.dots[i];
            const a = act[i + 1];
            if (a) {
                _setPrivDot(slot, a.cls, a.icon);
                slot.dot.visible = true;
            } else {
                slot.dot.visible = false;
            }
        }
        try {
            priv.title.text = act.map(a => a.label).join(' · ').slice(0, 42);
        } catch (_) {

        }
        priv.btn.visible = true;
        console.log(`[tahoe-qs-priv] ${act.map(a => a.label).join(' + ')}`);
    } catch (_) {

    }
}

function _privacyMicSync() {
    const q0 = _panel;
    if (!q0)
        return;

    if (q0.state.micViaPW) {
        _privacyMicPwDump();
        return;
    }
    try {
        const proc = Gio.Subprocess.new(['pactl', 'list', 'source-outputs'],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        proc.communicate_utf8_async(null, null, (proc_, res) => {
            try {
                const [, out] = proc_.communicate_utf8_finish(res);
                const p = _panel;
                if (!p)
                    return;
                p.state.micApp = _parseMicApp(out ?? '');
                _privacySync();
            } catch (e) {

                const p = _panel;
                if (!p)
                    return;
                p.state.micViaPW = true;
                console.log(`[tahoe-qs-priv] pactl failed, using pw-dump: ${e}`);
                _privacyMicPwDump();
            }
        });
    } catch (_) {

        const q = _panel;
        if (!q)
            return;
        q.state.micViaPW = true;
        _privacyMicPwDump();
    }
}


function _privacyMicPwDump() {
    try {
        const proc = Gio.Subprocess.new(['pw-dump'],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        proc.communicate_utf8_async(null, null, (proc_, res) => {
            try {
                const [, out] = proc_.communicate_utf8_finish(res);
                const p = _panel;
                if (!p)
                    return;
                p.state.micApp = _parsePwMic(out ?? '');
                _privacySync();
            } catch (e) {
                const p = _panel;
                if (p && !p.state.micLogged) {
                    p.state.micLogged = true;
                    console.log(`[tahoe-qs-priv] pw-dump failed: ${e}`);
                }
            }
        });
    } catch (_) {

    }
}

function _parsePwMic(out) {
    try {
        const arr = JSON.parse(out);
        const cands = [];
        for (const o of arr) {
            if (o?.type !== 'PipeWire:Interface:Node')
                continue;
            const props = o?.info?.props ?? {};
            if (props['media.class'] !== 'Stream/Output/Audio')
                continue;
            if (o?.info?.state !== 'running')
                continue;
            const name = _streamName(props['application.name'] ?? '',
                props['application.process.binary'] ?? '');
            if (!name || /portal|wireplumber|^pipewire/i.test(name))
                continue;


            if (!/^(chromium|chrome|google-chrome|firefox)$/i.test(name))
                return name;
            cands.push(name);
        }
        if (cands.length)
            return cands[0];
    } catch (_) {

    }
    return '';
}

function _ensurePrivacyTimer(state) {
    if (!state || state.privTimer)
        return;
    try {
        state.privTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2500, () => {
            if (!_panel || _panel.state !== state) {
                state.privTimer = 0;
                return GLib.SOURCE_REMOVE;
            }
            _privacyMicSync();
            _privacyCamPoll();
            return GLib.SOURCE_CONTINUE;
        });
    } catch (_) {
        state.privTimer = 0;
    }
}

function _privacyStart(state) {

    try {
        state.camMon = new Shell.CameraMonitor();
        state.camId = state.camMon.connect('notify::cameras-in-use', _privacySync);
    } catch (_) {
        state.camMon = null;
    }

    const shareInd = _findShareIndicator();
    if (shareInd) {
        state.shareInd = shareInd;
        try {
            state.shareId = shareInd.connect('notify::visible', _privacySync);
        } catch (_) {

        }
    } else {

        try {
            const ctl = global.backend.get_remote_access_controller();
            state.racHandles = new Set();
            ctl?.connect('new-handle', (o, h) => {
                try {
                    if (h.isRecording)
                        return;
                    state.racHandles.add(h);
                    h.connect('stopped', () => {
                        try {
                            state.racHandles.delete(h);
                        } catch (_) {

                        }
                        _privacySync();
                    });
                } catch (_) {

                }
                _privacySync();
            });
        } catch (_) {

        }
    }


    _ensurePrivacyTimer(state);
    _privacyMicSync();
    _privacyCamPoll();
    _privacySync();
}



function _setArt(p, url) {
    try {
        url = url ?? '';
        if ((p.artUrl ?? '') === url)
            return;
        p.artUrl = url;
        console.log(`[tahoe-qs-art] url=${url.slice(0, 100)}`);
        const applyArt = path => {
            const uri = Gio.File.new_for_path(path).get_uri();
            p.artBin.set_child(null);
            p.artBin.set_style(
                `background-image: url("${uri}"); background-size: cover; background-position: center;`
            );
        };
        const fallback = () => {
            p.artBin.set_style(null);
            p.artBin.set_child(p.artIcon);
        };
        let path = null;
        if (url.startsWith('file://'))
            path = Gio.File.new_for_uri(url).get_path();
        else if (url.startsWith('/'))
            path = url;
        if (path && GLib.file_test(path, GLib.FileTest.EXISTS)) {
            console.log(`[tahoe-qs-art] local file ok: ${path.slice(0, 100)}`);
            applyArt(path);
            return;
        }
        if (!path && (url.startsWith('file://') || url.startsWith('/')))
            console.log(`[tahoe-qs-art] local file missing: ${url.slice(0, 100)}`);
        if (url.startsWith('http://') || url.startsWith('https://')) {
            const want = url;
            console.log(`[tahoe-qs-art] downloading: ${want.slice(0, 100)}`);
            Gio.File.new_for_uri(url).read_bytes_async(4 * 1024 * 1024,
                GLib.PRIORITY_LOW, null, (src, res) => {
                    try {
                        const bytes = src.read_bytes_finish(res);
                        if (!_panel || p.artUrl !== want)
                            return;
                        const dir = GLib.build_filenamev(
                            [GLib.get_user_cache_dir(), 'tahoe-qs']);
                        GLib.mkdir_with_parents(dir, 0o755);
                        const dst = GLib.build_filenamev(
                            [dir, want.endsWith('.png') ? 'cover.png' : 'cover.jpg']);
                        const out = Gio.File.new_for_path(dst).replace(
                            null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
                        out.write_bytes(bytes, null);
                        out.close(null);
                        console.log(`[tahoe-qs-art] cached: ${dst}`);
                        applyArt(dst);
                    } catch (e) {
                        console.log(`[tahoe-qs-art] download failed: ${e}`);
                    }
                });
            return;
        }
        fallback();
    } catch (_) {
        try {
            p.artBin.set_style(null);
            p.artBin.set_child(p.artIcon);
        } catch (__) {

        }
    }
}

function _mprisPlayers() {
    try {
        const names = Gio.DBus.session.call_sync('org.freedesktop.DBus',
            '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'ListNames',
            null, null, Gio.DBusCallFlags.NONE, -1, null).deep_unpack()[0];
        return names.filter(n => n.startsWith('org.mpris.MediaPlayer2.'));
    } catch (_) {
        return [];
    }
}

function _dimMusic(p, idle) {
    p.mPrevIcon.opacity = p.mNextIcon.opacity = idle ? 90 : 255;
    p.mPlayIcon.opacity = idle ? 165 : 255;
    p.artIcon.visible = !idle;
}

function _mprisSync(state) {
    try {
        const p = _panel;
        if (!p)
            return;
        const players = _mprisPlayers();
        if (!players.length) {
            _dimMusic(p, true);
            p.mTitle.text = t('not_playing', 'Не відтворюється');
            p.mArtist.text = '';
            p.mArtist.visible = false;
            try {
                if (_gicons().play)
                    p.mPlayIcon.gicon = _gicons().play;
            } catch (_) {

            }
            _setArt(p, '');
            return;
        }
        _dimMusic(p, false);
        const bus = players[0];
        const proxy = Gio.DBusProxy.new_sync(Gio.DBus.session,
            Gio.DBusProxyFlags.NONE, null, bus,
            '/org/mpris/MediaPlayer2', 'org.mpris.MediaPlayer2.Player', null);
        state.mpris = {bus, proxy};
        let status = '';
        let title = '';
        let artist = '';
        try {
            status = proxy.get_cached_property('PlaybackStatus')?.unpack() ?? '';
        } catch (_) {
            status = '';
        }
        try {
            _panel.state.playing = (status === 'Playing');
        } catch (_) {

        }
        try {
            const md = proxy.get_cached_property('Metadata')?.deep_unpack() ?? {};
            const rawTitle = md['xesam:title'];
            title = (rawTitle?.unpack?.() ?? rawTitle ?? '').toString();
            const rawArtist = md['xesam:artist'];
            const arr = rawArtist?.deep_unpack?.() ?? rawArtist;
            artist = Array.isArray(arr) ? arr.join(', ') : (arr ?? '').toString();
            const rawArt = md['mpris:artUrl'];
            const artUrl = (rawArt?.unpack?.() ?? rawArt ?? '').toString();
            _setArt(p, artUrl);
        } catch (_) {

        }
        p.mTitle.text = title || bus.replace('org.mpris.MediaPlayer2.', '');
        p.mArtist.text = artist;
        p.mArtist.visible = !!artist;
        p.mPlayIcon.visible = true;
        try {
            const g = _gicons();
            if (status === 'Playing')
                p.mPlayIcon.gicon = g.pause ?? g.play;
            else
                p.mPlayIcon.gicon = g.play;
            if (!p.mPlayIcon.gicon)
                p.mPlayIcon.icon_name = status === 'Playing'
                    ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
        } catch (_) {
            p.mPlayIcon.icon_name = status === 'Playing'
                ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
        }
    } catch (_) {

    }
}

function _mprisCall(state, method) {
    try {
        const m = state.mpris;
        if (!m)
            return;
        m.proxy.call(method, null, Gio.DBusCallFlags.NONE, -1, null, null);
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
            if (_panel)
                _mprisSync(state);
            return GLib.SOURCE_REMOVE;
        });
    } catch (_) {

    }
}


export function _makeGlassStack(monitor, radius, name, pure = false, edgePx = 0) {
    if (!_lgReady())
        throw new Error('liquid-glass modules not loaded yet');
    const bgActor = new UnpickableActor();
    bgActor.set_name(`liquid-glass-bg-actor-${name}`);
    bgActor.set_pivot_point(0, 0);
    bgActor.opacity = 0;
    bgActor.hide();

    const liquidBox = new UnpickableActor();
    liquidBox.set_name(`liquid-box-${name}`);
    liquidBox.set_clip_to_allocation(true);
    bgActor.add_child(liquidBox);


    const dummy = new UnpickableActor();
    dummy.set_name('optimization-breaker');
    dummy.set_size(1, 1);
    dummy.set_opacity(0);
    liquidBox.add_child(dummy);

    const mirror = new Clutter.Clone({source: Main.layoutManager._backgroundGroup});
    mirror.set_size(global.stage.width, global.stage.height);
    mirror.set_position(-monitor.x, -monitor.y);
    liquidBox.add_child(mirror);

    let widgetClone = null;
    try {
        const extWidgets = Main.extensionManager?.lookup?.('desktop-widgets@r3nhick');
        const widgetLayer = extWidgets?.stateObj?._controller?._layer;
        if (widgetLayer && widgetLayer.visible) {
            widgetClone = new Clutter.Clone({ source: widgetLayer });
            widgetClone.set_size(global.stage.width, global.stage.height);
            widgetClone.set_position(-monitor.x, -monitor.y);
            liquidBox.add_child(widgetClone);
        }
    } catch (_) {}

    const cloneContainer = new UnpickableActor();
    cloneContainer.set_name(`clone-container-${name}`);
    liquidBox.add_child(cloneContainer);

    const extensionPath = resolveExtPath('liquid-glass@thinkingcoding1231.gmail.com');
    const effect = new LiquidEffect({
        extensionPath,
        settings: _lgSettings(),
        owner: `tahoe-qs-${name}`,
    });
    effect.setPadding(SHADER_PADDING);
    if (typeof effect.setShapeType === 'function')
        effect.setShapeType(0.0);
    else if (typeof effect._setFloat === 'function')
        effect._setFloat('shape_type', 0.0);
    effect.setCornerRadius(radius);
    effect.setIsDock(false);
    effect.setMultiRegionMode(true);
    if (pure) {
        effect.setBlurRadius(BACKDROP_BLUR);
    } else {
        if (!_ccStylingLoaded) _loadCCStyling();
        _ensureCCStylingMonitor();
        effect.setBlurRadius(_ccStyling.blur);
    }

    if (pure) {
        effect.setTintColor(0, 0, 0);
        effect.setTintStrength(0);
        effect.setBrightness(1.0);
        effect.setContrast(1.0);
        effect.setSaturation(1.0);
    } else {
        effect.setTintColor(0.0, 0.0, 0.0);
        effect.setTintStrength(_ccStyling.tint / 100.0);
        effect.setBrightness(1.03);
        effect.setContrast(1.02);
        effect.setSaturation(1.45);
    }


    effect.setSurfaceLightEnabled(!pure);
    try {
        if (pure) {
            effect.setSurfaceLightEnabled(false);
            effect._setFloat('surface_light_enabled', 0.0);
            effect._setFloat('sheen_intensity', 0);
            effect._setFloat('rim_intensity', 0);
            effect._setFloat('rim_width', 0);

            effect._setFloat('ao_intensity', 0);
            effect._setFloat('specular_intensity', 0);
            effect._setFloat('displacement_scale', 0);
            effect._setFloat('chroma_strength', 0);
            effect._setFloat('shadow_intensity', 0);
            effect._setFloat('shadow_radius', 0);
            effect._setFloat('edge_smoothing', edgePx > 0 ? edgePx : BACKDROP_PAD);
        } else {
            effect.setSurfaceLightEnabled(true);
            effect._setFloat('surface_light_enabled', 1.0);
            effect._setFloat('rim_intensity', 1.1);
        }
    } catch (_) {

    }
    liquidBox.add_effect(effect);

    const wcm = new WindowCloneManager(liquidBox, cloneContainer, `lg-${name}`);



    const exclusions = [global.windowGroup, global.window_group];
    if (_panel?.overlay) exclusions.push(_panel.overlay);
    if (_panel?.panelBg) exclusions.push(_panel.panelBg);
    if (_panel?.box) exclusions.push(_panel.box);
    if (_activeSubmenu?.actor) exclusions.push(_activeSubmenu.actor);
    const uiSampler = new UILayerSampler(bgActor, liquidBox,
        exclusions, cloneContainer, name,
        Main.panel ? [Main.panel] : []);
    wcm.rebuildClones();
    uiSampler.rebindSelf();
    uiSampler.refresh();

    return {bgActor, liquidBox, cloneContainer, effect, wcm, uiSampler, mirror,
        widgetClone,
        lastRegions: null, lastBounds: null, grace: 0, clip: null, screen: null};
}

const _CC_SCENE_WAKE_REASONS = new Set([
    'background', 'restacked', 'fullscreen', 'overview', 'layout',
    'overview-scroll', 'overview-transition', 'window-moved',
    'switch-workspace', 'size-change', 'minimize', 'unminimize',
    'destroy', 'active-workspace-changed', 'showing-desktop-changed',
]);
const _CC_IDLE_PULSE_US = 50000;

function _invalidateCCGlass(p, rebuild = false) {
    const stacks = p?.glass?.stacks;
    if (!stacks?.length)
        return;
    for (const s of stacks) {
        s._structureDirty = true;
        try { glassForceRefresh?.(s.bgActor, 250); } catch (_) {}
        if (rebuild) {
            try { s.wcm?.rebuildClones?.(); } catch (_) {}
            try { s.uiSampler?.rebindSelf?.(); } catch (_) {}
            try { s.uiSampler?.refresh?.(); } catch (_) {}
        }
        try { s.effect?.markBackdropDirty?.(); } catch (_) {}
        queueGlassRedraw(s.liquidBox, s.bgActor);
    }
    if (p.glass)
        p.glass._nextPixelPulseUs = GLib.get_monotonic_time() + _CC_IDLE_PULSE_US;
}

function _markCCGlassPixelDirty(p, damagedActor = null) {
    const stacks = p?.glass?.stacks;
    if (!stacks?.length)
        return;
    for (const s of stacks) {
        if (!s.bgActor?.visible)
            continue;
        if (damagedActor && isActorNearGlass && !isActorNearGlass(damagedActor, s.bgActor))
            continue;
        try {
            if (glassMarkDirty)
                glassMarkDirty(s.bgActor);
            else
                glassForceRefresh?.(s.bgActor, 0);
            s.effect?.markBackdropDirty?.();
            queueGlassRedraw(s.liquidBox, s.bgActor);
        } catch (_) {}
    }
    try { p?.glass?.ensureTick?.(); } catch (_) {}
}

function _startGlass(slideOffset = 0) {
    if (!_panel || _panel.glass)
        return;
    const monitor = Main.layoutManager.primaryMonitor;
    if (!monitor)
        return;
    if (!_lgReady()) {
        try {
            if (_panel?.panelBg && !_panel.panelBg._fallbackBlur) {
                const blurEffect = new Shell.BlurEffect({ mode: Shell.BlurMode.BACKGROUND, radius: 24 });
                _panel.panelBg.add_effect_with_name('pure-blur-effect', blurEffect);
                _panel.panelBg._fallbackBlur = blurEffect;
                _panel.panelBg.style = 'background-color: rgba(32, 34, 42, 0.78); border-radius: 24px; border: 1px solid rgba(255, 255, 255, 0.12); box-shadow: 0 8px 32px rgba(0, 0, 0, 0.35);';
            }
        } catch (e) {
            console.warn('[tahoeControlCenter] pure blur fallback error:', e);
        }
        return;
    }

    try {
        const stacks = GLASS_GROUPS.map(g => ({
            group: g.name,
            ..._makeGlassStack(monitor, g.radius, g.name, g.name === 'backdrop'),
        }));

        const ov = _panel.overlay;
        for (const s of stacks) {
            if (s.group === 'backdrop') {
                ov.insert_child_below(s.bgActor, _panel.panelBg);
            } else {
                ov.insert_child_below(s.bgActor, _panel.box);
            }
            try {
                s.uiSampler?.rebindSelf?.();
                s.uiSampler?.addExclusion?.(_panel.overlay);
                s.uiSampler?.addExclusion?.(_panel.panelBg);
                s.uiSampler?.addExclusion?.(_panel.box);
                for (const other of stacks) {
                    if (other.bgActor) s.uiSampler?.addExclusion?.(other.bgActor);
                }
                if (_activeSubmenu?.actor) s.uiSampler?.addExclusion?.(_activeSubmenu.actor);
            } catch (_) {}
        }

        const glass = {
            stacks,
            frameId: 0,
            torndown: false,
            tickN: 0,
            wakeUnsub: null,
            _nextPixelPulseUs: 0,
        };
        _panel.glass = glass;
        _invalidateCCGlass(_panel, true);

        if (addGlassWakeListener) {
            glass.wakeUnsub = (damagedActor, reason) => {
                if (glass.torndown || !_panel || _panel.glass !== glass || _closing || !_panel.overlay?.mapped)
                    return;
                if (_CC_SCENE_WAKE_REASONS.has(reason)) {
                    const structuralRebuild = reason !== 'window-moved' && reason !== 'size-change';
                    _invalidateCCGlass(_panel, structuralRebuild);
                    return;
                }
                const nearPanel = !damagedActor ||
                    isActorNearGlass?.(damagedActor, _panel.box) ||
                    isActorNearGlass?.(damagedActor, _panel.panelBg);
                if (nearPanel)
                    _markCCGlassPixelDirty(_panel, damagedActor);
            };
            try {
                addGlassWakeListener(glass.wakeUnsub);
            } catch (_) {
                glass.wakeUnsub = null;
            }
        }

        const [pivX, pivY] = _computeCCStackPivot(_panel, monitor);
        for (const s of stacks) {
            s.bgActor.set_pivot_point(pivX, pivY);
            s.bgActor.translation_x = 0;
            s.bgActor.translation_y = 0;
            s.bgActor.opacity = 0;
            s.bgActor.show();
            s.bgActor.set_scale(1.0, 1.0);
            try {
                _syncStack(s, monitor);
            } catch (_) {}
            s.bgActor.translation_x = 0;
            s.bgActor.translation_y = 0;
            s.bgActor.set_scale(1.0, 1.0);
            s.bgActor.opacity = 0;
        }

        const tick = () => {
            glass.frameId = 0;
            if (glass.torndown || !_panel || _panel.glass !== glass)
                return GLib.SOURCE_REMOVE;
            if (!_panel.overlay.mapped) {
                try {
                    glass.frameId = global.compositor.get_laters().add(
                        Meta.LaterType.BEFORE_REDRAW, tick);
                } catch (_) {
                    glass.frameId = 0;
                }
                return GLib.SOURCE_REMOVE;
            }
            if (!_closing && _panel.panelBg.opacity !== _panel.box.opacity) {
                try {
                    _panel.panelBg.opacity = _panel.box.opacity;
                } catch (_) {}
            }
            const nowUs = GLib.get_monotonic_time();
            const isBoxAnimating = _panelOpening || _closing ||
                (_panel.box && (_panel.box.translation_x !== 0 || _panel.box.translation_y !== 0 ||
                    _panel.box.scale_x !== 1.0 || _panel.box.scale_y !== 1.0)) ||
                glass.stacks.some(s => (s.bgActor?.translation_x || 0) !== 0 ||
                    (s.bgActor?.translation_y || 0) !== 0 ||
                    (s.bgActor?.scale_x ?? 1.0) !== 1.0 ||
                    (s.bgActor?.scale_y ?? 1.0) !== 1.0);
            if (isBoxAnimating) {
                const animMon = Main.layoutManager.primaryMonitor || monitor;
                for (const s of glass.stacks) {
                    try {
                        const tx = s.bgActor?.translation_x || 0;
                        const monX = (animMon?.x ?? 0) + tx;
                        const monY = animMon?.y ?? 0;
                        if (s.mirror && typeof s.mirror.set_position === 'function') {
                            if (s.mirror.x !== -monX || s.mirror.y !== -monY)
                                s.mirror.set_position(-monX, -monY);
                        }
                        if (s.widgetClone && typeof s.widgetClone.set_position === 'function') {
                            if (s.widgetClone.x !== -monX || s.widgetClone.y !== -monY)
                                s.widgetClone.set_position(-monX, -monY);
                        }
                        s.wcm?.setOffset?.(-monX, -monY);
                        s.uiSampler?.sync?.(monX, monY, animMon?.width ?? 1, animMon?.height ?? 1);
                        s.wcm?.sync?.();
                        syncGlassCaptureClip({
                            cloneContainer: s.cloneContainer,
                            effect: s.effect,
                            originX: monX,
                            originY: monY,
                            uiSampler: s.uiSampler,
                            windowCloneManager: s.wcm,
                        });
                        s.effect?.markBackdropDirty?.();
                        queueGlassRedraw(s.liquidBox, s.bgActor);
                    } catch (_) {}
                }
                try {
                    glass.frameId = global.compositor.get_laters().add(
                        Meta.LaterType.BEFORE_REDRAW, tick);
                } catch (_) {
                    glass.frameId = 0;
                }
                return GLib.SOURCE_REMOVE;
            }
            if (!glass._nextPixelPulseUs || nowUs >= glass._nextPixelPulseUs) {
                glass._nextPixelPulseUs = nowUs + _CC_IDLE_PULSE_US;
                for (const s of glass.stacks) {
                    s._structureDirty = true;
                    try {
                        if (glassForceRefresh)
                            glassForceRefresh(s.bgActor, 0);
                        else if (glassMarkDirty)
                            glassMarkDirty(s.bgActor);
                    } catch (_) {}
                }
            }
            let syncedAny = false;
            for (const s of glass.stacks) {
                try {
                    if (_panel.box) {
                        if (s.bgActor.opacity !== _panel.box.opacity) {
                            s.bgActor.opacity = _panel.box.opacity;
                            syncedAny = true;
                        }
                        if (s.bgActor.scale_x !== 1.0 || s.bgActor.scale_y !== 1.0) {
                            s.bgActor.set_scale(1.0, 1.0);
                            syncedAny = true;
                        }
                    }
                    if (s._structureDirty || syncedAny || glass._idleFrames < 2) {
                        _syncStack(s, monitor);
                        syncedAny = true;
                    }
                } catch (e) {
                    reportFrameLoopError(`tahoe-qs-${s.group}`, e);
                }
            }
            glass._idleFrames = syncedAny ? 0 : ((glass._idleFrames || 0) + 1);
            if (glass._idleFrames < 4) {
                try {
                    glass.frameId = global.compositor.get_laters().add(
                        Meta.LaterType.BEFORE_REDRAW, tick);
                } catch (_) {
                    glass.frameId = 0;
                }
            }
            return GLib.SOURCE_REMOVE;
        };
        glass._tick = tick;
        glass.ensureTick = () => {
            glass._idleFrames = 0;
            if (glass.torndown || glass.frameId || !_panel || _panel.glass !== glass)
                return;
            try {
                glass.frameId = global.compositor.get_laters().add(
                    Meta.LaterType.BEFORE_REDRAW, tick);
            } catch (_) {
                glass.frameId = 0;
            }
        };
        glass.ensureTick();
    } catch (e) {
        console.error(`[tahoe-qs] glass failed: ${e}`);
    }
}

function _syncStack(s, monitor) {
    const p = _panel;
    if (!p)
        return;
    if (_panelOpening || _closing || (p.box && p.box.translation_x !== 0) || (p.box && p.box.scale_x !== 1.0))
        return;
    // Callers may hold the monitor the panel was built on; the layout can change since
    monitor = Main.layoutManager.primaryMonitor ?? monitor;
    const monitorX = monitor.x;
    const monitorY = monitor.y;
    const screenW = monitor.width;
    const screenH = monitor.height;

    const [ovX, ovY] = p.overlay.get_transformed_position();
    const bgPosX = monitorX - ovX;
    const bgPosY = monitorY - ovY;
    if (s.bgActor.x !== bgPosX || s.bgActor.y !== bgPosY)
        s.bgActor.set_position(bgPosX, bgPosY);
    if (s.mirror && typeof s.mirror.set_position === 'function') {
        if (s.mirror.x !== -monitorX || s.mirror.y !== -monitorY)
            s.mirror.set_position(-monitorX, -monitorY);
        if (s.mirror.width !== global.stage.width || s.mirror.height !== global.stage.height)
            s.mirror.set_size(global.stage.width, global.stage.height);
    }
    try {
        const extWidgets = Main.extensionManager?.lookup?.('desktop-widgets@r3nhick');
        const widgetLayer = extWidgets?.stateObj?._controller?._layer;
        if (widgetLayer && widgetLayer.visible) {
            if (!s.widgetClone || s.widgetClone.get_source?.() !== widgetLayer) {
                try { s.widgetClone?.destroy?.(); } catch (_) {}
                const wc = new Clutter.Clone({ source: widgetLayer });
                wc.set_size(global.stage.width, global.stage.height);
                wc.set_position(-monitorX, -monitorY);
                if (s.cloneContainer && s.cloneContainer.get_parent() === s.liquidBox)
                    s.liquidBox.insert_child_below(wc, s.cloneContainer);
                else
                    s.liquidBox.add_child(wc);
                s.widgetClone = wc;
            } else {
                if (s.widgetClone.x !== -monitorX || s.widgetClone.y !== -monitorY)
                    s.widgetClone.set_position(-monitorX, -monitorY);
                if (s.widgetClone.width !== global.stage.width || s.widgetClone.height !== global.stage.height)
                    s.widgetClone.set_size(global.stage.width, global.stage.height);
            }
        }
    } catch (_) {}

    const regions = [];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const entry of p.state.regions) {
        if (entry.g !== s.group)
            continue;
        const a = entry.actor;
        if (!a || !a.visible || !a.mapped)
            continue;
        const [ax, ay, w, h] = getTransformedRect(a);
        if (!(w > 0) || !(h > 0) || Number.isNaN(ax) || Number.isNaN(ay))
            continue;


        const mx = s.group === 'backdrop' ? BACKDROP_REGION : GLASS_EXPAND + SHADER_PADDING;
        const my = s.group === 'backdrop' ? BACKDROP_REGION_Y : GLASS_EXPAND + SHADER_PADDING;
        let rx = (ax - monitorX) - mx;
        let ry = (ay - monitorY) - my;
        let rw = w + mx * 2;
        let rh = h + my * 2;



        if (s.group === 'backdrop') {
            let topEdge = 0;
            try {
                topEdge = Math.round(Main.layoutManager.panelBox?.height ?? 34) + 12;
            } catch (_) {
                topEdge = 46;
            }
            if (ry < topEdge) {
                const cut = topEdge - ry;
                ry = topEdge;
                rh -= cut;
                if (!(rh > 0))
                    continue;
            }
        }
        let col;
        try {
            col = entry.colorFn();
        } catch (_) {
            col = SURF_LIGHT;
        }
        regions.push({
            x: rx, y: ry, w: rw, h: rh,
            tintR: col.c[0], tintG: col.c[1], tintB: col.c[2],
            baseStrength: col.a,
        });
        minX = Math.min(minX, rx);
        minY = Math.min(minY, ry);
        maxX = Math.max(maxX, rx + rw);
        maxY = Math.max(maxY, ry + rh);
    }

    if (regions.length === 0) {
        if (s.group !== 'priv' && s.lastRegions && s.grace++ < 12) {
            regions.push(...s.lastRegions);
            ({minX, minY, maxX, maxY} = s.lastBounds);
        } else {
            if (s.bgActor.visible)
                s.bgActor.hide();
            if (s.group === 'priv')
                s.bgActor.opacity = 0;
            s.lastRegions = null;
            s.grace = 0;
            return;
        }
    } else {
        s.lastRegions = regions;
        s.lastBounds = {minX, minY, maxX, maxY};
        s.grace = 0;
    }

    const clip = [minX - CLIP_PADDING, minY - CLIP_PADDING,
        (maxX - minX) + CLIP_PADDING * 2, (maxY - minY) + CLIP_PADDING * 2];
    if (!s.clip || s.clip[0] !== clip[0] || s.clip[1] !== clip[1] ||
        s.clip[2] !== clip[2] || s.clip[3] !== clip[3]) {
        s.clip = clip;
        setClipIfChanged(s.bgActor, clip[0], clip[1], clip[2], clip[3]);
    }

    if (!s.bgActor.visible)
        s.bgActor.show();
    if (!_panelOpening && !_closing && s.bgActor.opacity !== p.box.opacity) {
        s.bgActor.opacity = p.box.opacity;
    }
    if (s.group !== 'backdrop') {
        if (!_ccStylingLoaded) _loadCCStyling();
        if (s._appliedCcBlur !== _ccStyling.blur || s._appliedCcTint !== _ccStyling.tint) {
            s.effect.setBlurRadius?.(_ccStyling.blur);
            s.effect.setTintColor?.(0.0, 0.0, 0.0);
            s.effect.setTintStrength?.(_ccStyling.tint / 100.0);
            s._appliedCcBlur = _ccStyling.blur;
            s._appliedCcTint = _ccStyling.tint;
        }
    }
    if (!s._groupUniformsInit) {
        s._groupUniformsInit = true;
        if (s.group === 'card') {
            if (typeof s.effect.setShapeType === 'function')
                s.effect.setShapeType(0.0);
            else if (typeof s.effect._setFloat === 'function')
                s.effect._setFloat('shape_type', 0.0);
            s.effect.setCornerRadius(24);
        } else if (s.group === 'backdrop') {
            s.effect.setCornerRadius(28);
            try {
                s.effect._setFloat('edge_smoothing', BACKDROP_PAD);
                s.effect._setFloat('displacement_scale', 0);
                s.effect._setFloat('surface_light_enabled', 0.0);
                s.effect.setBlurRadius(BACKDROP_BLUR);
            } catch (_) {}
        }
    }
    let colorH = 0;
    for (const r of regions) {
        colorH = (Math.imul(colorH, 31) + Math.round((r.tintR * 13 + r.tintG * 17 + r.tintB * 19 + r.baseStrength * 29) * 100)) | 0;
    }
    const extraH = (((clip[0] || 0) * 73856093) ^ ((clip[1] || 0) * 19349663) ^
        ((clip[2] || 0) * 83492791) ^ ((clip[3] || 0) * 2654435761) ^ (regions.length * 49979687) ^ colorH) | 0;
    if (s._lastExtraH !== extraH || s._lastRegionCount !== regions.length) {
        s._lastExtraH = extraH;
        s._lastRegionCount = regions.length;
        s._structureDirty = true;
        s.effect.setGlassRegions(regions);
    }
    if (!s.screen || s.screen[0] !== screenW || s.screen[1] !== screenH) {
        s.screen = [screenW, screenH];
        s._structureDirty = true;
        s.effect.setResolution(screenW, screenH);
        s.liquidBox.set_position(0, 0);
        s.liquidBox.set_size(screenW, screenH);
    }
    ensureGlassAllocated(s.bgActor);





    const isAnimating = (p.box?.translation_x !== 0) || (p.box?.scale_x !== 1.0) || _closing;
    let doHeavy = true;
    if (isAnimating) {
        doHeavy = false;
    } else if (s._structureDirty) {
        doHeavy = true;
    } else {
        try {
            doHeavy = glassRefreshDue ? glassRefreshDue(s.bgActor, extraH) : true;
        } catch (_) {
            doHeavy = true;
        }
    }
    if (!doHeavy)
        return;
    const needStruct = !s._syncedOnce || s._structureDirty ||
        (glassNeedsStructureSync ? glassNeedsStructureSync(s.bgActor) : true);
    s._structureDirty = false;
    s._syncedOnce = true;
    if (needStruct) {
        s.wcm.setOffset(-monitorX, -monitorY);
        syncGlassCaptureClip({
            cloneContainer: s.cloneContainer,
            effect: s.effect,
            originX: monitorX,
            originY: monitorY,
            uiSampler: s.uiSampler,
            windowCloneManager: s.wcm,
        });
        s.uiSampler.refresh();
        s.uiSampler.sync(monitorX, monitorY, screenW, screenH);
        s.wcm.sync();
    }
    try {
        s.effect?.markBackdropDirty?.();
        queueGlassRedraw(s.liquidBox, s.bgActor);
        glassRefreshDone(s.bgActor, extraH);
    } catch (_) {}
}

function _destroyGlass() {
    const g = _panel?.glass;
    if (_panel)
        _panel.glass = null;
    if (!g)
        return;
    g.torndown = true;
    if (g.wakeUnsub) {
        try {
            removeGlassWakeListener?.(g.wakeUnsub);
        } catch (_) {}
        g.wakeUnsub = null;
    }
    if (g.frameId) {
        try {
            global.compositor.get_laters().remove(g.frameId);
        } catch (_) {

        }
        g.frameId = 0;
    }
    for (const s of g.stacks) {
        try {
            s.effect?.cleanup?.();
        } catch (_) {

        }
        try {
            s.uiSampler?.destroy?.();
        } catch (_) {

        }
        try {
            s.wcm?.destroy?.();
        } catch (_) {

        }
        try {
            s.bgActor?.destroy?.();
        } catch (_) {

        }
    }
}


function _teardownPanel(p) {
    if (!p)
        return;
    if (_cachedPanel === p)
        _cachedPanel = null;
    const {overlay, state} = p;
    _panel = null;
    globalThis._tahoeQSPanel = null;
    _closing = false;
    _panelOpening = false;
    globalThis._tahoeQSOpen = false;


    _editMode = false;
    if (_editBadgeTimer) {
        try {
            GLib.source_remove(_editBadgeTimer);
        } catch (_) {}
        _editBadgeTimer = 0;
    }
    for (const b of _editBadges) {
        try {
            b.destroy();
        } catch (_) {}
    }
    _editBadges = [];
    _editBadgeSig = '';
    try {
        import('./tahoeQSEdit.js').then(m => m.closeEditMenu()).catch(() => {});
    } catch (_) {}
    try {
        state.inkUnwatch?.();
    } catch (_) {}
    try {
        notePanelRect(null);
    } catch (_) {}
    try {
        state.control?.close?.();
    } catch (_) {}
    if (state.mprisTimer) {
        try {
            GLib.source_remove(state.mprisTimer);
        } catch (_) {}
    }
    if (state.privTimer) {
        try {
            GLib.source_remove(state.privTimer);
        } catch (_) {}
    }
    try {
        if (state.camMon && state.camId)
            state.camMon.disconnect(state.camId);
    } catch (_) {}
    try {
        if (state.shareInd && state.shareId)
            state.shareInd.disconnect(state.shareId);
    } catch (_) {}
    try {
        if (state.brightScale && state.brightScaleId) {
            state.brightScale.disconnect(state.brightScaleId);
            state.brightScaleId = 0;
        }
    } catch (_) {}
    try {
        if (state.screen && state.screenPropId) {
            state.screen.disconnect(state.screenPropId);
            state.screenPropId = 0;
        }
    } catch (_) {}
    _destroyGlass();
    try {
        overlay.destroy();
    } catch (_) {}
}

function _computeCCStackPivot(p, monitor) {
    const monW = Math.max(1, monitor?.width || 1920);
    const monH = Math.max(1, monitor?.height || 1080);
    const monX = monitor?.x || 0;
    const monY = monitor?.y || 0;
    const box = p?.box;
    if (!box)
        return [0.5, 0.5];
    const bw = box.width || PANEL_W;
    let bh = box.height || 0;
    if (bh <= 0) {
        try {
            bh = box.get_preferred_height(bw)[1] || 500;
        } catch (_) {
            bh = 500;
        }
    }
    const cx = (box.x - monX) + bw * 0.5;
    const cy = (box.y - monY) + bh * 0.5;
    return [
        Math.max(0.0, Math.min(1.0, cx / monW)),
        Math.max(0.0, Math.min(1.0, cy / monH)),
    ];
}

function _hidePanel(p) {
    if (!p)
        return;
    if (p.state?.privTimer) {
        try { GLib.source_remove(p.state.privTimer); } catch (_) {}
        p.state.privTimer = 0;
    }
    if (p.glass?.frameId) {
        try {
            global.compositor.get_laters().remove(p.glass.frameId);
        } catch (_) {}
        p.glass.frameId = 0;
    }
    _panel = null;
    globalThis._tahoeQSPanel = null;
    _closing = false;
    _panelOpening = false;
    globalThis._tahoeQSOpen = false;
    _cachedPanel = p;
    try {
        p.overlay.hide();
        p.box.hide();
        p.panelBg.hide();
        if (p.glass?.stacks) {
            for (const s of p.glass.stacks) {
                try { s.bgActor?.hide(); } catch (_) {}
            }
        }
    } catch (_) {}
}

function _finishCCPanelOpen(p) {
    _panelOpening = false;
    if (!p)
        return;
    if (p.box) {
        p.box.translation_x = 0;
        p.box.translation_y = 0;
        p.box.scale_x = 1.0;
        p.box.scale_y = 1.0;
        p.box.opacity = 255;
    }
    if (p.panelBg) {
        p.panelBg.translation_x = 0;
        p.panelBg.translation_y = 0;
        p.panelBg.scale_x = 1.0;
        p.panelBg.scale_y = 1.0;
        p.panelBg.opacity = 255;
    }
    if (p.glass?.stacks) {
        _invalidateCCGlass(p, true);
        p.glass.ensureTick?.();
        const mon = Main.layoutManager.primaryMonitor;
        for (const s of p.glass.stacks) {
            try {
                s.bgActor.translation_x = 0;
                s.bgActor.translation_y = 0;
                s.bgActor.scale_x = 1.0;
                s.bgActor.scale_y = 1.0;
                s.bgActor.opacity = 255;
                if (mon) _syncStack(s, mon);
            } catch (_) {}
        }
    }
}

function _restorePanel(p) {
    _panel = p;
    globalThis._tahoeQSPanel = _panel;
    _cachedPanel = null;
    _closing = false;
    _panelOpening = true;
    // A panel built ahead and closed before its turn is still see-through
    p.overlay.opacity = 255;
    p.overlay.reactive = true;
    _applyHidden(p.state);

    const monitor = Main.layoutManager.primaryMonitor;
    const panelH = Main.layoutManager.panelBox?.height ?? 32;
    const W = PANEL_W;
    const slideOffset = PANEL_W + 30;
    const X = monitor.x + monitor.width - W - 4;
    const Y = monitor.y + panelH - 2;

    try {
        p.overlay.set_clip(monitor.x, monitor.y, monitor.width, monitor.height);
        p.overlay.set_size(global.stage.width, global.stage.height);
        p.panelBg.set_position(X, Y);
        p.box.set_position(X, Y);

        if (p.overlay.get_parent() !== Main.layoutManager.uiGroup) {
            Main.layoutManager.uiGroup.add_child(p.overlay);
        }
        try {
            Main.layoutManager.uiGroup.set_child_below_sibling(p.overlay, Main.layoutManager.panelBox);
        } catch (_) {}
        for (const child of Main.layoutManager.uiGroup.get_children()) {
            if (child && (child.has_style_class_name?.('corner-decoration') || child.name?.includes('corner'))) {
                try { Main.layoutManager.uiGroup.set_child_above_sibling(child, p.overlay); } catch (_) {}
            }
        }

        p.overlay.show();
        p.panelBg.show();
        p.box.show();

        p.box.remove_all_transitions();
        p.panelBg.remove_all_transitions();

        // Refresh all cached glass stacks at settled coordinates before sliding in so
        // buttons and backdrop never flash stale blur from an earlier desktop state.
        if (p.glass?.stacks) {
            _panelOpening = false;
            try { _privacySync(); } catch (_) {}
            p.box.translation_x = 0;
            p.panelBg.translation_x = 0;
            _invalidateCCGlass(p, false);
            for (const s of p.glass.stacks) {
                try {
                    s.bgActor.show();
                    s.bgActor.remove_all_transitions();
                    s.bgActor.translation_x = slideOffset;
                    s.bgActor.opacity = 0;
                    if (monitor) _syncStack(s, monitor);
                } catch (_) {}
            }
            _panelOpening = true;
            p.glass.ensureTick?.();
        }

        p.box.set_pivot_point(0.5, 0.5);
        p.box.translation_x = 0;
        p.box.translation_y = 0;
        p.box.scale_x = 1.0;
        p.box.scale_y = 1.0;
        p.box.opacity = 0;
        p.panelBg.set_pivot_point(0.5, 0.5);
        p.panelBg.translation_x = 0;
        p.panelBg.translation_y = 0;
        p.panelBg.scale_x = 1.0;
        p.panelBg.scale_y = 1.0;
        p.panelBg.opacity = 0;

        if (p.glass?.stacks) {
            const [pivX, pivY] = _computeCCStackPivot(p, monitor);
            for (const s of p.glass.stacks) {
                try {
                    s.bgActor.remove_all_transitions();
                    s.bgActor.set_pivot_point(pivX, pivY);
                    s.bgActor.translation_x = 0;
                    s.bgActor.translation_y = 0;
                    s.bgActor.scale_x = 1.0;
                    s.bgActor.scale_y = 1.0;
                    s.bgActor.opacity = 0;
                } catch (_) {}
            }
            p.glass.ensureTick?.();
        }

        const startCCReveal = () => {
            if (_panel !== p || _closing)
                return GLib.SOURCE_REMOVE;
            if (p.glass?.stacks) {
                for (const s of p.glass.stacks) {
                    if (s.group === 'priv' && !p.priv?.btn?.visible) {
                        try { s.bgActor.hide(); s.bgActor.opacity = 0; } catch (_) {}
                        continue;
                    }
                    try {
                        s.bgActor.ease({
                            translation_x: 0,
                            translation_y: 0,
                            scale_x: 1.0,
                            scale_y: 1.0,
                            opacity: 255,
                            duration: OPEN_MS,
                            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                        });
                    } catch (_) {}
                }
                p.glass.ensureTick?.();
            }
            try {
                p.box.ease({
                    translation_x: 0,
                    translation_y: 0,
                    scale_x: 1.0,
                    scale_y: 1.0,
                    opacity: 255,
                    duration: OPEN_MS,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: () => _finishCCPanelOpen(p),
                });
                p.panelBg.ease({
                    translation_x: 0,
                    translation_y: 0,
                    scale_x: 1.0,
                    scale_y: 1.0,
                    opacity: 255,
                    duration: OPEN_MS,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            } catch (_) {}
            return GLib.SOURCE_REMOVE;
        };

        try {
            global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, startCCReveal);
        } catch (_) {
            startCCReveal();
        }

        // after the opening
        GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, 420, () => {
            if (!_panel || _closing || _panel !== p)
                return GLib.SOURCE_REMOVE;
            try { p.state?.readBrightness?.(); } catch (_) {}
            try { _refreshPowerMode(p.mode || p.air); } catch (_) {}
            try { _refreshWifi(p.wifi); } catch (_) {}
            try { _refreshBt(p.bt); } catch (_) {}
            try { _refreshFocus(p.focus); } catch (_) {}
            try { _refreshDarkCircle(p.dark); } catch (_) {}
            try {
                _privacySync();
                _privacyMicSync();
                _privacyCamPoll();
                _ensurePrivacyTimer(p.state);
            } catch (_) {}
            return GLib.SOURCE_REMOVE;
        });
    } catch (e) {
        console.error('[tahoe-qs] restore failed:', e);
        _teardownPanel(p);
        _buildPanel();
    }
}

function _closePanel(immediate = false) {
    if (_editMode)
        _setEditMode(false);
    _closeActiveSubmenu();
    if (!_panel || _closing)
        return;
    const p = _panel;
    if (immediate) {
        _hidePanel(p);
        return;
    }
    _closing = true;
    _panelOpening = false;
    globalThis._tahoeQSOpen = false;

    const mon = Main.layoutManager.primaryMonitor;
    if (p.glass?.stacks) {
        const [pivX, pivY] = _computeCCStackPivot(p, mon);
        for (const s of p.glass.stacks) {
            try {
                s.bgActor.remove_all_transitions();
                s.bgActor.set_pivot_point(pivX, pivY);
                s.bgActor.ease({
                    translation_x: 0,
                    translation_y: 0,
                    scale_x: 1.0,
                    scale_y: 1.0,
                    opacity: 0,
                    duration: CLOSE_MS,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            } catch (_) {}
        }
        p.glass.ensureTick?.();
    }

    try {
        p.box.remove_all_transitions();
        p.panelBg.remove_all_transitions();
        p.box.set_pivot_point(0.5, 0.5);
        p.panelBg.set_pivot_point(0.5, 0.5);
        p.box.scale_x = 1.0;
        p.box.scale_y = 1.0;
        p.panelBg.scale_x = 1.0;
        p.panelBg.scale_y = 1.0;

        p.panelBg.ease({
            translation_x: 0,
            translation_y: 0,
            scale_x: 1.0,
            scale_y: 1.0,
            opacity: 0,
            duration: CLOSE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
        p.box.ease({
            translation_x: 0,
            translation_y: 0,
            scale_x: 1.0,
            scale_y: 1.0,
            opacity: 0,
            duration: CLOSE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                _hidePanel(p);
            },
        });
    } catch (_) {
        _hidePanel(p);
    }
}

export function closePanel(immediate = false) {
    _closePanel(immediate);
}
globalThis._tahoeQSClose = _closePanel;

let _finishPrewarm = null;
// A new theme drops the styles of the hidden panel, and the next opening would
// work them all out in its first frame. They are renewed while nothing moves.
let _rewarmId = 0;
let _rewarmHooked = false;
function _rewarmOnThemeChange() {
    if (_rewarmHooked)
        return;
    _rewarmHooked = true;
    St.ThemeContext.get_for_stage(global.stage).connect('changed', () => {
        if (_rewarmId)
            GLib.source_remove(_rewarmId);
        _rewarmId = GLib.timeout_add(GLib.PRIORITY_LOW, 1200, () => {
            _rewarmId = 0;
            const p = _cachedPanel;
            if (_panel || !p || p.overlay?.visible)
                return GLib.SOURCE_REMOVE;
            try {
                p.overlay.opacity = 0;
                for (const a of [p.overlay, p.panelBg, p.box])
                    a.show();
                for (const a of [p.box, p.panelBg, p.overlay])
                    a.hide();
                p.overlay.opacity = 255;
            } catch (_) {}
            return GLib.SOURCE_REMOVE;
        });
    });
}

export function ensurePrewarmed() {
    _rewarmOnThemeChange();
    if (_panel || _cachedPanel) return;
    try {
        _buildPanel();
        if (_panel) {
            const built = _panel;
            built.overlay.opacity = 0;
            built.overlay.reactive = false;
            // Opening the panel before this has run finishes it at once
            _finishPrewarm = () => {
                _finishPrewarm = null;
                if (_panel === built && !_closing) {
                    _hidePanel(built);
                    built.overlay.opacity = 255;
                    built.overlay.reactive = true;
                }
            };
            GLib.timeout_add(GLib.PRIORITY_LOW, 32, () => {
                _finishPrewarm?.();
                return GLib.SOURCE_REMOVE;
            });
        }
    } catch (e) {
        console.warn('[tahoe-qs] ensurePrewarmed error:', e);
    }
}
globalThis._tahoeCCEnsurePrewarmed = ensurePrewarmed;

function _openPanel() {
    _finishPrewarm?.();
    if (_activeSubmenu) {
        _closeActiveSubmenu();
    }
    if (_panel) {
        if (_closing) {
            _teardownPanel(_panel);
        } else {
            _closePanel();
            return;
        }
    }

    if (typeof globalThis._macCloseAllCenters === 'function') {
        globalThis._macCloseAllCenters('qs');
    } else {
        try { globalThis._tahoeNCClose?.(true); } catch (_) {}
        try { globalThis._tahoeNotificationCenterClose?.(); } catch (_) {}
        try { globalThis._macSpotlightGlobalInstance?.close?.(true); } catch (_) {}
        try { globalThis._macClipboardGlobalInstance?.close?.(true); } catch (_) {}
        try { Main.panel?.menuManager?.activeMenu?.close?.(1); } catch (_) {}
    }
    try { globalThis._hideTahoeOSD?.(); } catch (_) {}
    globalThis._tahoeQSOpen = true;
    try {
        const bms = Main.extensionManager.lookup('blur-my-shell@aunetx')?.stateObj;
        if (bms?._menubar_controller?._notifCenterOpen) {
            bms._menubar_controller._toggleNotificationCenter();
        }
    } catch (_) {}
    try {
        import('./tahoeNotifications.js').then(mod => {
            try { mod.closeNC?.(true); } catch (_) {}
        }).catch(() => {});
        import('./tahoeNotificationCenter.js').then(mod => {
            try { mod.closeNC?.(); } catch (_) {}
        }).catch(() => {});
    } catch (_) {}

    if (_cachedPanel && !_cachedPanel.box?.is_finalized?.() && !_cachedPanel.overlay?.is_finalized?.()) {
        _restorePanel(_cachedPanel);
        return;
    }

    _buildPanel();
}



export function togglePanel() {
    try {
        _openPanel();
    } catch (e) {
        console.error(`[tahoe-qs] toggle failed: ${e}`);
    }
}
globalThis._tahoeQSToggle = togglePanel;


export function isPanelOpen() {
    try {
        return !!_panel && !_closing;
    } catch (_) {
        return false;
    }
}


export function getQSPanelBox() {
    try {
        return _panel?.box ?? null;
    } catch (_) {
        return null;
    }
}


export function getQSOverlay() {
    try {
        return _panel?.overlay ?? null;
    } catch (_) {
        return null;
    }
}






// Which tiles are shown, and where, survives a restart
const _layoutPath = () => GLib.build_filenamev(
    [GLib.get_user_config_dir(), 'mac-styling', 'control-center-layout.json']);

function _saveLayout() {
    const st = _panel?.state;
    if (!st?.homes)
        return;
    try {
        const names = Object.entries(st.homes);
        const out = {};
        for (const u of st.units) {
            const parent = u.actor.get_parent();
            const home = names.find(([, a]) => a === parent)?.[0];
            if (home) {
                out[u.id] = {home, index: parent.get_children().indexOf(u.actor),
                    wide: !!u.wide, hidden: !!u.hidden};
            }
        }
        const path = _layoutPath();
        GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755);
        GLib.file_set_contents(path, JSON.stringify(out, null, 1));
    } catch (e) {
        console.warn('[tahoe-qs] layout not saved:', e);
    }
}

function _loadLayout(st) {
    try {
        const path = _layoutPath();
        if (GLib.file_test(path, GLib.FileTest.EXISTS)) {
            const saved = JSON.parse(new TextDecoder().decode(GLib.file_get_contents(path)[1]));
            const units = st.units.filter(u => st.homes[saved[u.id]?.home])
                .sort((a, b) => saved[a.id].index - saved[b.id].index);
            for (const u of units)
                u.actor.get_parent()?.remove_child(u.actor);
            for (const u of units) {
                const {home, index, wide, hidden} = saved[u.id];
                const parent = st.homes[home];
                parent.insert_child_at_index(u.actor, Math.min(index, parent.get_n_children()));
                if (!!wide !== !!u.wide)
                    u.actor.set_width(wide ? PANEL_W - PAD * 2 : u.kind === 'card' ? COL_W : -1);
                Object.assign(u, {wide: !!wide, hidden: !!hidden, home: parent});
            }
        }
    } catch (e) {
        console.warn('[tahoe-qs] layout not read:', e);
    }
    _applyHidden(st);
}

function _applyHidden(st) {
    for (const u of st.units) {
        if (u.hidden)
            u.actor.visible = false;
    }
}

// The tiles taken off the panel, offered back under the "Done" button
let _editGallery = null;
function _syncGallery() {
    _editGallery?.destroy();
    _editGallery = null;
    const p = _panel;
    const off = p?.state.units.filter(u => u.hidden) ?? [];
    if (!_editMode || !off.length)
        return;
    const names = new Map(_editCatalog().map(c => [c.id, c.title]));
    names.set('logout', t('stage_manager', 'Stage Manager'));
    const [ox, oy] = p.overlay.get_transformed_position();
    const [bx] = p.box.get_transformed_position();
    const [, ey] = p.state.edit.get_transformed_position();
    const list = new St.BoxLayout({
        style_class: 'tahoe-qs-gallery', orientation: Clutter.Orientation.VERTICAL, reactive: true, width: PANEL_W - PAD * 2,
    });
    for (const u of off) {
        const row = new St.Button({
            style_class: 'tahoe-qs-gallery-item', reactive: true, can_focus: true,
            x_expand: true, label: `+  ${names.get(u.id) ?? u.id}`,
        });
        row.get_child?.()?.set?.({x_align: Clutter.ActorAlign.START});
        row.connect('clicked', () => {
            u.hidden = false;
            u.actor.visible = true;
            _saveLayout();
            _syncCapsuleRadii();
            _syncEditBadges();
        });
        list.add_child(row);
    }
    p.overlay.add_child(list);
    list.set_position(Math.round(bx - ox + PAD), Math.round(ey - oy + EDIT_H + COLGAP));
    _editGallery = list;
}

function _editCatalog() {
    const g = (() => { try { return _gicons(); } catch (_) { return {}; } })();
    return [
        {id: 'wifi', title: t('wifi', 'Wi-Fi'), icon: 'network-wireless-symbolic', category: 'connectivity'},
        {id: 'bt', title: t('bluetooth', 'Bluetooth'), icon: 'bluetooth-active-symbolic', category: 'connectivity'},
        {id: 'air', title: t('power_mode_short', 'Режим'), icon: 'power-profile-performance-symbolic', category: 'connectivity'},
        {id: 'focus', title: t('focus', 'Зосередження'), gicon: g.focus, icon: 'weather-clear-night-symbolic', category: 'focus'},
        {id: 'display', title: t('display', 'Дисплей'), icon: 'display-brightness-symbolic', category: 'display'},
        {id: 'dark', title: t('dark_mode', 'Темний режим'), gicon: g.theme, icon: 'weather-clear-night-symbolic', category: 'display'},
        {id: 'sound', title: t('sound', 'Звук'), icon: 'audio-volume-high-symbolic', category: 'sounds'},
        {id: 'music', title: t('now_playing', 'Зараз відтворюється'), icon: 'multimedia-player-symbolic', category: 'nowplaying'},
        {id: 'lock', title: t('lock_screen', 'Замкнути екран'), gicon: g.lock, icon: 'system-lock-screen-symbolic', category: 'lockscreen'},
        {id: 'stagemanager', title: t('stage_manager', 'Stage Manager'), gicon: g.logout, icon: 'view-grid-symbolic', category: 'shortcuts'},
        {id: 'shot', title: t('screenshot', 'Знімок екрана'), gicon: g.shot, icon: 'camera-photo-symbolic', category: 'screenshot'},
        {id: 'settings', title: t('settings', 'Параметри'), icon: 'preferences-system-symbolic', category: 'desktop'},
    ];
}

function _editResizable(u) {
    return u.kind === 'pill' || u.kind === 'card' || u.kind === 'music';
}

function _editResize(u) {
    const p = _panel;
    if (!p || !u)
        return;
    try {
        const cur = u.actor.get_parent();
        if (u.wide) {

            cur?.remove_child(u.actor);
            u.home.add_child(u.actor);
            u.actor.set_width(u.id === 'focus' ? COL_W : (u.kind === 'card' ? COL_W : -1));
            u.wide = false;
        } else {

            cur?.remove_child(u.actor);
            const idx = p.box.get_children().indexOf(p.state.editRow);
            p.box.insert_child_at_index(u.actor, idx < 0 ? p.box.get_children().length : idx);
            u.actor.set_width(PANEL_W - PAD * 2);
            u.wide = true;
        }
        _saveLayout();
        _syncCapsuleRadii();
        _syncEditBadges();
    } catch (e) {
        console.log(`[tahoe-qse] resize failed: ${e}`);
    }
}

function _editRemove(u) {
    if (!u)
        return;
    try {
        u.actor.visible = false;
        u.hidden = true;
        _saveLayout();
    } catch (_) {   }
    _syncEditBadges();
}


function _editPlaceAt(unit, mx, my) {
    const p = _panel;
    if (!p || !unit)
        return false;
    const a = unit.actor;

    let ox = 0, oy = 0, bx = 0, by = 0, bw = 0, bh = 0;
    try {
        [ox, oy] = p.overlay.get_transformed_position();
        [bx, by] = p.box.get_transformed_position();
        bw = p.box.width;
        bh = p.box.height;
    } catch (_) {
        return false;
    }
    if (mx < bx || mx > bx + bw || my < by || my > by + bh)
        return false;
    let target = null, tAfter = false;
    for (const u of p.state.units) {
        if (u === unit || u === unit.unit || !u.actor.visible || !u.actor.mapped)
            continue;
        try {
            const [tx, ty] = u.actor.get_transformed_position();
            const tw = u.actor.width, th = u.actor.height;
            if (mx >= tx && mx <= tx + tw && my >= ty && my <= ty + th) {
                target = u;
                tAfter = my > ty + th / 2;
                break;
            }
        } catch (_) {   }
    }
    try {
        if (target) {
            const par = target.actor.get_parent();
            const idx = par.get_children().indexOf(target.actor);
            if (a.get_parent())
                a.get_parent().remove_child(a);
            par.insert_child_at_index(a, idx + (tAfter ? 1 : 0));
            unit.home = par;
        } else {

            if (a.get_parent())
                a.get_parent().remove_child(a);
            if (unit.wide || unit.kind === 'card') {
                const idx = p.box.get_children().indexOf(p.state.editRow);
                p.box.insert_child_at_index(a, idx < 0 ? p.box.get_children().length : idx);
                a.set_width(PANEL_W - PAD * 2);
                unit.wide = true;
                unit.home = p.box;
            } else {
                const midX = bx + bw / 2;
                const col = mx < midX ? p.state.leftCol : p.state.rightCol;
                col.add_child(a);
                a.set_width(-1);
                unit.home = col;
                unit.wide = false;
            }
        }
        a.visible = true;
        unit.hidden = false;
        _saveLayout();
        _syncCapsuleRadii();
        return true;
    } catch (e) {
        console.log(`[tahoe-qse] place failed: ${e}`);
        return false;
    }
}


export function tryDropControl(ctrl, mx, my) {
    const p = _panel;
    if (!p || !ctrl)
        return false;
    const unit = p.state.units?.find(u => u.id === ctrl.id);
    if (!unit)
        return false;
    const ok = _editPlaceAt(unit, mx, my);
    if (ok) {
        _setEditMode(true);
        _syncEditBadges();
    }
    return ok;
}


function _editPress(u, ev) {
    if (!_editMode)
        return Clutter.EVENT_PROPAGATE;
    const p = _panel;
    if (!p || !u.actor.visible)
        return Clutter.EVENT_PROPAGATE;
    const [sx, sy] = ev.get_coords();
    let moved = false;
    let cMotion = 0, cRelease = 0;

    const finish = () => {
        try { global.stage.disconnect(cMotion); } catch (_) {}
        try { global.stage.disconnect(cRelease); } catch (_) {}
        try {
            u.actor.translation_x = 0;
            u.actor.translation_y = 0;
            u.actor.opacity = 255;
        } catch (_) {   }
    };

    cMotion = global.stage.connect('captured-event', (_s, mev) => {
        if (mev.type() !== Clutter.EventType.MOTION)
            return Clutter.EVENT_PROPAGATE;
        const [mx, my] = mev.get_coords();
        if (!moved) {
            if (Math.abs(mx - sx) + Math.abs(my - sy) < 8)
                return Clutter.EVENT_PROPAGATE;
            moved = true;
        }
        try {
            const [ax, ay] = u.actor.get_transformed_position();
            u.actor.translation_x = mx - sx;
            u.actor.translation_y = my - sy;
            void ax; void ay;
            u.actor.opacity = 200;
        } catch (_) {   }
        return Clutter.EVENT_STOP;
    });

    cRelease = global.stage.connect('captured-event', (_s, rev) => {
        if (rev.type() !== Clutter.EventType.BUTTON_RELEASE)
            return Clutter.EVENT_PROPAGATE;
        const [mx, my] = rev.get_coords();
        const wasDrag = moved;
        finish();
        if (wasDrag) {
            _editPlaceAt(u, mx, my);
            _syncEditBadges();
        }
        return Clutter.EVENT_STOP;
    });

    return Clutter.EVENT_STOP;
}


let _editBadges = [];
let _editBadgeTimer = 0;
let _editBadgeSig = '';

function _syncEditBadges() {
    const p = _panel;

    let sig = '';
    if (_editMode && p) {
        try {
            const [ox, oy] = p.overlay.get_transformed_position();
            for (const u of p.state.units ?? []) {
                if (!u.actor.visible || !u.actor.mapped)
                    continue;
                const [ux, uy] = u.actor.get_transformed_position();
                sig += `${u.id}:${Math.round(ux - ox)},${Math.round(uy - oy)}|`;
            }
        } catch (_) { sig = ''; }
        if (sig && sig === _editBadgeSig)
            return;
    }
    _editBadgeSig = sig;
    for (const b of _editBadges) {
        try { b.destroy(); } catch (_) {   }
    }
    _editBadges = [];
    _syncGallery();
    if (!_editMode || !p)
        return;
    let ox = 0, oy = 0;
    try {
        [ox, oy] = p.overlay.get_transformed_position();
    } catch (_) { return; }
    const mk = (glyph, cb) => {
        const b = new St.Button({
            style_class: 'tahoe-qs-editbadge',
            reactive: true, can_focus: true,
            label: glyph,
        });
        b.connect('clicked', cb);
        p.overlay.add_child(b);
        _editBadges.push(b);
        return b;
    };
    for (const u of p.state.units ?? []) {
        try {
            if (!u.actor.visible || !u.actor.mapped)
                continue;
            const [ux, uy] = u.actor.get_transformed_position();
            const bx = ux - ox - 7;
            const by = uy - oy - 7;
            const rm = mk('−', () => { _editRemove(u); });
            rm.set_position(bx, by);
            if (_editResizable(u)) {
                const rz = mk('⇄', () => { _editResize(u); });
                rz.set_position(bx + u.actor.width - 6, by + u.actor.height - 6);
                rz.add_style_class_name('tahoe-qs-editbadge-resize');
            }
        } catch (_) {   }
    }
}

function _setEditMode(on) {
    const prev = _editMode;
    _editMode = !!on;
    if (_panel?.state.edit) {
        _panel.state.edit.label = _editMode
            ? t('done', 'Готово') : t('edit_controls', 'Редагувати елементи керування');
    }
    _syncEditBadges();
    if (_editMode) {

        for (const ms of [160, 420]) {
            try {
                GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                    if (_editMode)
                        _syncEditBadges();
                    return GLib.SOURCE_REMOVE;
                });
            } catch (_) {   }
        }

        if (!_editBadgeTimer) {
            try {
                _editBadgeTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
                    if (!_editMode) {
                        _editBadgeTimer = 0;
                        return GLib.SOURCE_REMOVE;
                    }
                    _syncEditBadges();
                    return GLib.SOURCE_CONTINUE;
                });
            } catch (_) {   }
        }
    } else if (prev && _editBadgeTimer) {
        try {
            GLib.source_remove(_editBadgeTimer);
        } catch (_) {   }
        _editBadgeTimer = 0;
    }
}

export function isEditMode() {
    return _editMode;
}


export function enable(settings, gettextFunc) {
    if (_enabled)
        return;
    _settings = settings;
    if (typeof gettextFunc === 'function')
        _ = (m) => gettextFunc(m) || m;
    else
        _ = (m) => m;
    try {
        if (_settings && _settings.settings_schema && _settings.settings_schema.has_key('tahoe-quick-settings')) {
            if (!_settings.get_boolean('tahoe-quick-settings'))
                return;
        }
    } catch (_) {}
    _enabled = true;
    try {
        const menu = Main.panel?.statusArea?.quickSettings?.menu;
        if (!menu)
            return;
        _origOpen = menu.open;
        _origClose = menu.close;
        _origToggle = menu.toggle;
        menu.open = _ourOpen = () => {
            _openPanel();
            return true;
        };
        menu.close = () => {
            _closePanel();
            return true;
        };
        menu.toggle = () => {
            togglePanel();
            return true;
        };
        try {
            _monitorsChangedId = Main.layoutManager.connect('monitors-changed', () => {
                if (_panel) {
                    _closePanel(true);
                }
            });
        } catch (_) {}
    } catch (_) {

    }
}

export function disable() {
    _enabled = false;
    if (_monitorsChangedId) {
        try { Main.layoutManager.disconnect(_monitorsChangedId); } catch (_) {}
        _monitorsChangedId = 0;
    }
    try {
        const menu = Main.panel?.statusArea?.quickSettings?.menu;
        // only what is ours: extensions are not always switched off in reverse order
        if (menu && menu.open === _ourOpen) {
            if (_origOpen) {
                menu.open = _origOpen;
                _origOpen = null;
            }
            if (_origClose) {
                menu.close = _origClose;
                _origClose = null;
            }
            if (_origToggle) {
                menu.toggle = _origToggle;
                _origToggle = null;
            } else {
                delete menu.toggle;
            }
        }
    } catch (_) {

    }
    _closePanel();
    if (_cachedPanel) {
        _teardownPanel(_cachedPanel);
        _cachedPanel = null;
    }
    _settings = null;
    _ = (m) => m;
}
