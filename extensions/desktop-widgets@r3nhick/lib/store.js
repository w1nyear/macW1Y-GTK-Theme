// SPDX-License-Identifier: GPL-3.0-or-later
// Which widgets there are and where. layout-json holds
//   {version: 27, widgets: [{id, kind, size, x, y, w, h, mon, rx, ry, config}], nc: [{id, kind, size, config}]}
// x, y, w, h are stage pixels (the desktop icons keep clear of them); mon and
// rx, ry say the same relative to the monitor, for when the monitors change.
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {scale} from './ui.js';

export const CELL = 164, GAP = 16, STEP = CELL + GAP;
export const SIZES = { // cells
    small: [1, 1], medium: [2, 1], large: [2, 2], xlarge: [4, 2], xlportrait: [2, 4],
};
export const points = size => SIZES[size].map(n => n * STEP - GAP);
export const pixels = size => points(size).map(n => n * scale());
export const newId = () => GLib.uuid_string_random().slice(0, 8);

// the widgets of the extension that was here before this one
const OLD = {
    clock: 'clock-city', digitalclock: 'clock-digital', binaryclock: 'clock-digital', calendar: 'calendar-month', weather: 'weather-forecast',
    photos: 'photos-featured', notes: 'notes-folder', todo: 'reminders-list', battery: 'batteries', screentime: 'screentime-activity',
    music: 'music-playing', applauncher: 'shortcuts-folder', quicktoggles: 'shortcuts-folder', folder: 'files-recents',
};

export function load(settings) {
    const text = settings.get_string('layout-json');
    if (!text) return {widgets: [], nc: []};
    let d;
    try { d = JSON.parse(text); } catch (e) {
        console.warn(`[widgets] layout: ${e}`);
        settings.set_string('layout-json-backup', text);
        return {widgets: [], nc: []};
    }
    if (d.version === 27) {
        const ok = w => w && typeof w.kind === 'string' && SIZES[w.size];
        return {widgets: (d.widgets ?? []).filter(ok), nc: (d.nc ?? []).filter(ok)};
    }
    settings.set_string('layout-json-backup', text); // the old layout stays there
    for (const k of ['style-border-radius', 'blur-radius-px', 'tint-alpha-pct', 'style-shadow-size']) settings.reset(k); // these were for the old look
    const widgets = [];
    for (const w of d.widgets ?? []) {
        const kind = OLD[w.type];
        if (kind) widgets.push({id: newId(), kind, size: ['medium', 'large'].includes(w.size) ? w.size : 'small', x: w.x ?? 0, y: w.y ?? 0, config: {}, place: true});
    }
    return {widgets, nc: []};
}

export function save(settings, {widgets, nc}) {
    const pick = (w, keys) => Object.fromEntries(keys.filter(k => w[k] !== undefined).map(k => [k, w[k]]));
    settings.set_string('layout-json', JSON.stringify({
        version: 27,
        widgets: widgets.map(w => pick(w, ['id', 'kind', 'size', 'x', 'y', 'w', 'h', 'mon', 'rx', 'ry', 'config'])),
        nc: nc.map(w => pick(w, ['id', 'kind', 'size', 'config'])),
    }));
}

const LM = Main.layoutManager;
const key = i => i === LM.primaryIndex ? 'primary' : `${i}`;
export function monitorAt(x, y) {
    return LM.monitors.find(m => x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height) ?? LM.primaryMonitor;
}
// the part of a monitor widgets may use
export function area(m) {
    const k = scale(), top = m.index === LM.primaryIndex ? LM.panelBox.height || 30 * k : 30 * k;
    return {x: m.x + GAP * k, y: m.y + Math.max(top, 30 * k) + GAP * k, x2: m.x + m.width - GAP * k, y2: m.y + m.height - GAP * k};
}
export function remember(w) {
    const m = monitorAt(w.x + w.w / 2, w.y + w.h / 2);
    w.mon = key(m.index); w.rx = Math.round(w.x - m.x); w.ry = Math.round(w.y - m.y);
}
export function recall(w) {
    const m = w.mon === 'primary' ? LM.primaryMonitor : LM.monitors[Number(w.mon)];
    [w.w, w.h] = pixels(w.size);
    if (m) { w.x = m.x + w.rx; w.y = m.y + w.ry; }
    clamp(w, m ?? LM.primaryMonitor);
}
export function clamp(w, m = monitorAt(w.x + w.w / 2, w.y + w.h / 2)) {
    const a = area(m);
    w.x = Math.round(Math.max(a.x, Math.min(w.x, a.x2 - w.w)));
    w.y = Math.round(Math.max(a.y, Math.min(w.y, a.y2 - w.h)));
}
const hits = (a, b, g) => a.x < b.x + b.w + g && a.x + a.w + g > b.x && a.y < b.y + b.h + g && a.y + a.h + g > b.y;
export const overlaps = (w, all) => all.find(o => o.id !== w.id && hits(w, o, 0)) ?? null;

// The free place nearest to where w is; with first, the first free one from
// the top left corner, which is where macOS puts a widget that was clicked.
export function findPlace(w, all, {first = false, monitor = null} = {}) {
    const m = monitor ?? monitorAt(w.x + w.w / 2, w.y + w.h / 2), a = area(m), k = scale(), g = GAP * k - 1;
    const xs = new Set(), ys = new Set(), others = all.filter(o => o.id !== w.id);
    for (let x = a.x; x + w.w <= a.x2; x += STEP * k) xs.add(x);
    for (let y = a.y; y + w.h <= a.y2; y += STEP * k) ys.add(y);
    if (!first) for (const o of others) {
        xs.add(o.x + o.w + GAP * k); xs.add(o.x - w.w - GAP * k); xs.add(o.x);
        ys.add(o.y + o.h + GAP * k); ys.add(o.y - w.h - GAP * k); ys.add(o.y);
    }
    let best = null, bd = Infinity;
    for (const y of ys) for (const x of xs) {
        if (x < a.x || y < a.y || x + w.w > a.x2 || y + w.h > a.y2) continue;
        const t = {x, y, w: w.w, h: w.h};
        if (others.some(o => hits(t, o, g))) continue;
        const d = first ? (y - a.y) * 1e5 + x : Math.hypot(x - w.x, y - w.y);
        if (d < bd) { bd = d; best = t; }
    }
    return best ? {x: Math.round(best.x), y: Math.round(best.y)} : null;
}

// Pulls a dragged widget to the lines of its neighbours and of the screen.
export function snap(w, all, m) {
    const a = area(m), k = scale(), G = GAP * k, near = 20 * k;
    const xs = [a.x, a.x2 - w.w], ys = [a.y, a.y2 - w.h];
    for (const o of all) {
        if (o.id === w.id) continue;
        if (o.y < w.y + w.h + 2 * G && o.y + o.h + 2 * G > w.y) xs.push(o.x + o.w + G, o.x - w.w - G);
        if (o.x < w.x + w.w + 2 * G && o.x + o.w + 2 * G > w.x) ys.push(o.y + o.h + G, o.y - w.h - G);
        if (hits(w, o, 3 * G)) { xs.push(o.x, o.x + o.w - w.w); ys.push(o.y, o.y + o.h - w.h); }
    }
    const pull = (v, list) => { const b = list.reduce((p, c) => Math.abs(c - v) < Math.abs(p - v) ? c : p, Infinity); return Math.abs(b - v) <= near ? b : v; };
    const r = {...w, x: pull(w.x, xs), y: pull(w.y, ys)};
    clamp(r, m);
    return {x: r.x, y: r.y};
}
