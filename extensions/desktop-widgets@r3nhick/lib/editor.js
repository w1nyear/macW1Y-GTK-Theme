// SPDX-License-Identifier: GPL-3.0-or-later
// "Edit <widget>": the widget turns over and shows its options.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {V, H, T, Btn, Ic, Spring, Line, scale} from './ui.js';
import {palette} from './theme.js';
import {tr} from './i18n.js';
import {search} from './places.js';
import {area, monitorAt} from './store.js';

const W = 344;

export class Editor {
    constructor(ctrl, view) {
        this.ctrl = ctrl; this.view = view; this.list = null;
        const st = ctrl.get({preview: true}), k = scale();
        this.pal = palette({look: 'full', dark: ctrl._iface.get_string('color-scheme') === 'prefer-dark', accent: st.accent});
        this.conf = {...Object.fromEntries(view.kind.options().map(o => [o.key, typeof o.def === 'function' ? o.def() : o.def])), ...view.w.config};
        this.root = new St.Widget({reactive: true, x: 0, y: 0, width: global.stage.width, height: global.stage.height, style: 'background-color:rgba(0,0,0,.28);', opacity: 0});
        Main.layoutManager.uiGroup.add_child(this.root);
        this.modal = Main.pushModal(this.root);
        this.root.connect('button-press-event', () => { this.close(); return Clutter.EVENT_STOP; });
        this.root.connect('key-press-event', (_a, ev) => { if ([Clutter.KEY_Escape].includes(ev.get_key_symbol())) { this.close(); return Clutter.EVENT_STOP; } return Clutter.EVENT_PROPAGATE; });
        const [vx, vy] = view.actor.get_transformed_position(), [vw, vh] = view.size;
        this.card = V({reactive: true, style: `width:${W}px;border-radius:${st.radius}px;background-color:${this.pal.dark ? '#2a2a2d' : '#ffffff'};padding:16px 0 14px;box-shadow:0 12px 40px rgba(0,0,0,.35);`});
        this.card.connect('button-press-event', () => Clutter.EVENT_STOP);
        this.root.add_child(this.card);
        this._fill();
        const [, hh] = this.card.get_preferred_height(W * k), m = monitorAt(vx + vw / 2, vy + vh / 2), a = area(m);
        const x = Math.max(a.x, Math.min(vx + vw / 2 - W * k / 2, a.x2 - W * k)), y = Math.max(a.y, Math.min(vy + vh / 2 - hh / 2, a.y2 - hh));
        this.card.set_position(Math.round(x), Math.round(y));
        view.editing = true;
        this.root.ease({opacity: 255, duration: 200, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        for (const c of [this.card, view.actor]) c.set_pivot_point(0.5, 0.5);
        // seen from the side it is still a sliver, away from the middle of the screen
        view.actor.ease({rotation_angle_y: 90, duration: 170, mode: Clutter.AnimationMode.EASE_IN_QUAD, onStopped: () => { if (!view._gone && view.editing) view.actor.opacity = 0; }});
        this.card.rotation_angle_y = -90; this.card.opacity = 0;
        this.card.ease({opacity: 255, duration: 10, delay: 160});
        this.card.ease({rotation_angle_y: 0, duration: 230, delay: 160, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
    }

    _fill() {
        const p = this.pal, k = this.view.kind;
        this.card.destroy_all_children();
        this.card.add_child(T(k.name(), {size: 15, w: 700, c: p.text, x: 'center'}));
        this.card.add_child(T(k.desc(), {size: 12, c: p.sec, x: 'center', align: 'center', lines: 3, style: 'margin:3px 24px 12px;'}));
        const rows = k.options().filter(o => !o.when || o.when(this.conf));
        rows.forEach((o, i) => {
            if (i) this.card.add_child(Line(p.sep, {style: 'margin:0 16px;'}));
            this.card.add_child(this._row(o));
        });
        const done = Btn({x: 'center', style: `margin-top:12px;padding:5px 20px;border-radius:14px;background-color:${p.accent};`}, T(tr('Done', 'Готово', 'Готово'), {size: 13, w: 600, c: '#fff'}), () => this.close());
        this.card.add_child(done);
    }

    _row(o) {
        const p = this.pal, v = this.conf[o.key], row = inner => H({style: 'padding:9px 16px;min-height:24px;'}, T(o.label, {size: 13, c: p.text, y: 'center'}), Spring(false), inner);
        const value = (text, fn) => Btn({y: 'center'}, H({gap: 4}, T(text, {size: 13, w: 500, c: p.accent, y: 'center', style: 'max-width:190px;'}), Ic('pan-down-symbolic', 12, {c: p.accent, y: 'center'})), fn);
        switch (o.type) {
        case 'bool': {
            const knob = new St.Widget({style: 'width:18px;height:18px;border-radius:9px;background-color:#fff;box-shadow:0 1px 2px rgba(0,0,0,.3);', y_align: Clutter.ActorAlign.CENTER, y_expand: true});
            const sw = Btn({y: 'center', style: `width:38px;height:22px;border-radius:11px;background-color:${v ? p.accent : p.fill2};padding:0;`}, H({grow: true, style: 'padding:0 2px;'}, v ? Spring(false) : null, knob), () => this._set(o, !v));
            return row(sw);
        }
        case 'choice': {
            const list = o.choices(this.conf), cur = list.find(c => c[0] === v) ?? list[0];
            return V({}, row(value(cur?.[1] ?? '—', () => { this.list = this.list === o.key ? null : o.key; this._fill(); })),
                this.list === o.key ? this._choices(list, v, c => { this.list = null; this._set(o, c); }) : null);
        }
        case 'many': { // several of a list
            const list = o.choices(this.conf), on = new Set(v ?? []);
            return V({}, row(value(on.size ? `${on.size}` : o.none ?? tr('All', 'Все', 'Усі'), () => { this.list = this.list === o.key ? null : o.key; this._fill(); })),
                this.list === o.key ? this._choices(list, null, c => { on.has(c) ? on.delete(c) : on.add(c); this._set(o, [...on]); }, on) : null);
        }
        case 'city': {
            const name = v?.name ?? o.empty ?? tr('My Location', 'Текущее место', 'Моє місце');
            return V({}, row(value(name, () => { this.list = this.list === o.key ? null : o.key; this._fill(); })), this.list === o.key ? this._cityBox(o) : null);
        }
        case 'folder':
            return row(value(v ? GLib.path_get_basename(v) : o.empty ?? tr('Choose…', 'Выбрать…', 'Вибрати…'), () => this._pick(o)));
        default: // text and secret
            return V({style: 'padding:9px 16px;', gap: 6}, T(o.label, {size: 13, c: p.text}), this._entry(o.hint ?? '', o.type === 'secret' ? '' : v ?? '', t => { this.conf[o.key] = t; this._store(o, t); }, o.type === 'secret'));
        }
    }
    _entry(hint, text, changed, secret = false) {
        const p = this.pal, e = new St.Entry({hint_text: hint, text, can_focus: true, x_expand: true, style: `border-radius:7px;padding:5px 9px;font-size:13px;color:${p.text};caret-color:${p.accent};background-color:${p.fill};border:1px solid ${p.sep};`});
        e.hint_actor?.set_style(`color:${p.sec};`);
        if (secret) e.clutter_text.set_password_char('•');
        let id = 0;
        e.clutter_text.connect('text-changed', () => { if (id) GLib.source_remove(id); id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 350, () => { id = 0; changed(e.get_text()); return GLib.SOURCE_REMOVE; }); });
        e.connect('destroy', () => { if (id) { GLib.source_remove(id); id = 0; changed(e.get_text()); } });
        return e;
    }
    _choices(list, cur, pick, on = null) {
        const p = this.pal, col = V({style: 'padding:2px 10px 6px;'});
        for (const [val, label] of list) {
            const sel = on ? on.has(val) : val === cur;
            const b = Btn({style: 'border-radius:7px;padding:5px 8px;', growX: true}, H({growX: true, gap: 6}, Ic('object-select-symbolic', 12, {c: sel ? p.accent : 'transparent', y: 'center'}), T(label, {size: 13, c: p.text})), () => pick(val));
            b.x_expand = true;
            b.connect('notify::hover', () => { b.style = `border-radius:7px;padding:5px 8px;${b.hover ? `background-color:${p.fill};` : ''}`; });
            col.add_child(b);
        }
        if (list.length <= 7) return col;
        const s = new St.ScrollView({hscrollbar_policy: St.PolicyType.NEVER, overlay_scrollbars: true, style: 'max-height:210px;'});
        s.child !== undefined ? s.set_child?.(col) ?? (s.child = col) : s.add_child(col);
        return s;
    }
    _cityBox(o) {
        const box = V({style: 'padding:0 16px 8px;', gap: 2}), res = V({});
        const fill = t => {
            res.destroy_all_children();
            const list = search(t).map(c => [c, `${c.name}${c.country ? `, ${c.country}` : ''}`]);
            if (!t && !o.required) list.unshift([null, o.empty ?? tr('My Location', 'Текущее место', 'Моє місце')]);
            if (list.length) res.add_child(this._choices(list, undefined, c => { this.list = null; this._set(o, c); }));
            else if (t) res.add_child(T(tr('Nothing found', 'Ничего не найдено', 'Нічого не знайдено'), {size: 12, c: this.pal.sec, style: 'padding:6px;'}));
        };
        const e = this._entry(tr('Search for a city', 'Найти город', 'Знайти місто'), '', fill);
        box.add_child(H({}, e)); box.add_child(res);
        fill('');
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => { if (!this._closed && e.get_stage()) e.grab_key_focus(); return GLib.SOURCE_REMOVE; });
        return box;
    }
    _pick(o) { // a file dialog cannot open from the shell itself
        const script = `${this.ctrl.ext.path}/subprocess/choose.js`, view = this.view;
        this.close();
        const p = Gio.Subprocess.new(['gjs', '-m', script, o.label], Gio.SubprocessFlags.STDOUT_PIPE);
        p.communicate_utf8_async(null, null, (q, r) => {
            try { const path = q.communicate_utf8_finish(r)[1].trim(); if (path && !view._gone) view.configure({[o.key]: path}); } catch (e) { console.warn(`[widgets] folder: ${e}`); }
        });
    }
    _set(o, v) { this.conf[o.key] = v; this._store(o, v); this._fill(); }
    _store(o, v) { if (o.store) o.store(v, this.view); else if (!this.view._gone) this.view.configure({[o.key]: v}); }

    close(now = false) {
        if (this._closed) return;
        this._closed = true;
        if (this.ctrl.editor === this) this.ctrl.editor = null;
        Main.popModal(this.modal);
        const v = this.view, end = () => this.root.destroy();
        v.editing = false;
        if (!v._gone) v.actor.opacity = 255;
        if (now || v._gone) { if (!v._gone) v.actor.rotation_angle_y = 0; end(); return; }
        this.card.ease({rotation_angle_y: -90, duration: 170, mode: Clutter.AnimationMode.EASE_IN_QUAD});
        v.actor.ease({rotation_angle_y: 0, duration: 230, delay: 160, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        this.root.ease({opacity: 0, duration: 260, mode: Clutter.AnimationMode.EASE_IN_QUAD, onStopped: end});
    }
}
