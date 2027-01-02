
/*
 * Compiz-alike-magic-lamp-effect for GNOME Shell
 *
 * Copyright (C) 2020
 *     Mauro Pepe <https://github.com/hermes83/compiz-alike-magic-lamp-effect>
 *
 * This file is part of the gnome-shell extension Compiz-alike-magic-lamp-effect.
 *
 * gnome-shell extension Compiz-alike-magic-lamp-effect is free software: you can
 * redistribute it and/or modify it under the terms of the GNU
 * General Public License as published by the Free Software
 * Foundation, either version 3 of the License, or (at your option)
 * any later version.
 *
 * gnome-shell extension Compiz-alike-magic-lamp-effect is distributed in the hope that it
 * will be useful, but WITHOUT ANY WARRANTY; without even the
 * implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR
 * PURPOSE.  See the GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with gnome-shell extension Compiz-alike-magic-lamp-effect.  If not, see
 * <http://www.gnu.org/licenses/>.
 */
'use strict';

import Clutter from 'gi://Clutter';
import Graphene from 'gi://Graphene';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { adjustAnimationTime } from 'resource:///org/gnome/shell/misc/animationUtils.js';

import { SettingsData } from './settings_data.js';

// Measured frame by frame on a recording of macOS 27. Restoring a window is the
// same movement played backwards.
const GENIE_MS = 460;
const BEND_END = 178 / GENIE_MS;
const SLIDE_START = 120 / GENIE_MS;
const SCALE_MS = 200;
const DOCK_PADDING = 0.25; // from the icon to the edge of the Dock, in icons

const clamp = v => Math.max(0, Math.min(1, v));
const lerp = (a, b, t) => a + (b - a) * t;
const sine = t => (1 - Math.cos(Math.PI * t)) / 2;

function dockIconRect(win) {
    const [ok, rect] = win.get_icon_geometry();
    if (ok && rect.width > 0 && rect.height > 0) {
        // The Dock reports the whole cell, as deep as the Dock itself
        const {x, y, width, height} = rect;
        const depth = Math.min(width, height);
        return width < height
            ? {x, y: y + (height - depth) / 2, width, height: depth, known: true}
            : {x: x + (width - depth) / 2, y, width: depth, height, known: true};
    }

    const monitor = Main.layoutManager.monitors[win.get_monitor()];
    const dash = Main.overview.dash;
    const item = dash?._box?.get_children().find(child =>
        child.child?._delegate?.app?.get_windows().includes(win));
    // An application that is not kept in the Dock gets its icon only now, next
    // to the Trash. The centred Dock grows both ways, so the icon is going to
    // stand where the near edge of the Trash is.
    const trash = item ? null : dash?._box?.get_children().find(child => child.child?._delegate?.app?.isTrash);
    if (trash?.mapped) {
        const [x, y] = trash.get_transformed_position();
        const [width, height] = trash.get_transformed_size();
        const size = Math.min(width, height);
        if (size > 0) {
            return width < height || dash._isHorizontal !== false
                ? {x: x - size / 2, y: y + (height - size) / 2, width: size, height: size}
                : {x: x + (width - size) / 2, y: y - size / 2, width: size, height: size};
        }
    }
    const anchor = item?.mapped ? item : dash;
    if (anchor?.mapped) {
        const [x, y] = anchor.get_transformed_position();
        const [width, height] = anchor.get_transformed_size();
        if (width > 0 && height > 0)
            return {x: x + width / 2, y: y + height / 2, width: 0, height: 0};
    }
    const area = Main.layoutManager.getWorkAreaForMonitor(win.get_monitor());
    return {x: monitor.x + monitor.width / 2, y: area.y + area.height, width: 0, height: 0};
}

export default class CompizMagicLampEffectExtension extends Extension {
    enable() {
        this.settings = this.getSettings();
        this.settingsData = new SettingsData(this.settings);
        this.animations = new Map();
        this.handlers = ['minimize', 'unminimize'].map(signal =>
            global.window_manager.connect_after(signal, (wm, actor) =>
                this.animate(wm, actor, signal === 'minimize')));
    }

