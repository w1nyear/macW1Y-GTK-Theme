// SPDX-License-Identifier: GPL-3.0-or-later
// What this computer knows: batteries, music, notes, photos, recent files,
// devices and the time spent in apps.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {shared, poll, readJson, writeJson} from '../lib/source.js';
import {tr} from '../lib/i18n.js';

const un = v => v instanceof GLib.Variant ? v.recursiveUnpack() : v;
function call(bus, name, path, iface, method, args = null, timeout = 4000) {
    return new Promise((ok, bad) => bus.call(name, path, iface, method, args, null, Gio.DBusCallFlags.NONE, timeout, null, (b, r) => { try { ok(b.call_finish(r).recursiveUnpack()); } catch (e) { bad(e); } }));
}
// collects a burst of signals into one call
function calm(ms, fn) {
    let id = 0;
    const f = () => { if (!id) id = GLib.timeout_add(GLib.PRIORITY_LOW, ms, () => { id = 0; fn(); return GLib.SOURCE_REMOVE; }); };
    f.end = () => { if (id) GLib.source_remove(id); id = 0; };
    return f;
}

// ---- batteries ----
const PART = {1: 'computer', 2: 'laptop', 3: 'monitor', 4: 'phone', 5: 'mouse', 6: 'keyboard', 8: 'phone', 9: 'music', 10: 'tablet', 12: 'gamepad', 13: 'pen', 14: 'touchpad', 17: 'headset', 18: 'speaker', 19: 'headphones', 22: 'headphones'};
// value: [{name, kind, pct, charging}]
export const batteries = shared('batteries', s => {
    const bus = Gio.DBus.system, UP = 'org.freedesktop.UPower';
    const look = calm(200, async () => {
        try {
            const [paths] = await call(bus, UP, '/org/freedesktop/UPower', UP, 'EnumerateDevices'), list = [];
            for (const p of paths) {
                const [d] = await call(bus, UP, p, 'org.freedesktop.DBus.Properties', 'GetAll', new GLib.Variant('(s)', [`${UP}.Device`]));
                if (d.Type === 1 || !d.IsPresent && d.Type === 2 || (d.Percentage === 0 && d.State === 0)) continue;
                const kind = PART[d.Type === 2 && !d.PowerSupply ? 5 : d.Type] ?? 'device';
                const own = kind === 'laptop' ? tr('This Computer', 'Этот компьютер', 'Цей комп’ютер') : d.Model || d.Vendor || tr('Device', 'Устройство', 'Пристрій');
                list.push({name: own, kind, pct: Math.round(d.Percentage), charging: d.State === 1 || d.State === 4 || d.State === 5});
            }
            list.sort((a, b) => (b.kind === 'laptop') - (a.kind === 'laptop') || a.name.localeCompare(b.name));
            s.set(list);
        } catch (e) { console.debug(`[widgets] batteries: ${e}`); s.set([]); }
    });
    const id = bus.signal_subscribe(UP, null, null, null, null, Gio.DBusSignalFlags.NONE, look);
    look();
    return () => { bus.signal_unsubscribe(id); look.end(); };
});

