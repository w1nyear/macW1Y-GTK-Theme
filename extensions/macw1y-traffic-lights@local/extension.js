// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

// Button centres measured in each app, in pixels from the window frame.
// side: which frame edge x is counted from; patch: size of the app button to hide.
// sampleX: where to read the title bar colour (default: just past the buttons).
// at: centre of our close button from the left edge, for apps with buttons on the right:
// always the corner, as on macOS, even where the app keeps its own arrows or logo.
// cover: hide what the app draws under our buttons. min: smallest window that has these buttons (skips splash screens and popups).
const APPS = [
    {match: /^com\.anthropic\.claude$/i, side: 'left', y: 22, patch: 26, min: [600, 400],
        x: {close: 22, minimize: 59, maximize: 96}},
    {match: /^org\.telegram\.desktop/i, side: 'left', y: 12, patch: 18, min: [300, 300],
        x: {close: 18, minimize: 54, maximize: 90}, at: [16, 16], step: 23},
    {match: /qbittorrent/i, side: 'left', y: 21, patch: 26, min: [300, 100], dialogs: true,
        x: {close: 24, minimize: 60, maximize: 96}},
    {match: /^chatgpt$/i, side: 'right', y: 18, patch: 20, min: [400, 400],
        x: {close: 16, maximize: 48, minimize: 80}, xFixed: {close: 16, minimize: 48}, at: [14, 18], cover: true},
    // Zen draws no buttons; its toolbar leaves this corner empty
    {match: /^zen(-|$)/i, side: 'left', y: 20, patch: 20, min: [400, 300],
        x: {close: 14, minimize: 34, maximize: 54}, sampleX: 2},
    {match: /^(discord|vesktop|legcord)/i, side: 'right', y: 16, patch: 24, min: [600, 400],
        x: {close: 16, maximize: 52, minimize: 88}, at: [14, 16], cover: true},
    {match: /^mailspring$/i, side: 'left', y: 18, patch: 20, min: [500, 400],
        x: {close: 18, minimize: 41, maximize: 64}},
    // RustDesk keeps its logo in the corner of the tab bar: ours sit just after it
    {match: /^rustdesk$/i, side: 'right', y: 15, patch: 20, min: [400, 300],
        x: {close: 15, maximize: 41.5, minimize: 69}, at: [40, 15], cover: true},
    {match: /^ytm-rs$/i, side: 'right', y: 15.5, patch: 20, min: [500, 400],
        x: {close: 18, maximize: 49.5, minimize: 81.5}, at: [18, 10]},
];
const LIGHT = 14;
const STEP = 20; // distance between button centres; an app can have its own step
const ORDER = ['close', 'minimize', 'maximize'];
const SAMPLE_MS = 10000;

class Lights {
    constructor(actor, spec, icons) {
        this.actor = actor;
        this.win = actor.meta_window;
        this.spec = spec;
        this._icons = icons;
        this._colors = {};
        // The strip hides the app's own buttons and keeps clicks from reaching them
        this.group = new St.Widget({name: 'macw1y-traffic-lights', reactive: true, track_hover: true});
        // Plate over the app's own buttons when ours are drawn elsewhere
        this.plate = spec.at ? new St.Widget({name: 'macw1y-traffic-plate', reactive: true}) : null;
        this._buttons = {};
        for (const kind of ORDER) {
            const icon = new St.Icon({icon_size: LIGHT});
            const button = new St.Button({
                child: icon, width: spec.step ?? STEP, height: spec.patch, can_focus: false,
                style: 'padding: 0; margin: 0; border: none; background: none; box-shadow: none;',
            });
            button.connect('clicked', () => this._activate(kind));
            this.group.add_child(button);
            this._buttons[kind] = {button, icon};
        }
        this.group.connect('notify::hover', () => this.sync());
        if (this.plate)
            actor.add_child(this.plate);
        actor.add_child(this.group);
        actor.connectObject('destroy', () => { this.dead = true; }, this);
        this.win.connectObject(
            'size-changed', () => this.sync(),
            'notify::appears-focused', () => this.sync(),
            'notify::fullscreen', () => this.sync(), this);
        this.sync();
    }