    animate(wm, actor, minimizing) {
        this.animations.get(actor)?.();
        const pending = minimizing ? Main.wm._minimizing : Main.wm._unminimizing;
        if (!pending?.has(actor) || Main.overview.visible)
            return;

        const win = actor.meta_window;
        const stageActive = !!globalThis._stageManagerEnabled;

        if (win?._stageSwitching || stageActive) {
            if (minimizing) {
                Main.wm._minimizeWindowDone(wm, actor);
            } else {
                Main.wm._unminimizeWindowDone(wm, actor);
                actor.set_opacity(0);
                const rect = win.get_buffer_rect();
                if (rect.width > 0 && rect.height > 0)
                    actor.set_position(rect.x, rect.y);
            }
            return;
        }

        const rect = win.get_buffer_rect();
        const icon = dockIconRect(win);
        if (rect.width <= 0 || rect.height <= 0) return;
        if (!minimizing) {
            actor.remove_all_transitions?.();
            Main.wm._unminimizeWindowDone(wm, actor);
            actor.set_position(rect.x, rect.y);
            actor.opacity = 255;
            actor.show();
        }
        const content = actor.paint_to_content(null);
        if (!content) return;
        actor.opacity = 0;
        actor.hide();
        const proxy = new Clutter.Actor({name: 'macw1y-lamp-snapshot',
            x: rect.x, y: rect.y, width: rect.width, height: rect.height, reactive: false});
        const genie = this.settings.get_boolean('genie');
        const frame = win.get_frame_rect();
        const draw = (genie ? makeLamp : makeScale)(proxy, content, rect, frame, icon);
        draw(minimizing ? 0 : 1);
        const timeline = new Clutter.Timeline({actor: proxy,
            duration: Math.max(1, adjustAnimationTime(genie ? this.settingsData.DURATION.get() : SCALE_MS))});
        const finish = () => {
            if (!this.animations.delete(actor)) return;
            timeline.stop();
            actor.disconnect(destroyId);
            proxy.destroy();
            if (!minimizing) {
                actor.opacity = 255;
                actor.show();
            }
        };
        const destroyId = actor.connect('destroy', finish);
        this.animations.set(actor, finish);
        Main.uiGroup.insert_child_above(proxy, global.window_group);
        timeline.connect('new-frame', () => draw(minimizing ? timeline.get_progress() : 1 - timeline.get_progress()));
        timeline.connect('completed', finish);
        if (minimizing) {
            Main.wm._minimizeWindowDone(wm, actor);
        }
        timeline.start();
    }

    disable() {
        for (const id of this.handlers) global.window_manager.disconnect(id);
        for (const finish of this.animations.values()) finish();
    }
}

// The window keeps its look and shrinks into the icon along a straight line
function makeScale(proxy, content, rect, frame, icon) {
    const picture = new Clutter.Actor({content, width: rect.width, height: rect.height});
    proxy.add_child(picture);
    const fit = Math.max(0.01, Math.min((icon.width || 32) / frame.width, (icon.height || 32) / frame.height));
    const x = icon.x + (icon.width - frame.width * fit) / 2 - rect.x - (frame.x - rect.x) * fit;
    const y = icon.y + (icon.height - frame.height * fit) / 2 - rect.y - (frame.y - rect.y) * fit;
    return progress => {
        const t = sine(progress);
        picture.set_scale(lerp(1, fit, t), lerp(1, fit, t));
        picture.set_position(x * t, y * t);
    };
}

