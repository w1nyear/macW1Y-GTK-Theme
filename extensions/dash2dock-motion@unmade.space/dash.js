


// contributors. Distributed under the GNU General Public License,


import {
    Clutter,
    Gio,
    GLib,
    GObject,
    Meta,
    Shell,
    St,
} from './dependencies/gi.js';

import {
    AppFavorites,
    Dash,
    DND,
    Main,
} from './dependencies/shell/ui.js';

import {
    Config,
    Util,
} from './dependencies/shell/misc.js';

import {
    AppIcons,
    Docking,
    Theming,
    Utils,
} from './imports.js';




// A GTK 3 drag source (the desktop icons) answers one reader at a time: a second
// request made meanwhile, ours or the target application's, comes back empty.
// So every dock reader shares one request, made only while the pointer is over the dock.
function readDndText(mime) {
    const shared = globalThis._macDndRead ??= { pending: null };
    if (shared.pending)
        return shared.pending;
    const request = new Promise(resolve => {
        const out = Gio.MemoryOutputStream.new_resizable();
        const cancel = new Gio.Cancellable();
        let timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
            timer = 0;
            cancel.cancel();
            done('');
            return GLib.SOURCE_REMOVE;
        });
        const done = text => {
            if (timer)
                GLib.source_remove(timer);
            timer = 0;
            if (shared.pending === request)
                shared.pending = null;
            resolve(text);
        };
        try {
            const sel = global.display.get_selection();
            sel.transfer_async(Meta.SelectionType.SELECTION_DND, mime, -1, out, cancel, (_s, res) => {
                let text = '';
                try {
                    sel.transfer_finish(res);
                    out.close(null);
                    text = new TextDecoder().decode(out.steal_as_bytes().get_data());
                } catch (_) {}
                done(text);
            });
        } catch (_) {
            GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                done('');
                return GLib.SOURCE_REMOVE;
            });
        }
    });
    shared.pending = request;
    return request;
}

const DASH_ANIMATION_TIME = Dash.DASH_ANIMATION_TIME ?? 200;
const DASH_VISIBILITY_TIMEOUT = 3;

const Labels = Object.freeze({
    SHOW_MOUNTS: Symbol('show-mounts'),
    FIRST_LAST_CHILD_WORKAROUND: Symbol('first-last-child-workaround'),
});







const DockDashItemContainer = GObject.registerClass(
class DockDashItemContainer extends Dash.DashItemContainer {
    _init(position) {
        super._init();

        this.label?.add_style_class_name(Theming.PositionStyleClass[position]);
        if (Docking.DockManager.settings.customThemeShrink)
            this.label?.add_style_class_name('shrink');
    }

    vfunc_get_paint_volume(volume) {
        return Utils.expandPaintVolume(this, volume, super.vfunc_get_paint_volume(volume));
    }

    showLabel() {
        return AppIcons.itemShowLabel.call(this);
    }

    hideLabel(...args) {
        return AppIcons.itemHideLabel.call(this, ...args);
    }



    updateLabelPosition() {
        if (this.label?.visible && this._labelText && this.label.get_stage()) {
            AppIcons.positionItemLabel(this);
            this.label.get_effect?.('tahoe-label-blur')?.queue_repaint?.();
        }
    }





    show(animate) {
        if (this.child == null)
            return;

        this.ease({
            scale_x: 1,
            scale_y: 1,
            opacity: 255,
            duration: animate ? DASH_ANIMATION_TIME : 0,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {



                this.set_hover(true);
            },
        });
    }
});

const DockDashIconsVerticalLayout = GObject.registerClass(
    class DockDashIconsVerticalLayout extends Clutter.BoxLayout {
        _init() {
            super._init({
                orientation: Clutter.Orientation.VERTICAL,
            });
        }

        vfunc_get_preferred_height(container, forWidth) {
            const [natHeight] = super.vfunc_get_preferred_height(container, forWidth);
            return [natHeight, 0];
        }
    });

export const DockOverflowBoxLayout = GObject.registerClass(
class DockOverflowBoxLayout extends St.BoxLayout {
    vfunc_get_paint_volume(volume) {
        return Utils.expandPaintVolume(this, volume, super.vfunc_get_paint_volume(volume));
    }
});

export const DockOverflowScrollView = GObject.registerClass(
class DockOverflowScrollView extends St.ScrollView {
    vfunc_get_paint_volume(volume) {
        return Utils.expandPaintVolume(this, volume, super.vfunc_get_paint_volume(volume));
    }
});


const baseIconSizes = [16, 22, 24, 32, 48, 64, 96, 128];

/**
 * This class is a fork of the upstream dash class (ui.dash.js)
 *
 * Summary of changes:
 * - disconnect global signals adding a destroy method;
 * - play animations even when not in overview mode
 * - set a maximum icon size
 * - show running and/or favorite applications
 * - hide showApps label when the custom menu is shown.
 * - add scrollview
 *   ensure actor is visible on keyfocus inseid the scrollview
 * - add 128px icon size, might be useful for hidpi display
 * - sync minimization application target position.
 * - keep running apps ordered.
 */
