// SPDX-License-Identifier: GPL-3.0-or-later
// The desktop widgets of macOS 27.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {tr, resetLang} from './lib/i18n.js';
import {scale} from './lib/ui.js';
import * as Store from './lib/store.js';
import {View} from './lib/view.js';
import {hasKind} from './lib/registry.js';
import {endAll} from './lib/source.js';
import {Editor} from './lib/editor.js';
import {WidgetGallery} from './widgetGallery.js';
import {Overview} from './lib/overview.js';

const ACCENTS = {blue: '#0088ff', teal: '#00c3d0', green: '#34c759', yellow: '#ffcc00', orange: '#ff8d28', red: '#ff383c', pink: '#ff2d55', purple: '#cb30e0', slate: '#8e8e93'};
export const SIZE_NAMES = {
    small: () => tr('Small', 'Маленький', 'Малий'), medium: () => tr('Medium', 'Средний', 'Середній'), large: () => tr('Large', 'Большой', 'Великий'),
    xlarge: () => tr('Extra Large', 'Очень большой', 'Дуже великий'), xlportrait: () => tr('Extra Large Portrait', 'Очень большой вертикальный', 'Дуже великий вертикальний'),
};

function isDesktopIcons(win) {
    if (!win) return false;
    if (win.get_window_type?.() === Meta.WindowType.DESKTOP || (win.get_title?.() ?? '').startsWith('@!')) return true;
    return /(^|[._-])ding($|[._-])/i.test(`${win.get_gtk_application_id?.() ?? ''}.${win.get_wm_class?.() ?? ''}`) &&
        win.get_frame_rect().width >= global.display.get_monitor_geometry(Math.max(0, win.get_monitor())).width * 0.9;
}

class WidgetController {
    constructor(ext) { this.ext = ext; this.settings = ext.getSettings(); this.views = new Map(); this._sig = []; this._ncViews = new Set(); }

    _on(obj, signal, fn) { if (obj) this._sig.push([obj, obj.connect(signal, fn)]); }

    enable() {
        resetLang();
        this._iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        const tahoe = 'org.gnome.shell.extensions.macw1y-tahoe'; // the icon style of System Settings
        try { this._icons = Main.extensionManager.lookup('macw1y-tahoe@local')?.stateObj?.getSettings?.(tahoe) ?? null; } catch (_) { this._icons = null; }
        if (!this._icons && Gio.SettingsSchemaSource.get_default().lookup(tahoe, true)) this._icons = new Gio.Settings({schema_id: tahoe});
        this.data = Store.load(this.settings);
        this.data.widgets = this.data.widgets.filter(w => hasKind(w.kind));
        this._makeLayer();

        const restyle = () => this.restyle();
        for (const k of ['widget-style', 'dim-widgets', 'style-border-radius', 'blur-radius-px', 'tint-alpha-pct', 'style-shadow-size']) this._on(this.settings, `changed::${k}`, restyle);
        this._on(this.settings, 'changed::show-on-desktop', () => this._showLayer());
        this._on(this.settings, 'changed::show-in-stage-manager', () => this._showLayer());
        this._on(this.settings, 'changed::layout-json', () => { if (!this._saving) this._reload(); });
        this._on(this.settings, 'changed::edit-mode', () => { this.settings.get_boolean('edit-mode') ? this.openGallery() : this.gallery?.close(); });
        this._on(this._iface, 'changed::color-scheme', restyle);
        this._on(this._iface, 'changed::accent-color', restyle);
        for (const k of ['icon-style', 'icon-style-mode', 'icon-tint']) this._on(this._icons, `changed::${k}`, restyle);
        this._on(global.display, 'notify::focus-window', () => this._focusMoved());
        this._on(Main.layoutManager, 'monitors-changed', () => { this.data.widgets.forEach(Store.recall); this._rebuild(); });
        this._on(St.ThemeContext.get_for_stage(global.stage), 'notify::scale-factor', () => { this.data.widgets.forEach(Store.recall); this._rebuild(); });
        for (const s of ['child-added', 'child-removed']) this._on(global.window_group, s, () => this._restackNow());
        this._on(global.display, 'restacked', () => this._restackNow());
        this._on(global.display, 'window-created', () => this._restackNow());
        this._stageManager();

        this.overview = new Overview(this);
        this.gallery = new WidgetGallery(this);
        globalThis.__macWidgetGallery = this.gallery;
        this._rebuild();
        this._focusMoved(true);
    }

