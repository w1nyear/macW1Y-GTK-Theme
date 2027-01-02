// SPDX-License-Identifier: GPL-3.0-or-later
import cairo from 'cairo';
import {V, H, T, Big, Cv, Btn, Spring, AppIcon, Empty, col, open} from '../lib/ui.js';
import {Glyph, drawGlyph} from '../lib/glyphs.js';
import {tr, lang} from '../lib/i18n.js';
import {quote, exampleQuote} from '../data/web.js';

const LIST = ['^DJI', '^GSPC', 'AAPL', 'MSFT', 'GOOGL', 'AMZN', 'NVDA', 'TSLA', 'META', 'NFLX'];
const names = () => [['^DJI', 'Dow Jones'], ['^GSPC', 'S&P 500'], ['^IXIC', 'NASDAQ'], ['AAPL', 'Apple'], ['MSFT', 'Microsoft'], ['GOOGL', 'Alphabet'], ['AMZN', 'Amazon'], ['NVDA', 'NVIDIA'], ['TSLA', 'Tesla'], ['META', 'Meta'], ['BTC-USD', 'Bitcoin']];
const num = (v, d = Math.abs(v) >= 1e5 ? 0 : 2) => v.toLocaleString(lang(), {minimumFractionDigits: d, maximumFractionDigits: d});
const signed = (v, s = '') => `${v < 0 ? '−' : '+'}${num(Math.abs(v), 2)}${s}`;
const tidy = s => s.replace(/^\^/, '').replace('DJI', 'DOW').replace('GSPC', 'S&P 500').replace('IXIC', 'NASDAQ');
const colour = (p, q) => p.c(q.change < 0 ? 'red' : 'green');
const get = (ctx, s) => (ctx.sample ? exampleQuote(s) : ctx.use(quote(s))) ?? {symbol: s, wait: true};
const go = q => open([], `https://finance.yahoo.com/quote/${encodeURIComponent(q.symbol)}`);

