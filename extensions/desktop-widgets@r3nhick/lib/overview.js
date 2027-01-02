// SPDX-License-Identifier: GPL-3.0-or-later
// Widgets go with the wallpaper: they slide along when the desktop changes and
// fade out as the overview opens.
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

let MonitorGroup = null;
try { MonitorGroup = (await import('resource:///org/gnome/shell/ui/workspaceAnimation.js')).MonitorGroup ?? null; } catch (_) {}

// The part of the widget layer on one monitor, in any size.
const MonitorClone = GObject.registerClass({GTypeName: `MacWidgetClone${GLib.get_monotonic_time()}`},
class MonitorClone extends Clutter.Actor {
    _init(source, monitor, props = {}) {
        super._init({clip_to_allocation: true, ...props});
        this._m = monitor;
        this._c = new Clutter.Clone({source});
        this.add_child(this._c);
    }
    vfunc_allocate(box) {
        this.set_allocation(box);
        const k = box.get_width() / this._m.width, b = new Clutter.ActorBox(), s = this._c.source;
        b.set_origin(-this._m.x * k, -this._m.y * k);
        b.set_size((s?.width ?? 0) * k, (s?.height ?? 0) * k);
        this._c.allocate(b);
    }
    vfunc_get_preferred_width() { return [0, 0]; }
    vfunc_get_preferred_height() { return [0, 0]; }
});

export class Overview {
    constructor(ctrl) {
        this._ctrl = ctrl; this._source = ctrl._layer; this._clones = new Map(); this._sig = [];
        const on = (o, s, f) => { if (o) this._sig.push([o, o.connect(s, f)]); };
        on(Main.uiGroup, 'child-added', (_g, c) => { if (MonitorGroup && c instanceof MonitorGroup) this._slide(c); });
        this._adj = Main.overview._overview?.controls?._stateAdjustment ?? null;
        on(this._adj, 'notify::value', () => this._fade());
        on(Main.overview, 'showing', () => { this._previews(); this._fade(); });
        on(Main.overview, 'hidden', () => { this._clear(); this._fade(); });
        on(global.workspace_manager, 'notify::n-workspaces', () => { if (Main.overview.visible) this._previews(); });
    }
    setSource(layer) { this._clear(); this._source = layer; }
    get _inWindows() { return this._source?.get_parent() === global.window_group; }

    _add(group, monitor) {
        if (!this._source || !group || !monitor || this._clones.has(group)) return null;
        const c = new MonitorClone(this._source, monitor, {x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.FILL, y_align: Clutter.ActorAlign.FILL});
        group.add_child(c);
        group.connectObject('child-added', (_g, k) => { if (k !== c) group.set_child_above_sibling(c, null); }, c);
        c.connect('destroy', () => this._clones.delete(group));
        this._clones.set(group, c);
        return c;
    }
    _slide(group) {
        for (const g of group._workspaceGroups ?? []) {
            const bg = g._background, m = bg?._monitor ?? Main.layoutManager.monitors[group.index];
            const c = this._add(bg?.get_first_child?.() ?? bg, m);
            c?.set_size(m.width, m.height);
        }
    }
    _previews() {
        if (!this._inWindows) return; // on the wallpaper the layer itself fades
        for (const view of Main.overview._overview?.controls?._workspacesDisplay?._workspacesViews ?? [])
            for (const ws of view?._workspaces ?? (view?._workspace ? [view._workspace] : []))
                this._add(ws._background?._backgroundGroup, Main.layoutManager.monitors[ws.monitorIndex]);
        this._fade();
    }
    _fade() {
        const v = Main.overview.visible || Main.overview.visibleTarget || this._adj?.gestureInProgress ? this._adj?.value ?? 0 : 0;
        const u = Math.max(0, Math.min(1, v / 0.85)), o = Math.round(255 * (1 - u * u * (3 - 2 * u)));
        if (this._source && !this._inWindows) this._source.opacity = o;
        for (const c of this._clones.values()) c.opacity = o;
    }
    _clear() { for (const c of [...this._clones.values()]) c.destroy(); this._clones.clear(); if (this._source) this._source.opacity = 255; }
    destroy() { for (const [o, id] of this._sig) o.disconnect(id); this._sig = []; this._clear(); this._source = null; }
}
