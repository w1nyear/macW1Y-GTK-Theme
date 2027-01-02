// SPDX-License-Identifier: GPL-3.0-or-later














import { arrangeWindows } from './windowTiling.js';
import { setRevealed } from './menuBarReveal.js';
import * as Transition from './fullscreenTransition.js';
import Meta from 'gi://Meta';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const MOVING_GRAB_OPS = [
    Meta.GrabOp.MOVING,
    Meta.GrabOp.MOVING_UNCONSTRAINED,
];

const PANEL_ANIM_MS = 240;
const DOCK_ANIM_MS = 0.25;
const EDGE_TRIGGER_PX = 4;
const LEAVE_DEBOUNCE_MS = 260;

let _enabled = false;
let _signals = [];


let _draggingWindow = null;
let _dragPollTimer = null;
let _showingTilePreview = false;
let _snapWindow = null;
let _snapTileZone = null;
let _snapTileRect = null;
let _tilePreviewActor = null;
let _origShowTilePreview = null;
let _lastDragEndTime = 0;

const _SEQUOIA_TILE_GAP = 8;
const _SEQUOIA_EDGE_PX = 24;
const _SEQUOIA_CORNER_PX = 64;

export function _computeSequoiaTileRect(zone, wa) {
    const g = _SEQUOIA_TILE_GAP;
    const x0 = wa.x + g;
    const y0 = wa.y + g;
    const availW = Math.max(200, wa.width - g * 2);
    const availH = Math.max(200, wa.height - g * 2);
    const halfW = Math.floor((availW - g) / 2);
    const halfH = Math.floor((availH - g) / 2);
    switch (zone) {
        case 'left':   return { x: x0, y: y0, w: halfW, h: availH };
        case 'right':  return { x: x0 + halfW + g, y: y0, w: availW - halfW - g, h: availH };
        case 'top':    return { x: x0, y: y0, w: availW, h: halfH };
        case 'bottom': return { x: x0, y: y0 + halfH + g, w: availW, h: availH - halfH - g };
        case 'tl':     return { x: x0, y: y0, w: halfW, h: halfH };
        case 'tr':     return { x: x0 + halfW + g, y: y0, w: availW - halfW - g, h: halfH };
        case 'bl':     return { x: x0, y: y0 + halfH + g, w: halfW, h: availH - halfH - g };
        case 'br':     return { x: x0 + halfW + g, y: y0 + halfH + g, w: availW - halfW - g, h: availH - halfH - g };
        case 'fill':   return { x: x0, y: y0, w: availW, h: availH };
        case 'center': {
            const cw = Math.round(availW * 0.72);
            const ch = Math.round(availH * 0.80);
            return { x: wa.x + Math.round((wa.width - cw) / 2), y: wa.y + Math.round((wa.height - ch) / 2), w: cw, h: ch };
        }
        default:       return null;
    }
}

function _detectSequoiaTileZone(px, py, wa, isNearMenubar) {
    if (px <= wa.x + _SEQUOIA_CORNER_PX && py <= wa.y + 38)
        return 'tl';
    if (px >= wa.x + wa.width - _SEQUOIA_CORNER_PX && py <= wa.y + 38)
        return 'tr';
    if (px <= wa.x + _SEQUOIA_CORNER_PX && py >= wa.y + wa.height - _SEQUOIA_CORNER_PX)
        return 'bl';
    if (px >= wa.x + wa.width - _SEQUOIA_CORNER_PX && py >= wa.y + wa.height - _SEQUOIA_CORNER_PX)
        return 'br';
    if (px <= wa.x + _SEQUOIA_EDGE_PX)
        return 'left';
    if (px >= wa.x + wa.width - _SEQUOIA_EDGE_PX)
        return 'right';
    if (py >= wa.y + wa.height - _SEQUOIA_EDGE_PX)
        return 'bottom';
    if (isNearMenubar)
        return 'fill';
    return null;
}