    disable() {
        for (const [o, id] of this._sig.splice(0)) { try { o.disconnect(id); } catch (_) {} }
        for (const k of ['_restackId', '_dimId', '_styleId']) { if (this[k]) GLib.source_remove(this[k]); this[k] = 0; }
        this._closeMenu(); this.editor?.close(true); this.gallery?.destroy(); this.overview?.destroy(); this._endDrag?.(true);
        if (globalThis.__macWidgetGallery === this.gallery) delete globalThis.__macWidgetGallery;
        for (const v of this._ncViews) v.destroy();
        this._ncViews.clear();
        this.views.clear();
        const l = this._layer; this._layer = null; l?.destroy();
        endAll();
    }

    // ---- layer ----
    _makeLayer() {
        const layer = this._layer = new St.Widget({style_class: 'widget-layer', reactive: false, layout_manager: new Clutter.FixedLayout()});
        layer.connect('destroy', () => {
            if (this._layer !== layer) return;
            this._layer = null; this.views.clear(); // the background group went away under it
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => { if (!this._layer && this._sig.length) { this._makeLayer(); this._rebuild(); } return GLib.SOURCE_REMOVE; });
        });
        Main.layoutManager._backgroundGroup.add_child(layer);
        layer.set_position(0, 0);
        layer.set_size(global.stage.width, global.stage.height);
        this._restack(); this._showLayer();
        this.overview?.setSource(layer);
    }
    // Keep the widget layer above desktop icons, but NEVER above any app window
    // (newly created windows can briefly sit below DING before Mutter restacks them).
    _restackNow() {
        if (this._restacking) return;
        const layer = this._layer;
        if (!layer) return;
        this._restacking = true;
        try {
            const wg = global.window_group;
            const children = wg.get_children();
            const icons = children.filter(c => c !== layer && isDesktopIcons(c.meta_window)).pop() ?? null;
            const firstApp = children.find(c =>
                c !== layer &&
                c !== icons &&
                c.meta_window &&
                !isDesktopIcons(c.meta_window) &&
                c.meta_window.get_window_type?.() !== Meta.WindowType.DESKTOP) ?? null;
            const to = (icons || firstApp) ? wg : Main.layoutManager._backgroundGroup;
            if (layer.get_parent() !== to) {
                layer.get_parent()?.remove_child(layer);
                to.add_child(layer);
            }
            if (to === wg) {
                const cur = wg.get_children();
                const iconsIdx = icons ? cur.indexOf(icons) : -1;
                const firstAppIdx = firstApp ? cur.indexOf(firstApp) : -1;
                if (icons && (firstAppIdx < 0 || iconsIdx < firstAppIdx)) {
                    if (layer.get_previous_sibling() !== icons)
                        wg.set_child_above_sibling(layer, icons);
                } else if (firstApp) {
                    if (layer.get_next_sibling() !== firstApp)
                        wg.set_child_below_sibling(layer, firstApp);
                } else if (icons && layer.get_previous_sibling() !== icons) {
                    wg.set_child_above_sibling(layer, icons);
                }
            } else if (layer.get_next_sibling() !== null) {
                to.set_child_above_sibling(layer, null);
            }
        } finally {
            this._restacking = false;
        }
    }
    _restack() {
        this._restackNow();
        if (this._restackId) return;
        this._restackId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._restackId = 0;
            this._restackNow();
            return GLib.SOURCE_REMOVE;
        });
    }
    _stageManager() { // it is on while its extension is
        const on = () => Main.extensionManager.lookup('stage-manager@gnome-stage-manager')?.state === 1;
        this._stageOn = on();
        this._on(Main.extensionManager, 'extension-state-changed', (_m, e) => { if (e.uuid === 'stage-manager@gnome-stage-manager') { this._stageOn = on(); this._showLayer(); } });
    }
    _showLayer() {
        if (!this._layer) return;
        this._layer.visible = this.settings.get_boolean(this._stageOn ? 'show-in-stage-manager' : 'show-on-desktop') || !!this.gallery?.isOpen;
    }

    // ---- look ----
    get(view) { // the style of a view, see theme.js
        const s = this.settings, icon = this._icons?.get_string('icon-style') ?? 'default';
        let style = s.get_string('widget-style');
        if (style === 'auto') style = {default: 'full', dark: 'dark', clear: 'clear', tinted: 'tinted'}[icon] ?? 'full';
        const scheme = this._iface.get_string('color-scheme') === 'prefer-dark', side = this._icons?.get_string('icon-style-mode') ?? 'auto';
        let dark = style === 'dark' || (style === 'full' ? scheme : side === 'dark' || (side === 'auto' && scheme));
        let look = style === 'dark' ? 'full' : style;
        if (look === 'full' && this._dim && !view?.preview && !view?.nc) look = 'clear';
        const accent = this.accent(), pct = s.get_int('tint-alpha-pct') / 100;
        let t = this._icons?.get_string('icon-tint') ?? 'accent';
        if (!/^#[0-9a-f]{6}$/i.test(t)) t = accent;
        return {
            look, dark, accent, radius: s.get_int('style-border-radius'), shadow: s.get_int('style-shadow-size'),
            // measured on macOS 27: light glass keeps its brightness, dark glass is 62 % black
            glass: {guard: look === 'clear', blur: s.get_int('blur-radius-px'), contrast: dark ? 1.58 : 1.2, tint: look === 'tinted' ? t : '#000000', strength: look === 'tinted' ? (dark ? 0.3 : 0.42) : Math.min(0.9, (dark ? 0.62 : 0) + pct)},
        };
    }
    accent() { try { return ACCENTS[this._iface.get_string('accent-color')] ?? ACCENTS.blue; } catch (_) { return ACCENTS.blue; } }
    restyle(fade = true) {
        if (this._styleId) return;
        this._styleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._styleId = 0;
            for (const v of [...this.views.values(), ...this._ncViews]) v.render(fade);
            return GLib.SOURCE_REMOVE;
        });
    }
    _focusMoved(now = false) {
        if (this._dimId) GLib.source_remove(this._dimId);
        const look = () => {
            this._dimId = 0;
            const mode = this.settings.get_string('dim-widgets'), f = global.display.focus_window;
            const dim = mode === 'always' || (mode === 'auto' && !this.gallery?.isOpen && !!f && !f.minimized && !isDesktopIcons(f));
            if (dim !== this._dim) { this._dim = dim; this.restyle(!now); }
            return GLib.SOURCE_REMOVE;
        };
        // the focus is nowhere for a moment while it goes from one window to another
        if (now) look(); else this._dimId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 120, look);
    }

    // ---- widgets ----
    _reload() {
        this.data = Store.load(this.settings);
        this.data.widgets = this.data.widgets.filter(w => hasKind(w.kind));
        this._rebuild();
    }
    _rebuild() {
        for (const v of this.views.values()) v.destroy();
        this.views.clear();
        if (!this._layer) return;
        this._layer.set_size(global.stage.width, global.stage.height);
        const done = [];
        for (const w of this.data.widgets) {
            [w.w, w.h] = Store.pixels(w.size);
            if (w.mon !== undefined) Store.recall(w);
            if (w.place || Store.overlaps(w, done)) { const p = Store.findPlace(w, done); if (p) Object.assign(w, p); delete w.place; Store.remember(w); }
            else if (w.mon === undefined) { Store.clamp(w); Store.remember(w); }
            done.push(w);
            this._addView(w);
        }
    }
    _addView(w) {
        const v = new View(w, this, {onConfig: () => this.save()});
        this.views.set(w.id, v);
        v.actor.set_position(w.x, w.y);
        this._layer.add_child(v.actor);
        v.placeGlass(w.x, w.y);
        v.actor.connect('captured-event', (_a, ev) => ev.type() === Clutter.EventType.BUTTON_PRESS ? this._press(v, ev) : Clutter.EVENT_PROPAGATE);
        if (this.gallery?.isOpen) v.showRemove(true);
        return v;
    }
    save() { this._saving = true; Store.save(this.settings, this.data); this._saving = false; }

    add(kind, size, {x = null, y = null, monitor = null, config = {}, nc = false} = {}) {
        const w = {id: Store.newId(), kind, size, config};
        if (nc) { this.data.nc.push(w); this.save(); this._ncChanged?.(); return w; }
        [w.w, w.h] = Store.pixels(size);
        w.x = x ?? 0; w.y = y ?? 0;
        const p = Store.findPlace(w, this.data.widgets, {first: x === null, monitor});
        if (!p) { Main.notify(tr('Widgets', 'Виджеты', 'Віджети'), tr('There is no room left on the desktop', 'На рабочем столе не осталось места', 'На робочому столі не лишилося місця')); return null; }
        Object.assign(w, p); Store.remember(w);
        this.data.widgets.push(w); this.save();
        const v = this._addView(w);
        v.actor.set_pivot_point(0.5, 0.5);
        Object.assign(v.actor, {opacity: 0, scale_x: 0.8, scale_y: 0.8});
        v.actor.ease({opacity: 255, scale_x: 1, scale_y: 1, duration: 320, mode: Clutter.AnimationMode.EASE_OUT_BACK});
        return w;
    }
    remove(id) {
        const v = this.views.get(id);
        this.data.widgets = this.data.widgets.filter(w => w.id !== id);
        this.data.nc = this.data.nc.filter(w => w.id !== id);
        this.save();
        if (!v) { this._ncChanged?.(); return; }
        this.views.delete(id);
        v.actor.reactive = false;
        v.actor.set_pivot_point(0.5, 0.5);
        v.actor.ease({opacity: 0, scale_x: 0.8, scale_y: 0.8, duration: 200, mode: Clutter.AnimationMode.EASE_IN_QUAD, onStopped: () => v.destroy()});
    }
    resize(v, size) {
        const w = v.w;
        w.size = size; [w.w, w.h] = Store.pixels(size);
        if (v.nc) { this.save(); this._ncChanged?.(); return; }
        const p = Store.findPlace(w, this.data.widgets);
        if (p) Object.assign(w, p); else Store.clamp(w);
        Store.remember(w); this.save();
        v.render(true); v.placeGlass(w.x, w.y);
        v.actor.ease({x: w.x, y: w.y, duration: 260, mode: Clutter.AnimationMode.EASE_OUT_CUBIC, onStopped: () => v.placeGlass(w.x, w.y)});
    }

    // ---- mouse ----
    // The widget takes every press before the buttons in it do, so that it can
    // be moved by any part of it; a press that stays a click goes on to them.
    _buttonAt(v, x, y) {
        for (let a = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y); a && a !== v.actor; a = a.get_parent()) if (a instanceof St.Button) return a;
        return null;
    }
    _press(v, ev) {
        const b = ev.get_button(), [x, y] = ev.get_coords();
        if (b === 3) { this._menu(v, x, y); return Clutter.EVENT_STOP; }
        if (b !== 1 || v.editing) return Clutter.EVENT_PROPAGATE;
        this.drag(v, x, y);
        return Clutter.EVENT_STOP;
    }
    // what is under a point: {view, remove}, for the gallery, which holds the mouse
    at(x, y) {
        const k = scale();
        for (const v of [...this.views.values()].reverse()) {
            const {x: wx, y: wy, w, h} = v.w;
            if (v._remove && x > wx - 8 * k && x < wx + 20 * k && y > wy - 8 * k && y < wy + 20 * k) return {view: v, remove: true};
            if (x >= wx && x < wx + w && y >= wy && y < wy + h) return {view: v};
        }
        return null;
    }
    // Follows the mouse from a press: a click opens the app, a move moves the widget.
    drag(v, sx, sy, {fresh = false, onDrop = null} = {}) {
        this._endDrag?.(true);
        const button = fresh ? null : this._buttonAt(v, sx, sy);
        const w = v.w, ox = sx - w.x, oy = sy - w.y, from = {x: w.x, y: w.y};
        const pad = new St.Widget({reactive: true, x: 0, y: 0, width: global.stage.width, height: global.stage.height});
        Main.layoutManager.uiGroup.add_child(pad);
        const grab = global.stage.grab(pad);
        let moving = fresh, ghost = null, spot = null;
        const mark = () => {
            const m = Store.monitorAt(w.x + w.w / 2, w.y + w.h / 2);
            const t = {...w, ...Store.snap(w, this.data.widgets, m)};
            spot = Store.overlaps(t, this.data.widgets) ? Store.findPlace(t, this.data.widgets) : {x: t.x, y: t.y};
            if (!spot) return;
            if (!ghost) {
                const r = this.settings.get_int('style-border-radius');
                ghost = new St.Widget({style: `border-radius:${r}px;border:2px solid rgba(255,255,255,.55);background-color:rgba(255,255,255,.14);`});
                this._layer.insert_child_at_index(ghost, 0);
            }
            ghost.set_size(w.w, w.h);
            ghost.set_position(spot.x, spot.y);
        };
        const lift = () => {
            moving = true;
            this._layer.set_child_above_sibling(v.actor, null);
            v.actor.set_pivot_point(0.5, 0.5);
            v.actor.ease({scale_x: 1.03, scale_y: 1.03, duration: 140, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        };
        if (fresh) lift();
        const end = this._endDrag = (cancel, mx = 0, my = 0) => {
            this._endDrag = null;
            grab.dismiss(); pad.destroy(); ghost?.destroy();
            if (v._gone) return;
            if (!moving) { if (!cancel && !this.gallery.isOpen) { if (button?.get_stage()) button.emit('clicked', 1); else this._activate(v); } return; }
            const keep = onDrop?.(mx, my, cancel) ?? true;
            if (!keep) return;
            const to = cancel ? from : spot ?? from;
            w.x = to.x; w.y = to.y;
            if (!cancel) { Store.remember(w); this.save(); }
            v.actor.ease({x: w.x, y: w.y, scale_x: 1, scale_y: 1, duration: 240, mode: Clutter.AnimationMode.EASE_OUT_CUBIC, onStopped: () => { if (!v._gone) v.placeGlass(w.x, w.y); }});
        };
        pad.connect('motion-event', (_p, ev) => {
            const [x, y] = ev.get_coords();
            if (!moving && Math.hypot(x - sx, y - sy) < 5 * scale()) return Clutter.EVENT_STOP;
            if (!moving) lift();
            w.x = Math.round(x - ox); w.y = Math.round(y - oy);
            v.actor.set_position(w.x, w.y);
            v.placeGlass(w.x, w.y);
            mark();
            return Clutter.EVENT_STOP;
        });
        pad.connect('button-release-event', (_p, ev) => { end(false, ...ev.get_coords()); return Clutter.EVENT_STOP; });
        pad.connect('key-press-event', (_p, ev) => { if (ev.get_key_symbol() === Clutter.KEY_Escape) end(true); return Clutter.EVENT_STOP; });
    }
    _activate(v) {
        try { if (v.kind.open) v.kind.open(v.ctx); } catch (e) { console.warn(`[widgets] open: ${e}`); }
    }

    // ---- menu ----
    _closeMenu() { const m = this._menuNow; this._menuNow = null; m?.menu.destroy(); m?.anchor.destroy(); }
    _menu(v, x, y) {
        this._closeMenu();
        const anchor = new St.Widget({x, y, width: 1, height: 1});
        Main.layoutManager.uiGroup.add_child(anchor);
        const menu = new PopupMenu.PopupMenu(anchor, 0, St.Side.TOP);
        const manager = new PopupMenu.PopupMenuManager(anchor);
        Main.uiGroup.add_child(menu.actor);
        menu.actor.hide();
        manager.addMenu(menu);
        this._menuNow = {menu, anchor, manager};
        const name = v.kind.name();
        if (v.kind.options?.().length) {
            menu.addAction(tr(`Edit “${name}”`, `Править «${name}»`, `Редагувати «${name}»`), () => this.edit(v));
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        }
        if (v.kind.sizes.length > 1) {
            const head = new PopupMenu.PopupMenuItem(tr('Size', 'Размер', 'Розмір'), {reactive: false, can_focus: false});
            head.label.style = 'font-weight:600;font-size:11px;';
            head.opacity = 130;
            menu.addMenuItem(head);
            for (const s of v.kind.sizes) {
                if (v.nc && !['small', 'medium', 'large'].includes(s)) continue;
                const item = menu.addAction(SIZE_NAMES[s](), () => { if (s !== v.w.size) this.resize(v, s); });
                item.setOrnament(s === v.w.size ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
            }
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        }
        menu.addAction(tr('Remove Widget', 'Удалить виджет', 'Вилучити віджет'), () => this.remove(v.w.id));
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        menu.addAction(tr('Edit Widgets…', 'Править виджеты…', 'Редагувати віджети…'), () => this.openGallery(v.nc ? 'nc' : 'desktop'));
        menu.connect('open-state-changed', (_m, open) => { if (!open) GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => { if (this._menuNow?.menu === menu) this._closeMenu(); return GLib.SOURCE_REMOVE; }); });
        menu.open();
    }
    edit(v) { this.editor?.close(true); this.editor = new Editor(this, v); }

    openGallery(target = 'desktop') { this.gallery.open(target); }
    galleryChanged(open) {
        this._showLayer(); this._focusMoved(true);
        for (const v of this.views.values()) v.showRemove(open);
        if (!open && this.settings.get_boolean('edit-mode')) this.settings.set_boolean('edit-mode', false);
    }

    // ---- Notification Center ----
    // Its column of widgets; changed() is called when the set of widgets changes.
    buildNotificationCenter(changed) {
        this._ncChanged = changed;
        for (const v of this._ncViews) v.destroy();
        this._ncViews.clear();
        const col = new St.Widget({layout_manager: new Clutter.FixedLayout()}), k = scale();
        let y = 0, left = null; // two small ones go side by side
        for (const w of this.data.nc) {
            if (!hasKind(w.kind)) continue;
            const v = new View(w, {get: view => this.get(Object.assign(view, {nc: true}))}, {onConfig: () => this.save()});
            v.nc = true;
            this._ncViews.add(v);
            v.actor.connect('destroy', () => this._ncViews.delete(v));
            v.actor.connect('captured-event', (_a, ev) => {
                if (ev.type() !== Clutter.EventType.BUTTON_PRESS) return Clutter.EVENT_PROPAGATE;
                const [sx, sy] = ev.get_coords(), button = this._buttonAt(v, sx, sy);
                if (ev.get_button() === 3) this._menu(v, sx, sy); else if (ev.get_button() === 1) { if (button) button.emit('clicked', 1); else this._activate(v); } else return Clutter.EVENT_PROPAGATE;
                return Clutter.EVENT_STOP;
            });
            const [, ph] = Store.pixels(w.size), small = w.size === 'small';
            if (small && left !== null) { v.actor.set_position(Store.STEP * k, left); left = null; } else {
                v.actor.set_position(0, y);
                left = small ? y : null;
                y += ph + Store.GAP * k;
            }
            col.add_child(v.actor);
        }
        col.set_size((2 * Store.STEP - Store.GAP) * k, Math.max(0, y - Store.GAP * k));
        col._place = () => { for (const v of this._ncViews) v.placeGlass(); };
        return col;
    }
}

export default class DesktopWidgets extends Extension {
    enable() {
        this._controller = new WidgetController(this);
        this._controller.enable();
    }
    disable() {
        this._controller?.disable();
        this._controller = null;
    }
}
