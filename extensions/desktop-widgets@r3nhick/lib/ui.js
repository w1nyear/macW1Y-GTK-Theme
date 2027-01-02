// SPDX-License-Identifier: GPL-3.0-or-later
// Small builders for the widgets. Sizes are macOS points; St turns the px of
// a style into real pixels for the screen's scale, so everything goes there.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {rgb} from './theme.js';

export const scale = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;
const A = {start: Clutter.ActorAlign.START, center: Clutter.ActorAlign.CENTER, end: Clutter.ActorAlign.END, fill: Clutter.ActorAlign.FILL};

function common(o) {
    const p = {};
    if (o.style) p.style = o.style;
    if (o.x) p.x_align = A[o.x];
    if (o.y) p.y_align = A[o.y];
    if (o.grow || o.growX) p.x_expand = true;
    if (o.grow || o.growY) p.y_expand = true;
    if (o.name) p.name = o.name;
    if (o.reactive) p.reactive = true;
    return p;
}
function box(vertical, o, kids) {
    const b = new St.BoxLayout(common({...o, style: `${o.gap ? `spacing:${o.gap}px;` : ''}${o.style ?? ''}`}));
    if ('orientation' in b) b.orientation = vertical ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL;
    else b.vertical = vertical;
    for (const k of kids.flat()) if (k) b.add_child(k);
    return b;
}
export const V = (o = {}, ...kids) => box(true, o, kids);
export const H = (o = {}, ...kids) => box(false, o, kids);

// Children on top of each other, each placed by its own align.
export function Z(o = {}, ...kids) {
    const w = new St.Widget({...common(o), layout_manager: new Clutter.BinLayout()});
    for (const k of kids.flat()) if (k) w.add_child(k);
    return w;
}
// Children at fixed points: At(child, x, y)
export function F(o = {}, ...kids) {
    const w = new St.Widget({...common(o), layout_manager: new Clutter.FixedLayout()});
    for (const k of kids.flat()) if (k) w.add_child(k);
    return w;
}
export function At(a, x, y) { a.set_position(Math.round(x * scale()), Math.round(y * scale())); return a; }

export function T(text, o = {}) {
    const l = new St.Label({
        ...common(o), text: String(text ?? ''),
        style: `font-size:${o.size ?? 13}px;font-weight:${o.w ?? 400};color:${o.c ?? '#fff'};${o.num ? 'font-feature-settings:"tnum";' : ''}${o.style ?? ''}`,
    });
    const t = l.clutter_text;
    t.ellipsize = o.clip ? Pango.EllipsizeMode.NONE : Pango.EllipsizeMode.END;
    if (o.lines > 1 || o.wrap) {
        t.line_wrap = true;
        t.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        if (o.lines) l.connect('notify::allocation', () => {
            // Pango ends the text at the last line that fits
            const lay = t.get_layout();
            if (lay.get_height() !== -o.lines) lay.set_height(-o.lines);
        });
    }
    if (o.align) t.line_alignment = {left: Pango.Alignment.LEFT, center: Pango.Alignment.CENTER, right: Pango.Alignment.RIGHT}[o.align];
    return l;
}

// Large figures: a line as tall as h, so that the empty space of a big font
// does not push the rest away. up moves the text, not its neighbours.
export function Big(text, size, h, o = {}) {
    const l = T(text, {clip: true, ...o, size}), up = o.up ?? size * 0.12;
    l.translation_y = -Math.round(up * scale());
    const b = new St.Widget({...common({x: o.x ?? 'start', y: o.y}), style: `height:${h}px;`, layout_manager: new Clutter.FixedLayout()});
    b.add_child(l);
    return b;
}

// A drawing of w x h points.
export function Cv(w, h, draw, o = {}) {
    const a = new St.DrawingArea({...common({x: 'start', y: 'start', ...o}), // never stretched
        style: `width:${w}px;height:${h}px;${o.style ?? ''}`});
    a.connect('repaint', () => {
        const cr = a.get_context(), [sw, sh] = a.get_surface_size();
        try {
            cr.scale(sw / w, sh / h);
            draw(cr, w, h);
        } catch (e) { console.warn(`[widgets] draw: ${e}\n${e.stack}`); }
        cr.$dispose();
    });
    return a;
}

export function Ic(icon, size, o = {}) {
    const p = {...common(o), icon_size: size, style: `${o.c ? `color:${o.c};` : ''}${o.style ?? ''}`};
    if (typeof icon === 'string') p.icon_name = icon; else p.gicon = icon;
    return new St.Icon(p);
}
export const fileIcon = path => new Gio.FileIcon({file: Gio.File.new_for_path(path)});