    _activate(kind) {
        if (kind === 'close')
            this.win.delete(global.get_current_time());
        else if (kind === 'minimize')
            this.win.minimize();
        else if (this.win.is_maximized())
            this.win.unmaximize();
        else
            this.win.maximize();
    }

    _native() {
        return !this.win.can_maximize() && this.spec.xFixed ? this.spec.xFixed : this.spec.x;
    }

    // Horizontal extent of the app's own buttons, measured from its side of the frame
    _span() {
        const xs = Object.values(this._native());
        const half = this.spec.patch / 2;
        return [Math.min(...xs) - half, Math.max(...xs) + half];
    }

    sync() {
        if (this.dead)
            return;
        const frame = this.win.get_frame_rect();
        const buffer = this.win.get_buffer_rect();
        const [minW, minH] = this.spec.min;
        const focused = this.win.appears_focused;
        const color = this._colors[focused] ?? this._colors[!focused];
        this.group.visible = !!color && !this.win.is_fullscreen() &&
            frame.width >= minW && frame.height >= minH;
        if (this.plate)
            this.plate.visible = this.group.visible;
        if (!this.group.visible)
            return;
        const {side, patch, y, at, step = STEP} = this.spec;
        const [from, to] = this._span();
        const width = Math.round(to - from);
        const left = side === 'left' ? from : frame.width - to;
        const home = this.plate ?? this.group;
        const [ox, oy] = [frame.x - buffer.x, frame.y - buffer.y];
        home.set_position(Math.round(ox + left), Math.round(oy + y - patch / 2));
        home.set_size(width, patch);
        home.set_style(`background-color: ${color}; border-radius: ${at ? 0 : patch / 2}px;`);

        const [r, g, b] = color.match(/\d+/g).map(Number);
        const dark = r + g + b < 384;
        const native = this._native();
        const shown = ORDER.filter(kind => kind in native);
        if (at) {
            const w = step * shown.length;
            this.group.set_position(Math.round(ox + at[0] - step / 2), Math.round(oy + at[1] - patch / 2));
            this.group.set_size(w, patch);
            this.group.set_style(this.spec.cover ? `background-color: ${color};` : '');
        }
        // Keep the outer button where the app had its outer one
        const first = at ? step / 2 : side === 'left' ? patch / 2 : width - patch / 2 - step * (shown.length - 1);
        const state = this.group.hover ? '-hover' : focused ? '' : '-backdrop';
        for (const kind of ORDER) {
            const {button, icon} = this._buttons[kind];
            const i = shown.indexOf(kind);
            button.visible = i >= 0;
            if (i < 0)
                continue;
            button.set_position(Math.round(first + step * i - step / 2), 0);
            icon.gicon = this._icons[kind + state];
            // Buttons of inactive windows are dim grey on dark title bars
            icon.opacity = state === '-backdrop' && dark ? 80 : 255;
        }
    }

    setColor(rgb, focused) {
        if (this._colors[focused] === rgb)
            return;
        this._colors[focused] = rgb;
        this.sync();
    }

    // Stage point of the bare title bar just past the app's buttons
    samplePoint() {
        const frame = this.win.get_frame_rect();
        const x = this.spec.sampleX ?? this._span()[1] + 3;
        return [
            Math.round(this.spec.side === 'left' ? frame.x + x : frame.x + frame.width - x),
            Math.round(frame.y + this.spec.y),
        ];
    }

    destroy() {
        this.win.disconnectObject(this);
        if (this.dead)
            return;
        this.actor.disconnectObject(this);
        this.plate?.destroy();
        this.group.destroy();
    }
}

