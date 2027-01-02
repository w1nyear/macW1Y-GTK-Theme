// SPDX-License-Identifier: GPL-3.0-or-later
import GLib from 'gi://GLib';
import {V, H, Z, T, Pic, Btn, Ic, Empty, Spring, AppIcon, open} from '../lib/ui.js';
import {tr} from '../lib/i18n.js';
import {people} from '../data/eds.js';

const GRAD = [['#a7b0c4', '#7d879d'], ['#f6a97a', '#e0764d'], ['#8fc8f0', '#4b93d6'], ['#b7a2ee', '#8467d6'], ['#9ed9a8', '#55b06b'], ['#f29ab5', '#db5f87']];
const SAMPLE = () => [tr('Anna Weber', 'Анна Вебер', 'Анна Вебер'), tr('Max Lind', 'Макс Линд', 'Макс Лінд'), tr('Olivia Stone', 'Оливия Стоун', 'Олівія Стоун'), tr('Leo Marsh', 'Лео Марш', 'Лео Марш')].map((name, i) => ({id: `s${i}`, name, mail: 'name@example.com', phone: '+1 555 0100'}));
const letters = n => n.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();
function face(ctx, c, size) {
    if (c.photo) return ctx.photo(Pic(c.photo, size, size, size / 2));
    const g = GRAD[[...c.name].reduce((a, x) => a + x.charCodeAt(0), 0) % GRAD.length], m = ctx.pal.mono;
    return Z({style: `width:${size}px;height:${size}px;border-radius:${size / 2}px;${m ? `background-color:${ctx.pal.fill2};` : `background-gradient-direction:vertical;background-gradient-start:${g[0]};background-gradient-end:${g[1]};`}`}, T(letters(c.name), {size: size * 0.4, w: 600, c: '#fff', x: 'center', y: 'center', grow: true, clip: true}));
}
const act = (ctx, icon, uri) => Btn({style: `width:28px;height:28px;border-radius:14px;background-color:${ctx.pal.fill};`}, Ic(icon, 14, {c: ctx.pal.mono ? ctx.pal.text : ctx.pal.accent, x: 'center', y: 'center'}), () => open([], uri));
const acts = (ctx, c) => [c.mail ? act(ctx, 'mail-unread-symbolic', `mailto:${GLib.uri_escape_string(c.mail, '@', false)}`) : null, c.phone ? act(ctx, 'call-start-symbolic', `tel:${c.phone.replace(/[^+\d]/g, '')}`) : null];
const all = ctx => ctx.sample ? SAMPLE() : ctx.use(people())?.contacts ?? null;
const empty = (ctx, l) => Empty(ctx, l ? tr('No Contacts', 'Нет контактов', 'Немає контактів') : tr('Loading…', 'Загрузка…', 'Завантаження…'), l ? tr('Add people in Contacts', 'Добавьте людей в «Контактах»', 'Додайте людей у «Контактах»') : '');

function one(ctx) {
    const l = all(ctx), c = l?.find(x => x.id === ctx.config.person) ?? l?.[0], p = ctx.pal;
    if (!c) return empty(ctx, l);
    if (ctx.size === 'small') return V({x: 'center', y: 'center', grow: true}, H({x: 'center'}, face(ctx, c, 88)), T(c.name.split(' ')[0], {size: 15, w: 600, c: p.text, x: 'center', style: 'margin-top:9px;max-width:136px;'}));
    return H({style: 'padding:0 20px;', gap: 18}, V({y: 'center', growY: true}, face(ctx, c, 104)), V({y: 'center', grow: true}, T(c.name, {size: 17, w: 700, c: p.text, lines: 2}), T(c.mail || c.phone, {size: 12, c: p.sec, style: 'margin-top:2px;'}), H({gap: 8, style: 'margin-top:10px;'}, acts(ctx, c))));
}
function many(ctx) {
    const l = all(ctx), p = ctx.pal, ids = ctx.config.people ?? [], max = ctx.size === 'medium' ? 4 : 6;
    const s = (ids.length ? l?.filter(x => ids.includes(x.id)) : l)?.slice(0, max);
    if (!s?.length) return empty(ctx, l);
    if (ctx.size === 'medium') return H({style: 'padding:0 10px;'}, s.map(c => V({growX: true, y: 'center', growY: true, style: 'width:81px;'}, H({x: 'center'}, face(ctx, c, 62)), T(c.name.split(' ')[0], {size: 12, w: 500, c: p.text, x: 'center', style: 'margin-top:8px;max-width:76px;'}))));
    const row = Math.min(78, Math.floor(312 / s.length)), pic = Math.min(52, row - 11);
    return V({style: 'padding:14px 18px;'}, s.map((c, i) => V({growX: true}, i ? H({style: `height:1px;margin-left:${pic + 12}px;background-color:${p.sep};`}) : null, H({gap: 12, style: `height:${row}px;`}, V({y: 'center'}, face(ctx, c, pic)), T(c.name, {size: 14, w: 500, c: p.text, y: 'center', growX: true}), H({gap: 8, y: 'center'}, acts(ctx, c))))), Spring());
}
const list = () => (people().value?.contacts ?? []).slice(0, 400).map(c => [c.id, c.name]), go = () => open(['org.gnome.Contacts']);
export const app = {
    id: 'contacts', name: () => tr('Contacts', 'Контакты', 'Контакти'), icon: s => AppIcon(['org.gnome.Contacts', 'gnome-contacts'], s, ['#c9b79d', '#9b8768'], 'avatar-default-symbolic'),
    kinds: [
        {id: 'contacts-one', name: () => tr('Contact', 'Контакт', 'Контакт'), desc: () => tr('Keep a person you care about at hand.', 'Близкий человек всегда под рукой.', 'Близька людина завжди під рукою.'), sizes: ['small', 'medium'], options: () => [{key: 'person', label: tr('Person', 'Человек', 'Людина'), type: 'choice', choices: list, def: null}], build: one, open: go},
        {id: 'contacts-many', name: () => tr('People', 'Люди', 'Люди'), desc: () => tr('Reach several people quickly.', 'Быстрая связь с несколькими людьми.', 'Швидкий зв’язок із кількома людьми.'), sizes: ['medium', 'large'], options: () => [{key: 'people', label: tr('People', 'Люди', 'Люди'), type: 'many', choices: list, def: []}], build: many, open: go},
    ],
};
