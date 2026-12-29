import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop';
import Clutter from 'gi://Clutter';

let _cachedWallClock = null;

export const HINT_TIMEOUT = 4;
export const CROSSFADE_TIME = 500;


export const DATETIME_TOP_FRACTION = 0.07;
export const HINT_VERTICAL_FRACTION = 0.875;
export const HINT_NOTIF_MARGIN = 16;
export const FADE_OUT_SCALE = 0.3;


export const DATE_LABEL_HEIGHT = 24;
export const TIME_LABEL_HEIGHT_FALLBACK = 128;


export const PROMPT_BLUR_RADIUS = 50;
export const PROMPT_BLUR_BRIGHTNESS = 1.0;


export const CANCEL_BUTTON_HOVER_OVERLAY_ALPHA = 0.12;
export const CANCEL_BUTTON_ACTIVE_OVERLAY_ALPHA = 0.24;
export const CANCEL_BUTTON_WIDTH = 34;
export const CANCEL_BUTTON_HEIGHT = 34;
export const CANCEL_BUTTON_X_OFFSET = 0;
export const CANCEL_BUTTON_Y_OFFSET = 0;


export const AVATAR_BUTTON_WIDTH = 56;
export const AVATAR_BUTTON_HEIGHT = 56;
export const AVATAR_BUTTON_X_OFFSET = 0;
export const AVATAR_BUTTON_Y_OFFSET = 0;


export const A11Y_BUTTON_WIDTH = 34;
export const A11Y_BUTTON_HEIGHT = 34;
export const A11Y_BUTTON_X_OFFSET = 0;
export const A11Y_BUTTON_Y_OFFSET = 0;


export const SESSION_BUTTON_WIDTH = 34;
export const SESSION_BUTTON_HEIGHT = 34;
export const SESSION_BUTTON_X_OFFSET = 0;
export const SESSION_BUTTON_Y_OFFSET = 0;



export const NOTIF_BLUR_RADIUS = 50;
export const NOTIF_BLUR_BRIGHTNESS = 1.0;
export const NOTIF_BLUR_NAME = 'wack-notif-blur';
export const NOTIF_CARD_RADIUS = 12;


export const CUPERTINO_PROMPT_VERTICAL_FRACTION = 0.9575;
export const CUPERTINO_CHIP_VERTICAL_FRACTION = 0.9025;
export { CUPERTINO_PROMPT_WHITE_BLEND_ALPHA } from './colorUtils.js';


export const MAX_VISIBLE_CARDS = 3;


export const CUPERTINO_UNLOCK_PANEL_FADE = 0;
export const CUPERTINO_UNLOCK_TSO_DELAY = 0;
export const CUPERTINO_UNLOCK_FADE_DURATION = 400;


export const CROSSFADE_SPEED_SLOW = 400;
export const CROSSFADE_SPEED_FAST = 300;

export function normalizeLocaleTag(rawLocale) {
    if (!rawLocale || typeof rawLocale !== 'string')
        return undefined;

    const trimmed = rawLocale.trim();
    if (!trimmed || trimmed === 'C' || trimmed === 'POSIX')
        return undefined;

    const tag = trimmed.split('.')[0].replace('_', '-');
    try {
        const supported = Intl.DateTimeFormat.supportedLocalesOf([tag]);
        return supported.length > 0 ? supported[0] : undefined;
    } catch {
        return undefined;
    }
}

function getModpackOverrideLocale() {
    for (const file of [
        `${GLib.get_home_dir()}/.config/mac-styling/locale`,
        '/etc/macw1y/locale',
    ]) {
        try {
            if (GLib.file_test(file, GLib.FileTest.EXISTS)) {
                const [ok, bytes] = GLib.file_get_contents(file);
                if (ok && bytes) {
                    const raw = new TextDecoder().decode(bytes).trim().toLowerCase();
                    if (raw) {
                        const map = { uk: 'uk-UA', ru: 'ru-RU', en: 'en-US', pl: 'pl-PL', de: 'de-DE', fr: 'fr-FR', es: 'es-ES', it: 'it-IT', pt: 'pt-PT', cs: 'cs-CZ', sk: 'sk-SK', nl: 'nl-NL', ro: 'ro-RO', hu: 'hu-HU', bg: 'bg-BG', tr: 'tr-TR', ja: 'ja-JP', ko: 'ko-KR', zh: 'zh-CN', zh_tw: 'zh-TW' };
                        return normalizeLocaleTag(map[raw] || raw);
                    }
                }
            }
        } catch (_) {}
    }
    return undefined;
}

export function getPrettyDate(style = 'full', wallClock = null, explicitLocale = null) {
    const overrideLoc = getModpackOverrideLocale();
    const targetLocale = overrideLoc ??
        normalizeLocaleTag(explicitLocale) ??
        normalizeLocaleTag(GLib.getenv('LC_TIME')) ??
        normalizeLocaleTag(GLib.getenv('LANG')) ??
        undefined;

    if (style === 'short') {
        if (!overrideLoc) {
            const clock = wallClock ?? (_cachedWallClock ??= new GnomeDesktop.WallClock({ time_only: false }));
            if (clock) {
                const now = GLib.DateTime.new_now_local();
                const full = clock.string_for_datetime(now, 0, true, true, false);

                const datePart = full ? full.split('\u2002')[0].trim() : '';
                if (datePart)
                    return datePart;
            }
        }

        const dtf = new Intl.DateTimeFormat(targetLocale, { weekday: 'short', month: 'short', day: 'numeric' });
        return dtf.format(new Date());
    }


    const dtf = new Intl.DateTimeFormat(targetLocale, { weekday: 'long', month: 'long', day: 'numeric' });
    const parts = dtf.formatToParts(new Date());
    let result = '';
    for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        result += part.value;
        if (part.type === 'weekday') {
            const next = parts[i + 1];
            if (next && next.type === 'literal' && !next.value.includes(',') && !next.value.includes('،') && !next.value.includes('、')) {
                result += ',';
            }
        }
    }
    return result;
}