// First the window bends in place into a funnel that runs from its far edge to
// the Dock, then it slides down that funnel without stretching. 'Along' is the
// direction to the Dock, measured from the far edge, 'across' the other one.
function makeLamp(proxy, content, rect, frame, icon) {
    const cx = icon.x + icon.width / 2;
    const cy = icon.y + icon.height / 2;
    const monitor = Main.layoutManager.monitors.find(m => cx >= m.x && cx < m.x + m.width &&
        cy >= m.y && cy < m.y + m.height) ?? Main.layoutManager.primaryMonitor;
    const horizontalEdge = Math.min(Math.abs(cy - monitor.y), Math.abs(monitor.y + monitor.height - cy));
    const verticalEdge = Math.min(Math.abs(cx - monitor.x), Math.abs(monitor.x + monitor.width - cx));
    const vertical = horizontalEdge <= verticalEdge;
    const pick = r => vertical
        ? {at: r.y, length: r.height, side: r.x, breadth: r.width}
        : {at: r.x, length: r.width, side: r.y, breadth: r.height};
    const buffer = pick(rect), win = pick(frame), tile = pick(icon), screen = pick(monitor);
    const {length, breadth} = buffer;
    const towardsEnd = tile.at + tile.length / 2 >= screen.at + screen.length / 2;
    const size = tile.length || 32;

    // Margins for the shadow are part of the picture, the frame lands on the tile
    const before = towardsEnd ? win.at - buffer.at : buffer.at + length - win.at - win.length;
    const dock = towardsEnd
        ? tile.at - size * DOCK_PADDING - buffer.at
        : buffer.at + length - tile.at - tile.length - size * DOCK_PADDING;
    const travel = Math.max(size, dock - before);
    const tipScale = (tile.breadth || 32) / win.breadth;
    const tipWidth = breadth * tipScale;
    const tipSide = (tile.breadth ? tile.side : tile.side - 16) - buffer.side - (win.side - buffer.side) * tipScale;

    const count = Math.min(Math.ceil(length), 120);
    const strips = [];
    for (let i = 0; i < count; i++) {
        const start = Math.round(i * length / count);
        const span = Math.round((i + 1) * length / count) - start;
        const strip = new Clutter.Actor({width: vertical ? breadth : span,
            height: vertical ? span : breadth, clip_to_allocation: true});
        strip.add_child(new Clutter.Actor({content, x: vertical ? 0 : -start,
            y: vertical ? -start : 0, width: rect.width, height: rect.height}));
        proxy.add_child(strip);
        strips.push({strip, start, span, matrix: new Graphene.Matrix()});
    }
    // What has gone past the Dock must not show on a monitor behind it
    if (vertical) {
        const top = towardsEnd ? Math.min(0, monitor.y - rect.y) : monitor.y - rect.y;
        const bottom = towardsEnd ? monitor.y + monitor.height - rect.y : Math.max(rect.height, monitor.y + monitor.height - rect.y);
        proxy.set_clip(-monitor.width * 2, top, monitor.width * 5, bottom - top);
    } else {
        const left = towardsEnd ? Math.min(0, monitor.x - rect.x) : monitor.x - rect.x;
        const right = towardsEnd ? monitor.x + monitor.width - rect.x : Math.max(rect.width, monitor.x + monitor.width - rect.x);
        proxy.set_clip(left, -monitor.height * 2, right - left, monitor.height * 5);
    }

    return progress => {
        const bend = clamp(progress / BEND_END);
        const shift = travel * sine(clamp((progress - SLIDE_START) / (1 - SLIDE_START)));
        const first = towardsEnd ? shift : -shift;
        const edge = position => {
            const along = clamp(((towardsEnd ? position : length - position) - before) / travel);
            const t = bend * along * along * (3 - 2 * along);
            return {width: lerp(breadth, tipWidth, t), across: tipSide * t};
        };
        let near = edge(first);
        for (const {strip, start, span, matrix} of strips) {
            const far = edge(first + start + span);
            const ratio = near.width / far.width;
            const taper = (ratio - 1) / span;
            const shear = (far.across - near.across) * ratio / span;
            const crossScale = near.width / breadth;
            matrix.init_from_float(vertical
                ? [crossScale,0,0,0, shear,ratio,0,taper, 0,0,1,0, 0,0,0,1]
                : [ratio,shear,0,taper, 0,crossScale,0,0, 0,0,1,0, 0,0,0,1]);
            const axis = first + start;
            strip.set_position(vertical ? near.across : axis, vertical ? axis : near.across);
            strip.set_transform(matrix);
            near = far;
        }
    };
}
