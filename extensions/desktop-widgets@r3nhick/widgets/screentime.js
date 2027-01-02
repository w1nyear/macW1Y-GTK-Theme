// SPDX-License-Identifier: GPL-3.0-or-later
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import {V, H, Z, T, Cv, Ic, Spring, AppIcon, rrect, col, open} from '../lib/ui.js';
import {drawGlyph} from '../lib/glyphs.js';
import {tr, dateFmt, firstWeekday} from '../lib/i18n.js';
import {spent, dayKey} from '../data/local.js';

const COL = ['blue', 'cyan', 'orange'];
const SAMPLE = () => { const day = (k, apps = ['org.gnome.Nautilus.desktop', 'org.macw1y.Notes.desktop', 'org.gnome.Calendar.desktop', 'org.gnome.Weather.desktop', 'org.macw1y.Mail.desktop']) => Object.fromEntries(apps.map((a, i) => [a, Array.from({length: 24}, (_x, h) => h < 8 || h > 21 ? 0 : Math.max(0, 1500 * k / (i + 1.4) * (0.6 + 0.6 * Math.sin(h * 1.3 + i * 2))))])); const o = {}; for (let i = 0; i < 7; i++) o[dayKey(new Date(Date.now() - i * 864e5))] = day([1, 0.8, 1.2, 0.6, 0.9, 1.1, 0.7][i]); return o; };
const total = a => a.reduce((x, y) => x + y, 0);
function dur(s) { const m = Math.round(s / 60), h = Math.floor(m / 60), H_ = tr('h', 'ч', 'год'), M = tr('m', 'мин', 'хв'); return h ? !(m % 60) ? `${h} ${H_}` : `${h}${tr('', '\u202f', '\u202f')}${H_} ${m % 60}${tr('', '\u202f', '\u202f')}${M}` : `${m}${tr('', '\u202f', '\u202f')}${M}`; }
function info(id) { const a = Shell.AppSystem.get_default().lookup_app(id); return {name: a?.get_name() ?? id.replace(/\.desktop$/, '').split('.').pop(), icon: a?.get_icon() ?? null}; }

