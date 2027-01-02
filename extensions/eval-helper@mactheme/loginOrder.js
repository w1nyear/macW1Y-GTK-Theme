// SPDX-License-Identifier: GPL-3.0-or-later
// The order in which the extensions start at login.
// 1. What the desktop shows comes first, and the desktop appears when it is complete.
//    Everything that is not seen there starts right after the animation.
// 2. While the shell loads its extensions one after another it does not answer any window:
//    the requests of the programs have a lower priority than the loading, and for two
//    seconds nothing that starts with the session gets further than its first question.
//    So the shell takes a breath between two extensions. The desktop icons are a program
//    too; they start first, to be ready when the desktop appears.
// 3. The manager keeps its usual list all the same. When the screen is locked it switches
//    the extensions off from the end of that list and restarts everything that stands
//    behind them: with the lock screen at the end, it would be built ten times over.
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const ICONS = 'ding@rastersoft.com';
// Lock screen, gestures, effects, and the contents of closed menus
const LATER = new Set([
    'wack-lockscreen-clock@rinzler69-wastaken.github.com',
    'compiz-alike-magic-lamp-effect@hermes83.github.com',
    'macw1y-hot-corners@local',
    'macw1y-touchpad-gestures@mactheme',
    'quick-settings-scroll@diskmth.fr',
    'volume-percentage-quick-settings@imdarktom',
    'wifi-hotspot-quick-settings@aryan10.github.io',
    'overview-previews@local',
    'workspace-no-gap@local',
    'launch-new-instance@gnome-shell-extensions.gcampax.github.com',
]);
// Requests of windows have priority 1, painting comes long after that
const AFTER_WINDOWS = 2;
const LONGEST_WAIT_MS = 8000;
// ExtensionState.INITIALIZED; before its turn an extension has no state at all
const INITIALIZED = 6;
// ExtensionState.DEACTIVATING and ACTIVATING
const CHANGING = new Set([7, 8]);

let _waiting = null;
let _timer = 0;
let _usual = [];

const breathe = () => new Promise(resolve => GLib.idle_add(AFTER_WINDOWS, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));

// Puts the started extensions where they would be without this file; the others stay
async function restoreOrder() {
    const manager = Main.extensionManager;
    // While the screen is being locked the manager counts on the places in the list
    while ([...manager._extensions.values()].some(extension => CHANGING.has(extension.state))) {
        // eslint-disable-next-line no-await-in-loop
        await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        }));
    }
    const order = manager._extensionOrder;
    const places = new Map(_usual.map((uuid, i) => [uuid, i]));
    const sorted = order.filter(uuid => places.has(uuid))
        .sort((a, b) => places.get(a) - places.get(b));
    order.forEach((uuid, i) => {
        if (places.has(uuid))
            order[i] = sorted.shift();
    });
}

function unwrap() {
    delete Main.extensionManager.loadExtension;
    delete Main.extensionManager._callExtensionEnable;
    Main.layoutManager._macExtensionsLoading = false;
}

async function startTheRest() {
    const manager = Main.extensionManager;
    const rest = _waiting ?? [];
    _waiting = null;
    unwrap();
    await restoreOrder();
    for (const extension of rest) {
        // eslint-disable-next-line no-await-in-loop
        await breathe();
        // It may have been switched on, off or removed in the meantime
        if (manager.lookup(extension.uuid) === extension &&
            (extension.state ?? INITIALIZED) === INITIALIZED) {
            // eslint-disable-next-line no-await-in-loop
            await manager.loadExtension(extension).catch(e =>
                console.error(`[EvalHelper] ${extension.uuid}: ${e.message}`));
            // eslint-disable-next-line no-await-in-loop
            await restoreOrder();
        }
    }
    _usual = [];
}

export function enableLoginOrder() {
    const manager = Main.extensionManager;
    const layout = Main.layoutManager;
    const login = layout._startingUp || layout._macStartupRevealActive;
    // Without the promise nobody would say when the loading is over (older GNOME)
    if (_waiting || !login || Main.sessionMode.isGreeter ||
        !manager._callExtensionEnable || !manager._initializationPromise)
        return;
    _waiting = [];
    _usual = [];
    layout._macExtensionsLoading = true;

    const icons = manager.lookup(ICONS);
    let iconsStarted = !icons || !manager._enabledExtensions.includes(ICONS);
    let iconsTurn = iconsStarted;
    manager.loadExtension = async function (extension) {
        const load = Object.getPrototypeOf(this).loadExtension;
        _usual.push(extension.uuid);
        if (!iconsStarted) {
            iconsStarted = true;
            await load.call(this, icons);
        }
        if (extension === icons && !iconsTurn) {
            iconsTurn = true;
            return;
        }
        if (this._enabledExtensions.includes(extension.uuid)) {
            if (_waiting && LATER.has(extension.uuid)) {
                _waiting.push(extension);
                return;
            }
            await breathe();
        }
        await load.call(this, extension);
    };
    // When all are loaded the manager goes over the list once more
    manager._callExtensionEnable = async function (uuid, ...args) {
        if (!_waiting?.some(extension => extension.uuid === uuid))
            await Object.getPrototypeOf(this)._callExtensionEnable.call(this, uuid, ...args);
    };
    manager._initializationPromise.finally(() => (layout._macExtensionsLoading = false));

    const until = GLib.get_monotonic_time() + LONGEST_WAIT_MS * 1000;
    _timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
        const busy = layout._macExtensionsLoading || layout._startingUp || layout._macStartupRevealActive;
        if (busy && GLib.get_monotonic_time() < until && Main.sessionMode.currentMode !== 'unlock-dialog')
            return GLib.SOURCE_CONTINUE;
        _timer = 0;
        startTheRest().catch(logError);
        return GLib.SOURCE_REMOVE;
    });
}

export function disableLoginOrder() {
    if (_timer)
        GLib.source_remove(_timer);
    _timer = 0;
    if (_waiting)
        startTheRest().catch(logError);
}
