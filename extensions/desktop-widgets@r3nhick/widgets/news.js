// SPDX-License-Identifier: GPL-3.0-or-later
import {V, H, Z, T, Pic, Btn, Empty, Spring, AppIcon, open} from '../lib/ui.js';
import {Glyph, drawGlyph} from '../lib/glyphs.js';
import {tr} from '../lib/i18n.js';
import {picture} from '../lib/source.js';
import {news, exampleNews, TOPICS} from '../data/web.js';

function art(ctx, n, w, h, r = 7) {
    if (n.grad) return ctx.photo(Z({style: `width:${w}px;height:${h}px;border-radius:${r}px;background-gradient-direction:vertical;background-gradient-start:${n.grad[0]};background-gradient-end:${n.grad[1]};`}));
    if (!n.picture) return null;
    const f = ctx.use(picture(n.picture));
    return f ? ctx.photo(Pic(f, w, h, r)) : Z({style: `width:${w}px;height:${h}px;border-radius:${r}px;background-color:${ctx.pal.fill};`});
}
function item(ctx, n, {pic = 48, size = 13, lines = 2} = {}) {
    const p = ctx.pal, a = pic ? art(ctx, n, pic, pic) : null;
    return Btn({growX: true, x: 'fill', y: 'center', growY: true}, H({gap: 10, growX: true}, V({growX: true, y: 'center'}, T(n.source, {size: 10, w: 600, c: p.sec}), T(n.title, {size, w: 700, c: p.text, lines, growX: true})), a ? V({y: 'center'}, a) : null), () => open([], n.link));
}
function build(ctx, topic) {
    const p = ctx.pal, name = TOPICS().find(t => t[0] === topic)?.[1] ?? '', d = ctx.sample ? exampleNews() : ctx.use(news(topic, ctx.config.feed ?? ''));
    if (!d) return Empty(ctx, tr('Loading…', 'Загрузка…', 'Завантаження…'));
    const list = d.items;
    if (!list.length) return Empty(ctx, tr('News is unavailable', 'Новости недоступны', 'Новини недоступні'), tr('Check your connection', 'Проверьте соединение', 'Перевірте з’єднання'));
    ctx._first = list[0];
    const head = H({growX: true}, T(ctx.config.feed && d.title ? d.title : name, {size: 15, w: 800, c: p.c('red'), growX: true}), Glyph('news', 15, p.c('red'), {y: 'center'}));
    const rest = (from, n, o) => list.slice(from, from + n).map(x => item(ctx, x, o));
    switch (ctx.size) {
    case 'small': {
        const f = list[0].grad ? null : ctx.use(picture(list[0].picture));
        if (f) ctx.picture = f; else if (list[0].grad) ctx.card = `background-gradient-direction:vertical;background-gradient-start:${list[0].grad[1]};background-gradient-end:${list[0].grad[0]};`;
        const over = !!f || !!list[0].grad, ink = over ? p.on() : p.text;
        return Z({}, over && !p.mono ? V({grow: true, style: `border-radius:${ctx.view.style.get(ctx.view).radius}px;background-gradient-direction:vertical;background-gradient-start:rgba(0,0,0,.05);background-gradient-end:rgba(0,0,0,.78);`}) : null,
            V({grow: true, style: 'padding:13px 14px 13px;'}, H({}, Spring(false), Glyph('news', 15, over ? p.on() : p.c('red'))), Spring(), T(list[0].source, {size: 10, w: 600, c: over ? p.on(0.75) : p.sec}), T(list[0].title, {size: 13, w: 700, c: ink, lines: 4})));
    }
    case 'medium': return V({style: 'padding:12px 16px 9px;'}, head, V({grow: true, gap: 2}, rest(0, 2, {pic: 46})));
    case 'large': return V({style: 'padding:14px 16px 10px;'}, head, V({grow: true, gap: 2, style: 'margin-top:4px;'}, rest(0, 5, {pic: 48})));
    default: {
        const n = list[0], big = art(ctx, n, 330, 186, 12);
        return V({style: 'padding:15px 18px 12px;'}, head, H({grow: true, gap: 22, style: 'margin-top:8px;'}, Btn({style: 'width:330px;', y: 'start'}, V({}, big, T(n.source, {size: 11, w: 600, c: p.sec, style: 'margin-top:8px;'}), T(n.title, {size: 17, w: 700, c: p.text, lines: big ? 3 : 7})), () => open([], n.link)), V({grow: true, gap: 2}, rest(1, 5, {pic: 48}))));
    }
    }
}
const FEED = () => ({key: 'feed', label: tr('Own RSS Feed', 'Своя лента RSS', 'Своя стрічка RSS'), type: 'text', hint: 'https://…', def: ''}), go = ctx => open([], ctx._first?.link ?? 'https://news.google.com');
export const app = {
    id: 'news', name: () => tr('News', 'Новости', 'Новини'), icon: s => AppIcon([], s, ['#ffffff', '#f0f0f2'], cr => drawGlyph(cr, 'news', 14, 14, 72, '#fa2d48')),
    kinds: [
        {id: 'news-today', name: () => tr('Today', 'Сегодня', 'Сьогодні'), desc: () => tr('The top stories of the day.', 'Главные новости дня.', 'Головні новини дня.'), sizes: ['small', 'medium', 'large', 'xlarge'], options: () => [FEED()], build: ctx => build(ctx, 'top'), open: go},
        {id: 'news-topic', name: () => tr('Topic', 'Тема', 'Тема'), desc: () => tr('Headlines on a topic you choose.', 'Новости на выбранную тему.', 'Новини на вибрану тему.'), sizes: ['medium', 'large', 'xlarge'], options: () => [{key: 'topic', label: tr('Topic', 'Тема', 'Тема'), type: 'choice', def: 'SCIENCE', choices: TOPICS}], build: ctx => build(ctx, ctx.config.topic), open: go},
    ],
};