// bars of a day by hours or of a week by days, the three most used apps in colour
function bars(ctx, cols, labels, w, h, top, unit, avg = null) {
    const p = ctx.pal;
    return Cv(w, h, cr => {
        const base = h - 14, max = Math.max(top, ...cols.map(c => total(c))), right = w - 24, k = (base - 4) / max;
        cr.selectFontFace('SF Pro Text', 0, 0); cr.setFontSize(9); cr.setLineWidth(0.7);
        for (const [f, s] of [[1, unit(max)], [0.5, unit(max / 2)], [0, '0']]) { const y = Math.round(base - (base - 4) * f) + 0.5; cr.setSourceRGBA(...col(p.sep)); cr.moveTo(0, y); cr.lineTo(right, y); cr.stroke(); if (f) { cr.setSourceRGBA(...col(p.sec)); cr.moveTo(right + 3, y + 3); cr.showText(s); } }
        const step = right / cols.length, bw = Math.min(step * 0.66, 22);
        cols.forEach((c, i) => {
            const x = i * step + (step - bw) / 2, sum = total(c) * k;
            if (sum < 0.5) return;
            rrect(cr, x, base - sum, bw, sum, Math.min(2.5, bw / 3)); cr.save(); cr.clip();
            let y = base;
            c.forEach((v, j) => { cr.setSourceRGBA(...col(j < 3 ? p.c(COL[j]) : p.mono ? p.ter : '#9a9aa0', p.mono ? [1, 0.7, 0.45, 0.28][j] : 1)); cr.rectangle(x, y - v * k, bw, v * k + 0.3); cr.fill(); y -= v * k; });
            cr.restore();
        });
        if (avg) { const y = Math.round(base - avg * k) + 0.5; cr.setSourceRGBA(...col(p.c('green'))); cr.setLineWidth(1); cr.setDash([3, 2], 0); cr.moveTo(0, y); cr.lineTo(right, y); cr.stroke(); }
        cr.setSourceRGBA(...col(p.sec));
        labels.forEach(([i, s]) => { const e = cr.textExtents(s); cr.moveTo(labels.length === cols.length ? i * step + (step - e.width) / 2 : i * step, h - 2); cr.showText(s); });
    });
}
function build(ctx) {
    const p = ctx.pal, data = ctx.sample ? SAMPLE() : ctx.use(spent) ?? {}, now = new Date(), day = data[dayKey(now)] ?? {}, week = ctx.config.range === 'week';
    const first = new Date(now); first.setHours(12); first.setDate(now.getDate() - (now.getDay() - firstWeekday() + 7) % 7);
    const days = Array.from({length: 7}, (_x, i) => { const d = new Date(first); d.setDate(d.getDate() + i); return data[dayKey(d)] ?? {}; }), sum = {};
    for (const d of week ? days : [day]) for (const [a, h] of Object.entries(d)) sum[a] = (sum[a] ?? 0) + total(h);
    const apps = Object.entries(sum).sort((a, b) => b[1] - a[1]), three = apps.slice(0, 3).map(a => a[0]), all = total(apps.map(a => a[1]));
    const split = (d, f) => { const v = [0, 0, 0, 0]; for (const [a, h] of Object.entries(d)) v[three.includes(a) ? three.indexOf(a) : 3] += f(h); return v; };
    const used = days.filter(d => Object.keys(d).length).length || 1, head = week ? all / used : all;
    const label = T(week ? tr('Daily Average', 'В среднем за день', 'У середньому за день') : tr('Today', 'Сегодня', 'Сьогодні'), {size: 12, w: 600, c: p.sec}), figure = s => T(dur(head), {size: s, w: 500, c: p.text, clip: true});
    const hour = h => dateFmt(new Date(2024, 0, 1, h), {hour: 'numeric'}).replace(/\s(год|ч).*$/, '').replace(/\s(AM|PM)$/, '$1');
    const chart = (w, h) => week ? bars(ctx, days.map(d => split(d, total)), days.map((_d, i) => { const d = new Date(first); d.setDate(d.getDate() + i); return [i, dateFmt(d, {weekday: 'narrow'}).toUpperCase()]; }), w, h, 7200, v => `${Math.round(v / 3600 * 10) / 10}${tr('h', 'ч', 'г')}`, head)
        : bars(ctx, Array.from({length: 24}, (_x, i) => split(day, h => h[i])), [0, 6, 12, 18].map(i => [i, hour(i)]), w, h, 3600, v => `${Math.round(v / 60)}${tr('m', 'м', 'х')}`);
    const legend = n => apps.slice(0, n).map(([a, s], i) => V({growX: true, style: 'width:70px;'}, T(info(a).name, {size: 11, w: 600, c: p.mono ? p.text : p.c(COL[i])}), T(dur(s), {size: 11, c: p.text, clip: true})));
    if (ctx.size === 'small') return V({style: 'padding:13px 12px 11px 14px;'}, label, figure(22), Spring(), chart(138, 84));
    if (ctx.size === 'medium') return V({style: 'padding:13px 16px 11px;'}, H({}, V({style: 'width:142px;'}, label, figure(23)), H({style: 'width:166px;', gap: 6}, legend(2))), Spring(), chart(312, 88));
    const row = ([a, s]) => { const i = info(a); return H({gap: 10, style: 'height:34px;'}, i.icon ? ctx.photo(Ic(i.icon, 24, {y: 'center'})) : Ic('application-x-executable-symbolic', 20, {c: p.sec, y: 'center'}), T(i.name, {size: 13, w: 500, c: p.text, y: 'center', growX: true}), T(dur(s), {size: 13, c: p.sec, y: 'center', clip: true})); };
    return V({style: 'padding:15px 16px 10px;'}, label, figure(28), V({style: 'margin:6px 0 8px;'}, chart(312, 116)), H({gap: 8}, legend(3)), H({style: `height:1px;margin:8px 0 2px;background-color:${p.sep};`}), apps.slice(0, 3).map(row), Spring());
}
export const app = {
    id: 'screentime', name: () => tr('Screen Time', 'Экранное время', 'Екранний час'), icon: s => AppIcon([], s, ['#7d7aff', '#4b46d6'], cr => drawGlyph(cr, 'hourglass', 18, 18, 64, '#ffffff')),
    kinds: [{id: 'screentime-activity', name: () => tr('App & Website Activity', 'Активность в приложениях', 'Активність у програмах'), desc: () => tr('See how long you use your apps.', 'Сколько времени вы проводите в приложениях.', 'Скільки часу ви проводите в програмах.'), sizes: ['small', 'medium', 'large'],
        options: () => [{key: 'range', label: tr('Period', 'Период', 'Період'), type: 'choice', def: 'day', choices: () => [['day', tr('Today', 'Сегодня', 'Сьогодні')], ['week', tr('This Week', 'Эта неделя', 'Цей тиждень')]]}], build, open: () => open(['org.gnome.Settings'])}],
};
