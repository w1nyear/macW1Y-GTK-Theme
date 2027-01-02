// SPDX-License-Identifier: GPL-3.0-or-later
// The entries are the notes of the folder "Journal" in our Notes app.
import {V, H, Z, T, Big, Ic, Spring, AppIcon, open} from '../lib/ui.js';
import {Glyph, drawGlyph} from '../lib/glyphs.js';
import {tr, dateFmt, firstWeekday, plural} from '../lib/i18n.js';
import {notes} from '../data/local.js';
import {today} from '../data/eds.js';

const ASK = () => [tr('What made you smile today?', 'Что сегодня вызвало у вас улыбку?', 'Що сьогодні викликало у вас усмішку?'), tr('Who would you like to thank?', 'Кого вам хочется поблагодарить?', 'Кому вам хочеться подякувати?'), tr('What did you learn this week?', 'Чему вы научились на этой неделе?', 'Чого ви навчилися цього тижня?'), tr('Describe a place where you feel calm.', 'Опишите место, где вам спокойно.', 'Опишіть місце, де вам спокійно.'),
    tr('What are you looking forward to?', 'Чего вы ждёте с нетерпением?', 'На що ви чекаєте з нетерпінням?'), tr('What would you do differently?', 'Что бы вы сделали иначе?', 'Що б ви зробили інакше?'), tr('Which small thing went well?', 'Какая мелочь сегодня удалась?', 'Яка дрібниця сьогодні вдалася?')];
const IS = /^(journal|дневник|щоденник)$/i, D = 864e5, go = () => open(['org.macw1y.Notes', 'org.gnome.Notes']);
function days(ctx, now) { // the days with an entry, as midnights
    if (ctx.sample) return new Set([0, 1, 2, 3, 5].map(i => now - i * D));
    return new Set((ctx.use(notes)?.notes ?? []).filter(n => IS.test(n.folder ?? '')).map(n => new Date(n.made || n.at).setHours(0, 0, 0, 0)));
}
const mid = ms => new Date(ms).setHours(0, 0, 0, 0);
function streak(set, now) { let n = 0, d = set.has(now) ? now : mid(now - D / 2); while (set.has(d)) { n++; d = mid(d - D / 2); } return n; }
const sky = ctx => { ctx.card = 'background-gradient-direction:vertical;background-gradient-start:#6a5cff;background-gradient-end:#f78fb3;'; };
function write(ctx) {
    const p = ctx.pal, now = ctx.use(today) ?? mid(Date.now()), ask = ASK()[Math.floor(now / D) % ASK().length];
    sky(ctx);
    const plus = Z({style: `width:34px;height:34px;border-radius:17px;background-color:${p.on(p.mono ? 0.24 : 0.95)};`}, Ic('list-add-symbolic', 17, {c: p.mono ? '#fff' : '#7a5cf0', x: 'center', y: 'center', grow: true}));
    if (ctx.size === 'small') return V({style: 'padding:15px;'}, H({}, Glyph('book', 22, p.on(), {y: 'center'}), Spring(false), plus), Spring(), T(tr('New Entry', 'Новая запись', 'Новий запис'), {size: 15, w: 700, c: p.on(), lines: 2}), T(tr('Write about your day', 'Расскажите о своём дне', 'Розкажіть про свій день'), {size: 12, c: p.on(0.8), lines: 2}));
    return V({style: 'padding:16px 18px;'}, H({}, T(tr('REFLECTION', 'РАЗМЫШЛЕНИЕ', 'РОЗДУМ'), {size: 10, w: 700, c: p.on(0.75), growX: true, y: 'center'}), Glyph('book', 20, p.on())), T(ask, {size: 20, w: 600, c: p.on(), lines: 3, style: 'margin-top:4px;'}), Spring(), H({}, T(tr('Write an Entry', 'Написать', 'Написати'), {size: 13, w: 600, c: p.on(), y: 'center', growX: true}), plus));
}
function run(ctx) {
    const p = ctx.pal, now = ctx.use(today) ?? mid(Date.now()), set = days(ctx, now), n = streak(set, now), c = p.c('indigo');
    const word = plural(n, ['day in a row', 'days in a row'], ['день подряд', 'дня подряд', 'дней подряд'], ['день поспіль', 'дні поспіль', 'днів поспіль']);
    const first = mid(now - ((new Date(now).getDay() - firstWeekday() + 7) % 7) * D + D / 2);
    const week = (size, gap) => H({gap}, Array.from({length: 7}, (_x, i) => { const d = mid(first + i * D + D / 2), on = set.has(d); return V({gap: 4}, Z({style: `width:${size}px;height:${size}px;border-radius:${size / 2}px;background-color:${on ? c : p.fill2};${d === now && !on ? `border:1px solid ${c};` : ''}`}, on && size > 18 ? Ic('object-select-symbolic', 14, {c: p.mono ? '#333' : '#fff', x: 'center', y: 'center', grow: true}) : null), size > 18 ? T(dateFmt(d, {weekday: 'narrow'}).toUpperCase(), {size: 10, w: 600, c: p.sec, x: 'center'}) : null); }));
    if (ctx.size === 'small') return V({style: 'padding:15px;'}, H({}, Glyph('flame', 24, p.c('orange')), Spring(false), Glyph('book', 18, c)), Spring(), Big(`${n}`, 36, 38, {w: 700, c: p.text, up: 3}), T(word, {size: 12, w: 500, c: p.sec}), V({style: 'margin-top:9px;'}, week(13, 7)));
    return V({style: 'padding:16px 18px;'}, H({}, V({growX: true}, T(`${n} ${word}`, {size: 20, w: 700, c: p.text}), T(`${[...set].filter(d => d > now - 365 * D).length} ${tr('days written this year', 'дней с записями за год', 'днів із записами за рік')}`, {size: 12, c: p.sec})), Glyph('flame', 30, p.c('orange'))), Spring(), H({x: 'center'}, week(32, 11)));
}
export const app = {
    id: 'journal', name: () => tr('Journal', 'Дневник', 'Щоденник'), icon: s => AppIcon([], s, ['#7a6cff', '#f593b8'], cr => drawGlyph(cr, 'book', 16, 16, 68, '#ffffff')),
    kinds: [
        {id: 'journal-write', name: () => tr('Start Writing', 'Начать писать', 'Почати писати'), desc: () => tr('A question to begin an entry with.', 'Вопрос, с которого начинается запись.', 'Запитання, з якого починається запис.'), sizes: ['small', 'medium'], build: write, open: go},
        {id: 'journal-streak', name: () => tr('Streaks', 'Серии', 'Серії'), desc: () => tr('How many days in a row you wrote. Keep entries in the Journal folder of Notes.', 'Сколько дней подряд вы пишете. Записи хранятся в папке «Дневник» в «Заметках».', 'Скільки днів поспіль ви пишете. Записи зберігаються в теці «Щоденник» у «Нотатках».'), sizes: ['small', 'medium'], build: run, open: go},
    ],
};