function _showSequoiaPreview(rect) {
    if (!rect) return;
    if (!_tilePreviewActor) {
        _tilePreviewActor = new St.Widget({
            reactive: false,
            visible: false,
            opacity: 0,
            style: 'background-color: rgba(255, 255, 255, 0.14); border: 1.5px solid rgba(255, 255, 255, 0.42); border-radius: 16px; box-shadow: 0 12px 36px rgba(0, 0, 0, 0.28);',
        });
        Main.layoutManager.uiGroup.add_child(_tilePreviewActor);
        try {
            Main.layoutManager.uiGroup.set_child_below_sibling(_tilePreviewActor, Main.layoutManager.panelBox);
        } catch (_) {}
    }
    if (!_tilePreviewActor.visible) {
        _tilePreviewActor.set_position(rect.x, rect.y);
        _tilePreviewActor.set_size(rect.w, rect.h);
        _tilePreviewActor.opacity = 0;
        _tilePreviewActor.show();
        _tilePreviewActor.ease({
            opacity: 255,
            duration: 140,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    } else {
        _tilePreviewActor.remove_all_transitions();
        _tilePreviewActor.ease({
            x: rect.x, y: rect.y, width: rect.w, height: rect.h,
            opacity: 255,
            duration: 160,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
    }
}

function _hideSequoiaPreview() {
    if (!_tilePreviewActor) return;
    try {
        _tilePreviewActor.remove_all_transitions();
        _tilePreviewActor.hide();
        _tilePreviewActor.opacity = 0;
    } catch (_) {}
}

function _animateWindowFrameMorph(win, fromRect, toRect, duration = 220) {
    if (!win || !fromRect || !toRect) return;
    try {
        const actor = win.get_compositor_private?.();
        if (!actor) return;
        const fw = Math.max(1, fromRect.width ?? fromRect.w ?? 1);
        const fh = Math.max(1, fromRect.height ?? fromRect.h ?? 1);
        const tw = Math.max(1, toRect.width ?? toRect.w ?? 1);
        const th = Math.max(1, toRect.height ?? toRect.h ?? 1);
        const fx = fromRect.x ?? 0;
        const fy = fromRect.y ?? 0;
        const tx = toRect.x ?? 0;
        const ty = toRect.y ?? 0;

        actor.remove_all_transitions();
        actor.set_pivot_point(0, 0);
        actor.translation_x = fx - tx;
        actor.translation_y = fy - ty;
        actor.scale_x = fw / tw;
        actor.scale_y = fh / th;
        actor.ease({
            translation_x: 0,
            translation_y: 0,
            scale_x: 1.0,
            scale_y: 1.0,
            duration,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                try {
                    actor.translation_x = 0;
                    actor.translation_y = 0;
                    actor.scale_x = 1.0;
                    actor.scale_y = 1.0;
                } catch (_) {}
            },
        });
    } catch (_) {}
}

// The whole desktop between the menu bar and the Dock: no gaps and no round corners,
// both stay in sight. Full screen on a desktop of its own is the green button's work.
export function fillDesktop(win, from = null) {
    if (!win || win.window_type !== Meta.WindowType.NORMAL || !win.can_maximize()) return false;
    const old = from ?? win.get_frame_rect();
    win._macFill = true;
    win._macSequoiaTiled = false;
    if (win.is_fullscreen()) win.unmake_fullscreen();
    win.maximize();
    const wa = Main.layoutManager.getWorkAreaForMonitor(win.get_monitor());
    _animateWindowFrameMorph(win, old, wa, 240);
    return true;
}

export function _applySequoiaTile(win, zone) {
    if (!win || !zone) return false;
    if (zone === 'fill') return fillDesktop(win);
    try {
        const monitor = win.get_monitor?.() ?? Main.layoutManager.primaryIndex;
        const wa = Main.layoutManager.getWorkAreaForMonitor(monitor);
        const rect = _computeSequoiaTileRect(zone, wa);
        if (!rect) return false;
        const fromRect = win.get_frame_rect?.();
        if (!win._macSequoiaTiled) {
            if (fromRect && fromRect.width >= 200 && fromRect.height >= 150) {
                win._macPreTileRect = { x: fromRect.x, y: fromRect.y, width: fromRect.width, height: fromRect.height };
            }
        }
        if (win.is_fullscreen()) {
            // back on the desktop first: the menu bar and the Dock take their room there again
            animateExitFullscreen(win, () => {
                // once the Dock has slid back and its room is known
                let [room, tries] = ['', 14];
                GLib.timeout_add(GLib.PRIORITY_DEFAULT, 110, () => {
                    if (!win.get_compositor_private() || win.is_fullscreen())
                        return GLib.SOURCE_REMOVE;
                    const a = Main.layoutManager.getWorkAreaForMonitor(win.get_monitor());
                    const now = [a.x, a.y, a.width, a.height].join();
                    if (now !== room && --tries > 0) {
                        room = now;
                        return GLib.SOURCE_CONTINUE;
                    }
                    _applySequoiaTile(win, zone);
                    return GLib.SOURCE_REMOVE;
                });
            });
            return true;
        }
        win._macSequoiaTiled = true;
        if (win.maximized_horizontally || win.maximized_vertically)
            win.unmaximize();
        win.move_resize_frame(true, rect.x, rect.y, rect.w, rect.h);
        _animateWindowFrameMorph(win, fromRect, rect, 220);
        return true;
    } catch (_) {
        return false;
    }
}


let _hasFullscreen = false;
let _isUnfullscreenAnimating = false;
let _topTriggerActor = null;
let _bottomTriggerActor = null;
let _panelRevealed = false;
let _panelHiding = false;
let _dockRevealed = false;
let _panelHideTimer = null;
let _dockHideTimer = null;
let _fullscreenWatcherTimer = null;
let _recomputeIdleId = null;
let _shrunkActors = new Set();
let _fsDragState = null;

function _getPanelBox() {
    return Main.layoutManager?.panelBox ?? null;
}

function _getPanelHeight() {
    return _getPanelBox()?.height || Main.panel?.height || 38;
}

function _getDockContainer() {
    try {
        const cdl = Main.extensionManager?.lookup('cupertino-dock-lite@rinzler69-wastaken.github.com')?.stateObj;
        if (cdl?.dashContainer)
            return cdl.dashContainer;
        const dockActor = Main.uiGroup?.get_children()?.find(c => c.name === 'dashtodockContainer');
        if (dockActor)
            return dockActor;
        const d2d = Main.extensionManager?.lookup('dash2dock-motion@unmade.space')?.stateObj;
        if (d2d?._dockManager?.docks?.length)
            return d2d._dockManager.docks[0];
    } catch (_) {}
    return null;
}

function _setPanelTrackFullscreen(enable) {
    try {
        const lm = Main.layoutManager;
        const panelBox = _getPanelBox();
        if (!lm || !panelBox) return;

        const tracked = lm._trackedActors?.find(a => a && a.actor === panelBox);
        if (tracked && typeof tracked.trackFullscreen === 'boolean') {
            tracked.trackFullscreen = enable;
        }
    } catch (_) {}
}

function _installerOwnsFullscreen() {
    let win = global.display.get_focus_window();
    for (let depth = 0; win && depth < 8; depth++) {
        if (win.get_gtk_application_id?.() === 'org.mactheme.installer.gui' && win.is_fullscreen())
            return true;
        win = win.get_transient_for?.();
    }
    return false;
}

function _isAnyPanelMenuOpen() {
    try {
        if (Main.panel?.menuManager?._activeMenu) return true;
        if (Main.panel?.statusArea) {
            for (const indicator of Object.values(Main.panel.statusArea)) {
                if (indicator?.menu?.isOpen) return true;
            }
        }
        if (globalThis._tahoeQSIsOpen || globalThis._tahoeNCIsOpen) return true;
        if (Main.overview?.visible) return true;
    } catch (_) {}
    return false;
}

function _isAnyDockPopupOpen() {
    try {
        if (Main.layoutManager?.modalCount > 0) return true;
        const cdl = Main.extensionManager?.lookup('cupertino-dock-lite@rinzler69-wastaken.github.com')?.stateObj;
        if (cdl?.animator?.isJumping?.()) return true;
    } catch (_) {}
    return false;
}

function _getFullscreenActors(monitorIndex) {
    const ws = global.workspace_manager?.get_active_workspace();
    if (!ws) return [];
    const windows = ws.list_windows?.() || [];
    return windows
        .filter(w => !w.minimized && w.window_type === Meta.WindowType.NORMAL && (monitorIndex === undefined || w.get_monitor() === monitorIndex))
        .filter(w => w.is_fullscreen() || (w.maximized_vertically && w.maximized_horizontally && _hasFullscreen))
        .map(w => w.get_compositor_private())
        .filter(Boolean);
}

function _restoreShrunkActors(animated = true) {
    for (const actor of _shrunkActors) {
        try {
            if (actor && !actor.is_finalized?.()) {
                actor.remove_all_transitions();
                if (animated) {
                    actor.ease({
                        translation_y: 0,
                        scale_y: 1.0,
                        duration: PANEL_ANIM_MS,
                        mode: Clutter.AnimationMode.EASE_IN_QUAD,
                    });
                } else {
                    actor.translation_y = 0;
                    actor.scale_y = 1.0;
                }
            }
        } catch (_) {}
    }
    _shrunkActors.clear();
}

let _panelDark = false;
let _panelOwnStyle = null;

function _setPanelSolidDarkStyle(enable) {
    // Clearing a style that was never set wiped the transparent look of the bar
    if (_panelDark === enable)
        return;
    _panelDark = enable;
    try {
        const panelBox = _getPanelBox();
        const panel = Main.panel;
        const bmsBg = panelBox?.get_children?.()?.find(c => c.name === 'bms-panel-backgroundgroup');

        if (enable) {
            if (panelBox) {
                panelBox.set_style('background-color: #000000 !important; background: #000000 !important; border-bottom: 1px solid rgba(255, 255, 255, 0.12) !important; box-shadow: 0 4px 16px rgba(0, 0, 0, 0.60) !important;');
            }
            if (panel) {
                _panelOwnStyle = panel.get_style();
                panel.set_style('background-color: #000000 !important; background: #000000 !important; background-gradient-direction: none !important;');
                panel.remove_style_class_name('tahoe-ink-dark');
                panel.add_style_class_name('tahoe-ink-light');
            }
            if (bmsBg) {
                bmsBg.opacity = 0;
            }
        } else {
            if (panelBox) {
                panelBox.set_style('');
            }
            if (panel) {
                panel.set_style(_panelOwnStyle ?? '');
            }
            if (bmsBg) {
                bmsBg.opacity = 255;
            }
            if (panelBox) {
                panelBox.queue_redraw?.();
            }
            if (panel) {
                panel.queue_redraw?.();
            }
        }
        setRevealed(enable);
    } catch (_) {}
}





export function animateEnterFullscreen(win, startRect = null) {
    if (!win || win.window_type !== Meta.WindowType.NORMAL || win.is_destroyed?.())
        return;

    const actor = win.get_compositor_private();
    if (!actor) {
        try { win.make_fullscreen(); } catch (_) {}
        return;
    }

    const monIndex = win.get_monitor();
    const mon = Main.layoutManager.monitors[monIndex] || Main.layoutManager.primaryMonitor;
    const wa = Main.layoutManager.getWorkAreaForMonitor(monIndex);
    const currentRect = win.get_frame_rect();
    const candidate = startRect || win._macPreTileRect || win._macPreDragRect || {
        x: currentRect.x,
        y: currentRect.y,
        width: currentRect.width,
        height: currentRect.height,
    };
    const isWindowed = candidate.width >= 200 && candidate.height >= 150 &&
        (candidate.width < wa.width - 8 || candidate.height < wa.height - 8);
    if (isWindowed) {
        win._macFullscreenFromRect = { ...candidate };
    } else if (!win._macFullscreenFromRect) {
        win._macFullscreenFromRect = { ...candidate };
    }

    const fromRect = {
        x: currentRect.x,
        y: currentRect.y,
        width: currentRect.width,
        height: currentRect.height,
    };
    const targetRect = {
        x: mon.x,
        y: mon.y,
        width: mon.width,
        height: mon.height,
    };

    win._justMaximizedFromDrag = Date.now();
    try {
        win.make_fullscreen();
    } catch (_) {}

    try {
        const sx = Math.max(0.25, fromRect.width / Math.max(1, targetRect.width));
        const sy = Math.max(0.25, fromRect.height / Math.max(1, targetRect.height));
        actor.remove_all_transitions();
        actor.set_pivot_point(0, 0);
        actor.scale_x = sx;
        actor.scale_y = sy;
        actor.translation_x = fromRect.x - targetRect.x;
        actor.translation_y = fromRect.y - targetRect.y;
        actor.opacity = 255;
        actor.ease({
            scale_x: 1.0,
            scale_y: 1.0,
            translation_x: 0,
            translation_y: 0,
            duration: 240,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                try {
                    if (!actor.is_finalized?.()) {
                        actor.scale_x = 1.0;
                        actor.scale_y = 1.0;
                        actor.translation_x = 0;
                        actor.translation_y = 0;
                    }
                } catch (_) {}
            },
        });
    } catch (_) {
        try { actor.opacity = 255; } catch (_2) {}
    }
}

function _startMenubarDockUnfullscreenAnim(win) {
    _isUnfullscreenAnimating = true;
    // The desktop slides in with its own menu bar and Dock
    if (win._kiwi_slidesBack)
        return;

    const panelBox = _getPanelBox();
    const panelHeight = _getPanelHeight();
    if (panelBox) {
        panelBox.visible = true;
        _setPanelTrackFullscreen(false);
        _setPanelSolidDarkStyle(false);
        panelBox.remove_all_transitions();
        if (panelBox.translation_y !== 0 || !_panelRevealed) {
            panelBox.translation_y = -panelHeight;
            panelBox.ease({
                translation_y: 0,
                duration: 280,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        }
    }

    const dc = _getDockContainer();
    if (dc && typeof dc._animateIn === 'function') {
        try { dc._animateIn(0.28, 0); } catch (_) {}
    }
}

function _finishUnfullscreenTransition(win, onComplete = null, targetRect = null, animGen = null) {
    if (win && animGen !== null && win._macFsAnimGen !== animGen)
        return;
    _isUnfullscreenAnimating = false;
    if (win) {
        win._macExitingFullscreen = false;
        // The next full screen starts from wherever the window is by then
        win._macFullscreenFromRect = null;
        const actor = win.get_compositor_private();
        if (actor && !actor.is_finalized?.() && !Transition.isRunning(actor)) {
            actor.opacity = 255;
            actor.translation_x = 0;
            actor.translation_y = 0;
            actor.scale_x = 1.0;
            actor.scale_y = 1.0;
            actor.set_pivot_point(0, 0);
        }
    }

    const panelBox = _getPanelBox();
    if (panelBox) {
        panelBox.translation_y = 0;
        panelBox.visible = true;
    }
    _setPanelSolidDarkStyle(false);
    _setPanelTrackFullscreen(true);
    try { Main.layoutManager?._updateVisibility?.(); } catch (_) {}
    _panelRevealed = false;
    _panelHiding = false;

    if (typeof onComplete === 'function') {
        try { onComplete(targetRect); } catch (_) {}
    }

    _queueRecomputeFullscreen();
}
function _executeUnfullscreenShrinkAnimation(win, actor, fsRect, targetRect, callUnmakeFullscreen, onComplete = null) {
    _startMenubarDockUnfullscreenAnim(win);
    const animGen = (win._macFsAnimGen = (win._macFsAnimGen || 0) + 1);

    if (callUnmakeFullscreen) {
        try {
            win.unmake_fullscreen();
            if (win.is_maximized())
                win.unmaximize();
        } catch (_) {}
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            try {
                if (!win.is_destroyed?.()) {
                    if (win.is_maximized()) win.unmaximize();
                    win.move_resize_frame(true, targetRect.x, targetRect.y, targetRect.width, targetRect.height);
                }
            } catch (_) {}
            return GLib.SOURCE_REMOVE;
        });
    }

    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 380, () => {
        if (win._macFsAnimGen !== animGen)
            return GLib.SOURCE_REMOVE;
        if (_isUnfullscreenAnimating) {
            _finishUnfullscreenTransition(win, onComplete, targetRect, animGen);
        }
        return GLib.SOURCE_REMOVE;
    });

    // The picture of the window is moved by fullscreenTransition
    if (Transition.isEnabled())
        return;

    try {
        const scaleX = fsRect.width / Math.max(1, targetRect.width);
        const scaleY = fsRect.height / Math.max(1, targetRect.height);
        actor.remove_all_transitions();
        actor.set_pivot_point(0, 0);
        actor.scale_x = scaleX;
        actor.scale_y = scaleY;
        actor.translation_x = fsRect.x - targetRect.x;
        actor.translation_y = fsRect.y - targetRect.y;
        actor.opacity = 255;
        actor.ease({
            scale_x: 1.0,
            scale_y: 1.0,
            translation_x: 0,
            translation_y: 0,
            duration: 240,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                try {
                    if (!actor.is_finalized?.()) {
                        actor.set_pivot_point(0, 0);
                        actor.scale_x = 1.0;
                        actor.scale_y = 1.0;
                        actor.translation_x = 0;
                        actor.translation_y = 0;
                    }
                } catch (_) {}
                _finishUnfullscreenTransition(win, onComplete, targetRect, animGen);
            },
        });
    } catch (_) {
        _finishUnfullscreenTransition(win, onComplete, targetRect, animGen);
    }
}

