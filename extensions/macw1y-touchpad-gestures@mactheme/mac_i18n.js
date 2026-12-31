// SPDX-License-Identifier: GPL-3.0-or-later
// macW1Y 0.6 Unified Internationalization & Localization Runtime
// Automatically adapts to Ubuntu system locale and GNOME preferences.

import GLib from 'gi://GLib';

let _debugLocale = null;

export function setDebugLocale(locale) {
    _debugLocale = normalizeLocale(locale);
}

export const RTL_LANGUAGES = new Set(["ar", "fa", "he", "ps", "sd", "skr", "ug", "ur"]);

// One small file per language, read on first use. All languages at once were
// 3 MB of live objects per extension, which made every GC pause visible.
const DATA_DIR = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url.split('?')[0])[0]) + '/mac_i18n_data';
const LOCALES = new Set(["ace","af","ak","am","ar","as","ast","awa","ay","az","ba","be","bg","bho","bn","cjy","cs","de","en","es","et","fa","fr","gan","hak","he","hi","hne","hr","hsn","hu","it","ja","ko","lt","lv","mag","mwr","nan","nl","om","pcm","pl","pt","ro","ru","sk","skr","sl","sr","th","tr","uk","vi","wuu","yue","zh","zh_tw"]);
const _loaded = new Map();

function dictionary(lang) {
    if (!LOCALES.has(lang)) return null;
    let words = _loaded.get(lang);
    if (!words) {
        try {
            words = JSON.parse(new TextDecoder().decode(GLib.file_get_contents(`${DATA_DIR}/${lang}.json`)[1]));
        } catch (e) {
            console.error(`[mac_i18n] ${lang}: ${e}`);
            words = {};
        }
        _loaded.set(lang, words);
    }
    return words;
}

// The locale file is looked at once in a while, not for every string
const LOCALE_TTL_US = 2000000;
let _locale = null;
let _localeAt = 0;
let _localeFrom = null;

/**
 * Get active system locale code (e.g. 'uk', 'en', 'pl', 'de', 'fr', etc.)
 * Checks GLib.get_language_names() in order of preference.
 */
export function normalizeLocale(value) {
    const norm = String(value || '').trim().toLowerCase().replaceAll('-', '_').split(/[.@]/)[0];
    if (norm === 'c' || norm === 'posix') return 'en';
    if (LOCALES.has(norm)) return norm;
    const base = norm.split('_')[0];
    return LOCALES.has(base) ? base : null;
}

export function getLocale() {
    if (_debugLocale) return _debugLocale;
    const now = GLib.get_monotonic_time();
    if (_locale && _localeFrom === globalThis._macModpackLocale && now - _localeAt < LOCALE_TTL_US)
        return _locale;
    _localeFrom = globalThis._macModpackLocale;
    _localeAt = now;
    _locale = findLocale();
    return _locale;
}

function findLocale() {
    try {
        if (typeof globalThis._macModpackLocale === 'string' && globalThis._macModpackLocale) {
            const loc = normalizeLocale(globalThis._macModpackLocale) || '';
            if (LOCALES.has(loc)) return loc;
            const base = loc.split('_')[0].split('-')[0];
            if (LOCALES.has(base)) return base;
        }
    } catch (_) {}
    try {
        const file = `${GLib.get_home_dir()}/.config/mac-styling/locale`;
        if (GLib.file_test(file, GLib.FileTest.EXISTS)) {
            const [ok, bytes] = GLib.file_get_contents(file);
            if (ok) {
                const s = normalizeLocale(new TextDecoder().decode(bytes)) || '';
                if (s && LOCALES.has(s)) return s;
                const base = s.split('_')[0];
                if (base && LOCALES.has(base)) return base;
            }
        }
    } catch (_) {}
    try {
        const langs = GLib.get_language_names();
        for (const l of langs) {
            if (!l || l === 'C' || l === 'POSIX') continue;
            const fullNorm = normalizeLocale(l) || '';
            if (LOCALES.has(fullNorm)) {
                return fullNorm;
            }
            const code = fullNorm.split('_')[0];
            if (code && LOCALES.has(code)) {
                return code;
            }
        }
    } catch (_) {}
    return 'en';
}

/**
 * Returns true if the active language is right-to-left (e.g. Arabic, Hebrew, Persian).
 */
export function isRTL() {
    return RTL_LANGUAGES.has(getLocale());
}

/**
 * Translate a key into the active system language.
 * Falls back to English if the key is missing in active locale.
 */
export function t(key, fallback, overrideLocale = null) {
    const lang = overrideLocale ? normalizeLocale(overrideLocale) || 'en' : getLocale();
    const own = dictionary(lang)?.[key];
    if (own !== undefined) return own;
    const english = dictionary('en')?.[key];
    if (english !== undefined) return english;
    return fallback !== undefined ? fallback : key;
}

/**
 * Formatted translation with parameter replacement, e.g. {query}, {time}, {rpm}
 */
export function tf(key, params = {}, fallback, overrideLocale = null) {
    let str = t(key, fallback, overrideLocale);
    for (const [k, v] of Object.entries(params)) {
        str = str.replaceAll(`{${k}}`, () => String(v));
    }
    return str;
}
