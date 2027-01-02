// SPDX-License-Identifier: GPL-3.0-or-later
// macOS full screen: the window grows out of its place while the desktop
// slides aside, in one movement. Replaces the stock resize cross-fade, which
// stretched two copies of the window and only then moved the workspace.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { adjustAnimationTime } from 'resource:///org/gnome/shell/misc/animationUtils.js';
import { createWindowCornerEffect, setCornerFloatUniform } from './macWindowManagement.js';

// Measured frame by frame on recordings of macOS 26 and 27. Spaces move on an
// overdamped spring (rates 8 and 31 per second), Mission Control on a critical
// one (23); each curve is within 1 % of its spring.
export const TRANSITION_MS = 650;
const SPACE_CURVE = [0.188, 0.238, 0.08, 1.0];
const OVERVIEW_MS = 300;
const OVERVIEW_CURVE = [0.229, 0.18, 0.156, 0.988];
const CLIENT_WAIT_MS = 450;
const CORNER_PX = 20;
const SNAPSHOT_FADE_MS = 160;
const LATE_CLIENT_MS = 300;

const _transitions = new Map();
let _spaces = null;
let _origPrepare = null;
let _sizeChangedId = 0;
let _origAnimateSwitch = null;
let _origStateEase = null;

const lerp = (a, b, t) => a + (b - a) * t;

export function applyCurve(timeline) {
    _setCurve(timeline, SPACE_CURVE);
}

function _setCurve(timeline, [x1, y1, x2, y2]) {
    timeline.set_cubic_bezier_progress(
        new Graphene.Point({ x: x1, y: y1 }), new Graphene.Point({ x: x2, y: y2 }));
}

export function isEnabled() {
    return !!_origPrepare;
}

export function isRunning(actor) {
    return _transitions.has(actor);
}

// The running workspace slide takes the duration and curve of the window
export function tuneWorkspaceSlide() {
    for (const group of Main.wm._workspaceAnimation?._switchData?.monitors ?? []) {
        const slide = group.get_transition('progress');
        if (!slide)
            continue;
        slide.set_duration(adjustAnimationTime(TRANSITION_MS));
        applyCurve(slide);
    }
}

function _slideClones(actor) {
    const clones = [];
    for (const group of Main.wm._workspaceAnimation?._switchData?.monitors ?? []) {
        for (const part of [...group.get_children(), ...group._workspaceGroups]) {
            for (const record of part._windowRecords ?? []) {
                if (record.windowActor === actor)
                    clones.push(record.clone);
            }
        }
    }
    return clones;
}

function _settled(info) {
    const { win, entering } = info;
    if (win.is_fullscreen() !== entering)
        return false;
    const frame = win.get_frame_rect();
    if (entering) {
        const monitor = Main.layoutManager.monitors[win.get_monitor()];
        return !monitor || (frame.width >= monitor.width && frame.height >= monitor.height);
    }
    return !win.is_maximized() &&
        (frame.width !== info.picture.width || frame.height !== info.picture.height);
}

function _finish(actor) {
    const info = _transitions.get(actor);
    if (!info)
        return;
    _transitions.delete(actor);
    if (info.waitId)
        GLib.Source.remove(info.waitId);
    info.timeline?.stop();
    if (!info.destroyed) {
        actor.disconnect(info.destroyId);
        if (info.frozen)
            actor.thaw();
        actor.opacity = 255;
        for (const clone of _slideClones(actor))
            clone.opacity = 255;
        while (info.pending-- > 0)
            global.window_manager.completed_size_change(actor);
    }
    info.overlay?.destroy();
}

function _layout(info, t) {
    const { win, from, overlay, clip, snapshot, live, corners } = info;
    // The movement does not wait for the application to redraw itself: until
    // it has, the picture of its old look is shown
    const now = GLib.get_monotonic_time() / 1000;
    if (!info.settledAt && _settled(info))
        info.settledAt = now;
    // Read every frame: a drag can still be moving the window
    const to = (info.entering && Main.layoutManager.monitors[win.get_monitor()]) || win.get_frame_rect();
    const x = Math.round(lerp(from.x, to.x, t));
    const y = Math.round(lerp(from.y, to.y, t));
    const w = Math.max(1, Math.round(lerp(from.width, to.width, t)));
    const h = Math.max(1, Math.round(lerp(from.height, to.height, t)));
    overlay.set_position(x, y);
    overlay.set_size(w, h);
    clip.set_size(w, h);

    // Both pictures keep their proportions and are cropped, never squeezed
    const s = Math.max(w / info.picture.width, h / info.picture.height);
    snapshot.set_scale(s, s);
    const l = Math.max(w / Math.max(1, to.width), h / Math.max(1, to.height));
    const buffer = win.get_buffer_rect();
    live.set_scale(l, l);
    live.set_position((buffer.x - to.x) * l, (buffer.y - to.y) * l);
    live.visible = !!info.settledAt;
    const faded = info.settledAt ? Math.min(1, (now - info.settledAt) / SNAPSHOT_FADE_MS) : 0;
    snapshot.opacity = Math.round(255 * (1 - faded));
    info.faded = faded >= 1;

    if (corners) {
        const r = CORNER_PX * (info.entering ? 1 - t : t);
        setCornerFloatUniform(corners, 'buf_w', w);
        setCornerFloatUniform(corners, 'buf_h', h);
        setCornerFloatUniform(corners, 'frame_x', 0);
        setCornerFloatUniform(corners, 'frame_y', 0);
        setCornerFloatUniform(corners, 'frame_w', w);
        setCornerFloatUniform(corners, 'frame_h', h);
        setCornerFloatUniform(corners, 'corner_r', r);
    }
}

