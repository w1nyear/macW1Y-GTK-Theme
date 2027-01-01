import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import Gio from 'gi://Gio';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export class BatteryOsd {
    constructor() {
        this.animations = new Map();
        this.injections = new InjectionManager();
        const controller = this;
        this.injections.overrideMethod(Main.osdWindowManager, '_showOsdWindow',
            original => function (index, icon, label, level, maxLevel) {
                const window = this._osdWindows[index];
                const opening = !window.visible;
                const result = original.call(this, index, icon, label, level, maxLevel);
                if (window.visible && St.Settings.get().enable_animations)
                    controller.animate(window, opening, level);
                else
                    controller.animations.get(window)?.cleanup();
                return result;
            });
        const bus = Gio.DBus.session;
        this.signal = bus.signal_subscribe('org.airpodsnative.Output1',
            'org.airpodsnative.Output1', 'BatteryLevel', '/org/airpodsnative/Output1',
            null, Gio.DBusSignalFlags.NONE, (_bus, _sender, _path, _iface, _signal, params) => {
                if (params.get_type_string() !== '(si)' || Main.sessionMode.isLocked)
                    return;
                const [label, percent] = params.deepUnpack();
                if (!label || label.length > 64 || percent < 0 || percent > 100)
                    return;
                const icon = new Gio.ThemedIcon({name: 'audio-headphones-symbolic'});
                Main.osdWindowManager.showAll(icon, label, percent / 100, 1);
            });
        this.name = Gio.bus_own_name_on_connection(bus, 'org.airpodsnative.BatteryOSD1',
            Gio.BusNameOwnerFlags.NONE, null, null);
    }

    animate(window, opening, level) {
        const box = window._hbox;
        if (!box)
            return;

        let state = this.animations.get(window);
        if (!state) {
            const [x, y] = box.get_pivot_point();
            state = {timer: 0, leaving: false};
            state.cleanup = () => {
                if (!this.animations.delete(window))
                    return;
                if (state.timer)
                    GLib.Source.remove(state.timer);
                window.disconnectObject(state);
                for (const prop of ['translation-y', 'scale-x', 'scale-y', 'opacity'])
                    box.remove_transition(prop);
                box.set_pivot_point(x, y);
                box.set_scale(1, 1);
                box.translation_y = 0;
                box.opacity = 255;
            };
            this.animations.set(window, state);
            window.connectObject('hide', state.cleanup, 'destroy', state.cleanup, state);
            box.set_pivot_point(0.5, 0.5);
        }

        if (opening) {
            box.set_scale(0.82, 0.86);
            box.translation_y = 24;
            box.opacity = 0;
            box.ease({opacity: 255, duration: 155, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            box.ease({
                translation_y: 0, scale_x: 1, scale_y: 1,
                duration: 410, mode: Clutter.AnimationMode.EASE_OUT_BACK,
            });
            const bar = window._level;
            if (bar?.visible && Number.isFinite(level)) {
                bar.remove_transition('value');
                bar.value = 0;
                bar.ease_property('value', level, {
                    duration: 520, mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            }
        } else if (state.leaving) {
            state.leaving = false;
            box.ease({
                translation_y: 0, scale_x: 1, scale_y: 1, opacity: 255,
                duration: 140, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }

        // GNOME 51 renews its 1500 ms timeout on every key repeat.
        if (state.timer)
            GLib.Source.remove(state.timer);
        state.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1280, () => {
            state.timer = 0;
            state.leaving = true;
            box.ease({
                translation_y: 14, scale_x: 0.93, scale_y: 0.93, opacity: 0,
                duration: 215, mode: Clutter.AnimationMode.EASE_IN_QUAD,
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    destroy() {
        this.injections.clear();
        for (const state of this.animations.values())
            state.cleanup();
        Gio.bus_unown_name(this.name);
        Gio.DBus.session.signal_unsubscribe(this.signal);
    }
}