export const DockDash = GObject.registerClass({
    Properties: {
        'requires-visibility': GObject.ParamSpec.boolean(
            'requires-visibility', 'requires-visibility', 'requires-visibility',
            GObject.ParamFlags.READWRITE,
            false),
        'max-width': GObject.ParamSpec.int(
            'max-width', 'max-width', 'max-width',
            GObject.ParamFlags.READWRITE,
            -1, GLib.MAXINT32, -1),
        'max-height': GObject.ParamSpec.int(
            'max-height', 'max-height', 'max-height',
            GObject.ParamFlags.READWRITE,
            -1, GLib.MAXINT32, -1),
    },
    Signals: {
        'menu-opened': {},
        'menu-closed': {},
        'icon-size-changed': {},
        'items-allocated': {},
    },
}, class DockDash extends St.Widget {
    _init(monitorIndex) {

        super._init({
            name: 'dash',
            offscreen_redirect: Clutter.OffscreenRedirect.ALWAYS,
            layout_manager: new Clutter.BinLayout(),
        });

        this._maxWidth = -1;
        this._maxHeight = -1;
        this._dockScale = 1.0;
        this.iconSize = Docking.DockManager.settings.dashMaxIconSize;
        this._availableIconSizes = baseIconSizes;
        this._shownInitially = false;
        this._initializeIconSize(this.iconSize);
        this._signalsHandler = new Utils.GlobalSignalsHandler(this);

        this._separator = null;

        this._monitorIndex = monitorIndex;
        this._position = Utils.getPosition();
        this._isHorizontal = (this._position === St.Side.TOP) ||
                               (this._position === St.Side.BOTTOM);

        this._dragPlaceholder = null;
        this._dragPlaceholderPos = -1;
        this._animatingPlaceholdersCount = 0;
        this._showLabelTimeoutId = 0;
        this._resetHoverTimeoutId = 0;
        this._labelShowing = false;

        this._dashContainer = new DockOverflowBoxLayout({
            name: 'dashtodockDashContainer',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            orientation: !this._isHorizontal ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL,
            y_expand: this._isHorizontal,
            x_expand: !this._isHorizontal,
        });

        this._scrollView = new DockOverflowScrollView({
            name: 'dashtodockDashScrollview',
            hscrollbar_policy: this._isHorizontal ? St.PolicyType.EXTERNAL : St.PolicyType.NEVER,
            vscrollbar_policy: this._isHorizontal ?  St.PolicyType.NEVER : St.PolicyType.EXTERNAL,
            x_expand: this._isHorizontal,
            y_expand: !this._isHorizontal,
            enable_mouse_scrolling: false,
        });

        this._scrollView.connect('scroll-event', this._onScrollEvent.bind(this));

        this._boxContainer = new DockOverflowBoxLayout({
            name: 'dashtodockBoxContainer',
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.FILL,
            orientation: !this._isHorizontal ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL,
        });
        this._boxContainer.add_style_class_name(Theming.PositionStyleClass[this._position]);

        const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
        this._box = new DockOverflowBoxLayout({
            orientation: !this._isHorizontal ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL,
            clip_to_allocation: false,
            ...!this._isHorizontal ? {layout_manager: new DockDashIconsVerticalLayout()} : {},
            x_align: rtl ? Clutter.ActorAlign.END : Clutter.ActorAlign.START,
            y_align: this._isHorizontal ? Clutter.ActorAlign.CENTER : Clutter.ActorAlign.START,
            y_expand: !this._isHorizontal,
            x_expand: this._isHorizontal,
        });
        if (this._position === St.Side.BOTTOM)
            this._box.translation_y = -1;
        this._box._delegate = this;
        this._boxContainer.add_child(this._box);
        Utils.addActor(this._scrollView, this._boxContainer);
        this._dashContainer.add_child(this._scrollView);

        this._showAppsIcon = new AppIcons.DockShowAppsIcon(this._position);
        this._showAppsIcon.show(false);
        this._showAppsIcon.icon.setIconSize(this.iconSize);
        this._showAppsIcon.x_expand = false;
        this._showAppsIcon.y_expand = false;
        this.showAppsButton.connect('notify::hover', a => {
            if (this._showAppsIcon.get_parent() === this._boxContainer)
                this._ensureItemVisibility(a);
        });
        if (!this._isHorizontal)
            this._showAppsIcon.y_align = Clutter.ActorAlign.START;
        this._hookUpLabel(this._showAppsIcon);
        this._showAppsIcon.connect('menu-state-changed', (_icon, opened) => {
            this._itemMenuStateChanged(this._showAppsIcon, opened);
        });
        this.updateShowAppsButton();

        this._background = new St.Widget({
            style_class: 'dash-background',
            visible: true,
            y_expand: this._isHorizontal,
            x_expand: !this._isHorizontal,
        });

        const sizerBox = new Clutter.Actor({
            visible: true,
        });
        sizerBox.add_constraint(new Clutter.BindConstraint({
            source: this._isHorizontal ? this._showAppsIcon.icon : this._dashContainer,
            coordinate: Clutter.BindCoordinate.HEIGHT,
        }));
        sizerBox.add_constraint(new Clutter.BindConstraint({
            source: this._isHorizontal ? this._dashContainer : this._showAppsIcon.icon,
            coordinate: Clutter.BindCoordinate.WIDTH,
        }));
        this._background.add_child(sizerBox);

        this.add_child(this._background);
        this.add_child(this._dashContainer);

        this._workId = Main.initializeDeferredWork(this._box, this._redisplay.bind(this));

        this._shellSettings = new Gio.Settings({
            schema_id: 'org.gnome.shell',
        });

        this._appSystem = Shell.AppSystem.get_default();
        this._startingApps = new Set();

        this.iconAnimator = new Docking.IconAnimator(this);

        this._signalsHandler.add([
            Main.layoutManager,
            'monitors-changed',
            () => {
                this._maxWidth = -1;
                this._maxHeight = -1;
                this._queueRedisplay();
            },
        ], [
            this._appSystem,
            'installed-changed',
            () => {
                AppFavorites.getAppFavorites().reload();
                this._queueRedisplay();
            },
        ], [
            AppFavorites.getAppFavorites(),
            'changed',
            this._queueRedisplay.bind(this),
        ], [
            this._appSystem,
            'app-state-changed',
            (sys, app) => {
                if (app && app.get_state() === Shell.AppState.STARTING) {
                    this._startingApps.add(app);
                } else if (app) {
                    this._startingApps.delete(app);
                }
                if (app?.get_state() === Shell.AppState.STOPPED)
                    this._rememberRecentApp(app);
                this._queueRedisplay();
            },
        ], [
            global.window_manager,
            'minimize',
            () => this._minimizedChanged(),
        ], [
            global.window_manager,
            'unminimize',
            () => this._minimizedChanged(),
        ], [
            Main.overview,
            'item-drag-begin',
            this._onItemDragBegin.bind(this),
        ], [
            Main.overview,
            'item-drag-end',
            this._onItemDragEnd.bind(this),
        ], [
            Main.overview,
            'item-drag-cancelled',
            this._onItemDragCancelled.bind(this),
        ], [
            Main.overview,
            'window-drag-begin',
            this._onWindowDragBegin.bind(this),
        ], [
            Main.overview,
            'window-drag-cancelled',
            this._onWindowDragEnd.bind(this),
        ], [
            Main.overview,
            'window-drag-end',
            this._onWindowDragEnd.bind(this),
        ]);

        this.connect('destroy', this._onDestroy.bind(this));
    }





    _updateDockScale(box) {
        const m = Main.layoutManager.monitors[this._monitorIndex] ??
            Main.layoutManager.findMonitorForActor(this) ??
            Main.layoutManager.primaryMonitor;
        let scale = 1.0;
        let targetTx = 0;
        let targetTy = 0;
        if (m) {
            if (this._isHorizontal) {
                const natW = box.get_width();
                if (natW > m.width && natW > 0) {
                    scale = Math.max(0.2, m.width / natW);
                    targetTx = Math.round((m.width * 0.5) - (box.x1 + natW * 0.5));
                }
            } else {
                const natH = box.get_height();
                const panelH = (Main.panel?.height && Main.panel.y === m.y) ? Main.panel.height : 0;
                const maxH = Math.max(100, m.height - panelH);
                if (natH > maxH && natH > 0) {
                    scale = Math.max(0.2, maxH / natH);
                    targetTy = Math.round((panelH + maxH * 0.5) - (box.y1 + natH * 0.5));
                }
            }
        }
        const px = this._position === St.Side.LEFT ? 0.0 :
            (this._position === St.Side.RIGHT ? 1.0 : 0.5);
        const py = this._position === St.Side.TOP ? 0.0 :
            (this._position === St.Side.BOTTOM ? 1.0 : 0.5);
        if (!this._dockPivotSet || this._dockPivotPos !== this._position) {
            this.set_pivot_point(px, py);
            this._dockPivotSet = true;
            this._dockPivotPos = this._position;
        }
        if (Math.abs((this._dockScale ?? 1.0) - scale) > 0.0005) {
            this._dockScale = scale;
            this.set_scale(scale, scale);
        }
        if (this._isHorizontal && Math.abs((this.translation_x ?? 0) - targetTx) > 0.5)
            this.translation_x = targetTx;
        if (!this._isHorizontal && Math.abs((this.translation_y ?? 0) - targetTy) > 0.5)
            this.translation_y = targetTy;
    }

    vfunc_allocate(box) {
        super.vfunc_allocate(box);
        this._updateDockScale(box);
        this.emit('items-allocated');
    }

    vfunc_get_paint_volume(volume) {
        return Utils.expandPaintVolume(this, volume, super.vfunc_get_paint_volume(volume));
    }

    vfunc_get_preferred_height(forWidth) {
        return super.vfunc_get_preferred_height.call(this, forWidth);
    }

    vfunc_get_preferred_width(forHeight) {
        return super.vfunc_get_preferred_width.call(this, forHeight);
    }

    get _container() {
        return this._dashContainer;
    }

    _onDestroy() {
        this.iconAnimator.destroy();

        if (this._requiresVisibilityTimeout) {
            GLib.source_remove(this._requiresVisibilityTimeout);
            delete this._requiresVisibilityTimeout;
        }

        if (this._ensureActorVisibilityTimeoutId) {
            GLib.source_remove(this._ensureActorVisibilityTimeoutId);
            delete this._ensureActorVisibilityTimeoutId;
        }
        if (this._macBgAppsTimerId) {
            GLib.source_remove(this._macBgAppsTimerId);
            delete this._macBgAppsTimerId;
        }
        if (this._macTrackedBgApps) {
            this._macTrackedBgApps.clear();
        }
    }


    _onItemDragBegin(...args) {
        return Dash.Dash.prototype._onItemDragBegin.call(this, ...args);
    }

    _onItemDragCancelled(...args) {
        return Dash.Dash.prototype._onItemDragCancelled.call(this, ...args);
    }

    _onItemDragEnd(...args) {
        return Dash.Dash.prototype._onItemDragEnd.call(this, ...args);
    }

    _endItemDrag(...args) {
        return Dash.Dash.prototype._endItemDrag.call(this, ...args);
    }

    _onItemDragMotion(dragEvent) {
        const app = Dash.getAppFromSource(dragEvent.source);
        if (app == null)
            return DND.DragMotionResult.CONTINUE;
        const showAppsHovered = this._showAppsIcon?.contains?.(dragEvent.targetActor) ?? false;
        const insideDock = (this.contains?.(dragEvent.targetActor) || this._box?.contains?.(dragEvent.targetActor)) ?? false;
        if (!insideDock || showAppsHovered)
            this._clearDragPlaceholder();
        if (showAppsHovered)
            this._showAppsIcon?.setDragApp?.(app);
        else
            this._showAppsIcon?.setDragApp?.(null);
        return DND.DragMotionResult.CONTINUE;
    }

    _appIdListToHash(...args) {
        return Dash.Dash.prototype._appIdListToHash.call(this, ...args);
    }

    _queueRedisplay(...args) {
        return Dash.Dash.prototype._queueRedisplay.call(this, ...args);
    }

    _hookUpLabel(...args) {
        return Dash.Dash.prototype._hookUpLabel.call(this, ...args);
    }

    _syncLabel(...args) {
        return Dash.Dash.prototype._syncLabel.call(this, ...args);
    }

    _clearDragPlaceholder(...args) {
        return Dash.Dash.prototype._clearDragPlaceholder.call(this, ...args);
    }

    _clearEmptyDropTarget(...args) {
        return Dash.Dash.prototype._clearEmptyDropTarget.call(this, ...args);
    }

    _extractDropFilePaths(source, _actor) {
        if (!source || source.app)
            return [];
        const paths = [];
        const pushUriOrPath = val => {
            if (!val || typeof val !== 'string') return;
            for (const line of val.split(/\r?\n/)) {
                const s = line.trim();
                if (!s || s.startsWith('#')) continue;
                let p = s;
                if (s.startsWith('file://')) {
                    try {
                        [p] = GLib.filename_from_uri(s);
                    } catch (_) {
                        p = decodeURIComponent(s.slice(7));
                    }
                }
                if (p && p.startsWith('/') && GLib.file_test(p, GLib.FileTest.EXISTS)) {
                    if (!paths.includes(p)) paths.push(p);
                }
            }
        };
        try { pushUriOrPath(source.path); } catch (_) {}
        try { pushUriOrPath(source.uri); } catch (_) {}
        try { pushUriOrPath(source.file?.get_path?.()); } catch (_) {}
        try { pushUriOrPath(source.item?.path); } catch (_) {}
        try {
            if (typeof source.get_uris === 'function') {
                for (const u of (source.get_uris() || []))
                    pushUriOrPath(u);
            }
        } catch (_) {}
        try {
            if (Array.isArray(source._uris)) {
                for (const u of source._uris)
                    pushUriOrPath(u);
            }
        } catch (_) {}
        try { pushUriOrPath(source.text); } catch (_) {}
        return paths;
    }

    _isExternalUriDrag(source) {
        if (!source || source.app)
            return false;
        if (this._extractDropFilePaths(source, null).length > 0)
            return true;
        if (source._isDndDragActor || source === Main.xdndHandler || source?.constructor?.name === 'XdndHandler') {
            try {
                const sel = global.display?.get_selection?.();
                const mimes = sel?.get_mimetypes?.(Meta.SelectionType.SELECTION_DND) || [];
                return mimes.includes('text/uri-list') || mimes.includes('x-special/gnome-copied-files');
            } catch (_) {}
        }
        return false;
    }

    _handleDroppedPaths(paths, sx, sy) {
        let handled = false;
        const insertIdx = typeof globalThis._macDockStacksGetHoverIndex === 'function'
            ? globalThis._macDockStacksGetHoverIndex() : -1;
        for (const p of paths) {
            if (typeof globalThis._macDockStacksDropFile === 'function' &&
                globalThis._macDockStacksDropFile(sx, sy, p)) {
                handled = true;
            } else if (typeof globalThis._macDockStacksPinPath === 'function' &&
                globalThis._macDockStacksPinPath(p, insertIdx)) {
                handled = true;
            }
        }
        try { globalThis._macDockStacksHover?.(0, 0, false); } catch (_) {}
        return handled;
    }

    handleDragOver(source, actor, x, y, time) {
        if (this._isExternalUriDrag(source)) {
            try { this._clearDragPlaceholder?.(); } catch (_) {}
            try {
                const [px, py] = global.get_pointer();
                globalThis._macDockStacksHover?.(px, py, true);
            } catch (_) {}
            return DND.DragMotionResult.COPY_DROP;
        }
        let ret;
        const dragApp = Dash.getAppFromSource(source);
        if (this._isHorizontal && dragApp && !dragApp.is_window_backed() && global.settings.is_writable('favorite-apps')) {
            const favorites = AppFavorites.getAppFavorites().getFavorites();
            const numFavorites = favorites.length;
            const favPos = favorites.indexOf(dragApp);

            const children = this._box.get_children();
            let numChildren = children.length;
            let boxWidth = this._box.width;
            if (this._dragPlaceholder) {
                boxWidth -= this._dragPlaceholder.width;
                numChildren--;
            }
            if (this._separator) {
                boxWidth -= this._separator.width;
                numChildren--;
            }

            let localX = x;
            try {
                const [dx] = this.get_transformed_position();
                const [bx] = this._box.get_transformed_position();
                localX = x + dx - bx;
            } catch (_) {}
            localX = Math.max(0, Math.min(Math.max(1, boxWidth), localX));

            let pos = numChildren > 0
                ? Math.floor(localX * numChildren / Math.max(1, boxWidth))
                : 0;
            if (this.text_direction === Clutter.TextDirection.RTL && numChildren > 0)
                pos = numChildren - pos;
            if (pos > numFavorites)
                pos = numFavorites;
            pos = Math.max(0, pos);

            if (favPos !== -1 && (pos === favPos || pos === favPos + 1)) {
                this._clearDragPlaceholder();
                return DND.DragMotionResult.CONTINUE;
            }

            if (pos !== this._dragPlaceholderPos) {
                this._dragPlaceholderPos = pos;
                if (this._dragPlaceholder) {
                    const maxIdx = Math.max(0, this._box.get_n_children() - 1);
                    this._box.set_child_at_index(this._dragPlaceholder, Math.min(pos, maxIdx));
                } else {
                    const phInner = new St.Widget({
                        style_class: 'placeholder',
                        width: 0,
                        height: this.iconSize,
                    });
                    const ph = new St.Bin({
                        style_class: 'dash-item-container',
                        child: phInner,
                        x_align: Clutter.ActorAlign.CENTER,
                        y_align: Clutter.ActorAlign.CENTER,
                    });
                    ph.show = () => {};
                    ph.animateOutAndDestroy = () => {
                        phInner.remove_all_transitions();
                        phInner.ease({
                            width: 0,
                            duration: 160,
                            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                            onComplete: () => { try { ph.destroy(); } catch (_) {} },
                        });
                    };
                    this._dragPlaceholder = ph;
                    this._box.insert_child_at_index(ph, Math.min(pos, this._box.get_n_children()));
                    phInner.ease({
                        width: this.iconSize,
                        duration: 180,
                        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    });
                }
            }
            return this._dragPlaceholder ? DND.DragMotionResult.MOVE_DROP : DND.DragMotionResult.NO_DROP;
        }
        if (this._isHorizontal) {
            ret = Dash.Dash.prototype.handleDragOver.call(this, source, actor, x, y, time);

            if (ret === DND.DragMotionResult.CONTINUE)
                return ret;
        } else {
            const propertyInjections = new Utils.PropertyInjectionsHandler();
            propertyInjections.add(this._box, 'width', {
                get: () => this._box.get_children().reduce((a, c) => a + c.height, 0),
            });

            if (this._dragPlaceholder) {
                propertyInjections.add(this._dragPlaceholder, 'width', {
                    get: () => this._dragPlaceholder.height,
                });
            }

            ret = Dash.Dash.prototype.handleDragOver.call(this, source, actor, y, x, time);
            propertyInjections.destroy();

            if (ret === DND.DragMotionResult.CONTINUE)
                return ret;

            if (this._dragPlaceholder) {
                this._dragPlaceholder.child.set_width(this.iconSize / 2);
                this._dragPlaceholder.child.set_height(this.iconSize);

                let pos = this._dragPlaceholderPos;
                if (this._isHorizontal &&
                    Clutter.get_default_text_direction() === Clutter.TextDirection.RTL)
                    pos = this._box.get_children() - 1 - pos;

                if (pos !== this._dragPlaceholderPos) {
                    this._dragPlaceholderPos = pos;
                    this._box.set_child_at_index(this._dragPlaceholder,
                        this._dragPlaceholderPos);
                }
            }
        }

        if (this._dragPlaceholder) {


            const children = this._box.get_children();
            if (this._dragPlaceholderPos > 0) {
                ensureActorVisibleInScrollView(this._scrollView,
                    children[this._dragPlaceholderPos - 1]);
            }

            if (this._dragPlaceholderPos >= -1 &&
                this._dragPlaceholderPos < children.length - 1) {
                ensureActorVisibleInScrollView(this._scrollView,
                    children[this._dragPlaceholderPos + 1]);
            }
        }

        return ret;
    }

    _forceCleanupDragPlaceholder() {
        try { globalThis._macDockStacksHover?.(0, 0, false); } catch (_) {}
        try { this._clearDragPlaceholder?.(); } catch (_) {}
        try { this._clearEmptyDropTarget?.(); } catch (_) {}
        if (this._dragPlaceholder) {
            try { this._dragPlaceholder.destroy(); } catch (_) {}
            this._dragPlaceholder = null;
        }
        this._dragPlaceholderPos = -1;
        this._animatingPlaceholdersCount = 0;
        try {
            for (const c of (this._box?.get_children?.() || [])) {
                if (c?.constructor?.name === 'DragPlaceholderItem')
                    c.destroy();
            }
        } catch (_) {}
        try { this._box?.queue_relayout?.(); } catch (_) {}
        try { this._boxContainer?.queue_relayout?.(); } catch (_) {}
    }

    acceptDrop(source, actor, x, y, time) {
        let sx = x, sy = y;
        try {
            const [dx, dy] = this.get_transformed_position();
            sx = dx + x;
            sy = dy + y;
        } catch (_) {}

        const dropPaths = this._extractDropFilePaths(source, actor);
        if (dropPaths.length > 0) {
            this._forceCleanupDragPlaceholder();
            return this._handleDroppedPaths(dropPaths, sx, sy);
        }

        if (source?._isDndDragActor || source === Main.xdndHandler || source?.constructor?.name === 'XdndHandler') {
            try {
                const sel = global.display?.get_selection?.();
                const mimes = sel?.get_mimetypes?.(Meta.SelectionType.SELECTION_DND) || [];
                const mime = mimes.includes('text/uri-list')
                    ? 'text/uri-list'
                    : (mimes.includes('x-special/gnome-copied-files') ? 'x-special/gnome-copied-files' : null);
                if (sel && mime) {
                    this._forceCleanupDragPlaceholder();
                    readDndText(mime).then(text => {
                        const uris = this._extractDropFilePaths({ text }, null);
                        if (uris.length > 0)
                            this._handleDroppedPaths(uris, sx, sy);
                    }).catch(e => console.warn(`[dash2dock] DND transfer failed: ${e}`));
                    return true;
                }
            } catch (_) {}
        }

        const dropApp = Dash.getAppFromSource(source);
        if (dropApp && !dropApp.is_window_backed() && global.settings.is_writable('favorite-apps')) {
            const id = dropApp.get_id();
            const favorites = AppFavorites.getAppFavorites().getFavoriteMap();
            const srcIsFavorite = id in favorites;
            let favPos = 0;
            const children = this._box.get_children();
            const limit = this._dragPlaceholderPos >= 0 ? Math.min(this._dragPlaceholderPos, children.length) : children.length;
            for (let i = 0; i < limit; i++) {
                if (this._dragPlaceholder && children[i] === this._dragPlaceholder)
                    continue;
                const childId = children[i]?.child?._delegate?.app?.get_id?.();
                if (!childId || childId === id)
                    continue;
                if (childId in favorites)
                    favPos++;
            }

            if (!this._dragPlaceholder)
                return true;

            let ax = sx, ay = sy;
            try {
                if (actor && !actor.is_finalized?.()) {
                    [ax, ay] = actor.get_transformed_position();
                }
            } catch (_) {}
            let px = sx, py = sy;
            try {
                [px, py] = this._dragPlaceholder.get_transformed_position();
            } catch (_) {}

            try { this._dragPlaceholder.destroy(); } catch (_) {}
            this._dragPlaceholder = null;
            this._dragPlaceholderPos = -1;
            this._animatingPlaceholdersCount = 0;

            try {
                const magnetIcon = dropApp.create_icon_texture(this.iconSize);
                if (magnetIcon) {
                    magnetIcon.set_position(Math.round(ax), Math.round(ay));
                    Main.uiGroup.add_child(magnetIcon);
                    magnetIcon.ease({
                        x: Math.round(px),
                        y: Math.round(py),
                        duration: 180,
                        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                        onComplete: () => {
                            try { magnetIcon.destroy(); } catch (_) {}
                        },
                    });
                }
            } catch (_) {}

            this._suppressAnimateForAppId = id;
            const appFavorites = AppFavorites.getAppFavorites();
            if (srcIsFavorite)
                appFavorites.moveFavoriteToPos(id, favPos);
            else
                appFavorites.addFavoriteAtPos(id, favPos);
            return true;
        }

        const res = Dash.Dash.prototype.acceptDrop.call(this, source, actor, x, y, time);
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
            this._forceCleanupDragPlaceholder();
            return GLib.SOURCE_REMOVE;
        });
        return res;
    }

    _onWindowDragBegin(...args) {
        return Dash.Dash.prototype._onWindowDragBegin.call(this, ...args);
    }

    _onWindowDragEnd(...args) {
        return Dash.Dash.prototype._onWindowDragEnd.call(this, ...args);
    }

    _onScrollEvent(actor, event) {

        if (!Docking.DockManager.settings.iconSizeFixed)
            return Clutter.EVENT_PROPAGATE;


        this._ensureItemVisibility(null);


        if (event.get_scroll_direction() !== Clutter.ScrollDirection.SMOOTH)
            return Clutter.EVENT_STOP;


        let adjustment, delta = 0;

        if (this._isHorizontal) {
            adjustment = this._scrollView.get_hadjustment
                ? this._scrollView.get_hadjustment()
                : this._scrollView.get_hscroll_bar().get_adjustment();
        } else {
            adjustment = this._scrollView.get_vadjustment
                ? this._scrollView.get_vadjustment()
                : this._scrollView.get_vscroll_bar().get_adjustment();
        }

        const increment = adjustment.step_increment;
        const [dx, dy] = event.get_scroll_delta();

        if (this._isHorizontal)
            delta = (Math.abs(dx) > Math.abs(dy) ? dx : dy) * increment;
        else
            delta = dy * increment;

        const value = adjustment.get_value();


        if (Number.isNaN(value))
            adjustment.set_value(delta);
        else
            adjustment.set_value(value + delta);

        return Clutter.EVENT_STOP;
    }

    _ensureItemVisibility(actor) {
        if (actor?.hover) {
            const destroyId =
                actor.connect('destroy', () => this._ensureItemVisibility(null));
            this._ensureActorVisibilityTimeoutId = GLib.timeout_add(
                GLib.PRIORITY_DEFAULT, 100, () => {
                    actor.disconnect(destroyId);
                    ensureActorVisibleInScrollView(this._scrollView, actor);
                    this._ensureActorVisibilityTimeoutId = 0;
                    return GLib.SOURCE_REMOVE;
                });
        } else if (this._ensureActorVisibilityTimeoutId) {
            GLib.source_remove(this._ensureActorVisibilityTimeoutId);
            this._ensureActorVisibilityTimeoutId = 0;
        }
    }

    _createAppItem(app) {
        const appIcon = new AppIcons.makeAppIcon(app, this._monitorIndex, this.iconAnimator);

        if (appIcon._draggable) {
            appIcon._draggable.connect('drag-begin', () => {
                appIcon.opacity = 50;
            });
            appIcon._draggable.connect('drag-end', () => {
                appIcon.opacity = 255;
            });
        }

        appIcon.connectObject('menu-state-changed', (_, opened) => {
            this._itemMenuStateChanged(item, opened);
        }, this);

        const item = new DockDashItemContainer(this._position);
        item.setChild(appIcon);

        const unclip = a => {
            if (!a) return;
            try { if (a.clip_to_view !== undefined) a.clip_to_view = false; } catch (_) {}
            try { a.clip_to_allocation = false; } catch (_) {}
            if (a.get_children) {
                for (const c of a.get_children()) unclip(c);
            }
        };
        unclip(item);

        appIcon.connectObject('notify::hover', a => this._ensureItemVisibility(a), this);
        appIcon.connectObject('clicked', actor => {
            ensureActorVisibleInScrollView(this._scrollView, actor);
        }, this);

        appIcon.connectObject('key-focus-in', actor => {
            const [xShift, yShift] = ensureActorVisibleInScrollView(this._scrollView, actor);



            if (appIcon._menu) {
                appIcon._menu._boxPointer.xOffset = -xShift;
                appIcon._menu._boxPointer.yOffset = -yShift;
            }
        }, this);

        appIcon.connectObject('notify::focused', () => {
            const {settings} = Docking.DockManager;
            if (appIcon.focused && settings.scrollToFocusedApplication)
                ensureActorVisibleInScrollView(this._scrollView, item);
        }, this);

        appIcon.connectObject('notify::urgent', () => {
            if (appIcon.urgent) {
                ensureActorVisibleInScrollView(this._scrollView, item);
                if (Docking.DockManager.settings.showDockUrgentNotify)
                    this._requireVisibility();
            }
        }, this);



        appIcon.label_actor = null;
        item.setLabelText(app.get_name());

        appIcon.icon.setIconSize(this.iconSize);
        this._hookUpLabel(item, appIcon);

        item.connectObject('notify::position', () => appIcon.updateIconGeometry(), appIcon);
        item.connectObject('notify::size', () => appIcon.updateIconGeometry(), appIcon);

        return item;
    }

    _requireVisibility() {
        this.requiresVisibility = true;

        if (this._requiresVisibilityTimeout)
            GLib.source_remove(this._requiresVisibilityTimeout);

        this._requiresVisibilityTimeout = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT,
            DASH_VISIBILITY_TIMEOUT, () => {
                this._requiresVisibilityTimeout = 0;
                this.requiresVisibility = false;
            });
    }




    getAppIcons() {




        const iconChildren = [
            ...this._box.get_children(),
            ...(this._macTrashStrip?.get_children?.() ?? []),
        ].filter(actor => {
            return actor.child &&
                   !!actor.child.icon &&
                   !actor.animatingOut;
        });

        const appIcons = iconChildren.map(actor => {
            return actor.child;
        });

        return appIcons;
    }

    _itemMenuStateChanged(item, opened) {
        Dash.Dash.prototype._itemMenuStateChanged.call(this, item, opened);

        if (opened) {
            this.emit('menu-opened');
        } else {



            this.emit('menu-closed');
        }
    }

    _adjustIconSize() {




        const iconChildren = this._box.get_children().filter(actor => {
            return actor.child &&
                   actor.child._delegate &&
                   actor.child._delegate.icon &&
                   !actor.animatingOut;
        });

        iconChildren.push(this._showAppsIcon);

        if (this._maxWidth === -1 && this._maxHeight === -1) {



            const m = Main.layoutManager.findMonitorForActor(this._container) ??
                Main.layoutManager.primaryMonitor;
            if (!m)
                return;
            if (this._isHorizontal)
                this._maxWidth = Math.max(320, Math.floor(m.width * 0.9));
            else
                this._maxHeight = Math.max(320, Math.floor(m.height * 0.9));
        }



        if (!this._container.get_stage())
            return;

        const themeNode = this._dashContainer.get_theme_node();
        const maxAllocation = new Clutter.ActorBox({
            x1: 0,
            y1: 0,
            x2: this._isHorizontal ? this._maxWidth : 42  ,
            y2: this._isHorizontal ? 42 : this._maxHeight,
        });
        const maxContent = themeNode.get_content_box(maxAllocation);
        let availSpace;
        if (this._isHorizontal)
            availSpace = maxContent.get_width();
        else
            availSpace = maxContent.get_height();

        const spacing = themeNode.get_length('spacing');

        const [{child: firstButton}] = iconChildren;
        const {child: firstIcon} = firstButton?.icon ?? {child: null};


        if (!firstIcon)
            return;


        firstIcon.ensure_style();
        const [, , iconWidth, iconHeight] = firstIcon.get_preferred_size();
        const [, , buttonWidth, buttonHeight] = firstButton.get_preferred_size();

        if (this._isHorizontal) {

            availSpace -= iconChildren.length * (buttonWidth - iconWidth) +
                           (iconChildren.length - 1) * spacing;

            if (this._separator) {
                const [, , separatorWidth] = this._separator.get_preferred_size();
                availSpace -= separatorWidth + spacing;
            }



            try {
                const container = this._boxContainer;
                if (container) {
                    for (const sibling of container.get_children()) {
                        if (sibling === this._box || !sibling.visible)
                            continue;
                        const pref = sibling.get_preferred_size();
                        availSpace -= (pref[2] ?? 0) + spacing;
                    }
                }
            } catch (_) {

            }
        } else {

            availSpace -= iconChildren.length * (buttonHeight - iconHeight) +
                           (iconChildren.length - 1) * spacing;

            if (this._separator) {
                const [, , , separatorHeight] = this._separator.get_preferred_size();
                availSpace -= separatorHeight + spacing;
            }


            try {
                const container = this._boxContainer;
                if (container) {
                    for (const sibling of container.get_children()) {
                        if (sibling === this._box || !sibling.visible)
                            continue;
                        const pref = sibling.get_preferred_size();
                        availSpace -= (pref[3] ?? 0) + spacing;
                    }
                }
            } catch (_) {

            }
        }

        const maxIconSize = (availSpace * 0.94) / iconChildren.length;
        const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
        const iconSizes = this._availableIconSizes.map(s => s * scaleFactor);

        let [newIconSize] = this._availableIconSizes;
        for (let i = 0; i < iconSizes.length; i++) {
            if (iconSizes[i] <= maxIconSize)
                newIconSize = this._availableIconSizes[i];
        }

        if (newIconSize === this.iconSize)
            return;

        const oldIconSize = this.iconSize;
        this.iconSize = newIconSize;
        this.emit('icon-size-changed');

        const scale = oldIconSize / newIconSize;
        for (let i = 0; i < iconChildren.length; i++) {
            const {icon} = iconChildren[i].child._delegate;



            icon.setIconSize(this.iconSize);




            if (!Main.overview.visible || Main.overview.animationInProgress ||
                !this._shownInitially)
                continue;

            const [targetWidth, targetHeight] = icon.icon.get_size();



            icon.icon.set_size(icon.icon.width * scale,
                icon.icon.height * scale);

            icon.icon.ease({
                width: targetWidth,
                height: targetHeight,
                duration: DASH_ANIMATION_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }

        if (this._separator) {
            const animateProperties = this._isHorizontal
                ? {height: this.iconSize} : {width: this.iconSize};

            this._separator.ease({
                ...animateProperties,
                duration: DASH_ANIMATION_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }
    }

    _redisplay() {
        const favorites = AppFavorites.getAppFavorites().getFavoriteMap();

        const isSystemServiceApp = (app) => {
            if (!app) return true;
            const id = (app.get_id?.() || '').toLowerCase();
            const name = (app.get_name?.() || '').trim().toLowerCase();
            if (name === 'gjs' || id === 'gjs' || id === 'gjs.desktop' || id === 'org.gnome.gjs.desktop')
                return true;
            if (id.includes('rastersoft.ding') || id.startsWith('xdg-desktop-portal') ||
                id.startsWith('gsd-') || id.startsWith('ibus-') || id.startsWith('at-spi') ||
                id.startsWith('gvfs') || id.startsWith('tracker-') || id.startsWith('localsearch'))
                return true;
            if ((id.startsWith('window:') || app.is_window_backed?.()) &&
                (name === 'gjs' || name === 'python3' || name === 'zenity' || name === 'sh' || name === 'bash'))
                return true;
            return false;
        };

        let running = this._appSystem.get_running().filter(app => !isSystemServiceApp(app));
        if (this._startingApps) {
            for (const app of this._startingApps) {
                if (app && !isSystemServiceApp(app) && app.get_state() === Shell.AppState.STARTING && !running.includes(app)) {
                    running.push(app);
                }
            }
        }
        if (!this._macTrackedBgApps)
            this._macTrackedBgApps = new Map();
        const runningIds = new Set();
        for (const app of running) {
            const id = app?.get_id?.();
            if (!id || id === 'launchpad.desktop' || id.startsWith('location:') ||
                id.startsWith('window:') || app.is_window_backed?.())
                continue;
            runningIds.add(id);
            let ent = this._macTrackedBgApps.get(id);
            if (!ent) {
                ent = { app, pids: new Set() };
                this._macTrackedBgApps.set(id, ent);
            } else {
                ent.app = app;
            }
            try {
                for (const pid of (app.get_pids?.() || [])) {
                    if (pid > 1) ent.pids.add(pid);
                }
            } catch (_) {}
        }
        let hasBgWithoutWindows = false;
        for (const [id, ent] of Array.from(this._macTrackedBgApps.entries())) {
            if (runningIds.has(id))
                continue;
            if (AppIcons.isAppRunningInBackground(ent.app, 0, ent.pids)) {
                running.push(ent.app);
                runningIds.add(id);
                hasBgWithoutWindows = true;
            } else {
                this._macTrackedBgApps.delete(id);
            }
        }
        if (hasBgWithoutWindows && !this._macBgAppsTimerId) {
            this._macBgAppsTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 2, () => {
                this._macBgAppsTimerId = 0;
                if (!this._macTrackedBgApps || this._macTrackedBgApps.size === 0)
                    return GLib.SOURCE_REMOVE;
                let changed = false;
                let stillAnyBg = false;
                for (const [id, ent] of Array.from(this._macTrackedBgApps.entries())) {
                    const wins = ent.app?.get_windows?.()?.length || 0;
                    if (wins > 0)
                        continue;
                    if (AppIcons.isAppRunningInBackground(ent.app, 0, ent.pids)) {
                        stillAnyBg = true;
                    } else {
                        this._macTrackedBgApps.delete(id);
                        changed = true;
                    }
                }
                if (changed)
                    this._queueRedisplay();
                else if (stillAnyBg)
                    this._macBgAppsTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 2, () => {
                        this._macBgAppsTimerId = 0;
                        this._queueRedisplay();
                        return GLib.SOURCE_REMOVE;
                    });
                return GLib.SOURCE_REMOVE;
            });
        }
        const dockManager = Docking.DockManager.getDefault();
        const {settings} = dockManager;



        const excluded = settings.runningAppsExclusions;
        if (excluded.length)
            running = running.filter(app => !excluded.includes(app.get_id()));

        this._scrollView.set({
            xAlign: Clutter.ActorAlign.FILL,
            yAlign: Clutter.ActorAlign.FILL,
        });
        if (dockManager.settings.dockExtended) {
            if (!this._isHorizontal) {
                this._scrollView.yAlign = dockManager.settings.alwaysCenterIcons
                    ? Clutter.ActorAlign.CENTER : Clutter.ActorAlign.START;
            } else {
                this._scrollView.xAlign = dockManager.settings.alwaysCenterIcons
                    ? Clutter.ActorAlign.CENTER : Clutter.ActorAlign.START;
            }
        }

        if (settings.isolateWorkspaces ||
            settings.isolateMonitors) {


            const monitorIndex = this._monitorIndex;
            running = running.filter(app =>
                AppIcons.getInterestingWindows(app.get_windows(), monitorIndex).length);
        }

        const children = [
            ...this._box.get_children(),
            ...(this._macTrashStrip?.get_children?.() ?? []),
        ].filter(actor => {
            return actor.child &&
                   actor.child._delegate &&
                   actor.child._delegate.app;
        });

        let oldApps = children.map(actor => actor.child._delegate.app);

        const newApps = [];

        const {showFavorites} = settings;
        if (showFavorites)
            newApps.push(...Object.values(favorites));

        if (settings.showRunning) {




            oldApps.forEach(oldApp => {
                const index = running.indexOf(oldApp);
                if (index > -1) {
                    const [app] = running.splice(index, 1);
                    if (!showFavorites || !(app.get_id() in favorites))
                        newApps.push(app);
                }
            });


            running.forEach(app => {
                if (!showFavorites || !(app.get_id() in favorites))
                    newApps.push(app);
            });
        } else if (!globalThis._macMinimizedStrip) {
            running.forEach(app => {
                if (!newApps.includes(app) && app.get_windows().some(w => w.minimized))
                    newApps.push(app);
            });
        }

        if (settings.showRecentApps) {
            let left = 3;
            for (const id of settings.get_strv('recent-apps')) {
                const app = this._appSystem.lookup_app(id);
                if (!app || newApps.includes(app) || id in favorites)
                    continue;
                newApps.push(app);
                if (--left === 0)
                    break;
            }
        }

        this._signalsHandler.removeWithLabel(Labels.SHOW_MOUNTS);
        if (dockManager.removables) {
            this._signalsHandler.addWithLabel(Labels.SHOW_MOUNTS,
                dockManager.removables, 'changed', this._queueRedisplay.bind(this));
            dockManager.removables.getApps().forEach(removable => {
                if (!newApps.includes(removable))
                    newApps.push(removable);
            });
        } else {
            oldApps = oldApps.filter(app => !app.location || app.isTrash);
        }

        if (dockManager.trash) {
            const trashApp = dockManager.trash.getApp();
            if (!newApps.includes(trashApp))
                newApps.push(trashApp);
        } else {
            oldApps = oldApps.filter(app => !app.isTrash);
        }


        const oldSeparatorPos = this._box.get_children().indexOf(this._separator);
        if (this._separator)
            this._box.remove_child(this._separator);


















        const addedItems = [];
        const removedActors = [];

        let newIndex = 0;
        let oldIndex = 0;
        while (newIndex < newApps.length || oldIndex < oldApps.length) {
            const oldApp = oldApps.length > oldIndex ? oldApps[oldIndex] : null;
            const newApp = newApps.length > newIndex ? newApps[newIndex] : null;


            if (oldApp === newApp) {
                oldIndex++;
                newIndex++;
                continue;
            }


            if (oldApp && !newApps.includes(oldApp)) {
                removedActors.push(children[oldIndex]);
                oldIndex++;
                continue;
            }


            if (newApp && !oldApps.includes(newApp)) {
                addedItems.push({
                    app: newApp,
                    item: this._createAppItem(newApp),
                    pos: newIndex,
                });
                newIndex++;
                continue;
            }


            const nextApp = newApps.length > newIndex + 1
                ? newApps[newIndex + 1] : null;
            const insertHere = nextApp && nextApp === oldApp;
            const alreadyRemoved = removedActors.reduce((result, actor) => {
                const removedApp = actor.child._delegate.app;
                return result || removedApp === newApp;
            }, false);

            if (insertHere || alreadyRemoved) {
                const newItem = this._createAppItem(newApp);
                addedItems.push({
                    app: newApp,
                    item: newItem,
                    pos: newIndex + removedActors.length,
                });
                newIndex++;
            } else {
                removedActors.push(children[oldIndex]);
                oldIndex++;
            }
        }

        for (let i = 0; i < addedItems.length; i++) {
            if (addedItems[i].app?.isTrash && this._macTrashStrip?.visible) {
                this._macTrashStrip.add_child(addedItems[i].item);
            } else {
                this._box.insert_child_at_index(addedItems[i].item,
                    addedItems[i].pos);
            }
        }

        for (let i = 0; i < removedActors.length; i++) {
            const item = removedActors[i];



            if (!Main.overview.animationInProgress)
                item.animateOutAndDestroy();
            else
                item.destroy();
        }


        const nFavorites = Object.keys(favorites).length;
        const nIcons = children.length + addedItems.length - removedActors.length;
        if (nFavorites > 0 && nFavorites < nIcons) {
            if (!this._separator) {
                this._separator = new St.Widget({
                    style_class: 'dash-separator',
                    x_align: this._isHorizontal
                        ? Clutter.ActorAlign.FILL : Clutter.ActorAlign.CENTER,
                    y_align: this._isHorizontal
                        ? Clutter.ActorAlign.CENTER : Clutter.ActorAlign.FILL,
                    width: this._isHorizontal ? -1 : this.iconSize,
                    height: this._isHorizontal ? this.iconSize : -1,
                    reactive: true,
                    track_hover: true,
                    translation_y: 0,
                });
                this._separator.connect('notify::hover', a => this._ensureItemVisibility(a));
            }

            const boxChildren = this._box.get_children();
            let lastFavActor = null;
            for (let i = boxChildren.length - 1; i >= 0; i--) {
                const child = boxChildren[i];
                if (child === this._separator) continue;
                const appId = child.child?._delegate?.app?.get_id?.() ?? child.child?.app?.get_id?.();
                if (appId && (appId in favorites)) {
                    lastFavActor = child;
                    break;
                }
            }

            if (lastFavActor) {
                this._box.insert_child_above(this._separator, lastFavActor);
            } else {
                let pos = nFavorites + this._animatingPlaceholdersCount;
                if (this._dragPlaceholder)
                    pos++;
                const removedFavorites = removedActors.filter(a =>
                    children.indexOf(a) < oldSeparatorPos);
                pos += removedFavorites.length;
                this._box.insert_child_at_index(this._separator, pos);
            }
        } else if (this._separator) {
            this._separator.destroy();
            this._separator = null;
        }

        this._adjustIconSize();



        const animate = this._shownInitially &&
            !Main.layoutManager._startingUp;

        if (!this._shownInitially)
            this._shownInitially = true;

        addedItems.forEach(({item}) => {
            const appId = item?.child?._delegate?.app?.get_id?.();
            if (appId && appId === this._suppressAnimateForAppId) {
                this._suppressAnimateForAppId = null;
                item.show(false);
                item.opacity = 0;
                GLib.timeout_add(GLib.PRIORITY_DEFAULT, 175, () => {
                    try {
                        if (!item.is_finalized?.())
                            item.opacity = 255;
                    } catch (_) {}
                    return GLib.SOURCE_REMOVE;
                });
            } else {
                item.show(animate);
            }
        });



        this._box.queue_relayout();


        this._updateNumberOverlay();

        this.updateShowAppsButton();

        this._macHasItems = nIcons > 0;
        this._macTrashReady = !Docking.DockManager.settings.showTrash ||
            newApps.some(a => Boolean(a?.isTrash));
    }

    _updateNumberOverlay() {
        const appIcons = this.getAppIcons();
        let counter = 1;
        appIcons.forEach(icon => {
            if (counter < 10) {
                icon.setNumberOverlay(counter);
                counter++;
            } else if (counter === 10) {
                icon.setNumberOverlay(0);
                counter++;
            } else {

                icon.setNumberOverlay(-1);
            }
            icon.updateNumberOverlay();
        });
    }

    toggleNumberOverlay(activate) {
        const appIcons = this.getAppIcons();
        appIcons.forEach(icon => {
            icon.toggleNumberOverlay(activate);
        });
    }

    _initializeIconSize(maxSize) {
        const maxAllowed = baseIconSizes[baseIconSizes.length - 1];
        maxSize = Math.min(maxSize, maxAllowed);

        if (Docking.DockManager.settings.iconSizeFixed) {
            this._availableIconSizes = [maxSize];
        } else {

            this._availableIconSizes = [];
            if (maxSize >= 32) {
                for (let s = 32; s < maxSize; s += 2)
                    this._availableIconSizes.push(s);
            }
            this._availableIconSizes.push(maxSize);
        }
    }

    setIconSize(maxSize, doNotAnimate) {
        this._initializeIconSize(maxSize);

        if (doNotAnimate)
            this._shownInitially = false;

        this._queueRedisplay();
    }





    refreshIconResolution() {
        for (const actor of this._box.get_children()) {
            const baseIcon = actor.child?.icon;
            if (baseIcon)
                baseIcon._createIconTexture(baseIcon.iconSize);
        }
        const showAppsIcon = this._showAppsIcon?.icon;
        if (showAppsIcon)
            showAppsIcon._createIconTexture(showAppsIcon.iconSize);
    }





    // A window minimized into its app's icon needs that icon to be there.
    _minimizedChanged() {
        if (!Docking.DockManager.settings.showRunning && !globalThis._macMinimizedStrip)
            this._queueRedisplay();
    }

    _rememberRecentApp(app) {
        const id = app.get_id();
        if (!id || app.is_window_backed() || !app.get_app_info()?.should_show())
            return;
        const {settings} = Docking.DockManager;
        const old = settings.get_strv('recent-apps');
        const list = [id, ...old.filter(other => other !== id)].slice(0, 12);
        if (list.join() !== old.join())
            settings.set_strv('recent-apps', list);
    }

    resetAppIcons() {
        const children = this._box.get_children().filter(actor => {
            return actor.child &&
                   !!actor.child.icon;
        });
        for (let i = 0; i < children.length; i++) {
            const item = children[i];
            item.destroy();
        }


        this._shownInitially = false;
        this._redisplay();
    }

    get showAppsButton() {
        return this._showAppsIcon.toggleButton;
    }

    showShowAppsButton() {
        this._showAppsIcon.visible = true;
        this._showAppsIcon.show(true);
        this.updateShowAppsButton();
    }

    hideShowAppsButton() {
        this._showAppsIcon.visible = false;
    }

    get maxWidth() {
        return this._maxWidth;
    }

    get maxHeight() {
        return this._maxHeight;
    }

    set maxWidth(maxWidth) {
        this.setMaxSize(maxWidth, this._maxHeight);
    }

    set maxHeight(maxHeight) {
        this.setMaxSize(this._maxWidth, maxHeight);
    }

    setMaxSize(maxWidth, maxHeight) {
        if (this._maxWidth === maxWidth &&
            this._maxHeight === maxHeight)
            return;

        this._maxWidth = maxWidth;
        this._maxHeight = maxHeight;
        this._queueRedisplay();
    }

    updateShowAppsButton() {
        if (this._showAppsIcon.get_parent() && !this._showAppsIcon.visible)
            return;

        const {settings} = Docking.DockManager;
        const notifiedProperties = [];
        const showAppsContainer = settings.showAppsAlwaysInTheEdge || !settings.dockExtended
            ? this._dashContainer : this._boxContainer;
        const needsFirstLastChildWorkaround = Config.PACKAGE_VERSION.split('.')[0] < 49;

        if (needsFirstLastChildWorkaround) {
            this._signalsHandler.addWithLabel(Labels.FIRST_LAST_CHILD_WORKAROUND,
                showAppsContainer, 'notify',
                (_obj, pspec) => notifiedProperties.push(pspec.name));
        }

        if (this._showAppsIcon.get_parent() !== showAppsContainer) {
            this._showAppsIcon.get_parent()?.remove_child(this._showAppsIcon);

            if (Docking.DockManager.settings.showAppsAtTop)
                showAppsContainer.insert_child_below(this._showAppsIcon, null);
            else
                showAppsContainer.insert_child_above(this._showAppsIcon, null);
        } else if (settings.showAppsAtTop) {
            showAppsContainer.set_child_below_sibling(this._showAppsIcon, null);
        } else {
            showAppsContainer.set_child_above_sibling(this._showAppsIcon, null);
        }

        if (needsFirstLastChildWorkaround) {
            this._signalsHandler.removeWithLabel(Labels.FIRST_LAST_CHILD_WORKAROUND);





            if (!notifiedProperties.includes('first-child'))
                showAppsContainer.notify('first-child');
            if (!notifiedProperties.includes('last-child'))
                showAppsContainer.notify('last-child');
        }
    }
});











