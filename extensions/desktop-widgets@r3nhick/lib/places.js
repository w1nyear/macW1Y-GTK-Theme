// SPDX-License-Identifier: GPL-3.0-or-later
// Cities from the GWeather database: {name, country, lat, lon, tz}
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {shared} from './source.js';
import {CITY} from './cities.js';
import {tr} from './i18n.js';

let GWeather = null, Geoclue = null;
try { GWeather = (await import('gi://GWeather?version=4.0')).default; } catch (_) {}
try { Geoclue = (await import('gi://Geoclue?version=2.0')).default; } catch (_) {}

const world = () => GWeather?.Location.get_world() ?? null;
function describe(l) {
    if (!l?.has_coords()) return null;
    const [lat, lon] = l.get_coords();
    const en = l.get_english_name?.() ?? l.get_name(), own = CITY[en === 'Kiev' ? 'Kyiv' : en];
    return {name: own ? tr(en, ...own) : l.get_name(), country: l.get_country_name() ?? '', lat, lon, tz: l.get_timezone()?.get_identifier() ?? GLib.TimeZone.new_local().get_identifier()};
}
let list = null;
function cities() {
    if (list) return list;
    list = [];
    const walk = l => {
        if (l.get_level() === GWeather.LocationLevel.CITY) list.push(l);
        for (let c = l.next_child(null); c; c = l.next_child(c)) walk(c);
    };
    const w = world();
    if (w) walk(w);
    return list;
}
const fold = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replaceAll('ё', 'е');

export function search(text, max = 8) {
    const q = fold(text.trim());
    if (!q || !GWeather) return [];
    const head = [], rest = [], seen = new Set();
    for (const l of cities()) {
        const a = fold(l.get_name() ?? ''), b = fold(l.get_english_name?.() ?? ''), c = fold(CITY[l.get_english_name?.() ?? '']?.join('|') ?? '');
        const hit = a.startsWith(q) || b.startsWith(q) || c.startsWith(q) || c.includes(`|${q}`) ? head : a.includes(q) || b.includes(q) || c.includes(q) ? rest : null;
        if (!hit) continue;
        const d = describe(l), k = d && `${d.name}|${d.country}`;
        if (d && !seen.has(k)) { seen.add(k); hit.push(d); }
        if (head.length >= max) break;
    }
    return [...head, ...rest].slice(0, max);
}
const SAME = {'Europe/Kyiv': 'Europe/Kiev', 'Asia/Kolkata': 'Asia/Calcutta', 'Asia/Ho_Chi_Minh': 'Asia/Saigon', 'Asia/Kathmandu': 'Asia/Katmandu', 'Asia/Yangon': 'Asia/Rangoon'}; // zones that changed their names
export function byZone(id, other = true) {
    const names = [id, SAME[id], ...Object.keys(SAME).filter(k => SAME[k] === id)].filter(Boolean).map(z => z.split('/').pop());
    for (const l of cities()) if (l.get_timezone()?.get_identifier() === id && names.includes((l.get_english_name?.() ?? '').replaceAll(' ', '_'))) { const d = describe(l); if (d) return d; }
    for (const l of cities()) if (l.get_timezone()?.get_identifier() === id) return describe(l);
    const two = other && (SAME[id] ?? Object.keys(SAME).find(k => SAME[k] === id));
    return two ? byZone(two, false) : null;
}
export const nearest = (lat, lon) => { try { return describe(world()?.find_nearest_city(lat, lon)); } catch (_) { return null; }};

// Where this computer is: location services when they are on, or else the
// largest known city of the time zone.
export const here = shared('here', s => {
    const zone = () => byZone(GLib.TimeZone.new_local().get_identifier());
    const set = new Gio.Settings({schema_id: 'org.gnome.system.location'});
    const look = () => {
        if (!Geoclue || !set.get_boolean('enabled')) { s.set(zone()); return; }
        Geoclue.Simple.new('org.gnome.Shell', Geoclue.AccuracyLevel.CITY, null, (_o, r) => {
            try {
                const l = Geoclue.Simple.new_finish(r).get_location(), c = nearest(l.latitude, l.longitude);
                s.set({...c ?? zone(), lat: l.latitude, lon: l.longitude, own: true});
            } catch (_) { s.set(zone()); }
        });
    };
    look();
    const id = set.connect('changed::enabled', look), t = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 1800, () => { look(); return GLib.SOURCE_CONTINUE; });
    return () => { set.disconnect(id); GLib.source_remove(t); };
});
