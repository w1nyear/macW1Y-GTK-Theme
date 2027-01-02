// SPDX-License-Identifier: GPL-3.0-or-later
// "Edit Widgets": the gallery at the foot of the screen.
import Clutter from 'gi://Clutter';
import cairo from 'cairo';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {V, H, Z, T, Cv, Btn, Ic, Spring, Line, rrect, scale} from './lib/ui.js';
import {palette, rgb} from './lib/theme.js';
import {tr} from './lib/i18n.js';
import {apps} from './lib/registry.js';
import {View} from './lib/view.js';
import {Glass} from './lib/glass.js';
import {points, monitorAt} from './lib/store.js';

const W = 1026, H_ = 551, SIDE = 240, FOOT = 62;
const SHOWN = () => tr('Drag a widget to place it on the desktop…', 'Перетяните виджет на рабочий стол…', 'Перетягніть віджет на робочий стіл…');

// the picture of a widget that is not on the desktop yet
function preview(ctrl, kind, size, k) {
    const [w, h] = points(size), s = scale();
    const v = new View({id: 'preview', kind: kind.id, size, config: {}}, ctrl, {preview: true});
    v.actor.set_scale(k, k);
    const b = new St.Button({can_focus: false, track_hover: true, style: `width:${Math.round(w * k)}px;height:${Math.round(h * k)}px;padding:0;`, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
    const inner = new St.Widget({layout_manager: new Clutter.FixedLayout()});
    b.set_child(inner);
    b.x_expand = false;
    inner.add_child(new St.Widget({style: `width:${Math.round(w * k)}px;height:${Math.round(h * k)}px;border-radius:${Math.round(28 * k)}px;box-shadow:0 1px 5px rgba(0,0,0,.28);background-color:rgba(0,0,0,.05);`}));
    inner.add_child(v.actor);
    const plus = Z({style: 'width:24px;height:24px;border-radius:12px;background-color:#34c759;box-shadow:0 1px 4px rgba(0,0,0,.35);'},
        Cv(24, 24, cr => { cr.setSourceRGB(1, 1, 1); rrect(cr, 6, 11, 12, 2, 1); cr.fill(); rrect(cr, 11, 6, 2, 12, 1); cr.fill(); }));
    plus.set_position(-7 * s, -7 * s);
    plus.opacity = 0;
    inner.add_child(plus);
    b.connect('notify::hover', () => plus.ease({opacity: b.hover ? 255 : 0, duration: 120}));
    b._k = k; b._kind = kind; b._size = size;
    return b;
}

export class WidgetGallery {
    constructor(ctrl) { this.ctrl = ctrl; this.isOpen = false; }

    open(target = 'desktop') {
        if (this.isOpen || !this.ctrl) return;
        this.isOpen = true; this.target = target;
        this._searchTimer = 0;
        this._renderTimer = 0;
        this._renderToken = 0;
        this._lastSideKey = '';
        this._iconCache = new Map();
        const c = this.ctrl, k = scale(), st = c.get({preview: true});
        const dark = c._iface.get_string('color-scheme') === 'prefer-dark', p = this.pal = palette({look: 'full', dark, accent: st.accent});
        const m = this.monitor = monitorAt(...global.get_pointer());
        const w = Math.min(W, Math.floor(m.width / k) - 32), h = Math.min(H_, Math.floor(m.height / k) - 200);
        this.main = w - SIDE;
        this.root = new St.Widget({reactive: true, x: 0, y: 0, width: global.stage.width, height: global.stage.height, layout_manager: new Clutter.FixedLayout()});
        Main.layoutManager.uiGroup.add_child(this.root);
        this.modal = Main.pushModal(this.root);
        this.root.connect('button-press-event', (_a, ev) => this._outside(ev));
        this.root.connect('captured-event', (_a, ev) => {
            if (ev.type() === Clutter.EventType.KEY_PRESS && ev.get_key_symbol() === Clutter.KEY_Escape) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        // Smoothly fade desktop windows out without blocking frame 1 with heavy preview creation.
        this.hidden = global.get_window_actors().filter(a => a.visible && !a.is_finalized?.() && a.meta_window && !a.meta_window.minimized && a.meta_window.showing_on_its_workspace() && !a.meta_window.is_override_redirect() && a.meta_window.get_window_type() !== 1 && !(a.meta_window.get_title() ?? '').startsWith('@!'));
        for (const a of this.hidden) {
            try {
                a.remove_transition('opacity');
                a.ease({opacity: 0, duration: 280, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
            } catch (_) {}
        }

        const box = this.panel = new St.Widget({reactive: true, clip_to_allocation: false, layout_manager: new Clutter.FixedLayout(), width: w * k, height: h * k});
        this._panelW = w * k; this._panelH = h * k;
        this._drag = null;
        box.connect('captured-event', (_a, ev) => {
            if (ev.type() === Clutter.EventType.BUTTON_PRESS && ev.get_button() === 1) {
                if (!this._isInteractive(ev.get_source(), box)) {
                    this._startMove(ev);
                    return Clutter.EVENT_STOP;
                }
            }
            return Clutter.EVENT_PROPAGATE;
        });
        const dockClear = 96 * k;
        const x = m.x + Math.round((m.width - w * k) / 2);
        const y = Math.max(m.y + 40 * k, Math.round(m.y + m.height - h * k - dockClear));
        this.glass = new Glass({radius: 16, blur: 42, tint: dark ? '#1c1c1f' : '#f4f2f5', strength: dark ? 0.62 : 0.5, behind: true});
        box.add_child(this.glass);
        this.glass.place(x, y, w * k, h * k);

        this.search = new St.Entry({hint_text: tr('Search Widgets', 'Поиск виджетов', 'Пошук віджетів'), can_focus: true, primary_icon: Ic('edit-find-symbolic', 14, {c: p.sec}),
            style: `width:${SIDE - 52}px;height:20px;padding:4px 8px;border-radius:15px;font-size:13px;color:${p.text};caret-color:${p.accent};background-color:${p.fill};border:1px solid ${p.sep};`});
        this.search.hint_actor?.set_style(`color:${p.sec};`);
        this.search.clutter_text.connect('text-changed', () => {
            if (this._searchTimer) {
                GLib.source_remove(this._searchTimer);
                this._searchTimer = 0;
            }
            this._searchTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 160, () => {
                this._searchTimer = 0;
                if (this.isOpen) this._show(this.search.get_text().trim() ? 'search' : 'all');
                return GLib.SOURCE_REMOVE;
            });
        });
        this.side = V({style: 'padding:0 14px 10px;', gap: 0});
        const sideScroll = this._scroll(this.side, SIDE, h - FOOT - 58);
        this.body = V({style: 'padding:20px 20px 20px;', gap: 0});
        this.bodyScroll = this._scroll(this.body, this.main, h - FOOT);
        const put = (a, px, py) => { a.set_position(px * k, py * k); box.add_child(a); };
        put(this.search, 17, 18);
        put(sideScroll, 0, 58);
        put(new St.Widget({style: `width:1px;height:${h - FOOT}px;background-color:${p.sep};`}), SIDE - 1, 0);
        put(this.bodyScroll, SIDE, 0);
        put(new St.Widget({style: `width:${w}px;height:1px;background-color:${p.sep};`}), 0, h - FOOT);
        const closeBtn = Btn({
            style: `width:26px;height:26px;border-radius:13px;background-color:${p.fill2};border:1px solid ${p.sep};padding:0;`,
            x: 'center', y: 'center',
        }, Ic('window-close-symbolic', 14, {c: p.text}), () => this.close());
        put(closeBtn, w - 38, 12);
        const done = Btn({style: `padding:6px 26px;border-radius:15px;background-color:${p.accent};`}, T(tr('Done', 'Готово', 'Готово'), {size: 13, w: 600, c: '#fff'}), () => this.close());
        put(H({style: `width:${w - 40}px;height:${FOOT}px;padding:0 20px;`}, T(target === 'nc' ? tr('Click a widget to add it to Notification Center…', 'Нажмите виджет, чтобы добавить его в Центр уведомлений…', 'Клацніть віджет, щоб додати його до Центру сповіщень…') : SHOWN(), {size: 13, w: 600, c: p.text, y: 'center'}), Spring(false), V({y: 'center'}, done)), 0, h - FOOT);
        box.set_position(x, m.y + m.height);
        box.opacity = 0;
        this.home = y;
        this.root.add_child(box);
        box.ease({y, opacity: 255, duration: 360, mode: Clutter.AnimationMode.EASE_OUT_EXPO});
        c.galleryChanged(true);
        // Defer preview building by one tick so the window fade and panel slide start smoothly immediately.
        this._renderTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20, () => {
            this._renderTimer = 0;
            if (this.isOpen) this._show('all');
            return GLib.SOURCE_REMOVE;
        });
        this.search.grab_key_focus();
    }

    _isInteractive(actor, stopAt) {
        let cur = actor;
        while (cur && cur !== stopAt) {
            if (cur instanceof St.Button || cur instanceof St.Entry || cur instanceof St.ScrollBar)
                return true;
            cur = cur.get_parent?.();
        }
        return false;
    }

    _startMove(ev) {
        if (!this.panel || !this.monitor) return;
        this._stopMove();
        const [px, py] = ev.get_coords();
        const [ox, oy] = [this.panel.x, this.panel.y];
        const m = this.monitor, pw = this._panelW, ph = this._panelH, k = scale();
        const minX = m.x, maxX = Math.max(minX, m.x + m.width - pw);
        const minY = m.y + Math.round(32 * k), maxY = Math.max(minY, m.y + m.height - ph);
        let moved = false;
        const motionId = global.stage.connect('motion-event', (_s, mev) => {
            if (!this.panel || !this.glass) return Clutter.EVENT_PROPAGATE;
            const [mx, my] = mev.get_coords();
            if (!moved && Math.hypot(mx - px, my - py) < 4 * k)
                return Clutter.EVENT_STOP;
            moved = true;
            const nx = Math.round(Math.max(minX, Math.min(maxX, ox + (mx - px))));
            const ny = Math.round(Math.max(minY, Math.min(maxY, oy + (my - py))));
            this.panel.set_position(nx, ny);
            this.glass.place(nx, ny, pw, ph);
            this.home = ny;
            return Clutter.EVENT_STOP;
        });
        const releaseId = global.stage.connect('button-release-event', () => {
            this._stopMove();
            return moved ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
        });
        this._drag = {motionId, releaseId};
    }

    _stopMove() {
        if (!this._drag) return;
        try { global.stage.disconnect(this._drag.motionId); } catch (_) {}
        try { global.stage.disconnect(this._drag.releaseId); } catch (_) {}
        this._drag = null;
    }

    _scroll(child, w, h) {
        const s = new St.ScrollView({hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC, overlay_scrollbars: true, style: `width:${w}px;height:${h}px;`, clip_to_allocation: true});
        if ('child' in s) s.child = child; else s.add_child(child);
        return s;
    }

    _sideRow(id, name, icon) {
        const p = this.pal, on = this.page === id, base = 'padding:5px 8px;border-radius:9px;';
        const b = Btn({style: base + (on ? `background-color:${p.fill2};` : '')}, H({gap: 7}, icon, T(name, {size: 13, w: 500, c: p.text, y: 'center'})), () => { this.search.set_text(''); this._show(id); });
        b.x_expand = true;
        b.set_x_align(Clutter.ActorAlign.FILL);
        b.child.x_align = Clutter.ActorAlign.START;
        b.child.x_expand = true;
        return b;
    }

    _cancelRender() {
        this._renderToken = (this._renderToken || 0) + 1;
        if (this._renderTimer) {
            GLib.source_remove(this._renderTimer);
            this._renderTimer = 0;
        }
    }

    _appIcon(a) {
        if (!this._iconCache) this._iconCache = new Map();
        if (this._iconCache.has(a.id)) {
            const ic = this._iconCache.get(a.id);
            ic.get_parent?.()?.remove_child(ic);
            return ic;
        }
        const ic = a.icon(26);
        this._iconCache.set(a.id, ic);
        return ic;
    }

    _show(page) {
        this._cancelRender();
        const token = this._renderToken;
        this.page = page;
        const p = this.pal, q = this.search.get_text().trim().toLowerCase();
        const match = a => !q || a.name().toLowerCase().includes(q) || a.kinds.some(x => x.name().toLowerCase().includes(q));
        const matched = apps.filter(match);
        const sideKey = `${page}|${matched.map(a => a.id).join(',')}`;
        if (this._lastSideKey !== sideKey) {
            this._lastSideKey = sideKey;
            if (this._iconCache) {
                for (const ic of this._iconCache.values()) {
                    try { ic.get_parent?.()?.remove_child(ic); } catch (_) {}
                }
            }
            this.side.destroy_all_children();
            const all = Cv(26, 26, cr => {
                cr.setSourceRGBA(...rgb(this.pal.dark ? '#ffffff' : '#000000'), 0.6); cr.setLineWidth(1.3);
                rrect(cr, 3, 6, 8, 14, 2); cr.stroke(); rrect(cr, 14, 6, 9, 5.5, 1.6); cr.stroke(); rrect(cr, 14, 14.5, 9, 5.5, 1.6); cr.stroke();
            });
            this.side.add_child(this._sideRow('all', tr('All Widgets', 'Все виджеты', 'Усі віджети'), all));
            for (const a of matched) this.side.add_child(this._sideRow(a.id, a.name(), this._appIcon(a)));
        }
        this.body.destroy_all_children();
        const adj = this.bodyScroll.vadjustment ?? this.bodyScroll.get_vscroll_bar?.().adjustment;
        if (adj) adj.value = 0;
        if (page === 'all') {
            this._all();
            return;
        }
        const queue = page === 'search' ? matched : apps.filter(x => x.id === page);
        if (!queue.length) {
            this.body.add_child(T(tr('No Results', 'Ничего не найдено', 'Нічого не знайдено'), {size: 17, w: 600, c: p.sec, x: 'center', style: 'margin-top:180px;'}));
            return;
        }
        const isSearch = page === 'search';
        // Render first app immediately, then yield to the main loop between apps so typing never freezes.
        this._app(queue[0], isSearch);
        let idx = 1;
        if (idx < queue.length) {
            const step = () => {
                if (!this.isOpen || token !== this._renderToken) {
                    this._renderTimer = 0;
                    return GLib.SOURCE_REMOVE;
                }
                this._app(queue[idx++], isSearch);
                if (idx >= queue.length) {
                    this._renderTimer = 0;
                    return GLib.SOURCE_REMOVE;
                }
                return GLib.SOURCE_CONTINUE;
            };
            this._renderTimer = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, step);
        }
    }

    _wire(b) { // a click adds, a move takes the widget along
        let at = null;
        b.connect('button-press-event', (_b, ev) => { if (ev.get_button() === 1) at = ev.get_coords(); return Clutter.EVENT_PROPAGATE; });
        b.connect('motion-event', (_b, ev) => {
            if (!at || this.target === 'nc') return Clutter.EVENT_PROPAGATE;
            const [x, y] = ev.get_coords();
            if (Math.hypot(x - at[0], y - at[1]) < 6 * scale()) return Clutter.EVENT_PROPAGATE;
            at = null;
            b.fake_release?.();
            this._take(b, x, y);
            return Clutter.EVENT_STOP;
        });
        b.connect('button-release-event', () => { at = null; return Clutter.EVENT_PROPAGATE; });
        b.connect('clicked', () => this._add(b));
        return b;
    }
    _add(b) {
        const nc = this.target === 'nc';
        this.ctrl.add(b._kind.id, nc && b._size.startsWith('xl') ? 'large' : b._size, {nc, monitor: this.monitor});
    }
    _take(b, x, y) {
        const c = this.ctrl, [bx, by] = b.get_transformed_position(), f = 1 / b._k;
        const w = {id: GLib.uuid_string_random().slice(0, 8), kind: b._kind.id, size: b._size, config: {}};
        [w.w, w.h] = points(w.size).map(n => n * scale());
        w.x = Math.round(x - (x - bx) * f); w.y = Math.round(y - (y - by) * f);
        const v = c._addView(w);
        v.showRemove(false);
        // over the gallery while it is carried, on the desktop's layer once it lies
        c._layer.remove_child(v.actor);
        Main.layoutManager.uiGroup.add_child(v.actor);
        v.actor.reactive = false;
        this.panel.ease({y: this.home + this.panel.height * 0.72, duration: 260, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        c.drag(v, x, y, {fresh: true, onDrop: (_x, _y, cancel) => {
            if (this.isOpen) this.panel.ease({y: this.home, duration: 300, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
            if (cancel) { c.views.delete(w.id); v.destroy(); return false; }
            Main.layoutManager.uiGroup.remove_child(v.actor);
            c._layer.add_child(v.actor);
            v.actor.reactive = true;
            c.data.widgets.push(w);
            if (this.isOpen) v.showRemove(true);
            return true;
        }});
    }

    _all() {
        const p = this.pal, w = this.main - 40;
        const pic = Cv(255, 139, (cr, a, h) => { // a small desktop with the gallery on it
            const g = new cairo.LinearGradient(0, 0, 0, h);
            g.addColorStopRGBA(0, 0.42, 0.66, 0.82, 1); g.addColorStopRGBA(0.55, 0.36, 0.5, 0.75, 1); g.addColorStopRGBA(1, 0.55, 0.3, 0.55, 1);
            rrect(cr, 0, 0, a, h + 8, 4); cr.setSource(g); cr.fill();
            const box = (x, y, bw, bh, o) => { rrect(cr, x, y, bw, bh, 4); cr.setSourceRGBA(0.85, 0.93, 1, o); cr.fill(); };
            box(0, 0, a, 12, 0.25); box(9, 17, 30, 30, 0.6); box(42, 17, 30, 30, 0.6); box(9, 51, 63, 29, 0.6);
            box(40, 72, 176, 70, 0.35); for (let i = 0; i < 2; i++) { box(89 + 20 * i, 80, 18, 18, 0.55); box(172 + 20 * i, 80, 18, 18, 0.55); box(172 + 20 * i, 101, 18, 18, 0.55); }
            box(130, 80, 39, 39, 0.55); box(89, 101, 38, 18, 0.55); for (let i = 0; i < 6; i++) box(46, 80 + 10 * i, 30, 5, 0.3);
        });
        this.body.add_child(H({style: `width:${w}px;height:172px;border-radius:10px;background-color:${p.fill};`},
            V({y: 'center', gap: 3, style: 'margin-left:32px;width:370px;', growX: true}, T(tr('Widgets on Desktop', 'Виджеты на рабочем столе', 'Віджети на робочому столі'), {size: 15, w: 700, c: p.text}),
                T(tr('Place widgets directly on the desktop by dragging them from the widget gallery. Every widget has its own sizes and settings.',
                    'Перетягивайте виджеты из галереи прямо на рабочий стол. У каждого виджета свои размеры и настройки.',
                    'Перетягуйте віджети з галереї просто на робочий стіл. Кожен віджет має свої розміри й параметри.'), {size: 13, c: p.text, lines: 4})),
            Z({y: 'end', style: 'margin-right:32px;'}, pic)));
        this.body.add_child(T(tr('Suggestions', 'Рекомендации', 'Пропозиції'), {size: 13, w: 600, c: p.sec, style: 'margin:14px 0 14px 8px;'}));
        const find = id => { for (const a of apps) { const x = a.kinds.find(n => n.id === id); if (x) return x; } return null; };
        const k = 0.69, mk = (id, size) => { const x = find(id); return x ? this._wire(preview(this.ctrl, x, size, k)) : null; };
        const col = (...r) => V({gap: 11}, ...r), row = (...r) => H({gap: 11}, ...r);
        this.body.add_child(H({gap: 11, style: 'margin-left:8px;'},
            col(row(mk('clock-city', 'small'), mk('calendar-month', 'small')), mk('weather-forecast', 'medium')),
            mk('photos-featured', 'large'),
            col(mk('batteries', 'small'), mk('reminders-list', 'small')), col(mk('stocks-symbol', 'small'), mk('notes-note', 'small'))));
    }

    _app(a, title) {
        const p = this.pal;
        if (title) this.body.add_child(H({gap: 8, style: 'margin:4px 0 8px 4px;'}, a.icon(22), T(a.name(), {size: 15, w: 700, c: p.text, y: 'center'})));
        for (const kind of a.kinds) {
            const sizes = kind.sizes.filter(s => this.target !== 'nc' || !s.startsWith('xl')), cols = 3, cw = Math.floor((this.main - 40) / cols);
            for (let i = 0; i < sizes.length; i += cols) {
                this.body.add_child(H({style: 'margin-bottom:26px;'}, sizes.slice(i, i + cols).map(size => {
                    const k = size.startsWith('xl') ? 0.27 : 0.5;
                    const [, ph] = points(size);
                    return V({style: `width:${cw}px;`, y: 'end'}, Z({style: `height:${Math.round(Math.max(ph * k, 90))}px;`, growX: true}, this._wire(preview(this.ctrl, kind, size, k))),
                        T(kind.name(), {size: 13, w: 700, c: p.text, x: 'center', style: 'margin-top:14px;'}),
                        T(kind.desc(), {size: 12, c: p.sec, x: 'center', align: 'center', lines: 2, style: `max-width:${cw - 24}px;margin-top:2px;`}));
                })));
            }
        }
        this.body.add_child(Line('transparent'));
    }

    _outside(ev) { // the widgets on the desktop, under the gallery's hold of the mouse
        const [x, y] = ev.get_coords(), hit = this.ctrl.at(x, y);
        if (!hit) { if (ev.get_button() === 1) this.close(); return Clutter.EVENT_STOP; }
        if (hit.remove) this.ctrl.remove(hit.view.w.id);
        else if (ev.get_button() === 1) this.ctrl.drag(hit.view, x, y);
        else if (ev.get_button() === 3) { this.close(); this.ctrl._menu(hit.view, x, y); }
        return Clutter.EVENT_STOP;
    }

    close(now = false) {
        if (!this.isOpen) return;
        this.isOpen = false;
        this._stopMove();
        if (this._searchTimer) {
            GLib.source_remove(this._searchTimer);
            this._searchTimer = 0;
        }
        this._cancelRender();
        const modal = this.modal;
        this.modal = null;
        if (modal) { try { Main.popModal(modal); } catch (_) {} }
        for (const a of this.hidden) {
            try {
                a.remove_transition('opacity');
                now ? a.opacity = 255 : a.ease({opacity: 255, duration: 260, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
            } catch (_) {}
        }
        this.hidden = [];
        if (this._iconCache) {
            for (const ic of this._iconCache.values()) {
                try { if (!ic.get_parent?.()) ic.destroy(); } catch (_) {}
            }
            this._iconCache.clear();
            this._iconCache = null;
        }
        const root = this.root, panel = this.panel;
        this.root = this.panel = this.glass = null;
        let destroyed = false;
        const finish = () => {
            if (destroyed) return;
            destroyed = true;
            try { root?.destroy(); } catch (_) {}
        };
        if (now || !panel) finish();
        else panel.ease({y: panel.y + panel.height + 120, opacity: 0, duration: 240, mode: Clutter.AnimationMode.EASE_IN_CUBIC, onComplete: finish, onStopped: finish});
        this.ctrl?.galleryChanged(false);
    }
    destroy() { this.close(true); this.ctrl = null; }
}
