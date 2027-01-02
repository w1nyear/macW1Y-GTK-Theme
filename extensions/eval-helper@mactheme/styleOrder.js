// SPDX-License-Identifier: GPL-3.0-or-later
// Locking the session switches most extensions off and unlocking switches them on again.
// Their style sheets come back in another order then, other rules win, and the menu bar
// and the menus no longer look the way they did. Remember the order and put it back.
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const CHECK_MS = 60;
const GIVE_UP_MS = 4000;

const currentTheme = () => St.ThemeContext.get_for_stage(global.stage).get_theme();
const sheetsOf = theme => theme?.get_custom_stylesheets() ?? [];

let _before = null;
let _timer = 0;
let _signal = 0;
let _origPushMode = null;

// Returns true once every remembered sheet that will come back is back
function restoreOrder(last) {
    const theme = currentTheme();
    const now = sheetsOf(theme);
    const have = new Set(now.map(f => f.get_path()));
    if (!last && _before.some(path => !have.has(path)))
        return false;

    const place = new Map(_before.map((path, i) => [path, i]));
    const wanted = [
        ...now.filter(f => place.has(f.get_path()))
            .sort((a, b) => place.get(a.get_path()) - place.get(b.get_path())),
        ...now.filter(f => !place.has(f.get_path())),
    ];
    const from = wanted.findIndex((f, i) => !f.equal(now[i]));
    if (from < 0)
        return true;
    for (const file of now.slice(from))
        theme.unload_stylesheet(file);
    for (const file of wanted.slice(from)) {
        try {
            theme.load_stylesheet(file);
        } catch (e) {
            console.warn(`[EvalHelper] style sheet ${file.get_path()}: ${e.message}`);
        }
    }
    return true;
}

function stopTimer() {
    if (_timer)
        GLib.source_remove(_timer);
    _timer = 0;
}

// Paths of the sheets as they were before the session was locked
export const orderBeforeLock = () => _before;

export function enableStyleOrder() {
    if (_signal)
        return;
    _origPushMode = Main.sessionMode.pushMode;
    Main.sessionMode.pushMode = function (mode) {
        if (mode === 'unlock-dialog' && this.currentMode === 'user') {
            if (!_timer)
                _before = sheetsOf(currentTheme()).map(f => f.get_path());
            // which items of the menu bar are shown; the lock screen hides them all
            const { _leftBox, _centerBox, _rightBox } = Main.panel;
            globalThis._macPanelLook = new Map([_leftBox, _centerBox, _rightBox]
                .flatMap(box => box.get_children()).map(child => [child, child.visible]));
        }
        return _origPushMode.call(this, mode);
    };
    _signal = Main.sessionMode.connect('updated', () => {
        stopTimer();
        if (Main.sessionMode.currentMode !== 'user' || !_before)
            return;
        const end = GLib.get_monotonic_time() + GIVE_UP_MS * 1000;
        _timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CHECK_MS, () => {
            if (!restoreOrder(GLib.get_monotonic_time() > end))
                return GLib.SOURCE_CONTINUE;
            _timer = 0;
            return GLib.SOURCE_REMOVE;
        });
    });
}

export function disableStyleOrder() {
    stopTimer();
    if (_signal)
        Main.sessionMode.disconnect(_signal);
    _signal = 0;
    if (_origPushMode)
        Main.sessionMode.pushMode = _origPushMode;
    _origPushMode = null;
    _before = null;
}
