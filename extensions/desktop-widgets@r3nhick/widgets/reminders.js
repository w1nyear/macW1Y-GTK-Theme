// SPDX-License-Identifier: GPL-3.0-or-later
import {V, H, Z, F, At, T, Cv, Btn, Spring, AppIcon, col, open} from '../lib/ui.js';
import {drawGlyph} from '../lib/glyphs.js';
import {tr, dateFmt} from '../lib/i18n.js';
import {tasks, minute} from '../data/eds.js';

const SAMPLE = () => { const d = new Date().setHours(0, 0, 0, 0) / 1000; return {calendars: [{id: 'a', name: tr('Reminders', 'Напоминания', 'Нагадування'), color: '#ff9500'}], tasks: [[tr('Water the plants', 'Полить цветы', 'Полити квіти'), d + 64800], [tr('Call the library', 'Позвонить в библиотеку', 'Подзвонити в бібліотеку'), d + 86400 + 36000], [tr('Buy stamps', 'Купить марки', 'Купити марки'), 0], [tr('Return the ladder', 'Вернуть лестницу', 'Повернути драбину'), 0], [tr('Book the tickets', 'Заказать билеты', 'Замовити квитки'), 0], [tr('Fix the lamp', 'Починить лампу', 'Полагодити лампу'), 0], [tr('Write to Anna', 'Написать Анне', 'Написати Анні'), 0]].map(([title, due], i) => ({cal: 'a', id: `${i}`, title, due, done: false}))}; };
function due(t) {
    const d = t.due * 1000, n = new Date().setHours(0, 0, 0, 0), time = t.dated ? '' : `, ${dateFmt(d, {hour: 'numeric', minute: '2-digit'})}`;
    const day = d >= n && d < n + 864e5 ? tr('Today', 'Сегодня', 'Сьогодні') : d >= n + 864e5 && d < n + 1728e5 ? tr('Tomorrow', 'Завтра', 'Завтра') : d >= n - 864e5 && d < n ? tr('Yesterday', 'Вчера', 'Учора') : dateFmt(d, {day: 'numeric', month: 'short'});
    return day + time;
}
const late = t => t.due && t.due * 1000 < (t.dated ? new Date().setHours(0, 0, 0, 0) : Date.now());
function ringOf(ctx, t, c, size) { // pressing it marks the task done
    const on = ctx.view._done?.has(t.id);
    return Btn({y: 'start'}, Cv(size, size, cr => {
        const r = size / 2;
        cr.setSourceRGBA(...on ? col(c) : col(ctx.pal.ter)); cr.setLineWidth(1.5); cr.arc(r, r, r - 1, 0, 7); cr.stroke();
        if (on) { cr.setSourceRGBA(...col(c)); cr.arc(r, r, r - 3.5, 0, 7); cr.fill(); }
    }), () => {
        if (ctx.sample || on) return;
        (ctx.view._done ??= new Set()).add(t.id); ctx.redraw();
        tasks().send?.({toggle: [t.cal, t.id]});
    });
}
function build(ctx) {
    const p = ctx.pal, d = ctx.sample ? SAMPLE() : ctx.use(tasks()) ?? {calendars: [], tasks: []}, cal = d.calendars.find(c => c.id === ctx.config.list), mode = ctx.config.list ?? 'all';
    ctx.use(minute);
    const today = new Date().setHours(24, 0, 0, 0) / 1000, open_ = d.tasks.filter(t => !t.done && (mode === 'all' || mode === 'today' ? mode === 'all' || (t.due && t.due < today) : t.cal === mode));
    const raw = cal?.color ?? d.calendars[0]?.color, c = p.mono ? p.ink : mode === 'today' ? p.c('blue') : /^#[0-9a-f]{6}/i.test(raw ?? '') ? raw.slice(0, 7) : p.c('orange');
    const name = mode === 'today' ? tr('Today', 'Сегодня', 'Сьогодні') : cal?.name ?? tr('Reminders', 'Напоминания', 'Нагадування');
    const badge = s => Cv(s, s, cr => { cr.arc(s / 2, s / 2, s / 2, 0, 7); cr.setSourceRGBA(...col(p.mono ? p.fill2 : c)); cr.fill(); drawGlyph(cr, 'list', s * 0.22, s * 0.22, s * 0.56, '#ffffff'); }, {x: 'start'});
    const count = size => T(`${open_.length}`, {size, w: 700, c: p.text, clip: true, num: true});
    const none = T(d.failed ? tr('Reminders are unavailable', 'Напоминания недоступны', 'Нагадування недоступні') : tr('All Reminders Completed', 'Все напоминания выполнены', 'Усі нагадування виконано'), {size: 13, c: p.sec, lines: 3, y: 'center', growY: true});
    const row = (t, pitch, gap) => H({style: `height:${pitch}px;`, gap}, ringOf(ctx, t, c, 21), V({growX: true, style: 'padding-top:2px;'}, T(t.title, {size: 13, c: p.text}), t.due && pitch > 36 ? T(due(t), {size: 11, c: late(t) ? p.c('red') : p.sec}) : null));
    if (ctx.size === 'small') return V({style: 'padding:14px 14px 12px 15px;'}, H({}, T(name, {size: 13, w: 700, c, growX: true, y: 'center'}), count(20)), V({grow: true, style: 'margin-top:8px;'}, open_.length ? open_.slice(0, 3).map(t => row(t, 34, 7)) : none));
    if (ctx.size === 'medium') return F({}, At(badge(33.5), 18, 18), At(count(31), 18, 91), At(T(name, {size: name.length > 10 ? 13 : 15, w: 700, c, style: 'max-width:102px;'}), 18, name.length > 10 ? 127 : 126),
        At(V({style: 'width:208px;height:150px;'}, open_.length ? open_.slice(0, 4).map(t => row(t, 38, 12)) : none), 122, 14));
    const col1 = list => V({grow: true}, list.map(t => V({growX: true}, row(t, 36.5, 11), H({style: `height:1px;margin:0 0 7px 32px;background-color:${p.sep};`}))), Spring());
    return V({style: 'padding:16px 18px 10px;'}, H({}, V({growX: true}, badge(33.5), T(name, {size: 17, w: 700, c, style: 'margin-top:6px;'})), count(31)), V({grow: true, style: 'margin-top:10px;'}, open_.length ? ctx.size === 'large' ? col1(open_.slice(0, 5)) : H({grow: true, gap: 26}, col1(open_.slice(0, 5)), col1(open_.slice(5, 10))) : none));
}
export const app = {
    id: 'reminders', name: () => tr('Reminders', 'Напоминания', 'Нагадування'), icon: s => AppIcon(['org.gnome.Todo', 'endeavour'], s, ['#fff', '#eee'], cr => drawGlyph(cr, 'list', 18, 18, 64, '#ff9500')),
    kinds: [{id: 'reminders-list', name: () => tr('List', 'Список', 'Список'), desc: () => tr('See a list and tick off what is done.', 'Просматривайте список и отмечайте сделанное.', 'Переглядайте список і позначайте зроблене.'), sizes: ['small', 'medium', 'large', 'xlarge'],
        options: () => [{key: 'list', label: tr('List', 'Список', 'Список'), type: 'choice', def: 'all', choices: () => [['all', tr('All', 'Все', 'Усі')], ['today', tr('Today', 'Сегодня', 'Сьогодні')], ...(tasks().value?.calendars ?? []).map(c => [c.id, c.name])]}], build, open: () => open(['org.gnome.Todo', 'org.gnome.Endeavour', 'org.gnome.Calendar'])}],
};
