// SPDX-License-Identifier: GPL-3.0-or-later
import cairo from 'cairo';
import GLib from 'gi://GLib';
import {V, Z, T, Cv, Spring, AppIcon, Empty, open} from '../lib/ui.js';
import {tr, dateFmt} from '../lib/i18n.js';
import {photos, small, picturesDir} from '../data/local.js';
import {points} from '../lib/store.js';

// a landscape of our own for the gallery
const land = (w, h) => Cv(w, h, cr => {
    const fill = (stops, y0, y1) => { const g = new cairo.LinearGradient(0, y0, 0, y1); stops.forEach((c, i) => g.addColorStopRGBA(i / (stops.length - 1), ...c, 1)); cr.setSource(g); cr.fill(); };
    const r = 28; cr.newSubPath(); cr.arc(w - r, r, r, -Math.PI / 2, 0); cr.arc(w - r, h - r, r, 0, Math.PI / 2); cr.arc(r, h - r, r, Math.PI / 2, Math.PI); cr.arc(r, r, r, Math.PI, 1.5 * Math.PI); cr.closePath(); cr.clip();
    cr.rectangle(0, 0, w, h); fill([[0.16, 0.32, 0.6], [0.72, 0.62, 0.74], [0.99, 0.74, 0.5]], 0, h * 0.66);
    cr.setSourceRGBA(1, 0.93, 0.78, 0.95); cr.arc(w * 0.68, h * 0.42, Math.min(w, h) * 0.075, 0, 7); cr.fill();
    for (const [y, a, c] of [[0.52, 0.1, [0.42, 0.4, 0.58]], [0.64, 0.08, [0.27, 0.29, 0.45]], [0.78, 0.06, [0.12, 0.17, 0.27]]]) {
        cr.moveTo(0, h);
        for (let x = 0; x <= w; x += 3) cr.lineTo(x, h * (y + a * Math.sin(x / w * 7 + y * 20) * Math.cos(x / w * 3.1 + y * 9)));
        cr.lineTo(w, h); cr.closePath(); cr.setSourceRGBA(...c, 1); cr.fill();
    }
});
const EVERY = () => ({key: 'every', label: tr('Change Photo', 'Менять фото', 'Змінювати фото'), type: 'choice', def: 3600, choices: () => [[900, tr('Every 15 Minutes', 'Каждые 15 минут', 'Кожні 15 хвилин')], [3600, tr('Every Hour', 'Каждый час', 'Щогодини')], [86400, tr('Every Day', 'Каждый день', 'Щодня')]]});
const TITLE = () => ({key: 'title', label: tr('Show Title', 'Показывать заголовок', 'Показувати заголовок'), type: 'bool', def: true});

function show(ctx, dir, featured) {
    const p = ctx.pal, [w, h] = points(ctx.size);
    let cap, sub, body = null;
    if (ctx.sample) { cap = featured ? tr('Evening in the Hills', 'Вечер в горах', 'Вечір у горах') : tr('Travel', 'Путешествия', 'Мандри'); sub = tr('14 June', '14 июня', '14 червня'); body = ctx.photo(land(w, h)); if (p.mono) body.opacity = 110; } else {
        const all = ctx.use(photos(dir, featured));
        if (!all) return Empty(ctx, tr('Loading…', 'Загрузка…', 'Завантаження…'));
        if (!all.length) return Empty(ctx, tr('No Photos', 'Нет фото', 'Немає фото'), tr('Add pictures to the folder', 'Добавьте снимки в папку', 'Додайте знімки до теки') + ` “${GLib.path_get_basename(dir)}”`);
        const step = ctx.config.every ?? 3600, turn = Math.floor(Date.now() / 1000 / step), salt = [...ctx.view.w.id].reduce((a, c) => a * 31 + c.charCodeAt(0) >>> 0, 7);
        // the same photo for everybody who asks during one turn
        const pic = all[((turn + salt) * 2654435761 >>> 0) % all.length], f = ctx.use(small(pic.path, ctx.size.startsWith('xl') ? 1500 : 800));
        ctx.every(Math.max(5, Math.ceil(step - Date.now() / 1000 % step) + 1), () => ctx.redraw());
        if (f) ctx.picture = f;
        ctx._pic = pic.path;
        cap = featured ? dateFmt(pic.at, {month: 'long', year: 'numeric'}) : GLib.path_get_basename(dir);
        sub = featured ? '' : dateFmt(pic.at, {day: 'numeric', month: 'long', year: 'numeric'});
        cap = cap.charAt(0).toUpperCase() + cap.slice(1);
    }
    const big = ctx.size !== 'small';
    return Z({}, body, ctx.config.title === false ? null : V({grow: true, style: `border-radius:${ctx.view.style.get(ctx.view).radius}px;background-gradient-direction:vertical;background-gradient-start:rgba(0,0,0,0);background-gradient-end:rgba(0,0,0,${p.mono ? 0 : 0.42});`}),
        ctx.config.title === false ? null : V({grow: true, style: 'padding:14px 16px;'}, Spring(), T(cap, {size: big ? 17 : 13, w: 700, c: p.on(), lines: 2}), sub ? T(sub, {size: big ? 12 : 11, w: 500, c: p.on(0.8)}) : null));
}
const go = ctx => ctx._pic ? open([], GLib.filename_to_uri(ctx._pic, null)) : open(['org.macw1y.Photos', 'org.gnome.Photos', 'org.gnome.Loupe']);
const ALL = ['small', 'medium', 'large', 'xlarge', 'xlportrait'];
export const app = {
    id: 'photos', name: () => tr('Photos', 'Фото', 'Фото'), icon: s => AppIcon(['org.gnome.Photos', 'gnome-photos'], s, ['#fff', '#eee'], 'image-x-generic-symbolic', '#555'),
    kinds: [
        {id: 'photos-featured', name: () => tr('Featured', 'Избранное', 'Вибране'), desc: () => tr('Your photos take turns here.', 'Здесь сменяются ваши фото.', 'Тут змінюються ваші фото.'), sizes: ALL, options: () => [EVERY(), TITLE()], build: ctx => show(ctx, picturesDir(), true), open: go},
        {id: 'photos-album', name: () => tr('Album', 'Альбом', 'Альбом'), desc: () => tr('Photos from the folder you choose.', 'Фото из выбранной папки.', 'Фото з вибраної теки.'), sizes: ALL, options: () => [{key: 'folder', label: tr('Folder', 'Папка', 'Тека'), type: 'folder', def: null, empty: GLib.path_get_basename(picturesDir())}, EVERY(), TITLE()], build: ctx => show(ctx, ctx.config.folder ?? picturesDir(), false), open: go},
    ],
};
