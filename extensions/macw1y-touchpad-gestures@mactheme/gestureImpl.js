import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { WindowSwitcherPopup } from 'resource:///org/gnome/shell/ui/altTab.js';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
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
        try {
            const EvalIface = `
            <node>
              <interface name="org.gnome.Shell.Extensions.EvalHelper">
                <method name="Eval">
                  <arg type="s" direction="in" name="code"/>
                  <arg type="s" direction="out" name="result"/>
                </method>
                <method name="ShowSetupWizard">
                  <arg type="b" direction="in" name="force"/>
                  <arg type="b" direction="out" name="success"/>
                </method>
                <method name="GetSetupWizardStatus">
                  <arg type="s" direction="out" name="status"/>
                </method>
                <method name="ResetSetupWizard">
                  <arg type="b" direction="out" name="success"/>
                </method>
              </interface>
            </node>`;
            this._dbusImpl = Gio.DBusExportedObject.wrapJSObject(EvalIface, {
                Eval: async (code) => {
                    try {
                        let res = eval(code);
                        if (res && typeof res.then === 'function')
                            res = await res;
                        return JSON.stringify(res !== undefined ? res : null) ?? 'null';
                    } catch (e) {
                        return `ERROR: ${e?.name}: ${e?.message}\n${e?.stack || e}`;
                    }
                },
                ShowSetupWizard: async (force) => {
                    try {
                        const m = await import(`file://${_getEvalHelperPath()}/macSetupWizard.js?v=${Date.now()}`);
                        return m.startSetupWizard(force);
                    } catch (e) {
                        return false;
                    }
                },
                GetSetupWizardStatus: async () => {
                    try {
                        const m = await import(`file://${_getEvalHelperPath()}/macSetupWizard.js?v=${Date.now()}`);
                        return JSON.stringify({
                            active: !!globalThis.macSetupWizardActive,
                            flag: m.getSetupWizardFlag(),
                            version: m.getModpackVersion(),
                            hasTouchpad: m.hasTouchpadGestures()
                        });
                    } catch (e) {
                        return JSON.stringify({ error: String(e) });
                    }
                },
                ResetSetupWizard: async () => {
                    try {
                        const m = await import(`file://${_getEvalHelperPath()}/macSetupWizard.js?v=${Date.now()}`);
                        m.setSetupWizardFlag(true);
                        return true;
                    } catch (e) {
                        return false;
                    }
                }
            });
            this._dbusImpl.export(Gio.DBus.session, '/org/gnome/Shell/Extensions/EvalHelper');
            log('[EvalHelper] DBus interface registered at /org/gnome/Shell/Extensions/EvalHelper');
        } catch (e) {
            log(`[EvalHelper] DBus registration error: ${e}`);
        }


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


        this._setupStrictWorkspaceSwipe();


        this._setupSocketListener();


        this._stageEventId = global.stage.connect(
            'captured-event::touchpad',
            this._handlePinchEvent.bind(this)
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
        this._restoreWorkspaceSwipe();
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

        if (cmd === 'TRI_DOWN') {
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
        this._stopDragTimeline();
        const [px, py] = global.get_pointer();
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
                if (scale <= 0.82) {

                    this._pinchTriggered = true;
                    this._sendToDaemon('CMD_COPY');
                    this._showOsd(t('copied', 'Copied'), 'edit-copy-symbolic');
                } else if (scale >= 1.18) {

                    this._pinchTriggered = true;
                    this._sendToDaemon('CMD_PASTE');
                    this._showOsd(t('pasted', 'Pasted'), 'edit-paste-symbolic');
                }
            }
        } else if (phase === Clutter.TouchpadGesturePhase.END || phase === Clutter.TouchpadGesturePhase.CANCEL) {
            this._pinchTriggered = false;
        }

        return Clutter.EVENT_PROPAGATE;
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
