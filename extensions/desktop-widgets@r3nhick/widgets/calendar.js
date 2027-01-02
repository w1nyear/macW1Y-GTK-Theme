// SPDX-License-Identifier: GPL-3.0-or-later
import {V, H, Z, F, At, T, Big, Cv, Bar, Empty, Spring, AppIcon, col, open} from '../lib/ui.js';
import {alpha} from '../lib/theme.js';
import {tr, dateFmt, firstWeekday, plural} from '../lib/i18n.js';
import {agenda, minute, today} from '../data/eds.js';

const DAY = 864e5, up = s => s.charAt(0).toUpperCase() + s.slice(1);
const go = () => open(['org.gnome.Calendar']);
const time = ms => dateFmt(ms, {hour: 'numeric', minute: '2-digit'}).replace(/\s?(AM|PM)$/, '\u202f$1');
const midnight = ms => new Date(ms).setHours(0, 0, 0, 0);
function sample() {
    const d = midnight(Date.now()), h = (day, a, b, title, cal, place = '') => ({title, place, cal, start: (d + day * DAY + a * 36e5) / 1000, end: (d + day * DAY + b * 36e5) / 1000});
    const n = Math.min(20, new Date().getHours());
    return {calendars: [{id: 'a', color: '#ff9500'}, {id: 'b', color: '#0a84ff'}, {id: 'c', color: '#34c759'}], events: [
        {title: tr('Anna’s birthday', 'День рождения Анны', 'День народження Анни'), cal: 'c', all: true, start: d / 1000, end: (d + DAY) / 1000},
        h(0, n + 1, n + 2, tr('Design review', 'Обзор дизайна', 'Огляд дизайну'), 'b', tr('Room 4', 'Комната 4', 'Кімната 4')), h(0, n + 2.5, n + 3.5, tr('Walk in the park', 'Прогулка в парке', 'Прогулянка в парку'), 'c'),
        h(1, 9, 10, tr('Breakfast with Max', 'Завтрак с Максом', 'Сніданок з Максом'), 'a'), h(1, 13, 14.5, tr('Dentist', 'Стоматолог', 'Стоматолог'), 'a'), h(2, 18, 20, tr('Concert', 'Концерт', 'Концерт'), 'b', tr('City Hall', 'Дворец культуры', 'Палац культури')), h(4, 10, 11, tr('Weekly plan', 'План недели', 'План тижня'), 'b')]};
}
const OPTIONS = () => [{key: 'hide', label: tr('Hide Calendars', 'Скрыть календари', 'Приховати календарі'), type: 'many', none: tr('None', 'Нет', 'Немає'), def: [], choices: () => (agenda().value?.calendars ?? []).map(c => [c.id, c.name])},
    {key: 'allday', label: tr('All-Day Events', 'События на весь день', 'Події на весь день'), type: 'bool', def: true}];
