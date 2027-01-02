/* The six clock fonts of macOS (System Settings > Wallpaper > Clock Appearance).
 * The same list is drawn by tahoe_lock_clock() in gnome-control-center-overlay. */
import PangoCairo from 'gi://PangoCairo';

const FONTS = {
    display: { families: ['Default Display'] },
    rounded: { families: ['Default Rounded'] },
    stencil: { families: ['Default Display'], stencil: true },
    serif: { families: ['New York', 'Noto Serif'], variable: true },
    slab: { families: ['Rockwell', 'Roboto Slab', 'URW Bookman', 'Noto Serif'], heaviest: 600, scale: 1.05 },
    rail: { families: ['Default Display'], rail: true },
};
let installed = null;
function firstInstalled(families) {
    installed ??= new Set(PangoCairo.FontMap.get_default().list_families().map(f => f.get_name()));
    return families.find(name => installed.has(name)) ?? families[0];
}

export const DEFAULT_LOOK = 'display:700:lock';

/** What the settings say, as one word that can also travel to the login screen. */
export function clockLook(settings) {
    const schema = settings?.settings_schema;
    if (!schema?.has_key('clock-font'))
        return DEFAULT_LOOK;
    return [settings.get_string('clock-font'), settings.get_int('clock-weight-level'),
        settings.get_string('show-large-clock')].join(':');
}

export function parseLook(look) {
    const [font, weight, show] = `${look ?? ''}`.split(':');
    const known = FONTS[font] ? [font, weight, show] : DEFAULT_LOOK.split(':');
    const level = Math.round((parseInt(known[1]) || 700) / 100) * 100;
    return {
        ...FONTS[known[0]],
        family: firstInstalled(FONTS[known[0]].families),
        weight: Math.max(100, Math.min(900, level)),
        shown: known[2] !== 'never',
    };
}

/* Where a stencil is cut: lines in a box from the top left of a figure (0,0) to
 * the right end of its base line (1,1). */
export const CUTS = {
    0: [[0.50, -0.1, 0.50, 0.26], [0.50, 0.74, 0.50, 1.1]],
    1: [[0.30, 0.36, 0.62, -0.06]],
    2: [[0.36, 1.02, 0.72, 0.62]],
    3: [[0.56, 0.47, 1.0, 0.47]],
    4: [[0.56, 0.56, 0.56, 0.90]],
    5: [[0.02, 0.40, 0.42, 0.40]],
    6: [[0.50, -0.1, 0.50, 0.26], [0.50, 0.74, 0.50, 1.1]],
    7: [[0.40, 0.25, 1.0, 0.25]],
    8: [[0.50, -0.1, 0.50, 0.24], [0.50, 0.76, 0.50, 1.1]],
    9: [[0.50, -0.1, 0.50, 0.26], [0.50, 0.74, 0.50, 1.1]],
};
