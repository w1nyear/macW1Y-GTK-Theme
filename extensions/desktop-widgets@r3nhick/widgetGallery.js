// SPDX-License-Identifier: GPL-3.0-or-later
// macW1Y Widget Gallery — 1:1 macOS-style Liquid Glass widget picker & edit mode

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { WIDGET_CELL_SIZES, WIDGET_GAP, WIDGET_MODULES, WIDGET_SIZE_SHAPES } from './controller/shared.js';
import { LAYOUT_KEY, writeLayout } from './layoutDoc.js';
import { createHoldWatch, BUTTON1_MASK } from './lib/pager.js';

const ACCENT_COLOR_MAP = {
    blue:   '#007aff',
    teal:   '#30b0c7',
    green:  '#34c759',
    yellow: '#ffcc00',
    orange: '#ff6a00',
    red:    '#ff3b30',
    pink:   '#ff2d55',
    purple: '#af52de',
    slate:  '#8e8e93',
    brown:  '#a27447',
};

function getSystemAccentColor() {
    try {
        const settings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
        const name = settings.get_string('accent-color');
        return ACCENT_COLOR_MAP[name] || ACCENT_COLOR_MAP.blue;
    } catch (_) {
        return ACCENT_COLOR_MAP.blue;
    }
}

function isUkrainianLocale() {
    try {
        const loc = (GLib.getenv('LC_ALL') || GLib.getenv('LC_MESSAGES') || GLib.getenv('LANG') || '').toLowerCase();
        return loc.startsWith('uk');
    } catch (_) {
        return true;
    }
}

function isRussianLocale() {
    try {
        const loc = (GLib.getenv('LC_ALL') || GLib.getenv('LC_MESSAGES') || GLib.getenv('LANG') || '').toLowerCase();
        return loc.startsWith('ru');
    } catch (_) {
        return false;
    }
}

function tr(uk, en, ru = en) {
    if (isRussianLocale()) return ru;
    return isUkrainianLocale() ? uk : en;
}

const SIZE_LABELS_UK = {
    small: 'Малий',
    medium: 'Середній',
    wide: 'Широкий',
    large: 'Великий',
    tall: 'Високий',
};

const SIZE_LABELS_RU = {
    small: 'Малый',
    medium: 'Средний',
    wide: 'Широкий',
    large: 'Большой',
    tall: 'Высокий',
};

function safeSizeLabel(sizeKey) {
    if (isRussianLocale() && SIZE_LABELS_RU[sizeKey])
        return SIZE_LABELS_RU[sizeKey];
    if (isUkrainianLocale() && SIZE_LABELS_UK[sizeKey])
        return SIZE_LABELS_UK[sizeKey];
    const s = String(sizeKey || 'small');
    return s.charAt(0).toUpperCase() + s.slice(1);
}

const WIDGET_LABELS_UK = {
    clock: 'Годинник',
    digitalclock: 'Цифровий годинник',
    binaryclock: 'Бінарний годинник',
    calendar: 'Календар',
    weather: 'Погода',
    photos: 'Фотографії',
    notes: 'Нотатки',
    todo: 'Нагадування',
    timer: 'Таймер',
    stopwatch: 'Секундомір',
    pomodoro: 'Pomodoro',
    battery: 'Акумулятори',
    system: 'Система',
    screentime: 'Екранний час',
    github: 'GitHub',
    music: 'Музика',
    quicktoggles: 'Швидкі перемикачі',
    folder: 'Папка',
    lava: 'Лава',
    applauncher: 'Швидкий запуск',
};

const WIDGET_LABELS_RU = {
    clock: 'Часы',
    digitalclock: 'Цифровые часы',
    binaryclock: 'Бинарные часы',
    calendar: 'Календарь',
    weather: 'Погода',
    photos: 'Фотографии',
    notes: 'Заметки',
    todo: 'Напоминания',
    timer: 'Таймер',
    stopwatch: 'Секундомер',
    pomodoro: 'Pomodoro',
    battery: 'Аккумуляторы',
    system: 'Система',
    screentime: 'Экранное время',
    github: 'GitHub',
    music: 'Музыка',
    quicktoggles: 'Быстрые переключатели',
    folder: 'Папка',
    lava: 'Лава',
    applauncher: 'Быстрый запуск',
};

const WIDGET_ICONS = {
    clock: 'preferences-system-time-symbolic',
    digitalclock: 'preferences-system-time-symbolic',
    binaryclock: 'preferences-system-time-symbolic',
    calendar: 'x-office-calendar-symbolic',
    weather: 'weather-few-clouds-symbolic',
    photos: 'image-x-generic-symbolic',
    notes: 'accessories-text-editor-symbolic',
    todo: 'view-list-symbolic',
    timer: 'alarm-symbolic',
    stopwatch: 'preferences-system-time-symbolic',
    pomodoro: 'alarm-symbolic',
    battery: 'battery-full-symbolic',
    system: 'utilities-system-monitor-symbolic',
    screentime: 'preferences-desktop-display-symbolic',
    github: 'system-software-install-symbolic',
    music: 'audio-x-generic-symbolic',
    quicktoggles: 'preferences-system-symbolic',
    folder: 'folder-symbolic',
    lava: 'weather-clear-symbolic',
    applauncher: 'view-app-grid-symbolic',
};

function resolveExtPath(uuid) {
    const userPath = GLib.build_filenamev([GLib.get_user_data_dir(), 'gnome-shell', 'extensions', uuid]);
    if (GLib.file_test(userPath, GLib.FileTest.IS_DIR))
        return userPath;
    const sysPath = `/usr/share/gnome-shell/extensions/${uuid}`;
    if (GLib.file_test(sysPath, GLib.FileTest.IS_DIR))
        return sysPath;
    return userPath;
}

let _stylesLoaded = false;
function ensureWidgetStylesLoaded() {
    if (_stylesLoaded)
        return;
    _stylesLoaded = true;
    try {
        const extPath = resolveExtPath('desktop-widgets@r3nhick');
        const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
        if (!theme)
            return;
        // The extension normally has these loaded already; loading them again
        // restyles the whole shell once per file.
        const loaded = new Set(theme.get_custom_stylesheets().map(f => f.get_path()));
        const merged = GLib.build_filenamev([GLib.get_user_cache_dir(), 'desktop-widgets-merged.css']);
        const loadCss = (rel) => {
            const p = GLib.build_filenamev([extPath, rel]);
            if (loaded.has(p) || (rel !== 'stylesheet.css' && loaded.has(merged)))
                return;
            if (GLib.file_test(p, GLib.FileTest.EXISTS)) {
                try { theme.load_stylesheet(Gio.File.new_for_path(p)); } catch (_) {}
            }
        };
        loadCss('stylesheet.css');
        for (const mod of WIDGET_MODULES) {
            if (mod.stylesheet)
                loadCss(mod.stylesheet);
        }
    } catch (e) {
        console.warn(`[mac-widget-gallery] stylesheet load warning: ${e}`);
    }
}

