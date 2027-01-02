// SPDX-License-Identifier: GPL-3.0-or-later
import GLib from 'gi://GLib';
import {V, H, Z, T, Big, Cv, Spring, AppIcon, col, open} from '../lib/ui.js';
import {tr, dateFmt} from '../lib/i18n.js';
import {byZone, search} from '../lib/places.js';
import {minute} from '../data/eds.js';
import {readJson} from '../lib/source.js';

const local = () => GLib.TimeZone.new_local().get_identifier();
const ZONES = ['America/Los_Angeles', 'America/New_York', 'Europe/Paris', 'Asia/Tokyo'];
function offset(tz) { // minutes east of Greenwich
    const z = tz ? GLib.TimeZone.new_identifier(tz) ?? GLib.TimeZone.new_local() : GLib.TimeZone.new_local();
    return z.get_offset(z.find_interval(GLib.TimeType.UNIVERSAL, Math.floor(Date.now() / 1000))) / 60;
}
const at = tz => { const d = new Date(Date.now() + offset(tz) * 60000); return {h: d.getUTCHours(), m: d.getUTCMinutes(), s: d.getUTCSeconds() + d.getUTCMilliseconds() / 1000, day: Math.floor(d.getTime() / 864e5)}; };
const day = tz => { const n = at(tz).day - at(null).day; return n < 0 ? tr('Yesterday', 'Вчера', 'Учора') : n > 0 ? tr('Tomorrow', 'Завтра', 'Завтра') : tr('Today', 'Сегодня', 'Сьогодні'); };
function diff(tz) {
    const m = offset(tz) - offset(null), a = Math.abs(m);
    return `${m < 0 ? '−' : '+'}${Math.floor(a / 60)}${a % 60 ? `:${String(a % 60).padStart(2, '0')}` : ''}${tr(a === 60 ? 'HR' : 'HRS', ' ч', ' год')}`;
}

