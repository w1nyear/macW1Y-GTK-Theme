// SPDX-License-Identifier: GPL-3.0-or-later
import {V, H, Z, T, Pic, Btn, Empty, Spring, AppIcon, open} from '../lib/ui.js';
import {Glyph, drawGlyph} from '../lib/glyphs.js';
import {tr, dateFmt} from '../lib/i18n.js';
import {recents, thumbnail} from '../data/local.js';

const SAMPLE = () => [[tr('The Lighthouse Keeper', 'Смотритель маяка', 'Доглядач маяка'), ['#14324a', '#4e8aa8']], [tr('Northern Lines', 'Северные линии', 'Північні лінії'), ['#3b2355', '#a0629c']], [tr('Sand and Glass', 'Песок и стекло', 'Пісок і скло'), ['#7a4a22', '#dba765']], [tr('Small Planets', 'Малые планеты', 'Малі планети'), ['#0f1a33', '#3c5fa8']]].map(([name, grad], i) => ({name, grad, at: Date.now() - (i + 1) * 9e7}));
const clean = n => n.replace(/\.[^.]+$/, '').replace(/[._]+/g, ' ').trim(), when = f => dateFmt(f.at, {day: 'numeric', month: 'long'});
function still(ctx, f, w, h, r = 8) {
    const t = f.uri ? thumbnail(f.uri) : null;
    if (t) return ctx.photo(Pic(t, w, h, r));
    const g = f.grad ?? ['#3a3a3f', '#6b6b73'];
    return ctx.photo(Z({style: `width:${w}px;height:${h}px;border-radius:${r}px;background-gradient-direction:vertical;background-gradient-start:${g[0]};background-gradient-end:${g[1]};`}, Glyph('play', Math.round(h * 0.28), 'rgba(255,255,255,.85)', {x: 'center', y: 'center', grow: true})));
}
function build(ctx) {
    const p = ctx.pal, list = ctx.sample ? SAMPLE() : (ctx.use(recents) ?? []).filter(f => f.type?.startsWith('video/')), go = f => { if (f.uri) open([], f.uri); };
    if (!list.length) return Empty(ctx, tr('Nothing to Continue', 'Нечего продолжить', 'Нічого продовжити'), ctx.size === 'small' ? '' : tr('Videos you open appear here', 'Здесь появятся открытые вами видео', 'Тут з’являться відкриті вами відео'));
    const f = list[0], head = tr('Continue Watching', 'Продолжить просмотр', 'Продовжити перегляд');
    ctx._f = f;
    if (ctx.size === 'small') {
        if (!p.mono) {
            const t = f.uri ? thumbnail(f.uri) : null;
            if (t) ctx.picture = t; else ctx.card = `background-gradient-direction:vertical;background-gradient-start:${f.grad?.[1] ?? '#6b6b73'};background-gradient-end:${f.grad?.[0] ?? '#3a3a3f'};`;
        }
        return Z({}, p.mono ? null : V({grow: true, style: `border-radius:${ctx.view.style.get(ctx.view).radius}px;background-gradient-direction:vertical;background-gradient-start:rgba(0,0,0,.05);background-gradient-end:rgba(0,0,0,.7);`}), V({grow: true, style: 'padding:14px;'}, H({}, Spring(false), Glyph('tv', 17, p.on())), Spring(), Glyph('play', 20, p.on(), {x: 'start'}), T(clean(f.name), {size: 13, w: 700, c: p.on(), lines: 2, style: 'margin-top:5px;'}), T(when(f), {size: 11, c: p.on(0.7)})));
    }
    if (ctx.size === 'medium') return V({style: 'padding:13px 16px 12px;'}, T(head, {size: 13, w: 700, c: p.text}), H({gap: 12, style: 'margin-top:8px;'}, list.slice(0, 2).map(x => Btn({}, V({style: 'width:150px;'}, still(ctx, x, 150, 84), T(clean(x.name), {size: 12, w: 600, c: p.text, style: 'margin-top:5px;'}), T(when(x), {size: 10, c: p.sec})), () => go(x)))));
    return V({style: 'padding:15px 16px 12px;'}, H({}, T(head, {size: 15, w: 800, c: p.text, growX: true}), Glyph('tv', 17, p.sec, {y: 'center'})), V({grow: true, style: 'margin-top:6px;'}, list.slice(0, 4).map(x => Btn({growX: true, x: 'fill', growY: true, y: 'center'}, H({gap: 12}, still(ctx, x, 104, 58), V({growX: true, y: 'center'}, T(clean(x.name), {size: 13, w: 600, c: p.text, lines: 2}), T(when(x), {size: 11, c: p.sec}))), () => go(x)))));
}
export const app = {
    id: 'tv', name: () => tr('TV', 'TV', 'TV'), icon: s => AppIcon(['org.gnome.Totem', 'totem'], s, ['#2b2b2d', '#000'], cr => drawGlyph(cr, 'tv', 16, 16, 68, '#ffffff')),
    kinds: [{id: 'tv-next', name: () => tr('Up Next', 'На очереди', 'На черзі'), desc: () => tr('Go on with the videos you have opened.', 'Вернитесь к открытым видео.', 'Поверніться до відкритих відео.'), sizes: ['small', 'medium', 'large'], build, open: ctx => ctx._f?.uri ? open([], ctx._f.uri) : open(['org.gnome.Totem', 'org.gnome.Showtime'])}],
};
