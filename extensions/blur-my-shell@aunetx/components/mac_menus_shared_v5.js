import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import NM from 'gi://NM';
import GnomeBluetooth from 'gi://GnomeBluetooth?version=3.0';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Util from 'resource:///org/gnome/shell/misc/util.js';
import { t, tf } from './mac_i18n.js';

const ACCENT_COLOR_MAP = {
    'blue': '#3579f7',
    'teal': '#30b0c7',
    'green': '#78b956',
    'yellow': '#f6c844',
    'orange': '#e9893a',
    'red': '#ec5f5d',
    'pink': '#e45c9c',
    'purple': '#9a54a3',
    'slate': '#8c8b8c',
    'brown': '#a27447',
};

export function getSystemAccentColor() {
    try {
        const settings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
        const name = settings.get_string('accent-color');
        return ACCENT_COLOR_MAP[name] || ACCENT_COLOR_MAP['blue'];
    } catch (_e) {
        return ACCENT_COLOR_MAP['blue'];
    }
}

export function getBluetoothDeviceIcon(icon, name) {
    icon = (icon || '').toLowerCase();
    name = (name || '').toLowerCase();
    if (icon.includes('headset') || name.includes('headset') || icon.includes('headphones') || name.includes('headphone') || name.includes('airpods') || name.includes('buds')) {
        return 'audio-headphones-symbolic';
    }
    if (icon.includes('audio') || icon.includes('sound') || name.includes('speaker') || name.includes('soundbar') || name.includes('audio')) {
        return 'audio-speakers-symbolic';
    }
    if (icon.includes('phone') || name.includes('iphone') || name.includes('phone') || name.includes('galaxy') || name.includes('pixel')) {
        return 'phone-symbolic';
    }
    if (icon.includes('mouse') || name.includes('mouse') || name.includes('trackpad')) {
        return 'input-mouse-symbolic';
    }
    if (icon.includes('keyboard') || name.includes('keyboard') || name.includes('keychron')) {
        return 'input-keyboard-symbolic';
    }
    if (icon.includes('gaming') || icon.includes('gamepad') || name.includes('playstation') || name.includes('dualshock') || name.includes('dualsense') || name.includes('xbox') || name.includes('controller')) {
        return 'input-gaming-symbolic';
    }
    return 'bluetooth-active-symbolic';
}

export function createCircleBadge(iconName, isActive = false, iconSize = 14) {
    const accent = getSystemAccentColor();
    const badge = new St.Widget({
        layout_manager: new Clutter.BinLayout(),
        style_class: isActive ? 'mac-menu-circle-badge-accent mac-cc-pill-icon-btn' : 'mac-menu-circle-badge mac-cc-pill-icon-btn',
        style: isActive ? `background-color: ${accent} !important; width: 26px !important; height: 26px !important; min-width: 26px !important; min-height: 26px !important; border-radius: 13px !important; margin-right: 10px !important;` : 'background-color: rgba(255, 255, 255, 0.15) !important; width: 26px !important; height: 26px !important; min-width: 26px !important; min-height: 26px !important; border-radius: 13px !important; margin-right: 10px !important;',
        y_align: Clutter.ActorAlign.CENTER,
    });
    const icon = new St.Icon({
        icon_name: iconName,
        icon_size: iconSize,
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
        x_expand: true,
        y_expand: true,
    });
    if (isActive) {
        icon.style = 'color: #ffffff !important;';
    } else {
        icon.style = 'color: #ffffff !important;';
    }
    badge.add_child(icon);
    return badge;
}

function _stripOrnament(item) {
    if (!item) return;
    for (const prop of ['_ornamentLabel', '_ornamentIcon']) {
        if (item[prop]) {
            try { item.remove_child(item[prop]); } catch (_) {}
            try { item[prop].destroy(); } catch (_) {}
            item[prop] = null;
        }
    }
}

export function setupMacMenuItem(item) {
    if (!item) return;
    item.can_focus = false;
    item.reactive = true;
    item.track_hover = true;
    item.x_expand = true;
    item.x_align = Clutter.ActorAlign.FILL;

    _stripOrnament(item);

    const updateVisuals = () => {
        const bg = item.hover ? 'rgba(255, 255, 255, 0.14)' : 'transparent';
        item.style = `padding: 5px 6px !important; margin: 1px 0px !important; border-radius: 10px !important; background-color: ${bg} !important; background: ${bg} !important; transition-duration: 100ms !important;`;
    };
    item.connectObject('notify::hover', updateVisuals, item);
    updateVisuals();
}

