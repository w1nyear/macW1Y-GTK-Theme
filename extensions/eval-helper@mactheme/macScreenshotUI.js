// SPDX-License-Identifier: GPL-3.0-or-later

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';
import { getLocale, t } from './mac_i18n.js';

const SCREENSHOT_DEFAULTS = {
    blur: 16,
    tint: 14,
    shadow: 28,
};

const TOOLBAR_RADIUS = 18;
const OPTIONS_RADIUS = 14;
const OPEN_ANIM_MS = 240;
const CLOSE_ANIM_MS = 200;

const ACCENT_HEX = {
    blue: '#3579f7',
    teal: '#30b0c7',
    green: '#78b956',
    yellow: '#f6c844',
    orange: '#e9893a',
    red: '#ec5f5d',
    pink: '#e45c9c',
    purple: '#9a54a3',
    slate: '#8c8b8c',
    brown: '#a27447',
};

const SS_KEY_MAP = {
    tip_photo_screen: ['ss_tip_photo_screen', 'Capture Entire Screen'],
    tip_photo_window: ['ss_tip_photo_window', 'Capture Selected Window'],
    tip_photo_area: ['ss_tip_photo_area', 'Capture Selected Portion'],
    tip_video_screen: ['ss_tip_video_screen', 'Record Entire Screen'],
    tip_video_window: ['ss_tip_video_window', 'Record Selected Window'],
    tip_video_area: ['ss_tip_video_area', 'Record Selected Portion'],
    options: ['ss_options', 'Options'],
    capture: ['ss_capture', 'Capture'],
    record: ['ss_record', 'Record'],
    save_to: ['ss_save_to', 'Save to'],
    other_location: ['ss_other_location', 'Other Location…'],
    timer: ['ss_timer', 'Timer'],
    timer_none: ['ss_none', 'None'],
    timer_3s: ['ss_timer_3s', '3 seconds'],
    timer_5s: ['ss_timer_5s', '5 seconds'],
    timer_10s: ['ss_timer_10s', '10 seconds'],
    opts_section: ['ss_options', 'Options'],
    floating_thumb: ['ss_floating_thumb', 'Show Floating Thumbnail'],
    remember_sel: ['ss_remember_sel', 'Remember Last Selection'],
    show_cursor: ['ss_show_cursor', 'Show Mouse Pointer'],
    microphone: ['ss_microphone', 'Microphone'],
    mic_none: ['ss_none', 'None'],
    capture_section: ['ss_capture_section', 'Capture'],
    show_clicks: ['ss_show_clicks', 'Show Mouse Clicks'],
    system_sound: ['ss_system_sound', 'Include System Sound'],
    rec_prefix: ['ss_rec_prefix', 'Screen Recording'],
    shot_prefix: ['screenshot', 'Screenshot'],
    sec_short: ['ss_sec_short', 's'],
    cancel: ['cancel', 'Cancel'],
};

function ssT(key) {
    const entry = SS_KEY_MAP[key];
    if (!entry) return key;
    return t(entry[0], entry[1]);
}

function readJsonFile(path) {
    try {
        if (!GLib.file_test(path, GLib.FileTest.EXISTS)) return null;
        const [ok, data] = GLib.file_get_contents(path);
        if (!ok) return null;
        const text = (data instanceof Uint8Array) ? new TextDecoder().decode(data) : data.toString();
        return JSON.parse(text);
    } catch (_) {
        return null;
    }
}

function writeJsonFile(path, obj) {
    try {
        const dir = GLib.path_get_dirname(path);
        GLib.mkdir_with_parents(dir, 0o755);
        GLib.file_set_contents(path, JSON.stringify(obj, null, 2) + '\n');
    } catch (_) {}
}

function getAccentHex() {
    try {
        const s = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
        return ACCENT_HEX[s.get_string('accent-color')] || '#3579f7';
    } catch (_) {
        return '#3579f7';
    }
}

function isDarkTheme() {
    try {
        const s = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
        const cs = s.get_string('color-scheme');
        if (cs === 'prefer-dark') return true;
        if (cs === 'prefer-light') return false;
        return !s.get_string('gtk-theme').toLowerCase().includes('light');
    } catch (_) {
        return true;
    }
}

function resolveUserDir(dirEnum, fallbackLeaf) {
    try {
        const p = GLib.get_user_special_dir(dirEnum);
        if (p) return p;
    } catch (_) {}
    return GLib.build_filenamev([GLib.get_home_dir(), fallbackLeaf]);
}

function loadBackdropGlassClass() {
    const ext = Main.extensionManager.lookup('liquid-glass@thinkingcoding1231.gmail.com');
    const path = ext?.path || `${GLib.get_user_data_dir()}/gnome-shell/extensions/liquid-glass@thinkingcoding1231.gmail.com`;
    return import(`file://${path}/dist/rendering/backdropGlass.js`).then(m => ({
        BackdropGlass: m.BackdropGlass,
        extPath: path,
        settings: ext?.stateObj?._settings || null,
    }));
}

class MacScreenshotController {
    constructor(extensionDir) {
        this._extensionDir = extensionDir;
        this._ui = Main.screenshotUI;
        this._destroyed = false;

        this._cfgMainPath = GLib.build_filenamev([GLib.get_user_config_dir(), 'mac-styling', 'screenshot.json']);
        this._cfgUiPath = GLib.build_filenamev([GLib.get_user_config_dir(), 'mac-styling', 'screenshot-ui.json']);
        this._stylingPath = GLib.build_filenamev([GLib.get_user_config_dir(), 'mac-styling', 'styling.json']);

        this._state = this._loadPrefs();
        this._activeIsVideo = false;
        this._activeTarget = 'area'; // 'screen' | 'window' | 'area'

        this._toolbarGlass = null;
        this._optionsGlass = null;
        this._stageSignalId = 0;
        this._countdownId = 0;
        this._thumbTimeoutId = 0;
        this._monitorsSignalId = 0;
        this._capturedSignalId = 0;
        this._clickWatchId = 0;
        this._audioSubprocess = null;
        this._audioFilePath = null;
        this._hoveredModeBtn = null;
        this._lastGlassKey = '';
        this._lastOptGlassKey = '';
        this._isClosingAnim = false;
        this._optionsOpen = false;
        this._relocatingFile = false;
        this._selectedWinWidget = null;
        this._hoveredWinWidget = null;

        this._orig = {};
        this._modeButtons = {};
        this._optionHoverItems = [];

        this._install();
    }

    _loadPrefs() {
        const mainCfg = readJsonFile(this._cfgMainPath) || {};
        const uiCfg = readJsonFile(this._cfgUiPath) || {};
        return {
            timer_delay: Number(mainCfg.timer_delay ?? 0),
            show_cursor: mainCfg.show_cursor !== undefined ? Boolean(mainCfg.show_cursor) : true,
            screencast_cursor: mainCfg.screencast_cursor !== undefined ? Boolean(mainCfg.screencast_cursor) : true,
            record_audio: Boolean(mainCfg.record_audio),
            save_location_mode: uiCfg.save_location_mode || 'default',
            save_custom_dir: uiCfg.save_custom_dir || '',
            floating_thumbnail: uiCfg.floating_thumbnail !== undefined ? Boolean(uiCfg.floating_thumbnail) : true,
            remember_selection: uiCfg.remember_selection !== undefined ? Boolean(uiCfg.remember_selection) : true,
            mic_device: uiCfg.mic_device || '',
            show_mouse_clicks: Boolean(uiCfg.show_mouse_clicks),
            record_system_audio: Boolean(uiCfg.record_system_audio),
            last_is_video: Boolean(uiCfg.last_is_video),
            last_target: uiCfg.last_target || 'area',
        };
    }

    _savePrefs() {
        const mainCfg = readJsonFile(this._cfgMainPath) || {};
        mainCfg.timer_delay = this._state.timer_delay;
        mainCfg.show_cursor = this._state.show_cursor;
        mainCfg.screencast_cursor = this._state.show_cursor;
        mainCfg.record_audio = Boolean(this._state.mic_device || this._state.record_system_audio);
        writeJsonFile(this._cfgMainPath, mainCfg);

        writeJsonFile(this._cfgUiPath, {
            save_location_mode: this._state.save_location_mode,
            save_custom_dir: this._state.save_custom_dir,
            floating_thumbnail: this._state.floating_thumbnail,
            remember_selection: this._state.remember_selection,
            mic_device: this._state.mic_device,
            show_mouse_clicks: this._state.show_mouse_clicks,
            record_system_audio: this._state.record_system_audio,
            last_is_video: this._state.last_is_video,
            last_target: this._state.last_target,
        });
    }

    _readGlassStyling() {
        const s = readJsonFile(this._stylingPath) || {};
        const blur = (typeof s.screenshot_blur === 'number') ? s.screenshot_blur : SCREENSHOT_DEFAULTS.blur;
        const tint = (typeof s.screenshot_tint === 'number') ? s.screenshot_tint : SCREENSHOT_DEFAULTS.tint;
        const shadow = (typeof s.screenshot_shadow === 'number') ? s.screenshot_shadow : SCREENSHOT_DEFAULTS.shadow;
        return {
            blur,
            tint,
            shadow,
            refraction: (typeof s.liquid_refraction === 'number') ? s.liquid_refraction / 100.0 : 0.85,
            chroma: (typeof s.liquid_chroma === 'number') ? (s.liquid_chroma / 100.0 * 0.04) : 0.008,
            rim: (typeof s.liquid_rim === 'number') ? (s.liquid_rim / 100.0 * 0.40) : 0.24,
            specular: (typeof s.liquid_specular === 'number') ? (s.liquid_specular / 100.0 * 0.40) : 0.08,
            menuBlur: (typeof s.menu_blur === 'number') ? s.menu_blur : 9,
            menuTint: (typeof s.menu_tint === 'number') ? s.menu_tint : 20,
            menuShadow: (typeof s.menu_shadow_strength === 'number') ? s.menu_shadow_strength : 30,
        };
    }