function _run(actor) {
    const info = _transitions.get(actor);
    if (!info || info.timeline)
        return;
    if (info.waitId) {
        GLib.Source.remove(info.waitId);
        info.waitId = 0;
    }
    const { win, entering, from } = info;
    try {
        actor.thaw();
        info.frozen = false;

        info.overlay = new St.Widget({ name: 'mac-fullscreen-transition', reactive: false });
        info.clip = new Clutter.Actor({ clip_to_allocation: true });
        info.live = new Clutter.Clone({ source: actor });
        info.snapshot = new Clutter.Actor({
            content: info.content, width: info.picture.width, height: info.picture.height,
        });
        info.clip.add_child(info.live);
        info.clip.add_child(info.snapshot);
        info.overlay.add_child(info.clip);
        info.corners = createWindowCornerEffect();
        if (info.corners)
            info.overlay.add_effect(info.corners);
        Main.uiGroup.insert_child_above(info.overlay, global.window_group);
        _layout(info, 0);
        actor.opacity = 0;

        if (entering)
            _spaces.enter(win);
        else
            _spaces.leave(win);
        const slide = Main.wm._workspaceAnimation?._switchData?.monitors[0];
        if (slide)
            Main.uiGroup.set_child_above_sibling(info.overlay, slide);
        for (const clone of _slideClones(actor))
            clone.opacity = 0;

        info.timeline = new Clutter.Timeline({
            actor: info.overlay, duration: Math.max(1, adjustAnimationTime(TRANSITION_MS)),
        });
        applyCurve(info.timeline);
        info.timeline.connect('new-frame', () => _layout(info, info.timeline.get_progress()));
        info.timeline.connect('completed', () => {
            if (info.faded || info.late) {
                _finish(actor);
                return;
            }
            // A slow application: hold the last frame a little longer
            info.late = true;
            info.timeline = new Clutter.Timeline({ actor: info.overlay, duration: LATE_CLIENT_MS });
            info.timeline.connect('new-frame', () => {
                _layout(info, 1);
                if (info.faded)
                    _finish(actor);
            });
            info.timeline.connect('completed', () => _finish(actor));
            info.timeline.start();
        });
        info.timeline.start();
    } catch (e) {
        console.warn(`[fullscreenTransition] ${e}\n${e.stack}`);
        _finish(actor);
    }
}

function _runSoon(actor) {
    const info = _transitions.get(actor);
    global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
        if (_transitions.get(actor) === info && info.win.is_fullscreen())
            _run(actor);
        return GLib.SOURCE_REMOVE;
    });
}

function _prepare(shellwm, actor, oldFrameRect, change) {
    const win = actor.meta_window;
    const current = _transitions.get(actor);
    let from = oldFrameRect;
    if (current) {
        const turned = (change === Meta.SizeChange.FULLSCREEN && !current.entering) ||
            (change === Meta.SizeChange.UNFULLSCREEN && current.entering);
        if (!turned || !current.timeline) {
            // Maximize and full screen arrive as two steps of one movement
            current.pending++;
            if (turned)
                current.entering = !current.entering;
            if (change === Meta.SizeChange.FULLSCREEN)
                _runSoon(actor);
            return true;
        }
        // Turned back halfway: go on from the size it has now
        const { x, y, width, height } = current.overlay;
        from = { x, y, width, height };
        _finish(actor);
    }

    const entering = change === Meta.SizeChange.FULLSCREEN ||
        (change === Meta.SizeChange.MAXIMIZE && _spaces.goesFullscreen(win));
    if (!entering && change !== Meta.SizeChange.UNFULLSCREEN)
        return false;

    if (Main.wm._clearAnimationInfo(actor))
        shellwm.completed_size_change(actor);
    Main.wm._resizePending.delete(actor);
    Main.wm._resizing.delete(actor);

    const info = {
        win, actor, entering, pending: 1, frozen: true, destroyed: false,
        from: { x: from.x, y: from.y, width: from.width, height: from.height },
        picture: { width: oldFrameRect.width, height: oldFrameRect.height },
        content: actor.paint_to_content(oldFrameRect),
    };
    actor.freeze();
    info.destroyId = actor.connect('destroy', () => {
        info.destroyed = true;
        _finish(actor);
    });
    _transitions.set(actor, info);
    info.waitId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CLIENT_WAIT_MS, () => {
        info.waitId = 0;
        if (win.is_fullscreen() === info.entering)
            _run(actor);
        else
            _finish(actor);
        return GLib.SOURCE_REMOVE;
    });
    if (change === Meta.SizeChange.FULLSCREEN)
        _runSoon(actor);
    return true;
}

