// SPDX-License-Identifier: GPL-3.0-or-later
// Closes a panel overlay with Escape or a click on another monitor.
// Clicks beside the panel on its own monitor are handled by the overlay itself.

import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

/**
 * The overlay may be hidden and reused, so everything is taken when it becomes
 * visible and given back when it is hidden or destroyed.
 *
 * @param {Clutter.Actor} overlay - the panel's own full-screen actor
 * @param {Function} close - may be called more than once
 */
export function dismissible(overlay, close) {
    let release = null;
    const sync = () => {
        // Panels are also built invisibly in advance: not reactive means not open
        const open = overlay.visible && overlay.reactive;
        if (open && !release)
            release = hold(close);
        else if (!open)
            drop();
    };
    const drop = () => {
        release?.();
        release = null;
    };
    overlay.connect('notify::visible', sync);
    overlay.connect('notify::reactive', sync);
    overlay.connect('destroy', drop);
    sync();
}

function hold(close) {
    // A window keeps the keyboard focus while the overlay is open, so Escape is
    // taken as a global shortcut for that time instead of a modal grab, which
    // would cut off the submenus drawn outside the overlay.
    const action = global.display.grab_accelerator('Escape', Meta.KeyBindingFlags.NONE);
    let binding = null;
    let signal = 0;
    if (action !== Meta.KeyBindingAction.NONE) {
        binding = Meta.external_binding_name_for_action(action);
        Main.wm.allowKeybinding(binding, Shell.ActionMode.ALL);
        signal = global.display.connect('accelerator-activated', (_display, id) => {
            if (id === action)
                close();
        });
    }

    const primary = Main.layoutManager.primaryIndex;
    const catchers = Main.layoutManager.monitors
        .filter(m => m.index !== primary)
        .map(m => {
            const catcher = new Clutter.Actor({
                reactive: true, x: m.x, y: m.y, width: m.width, height: m.height,
            });
            catcher.connect('button-press-event', () => {
                close();
                return Clutter.EVENT_STOP;
            });
            Main.uiGroup.add_child(catcher);
            return catcher;
        });

    return () => {
        if (signal)
            global.display.disconnect(signal);
        if (binding) {
            global.display.ungrab_accelerator(action);
            Main.wm.allowKeybinding(binding, Shell.ActionMode.NONE);
        }
        catchers.forEach(c => c.destroy());
    };
}