// ---- music ----
const PLAYED = `${GLib.get_user_data_dir()}/macw1y/recently-played.json`;
// value: {now: {title, artist, album, art, playing, player} | null, recent: [...]}
export const music = shared('music', s => {
    const bus = Gio.DBus.session, MP = 'org.mpris.MediaPlayer2', recent = readJson(PLAYED, []);
    const keep = t => { // the picture of a player lives in its own temporary files
        const key = `${t.title}|${t.artist}`, at = recent.findIndex(r => `${r.title}|${r.artist}` === key);
        if (at === 0 && recent[0].art) return;
        const old = at >= 0 ? recent.splice(at, 1)[0] : null, e = {title: t.title, artist: t.artist, album: t.album, player: t.player, art: old?.art ?? null};
        if (!e.art && t.art?.startsWith('http')) e.art = t.art;
        else if (!e.art && t.art?.startsWith('file:')) {
            const to = `${GLib.get_user_cache_dir()}/macw1y/widgets/art-${GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, `${t.album}|${t.artist}|${t.album ? '' : t.title}`, -1).slice(0, 24)}`;
            try { GLib.mkdir_with_parents(GLib.path_get_dirname(to), 0o700); Gio.File.new_for_uri(t.art).copy(Gio.File.new_for_path(to), Gio.FileCopyFlags.OVERWRITE, null, null); e.art = GLib.filename_to_uri(to, null); } catch (_) {}
        }
        recent.unshift(e); recent.length = Math.min(recent.length, 24);
        writeJson(PLAYED, recent);
    };
    const look = calm(250, async () => {
        let best = null;
        try {
            const [names] = await call(bus, 'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'ListNames');
            for (const n of names.filter(x => x.startsWith(`${MP}.`) && !x.includes('playerctld'))) {
                try {
                    const [d] = await call(bus, n, '/org/mpris/MediaPlayer2', 'org.freedesktop.DBus.Properties', 'GetAll', new GLib.Variant('(s)', [`${MP}.Player`]), 1500);
                    const m = d.Metadata ?? {}, title = m['xesam:title'];
                    if (!title) continue;
                    const t = {title, artist: [m['xesam:artist'] ?? []].flat().join(', '), album: m['xesam:album'] ?? '', art: m['mpris:artUrl'] || null, playing: d.PlaybackStatus === 'Playing', player: n};
                    if (!best || (t.playing && !best.playing)) best = t;
                } catch (_) {}
            }
            if (best?.playing) keep(best);
        } catch (e) { console.debug(`[widgets] music: ${e}`); }
        s.set({now: best, recent});
    });
    const ids = [bus.signal_subscribe(null, 'org.freedesktop.DBus.Properties', 'PropertiesChanged', '/org/mpris/MediaPlayer2', null, Gio.DBusSignalFlags.NONE, look),
        bus.signal_subscribe('org.freedesktop.DBus', 'org.freedesktop.DBus', 'NameOwnerChanged', null, MP, Gio.DBusSignalFlags.MATCH_ARG0_NAMESPACE, look)];
    s.value = {now: null, recent};
    look();
    return () => { ids.forEach(i => bus.signal_unsubscribe(i)); look.end(); };
});
export const player = (name, method) => call(Gio.DBus.session, name, '/org/mpris/MediaPlayer2', 'org.mpris.MediaPlayer2.Player', method).catch(e => console.debug(`[widgets] player: ${e}`));
export const raisePlayer = name => call(Gio.DBus.session, name, '/org/mpris/MediaPlayer2', 'org.mpris.MediaPlayer2', 'Raise').catch(() => {});

// ---- files that change under us ----
function watched(path, fn) {
    const f = Gio.File.new_for_path(path), look = calm(300, fn);
    let m = null;
    try { m = f.monitor(Gio.FileMonitorFlags.WATCH_MOVES, null); m.connect('changed', look); } catch (_) {}
    fn();
    return () => { m?.cancel(); look.end(); };
}

// ---- notes (our Notes app) ----
// value: {folders, notes: [{title, text, folder, at, pinned}]}
export const notes = shared('notes', s => watched(`${GLib.get_user_data_dir()}/mac-notes/notes.json`, () => {
    const d = readJson(`${GLib.get_user_data_dir()}/mac-notes/notes.json`, {notes: [], folders: []});
    const list = (d.notes ?? []).filter(n => !n.deleted).map(n => {
        const lines = (n.text ?? '').replace(/\ufffc/g, '').split('\n').map(l => l.trim()).filter(Boolean);
        return {title: lines[0] ?? tr('New Note', 'Новая заметка', 'Нова нотатка'), text: lines.slice(1).join('\n'), folder: n.folder, at: n.modified > 1e12 ? n.modified : n.modified * 1000, made: n.created > 1e12 ? n.created : n.created * 1000, pinned: !!n.pinned};
    });
    list.sort((a, b) => b.pinned - a.pinned || b.at - a.at);
    s.set({folders: (d.folders ?? []).map(f => typeof f === 'string' ? f : f.name).filter(Boolean), notes: list});
}));

// ---- photos ----
const THUMBS = `${GLib.get_user_cache_dir()}/macw1y/widgets/photos`;
export const picturesDir = () => GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) ?? GLib.get_home_dir();
const IMG = /\.(jpe?g|png|webp|heic|heif|avif|tiff?)$/i;
// value: [{path, at}] of a folder and the folders in it
export const photos = (dir, skip = true) => shared(`photos:${dir}:${skip}`, s => poll(3600, () => {
    const found = [], todo = [[dir, 0]], c = new Gio.Cancellable();
    const next = () => {
        const [d, depth] = todo.shift() ?? [];
        if (!d || found.length > 4000) { s.set(found.sort((a, b) => b.at - a.at)); return; }
        Gio.File.new_for_path(d).enumerate_children_async('standard::name,standard::type,standard::size,time::modified', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, c, (o, r) => {
            let e = null;
            try { e = o.enumerate_children_finish(r); } catch (_) { next(); return; }
            const more = () => e.next_files_async(200, GLib.PRIORITY_LOW, c, (x, q) => {
                let l = [];
                try { l = x.next_files_finish(q); } catch (_) {}
                if (!l.length) { e.close_async(GLib.PRIORITY_LOW, null, null); next(); return; }
                for (const i of l) {
                    const n = i.get_name();
                    if (n.startsWith('.')) continue;
                    if (i.get_file_type() === Gio.FileType.DIRECTORY) { if (depth < 4 && !(skip && /^(screenshots?|снимки экрана|знімки екрана)$/i.test(n))) todo.push([`${d}/${n}`, depth + 1]); }
                    else if (IMG.test(n) && !(skip && /^(screenshot|снимок экрана|знімок екрана)/i.test(n))) found.push({path: `${d}/${n}`, at: (i.get_modification_date_time()?.to_unix() ?? 0) * 1000, size: i.get_size()});
                }
                more();
            });
            more();
        });
    };
    next();
}));
// A copy of a picture small enough for a widget; value is its path.
export const small = (path, side = 800) => shared(`small:${side}:${path}`, s => {
    const f = Gio.File.new_for_path(path);
    let tag = '';
    try { tag = f.query_info('etag::value', Gio.FileQueryInfoFlags.NONE, null).get_etag(); } catch (_) { return; }
    const to = `${THUMBS}/${GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, `${path}|${tag}|${side}`, -1).slice(0, 32)}.jpg`;
    if (GLib.file_test(to, GLib.FileTest.EXISTS)) { s.value = to; return; }
    f.read_async(GLib.PRIORITY_LOW, null, (o, r) => {
        try {
            GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(o.read_finish(r), side, side, true, null, (_p, q) => {
                try {
                    const p = GdkPixbuf.Pixbuf.new_from_stream_finish(q);
                    GLib.mkdir_with_parents(THUMBS, 0o700);
                    (p.apply_embedded_orientation() ?? p).savev(to, 'jpeg', ['quality'], ['90']);
                    s.set(to);
                } catch (e) { console.debug(`[widgets] picture: ${e}`); }
            });
        } catch (e) { console.debug(`[widgets] picture: ${e}`); }
    });
});

