// SPDX-License-Identifier: GPL-3.0-or-later
import GLib from 'gi://GLib';
import {V, H, Z, T, Big, Cv, Empty, Spring, Gap, AppIcon, rrect, col, open} from '../lib/ui.js';
import {Weather, Glyph} from '../lib/glyphs.js';
import {tr, dateFmt} from '../lib/i18n.js';
import {here} from '../lib/places.js';
import {forecast, condition, example} from '../data/weather.js';

const SKY = { // top and bottom of the card: [day, night]
    clear: [['#286197', '#6d9dd2'], ['#1f2747', '#3b4670']], partly: [['#3a6a98', '#82a5c8'], ['#262e49', '#48536f']], cloudy: [['#54687d', '#92a3b4'], ['#2a313f', '#4b5565']], fog: [['#6b7783', '#a3adb6'], ['#333a45', '#565f6a']],
    drizzle: [['#465a6e', '#7b8fa2'], ['#262d3a', '#454f5e']], rain: [['#3b4d60', '#6c8093'], ['#222936', '#3f4958']], heavy: [['#2f3e4e', '#5a6d7f'], ['#1d232e', '#37404e']], sleet: [['#50647a', '#8fa2b4'], ['#2a3240', '#4c5767']], snow: [['#5d7692', '#a9bccf'], ['#303a4c', '#586579']], thunder: [['#333c50', '#5c6579'], ['#1f2431', '#3a4150']],
};
const US = () => /^(en_US|en_BS|en_BZ|en_KY)/.test(GLib.getenv('LC_MEASUREMENT') || GLib.get_language_names().find(x => x.includes('_')) || '');
const OPTIONS = () => [{key: 'city', label: tr('Location', 'Место', 'Місце'), type: 'city', def: null}, {key: 'unit', label: tr('Temperature', 'Температура', 'Температура'), type: 'choice', def: 'auto', choices: () => [['auto', tr('Automatic', 'Автоматически', 'Автоматично')], ['c', '°C'], ['f', '°F']]}];