export function animateExitFullscreen(win, onComplete = null, targetRectOverride = null) {
    if (!win || win.window_type !== Meta.WindowType.NORMAL)
        return;
    if (win._macExitingFullscreen)
        return;

    const actor = win.get_compositor_private();
    if (!actor) {
        try {
            win.unmake_fullscreen();
            win.unmaximize();
        } catch (_) {}
        if (typeof onComplete === 'function') onComplete();
        return;
    }

    win._macExitingFullscreen = true;
    _restoreShrunkActors(false);

    const fsRect = win.get_frame_rect();
    const monIndex = win.get_monitor();
    const mon = Main.layoutManager.monitors[monIndex] || Main.layoutManager.primaryMonitor;
    const wa = Main.layoutManager.getWorkAreaForMonitor(monIndex);

    let targetRect = targetRectOverride || win._macFullscreenFromRect;
    const isTooLarge = targetRect && targetRect.width >= wa.width - 8 && targetRect.height >= wa.height - 8;
    if (!targetRect || targetRect.width < 200 || targetRect.height < 150 || (!targetRectOverride && isTooLarge)) {
        const defaultW = Math.min(1280, Math.round(mon.width * 0.75));
        const defaultH = Math.min(800, Math.round(mon.height * 0.75));
        targetRect = {
            x: Math.round(mon.x + (mon.width - defaultW) / 2),
            y: Math.round(wa.y + Math.max(20, (wa.height - defaultH) / 2)),
            width: defaultW,
            height: defaultH,
        };
    }

    _executeUnfullscreenShrinkAnimation(win, actor, fsRect, targetRect, true, onComplete);
}

function _animateUnfullscreenFromSizeChange(win, actor, oldFrameRect) {
    if (!win || !actor) return;

    win._macExitingFullscreen = true;
    _restoreShrunkActors(false);

    const monIndex = win.get_monitor();
    const mon = Main.layoutManager.monitors[monIndex] || Main.layoutManager.primaryMonitor;
    const wa = Main.layoutManager.getWorkAreaForMonitor(monIndex);

    const fsRect = (oldFrameRect && oldFrameRect.width >= 200 && oldFrameRect.height >= 150)
        ? { x: oldFrameRect.x, y: oldFrameRect.y, width: oldFrameRect.width, height: oldFrameRect.height }
        : { x: mon.x, y: mon.y, width: mon.width, height: mon.height };

    const saved = win._macFullscreenFromRect;
    const savedValid = saved && saved.width >= 200 && saved.height >= 150 &&
        (saved.width < wa.width - 8 || saved.height < wa.height - 8);
    let targetRect = savedValid ? { ...saved } : win.get_frame_rect();
    const curTooLarge = targetRect && targetRect.width >= wa.width - 8 && targetRect.height >= wa.height - 8;
    if (!targetRect || targetRect.width < 200 || targetRect.height < 150 || curTooLarge) {
        const defaultW = Math.min(1280, Math.round(mon.width * 0.75));
        const defaultH = Math.min(800, Math.round(mon.height * 0.75));
        targetRect = {
            x: Math.round(mon.x + (mon.width - defaultW) / 2),
            y: Math.round(wa.y + Math.max(20, (wa.height - defaultH) / 2)),
            width: defaultW,
            height: defaultH,
        };
    }
    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        try {
            if (!win.is_destroyed?.()) {
                if (win.is_maximized()) win.unmaximize();
                win.move_resize_frame(true, targetRect.x, targetRect.y, targetRect.width, targetRect.height);
            }
        } catch (_) {}
        return GLib.SOURCE_REMOVE;
    });

    _executeUnfullscreenShrinkAnimation(win, actor, fsRect, targetRect, false, null);
}

let _dragLeftMenubar = false;

