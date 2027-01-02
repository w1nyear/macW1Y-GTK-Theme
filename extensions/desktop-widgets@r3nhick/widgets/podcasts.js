// SPDX-License-Identifier: GPL-3.0-or-later
import {V, H, Z, T, Pic, Btn, Empty, Spring, AppIcon, open} from '../lib/ui.js';
import {Glyph, drawGlyph} from '../lib/glyphs.js';
import {tr, dateFmt} from '../lib/i18n.js';
import {picture} from '../lib/source.js';
import {topShows, episodes} from '../data/web.js';

const SAMPLE = () => [[tr('The Secret Life of Maps', 'Тайная жизнь карт', 'Таємне життя мап'), tr('Long Roads', 'Долгие дороги', 'Довгі дороги'), ['#7a3cff', '#c86bff']], [tr('How Bridges Sing', 'Как поют мосты', 'Як співають мости'), tr('Everyday Engineering', 'Инженерия каждый день', 'Інженерія щодня'), ['#ff7a45', '#ffbd59']],
    [tr('Night Trains', 'Ночные поезда', 'Нічні поїзди'), tr('Two Tickets', 'Два билета', 'Два квитки'), ['#1d5b8f', '#5fb6d9']], [tr('Bread, Salt, Water', 'Хлеб, соль, вода', 'Хліб, сіль, вода'), tr('The Kitchen Table', 'За кухонным столом', 'За кухонним столом'), ['#3c7a4b', '#a5cf7c']]]
    .map(([title, name, grad], i) => ({title, at: Date.now() - (i + 1) * 9e7, length: `${1800 + i * 600}`, show: {name, grad}}));
function length(s) { const v = String(s ?? '').split(':').map(Number), sec = v.length === 1 ? v[0] : v.reduce((a, x) => a * 60 + x, 0), m = Math.round(sec / 60); return !m ? '' : m >= 60 ? `${Math.floor(m / 60)} ${tr('hr', 'ч', 'год')} ${m % 60} ${tr('min', 'мин', 'хв')}` : `${m} ${tr('min', 'мин', 'хв')}`; }
function art(ctx, s, size, r = 8) {
    if (s.grad) return ctx.photo(Z({style: `width:${size}px;height:${size}px;border-radius:${r}px;background-gradient-direction:vertical;background-gradient-start:${s.grad[0]};background-gradient-end:${s.grad[1]};`}, Glyph('podcast', Math.round(size * 0.45), 'rgba(255,255,255,.85)', {x: 'center', y: 'center', grow: true})));
    const f = ctx.use(picture(s.art));
    return f ? ctx.photo(Pic(f, size, size, r)) : Z({style: `width:${size}px;height:${size}px;border-radius:${r}px;background-color:${ctx.pal.fill};`});
}
const go = e => open([], e.sound ?? e.link ?? 'https://podcasts.apple.com'), date = ms => dateFmt(ms, {day: 'numeric', month: 'short'}).toUpperCase();
const play = (ctx, e) => Btn({style: `height:22px;border-radius:11px;padding:0 9px;background-color:${ctx.pal.fill};`, x: 'start'}, H({gap: 4}, Glyph('play', 8, ctx.pal.c('purple'), {y: 'center'}), T(length(e.length) || tr('Play', 'Слушать', 'Слухати'), {size: 11, w: 600, c: ctx.pal.c('purple'), y: 'center'})), () => go(e));
function row(ctx, e, size) {
    const p = ctx.pal;
    return Btn({growX: true, x: 'fill', growY: true, y: 'center'}, H({gap: 10, growX: true}, art(ctx, e.show, size), V({growX: true, y: 'center'}, T(e.at ? date(e.at) : e.show.name, {size: 10, w: 600, c: p.sec}), T(e.title, {size: 13, w: 600, c: p.text, lines: size > 46 ? 2 : 1}), size > 46 || e.at ? T(e.show.name, {size: 11, c: p.sec}) : null)), () => go(e));
}
function next(ctx) {
    const p = ctx.pal, names = (ctx.config.shows ?? '').trim();
    let list = ctx.sample ? SAMPLE() : names ? ctx.use(episodes(names)) : ctx.use(topShows())?.map(s => ({title: s.name, show: {...s, name: s.by}, link: s.link}));
    if (!list) return Empty(ctx, tr('Loading…', 'Загрузка…', 'Завантаження…'));
    if (!list.length) return Empty(ctx, tr('Nothing to Play', 'Нечего слушать', 'Нічого слухати'), tr('Name your shows in the settings of the widget', 'Укажите свои подкасты в настройках виджета', 'Укажіть свої подкасти в параметрах віджета'));
    ctx._first = list[0];
    const e = list[0], title = names || ctx.sample ? tr('Up Next', 'На очереди', 'На черзі') : tr('Top Shows', 'Популярное', 'Популярне');
    if (ctx.size === 'small') return V({style: 'padding:14px;'}, H({}, art(ctx, e.show, 62), Spring(false), Glyph('podcast', 17, p.c('purple'))), Spring(), T(e.title, {size: 13, w: 600, c: p.text, lines: 2}), T(e.show.name, {size: 11, c: p.sec}));
    if (ctx.size === 'medium') return H({style: 'padding:16px;', gap: 14}, art(ctx, e.show, 132, 12), V({growX: true}, H({}, T(e.at ? date(e.at) : title.toUpperCase(), {size: 10, w: 600, c: p.sec, growX: true, y: 'center'}), Glyph('podcast', 16, p.c('purple'))), T(e.title, {size: 15, w: 700, c: p.text, lines: 2, style: 'margin-top:3px;'}), T(e.show.name, {size: 12, c: p.sec}), Spring(), play(ctx, e)));
    return V({style: 'padding:15px 16px 12px;'}, H({}, T(title, {size: 15, w: 800, c: p.text, growX: true}), Glyph('podcast', 17, p.c('purple'), {y: 'center'})), V({grow: true, style: 'margin-top:4px;'}, list.slice(0, 4).map(x => row(ctx, x, 60))));
}
export const app = {
    id: 'podcasts', name: () => tr('Podcasts', 'Подкасты', 'Подкасти'), icon: s => AppIcon(['org.gnome.Podcasts'], s, ['#d56eff', '#832bc1'], cr => drawGlyph(cr, 'podcast', 16, 14, 68, '#ffffff')),
    kinds: [{id: 'podcasts-next', name: () => tr('Up Next', 'На очереди', 'На черзі'), desc: () => tr('New episodes of your shows, or what is popular now.', 'Новые выпуски ваших подкастов или популярное сейчас.', 'Нові випуски ваших подкастів або популярне зараз.'), sizes: ['small', 'medium', 'large'],
        options: () => [{key: 'shows', label: tr('Shows, separated by commas', 'Подкасты через запятую', 'Подкасти через кому'), type: 'text', hint: tr('Name or RSS address', 'Название или адрес RSS', 'Назва або адреса RSS'), def: ''}], build: next, open: ctx => go(ctx._first ?? {})}],
};