// the line of the day over a fading fill, with yesterday's close dashed
function chart(ctx, q, w, h, width = 1.6) {
    return Cv(w, h, cr => {
        if (!q.points?.length) return;
        const v = q.points.map(x => x[1]), lo = Math.min(...v, q.prev), hi = Math.max(...v, q.prev), k = (h - 4) / (hi - lo || 1), span = (q.to ?? 0) - (q.from ?? 0) || 1;
        const pt = ([t, x]) => [Math.max(0, Math.min(1, (t - q.from) / span)) * w, 2 + (hi - x) * k], c = col(colour(ctx.pal, q)), path = () => q.points.forEach((x, i) => cr[i ? 'lineTo' : 'moveTo'](...pt(x)));
        const g = new cairo.LinearGradient(0, 0, 0, h);
        g.addColorStopRGBA(0, c[0], c[1], c[2], 0.38); g.addColorStopRGBA(1, c[0], c[1], c[2], 0);
        path(); cr.lineTo(pt(q.points.at(-1))[0], h); cr.lineTo(pt(q.points[0])[0], h); cr.closePath(); cr.setSource(g); cr.fill();
        const y = Math.round(pt([q.from, q.prev])[1]) + 0.5;
        cr.setDash([2, 2], 0); cr.setLineWidth(1); cr.setSourceRGBA(c[0], c[1], c[2], 0.6); cr.moveTo(0, y); cr.lineTo(w, y); cr.stroke(); cr.setDash([], 0);
        path(); cr.setLineJoin(1); cr.setLineWidth(width); cr.setSourceRGBA(...c); cr.stroke();
    });
}
// the stocks are on a dark card in the light appearance too
const CARD = 'background-gradient-direction:vertical;background-gradient-start:#3b3b3d;background-gradient-end:#1b1b1c;';
function one(ctx) {
    ctx.card = CARD;
    const p = ctx.pal, q = get(ctx, (ctx.config.own || ctx.config.symbol).trim().toUpperCase());
    if (q.failed) return Empty(ctx, q.symbol, tr('No such symbol or no connection', 'Нет такого символа или соединения', 'Немає такого символу або з’єднання'));
    if (q.wait) return Empty(ctx, tidy(q.symbol), tr('Loading…', 'Загрузка…', 'Завантаження…'));
    ctx._q = q;
    const c = colour(p, q), mark = Cv(10, 9, cr => { cr.setSourceRGBA(...col(c)); const f = q.change < 0; cr.moveTo(0.5, f ? 1 : 8); cr.lineTo(9.5, f ? 1 : 8); cr.lineTo(5, f ? 8.5 : 0.5); cr.closePath(); cr.fill(); }, {y: 'center'});
    return V({style: 'padding:15px 18px 10px;'}, H({gap: 6}, V({growX: true}, H({gap: 2}, mark, T(tidy(q.symbol), {size: 13, w: 700, c: p.text})), T(q.name, {size: 11, w: 500, c: p.sec, style: 'margin-top:1px;'})),
        V({}, T(signed(q.change), {size: 12, w: 600, c, x: 'end', clip: true, num: true}), T(signed(q.pct, '%'), {size: 12, w: 600, c, x: 'end', clip: true, num: true}))),
    V({style: 'margin-top:12px;'}, chart(ctx, q, 128, 48)), Spring(), H({x: 'end'}, Big(num(q.price), Math.min(30, 190 / num(q.price).length), 34, {w: 400, c: p.text, num: true})));
}
const symbols = ctx => { const own = (ctx.config.list ?? '').split(/[,;\s]+/).filter(Boolean).map(x => x.toUpperCase()); return own.length ? own : LIST; };
function row(ctx, s, wide) {
    const p = ctx.pal, q = get(ctx, s);
    return Btn({growX: true, x: 'fill'}, H({gap: 8, growX: true, style: 'height:42px;'}, V({y: 'center', growX: true}, T(tidy(s), {size: 13, w: 700, c: p.text}), T(q.failed ? tr('Unavailable', 'Недоступно', 'Недоступно') : q.name ?? ' ', {size: 11, c: p.sec})),
        V({y: 'center'}, chart(ctx, q, wide, 26, 1.3)), V({y: 'center', style: 'width:78px;'}, T(q.price ? num(q.price) : '—', {size: 13, w: 600, c: p.text, x: 'end', num: true, clip: true}), T(q.price ? ctx.config.show === 'change' ? signed(q.change) : signed(q.pct, '%') : ' ', {size: 11, w: 600, c: q.price ? colour(p, q) : p.sec, x: 'end', num: true, clip: true}))), () => go(q));
}
function list(ctx) {
    ctx.card = CARD;
    const p = ctx.pal, all = symbols(ctx), sep = () => H({style: `height:1px;background-color:${p.sep};`});
    const col1 = (from, n, wide) => V({growX: true, y: ctx.size === 'xlarge' ? 'start' : 'center', growY: true}, all.slice(from, from + n).map((s, i) => V({growX: true}, i ? sep() : null, row(ctx, s, wide))));
    if (ctx.size === 'small') return V({style: 'padding:9px 14px;'}, V({y: 'center', grow: true}, all.slice(0, 3).map((s, i) => { const q = get(ctx, s); return V({growX: true}, i ? sep() : null, H({growX: true, style: 'height:46px;'}, T(tidy(s), {size: 12, w: 700, c: p.text, y: 'center', growX: true}), V({y: 'center'}, T(q.price ? num(q.price) : '—', {size: 12, w: 600, c: p.text, x: 'end', clip: true}), T(q.price ? signed(q.pct, '%') : ' ', {size: 11, w: 600, c: q.price ? colour(p, q) : p.sec, x: 'end', clip: true})))); })));
    if (ctx.size === 'medium') return H({style: 'padding:6px 16px;'}, col1(0, 3, 74));
    if (ctx.size === 'large') return V({style: 'padding:12px 16px 8px;'}, H({gap: 5}, Glyph('chart', 15, p.c('blue'), {y: 'center'}), T(tr('Watchlist', 'Список наблюдения', 'Список спостереження'), {size: 13, w: 700, c: p.text, y: 'center'})), col1(0, 7, 74));
    return H({style: 'padding:12px 18px;', gap: 28}, col1(0, 7, 90), col1(7, 7, 90));
}
export const app = {
    id: 'stocks', name: () => tr('Stocks', 'Акции', 'Акції'), icon: s => AppIcon([], s, ['#2c2c2e', '#050506'], cr => { for (let i = 1; i < 5; i++) { cr.setSourceRGBA(1, 1, 1, 0.16); cr.rectangle(i * 20, 12, 1.5, 76); cr.fill(); } drawGlyph(cr, 'chart', 8, 8, 84, '#ffffff'); cr.setSourceRGBA(0.1, 0.65, 1, 1); cr.rectangle(63, 10, 3, 80); cr.fill(); }),
    kinds: [
        {id: 'stocks-symbol', dark: true, name: () => tr('Symbol', 'Символ', 'Символ'), desc: () => tr('Keep an eye on one symbol.', 'Следите за одной бумагой.', 'Стежте за одним символом.'), sizes: ['small'], build: one, open: ctx => { if (ctx._q) go(ctx._q); },
            options: () => [{key: 'symbol', label: tr('Symbol', 'Символ', 'Символ'), type: 'choice', def: 'AAPL', choices: names}, {key: 'own', label: tr('Other Symbol', 'Другой символ', 'Інший символ'), type: 'text', hint: 'IBM, EURUSD=X…', def: ''}]},
        {id: 'stocks-watchlist', dark: true, name: () => tr('Watchlist', 'Список наблюдения', 'Список спостереження'), desc: () => tr('Check the market through the day.', 'Следите за рынком в течение дня.', 'Стежте за ринком протягом дня.'), sizes: ['small', 'medium', 'large', 'xlarge'], build: list, open: ctx => go({symbol: symbols(ctx)[0]}),
            options: () => [{key: 'list', label: tr('Symbols, separated by commas', 'Символы через запятую', 'Символи через кому'), type: 'text', hint: LIST.slice(0, 5).join(', '), def: ''}, {key: 'show', label: tr('Show', 'Показывать', 'Показувати'), type: 'choice', def: 'pct', choices: () => [['pct', tr('Percentage Change', 'Изменение в процентах', 'Зміну у відсотках')], ['change', tr('Price Change', 'Изменение цены', 'Зміну ціни')]]}]},
    ],
};