function data(ctx) {
    const d = ctx.sample ? sample() : ctx.use(agenda()) ?? {calendars: [], events: []}, tint = new Map(d.calendars.map(c => [c.id, c.color]));
    return d.events.filter(e => !(ctx.config.hide ?? []).includes(e.cal) && (ctx.config.allday !== false || !e.all)).map(e => ({...e, start: e.start * 1000, end: e.end * 1000, color: ctx.pal.mono ? ctx.pal.ink : /^#[0-9a-f]{6}/i.test(tint.get(e.cal) ?? '') ? tint.get(e.cal).slice(0, 7) : ctx.pal.c('blue')}));
}
const on = (events, d) => events.filter(e => e.all ? e.start < d + DAY && Math.max(e.end, e.start + 1) > d : e.start < d + DAY && e.end > d || midnight(e.start) === d);

// ---- Month ----
// left, top, column and row pitch, circle, text; the small ones are measured on macOS
function month(ctx, now, {x = 23.6, head = 42, first = 62, dx = 19.6, dy = 19.2, r = 8.75, size = 10, events = null, shift = 0} = {}) {
    const q = ctx.pal, p = q.mono ? {...q, text: q.on(0.84), sec: q.on(0.48)} : q, t = new Date(now), y = t.getFullYear(), m = t.getMonth() + shift, f = firstWeekday(), lead = (new Date(y, m, 1).getDay() - f + 7) % 7, n = new Date(y, m + 1, 0).getDate();
    const rows = Math.ceil((lead + n) / 7), step = rows === 6 ? dy * (dy > 30 ? 0.8 : 0.845) : dy, kids = [];
    const put = (s, cx, cy, o) => { const w = dx; kids.push(At(V({style: `width:${w}px;height:20px;`}, T(s, {size, x: 'center', y: 'center', grow: true, clip: true, ...o})), cx - w / 2, cy - 10)); };
    for (let i = 0; i < 7; i++) put(up(dateFmt(new Date(2023, 0, 1 + (i + f) % 7), {weekday: 'narrow'})), x + i * dx, head, {w: 600, c: [0, 6].includes((i + f) % 7) ? p.sec : p.text});
    for (let d = 1; d <= n; d++) {
        const i = lead + d - 1, cx = x + (i % 7) * dx, cy = first + Math.floor(i / 7) * step, is = !shift && d === t.getDate(), at = new Date(y, m, d).getTime();
        if (is) kids.push(At(Cv(2 * r + 1, 2 * r + 1, cr => { cr.arc(r + 0.5, r + 0.5, r, 0, 7); cr.setSourceRGBA(...col(p.mono ? p.text : p.c('red'))); cr.fill(); }), cx - r - 0.5, cy - r - 0.5));
        put(`${d}`, cx, cy, {w: is ? 700 : 500, c: is ? p.mono ? 'rgba(30,30,34,.95)' : '#fff' : [0, 6].includes((i + f) % 7) ? p.sec : p.text, num: true});
        if (events && !is) on(events, at).slice(0, 3).forEach((e, j, a) => kids.push(At(Bar(e.color, 4, 4), cx + (j - (a.length - 1) / 2) * 6 - 2, cy + size * 0.85)));
    }
    return kids;
}
const title = (ctx, now, size, x, y, shift = 0) => { const d = new Date(now); d.setDate(1); d.setMonth(d.getMonth() + shift); return At(T(dateFmt(d.getTime(), {month: 'long'}).toUpperCase(), {size, w: 700, c: ctx.pal.mono ? ctx.pal.on(0.84) : ctx.pal.c('red')}), x, y); };
function buildMonth(ctx) {
    const now = ctx.use(today) ?? Date.now();
    if (ctx.size === 'small') return F({}, title(ctx, now, 10, 17.5, 17), month(ctx, now));
    const ev = data(ctx);
    if (ctx.size === 'medium') return H({}, F({style: 'width:172px;height:164px;'}, title(ctx, now, 10, 17.5, 17), month(ctx, now, {events: null})), V({growX: true, style: 'padding:16px 16px 12px 6px;'}, list(ctx, ev, now, 128)));
    if (ctx.size === 'large') return F({}, title(ctx, now, 15, 20, 18), month(ctx, now, {x: 40, head: 58, first: 94, dx: 44, dy: 54, r: 16, size: 16, events: ev}));
    if (ctx.size === 'xlarge') return H({}, F({style: 'width:350px;height:344px;'}, title(ctx, now, 15, 20, 18), month(ctx, now, {x: 40, head: 58, first: 94, dx: 44, dy: 54, r: 16, size: 16, events: ev})), V({growX: true, style: 'padding:20px 20px 16px 16px;'}, list(ctx, ev, now, 306, true)));
    return V({}, F({style: 'width:344px;height:324px;'}, title(ctx, now, 15, 20, 18), month(ctx, now, {x: 40, head: 58, first: 92, dx: 44, dy: 50, r: 16, size: 16, events: ev})), V({growX: true, style: 'padding:6px 20px;'}, list(ctx, ev, now, 340, true)));
}

// ---- Up Next ----
function event(ctx, e, big = false) {
    const p = ctx.pal;
    return Z({growX: true, y: 'start', style: `border-radius:5px;background-color:${alpha(e.color, p.mono ? 0.13 : p.dark ? 0.22 : 0.14)};`}, H({growX: true, gap: 6, style: 'padding:3px 6px 3px 4px;'}, H({style: `width:3px;border-radius:1.5px;background-color:${e.color};`}),
        V({growX: true}, T(e.title, {size: 12, w: 600, c: p.text, growX: true}), e.all ? null : T(big && e.place ? `${time(e.start)} – ${time(e.end)} · ${e.place}` : `${time(e.start)} – ${time(e.end)}`, {size: 11, c: p.sec}))));
}
// events from now on, day by day, as many as fit in the height
function list(ctx, events, now, height, big = false) {
    const p = ctx.pal, out = [], clock = Date.now(), t0 = midnight(now);
    let left = height;
    for (let i = 0; i < 31 && left > 30; i++) {
        const d = new Date(t0); d.setDate(d.getDate() + i);
        const at = d.getTime(), es = on(events, at).filter(e => e.all || e.end > clock);
        if (!es.length) continue;
        const name = i === 0 ? tr('Today', 'Сегодня', 'Сьогодні') : i === 1 ? tr('Tomorrow', 'Завтра', 'Завтра') : up(dateFmt(at, {weekday: 'long', day: 'numeric', month: big ? 'long' : 'short'}));
        if (i || big) { if (left < 52) break; out.push(T(name.toUpperCase(), {size: 10, w: 700, c: i ? p.sec : p.c('red'), style: out.length ? 'margin-top:6px;' : ''})); left -= 20; }
        for (const e of es) { const h = (e.all ? 21 : 35) + 4; if (left < h - 3) { left = 0; break; } out.push(event(ctx, e, big)); left -= h; }
    }
    return out.length ? V({gap: 4, growX: true}, out) : V({grow: true, y: 'center'}, T(tr('No upcoming events', 'Нет предстоящих событий', 'Немає майбутніх подій'), {size: 13, c: p.sec, lines: 3}));
}
function buildNext(ctx) {
    const p = ctx.pal, now = ctx.use(today) ?? Date.now(), ev = data(ctx);
    ctx.use(minute);
    const head = V({}, T(dateFmt(now, {weekday: 'long'}).toUpperCase(), {size: 11, w: 700, c: p.c('red')}), Big(`${new Date(now).getDate()}`, 34, 36, {c: p.text, up: 3}));
    if (ctx.size === 'small') return V({style: 'padding:14px 12px 10px 14px;'}, head, V({growX: true, style: 'margin-top:2px;'}, list(ctx, ev, now, 82)));
    if (ctx.size === 'medium') {
        const n = on(ev, midnight(now)).length;
        return H({style: 'padding:18px 16px 16px 18px;', gap: 12}, V({style: 'width:116px;'}, head, Spring(), T(n ? `${n} ${plural(n, ['event today', 'events today'], ['событие сегодня', 'события сегодня', 'событий сегодня'], ['подія сьогодні', 'події сьогодні', 'подій сьогодні'])}` : tr('No events today', 'Сегодня событий нет', 'Сьогодні подій немає'), {size: 12, c: p.sec, lines: 2})), V({growX: true}, list(ctx, ev, now, 130)));
    }
    if (ctx.size === 'large') return V({style: 'padding:16px;'}, head, V({growX: true, style: 'margin-top:6px;'}, list(ctx, ev, now, 250, true)));
    return H({style: 'padding:18px;', gap: 20}, V({style: 'width:190px;'}, head, Spring(), F({style: 'width:190px;height:176px;'}, title(ctx, now, 12, 2, 0), month(ctx, now, {x: 11, head: 30, first: 56, dx: 27, dy: 23, r: 11, size: 12, events: null}))), V({growX: true}, list(ctx, ev, now, 308, true)));
}
const icon = s => {
    const k = s / 100, d = new Date();
    return Z({style: `width:${s}px;height:${s}px;`, y: 'center'}, V({x: 'center', y: 'center', grow: true, style: `width:${Math.round(86 * k)}px;height:${Math.round(86 * k)}px;border-radius:${Math.round(20 * k)}px;background-color:#fff;`},
        T(dateFmt(d.getTime(), {weekday: 'short'}).toUpperCase(), {size: 19 * k, w: 600, c: '#ff3b30', x: 'center', clip: true, style: `margin-top:${6 * k}px;`}), Big(`${d.getDate()}`, 47 * k, 48 * k, {c: '#1c1c1e', x: 'center', up: 8 * k})));
};
export const app = {
    id: 'calendar', name: () => tr('Calendar', 'Календарь', 'Календар'), icon,
    kinds: [
        {id: 'calendar-upnext', name: () => tr('Up Next', 'Далее', 'Далі'), desc: () => tr('See your upcoming events.', 'Ваши предстоящие события.', 'Ваші майбутні події.'), sizes: ['small', 'medium', 'large', 'xlarge'], options: OPTIONS, build: buildNext, open: go},
        {id: 'calendar-month', name: () => tr('Month', 'Месяц', 'Місяць'), desc: () => tr('See the current month.', 'Текущий месяц.', 'Поточний місяць.'), sizes: ['small', 'medium', 'large', 'xlarge', 'xlportrait'], options: OPTIONS, build: buildMonth, open: go},
    ],
};
