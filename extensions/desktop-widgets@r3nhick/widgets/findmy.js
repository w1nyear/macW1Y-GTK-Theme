// SPDX-License-Identifier: GPL-3.0-or-later
import {V, H, Z, T, Cv, Ic, Empty, Spring, AppIcon, open} from '../lib/ui.js';
import {tr, plural, dateFmt} from '../lib/i18n.js';
import {here} from '../lib/places.js';
import {points} from '../lib/store.js';
import {devices} from '../data/local.js';
import {map} from '../data/map.js';

const SAMPLE = () => [{id: 'a', name: tr('Headphones', 'Наушники', 'Навушники'), icon: 'audio-headphones', on: true, seen: Date.now()}, {id: 'b', name: tr('Phone', 'Телефон', 'Телефон'), icon: 'phone', on: false, seen: Date.now() - 12e5}, {id: 'c', name: tr('Mouse', 'Мышь', 'Миша'), icon: 'input-mouse', on: true, seen: Date.now()}, {id: 'd', name: tr('Speaker', 'Колонка', 'Колонка'), icon: 'audio-speakers', on: false, seen: Date.now() - 2e8}];
function ago(d) {
    if (d.on) return tr('Now', 'Сейчас', 'Зараз');
    if (!d.seen) return tr('Not seen yet', 'Ещё не замечено', 'Ще не помічено');
    const m = Math.round((Date.now() - d.seen) / 6e4), h = Math.round(m / 60);
    return m < 60 ? `${Math.max(1, m)} ${tr('min ago', 'мин назад', 'хв тому')}` : h < 24 ? `${h} ${tr('hr ago', 'ч назад', 'год тому')}` : dateFmt(d.seen, {day: 'numeric', month: 'short'});
}
// streets drawn by hand for the gallery
const drawn = (w, h, r) => Cv(w, h, cr => {
    cr.newSubPath(); for (const [x, y, a] of [[w - r, r, -0.5], [w - r, h - r, 0], [r, h - r, 0.5], [r, r, 1]]) cr.arc(x, y, r, a * Math.PI, (a + 0.5) * Math.PI); cr.closePath(); cr.clip();
    cr.setSourceRGBA(0.93, 0.92, 0.87, 1); cr.paint();
    cr.setSourceRGBA(0.72, 0.87, 0.68, 1); cr.rectangle(w * 0.55, h * 0.08, w * 0.3, h * 0.26); cr.fill();
    cr.setSourceRGBA(0.6, 0.81, 0.94, 1); cr.setLineWidth(20); cr.moveTo(-9, h * 0.72); cr.curveTo(w * 0.3, h * 0.55, w * 0.55, h * 0.98, w + 9, h * 0.68); cr.stroke();
    cr.setSourceRGBA(1, 1, 1, 1); for (const [q, lw] of [[0.18, 5], [0.42, 7], [0.66, 4], [0.9, 5]]) { cr.setLineWidth(lw); cr.moveTo(-5, h * q + 18); cr.lineTo(w + 5, h * q - 22); cr.stroke(); } for (let x = 20; x < w; x += 58) { cr.setLineWidth(x % 3 ? 4 : 6); cr.moveTo(x, -5); cr.lineTo(x + 34, h + 5); cr.stroke(); }
});
const pin = (ctx, d, s) => Z({style: `width:${s}px;height:${s}px;border-radius:${s / 2}px;background-color:#fff;box-shadow:0 2px 6px rgba(0,0,0,.35);`}, Ic(`${d.icon}-symbolic`, Math.round(s * 0.52), {c: d.on && !ctx.pal.mono ? '#0a84ff' : '#6a6a70', x: 'center', y: 'center', grow: true}));
function build(ctx) {
    const p = ctx.pal, all = ctx.sample ? SAMPLE() : ctx.use(devices), me = ctx.sample ? null : ctx.use(here), [w, h] = points(ctx.size);
    if (!ctx.sample) { devices.place = me ? {name: me.name, lat: me.lat, lon: me.lon} : null; }
    if (!all) return Empty(ctx, tr('Loading…', 'Загрузка…', 'Завантаження…'));
    if (!all.length) return Empty(ctx, tr('No Devices', 'Нет устройств', 'Немає пристроїв'), tr('Pair a device over Bluetooth', 'Подключите устройство по Bluetooth', 'Підключіть пристрій через Bluetooth'));
    const d = all.find(x => x.id === ctx.config.device) ?? all[0], r = ctx.view.style.get(ctx.view).radius, spot = d.place ?? me, name = ctx.sample ? tr('Cupertino', 'Купертино', 'Купертіно') : spot?.name ?? '';
    const text = (size, over) => V({}, T(d.name, {size, w: 700, c: over ? p.on() : p.text}), T(name ? `${name} · ${ago(d)}` : ago(d), {size: 12, c: over ? p.on(0.85) : p.sec}));
    const f = !ctx.sample && ctx.config.map !== false && spot ? ctx.use(map(spot.lat, spot.lon, w, h)) : null, onMap = ctx.sample || f;
    if (ctx.size === 'small') {
        if (f) ctx.picture = f;
        const back = ctx.sample ? ctx.photo(drawn(w, h, r)) : null;
        if (back && p.mono) back.opacity = 90;
        return Z({}, back, onMap && !p.mono ? V({grow: true, style: `border-radius:${r}px;background-gradient-direction:vertical;background-gradient-start:rgba(0,0,0,0);background-gradient-end:rgba(0,0,0,.72);`}) : null,
            V({grow: true, style: 'padding:14px;'}, H({x: 'center', style: 'margin-top:16px;'}, pin(ctx, d, 42)), Spring(), text(15, onMap)));
    }
    const row = x => H({gap: 10, style: 'height:44px;'}, Z({style: `width:32px;height:32px;border-radius:16px;background-color:${p.fill};`, y: 'center'}, Ic(`${x.icon}-symbolic`, 17, {c: x.on ? p.c('blue') : p.sec, x: 'center', y: 'center', grow: true})), V({growX: true, y: 'center'}, T(x.name, {size: 13, w: 600, c: p.text}), T(x.place?.name && !x.on ? `${x.place.name} · ${ago(x)}` : ago(x), {size: 11, c: p.sec})));
    const mw = ctx.size === 'medium' ? 148 : 312, mh = ctx.size === 'medium' ? 132 : 150;
    const part = ctx.sample ? ctx.photo(drawn(mw, mh, 14)) : ctx.config.map !== false && spot ? (g => g ? ctx.photo(Z({style: `width:${mw}px;height:${mh}px;border-radius:14px;background-image:url("${g}");background-size:cover;`})) : null)(ctx.use(map(spot.lat, spot.lon, mw, mh))) : null;
    const view = part ? Z({}, part, H({x: 'center', y: 'center', grow: true}, pin(ctx, d, 38)), ctx.sample ? null : V({grow: true, x: 'end', y: 'end'}, T('© OpenStreetMap', {size: 8, c: p.mono ? p.sec : 'rgba(0,0,0,.6)', style: 'margin:0 7px 3px;'}))) : null;
    if (ctx.size === 'medium') return H({style: 'padding:16px;', gap: 14}, view, V({grow: true, y: 'center'}, all.slice(0, 3).map(row)));
    return V({style: 'padding:16px;'}, view, V({grow: true, style: 'margin-top:8px;'}, all.slice(0, part ? 3 : 7).map(row), Spring()));
}
export const app = {
    id: 'findmy', name: () => tr('Find My', 'Локатор', 'Локатор'), icon: s => AppIcon([], s, ['#6de07a', '#2bb34a'], cr => { for (const [r, c] of [[36, [1, 1, 1, 0.45]], [24, [1, 1, 1, 0.9]], [11, [0.04, 0.5, 1, 1]]]) { cr.setSourceRGBA(...c); cr.arc(50, 50, r, 0, 7); cr.fill(); } }),
    kinds: [{id: 'findmy-devices', name: () => tr('Devices', 'Устройства', 'Пристрої'), desc: () => tr('Where your Bluetooth devices were last connected.', 'Где ваши Bluetooth-устройства были подключены в последний раз.', 'Де ваші Bluetooth-пристрої були підключені востаннє.'), sizes: ['small', 'medium', 'large'],
        options: () => [{key: 'device', label: tr('Device', 'Устройство', 'Пристрій'), type: 'choice', def: null, choices: () => (devices.value ?? []).map(d => [d.id, d.name])}, {key: 'map', label: tr('Map', 'Карта', 'Мапа'), type: 'bool', def: true}], build, open: () => open(['org.gnome.Settings'])}],
};
