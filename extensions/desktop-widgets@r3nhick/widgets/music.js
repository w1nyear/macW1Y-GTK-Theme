// SPDX-License-Identifier: GPL-3.0-or-later
import {V, H, Z, T, Pic, Btn, Empty, Spring, AppIcon, open} from '../lib/ui.js';
import {Glyph, drawGlyph} from '../lib/glyphs.js';
import {tr} from '../lib/i18n.js';
import {picture} from '../lib/source.js';
import {music, player, raisePlayer} from '../data/local.js';

const G = [['#ff5f6d', '#ffc371'], ['#4776e6', '#8e54e9'], ['#11998e', '#38ef7d'], ['#fc466b', '#3f5efb'], ['#f7971e', '#ffd200'], ['#355c7d', '#c06c84'], ['#0f2027', '#2c5364'], ['#ee9ca7', '#ffdde1'], ['#136a8a', '#267871']];
const SAMPLE = () => {
    const r = [['Morning Light', 'North Harbour'], ['Paper Boats', 'Ella Rowe'], ['Slow Trains', 'The Lanterns'], ['Blue Hour', 'Mira Sol'], ['Golden Field', 'Oak & Ash'], ['Winter Radio', 'Static Bloom'], ['City Rain', 'Juno Park'], ['Soft Landing', 'Aero'], ['Green Room', 'Vale']].map(([title, artist], i) => ({title, artist, album: title, grad: G[i]}));
    return {now: {...r[0], playing: true}, recent: r};
};
function art(ctx, t, size, r = 8) {
    const g = t.grad, f = g ? null : ctx.use(picture(t.art));
    return f ? ctx.photo(Pic(f, size, size, r)) : ctx.photo(Z({style: `width:${size}px;height:${size}px;border-radius:${r}px;${g ? `background-gradient-direction:vertical;background-gradient-start:${g[0]};background-gradient-end:${g[1]};` : `background-color:${ctx.pal.fill2};`}`}, g ? null : Glyph('note', Math.round(size * 0.42), ctx.pal.sec, {x: 'center', y: 'center', grow: true})));
}
const key = (ctx, name, size, fn) => Btn({style: `width:${size + 14}px;height:${size + 14}px;border-radius:${size / 2 + 7}px;background-color:${ctx.pal.fill};`}, Glyph(name, size, ctx.pal.text, {x: 'center', y: 'center'}), fn);
function build(ctx) {
    const p = ctx.pal, d = ctx.sample ? SAMPLE() : ctx.use(music), red = p.c('pink'), t = d.now ?? d.recent[0];
    if (!t) return V({grow: true, style: 'padding:14px;'}, H({}, Spring(false), Glyph('note', 17, red)), Empty(ctx, tr('Nothing Played Yet', 'Музыка ещё не играла', 'Музика ще не грала'), ctx.size === 'small' ? '' : tr('What you play in any player appears here', 'Здесь появится то, что вы слушаете в любом плеере', 'Тут з’явиться те, що ви слухаєте в будь-якому плеєрі')));
    ctx._t = t;
    const state = T(t.playing ? tr('NOW PLAYING', 'СЕЙЧАС ИГРАЕТ', 'ЗАРАЗ ГРАЄ') : d.now ? tr('PAUSED', 'ПАУЗА', 'ПАУЗА') : tr('RECENTLY PLAYED', 'НЕДАВНО ИГРАЛО', 'НЕЩОДАВНО ГРАЛО'), {size: 9.5, w: 700, c: p.sec});
    const live = !!d.now, toggle = () => player(t.player, 'PlayPause'), keys = H({gap: 8}, key(ctx, t.playing ? 'pause' : 'play', 12, toggle), key(ctx, 'next', 12, () => player(t.player, 'Next')));
    if (ctx.size === 'small') return V({style: 'padding:14px;'}, H({}, art(ctx, t, 70), Spring(false), V({}, Glyph('note', 17, red, {x: 'end'}), Spring(), live ? key(ctx, t.playing ? 'pause' : 'play', 12, toggle) : null)), Spring(), state, T(t.title, {size: 13, w: 600, c: p.text}), T(t.artist, {size: 12, c: p.sec}));
    const old = d.recent.filter(r => r.title !== t.title || r.artist !== t.artist), cell = (r, s) => V({style: `width:${s}px;`}, art(ctx, r, s, 7));
    if (ctx.size === 'medium') return H({style: 'padding:16px;', gap: 14}, art(ctx, t, 132, 10), V({growX: true}, H({}, V({growX: true, y: 'center'}, state), Glyph('note', 17, red)), T(t.title, {size: 15, w: 700, c: p.text, lines: 2, style: 'margin-top:4px;'}), T(t.artist, {size: 13, c: p.sec}), Spring(), live ? keys : H({gap: 7}, old.slice(0, 3).map(r => cell(r, 46)))));
    return V({style: 'padding:16px;'}, H({gap: 14}, art(ctx, t, 110, 10), V({growX: true}, H({}, V({growX: true, y: 'center'}, state), Glyph('note', 17, red)), T(t.title, {size: 15, w: 700, c: p.text, lines: 2, style: 'margin-top:3px;'}), T(t.artist, {size: 13, c: p.sec}), Spring(), live ? keys : null)),
        T(tr('Recently Played', 'Недавно играло', 'Нещодавно грало'), {size: 12, w: 700, c: p.sec, style: 'margin:13px 0 8px;'}), V({gap: 8}, [0, 4].map(i => H({gap: 8}, old.slice(i, i + 4).map(r => cell(r, 72))))));
}
export const app = {
    id: 'music', name: () => tr('Music', 'Музыка', 'Музика'), icon: s => AppIcon(['org.gnome.Music', 'gnome-music'], s, ['#fb5c74', '#fa233b'], cr => drawGlyph(cr, 'note', 20, 20, 60, '#ffffff')),
    kinds: [{id: 'music-playing', name: () => tr('Now Playing', 'Сейчас играет', 'Зараз грає'), desc: () => tr('What is playing and what played before.', 'Что играет сейчас и что играло раньше.', 'Що грає зараз і що грало раніше.'), sizes: ['small', 'medium', 'large'], build, open: ctx => { if (ctx._t?.player) raisePlayer(ctx._t.player); open(['org.gnome.Music', 'sh.cider.Cider', 'cider']); }}],
};