function ensureActorVisibleInScrollView(scrollView, actor) {



    const vAdjustment = scrollView.vadjustment ?? scrollView.vscroll.adjustment;
    const hAdjustment = scrollView.hadjustment ?? scrollView.hscroll.adjustment;
    const {value: vValue0, pageSize: vPageSize, upper: vUpper} = vAdjustment;
    const {value: hValue0, pageSize: hPageSize, upper: hUpper} = hAdjustment;
    let [hValue, vValue] = [hValue0, vValue0];
    let vOffset = 0;
    let hOffset = 0;

    const fade = scrollView.get_effect('fade');
    if (fade) {
        vOffset = fade.fade_margins.top;
        hOffset = fade.fade_margins.left;
    }

    const box = actor.get_allocation_box();
    let {y1} = box, {y2} = box, {x1} = box, {x2} = box;

    let parent = actor.get_parent();
    while (parent !== scrollView) {
        if (!parent)
            throw new Error('Actor not in scroll view');

        const parentBox = parent.get_allocation_box();
        y1 += parentBox.y1;
        y2 += parentBox.y1;
        x1 += parentBox.x1;
        x2 += parentBox.x1;
        parent = parent.get_parent();
    }

    if (y1 < vValue + vOffset)
        vValue = Math.max(0, y1 - vOffset);
    else if (vValue < vUpper - vPageSize && y2 > vValue + vPageSize - vOffset)
        vValue = Math.min(vUpper - vPageSize, y2 + vOffset - vPageSize);

    if (x1 < hValue + hOffset)
        hValue = Math.max(0, x1 - hOffset);
    else if (hValue < hUpper - hPageSize && x2 > hValue + hPageSize - hOffset)
        hValue = Math.min(hUpper - hPageSize, x2 + hOffset - hPageSize);

    if (vValue !== vValue0) {
        vAdjustment.ease(vValue, {
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            duration: Util.SCROLL_TIME,
        });
    }

    if (hValue !== hValue0) {
        hAdjustment.ease(hValue, {
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            duration: Util.SCROLL_TIME,
        });
    }

    return [hValue - hValue0, vValue - vValue0];
}