function _onGrabOpBegin(_display, window, op) {
    if (!_enabled || !window || window.window_type !== Meta.WindowType.NORMAL)
        return;

    if (!MOVING_GRAB_OPS.includes(op)) {
        window._macSequoiaTiled = false;
        window._macPreTileRect = null;
        return;
    }

    _restoreShrunkActors(false);
    _setPanelSolidDarkStyle(false);

    const startedFullscreen = window.is_fullscreen() && !window._macExitingFullscreen;
    _dragLeftMenubar = !startedFullscreen;

    if (startedFullscreen) {
        window._macExitingFullscreen = true;
        const monIndex = window.get_monitor();
        const mon = Main.layoutManager.monitors[monIndex] || Main.layoutManager.primaryMonitor;
        const wa = Main.layoutManager.getWorkAreaForMonitor(monIndex);
        let targetRect = window._macFullscreenFromRect;
        const isTooLarge = targetRect && targetRect.width >= wa.width - 8 && targetRect.height >= wa.height - 8;
        if (!targetRect || targetRect.width < 200 || targetRect.height < 150 || isTooLarge) {
            const defaultW = Math.min(1280, Math.round(mon.width * 0.75));
            const defaultH = Math.min(800, Math.round(mon.height * 0.75));
            targetRect = { width: defaultW, height: defaultH };
        }
        const [px, py] = global.get_pointer();
        const tx = Math.max(wa.x, Math.min(wa.x + wa.width - targetRect.width, Math.round(px - targetRect.width / 2)));
        const ty = Math.max(wa.y, Math.round(py - 16));
        GLib.idle_add(GLib.PRIORITY_HIGH, () => {
            try {
                if (!window || window.is_destroyed?.())
                    return GLib.SOURCE_REMOVE;
                if (window.is_fullscreen())
                    window.unmake_fullscreen();
                if (window.is_maximized())
                    window.unmaximize();
                window.move_resize_frame(true, tx, ty, targetRect.width, targetRect.height);
            } catch (_) {}
            try {
                if (window)
                    window._macExitingFullscreen = false;
            } catch (_) {}
            return GLib.SOURCE_REMOVE;
        });
    }

    _draggingWindow = window;
    if (!startedFullscreen && !window._macSequoiaTiled && !window.is_maximized()) {
        const r = window.get_frame_rect?.();
        if (r && r.width >= 200 && r.height >= 150) {
            window._macPreDragRect = { x: r.x, y: r.y, width: r.width, height: r.height };
        }
    }
    _snapWindow = null;
    _snapTileZone = null;
    _snapTileRect = null;
    const [dragStartPx, dragStartPy] = global.get_pointer();

    if (_dragPollTimer) {
        GLib.Source.remove(_dragPollTimer);
        _dragPollTimer = null;
    }

    _dragPollTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 24, () => {
        if (!_enabled || !_draggingWindow) {
            _dragPollTimer = null;
            return GLib.SOURCE_REMOVE;
        }

        try {
            const [px, py] = global.get_pointer();
            const monitor = _draggingWindow.get_monitor();
            const wa = Main.layoutManager.getWorkAreaForMonitor(monitor);
            if (_draggingWindow._macSequoiaTiled && _draggingWindow._macPreTileRect &&
                Math.hypot(px - dragStartPx, py - dragStartPy) > 10) {
                const pre = _draggingWindow._macPreTileRect;
                const fromRect = _draggingWindow.get_frame_rect?.();
                _draggingWindow._macSequoiaTiled = false;
                _draggingWindow._macPreTileRect = null;
                const tx = Math.max(wa.x, Math.min(wa.x + wa.width - pre.width, Math.round(px - pre.width / 2)));
                const ty = Math.max(wa.y, Math.min(wa.y + wa.height - pre.height, Math.round(py - 18)));
                try {
                    _draggingWindow.move_resize_frame(true, tx, ty, pre.width, pre.height);
                    _animateWindowFrameMorph(_draggingWindow, fromRect, { x: tx, y: ty, width: pre.width, height: pre.height }, 200);
                } catch (_) {}
            }
            const menubarBottom = wa.y;

            if (!_dragLeftMenubar && py > menubarBottom + 24) {
                _dragLeftMenubar = true;
            }

            const isNearMenubar = _dragLeftMenubar && !_draggingWindow._macExitingFullscreen && (frame.y <= menubarBottom + 14 || py <= menubarBottom + 16) && py >= 0;
            const zone = _detectSequoiaTileZone(px, py, wa, isNearMenubar);

            if (zone === 'fill') {
                if (_snapTileZone !== 'fill' || !_showingTilePreview) {
                    _snapTileZone = 'fill';
                    _snapTileRect = null;
                    _showingTilePreview = true;
                    _snapWindow = _draggingWindow;
                    try {
                        _showSequoiaPreview({ x: wa.x + 8, y: wa.y + 8, w: wa.width - 16, h: wa.height - 16 });
                    } catch (_) {}
                }
            } else if (zone) {
                const rect = _computeSequoiaTileRect(zone, wa);
                if (rect && (_snapTileZone !== zone || !_showingTilePreview)) {
                    _snapTileZone = zone;
                    _snapTileRect = rect;
                    _showingTilePreview = true;
                    _snapWindow = _draggingWindow;
                    _showSequoiaPreview(rect);
                }
            } else if (_showingTilePreview) {
                _showingTilePreview = false;
                _snapWindow = null;
                _snapTileZone = null;
                _snapTileRect = null;
                _hideSequoiaPreview();
                try {
                    Main.wm._hideTilePreview();
                } catch (_) {}
            }
        } catch (_) {}

        return GLib.SOURCE_CONTINUE;
    });
}

function _onGrabOpEnd(_display, window, _op) {
    _lastDragEndTime = Date.now();

    if (_dragPollTimer) {
        GLib.Source.remove(_dragPollTimer);
        _dragPollTimer = null;
    }

    if (_showingTilePreview) {
        _showingTilePreview = false;
        _hideSequoiaPreview();
        try {
            Main.wm._hideTilePreview();
        } catch (_) {}

        const targetWin = _snapWindow || window || _draggingWindow;
        const zone = _snapTileZone;
        if (targetWin && targetWin.window_type === Meta.WindowType.NORMAL && !targetWin.is_destroyed?.()) {
            targetWin._macPreDragRect = null;
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                try {
                    if (targetWin.is_destroyed?.()) return GLib.SOURCE_REMOVE;
                    if (zone === 'fill') {
                        fillDesktop(targetWin);
                    } else if (zone) {
                        _applySequoiaTile(targetWin, zone);
                    }
                } catch (_) {}
                return GLib.SOURCE_REMOVE;
            });
        }
    } else if (window && !window.is_destroyed?.()) {
        window._macPreDragRect = null;
    }

    _draggingWindow = null;
    _snapWindow = null;
    _snapTileZone = null;
    _snapTileRect = null;
}





function _onSizeChange(_wm, actor, whichChange, oldFrameRect) {
    if (!_enabled || !actor) return;
    const win = actor.meta_window;
    if (!win || win.window_type !== Meta.WindowType.NORMAL) return;

    if (whichChange === Meta.SizeChange.FULLSCREEN) {
        if (!win._macFullscreenFromRect && oldFrameRect && oldFrameRect.width >= 200 && oldFrameRect.height >= 150) {
            win._macFullscreenFromRect = {
                x: oldFrameRect.x,
                y: oldFrameRect.y,
                width: oldFrameRect.width,
                height: oldFrameRect.height,
            };
        }
        _queueRecomputeFullscreen();
        return;
    }

    if (whichChange === Meta.SizeChange.UNFULLSCREEN) {
        if (win._macExitingFullscreen) {
            return;
        }
        _animateUnfullscreenFromSizeChange(win, actor, oldFrameRect);
        return;
    }

    if (win._macExitingFullscreen) {
        return;
    }

    try {
        actor.remove_all_transitions();
        actor.translation_y = 0;
        actor.scale_y = 1.0;
        _shrunkActors.delete(actor);
    } catch (_) {}

    if (whichChange === Meta.SizeChange.UNMAXIMIZE) {
        win._macFill = false;
        _restoreShrunkActors(false);
        _queueRecomputeFullscreen();
        return;
    }

    if (whichChange === Meta.SizeChange.MAXIMIZE) {
        _restoreShrunkActors(false);
        _queueRecomputeFullscreen();
        return;
    }

    _queueRecomputeFullscreen();
}




function _cancelPanelHide() {
    if (_panelHideTimer) {
        GLib.Source.remove(_panelHideTimer);
        _panelHideTimer = null;
    }
}