// ---- recent files ----
// value: [{uri, name, type, at}], newest first
export const recents = shared('recents', s => {
    const path = `${GLib.get_user_data_dir()}/recently-used.xbel`;
    return watched(path, () => {
        const b = new GLib.BookmarkFile(), list = [];
        try {
            b.load_from_file(path);
            for (const uri of b.get_uris()) {
                if (!uri.startsWith('file://')) continue;
                const file = GLib.filename_from_uri(uri)[0];
                let at = 0, type = '';
                try { at = b.get_visited_date_time?.(uri).to_unix() ?? 0; at = Math.max(at, b.get_modified_date_time?.(uri).to_unix() ?? 0); type = b.get_mime_type(uri); } catch (_) {}
                list.push({uri, file, name: GLib.path_get_basename(file), type, at: at * 1000});
            }
        } catch (_) {}
        list.sort((x, y) => y.at - x.at);
        const out = [];
        for (const f of list) { if (GLib.file_test(f.file, GLib.FileTest.EXISTS)) out.push(f); if (out.length >= 60) break; }
        s.set(out);
    });
});
// the preview the file manager made, or null
export function thumbnail(uri) {
    const n = GLib.compute_checksum_for_string(GLib.ChecksumType.MD5, uri, -1);
    return ['x-large', 'large', 'normal'].map(d => `${GLib.get_user_cache_dir()}/thumbnails/${d}/${n}.png`).find(f => GLib.file_test(f, GLib.FileTest.EXISTS)) ?? null;
}

