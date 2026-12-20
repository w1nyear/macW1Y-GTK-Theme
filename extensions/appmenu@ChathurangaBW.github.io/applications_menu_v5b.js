import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import Pango from 'gi://Pango';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import { getAppFavorites } from 'resource:///org/gnome/shell/ui/appFavorites.js';
import { Dash } from 'resource:///org/gnome/shell/ui/dash.js';
import { applyGradientBlurFade } from './gradientBlurFade.js';
import { t, tf } from './mac_i18n.js';

const LAUNCHPAD_RECENTS_FILE = GLib.build_filenamev([GLib.get_user_config_dir(), 'mac-styling', 'launchpad_recents.json']);

function loadLaunchpadRecents() {
    if (!GLib.file_test(LAUNCHPAD_RECENTS_FILE, GLib.FileTest.EXISTS)) return [];
    try {
        const [ok, bytes] = GLib.file_get_contents(LAUNCHPAD_RECENTS_FILE);
        if (!ok || !bytes) return [];
        const parsed = JSON.parse(new TextDecoder('utf-8').decode(bytes));
        return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
        return [];
    }
}

function recordLaunchpadApp(app) {
    if (!app) return;
    const id = (typeof app.get_id === 'function') ? app.get_id() : (typeof app === 'string' ? app : null);
    if (!id || id === 'launchpad.desktop') return;
    try {
        let list = loadLaunchpadRecents();
        list = list.filter(x => x !== id);
        list.unshift(id);
        if (list.length > 50) list = list.slice(0, 50);
        const dir = GLib.path_get_dirname(LAUNCHPAD_RECENTS_FILE);
        GLib.mkdir_with_parents(dir, 0o755);
        GLib.file_set_contents(LAUNCHPAD_RECENTS_FILE, JSON.stringify(list, null, 2));
    } catch (_) {}
}

const _gobjectToString = GObject.Object.prototype.toString;

function _isActorValid(actor) {
    if (!actor) return false;
    try {
        const desc = _gobjectToString.call(actor);
        if (desc.includes('(DISPOSED)') || desc.includes('(FINALIZED)')) return false;
        if (actor._cleanedUp) return false;
        return typeof actor.visible === 'boolean';
    } catch (_) {
        return false;
    }
}


function _saveMorphFrom() {
    try {
        globalThis._macMorphFrom = null;
    } catch (_) {}
}

function _consumeMorphFrom() {
    try {
        globalThis._macMorphFrom = null;
        return null;
    } catch (_) {
        return null;
    }
}

function _isGlassAlive(glass) {
    if (!glass) return false;
    try {
        const desc = _gobjectToString.call(glass);
        if (desc.includes('(DISPOSED)') || desc.includes('(FINALIZED)')) return false;
        if (glass._cleanedUp || glass.is_finalized?.()) return false;
        return typeof glass.visible === 'boolean';
    } catch (_) {
        return false;
    }
}

const DIALOG_WIDTH = 714;
const DIALOG_HEIGHT = 530;
const COLUMNS = 7;
const COLUMN_WIDTH = 94;
const ICON_SIZE = 52;
const ICON_OVERSAMPLE = 2;
const CORNER_RADIUS = 26.0;
const TINT_STRENGTH = 0.04;
const BLUR_RADIUS = 8.0;





function applyActorSmoothing(actor) {
    if (!actor) return actor;
    try {
        if (typeof actor.set_content_scaling_filters === 'function') {
            actor.set_content_scaling_filters(
                Clutter.ScalingFilter.TRILINEAR,
                Clutter.ScalingFilter.LINEAR
            );
        }
    } catch (_) {}

    try {
        if (typeof actor.connect === 'function') {
            actor.connect('notify::content', () => {
                try {
                    actor.set_content_scaling_filters(
                        Clutter.ScalingFilter.TRILINEAR,
                        Clutter.ScalingFilter.LINEAR
                    );
                } catch (_) {}
            });
            actor.connect('child-added', (_, child) => {
                applyActorSmoothing(child);
            });
        }
    } catch (_) {}

    try {
        if (typeof actor.get_children === 'function') {
            actor.get_children().forEach(applyActorSmoothing);
        }
    } catch (_) {}

    return actor;
}




function createSmoothAppIcon(app, targetSize = ICON_SIZE) {
    const renderSize = targetSize * ICON_OVERSAMPLE;

    let icon = null;
    try {
        if (typeof app?.create_icon_texture === 'function') {
            icon = app.create_icon_texture(renderSize);
        }
    } catch (_) {}

    if (!icon) {
        icon = new St.Icon({
            gicon: app?.get_icon?.() || null,
            icon_name: 'application-x-executable',
            icon_size: renderSize,
        });
    }

    icon.set_size(targetSize, targetSize);
    icon.x_align = Clutter.ActorAlign.CENTER;
    icon.y_align = Clutter.ActorAlign.CENTER;

    applyActorSmoothing(icon);
    return icon;
}

const CATEGORIES = [
    {
        id: 'utility',
        get label() { return t('category_utilities', 'Утиліти'); },
        match: ['utility', 'system', 'settings', 'terminalemulator', 'terminal', 'filemanager', 'archiving', 'monitor', 'security', 'clock', 'calculator', 'preferences', 'help', 'desktopsettings']
    },
    {
        id: 'communication',
        get label() { return t('category_communication', 'Спілкування'); },
        match: ['network', 'chat', 'instantmessaging', 'email', 'feed', 'webbrowser', 'ircclient', 'telephony', 'contactmanagement', 'social', 'news']
    },
    {
        id: 'productivity',
        get label() { return t('category_productivity', 'Продуктивність'); },
        match: ['office', 'development', 'texteditor', 'ide', 'editor', 'graphics', 'audiovideo', 'audio', 'video', 'photography', 'publishing', 'viewer', 'documentation', 'audiovideoediting', 'database']
    },
    {
        id: 'other',
        get label() { return t('category_other', 'Інше'); },
        match: []
    }
];


function _ensureDashGetAppHook() {
    if (Dash && !Dash._macthemeGetAppHooked) {
        const origGetAppFromSource = Dash.getAppFromSource;
        Dash.getAppFromSource = function(source) {
            if (source?.app) return source.app;
            if (source?._app) return source._app;
            if (source?._delegate?.app) return source._delegate.app;
            return origGetAppFromSource ? origGetAppFromSource.call(this, source) : null;
        };
        Dash._macthemeGetAppHooked = true;
    }
}

// Global Dock drag-off-to-unpin monitor
let _dockDragMonitor = null;

function _ensureDockDragMonitor() {
    if (_dockDragMonitor) return;

    _dockDragMonitor = {
        dragDrop: (dropEvent) => {
            const icon = globalThis._activeDockDragIcon;
            if (!icon || !icon.app) return DND.DragDropResult.CONTINUE;

            const appId = icon.app.get_id?.();
            if (!appId || appId === 'launchpad.desktop') {
                return DND.DragDropResult.CONTINUE;
            }

            try {
                const dock = Main.layoutManager.uiGroup.get_children().find(c => c.constructor.name === 'DashToDock');
                if (!dock) return DND.DragDropResult.CONTINUE;

                const container = dock.dash?._container || dock.dash;
                if (!container) return DND.DragDropResult.CONTINUE;

                const [gx, gy] = container.get_transformed_position();
                const [gw, gh] = container.get_transformed_size();
                const [px, py] = global.get_pointer();

                const margin = 28;
                const isInsideDock = (
                    px >= (gx - margin) &&
                    px <= (gx + gw + margin) &&
                    py >= (gy - margin) &&
                    py <= (gy + gh + margin)
                );

                if (!isInsideDock) {

                    const favs = getAppFavorites();
                    if (favs.isFavorite(appId)) {
                        favs.removeFavorite(appId);
                    }


                    if (dropEvent.dropActor) {
                        dropEvent.dropActor.remove_all_transitions();
                        dropEvent.dropActor.ease({
                            opacity: 0,
                            scale_x: 1.4,
                            scale_y: 1.4,
                            duration: 220,
                            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                            onComplete: () => {
                                try { dropEvent.dropActor?.destroy?.(); } catch (_) {}
                            }
                        });
                    }

                    globalThis._activeDockDragIcon = null;
                    return DND.DragDropResult.SUCCESS;
                }
            } catch (e) {
                console.error('[MacApplications] dock drag monitor error:', e);
            }

            return DND.DragDropResult.CONTINUE;
        }
    };

    try {
        DND.addDragMonitor(_dockDragMonitor);
    } catch (e) {
        console.error('[MacApplications] failed to add drag monitor:', e);
    }
}


