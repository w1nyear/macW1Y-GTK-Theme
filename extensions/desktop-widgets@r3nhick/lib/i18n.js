// SPDX-License-Identifier: GPL-3.0-or-later
// Widget strings: tr(English, Russian, Ukrainian), the way our C apps do it.
import GLib from 'gi://GLib';

const CONF = `${GLib.get_user_config_dir()}/mac-styling/locale`;
let _lang = null;

export function lang() {
    if (_lang) return _lang;
    let from = globalThis._macModpackLocale ?? '';
    if (!from) {
        try { from = new TextDecoder().decode(GLib.file_get_contents(CONF)[1]).trim(); } catch (_) {}
    }
    if (!from || from === 'auto' || from === 'system') from = GLib.get_language_names()[0] ?? 'en';
    _lang = from.toLowerCase().split(/[_.@-]/)[0];
    return _lang;
}
export const resetLang = () => { _lang = null; };

export function tr(en, ru, uk) {
    const l = lang();
    return l === 'ru' ? ru ?? en : l === 'uk' ? uk ?? ru ?? en : en;
}

// plural(3, ['hour', 'hours'], ['час', 'часа', 'часов'], ['година', 'години', 'годин'])
export function plural(n, en, ru, uk) {
    const l = lang(), a = Math.abs(Math.trunc(n));
    if (l !== 'ru' && l !== 'uk') return en[a === 1 ? 0 : 1];
    const w = l === 'ru' ? ru : uk, d = a % 10, h = a % 100;
    return w[d === 1 && h !== 11 ? 0 : d >= 2 && d <= 4 && (h < 12 || h > 14) ? 1 : 2];
}

const fmtCache = new Map();
export function dateFmt(ms, opts, tz) {
    const key = JSON.stringify(opts) + (tz ?? '');
    let f = fmtCache.get(key);
    if (!f) {
        const loc = (GLib.get_language_names().find(x => x.includes('_')) ?? 'en_US').split('.')[0].replace('_', '-');
        const own = loc.startsWith(lang()) ? loc : lang();
        try { f = new Intl.DateTimeFormat(own, {...opts, ...tz ? {timeZone: tz} : {}}); } catch (_) { f = new Intl.DateTimeFormat('en-US', opts); }
        fmtCache.set(key, f);
    }
    return f.format(ms);
}

export function firstWeekday() { // 0 = Sunday
    try {
        const l = (GLib.getenv('LC_TIME') || GLib.getenv('LANG') || '').split('.')[0];
        return /^(en_US|en_CA|ja|ko|he|zh_TW|pt_BR|es_MX|hi|th)/.test(l) ? 0 : 1;
    } catch (_) { return 1; }
}