export function enable(spaces) {
    _spaces = spaces;
    _patchStockTimings();
    _keepPanelLook();
    _origPrepare = Main.wm._prepareAnimationInfo;
    Main.wm._prepareAnimationInfo = function (shellwm, actor, oldFrameRect, change) {
        let taken = false;
        try {
            taken = _prepare(shellwm, actor, oldFrameRect, change);
        } catch (e) {
            console.warn(`[fullscreenTransition] ${e}\n${e.stack}`);
        }
        if (!taken)
            _origPrepare.call(this, shellwm, actor, oldFrameRect, change);
    };
    _sizeChangedId = global.window_manager.connect('size-changed', (_wm, actor) => {
        const info = _transitions.get(actor);
        if (info && !info.timeline && _settled(info))
            _run(actor);
    });
}

// The stock slide and Mission Control run 250 ms and cover most of the way in
// the first few frames, which reads as a jump
function _patchStockTimings() {
    const slides = Main.wm._workspaceAnimation;
    _origAnimateSwitch = slides.animateSwitch;
    slides.animateSwitch = function (from, to, ...rest) {
        // A switch that interrupts another goes on from where that one is
        let position = null;
        const running = this._switchData;
        if (running && !running.gestureActivated && running.monitors.length) {
            const { _workspaceGroups: groups, progress } = running.monitors[0];
            const first = groups[0].workspace?.index() ?? -1;
            const movingWindow = this.movingWindow;
            if (first >= 0)
                position = first + progress;
            this._finishWorkspaceSwitch(running);
            this.movingWindow = movingWindow;
            if (position !== null) {
                const lowest = Math.floor(Math.min(position, from, to));
                const highest = Math.min(global.workspace_manager.n_workspaces - 1,
                    Math.ceil(Math.max(position, from, to)));
                this._prepareWorkspaceSwitch(
                    Array.from({ length: highest - lowest + 1 }, (_v, i) => lowest + i));
                position -= lowest;
            }
        }
        _origAnimateSwitch.call(this, from, to, ...rest);
        for (const group of this._switchData?.monitors ?? []) {
            const slide = group.get_transition('progress');
            if (position !== null && slide) {
                slide.set_from(position);
                group.progress = position;
            }
            slide?.set_duration(adjustAnimationTime(TRANSITION_MS));
            if (slide)
                applyCurve(slide);
        }
    };

    const state = Main.overview._overview.controls._stateAdjustment;
    _origStateEase = state.ease;
    state.ease = function (value, params) {
        _origStateEase.call(this, value, {
            ...params, duration: OVERVIEW_MS, mode: Clutter.AnimationMode.LINEAR,
        });
        const transition = this.get_transition('value');
        if (transition)
            _setCurve(transition, OVERVIEW_CURVE);
    };
}

// Mission Control leaves the menu bar as it is. The ':overview' look restyled
// the whole panel in the first frame of every opening and closing (25-40 ms)
function _keepPanelLook() {
    Main.panel.remove_style_pseudo_class('overview');
    Main.panel.add_style_pseudo_class = function (name) {
        if (name !== 'overview')
            Object.getPrototypeOf(this).add_style_pseudo_class.call(this, name);
    };
}

function _restoreStockTimings() {
    delete Main.panel.add_style_pseudo_class;
    if (_origAnimateSwitch)
        delete Main.wm._workspaceAnimation.animateSwitch;
    if (_origStateEase)
        delete Main.overview._overview.controls._stateAdjustment.ease;
    _origAnimateSwitch = _origStateEase = null;
}

export function disable() {
    _restoreStockTimings();
    if (_sizeChangedId) {
        global.window_manager.disconnect(_sizeChangedId);
        _sizeChangedId = 0;
    }
    if (_origPrepare) {
        Main.wm._prepareAnimationInfo = _origPrepare;
        _origPrepare = null;
    }
    for (const actor of [..._transitions.keys()])
        _finish(actor);
    _spaces = null;
}
