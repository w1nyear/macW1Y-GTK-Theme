// SPDX-License-Identifier: GPL-3.0-or-later
// A piece of live data shared by the widgets that show it. It runs only while
// somebody looks at it.
import GLib from 'gi://GLib';
import Soup from 'gi://Soup';

export class Source {
    // start(source) begins the work and returns a function that ends it
    constructor(start) { this.value = null; this._start = start; this._subs = new Set(); this._stop = null; this._end = 0; }
    subscribe(fn) {
        const sub = {fn};
        this._subs.add(sub);
        if (this._end) { GLib.source_remove(this._end); this._end = 0; }
        else if (this._subs.size === 1) {
            try { this._stop = this._start(this) ?? null; } catch (e) { console.warn(`[widgets] source: ${e}\n${e.stack}`); }
        }
        return () => {
            this._subs.delete(sub);
            // a redraw lets go and takes again at once: wait a moment
            if (!this._subs.size && !this._end) this._end = GLib.timeout_add(GLib.PRIORITY_LOW, 3000, () => { this._end = 0; this._finish(); return GLib.SOURCE_REMOVE; });
        };
    }
    set(value) { this.value = value; this.changed(); }
    changed() { for (const s of [...this._subs]) { try { s.fn(); } catch (e) { console.warn(`[widgets] update: ${e}`); } } }
    _finish() { const s = this._stop; this._stop = null; try { s?.(); } catch (e) { console.warn(`[widgets] stop: ${e}`); } }
    kill() { if (this._end) GLib.source_remove(this._end); this._end = 0; this._subs.clear(); this._finish(); }
}

const all = new Map();
export function shared(key, start) {
    let s = all.get(key);
    if (!s) all.set(key, s = new Source(start));
    return s;
}
export function endAll() { for (const s of all.values()) s.kill(); all.clear(); _session?.abort(); _session = null; }

export function poll(seconds, fn) {
    fn();
    const id = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, seconds, () => { fn(); return GLib.SOURCE_CONTINUE; });
    return () => GLib.source_remove(id);
}

let _session = null;
export function fetch(url, {headers = {}, method = 'GET', body = null} = {}) {
    _session ??= new Soup.Session({user_agent: 'Mozilla/5.0 (X11; Linux x86_64) macW1Y-widgets', timeout: 20});
    return new Promise((ok, bad) => {
        const m = Soup.Message.new(method, url);
        if (!m) { bad(new Error('address')); return; }
        for (const [k, v] of Object.entries(headers)) m.request_headers.append(k, v);
        if (body !== null) m.set_request_body_from_bytes('application/json', new GLib.Bytes(new TextEncoder().encode(body)));
        _session.send_and_read_async(m, GLib.PRIORITY_LOW, null, (s, r) => {
            try {
                const b = s.send_and_read_finish(r);
                if (m.status_code >= 400) throw new Error(`HTTP ${m.status_code}`);
                ok(b.get_data() ?? new Uint8Array());
            } catch (e) { bad(e); }
        });
    });
}
export const fetchText = async (u, o) => new TextDecoder().decode(await fetch(u, o));
export const fetchJson = async (u, o) => JSON.parse(await fetchText(u, o));

const CACHE = `${GLib.get_user_cache_dir()}/macw1y/widgets`;
// A picture from the web as a file; value is its path, or null until it is there.
export function picture(url) {
    if (!url) return null;
    if (url.startsWith('file://')) return shared(`pic:${url}`, s => { s.value = GLib.filename_from_uri(url)[0]; });
    return shared(`pic:${url}`, s => {
        const f = `${CACHE}/${GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, url, -1).slice(0, 32)}`;
        if (GLib.file_test(f, GLib.FileTest.EXISTS)) { s.value = f; return; }
        fetch(url).then(b => { GLib.mkdir_with_parents(CACHE, 0o700); GLib.file_set_contents(f, b); s.set(f); }).catch(e => console.debug(`[widgets] picture: ${e}`));
    });
}
export function readJson(path, otherwise = null) {
    try { return JSON.parse(new TextDecoder().decode(GLib.file_get_contents(path)[1])); } catch (_) { return otherwise; }
}
export function writeJson(path, data) {
    try { GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o700); GLib.file_set_contents(path, JSON.stringify(data)); } catch (e) { console.warn(`[widgets] ${path}: ${e}`); }
}