function _cancelDockHide() {
    if (_dockHideTimer) {
        GLib.Source.remove(_dockHideTimer);
        _dockHideTimer = null;
    }
}

function _startFullscreenWatcher() {
    if (_fullscreenWatcherTimer) return;

    _fullscreenWatcherTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 30, () => {
        if (!_enabled || !_hasFullscreen) {
            _fullscreenWatcherTimer = null;
            _fsDragState = null;
            return GLib.SOURCE_REMOVE;
        }

        try {
            if (_installerOwnsFullscreen()) {
                _fsDragState = null;
                return GLib.SOURCE_CONTINUE;
            }
            const [px, py, mask] = global.get_pointer();
            const isLmbDown = (mask & Clutter.ModifierType.BUTTON1_MASK) !== 0;
            const primaryMonitor = Main.layoutManager.primaryMonitor;
            const panelHeight = _getPanelHeight();


            if (isLmbDown) {
                if (!_fsDragState) {

                    const maxHeaderY = (_panelRevealed ? panelHeight : 0) + 75;
                    if (py >= 0 && py <= maxHeaderY) {
                        _fsDragState = {
                            startX: px,
                            startY: py,
                            isDragging: false,
                            win: null,
                            offsetX: 0,
                            offsetY: 0,
                        };
                    }
                } else if (!_fsDragState.isDragging) {
                    const dy = py - _fsDragState.startY;
                    const dx = px - _fsDragState.startX;

                    if (dy > 12 || Math.hypot(dx, dy) > 16) {
                        const ws = global.workspace_manager?.get_active_workspace();
                        let win = global.display.focus_window;
                        if (!win || !win.is_fullscreen() || win.window_type !== Meta.WindowType.NORMAL) {
                            win = ws?.list_windows?.().find(w => !w.minimized && w.is_fullscreen() && w.window_type === Meta.WindowType.NORMAL);
                        }
                        if (win && win.is_fullscreen() && !win._macExitingFullscreen) {
                            _fsDragState.isDragging = true;
                            _fsDragState.win = win;


                            _restoreShrunkActors(false);
                            _cancelPanelHide();
                            _cancelDockHide();

                            const mon = Main.layoutManager.monitors[win.get_monitor()] || primaryMonitor;
                            const wa = Main.layoutManager.getWorkAreaForMonitor(mon.index);
                            const saved = win._macFullscreenFromRect;
                            const hasWindowedSaved = saved && saved.width >= 300 && saved.height >= 200 &&
                                (saved.width < wa.width - 8 || saved.height < wa.height - 8);
                            const targetW = hasWindowedSaved ? saved.width : Math.min(1280, Math.round(mon.width * 0.75));
                            const targetH = hasWindowedSaved ? saved.height : Math.min(800, Math.round(mon.height * 0.75));
                            const targetX = Math.max(mon.x, Math.min(px - Math.round(targetW / 2), mon.x + mon.width - targetW));
                            const targetY = Math.max(wa.y + 8, py - 24);
                            const dragTargetRect = { x: targetX, y: targetY, width: targetW, height: targetH };

                            _fsDragState.offsetX = Math.round(targetW / 2);
                            _fsDragState.offsetY = 24;

                            animateExitFullscreen(win, (rect) => {
                                if (_fsDragState && _fsDragState.win === win) {
                                    const frame = rect || win.get_frame_rect();
                                    _fsDragState.offsetX = Math.min(Math.max(px - frame.x, 60), Math.max(frame.width - 60, 60));
                                    _fsDragState.offsetY = 24;
                                }
                            }, dragTargetRect);
                        } else {
                            _fsDragState = null;
                        }
                    }
                } else if (_fsDragState.isDragging && _fsDragState.win) {

                    const targetX = px - _fsDragState.offsetX;
                    const targetY = py - _fsDragState.offsetY;
                    try { _fsDragState.win.move_frame(true, targetX, targetY); } catch (_) {}
                }
            } else {
                if (_fsDragState) {
                    if (_fsDragState.isDragging && _fsDragState.win) {
                        const win = _fsDragState.win;
                        const wa = Main.layoutManager.getWorkAreaForMonitor(primaryMonitor.index);
                        const menubarBottom = wa.y;
                        const snapY = (_fsDragState.startY <= panelHeight)
                            ? Math.max(16, Math.round(menubarBottom * 0.6))
                            : menubarBottom + 16;

                        if (py <= snapY && py >= 0) {
                            fillDesktop(win);
                        }
                        _queueRecomputeFullscreen();
                    }
                    _fsDragState = null;
                }
            }


            if (!_fsDragState?.isDragging) {
                if (py <= 2 && !_panelRevealed && (Date.now() - _lastDragEndTime > 300)) {
                    _showPanelAnimated();
                }
                if (py >= primaryMonitor.y + primaryMonitor.height - 3 && !_dockRevealed) {
                    _showDockAnimated();
                }
            }


            if (_panelRevealed && (!_fsDragState || !_fsDragState.isDragging)) {
                if (py <= panelHeight + 8) {
                    _cancelPanelHide();
                } else if (!_isAnyPanelMenuOpen() && !_panelHideTimer) {
                    _panelHideTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, LEAVE_DEBOUNCE_MS, () => {
                        _panelHideTimer = null;
                        if (!_enabled) return GLib.SOURCE_REMOVE;
                        const [, currY] = global.get_pointer();
                        if (currY > panelHeight + 8 && !_isAnyPanelMenuOpen()) {
                            _hidePanelAnimated();
                        }
                        return GLib.SOURCE_REMOVE;
                    });
                }
            }


            if (_dockRevealed && (!_fsDragState || !_fsDragState.isDragging)) {
                const dockHeight = 95;
                const dockTop = primaryMonitor.y + primaryMonitor.height - dockHeight - 20;
                if (py >= dockTop) {
                    _cancelDockHide();
                } else if (!_isAnyDockPopupOpen() && !_dockHideTimer) {
                    _dockHideTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, LEAVE_DEBOUNCE_MS, () => {
                        _dockHideTimer = null;
                        if (!_enabled) return GLib.SOURCE_REMOVE;
                        const [, currY] = global.get_pointer();
                        if (currY < dockTop && !_isAnyDockPopupOpen()) {
                            _hideDockAnimated();
                        }
                        return GLib.SOURCE_REMOVE;
                    });
                }
            }
        } catch (_) {}

        return GLib.SOURCE_CONTINUE;
    });
}

