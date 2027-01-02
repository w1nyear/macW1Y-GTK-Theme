// SPDX-License-Identifier: GPL-3.0-or-later
import {V, H, Z, T, Btn, Ic, Spring, AppIcon, open} from '../lib/ui.js';
import {drawGlyph} from '../lib/glyphs.js';
import {tr} from '../lib/i18n.js';
import {today} from '../data/eds.js';

const TIPS = () => [
    [tr('Right-click a widget', 'Нажмите виджет правой кнопкой', 'Клацніть віджет правою кнопкою'), tr('Choose another size or open its settings. Every widget has its own.', 'Выберите другой размер или откройте настройки: у каждого виджета они свои.', 'Виберіть інший розмір або відкрийте параметри: у кожного віджета вони свої.'), 'view-grid-symbolic'],
    [tr('Throw a screenshot away', 'Смахните снимок экрана', 'Змахніть знімок екрана'), tr('Swipe the preview in the corner to the right with two fingers. The picture stays in its folder.', 'Проведите по миниатюре в углу двумя пальцами вправо. Снимок останется в папке.', 'Проведіть по мініатюрі в кутку двома пальцями праворуч. Знімок лишиться в теці.'), 'camera-photo-symbolic'],
    [tr('Your clipboard remembers', 'Буфер обмена помнит', 'Буфер обміну пам’ятає'), tr('Press Super+V to see what you copied before.', 'Нажмите Super+V, чтобы увидеть скопированное раньше.', 'Натисніть Super+V, щоб побачити скопійоване раніше.'), 'edit-paste-symbolic'],
    [tr('Switch apps quickly', 'Быстрое переключение приложений', 'Швидке перемикання програм'), tr('Hold Super and press Tab to go through the open apps.', 'Удерживайте Super и нажимайте Tab, чтобы выбрать приложение.', 'Утримуйте Super і натискайте Tab, щоб вибрати програму.'), 'view-app-grid-symbolic'],
    [tr('Force an app to quit', 'Завершить зависшее приложение', 'Завершити завислу програму'), tr('Press Super+Alt+Esc when an app does not answer.', 'Нажмите Super+Alt+Esc, если приложение не отвечает.', 'Натисніть Super+Alt+Esc, якщо програма не відповідає.'), 'process-stop-symbolic'],
    [tr('Notes can do sums', 'Заметки умеют считать', 'Нотатки вміють рахувати'), tr('Type 12 × 8 = in a note and the answer appears.', 'Напишите в заметке 12 × 8 = и увидите ответ.', 'Напишіть у нотатці 12 × 8 = і побачите відповідь.'), 'accessories-calculator-symbolic'],
    [tr('Notifications at hand', 'Уведомления под рукой', 'Сповіщення під рукою'), tr('Press Super+M to open Notification Center.', 'Нажмите Super+M, чтобы открыть Центр уведомлений.', 'Натисніть Super+M, щоб відкрити Центр сповіщень.'), 'preferences-system-notifications-symbolic'],
];
function build(ctx) {
    const p = ctx.pal, all = TIPS(), day = Math.floor((ctx.use(today) ?? Date.now()) / 864e5), at = (ctx.sample ? 0 : day + (ctx.config.skip ?? 0)) % all.length, [title, text, icon] = all[at];
    const badge = s => Z({style: `width:${s}px;height:${s}px;border-radius:${Math.round(s * 0.28)}px;${p.mono ? `background-color:${p.fill2};` : 'background-gradient-direction:vertical;background-gradient-start:#ffd84d;background-gradient-end:#ffb800;'}`}, Ic(icon, Math.round(s * 0.52), {c: '#fff', x: 'center', y: 'center', grow: true}));
    const next = Btn({style: `width:24px;height:24px;border-radius:12px;background-color:${p.fill};`, y: 'center'}, Ic('go-next-symbolic', 12, {c: p.sec, x: 'center', y: 'center'}), () => ctx.set('skip', (ctx.config.skip ?? 0) + 1));
    if (ctx.size === 'small') return V({style: 'padding:14px;'}, H({}, badge(38), Spring(false), next), Spring(), T(title, {size: 15, w: 700, c: p.text, lines: 3}), T(tr('Tip', 'Совет', 'Порада'), {size: 11, c: p.sec}));
    return H({style: 'padding:16px;', gap: 14}, V({y: 'center', growY: true}, badge(76)), V({growX: true}, H({}, T(tr('TIP OF THE DAY', 'СОВЕТ ДНЯ', 'ПОРАДА ДНЯ'), {size: 10, w: 700, c: p.c('orange'), growX: true, y: 'center'}), next), T(title, {size: 15, w: 700, c: p.text, lines: 2}), T(text, {size: 12, c: p.sec, lines: 4, style: 'margin-top:3px;'})));
}
export const app = {
    id: 'tips', name: () => tr('Tips', 'Советы', 'Поради'), icon: s => AppIcon([], s, ['#ffe052', '#ffc400'], cr => drawGlyph(cr, 'bulb', 18, 16, 66, '#ffffff')),
    kinds: [{id: 'tips-day', name: () => tr('Tips', 'Советы', 'Поради'), desc: () => tr('A small trick for every day.', 'Маленькая хитрость на каждый день.', 'Маленька хитрість на кожен день.'), sizes: ['small', 'medium'], build, open: () => open(['org.macw1y.About'])}],
};