export default class TrafficLights extends Extension {
    enable() {
        this._icons = {};
        for (const kind of ['close', 'minimize', 'maximize']) {
            for (const state of ['', '-hover', '-backdrop']) {
                this._icons[kind + state] = Gio.FileIcon.new(
                    this.dir.get_child('icons').get_child(`${kind}${state}.png`));
            }
        }
        this._lights = new Map();
        this._timers = new Set();
        global.display.connectObject(
            'window-created', (_d, win) => {
                this._later(300, () => this._watch(win));
                // The first colour is often read off a splash screen: look again.
                this._later(4000, () => this._sample());
                this._later(9000, () => this._sample());
            },
            'notify::focus-window', () => this._later(350, () => this._sample()), this);
                for (const a of global.get_window_actors())
            this._watch(a.meta_window);
        this._sample();
        this._sampleId = GLib.timeout_add(GLib.PRIORITY_LOW, SAMPLE_MS, () => {
            this._sample();
            return GLib.SOURCE_CONTINUE;
        });
    }

    disable() {
        global.display.disconnectObject(this);
        GLib.source_remove(this._sampleId);
        for (const id of this._timers)
            GLib.source_remove(id);
        this._timers.clear();
        for (const [win, lights] of this._lights) {
            win.disconnectObject(this);
            lights.destroy();
        }
        this._lights.clear();
        this._lights = null;
        this._icons = null;
    }

    _later(ms, fn) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timers.delete(id);
            fn();
            return GLib.SOURCE_REMOVE;
        });
        this._timers.add(id);
    }

    _watch(win) {
        if (this._lights.has(win))
            return;
        const actor = win.get_compositor_private();
        const spec = APPS.find(s => s.match.test(win.get_wm_class() ?? ''));
        const type = win.get_window_type();
        const isDialog = type === Meta.WindowType.DIALOG || type === Meta.WindowType.MODAL_DIALOG;
        if (!actor || !spec || !(type === Meta.WindowType.NORMAL || (spec.dialogs && isDialog)))
            return;
        this._lights.set(win, new Lights(actor, spec, this._icons));
        win.connectObject('unmanaged', () => {
            this._lights?.get(win)?.destroy();
            this._lights?.delete(win);
            win.disconnectObject(this);
        }, this);
        this._sample();
    }

    // The app may change its title bar colour, so match it to the pixel next to the buttons
    async _sample() {
        if (this._sampling) {
            this._again = true;
            return;
        }
        if (!this._lights?.size)
            return;
        this._sampling = true;
        this._again = false;
        try {
            for (const [win, lights] of [...this._lights]) {
                if (!lights.dead && !win.minimized && !win.is_fullscreen())
                    await this._sampleOne(win, lights);
                if (!this._lights)
                    return;
            }
        } catch (e) {
            console.warn(`[traffic-lights] colour: ${e.message}`);
        } finally {
            this._sampling = false;
        }
        if (this._again && this._lights)
            this._later(50, () => this._sample());
    }

    // Read the pixel from the window itself, so it works while something covers it
    async _sampleOne(win, lights) {
        const focused = win.appears_focused;
        const buffer = win.get_buffer_rect();
        const [px, py] = lights.samplePoint();
        const texture = lights.actor.paint_to_content(null)?.get_texture();
        if (!texture)
            return;
        const scale = texture.get_width() / Math.max(1, buffer.width);
        const x = Math.round((px - buffer.x) * scale);
        const y = Math.round((py - buffer.y) * scale);
        if (x < 0 || y < 0 || x >= texture.get_width() || y >= texture.get_height())
            return;
        const stream = Gio.MemoryOutputStream.new_resizable();
        const pixbuf = await new Promise((resolve, reject) => {
            Shell.Screenshot.composite_to_stream(texture, x, y, 1, 1, 1, null, 0, 0, 1, stream, (_o, res) => {
                try {
                    resolve(Shell.Screenshot.composite_to_stream_finish(res));
                } catch (e) {
                    reject(e);
                }
            });
        });
        stream.close(null);
        const [red, green, blue, alpha = 255] = pixbuf.get_pixels();
        if (alpha > 200 && !lights.dead && win.appears_focused === focused)
            lights.setColor(`rgb(${red}, ${green}, ${blue})`, focused);
    }
}
