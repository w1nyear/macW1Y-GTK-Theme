import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { WindowSwitcherPopup } from 'resource:///org/gnome/shell/ui/altTab.js';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import { t } from './mac_i18n.js';

const SOCKET_PATH = GLib.build_filenamev([GLib.get_user_runtime_dir(), "mac_touchpad.sock"]);

function _getEvalHelperPath() {
    const ext = Main.extensionManager?.lookup?.('eval-helper@mactheme');
    return ext?.path || `${GLib.get_user_data_dir()}/gnome-shell/extensions/eval-helper@mactheme`;
}

export default class GestureImpl {
    constructor(ext) {
        this._ext = ext;
        this._switcher = null;
        this._dragTimeline = null;
        this._dragFrameId = 0;
        this._dragWindow = null;
        this._socketConn = null;
        this._cursorHidden = false;
        this._stageEventId = 0;
        this._pinchTriggered = false;
    }

    enable() {
        // EvalHelper owns the shared D-Bus object path. Touchpad gestures use
        // that service when available and must not export a second object at
        // the same path during login.


        try {
            import(`file://${_getEvalHelperPath()}/macSetupWizard.js?v=${Date.now()}`).then(m => {
                if (m.getSetupWizardFlag()) {
                    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        m.startSetupWizard(false);
                        return GLib.SOURCE_REMOVE;
                    });
                }
            }).catch(() => {});
        } catch (_) {}


        // macOS Tahoe mode: GNOME's own 3/4-finger swipes stay untouched (they follow the finger).
        this._setupMacGestures();


        this._setupSocketListener();


        this._stageEventId = global.stage.connect(
            'captured-event::touchpad',
            this._handleMacGesture.bind(this)
        );


        this._setupOverviewAppGridRestriction();

        log('[macW1Y Gestures v2] GestureImpl enabled with topmost window targeting & cursor auto-hide.');
    }

    disable() {
        if (this._dbusImpl) {
            try { this._dbusImpl.unexport(); } catch (_) {}
            this._dbusImpl = null;
        }
        if (this._stageEventId) {
            global.stage.disconnect(this._stageEventId);
            this._stageEventId = 0;
        }

        this._showCursor();
        this._cleanupSocketListener();
        this._teardownMacGestures();
        this._cleanupAltTab();

        this._stopDragTimeline();
        this._dragWindow = null;
        log('[macW1Y Gestures v2] GestureImpl disabled.');
    }




    _setupStrictWorkspaceSwipe() {
        const tg = Main.wm._workspaceAnimation?._swipeTracker?._touchpadGesture;
        if (tg) {
            this._origTgHandleEvent = tg.constructor.prototype._handleEvent;
            const origFn = this._origTgHandleEvent;

            try {
                global.stage.disconnectObject(tg);
            } catch (e) {}

            tg._handleEvent = function(actor, event) {
                if (event.type() === Clutter.EventType.TOUCHPAD_SWIPE) {
                    const count = event.get_touchpad_gesture_finger_count();

                    if (count !== 4)
                        return Clutter.EVENT_PROPAGATE;
                }
                return origFn.call(this, actor, event);
            };

            global.stage.connectObject(
                'event::touchpad',
                tg._handleEvent.bind(tg),
                tg
            );
        }
    }

    _restoreWorkspaceSwipe() {
        const tg = Main.wm._workspaceAnimation?._swipeTracker?._touchpadGesture;
        if (tg) {
            try {
                global.stage.disconnectObject(tg);
            } catch (e) {}

            if (this._origTgHandleEvent) {
                tg._handleEvent = this._origTgHandleEvent;
            }

            global.stage.connectObject(
                'event::touchpad',
                tg._handleEvent.bind(tg),
                tg
            );
        }
    }




    _hideCursor() {
        try {
            if (!this._cursorHidden && global.backend?.get_cursor_tracker) {
                global.backend.get_cursor_tracker().inhibit_cursor_visibility();
                this._cursorHidden = true;
            }
        } catch (e) {
            log(`[macW1Y Gestures] Cursor hide error: ${e}`);
        }
    }

    _showCursor() {
        try {
            if (this._cursorHidden && global.backend?.get_cursor_tracker) {
                global.backend.get_cursor_tracker().uninhibit_cursor_visibility();
                this._cursorHidden = false;
            }
        } catch (e) {
            log(`[macW1Y Gestures] Cursor show error: ${e}`);
        }
    }




    _setupSocketListener() {
        try {
            const sockFile = Gio.File.new_for_path(SOCKET_PATH);
            try { sockFile.delete(null); } catch (e) {}

            this._socketService = new Gio.SocketService();
            const addr = Gio.UnixSocketAddress.new(SOCKET_PATH);
            this._socketService.add_address(addr, Gio.SocketType.STREAM, Gio.SocketProtocol.DEFAULT, null);

            this._socketService.connect('incoming', (svc, conn) => {
                this._socketConn = conn;
                const dis = new Gio.DataInputStream({
                    base_stream: conn.get_input_stream(),
                });
                const readNext = () => {
                    dis.read_line_async(GLib.PRIORITY_DEFAULT, null, (stream, res) => {
                        try {
                            const [line] = stream.read_line_finish_utf8(res);
                            if (line !== null) {
                                this._handleDaemonCommand(line.trim());
                                readNext();
                            }
                        } catch (e) {}
                    });
                };
                readNext();
                return true;
            });

            this._socketService.start();
            log(`[macW1Y Gestures] SocketService listening on ${SOCKET_PATH}`);
        } catch (e) {
            log(`[macW1Y Gestures] Error creating SocketService: ${e}`);
        }
    }

    _cleanupSocketListener() {
        if (this._socketService) {
            try {
                this._socketService.stop();
                this._socketService.close();
            } catch (e) {}
            this._socketService = null;
        }
        this._socketConn = null;
        try {
            const sockFile = Gio.File.new_for_path(SOCKET_PATH);
            sockFile.delete(null);
        } catch (e) {}
    }

    _sendToDaemon(cmd) {
        if (!this._socketConn) return;
        try {
            const outStream = this._socketConn.get_output_stream();
            const msg = cmd.endsWith('\n') ? cmd : (cmd + '\n');
            const bytes = new GLib.Bytes(new TextEncoder().encode(msg));
            outStream.write_bytes(bytes, null);
            outStream.flush(null);
        } catch (e) {
            log(`[macW1Y Gestures] Error sending to daemon: ${e}`);
        }
    }

    _handleDaemonCommand(cmd) {
        if (!cmd) return;

        if (cmd === 'NC_OPEN') {
            if (!Main.overview.visible && !globalThis.__tahoeNC?.isNCOpen?.()) globalThis.__tahoeNC?.openNC?.();
        } else if (cmd === 'NC_CLOSE') {
            if (globalThis.__tahoeNC?.isNCOpen?.()) globalThis.__tahoeNC.closeNC?.();
        } else if (cmd === 'TRI_DOWN') {
            this._hideCursor();
        } else if (cmd === 'TRI_UP') {
            this._showCursor();
        } else if (cmd === 'CMD_COPY') {
            this._showOsd(t('copied', 'Copied'), 'edit-copy-symbolic');
        } else if (cmd === 'CMD_PASTE') {
            this._showOsd(t('pasted', 'Pasted'), 'edit-paste-symbolic');
        } else if (cmd === '4FG_TAP') {
            if (Main.overview.visible) {
                Main.overview.hide();
            } else {
                Main.overview.show();
            }
        } else if (cmd === '4FG_DOUBLE_TAP') {
            if (typeof globalThis.toggleMacApplications === 'function') {
                globalThis.toggleMacApplications();
            } else if (typeof Main.overview.showApps === 'function') {
                Main.overview.showApps();
            }
        } else if (cmd === 'CLIPBOARD_TOGGLE') {
            if (typeof globalThis.toggleMacClipboard === 'function') {
                globalThis.toggleMacClipboard();
            }
        } else if (cmd === 'OVERVIEW_OPEN') {
            if (!Main.overview.visible) {
                Main.overview.show();
            }
        } else if (cmd === 'OVERVIEW_CLOSE') {
            if (Main.overview.visible) {
                Main.overview.hide();
            }
        } else if (cmd === 'ALTTAB_START') {
            if (Main.overview.visible) {
                log('[macW1Y Gestures] Alt+Tab blocked: overview is visible');
                return;
            }
            this._openAltTab();
            this._hideCursor();
        } else if (cmd.startsWith('ALTTAB_STEP')) {
            if (!Main.overview.visible) {
                const parts = cmd.split(' ');
                const step = parts[1] === '+1' ? 1 : -1;
                this._stepAltTab(step);
            }
        } else if (cmd === 'ALTTAB_END') {
            this._commitAltTab();
            this._showCursor();
        } else if (cmd.startsWith('DRAG_START')) {
            if (typeof globalThis.macSetupWizardGestureHook === 'function') {
                if (globalThis.macSetupWizardGestureHook('DRAG_START', 0, 0)) return;
            }
            this._handleDragStart();
        } else if (cmd.startsWith('DRAG_MOVE')) {
            const parts = cmd.split(' ');
            const dx = parseInt(parts[1], 10) || 0;
            const dy = parseInt(parts[2], 10) || 0;
            if (typeof globalThis.macSetupWizardGestureHook === 'function') {
                if (globalThis.macSetupWizardGestureHook('DRAG_MOVE', dx, dy)) return;
            }
            this._handleDragMove(dx, dy);
        } else if (cmd === 'DRAG_END') {
            if (typeof globalThis.macSetupWizardGestureHook === 'function') {
                if (globalThis.macSetupWizardGestureHook('DRAG_END', 0, 0)) return;
            }
            this._handleDragEnd();
        }
    }

    _openAltTab() {
        if (this._switcher) return;

        try {
            this._switcher = new WindowSwitcherPopup();
            if (!this._switcher._items || this._switcher._items.length === 0) {
                this._switcher.destroy();
                this._switcher = null;
                return;
            }

            this._switcher.show(false, 'switch-windows', 0);
            this._switcher._showImmediately();
            if (this._switcher._noModsTimeoutId) {
                GLib.source_remove(this._switcher._noModsTimeoutId);
                this._switcher._noModsTimeoutId = 0;
            }


            this._stepAltTab(1);
        } catch (e) {
            log(`[macW1Y Gestures] AltTab error: ${e}`);
            this._cleanupAltTab();
        }
    }

    _stepAltTab(step) {
        if (!this._switcher || !this._switcher._items || this._switcher._items.length <= 1)
            return;

        const count = this._switcher._items.length;
        let currentIndex = this._switcher._selectedIndex >= 0 ? this._switcher._selectedIndex : 0;
        let nextIndex = (currentIndex + step) % count;
        if (nextIndex < 0) nextIndex += count;

        this._switcher._select(nextIndex);

        try {
            const scrollView = this._switcher._switcherList?._scrollView;
            const adjustment = scrollView?.hscroll?.adjustment;
            const transition = adjustment?.get_transition('value');
            if (transition) transition.advance(150);
        } catch (e) {}
    }

    _commitAltTab() {
        if (this._switcher) {
            try {
                this._switcher._finish(global.get_current_time());
            } catch (e) {
                log(`[macW1Y Gestures] AltTab commit error: ${e}`);
                this._cleanupAltTab();
            }
            this._switcher = null;
        }
    }

    _cleanupAltTab() {
        if (this._switcher) {
            try { this._switcher.destroy(); } catch (e) {}
            this._switcher = null;
        }
    }




    _prepareWindowForDrag(win) {
        if (!win || win.is_hidden() || win.minimized)
            return false;
        const type = win.get_window_type();
        if (type !== Meta.WindowType.NORMAL &&
            type !== Meta.WindowType.DIALOG &&
            type !== Meta.WindowType.MODAL_DIALOG)
            return false;

        const activeWs = global.workspace_manager.get_active_workspace();
        if (win.get_workspace() !== activeWs && !win.is_on_all_workspaces())
            return false;


        try {
            if (win.get_maximized && win.get_maximized() !== 0) {
                win.unmaximize(Meta.MaximizeFlags.BOTH);
            }
        } catch (e) {}

        return win.allows_move();
    }

    _stopDragTimeline() {
        if (this._dragUpdateId) {
            try { global.stage.disconnect(this._dragUpdateId); } catch (_) {}
            this._dragUpdateId = 0;
        }
        this._dragDirty = false;
    }

    _flushDragFrame() {
        if (!this._dragWindow || !this._dragDirty)
            return;
        this._dragDirty = false;
        try {
            const ox = Math.round(this._dragTargetX - this._dragStartX);
            const oy = Math.round(this._dragTargetY - this._dragStartY);
            if (ox !== this._dragAppliedX || oy !== this._dragAppliedY) {
                this._dragAppliedX = ox;
                this._dragAppliedY = oy;
                const actor = this._dragActor || this._dragWindow.get_compositor_private?.();
                if (actor) {
                    this._dragActor = actor;
                    actor.translation_x = ox;
                    actor.translation_y = oy;
                    try { globalThis._macStageManagerCheckOverlap?.(); } catch (_) {}
                } else {
                    this._dragWindow.move_frame(true, Math.round(this._dragTargetX), Math.round(this._dragTargetY));
                }
            }
        } catch (e) {
            this._cleanupDragActor();
            this._dragWindow = null;
            this._stopDragTimeline();
            this._showCursor();
        }
    }

    _cleanupDragActor() {
        if (this._dragActor) {
            try {
                this._dragActor.translation_x = 0;
                this._dragActor.translation_y = 0;
                globalThis._macStageManagerCheckOverlap?.();
            } catch (_) {}
            this._dragActor = null;
        }
    }

    _initDragSession(win) {
        this._cleanupDragActor();
        this._dragWindow = win;
        this._dragActor = win.get_compositor_private?.() || null;
        const r = win.get_frame_rect();
        this._dragStartX = r.x;
        this._dragStartY = r.y;
        this._dragTargetX = r.x;
        this._dragTargetY = r.y;
        this._dragAppliedX = 0;
        this._dragAppliedY = 0;
        this._dragDirty = false;
        this._stopDragTimeline();
        this._dragUpdateId = global.stage.connect('before-update', () => this._flushDragFrame());
        Main.activateWindow(win);
        this._hideCursor();
    }

    _handleDragStart() {
        this._dragWindow = null;
        this._dragGallery = null;
        this._stopDragTimeline();
        const [px, py] = global.get_pointer();

        const gal = globalThis.__macWidgetGallery;
        if (gal?.isOpen) {
            const gb = gal.getDragBounds?.();
            if (gb && px >= gb.x && px <= gb.x + gb.w && py >= gb.y && py <= gb.y + gb.h) {
                if (gal.beginExternalDrag?.()) {
                    this._dragGallery = gal;
                    this._hideCursor();
                    return;
                }
            }
        }

        const activeWs = global.workspace_manager.get_active_workspace();


        const actor = global.stage.get_actor_at_pos(Clutter.PickMode.ALL, px, py);
        let win = null;
        let a = actor;
        while (a) {
            if (typeof a.get_meta_window === 'function') {
                const mw = a.get_meta_window();
                if (mw) { win = mw; break; }
            }
            if (a.meta_window) {
                win = a.meta_window;
                break;
            }
            if (a._delegate?.metaWindow) {
                win = a._delegate.metaWindow;
                break;
            }
            a = a.get_parent ? a.get_parent() : null;
        }

        if (win && this._prepareWindowForDrag(win)) {
            this._initDragSession(win);
            log(`[macW1Y Gestures v3] Selected TOPMOST window via stage hit-test: ${win.get_title()}`);
            return;
        }


        const wins = global.display.get_tab_list(Meta.TabList.NORMAL, activeWs);
        for (let w of wins) {
            if (!w || w.is_hidden() || w.minimized) continue;
            let r = w.get_frame_rect();
            if (px >= r.x && px <= r.x + r.width && py >= r.y && py <= r.y + r.height) {
                if (this._prepareWindowForDrag(w)) {
                    this._initDragSession(w);
                    log(`[macW1Y Gestures v3] Selected TOPMOST window from tab list: ${w.get_title()}`);
                    return;
                }
            }
        }


        const focused = global.display.focus_window;
        if (focused && this._prepareWindowForDrag(focused)) {
            let r = focused.get_frame_rect();
            if (px >= r.x - 80 && px <= r.x + r.width + 80 &&
                py >= r.y - 80 && py <= r.y + r.height + 80) {
                this._initDragSession(focused);
                log(`[macW1Y Gestures v3] Selected focused window: ${focused.get_title()}`);
                return;
            }
        }


        log('[macW1Y Gestures v3] No movable window under cursor - drag ignored (cursor hidden, no selection)');
    }

    _handleDragMove(dx, dy) {
        if (this._dragGallery) {
            this._dragGallery.moveExternalDrag?.(dx, dy);
            return;
        }
        if (this._dragWindow) {
            this._dragTargetX += dx;
            this._dragTargetY += dy;
            this._dragDirty = true;
            try {
                if (typeof global.stage.schedule_update === 'function')
                    global.stage.schedule_update();
                else
                    this._flushDragFrame();
            } catch (_) {
                this._flushDragFrame();
            }
        }
    }

    _handleDragEnd() {
        this._stopDragTimeline();
        if (this._dragGallery) {
            this._dragGallery.endExternalDrag?.();
            this._dragGallery = null;
            this._showCursor();
            return;
        }
        if (this._dragWindow) {
            try {
                const tx = Math.round(this._dragTargetX);
                const ty = Math.round(this._dragTargetY);
                this._cleanupDragActor();
                if (tx !== this._dragStartX || ty !== this._dragStartY) {
                    this._dragWindow.move_frame(true, tx, ty);
                }
                log(`[macW1Y Gestures v3] Drag finished for: ${this._dragWindow.get_title()}`);
            } catch (_) {
                this._cleanupDragActor();
            }
            this._dragWindow = null;
        } else {
            this._cleanupDragActor();
        }
        this._showCursor();
    }




    _setupMacGestures() {
        this._swipe = null;
        this._pinchTriggered = false;
        this._desktopShown = null;
        this._exposeApp = null;
        this._enabled = true;
        const self = this;

        // App Expose: Mission Control limited to the windows of one app.
        import('resource:///org/gnome/shell/ui/workspace.js').then(m => {
            if (!this._enabled) return;
            const proto = m.Workspace.prototype;
            this._wsProto = proto;
            this._origIsOverviewWindow = proto._isOverviewWindow;
            proto._isOverviewWindow = function (win) {
                if (!self._origIsOverviewWindow.call(this, win)) return false;
                if (!self._exposeApp) return true;
                return Shell.WindowTracker.get_default().get_window_app(win) === self._exposeApp;
            };
        }).catch(e => logError(e));

        Main.overview.connectObject(
            'showing', () => this._restoreDesktop(),
            'hidden', () => { this._exposeApp = null; }, this);
        global.display.connectObject(
            'window-created', () => this._restoreDesktop(),
            'notify::focus-window', () => {
                const w = global.display.focus_window;
                if (w && this._desktopShown?.has(w.get_compositor_private())) this._restoreDesktop();
            }, this);
        global.workspace_manager.connectObject(
            'active-workspace-changed', () => this._restoreDesktop(true), this);
        Main.layoutManager.uiGroup.connectObject('child-added', () => this._hookLaunchpad(), this);
        this._hookLaunchpad();
    }

    _teardownMacGestures() {
        this._enabled = false;
        this._restoreDesktop(true);
        Main.overview.disconnectObject(this);
        global.display.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        Main.layoutManager.uiGroup.disconnectObject(this);
        this._unhookLaunchpad();
        if (this._wsProto) this._wsProto._isOverviewWindow = this._origIsOverviewWindow;
        this._wsProto = null;
        this._exposeApp = null;
    }

    _openAppExpose() {
        const win = global.display.focus_window;
        const app = win && Shell.WindowTracker.get_default().get_window_app(win);
        if (!app) return;
        this._exposeApp = app;
        Main.overview.show();
    }

    // Show Desktop: windows slide off the nearest side edge and come back.
    _showDesktop() {
        if (this._desktopShown) return;
        const moved = new Map();
        for (const actor of global.compositor.get_window_actors()) {
            const w = actor.meta_window;
            if (!w || w.minimized || !actor.visible || !w.showing_on_its_workspace()) continue;
            if (![Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG].includes(w.get_window_type())) continue;
            if (w.skip_taskbar && w.get_wm_class() === 'gjs') continue;
            const mon = Main.layoutManager.monitors[w.get_monitor()];
            if (!mon) continue;
            moved.set(actor, actor.connect('destroy', () => this._desktopShown?.delete(actor)));
            const r = w.get_frame_rect();
            // Fade as well, so nothing slides across the neighbouring monitor.
            const left = r.x + r.width / 2 < mon.x + mon.width / 2;
            actor.ease({
                translation_x: left ? mon.x - (r.x + r.width) : mon.x + mon.width - r.x,
                opacity: 0,
                duration: 300,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onStopped: () => { if (this._desktopShown?.has(actor)) actor.hide(); },
            });
        }
        if (moved.size) this._desktopShown = moved;
    }

    _restoreDesktop(instant = false) {
        const moved = this._desktopShown;
        if (!moved) return;
        this._desktopShown = null;
        for (const [actor, id] of moved) {
            try {
                actor.disconnect(id);
                actor.remove_all_transitions();
                const w = actor.meta_window;
                if (w && !w.minimized && w.showing_on_its_workspace()) actor.show();
                actor.ease({
                    translation_x: 0, opacity: 255,
                    duration: instant ? 0 : 300,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            } catch (_) {}
        }
    }

    // An open Launchpad holds an input grab, so the stage gets no touchpad
    // events; listen on the dialog itself as well.
    _hookLaunchpad() {
        const dialog = globalThis._macSpotlightDialog;
        if (!dialog || dialog === this._launchpad) return;
        this._unhookLaunchpad();
        this._launchpad = dialog;
        this._launchpadIds = [
            dialog.connect('captured-event::touchpad', this._handleMacGesture.bind(this)),
            dialog.connect('destroy', () => { this._launchpad = null; }),
        ];
    }

    _unhookLaunchpad() {
        if (this._launchpad)
            this._launchpadIds.forEach(id => this._launchpad.disconnect(id));
        this._launchpad = null;
    }

    _handleMacGesture(_actor, event) {
        const type = event.type();
        if (type === Clutter.EventType.TOUCHPAD_SWIPE) return this._handleMacSwipe(event);
        if (type === Clutter.EventType.TOUCHPAD_PINCH) return this._handleMacPinch(event);
        return Clutter.EVENT_PROPAGATE;
    }

    // Swipe down on the desktop opens App Expose. Up, left and right are GNOME's.
    _handleMacSwipe(event) {
        const phase = event.get_gesture_phase();
        if (phase === Clutter.TouchpadGesturePhase.BEGIN) {
            this._swipe = { x: 0, y: 0, done: Main.overview.visible || Main.actionMode !== Shell.ActionMode.NORMAL };
        } else if (phase === Clutter.TouchpadGesturePhase.UPDATE && this._swipe && !this._swipe.done) {
            const [dx, dy] = event.get_gesture_motion_delta_unaccelerated();
            this._swipe.x += dx;
            this._swipe.y += dy;
            const { x, y } = this._swipe;
            if (Math.abs(x) > 40 || y < -20) {
                this._swipe.done = true;
            } else if (y > 60 && y > Math.abs(x) * 2) {
                this._swipe.done = true;
                this._openAppExpose();
            }
        } else if (phase !== Clutter.TouchpadGesturePhase.UPDATE) {
            this._swipe = null;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    // Thumb and three fingers: pinch in = Apps, spread = Show Desktop.
    // Three-finger pinch: copy/paste via daemon.
    _handleMacPinch(event) {
        const fingers = event.get_touchpad_gesture_finger_count();
        if (fingers === 3) return this._handlePinchEvent(null, event);
        if (fingers < 4) return Clutter.EVENT_PROPAGATE;
        const phase = event.get_gesture_phase();
        if (phase === Clutter.TouchpadGesturePhase.BEGIN) {
            this._pinchTriggered = false;
        } else if (phase === Clutter.TouchpadGesturePhase.UPDATE && !this._pinchTriggered) {
            const scale = event.get_gesture_pinch_scale();
            if (scale <= 0.8) {
                this._pinchTriggered = true;
                if (this._desktopShown) this._restoreDesktop();
                else if (!globalThis._macSpotlightDialog?._isOpen) this._openLaunchpad();
            } else if (scale >= 1.25) {
                this._pinchTriggered = true;
                if (globalThis._macSpotlightDialog?._isOpen) globalThis._macSpotlightDialog.close();
                else if (Main.overview.visible) Main.overview.hide();
                else this._showDesktop();
            }
        }
        return Clutter.EVENT_STOP;
    }

    _handlePinchEvent(actor, event) {
        if (event.type() !== Clutter.EventType.TOUCHPAD_PINCH)
            return Clutter.EVENT_PROPAGATE;

        const fingers = event.get_touchpad_gesture_finger_count();
        if (fingers !== 3 && fingers !== 4)
            return Clutter.EVENT_PROPAGATE;

        const phase = event.get_gesture_phase();
        if (phase === Clutter.TouchpadGesturePhase.BEGIN) {
            this._pinchTriggered = false;
        } else if (phase === Clutter.TouchpadGesturePhase.UPDATE) {
            if (!this._pinchTriggered) {
                const scale = event.get_gesture_pinch_scale();
                if (fingers === 3) {
                    if (scale <= 0.82) {
                        this._pinchTriggered = true;
                        this._sendToDaemon('CMD_COPY');
                        this._showOsd(t('copied', 'Copied'), 'edit-copy-symbolic');
                    } else if (scale >= 1.18) {
                        this._pinchTriggered = true;
                        this._sendToDaemon('CMD_PASTE');
                        this._showOsd(t('pasted', 'Pasted'), 'edit-paste-symbolic');
                    }
                } else if (fingers === 4) {
                    if (scale <= 0.82) {
                        this._pinchTriggered = true;
                        this._openLaunchpad();
                    }
                }
            }
        } else if (phase === Clutter.TouchpadGesturePhase.END || phase === Clutter.TouchpadGesturePhase.CANCEL) {
            this._pinchTriggered = false;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _openLaunchpad() {
        try {
            if (typeof globalThis.toggleMacApplications === 'function') {
                globalThis.toggleMacApplications();
                return;
            }
            if (typeof globalThis.toggleApplicationsMenu === 'function') {
                globalThis.toggleApplicationsMenu();
                return;
            }
            if (typeof Main.overview?.showApps === 'function') {
                Main.overview.showApps();
            }
        } catch (e) {
            log(`[macW1Y Gestures] _openLaunchpad error: ${e}`);
        }
    }

    _showOsd(label, iconName) {
        try {
            Main.osdWindowManager._showOsdWindow(
                0,
                Gio.ThemedIcon.new(iconName),
                label,
                null,
                null
            );
        } catch (osdErr) {}
    }

    _setupOverviewAppGridRestriction() {
        try {
            const ov = Main.overview;
            const ctrl = ov._overview?._controls ?? ov._controls;
            if (!ctrl) return;
            if (ctrl._macControlsPatched) return;
            ctrl._macControlsPatched = true;

            if (ctrl._stateAdjustment) {
                ctrl._stateAdjustment.upper = 1;
                if (ctrl._stateAdjustment.value > 1)
                    ctrl._stateAdjustment.value = 1;
            }

            if (ctrl._appDisplay) {
                ctrl._appDisplay.visible = false;
                ctrl._appDisplay.opacity = 0;
                ctrl._appDisplay.reactive = false;
            }

            ctrl._shiftState = function(direction) {
                let {currentState, finalState} = this._stateAdjustment.getStateTransitionParams();
                if (direction === Meta.MotionDirection.DOWN)
                    finalState = Math.max(finalState - 1, 0);
                else if (direction === Meta.MotionDirection.UP)
                    finalState = Math.min(finalState + 1, 1);

                if (finalState === currentState)
                    return;

                if (currentState === 0 && finalState === 1) {
                    Main.overview.show();
                } else if (finalState === 0) {
                    Main.overview.hide();
                } else {
                    this._stateAdjustment.ease(finalState, {
                        duration: 250,
                        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    });
                }
            };

            ctrl.gestureBegin = function(tracker) {
                const baseDistance = global.screen_height;
                const progress = Math.min(1.0, this._stateAdjustment.value);
                const points = [0, 1];
                const transition = this._stateAdjustment.get_transition('value');
                const cancelProgress = transition
                    ? Math.min(1.0, transition.get_interval().peek_final_value())
                    : Math.min(1.0, Math.round(progress));
                this._stateAdjustment.remove_transition('value');
                tracker.confirmSwipe(baseDistance, points, progress, cancelProgress);
                this.prepareToEnterOverview();
                this._stateAdjustment.gestureInProgress = true;
            };

            ctrl.gestureProgress = function(progress) {
                this._stateAdjustment.value = Math.min(1.0, progress);
            };

            ctrl.gestureEnd = function(target, duration, onComplete) {
                target = Math.min(1.0, target);
                if (target === 0)
                    this.prepareToLeaveOverview();
                if (this.dash?.showAppsButton)
                    this.dash.showAppsButton.checked = false;
                this._stateAdjustment.remove_transition('value');
                this._stateAdjustment.ease(target, {
                    duration,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    onComplete,
                });
                this._stateAdjustment.gestureInProgress = false;
            };

            ctrl._updateAppDisplayVisibility = function() {
                if (this._appDisplay) {
                    this._appDisplay.visible = false;
                    this._appDisplay.opacity = 0;
                    this._appDisplay.reactive = false;
                }
            };

            ctrl._toggleAppsPage = function() {
                if (typeof globalThis.toggleMacApplications === 'function') {
                    globalThis.toggleMacApplications();
                }
            };

            ov.showApps = function() {
                if (typeof globalThis.toggleMacApplications === 'function') {
                    globalThis.toggleMacApplications();
                } else {
                    Main.overview.show(1);
                }
            };

            if (!ov._macOrigShow) {
                ov._macOrigShow = ov.show.bind(ov);
                ov.show = function(state = 1) {
                    if (state > 1) state = 1;
                    return ov._macOrigShow(state);
                };
            }


            import('resource:///org/gnome/shell/ui/windowPreview.js').then(wp => {
                if (wp?.WindowPreview?.prototype) {
                    wp.WindowPreview.prototype._windowCanClose = () => false;
                }
            }).catch(() => {});
        } catch (_) {}
    }
}
