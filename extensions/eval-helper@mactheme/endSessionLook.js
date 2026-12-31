// The log out / shut down alert as macOS Tahoe lays it out.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as UserWidget from 'resource:///org/gnome/shell/ui/userWidget.js';

// GNOME dialog types: 0 log out, 1 shut down, 2 restart
const RU = {
    0: ['Вы действительно хотите завершить все программы и выйти из системы сейчас?', 'выход из системы произойдёт'],
    1: ['Вы действительно хотите выключить компьютер сейчас?', 'компьютер выключится'],
    2: ['Вы действительно хотите перезагрузить компьютер сейчас?', 'компьютер перезагрузится'],
};
const BUTTON = 'height: 28px; min-height: 28px; border-radius: 999px; margin: 0 3px; padding: 0 10px; ' +
    'border: none; box-shadow: none; font-size: 13px; font-weight: 600; color: #ffffff; ';

const BOX = 'background-color: rgba(62, 62, 64, 0.96) !important; border-radius: 26px !important; ' +
    'border: 1px solid rgba(255, 255, 255, 0.14) !important; box-shadow: 0 16px 45px rgba(0, 0, 0, 0.35) !important; ' +
    'width: 296px; min-width: 280px; max-width: 340px; padding: 20px 18px 14px 18px !important;';

let dialog = null;
let original = null;
let badge = null;

function text(label, style) {
    label.x_align = Clutter.ActorAlign.START;
    label.style = `text-align: left; margin: 0; ${style}`;
    label.clutter_text.set({line_wrap: true, ellipsize: Pango.EllipsizeMode.NONE, line_alignment: Pango.Alignment.LEFT});
}

function paintButtons() {
    // Restart also carries a hidden "Boot Options" button after the confirm one
    const buttons = dialog.buttonLayout.get_children().filter(b => b !== dialog._rebootButtonAlt);
    buttons.forEach((button, i) => {
        const blue = i === buttons.length - 1;
        button.style = BUTTON + (blue ? 'background-color: #0a7aff;' : 'background-color: rgba(255, 255, 255, 0.16);');
    });
}

function addBadge() {
    badge?.destroy();
    badge = new St.Bin({x_align: Clutter.ActorAlign.START, style: 'margin-bottom: 16px;'});
    if (dialog._type === 0) {
        const avatar = new UserWidget.Avatar(dialog._user, {iconSize: 60});
        avatar.update();
        badge.child = avatar;
    } else {
        badge.child = new St.Icon({
            icon_name: 'system-shutdown-symbolic', icon_size: 34,
            style: 'width: 60px; height: 60px; border-radius: 999px; color: #ffffff; background-color: rgba(255, 255, 255, 0.18);',
        });
    }
    badge.connect('destroy', () => (badge = null));
    dialog.contentLayout.insert_child_at_index(badge, 0);
}

function apply() {
    const content = dialog._messageDialogContent;
    const words = RU[dialog._type];
    if (words && GLib.get_language_names()[0].startsWith('ru')) {
        content.title = words[0];
        const left = Math.max(0, Math.round(dialog._secondsLeft / 10) * 10 || dialog._totalSecondsToStayOpen);
        content.description = `Если ничего не делать, ${words[1]} автоматически через ${left} с.`;
    }
    if (!badge || badge._type !== dialog._type) {
        addBadge();
        badge._type = dialog._type;
    }
    content.style = 'spacing: 10px; margin: 0 0 6px 0;';
    content.x_align = Clutter.ActorAlign.FILL;
    text(content._title, 'font-size: 13px; font-weight: 700; color: #ffffff;');
    text(content._description, 'font-size: 13px; color: rgba(255, 255, 255, 0.85);');
    paintButtons();
    dialog.dialogLayout._dialog.style = globalThis._macAlertStyle?.(dialog, false) ?? BOX;
}

export function install() {
    dialog = Main.endSessionDialog;
    if (!dialog || original)
        return;
    original = dialog._sync;
    dialog._sync = function (...args) {
        original.apply(this, args);
        if (this.visible || this.state !== 1) {
            try {
                apply();
            } catch (e) {
                console.error(`[end-session] ${e.message}`);
            }
        }
    };
}

export function uninstall() {
    if (dialog && original)
        dialog._sync = original;
    badge?.destroy();
    badge = null;
    dialog = null;
    original = null;
}