export function createMacSectionHeader(title) {
    const item = new PopupMenu.PopupBaseMenuItem({
        reactive: false,
        can_focus: false,
    });
    item.style = 'margin: 6px 0px 2px 0px !important; padding: 4px 6px 2px 6px !important; min-height: 18px !important; background: transparent !important;';
    item.x_expand = true;
    item.x_align = Clutter.ActorAlign.FILL;
    _stripOrnament(item);
    const label = new St.Label({
        text: title.toUpperCase(),
        style_class: 'mac-menu-section-label',
        style: 'font-size: 11px !important; font-weight: 600 !important; color: rgba(255, 255, 255, 0.45) !important; text-transform: uppercase !important; letter-spacing: 0.3px !important; padding: 0 !important; margin: 0 !important;',
        y_align: Clutter.ActorAlign.CENTER,
    });
    item.add_child(label);
    return item;
}

export function createMacStatusText(text) {
    const item = new PopupMenu.PopupBaseMenuItem({
        reactive: false,
        can_focus: false,
    });
    item.style = 'margin: 2px 0px !important; padding: 6px 6px !important; min-height: 20px !important; background: transparent !important;';
    item.x_expand = true;
    item.x_align = Clutter.ActorAlign.FILL;
    _stripOrnament(item);
    const label = new St.Label({
        text: text,
        style_class: 'mac-menu-status-text',
        style: 'font-size: 12px !important; font-weight: 400 !important; color: rgba(255, 255, 255, 0.45) !important; padding: 0 !important; margin: 0 !important;',
        y_align: Clutter.ActorAlign.CENTER,
    });
    item.add_child(label);
    return item;
}

export function createMacSeparator() {
    const sep = new PopupMenu.PopupBaseMenuItem({
        reactive: false,
        can_focus: false,
    });
    _stripOrnament(sep);
    sep.style = 'min-height: 1px !important; height: 1px !important; padding: 0 !important; margin: 5px 6px !important; background: transparent !important;';
    sep.x_expand = true;
    sep.x_align = Clutter.ActorAlign.FILL;
    const line = new St.Widget({
        style: 'height: 1px !important; min-height: 1px !important; background-color: rgba(255, 255, 255, 0.14) !important;',
        x_expand: true,
    });
    sep.add_child(line);
    return sep;
}

export function createMacFooterButton(label, onClick, isControlCenter = false) {
    if (isControlCenter) {
        const btn = new St.Button({
            label: label,
            style_class: 'mac-cc-footer-btn',
            reactive: true,
            can_focus: true,
            track_hover: true,
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            style: 'margin-top: 10px; margin-bottom: 2px; padding: 7px 12px; border-radius: 8px; background-color: rgba(255, 255, 255, 0.08); color: rgba(255, 255, 255, 0.90); font-size: 12px; font-weight: 500; text-align: center;',
        });
        btn.connect('clicked', () => { if (onClick) onClick(); });
        btn.connect('button-press-event', () => {
            if (onClick) onClick();
            return Clutter.EVENT_STOP;
        });
        const updateBtnHover = () => {
            btn.style = btn.hover
                ? 'margin-top: 10px; margin-bottom: 2px; padding: 7px 12px; border-radius: 8px; background-color: rgba(255, 255, 255, 0.16); color: #ffffff; font-size: 12px; font-weight: 500; text-align: center;'
                : 'margin-top: 10px; margin-bottom: 2px; padding: 7px 12px; border-radius: 8px; background-color: rgba(255, 255, 255, 0.08); color: rgba(255, 255, 255, 0.90); font-size: 12px; font-weight: 500; text-align: center;';
        };
        btn.connect('notify::hover', updateBtnHover);
        return btn;
    }

    const item = new PopupMenu.PopupMenuItem(label, { style_class: 'mac-menu-footer-button' });
    setupMacMenuItem(item);
    item.connect('activate', () => {
        if (onClick) onClick();
    });
    return item;
}

