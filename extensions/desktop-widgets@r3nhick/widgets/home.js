// SPDX-License-Identifier: GPL-3.0-or-later
import {V, H, Z, T, Btn, Ic, Empty, Spring, AppIcon, open} from '../lib/ui.js';
import {Glyph, drawGlyph} from '../lib/glyphs.js';
import {tr} from '../lib/i18n.js';
import {things, press, keep} from '../data/home.js';

const SAMPLE = () => [['light', tr('Ceiling', 'Люстра', 'Люстра'), true, 80], ['climate', tr('Thermostat', 'Термостат', 'Термостат'), true], ['lock', tr('Front Door', 'Входная дверь', 'Вхідні двері'), false], ['switch', tr('Coffee Maker', 'Кофеварка', 'Кавоварка'), false], ['cover', tr('Blinds', 'Шторы', 'Штори'), true], ['light', tr('Desk Lamp', 'Лампа', 'Лампа'), false], ['fan', tr('Fan', 'Вентилятор', 'Вентилятор'), false], ['scene', tr('Good Night', 'Спокойной ночи', 'На добраніч'), false]].map(([kind, name, on, bright], i) => ({id: `${kind}.${i}`, kind, name, on, bright, temp: kind === 'climate' ? 21 : null, state: on ? 'on' : 'off', unit: '', cls: ''}));
const COLOR = {light: 'yellow', switch: 'green', fan: 'cyan', cover: 'cyan', lock: 'teal', climate: 'orange', scene: 'indigo', script: 'indigo', media_player: 'pink', vacuum: 'green', sensor: 'blue', binary_sensor: 'blue', input_boolean: 'green'};
const ICON = {switch: 'system-shutdown-symbolic', fan: 'weather-windy-symbolic', cover: 'view-list-symbolic', climate: 'temperature-symbolic', scene: 'starred-symbolic', script: 'media-playback-start-symbolic', media_player: 'audio-speakers-symbolic', vacuum: 'system-run-symbolic', sensor: 'utilities-system-monitor-symbolic', binary_sensor: 'view-reveal-symbolic', input_boolean: 'system-shutdown-symbolic'};
const sign = (t, s, c) => t.kind === 'light' ? Glyph('bulb', s, c) : t.kind === 'climate' ? T(`${Math.round(t.temp ?? 0)}°`, {size: s * 0.72, w: 600, c, clip: true}) : Ic(t.kind === 'lock' ? t.on ? 'changes-allow-symbolic' : 'changes-prevent-symbolic' : ICON[t.kind], s, {c});
function state(t) {
    if (t.kind === 'sensor') return `${t.state} ${t.unit}`.trim();
    if (t.kind === 'light' && t.on && t.bright) return `${t.bright}${tr('%', '\u202f%', '\u202f%')}`;
    if (t.kind === 'lock') return t.on ? tr('Unlocked', 'Открыто', 'Відчинено') : tr('Locked', 'Закрыто', 'Зачинено');
    if (t.kind === 'cover') return t.on ? tr('Open', 'Открыто', 'Відкрито') : tr('Closed', 'Закрыто', 'Закрито');
    if (t.kind === 'scene' || t.kind === 'script') return tr('Scene', 'Сценарий', 'Сценарій');
    return t.on ? tr('On', 'Вкл.', 'Увімк.') : tr('Off', 'Выкл.', 'Вимк.');
}
// lit like in the Home app: white with a coloured sign, or dim
function tile(ctx, t, big = false, tall = false) {
    const p = ctx.pal, on = t.on, ink = p.mono ? p.text : on ? '#1c1c1e' : 'rgba(255,255,255,.95)', sub = p.mono ? p.sec : on ? 'rgba(0,0,0,.5)' : 'rgba(255,255,255,.65)', c = p.mono ? '#fff' : on ? p.c(COLOR[t.kind]) : 'rgba(255,255,255,.85)';
    const body = big ? V({grow: true, style: 'padding:14px;'}, H({}, Z({style: `width:44px;height:44px;border-radius:22px;background-color:${p.mono ? p.fill : on ? 'rgba(0,0,0,.06)' : 'rgba(255,255,255,.16)'};`}, H({x: 'center', y: 'center', grow: true}, sign(t, 26, c)))), Spring(), T(t.name, {size: 15, w: 700, c: ink, lines: 2}), T(state(t), {size: 12, w: 500, c: sub}))
        : tall ? V({grow: true, style: 'padding:13px 12px 11px;'}, H({x: 'start'}, sign(t, 30, c)), Spring(), T(t.name, {size: 13, w: 600, c: ink, lines: 2}), T(state(t), {size: 12, c: sub}))
        : H({grow: true, gap: 8, style: 'padding:0 10px;'}, H({y: 'center', style: 'min-width:22px;'}, sign(t, 22, c)), V({growX: true, y: 'center'}, T(t.name, {size: 12, w: 600, c: ink}), T(state(t), {size: 11, c: sub})));
    return Btn({grow: true, x: 'fill', y: 'fill', style: `padding:0;border-radius:${big ? ctx.view.style.get(ctx.view).radius : 17}px;background-color:${p.mono ? on ? p.fill2 : p.fill : on ? 'rgba(255,255,255,.94)' : 'rgba(0,0,0,.2)'};`}, body, () => { if (!ctx.sample) press(ctx.config.url, t); });
}
function build(ctx) {
    ctx.card = 'background-gradient-direction:vertical;background-gradient-start:#f2a65a;background-gradient-end:#8a5a9e;';
    const p = ctx.pal, url = (ctx.config.url ?? '').trim(), say = (a, b) => V({x: 'center', y: 'center', grow: true, style: 'padding:0 16px;', gap: 4}, Glyph('house', 30, p.on(), {x: 'center'}), T(a, {size: 13, w: 600, c: p.on(), x: 'center', align: 'center', lines: 2}), ctx.size === 'small' ? null : T(b, {size: 11, c: p.on(0.75), x: 'center', align: 'center', lines: 3}));
    if (!ctx.sample && !url) return say(tr('Set Up Home', 'Настройте «Дом»', 'Налаштуйте «Дім»'), tr('Choose Edit in the menu of the widget and enter the address of Home Assistant', 'Выберите «Править» в меню виджета и укажите адрес Home Assistant', 'Виберіть «Редагувати» в меню віджета й укажіть адресу Home Assistant'));
    const d = ctx.sample ? {things: SAMPLE()} : ctx.use(things(url));
    if (!d) return say(tr('Loading…', 'Загрузка…', 'Завантаження…'), '');
    const ids = ctx.config.show ?? [], all = ids.length ? ids.map(i => d.things.find(t => t.id === i)).filter(Boolean) : d.things.filter(t => !/sensor|script/.test(t.kind));
    if (!all.length) return say(d.failed ? tr('Home Does Not Answer', '«Дом» не отвечает', '«Дім» не відповідає') : tr('No Accessories', 'Нет устройств', 'Немає пристроїв'), d.failed ? tr('Check the address and the token', 'Проверьте адрес и токен', 'Перевірте адресу й токен') : '');
    if (ctx.size === 'small') return tile(ctx, all[0], true);
    const [cols, most] = ctx.size === 'medium' ? [2, 2] : ctx.size === 'large' ? [2, 5] : [4, 5], rows = ctx.size === 'medium' ? 2 : Math.max(2, Math.min(most, Math.ceil(all.length / cols)));
    const head = ctx.size === 'medium' ? null : T(tr('Home', 'Дом', 'Дім'), {size: 20, w: 700, c: p.on(), style: 'margin:0 0 1px 4px;'});
    return V({style: 'padding:13px;', gap: 9}, head, Array.from({length: rows}, (_x, r) => H({grow: true, gap: 9}, Array.from({length: cols}, (_y, c) => { const t = all[r * cols + c]; return V({grow: true, style: 'width:50px;'}, t ? tile(ctx, t, false, most === 5 && rows < 4) : null); }))));
}
export const app = {
    id: 'home', name: () => tr('Home', 'Дом', 'Дім'), icon: s => AppIcon([], s, ['#ffffff', '#f3f3f5'], cr => { drawGlyph(cr, 'house', 14, 12, 72, '#ff9f0a'); drawGlyph(cr, 'house', 33, 38, 34, '#ffffff'); }),
    kinds: [{id: 'home-things', name: () => tr('Home', 'Дом', 'Дім'), desc: () => tr('Control your accessories through Home Assistant.', 'Управляйте устройствами через Home Assistant.', 'Керуйте пристроями через Home Assistant.'), sizes: ['small', 'medium', 'large', 'xlarge'],
        options: () => [{key: 'url', label: tr('Address of Home Assistant', 'Адрес Home Assistant', 'Адреса Home Assistant'), type: 'text', hint: 'http://homeassistant.local:8123', def: ''}, {key: 'token', label: tr('Long-Lived Access Token', 'Долгосрочный токен доступа', 'Довгостроковий токен доступу'), type: 'secret', hint: tr('Kept in the keyring', 'Хранится в связке ключей', 'Зберігається у в’язці ключів'), def: '', store: v => keep(v)},
            {key: 'show', label: tr('Accessories', 'Устройства', 'Пристрої'), type: 'many', def: [], when: c => !!c.url, choices: c => (c.url ? things(c.url).value?.things ?? [] : []).map(t => [t.id, t.name])}], build, open: ctx => { if (ctx.config.url) open([], /^https?:/.test(ctx.config.url) ? ctx.config.url : `http://${ctx.config.url}`); }}],
};