// The face: white by day and black by night, with numbers, two hands and a
// second hand that sweeps.
function face(ctx, tz, size, {numbers = true, seconds = true, flat = false, day = false} = {}) {
    const p = ctx.pal, a = Cv(size, size, cr => {
        const {h, m, s} = at(tz), night = !day && (h < 6 || h >= 18), c = size / 2, ink = p.mono ? [1, 1, 1] : night ? [1, 1, 1] : [0.05, 0.05, 0.06];
        cr.translate(c, c);
        cr.arc(0, 0, c - 0.5, 0, 7);
        cr.setSourceRGBA(...p.mono ? [1, 1, 1, night ? 0.1 : 0.22] : flat ? [0, 0, 0, 0] : night ? p.dark ? [0.23, 0.23, 0.25, 1] : [0.11, 0.11, 0.12, 1] : [1, 1, 1, 1]);
        cr.fill();
        if (size > 90) for (let i = 0; i < 60; i++) {
            const q = i * Math.PI / 30, r1 = c * 0.955, r2 = c * (i % 5 ? 0.91 : 0.88);
            cr.setSourceRGBA(...ink, i % 5 ? 0.3 : 0.75); cr.setLineWidth(size * 0.011);
            cr.moveTo(r1 * Math.sin(q), -r1 * Math.cos(q)); cr.lineTo(r2 * Math.sin(q), -r2 * Math.cos(q)); cr.stroke();
        }
        if (numbers) {
            cr.selectFontFace('SF Pro Display', 0, 0); cr.setFontSize(size * 0.125); cr.setSourceRGBA(...ink, 0.95);
            for (let i = 1; i <= 12; i++) {
                const q = i * Math.PI / 6, r = c * (size > 90 ? 0.74 : 0.79), e = cr.textExtents(`${i}`);
                cr.moveTo(r * Math.sin(q) - e.width / 2 - e.xBearing, -r * Math.cos(q) - e.height / 2 - e.yBearing); cr.showText(`${i}`);
            }
        }
        const hand = (q, len, w, tail = 0) => { // a thin root and a thick rounded blade
            cr.save(); cr.rotate(q); cr.setLineCap(1); cr.setSourceRGBA(...ink, 1);
            cr.setLineWidth(w * 0.42); cr.moveTo(0, tail); cr.lineTo(0, -len * 0.25); cr.stroke();
            cr.setLineWidth(w); cr.moveTo(0, -len * 0.25); cr.lineTo(0, -len); cr.stroke(); cr.restore();
        };
        hand((h % 12 + m / 60) * Math.PI / 6, c * 0.5, size * 0.046); hand((m + s / 60) * Math.PI / 30, c * 0.9, size * 0.046);
        cr.setSourceRGBA(...ink, 1); cr.arc(0, 0, size * 0.032, 0, 7); cr.fill();
        if (seconds) {
            cr.setSourceRGBA(...col(p.c('orange'))); cr.save(); cr.rotate(s * Math.PI / 30); cr.setLineWidth(Math.max(0.9, size * 0.011)); cr.setLineCap(1);
            cr.moveTo(0, c * 0.17); cr.lineTo(0, -c * 0.93); cr.stroke(); cr.restore();
            cr.arc(0, 0, size * 0.021, 0, 7); cr.fill();
        }
        cr.setSourceRGBA(...p.mono ? [0.3, 0.3, 0.33] : night ? [0.1, 0.1, 0.1] : [1, 1, 1], 1); cr.arc(0, 0, size * 0.01, 0, 7); cr.fill();
    });
    if (!ctx.preview) { // five steps a second look smooth and cost little
        const id = GLib.timeout_add(GLib.PRIORITY_LOW, seconds ? 200 : 10000, () => { if (a.mapped) a.queue_repaint(); return GLib.SOURCE_CONTINUE; });
        ctx.onEnd(() => GLib.source_remove(id));
    }
    return a;
}
const place = c => c ?? byZone(local()) ?? {name: local().split('/').pop().replaceAll('_', ' '), tz: null};
const zoneOf = (ctx, c) => c?.tz && c.tz !== local() ? c.tz : null;
const hm = tz => dateFmt(Date.now(), {hour: 'numeric', minute: '2-digit'}, tz ?? local());
const CITY = () => [{key: 'city', label: tr('City', 'Город', 'Місто'), type: 'city', def: null}, {key: 'seconds', label: tr('Second Hand', 'Секундная стрелка', 'Секундна стрілка'), type: 'bool', def: true}];
function four(ctx) {
    const mine = ['a', 'b', 'c', 'd'].map(k => ctx.config[k]);
    return mine.map((c, i) => c ?? byZone(ZONES[i])).filter(Boolean);
}
// the cities of the Clock app are the first choice
const own = i => () => { const c = readJson(`${GLib.get_user_config_dir()}/mac-clock/state.json`)?.cities?.[i]; return typeof c === 'string' ? search(c, 1)[0] ?? null : null; };
const FOUR = () => ['a', 'b', 'c', 'd'].map((key, i) => ({key, label: tr(`City ${i + 1}`, `Город ${i + 1}`, `Місто ${i + 1}`), type: 'city', empty: byZone(ZONES[i])?.name, def: own(i)}));