function _showPanelAnimated() {
    if (_installerOwnsFullscreen()) return;
    if (!_enabled) return;
    if (_panelRevealed && !_panelHiding) return;
    const panelBox = _getPanelBox();
    if (!panelBox) return;

    _cancelPanelHide();
    _panelHiding = false;
    _setPanelTrackFullscreen(false);
    panelBox.visible = true;
    _panelRevealed = true;


    _setPanelSolidDarkStyle(true);

    const h = _getPanelHeight();
    const primaryMonitor = Main.layoutManager.primaryMonitor;
    const monH = primaryMonitor?.height || 1080;

    panelBox.remove_all_transitions();
    if (panelBox.translation_y === 0 && !_panelHiding) {
        panelBox.translation_y = -h;
    }
    panelBox.ease({
        translation_y: 0,
        duration: PANEL_ANIM_MS,
        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        onComplete: () => {
            panelBox.translation_y = 0;
        },
    });


    const targetActors = _getFullscreenActors(primaryMonitor.index);
    for (const actor of targetActors) {
        try {
            actor.remove_all_transitions();
            actor.set_pivot_point(0, 0);
            actor.ease({
                translation_y: h,
                scale_y: (monH - h) / monH,
                duration: PANEL_ANIM_MS,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
            _shrunkActors.add(actor);
        } catch (_) {}
    }
}

function _hidePanelAnimated() {
    if (!_enabled || !_panelRevealed || _panelHiding) return;
    const panelBox = _getPanelBox();
    if (!panelBox) return;

    _cancelPanelHide();
    _panelHiding = true;

    const h = _getPanelHeight();
    panelBox.remove_all_transitions();
    panelBox.ease({
        translation_y: -h,
        duration: PANEL_ANIM_MS,
        mode: Clutter.AnimationMode.EASE_IN_QUAD,
        onComplete: () => {
            _panelRevealed = false;
            _panelHiding = false;
            panelBox.translation_y = 0;
            _setPanelSolidDarkStyle(false);
            _setPanelTrackFullscreen(true);
            Main.layoutManager?._updateVisibility?.();
        },
    });


    _restoreShrunkActors(true);
}

function _showDockAnimated() {
    if (_installerOwnsFullscreen()) return;
    if (!_enabled || _dockRevealed) return;
    const dc = _getDockContainer();
    if (!dc) return;

    _cancelDockHide();
    _dockRevealed = true;
    try {
        if (typeof dc._animateIn === 'function')
            dc._animateIn(DOCK_ANIM_MS, 0);
    } catch (_) {}
}

function _hideDockAnimated() {
    if (!_enabled) return;
    const dc = _getDockContainer();
    if (!dc) return;

    _cancelDockHide();
    try {
        if (typeof dc._animateOut === 'function')
            dc._animateOut(DOCK_ANIM_MS, 0);
    } catch (_) {}
    _dockRevealed = false;
}





function _createEdgeTriggers() {
    _destroyEdgeTriggers();

    const monitor = Main.layoutManager.primaryMonitor;
    if (!monitor) return;


    _topTriggerActor = new Clutter.Actor({
        name: 'mac-top-edge-hover',
        reactive: true,
        x: monitor.x,
        y: monitor.y,
        width: monitor.width,
        height: EDGE_TRIGGER_PX,
        opacity: 0,
    });
    _topTriggerActor.connect('enter-event', () => {
        if (_hasFullscreen && (Date.now() - _lastDragEndTime > 300))
            _showPanelAnimated();
    });


    _bottomTriggerActor = new Clutter.Actor({
        name: 'mac-bottom-edge-hover',
        reactive: true,
        x: monitor.x,
        y: monitor.y + monitor.height - EDGE_TRIGGER_PX,
        width: monitor.width,
        height: EDGE_TRIGGER_PX,
        opacity: 0,
    });
    _bottomTriggerActor.connect('enter-event', () => {
        if (_hasFullscreen)
            _showDockAnimated();
    });

    try {
        Main.layoutManager.addChrome(_topTriggerActor, { affectsStruts: false, trackFullscreen: false });
        Main.layoutManager.addChrome(_bottomTriggerActor, { affectsStruts: false, trackFullscreen: false });
    } catch (_) {}
}

function _destroyEdgeTriggers() {
    if (_topTriggerActor) {
        try { Main.layoutManager.removeChrome(_topTriggerActor); } catch (_) {}
        try { _topTriggerActor.destroy(); } catch (_) {}
        _topTriggerActor = null;
    }
    if (_bottomTriggerActor) {
        try { Main.layoutManager.removeChrome(_bottomTriggerActor); } catch (_) {}
        try { _bottomTriggerActor.destroy(); } catch (_) {}
        _bottomTriggerActor = null;
    }
}

function _queueRecomputeFullscreen() {
    if (_recomputeIdleId) return;
    _recomputeIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        _recomputeIdleId = null;
        if (!_enabled) return GLib.SOURCE_REMOVE;
        _recomputeFullscreen();
        return GLib.SOURCE_REMOVE;
    });
}

// The bar keeps its place among the struts while it slides in over a full-screen
// window; read from where it is drawn, it gave the space to every window behind
function _holdPanelStrut(hold) {
    const box = _getPanelBox();
    if (!box)
        return;
    delete box.get_transformed_position;
    if (hold) {
        box.get_transformed_position = function () {
            const [x, y] = Object.getPrototypeOf(this).get_transformed_position.call(this);
            return [x, y - this.translation_y];
        };
    }
}

function _activeSpaceIsFullscreen() {
    const ws = global.workspace_manager?.get_active_workspace();
    return !!ws?.list_windows().some(w => !w.minimized && w.is_fullscreen() &&
        w.window_type === Meta.WindowType.NORMAL && w.get_monitor() === Main.layoutManager.primaryIndex);
}

// A full-screen space has no menu bar: it comes and goes with Mission Control
function _followMissionControl() {
    if (!Main.overview.visible)
        return;
    const shown = _activeSpaceIsFullscreen()
        ? Math.min(1, Main.overview._overview.controls._stateAdjustment.value) : 1;
    _getPanelBox().opacity = Math.round(255 * shown);
}

function _recomputeFullscreen() {
    let hasFS = false;
    try {
        hasFS = _activeSpaceIsFullscreen();
        if (!hasFS) {
            hasFS = global.display.get_monitor_in_fullscreen(Main.layoutManager.primaryIndex);
        }
    } catch (_) {}

    _hasFullscreen = hasFS;

    if (hasFS) {
        if (_installerOwnsFullscreen()) {
            _destroyEdgeTriggers();
            _cancelPanelHide();
            _cancelDockHide();
            _restoreShrunkActors(false);
            _panelRevealed = false;
            _panelHiding = false;
            const panelBox = _getPanelBox();
            if (panelBox) {
                panelBox.remove_all_transitions();
                panelBox.translation_y = 0;
                panelBox.hide();
            }
            _setPanelSolidDarkStyle(false);
            _setPanelTrackFullscreen(true);
            return;
        }
        if (!_topTriggerActor || !_bottomTriggerActor)
            _createEdgeTriggers();
        _startFullscreenWatcher();


        // A fixed Dock follows the slide and hides by itself
        if (_dockRevealed)
            _hideDockAnimated();


        if (!Main.overview?.visible && !_isAnyPanelMenuOpen() && !_panelRevealed) {
            _cancelPanelHide();
            _panelHiding = false;
            _setPanelSolidDarkStyle(false);
            const panelBox = _getPanelBox();
            if (panelBox) {
                panelBox.remove_all_transitions();
                panelBox.translation_y = 0;
                panelBox.visible = false;
            }
            _setPanelTrackFullscreen(true);
            try { Main.layoutManager?._updateVisibility?.(); } catch (_) {}
        }


        for (const actor of _shrunkActors) {
            try {
                const win = actor.meta_window;
                if (!win || !win.is_fullscreen() || win.minimized) {
                    actor.remove_all_transitions();
                    actor.translation_y = 0;
                    actor.scale_y = 1.0;
                    _shrunkActors.delete(actor);
                }
            } catch (_) {
                _shrunkActors.delete(actor);
            }
        }
    } else {
        _destroyEdgeTriggers();
        _cancelPanelHide();
        _cancelDockHide();

        if (_fullscreenWatcherTimer) {
            GLib.Source.remove(_fullscreenWatcherTimer);
            _fullscreenWatcherTimer = null;
        }


        _restoreShrunkActors(false);

        if (!_isUnfullscreenAnimating) {
            const panelBox = _getPanelBox();
            if (panelBox) {
                panelBox.remove_all_transitions();
                panelBox.translation_y = 0;
                panelBox.visible = true;
            }
            _setPanelSolidDarkStyle(false);
            _setPanelTrackFullscreen(true);
            try { Main.layoutManager?._updateVisibility?.(); } catch (_) {}
            _panelRevealed = false;
            _panelHiding = false;

            _dockRevealed = false;
        }
    }
}





let _wmDbusImpl = null;
let _wmBusOwnerId = 0;

const WM_DBUS_XML = `
<node>
  <interface name="org.macw1y.WindowManager">
    <method name="ListRunningApps">
      <arg type="s" direction="out" name="apps_json"/>
    </method>
    <method name="ListMonitors">
      <arg type="s" direction="out" name="monitors_json"/>
    </method>
    <method name="TileFocusedWindow">
      <arg type="s" direction="in" name="action"/>
      <arg type="b" direction="out" name="ok"/>
    </method>
  </interface>
</node>`;

