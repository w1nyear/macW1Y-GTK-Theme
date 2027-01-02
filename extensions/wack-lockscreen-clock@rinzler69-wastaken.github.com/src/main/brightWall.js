import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { getWallpaperBrightness } from './alphaManager.js';
import { setBrightPrompt } from './colorUtils.js';

let latest = 0;

/**
 * Dark text and smoked glass where the wallpaper is too bright for white, as the
 * menu bar of macOS does it.
 *
 * @param {object} wallpaper - see getWallpaperBrightness()
 * @param {Function} getParts - the { dialog, glass } to change, asked once they are needed
 */
export async function adaptToWallpaper(wallpaper, getParts) {
    const turn = ++latest;
    let bright;
    try {
        bright = await getWallpaperBrightness(wallpaper);
    } catch (e) {
        console.warn(`[WACK] brightness of the wallpaper: ${e}`);
        return;
    }
    // a newer wallpaper may have come meanwhile
    if (turn !== latest)
        return;
    const { dialog, glass } = getParts();
    glass?.setBright(bright.clock);
    setClass(dialog, 'wack-bright-prompt', bright.prompt > 0.5);
    setBrightPrompt(bright.prompt > 0.5);
    setClass(Main.panel, 'wack-bright-status', bright.status > 0.5);
}

export function forgetWallpaper() {
    setClass(Main.panel, 'wack-bright-status', false);
}

function setClass(actor, name, on) {
    if (on)
        actor?.add_style_class_name?.(name);
    else
        actor?.remove_style_class_name?.(name);
}