export function resolveSlideshowXmlContent(xmlText, colorScheme = 0) {
    if (!xmlText)
        return null;


    const yearMatch = xmlText.match(/<year>\s*(\d+)\s*<\/year>/);
    const monthMatch = xmlText.match(/<month>\s*(\d+)\s*<\/month>/);
    const dayMatch = xmlText.match(/<day>\s*(\d+)\s*<\/day>/);
    const hourMatch = xmlText.match(/<hour>\s*(\d+)\s*<\/hour>/);
    const minuteMatch = xmlText.match(/<minute>\s*(\d+)\s*<\/minute>/);
    const secondMatch = xmlText.match(/<second>\s*(\d+)\s*<\/second>/);

    const hasStartTime = yearMatch && monthMatch && dayMatch;
    if (!hasStartTime)
        return null;

    const year = parseInt(yearMatch[1], 10);
    const month = parseInt(monthMatch[1], 10) - 1;
    const day = parseInt(dayMatch[1], 10);
    const hour = hourMatch ? parseInt(hourMatch[1], 10) : 0;
    const minute = minuteMatch ? parseInt(minuteMatch[1], 10) : 0;
    const second = secondMatch ? parseInt(secondMatch[1], 10) : 0;

    const startDate = new Date(year, month, day, hour, minute, second);
    const startMs = startDate.getTime();
    const nowMs = Date.now();
    const elapsedSeconds = Math.max(0, Math.floor((nowMs - startMs) / 1000));


    const items = [];
    const blockRegex = /<(static|transition)[^>]*>([\s\S]*?)<\/\1>/g;
    let match;
    while ((match = blockRegex.exec(xmlText)) !== null) {
        const type = match[1];
        const inner = match[2];
        const durationMatch = inner.match(/<duration>\s*([\d.]+)\s*<\/duration>/);
        const duration = durationMatch ? parseFloat(durationMatch[1]) : 0;

        if (type === 'static') {
            const fileMatch = inner.match(/<file>\s*([^<]+)\s*<\/file>/);
            if (fileMatch) {
                items.push({
                    type: 'static',
                    duration: duration,
                    file: fileMatch[1].trim()
                });
            }
        } else if (type === 'transition') {
            const fromMatch = inner.match(/<from>\s*([^<]+)\s*<\/from>/);
            const toMatch = inner.match(/<to>\s*([^<]+)\s*<\/to>/);
            if (fromMatch && toMatch) {
                items.push({
                    type: 'transition',
                    duration: duration,
                    from: fromMatch[1].trim(),
                    to: toMatch[1].trim()
                });
            }
        }
    }

    if (items.length === 0)
        return null;

    let totalCycleDuration = 0;
    for (const item of items)
        totalCycleDuration += item.duration;

    if (totalCycleDuration > 0) {
        const position = elapsedSeconds % totalCycleDuration;
        let accumulated = 0;
        for (const item of items) {
            if (position >= accumulated && position < accumulated + item.duration) {
                const elapsedInItem = position - accumulated;
                const remainingDuration = Math.max(0, item.duration - elapsedInItem);
                if (item.type === 'static') {
                    return {
                        filePath: item.file,
                        isTransition: false,
                        from: item.file,
                        to: item.file,
                        progress: 0.0,
                        duration: item.duration,
                        remainingDuration: remainingDuration,
                        totalCycleDuration: totalCycleDuration,
                    };
                } else {
                    const rawProgress = item.duration > 0 ? elapsedInItem / item.duration : 0;
                    const progress = Math.max(0.0, Math.min(1.0, rawProgress));
                    return {
                        filePath: progress < 0.5 ? item.from : item.to,
                        isTransition: true,
                        from: item.from,
                        to: item.to,
                        progress: progress,
                        duration: item.duration,
                        remainingDuration: remainingDuration,
                        totalCycleDuration: totalCycleDuration,
                    };
                }
            }
            accumulated += item.duration;
        }
    }


    const files = [];
    for (const item of items) {
        if (item.file) files.push(item.file);
        else if (item.from) files.push(item.from);
    }
    if (files.length > 0) {
        const isDark = (colorScheme === 1);
        const fallbackPath = isDark ? files[files.length - 1] : files[0];
        return {
            filePath: fallbackPath,
            isTransition: false,
            from: fallbackPath,
            to: fallbackPath,
            progress: 0.0,
            duration: 0,
            remainingDuration: 0,
            totalCycleDuration: 0,
        };
    }

    return null;
}






export function centerClockLabel(label, wrapper) {
    if (!label || !wrapper) return;
    const constraintName = 'wack-clock-center-x';
    const oldConstraint = label.get_constraint(constraintName);
    if (oldConstraint) {
        label.remove_constraint(constraintName);
    }
    label.add_constraint(new Clutter.AlignConstraint({
        name: constraintName,
        source: wrapper,
        align_axis: Clutter.AlignAxis.X_AXIS,
        factor: 0.5,
    }));
}