// ---- devices ----
const SEEN = `${GLib.get_user_data_dir()}/macw1y/devices-seen.json`;
// value: [{id, name, icon, on, seen, place}]
export const devices = shared('devices', s => {
    const bus = Gio.DBus.system, BZ = 'org.bluez', seen = readJson(SEEN, {});
    s.place = null;
    const look = calm(300, async () => {
        try {
            const [all] = await call(bus, BZ, '/', 'org.freedesktop.DBus.ObjectManager', 'GetManagedObjects'), list = [], now = Date.now();
            let changed = false;
            for (const o of Object.values(all)) {
                const d = o['org.bluez.Device1'];
                if (!d?.Paired) continue;
                const id = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, d.Address, -1).slice(0, 16);
                if (d.Connected) { if (!seen[id] || now - seen[id].at > 60000) { seen[id] = {at: now, place: s.place}; changed = true; } }
                list.push({id, name: d.Alias ?? d.Name, icon: d.Icon ?? 'bluetooth', on: d.Connected, seen: d.Connected ? now : seen[id]?.at ?? 0, place: d.Connected ? s.place : seen[id]?.place ?? null});
            }
            if (changed) writeJson(SEEN, seen);
            list.sort((a, b) => b.on - a.on || b.seen - a.seen || a.name.localeCompare(b.name));
            s.set(list);
        } catch (e) { console.debug(`[widgets] devices: ${e}`); s.set([]); }
    });
    const ids = [bus.signal_subscribe(BZ, 'org.freedesktop.DBus.Properties', 'PropertiesChanged', null, 'org.bluez.Device1', Gio.DBusSignalFlags.NONE, look), bus.signal_subscribe(BZ, 'org.freedesktop.DBus.ObjectManager', null, null, null, Gio.DBusSignalFlags.NONE, look)];
    look();
    return () => { ids.forEach(i => bus.signal_unsubscribe(i)); look.end(); };
});

// ---- screen time ----
// Seconds each app was in front, by hour: {"2027-01-02": {app: [24 numbers]}}.
// It is counted only while a Screen Time widget exists and stays on this computer.
const SPENT = `${GLib.get_user_data_dir()}/macw1y/screen-time.json`;
export const dayKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const spent = shared('spent', s => {
    const data = readJson(SPENT, {}), tracker = Shell.WindowTracker.get_default();
    let last = GLib.get_monotonic_time(), app = tracker.focus_app?.get_id() ?? null, saved = 0;
    const idle = global.backend.get_core_idle_monitor?.() ?? null;
    const count = () => {
        const now = GLib.get_monotonic_time(), sec = (now - last) / 1e6;
        last = now;
        // not while locked, asleep or away for five minutes
        if (app && sec < 90 && !Main.sessionMode.isLocked && (idle?.get_idletime() ?? 0) < 300000) {
            const d = new Date(), day = data[dayKey(d)] ??= {}, h = day[app] ??= Array(24).fill(0);
            h[d.getHours()] = Math.round((h[d.getHours()] + sec) * 10) / 10;
        }
        app = tracker.focus_app?.get_id() ?? null;
    };
    const id = tracker.connect('notify::focus-app', count);
    s.value = data;
    const t = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 30, () => {
        count();
        if (++saved % 2 === 0) {
            const old = dayKey(new Date(Date.now() - 30 * 864e5));
            for (const k of Object.keys(data)) if (k < old) delete data[k];
            writeJson(SPENT, data);
            s.changed();
        }
        return GLib.SOURCE_CONTINUE;
    });
    return () => { count(); tracker.disconnect(id); GLib.source_remove(t); writeJson(SPENT, data); };
});