function _exportWmDbus() {
    if (_wmDbusImpl) return;
    try {
        const iface = Gio.DBusNodeInfo.new_for_xml(WM_DBUS_XML).interfaces[0];
        const service = {
            ListRunningApps() {
                const tracker = Shell.WindowTracker.get_default();
                const appMap = new Map();
                const windows = global.display?.get_tab_list?.(Meta.TabList.NORMAL, null) || [];
                for (const win of windows) {
                    if (!win || win.skip_taskbar) continue;
                    const app = tracker.get_window_app(win);
                    const id = app ? app.get_id() : (win.get_wm_class() || `pid-${win.get_pid()}`);
                    if (!id || id.includes('mac-force-quit')) continue;
                    const pid = win.get_pid();
                    let entry = appMap.get(id);
                    if (!entry) {
                        const info = app?.get_app_info?.();
                        const icon = info?.get_icon?.()?.to_string?.() || app?.get_icon?.()?.to_string?.() || 'application-x-executable';
                        entry = {
                            app_id: id,
                            name: app?.get_name?.() || win.get_wm_class() || win.get_title() || id,
                            icon_name: icon,
                            pids: [],
                            not_responding: false,
                        };
                        appMap.set(id, entry);
                    }
                    if (pid > 0 && !entry.pids.includes(pid))
                        entry.pids.push(pid);
                    if (win.is_client_decorated && typeof win.check_alive === 'function') {
                        // check_alive is async; skip blocking
                    }
                }
                return JSON.stringify(Array.from(appMap.values()));
            },
            ListMonitors() {
                const mons = Main.layoutManager?.monitors || [];
                const focusWin = global.display?.get_focus_window?.();
                const curIdx = focusWin ? focusWin.get_monitor() : (Main.layoutManager?.primaryIndex ?? 0);
                const out = mons.map((m, idx) => ({
                    index: idx,
                    name: m.connector || m.model || `Display ${idx + 1}`,
                    is_current: idx === curIdx,
                }));
                return JSON.stringify(out);
            },
            TileFocusedWindow(action) {
                if (action === 'menu') {
                    globalThis._macTileMenuAt = GLib.get_monotonic_time();
                    return true;
                }
                const win = global.display?.get_focus_window?.();
                if (!win || !action) return false;
                if (action === 'fullscreen') {
                    if (win.is_fullscreen()) win.unmake_fullscreen();
                    else win.make_fullscreen();
                    return true;
                }
                if (action === 'unfullscreen') {
                    if (win.is_fullscreen()) win.unmake_fullscreen();
                    return true;
                }
                if (action.startsWith('move-monitor:')) {
                    const idx = parseInt(action.split(':')[1], 10);
                    const count = Main.layoutManager?.monitors?.length ?? 0;
                    if (!Number.isNaN(idx) && idx >= 0 && idx < count) {
                        win.move_to_monitor(idx);
                        return true;
                    }
                    return false;
                }
                if (action.startsWith('arrange:'))
                    return arrangeWindows(win, action.slice('arrange:'.length));
                return _applySequoiaTile(win, action);
            },
        };
        _wmDbusImpl = Gio.DBusExportedObject.wrapJSObject(iface, service);
        _wmDbusImpl.export(Gio.DBus.session, '/org/macw1y/WindowManager');
        _wmBusOwnerId = Gio.bus_own_name_on_connection(
            Gio.DBus.session,
            'org.macw1y.WindowManager',
            Gio.BusNameOwnerFlags.REPLACE | Gio.BusNameOwnerFlags.ALLOW_REPLACEMENT,
            null,
            null
        );
    } catch (e) {
        console.warn(`[macW1Y] WM D-Bus export failed: ${e}`);
    }
}

function _unexportWmDbus() {
    if (_wmBusOwnerId) {
        try { Gio.bus_unown_name(_wmBusOwnerId); } catch (_) {}
        _wmBusOwnerId = 0;
    }
    if (_wmDbusImpl) {
        try { _wmDbusImpl.unexport(); } catch (_) {}
        _wmDbusImpl = null;
    }
}

export function enable() {
    if (_enabled) return;
    _enabled = true;
    if (Main.wm && typeof Main.wm._showTilePreview === 'function' && !_origShowTilePreview) {
        _origShowTilePreview = Main.wm._showTilePreview;
        Main.wm._showTilePreview = () => {
            try { Main.wm._hideTilePreview?.(); } catch (_) {}
        };
        try { Main.wm._hideTilePreview?.(); } catch (_) {}
    }
    globalThis._macWindowTile = (zone, win = null) => {
        const target = win || global.display?.get_focus_window?.();
        return _applySequoiaTile(target, zone);
    };
    _exportWmDbus();

    globalThis._macWindowManagement = {
        animateEnterFullscreen,
        animateExitFullscreen,
    };


    try {
        _signals.push([global.display, global.display.connect('grab-op-begin', _onGrabOpBegin)]);
        _signals.push([global.display, global.display.connect('grab-op-end', _onGrabOpEnd)]);
        _signals.push([global.display, global.display.connect('in-fullscreen-changed', () => _queueRecomputeFullscreen())]);
        _signals.push([global.display, global.display.connect('notify::focus-window', () => _queueRecomputeFullscreen())]);
        _signals.push([global.window_manager, global.window_manager.connect('size-change', _onSizeChange)]);
        _signals.push([global.workspace_manager, global.workspace_manager.connect('active-workspace-changed', () => _queueRecomputeFullscreen())]);
        _signals.push([Main.overview, Main.overview.connect('showing', () => {
            _cancelPanelHide();
            _cancelDockHide();
            _restoreShrunkActors(false);
            _setPanelSolidDarkStyle(false);
            const panelBox = _getPanelBox();
            if (panelBox) {
                panelBox.remove_all_transitions();
                panelBox.translation_y = 0;
            }
            _setPanelTrackFullscreen(false);
            if (panelBox)
                panelBox.visible = true;
            _followMissionControl();
        })]);
        const state = Main.overview._overview?.controls?._stateAdjustment;
        if (state)
            _signals.push([state, state.connect('notify::value', _followMissionControl)]);
        _signals.push([Main.overview, Main.overview.connect('hidden', () => {
            const panelBox = _getPanelBox();
            panelBox?.remove_all_transitions();
            if (_hasFullscreen && !_panelRevealed && panelBox)
                panelBox.visible = false;
            _setPanelTrackFullscreen(true);
            if (panelBox)
                panelBox.opacity = 255;
            _queueRecomputeFullscreen();
        })]);
        _signals.push([Main.layoutManager, Main.layoutManager.connect('monitors-changed', () => {
            if (_hasFullscreen)
                _createEdgeTriggers();
        })]);
    } catch (e) {
        console.warn(`[macWindowManagement] connect error: ${e}`);
    }

    _holdPanelStrut(true);
    _queueRecomputeFullscreen();
    _enableGlobalWindowCorners();
}

const _WINDOW_CORNER_RADIUS_PX = 14.0;
const _WINDOW_CORNER_DECL = `
uniform float buf_w;
uniform float buf_h;
uniform float frame_x;
uniform float frame_y;
uniform float frame_w;
uniform float frame_h;
uniform float corner_r;
`;
const _WINDOW_CORNER_BODY = `
vec2 uv = cogl_tex_coord_in[0].st;
if (corner_r > 0.5 && frame_w > 1.0 && frame_h > 1.0) {
    vec2 px = uv * vec2(buf_w + 3.0, buf_h + 3.0) - vec2(2.0);
    vec2 fMin = vec2(frame_x, frame_y);
    vec2 halfSize = vec2(frame_w, frame_h) * 0.5;
    vec2 p = px - (fMin + halfSize);
    float r = min(corner_r, min(halfSize.x, halfSize.y));
    vec2 q = abs(p) - halfSize + vec2(r);
    float dist = min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
    float step_px = max(length(vec2(dFdx(p.x), dFdy(p.y))) * 0.7071, 1.0);
    if (q.x > 0.0 && q.y > 0.0 && dist > -2.0 * step_px) {
        float inside = clamp(0.5 - dist / step_px, 0.0, 1.0);
        cogl_color_out *= inside;
    }
}
`;

function _createWindowCornerEffect() {
    if (Clutter.ShaderEffect.prototype.set_shader_source) {
        if (!globalThis.__macWindowCornerShaderClassV5) {
            const shaderSrc = `
                uniform sampler2D tex;
                ${_WINDOW_CORNER_DECL}
                void main() {
                    vec4 c = texture2D(tex, cogl_tex_coord_in[0].st);
                    ${_WINDOW_CORNER_BODY.replace(/cogl_color_out/g, 'c')}
                    cogl_color_out = c;
                }
            `;
            try {
                globalThis.__macWindowCornerShaderClassV5 = GObject.registerClass({
                    GTypeName: `MacGlobalWindowCornerEffectV5_${Date.now()}`,
                }, class extends Clutter.ShaderEffect {
                    constructor() {
                        super();
                        this.set_shader_source(shaderSrc);
                    }
                });
            } catch (_dupErr) {
                return null;
            }
        }
        return new globalThis.__macWindowCornerShaderClassV5();
    }
    const effect = Clutter.ShaderEffect.new_with_snippet(
        Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, _WINDOW_CORNER_DECL, _WINDOW_CORNER_BODY)
    );
    _smoothEffects.add(effect);
    _queueSmoothing();
    return effect;
}

// Clutter draws the result of an effect with the nearest pixel, which is right only
// at full size: in the overview the letters of scaled windows lost their strokes.
// The filter belongs to the pipeline, which Clutter makes anew when the window
// changes its size. Setting it on these occasions costs nothing per frame.
const _smoothEffects = new Set();
let _smoothId = 0;
let _smoothFor = [];

