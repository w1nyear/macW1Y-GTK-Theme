// SPDX-License-Identifier: GPL-3.0-or-later
import {V, H, Z, T, Btn, Ic, Empty, Spring, AppIcon, open} from '../lib/ui.js';
import {tr, dateFmt} from '../lib/i18n.js';
import {notes} from '../data/local.js';

const SAMPLE = () => ({folders: [], notes: [[tr('Weekend plans', 'Планы на выходные', 'Плани на вихідні'), tr('Farmers market at ten, then the lake. Bring the blue blanket.', 'В десять рынок, потом озеро. Взять синий плед.', 'О десятій ринок, потім озеро. Взяти синій плед.')], [tr('Tomato soup', 'Томатный суп', 'Томатний суп'), tr('Tomatoes, garlic, basil, a little cream', 'Помидоры, чеснок, базилик, немного сливок', 'Помідори, часник, базилік, трохи вершків')],
    [tr('Books to read', 'Что почитать', 'Що почитати'), tr('The one about lighthouses', 'Та, что о маяках', 'Та, що про маяки')], [tr('Ideas', 'Идеи', 'Ідеї'), tr('A map of every bench in the park', 'Карта всех скамеек парка', 'Мапа всіх лавок парку')], [tr('Measurements', 'Размеры', 'Розміри'), tr('Shelf 84 × 30 cm', 'Полка 84 × 30 см', 'Полиця 84 × 30 см')], [tr('Gifts', 'Подарки', 'Подарунки'), tr('Tea, a scarf, seeds', 'Чай, шарф, семена', 'Чай, шарф, насіння')]].map(([title, text], i) => ({title, text, at: Date.now() - i * 5e7}))});
const when = ms => { const n = new Date().setHours(0, 0, 0, 0); return ms >= n ? dateFmt(ms, {hour: 'numeric', minute: '2-digit'}) : ms >= n - 864e5 ? tr('Yesterday', 'Вчера', 'Учора') : dateFmt(ms, {day: 'numeric', month: 'numeric', year: '2-digit'}); };
// the yellow strip on top of a note
const strip = (ctx, icon, text, h = 34) => H({growX: true, style: `height:${h}px;padding:0 16px;border-radius:${ctx.view.style.get(ctx.view).radius}px ${ctx.view.style.get(ctx.view).radius}px 0 0;${ctx.pal.mono ? `background-color:${ctx.pal.fill};` : 'background-gradient-direction:vertical;background-gradient-start:#ffd54a;background-gradient-end:#fdc10f;'}`, gap: 6},
    Ic(icon, 15, {c: '#fff', y: 'center'}), T(text, {size: 13, w: 700, c: '#fff', y: 'center', growX: true}));
