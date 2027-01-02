// SPDX-License-Identifier: GPL-3.0-or-later
import {V, H, Z, T, Btn, Ic, Empty, AppIcon, Spring} from '../lib/ui.js';
import {drawGlyph} from '../lib/glyphs.js';
import {tr} from '../lib/i18n.js';
import {choices, find, states} from '../data/actions.js';

const FIRST = ['dark', 'focus', 'night', 'shot', 'lock', 'mute', 'search', 'trash'];
function tile(ctx, a, r, big = false) {
    const p = ctx.pal, on = !!a.on?.(), g = a.color;
    const back = p.mono ? `background-color:${on ? p.fill2 : p.fill};` : `background-gradient-direction:vertical;background-gradient-start:${g[0]};background-gradient-end:${g[1]};`;
    const face = a.gicon ? ctx.photo(Ic(a.gicon, big ? 44 : 30, {x: 'start'})) : Ic(a.icon, big ? 30 : 20, {c: '#fff', x: 'start'});
    return Btn({grow: true, x: 'fill', y: 'fill', style: `border-radius:${r}px;${back}padding:0;`}, V({grow: true, style: `padding:${big ? 16 : 10}px ${big ? 16 : 11}px;`},
        H({}, face, Spring(false), on ? Ic('object-select-symbolic', big ? 16 : 13, {c: '#fff', y: 'start'}) : null), Spring(), T(a.name, {size: big ? 15 : 12, w: 600, c: '#fff', lines: 2})), () => { if (!ctx.preview) a.run(); });
}
function one(ctx) {
    ctx.use(states);
    const a = find(ctx.config.action) ?? find('dark');
    return tile(ctx, a, ctx.view.style.get(ctx.view).radius, true);
}
function many(ctx) {
    ctx.use(states);
    const ids = ctx.config.actions?.length ? ctx.config.actions : FIRST, all = ids.map(find).filter(Boolean), [cols, most] = {small: [1, 2], medium: [2, 2], large: [2, 4], xlarge: [4, 4]}[ctx.size], rows = most < 4 ? most : Math.max(2, Math.min(most, Math.ceil(all.length / cols)));
    if (!all.length) return Empty(ctx, tr('No Shortcuts', 'Нет команд', 'Немає команд'));
    return V({style: 'padding:12px;', gap: 9}, Array.from({length: rows}, (_x, r) => H({grow: true, gap: 9}, Array.from({length: cols}, (_y, c) => { const a = all[r * cols + c]; return a ? V({grow: true, style: 'width:50px;'}, tile(ctx, a, 17)) : V({grow: true, style: 'width:50px;'}); }))));
}
export const app = {
    id: 'shortcuts', name: () => tr('Shortcuts', 'Команды', 'Команди'), icon: s => AppIcon([], s, ['#3b3f8f', '#171a45'], cr => drawGlyph(cr, 'layers', 14, 14, 72, '#ff7ab8')),
    kinds: [
        {id: 'shortcuts-one', name: () => tr('Shortcut', 'Команда', 'Команда'), desc: () => tr('Run one shortcut or app.', 'Запуск одной команды или приложения.', 'Запуск однієї команди або програми.'), sizes: ['small'], options: () => [{key: 'action', label: tr('Shortcut', 'Команда', 'Команда'), type: 'choice', def: 'dark', choices}], build: one},
        {id: 'shortcuts-folder', name: () => tr('Shortcuts Folder', 'Папка команд', 'Тека команд'), desc: () => tr('Run your shortcuts and apps in one click.', 'Команды и приложения в одно нажатие.', 'Команди й програми одним натисканням.'), sizes: ['small', 'medium', 'large', 'xlarge'], options: () => [{key: 'actions', label: tr('Shortcuts', 'Команды', 'Команди'), type: 'many', none: tr('Standard', 'Стандартные', 'Стандартні'), def: [], choices}], build: many},
    ],
};
