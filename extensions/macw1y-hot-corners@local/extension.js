import Clutter from 'gi://Clutter';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
const SIZE = 2;
const BUTTONS = Clutter.ModifierType.BUTTON1_MASK | Clutter.ModifierType.BUTTON2_MASK |
    Clutter.ModifierType.BUTTON3_MASK;

function toggleDesktop() {
    // The touchpad extension already moves the windows aside and back.
    const ext = Main.extensionManager.lookup('macw1y-touchpad-gestures@mactheme')?.stateObj;
    const gestures = Object.values(ext ?? {}).find(v => typeof v?._showDesktop === 'function') ?? ext;
    if (gestures?._desktopShown)
        gestures._restoreDesktop();
    else
        gestures?._showDesktop?.();
}

const ACTIONS = {
    'mission-control': () => Main.overview.toggle(),
    'desktop': toggleDesktop,
    'notification-center': () => globalThis._tahoeNCToggle?.(),
    'apps': () => globalThis.toggleMacApplications?.(),
    'lock': () => Main.screenShield?.lock(true),
};

export default class HotCorners extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._settings.connectObject('changed', () => this._rebuild(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this._rebuild(), this);
        this._actors = [];
        this._rebuild();
    }

    _rebuild() {
        this._clear();
        for (const corner of CORNERS) {
            const action = ACTIONS[this._settings.get_string(corner)];
            if (!action)
                continue;
            for (const monitor of Main.layoutManager.monitors) {
                const actor = new Clutter.Actor({
                    name: `macw1y-corner-${corner}`, reactive: true, width: SIZE, height: SIZE,
                    x: corner.endsWith('left') ? monitor.x : monitor.x + monitor.width - SIZE,
                    y: corner.startsWith('top') ? monitor.y : monitor.y + monitor.height - SIZE,
                });
                actor.connect('enter-event', () => {
                    const [, , mods] = global.get_pointer();
                    if (!(mods & BUTTONS) && !Main.sessionMode.isLocked && !monitor.inFullscreen)
                        action();
                    return Clutter.EVENT_PROPAGATE;
                });
                Main.layoutManager.addTopChrome(actor);
                this._actors.push(actor);
            }
        }
    }

    _clear() {
        for (const actor of this._actors)
            actor.destroy();
        this._actors = [];
    }

    disable() {
        this._settings.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._clear();
        this._settings = null;
    }
}