const go = () => open(['org.macw1y.Notes', 'org.gnome.Notes']), get = ctx => ctx.sample ? SAMPLE() : ctx.use(notes) ?? {notes: [], folders: []};
function folder(ctx) {
    const p = ctx.pal, d = get(ctx), f = ctx.config.folder, list = f ? d.notes.filter(n => n.folder === f) : d.notes, name = f ?? tr('Notes', 'Заметки', 'Нотатки');
    if (ctx.size === 'small') return V({}, strip(ctx, 'folder-symbolic', name), V({grow: true, style: 'padding:9px 16px 12px;'}, list.length ? list.slice(0, 2).map((n, i) => V({growX: true, growY: true, y: 'center'}, i ? H({style: `height:1px;margin-bottom:8px;background-color:${p.sep};`}) : null, T(n.title, {size: 13, w: 600, c: p.text}), T(`${when(n.at)}  ${n.text.replace(/\n/g, ' ')}`, {size: 11, c: p.sec}))) : Empty(ctx, tr('No Notes', 'Нет заметок', 'Немає нотаток'))));
    const n = ctx.size === 'medium' ? 3 : 7;
    return V({}, strip(ctx, 'folder-symbolic', name), V({grow: true, style: 'padding:4px 16px 8px;'}, list.length ? [...list.slice(0, n).map((x, i) => V({growX: true}, i ? H({style: `height:1px;background-color:${p.sep};`}) : null, V({style: `height:${n === 3 ? 39 : 41}px;`}, V({grow: true, y: 'center'}, T(x.title, {size: 13, w: 600, c: p.text}), T(`${when(x.at)}  ${x.text.replace(/\n/g, ' ')}`, {size: 11, c: p.sec}))))), Spring()] : Empty(ctx, tr('No Notes', 'Нет заметок', 'Немає нотаток'))));
}
function note(ctx) {
    const p = ctx.pal, d = get(ctx), n = d.notes.find(x => `${x.made}` === ctx.config.note) ?? d.notes[0];
    if (!n) return V({}, strip(ctx, 'text-x-generic-symbolic', tr('Notes', 'Заметки', 'Нотатки')), Empty(ctx, tr('No Notes', 'Нет заметок', 'Немає нотаток')));
    return V({}, strip(ctx, 'text-x-generic-symbolic', n.folder ?? tr('Notes', 'Заметки', 'Нотатки')), V({grow: true, style: 'padding:10px 16px 12px;'}, T(n.title, {size: 15, w: 700, c: p.text, lines: 2}), T(n.text, {size: 13, c: p.text, lines: {small: 3, medium: 4, large: 14}[ctx.size], style: 'margin-top:2px;'}), Spring(), T(when(n.at), {size: 11, c: p.sec})));
}
function quick(ctx) {
    const p = ctx.pal;
    return V({style: 'padding:16px;'}, Z({style: `width:44px;height:44px;border-radius:22px;background-color:${p.mono ? p.fill2 : '#fdc10f'};`, x: 'start'}, Ic('document-edit-symbolic', 21, {c: '#fff', x: 'center', y: 'center', grow: true})), Spring(), T(tr('Quick Note', 'Быстрая заметка', 'Швидка нотатка'), {size: 15, w: 700, c: p.text, lines: 2}), T(tr('Write it down', 'Записать мысль', 'Записати думку'), {size: 12, c: p.sec}));
}
export const app = {
    id: 'notes', name: () => tr('Notes', 'Заметки', 'Нотатки'), icon: s => AppIcon(['org.macw1y.Notes', 'org.gnome.Notes'], s, ['#ffd54a', '#fdc10f'], 'text-x-generic-symbolic'),
    kinds: [
        {id: 'notes-folder', name: () => tr('Folder', 'Папка', 'Тека'), desc: () => tr('The latest notes of a folder.', 'Последние заметки из папки.', 'Останні нотатки з теки.'), sizes: ['small', 'medium', 'large'], options: () => [{key: 'folder', label: tr('Folder', 'Папка', 'Тека'), type: 'choice', def: null, choices: () => [[null, tr('All Notes', 'Все заметки', 'Усі нотатки')], ...[...new Set([...(notes.value?.folders ?? []), ...(notes.value?.notes ?? []).map(n => n.folder).filter(Boolean)])].map(f => [f, f])]}], build: folder, open: go},
        {id: 'notes-note', name: () => tr('Note', 'Заметка', 'Нотатка'), desc: () => tr('Keep one note in sight.', 'Одна заметка всегда на виду.', 'Одна нотатка завжди на видноті.'), sizes: ['small', 'medium', 'large'], options: () => [{key: 'note', label: tr('Note', 'Заметка', 'Нотатка'), type: 'choice', def: null, choices: () => [[null, tr('Latest', 'Последняя', 'Остання')], ...(notes.value?.notes ?? []).slice(0, 60).map(n => [`${n.made}`, n.title])]}], build: note, open: go},
        {id: 'notes-quick', name: () => tr('Quick Note', 'Быстрая заметка', 'Швидка нотатка'), desc: () => tr('Open Notes to write something down.', 'Откройте «Заметки» и запишите мысль.', 'Відкрийте «Нотатки» й запишіть думку.'), sizes: ['small'], build: quick, open: go},
    ],
};