function _hookDockIconsForDrag() {
    try {
        const dock = Main.layoutManager.uiGroup.get_children().find(c => c.constructor.name === 'DashToDock');
        if (dock?.dash?.getAppIcons) {
            const icons = dock.dash.getAppIcons();
            icons.forEach(appIcon => {
                if (appIcon._draggable && !appIcon._dragHookAttached) {
                    appIcon._draggable.connect('drag-begin', () => {
                        globalThis._activeDockDragIcon = appIcon;
                    });
                    appIcon._draggable.connect('drag-end', () => {
                        globalThis._activeDockDragIcon = null;
                    });
                    appIcon._draggable.connect('drag-cancelled', () => {
                        globalThis._activeDockDragIcon = null;
                    });
                    appIcon._dragHookAttached = true;
                }
            });
        }
    } catch (_) {}
}

export const MacApplicationsDialog = GObject.registerClass({
    GTypeName: `MacApplicationsDialog_${Math.floor(Math.random() * 1000000)}`,
}, class MacApplicationsDialog extends Clutter.Actor {
    _init() {
        super._init({
            name: 'mac-applications-wrapper',
            reactive: true,
            visible: false,
        });

        this._isOpen = false;
        this._isAnimating = false;
        this._appSystem = Shell.AppSystem.get_default();
        this._selectedCategory = null;
        this._categoryButtons = [];
        this._gridButtons = [];
        this._hoveredIndex = 0;
        this._mouseMoved = false;
        this._initialPointerX = 0;
        this._initialPointerY = 0;
        this._currentQuery = '';
        this._searchTimeoutId = 0;
        this._stageSignalId = 0;
        this._focusWindowId = 0;
        this._workspaceId = 0;
        this._glass = null;
        this._superOnlyPressed = false;
        this._inputSwitched = false;

        _ensureDashGetAppHook();
        _ensureDockDragMonitor();
        _hookDockIconsForDrag();


        this._backdrop = new Clutter.Actor({
            name: 'mac-applications-backdrop',
            reactive: true,
            visible: false,
        });
        this._backdrop.connect('button-press-event', () => {
            this.close();
            return Clutter.EVENT_STOP;
        });
        this.add_child(this._backdrop);

        if (Main.overview) {
            Main.overview.connectObject('showing', () => {
                this.close(true);
            }, this);
        }
        if (Main.layoutManager) {
            Main.layoutManager.connectObject('monitors-changed', () => {
                if (this._isOpen)
                    this.close(true);
            }, this);
        }


        this._box = new St.BoxLayout({
            name: 'mac-applications-box',
            style_class: 'mac-applications-box',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            can_focus: true,
            track_hover: true,
            clip_to_allocation: true,
        });
        const { isDark: initDark } = this._getThemeParams();
        const initBg = initDark ? 'rgba(28, 28, 32, 0.82)' : 'rgba(244, 244, 248, 0.88)';
        const styling = this._readStyling() || {};
        const spotShadow = (typeof styling.spotlight_shadow === 'number')
            ? (styling.spotlight_shadow / 100.0)
            : ((typeof styling.liquid_shadow === 'number') ? (styling.liquid_shadow / 100.0) : 0.35);
        const shadowAlpha = (spotShadow * 0.85).toFixed(2);
        const shadowBlur = Math.round(spotShadow * 48);
        const shadowY = Math.round(spotShadow * 20);
        const shadowCss = spotShadow > 0
            ? `box-shadow: 0 ${shadowY}px ${shadowBlur}px rgba(0, 0, 0, ${shadowAlpha}) !important;`
            : 'box-shadow: none !important;';
        this._box.set_style(
            `background-color: ${initBg} !important; ` +
            `border-radius: ${CORNER_RADIUS}px !important; ` +
            'border: 1px solid rgba(255, 255, 255, 0.22) !important; ' +
            'padding: 16px 2px 0px 2px; ' +
            shadowCss
        );
        this._box.set_offscreen_redirect(Clutter.OffscreenRedirect.ALWAYS);
        this.add_child(this._box);
        this._box.connect('motion-event', (_actor, event) => {
            if (!this._mouseMoved) {
                const [x, y] = event.get_coords();
                if (Math.abs(x - this._initialPointerX) > 2 || Math.abs(y - this._initialPointerY) > 2) {
                    this._mouseMoved = true;
                }
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._syncLoopId = 0;
        this._isClosing = false;
        this._box.connect('notify::x', () => this._syncGlass());
        this._box.connect('notify::y', () => this._syncGlass());
        this._box.connect('notify::width', () => this._syncGlass());
        this._box.connect('notify::height', () => this._syncGlass());
        this._box.connect('notify::scale-x', () => this._syncGlass());
        this._box.connect('notify::scale-y', () => this._syncGlass());
        this._box.connect('notify::translation-x', () => this._syncGlass());
        this._box.connect('notify::translation-y', () => this._syncGlass());
        this._box.connect('notify::opacity', () => this._syncGlass());

        this.connect('captured-event', (_actor, event) => {
            if (event.type() === Clutter.EventType.KEY_PRESS) {
                const symbol = event.get_key_symbol();
                const state = event.get_state();
                const isCtrl = (state & Clutter.ModifierType.CONTROL_MASK) !== 0;
                if (symbol === Clutter.KEY_Escape || (isCtrl && symbol === Clutter.KEY_space)) {
                    this.close();
                    return Clutter.EVENT_STOP;
                }
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this.connect('destroy', () => {
            this._onDestroy();
        });

        // Defer the glass effect until Launchpad is actually opened; hidden
        // construction during login causes off-stage theme lookups.
        this._initializingGlass = false;
        this._initGlassPromise = null;
        this._setupStylingMonitor();

        try {
            this._systemModalSignalId = Main.layoutManager.connect('system-modal-opened', () => {
                if (this._isOpen) this.close(true);
            });
            if (Main.screenshotUI) {
                this._screenshotSignalId = Main.screenshotUI.connect('open-state-changed', (_ui, open) => {
                    if (open && this._isOpen) this.close(true);
                });
            }
        } catch (_) {}


        this._headerRow = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
            style: 'height: 36px; margin-left: 18px; margin-right: 18px;',
        });
        this._box.add_child(this._headerRow);


        let appIconGIcon = null;
        try {
            let extDirPath = null;
            try { extDirPath = new URL('.', import.meta.url).pathname; } catch (_) {}
            const home = GLib.get_home_dir();
            const candidates = [
                `${home}/.local/share/icons/macW1Y/apps/scalable/Appstore.svg`,
                `${home}/.local/share/icons/macW1Y-dark/apps/scalable/Appstore.svg`,
                `${home}/.local/share/icons/macW1Y-dark/apps/scalable/Appstore.svg`,
                `/usr/share/icons/macW1Y-dark/apps/scalable/Appstore.svg`,
            ];
            for (const p of candidates) {
                if (p && GLib.file_test(p, GLib.FileTest.EXISTS)) {
                    appIconGIcon = Gio.FileIcon.new(Gio.File.new_for_path(p));
                    break;
                }
            }
        } catch (_) {}

        this._appLogo = new St.Icon({
            gicon: appIconGIcon,
            icon_name: appIconGIcon ? null : 'applications-other-symbolic',
            icon_size: 26 * ICON_OVERSAMPLE,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'margin-left: 4px; margin-right: 12px; opacity: 0.95; icon-shadow: 0 1px 2px rgba(0, 0, 0, 0.35);',
        });
        this._appLogo.set_size(26, 26);
        applyActorSmoothing(this._appLogo);
        this._headerRow.add_child(this._appLogo);


        this._entry = new St.Entry({
            name: 'mac-applications-search',
            hint_text: t('applications', 'Програми'),
            can_focus: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'font-size: 18px !important; font-weight: 600 !important; color: #ffffff !important; ' +
                   'hint-text-color: #ffffff !important; ' +
                   'caret-color: #ffffff !important; ' +
                   'text-shadow: 0 1px 1px rgba(0, 0, 0, 0.20) !important; ' +
                   'background-color: transparent !important; background: none !important; ' +
                   'border: none !important; box-shadow: none !important; outline: none !important;',
        });
        if (this._entry.clutter_text?.set_single_line_mode) {
            this._entry.clutter_text.set_single_line_mode(true);
        }
        if (this._entry.clutter_text) {
            try {
                if (typeof Clutter.Color === 'function') {
                    const white = new Clutter.Color({ red: 255, green: 255, blue: 255, alpha: 255 });
                    this._entry.clutter_text.set_color(white);
                    if (typeof this._entry.clutter_text.set_cursor_color === 'function') {
                        this._entry.clutter_text.set_cursor_color(white);
                    }
                }
            } catch (_) {}
        }
        this._headerRow.add_child(this._entry);


        this._moreIcon = new St.Icon({
            icon_name: 'view-more-symbolic',
            icon_size: 20,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'color: rgba(255, 255, 255, 0.75); margin-right: 6px; icon-shadow: 0 1px 2px rgba(0, 0, 0, 0.35);',
        });
        this._headerRow.add_child(this._moreIcon);


        try {
            this._appLogo.translation_y = -3;
            this._entry.translation_y = -3;
            this._moreIcon.translation_y = -3;
        } catch (_) {}


        this._headerDivider = new St.Widget({
            x_expand: true,
            style: 'height: 1px; min-height: 1px; background-color: rgba(255, 255, 255, 0.10); margin-left: 18px; margin-right: 18px; margin-bottom: 12px;',
        });
        this._box.add_child(this._headerDivider);


        this._categoryRow = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            style: 'height: 32px; margin-bottom: 14px; margin-left: 18px; margin-right: 18px;',
        });
        this._box.add_child(this._categoryRow);
        this._buildCategoryButtons();
        this._gridCacheValid = false;
        try {
            this._appSysChangedId = Shell.AppSystem.get_default().connect('installed-changed', () => {
                this._gridCacheValid = false;
            });
        } catch (_) {}


        this._scrollWrapper = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: true,
            style: 'height: 419px; min-height: 419px; max-height: 419px;',
        });
        this._box.add_child(this._scrollWrapper);

        this._scrollView = new St.ScrollView({
            style_class: 'mac-launchpad-scroll',
            overlay_scrollbars: true,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            hscrollbar_policy: St.PolicyType.NEVER,
            x_expand: true,
            y_expand: true,
            style: 'height: 419px; min-height: 419px; max-height: 419px; padding-bottom: 0px;',
        });
        this._scrollWrapper.add_child(this._scrollView);
        applyGradientBlurFade(this._scrollWrapper, 48.0, 76.0, this._scrollView);

        this._gridContainer = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
            style: 'padding: 0 0 20px 0;',
        });
        this._scrollView.add_child(this._gridContainer);


        this._bottomFade = new St.Widget({
            style: 'background: none !important; background-color: transparent !important;',
            height: 0,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.END,
            reactive: false,
        });
        this._scrollWrapper.add_child(this._bottomFade);


        const ct = this._entry.clutter_text;
        ct.connect('text-changed', () => {
            if (this._searchTimeoutId) {
                GLib.source_remove(this._searchTimeoutId);
            }
            this._searchTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 40, () => {
                this._searchTimeoutId = 0;
                this._currentQuery = this._entry.text.trim();
                this._refreshGrid(true);
                return GLib.SOURCE_REMOVE;
            });
        });

        ct.connect('key-press-event', (_actor, event) => {
            const symbol = event.get_key_symbol();
            const state = event.get_state();
            const isCtrl = (state & Clutter.ModifierType.CONTROL_MASK) !== 0;
            const isSuper = (state & (Clutter.ModifierType.SUPER_MASK | Clutter.ModifierType.MOD4_MASK)) !== 0;

            if (symbol === Clutter.KEY_Super_L || symbol === Clutter.KEY_Super_R) {
                this._superOnlyPressed = true;
                this._inputSwitched = false;
                return Clutter.EVENT_STOP;
            }

            this._superOnlyPressed = false;

            if (isSuper && symbol === Clutter.KEY_space) {
                this._inputSwitched = true;
                globalThis._lastInputSwitchTime = GLib.get_monotonic_time();
                const isShift = (state & Clutter.ModifierType.SHIFT_MASK) !== 0;
                try {
                    if (globalThis._macInputSwitcherInstance) {
                        globalThis._macInputSwitcherInstance._handleSwitch(null, null, event, {
                            is_reversed: () => isShift,
                            get_name: () => 'switch-input-source',
                            get_mask: () => state
                        });
                    } else {
                        Main.panel.statusArea.keyboard?._inputSourceManager?._modifiersSwitcher();
                    }
                } catch (_) {}
                return Clutter.EVENT_STOP;
            }

            if (symbol === Clutter.KEY_Escape || (isCtrl && symbol === Clutter.KEY_space)) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter) {
                const idx = (this._hoveredIndex >= 0 && this._hoveredIndex < this._gridButtons.length) ? this._hoveredIndex : 0;
                if (this._gridButtons[idx]?.app) {
                    this._launchApp(this._gridButtons[idx].app);
                }
                return Clutter.EVENT_STOP;
            }
            const total = this._gridButtons.length;
            if (total > 0) {
                let handled = false;
                let next = this._hoveredIndex >= 0 ? this._hoveredIndex : 0;
                if (symbol === Clutter.KEY_Down) {
                    next = Math.min(next + COLUMNS, total - 1);
                    handled = true;
                } else if (symbol === Clutter.KEY_Up) {
                    next = Math.max(next - COLUMNS, 0);
                    handled = true;
                } else if (symbol === Clutter.KEY_Right) {
                    next = (next + 1) % total;
                    handled = true;
                } else if (symbol === Clutter.KEY_Left) {
                    next = (next - 1 + total) % total;
                    handled = true;
                }
                if (handled) {
                    this._resetPointerTracking();
                    this._setHoveredIndex(next);
                    return Clutter.EVENT_STOP;
                }
            }
            return Clutter.EVENT_PROPAGATE;
        });

        ct.connect('key-release-event', (_actor, event) => {
            const symbol = event.get_key_symbol();
            if (symbol === Clutter.KEY_Super_L || symbol === Clutter.KEY_Super_R) {
                const now = GLib.get_monotonic_time();
                const switchedRecently = this._inputSwitched || ((now - (globalThis._lastInputSwitchTime || 0)) < 2000000);
                const wasSuperOnly = this._superOnlyPressed && !switchedRecently;

                this._superOnlyPressed = false;
                this._inputSwitched = false;

                if (switchedRecently) {
                    return Clutter.EVENT_STOP;
                }

                if (wasSuperOnly) {
                    this.close(true);
                    Main.overview.show();
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_STOP;
            }

            if (symbol === Clutter.KEY_space) {
                const now = GLib.get_monotonic_time();
                if (this._inputSwitched || ((now - (globalThis._lastInputSwitchTime || 0)) < 2000000)) {
                    return Clutter.EVENT_STOP;
                }
            }

            return Clutter.EVENT_PROPAGATE;
        });
    }

    _buildCategoryButtons() {
        this._categoryRow.destroy_all_children();
        this._categoryButtons = [];

        CATEGORIES.forEach(cat => {
            const isSelected = (this._selectedCategory === cat.id);
            const btn = new St.Button({
                style_class: 'mac-category-pill',
                reactive: true,
                can_focus: true,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });

            const pillBg = isSelected ? 'rgba(255, 255, 255, 0.25)' : 'rgba(255, 255, 255, 0.10)';
            const pillBorder = 'border: none !important;';
            const pillShadow = isSelected ? 'box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15);' : 'box-shadow: none;';
            btn.set_style(
                `background-color: ${pillBg}; ` +
                'color: #ffffff !important; ' +
                `${pillBorder} ` +
                `${pillShadow} ` +
                'border-radius: 10px; ' +
                'height: 32px; ' +
                'margin: 0 3px; ' +
                'padding: 0 4px; ' +
                'font-size: 12px; ' +
                'font-weight: 600;'
            );

            const label = new St.Label({
                text: cat.label,
                style: 'color: #ffffff !important; font-weight: 600 !important; font-size: 12px !important; text-shadow: 0 1px 1px rgba(0, 0, 0, 0.20) !important;',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
            btn.set_child(label);

            btn.connect('clicked', () => {
                if (this._selectedCategory === cat.id) {
                    this._selectedCategory = null;
                } else {
                    this._selectedCategory = cat.id;
                }
                this._gridCacheValid = false;
                this._buildCategoryButtons();
                this._refreshGrid(true);
            });

            btn.connect('notify::hover', () => {
                const hover = btn.hover && this._mouseMoved;
                const active = (this._selectedCategory === cat.id);
                if (active) {
                    btn.set_style(
                        'background-color: rgba(255, 255, 255, 0.32); ' +
                        'border: none !important; ' +
                        'box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15); ' +
                        'color: #ffffff !important; border-radius: 10px; height: 32px; margin: 0 3px; padding: 0 4px; font-size: 12px; font-weight: 600;'
                    );
                } else {
                    const bg = hover ? 'rgba(255, 255, 255, 0.20)' : 'rgba(255, 255, 255, 0.10)';
                    const border = 'border: none !important;';
                    btn.set_style(
                        `background-color: ${bg}; ` +
                        `${border} ` +
                        'box-shadow: none; ' +
                        'color: #ffffff !important; border-radius: 10px; height: 32px; margin: 0 3px; padding: 0 4px; font-size: 12px; font-weight: 600;'
                    );
                }
            });

            btn.connect('motion-event', (_actor, event) => {
                if (!this._mouseMoved) {
                    const [x, y] = event.get_coords();
                    if (Math.abs(x - this._initialPointerX) > 2 || Math.abs(y - this._initialPointerY) > 2) {
                        this._mouseMoved = true;
                    }
                }
                if (this._mouseMoved) {
                    const active = (this._selectedCategory === cat.id);
                    if (!active) {
                        btn.set_style(
                            'background-color: rgba(255, 255, 255, 0.20); ' +
                            'border: none !important; ' +
                            'box-shadow: none; ' +
                            'color: #ffffff !important; border-radius: 10px; height: 32px; margin: 0 3px; padding: 0 4px; font-size: 12px; font-weight: 600;'
                        );
                    }
                }
                return Clutter.EVENT_PROPAGATE;
            });

            this._categoryRow.add_child(btn);
            this._categoryButtons.push(btn);
        });
    }

    _getThemeParams() {
        let isDark = true;
        try {
            const iface = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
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
        const tintR = isDark ? 0.16 : 1.0;
        const tintG = isDark ? 0.16 : 1.0;
        const tintB = isDark ? 0.18 : 1.0;
        const tintVal = isDark ? 0.16 : 1.0;
        const tintStrength = isDark ? 0.35 : 0.25;
        return { isDark, tintR, tintG, tintB, tintVal, tintStrength };
    }

    _readStyling() {
        if (this._cachedStyling !== undefined)
            return this._cachedStyling;

        try {
            const confPath = GLib.build_filenamev([GLib.get_user_config_dir(), 'mac-styling', 'styling.json']);
            const confFile = Gio.File.new_for_path(confPath);
            if (!confFile.query_exists(null)) {
                this._cachedStyling = null;
                return this._cachedStyling;
            }
            const [ok, bytes] = confFile.load_contents(null);
            if (!ok) {
                this._cachedStyling = null;
                return this._cachedStyling;
            }
            let text = new TextDecoder('utf-8').decode(bytes);
            this._cachedStyling = JSON.parse(text);
            return this._cachedStyling;
        } catch (_) {
            this._cachedStyling = null;
            return this._cachedStyling;
        }
    }

    _applyGlassUniforms() {
        if (!_isGlassAlive(this._glass)) return;
        const effect = this._glass._effect;
        if (!effect) return;

        const { isDark, tintR, tintG, tintB, tintStrength } = this._getThemeParams();
        const styling = this._readStyling() || {};

        let spotBlur = BLUR_RADIUS;
        if (typeof styling.spotlight_blur === 'number') {
            spotBlur = (styling.spotlight_blur === 1) ? 25.0 : styling.spotlight_blur;
        }
        const spotTint = (typeof styling.spotlight_tint === 'number')
            ? (styling.spotlight_tint / 100.0)
            : tintStrength;
        const spotShadow = (typeof styling.spotlight_shadow === 'number')
            ? (styling.spotlight_shadow / 100.0)
            : ((typeof styling.liquid_shadow === 'number') ? (styling.liquid_shadow / 100.0) : (isDark ? 0.35 : 0.22));
        const spotShadowRadius = Math.max(0.0, spotShadow * 50.0);

        this._glass.setIsDock(false);
        this._glass.setCornerSmoothingEnabled(0.0);
        this._glass.setCornerRadius(CORNER_RADIUS);
        this._glass.setTintColor(tintR, tintG, tintB);
        this._glass.setTintStrength(spotTint);
        this._glass.setBrightness(1.0);
        this._glass.setContrast(1.0);
        this._glass.setSaturation(1.0);
        this._glass.setBlurRadius(spotBlur);
        this._glass.setPadding(0);

        try {
            effect.setSurfaceLightEnabled(true);
            effect._setFloat('displacement_scale', 85.0);
            effect._setFloat('ior', 1.50);
            effect._setFloat('max_z', 14.0);
            effect._setFloat('edge_smoothing', 1.33);
            effect._setFloat('profile_shape_n', 5.40);

            effect._setFloat('rim_intensity', 0.18);
            effect._setFloat('rim_width', 4.5);
            effect._setFloat('rim_power', 5.0);
            effect._setFloat('rim_directional_power', 2.7);
            effect._setFloat('rim_light_color_intensity', 1.6);

            effect._setFloat('specular_intensity', 0.15);
            effect._setFloat('sheen_intensity', 0.10);
            effect._setFloat('chroma_strength', 0.008);

            effect._setFloat('shadow_intensity', spotShadow);
            effect._setFloat('shadow_radius', spotShadowRadius);
            effect._setFloat('shadow_max_radius', 60.0);
            effect._setFloat('light_angle_deg', 90.0);
            effect._setFloat('ao_intensity', 0.08);
            effect._setFloat('ao_radius', 2.5);

            effect.queue_repaint();
        } catch (_) {}
    }

    _setupStylingMonitor() {
        try {
            const confPath = GLib.build_filenamev([GLib.get_user_config_dir(), 'mac-styling', 'styling.json']);
            const confFile = Gio.File.new_for_path(confPath);
            this._stylingMonitor = confFile.monitor_file(Gio.FileMonitorFlags.NONE, null);
            this._stylingMonitor.connect('changed', (_mon, _file, _otherFile, eventType) => {
                if (eventType === Gio.FileMonitorEvent.CHANGES_DONE_HINT ||
                    eventType === Gio.FileMonitorEvent.CHANGED ||
                    eventType === Gio.FileMonitorEvent.CREATED ||
                    eventType === Gio.FileMonitorEvent.DELETED ||
                    eventType === Gio.FileMonitorEvent.MOVED_OUT) {
                    this._cachedStyling = undefined;
                    this._lastGeometryKey = null;
                    if (this._glass) {
                        this._applyGlassUniforms();
                        this._syncGlass();
                        try { this._glass.forceRefresh?.(1); } catch (_) {}
                    }
                }
            });
        } catch (e) {
            console.error('[ApplicationsMenu] Error setting up styling monitor:', e);
        }
    }

    async _initGlass() {
        if (this._glass || this._initializingGlass) return;
        this._initializingGlass = true;
        try {
            const ext = Main.extensionManager.lookup('liquid-glass@thinkingcoding1231.gmail.com');
            const path = ext?.path || `${GLib.get_user_data_dir()}/gnome-shell/extensions/liquid-glass@thinkingcoding1231.gmail.com`;
            const mod = await import(`file://${path}/dist/rendering/backdropGlass.js`);
            const BackdropGlass = mod.BackdropGlass;

            this._glass = new BackdropGlass({
                extensionPath: path,
                settings: ext?.stateObj?._settings || null,
                logger: console,
                owner: 'applications',
                excludeActors: [this, this._box, this._backdrop],
            });
            this._glass.addExclusion(this);
            this._glass.addExclusion(this._box);
            this._glass.addExclusion(this._backdrop);
            this._applyGlassUniforms();
            this._glass.hide();
            this._glass.opacity = 0;

            if (this._glass.get_parent() !== Main.layoutManager.uiGroup) {
                Main.layoutManager.uiGroup.insert_child_below(this._glass, this);
            }

            if (!this._isOpen) {
                return;
            }

            Main.layoutManager.uiGroup.set_child_above_sibling(this._glass, null);
            Main.layoutManager.uiGroup.set_child_above_sibling(this, this._glass);

            this._box.set_style(
                'background-color: transparent !important; ' +
                'background: none !important; ' +
                `border-radius: ${CORNER_RADIUS}px !important; ` +
                'border: none !important; ' +
                'padding: 16px 2px 0px 2px; ' +
                'box-shadow: none !important;'
            );

            this._glass.show();
            this._glass.opacity = (typeof this._box.opacity === 'number' && this._box.opacity > 0) ? this._box.opacity : 255;
            this._glass._backdropLocked = false;
            if (typeof this._glass.forceRefresh === 'function') {
                this._glass.forceRefresh(1);
            }
            this._syncGlass();
        } catch (e) {
            console.error(`[MacApplications] Error initializing BackdropGlass: ${e}`);
        } finally {
            this._initializingGlass = false;
        }
    }

    _cancelSyncLoop() {
        if (this._syncLoopId) {
            try { GLib.source_remove(this._syncLoopId); } catch (_) {}
            this._syncLoopId = 0;
        }
    }

    _startSyncLoop(durationMs = 250) {
        this._cancelSyncLoop();
        const startTime = GLib.get_monotonic_time();
        const durationUs = durationMs * 1000;
        this._syncGlass();
        this._syncLoopId = GLib.timeout_add(GLib.PRIORITY_HIGH, 10, () => {
            const elapsed = GLib.get_monotonic_time() - startTime;
            this._syncGlass();
            if (elapsed >= durationUs) {
                this._syncLoopId = 0;
                return GLib.SOURCE_REMOVE;
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    _resetPointerTracking() {
        this._mouseMoved = false;
        try {
            const [px, py] = global.get_pointer();
            this._initialPointerX = px;
            this._initialPointerY = py;
        } catch (_) {
            this._initialPointerX = 0;
            this._initialPointerY = 0;
        }
    }

    _setHoveredIndex(index) {
        const baseStyle = `width: ${COLUMN_WIDTH}px; min-width: ${COLUMN_WIDTH}px; max-width: ${COLUMN_WIDTH}px; height: 82px; min-height: 82px; max-height: 82px; margin: 0 1px; padding: 6px 2px 4px 2px; border-radius: 12px;`;
        if (this._hoveredIndex >= 0 && this._gridButtons[this._hoveredIndex]) {
            const prev = this._gridButtons[this._hoveredIndex];
            prev.remove_style_class_name('selected');
            prev.set_style(`${baseStyle} background-color: transparent;`);
        }

        this._hoveredIndex = index;
        if (this._hoveredIndex >= 0 && this._gridButtons[this._hoveredIndex]) {
            const curr = this._gridButtons[this._hoveredIndex];
            curr.add_style_class_name('selected');
            curr.set_style(`${baseStyle} background-color: rgba(255, 255, 255, 0.16);`);
            try { Util.ensureActorVisibleInScrollView?.(this._scrollView, curr); } catch (_) {}
        }
    }

    _syncGlass() {
        try {
            if ((!this._isOpen && !this._isClosing) || !_isGlassAlive(this._glass)) {
                return;
            }

            const box = this._box;
            if (!box || !_isActorValid(box) || !box.visible) {
                return;
            }

            const mon = Main.layoutManager.primaryMonitor;
            const scaleX = box.scale_x ?? 1.0;
            const scaleY = box.scale_y ?? 1.0;
            const rawW = box.width > 0 ? box.width : DIALOG_WIDTH;
            const rawH = box.height > 0 ? box.height : DIALOG_HEIGHT;

            const [boxScreenX, boxScreenY] = box.get_transformed_position();
            const localBgX = Math.round(boxScreenX - mon.x);
            const localBgY = Math.round(boxScreenY - mon.y);
            const bgW = Math.round(rawW * scaleX);
            const bgH = Math.round(rawH * scaleY);

            const targetOpacity = (typeof box.opacity === 'number') ? Math.max(0, Math.min(255, Math.round(box.opacity))) : 255;
            if (!this._glass.get_transition('opacity')) {
                if (this._glass.opacity !== targetOpacity) {
                    this._glass.opacity = targetOpacity;
                }
            }
            if (targetOpacity > 0 && !this._glass.visible) {
                this._glass.show();
            }

            this._glass.set_position(mon.x, mon.y);
            this._glass.set_size(mon.width, mon.height);
            this._glass.setResolution(mon.width, mon.height);
            const { isDark, tintR, tintG, tintB, tintStrength } = this._getThemeParams();
            this._glass.setIsDock(false);
            this._glass.setTintColor(tintR, tintG, tintB);
            this._glass.setTintStrength(tintStrength);
            this._glass.setBlurRadius(BLUR_RADIUS);
            this._glass.setCornerRadius(CORNER_RADIUS);
            this._glass.setGlassGeometry(localBgX, localBgY, bgW, bgH);
            const CLIP_PAD = 60;
            this._glass.set_clip(localBgX - CLIP_PAD, localBgY - CLIP_PAD, bgW + CLIP_PAD * 2, bgH + CLIP_PAD * 2);
        } catch (_) {}
    }

    _getAppCategory(app) {
        const info = app.get_app_info?.() || app;
        let catStr = '';
        try {
            catStr = (info.get_categories?.() || '').toLowerCase();
        } catch (_) {}


        const priorityOrder = ['communication', 'productivity', 'utility'];
        for (const catId of priorityOrder) {
            const cat = CATEGORIES.find(c => c.id === catId);
            if (!cat) continue;
            for (const m of cat.match) {
                if (catStr.includes(m)) {
                    return cat.id;
                }
            }
        }
        return 'other';
    }

    _getAllApps() {
        const installed = this._appSystem.get_installed() || [];
        const seen = new Set();
        const apps = [];

        for (const info of installed) {
            const id = info.get_id?.();
            if (!id || seen.has(id) || id === 'launchpad.desktop' || id === 'wine.desktop' || id === 'winetricks.desktop' || id.startsWith('winecfg') || id.startsWith('wine-wineboot')) continue;
            if (info.get_nodisplay?.()) continue;
            if (info.should_show && !info.should_show()) continue;
            seen.add(id);

            const app = this._appSystem.lookup_app(id);
            if (app && app.get_name?.()) {
                apps.push(app);
            }
        }

        return apps;
    }

    _getRecentApps(allApps) {
        const recent = [];
        const seen = new Set();
        const appMap = new Map();
        for (const a of allApps) {
            const id = a?.get_id?.();
            if (id) appMap.set(id, a);
        }

        // 1. Prioritize Launchpad MRU recents
        const lpRecents = loadLaunchpadRecents();
        for (const id of lpRecents) {
            if (id && id !== 'launchpad.desktop' && !seen.has(id)) {
                let app = appMap.get(id);
                if (!app && this._appSystem) {
                    try { app = this._appSystem.lookup_app(id); } catch (_) {}
                }
                if (app && app.get_name?.()) {
                    seen.add(id);
                    recent.push(app);
                    if (recent.length >= COLUMNS) break;
                }
            }
        }

        // 2. Fill remaining with Shell.AppUsage most_used
        if (recent.length < COLUMNS) {
            let usage = null;
            try { usage = Shell.AppUsage.get_default(); } catch (_) {}
            const mostUsed = usage?.get_most_used?.() || [];
            for (const app of mostUsed) {
                const id = app?.get_id?.();
                if (id && id !== 'launchpad.desktop' && !seen.has(id) && appMap.has(id)) {
                    seen.add(id);
                    recent.push(app);
                    if (recent.length >= COLUMNS) break;
                }
            }
        }

        // 3. Fill remaining with Favorites
        if (recent.length < COLUMNS) {
            try {
                const favs = getAppFavorites().getFavorites();
                for (const app of favs) {
                    const id = app?.get_id?.();
                    if (id && id !== 'launchpad.desktop' && !seen.has(id) && appMap.has(id)) {
                        seen.add(id);
                        recent.push(app);
                        if (recent.length >= COLUMNS) break;
                    }
                }
            } catch (_) {}
        }

        // 4. Fill remaining with allApps
        if (recent.length < COLUMNS) {
            for (const app of allApps) {
                const id = app?.get_id?.();
                if (id && !seen.has(id)) {
                    seen.add(id);
                    recent.push(app);
                    if (recent.length >= COLUMNS) break;
                }
            }
        }

        return recent.slice(0, COLUMNS);
    }

    _filterApps() {
        const allApps = this._getAllApps();
        const query = this._currentQuery.toLowerCase();
        const category = this._selectedCategory;


        if (query) {
            return allApps.filter(app => {
                const name = (app.get_name() || '').toLowerCase();
                const desc = (app.get_description?.() || '').toLowerCase();
                const exec = (app.get_executable?.() || '').toLowerCase();
                const id = (app.get_id() || '').toLowerCase();
                let keywords = '';
                try {
                    const info = app.get_app_info?.();
                    keywords = (info?.get_keywords?.() || []).join(' ').toLowerCase();
                } catch (_) {}

                const matchesQuery = name.includes(query) ||
                                     desc.includes(query) ||
                                     exec.includes(query) ||
                                     id.includes(query) ||
                                     keywords.includes(query);

                if (!matchesQuery) return false;
                if (category && this._getAppCategory(app) !== category) return false;
                return true;
            }).sort((a, b) => a.get_name().localeCompare(b.get_name()));
        }


        if (category) {
            return allApps.filter(app => this._getAppCategory(app) === category)
                          .sort((a, b) => a.get_name().localeCompare(b.get_name()));
        }


        const recentApps = this._getRecentApps(allApps);
        const recentIds = new Set(recentApps.map(a => a.get_id()));

        const remaining = allApps
            .filter(a => !recentIds.has(a.get_id()))
            .sort((a, b) => a.get_name().localeCompare(b.get_name()));

        return [...recentApps, ...remaining];
    }

    _createAppItem(app, index) {
        const item = new St.Button({
            style_class: 'mac-app-grid-item',
            reactive: true,
            can_focus: true,
            track_hover: true,
            x_expand: false,
            y_align: Clutter.ActorAlign.START,
        });

        item.set_width(COLUMN_WIDTH);
        item.width = COLUMN_WIDTH;
        item.set_style(
            `width: ${COLUMN_WIDTH}px; ` +
            `min-width: ${COLUMN_WIDTH}px; ` +
            `max-width: ${COLUMN_WIDTH}px; ` +
            'height: 82px; ' +
            'min-height: 82px; ' +
            'max-height: 82px; ' +
            'margin: 0 1px; ' +
            'padding: 6px 2px 4px 2px; ' +
            'border-radius: 12px; ' +
            'background-color: transparent; ' +
            'transition-duration: 150ms;'
        );

        const box = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });
        item.set_child(box);

        const iconActor = createSmoothAppIcon(app, ICON_SIZE);
        iconActor.set_style('margin-bottom: 4px; icon-shadow: 0 1px 1.5px rgba(0, 0, 0, 0.18);');
        box.add_child(iconActor);

        const label = new St.Label({
            text: app.get_name() || '',
            style_class: 'mac-app-title',
            style: `font-size: 11px !important; color: #ffffff !important; ` +
                   `text-align: center !important; font-weight: 500 !important; ` +
                   `text-shadow: 0 1px 1px rgba(0, 0, 0, 0.10) !important; ` +
                   `width: ${COLUMN_WIDTH - 4}px; max-width: ${COLUMN_WIDTH - 4}px;`,
            x_align: Clutter.ActorAlign.CENTER,
        });
        if (label.clutter_text) {
            label.clutter_text.set_line_wrap(false);
            label.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        }
        box.add_child(label);


        const baseStyle = `width: ${COLUMN_WIDTH}px; min-width: ${COLUMN_WIDTH}px; max-width: ${COLUMN_WIDTH}px; height: 82px; min-height: 82px; max-height: 82px; margin: 0 1px; padding: 6px 2px 4px 2px; border-radius: 12px;`;

        item.connect('notify::hover', () => {
            if (item.hover && this._mouseMoved) {
                this._setHoveredIndex(index);
            } else if (!item.hover && this._hoveredIndex !== index) {
                item.set_style(`${baseStyle} background-color: transparent;`);
            }
        });

        item.connect('motion-event', (_actor, event) => {
            if (!this._mouseMoved) {
                const [x, y] = event.get_coords();
                if (Math.abs(x - this._initialPointerX) > 2 || Math.abs(y - this._initialPointerY) > 2) {
                    this._mouseMoved = true;
                }
            }
            if (this._mouseMoved) {
                this._setHoveredIndex(index);
            }
            return Clutter.EVENT_PROPAGATE;
        });

        item.connect('key-focus-in', () => {
            this._setHoveredIndex(index);
        });

        item.connect('key-focus-out', () => {
            if (this._hoveredIndex !== index) {
                item.set_style(`${baseStyle} background-color: transparent;`);
            }
        });


        item.connect('clicked', () => {
            this._launchApp(app);
        });


        item._delegate = item;
        item.app = app;
        item.is_window_backed = () => false;
        item.getDragActor = () => {
            return createSmoothAppIcon(app, ICON_SIZE);
        };
        item.getDragActorSource = () => item;

        item._draggable = DND.makeDraggable(item, {
            restoreOnSuccess: false,
            timeoutThreshold: 150,
        });

        item._draggable.connect('drag-begin', () => {
            this._startSyncLoop(200);
            this._box.ease({
                opacity: 40,
                duration: 180,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        });

        item._draggable.connect('drag-end', (_actor, _time, success) => {
            if (success) {
                this.close();
            } else {
                this._startSyncLoop(200);
                this._box.ease({
                    opacity: 255,
                    duration: 180,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            }
        });

        item._draggable.connect('drag-cancelled', () => {
            this._startSyncLoop(200);
            this._box.ease({
                opacity: 255,
                duration: 180,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        });


        item.connect('key-press-event', (_actor, event) => {
            const symbol = event.get_key_symbol();
            if (symbol === Clutter.KEY_Escape) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter) {
                this._launchApp(app);
                return Clutter.EVENT_STOP;
            }

            const total = this._gridButtons.length;
            let next = -1;
            if (symbol === Clutter.KEY_Right && (index + 1 < total)) {
                next = index + 1;
            } else if (symbol === Clutter.KEY_Left && (index - 1 >= 0)) {
                next = index - 1;
            } else if (symbol === Clutter.KEY_Down && (index + COLUMNS < total)) {
                next = index + COLUMNS;
            } else if (symbol === Clutter.KEY_Up) {
                if (index - COLUMNS >= 0) {
                    next = index - COLUMNS;
                } else {
                    this._entry.grab_key_focus();
                    return Clutter.EVENT_STOP;
                }
            }
            if (next >= 0) {
                this._resetPointerTracking();
                this._setHoveredIndex(next);
                this._gridButtons[next].grab_key_focus();
                return Clutter.EVENT_STOP;
            }

            return Clutter.EVENT_PROPAGATE;
        });

        return item;
    }

    _buildGridItems() {
        this._gridContainer.destroy_all_children();
        this._gridButtons = [];

        const apps = this._filterApps();
        const numRows = Math.ceil(apps.length / COLUMNS);

        let appIdx = 0;
        for (let r = 0; r < numRows; r++) {
            const isLastRow = (r === numRows - 1);
            const rowBox = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                x_expand: true,
                x_align: Clutter.ActorAlign.CENTER,
                style: isLastRow ? 'margin-bottom: 0px;' : 'margin-bottom: 8px;',
            });

            for (let c = 0; c < COLUMNS; c++) {
                if (appIdx < apps.length) {
                    const app = apps[appIdx];
                    const item = this._createAppItem(app, appIdx);
                    rowBox.add_child(item);
                    this._gridButtons.push(item);
                    appIdx++;
                } else {

                    const spacer = new St.Widget({
                        x_expand: false,
                        style: `width: ${COLUMN_WIDTH}px; min-width: ${COLUMN_WIDTH}px; max-width: ${COLUMN_WIDTH}px; margin: 0 1px;`,
                    });
                    spacer.set_width(COLUMN_WIDTH);
                    spacer.width = COLUMN_WIDTH;
                    rowBox.add_child(spacer);
                }
            }

            this._gridContainer.add_child(rowBox);


            if (r === 0 && !this._currentQuery && !this._selectedCategory && apps.length > 0) {
                const gridDivider = new St.Widget({
                    x_expand: true,
                    style: 'height: 1px; min-height: 1px; background-color: rgba(255, 255, 255, 0.10); margin: 2px 18px 10px 18px;',
                });
                this._gridContainer.add_child(gridDivider);
            }
        }

        if (this._gridButtons.length > 0) {
            this._resetPointerTracking();
            this._setHoveredIndex(0);
        }
    }

    _refreshGrid(animated = true) {
        if (!animated || !this._gridContainer.visible || this._gridContainer.opacity === 0) {
            this._buildGridItems();
            return;
        }


        this._gridContainer.remove_all_transitions();
        this._gridContainer.ease({
            opacity: 0,
            translation_y: -4,
            duration: 80,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                this._buildGridItems();
                this._gridContainer.translation_y = 6;
                this._gridContainer.ease({
                    opacity: 255,
                    translation_y: 0,
                    duration: 150,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            }
        });
    }

    _launchApp(app) {
        if (!app) return;
        recordLaunchpadApp(app);
        this.close();
        try {
            app.activate();
        } catch (e) {
            console.error(`[MacApplications] Failed to launch ${app.get_id()}:`, e);
        }
    }

    open(options = {}) {
        if (this._isOpen) return;
        if (Main.overview?.visible) return;
        this._isOpen = true;
        this._isClosing = false;
        this._cancelSyncLoop();
        this._box.remove_all_transitions();
        this.remove_all_transitions();
        if (_isGlassAlive(this._glass)) {
            try { this._glass.remove_all_transitions(); } catch (_) {}
        }

        _hookDockIconsForDrag();

        const mon = Main.layoutManager.primaryMonitor;
        const stageW = global.stage.width;
        const stageH = global.stage.height;
        this.set_position(0, 0);
        this.set_size(stageW, stageH);

        this._backdrop.set_position(0, 0);
        this._backdrop.set_size(stageW, stageH);
        this._backdrop.visible = true;

        const targetX = mon.x + Math.round((mon.width - DIALOG_WIDTH) / 2);
        const targetY = mon.y + Math.round(mon.height * 0.16);

        this._currentQuery = '';
        this._entry.text = '';
        this._selectedCategory = null;
        if (!this._gridCacheValid) {
            this._buildCategoryButtons();
            this._refreshGrid(false);
            this._gridCacheValid = true;
        }
        this._resetPointerTracking();
        if (this._gridButtons.length > 0) {
            this._setHoveredIndex(0);
        }

        this._box.set_position(targetX, targetY);
        this._box.set_size(DIALOG_WIDTH, DIALOG_HEIGHT);
        this._box.set_pivot_point(0.5, 0.5);
        this._box.translation_x = 0;
        this._box.translation_y = 0;
        this._box.scale_x = 1.12;
        this._box.scale_y = 1.12;
        this._box.opacity = 0;
        this._headerRow.opacity = 255;
        this._categoryRow.opacity = 255;
        this._scrollWrapper.opacity = 255;

        if (!this.get_parent()) {
            Main.layoutManager.uiGroup.add_child(this);
        }
        this.visible = true;

        const raiseChromeAbove = () => {
            const docks = Main.layoutManager.uiGroup.get_children().filter(c =>
                c.constructor?.name === 'DashToDock' || c.name === 'dashtodockContainer');
            for (const dock of docks) {
                try {
                    Main.layoutManager.uiGroup.set_child_above_sibling(dock, this);
                } catch (_) {}
            }
            if (Main.layoutManager.panelBox) {
                try {
                    Main.layoutManager.uiGroup.set_child_above_sibling(Main.layoutManager.panelBox, this);
                } catch (_) {}
            }
        };

        if (_isGlassAlive(this._glass)) {
            try {
                this._glass.remove_all_transitions();
                if (this._glass.get_parent() !== Main.layoutManager.uiGroup) {
                    Main.layoutManager.uiGroup.insert_child_below(this._glass, this);
                }
                Main.layoutManager.uiGroup.set_child_above_sibling(this._glass, null);
                Main.layoutManager.uiGroup.set_child_above_sibling(this, this._glass);
                this._glass.show();
                this._glass.opacity = 0;
                this._glass._backdropLocked = false;
                if (typeof this._glass.forceRefresh === 'function') {
                    this._glass.forceRefresh(1);
                }
                this._applyGlassUniforms();
                this._syncGlass();
            } catch (err) {
                try { this._glass?.destroy?.(); } catch (_) {}
                this._glass = null;
                this._initGlassPromise = this._initGlass();
                Main.layoutManager.uiGroup.set_child_above_sibling(this, null);
            }
        } else {
            try { this._glass?.destroy?.(); } catch (_) {}
            this._glass = null;
            this._initGlassPromise = this._initGlass();
            Main.layoutManager.uiGroup.set_child_above_sibling(this, null);
            if (this._initGlassPromise) {
                this._initGlassPromise.then(() => {
                    if (!this._isOpen || !_isGlassAlive(this._glass)) return;
                    if (this._glass.get_parent() !== Main.layoutManager.uiGroup) {
                        Main.layoutManager.uiGroup.insert_child_below(this._glass, this);
                    }
                    Main.layoutManager.uiGroup.set_child_above_sibling(this._glass, null);
                    Main.layoutManager.uiGroup.set_child_above_sibling(this, this._glass);
                    raiseChromeAbove();
                    this._glass.show();
                    this._applyGlassUniforms();
                    this._syncGlass();
                }).catch(() => {});
            }
        }

        raiseChromeAbove();

        const initialFocusWindow = global.display.focus_window;
        this._focusWindowId = global.display.connect('notify::focus-window', () => {
            const cur = global.display.focus_window;
            if (cur && cur !== initialFocusWindow)
                this.close();
        });
        this._workspaceId = global.workspace_manager.connect('active-workspace-changed', () => {
            this.close();
        });

        try {
            this._entry.grab_key_focus();
            if (this._entry?.clutter_text?.set_cursor_color) {
                this._entry.clutter_text.set_cursor_color(new Clutter.Color({ red: 255, green: 255, blue: 255, alpha: 255 }));
            }
        } catch (_) {}

        this._startSyncLoop(240);
        this._box.ease({
            opacity: 255,
            translation_x: 0,
            translation_y: 0,
            scale_x: 1.0,
            scale_y: 1.0,
            duration: 220,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                this._cancelSyncLoop();
                this._box.translation_x = 0;
                this._box.translation_y = 0;
                this._box.scale_x = 1.0;
                this._box.scale_y = 1.0;
                if (_isGlassAlive(this._glass)) {
                    this._glass.opacity = 255;
                    this._glass._backdropLocked = false;
                    try { this._glass.forceRefresh?.(1); } catch (_) {}
                }
                this._syncGlass();
            },
        });

        if (_isGlassAlive(this._glass)) {
            this._glass.ease({
                opacity: 255,
                duration: 220,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        }
    }

    close(immediate = false) {
        if (!this._isOpen && !this._isClosing) return;
        this._isOpen = false;
        const hadFilter = Boolean(this._currentQuery || this._selectedCategory !== null);
        this._currentQuery = '';
        this._entry.text = '';
        this._selectedCategory = null;
        if (hadFilter)
            this._gridCacheValid = false;

        _saveMorphFrom('applications', this);

        this._backdrop.visible = false;
        if (this._stageSignalId) {
            try { global.stage.disconnect(this._stageSignalId); } catch (_) {}
            this._stageSignalId = 0;
        }
        if (this._focusWindowId) {
            try { global.display.disconnect(this._focusWindowId); } catch (_) {}
            this._focusWindowId = 0;
        }
        if (this._workspaceId) {
            try { global.workspace_manager.disconnect(this._workspaceId); } catch (_) {}
            this._workspaceId = 0;
        }

        const hideGlass = () => {
            try {
                if (_isGlassAlive(this._glass)) {
                    this._glass.remove_all_transitions();
                    this._glass.scale_x = 1.0;
                    this._glass.scale_y = 1.0;
                    this._glass.translation_x = 0;
                    this._glass.translation_y = 0;
                    this._glass.opacity = 0;
                    this._glass.visible = false;
                    this._glass.hide();
                    this._glass._backdropLocked = false;
                }
            } catch (_) {}
        };

        if (immediate) {
            this._cancelSyncLoop();
            this._isClosing = false;
            hideGlass();
            this._box.remove_all_transitions();
            this._box.opacity = 0;
            this._box.translation_x = 0;
            this._box.translation_y = 0;
            this._box.scale_x = 1.0;
            this._box.scale_y = 1.0;
            this.visible = false;
            return;
        }

        this._isClosing = true;
        this._startSyncLoop(300);

        for (const child of this._box.get_children()) {
            if (child) {
                try {
                    child.remove_all_transitions();
                    child.ease({
                        opacity: 0,
                        duration: 260,
                        mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    });
                } catch (_) {}
            }
        }

        if (_isGlassAlive(this._glass)) {
            try {
                this._glass.remove_all_transitions();
                this._glass.ease({
                    opacity: 0,
                    duration: 300,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            } catch (_) {}
        }

        this._box.ease({
            opacity: 0,
            scale_x: 1.08,
            scale_y: 1.08,
            duration: 300,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                if (this._isOpen) return;
                this._cancelSyncLoop();
                this._isClosing = false;
                this.visible = false;
                this._box.translation_x = 0;
                this._box.translation_y = 0;
                this._box.scale_x = 1.0;
                this._box.scale_y = 1.0;
                for (const child of this._box.get_children()) {
                    if (child) {
                        try { child.opacity = 255; } catch (_) {}
                    }
                }
                hideGlass();
            },
        });
    }

    toggle() {
        if (this._isOpen) {
            this.close();
        } else {
            this.open();
        }
    }

    _onDestroy() {
        this._cancelSyncLoop();
        if (Main.overview) {
            try { Main.overview.disconnectObject(this); } catch (_) {}
        }
        if (Main.layoutManager) {
            try { Main.layoutManager.disconnectObject(this); } catch (_) {}
        }
        if (this._searchTimeoutId) {
            try { GLib.source_remove(this._searchTimeoutId); } catch (_) {}
            this._searchTimeoutId = 0;
        }
        if (this._stageSignalId) {
            try { global.stage.disconnect(this._stageSignalId); } catch (_) {}
            this._stageSignalId = 0;
        }
        if (this._systemModalSignalId) {
            try { Main.layoutManager.disconnect(this._systemModalSignalId); } catch (_) {}
            this._systemModalSignalId = 0;
        }
        if (this._screenshotSignalId && Main.screenshotUI) {
            try { Main.screenshotUI.disconnect(this._screenshotSignalId); } catch (_) {}
            this._screenshotSignalId = 0;
        }
        if (this._glass) {
            try { this._glass.destroy(); } catch (_) {}
            this._glass = null;
        }
    }

    destroy() {
        this._onDestroy();
        super.destroy();
    }
});

export function ensureApplicationsDialog() {
    if (globalThis._macApplicationsGlobalInstance) {
        let isDead = false;
        try {
            if (globalThis._macApplicationsGlobalInstance.is_finalized?.() ||
                !_isActorValid(globalThis._macApplicationsGlobalInstance)) {
                isDead = true;
            }
        } catch (_) {
            isDead = true;
        }
        if (isDead) {
            try { globalThis._macApplicationsGlobalInstance.destroy(); } catch (_) {}
            globalThis._macApplicationsGlobalInstance = null;
        }
    }
    if (!globalThis._macApplicationsGlobalInstance) {
        try {
            const strays = Main.layoutManager.uiGroup.get_children().filter(c => c.name === 'mac-applications-wrapper');
            strays.forEach(s => { try { s.destroy(); } catch (_) {} });
            const strayGlasses = Main.layoutManager.uiGroup.get_children().filter(c => c._owner === 'applications' || (c.name === 'liquid-glass-bg-actor' && c._owner === 'applications'));
            strayGlasses.forEach(g => { try { g.destroy(); } catch (_) {} });
        } catch (_) {}
        globalThis._macApplicationsGlobalInstance = new MacApplicationsDialog();
    }
    return globalThis._macApplicationsGlobalInstance;
}

export function toggleApplicationsDialog(options = {}) {
    if (typeof globalThis._macSpotlightToggle === 'function') {
        globalThis._macSpotlightToggle('apps');
        return;
    }
    if (typeof globalThis.toggleMacSpotlight === 'function') {
        globalThis.toggleMacSpotlight('apps');
        return;
    }
    import('./searchDialog.js')
        .then(mod => mod.toggleSearchDialog('apps'))
        .catch(e => console.error('[ApplicationsMenu] Failed to toggle spotlight apps:', e));
}

export function openApplicationsDialog(options = {}) {
    toggleApplicationsDialog(options);
}

export function closeApplicationsDialog(immediate = true) {
    if (typeof globalThis.closeMacSpotlight === 'function') {
        globalThis.closeMacSpotlight(immediate);
    }
    if (globalThis._macApplicationsGlobalInstance) {
        try { globalThis._macApplicationsGlobalInstance.close(immediate); } catch (_) {}
    }
}

export function destroyApplicationsDialog() {
    if (globalThis._macApplicationsGlobalInstance) {
        try { globalThis._macApplicationsGlobalInstance.destroy(); } catch (_) {}
        globalThis._macApplicationsGlobalInstance = null;
    }
}

globalThis.toggleMacApplications = toggleApplicationsDialog;
globalThis.closeMacApplications = closeApplicationsDialog;
globalThis.destroyMacApplications = destroyApplicationsDialog;
