// SPDX-License-Identifier: GPL-3.0-or-later
import Gio from 'gi://Gio';
import {V, H, Z, T, Pic, Btn, Ic, Empty, Spring, AppIcon, open} from '../lib/ui.js';
import {tr, dateFmt} from '../lib/i18n.js';
import {recents, thumbnail} from '../data/local.js';

const SAMPLE = () => [['Report.pdf', 'application/pdf'], ['Budget.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'], ['Sunset.jpg', 'image/jpeg'], ['Ideas.txt', 'text/plain'], ['Trip.mov', 'video/quicktime'], ['Archive.zip', 'application/zip'], ['Song.flac', 'audio/flac'], ['Talk.pptx', 'application/vnd.ms-powerpoint']].map(([name, type], i) => ({name, type, at: Date.now() - (i * 7 + 1) * 36e5, uri: null}));
const when = ms => { const n = new Date().setHours(0, 0, 0, 0); return ms >= n ? dateFmt(ms, {hour: 'numeric', minute: '2-digit'}) : ms >= n - 864e5 ? tr('Yesterday', 'Вчера', 'Учора') : dateFmt(ms, {day: 'numeric', month: 'short'}); };
function pic(ctx, f, s) {
    const t = f.uri ? thumbnail(f.uri) : null;
    return Z({style: `width:${s}px;height:${s}px;`}, t ? V({grow: true, x: 'center', y: 'center'}, ctx.photo(Pic(t, s, s, Math.round(s * 0.12)))) : ctx.photo(Ic(Gio.content_type_get_icon(f.type || 'application/octet-stream'), s, {x: 'center', y: 'center', grow: true})));
}
function build(ctx) {
    const p = ctx.pal, kind = ctx.config.kind;
    const all = (ctx.sample ? SAMPLE() : ctx.use(recents) ?? []).filter(f => kind === 'all' || (kind === 'pictures' ? /^image|^video/.test(f.type) : !/^image|^video|^audio/.test(f.type)));
    const press = (f, child, o = {}) => Btn(o, child, () => { if (f.uri) open([], f.uri); });
    const title = T(tr('Recents', 'Недавние', 'Недавні'), {size: 13, w: 700, c: p.mono ? p.text : p.c('blue')});
    if (!all.length) return Empty(ctx, tr('No Recent Files', 'Нет недавних файлов', 'Немає недавніх файлів'));
    if (ctx.size === 'small') {
        const f = all[0];
        return V({style: 'padding:14px 14px 13px;'}, title, press(f, V({}, H({x: 'center'}, pic(ctx, f, 68))), {growX: true, style: 'margin-top:8px;'}), Spring(), T(f.name, {size: 12, w: 600, c: p.text}), T(when(f.at), {size: 11, c: p.sec}));
    }
    const cols = ctx.size === 'xlarge' ? 8 : 4, rows = { medium: 1, large: 2, xlarge: 2 }[ctx.size], cell = f => press(f, V({}, H({x: 'center'}, pic(ctx, f, rows > 1 ? 72 : 52)), T(f.name, {size: 11, w: 500, c: p.text, x: 'center', align: 'center', style: 'margin-top:6px;max-width:74px;'}), T(when(f.at), {size: 10, c: p.sec, x: 'center'})), {style: 'width:78px;', y: 'start'});
    return V({style: 'padding:14px 14px 10px 16px;'}, title, Array.from({length: rows}, (_x, r) => H({growY: true, style: 'margin-top:12px;'}, all.slice(r * cols, (r + 1) * cols).map(cell))));
}
export const app = {
    id: 'files', name: () => tr('Files', 'Файлы', 'Файли'), icon: s => AppIcon(['org.gnome.Nautilus', 'nautilus'], s, ['#3fa9f5', '#1b6fe0'], 'folder-symbolic'),
    kinds: [{id: 'files-recents', name: () => tr('Recents', 'Недавние', 'Недавні'), desc: () => tr('Open files you used recently.', 'Файлы, с которыми вы недавно работали.', 'Файли, з якими ви нещодавно працювали.'), sizes: ['small', 'medium', 'large'],
        options: () => [{key: 'kind', label: tr('Show', 'Показывать', 'Показувати'), type: 'choice', def: 'all', choices: () => [['all', tr('All Files', 'Все файлы', 'Усі файли')], ['documents', tr('Documents', 'Документы', 'Документи')], ['pictures', tr('Pictures and Videos', 'Фото и видео', 'Фото й відео')]]}], build, open: () => open(['org.gnome.Nautilus'])}],
};