let _lgLoaded = false;
let _lgLoading = null;
let LiquidEffect = null;
let UnpickableActor = Clutter.Actor;
let UILayerSampler = null;
let WindowCloneManager = null;
let setClipIfChanged = () => {};
let syncGlassCaptureClip = () => {};
let ensureGlassAllocated = () => {};
let queueGlassRedraw = () => {};
let addGlassWakeListener = null;
let removeGlassWakeListener = null;
let isActorNearGlass = null;
let glassRefreshDue = null;
let glassRefreshDone = null;
let glassNeedsStructureSync = null;
let glassForceRefresh = null;
let glassMarkDirty = null;

async function ensureLiquidGlassLoaded() {
    if (_lgLoaded && LiquidEffect)
        return true;
    if (_lgLoading)
        return _lgLoading;
    _lgLoading = (async () => {
        try {
            const extPath = resolveExtPath('liquid-glass@thinkingcoding1231.gmail.com');
            const baseUri = GLib.filename_to_uri(GLib.build_filenamev([extPath, 'dist']), null);
            const [effMod, utilMod] = await Promise.all([
                import(`${baseUri}/liquidEffect.js`),
                import(`${baseUri}/utils.js`),
            ]);
            LiquidEffect = effMod.LiquidEffect || null;
            if (utilMod.UnpickableActor) UnpickableActor = utilMod.UnpickableActor;
            if (utilMod.UILayerSampler) UILayerSampler = utilMod.UILayerSampler;
            if (utilMod.WindowCloneManager) WindowCloneManager = utilMod.WindowCloneManager;
            if (utilMod.setClipIfChanged) setClipIfChanged = utilMod.setClipIfChanged;
            if (utilMod.syncGlassCaptureClip) syncGlassCaptureClip = utilMod.syncGlassCaptureClip;
            if (utilMod.ensureGlassAllocated) ensureGlassAllocated = utilMod.ensureGlassAllocated;
            if (utilMod.queueGlassRedraw) queueGlassRedraw = utilMod.queueGlassRedraw;
            if (utilMod.addGlassWakeListener) addGlassWakeListener = utilMod.addGlassWakeListener;
            if (utilMod.removeGlassWakeListener) removeGlassWakeListener = utilMod.removeGlassWakeListener;
            if (utilMod.isActorNearGlass) isActorNearGlass = utilMod.isActorNearGlass;
            if (utilMod.glassRefreshDue) glassRefreshDue = utilMod.glassRefreshDue;
            if (utilMod.glassRefreshDone) glassRefreshDone = utilMod.glassRefreshDone;
            if (utilMod.glassNeedsStructureSync) glassNeedsStructureSync = utilMod.glassNeedsStructureSync;
            if (utilMod.glassForceRefresh) glassForceRefresh = utilMod.glassForceRefresh;
            if (utilMod.glassMarkDirty) glassMarkDirty = utilMod.glassMarkDirty;
            _lgLoaded = Boolean(LiquidEffect);
        } catch (e) {
            console.warn(`[mac-widget-gallery] LiquidGlass load warning: ${e}`);
            _lgLoaded = false;
        }
        return _lgLoaded;
    })();
    return _lgLoading;
}

function getLgSettings() {
    try {
        const ext = Main.extensionManager?.lookup?.('liquid-glass@thinkingcoding1231.gmail.com');
        if (ext?.stateObj?._settings)
            return ext.stateObj._settings;
        return new Gio.Settings({ schema_id: 'org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com' });
    } catch (_) {
        return null;
    }
}

let _cachedGlassParams = null;
let _cachedGlassParamsAt = 0;
let _cachedLiquidFps = 60;
let _cachedLiquidFpsAt = 0;

function getLiquidFps() {
    const now = GLib.get_monotonic_time();
    if (now - _cachedLiquidFpsAt < 500000)
        return _cachedLiquidFps;
    _cachedLiquidFpsAt = now;
    try {
        const fpsPath = GLib.build_filenamev([GLib.get_user_config_dir(), 'macW1Y', 'glass-fps']);
        const f = Gio.File.new_for_path(fpsPath);
        if (f.query_exists(null)) {
            const [ok, bytes] = f.load_contents(null);
            if (ok) {
                const v = parseInt(new TextDecoder().decode(bytes).trim(), 10);
                if (Number.isFinite(v) && v >= 10 && v <= 240) {
                    _cachedLiquidFps = v;
                    return _cachedLiquidFps;
                }
            }
        }
        const confPath = GLib.build_filenamev([GLib.get_user_config_dir(), 'mac-styling', 'styling.json']);
        const sf = Gio.File.new_for_path(confPath);
        if (sf.query_exists(null)) {
            const [ok, bytes] = sf.load_contents(null);
            if (ok) {
                const d = JSON.parse(new TextDecoder().decode(bytes));
                if (typeof d?.liquid_fps === 'number' && d.liquid_fps >= 10 && d.liquid_fps <= 240) {
                    _cachedLiquidFps = Math.round(d.liquid_fps);
                    return _cachedLiquidFps;
                }
            }
        }
    } catch (_) {}
    return _cachedLiquidFps;
}