function frame(ctx) { // everything a layout needs, or null while there is nothing to show
    const p = ctx.pal, place = ctx.sample ? {name: tr('Cupertino', 'Купертино', 'Купертіно')} : ctx.config.city ?? ctx.use(here), d = ctx.sample ? example() : ctx.use(forecast(place));
    const ok = d && !d.failed, sky = SKY[ok ? d.now.kind : 'cloudy'][ok && d.now.night ? 1 : 0];
    ctx.card = `background-gradient-direction:vertical;background-gradient-start:${sky[0]};background-gradient-end:${sky[1]};`;
    if (!ok) return {wait: V({grow: true}, T(place?.name ?? '', {size: 15, w: 600, c: p.on(), style: 'margin:14px 0 0 17px;'}), V({grow: true, y: 'center', x: 'center'}, T(d?.failed ? tr('Weather is unavailable', 'Погода недоступна', 'Погода недоступна') : tr('Loading…', 'Загрузка…', 'Завантаження…'), {size: 13, c: p.on(0.7)})))};
    const f = ctx.config.unit === 'f' || (ctx.config.unit !== 'c' && US());
    const t = v => `${Math.round(f ? v * 1.8 + 32 : v)}°`.replace('-', '−').replace('−0°', '0°'), day = d.days[0], now = Date.now();
    return {p, place, d, f, t, day, mono: p.mono ? p.ink : null, hours: d.hours.filter(h => h.at > now - 36e5 * 0.5).slice(0, 48), mine: !ctx.config.city, local: (ms, o) => dateFmt(ms + d.off * 1000, o, 'UTC'),
        range: `${tr('H', 'Макс.', 'Макс.')}${tr(':', ' ', ' ')}${t(day.hi)} ${tr('L', 'мин.', 'мін.')}${tr(':', ' ', ' ')}${t(day.lo)}`, short: `↑${t(day.hi)} ↓${t(day.lo)}`};
}
const city = w => H({gap: 4}, T(w.place.name, {size: 15, w: 600, c: w.p.on(), y: 'center'}), w.mine ? Glyph('arrow', 9, w.p.on(), {y: 'center'}) : null);
const temp = (w, size = 44) => Big(w.t(w.d.now.t), size, 46, {w: 300, c: w.p.on(), up: 3});
// the next hours, with sunrise and sunset among them
function hours(w, n, wide = false) {
    const out = [], ends = w.d.days.flatMap(d => [[d.rise, 0], [d.set, 1]]);
    for (let i = 0; i < w.hours.length && out.length < n; i++) {
        const h = w.hours[i];
        out.push({label: w.local(h.at, {hour: 'numeric'}).replace(/\s(AM|PM)$/, '$1').replace(/\s(год|ч).*$/, ''), icon: [h.kind, h.night], text: w.t(h.t), pop: h.pop});
        const e = ends.find(x => x[0] > h.at && x[0] <= h.at + 36e5);
        if (e && out.length < n) out.push({label: w.local(e[0], {hour: 'numeric', minute: '2-digit'}).replace(/\s(AM|PM)$/, '$1'), sun: e[1], text: wide ? e[1] ? tr('Sunset', 'Закат', 'Захід') : tr('Sunrise', 'Восход', 'Схід') : w.t(h.t)});
    }
    return H({growX: true}, out.map(o => V({growX: true, style: 'width:50px;'}, T(o.label, {size: 11, w: 600, c: w.p.on(0.62), x: 'center', clip: true}),
        V({x: 'center', style: 'margin:4px 0 4px;'}, o.sun === undefined ? Weather(...o.icon, 22, w.mono) : sunLine(w, o.sun)), T(o.text, {size: o.sun !== undefined && wide ? 11 : 13, w: 600, c: w.p.on(), x: 'center', clip: true}))));
}
const sunLine = (w, down) => Cv(22, 22, cr => { // half a sun over the horizon and an arrow
    const c = col(w.mono ?? '#ffd426');
    cr.setSourceRGBA(...c); cr.arc(11, 15, 4.6, Math.PI, 0); cr.fill(); cr.setLineWidth(1.5); cr.setLineCap(1);
    for (const a of [-0.25, -0.75, 0.0, -1]) { const q = a * Math.PI; cr.moveTo(11 + 6.7 * Math.cos(q), 15 + 6.7 * Math.sin(q)); cr.lineTo(11 + 8.8 * Math.cos(q), 15 + 8.8 * Math.sin(q)); cr.stroke(); }
    cr.moveTo(2, 18); cr.lineTo(20, 18); cr.stroke(); cr.setSourceRGBA(...col(w.p.on()));
    cr.moveTo(11, 2); cr.lineTo(11, 7); cr.moveTo(8.7, down ? 5 : 4); cr.lineTo(11, down ? 7.2 : 1.8); cr.lineTo(13.3, down ? 5 : 4); cr.stroke();
});
const WARM = [[-20, [0.45, 0.5, 0.95]], [0, [0.4, 0.75, 0.98]], [12, [0.45, 0.85, 0.75]], [20, [0.95, 0.83, 0.3]], [28, [0.98, 0.6, 0.2]], [36, [0.95, 0.3, 0.25]]];
function warm(t) {
    const i = Math.max(1, WARM.findIndex(x => x[0] >= t)), [a, b] = [WARM[(i < 1 ? WARM.length - 1 : i) - 1], WARM[i < 1 ? WARM.length - 1 : i]], k = Math.max(0, Math.min(1, (t - a[0]) / (b[0] - a[0])));
    return a[1].map((v, j) => v + (b[1][j] - v) * k);
}
// days with the bar that shows where each lies between the coldest and the warmest
function days(w, n, width, row = 26) {
    const list = w.d.days.slice(0, n), lo = Math.min(...list.map(d => d.lo)), hi = Math.max(...list.map(d => d.hi)), bar = width - 176, p = w.p;
    return V({growX: true}, list.map((d, i) => H({style: `height:${row}px;`, growX: true}, T(i ? cap(w.local(d.at, {weekday: 'short'})) : tr('Today', 'Сегодня', 'Сьогодні'), {size: 13, w: 600, c: p.on(), y: 'center', style: 'width:62px;'}),
        H({y: 'center', style: 'width:44px;'}, Weather(d.kind, false, 21, w.mono)), V({y: 'center', style: 'width:30px;margin-right:6px;'}, T(w.t(d.lo), {size: 13, w: 600, c: p.on(0.62), x: 'end', clip: true})),
        V({y: 'center'}, Cv(bar, 5, cr => {
            rrect(cr, 0, 0.5, bar, 4, 2); cr.setSourceRGBA(...p.mono ? [1, 1, 1, 0.2] : [0, 0, 0, 0.2]); cr.fill();
            const x = (d.lo - lo) / (hi - lo || 1) * bar, x2 = Math.max(x + 5, (d.hi - lo) / (hi - lo || 1) * bar);
            rrect(cr, x, 0.5, x2 - x, 4, 2); cr.clip();
            for (let q = Math.floor(x); q < x2; q++) { cr.setSourceRGBA(...p.mono ? [1, 1, 1] : warm(lo + (hi - lo) * q / bar), 1); cr.rectangle(q, 0, 1.3, 5); cr.fill(); }
            cr.resetClip();
            if (!i) { const q = Math.max(x + 2.5, Math.min(x2 - 2.5, (w.d.now.t - lo) / (hi - lo || 1) * bar)); cr.setSourceRGBA(0.2, 0.3, 0.45, 0.8); cr.arc(q, 2.5, 3.4, 0, 7); cr.fill(); cr.setSourceRGBA(1, 1, 1, 1); cr.arc(q, 2.5, 2.3, 0, 7); cr.fill(); }
        })), V({y: 'center', style: 'width:34px;'}, T(w.t(d.hi), {size: 13, w: 600, c: p.on(), x: 'end', clip: true})))));
}
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const line = (w, m = 10) => V({style: `height:1px;margin:${m}px 0;background-color:${w.p.on(0.2)};`});
const top = w => H({growX: true}, V({}, city(w), temp(w)), Spring(false), V({}, H({x: 'end'}, Weather(w.d.now.kind, w.d.now.night, 24, w.mono)), T(condition(w.d.now.code, w.d.now.night), {size: 13, w: 600, c: w.p.on(), x: 'end'}), T(w.range, {size: 13, w: 600, c: w.p.on(), x: 'end'})));
function details(w, cols) {
    const n = w.d.now, h = w.hours[0] ?? {}, wind = w.f ? [n.wind * 0.621, tr('mph', 'миль/ч', 'миль/год')] : [n.wind, tr('km/h', 'км/ч', 'км/год')];
    const cells = [[tr('FEELS LIKE', 'ОЩУЩАЕТСЯ', 'ВІДЧУВАЄТЬСЯ'), w.t(n.feels)], [tr('WIND', 'ВЕТЕР', 'ВІТЕР'), `${Math.round(wind[0])} ${wind[1]}`], [tr('HUMIDITY', 'ВЛАЖНОСТЬ', 'ВОЛОГІСТЬ'), `${n.hum} %`.replace(' ', tr('', '\u202f', '\u202f'))], [tr('UV INDEX', 'УФ-ИНДЕКС', 'УФ-ІНДЕКС'), `${Math.round(h.uv ?? w.day.uv)}`],
        [tr('PRECIPITATION', 'ОСАДКИ', 'ОПАДИ'), `${String(Math.round(w.day.sum * 10) / 10).replace('.', tr('.', ',', ','))} ${tr('mm', 'мм', 'мм')}`], [tr('PRESSURE', 'ДАВЛЕНИЕ', 'ТИСК'), `${Math.round(n.press)} ${tr('hPa', 'гПа', 'гПа')}`], [tr('SUNRISE', 'ВОСХОД', 'СХІД'), w.local(w.day.rise, {hour: 'numeric', minute: '2-digit'})], [tr('SUNSET', 'ЗАКАТ', 'ЗАХІД'), w.local(w.day.set, {hour: 'numeric', minute: '2-digit'})]];
    return V({grow: true, gap: 7}, Array.from({length: Math.ceil(cells.length / cols)}, (_x, r) => H({grow: true, gap: 8}, cells.slice(r * cols, (r + 1) * cols).map(([a, b]) => V({growX: true, style: `border-radius:12px;padding:5px 11px;background-color:${w.p.mono ? w.p.fill : 'rgba(0,0,0,.13)'};width:60px;`}, V({y: 'center', growY: true}, T(a, {size: 10, w: 600, c: w.p.on(0.6)}), T(b, {size: 17, w: 400, c: w.p.on()})))))));
}
function build(ctx) {
    const w = frame(ctx);
    if (w.wait) return w.wait;
    const n = w.d.now, p = w.p, cond = condition(n.code, n.night);
    switch (ctx.size) {
    case 'small': return V({style: 'padding:13px 14px 14px 17px;'}, city(w), temp(w), Spring(), Weather(n.kind, n.night, 21, w.mono, {x: 'start'}), T(cond, {size: 13, w: 600, c: p.on(), style: 'margin-top:1px;'}), T(tr(w.range, w.short, w.short), {size: 13, w: 600, c: p.on()}));
    case 'medium': return V({style: 'padding:13px 17px 15px;'}, top(w), Spring(), hours(w, 6));
    case 'large': return V({style: 'padding:13px 17px 12px;'}, top(w), line(w), hours(w, 6), line(w), days(w, 5, 310));
    case 'xlarge': return H({style: 'padding:16px 18px;', gap: 22}, V({style: 'width:330px;'}, top(w), line(w), days(w, 8, 330, 27)), V({growX: true}, hours(w, 6, true), line(w, 12), details(w, 2)));
    default: return V({style: 'padding:16px 18px;'}, top(w), line(w), hours(w, 6, true), line(w), days(w, 9, 308, 27), line(w), details(w, 2));
    }
}
function buildDetails(ctx) {
    const w = frame(ctx);
    return w.wait ?? V({style: 'padding:13px 17px 14px;'}, H({growX: true}, city(w), Spring(false), T(w.t(w.d.now.t), {size: 15, w: 600, c: w.p.on()})), Gap(1, 10), details(w, 2));
}
function buildWind(ctx) {
    const w = frame(ctx);
    if (w.wait) return w.wait;
    const n = w.d.now, p = w.p, v = Math.round(w.f ? n.wind * 0.621 : n.wind);
    return V({x: 'center', y: 'center', grow: true}, Z({}, Cv(132, 132, cr => {
        cr.translate(66, 66);
        for (let i = 0; i < 72; i++) { const a = i * Math.PI / 36; cr.setSourceRGBA(...col(p.on(i % 18 ? 0.35 : 0.9))); cr.setLineWidth(1.2); cr.moveTo(55 * Math.sin(a), -55 * Math.cos(a)); cr.lineTo(63 * Math.sin(a), -63 * Math.cos(a)); cr.stroke(); }
        cr.rotate((n.dir + 180) * Math.PI / 180); cr.setSourceRGBA(...col(p.on())); cr.setLineWidth(2.4); cr.setLineCap(1);
        cr.moveTo(0, 56); cr.lineTo(0, 30); cr.moveTo(0, -30); cr.lineTo(0, -50); cr.stroke(); cr.moveTo(0, -61); cr.lineTo(6, -47); cr.lineTo(-6, -47); cr.closePath(); cr.fill(); cr.arc(0, 58, 3.5, 0, 7); cr.fill();
    }), V({grow: true, x: 'center', y: 'center'}, T(`${v}`, {size: 26, w: 600, c: p.on(), x: 'center', clip: true}), T(w.f ? tr('mph', 'миль/ч', 'миль/год') : tr('km/h', 'км/ч', 'км/год'), {size: 11, w: 500, c: p.on(0.7), x: 'center', clip: true}))));
}
const go = () => open(['org.gnome.Weather']);
export const app = {
    id: 'weather', name: () => tr('Weather', 'Погода', 'Погода'), icon: s => AppIcon(['org.gnome.Weather', 'weather'], s, ['#1e7bd6', '#6cb7f2'], 'weather-few-clouds-symbolic'),
    kinds: [
        {id: 'weather-forecast', name: () => tr('Forecast', 'Прогноз', 'Прогноз'), desc: () => tr('See the current weather and the forecast.', 'Погода сейчас и прогноз.', 'Погода зараз і прогноз.'), sizes: ['small', 'medium', 'large', 'xlarge', 'xlportrait'], options: OPTIONS, build, open: go},
        {id: 'weather-details', name: () => tr('Details', 'Подробности', 'Подробиці'), desc: () => tr('Wind, humidity, pressure and more.', 'Ветер, влажность, давление и не только.', 'Вітер, вологість, тиск та інше.'), sizes: ['large'], options: OPTIONS, build: buildDetails, open: go},
        {id: 'weather-wind', name: () => tr('Wind', 'Ветер', 'Вітер'), desc: () => tr('See how strong the wind is and where it blows.', 'Сила и направление ветра.', 'Сила й напрямок вітру.'), sizes: ['small'], options: OPTIONS, build: buildWind, open: go},
    ],
};
