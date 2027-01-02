// SPDX-License-Identifier: GPL-3.0-or-later
import {V, H, Z, F, At, T, Cv, Ic, Empty, Spring, AppIcon, ring, rrect, col, open} from '../lib/ui.js';
import {drawGlyph} from '../lib/glyphs.js';
import {tr} from '../lib/i18n.js';
import {batteries} from '../data/local.js';

const ICON = {computer: 'computer-symbolic', laptop: 'computer-laptop-symbolic', monitor: 'video-display-symbolic', phone: 'phone-symbolic', tablet: 'tablet-symbolic', mouse: 'input-mouse-symbolic', keyboard: 'input-keyboard-symbolic', touchpad: 'input-touchpad-symbolic',
    gamepad: 'input-gaming-symbolic', pen: 'input-tablet-symbolic', headset: 'audio-headset-symbolic', headphones: 'audio-headphones-symbolic', speaker: 'audio-speakers-symbolic', music: 'multimedia-player-symbolic', device: 'battery-symbolic'};
const SAMPLE = () => [{name: tr('This Computer', 'Этот компьютер', 'Цей комп’ютер'), kind: 'laptop', pct: 82, charging: true}, {name: tr('Mouse', 'Мышь', 'Миша'), kind: 'mouse', pct: 64},
    {name: tr('Keyboard', 'Клавиатура', 'Клавіатура'), kind: 'keyboard', pct: 91}, {name: tr('Headphones', 'Наушники', 'Навушники'), kind: 'headphones', pct: 18}];

const colour = (pal, d) => pal.c(d.pct <= 20 && !d.charging ? 'red' : 'green');
// a ring with the device in it; a bolt breaks its top while it charges
function circle(ctx, d, size, width) {
    const p = ctx.pal, w = size + 2, cut = d.charging ? 0.045 : 0;
    return Z({style: `width:${w}px;height:${w}px;`}, Cv(w, w, cr => {
        const c = w / 2, r = (size - width) / 2;
        ring(cr, c, c, r, width, 0, null, col(d ? p.fill2 : p.fill));
        if (!d.pct) return;
        ring(cr, c, c, r, width, d.pct / 100, col(colour(p, d)));
        if (cut) {
            cr.setOperator(0); cr.newSubPath(); cr.arc(c, width / 2 + 1, width * 1.35, 0, 2 * Math.PI); cr.fill(); cr.setOperator(2);
            drawGlyph(cr, 'bolt', c - width * 0.95, width / 2 + 1 - width * 0.95, width * 1.9, '#ffffff');
        }
    }), Ic(ICON[d.kind] ?? ICON.device, Math.round(size * 0.42), {c: p.text, x: 'center', y: 'center', grow: true}));
}
const none = (ctx, size, width) => Cv(size + 2, size + 2, cr => ring(cr, size / 2 + 1, size / 2 + 1, (size - width) / 2, width, 0, null, col(ctx.pal.fill)));

function build(ctx) {
    const p = ctx.pal, all = ctx.sample ? SAMPLE() : ctx.use(batteries) ?? [];
    if (!all.length && !ctx.sample) return Empty(ctx, tr('No Batteries', 'Нет аккумуляторов', 'Немає акумуляторів'), tr('Devices with a battery appear here', 'Здесь появятся устройства с аккумулятором', 'Тут з’являться пристрої з акумулятором'));
    if (ctx.size === 'small') {
        return F({}, [0, 1, 2, 3].map(i => At(all[i] ? circle(ctx, all[i], 60, 6) : none(ctx, 60, 6), 15 + 72 * (i % 2), 15 + 72 * (i >> 1))));
    }
    if (ctx.size === 'medium') {
        return H({style: 'padding:0 13px;'}, [0, 1, 2, 3].map(i => V({growX: true, y: 'center', growY: true, gap: 9}, H({x: 'center'}, all[i] ? circle(ctx, all[i], 62, 6) : none(ctx, 62, 6)),
            T(all[i] ? `${all[i].pct} %`.replace(' ', tr('', '\u202f', '\u202f')) : ' ', {size: 20, w: 500, c: p.text, x: 'center', num: true}))));
    }
    const row = Math.min(78, Math.floor(314 / Math.min(6, all.length)));
    return V({style: 'padding:14px 18px;'}, all.slice(0, 6).map((d, i) => V({growX: true}, i ? H({style: `height:1px;margin-left:44px;background-color:${p.sep};`}) : null,
        H({gap: 12, style: `height:${row}px;`}, Ic(ICON[d.kind] ?? ICON.device, 30, {c: p.text, y: 'center'}), T(d.name, {size: 14, w: 500, c: p.text, y: 'center', growX: true}),
            T(`${d.pct}${tr('%', '\u202f%', '\u202f%')}`, {size: 14, c: p.sec, y: 'center', num: true}), V({y: 'center'}, Cv(30, 15, cr => {
                rrect(cr, 0.6, 1.1, 25, 12.8, 4); cr.setSourceRGBA(...col(p.ter)); cr.setLineWidth(1.1); cr.stroke(); rrect(cr, 27, 5, 1.8, 5, 1); cr.fill();
                rrect(cr, 2.3, 2.8, Math.max(3, 21.6 * d.pct / 100), 9.4, 2.4); cr.setSourceRGBA(...col(colour(p, d))); cr.fill();
                if (d.charging) drawGlyph(cr, 'bolt', 7, 1.5, 12, p.dark ? '#ffffff' : '#000000');
            }))))), Spring());
}
export const app = {
    id: 'batteries', name: () => tr('Batteries', 'Аккумуляторы', 'Акумулятори'), icon: s => AppIcon([], s, ['#57e27a', '#1fb84a'], 'battery-level-100-symbolic'),
    kinds: [{id: 'batteries', glass: true, name: () => tr('Batteries', 'Аккумуляторы', 'Акумулятори'), desc: () => tr('See the charge of your devices.', 'Уровень заряда ваших устройств.', 'Рівень заряду ваших пристроїв.'), sizes: ['small', 'medium', 'large'], build, open: () => open(['org.gnome.Settings'])}],
};