export function createMacToggleSwitch(initialState, onToggle) {
    let state = Boolean(initialState);
    const accent = getSystemAccentColor();
    const TRACK_W = 48;
    const TRACK_H = 24;
    const THUMB_W = 28;
    const THUMB_H = 18;
    const TRAVEL = TRACK_W - THUMB_W - 6; // 14px

    const switchBtn = new St.Widget({
        style_class: 'mac-cc-switch-btn',
        style: `width: ${TRACK_W}px !important; height: ${TRACK_H}px !important; padding: 0 !important; margin: 0 !important; background: transparent !important; border: none !important; box-shadow: none !important;`,
        reactive: true,
        can_focus: true,
        clip_to_allocation: false,
        x_align: Clutter.ActorAlign.END,
        y_align: Clutter.ActorAlign.CENTER,
    });

    const track = new St.Widget({
        style_class: 'mac-cc-switch-track',
        style: `width: ${TRACK_W}px !important; height: ${TRACK_H}px !important; border-radius: ${TRACK_H / 2}px !important; background-color: ${state ? accent : 'rgba(255, 255, 255, 0.22)'} !important;`,
        clip_to_allocation: false,
        width: TRACK_W,
        height: TRACK_H,
    });
    switchBtn.add_child(track);

    const thumb = new St.Widget({
        style_class: 'mac-cc-switch-thumb',
        style: `width: ${THUMB_W}px !important; height: ${THUMB_H}px !important; border-radius: ${THUMB_H / 2}px !important; background-color: #ffffff !important; box-shadow: none !important;`,
        x: 3,
        y: 3,
        width: THUMB_W,
        height: THUMB_H,
        translation_x: state ? TRAVEL : 0,
    });
    thumb.set_pivot_point(0.5, 0.5);
    track.add_child(thumb);

    const glassThumb = new St.Widget({
        style_class: 'mac-cc-switch-glass-thumb',
        style: 'width: 38px !important; height: 26px !important; border-radius: 13px !important; background-color: rgba(255, 255, 255, 0.10) !important; border: none !important; box-shadow: none !important;',
        x: -2,
        y: -1,
        width: 38,
        height: 26,
        opacity: 0,
        scale_x: 0.72,
        scale_y: 0.68,
        translation_x: state ? TRAVEL : 0,
    });
    glassThumb.set_pivot_point(0.5, 0.5);
    try {
        glassThumb.add_effect(new Shell.BlurEffect({
            mode: Shell.BlurMode.BACKGROUND,
            radius: 6,
            brightness: 1.04,
        }));
    } catch (_) {}
    try {
        if (!globalThis.__macSwitchGlassShaderClass) {
            const fragSrc = `
                uniform sampler2D tex;
                float sdCap(vec2 p, vec2 b, float r) {
                    vec2 q = abs(p) - b + vec2(r);
                    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
                }
                vec2 sdCapDir(vec2 p, vec2 b, float r) {
                    vec2 q = abs(p) - b + vec2(r);
                    vec2 s = vec2(p.x < 0.0 ? -1.0 : 1.0, p.y < 0.0 ? -1.0 : 1.0);
                    if (q.x > 0.0 && q.y > 0.0) return normalize(q) * s;
                    return (q.x > q.y) ? vec2(s.x, 0.0) : vec2(0.0, s.y);
                }
                void main() {
                    vec2 uv = cogl_tex_coord_in[0].st;
                    vec2 res = vec2(38.0, 26.0);
                    vec2 px = uv * res;
                    vec2 b = res * 0.5 - vec2(1.0);
                    float r = min(b.x, b.y);
                    vec2 p = px - res * 0.5;
                    float d = sdCap(p, b, r);
                    float mask = 1.0 - smoothstep(-1.0, 1.0, d);
                    if (mask <= 0.001) discard;
                    vec2 n2d = sdCapDir(p, b, r);
                    float bevelW = 10.0;
                    float depth = clamp(-d / bevelW, 0.0, 1.0);
                    float u = 1.0 - depth;
                    float slope = pow(u, 2.4) * 0.88;
                    vec3 normal = vec3(n2d * sin(slope), cos(slope));
                    vec3 refr = refract(vec3(0.0, 0.0, -1.0), normal, 1.0 / 1.48);
                    vec2 disp = (refr.xy / max(-refr.z, 0.18)) * 0.22 * smoothstep(0.0, 2.2, -d);
                    vec2 ruv = clamp(uv + disp, vec2(0.001), vec2(0.999));
                    vec2 chOff = n2d * 0.035 * smoothstep(0.0, 2.2, -d);
                    float rC = texture2D(tex, clamp(ruv + chOff, vec2(0.001), vec2(0.999))).r;
                    vec4 gC  = texture2D(tex, ruv);
                    float bC = texture2D(tex, clamp(ruv - chOff, vec2(0.001), vec2(0.999))).b;
                    vec3 col = mix(vec3(rC, gC.g, bC), vec3(1.0), 0.10);
                    float rimBand = smoothstep(0.0, 1.2, -d) * (1.0 - smoothstep(1.2, 2.8, -d));
                    vec2 lightDir = normalize(vec2(-0.35, -0.94));
                    float dirRim = pow(max(0.0, dot(n2d, lightDir)), 1.6) * 0.65 + pow(max(0.0, dot(n2d, -lightDir)), 2.2) * 0.35;
                    float fresnel = pow(u, 3.0) * 0.22;
                    col += vec3(1.0) * (rimBand * (0.28 + dirRim * 0.55) + fresnel);
                    float a = max(gC.a, 0.22) * mask;
                    cogl_color_out = vec4(col * a, a) * cogl_color_in;
                }
            `;
            globalThis.__macSwitchGlassShaderClass = GObject.registerClass(
                class MacSwitchGlassEffect extends Clutter.ShaderEffect {
                    constructor() {
                        super();
                        this.set_shader_source(fragSrc);
                    }
                }
            );
        }
        glassThumb.add_effect(new globalThis.__macSwitchGlassShaderClass());
    } catch (_) {}
    track.add_child(glassThumb);

    let animTimerId = 0;
    const clearAnimTimer = () => {
        if (animTimerId) {
            try { GLib.source_remove(animTimerId); } catch (_) {}
            animTimerId = 0;
        }
    };

    const applyTrackColor = (on) => {
        const curAccent = getSystemAccentColor();
        track.style = `width: ${TRACK_W}px !important; height: ${TRACK_H}px !important; border-radius: ${TRACK_H / 2}px !important; background-color: ${on ? curAccent : 'rgba(255, 255, 255, 0.22)'} !important;`;
    };

    const morphToGlass = () => {
        thumb.remove_all_transitions();
        glassThumb.remove_all_transitions();
        thumb.ease({
            opacity: 0,
            scale_x: 1.15,
            scale_y: 1.15,
            duration: 90,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
        glassThumb.ease({
            opacity: 255,
            scale_x: 1.0,
            scale_y: 1.0,
            duration: 110,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
    };

    const morphToWhite = (targetTx) => {
        thumb.remove_all_transitions();
        glassThumb.remove_all_transitions();
        thumb.ease({
            translation_x: targetTx,
            opacity: 255,
            scale_x: 1.0,
            scale_y: 1.0,
            duration: 140,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
        glassThumb.ease({
            translation_x: targetTx,
            opacity: 0,
            scale_x: 0.72,
            scale_y: 0.68,
            duration: 130,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
    };

    const updateVisuals = (newState, animate = true) => {
        clearAnimTimer();
        state = Boolean(newState);
        const targetTx = state ? TRAVEL : 0;
        applyTrackColor(state);

        if (!animate) {
            thumb.remove_all_transitions();
            glassThumb.remove_all_transitions();
            thumb.translation_x = targetTx;
            thumb.opacity = 255;
            thumb.scale_x = 1.0;
            thumb.scale_y = 1.0;
            glassThumb.translation_x = targetTx;
            glassThumb.opacity = 0;
            glassThumb.scale_x = 0.72;
            glassThumb.scale_y = 0.68;
            return;
        }

        morphToGlass();
        animTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 75, () => {
            animTimerId = 0;
            thumb.ease({
                translation_x: targetTx,
                duration: 170,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
            glassThumb.ease({
                translation_x: targetTx,
                duration: 170,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
            animTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 145, () => {
                animTimerId = 0;
                morphToWhite(targetTx);
                return GLib.SOURCE_REMOVE;
            });
            return GLib.SOURCE_REMOVE;
        });
    };

    let dragState = null;
    switchBtn.connect('button-press-event', (_a, ev) => {
        if (ev.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
        clearAnimTimer();
        const [sx] = ev.get_coords();
        const startTx = state ? TRAVEL : 0;
        dragState = { sx, startTx, curTx: startTx, dragged: false };
        morphToGlass();

        const motionId = global.stage.connect('motion-event', (_st, mev) => {
            if (!dragState) return Clutter.EVENT_PROPAGATE;
            const [cx] = mev.get_coords();
            const dx = cx - dragState.sx;
            if (Math.abs(dx) > 3) dragState.dragged = true;
            const tx = Math.max(0, Math.min(TRAVEL, dragState.startTx + dx));
            dragState.curTx = tx;
            thumb.translation_x = tx;
            glassThumb.translation_x = tx;
            applyTrackColor(tx >= TRAVEL * 0.5);
            return Clutter.EVENT_PROPAGATE;
        });

        const releaseId = global.stage.connect('button-release-event', () => {
            try { global.stage.disconnect(motionId); } catch (_) {}
            try { global.stage.disconnect(releaseId); } catch (_) {}
            if (!dragState) return Clutter.EVENT_PROPAGATE;
            const ds = dragState;
            dragState = null;

            const nextState = ds.dragged ? (ds.curTx >= TRAVEL * 0.5) : !state;
            if (ds.dragged) {
                state = nextState;
                applyTrackColor(state);
                morphToWhite(state ? TRAVEL : 0);
            } else {
                updateVisuals(nextState, true);
            }
            if (onToggle) onToggle(state);
            return Clutter.EVENT_STOP;
        });

        return Clutter.EVENT_STOP;
    });

    switchBtn.connect('destroy', () => clearAnimTimer());

    return {
        actor: switchBtn,
        getState: () => state,
        setState: (val, animate = false) => {
            updateVisuals(Boolean(val), animate);
        },
    };
}

function addItemToContainer(container, item) {
    if (typeof container.addMenuItem === 'function') {
        container.addMenuItem(item);
    } else if (typeof container.add_child === 'function') {
        container.add_child(item);
    }
}




export function populateUniversalWifiContent(container, options = {}) {
    const {
        nmClient,
        wifiDevice,
        isEnabled,
        onToggle,
        isControlCenter = false,
        onBack = null,
        onClose = null,
        onOpenSettings = null,
    } = options;

    const activeAp = wifiDevice?.get_active_access_point();
    const activeSsid = activeAp?.get_ssid() ? NM.utils_ssid_to_utf8(activeAp.get_ssid().get_data()) : null;


    const headerItem = new PopupMenu.PopupBaseMenuItem({
        reactive: false,
        can_focus: false,
        style_class: 'mac-menu-header-row',
    });
    _stripOrnament(headerItem);
    headerItem.style = 'padding: 2px 6px 4px 6px !important; margin: 0 !important; min-height: 26px !important; background: transparent !important;';
    headerItem.x_expand = true;
    headerItem.x_align = Clutter.ActorAlign.FILL;

    const headerBox = new St.BoxLayout({
        orientation: Clutter.Orientation.HORIZONTAL,
        y_align: Clutter.ActorAlign.CENTER,
        x_expand: true,
    });
    headerItem.add_child(headerBox);

    if (isControlCenter) {

        const leftSlot = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            y_align: Clutter.ActorAlign.CENTER,
            x_align: Clutter.ActorAlign.START,
            style: 'width: 82px; min-width: 82px; max-width: 82px;',
        });
        const backBtn = new St.Button({
            style_class: 'mac-cc-back-btn',
            label: t('back', '◀ Назад'),
            reactive: true,
            can_focus: true,
            track_hover: true,
            style: 'font-size: 12px !important; font-weight: 600 !important; color: rgba(255, 255, 255, 0.85) !important; padding: 4px 8px !important; border-radius: 9999px !important; background-color: rgba(255, 255, 255, 0.12) !important;',
        });
        const updateBackHover = () => {
            backBtn.style = backBtn.hover
                ? 'font-size: 12px !important; font-weight: 600 !important; color: #ffffff !important; padding: 4px 8px !important; border-radius: 9999px !important; background-color: rgba(255, 255, 255, 0.22) !important;'
                : 'font-size: 12px !important; font-weight: 600 !important; color: rgba(255, 255, 255, 0.85) !important; padding: 4px 8px !important; border-radius: 9999px !important; background-color: rgba(255, 255, 255, 0.12) !important;';
        };
        backBtn.connect('notify::hover', updateBackHover);
        backBtn.connect('clicked', () => { if (onBack) onBack(); });
        backBtn.connect('button-press-event', () => {
            if (onBack) onBack();
            return Clutter.EVENT_STOP;
        });
        leftSlot.add_child(backBtn);
        headerBox.add_child(leftSlot);


        const titleLbl = new St.Label({
            text: 'Wi-Fi',
            style_class: 'mac-menu-header-title',
            style: 'font-size: 14px !important; font-weight: 700 !important; color: #ffffff !important; text-align: center !important;',
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        headerBox.add_child(titleLbl);


        const rightSlot = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            y_align: Clutter.ActorAlign.CENTER,
            x_align: Clutter.ActorAlign.END,
            style: 'width: 82px; min-width: 82px; max-width: 82px;',
        });
        const sw = createMacToggleSwitch(isEnabled, onToggle);
        rightSlot.add_child(sw.actor);
        headerBox.add_child(rightSlot);
    } else {

        const titleLbl = new St.Label({
            text: 'Wi-Fi',
            style_class: 'mac-menu-header-title',
            style: 'font-size: 13px !important; font-weight: 700 !important; color: #ffffff !important;',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        headerBox.add_child(titleLbl);

        const sw = createMacToggleSwitch(isEnabled, onToggle);
        headerBox.add_child(sw.actor);
    }

    addItemToContainer(container, headerItem);
    addItemToContainer(container, createMacSeparator());


    if (isEnabled && wifiDevice) {

        if (activeSsid) {
            const knownHeader = createMacSectionHeader(t('known_network', 'Відома мережа'));
            addItemToContainer(container, knownHeader);

            const activeItem = new PopupMenu.PopupBaseMenuItem({
                reactive: true,
                can_focus: false,
                style_class: 'mac-menu-item-row mac-menu-item-active',
            });
            setupMacMenuItem(activeItem);

            const badgeBox = createCircleBadge('network-wireless-signal-excellent-symbolic', true, 14);
            activeItem.add_child(badgeBox);

            const nameLbl = new St.Label({
                text: activeSsid,
                style_class: 'mac-menu-item-title',
                style: 'font-size: 13px; font-weight: 600; color: #ffffff;',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            activeItem.add_child(nameLbl);

            if (activeAp && (activeAp.get_flags() !== 0 || activeAp.get_wpa_flags() !== 0 || activeAp.get_rsn_flags() !== 0)) {
                const lockIcon = new St.Icon({
                    icon_name: 'channel-secure-symbolic',
                    icon_size: 12,
                    style: 'color: rgba(255, 255, 255, 0.45); margin-right: 8px;',
                    y_align: Clutter.ActorAlign.CENTER,
                });
                activeItem.add_child(lockIcon);
            }

            activeItem.connect('activate', () => {
                if (onClose) onClose();
                if (onOpenSettings) onOpenSettings('wifi');
            });
            activeItem.connect('button-press-event', () => {
                if (onClose) onClose();
                if (onOpenSettings) onOpenSettings('wifi');
                return Clutter.EVENT_STOP;
            });

            addItemToContainer(container, activeItem);
            addItemToContainer(container, createMacSeparator());
        }


        const otherHeader = createMacSectionHeader(t('other_networks', 'Інші мережі'));
        addItemToContainer(container, otherHeader);

        const aps = wifiDevice.get_access_points() || [];
        const apMap = new Map();
        for (const ap of aps) {
            const ssidBytes = ap.get_ssid();
            if (!ssidBytes) continue;
            const ssid = NM.utils_ssid_to_utf8(ssidBytes.get_data());
            if (!ssid || ssid.trim() === '' || ssid === activeSsid) continue;
            if (!apMap.has(ssid) || apMap.get(ssid).strength < ap.get_strength()) {
                apMap.set(ssid, {
                    ssid,
                    ap,
                    strength: ap.get_strength(),
                    isSecure: ap.get_flags() !== 0 || ap.get_wpa_flags() !== 0 || ap.get_rsn_flags() !== 0,
                });
            }
        }

        const sortedAps = Array.from(apMap.values()).sort((a, b) => b.strength - a.strength);

        if (sortedAps.length === 0) {
            const noAps = createMacStatusText(t('no_networks_found', 'Мереж не знайдено'));
            addItemToContainer(container, noAps);
        } else {
            for (const info of sortedAps.slice(0, 6)) {
                const apItem = new PopupMenu.PopupBaseMenuItem({
                    reactive: true,
                    can_focus: false,
                    style_class: 'mac-menu-item-row',
                });
                setupMacMenuItem(apItem);

                let strengthIcon = 'network-wireless-signal-excellent-symbolic';
                if (info.strength <= 25) strengthIcon = 'network-wireless-signal-weak-symbolic';
                else if (info.strength <= 50) strengthIcon = 'network-wireless-signal-ok-symbolic';
                else if (info.strength <= 75) strengthIcon = 'network-wireless-signal-good-symbolic';

                const badgeBox = createCircleBadge(strengthIcon, false, 13);
                apItem.add_child(badgeBox);

                const label = new St.Label({
                    text: info.ssid,
                    style_class: 'mac-menu-item-title',
                    style: 'font-size: 13px; font-weight: 500; color: #ffffff;',
                    x_expand: true,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                apItem.add_child(label);

                if (info.isSecure) {
                    const lockIcon = new St.Icon({
                        icon_name: 'channel-secure-symbolic',
                        icon_size: 12,
                        style: 'color: rgba(255, 255, 255, 0.45);',
                        y_align: Clutter.ActorAlign.CENTER,
                    });
                    apItem.add_child(lockIcon);
                }

                const connectNetwork = () => {
                    if (onClose) onClose();
                    const connections = nmClient?.get_connections() || [];
                    const conn = connections.find(c => {
                        const s = c.get_setting_wireless();
                        if (!s) return false;
                        const s_ssid = s.get_ssid();
                        return s_ssid && NM.utils_ssid_to_utf8(s_ssid.get_data()) === info.ssid;
                    });
                    if (conn) {
                        nmClient.activate_connection_async(conn, wifiDevice, null, null, null);
                    } else {
                        Util.spawnCommandLine(`nmcli device wifi connect "${info.ssid}"`);
                    }
                };

                apItem.connect('activate', connectNetwork);
                apItem.connect('button-press-event', () => {
                    connectNetwork();
                    return Clutter.EVENT_STOP;
                });

                addItemToContainer(container, apItem);
            }
        }
    }

    addItemToContainer(container, createMacSeparator());


    const settingsItem = createMacFooterButton(t('wifi_settings', 'Параметри Wi-Fi...'), () => {
        if (onClose) onClose();
        if (onOpenSettings) onOpenSettings('wifi');
    }, isControlCenter);
    addItemToContainer(container, settingsItem);
}




export function populateUniversalBluetoothContent(container, options = {}) {
    const {
        btClient,
        isPowered,
        onToggle,
        isControlCenter = false,
        onBack = null,
        onClose = null,
        onOpenSettings = null,
    } = options;


    const headerItem = new PopupMenu.PopupBaseMenuItem({
        reactive: false,
        can_focus: false,
        style_class: 'mac-menu-header-row',
    });
    _stripOrnament(headerItem);
    headerItem.style = 'padding: 2px 6px 4px 6px !important; margin: 0 !important; min-height: 26px !important; background: transparent !important;';
    headerItem.x_expand = true;
    headerItem.x_align = Clutter.ActorAlign.FILL;

    const headerBox = new St.BoxLayout({
        orientation: Clutter.Orientation.HORIZONTAL,
        y_align: Clutter.ActorAlign.CENTER,
        x_expand: true,
    });
    headerItem.add_child(headerBox);

    if (isControlCenter) {

        const leftSlot = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            y_align: Clutter.ActorAlign.CENTER,
            x_align: Clutter.ActorAlign.START,
            style: 'width: 82px; min-width: 82px; max-width: 82px;',
        });
        const backBtn = new St.Button({
            style_class: 'mac-cc-back-btn',
            label: t('back', '◀ Назад'),
            reactive: true,
            can_focus: true,
            track_hover: true,
            style: 'font-size: 12px !important; font-weight: 600 !important; color: rgba(255, 255, 255, 0.85) !important; padding: 4px 8px !important; border-radius: 9999px !important; background-color: rgba(255, 255, 255, 0.12) !important;',
        });
        const updateBackHover = () => {
            backBtn.style = backBtn.hover
                ? 'font-size: 12px !important; font-weight: 600 !important; color: #ffffff !important; padding: 4px 8px !important; border-radius: 9999px !important; background-color: rgba(255, 255, 255, 0.22) !important;'
                : 'font-size: 12px !important; font-weight: 600 !important; color: rgba(255, 255, 255, 0.85) !important; padding: 4px 8px !important; border-radius: 9999px !important; background-color: rgba(255, 255, 255, 0.12) !important;';
        };
        backBtn.connect('notify::hover', updateBackHover);
        backBtn.connect('clicked', () => { if (onBack) onBack(); });
        backBtn.connect('button-press-event', () => {
            if (onBack) onBack();
            return Clutter.EVENT_STOP;
        });
        leftSlot.add_child(backBtn);
        headerBox.add_child(leftSlot);


        const titleLbl = new St.Label({
            text: 'Bluetooth',
            style_class: 'mac-menu-header-title',
            style: 'font-size: 14px !important; font-weight: 700 !important; color: #ffffff !important; text-align: center !important;',
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        headerBox.add_child(titleLbl);


        const rightSlot = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            y_align: Clutter.ActorAlign.CENTER,
            x_align: Clutter.ActorAlign.END,
            style: 'width: 82px; min-width: 82px; max-width: 82px;',
        });
        const sw = createMacToggleSwitch(isPowered, onToggle);
        rightSlot.add_child(sw.actor);
        headerBox.add_child(rightSlot);
    } else {

        const titleLbl = new St.Label({
            text: 'Bluetooth',
            style_class: 'mac-menu-header-title',
            style: 'font-size: 13px !important; font-weight: 700 !important; color: #ffffff !important;',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        headerBox.add_child(titleLbl);

        const sw = createMacToggleSwitch(isPowered, onToggle);
        headerBox.add_child(sw.actor);
    }

    addItemToContainer(container, headerItem);
    addItemToContainer(container, createMacSeparator());


    if (isPowered) {
        const devList = [];
        try {
            if (btClient) {
                if (typeof btClient.getDevices === 'function') {
                    devList.push(...btClient.getDevices());
                } else {
                    const model = btClient.get_devices?.();
                    if (model && model.get_n_items) {
                        for (let i = 0; i < model.get_n_items(); i++) {
                            devList.push(model.get_item(i));
                        }
                    }
                }
            }
        } catch (e) {
            console.error('[Bluetooth] get_devices error:', e);
        }

        if (devList.length === 0) {
            const emptyItem = createMacStatusText(t('no_devices_found', 'Пристроїв не знайдено'));
            addItemToContainer(container, emptyItem);
        } else {
            for (const dev of devList) {
                try {
                    const isConnected = Boolean(dev.connected);
                    const devItem = new PopupMenu.PopupBaseMenuItem({
                        reactive: true,
                        can_focus: false,
                        style_class: isConnected ? 'mac-menu-item-row mac-menu-item-active' : 'mac-menu-item-row',
                    });
                    setupMacMenuItem(devItem);

                    const devName = dev.name || dev.alias || t('device', 'Пристрій');
                    const iconName = getBluetoothDeviceIcon(dev.icon, devName);

                    const badgeBox = createCircleBadge(iconName, isConnected, 14);
                    devItem.add_child(badgeBox);

                    const label = new St.Label({
                        text: devName,
                        style_class: isConnected ? 'mac-menu-item-title' : 'mac-menu-item-title-muted',
                        style: isConnected ? 'font-size: 13px; font-weight: 500; color: #ffffff;' : 'font-size: 13px; font-weight: 400; color: rgba(255, 255, 255, 0.58);',
                        x_expand: true,
                        y_align: Clutter.ActorAlign.CENTER,
                    });
                    devItem.add_child(label);

                    const connectDevice = () => {
                        if (onClose) onClose();
                        try {
                            if (btClient && typeof btClient.toggleDevice === 'function') {
                                btClient.toggleDevice(dev);
                            } else {
                                const path = dev.get_object_path?.();
                                if (btClient?._client && path && typeof btClient._client.connect_service === 'function') {
                                    btClient._client.connect_service(path, !isConnected, null, null);
                                } else {
                                    const address = dev.address;
                                    if (address) {
                                        Util.spawnCommandLine(`bluetoothctl ${isConnected ? 'disconnect' : 'connect'} ${address}`);
                                    }
                                }
                            }
                        } catch (e) {
                            console.error('[Bluetooth] Connect error:', e);
                        }
                    };

                    devItem.connect('activate', connectDevice);
                    devItem.connect('button-press-event', () => {
                        connectDevice();
                        return Clutter.EVENT_STOP;
                    });

                    addItemToContainer(container, devItem);
                } catch (e) {
                    console.error('[Bluetooth] dev item error:', e);
                }
            }
        }
        addItemToContainer(container, createMacSeparator());
    }


    const settingsItem = createMacFooterButton(t('bluetooth_settings', 'Параметри Bluetooth...'), () => {
        if (onClose) onClose();
        if (onOpenSettings) onOpenSettings('bluetooth');
    }, isControlCenter);
    addItemToContainer(container, settingsItem);
}