function getContextMenuGlassParams(forceRefresh = false) {
    const now = GLib.get_monotonic_time();
    if (!forceRefresh && _cachedGlassParams && (now - _cachedGlassParamsAt < 500000))
        return _cachedGlassParams;
    const s = getLgSettings();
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
    const blurRadius = s?.get_int('menu-blur-radius') ?? s?.get_int('desktop-menu-blur-radius') ?? (stJson?.menu_blur ?? 9);
    const brightness = s?.get_double('menu-brightness') ?? s?.get_double('desktop-menu-brightness') ?? 0.93;
    const contrast = s?.get_double('menu-contrast') ?? s?.get_double('desktop-menu-contrast') ?? 1.02;
    const saturation = s?.get_double('menu-saturation') ?? s?.get_double('desktop-menu-saturation') ?? 1.15;
    const cornerRadius = 26.0;
    const shadowIntensity = s?.get_double('shadow-intensity') ?? (typeof stJson?.menu_shadow_strength === 'number' ? stJson.menu_shadow_strength / 100.0 : 0.30);
    const shadowRadius = s?.get_double('shadow-radius') ?? (stJson?.menu_shadow_blur ?? 51.0);

    let hex = String(tintColorStr || '#000000').replace('#', '');
    if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
    const r = (parseInt(hex.substring(0, 2), 16) || 0) / 255;
    const g = (parseInt(hex.substring(2, 4), 16) || 0) / 255;
    const b = (parseInt(hex.substring(4, 6), 16) || 0) / 255;

    _cachedGlassParamsAt = now;
    _cachedGlassParams = {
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
    return _cachedGlassParams;
}

export function getWidgetSettings() {
    try {
        const dw = Main.extensionManager?.lookup?.('desktop-widgets@r3nhick');
        if (dw?.stateObj?._controller?._layoutSettings)
            return dw.stateObj._controller._layoutSettings;
        const schemaDir = GLib.build_filenamev([resolveExtPath('desktop-widgets@r3nhick'), 'schemas']);
        const src = Gio.SettingsSchemaSource.new_from_directory(schemaDir, Gio.SettingsSchemaSource.get_default(), false);
        const schema = src?.lookup('org.gnome.shell.extensions.desktop-widgets-r3nhick', true);
        if (schema)
            return new Gio.Settings({ settings_schema: schema });
        return new Gio.Settings({ schema_id: 'org.gnome.shell.extensions.desktop-widgets-r3nhick' });
    } catch (_) {
        return null;
    }
}

function addWidgetToSettingsFallback(type, sizeKey, stageX, stageY) {
    try {
        const settings = getWidgetSettings();
        if (!settings)
            return;
        let widgets = [];
        try {
            const raw = settings.get_string(LAYOUT_KEY);
            const parsed = JSON.parse(raw || '{}');
            if (Array.isArray(parsed.widgets))
                widgets = parsed.widgets;
        } catch (_) {}
        const x = Number.isFinite(stageX) ? Math.round(stageX) : 80;
        const y = Number.isFinite(stageY) ? Math.round(stageY) : 96;
        widgets.push({
            id: `${type}-${Date.now()}`,
            type,
            size: sizeKey || 'small',
            x,
            y,
            free: true,
            pinned: true,
            data: {},
        });
        writeLayout(settings, widgets);
    } catch (e) {
        console.warn(`[mac-widget-gallery] fallback addWidget failed: ${e}`);
    }
}

export class WidgetGallery {
    constructor(controller) {
        this._controller = controller;
        this._isOpen = false;
        this._selectedCategory = 'all';
        this._searchQuery = '';
        this._cached = null;
        this._dragState = null;
        this._winDragState = null;
        this._stageCaptureId = 0;
        this._tickId = 0;
        this._geom = null;
    }

    get isOpen() {
        return this._isOpen;
    }

    _widgetDisplayName(mod) {
        if (isRussianLocale() && WIDGET_LABELS_RU[mod.type])
            return WIDGET_LABELS_RU[mod.type];
        if (isUkrainianLocale() && WIDGET_LABELS_UK[mod.type])
            return WIDGET_LABELS_UK[mod.type];
        return mod.label || mod.type;
    }

    async prewarm() {
        try {
            ensureWidgetStylesLoaded();
            await ensureLiquidGlassLoaded();
            if (!this._cached)
                this._buildCachedUI();
        } catch (e) {
            console.warn(`[mac-widget-gallery] prewarm warning: ${e}`);
        }
    }

    async open() {
        if (this._isOpen)
            return;

        ensureWidgetStylesLoaded();
        await ensureLiquidGlassLoaded();
        if (!this._cached)
            this._buildCachedUI();

        this._isOpen = true;
        this._controller?.setGalleryEditMode?.(true);

        const ui = this._cached;
        const monitor = Main.layoutManager.primaryMonitor || Main.layoutManager.monitors[0];
        const workArea = Main.layoutManager.getWorkAreaForMonitor(monitor.index);

        const galW = Math.min(960, Math.max(720, workArea.width - 120));
        const galH = Math.min(520, Math.max(390, Math.round(workArea.height * 0.54)));
        const galX = Math.round(workArea.x + (workArea.width - galW) / 2);
        const galY = Math.round(workArea.y + workArea.height - galH - 76);
        this._geom = { monitor, workArea, x: galX, y: galY, w: galW, h: galH };

        ui.root.set_position(galX, galY);
        ui.root.set_size(galW, galH);
        ui.backdrop.set_position(0, 0);
        ui.backdrop.set_size(global.stage.width, global.stage.height);

        const accent = getSystemAccentColor();
        ui.doneBtn.style = `background-color: ${accent} !important; color: #ffffff !important; border-radius: 999px !important; padding: 5px 20px !important; font-size: 13px !important; font-weight: 700 !important; border: none !important; box-shadow: 0 2px 10px rgba(0,0,0,0.28) !important;`;

        this._populateSidebar();
        this._populateGrid();

        ui.backdrop.opacity = 255;
        ui.backdrop.show();
        ui.root.show();
        ui.root.remove_all_transitions();
        ui.root.set_pivot_point(0.5, 0.5);
        ui.root.set_scale(1.08, 1.08);
        ui.root.opacity = 0;

        this._syncGlass(monitor, galX, galY, galW, galH, true);
        if (ui.glassBg) {
            ui.glassBg.remove_all_transitions();
            ui.glassBg.opacity = 0;
            ui.glassBg.show();
        }

        // Start ease on idle frame after grid layout settles so open animation is never eaten
        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            if (!this._isOpen)
                return GLib.SOURCE_REMOVE;
            ui.glassBg?.ease({
                opacity: 255,
                duration: 220,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
            ui.root.ease({
                opacity: 255,
                scale_x: 1.0,
                scale_y: 1.0,
                duration: 220,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
            return GLib.SOURCE_REMOVE;
        });

        this._startGlassTick();
        this._attachStageCloseHandler();
    }

    close() {
        if (!this._isOpen)
            return;

        this._isOpen = false;
        this._stopGlassTick();
        this._cancelGalleryDrag();
        this._cancelWindowDrag();
        this._detachStageCloseHandler();
        this._controller?.setGalleryEditMode?.(false);

        const ui = this._cached;
        if (!ui)
            return;

        if (ui.glassBg) {
            ui.glassBg.remove_all_transitions();
            ui.glassBg.ease({
                opacity: 0,
                duration: 180,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: () => {
                    if (!this._isOpen)
                        ui.glassBg?.hide();
                },
            });
        }

        ui.root.remove_all_transitions();
        ui.root.set_pivot_point(0.5, 0.5);
        ui.root.ease({
            opacity: 0,
            scale_x: 1.08,
            scale_y: 1.08,
            duration: 180,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                if (!this._isOpen) {
                    ui.root.hide();
                    ui.backdrop.hide();
                    try { ui.gridBox?.destroy_all_children?.(); } catch (_) {}
                }
            },
        });
    }

    getDragBounds() {
        if (!this._isOpen || !this._geom)
            return null;
        return {
            x: this._geom.x,
            y: this._geom.y,
            w: this._geom.w,
            h: this._geom.h,
        };
    }

    beginExternalDrag() {
        if (!this._isOpen || !this._geom)
            return false;
        this._extDragOrigin = { x: this._geom.x, y: this._geom.y };
        return true;
    }

    moveExternalDrag(dx, dy) {
        if (!this._isOpen || !this._geom || !this._cached?.root)
            return;
        const wa = this._geom.workArea;
        const nx = Math.max(wa.x, Math.min(wa.x + wa.width - this._geom.w, Math.round(this._geom.x + dx)));
        const ny = Math.max(wa.y, Math.min(wa.y + wa.height - this._geom.h, Math.round(this._geom.y + dy)));
        if (nx === this._geom.x && ny === this._geom.y)
            return;
        this._geom.x = nx;
        this._geom.y = ny;
        this._cached.root.set_position(nx, ny);
        this._scheduleDragGlassSync();
    }

    endExternalDrag() {
        this._extDragOrigin = null;
        if (this._isOpen && this._geom)
            this._syncGlass(this._geom.monitor, this._geom.x, this._geom.y, this._geom.w, this._geom.h, false);
    }

    _scheduleDragGlassSync() {
        if (!this._isOpen || !this._geom)
            return;
        const now = GLib.get_monotonic_time();
        const minIntervalUs = Math.max(4000, Math.round(1000000 / Math.max(10, getLiquidFps())));
        if (now - (this._lastGlassSyncUs || 0) >= minIntervalUs) {
            this._lastGlassSyncUs = now;
            this._syncGlass(this._geom.monitor, this._geom.x, this._geom.y, this._geom.w, this._geom.h, false);
            return;
        }
        if (this._dragGlassTimerId)
            return;
        const remMs = Math.max(1, Math.ceil((minIntervalUs - (now - (this._lastGlassSyncUs || 0))) / 1000));
        this._dragGlassTimerId = GLib.timeout_add(GLib.PRIORITY_HIGH_IDLE, remMs, () => {
            this._dragGlassTimerId = 0;
            if (!this._isOpen || !this._geom)
                return GLib.SOURCE_REMOVE;
            this._lastGlassSyncUs = GLib.get_monotonic_time();
            this._syncGlass(this._geom.monitor, this._geom.x, this._geom.y, this._geom.w, this._geom.h, false);
            return GLib.SOURCE_REMOVE;
        });
    }

    toggle() {
        if (this._isOpen)
            this.close();
        else
            this.open();
    }

    _startGlassTick() {
        this._stopGlassTick();
        const flushGlass = (needStruct = false) => {
            if (!this._isOpen || !this._geom)
                return;
            const st = this._cached?.glassStack;
            if (!st)
                return;
            const now = GLib.get_monotonic_time();
            const minIntervalUs = Math.max(4000, Math.round(1000000 / Math.max(10, getLiquidFps())));
            if (now - (this._lastGlassSyncUs || 0) < minIntervalUs) {
                if (!this._glassDebounceId) {
                    const remMs = Math.max(1, Math.ceil((minIntervalUs - (now - (this._lastGlassSyncUs || 0))) / 1000));
                    this._glassDebounceId = GLib.timeout_add(GLib.PRIORITY_HIGH_IDLE, remMs, () => {
                        this._glassDebounceId = 0;
                        flushGlass(needStruct);
                        return GLib.SOURCE_REMOVE;
                    });
                }
                return;
            }
            this._lastGlassSyncUs = now;
            try {
                if (needStruct || glassNeedsStructureSync?.(st.bgActor)) {
                    st.wcm?.sync?.();
                    st.uiSampler?.refresh?.();
                }
                st.effect?.markBackdropDirty?.();
                queueGlassRedraw(st.liquidBox, st.bgActor);
                glassRefreshDone?.(st.bgActor);
            } catch (_) {}
        };

        const scheduleFrame = (needStruct = false) => {
            if (!this._isOpen || !this._geom)
                return;
            if (needStruct)
                this._pendingStructSync = true;
            if (this._glassLaterId)
                return;
            try {
                this._glassLaterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                    this._glassLaterId = 0;
                    const ns = Boolean(this._pendingStructSync);
                    this._pendingStructSync = false;
                    flushGlass(ns);
                    return GLib.SOURCE_REMOVE;
                });
            } catch (_) {
                flushGlass(needStruct);
            }
        };

        this._glassWatchIds = [];
        try {
            const onStruct = () => {
                const st = this._cached?.glassStack;
                if (st) glassForceRefresh?.(st.bgActor, 200);
                scheduleFrame(true);
            };
            this._glassWatchIds.push([global.display, global.display.connect('restacked', onStruct)]);
            this._glassWatchIds.push([global.display, global.display.connect('window-created', onStruct)]);
            this._glassWatchIds.push([global.display, global.display.connect('grab-op-end', onStruct)]);
            this._glassWatchIds.push([global.window_group, global.window_group.connect('child-added', onStruct)]);
            this._glassWatchIds.push([global.window_group, global.window_group.connect('child-removed', onStruct)]);
            this._glassWatchIds.push([Main.layoutManager._backgroundGroup, Main.layoutManager._backgroundGroup.connect('child-added', onStruct)]);
        } catch (_) {}

        if (addGlassWakeListener) {
            this._glassWakeUnsub = (damagedActor, reason) => {
                if (!this._isOpen || !this._geom)
                    return;
                const st = this._cached?.glassStack;
                if (!st)
                    return;
                const isStructReason = reason === 'restacked' || reason === 'background' ||
                    reason === 'window-moved' || reason === 'size-change' ||
                    reason === 'destroy' || reason === 'layout';
                if (isStructReason || !damagedActor || isActorNearGlass?.(damagedActor, st.bgActor)) {
                    if (glassMarkDirty)
                        glassMarkDirty(st.bgActor);
                    scheduleFrame(isStructReason);
                }
            };
            try { addGlassWakeListener(this._glassWakeUnsub); } catch (_) {}
        }
    }

    _stopGlassTick() {
        if (this._tickId) {
            try { GLib.source_remove(this._tickId); } catch (_) {}
            this._tickId = 0;
        }
        if (this._glassLaterId) {
            try { global.compositor.get_laters().remove(this._glassLaterId); } catch (_) {}
            this._glassLaterId = 0;
        }
        if (this._dragGlassTimerId) {
            try { GLib.source_remove(this._dragGlassTimerId); } catch (_) {}
            this._dragGlassTimerId = 0;
        }
        if (this._glassDebounceId) {
            try { GLib.source_remove(this._glassDebounceId); } catch (_) {}
            this._glassDebounceId = 0;
        }
        if (this._glassWakeUnsub) {
            try { removeGlassWakeListener?.(this._glassWakeUnsub); } catch (_) {}
            this._glassWakeUnsub = null;
        }
        if (this._glassWatchIds) {
            for (const [obj, id] of this._glassWatchIds) {
                try { obj.disconnect(id); } catch (_) {}
            }
            this._glassWatchIds = null;
        }
    }

    _buildCachedUI() {
        const backdrop = new St.Widget({
            name: 'mac-widget-gallery-backdrop',
            reactive: false,
            visible: false,
            opacity: 255,
        });
        Main.layoutManager.uiGroup.add_child(backdrop);

        let glassStack = null;
        if (LiquidEffect && UILayerSampler && WindowCloneManager) {
            try {
                const monitor = Main.layoutManager.primaryMonitor || Main.layoutManager.monitors[0];
                const bgActor = new Clutter.Actor({
                    name: 'mac-widget-gallery-glass-bg',
                    reactive: false,
                    visible: false,
                });
                const liquidBox = new UnpickableActor();
                liquidBox.set_size(monitor.width, monitor.height);
                bgActor.add_child(liquidBox);

                const mirror = new Clutter.Clone({ source: Main.layoutManager._backgroundGroup });
                mirror.set_size(global.stage.width, global.stage.height);
                mirror.set_position(-monitor.x, -monitor.y);
                liquidBox.add_child(mirror);

                const cloneContainer = new UnpickableActor();
                liquidBox.add_child(cloneContainer);

                const pGlass = getContextMenuGlassParams();
                const effect = new LiquidEffect({
                    extensionPath: resolveExtPath('liquid-glass@thinkingcoding1231.gmail.com'),
                    settings: getLgSettings(),
                    owner: 'mac-widget-gallery',
                });
                effect.setPadding?.(24);
                effect.setCornerRadius?.(pGlass.cornerRadius);
                effect.setIsDock?.(false);
                effect.setMultiRegionMode?.(true);
                effect.setBlurRadius?.(pGlass.blurRadius);
                effect.setTintColor?.(...pGlass.tintColor);
                effect.setTintStrength?.(pGlass.tintStrength);
                effect.setBrightness?.(pGlass.brightness);
                effect.setContrast?.(pGlass.contrast);
                effect.setSaturation?.(pGlass.saturation);
                effect.setSurfaceLightEnabled?.(true);
                liquidBox.add_effect(effect);

                const wcm = new WindowCloneManager(liquidBox, cloneContainer, 'mac-widget-gallery');
                const uiSampler = new UILayerSampler(
                    bgActor,
                    liquidBox,
                    [global.windowGroup, global.window_group, backdrop],
                    cloneContainer,
                    'mac-widget-gallery',
                    Main.panel ? [Main.panel] : []
                );
                backdrop.add_child(bgActor);
                glassStack = { bgActor, liquidBox, mirror, cloneContainer, effect, wcm, uiSampler };
            } catch (e) {
                console.warn(`[mac-widget-gallery] glass stack init failed: ${e}`);
            }
        }

        const root = new St.BoxLayout({
            name: 'mac-widget-gallery-window',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            visible: false,
            style: glassStack
                ? 'border-radius: 26px; background: none !important; background-color: transparent !important; border: none !important; box-shadow: none !important;'
                : 'border-radius: 26px; background-color: rgba(28, 28, 34, 0.88); border: 1px solid rgba(255, 255, 255, 0.24); box-shadow: 0 24px 64px rgba(0, 0, 0, 0.52);',
        });
        backdrop.add_child(root);

        const split = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_expand: true,
        });
        root.add_child(split);

        // Fixed-width Left Sidebar (224px)
        const sidebar = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            width: 224,
            x_expand: false,
            y_expand: true,
            reactive: true,
            style: `
                width: 224px;
                min-width: 224px;
                max-width: 224px;
                padding: 14px 12px 10px 14px;
                border-right: 1px solid rgba(255, 255, 255, 0.14);
                background-color: rgba(0, 0, 0, 0.12);
                border-radius: 26px 0 0 0;
            `,
        });
        split.add_child(sidebar);

        // Compact ~half-height round search pill
        const searchWrap = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            height: 26,
            style: `
                height: 26px;
                min-height: 26px;
                max-height: 26px;
                background-color: rgba(255, 255, 255, 0.14);
                border: 1px solid rgba(255, 255, 255, 0.20);
                border-radius: 999px;
                padding: 2px 10px;
                margin-bottom: 10px;
            `,
        });
        const searchIcon = new St.Icon({
            icon_name: 'edit-find-symbolic',
            icon_size: 13,
            style: 'color: rgba(255, 255, 255, 0.78); margin-right: 7px;',
            y_align: Clutter.ActorAlign.CENTER,
        });
        const searchEntry = new St.Entry({
            hint_text: tr('Пошук віджетів', 'Search Widgets', 'Поиск виджетов'),
            can_focus: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'background: transparent; border: none; box-shadow: none; color: #ffffff; font-size: 12px; padding: 0; min-height: 0;',
        });
        searchEntry.clutter_text.connect('text-changed', () => {
            this._searchQuery = (searchEntry.get_text() || '').trim().toLowerCase();
            this._populateSidebar();
            this._populateGrid();
        });
        searchWrap.add_child(searchIcon);
        searchWrap.add_child(searchEntry);
        sidebar.add_child(searchWrap);

        const catScroll = new St.ScrollView({
            x_expand: true,
            y_expand: true,
            style: '-st-vfade-offset: 0px;',
        });
        try {
            catScroll.hscrollbar_policy = St.PolicyType.NEVER;
            catScroll.vscrollbar_policy = St.PolicyType.AUTOMATIC;
            const vs = catScroll.get_vscroll_bar?.();
            if (vs) { vs.opacity = 0; vs.width = 0; }
        } catch (_) {}
        const catList = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            style: 'spacing: 3px;',
        });
        catScroll.add_child(catList);
        sidebar.add_child(catScroll);

        const rightWrap = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
            reactive: true,
            style: 'padding: 14px 18px 10px 18px;',
        });
        split.add_child(rightWrap);

        const rightScroll = new St.ScrollView({
            x_expand: true,
            y_expand: true,
            style: '-st-vfade-offset: 0px;',
        });
        try {
            rightScroll.hscrollbar_policy = St.PolicyType.NEVER;
            rightScroll.vscrollbar_policy = St.PolicyType.AUTOMATIC;
            const vs = rightScroll.get_vscroll_bar?.();
            if (vs) { vs.opacity = 0; vs.width = 0; }
        } catch (_) {}
        const gridBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            style: 'spacing: 16px;',
        });
        rightScroll.add_child(gridBox);
        rightWrap.add_child(rightScroll);

        const bottomBar = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            reactive: true,
            style: `
                padding: 10px 20px 12px 20px;
                border-top: 1px solid rgba(255, 255, 255, 0.14);
                background-color: rgba(0, 0, 0, 0.14);
                border-radius: 0 0 26px 26px;
            `,
        });
        const bottomHint = new St.Label({
            text: tr('Перемістіть віджет і закріпіть на робочому столі…', 'Drag a widget to place it on the desktop…', 'Перетащите виджет и закрепите на рабочем столе…'),
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'color: rgba(255, 255, 255, 0.90); font-size: 13px; font-weight: 500;',
        });
        const doneBtn = new St.Button({
            label: tr('Готово', 'Done', 'Готово'),
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        doneBtn.connect('button-press-event', (_a, ev) => {
            if (ev.get_button() === 1) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        doneBtn.connect('clicked', () => this.close());
        bottomBar.add_child(bottomHint);
        bottomBar.add_child(doneBtn);
        root.add_child(bottomBar);

        // Make gallery window movable by dragging empty areas (never intercept Done, search, or sidebar buttons)
        const isInteractiveChild = (src) => {
            if (!src) return false;
            return src === doneBtn || doneBtn.contains(src)
                || src === searchWrap || searchWrap.contains(src)
                || src === catList || catList.contains(src);
        };
        const attachWinDrag = (actor) => {
            actor.connect('button-press-event', (_a, ev) => {
                if (ev.get_button() !== 1 || this._dragState)
                    return Clutter.EVENT_PROPAGATE;
                const src = ev.get_source();
                if (isInteractiveChild(src))
                    return Clutter.EVENT_PROPAGATE;
                this._startWindowDrag(ev);
                return Clutter.EVENT_STOP;
            });
        };
        attachWinDrag(bottomBar);
        attachWinDrag(sidebar);
        attachWinDrag(rightWrap);

        this._cached = {
            backdrop,
            glassBg: glassStack?.bgActor || null,
            glassStack,
            root,
            searchEntry,
            catList,
            gridBox,
            doneBtn,
        };
    }

    _startWindowDrag(event) {
        this._cancelWindowDrag();
        if (!this._geom)
            return;
        const [startX, startY] = event.get_coords();
        const origX = this._geom.x;
        const origY = this._geom.y;
        const ui = this._cached;
        const hold = createHoldWatch(BUTTON1_MASK);
        let grab = null;
        try { grab = global.stage.grab(global.stage); } catch (_) {}

        const id = global.stage.connect('captured-event', (_stage, ev) => {
            const t = ev.type();
            if (t === Clutter.EventType.MOTION || t === Clutter.EventType.MOTION_NOTIFY) {
                if (!hold.held(ev)) {
                    this._cancelWindowDrag();
                    return Clutter.EVENT_STOP;
                }
                const [mx, my] = ev.get_coords();
                const wa = this._geom.workArea;
                const nx = Math.max(wa.x, Math.min(wa.x + wa.width - this._geom.w, Math.round(origX + (mx - startX))));
                const ny = Math.max(wa.y, Math.min(wa.y + wa.height - this._geom.h, Math.round(origY + (my - startY))));
                this._geom.x = nx;
                this._geom.y = ny;
                ui.root.set_position(nx, ny);
                this._scheduleDragGlassSync();
                return Clutter.EVENT_STOP;
            }
            if (t === Clutter.EventType.BUTTON_RELEASE) {
                this._cancelWindowDrag();
                if (this._isOpen && this._geom)
                    this._syncGlass(this._geom.monitor, this._geom.x, this._geom.y, this._geom.w, this._geom.h, false);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._winDragState = { id, grab };
    }

    _cancelWindowDrag() {
        if (!this._winDragState)
            return;
        try { global.stage.disconnect(this._winDragState.id); } catch (_) {}
        try { this._winDragState.grab?.dismiss?.(); } catch (_) {}
        this._winDragState = null;
    }

    _syncGlass(monitor, x, y, w, h, rebuildClones = false) {
        const st = this._cached?.glassStack;
        if (!st || !monitor)
            return;
        try {
            st.bgActor.set_position(monitor.x, monitor.y);
            st.bgActor.set_size(monitor.width, monitor.height);
            st.liquidBox.set_position(0, 0);
            st.liquidBox.set_size(monitor.width, monitor.height);
            if (st.mirror) {
                st.mirror.set_position(-monitor.x, -monitor.y);
                st.mirror.set_size(global.stage.width, global.stage.height);
            }
            st.effect?.setResolution?.(monitor.width, monitor.height);
            ensureGlassAllocated?.(st.bgActor);
            st.wcm?.setOffset?.(-monitor.x, -monitor.y);
            if (rebuildClones || !st._clonesBuilt) {
                st._clonesBuilt = true;
                st.wcm?.rebuildClones?.();
            }
            st.wcm?.sync?.();

            const pGlass = getContextMenuGlassParams();
            const pad = 26;
            const rx = (x - monitor.x) - pad;
            const ry = (y - monitor.y) - pad;
            const rw = w + pad * 2;
            const rh = h + pad * 2;
            setClipIfChanged(st.bgActor, rx - 40, ry - 40, rw + 80, rh + 80);

            st.effect.setSurfaceLightEnabled?.(true);
            st.effect.setCornerRadius?.(pGlass.cornerRadius);
            st.effect.setBlurRadius?.(pGlass.blurRadius);
            st.effect.setTintColor?.(...pGlass.tintColor);
            st.effect.setTintStrength?.(pGlass.tintStrength);
            st.effect.setBrightness?.(pGlass.brightness);
            st.effect.setContrast?.(pGlass.contrast);
            st.effect.setSaturation?.(pGlass.saturation);
            st.effect.setShadowIntensity?.(pGlass.shadowIntensity);
            try {
                st.effect._setFloat?.('shadow_intensity', pGlass.shadowIntensity);
                st.effect._setFloat?.('shadow_radius', pGlass.shadowRadius);
                st.effect.setShadowMaxRadius?.(Math.max(30.0, pGlass.shadowRadius));
            } catch (_) {}
            st.effect.setGlassRegions?.([{
                x: rx,
                y: ry,
                w: rw,
                h: rh,
                tintR: pGlass.tintColor[0],
                tintG: pGlass.tintColor[1],
                tintB: pGlass.tintColor[2],
                baseStrength: 0.0,
            }]);
            syncGlassCaptureClip({
                cloneContainer: st.cloneContainer,
                effect: st.effect,
                originX: monitor.x,
                originY: monitor.y,
                uiSampler: st.uiSampler,
                windowCloneManager: st.wcm,
            });
            st.uiSampler?.refresh?.();
            st.effect.markBackdropDirty?.();
            queueGlassRedraw(st.liquidBox, st.bgActor);
        } catch (e) {
            console.warn(`[mac-widget-gallery] _syncGlass warning: ${e}`);
        }
    }

    _populateSidebar() {
        const catList = this._cached?.catList;
        if (!catList)
            return;
        catList.destroy_all_children();

        const makeRow = (id, label, iconName) => {
            const active = this._selectedCategory === id;
            const btn = new St.Button({
                reactive: true,
                can_focus: true,
                x_expand: true,
                style: `
                    border-radius: 10px;
                    padding: 6px 10px;
                    background-color: ${active ? 'rgba(255, 255, 255, 0.22)' : 'transparent'};
                `,
            });
            const row = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                x_expand: true,
                style: 'spacing: 10px;',
            });
            const ico = new St.Icon({
                icon_name: iconName || 'application-x-executable-symbolic',
                icon_size: 16,
                style: 'color: rgba(255, 255, 255, 0.92);',
                y_align: Clutter.ActorAlign.CENTER,
            });
            const lbl = new St.Label({
                text: label,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
                style: `color: #ffffff; font-size: 13px; font-weight: ${active ? '700' : '500'};`,
            });
            try { lbl.clutter_text.ellipsize = Pango.EllipsizeMode.END; } catch (_) {}
            row.add_child(ico);
            row.add_child(lbl);
            btn.set_child(row);
            const activateCat = () => {
                this._selectedCategory = id;
                this._populateSidebar();
                this._populateGrid();
            };
            btn.connect('button-press-event', (_a, ev) => {
                if (ev.get_button() === 1) {
                    activateCat();
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            });
            btn.connect('clicked', activateCat);
            return btn;
        };

        if (!this._searchQuery)
            catList.add_child(makeRow('all', tr('Усі віджети', 'All Widgets', 'Все виджеты'), 'view-grid-symbolic'));

        for (const mod of WIDGET_MODULES) {
            const label = this._widgetDisplayName(mod);
            if (this._searchQuery && !label.toLowerCase().includes(this._searchQuery) && !mod.type.toLowerCase().includes(this._searchQuery))
                continue;
            catList.add_child(makeRow(mod.type, label, WIDGET_ICONS[mod.type]));
        }
    }

    _packCardsIntoRows(gridBox, cards) {
        const maxW = Math.max(420, (this._geom?.w || 940) - 224 - 44);
        const gap = 14;
        const rows = []; // [{ actor, usedW }]

        for (const card of cards) {
            const cw = card.width || 120;
            let placed = false;
            // Bin-pack: fit smaller widgets into any earlier row that still has space
            for (const r of rows) {
                const needed = r.usedW > 0 ? r.usedW + gap + cw : cw;
                if (needed <= maxW) {
                    r.actor.add_child(card);
                    r.usedW = needed;
                    placed = true;
                    break;
                }
            }
            if (!placed) {
                const rowActor = new St.BoxLayout({
                    orientation: Clutter.Orientation.HORIZONTAL,
                    style: `spacing: ${gap}px;`,
                });
                rowActor.add_child(card);
                rows.push({ actor: rowActor, usedW: cw });
                gridBox.add_child(rowActor);
            }
        }
    }

    _populateGrid() {
        const gridBox = this._cached?.gridBox;
        if (!gridBox)
            return;
        gridBox.destroy_all_children();

        const modules = this._selectedCategory === 'all'
            ? WIDGET_MODULES.filter(m => {
                if (!this._searchQuery) return true;
                const label = this._widgetDisplayName(m);
                return label.toLowerCase().includes(this._searchQuery) || m.type.toLowerCase().includes(this._searchQuery);
            })
            : WIDGET_MODULES.filter(m => m.type === this._selectedCategory);

        if (this._selectedCategory === 'all' && !this._searchQuery) {
            const hdr = new St.Label({
                text: tr('Пропозиції', 'Suggestions', 'Предложения'),
                style: 'color: rgba(255, 255, 255, 0.92); font-size: 14px; font-weight: 700; margin-bottom: 4px;',
            });
            gridBox.add_child(hdr);

            const cards = modules.map(mod => {
                const sz = mod.defaultSize || (mod.supportedSizes?.[0] ?? 'small');
                return this._makePreviewCard(mod, sz);
            });
            this._packCardsIntoRows(gridBox, cards);
        } else {
            for (const mod of modules) {
                const secTitle = new St.Label({
                    text: this._widgetDisplayName(mod),
                    style: 'color: rgba(255, 255, 255, 0.92); font-size: 14px; font-weight: 700; margin-bottom: 4px;',
                });
                gridBox.add_child(secTitle);

                const sizes = mod.supportedSizes?.length ? mod.supportedSizes : [mod.defaultSize || 'small'];
                const cards = sizes.map(sz => this._makePreviewCard(mod, sz));
                this._packCardsIntoRows(gridBox, cards);
            }
        }
    }

    _realWidgetDimensions(type, sizeKey) {
        try {
            if (this._controller?._sizeFor)
                return this._controller._sizeFor({ type, size: sizeKey });
        } catch (_) {}
        const cell = WIDGET_CELL_SIZES?.small ?? 150;
        const gap = WIDGET_GAP ?? 20;
        const shape = WIDGET_SIZE_SHAPES?.[sizeKey] || [1, 1];
        return [
            shape[0] * cell + Math.max(0, shape[0] - 1) * gap,
            shape[1] * cell + Math.max(0, shape[1] - 1) * gap,
        ];
    }

    _renderRealWidgetPreview(mod, sizeKey) {
        const [realW, realH] = this._realWidgetDimensions(mod.type, sizeKey);
        const scale = 0.72;
        const scaledW = Math.round(realW * scale);
        const scaledH = Math.round(realH * scale);

        const ctrl = this._controller;
        const settings = ctrl?._layoutSettings || getWidgetSettings();
        const accent = getSystemAccentColor();
        const theme = ctrl?._contentTheme?.() || {
            isDark: true,
            text: '#ffffff',
            muted: 'rgba(255, 255, 255, 0.68)',
            accent,
            background: 'rgba(28, 28, 34, 0.86)',
            border: 'rgba(255, 255, 255, 0.16)',
            isGlass: false,
            radius: 22,
        };

        let modStyle = '';
        try {
            if (typeof mod.style === 'function')
                modStyle = mod.style(theme) || '';
        } catch (_) {}

        const wrapper = new St.Widget({
            width: realW,
            height: realH,
            reactive: false,
            clip_to_allocation: true,
            style: `border-radius: ${theme.radius ?? 22}px; background-color: rgba(24, 24, 30, 0.82); border: 1px solid rgba(255, 255, 255, 0.16);`,
        });

        const actor = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: `widget widget-${mod.type} widget-${mod.type}-${sizeKey}`,
            width: realW,
            height: realH,
            reactive: false,
            clip_to_allocation: true,
            style: `${modStyle}; color: ${theme.text || '#ffffff'};`,
        });
        const body = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'widget-body',
            x_expand: true,
            y_expand: true,
            clip_to_allocation: true,
        });
        actor.add_child(body);
        wrapper.add_child(actor);

        let rendered = false;
        try {
            const stubWidget = {
                id: `preview-${mod.type}-${sizeKey}`,
                type: mod.type,
                size: sizeKey,
                data: {},
            };
            if (typeof mod.render === 'function') {
                mod.render({
                    body,
                    widget: stubWidget,
                    theme,
                    weather: ctrl?._weather || null,
                    weatherLocation: ctrl?._weatherLocation || null,
                    createLabel: (text, styleClass, style = null) => {
                        const p = { text: text || '', style_class: styleClass || '', x_expand: true, x_align: Clutter.ActorAlign.START };
                        if (style) p.style = style;
                        return new St.Label(p);
                    },
                    sizeForWidget: (w) => this._realWidgetDimensions(w?.type || mod.type, w?.size || sizeKey),
                    settings,
                    events: ctrl?._eventsClient || null,
                    paneRoot: wrapper,
                    onPhotoChange: () => {},
                    suppressAppClick: () => {},
                });
                rendered = body.get_n_children() > 0;
            }
        } catch (e) {
            console.warn(`[mac-widget-gallery] preview render ${mod.type} warning: ${e}`);
            rendered = false;
        }

        if (!rendered) {
            body.destroy_all_children();
            actor.set_style('padding: 12px; color: #ffffff;');
            const iconBox = new St.BoxLayout({
                width: 40,
                height: 40,
                style: 'border-radius: 11px; background-color: rgba(255, 255, 255, 0.14); margin-bottom: 10px;',
                x_align: Clutter.ActorAlign.START,
            });
            iconBox.add_child(new St.Icon({
                icon_name: WIDGET_ICONS[mod.type] || 'application-x-executable-symbolic',
                icon_size: 22,
                x_expand: true,
                y_expand: true,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                style: 'color: #ffffff;',
            }));
            body.add_child(iconBox);
            body.add_child(new St.Label({
                text: this._widgetDisplayName(mod),
                style: 'color: #ffffff; font-size: 13px; font-weight: 700;',
            }));
            body.add_child(new St.Label({
                text: safeSizeLabel(sizeKey),
                style: 'color: rgba(255, 255, 255, 0.58); font-size: 11px;',
            }));
        }

        wrapper.set_pivot_point(0.0, 0.0);
        wrapper.set_scale(scale, scale);

        const scaledWrap = new Clutter.Actor({
            width: scaledW,
            height: scaledH,
            clip_to_allocation: true,
            reactive: false,
        });
        scaledWrap.add_child(wrapper);
        return { actor: scaledWrap, w: scaledW, h: scaledH };
    }

    _placeWidget(type, sizeKey, dropX, dropY) {
        if (this._controller?.addWidgetAt) {
            this._controller.addWidgetAt(type, sizeKey, dropX, dropY);
        } else {
            addWidgetToSettingsFallback(type, sizeKey, dropX, dropY);
        }
    }

    _makePreviewCard(mod, sizeKey) {
        const preview = this._renderRealWidgetPreview(mod, sizeKey);

        // Exact-sized holder so '+' sits directly on the top-left corner of the widget
        const holder = new Clutter.Actor({
            layout_manager: new Clutter.BinLayout(),
            width: preview.w + 10,
            height: preview.h + 10,
            reactive: true,
            y_align: Clutter.ActorAlign.START,
        });

        const previewSlot = new St.Bin({
            x: 8,
            y: 8,
            width: preview.w,
            height: preview.h,
            reactive: true,
            style: 'border-radius: 18px; background-color: rgba(24, 24, 30, 0.72); border: 1px solid rgba(255, 255, 255, 0.16);',
        });
        previewSlot.set_child(preview.actor);
        holder.add_child(previewSlot);

        const plusBtn = new St.Button({
            width: 24,
            height: 24,
            x: 0,
            y: 0,
            reactive: true,
            opacity: 0,
            style: `
                background-color: #34c759;
                border-radius: 999px;
                border: 1.5px solid rgba(255, 255, 255, 0.45);
                box-shadow: 0 2px 6px rgba(0, 0, 0, 0.35);
            `,
            child: new St.Icon({
                icon_name: 'list-add-symbolic',
                icon_size: 14,
                style: 'color: #ffffff;',
            }),
        });
        holder.add_child(plusBtn);

        holder.connect('enter-event', () => {
            plusBtn.ease({ opacity: 255, duration: 120, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
            return Clutter.EVENT_PROPAGATE;
        });
        holder.connect('leave-event', () => {
            plusBtn.ease({ opacity: 0, duration: 120, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
            return Clutter.EVENT_PROPAGATE;
        });

        plusBtn.connect('clicked', () => {
            this._placeWidget(mod.type, sizeKey, null, null);
        });

        previewSlot.connect('button-press-event', (_actor, event) => {
            if (event.get_button() !== 1)
                return Clutter.EVENT_PROPAGATE;
            this._startGalleryDrag(mod, sizeKey, event);
            return Clutter.EVENT_STOP;
        });

        return holder;
    }

    _startGalleryDrag(mod, sizeKey, event) {
        this._cancelGalleryDrag();
        const [startX, startY] = event.get_coords();
        const preview = this._renderRealWidgetPreview(mod, sizeKey);

        const ghost = new St.Bin({
            width: preview.w,
            height: preview.h,
            x: Math.round(startX - preview.w / 2),
            y: Math.round(startY - preview.h / 2),
            child: preview.actor,
        });
        Main.layoutManager.uiGroup.add_child(ghost);

        const ui = this._cached;
        const hold = createHoldWatch(BUTTON1_MASK);
        let grab = null;
        try { grab = global.stage.grab(global.stage); } catch (_) {}

        let moved = false;
        let galleryHidden = false;

        const hideGalleryForDrag = () => {
            if (galleryHidden)
                return;
            galleryHidden = true;
            ui?.root?.ease({ opacity: 0, duration: 150, mode: Clutter.AnimationMode.EASE_OUT_CUBIC });
            ui?.glassBg?.ease({ opacity: 0, duration: 150, mode: Clutter.AnimationMode.EASE_OUT_CUBIC });
        };

        const restoreGalleryAfterDrag = () => {
            if (!galleryHidden || !this._isOpen)
                return;
            galleryHidden = false;
            ui?.root?.ease({ opacity: 255, duration: 180, mode: Clutter.AnimationMode.EASE_OUT_CUBIC });
            ui?.glassBg?.ease({ opacity: 255, duration: 180, mode: Clutter.AnimationMode.EASE_OUT_CUBIC });
        };

        const finishDrop = (rx, ry) => {
            this._cancelGalleryDrag();
            restoreGalleryAfterDrag();
            if (moved) {
                this._placeWidget(mod.type, sizeKey, rx - preview.w / 2, ry - preview.h / 2);
            } else {
                this._placeWidget(mod.type, sizeKey, null, null);
            }
        };

        const dragId = global.stage.connect('captured-event', (_stage, ev) => {
            const t = ev.type();
            if (t === Clutter.EventType.MOTION || t === Clutter.EventType.MOTION_NOTIFY) {
                const [mx, my] = ev.get_coords();
                if (!hold.held(ev)) {
                    finishDrop(mx, my);
                    return Clutter.EVENT_STOP;
                }
                if (!moved && Math.hypot(mx - startX, my - startY) > 6) {
                    moved = true;
                    hideGalleryForDrag();
                }
                ghost.set_position(Math.round(mx - preview.w / 2), Math.round(my - preview.h / 2));
                return Clutter.EVENT_STOP;
            }
            if (t === Clutter.EventType.BUTTON_RELEASE) {
                const [rx, ry] = ev.get_coords();
                finishDrop(rx, ry);
                return Clutter.EVENT_STOP;
            }
            if (t === Clutter.EventType.KEY_PRESS && ev.get_key_symbol() === Clutter.KEY_Escape) {
                this._cancelGalleryDrag();
                restoreGalleryAfterDrag();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this._dragState = { ghost, dragId, grab };
    }

    _cancelGalleryDrag() {
        if (!this._dragState)
            return;
        try { global.stage.disconnect(this._dragState.dragId); } catch (_) {}
        try { this._dragState.grab?.dismiss?.(); } catch (_) {}
        try { this._dragState.ghost?.destroy(); } catch (_) {}
        this._dragState = null;
    }

    _attachStageCloseHandler() {
        this._detachStageCloseHandler();
        // Close only via the "Готово" button (do not close on outside clicks)
    }

    _detachStageCloseHandler() {
        if (this._stageCaptureId) {
            try { global.stage.disconnect(this._stageCaptureId); } catch (_) {}
            this._stageCaptureId = 0;
        }
    }

    destroy() {
        this.close();
        if (this._cached) {
            try { this._cached.backdrop?.destroy(); } catch (_) {}
            this._cached = null;
        }
    }
}