function city(ctx) {
    const c = place(ctx.config.city), tz = zoneOf(ctx, c), p = ctx.pal;
    ctx.use(minute);
    return Z({}, Z({grow: true, x: 'center', y: 'center'}, face(ctx, tz, 140, {seconds: ctx.config.seconds, day: true})), ctx.config.city ? V({x: 'center', y: 'center', grow: true}, T(c.name, {size: 9, w: 600, c: p.mono ? p.sec : 'rgba(0,0,0,.5)', style: 'margin-top:44px;max-width:62px;'})) : null);
}
function digital(ctx) {
    const c = place(ctx.config.city), tz = zoneOf(ctx, c), p = ctx.pal;
    ctx.use(minute);
    const [t, ap] = hm(tz).split(/\s+(?=[AP]M)/);
    return V({style: 'padding:16px;'}, T(c.name, {size: 15, w: 600, c: p.text}), T(day(tz), {size: 12, c: p.sec}), Spring(), H({gap: 2}, Big(t, 44, 46, {w: 300, c: p.text, num: true, up: 2}), ap ? T(ap, {size: 13, w: 500, c: p.sec, y: 'end'}) : null), tz ? T(diff(tz), {size: 12, c: p.sec}) : T(dateFmt(Date.now(), {weekday: 'short', day: 'numeric', month: 'short'}), {size: 12, c: p.sec}));
}
function world(ctx) {
    const p = ctx.pal;
    ctx.use(minute);
    return H({style: 'padding:0 9px;'}, four(ctx).map(c => V({growX: true, y: 'center', growY: true, style: 'width:80px;'}, H({x: 'center'}, Z({}, face(ctx, zoneOf(ctx, c), 66, {seconds: ctx.config.seconds !== false}), p.mono || p.dark ? null : Cv(66, 66, cr => { cr.arc(33, 33, 32.5, 0, 7); cr.setSourceRGBA(0, 0, 0, 0.12); cr.setLineWidth(1); cr.stroke(); }))),
        T(c.name, {size: 11, w: 600, c: p.text, x: 'center', style: 'margin-top:8px;max-width:78px;'}), T(day(zoneOf(ctx, c)), {size: 10, c: p.sec, x: 'center'}), T(zoneOf(ctx, c) ? diff(c.tz) : tr('+0HRS', '+0 ч', '+0 год'), {size: 10, c: p.sec, x: 'center'}))));
}
function worldDigital(ctx) {
    const p = ctx.pal, list = four(ctx).slice(0, 4), big = ctx.size === 'large';
    ctx.use(minute);
    return V({style: `padding:${big ? 16 : 9}px 16px;`}, list.map((c, i) => V({grow: true}, i ? H({style: `height:1px;background-color:${p.sep};`}) : null, H({grow: true}, big ? V({y: 'center', growX: true}, T(c.name, {size: 17, w: 600, c: p.text}), T(`${day(zoneOf(ctx, c))}, ${zoneOf(ctx, c) ? diff(c.tz) : tr('+0HRS', '+0 ч', '+0 год')}`, {size: 12, c: p.sec}))
        : H({y: 'center', growX: true, gap: 6}, T(c.name, {size: 13, w: 600, c: p.text}), T(zoneOf(ctx, c) ? diff(c.tz) : '', {size: 11, c: p.sec, y: 'center'})), T(hm(zoneOf(ctx, c)), {size: big ? 32 : 18, w: big ? 300 : 400, c: p.text, num: true, y: 'center'})))));
}
const go = () => open(['org.macw1y.Clock', 'org.gnome.clocks']);
export const app = {
    id: 'clock', name: () => tr('Clock', 'Часы', 'Годинник'), icon: s => AppIcon(['org.gnome.clocks', 'gnome-clocks', 'clock'], s, ['#333', '#111'], 'alarm-symbolic'),
    kinds: [
        {id: 'clock-city', name: () => tr('City', 'Город', 'Місто'), desc: () => tr('See the time in a city.', 'Время в выбранном городе.', 'Час у вибраному місті.'), sizes: ['small'], glass: true, options: CITY, build: city, open: go},
        {id: 'clock-digital', name: () => tr('City Digital', 'Город, цифровые', 'Місто, цифровий'), desc: () => tr('See the time in a city in digits.', 'Время в выбранном городе цифрами.', 'Час у вибраному місті цифрами.'), sizes: ['small'], options: () => CITY().slice(0, 1), build: digital, open: go},
        {id: 'clock-world', name: () => tr('World Clock', 'Мировые часы', 'Світовий годинник'), desc: () => tr('See the time in cities around the world.', 'Время в разных городах мира.', 'Час у різних містах світу.'), sizes: ['medium'], options: FOUR, build: world, open: go},
        {id: 'clock-world-digital', name: () => tr('World Clock Digital', 'Мировые часы, цифровые', 'Світовий годинник, цифровий'), desc: () => tr('See the time in several cities in digits.', 'Время в нескольких городах цифрами.', 'Час у кількох містах цифрами.'), sizes: ['medium', 'large'], options: FOUR, build: worldDigital, open: go},
    ],
};