    _svgIcon(filename, size = 20) {
        const file = this._extensionDir.get_child('icons').get_child(filename);
        return new St.Icon({
            gicon: new Gio.FileIcon({ file }),
            icon_size: size,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
    }

    _install() {
        const ui = this._ui;
        if (!ui) return;

        // 1. Suppress GNOME default controls
        ui._typeButtonContainer?.hide();
        ui._bottomRowContainer?.hide();
        if (ui._closeButton) {
            ui._closeButton.hide();
            ui._closeButton.opacity = 0;
            ui._closeButton.reactive = false;
        }
        this._origPanelStyle = ui._panel.style;
        this._origPanelXAlign = ui._panel.x_align;
        ui._panel.x_align = Clutter.ActorAlign.CENTER;
        ui._panel.style = 'background-color: transparent !important; background: none !important; border: none !important; box-shadow: none !important; padding: 0px !important; margin-bottom: 92px !important; spacing: 0px !important;';

        // Hide native GNOME Tooltip widgets attached directly to old buttons
        for (const child of ui.get_children()) {
            if (child?.has_style_class_name?.('screenshot-ui-tooltip')) {
                child.hide();
                child._macSuppressed = true;
            }
        }

        // 2. Build 1:1 macOS Screenshot Toolbar Pill
        this._buildWindowHighlights();
        this._buildToolbar();
        this._buildTooltip();
        this._buildOptionsPopup();
        this._buildCountdownPill();
        this._decorateAreaSelector();
        this._removeFullscreenDimming();

        // 3. Watch monitor changes to re-apply transparent shades
        this._monitorsSignalId = Main.layoutManager.connect('monitors-changed', () => {
            this._removeFullscreenDimming();
        });

        // 4. Override ScreenshotUI lifecycle methods cleanly
        this._hookScreenshotUI();

        // 5. Initialize Liquid Glass overlays
        this._initGlasses().catch(() => {});

        // Expose live sync handle for mac-styling-settings
        globalThis._macSyncScreenshotStyling = () => {
            this._applyGlassUniforms();
            this._syncGlass();
        };
    }

    _buildToolbar() {
        const ui = this._ui;
        this._bar = new St.BoxLayout({
            name: 'mac-screenshot-bar',
            style_class: 'mac-screenshot-bar',
            orientation: Clutter.Orientation.HORIZONTAL,
            reactive: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._bar.set_pivot_point(0.5, 0.5);
        this._updateBarFallbackStyle();

        // 1. Close button (inside left edge, Photos 1-3)
        this._closeBtn = new St.Button({
            style_class: 'mac-screenshot-close-btn',
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
            child: this._svgIcon('mac-shot-close.svg', 13),
        });
        this._styleCloseBtn(false);
        this._closeBtn.connect('notify::hover', () => this._styleCloseBtn(this._closeBtn.hover));
        this._closeBtn.connect('clicked', () => ui.close());
        this._bar.add_child(this._closeBtn);

        // 2. 3 Photo mode buttons
        const photoModes = [
            ['photo-screen', 'mac-shot-screen.svg', 'tip_photo_screen', false, 'screen'],
            ['photo-window', 'mac-shot-window.svg', 'tip_photo_window', false, 'window'],
            ['photo-area', 'mac-shot-area.svg', 'tip_photo_area', false, 'area'],
        ];
        for (const [key, svg, tipKey, isVideo, target] of photoModes) {
            this._bar.add_child(this._createModeBtn(key, svg, tipKey, isVideo, target));
        }

        this._bar.add_child(this._createDivider());

        // 3. 3 Video mode buttons
        const videoModes = [
            ['video-screen', 'mac-rec-screen.svg', 'tip_video_screen', true, 'screen'],
            ['video-window', 'mac-rec-window.svg', 'tip_video_window', true, 'window'],
            ['video-area', 'mac-rec-area.svg', 'tip_video_area', true, 'area'],
        ];
        for (const [key, svg, tipKey, isVideo, target] of videoModes) {
            this._bar.add_child(this._createModeBtn(key, svg, tipKey, isVideo, target));
        }

        this._bar.add_child(this._createDivider());

        // 4. Options dropdown button ("Параметри ⌄")
        this._optionsBtn = new St.Button({
            style_class: 'mac-screenshot-options-btn',
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const optRow = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'spacing: 5px;',
        });
        this._optionsBtnLabel = new St.Label({
            text: ssT('options'),
            y_align: Clutter.ActorAlign.CENTER,
            style: 'font-size: 13px; font-weight: 500; color: #ffffff;',
        });
        this._optionsChevron = new St.Icon({
            icon_name: 'pan-down-symbolic',
            icon_size: 12,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'color: rgba(255, 255, 255, 0.82);',
        });
        optRow.add_child(this._optionsBtnLabel);
        optRow.add_child(this._optionsChevron);
        this._optionsBtn.set_child(optRow);
        this._styleOptionsBtn(false);
        this._optionsBtn.connect('notify::hover', () => this._styleOptionsBtn(this._optionsBtn.hover));
        this._optionsBtn.connect('clicked', () => this._toggleOptionsPopup());
        this._bar.add_child(this._optionsBtn);

        // 5. Primary Capture / Record blue action pill
        this._actionBtn = new St.Button({
            style_class: 'mac-screenshot-action-btn',
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._actionLabel = new St.Label({
            text: ssT('capture'),
            y_align: Clutter.ActorAlign.CENTER,
            x_align: Clutter.ActorAlign.CENTER,
            style: 'font-size: 13px; font-weight: 600; color: #ffffff;',
        });
        this._actionBtn.set_child(this._actionLabel);
        this._styleActionBtn(false);
        this._actionBtn.connect('notify::hover', () => this._styleActionBtn(this._actionBtn.hover));
        this._actionBtn.connect('clicked', () => this._onActionClicked());
        this._bar.add_child(this._actionBtn);

        ui._panel.add_child(this._bar);
    }

    _createDivider() {
        return new St.Widget({
            style: 'width: 1px; height: 22px; background-color: rgba(255, 255, 255, 0.22); margin: 0px 6px;',
            y_align: Clutter.ActorAlign.CENTER,
        });
    }

    _createModeBtn(key, svgFile, tipKey, isVideo, target) {
        const btn = new St.Button({
            style_class: 'mac-screenshot-mode-btn',
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
            child: this._svgIcon(svgFile, 22),
        });
        btn._macKey = key;
        btn._macTipKey = tipKey;
        btn._macIsVideo = isVideo;
        btn._macTarget = target;
        btn.connect('notify::hover', () => {
            this._refreshModeButtonsVisual();
            if (btn.hover) {
                this._showTooltip(btn, ssT(tipKey));
            } else if (this._hoveredModeBtn === btn) {
                this._hideTooltip();
            }
        });
        btn.connect('clicked', () => {
            this._closeOptionsPopup(true);
            this._setModeAndTarget(isVideo, target);
        });
        this._modeButtons[key] = btn;
        return btn;
    }

    _styleCloseBtn(hover) {
        const bg = hover ? 'rgba(255, 255, 255, 0.72)' : 'rgba(255, 255, 255, 0.56)';
        this._closeBtn.style = `width: 22px; height: 22px; min-width: 22px; min-height: 22px; border-radius: 9999px; background-color: ${bg}; margin-left: 2px; margin-right: 8px; padding: 0px; border: none;`;
    }

    _styleOptionsBtn(hover) {
        const bg = this._optionsOpen
            ? 'rgba(255, 255, 255, 0.20)'
            : (hover ? 'rgba(255, 255, 255, 0.12)' : 'transparent');
        this._optionsBtn.style = `height: 32px; padding: 0px 10px; border-radius: 8px; background-color: ${bg}; margin-right: 6px; border: none;`;
    }

    _styleActionBtn(hover) {
        const base = this._countdownId ? '#ff453a' : getAccentHex();
        this._actionBtn.style = `height: 34px; min-width: 74px; padding: 0px 16px; border-radius: 10px; background-color: ${base}; border: 1px solid rgba(255, 255, 255, 0.16); box-shadow: 0 2px 8px rgba(0, 0, 0, 0.25);`;
    }

    _updateBarFallbackStyle() {
        if (!this._bar) return;
        if (this._toolbarGlass) {
            this._bar.style = 'background-color: transparent !important; background: none !important; border-radius: 18px; border: 1px solid rgba(255, 255, 255, 0.22); padding: 6px 8px 6px 10px; spacing: 2px;';
        } else {
            const { tint } = this._readGlassStyling();
            const alpha = Math.max(0.55, Math.min(0.90, 0.60 + (tint / 100.0) * 0.30)).toFixed(2);
            this._bar.style = `background-color: rgba(34, 34, 36, ${alpha}) !important; border-radius: 18px; border: 1px solid rgba(255, 255, 255, 0.20); box-shadow: 0 12px 34px rgba(0, 0, 0, 0.45); padding: 6px 8px 6px 10px; spacing: 2px;`;
        }
    }

    _refreshModeButtonsVisual() {
        const activeKey = `${this._activeIsVideo ? 'video' : 'photo'}-${this._activeTarget}`;
        for (const [key, btn] of Object.entries(this._modeButtons)) {
            const selected = (key === activeKey);
            const hover = btn.hover;
            const bg = selected
                ? 'rgba(255, 255, 255, 0.20)'
                : (hover ? 'rgba(255, 255, 255, 0.10)' : 'transparent');
            const border = selected
                ? '1px solid rgba(255, 255, 255, 0.14)'
                : '1px solid transparent';
            btn.style = `width: 38px; height: 34px; min-width: 38px; min-height: 34px; border-radius: 9px; background-color: ${bg}; border: ${border}; margin: 0px 2px; padding: 0px;`;
        }
        if (this._actionLabel) {
            this._actionLabel.text = this._countdownId
                ? ssT('cancel')
                : (this._activeIsVideo ? ssT('record') : ssT('capture'));
        }
    }

    _setModeAndTarget(isVideo, target) {
        const ui = this._ui;
        this._activeIsVideo = Boolean(isVideo);
        this._activeTarget = target;
        if (this._state.remember_selection) {
            this._state.last_is_video = this._activeIsVideo;
            this._state.last_target = this._activeTarget;
            this._savePrefs();
        }

        // Sync underlying ScreenshotUI targets without letting it hide window selection in video mode
        if (this._activeIsVideo) {
            ui._castButton.checked = true;
        } else {
            ui._shotButton.checked = true;
        }

        // Apply geometry selector visibility cleanly
        ui._selectionButton.checked = (target === 'area');
        ui._screenButton.checked = (target === 'screen');
        ui._windowButton.checked = (target === 'window');

        // Keep desktop un-darkened across all modes
        if (this._activeIsVideo) {
            ui._stageScreenshotContainer.hide();
            ui._stageScreenshotContainer.opacity = 0;
        } else {
            ui._stageScreenshotContainer.show();
            ui._stageScreenshotContainer.opacity = 255;
        }

        this._removeFullscreenDimming();
        this._syncWindowModeOverlays();
        this._refreshModeButtonsVisual();
        if (this._optionsOpen) {
            this._rebuildOptionsContent();
        }
    }

    _buildTooltip() {
        this._tooltip = new St.Label({
            name: 'mac-screenshot-tooltip',
            style_class: 'mac-screenshot-tooltip',
            visible: false,
            opacity: 0,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.START,
            style: 'background-color: rgba(36, 36, 38, 0.88); border: 1px solid rgba(255, 255, 255, 0.18); border-radius: 7px; color: #ffffff; font-size: 12px; font-weight: 500; padding: 4px 10px; box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);',
        });
        this._ui._primaryMonitorBin.add_child(this._tooltip);
    }

    _showTooltip(btn, text) {
        if (this._optionsOpen || !btn || !this._tooltip) return;
        this._hoveredModeBtn = btn;
        this._tooltip.text = text;
        this._tooltip.show();
        const bin = this._ui._primaryMonitorBin;
        if (bin) {
            try { bin.set_child_above_sibling(this._tooltip, null); } catch (_) {}
        }
        const mon = Main.layoutManager.primaryMonitor;
        if (!mon) return;
        const [bx, by] = btn.get_transformed_position();
        const [bw] = btn.get_transformed_size();
        const [, natW] = this._tooltip.get_preferred_width(-1);
        const [, natH] = this._tooltip.get_preferred_height(natW);
        const lx = Math.max(8, Math.min(mon.width - natW - 8, Math.round((bx - mon.x) + (bw - natW) / 2)));
        const ly = Math.max(8, Math.round((by - mon.y) - natH - 12));
        this._tooltip.set_position(lx, ly);
        this._tooltip.remove_all_transitions();
        this._tooltip.ease({
            opacity: 255,
            duration: 120,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    _hideTooltip() {
        this._hoveredModeBtn = null;
        if (!this._tooltip) return;
        this._tooltip.remove_all_transitions();
        this._tooltip.ease({
            opacity: 0,
            duration: 90,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (!this._hoveredModeBtn) this._tooltip.hide();
            },
        });
    }

    _buildCountdownPill() {
        this._countdownBox = new St.BoxLayout({
            visible: false,
            opacity: 0,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.START,
            style: 'background-color: rgba(28, 28, 30, 0.86); border: 1px solid rgba(255, 255, 255, 0.22); border-radius: 16px; padding: 10px 22px; box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);',
        });
        this._countdownLabel = new St.Label({
            text: '',
            style: 'font-size: 28px; font-weight: 700; color: #ffffff;',
        });
        this._countdownBox.add_child(this._countdownLabel);
        this._ui._primaryMonitorBin.add_child(this._countdownBox);
    }

    _buildOptionsPopup() {
        this._optionsPopup = new St.Widget({
            name: 'mac-screenshot-options-popup',
            layout_manager: new Clutter.BinLayout(),
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.START,
            visible: false,
            opacity: 0,
            reactive: true,
        });
        this._optionsPopup.set_pivot_point(0.5, 1.0);

        this._optHoverPill = new St.Widget({
            name: 'mac-screenshot-hover-pill',
            reactive: false,
            opacity: 0,
            x_expand: false,
            y_expand: false,
        });
        this._optionsPopup.add_child(this._optHoverPill);

        this._optionsListBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            style: 'width: 286px; padding: 6px; spacing: 1px;',
        });
        this._optionsPopup.add_child(this._optionsListBox);
        this._ui._primaryMonitorBin.add_child(this._optionsPopup);
    }

    _getAvailableMics() {
        const list = [];
        try {
            const mc = Volume.getMixerControl();
            const sources = mc?.get_sources ? mc.get_sources() : [];
            for (const src of sources) {
                const name = src?.get_name?.() || '';
                if (!name || name.includes('.monitor')) continue;
                const desc = src.get_description?.() || src.get_port?.()?.human_port || name;
                list.push({ name, desc });
            }
        } catch (_) {}
        return list;
    }

    _rebuildOptionsContent() {
        this._optionsListBox.destroy_all_children();
        this._optionHoverItems = [];
        const addHdr = (txt) => {
            this._optionsListBox.add_child(new St.Label({
                text: txt,
                style: 'font-size: 11px; font-weight: 600; color: rgba(255, 255, 255, 0.50); padding: 5px 10px 3px 28px;',
            }));
        };
        const addSep = () => {
            this._optionsListBox.add_child(new St.Widget({
                style: 'height: 1px; background-color: rgba(255, 255, 255, 0.14); margin: 5px 10px;',
                x_expand: true,
            }));
        };
        const addItem = (label, checked, onClick) => {
            const row = new St.Button({
                reactive: true,
                can_focus: true,
                x_expand: true,
                style: 'padding: 5px 10px 5px 8px; border-radius: 7px; background-color: transparent;',
            });
            const box = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
                style: 'spacing: 6px;',
            });
            const checkLbl = new St.Label({
                text: checked ? '✓' : '',
                y_align: Clutter.ActorAlign.CENTER,
                style: 'width: 14px; font-size: 12px; font-weight: 700; color: #ffffff; text-align: center;',
            });
            const txtLbl = new St.Label({
                text: label,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
                x_align: Clutter.ActorAlign.START,
                style: 'font-size: 13px; font-weight: 400; color: #ffffff;',
            });
            if (txtLbl.clutter_text) {
                txtLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            }
            box.add_child(checkLbl);
            box.add_child(txtLbl);
            row.set_child(box);
            row.connect('notify::hover', () => {
                if (row.hover) {
                    this._glideOptionPillTo(row);
                } else {
                    const anyHover = this._optionHoverItems.find(it => it.hover);
                    if (anyHover) {
                        this._glideOptionPillTo(anyHover);
                    } else {
                        this._hideOptionPill();
                    }
                }
            });
            row.connect('clicked', () => {
                onClick();
            });
            this._optionHoverItems.push(row);
            this._optionsListBox.add_child(row);
        };

        // 1. Save To
        addHdr(ssT('save_to'));
        const primaryFolderLabel = this._activeIsVideo ? t('videos_folder', 'Відео') : t('bookmark_pictures', 'Фото');
        const oppositeFolderLabel = this._activeIsVideo ? t('bookmark_pictures', 'Фото') : t('videos_folder', 'Відео');
        const oppositeKey = this._activeIsVideo ? 'pictures' : 'videos';
        const mode = this._state.save_location_mode;

        addItem(primaryFolderLabel, mode === 'default', () => {
            this._state.save_location_mode = 'default';
            this._savePrefs();
            this._rebuildOptionsContent();
        });
        addItem(t('bookmark_desktop', 'Робочий стіл'), mode === 'desktop', () => {
            this._state.save_location_mode = 'desktop';
            this._savePrefs();
            this._rebuildOptionsContent();
        });
        addItem(t('bookmark_documents', 'Документи'), mode === 'documents', () => {
            this._state.save_location_mode = 'documents';
            this._savePrefs();
            this._rebuildOptionsContent();
        });
        addItem(t('bookmark_downloads', 'Завантаження'), mode === 'downloads', () => {
            this._state.save_location_mode = 'downloads';
            this._savePrefs();
            this._rebuildOptionsContent();
        });
        addItem(oppositeFolderLabel, mode === oppositeKey, () => {
            this._state.save_location_mode = oppositeKey;
            this._savePrefs();
            this._rebuildOptionsContent();
        });
        const customSuffix = (mode === 'custom' && this._state.save_custom_dir)
            ? `${ssT('other_location')} (${GLib.path_get_basename(this._state.save_custom_dir)})`
            : ssT('other_location');
        addItem(customSuffix, mode === 'custom', () => {
            this._pickCustomFolder();
        });

        addSep();

        // 2. Timer
        addHdr(ssT('timer'));
        const curTimer = this._state.timer_delay;
        addItem(ssT('timer_none'), curTimer === 0, () => {
            this._state.timer_delay = 0;
            this._savePrefs();
            this._rebuildOptionsContent();
        });
        if (curTimer === 1) {
            addItem(ssT('timer_3s'), true, () => {
                this._state.timer_delay = 1;
                this._savePrefs();
                this._rebuildOptionsContent();
            });
        }
        addItem(ssT('timer_5s'), curTimer === 2, () => {
            this._state.timer_delay = 2;
            this._savePrefs();
            this._rebuildOptionsContent();
        });
        addItem(ssT('timer_10s'), curTimer === 3, () => {
            this._state.timer_delay = 3;
            this._savePrefs();
            this._rebuildOptionsContent();
        });

        addSep();

        // 3. Options
        addHdr(ssT('opts_section'));
        addItem(ssT('floating_thumb'), this._state.floating_thumbnail, () => {
            this._state.floating_thumbnail = !this._state.floating_thumbnail;
            this._savePrefs();
            this._rebuildOptionsContent();
        });
        addItem(ssT('remember_sel'), this._state.remember_selection, () => {
            this._state.remember_selection = !this._state.remember_selection;
            this._savePrefs();
            this._rebuildOptionsContent();
        });
        addItem(ssT('show_cursor'), this._state.show_cursor, () => {
            this._state.show_cursor = !this._state.show_cursor;
            if (this._ui._showPointerButton) {
                this._ui._showPointerButton.checked = this._state.show_cursor;
            }
            this._savePrefs();
            this._rebuildOptionsContent();
        });

        addSep();

        // 4. Microphone (real PipeWire/Pulse sources)
        addHdr(ssT('microphone'));
        const mics = this._getAvailableMics();
        if (this._state.mic_device && !mics.some(m => m.name === this._state.mic_device)) {
            this._state.mic_device = '';
        }
        addItem(ssT('mic_none'), !this._state.mic_device, () => {
            this._state.mic_device = '';
            this._savePrefs();
            this._rebuildOptionsContent();
        });
        for (const mic of mics) {
            addItem(mic.desc, this._state.mic_device === mic.name, () => {
                this._state.mic_device = mic.name;
                this._savePrefs();
                this._rebuildOptionsContent();
            });
        }

        addSep();

        // 5. Capture / Recording extra toggles
        addHdr(ssT('capture_section'));
        addItem(ssT('show_clicks'), this._state.show_mouse_clicks, () => {
            this._state.show_mouse_clicks = !this._state.show_mouse_clicks;
            this._savePrefs();
            this._rebuildOptionsContent();
        });
        addItem(ssT('system_sound'), this._state.record_system_audio, () => {
            this._state.record_system_audio = !this._state.record_system_audio;
            this._savePrefs();
            this._rebuildOptionsContent();
        });
    }

    _glideOptionPillTo(row) {
        if (!this._optHoverPill || !row) return;
        const dark = isDarkTheme();
        const hoverBg = dark ? 'rgba(255, 255, 255, 0.16)' : 'rgba(0, 0, 0, 0.08)';
        this._optHoverPill.style = `background-color: ${hoverBg}; border-radius: 7px;`;
        const box = row.get_allocation_box();
        const x = Math.round(box.x1);
        const y = Math.round(box.y1);
        const w = Math.max(20, Math.round(box.x2 - box.x1));
        const h = Math.max(20, Math.round(box.y2 - box.y1));

        this._optHoverPill.remove_all_transitions();
        if (this._optHoverPill.opacity < 5 || this._optHoverPill.width < 10) {
            this._optHoverPill.set_position(x, y);
            this._optHoverPill.set_size(w, h);
            this._optHoverPill.ease({
                opacity: 255,
                duration: 110,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        } else {
            this._optHoverPill.ease({
                x,
                y,
                width: w,
                height: h,
                opacity: 255,
                duration: 120,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }
    }

    _hideOptionPill() {
        if (!this._optHoverPill) return;
        this._optHoverPill.remove_all_transitions();
        this._optHoverPill.ease({
            opacity: 0,
            duration: 90,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    _toggleOptionsPopup() {
        if (this._optionsOpen) {
            this._closeOptionsPopup();
        } else {
            this._openOptionsPopup();
        }
    }

    _openOptionsPopup() {
        this._hideTooltip();
        this._rebuildOptionsContent();
        this._optionsOpen = true;
        this._styleOptionsBtn(false);
        this._optHoverPill.opacity = 0;

        if (this._optionsGlass) {
            this._optionsPopup.style = 'background-color: transparent !important; border-radius: 14px; border: 1px solid rgba(255, 255, 255, 0.22);';
        } else {
            this._optionsPopup.style = 'background-color: rgba(34, 34, 38, 0.92) !important; border-radius: 14px; border: 1px solid rgba(255, 255, 255, 0.20); box-shadow: 0 12px 36px rgba(0, 0, 0, 0.50);';
        }

        const mon = Main.layoutManager.primaryMonitor;
        if (!mon) return;
        this._optionsPopup.show();
        const [, natW] = this._optionsPopup.get_preferred_width(-1);
        const [, natH] = this._optionsPopup.get_preferred_height(natW);
        const [bx, by] = this._bar.get_transformed_position();
        const [bw] = this._bar.get_transformed_size();
        const [ox, , ow] = this._optionsBtn.get_transformed_position().concat(this._optionsBtn.get_transformed_size());

        const anchorCenter = (ox - mon.x) + (ow / 2);
        let px = Math.round(anchorCenter - natW * 0.55);
        const maxX = Math.max(8, Math.round((bx - mon.x) + bw - natW));
        px = Math.max(8, Math.min(mon.width - natW - 8, Math.min(maxX + 40, px)));
        const py = Math.max(8, Math.round((by - mon.y) - natH - 10));

        this._optionsPopup.set_position(px, py);
        this._optionsPopup.opacity = 0;
        this._optionsPopup.scale_x = 0.96;
        this._optionsPopup.scale_y = 0.96;
        this._optionsPopup.translation_y = 6;
        this._optionsPopup.remove_all_transitions();
        this._optionsPopup.ease({
            opacity: 255,
            scale_x: 1.0,
            scale_y: 1.0,
            translation_y: 0,
            duration: 160,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
        this._syncGlass();
    }

    _closeOptionsPopup(instantly = false) {
        if (!this._optionsOpen) return;
        this._optionsOpen = false;
        this._styleOptionsBtn(false);
        this._hideOptionPill();
        if (instantly) {
            this._optionsPopup.hide();
            this._optionsPopup.opacity = 0;
            if (this._optionsGlass) {
                this._optionsGlass.hide();
                this._optionsGlass.opacity = 0;
            }
            return;
        }
        this._optionsPopup.remove_all_transitions();
        this._optionsPopup.ease({
            opacity: 0,
            scale_x: 0.96,
            scale_y: 0.96,
            translation_y: 4,
            duration: 130,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (!this._optionsOpen) {
                    this._optionsPopup.hide();
                    if (this._optionsGlass) {
                        this._optionsGlass.hide();
                        this._optionsGlass.opacity = 0;
                    }
                }
            },
        });
    }

    _pickCustomFolder() {
        const ui = this._ui;
        this._closeOptionsPopup(true);
        ui.close(true);
        try {
            const proc = Gio.Subprocess.new(
                ['/usr/local/bin/mac-screenshot-process', '--pick-folder'],
                Gio.SubprocessFlags.STDOUT_PIPE
            );
            proc.communicate_utf8_async(null, null, (_p, res) => {
                try {
                    const [ok, stdout] = proc.communicate_utf8_finish(res);
                    const picked = (ok && stdout) ? stdout.trim() : '';
                    if (picked && GLib.file_test(picked, GLib.FileTest.IS_DIR)) {
                        this._state.save_location_mode = 'custom';
                        this._state.save_custom_dir = picked;
                        this._savePrefs();
                    }
                } catch (_) {}
                GLib.timeout_add(GLib.PRIORITY_DEFAULT, 120, () => {
                    ui.open().catch(() => {});
                    return GLib.SOURCE_REMOVE;
                });
            });
        } catch (_) {}
    }

    _resolveSaveDirectory(isVideo) {
        const m = this._state.save_location_mode;
        let dir = null;
        if (m === 'desktop') {
            dir = resolveUserDir(GLib.UserDirectory.DIRECTORY_DESKTOP, 'Desktop');
        } else if (m === 'documents') {
            dir = resolveUserDir(GLib.UserDirectory.DIRECTORY_DOCUMENTS, 'Documents');
        } else if (m === 'downloads') {
            dir = resolveUserDir(GLib.UserDirectory.DIRECTORY_DOWNLOAD, 'Downloads');
        } else if (m === 'pictures') {
            dir = resolveUserDir(GLib.UserDirectory.DIRECTORY_PICTURES, 'Pictures');
        } else if (m === 'videos') {
            dir = resolveUserDir(GLib.UserDirectory.DIRECTORY_VIDEOS, 'Videos');
        } else if (m === 'custom' && this._state.save_custom_dir) {
            dir = this._state.save_custom_dir;
        } else if (isVideo) {
            dir = GLib.build_filenamev([resolveUserDir(GLib.UserDirectory.DIRECTORY_VIDEOS, 'Videos'), 'Screencasts']);
        } else {
            return null; // Let GNOME use default Pictures/Screenshots directory
        }
        if (dir) {
            GLib.mkdir_with_parents(dir, 0o755);
        }
        return dir;
    }

    _decorateAreaSelector() {
        const ind = this._ui?._areaSelector?._areaIndicator;
        const rect = ind?._selectionRect;
        if (!rect || rect._macDashedOverlay) return;
        rect.style = 'background-color: transparent !important; border: none !important;';
        const overlay = new St.DrawingArea({
            x_expand: true,
            y_expand: true,
            reactive: false,
        });
        overlay.add_constraint(new Clutter.BindConstraint({
            source: rect,
            coordinate: Clutter.BindCoordinate.SIZE,
        }));
        overlay.connect('repaint', (area) => {
            const cr = area.get_context();
            try {
                const [w, h] = area.get_surface_size();
                if (w < 4 || h < 4) return;
                cr.setLineWidth(1.25);
                cr.setDash([5.0, 4.0], 0);
                cr.setSourceRGBA(0, 0, 0, 0.55);
                cr.rectangle(1.5, 1.5, w - 3, h - 3);
                cr.stroke();

                cr.setSourceRGBA(1, 1, 1, 0.94);
                cr.rectangle(0.75, 0.75, w - 1.5, h - 1.5);
                cr.stroke();

                // Crisp small midpoint dots matching macOS Photo 4
                cr.setDash([], 0);
                const pts = [
                    [w / 2, 2.5], [w / 2, h - 2.5],
                    [2.5, h / 2], [w - 2.5, h / 2],
                ];
                for (const [px, py] of pts) {
                    cr.arc(px, py, 2.6, 0, 2 * Math.PI);
                    cr.setSourceRGBA(1, 1, 1, 0.95);
                    cr.fillPreserve();
                    cr.setLineWidth(1.0);
                    cr.setSourceRGBA(0, 0, 0, 0.45);
                    cr.stroke();
                }
            } finally {
                try { cr.$dispose(); } catch (_) {}
            }
        });
        rect.add_child(overlay);
        rect._macDashedOverlay = overlay;

        // Compact Photo-4 style corner handles
        const sel = this._ui._areaSelector;
        const handleStyle = 'width: 7px !important; height: 7px !important; min-width: 7px !important; min-height: 7px !important; border-radius: 9999px; background-color: #ffffff; border: 1px solid rgba(0, 0, 0, 0.45); box-shadow: none;';
        for (const h of [sel._topLeftHandle, sel._topRightHandle, sel._bottomLeftHandle, sel._bottomRightHandle]) {
            if (h) h.style = handleStyle;
        }
    }

    // The shell sometimes captures the screen without a cursor image.
    // Remember the last real sprite so the pointer can still be drawn.
    _trackCursorSprite() {
        try {
            const tracker = global.backend.get_cursor_tracker();
            const remember = () => {
                try {
                    const texture = tracker.get_sprite();
                    if (!texture)
                        return;
                    const [hotX, hotY] = tracker.get_hot();
                    this._lastCursor = {texture, hotX, hotY, scale: tracker.get_scale() || 1};
                } catch (_) {}
            };
            remember();
            this._cursorTracker = tracker;
            this._cursorChangedId = tracker.connect('cursor-changed', remember);
        } catch (_) {}
    }

    _untrackCursorSprite() {
        if (this._cursorChangedId) {
            try { this._cursorTracker.disconnect(this._cursorChangedId); } catch (_) {}
            this._cursorChangedId = 0;
        }
        this._cursorTracker = null;
        this._lastCursor = null;
    }

    _snapshotCursor() {
        if (!this._lastCursor)
            return null;
        const [x, y] = global.get_pointer();
        return {...this._lastCursor, x, y};
    }

    _restoreCursorContent(snap) {
        const ui = this._ui;
        // Only when the shell captured the screen but got no cursor image
        if (!snap || !ui?.visible || !ui._cursor || ui._cursor.content || !ui._stageScreenshot?.content)
            return;
        try {
            const content = Clutter.TextureContent.new_from_texture(snap.texture, null);
            const point = {x: snap.x - snap.hotX * snap.scale, y: snap.y - snap.hotY * snap.scale};
            const [, w, h] = content.get_preferred_size();
            ui._cursor.set_content(content);
            ui._cursor.set_position(point.x, point.y);
            ui._cursor.set_size(w * snap.scale, h * snap.scale);
            ui._cursorScale = snap.scale;
            for (const win of (ui._windowSelectors || []).flatMap(s => s.windows())) {
                if (win.getCursorTexture())
                    continue;
                win.addCursorTexture(content, point, snap.scale);
                win.setCursorVisible(this._state.show_cursor);
            }
        } catch (e) {
            logError(e, 'macScreenshotUI: cursor restore failed');
        }
    }

    _removeFullscreenDimming() {
        const ui = this._ui;
        if (!ui) return;
        const setRectShades = (ind, styleVal) => {
            if (!ind) return;
            for (const r of [ind._topRect, ind._bottomRect, ind._leftRect, ind._rightRect]) {
                if (r) {
                    r.style = styleVal;
                }
            }
        };
        // Darken only the region outside the dashed selection rectangle in area mode;
        // keep inside the rectangle, fullscreen, and window modes unobstructed.
        setRectShades(
            ui._areaSelector?._areaIndicator,
            'background-color: rgba(0, 0, 0, 0.42) !important; background-image: none !important;'
        );
        setRectShades(
            ui._screencastAreaIndicator,
            'background-color: transparent !important; background: none !important;'
        );
        if (ui._areaSelector) {
            ui._areaSelector.style = 'background-color: transparent !important;';
        }
        const multiMon = (ui._screenSelectors?.length || 0) > 1;
        for (const s of (ui._screenSelectors || [])) {
            s.style = multiMon
                ? 'background-color: transparent !important; border: 2px solid st-transparentize(-st-accent-color, 0.35);'
                : 'background-color: transparent !important; border: none !important;';
        }
        for (const w of (ui._windowSelectors || [])) {
            w.style = 'background-color: transparent !important;';
            w.opacity = 0;
            w.reactive = false;
            if (w._container) {
                w._container.opacity = 0;
                w._container.reactive = false;
            }
        }
    }

    _buildWindowHighlights() {
        const bin = this._ui?._primaryMonitorBin;
        if (!bin || this._winHighlight) return;
        this._winHoverHighlight = new St.Widget({
            name: 'mac-screenshot-window-hover',
            reactive: false,
            visible: false,
            opacity: 0,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.START,
            style: 'background-color: rgba(18, 128, 255, 0.16); border: 1.5px solid rgba(86, 174, 255, 0.60); border-radius: 12px;',
        });
        this._winHighlight = new St.Widget({
            name: 'mac-screenshot-window-highlight',
            reactive: false,
            visible: false,
            opacity: 0,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.START,
            style: 'background-color: rgba(18, 128, 255, 0.28); border: 2px solid rgba(86, 174, 255, 0.88); border-radius: 12px; box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12);',
        });
        bin.insert_child_below(this._winHoverHighlight, this._ui._panel);
        bin.insert_child_below(this._winHighlight, this._ui._panel);
    }

    _getSelectableWindowsZOrdered() {
        const ui = this._ui;
        const widgets = ui?._windowSelectors?.flatMap(s => s.windows()) || [];
        if (!widgets.length) return [];

        const actors = global.get_window_actors().slice().reverse();
        const activeWs = global.workspace_manager.get_active_workspace();
        const monIdx = Main.layoutManager.primaryIndex;
        const ordered = [];
        const used = new Set();

        for (const actor of actors) {
            const meta = actor?.metaWindow;
            if (!meta || !actor.visible || meta.minimized || meta.is_override_redirect()) continue;
            if (!meta.located_on_workspace(activeWs)) continue;
            const wt = meta.window_type;
            if (wt === 1 || wt === 2 || wt === 5) continue; // Skip DESKTOP (1), DOCK (2), SPLASHSCREEN (5)
            const r = meta.get_frame_rect?.();
            if (!r || r.width < 10 || r.height < 10) continue;

            // Find matching UIWindowSelectorWindow widget on the active monitor
            const match = widgets.find(w => {
                if (used.has(w) || !w.boundingBox) return false;
                const b = w.boundingBox;
                return Math.abs(b.x - r.x) <= 2 && Math.abs(b.y - r.y) <= 2 &&
                       Math.abs(b.width - r.width) <= 2 && Math.abs(b.height - r.height) <= 2;
            });
            if (match && meta.get_monitor() === monIdx) {
                used.add(match);
                ordered.push({ widget: match, rect: r });
            }
        }

        // Fallback if compositor metadata differs slightly
        for (const w of widgets) {
            if (!used.has(w) && w.boundingBox) {
                ordered.push({ widget: w, rect: w.boundingBox });
            }
        }
        return ordered;
    }

    _placeWindowOverlay(actor, rect) {
        const mon = Main.layoutManager.primaryMonitor;
        if (!actor || !mon || !rect) return;
        const x1 = Math.max(0, Math.round(rect.x - mon.x));
        const y1 = Math.max(0, Math.round(rect.y - mon.y));
        const x2 = Math.min(mon.width, Math.round(rect.x + rect.width - mon.x));
        const y2 = Math.min(mon.height, Math.round(rect.y + rect.height - mon.y));
        const w = Math.max(0, x2 - x1);
        const h = Math.max(0, y2 - y1);
        if (w < 8 || h < 8) {
            actor.hide();
            return;
        }
        actor.set_position(x1, y1);
        actor.set_size(w, h);
        actor.opacity = 255;
        actor.show();
    }

    _selectWindowWidget(entry) {
        if (!entry?.widget) return;
        const widgets = this._ui?._windowSelectors?.flatMap(s => s.windows()) || [];
        for (const w of widgets) {
            const isSel = (w === entry.widget);
            w.checked = isSel;
            w.toggle_mode = !isSel;
        }
        this._selectedWinWidget = entry.widget;
        this._hoveredWinWidget = null;
        this._winHoverHighlight?.hide();
        this._placeWindowOverlay(this._winHighlight, entry.rect);
    }

    _findWindowAtCoords(px, py) {
        const entries = this._getSelectableWindowsZOrdered();
        for (const entry of entries) {
            const r = entry.rect;
            if (px >= r.x && px <= r.x + r.width && py >= r.y && py <= r.y + r.height) {
                return entry;
            }
        }
        return null;
    }

    _syncWindowModeOverlays() {
        const ui = this._ui;
        if (!ui) return;
        // Keep GNOME's centered thumbnail grid hidden so real desktop windows remain in place
        for (const ws of (ui._windowSelectors || [])) {
            ws.remove_all_transitions();
            ws.opacity = 0;
            ws.reactive = false;
            ws.hide();
        }
        if (this._activeTarget !== 'window') {
            this._winHighlight?.hide();
            if (this._winHighlight) this._winHighlight.opacity = 0;
            this._winHoverHighlight?.hide();
            if (this._winHoverHighlight) this._winHoverHighlight.opacity = 0;
            this._hoveredWinWidget = null;
            try { ui.set_cursor_type(Clutter.CursorType.INHERIT); } catch (_) {}
            return;
        }

        const entries = this._getSelectableWindowsZOrdered();
        let activeEntry = entries.find(e => e.widget === this._selectedWinWidget || e.widget.checked);
        if (!activeEntry && entries.length > 0) {
            activeEntry = entries[0];
        }
        if (activeEntry) {
            this._selectWindowWidget(activeEntry);
        } else {
            this._winHighlight?.hide();
        }
        try {
            const bin = ui._primaryMonitorBin;
            const ref = this._toolbarGlass || ui._panel;
            if (bin && ref) {
                if (this._winHoverHighlight) bin.set_child_below_sibling?.(this._winHoverHighlight, ref);
                if (this._winHighlight) bin.set_child_below_sibling?.(this._winHighlight, ref);
            }
        } catch (_) {}
    }

    async _initGlasses() {
        const ui = this._ui;
        const bin = ui?._primaryMonitorBin;
        if (!bin || this._destroyed) return;
        const { BackdropGlass, extPath, settings } = await loadBackdropGlassClass();
        if (this._destroyed) return;

        const excl = [ui._panel, this._bar, this._optionsPopup, this._tooltip, this._countdownBox, ui._areaSelector];
        if (!this._toolbarGlass) {
            this._toolbarGlass = new BackdropGlass({
                extensionPath: extPath,
                settings,
                logger: console,
                owner: 'screenshot-ui',
                excludeActors: excl,
            });
            this._toolbarGlass.hide();
            this._toolbarGlass.opacity = 0;
            bin.insert_child_below(this._toolbarGlass, ui._panel);
        }
        if (!this._optionsGlass) {
            this._optionsGlass = new BackdropGlass({
                extensionPath: extPath,
                settings,
                logger: console,
                owner: 'menu:screenshot-options',
                excludeActors: [...excl, this._toolbarGlass],
            });
            this._optionsGlass.hide();
            this._optionsGlass.opacity = 0;
            bin.insert_child_below(this._optionsGlass, this._optionsPopup);
        }

        this._updateBarFallbackStyle();
        this._applyGlassUniforms();
    }

    _applyGlassUniforms() {
        const cfg = this._readGlassStyling();
        const dark = isDarkTheme();
        const tColor = dark ? [0.08, 0.08, 0.09] : [0.95, 0.95, 0.97];

        const applyEffect = (g, blur, tint, shadow, radius) => {
            if (!g) return;
            const mon = Main.layoutManager.primaryMonitor;
            if (mon) {
                g.set_position(0, 0);
                g.set_size(mon.width, mon.height);
                g.setResolution(mon.width, mon.height);
            }
            g.setIsDock(false);
            g.setCornerSmoothingEnabled(0.0);
            g.setCornerRadius(radius);
            g.setTintColor(tColor[0], tColor[1], tColor[2]);
            g.setTintStrength(Math.max(0.0, Math.min(1.0, tint / 100.0)));
            g.setBlurRadius(Math.max(0.0, blur));
            g.setPadding(0);
            const eff = g._effect || g.effect;
            if (eff) {
                try {
                    eff.setSurfaceLightEnabled?.(true);
                    eff._setFloat?.('displacement_scale', cfg.refraction * 130.0);
                    eff._setFloat?.('ior', 1.0 + cfg.refraction * 0.8);
                    eff._setFloat?.('rim_intensity', cfg.rim);
                    eff._setFloat?.('specular_intensity', cfg.specular);
                    eff._setFloat?.('chroma_strength', cfg.chroma);
                    eff._setFloat?.('shadow_intensity', Math.max(0.0, Math.min(1.0, shadow / 100.0)));
                    eff._setFloat?.('shadow_radius', Math.max(0.0, shadow * 0.5));
                    eff._setFloat?.('ao_intensity', 0.06);
                    eff.queue_repaint?.();
                } catch (_) {}
            }
        };

        applyEffect(this._toolbarGlass, cfg.blur, cfg.tint, cfg.shadow, TOOLBAR_RADIUS);
        applyEffect(this._optionsGlass, cfg.menuBlur, cfg.menuTint, cfg.menuShadow, OPTIONS_RADIUS);
        this._lastGlassKey = '';
        this._lastOptGlassKey = '';
    }

    _syncGlass() {
        const ui = this._ui;
        const mon = Main.layoutManager.primaryMonitor;
        if (!ui || !mon || (!ui.visible && !this._isClosingAnim)) return;

        if (this._toolbarGlass && this._bar?.visible) {
            const panelOp = (typeof ui._panel?.opacity === 'number') ? ui._panel.opacity / 255 : 1;
            const uiOp = (typeof ui.opacity === 'number') ? ui.opacity / 255 : 1;
            const barOp = (typeof this._bar.opacity === 'number') ? this._bar.opacity : 255;
            const targetOp = Math.max(0, Math.min(255, Math.round(barOp * panelOp * uiOp)));
            this._toolbarGlass.opacity = targetOp;
            if (targetOp > 0) {
                if (!this._toolbarGlass.visible) this._toolbarGlass.show();
                const [bx, by] = this._bar.get_transformed_position();
                const [bw, bh] = this._bar.get_transformed_size();
                if (bw > 2 && bh > 2) {
                    const lx = Math.round(bx - mon.x);
                    const ly = Math.round(by - mon.y);
                    const rw = Math.round(bw);
                    const rh = Math.round(bh);
                    const key = `${lx},${ly},${rw},${rh},${targetOp}`;
                    if (key !== this._lastGlassKey) {
                        this._lastGlassKey = key;
                        this._toolbarGlass.setGlassGeometry(lx, ly, rw, rh);
                        const pad = 64;
                        this._toolbarGlass.set_clip(lx - pad, ly - pad, rw + pad * 2, rh + pad * 2);
                        this._toolbarGlass.wakeFrameSync?.();
                    }
                }
            } else if (this._toolbarGlass.visible) {
                this._toolbarGlass.hide();
            }
        }

        if (this._optionsGlass && this._optionsPopup?.visible && this._optionsOpen) {
            const [ox, oy] = this._optionsPopup.get_transformed_position();
            const [ow, oh] = this._optionsPopup.get_transformed_size();
            const op = Math.round(this._optionsPopup.opacity ?? 255);
            this._optionsGlass.opacity = op;
            if (op > 0 && ow > 2 && oh > 2) {
                if (!this._optionsGlass.visible) this._optionsGlass.show();
                const lx = Math.round(ox - mon.x);
                const ly = Math.round(oy - mon.y);
                const rw = Math.round(ow);
                const rh = Math.round(oh);
                const key = `${lx},${ly},${rw},${rh},${op}`;
                if (key !== this._lastOptGlassKey) {
                    this._lastOptGlassKey = key;
                    this._optionsGlass.setGlassGeometry(lx, ly, rw, rh);
                    const pad = 64;
                    this._optionsGlass.set_clip(lx - pad, ly - pad, rw + pad * 2, rh + pad * 2);
                    this._optionsGlass.wakeFrameSync?.();
                }
            }
        } else if (this._optionsGlass?.visible) {
            this._optionsGlass.hide();
            this._optionsGlass.opacity = 0;
        }
    }

    _connectStageSync() {
        if (!this._stageSignalId) {
            this._stageSignalId = global.stage.connect('before-update', () => this._syncGlass());
        }
    }

    _disconnectStageSync() {
        if (this._stageSignalId) {
            try { global.stage.disconnect(this._stageSignalId); } catch (_) {}
            this._stageSignalId = 0;
        }
    }

    _hookScreenshotUI() {
        const ui = this._ui;
        const self = this;

        this._orig.open = ui.open;
        this._orig.close = ui.close;
        this._orig.finishClosing = ui._finishClosing;
        this._orig.onCapture = ui._onCaptureButtonClicked;
        this._orig.onCastToggle = ui._onCastButtonToggled;
        this._orig.onWindowToggled = ui._onWindowButtonToggled;
        this._orig.syncWinSens = ui._syncWindowButtonSensitivity;
        this._orig.startScreencast = ui._startScreencast;
        this._orig.stopScreencast = ui.stopScreencast;

        this._trackCursorSprite();

        const isInsideUiControls = (px, py) => {
            const inside = (actor) => {
                if (!actor?.visible) return false;
                const [ax, ay] = actor.get_transformed_position();
                const [aw, ah] = actor.get_transformed_size();
                return px >= ax && px <= ax + aw && py >= ay && py <= ay + ah;
            };
            return inside(self._bar) || inside(self._optionsPopup) || inside(self._tooltip) || inside(self._countdownBox);
        };

        // Close options or countdown on outside click / Escape; handle live window hover & click selection
        this._capturedSignalId = ui.connect('captured-event', (_actor, event) => {
            const et = event.type();
            if (et === Clutter.EventType.KEY_PRESS && event.get_key_symbol() === Clutter.KEY_Escape) {
                if (self._countdownId) {
                    self._cancelCountdown();
                    return Clutter.EVENT_STOP;
                }
                if (self._optionsOpen) {
                    self._closeOptionsPopup();
                    return Clutter.EVENT_STOP;
                }
            }
            if (self._optionsOpen && et === Clutter.EventType.BUTTON_PRESS) {
                const [px, py] = event.get_coords();
                const inside = (actor) => {
                    if (!actor?.visible) return false;
                    const [ax, ay] = actor.get_transformed_position();
                    const [aw, ah] = actor.get_transformed_size();
                    return px >= ax && px <= ax + aw && py >= ay && py <= ay + ah;
                };
                if (!inside(self._optionsPopup) && !inside(self._optionsBtn)) {
                    self._closeOptionsPopup();
                    return Clutter.EVENT_STOP;
                }
            }
            if (self._activeTarget === 'window' && !self._optionsOpen) {
                if (et === Clutter.EventType.MOTION) {
                    const [px, py] = event.get_coords();
                    if (isInsideUiControls(px, py)) {
                        self._hoveredWinWidget = null;
                        self._winHoverHighlight?.hide();
                        try { ui.set_cursor_type(Clutter.CursorType.INHERIT); } catch (_) {}
                        return Clutter.EVENT_PROPAGATE;
                    }
                    const hit = self._findWindowAtCoords(px, py);
                    if (hit) {
                        try { ui.set_cursor_type(Clutter.CursorType.POINTING_HAND); } catch (_) {}
                        if (hit.widget !== self._selectedWinWidget) {
                            self._hoveredWinWidget = hit.widget;
                            self._placeWindowOverlay(self._winHoverHighlight, hit.rect);
                        } else {
                            self._hoveredWinWidget = null;
                            self._winHoverHighlight?.hide();
                        }
                    } else {
                        self._hoveredWinWidget = null;
                        self._winHoverHighlight?.hide();
                        try { ui.set_cursor_type(Clutter.CursorType.INHERIT); } catch (_) {}
                    }
                    return Clutter.EVENT_PROPAGATE;
                }
                if (et === Clutter.EventType.BUTTON_PRESS && event.get_button?.() === 1) {
                    const [px, py] = event.get_coords();
                    if (!isInsideUiControls(px, py)) {
                        const hit = self._findWindowAtCoords(px, py);
                        if (hit) {
                            self._selectWindowWidget(hit);
                            return Clutter.EVENT_STOP;
                        }
                    }
                }
            }
            return Clutter.EVENT_PROPAGATE;
        });

        ui._syncWindowButtonSensitivity = function() {
            const windows = this._windowSelectors.flatMap(selector => selector.windows());
            this._windowButton.reactive = Main.sessionMode.hasWindows && windows.length > 0;
        };

        ui._onWindowButtonToggled = function() {
            if (this._windowButton.checked) {
                this._windowButton.toggle_mode = false;
                this._selectionButton.checked = false;
                this._screenButton.checked = false;
            } else {
                this._windowButton.toggle_mode = true;
            }
            self._syncWindowModeOverlays();
        };

        ui._onCastButtonToggled = function() {
            if (this._castButton.checked) {
                this._castButton.toggle_mode = false;
                this._captureButton.add_style_pseudo_class('cast');
                this._stageScreenshotContainer.hide();
                this._stageScreenshotContainer.opacity = 0;
            } else {
                this._castButton.toggle_mode = true;
                this._captureButton.remove_style_pseudo_class('cast');
                this._syncWindowButtonSensitivity();
            }
        };

        ui.open = async function(mode = 0) {
            self._cancelCountdown();
            self._closeOptionsPopup(true);
            self._hideTooltip();
            self._isClosingAnim = false;

            // Synchronize pointer button from saved config
            self._state = self._loadPrefs();
            if (this._showPointerButton) {
                this._showPointerButton.checked = self._state.show_cursor;
            }

            // Prepare bar pre-animation state (Spotlight: scale 1.04 -> 1.0 + fade in)
            self._bar.remove_all_transitions();
            self._bar.scale_x = 1.04;
            self._bar.scale_y = 1.04;
            self._bar.translation_y = -6;
            self._bar.opacity = 0;
            self._bar.show();

            const targetIsVideo = (mode === 1) ? true : (self._state.remember_selection ? self._state.last_is_video : false);
            const targetArea = self._state.remember_selection ? self._state.last_target : 'area';
            self._selectedWinWidget = null;
            self._hoveredWinWidget = null;

            const cursorSnapshot = self._snapshotCursor();
            await self._orig.open.call(this, targetIsVideo ? 1 : 0);
            self._restoreCursorContent(cursorSnapshot);

            self._setModeAndTarget(targetIsVideo, targetArea);
            self._applyGlassUniforms();
            self._connectStageSync();

            if (self._toolbarGlass) {
                self._toolbarGlass.show();
                self._toolbarGlass.forceRefresh?.(1);
            }

            self._bar.ease({
                opacity: 255,
                scale_x: 1.0,
                scale_y: 1.0,
                translation_y: 0,
                duration: OPEN_ANIM_MS,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: () => {
                    self._bar.scale_x = 1.0;
                    self._bar.scale_y = 1.0;
                    self._bar.translation_y = 0;
                    self._syncGlass();
                },
            });
            self._syncGlass();
        };

        ui.close = function(instantly = false) {
            self._cancelCountdown();
            self._closeOptionsPopup(true);
            self._hideTooltip();

            if (instantly) {
                self._isClosingAnim = false;
                self._disconnectStageSync();
                self._winHighlight?.hide();
                self._winHoverHighlight?.hide();
                try { this.set_cursor_type(Clutter.CursorType.INHERIT); } catch (_) {}
                if (self._toolbarGlass) {
                    self._toolbarGlass.hide();
                    self._toolbarGlass.opacity = 0;
                }
                return self._orig.close.call(this, true);
            }

            // Spotlight close animation: zoom-in slightly (1.0 -> 1.04) + fade out
            self._isClosingAnim = true;
            self._bar.remove_all_transitions();
            self._bar.ease({
                opacity: 0,
                scale_x: 1.04,
                scale_y: 1.04,
                translation_y: -6,
                duration: CLOSE_ANIM_MS,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
            return self._orig.close.call(this, false);
        };

        ui._finishClosing = function() {
            self._isClosingAnim = false;
            self._disconnectStageSync();
            self._winHighlight?.hide();
            self._winHoverHighlight?.hide();
            try { this.set_cursor_type(Clutter.CursorType.INHERIT); } catch (_) {}
            if (self._toolbarGlass) {
                self._toolbarGlass.hide();
                self._toolbarGlass.opacity = 0;
            }
            if (self._optionsGlass) {
                self._optionsGlass.hide();
                self._optionsGlass.opacity = 0;
            }
            return self._orig.finishClosing.call(this);
        };

        ui._onCaptureButtonClicked = async function() {
            await self._onActionClicked();
        };

        ui.stopScreencast = async function() {
            if (self._stoppingScreencast) return;
            self._stoppingScreencast = true;
            try {
                await self._stopAudioCaptureAndClicks();
                return await self._orig.stopScreencast.call(this);
            } finally {
                self._stoppingScreencast = false;
            }
        };
    }

    async _onActionClicked() {
        if (this._countdownId) {
            this._cancelCountdown();
            return;
        }
        this._closeOptionsPopup(true);
        this._hideTooltip();

        const secMap = { 0: 0, 1: 3, 2: 5, 3: 10 };
        const delaySec = secMap[this._state.timer_delay] ?? 0;
        if (delaySec > 0) {
            this._runCountdown(delaySec);
            return;
        }
        await this._executeCapture();
    }

    _runCountdown(seconds) {
        let remaining = seconds;
        this._countdownLabel.text = `${remaining} ${ssT('sec_short')}`;
        const mon = Main.layoutManager.primaryMonitor;
        if (mon) {
            const [bx, by] = this._bar.get_transformed_position();
            const [bw] = this._bar.get_transformed_size();
            this._countdownBox.show();
            const [, natW] = this._countdownBox.get_preferred_width(-1);
            const [, natH] = this._countdownBox.get_preferred_height(natW);
            this._countdownBox.set_position(
                Math.round((bx - mon.x) + (bw - natW) / 2),
                Math.max(12, Math.round((by - mon.y) - natH - 14))
            );
            this._countdownBox.opacity = 255;
        }
        this._refreshModeButtonsVisual();
        this._styleActionBtn(false);

        this._countdownId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            remaining--;
            if (remaining <= 0) {
                this._countdownId = 0;
                this._countdownBox.hide();
                this._refreshModeButtonsVisual();
                this._styleActionBtn(false);
                this._executeCapture().catch(logError);
                return GLib.SOURCE_REMOVE;
            }
            this._countdownLabel.text = `${remaining} ${ssT('sec_short')}`;
            return GLib.SOURCE_CONTINUE;
        });
    }

    _cancelCountdown() {
        if (this._countdownId) {
            GLib.source_remove(this._countdownId);
            this._countdownId = 0;
        }
        if (this._countdownBox) {
            this._countdownBox.hide();
            this._countdownBox.opacity = 0;
        }
        this._refreshModeButtonsVisual();
        if (this._actionBtn) this._styleActionBtn(false);
    }

    async _executeCapture() {
        const ui = this._ui;
        this._bar.hide();
        if (this._toolbarGlass) this._toolbarGlass.hide();

        if (!this._activeIsVideo) {
            if (!globalThis._macScreenshotNotifPatch && MessageTray.Source?.prototype?.addNotification) {
                const origAddNotif = MessageTray.Source.prototype.addNotification;
                globalThis._macScreenshotNotifPatch = origAddNotif;
                // in the language of the shell, whichever it is
                const shellTitle = GLib.dgettext('gnome-shell', 'Screenshot captured');
                MessageTray.Source.prototype.addNotification = function (notification) {
                    try {
                        if (globalThis._macSuppressScreenshotNotif) {
                            const sid = String(this?.id || '');
                            const title = String(notification?.title || '');
                            if (sid.includes('screenshot') || title === shellTitle || /знім|screenshot|screen\s*capture/i.test(title)) {
                                return;
                            }
                        }
                    } catch (_) {}
                    return origAddNotif.call(this, notification);
                };
            }
            const suppressNotif = Boolean(this._state.floating_thumbnail);
            if (suppressNotif)
                globalThis._macSuppressScreenshotNotif = true;
            try {
                await ui._saveScreenshot();
            } catch (e) {
                logError(e);
            } finally {
                globalThis._macSuppressScreenshotNotif = false;
            }
            ui.close(true);
            return;
        }

        await this._executeScreencast();
    }

    _getScreencastGeometry() {
        const ui = this._ui;
        if (this._activeTarget === 'area') {
            return ui._areaSelector.getGeometry();
        }
        if (this._activeTarget === 'window') {
            const win = ui._windowSelectors.flatMap(s => s.windows()).find(w => w.checked);
            if (win?.boundingBox) {
                const b = win.boundingBox;
                const mon = Main.layoutManager.monitors[Main.layoutManager.primaryIndex];
                const x = Math.max(mon?.x ?? 0, Math.round(b.x));
                const y = Math.max(mon?.y ?? 0, Math.round(b.y));
                const maxW = mon ? Math.max(16, (mon.x + mon.width) - x) : Math.round(b.width);
                const maxH = mon ? Math.max(16, (mon.y + mon.height) - y) : Math.round(b.height);
                const w = Math.max(16, Math.min(maxW, Math.round(b.x + b.width - x)));
                const h = Math.max(16, Math.min(maxH, Math.round(b.y + b.height - y)));
                return [x, y, w, h, true];
            }
        }
        const index = ui._screenSelectors.findIndex(s => s.checked);
        const monitor = Main.layoutManager.monitors[index >= 0 ? index : Main.layoutManager.primaryIndex];
        return [monitor.x, monitor.y, monitor.width, monitor.height, false];
    }

    async _executeScreencast() {
        const ui = this._ui;
        const [x, y, w, h, isWindow] = this._getScreencastGeometry();
        const isBounded = (this._activeTarget === 'area') || isWindow;

        if (this._activeTarget === 'area' || isWindow) {
            ui._screencastAreaIndicator.setSelectionRect(x, y, w, h);
        } else {
            ui._screencastAreaIndicator.setSelectionRect(x, y, w, h);
        }

        ui.close(true);

        const targetDir = this._resolveSaveDirectory(true);
        const template = GLib.build_filenamev([targetDir, `${ssT('rec_prefix')} %d %t`]);
        const drawCursor = Boolean(this._state.show_cursor);

        // Start optional audio + click ripples
        this._startAudioCaptureIfNeeded();
        this._startClickWatcherIfNeeded();

        ui._screencastPath = null;
        ui._macScreencastFailed = false;
        ui._setScreencastInProgress(true);
        try {
            ui._screencastStarting = true;
            const method = isBounded
                ? ui._screencastProxy.ScreencastAreaAsync.bind(ui._screencastProxy, x, y, w, h)
                : ui._screencastProxy.ScreencastAsync.bind(ui._screencastProxy);
            const [, path] = await method(template, { 'draw-cursor': new GLib.Variant('b', drawCursor) });
            ui._screencastPath = path;
        } catch (err) {
            ui._macScreencastFailed = true;
            await this._stopAudioCaptureAndClicks();
            ui._screencastFailed(0, err);
        } finally {
            delete ui._screencastStarting;
        }
    }

    _startAudioCaptureIfNeeded() {
        const micDev = (this._state.mic_device || '').trim();
        const sysAudio = Boolean(this._state.record_system_audio);
        if (!micDev && !sysAudio) {
            this._audioFilePath = null;
            return;
        }
        try {
            // On disk: /tmp is kept in memory, and uncompressed sound is big.
            const dir = GLib.build_filenamev([GLib.get_user_cache_dir(), 'macw1y']);
            GLib.mkdir_with_parents(dir, 0o700);
            const outPath = `${dir}/recording_audio_${Date.now()}.wav`;
            const argv = ['/usr/local/bin/mac-screenshot-process', '--record-audio', '--out', outPath];
            if (micDev) {
                argv.push('--mic', micDev);
            }
            if (sysAudio) {
                argv.push('--system-audio');
            }
            this._audioFilePath = outPath;
            this._audioSubprocess = Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
        } catch (_) {
            this._audioSubprocess = null;
            this._audioFilePath = null;
        }
    }

    async _stopAudioCaptureAndClicks() {
        this._stopClickWatcher();
        if (this._audioSubprocess) {
            const proc = this._audioSubprocess;
            this._audioSubprocess = null;
            try {
                proc.send_signal(2); // SIGINT so WAV/audio file flushes header
                await new Promise(resolve => {
                    let done = false;
                    const tid = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1200, () => {
                        if (!done) {
                            done = true;
                            try { proc.force_exit(); } catch (_) {}
                            resolve();
                        }
                        return GLib.SOURCE_REMOVE;
                    });
                    proc.wait_async(null, () => {
                        if (!done) {
                            done = true;
                            try { GLib.source_remove(tid); } catch (_) {}
                            resolve();
                        }
                    });
                });
            } catch (_) {}
            await this._stopAudioWriter(this._audioFilePath);
        }
    }

    // The helper leaves its ffmpeg running when it is stopped, which then goes on
    // writing sound for hours. The one that writes this very file has to end too.
    async _stopAudioWriter(path) {
        if (!path) return;
        try {
            const kill = Gio.Subprocess.new(['pkill', '-INT', '-f', '--', path], Gio.SubprocessFlags.STDERR_SILENCE);
            const found = await new Promise(resolve => kill.wait_async(null, () => resolve(kill.get_if_exited() && kill.get_exit_status() === 0)));
            if (found)
                await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => { resolve(); return GLib.SOURCE_REMOVE; }));
        } catch (_) {}
    }

    _startClickWatcherIfNeeded() {
        this._stopClickWatcher();
        if (!this._state.show_mouse_clicks) return;
        this._clickWatchId = global.stage.connect('captured-event', (_s, ev) => {
            if (!this._ui?.screencast_in_progress) return Clutter.EVENT_PROPAGATE;
            if (ev.type() === Clutter.EventType.BUTTON_PRESS) {
                const [cx, cy] = ev.get_coords();
                this._spawnClickRing(cx, cy);
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    _stopClickWatcher() {
        if (this._clickWatchId) {
            try { global.stage.disconnect(this._clickWatchId); } catch (_) {}
            this._clickWatchId = 0;
        }
    }

    _spawnClickRing(cx, cy) {
        try {
            const ring = new St.Widget({
                reactive: false,
                width: 24,
                height: 24,
                style: 'border-radius: 9999px; border: 2px solid rgba(255, 255, 255, 0.92); background-color: st-transparentize(-st-accent-color, 0.75);',
            });
            ring.set_pivot_point(0.5, 0.5);
            ring.set_position(Math.round(cx - 12), Math.round(cy - 12));
            Main.layoutManager.uiGroup.add_child(ring);
            ring.ease({
                scale_x: 1.9,
                scale_y: 1.9,
                opacity: 0,
                duration: 280,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    try { ring.destroy(); } catch (_) {}
                },
            });
        } catch (_) {}
    }

    handleCapturedScreenshot(file) {
        const srcPath = file?.get_path?.();
        if (!srcPath) return null;

        let finalPath = srcPath;
        const targetDir = this._resolveSaveDirectory(false);
        if (targetDir) {
            try {
                const srcFile = Gio.File.new_for_path(srcPath);
                const destPath = this._uniqueFilePath(targetDir, GLib.path_get_basename(srcPath));
                const destFile = Gio.File.new_for_path(destPath);
                srcFile.move(destFile, Gio.FileCopyFlags.NONE, null, null);
                finalPath = destPath;
            } catch (_) {}
        }

        if (this._state.floating_thumbnail) {
            this._showFloatingThumbnail(finalPath);
        }
        return finalPath;
    }

    takeAudioSidecarPath() {
        const p = this._audioFilePath;
        this._audioFilePath = null;
        return p;
    }

    _uniqueFilePath(dir, name) {
        let candidate = GLib.build_filenamev([dir, name]);
        if (!GLib.file_test(candidate, GLib.FileTest.EXISTS)) return candidate;
        const dot = name.lastIndexOf('.');
        const stem = dot > 0 ? name.slice(0, dot) : name;
        const ext = dot > 0 ? name.slice(dot) : '';
        for (let i = 1; i < 1000; i++) {
            candidate = GLib.build_filenamev([dir, `${stem}-${i}${ext}`]);
            if (!GLib.file_test(candidate, GLib.FileTest.EXISTS)) return candidate;
        }
        return candidate;
    }

    _copyFileToClipboard(filePath) {
        try {
            const cb = St.Clipboard.get_default();
            const file = Gio.File.new_for_path(filePath);
            const uri = `${file.get_uri()}\r\n`;
            cb.set_text(St.ClipboardType.CLIPBOARD, filePath);
            if (typeof cb.set_content === 'function') {
                cb.set_content(St.ClipboardType.CLIPBOARD, 'text/uri-list', new GLib.Bytes(uri));
                if (/\.(png|jpe?g|webp)$/i.test(filePath)) {
                    const [ok, bytes] = GLib.file_get_contents(filePath);
                    if (ok && bytes) {
                        const mime = /\.jpe?g$/i.test(filePath) ? 'image/jpeg' : 'image/png';
                        cb.set_content(St.ClipboardType.CLIPBOARD, mime, new GLib.Bytes(bytes));
                    }
                }
            }
        } catch (_) {}
    }

    _moveOrCopyFile(srcPath, destDir, dropX = null, dropY = null) {
        try {
            const src = Gio.File.new_for_path(srcPath);
            if (!src.query_exists(null))
                return false;
            const baseName = src.get_basename();
            let dest = Gio.File.new_for_path(GLib.build_filenamev([destDir, baseName]));
            let idx = 1;
            while (dest.query_exists(null) && idx < 100) {
                const dot = baseName.lastIndexOf('.');
                const stem = dot > 0 ? baseName.slice(0, dot) : baseName;
                const ext = dot > 0 ? baseName.slice(dot) : '';
                dest = Gio.File.new_for_path(GLib.build_filenamev([destDir, `${stem} (${idx++})${ext}`]));
            }
            const applyDropPos = () => {
                if (dropX === null || dropY === null)
                    return;
                try {
                    const pos = `${Math.round(dropX)},${Math.round(dropY)}`;
                    const info = new Gio.FileInfo();
                    info.set_attribute_string('metadata::nautilus-drop-position', pos);
                    info.set_attribute_string('metadata::nautilus-icon-position', pos);
                    dest.set_attributes_from_info(info, Gio.FileQueryInfoFlags.NONE, null);
                } catch (_) {}
            };
            try {
                if (src.move(dest, Gio.FileCopyFlags.NONE, null, null)) {
                    applyDropPos();
                    return true;
                }
            } catch (_) {
                if (src.copy(dest, Gio.FileCopyFlags.NONE, null, null)) {
                    applyDropPos();
                    try { src.delete(null); } catch (_d) {}
                    return true;
                }
            }
        } catch (_) {}
        return false;
    }

    _topWindowAt(x, y) {
        try {
            const actors = global.compositor?.get_window_actors?.() ?? global.get_window_actors?.() ?? [];
            for (let i = actors.length - 1; i >= 0; i--) {
                const a = actors[i];
                const w = a.meta_window;
                if (!w || w.minimized || !a.visible)
                    continue;
                const wt = w.get_window_type?.();
                if (wt !== Meta.WindowType.NORMAL && wt !== Meta.WindowType.DIALOG)
                    continue;
                const appId = (w.get_gtk_application_id?.() || '').toLowerCase();
                const wmCls = (w.get_wm_class?.() || '').toLowerCase();
                if (appId === 'com.rastersoft.ding' || wmCls === 'com.rastersoft.ding')
                    continue;
                const r = w.get_frame_rect?.();
                if (!r) continue;
                if (x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height)
                    return { actor: a, window: w };
            }
        } catch (_) {}
        return null;
    }

    _sendCtrlV() {
        try {
            const seat = Clutter.get_default_backend?.()?.get_default_seat?.() ?? Clutter.get_default_seat?.();
            const vkbd = seat?.create_virtual_device?.(Clutter.InputDeviceType.KEYBOARD_DEVICE);
            if (!vkbd)
                return;
            const now = Clutter.get_current_event_time?.() || (GLib.get_monotonic_time() / 1000);
            vkbd.notify_keyval(now, Clutter.KEY_Control_L, Clutter.KeyState.PRESSED);
            vkbd.notify_keyval(now, Clutter.KEY_v, Clutter.KeyState.PRESSED);
            vkbd.notify_keyval(now + 10, Clutter.KEY_v, Clutter.KeyState.RELEASED);
            vkbd.notify_keyval(now + 10, Clutter.KEY_Control_L, Clutter.KeyState.RELEASED);
        } catch (_) {}
    }

    _buildDragIcon(filePath, scale) {
        const pill = new St.Bin({
            reactive: false,
            style: 'background-color: transparent; border: none; box-shadow: none; padding: 0;',
        });
        pill.set_pivot_point(0.5, 0.5);
        const thumbSize = Math.round(52 * scale);
        let thumbActor = null;
        try {
            const pb = GdkPixbuf.Pixbuf.new_from_file_at_scale(filePath, thumbSize, thumbSize, true);
            if (pb) {
                const img = St.ImageContent.new_with_preferred_size(pb.get_width(), pb.get_height());
                img.set_bytes(pb.read_pixel_bytes(),
                    pb.get_has_alpha() ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888,
                    pb.get_width(), pb.get_height(), pb.get_rowstride());
                thumbActor = new St.Bin({
                    x_align: Clutter.ActorAlign.CENTER,
                    style: 'border-radius: 8px; box-shadow: 0 6px 18px rgba(0,0,0,0.45);',
                    child: new St.Widget({
                        width: pb.get_width(),
                        height: pb.get_height(),
                        content: img,
                    }),
                });
            }
        } catch (_) {}
        if (!thumbActor) {
            const isVideo = /\.(mp4|webm|mkv|mov)$/i.test(filePath);
            thumbActor = new St.Icon({
                icon_name: isVideo ? 'video-x-generic' : 'image-x-generic',
                icon_size: thumbSize,
                x_align: Clutter.ActorAlign.CENTER,
                style: 'icon-shadow: 0 6px 18px rgba(0,0,0,0.45);',
            });
        }
        pill.set_child(thumbActor);
        return pill;
    }

    // Lays an invisible window of a small client over the thumbnail, see thumbDrag.js.
    // Returns null where there is no Wayland client to speak of: the shell's own
    // dragging stays in charge then.
    _launchThumbClient(filePath, x, y, w, h, dark, onEvent, onReady) {
        if (Meta.is_wayland_compositor && !Meta.is_wayland_compositor())
            return null;
        const argv = ['gjs', '-m', this._extensionDir.get_child('thumbDrag.js').get_path(),
            filePath, `${w}`, `${h}`, dark ? '1' : '0'];
        let client = null;
        let proc = null;
        try {
            const launcher = new Gio.SubprocessLauncher({
                flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE,
            });
            launcher.setenv('GDK_BACKEND', 'wayland', true);
            launcher.setenv('GSK_RENDERER', 'cairo', true);
            if (Meta.WaylandClient.new_subprocess) {
                client = Meta.WaylandClient.new_subprocess(global.context, launcher, argv);
                proc = client.get_subprocess();
            } else {
                try {
                    client = Meta.WaylandClient.new(global.context, launcher);
                } catch (_) {
                    client = Meta.WaylandClient.new(launcher);
                }
                proc = client.spawnv(global.display, argv);
            }
            launcher.close?.();
        } catch (e) {
            console.warn(`[screenshot] thumbnail client: ${e.message}`);
            return null;
        }

        let closed = false;
        let createdId = 0;
        const unhook = () => {
            if (createdId) global.display.disconnect(createdId);
            createdId = 0;
        };
        createdId = global.display.connect('window-created', (_d, win) => {
            if (!client.owns_window(win))
                return;
            unhook();
            const focused = global.display.focus_window;
            try {
                if (win.hide_from_window_list) win.hide_from_window_list();
                else client.hide_from_window_list?.(win);
            } catch (_) {}
            try {
                if (win.set_type) win.set_type(Meta.WindowType.DOCK);
                else client.make_dock?.(win);
            } catch (_) {}
            const place = () => {
                win.make_above();
                win.stick();
                win.move_frame(true, x, y);
            };
            place();
            const actor = win.get_compositor_private();
            const shown = actor?.connect('first-frame', () => {
                actor.disconnect(shown);
                if (closed) return;
                place();
                if (global.display.focus_window === win)
                    focused?.focus(global.get_current_time());
                onReady();
            });
        });

        const out = Gio.DataInputStream.new(proc.get_stdout_pipe());
        const next = () => out.read_line_async(GLib.PRIORITY_DEFAULT, null, (_o, res) => {
            let line = null;
            try {
                [line] = out.read_line_finish_utf8(res);
            } catch (_) {}
            if (line === null) {
                unhook();
                if (!closed) onEvent(['gone']);
                return;
            }
            if (!closed) onEvent(line.split(' '));
            next();
        });
        next();

        return () => {
            if (closed) return;
            closed = true;
            unhook();
            proc.force_exit();
        };
    }

    _cleanupFloatingThumb() {
        if (this._thumbTimeoutId) {
            try { GLib.source_remove(this._thumbTimeoutId); } catch (_) {}
            this._thumbTimeoutId = 0;
        }
        if (this._floatingThumb) {
            try { this._floatingThumb.destroy(); } catch (_) {}
            this._floatingThumb = null;
        }
    }

    _showFloatingThumbnail(filePath) {
        try {
            this._cleanupFloatingThumb();
            const mon = Main.layoutManager.primaryMonitor;
            if (!mon || !filePath) return;
            if (!GLib.file_test(filePath, GLib.FileTest.EXISTS)) {
                const stem = filePath.replace(/\.[^.]+$/, '');
                const alt = ['.mp4', '.mkv', '.webm'].map(e => stem + e).find(c => GLib.file_test(c, GLib.FileTest.EXISTS));
                if (!alt) return;
                filePath = alt;
            }

            const scale = St.ThemeContext.get_for_stage(global.stage).scaleFactor || 1;
            const dark = isDarkTheme();
            const natural = new Gio.Settings({
                schema_id: 'org.gnome.desktop.peripherals.touchpad',
            }).get_boolean('natural-scroll');
            const posX = mon.x + mon.width - 186;
            const posY = mon.y + mon.height - 200;
            const cardW = 166;
            const cardH = 106;

            const thumbBtn = new St.Widget({
                reactive: true,
                track_hover: true,
                can_focus: false,
                layout_manager: new Clutter.BinLayout(),
                style: dark
                    ? 'background-color: rgba(34, 34, 38, 0.88); border: 1px solid rgba(255, 255, 255, 0.24); border-radius: 12px; padding: 5px; box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);'
                    : 'background-color: rgba(248, 248, 252, 0.90); border: 1px solid rgba(0, 0, 0, 0.14); border-radius: 12px; padding: 5px; box-shadow: 0 10px 30px rgba(0, 0, 0, 0.22);',
            });
            const isVideo = /\.(mp4|webm|mkv|mov)$/i.test(filePath);
            const preview = new St.Bin({
                style: isVideo
                    ? 'width: 156px; height: 96px; border-radius: 8px; background-color: rgba(0, 0, 0, 0.25);'
                    : `background-image: url("file://${filePath}"); background-size: cover; background-position: center; width: 156px; height: 96px; border-radius: 8px;`,
                child: isVideo ? new St.Icon({
                    icon_name: 'video-x-generic',
                    icon_size: 48,
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                }) : null,
            });
            thumbBtn.add_child(preview);
            thumbBtn.set_pivot_point(0.5, 0.5);
            thumbBtn.set_position(posX, posY);
            thumbBtn.opacity = 0;
            Main.layoutManager.uiGroup.add_child(thumbBtn);
            this._floatingThumb = thumbBtn;

            const state = {
                dragging: false,
                dropHandled: false,
            };
            let closeClient = null;
            thumbBtn.connect('destroy', () => closeClient?.());

            const dismiss = (instantly = false) => {
                if (this._thumbTimeoutId) {
                    try { GLib.source_remove(this._thumbTimeoutId); } catch (_) {}
                    this._thumbTimeoutId = 0;
                }
                if (this._floatingThumb === thumbBtn) {
                    this._floatingThumb = null;
                    if (instantly) {
                        try { thumbBtn.destroy(); } catch (_) {}
                        return;
                    }
                    closeClient?.();
                    thumbBtn.reactive = false;
                    // on its own it leaves the same way it is thrown
                    thumbBtn.ease({
                        translation_x: mon.x + mon.width - posX + 40,
                        duration: 320,
                        mode: Clutter.AnimationMode.EASE_IN_QUAD,
                        onComplete: () => { try { thumbBtn.destroy(); } catch (_) {} },
                    });
                }
            };

            const scheduleHide = () => {
                if (this._thumbTimeoutId) {
                    try { GLib.source_remove(this._thumbTimeoutId); } catch (_) {}
                    this._thumbTimeoutId = 0;
                }
                if (state.dragging)
                    return;
                this._thumbTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 6000, () => {
                    this._thumbTimeoutId = 0;
                    if (this._floatingThumb === thumbBtn && !state.dragging)
                        dismiss(false);
                    return GLib.SOURCE_REMOVE;
                });
            };

            const restorePreviewCard = () => {
                thumbBtn.remove_all_transitions();
                thumbBtn.ease({
                    opacity: 255,
                    scale_x: 1.0,
                    scale_y: 1.0,
                    duration: 160,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
                scheduleHide();
            };

            const handleCustomDrop = (dropX, dropY) => {
                if (globalThis._macDockStacksDropFile?.(dropX, dropY, filePath))
                    return true;
                if (globalThis._macDockStacksPinAt?.(dropX, dropY, filePath))
                    return true;
                if (dropX >= posX && dropX <= posX + cardW && dropY >= posY && dropY <= posY + cardH)
                    return false;
                const topWin = this._topWindowAt(dropX, dropY);
                if (!topWin) {
                    const desktopDir = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DESKTOP);
                    if (desktopDir && this._moveOrCopyFile(filePath, desktopDir, dropX, dropY))
                        return true;
                    return false;
                }
                this._copyFileToClipboard(filePath);
                try { topWin.window.activate(global.get_current_time?.() || 0); } catch (_) {}
                GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => {
                    this._sendCtrlV();
                    return GLib.SOURCE_REMOVE;
                });
                return true;
            };

            thumbBtn._delegate = {
                getDragActor: () => this._buildDragIcon(filePath, scale),
                getDragActorSource: () => thumbBtn,
            };

            const draggable = DND.makeDraggable(thumbBtn, {
                restoreOnSuccess: false,
                dragActorOpacity: 255,
            });

            const dragMonitor = {
                dragMotion: (dragEvent) => {
                    if (dragEvent.source !== thumbBtn._delegate)
                        return DND.DragMotionResult.CONTINUE;
                    try { globalThis._macDockStacksHover?.(dragEvent.x, dragEvent.y, true); } catch (_) {}
                    if (dragEvent.x >= posX && dragEvent.x <= posX + cardW &&
                        dragEvent.y >= posY && dragEvent.y <= posY + cardH)
                        return DND.DragMotionResult.NO_DROP;
                    return DND.DragMotionResult.MOVE_DROP;
                },
            };
            let monitorActive = false;
            const detachDragMonitor = () => {
                if (monitorActive) {
                    monitorActive = false;
                    try { DND.removeDragMonitor(dragMonitor); } catch (_) {}
                    try { globalThis._macDockStacksHover?.(0, 0, false); } catch (_) {}
                }
            };
            thumbBtn.connect('destroy', detachDragMonitor);

            draggable.connect('drag-begin', () => {
                state.dragging = true;
                state.dropHandled = false;
                if (!monitorActive) {
                    monitorActive = true;
                    try { DND.addDragMonitor(dragMonitor); } catch (_) {}
                }
                if (this._thumbTimeoutId) {
                    try { GLib.source_remove(this._thumbTimeoutId); } catch (_) {}
                    this._thumbTimeoutId = 0;
                }
                thumbBtn.remove_all_transitions();
                thumbBtn.ease({
                    opacity: 0,
                    scale_x: 0.35,
                    scale_y: 0.35,
                    duration: 180,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
                const da = draggable._dragActor;
                if (da) {
                    da.set_pivot_point(0.5, 0.5);
                    da.scale_x = 1.85;
                    da.scale_y = 1.85;
                    da.opacity = 0;
                    da.ease({
                        opacity: 255,
                        scale_x: 1.0,
                        scale_y: 1.0,
                        duration: 180,
                        mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    });
                }
            });

            draggable.connect('drag-cancelled', () => {
                detachDragMonitor();
                const [dropX, dropY] = global.get_pointer();
                if (handleCustomDrop(dropX, dropY)) {
                    state.dropHandled = true;
                    if (draggable._dragActor) {
                        try { draggable._dragActor.destroy(); } catch (_) {}
                        draggable._dragActor = null;
                    }
                    dismiss(true);
                }
            });

            draggable.connect('drag-end', (_d, _time, success) => {
                detachDragMonitor();
                state.dragging = false;
                if (success || state.dropHandled) {
                    dismiss(true);
                } else {
                    restorePreviewCard();
                }
            });

            // Two fingers to the right throw it past the edge of the screen; let go too
            // early and it springs back. Finger and card move together.
            const away = mon.x + mon.width - posX + 40;
            let speed = 0;
            let lastAt = 0;
            let swiping = false;
            const throwAway = () => {
                if (this._floatingThumb !== thumbBtn) return;
                this._floatingThumb = null;
                closeClient?.();
                thumbBtn.reactive = false;
                thumbBtn.remove_all_transitions();
                const left = Math.max(0, away - thumbBtn.translation_x);
                thumbBtn.ease({
                    translation_x: away,
                    duration: Math.round(Math.min(320, Math.max(140, left / Math.max(0.6, speed)))),
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: () => { try { thumbBtn.destroy(); } catch (_) {} },
                });
            };
            const endSwipe = () => {
                if (!swiping || this._floatingThumb !== thumbBtn) return;
                swiping = false;
                if (thumbBtn.translation_x > cardW * 0.4 || (speed > 0.5 && thumbBtn.translation_x > 12)) {
                    throwAway();
                    return;
                }
                thumbBtn.ease({
                    translation_x: 0,
                    duration: 380,
                    mode: Clutter.AnimationMode.EASE_OUT_BACK,
                });
                scheduleHide();
            };
            let settleId = 0;
            thumbBtn.connect('destroy', () => {
                if (settleId) GLib.source_remove(settleId);
                settleId = 0;
            });
            const swipe = (step, now) => {
                if (step === 0) return;
                if (!swiping) {
                    swiping = true;
                    speed = 0;
                    thumbBtn.remove_all_transitions();
                    thumbBtn.opacity = 255;
                    if (this._thumbTimeoutId) GLib.source_remove(this._thumbTimeoutId);
                    this._thumbTimeoutId = 0;
                } else {
                    speed = speed * 0.6 + step / Math.max(1, now - lastAt) * 0.4;
                }
                const x = thumbBtn.translation_x + step;
                // to the left there is nowhere to go: it only gives a little
                thumbBtn.translation_x = x < 0 ? Math.max(-24, thumbBtn.translation_x + step * 0.25) : x;
                lastAt = now;
            };
            const settle = finished => {
                if (settleId) GLib.source_remove(settleId);
                settleId = 0;
                if (finished) {
                    endSwipe();
                } else if (swiping) {
                    settleId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 160, () => {
                        settleId = 0;
                        endSwipe();
                        return GLib.SOURCE_REMOVE;
                    });
                }
            };
            // content follows the fingers with natural scrolling, and so must the card
            const sign = natural ? -1 : 1;
            thumbBtn.connect('scroll-event', (_a, ev) => {
                if (state.dragging || this._floatingThumb !== thumbBtn)
                    return Clutter.EVENT_STOP;
                if (ev.get_scroll_direction() !== Clutter.ScrollDirection.SMOOTH) {
                    if (ev.get_scroll_direction() === Clutter.ScrollDirection.RIGHT) throwAway();
                    return Clutter.EVENT_STOP;
                }
                const [dx] = ev.get_scroll_delta();
                swipe(dx * sign * 10, ev.get_time());
                settle(Boolean(ev.get_scroll_finish_flags?.() & Clutter.ScrollFinishFlags.HORIZONTAL) || (dx === 0 && swiping));
                return Clutter.EVENT_STOP;
            });

            const hold = () => {
                if (this._thumbTimeoutId) {
                    try { GLib.source_remove(this._thumbTimeoutId); } catch (_) {}
                    this._thumbTimeoutId = 0;
                }
            };
            thumbBtn.connect('enter-event', () => {
                hold();
                return Clutter.EVENT_PROPAGATE;
            });
            thumbBtn.connect('leave-event', () => {
                if (!state.dragging)
                    scheduleHide();
                return Clutter.EVENT_PROPAGATE;
            });

            const openPicture = () => {
                this._copyFileToClipboard(filePath);
                try {
                    Gio.app_info_launch_default_for_uri(
                        Gio.File.new_for_path(filePath).get_uri(),
                        global.create_app_launch_context(0, -1)
                    );
                } catch (_) {}
                dismiss(false);
            };
            thumbBtn.connect('button-release-event', (_a, ev) => {
                if (ev.get_button() !== 1 || state.dragging)
                    return Clutter.EVENT_PROPAGATE;
                openPicture();
                return Clutter.EVENT_STOP;
            });

            const onClientEvent = ([what, ...rest]) => {
                if (this._floatingThumb !== thumbBtn) return;
                switch (what) {
                case 'enter':
                    hold();
                    break;
                case 'leave':
                    if (!state.dragging && !swiping) scheduleHide();
                    break;
                case 'click':
                    openPicture();
                    break;
                case 'scroll':
                    if (state.dragging) break;
                    if (rest[0] === 'wheel') {
                        if (Number(rest[1]) > 0) throwAway();
                    } else {
                        swipe(Number(rest[1]) * sign, Number(rest[2]));
                        settle(false);
                    }
                    break;
                case 'scroll-end':
                    settle(true);
                    break;
                case 'drag-begin':
                    state.dragging = true;
                    hold();
                    thumbBtn.remove_all_transitions();
                    thumbBtn.opacity = 0;
                    break;
                case 'drag-end': {
                    state.dragging = false;
                    const [px, py] = global.get_pointer();
                    // the dock takes files by itself and the client never learns of it
                    if (rest[0] === 'taken' || globalThis._macDockStacksOver?.(px, py))
                        dismiss(true);
                    else
                        restorePreviewCard();
                    break;
                }
                case 'gone':
                    // it died: back to what the shell can do alone
                    state.dragging = false;
                    thumbBtn.reactive = true;
                    restorePreviewCard();
                    break;
                }
            };
            closeClient = this._launchThumbClient(filePath, posX, posY, cardW, cardH, dark, onClientEvent, () => {
                if (this._floatingThumb === thumbBtn && !state.dragging)
                    thumbBtn.reactive = false;
            });

            thumbBtn.ease({
                opacity: 255,
                duration: 200,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
            scheduleHide();
        } catch (_) {}
    }

    destroy() {
        this._destroyed = true;
        this._untrackCursorSprite();
        this._cancelCountdown();
        this._disconnectStageSync();
        this._stopAudioCaptureAndClicks().catch(() => {});

        const ui = this._ui;
        if (ui) {
            if (this._monitorsSignalId) {
                try { Main.layoutManager.disconnect(this._monitorsSignalId); } catch (_) {}
                this._monitorsSignalId = 0;
            }
            if (this._capturedSignalId) {
                try { ui.disconnect(this._capturedSignalId); } catch (_) {}
                this._capturedSignalId = 0;
            }
            if (this._orig.open) ui.open = this._orig.open;
            if (this._orig.close) ui.close = this._orig.close;
            if (this._orig.finishClosing) ui._finishClosing = this._orig.finishClosing;
            if (this._orig.onCapture) ui._onCaptureButtonClicked = this._orig.onCapture;
            if (this._orig.onCastToggle) ui._onCastButtonToggled = this._orig.onCastToggle;
            if (this._orig.onWindowToggled) ui._onWindowButtonToggled = this._orig.onWindowToggled;
            if (this._orig.syncWinSens) ui._syncWindowButtonSensitivity = this._orig.syncWinSens;
            if (this._orig.startScreencast) ui._startScreencast = this._orig.startScreencast;
            if (this._orig.stopScreencast) ui.stopScreencast = this._orig.stopScreencast;

            for (const w of (ui._windowSelectors || [])) {
                w.opacity = 255;
                w.reactive = true;
                if (w._container) {
                    w._container.opacity = 255;
                    w._container.reactive = true;
                }
            }

            ui._typeButtonContainer?.show();
            ui._bottomRowContainer?.show();
            if (ui._closeButton) {
                ui._closeButton.show();
                ui._closeButton.opacity = 255;
                ui._closeButton.reactive = true;
            }
            ui._panel.style = this._origPanelStyle || null;
            if (this._origPanelXAlign !== undefined) {
                ui._panel.x_align = this._origPanelXAlign;
            }

            const dashed = ui._areaSelector?._areaIndicator?._selectionRect?._macDashedOverlay;
            if (dashed) {
                try { dashed.destroy(); } catch (_) {}
                delete ui._areaSelector._areaIndicator._selectionRect._macDashedOverlay;
            }
        }

        for (const actor of [this._bar, this._tooltip, this._optionsPopup, this._countdownBox, this._toolbarGlass, this._optionsGlass, this._thumbDragActor, this._floatingThumb, this._winHighlight, this._winHoverHighlight]) {
            if (actor) {
                try { actor.destroy(); } catch (_) {}
            }
        }
        if (this._thumbStageCaptureId) {
            try { global.stage.disconnect(this._thumbStageCaptureId); } catch (_) {}
            this._thumbStageCaptureId = 0;
        }
        if (globalThis._macSyncScreenshotStyling) {
            delete globalThis._macSyncScreenshotStyling;
        }
    }
}

let _controller = null;

export function installMacScreenshotUI(extensionDir) {
    if (_controller) return _controller;
    _controller = new MacScreenshotController(extensionDir);
    return _controller;
}

export function getMacScreenshotController() {
    return _controller;
}

export function destroyMacScreenshotUI() {
    if (_controller) {
        _controller.destroy();
        _controller = null;
    }
}
