// SPDX-License-Identifier: GPL-3.0-or-later
// The glass under a clear or tinted widget: the wallpaper behind it through
// macW1Y's own liquid glass shader, or a plain translucent card without it.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {rgb, css} from './theme.js';

const UUID = 'liquid-glass@thinkingcoding1231.gmail.com';
const PAD = 24;
let LiquidEffect = null, mirror = null, lgPath = null;
try {
    lgPath = [`${GLib.get_user_data_dir()}/gnome-shell/extensions/${UUID}`, `/usr/share/gnome-shell/extensions/${UUID}`]
        .find(p => GLib.file_test(`${p}/dist/liquidEffect.js`, GLib.FileTest.EXISTS)) ?? null;
    if (lgPath) {
        const base = GLib.filename_to_uri(`${lgPath}/dist`, null);
        LiquidEffect = (await import(`${base}/liquidEffect.js`)).LiquidEffect ?? null;
        mirror = (await import(`${base}/utils.js`)).createBackgroundMirror ?? null;
    }
} catch (e) { console.warn(`[widgets] glass: ${e}`); LiquidEffect = null; }

function lgSettings() {
    try {
        return Main.extensionManager.lookup(UUID)?.stateObj?._settings ??
            new Gio.Settings({schema_id: 'org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com'});
    } catch (_) { return null; }
}

// White text needs a darker glass over a bright part of the wallpaper. Small
// copies of the wallpapers tell how bright it is there.
const thumbs = new Map();
function light(x, y, w, h, again) {
    const s = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
    const dark = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}).get_string('color-scheme') === 'prefer-dark';
    const uri = s.get_string(dark ? 'picture-uri-dark' : 'picture-uri') || s.get_string('picture-uri');
    if (!thumbs.has(uri)) {
        if (thumbs.size > 4) thumbs.clear();
        const wait = [again];
        thumbs.set(uri, {wait});
        Gio.File.new_for_uri(uri).read_async(GLib.PRIORITY_LOW, null, (f, r) => {
            const fail = () => thumbs.set(uri, {none: true}); // not a picture: the glass stays as it is
            try {
                GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(f.read_finish(r), 64, 64, false, null, (_o, q) => {
                    try { const p = GdkPixbuf.Pixbuf.new_from_stream_finish(q); thumbs.set(uri, {d: p.get_pixels(), n: p.get_n_channels(), row: p.get_rowstride()}); wait.forEach(f => f()); } catch (_) { fail(); }
                });
            } catch (_) { fail(); }
        });
    }
    const t = thumbs.get(uri);
    if (t.none) return 0;
    if (t.wait) { if (!t.wait.includes(again)) t.wait.push(again); return 0; }
    const m = Main.layoutManager.monitors.find(q => x + w / 2 >= q.x && x + w / 2 < q.x + q.width && y + h / 2 >= q.y && y + h / 2 < q.y + q.height);
    if (!m) return 0;
    let sum = 0, n = 0;
    for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) {
        const px = Math.max(0, Math.min(63, Math.floor((x - m.x + w * (i + 0.5) / 8) / m.width * 64))), py = Math.max(0, Math.min(63, Math.floor((y - m.y + h * (j + 0.5) / 8) / m.height * 64))), o = py * t.row + px * t.n;
        sum += 0.2126 * t.d[o] + 0.7152 * t.d[o + 1] + 0.0722 * t.d[o + 2]; n++;
    }
    return sum / n / 255;
}

export const Glass = GObject.registerClass({GTypeName: `MacWidgetGlass${GLib.get_monotonic_time()}`},
class Glass extends St.Widget {
    // behind: also show the windows and widgets under the glass (the gallery)
    _init({radius = 28, tint = '#ffffff', strength = 0.1, blur = 40, contrast = 1, behind = false} = {}) {
        super._init({reactive: false, clip_to_allocation: true});
        this._o = {radius, tint, strength, blur, contrast};
        if (!LiquidEffect) {
            this.style = `border-radius:${radius}px;background-color:${css(rgb(tint), Math.max(0.35, strength))};`;
            return;
        }
        this._box = new Clutter.Actor();
        this._back = behind ? new Clutter.Actor() : mirror('mac-widget-wallpaper');
        if (behind) {
            this._back.add_child(mirror('mac-widget-gallery'));
            this._back.add_child(new Clutter.Clone({source: global.window_group}));
        }
        this._box.add_child(this._back);
        const e = this._fx = new LiquidEffect({extensionPath: lgPath, settings: lgSettings(), owner: 'desktop-widgets'});
        const set = (f, ...v) => e[f]?.(...v);
        set('setPadding', PAD); set('setIsDock', false); set('setMultiRegionMode', true); set('setSurfaceLightEnabled', behind);
        set('setBrightness', 1); set('setSaturation', behind ? 1.1 : 1);
        set('setShadowIntensity', 0); set('setShadowMaxRadius', 0);
        for (const k of ['shadow_intensity', 'shadow_radius', 'shadow_max_radius', 'ao_intensity', 'ao_radius']) set('_setFloat', k, 0);
        this._box.add_effect(e);
        this.add_child(this._box);
        this._alive = true;
        this._again = () => { if (this._alive) { this._strength(); this._regions(); } };
        const bg = new Gio.Settings({schema_id: 'org.gnome.desktop.background'}), id = bg.connect('changed', (_s, key) => { if (key.startsWith('picture-uri')) this._again(); });
        this.connect('destroy', () => { this._alive = false; bg.disconnect(id); });
        this.setLook(this._o);
    }

    setLook({tint, strength, blur, radius, contrast = 1, guard = false}) {
        Object.assign(this._o, {tint, strength, blur, radius, contrast, guard});
        const e = this._fx;
        if (!e) return;
        const k = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        e.setCornerRadius?.(radius * k); e.setBlurRadius?.(blur * k); e.setTintColor?.(...rgb(tint)); this._strength(); e.setContrast?.(contrast);
        this._regions();
    }

    _strength() {
        const {strength, guard} = this._o, a = this._at;
        const more = guard && a ? Math.max(0, Math.min(0.3, (light(...a, this._again) - 0.5) * 1.1)) : 0;
        this._fx.setTintStrength?.(strength + (1 - strength) * more);
    }

    _regions() {
        const [r, g, b] = rgb(this._o.tint);
        this._fx.setGlassRegions?.([{x: 0, y: 0, w: this._lw ?? 1, h: this._lh ?? 1, tintR: r, tintG: g, tintB: b, baseStrength: 0}]);
        this._fx.markBackdropDirty?.();
        this._fx.queue_repaint?.();
    }

    // where the glass is on the stage
    place(x, y, w, h) {
        this.set_size(w, h);
        if (!this._fx || w < 1 || h < 1) return;
        this._at = [x, y, w, h];
        this._strength();
        this._lw = w + PAD * 2; this._lh = h + PAD * 2;
        this._box.set_position(-PAD, -PAD);
        this._box.set_size(this._lw, this._lh);
        this._back.set_size(global.stage.width, global.stage.height);
        for (const c of this._back.get_children()) c.set_size(global.stage.width, global.stage.height);
        this._back.set_position(PAD - x, PAD - y);
        this._fx.setResolution?.(this._lw, this._lh);
        this._fx.setPadding?.(PAD);
        this._regions();
    }
});
