import AccountsService from 'gi://AccountsService';
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import { GlassCapsules } from './glassText.js';
import { getEnterPasswordText, getNoPasswordHintText } from './mainUtils.js';

const INFO = 2;
// .wack-glass-prompt .login-dialog-prompt-entry in stylesheet.css
const FIELD_WIDTH = 150;

/**
 * The password field of macOS: a small dark capsule and a "?" in a ring next to it.
 *
 * @param {object} authPrompt - GNOME's AuthPrompt
 * @param {object} params
 * @param {Clutter.Actor} params.holder - where the glass goes, at the same origin as the stage
 * @param {Clutter.Actor} params.above - the child of `holder` with the wallpaper
 * @param {Function} params.getWallpaper - see Glass
 * @param {Function} params.getUser - the AccountsService user who logs in
 * @param {Function} params.getHints - whether password hints are on
 * @returns {GlassCapsules | null}
 */
export function dressPrompt(authPrompt, { holder, above, getWallpaper, getUser, getHints }) {
    if (!authPrompt?._passwordEntry || authPrompt._wackGlass)
        return null;
    authPrompt.add_style_class_name('wack-glass-prompt');
    authPrompt._passwordEntry.show_peek_icon = false;

    const help = new St.Button({
        style_class: 'wack-prompt-help',
        label: '?',
        can_focus: false,
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
    });
    const getHint = () => getHints() && getUser()?.get_password_hint?.()?.trim();
    help.connect('clicked', () => {
        authPrompt.setMessage(getHint() || getNoPasswordHintText(), INFO);
        authPrompt._entry.grab_key_focus();
    });
    // macOS also shows it by itself after three wrong passwords
    let wrong = 0;
    authPrompt.connect('failed', () => {
        const hint = ++wrong >= 3 && getHint();
        if (hint)
            authPrompt.setMessage(hint, INFO);
    });

    // it takes the place of the arrow; while the password is checked the spinner shows there
    const arrow = authPrompt._nextButton;
    const well = authPrompt._defaultButtonWell;
    if (arrow && well) {
        well.replace_child(arrow, help);
        if (authPrompt._defaultButtonWellActor === arrow)
            authPrompt._defaultButtonWellActor = help;
        authPrompt._nextButton = help;
        // the field stays in the middle of the screen, the button follows it
        well.x_align = Clutter.ActorAlign.CENTER;
        well.translation_x = FIELD_WIDTH / 2 + 20;
        authPrompt.connect('destroy', () => arrow.destroy());
    }

    // macOS has no way back where there is nobody else to choose
    const back = authPrompt.cancelButton;
    if (back && AccountsService.UserManager.get_default().list_users().length < 2) {
        const hide = () => { back.opacity = 0; back.reactive = false; };
        hide();
        back.connect('notify::reactive', () => back.reactive && hide());
        back.connect('notify::opacity', () => back.opacity && hide());
    }

    const entries = [authPrompt._passwordEntry, authPrompt._textEntry];
    authPrompt._passwordEntry.connect('notify::hint-text', entry => {
        const text = getEnterPasswordText();
        if (entry.hint_text && entry.hint_text !== text)
            entry.hint_text = text;
    });
    for (const entry of entries) {
        entry._wackGlass = true;
        entry.x_align = Clutter.ActorAlign.CENTER;
        entry.y_align = Clutter.ActorAlign.CENTER;
    }

    const glass = new GlassCapsules(
        () => [authPrompt._entry].filter(actor => actor.opacity > 0), getWallpaper);
    holder.insert_child_above(glass, above);
    authPrompt._wackGlass = glass;
    glass.connect('destroy', () => (authPrompt._wackGlass = null));
    authPrompt.connect('destroy', () => glass.destroy());
    return glass;
}