// A pressable piece of a widget; the press never starts a drag.
export function Btn(o, child, onClick) {
    const b = new St.Button({...common(o), child, can_focus: false, track_hover: true, reactive: true});
    if (o.x === 'fill') { child.x_expand = true; child.x_align = A.fill; }
    b.connect('clicked', () => { try { onClick(b); } catch (e) { console.warn(`[widgets] click: ${e}`); } });
    return b;
}
export const Gap = (w, h) => new St.Widget({style: `width:${w}px;height:${h}px;`});
export const Spring = (vertical = true) => new St.Widget(vertical ? {y_expand: true} : {x_expand: true});
export const Line = (c, o = {}) => new St.Widget({...common(o), style: `background-color:${c};height:1px;${o.style ?? ''}`});
export const Bar = (c, w, h, r = h / 2) => new St.Widget({style: `background-color:${c};width:${w}px;height:${h}px;border-radius:${r}px;`});

export function rrect(cr, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 1.5 * Math.PI);
    cr.closePath();
}

// A rounded picture from a file, cut to fill its place.
export function Pic(path, w, h, r, o = {}) {
    const uri = path.startsWith('file:') ? decodeURI(path).slice(7) : path;
    return new St.Widget({...common(o), style: `width:${w}px;height:${h}px;border-radius:${r}px;background-color:${o.bg ?? 'rgba(127,127,127,.2)'};background-image:url("${uri.replace(/["\\]/g, '\\$&')}");background-size:cover;background-position:center;${o.style ?? ''}`, clip_to_allocation: true});
}

export function open(appIds, uri = null) {
    Main.overview.hide?.();
    const ctx = global.create_app_launch_context(0, -1);
    try {
        if (uri) { Gio.AppInfo.launch_default_for_uri_async(uri, ctx, null, null); return true; }
        for (const id of [appIds].flat()) {
            const app = Shell.AppSystem.get_default().lookup_app(id.endsWith('.desktop') ? id : `${id}.desktop`);
            if (app) { app.activate(); return true; }
        }
    } catch (e) { console.warn(`[widgets] open: ${e}`); }
    return false;
}

// The icon of an app as the gallery shows it: from the icon theme, or a tile
// with a sign when the theme has none.
export function AppIcon(names, size, [c1, c2], sign, ink = '#fff') {
    const theme = new St.IconTheme();
    for (const n of names) if (theme.has_icon(n)) return new St.Icon({icon_name: n, icon_size: size, y_align: Clutter.ActorAlign.CENTER});
    const s = Math.round(size * 0.86);
    const tile = Z({style: `width:${s}px;height:${s}px;border-radius:${Math.round(s * 0.24)}px;background-gradient-direction:vertical;background-gradient-start:${c1};background-gradient-end:${c2};`, x: 'center', y: 'center'},
        typeof sign === 'function' ? Cv(s, s, cr => { cr.scale(s / 100, s / 100); sign(cr); }) : Ic(sign, Math.round(s * 0.62), {c: ink, x: 'center', y: 'center', grow: true}));
    return Z({style: `width:${size}px;height:${size}px;`, y: 'center'}, V({grow: true, x: 'center', y: 'center'}, tile));
}

// An open ring that starts at the top; part 0..1 of it is filled.
export function ring(cr, x, y, r, width, part, colour, track) {
    cr.setLineWidth(width);
    cr.setLineCap(1);
    if (track) { cr.setSourceRGBA(...track); cr.newSubPath(); cr.arc(x, y, r, 0, 2 * Math.PI); cr.stroke(); }
    if (part > 0) { cr.setSourceRGBA(...colour); cr.newSubPath(); cr.arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * Math.min(1, part)); cr.stroke(); }
}
// "rgba(1,2,3,.5)" or "#rrggbb" as four numbers for cairo
export function col(c, a = null) {
    const m = String(c).match(/^rgba?\(([^)]+)\)/);
    if (m) { const v = m[1].split(',').map(Number); return [v[0] / 255, v[1] / 255, v[2] / 255, a ?? v[3] ?? 1]; }
    return rgb(c).concat(a ?? 1);
}
// The line in the middle of an empty widget.
export function Empty(ctx, text, sub = '') {
    return V({x: 'center', y: 'center', grow: true, gap: 3, style: 'padding:0 16px;'}, T(text, {size: 13, w: 600, c: ctx.pal.sec, x: 'center', align: 'center', lines: 3}),
        sub ? T(sub, {size: 11, c: ctx.pal.ter, x: 'center', align: 'center', lines: 3}) : null);
}