function _smoothNow() {
    const min = Main.overview.visible ? Cogl.PipelineFilter.LINEAR_MIPMAP_LINEAR : Cogl.PipelineFilter.LINEAR;
    for (const effect of _smoothEffects) {
        try {
            if (effect.get_actor())
                effect.get_pipeline()?.set_layer_filters(0, min, Cogl.PipelineFilter.LINEAR);
            else
                _smoothEffects.delete(effect);
        } catch (_) {
            _smoothEffects.delete(effect);
        }
    }
}

function _queueSmoothing() {
    if (_smoothId)
        return;
    // after the frame that makes the new pipeline
    _smoothId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 34, () => {
        _smoothId = 0;
        _smoothNow();
        return GLib.SOURCE_REMOVE;
    });
}

function _followOverview(on) {
    for (const id of _smoothFor)
        Main.overview.disconnect(id);
    _smoothFor = on ? ['showing', 'shown', 'hidden'].map(s => Main.overview.connect(s, () => {
        _smoothNow();
        _queueSmoothing();
    })) : [];
    if (!on && _smoothId) {
        GLib.source_remove(_smoothId);
        _smoothId = 0;
    }
}

const _cornerTrackedActors = new Map();
let _cornerWmSignals = [];

function _isCornerTargetWindow(win) {
    if (!win) return false;
    const wtype = win.get_window_type?.();
    if (wtype !== Meta.WindowType.NORMAL && wtype !== Meta.WindowType.DIALOG)
        return false;
    const appId = (win.get_gtk_application_id?.() || '').toLowerCase();
    const wmClass = (win.get_wm_class?.() || '').toLowerCase();
    if (appId === 'com.rastersoft.ding' || wmClass === 'com.rastersoft.ding')
        return false;
    return true;
}

function _setCornerFloatUniform(effect, name, value) {
    const v = new GObject.Value();
    v.init(GObject.TYPE_FLOAT);
    v.set_float(value);
    effect.set_uniform_value(name, v);
}

function _syncActorCornerEffect(actor) {
    const entry = _cornerTrackedActors.get(actor);
    if (!entry) return;
    const win = actor.meta_window;
    if (!win || !entry.effect) return;
    const isMax = (typeof win.is_maximized === 'function' && win.is_maximized()) ||
        (win.maximized_horizontally && win.maximized_vertically);
    const isFs = typeof win.is_fullscreen === 'function' && win.is_fullscreen();
    const isTiled = !!(win.get_tile_match?.());
    const buf = win.get_buffer_rect?.();
    const frm = win.get_frame_rect?.();
    if (!buf || !frm || buf.width <= 0 || buf.height <= 0 || frm.width <= 0 || frm.height <= 0)
        return;

    const r = (isMax || isFs || isTiled) ? 0.0 : _WINDOW_CORNER_RADIUS_PX;
    const e = entry.effect;
    try {
        _setCornerFloatUniform(e, 'buf_w', buf.width);
        _setCornerFloatUniform(e, 'buf_h', buf.height);
        _setCornerFloatUniform(e, 'frame_x', frm.x - buf.x);
        _setCornerFloatUniform(e, 'frame_y', frm.y - buf.y);
        _setCornerFloatUniform(e, 'frame_w', frm.width);
        _setCornerFloatUniform(e, 'frame_h', frm.height);
        _setCornerFloatUniform(e, 'corner_r', r);
    } catch (_) {}
    _queueSmoothing();
}

function _attachCornerEffect(actor) {
    if (!actor || _cornerTrackedActors.has(actor))
        return;
    const win = actor.meta_window;
    if (!_isCornerTargetWindow(win))
        return;
    let effect = null;
    try {
        effect = _createWindowCornerEffect();
        actor.add_effect_with_name('mac-global-window-corners', effect);
    } catch (e) {
        return;
    }
    const sigs = [];
    const sync = () => _syncActorCornerEffect(actor);
    try {
        sigs.push([actor, actor.connect('notify::allocation', sync)]);
        sigs.push([win, win.connect('notify::maximized-horizontally', sync)]);
        sigs.push([win, win.connect('notify::maximized-vertically', sync)]);
        sigs.push([win, win.connect('notify::fullscreen', sync)]);
        sigs.push([win, win.connect('size-changed', sync)]);
        sigs.push([actor, actor.connect('destroy', () => _detachCornerEffect(actor, true))]);
    } catch (_) {}
    _cornerTrackedActors.set(actor, { effect, sigs });
    sync();
}

function _detachCornerEffect(actor, isDestroying = false) {
    const entry = _cornerTrackedActors.get(actor);
    if (!entry) return;
    _cornerTrackedActors.delete(actor);
    for (const [obj, id] of entry.sigs) {
        try { obj.disconnect(id); } catch (_) {}
    }
    if (!isDestroying) {
        try {
            if (entry.effect && actor.get_effect?.('mac-global-window-corners') === entry.effect)
                actor.remove_effect(entry.effect);
        } catch (_) {}
    }
}

function _enableGlobalWindowCorners() {
    try {
        const actors = global.compositor?.get_window_actors?.() ?? global.get_window_actors?.() ?? [];
        for (const a of actors)
            _attachCornerEffect(a);
        _followOverview(true);
        _cornerWmSignals.push([global.window_manager, global.window_manager.connect('map', (_wm, actor) => {
            _attachCornerEffect(actor);
        })]);
        _cornerWmSignals.push([global.window_manager, global.window_manager.connect('size-change', (_wm, actor) => {
            _syncActorCornerEffect(actor);
        })]);
    } catch (e) {
        console.warn(`[macWindowManagement] global corners error: ${e}`);
    }
}

function _disableGlobalWindowCorners() {
    _followOverview(false);
    for (const [obj, id] of _cornerWmSignals) {
        try { obj.disconnect(id); } catch (_) {}
    }
    _cornerWmSignals = [];
    for (const actor of [..._cornerTrackedActors.keys()])
        _detachCornerEffect(actor);
}

export { _createWindowCornerEffect as createWindowCornerEffect, _setCornerFloatUniform as setCornerFloatUniform };

export function disable() {
    _enabled = false;
    _disableGlobalWindowCorners();

    _holdPanelStrut(false);
    if (globalThis._macWindowManagement) {
        delete globalThis._macWindowManagement;
    }

    if (_recomputeIdleId) {
        GLib.Source.remove(_recomputeIdleId);
        _recomputeIdleId = null;
    }
    if (_dragPollTimer) {
        GLib.Source.remove(_dragPollTimer);
        _dragPollTimer = null;
    }
    if (_fullscreenWatcherTimer) {
        GLib.Source.remove(_fullscreenWatcherTimer);
        _fullscreenWatcherTimer = null;
    }
    _cancelPanelHide();
    _cancelDockHide();

    if (_showingTilePreview) {
        _hideSequoiaPreview();
        try { Main.wm._hideTilePreview(); } catch (_) {}
        _showingTilePreview = false;
    }
    if (_origShowTilePreview && Main.wm) {
        Main.wm._showTilePreview = _origShowTilePreview;
        _origShowTilePreview = null;
    }

    _destroyEdgeTriggers();
    _restoreShrunkActors(false);
    _setPanelSolidDarkStyle(false);


    for (const [obj, id] of _signals) {
        try { obj.disconnect(id); } catch (_) {}
    }
    _signals = [];


    const panelBox = _getPanelBox();
    if (panelBox) {
        panelBox.remove_all_transitions();
        panelBox.translation_y = 0;
        panelBox.visible = true;
    }
    _setPanelTrackFullscreen(true);
    try { Main.layoutManager?._updateVisibility?.(); } catch (_) {}


    const dc = _getDockContainer();
    if (dc && typeof dc._animateIn === 'function') {
        try { dc._animateIn(0.3, 0.1); } catch (_) {}
    }

    _draggingWindow = null;
    _snapWindow = null;
    _snapTileZone = null;
    _snapTileRect = null;
    if (_tilePreviewActor) {
        try { _tilePreviewActor.destroy(); } catch (_) {}
        _tilePreviewActor = null;
    }
    delete globalThis._macWindowTile;
    _unexportWmDbus();
    _hasFullscreen = false;
    _isUnfullscreenAnimating = false;
    _panelRevealed = false;
    _panelHiding = false;
    _dockRevealed = false;
    _fsDragState = null;
}
