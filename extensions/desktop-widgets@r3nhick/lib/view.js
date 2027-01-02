// SPDX-License-Identifier: GPL-3.0-or-later
// One widget on the screen: its card, its glass and what the kind draws on it.
import cairo from 'cairo';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {palette, css, rgb} from './theme.js';
import {Glass} from './glass.js';
import {points} from './store.js';
import {scale, Cv, rrect} from './ui.js';
import {findKind, defaults} from './registry.js';

const SAMPLES = GLib.getenv('MACW1Y_WIDGET_SAMPLES') === '1'; // for pictures of the widgets
const SIZED = (w, h) => `width:${w}px;height:${h}px;`;

// What a kind's build(ctx) gets.
class Ctx {
    constructor(view) {
        this.view = view;
        [this.w, this.h] = points(view.w.size);
        this.size = view.w.size;
        this.kind = view.kind;
        this.config = {...defaults(view.kind), ...view.w.config};
        this.pal = view.pal;
        this.preview = view.preview;
        this.sample = view.preview || SAMPLES; // show an example, not the user's own things
        this.card = null;    // style of the card in full colour
        this.picture = null; // a picture that covers the card
        this._off = [];
    }

    // The value of a live source; the widget is drawn again when it changes.
    use(source) {
        if (!source) return null;
        this._off.push(source.subscribe(() => this.view.queue()));
        return source.value;
    }
    every(seconds, fn) {
        const id = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT_IDLE, seconds, () => { fn(); return GLib.SOURCE_CONTINUE; });
        this._off.push(() => GLib.source_remove(id));
    }
    onEnd(fn) { this._off.push(fn); }
    redraw() { this.view.queue(); }
    set(key, value) { this.view.configure({[key]: value}); }
    // Photographs lose their colour in the monochrome looks.
    photo(actor) {
        if (this.pal.mono) { actor.add_effect(new Clutter.DesaturateEffect({factor: 1})); actor.opacity = 200; }
        return actor;
    }
    end() { for (const f of this._off.splice(0)) { try { f(); } catch (e) { console.warn(`[widgets] end: ${e}`); } } }
}

// The edge of the glass, measured on macOS 27: light at the top and at the
// bottom, a thin dark line at the sides.
function rim(w, h, r) {
    return Cv(w, h, cr => {
        const line = (inset, width, stops) => {
            const g = new cairo.LinearGradient(0, 0, 0, h);
            for (const [at, c, a] of stops) { g.addColorStopRGBA(at, c, c, c, a); g.addColorStopRGBA(1 - at, c, c, c, a); }
            rrect(cr, inset, inset, w - 2 * inset, h - 2 * inset, r - inset);
            cr.setSource(g); cr.setLineWidth(width); cr.stroke();
        };
        const k = r / h;
        line(0.5, 1, [[0, 1, 0.34], [k * 0.3, 1, 0.16], [k * 0.55, 0, 0.06], [k, 0, 0.24]]);
        line(1.5, 1, [[0, 1, 0.07], [k * 0.3, 1, 0]]);
    });
}

export class View {
    constructor(w, style, {preview = false, onConfig = null} = {}) {
        this.w = w; this.style = style; this.preview = preview; this.onConfig = onConfig;
        this.kind = findKind(w.kind);
        this.actor = new St.Widget({layout_manager: new Clutter.FixedLayout(), reactive: !preview, track_hover: !preview});
        this.actor._macWidget = this;
        this._idle = 0;
        this.actor.connect('destroy', () => this._ended());
        this.render();
    }

    get size() { const k = scale(); return points(this.w.size).map(n => n * k); }

