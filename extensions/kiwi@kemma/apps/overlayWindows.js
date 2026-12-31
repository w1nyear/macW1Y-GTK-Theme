// SPDX-License-Identifier: GPL-3.0-or-later
// Photo viewers and slide shows: a window that is full screen from its very
// first frame, opened by an application that already has a window. macOS shows
// it over the current desktop instead of giving it a desktop of its own.

import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

const BORN_FULLSCREEN_US = 300 * 1000;

export function noteCreated(win) {
    win._kiwiCreatedUs = GLib.get_monotonic_time();
}

function _hasSibling(win) {
    const pid = win.get_pid();
    return pid > 0 && global.display.list_all_windows().some(w => w !== win &&
        w.get_pid() === pid && w.get_window_type() === Meta.WindowType.NORMAL && !w.is_skip_taskbar());
}

export function isOverlay(win) {
    if (win._kiwiOverlay !== undefined)
        return win._kiwiOverlay;
    if (!win.is_fullscreen() || win._kiwiCreatedUs === undefined)
        return false;
    win._kiwiOverlay = GLib.get_monotonic_time() - win._kiwiCreatedUs < BORN_FULLSCREEN_US && _hasSibling(win);
    return win._kiwiOverlay;
}

// Once taken out of full screen it is an ordinary window
export function forget(win) {
    if (win._kiwiOverlay)
        win._kiwiOverlay = false;
    else
        delete win._kiwiOverlay;
}