    queue() {
        if (this._idle || this._gone) return;
        this._idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => { this._idle = 0; this.render(); return GLib.SOURCE_REMOVE; });
    }
    configure(change) {
        this.w.config = {...this.w.config, ...change};
        this.onConfig?.(this.w);
        this.queue();
    }

    render(fade = false) {
        if (this._gone) return;
        const s = this.style.get(this), [w, h] = points(this.w.size), r = s.radius;
        const clearCard = this.kind.glass && s.look === 'full'; // colours on clear glass: clock, batteries
        this.pal = palette(clearCard || this.kind.dark ? {...s, dark: true} : s);
        const old = this._body, ctx = new Ctx(this);
        this.ctx?.end();
        this.ctx = ctx;
        let inner;
        try { inner = this.kind.build(ctx); } catch (e) {
            console.warn(`[widgets] ${this.w.kind}: ${e}\n${e.stack}`);
            inner = new St.Widget();
        }
        const mono = this.pal.mono, body = new St.Widget({layout_manager: new Clutter.FixedLayout(), style: SIZED(w, h)});
        if (clearCard) {
            if (this.preview) body.add_child(new St.Widget({style: `${SIZED(w, h)}border-radius:${r}px;background-color:rgba(0,0,0,${s.dark ? 0.45 : 0.22});`}));
        } else if (!mono) {
            const sh = s.shadow && !this.preview ? `box-shadow:0 ${Math.round(s.shadow / 4)}px ${s.shadow}px rgba(0,0,0,.2);` : '';
            // the shadow has a card of its own: under a gradient it would be a rectangle
            if (sh) body.add_child(new St.Widget({style: `${SIZED(w, h)}border-radius:${r}px;background-color:${this.pal.bg};${sh}`}));
            if (!sh || ctx.card) body.add_child(new St.Widget({style: `${SIZED(w, h)}border-radius:${r}px;background-color:${this.pal.bg};${ctx.card ?? ''}`}));
        } else if (this.preview) {
            body.add_child(new St.Widget({style: `${SIZED(w, h)}border-radius:${r}px;background-color:${css(rgb(s.glass.tint), Math.max(0.3, s.glass.strength))};`}));
        }
        if (ctx.picture) {
            const uri = ctx.picture.replace(/["\\]/g, '\\$&');
            const p = new St.Widget({style: `${SIZED(w, h)}border-radius:${r}px;background-image:url("${uri}");background-size:cover;background-position:center;`});
            if (mono) { p.add_effect(new Clutter.DesaturateEffect({factor: 1})); p.opacity = 110; }
            body.add_child(p);
        }
        const room = new St.Widget({layout_manager: new Clutter.BinLayout(), width: Math.round(w * scale()), height: Math.round(h * scale())});
        inner ??= new St.Widget();
        inner.x_expand = inner.y_expand = true;
        room.add_child(inner);
        body.add_child(room);
        if (mono || clearCard) body.add_child(rim(w, h, r));
        else if (ctx.card || ctx.picture) // the light edge of the card
            body.add_child(new St.Widget({style: `${SIZED(w - 2, h - 2)}border-radius:${r}px;border:1px solid rgba(255,255,255,.2);`}));
        this._body = body;
        this._glassFor(this.preview ? null : clearCard ? {...s, glass: {blur: 4, contrast: 1, tint: '#000000', strength: s.dark ? 0.5 : 0.1}} : mono ? s : null);
        this.actor.add_child(body);
        this.actor.set_size(...this.size.map(Math.round));
        if (this._remove) this.actor.set_child_above_sibling(this._remove, null);
        if (old && fade) {
            body.opacity = 0;
            body.ease({opacity: 255, duration: 260, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            old.ease({opacity: 0, duration: 260, mode: Clutter.AnimationMode.EASE_OUT_QUAD, onStopped: () => old.destroy()});
        } else old?.destroy();
    }

    _glassFor(s) {
        if (!s) { this.glass?.destroy(); this.glass = null; return; }
        if (this.glass) this.glass.setLook({...s.glass, radius: s.radius});
        else {
            this.glass = new Glass({...s.glass, radius: s.radius});
            this.actor.insert_child_at_index(this.glass, 0);
        }
        this.placeGlass();
    }
    placeGlass(x = null, y = null) {
        if (!this.glass) return;
        if (x === null) [x, y] = this.actor.get_transformed_position();
        if (Number.isFinite(x) && Number.isFinite(y)) this.glass.place(Math.round(x), Math.round(y), ...this.size.map(Math.round));
    }

    // the round minus of the gallery
    showRemove(on) {
        if (!on) { this._remove?.destroy(); this._remove = null; return; }
        if (this._remove) return;
        const k = scale();
        this._remove = new St.Widget({
            style: 'width:22px;height:22px;border-radius:11px;background-color:rgba(226,221,214,.96);box-shadow:0 1px 3px rgba(0,0,0,.3);',
            layout_manager: new Clutter.BinLayout(),
        });
        this._remove.add_child(new St.Widget({style: 'width:10px;height:2px;border-radius:1px;background-color:rgba(60,55,50,.85);', x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER, x_expand: true, y_expand: true}));
        this._remove.set_position(-5 * k, -5 * k);
        this.actor.add_child(this._remove);
    }

    destroy() { this.actor.destroy(); }
    _ended() {
        this._gone = true;
        if (this._idle) GLib.source_remove(this._idle);
        this._idle = 0;
        this.ctx?.end();
        this._body = this.glass = this._remove = null;
    }
}
