import GObject from 'gi://GObject';
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import Shell from 'gi://Shell';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

function primaryModifier(mask) {
    if (mask & Clutter.ModifierType.MOD1_MASK)
        return Clutter.ModifierType.MOD1_MASK;
    if (mask & Clutter.ModifierType.MOD4_MASK)
        return Clutter.ModifierType.MOD4_MASK;
    if (mask & Clutter.ModifierType.SUPER_MASK)
        return Clutter.ModifierType.SUPER_MASK;
    if (mask & Clutter.ModifierType.CONTROL_MASK)
        return Clutter.ModifierType.CONTROL_MASK;
    if (mask & Clutter.ModifierType.SHIFT_MASK)
        return Clutter.ModifierType.SHIFT_MASK;
    return 0;
}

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

function getSystemAccentColor() {
    try {
        const Gio = imports.gi.Gio;
        const settings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
        const name = settings.get_string('accent-color');
        return ACCENT_COLOR_MAP[name] || ACCENT_COLOR_MAP['blue'];
    } catch (_e) {
        return ACCENT_COLOR_MAP['blue'];
    }
}

function getShortLabel(source) {
    const id = (source.id || '').toLowerCase();
    const short = (source.shortName || '').toLowerCase();
    if (id === 'us' || id === 'en' || short === 'en') return 'A';
    if (id === 'ua' || id === 'uk' || short === 'uk' || short === 'ua') return 'ук';
    if (id === 'ru' || short === 'ru') return 'ру';
    if (id === 'by' || short === 'by') return 'бе';
    if (id === 'pl' || short === 'pl') return 'pl';
    if (id === 'de' || short === 'de') return 'de';
    if (id === 'fr' || short === 'fr') return 'fr';
    if (id === 'es' || short === 'es') return 'es';
    if (id === 'it' || short === 'it') return 'it';
    if (id === 'pt' || short === 'pt') return 'pt';
    if (id === 'cs' || short === 'cs') return 'cs';
    if (id === 'tr' || short === 'tr') return 'tr';
    if (id === 'zh' || short === 'zh') return '拼';
    if (id === 'ja' || short === 'ja') return 'あ';
    if (id === 'ko' || short === 'ko') return '한';
    return (source.shortName || source.id || '?').substring(0, 2);
}

function getOsdLabel(source) {
    if (!source) return '';
    const id = (source.id || '').toLowerCase();
    const short = (source.shortName || '').toLowerCase();
    if (id === 'us' || id === 'en' || short === 'en' || id.startsWith('us') || id.startsWith('en')) return 'ABC';
    if (id === 'ua' || id === 'uk' || short === 'uk' || short === 'ua' || id.startsWith('ua') || id.startsWith('uk')) return 'Українська';
    if (source.displayName) {
        return source.displayName.replace(/\s*\(.*?\)/, '');
    }
    if (id === 'ru' || short === 'ru') return 'Русская';
    if (id === 'by' || short === 'by') return 'Беларуская';
    if (id === 'pl' || short === 'pl') return 'Polski';
    if (id === 'de' || short === 'de') return 'Deutsch';
    if (id === 'fr' || short === 'fr') return 'Français';
    if (id === 'es' || short === 'es') return 'Español';
    if (id === 'it' || short === 'it') return 'Italiano';
    if (id === 'pt' || short === 'pt') return 'Português';
    if (id === 'cs' || short === 'cs') return 'Čeština';
    if (id === 'tr' || short === 'tr') return 'Türkçe';
    if (id === 'zh' || short === 'zh') return '简体中文';
    if (id === 'ja' || short === 'ja') return '日本語';
    if (id === 'ko' || short === 'ko') return '한국어';
    return source.id || 'Unknown';
}

function getActiveCaret() {

    const stageFocus = global.stage.get_key_focus();
    if (stageFocus && (stageFocus instanceof Clutter.Text || stageFocus.clutter_text)) {
        const text = stageFocus instanceof Clutter.Text ? stageFocus : stageFocus.clutter_text;
        if (text.is_mapped() && text.visible) {
            const [tx, ty] = text.get_transformed_position();
            const r = text.get_cursor_rect();
            if (r) {
                return {
                    type: 'shell',
                    x: Math.round(tx + r.get_x()),
                    y: Math.round(ty + r.get_y()),
                    w: Math.max(1, Math.round(r.get_width())),
                    h: Math.max(16, Math.round(r.get_height()))
                };
            }
        }
    }


    const im = Main.inputMethod;
    const focusWin = global.display.focus_window;
    if (!focusWin || focusWin.minimized || focusWin.is_override_redirect())
        return null;

    const winType = focusWin.get_window_type();
    const isValidApp = (
        winType === Meta.WindowType.NORMAL ||
        winType === Meta.WindowType.DIALOG ||
        winType === Meta.WindowType.MODAL_DIALOG
    );
    if (!isValidApp)
        return null;

    const wmClass = (focusWin.get_wm_class() || '').toLowerCase();
    const title = (focusWin.get_title() || '').toLowerCase();
    if (wmClass === 'gjs' && title.includes('desktop icons'))
        return null;

    if (!im || !im._currentFocus || !im._cursorRect)
        return null;

    if (typeof im._currentFocus.is_focused === 'function') {
        if (!im._currentFocus.is_focused())
            return null;
    }

    const fr = focusWin.get_frame_rect();
    const r = im._cursorRect;
    const now = GLib.get_monotonic_time();
    const age = im._cursorRectTime ? (now - im._cursorRectTime) : Infinity;


    const isFresh = age < 2500000;


    const isInsideClient = (
        r.x >= fr.x + 8 && r.x <= fr.x + fr.width - 8 &&
        r.y >= fr.y + 32 && r.y <= fr.y + fr.height - 8
    );

    if (isFresh && isInsideClient && r.x > 0 && r.y > 0) {
        return {
            type: 'app',
            x: Math.round(r.x),
            y: Math.round(r.y),
            w: Math.max(1, Math.round(r.width || 1)),
            h: Math.max(16, Math.round(r.height || 18))
        };
    }

    return null;
}

function _notifyDialogsInputSwitched() {
    globalThis._lastInputSwitchTime = GLib.get_monotonic_time();
    const dialogs = [
        globalThis._macSpotlightGlobalInstance,
        globalThis._macClipboardGlobalInstance,
        globalThis._macApplicationsGlobalInstance,
    ];
    for (const d of dialogs) {
        if (d) {
            d._superOnlyPressed = false;
            d._inputSwitched = true;
        }
    }
}

// Smooth open/close animations for caret capsule and centered OSD.
const SLIDE_MS = 100;        // linear, no matter how many languages it jumps over
const CARET_IN_MS = 180;
const CARET_IN_OPACITY = 0;
const CARET_OUT_MS = 150;
const CARET_STAY_MS = 1050;  // after the last switch
const SINGLE_IN_MS = 180;
const SINGLE_OUT_MS = 160;
const SINGLE_STAY_MS = 430;
const ROW_MS = 200;          // the highlighted rows cross-fade, nothing slides
const OSD_IN_MS = 180;
const OSD_STAY_MS = 1130;
const OSD_OUT_MS = 220;

const CARET_LABEL = 'font-weight: 600; font-size: 12px; text-align: center; padding: 0; margin: 0; color: ';
const OSD_LABEL = 'font-weight: 500; font-size: 18px; letter-spacing: -0.4px; text-align: center; padding: 0; margin: 0; color: ';

const _UID = Math.floor(Math.random() * 100000000);

export const MacInputSourcePopup = GObject.registerClass({
    GTypeName: `MacInputSourcePopup_${_UID}`,
}, class MacInputSourcePopup extends St.Widget {
    _init(items, action, actionBackward, caretInfo, currentIndex, nextIndex, glass = null) {
        super._init({
            reactive: false,
            visible: false,
            opacity: 0,
        });

        this.add_constraint(new Clutter.BindConstraint({
            source: global.stage,
            coordinate: Clutter.BindCoordinate.ALL,
        }));

        this._items = items;
        this._action = action;
        this._actionBackward = actionBackward;
        this._caretInfo = caretInfo;
        this._currentIndex = currentIndex;
        this._nextIndex = nextIndex;
        this._selectedIndex = currentIndex;
        this._glass = glass;

        this._haveModal = false;
        this._grab = null;
        this._modifierMask = 0;
        this._fadeTimeoutId = 0;
        this._isDestroying = false;
        this._labels = [];
        this._stageSignalId = 0;

        this.connect('destroy', this._onDestroy.bind(this));

        Main.uiGroup.add_child(this);

        if (this._caretInfo) {
            this._buildCaretUI();
        } else {
            this._buildOsdUI();
        }
    }

    _buildCaretUI() {
        if (!this._caretInfo) {
            this._buildOsdUI();
            return;
        }

        const N = this._items.length;
        const M = 3;
        const W_pill = 30;
        const H_pill = 23;
        const H_capsule = 29;
        const G = 0;
        const CARET_GAP = 2;


        const W_capsule = 2 * M + N * W_pill + (N - 1) * G;

        // The screen with the caret, which need not be the one with the pointer.
        const { x: cx, y: cy } = this._caretInfo;
        const monitor = Main.layoutManager.monitors.find(m =>
            cx >= m.x && cx < m.x + m.width && cy >= m.y && cy < m.y + m.height)
            || Main.layoutManager.currentMonitor || Main.layoutManager.primaryMonitor;
        this._monitor = monitor;
        const caretCenterX = cx + Math.round(this._caretInfo.w / 2);
        let pillScreenX = Math.round(caretCenterX - W_pill / 2);

        const caretY = this._caretInfo.y;
        let capsuleY = 0;
        // Right under the caret; above it only when the screen ends below.
        const below = caretY + this._caretInfo.h + CARET_GAP;
        if (below + H_capsule <= monitor.y + monitor.height - 10)
            capsuleY = below;
        else
            capsuleY = caretY - H_capsule - CARET_GAP;


        const minPillX = monitor.x + 10 + M + (N - 1) * (W_pill + G);
        const maxPillX = monitor.x + monitor.width - 10 - (W_capsule - M - W_pill);
        if (minPillX <= maxPillX) {
            pillScreenX = Math.max(minPillX, Math.min(maxPillX, pillScreenX));
        }
        capsuleY = Math.max(monitor.y + 35, Math.min(monitor.y + monitor.height - H_capsule - 10, capsuleY));

        this._pillScreenX = pillScreenX;

        this._margin = M;
        this._pillW = W_pill;
        this._pillH = H_pill;
        this._capsuleW = W_capsule;
        this._capsuleH = H_capsule;
        this._gap = G;

        const initialPillRelX = M + this._nextIndex * (W_pill + G);
        const initialCapsuleX = this._pillScreenX - initialPillRelX;


        this._capsuleBox = new St.Widget({
            style: 'background-color: rgba(40, 38, 39, 0.66) !important; ' +
                   'border-radius: 14.5px !important; ' +
                   'border: 1px solid rgba(255, 255, 255, 0.16) !important; ' +
                   'box-shadow: none !important; ' +
                   'padding: 0 !important; margin: 0 !important;',
            width: W_capsule,
            height: H_capsule,
            x: initialCapsuleX,
            y: capsuleY,
            opacity: CARET_IN_OPACITY,
            scale_x: 0.86,
            scale_y: 0.86,
        });
        this._capsuleBox.set_pivot_point(0.5, 0.5);
        this.add_child(this._capsuleBox);
        this._targetBox = this._capsuleBox;
        this._targetCornerRadius = 14.5;


        const accent = getSystemAccentColor();
        this._orangePill = new St.Widget({
            style: `background-color: ${accent}; border-radius: 11.5px; padding: 0 !important; margin: 0 !important;`,
            width: W_pill,
            height: H_pill,
            x: initialPillRelX,
            y: M
        });
        this._capsuleBox.add_child(this._orangePill);


        this._labels = [];
        this._items.forEach((item, i) => {
            const lbl = new St.Label({
                text: getShortLabel(item).toUpperCase(),
                style: `${CARET_LABEL}${i === this._nextIndex ? '#ffffff' : 'rgba(255, 255, 255, 0.85)'};`,
                x: M + i * (W_pill + G),
                y: 0,
                width: W_pill,
                height: H_capsule
            });
            lbl.clutter_text.x_align = Clutter.ActorAlign.CENTER;
            lbl.clutter_text.y_align = Clutter.ActorAlign.CENTER;
            this._capsuleBox.add_child(lbl);
            this._labels.push(lbl);
        });
    }

    _setCaretPillPosition(index, animate = true) {
        if (!this._orangePill || !this._capsuleBox) return;

        const targetPillRelX = this._margin + index * (this._pillW + this._gap);
        const targetCapsuleX = this._pillScreenX - targetPillRelX;

        this._capsuleBox.remove_transition('x');
        this._orangePill.remove_transition('x');
        if (animate) {
            this._capsuleBox.ease({
                x: targetCapsuleX,
                duration: SLIDE_MS,
                mode: Clutter.AnimationMode.LINEAR,
            });
            this._orangePill.ease({
                x: targetPillRelX,
                duration: SLIDE_MS,
                mode: Clutter.AnimationMode.LINEAR,
            });
        } else {
            this._capsuleBox.x = targetCapsuleX;
            this._orangePill.x = targetPillRelX;
        }

        this._labels.forEach((lbl, i) => {
            lbl.style = `${CARET_LABEL}${i === index ? '#ffffff' : 'rgba(255, 255, 255, 0.85)'};`;
        });
    }

    // Cross-fade the capsule into the single chosen-letter pill.
    _showSingle() {
        const box = this._capsuleBox;
        const pill = new St.Widget({
            style: `background-color: ${getSystemAccentColor()}; border-radius: 11.5px; padding: 0; margin: 0;`,
            width: this._pillW,
            height: this._pillH,
            x: this._pillScreenX,
            y: box.y + this._margin,
            opacity: 0,
            scale_x: 0.7,
            scale_y: 0.7,
        });
        pill.set_pivot_point(0.5, 0.5);
        const lbl = new St.Label({
            text: getShortLabel(this._items[this._selectedIndex]).toUpperCase(),
            style: `${CARET_LABEL}#ffffff;`,
            width: this._pillW,
            height: this._pillH,
        });
        lbl.clutter_text.x_align = Clutter.ActorAlign.CENTER;
        lbl.clutter_text.y_align = Clutter.ActorAlign.CENTER;
        pill.add_child(lbl);
        this._singlePill = pill;
        this.add_child(pill);
        box.remove_transition('opacity');
        box.remove_transition('scale-x');
        box.remove_transition('scale-y');
        box.ease({
            opacity: 0,
            scale_x: 0.9,
            scale_y: 0.9,
            duration: CARET_OUT_MS,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => {
                box.hide();
                this._glass?.hide();
            },
        });
        pill.ease({
            opacity: 255,
            scale_x: 1,
            scale_y: 1,
            duration: SINGLE_IN_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
    }

    _buildOsdUI() {
        const N = this._items.length;


        this._paddingX = 20;
        this._paddingY = 20;
        this._itemH = 60;
        this._gap = 0;

        // The widest name decides the width, with 48 px on either side.
        this._labels = this._items.map((item, i) => {
            const lbl = new St.Label({
                text: getOsdLabel(item),
                style: `${OSD_LABEL}${i === this._nextIndex ? 'rgba(255, 255, 255, 0.88)' : 'rgba(255, 255, 255, 0.66)'};`,
            });
            this.add_child(lbl);
            return lbl;
        });
        const textW = Math.max(...this._labels.map(l => l.get_preferred_width(-1)[1]));
        this._osdW = Math.max(200, Math.ceil(textW) + 96);

        const osdH = 2 * this._paddingY + N * this._itemH + (N - 1) * this._gap;
        this._osdH = osdH;

        const monitor = Main.layoutManager.currentMonitor || Main.layoutManager.primaryMonitor;
        this._monitor = monitor;
        this._osdX = monitor.x + Math.round((monitor.width - this._osdW) / 2);
        this._osdY = monitor.y + Math.round(monitor.height * 0.46 - osdH / 2);


        this._osdBox = new St.Widget({
            style: 'background-color: rgba(30, 24, 26, 0.55) !important; ' +
                   'border-radius: 25px !important; ' +
                   'border: none !important; ' +
                   'box-shadow: none !important; ' +
                   'padding: 0 !important; margin: 0 !important;',
            width: this._osdW,
            height: osdH,
            x: this._osdX,
            y: this._osdY,
            opacity: 0,
            scale_x: 0.92,
            scale_y: 0.92,
        });
        this._osdBox.set_pivot_point(0.5, 0.5);
        this.add_child(this._osdBox);
        this._targetBox = this._osdBox;
        this._targetCornerRadius = 25.0;


        const pillW = this._osdW - 2 * this._paddingX;
        this._rows = this._labels.map((lbl, i) => {
            const y = this._paddingY + i * (this._itemH + this._gap);
            const row = new St.Widget({
                style: 'background-color: rgba(255, 255, 255, 0.11) !important; ' +
                       'border-radius: 10px !important; border: none !important; ' +
                       'box-shadow: none !important; padding: 0 !important; margin: 0 !important;',
                width: pillW,
                height: this._itemH,
                x: this._paddingX,
                y,
                opacity: i === this._nextIndex ? 255 : 0,
            });
            this._osdBox.add_child(row);
            this.remove_child(lbl);
            lbl.set_position(this._paddingX, y);
            lbl.set_size(pillW, this._itemH);
            lbl.clutter_text.x_align = Clutter.ActorAlign.CENTER;
            lbl.clutter_text.y_align = Clutter.ActorAlign.CENTER;
            this._osdBox.add_child(lbl);
            return row;
        });
    }

    _setOsdPosition(index, animate = true) {
        this._rows?.forEach((row, i) => {
            const opacity = i === index ? 255 : 0;
            row.remove_transition('opacity');
            if (animate)
                row.ease({ opacity, duration: ROW_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
            else
                row.opacity = opacity;
            this._labels[i].style = `${OSD_LABEL}${i === index ? 'rgba(255, 255, 255, 0.88)' : 'rgba(255, 255, 255, 0.66)'};`;
        });
    }

    show(backward, binding, mask) {
        if (this._items.length === 0)
            return false;

        this.opacity = 255;
        this.visible = true;

        this._grab = null;
        this._haveModal = false;
        this._modifierMask = primaryModifier(mask);

        if (this._glass && this._targetBox) {
            try {
                this._glass.addExclusion(this);
                this._glass.addExclusion(this._targetBox);
                Main.layoutManager.uiGroup.set_child_below_sibling(this._glass, this);
            } catch (_) {}

            this._syncGlass = () => {
                if (!this._glass || !this._targetBox) return;
                if (!this.visible || this.opacity <= 0 || this._singlePill) {
                    if (this._glass.visible) this._glass.hide();
                    return;
                }

                let [w, h] = this._targetBox.get_size();
                let box = this._targetBox.get_allocation_box();
                if (box.get_width() > 0 && box.get_height() > 0) {
                    w = box.get_width();
                    h = box.get_height();
                }
                if (w <= 0 || h <= 0) {
                    w = this._targetBox.width;
                    h = this._targetBox.height;
                }
                if (w <= 0 || h <= 0) return;

                let [tx, ty] = this._targetBox.get_transformed_position();
                if (tx === null || Number.isNaN(tx) || ty === null || Number.isNaN(ty)) {
                    tx = this._targetBox.x;
                    ty = this._targetBox.y;
                }

                const monitor = this._monitor;
                const sx = this._targetBox.scale_x ?? 1;
                const sy = this._targetBox.scale_y ?? 1;
                const localX = Math.round(tx - monitor.x);
                const localY = Math.round(ty - monitor.y);
                const bgW = Math.max(1, Math.round(w * sx));
                const bgH = Math.max(1, Math.round(h * sy));

                const effOpacity = Math.round(this._targetBox.opacity * (this.opacity / 255));
                this._glass.opacity = effOpacity;
                if (!this._glass.visible && effOpacity > 0) {
                    this._glass.show();
                } else if (effOpacity === 0 && this._glass.visible) {
                    this._glass.hide();
                }

                const allocBox = new Clutter.ActorBox();
                allocBox.x1 = monitor.x;
                allocBox.y1 = monitor.y;
                allocBox.x2 = monitor.x + monitor.width;
                allocBox.y2 = monitor.y + monitor.height;
                this._glass.allocate(allocBox);

                this._glass.set_position(monitor.x, monitor.y);
                this._glass.set_size(monitor.width, monitor.height);
                this._glass.setResolution(monitor.width, monitor.height);
                this._glass.setIsDock(false);
                this._glass.setTintColor(0.0, 0.0, 0.0);
                this._glass.setTintStrength(this._osdBox ? 0.35 : 0.05);
                this._glass.setBlurRadius(this._osdBox ? 40.0 : 8.0);
                this._glass.setCornerRadius(this._targetCornerRadius);
                this._glass.setGlassGeometry(localX, localY, bgW, bgH);

                const CLIP_PAD = 35;
                this._glass.set_clip(localX - CLIP_PAD, localY - CLIP_PAD, bgW + CLIP_PAD * 2, bgH + CLIP_PAD * 2);
                this._glass.syncSources();
            };

            if (this._stageSignalId) {
                global.stage.disconnect(this._stageSignalId);
            }
            this._stageSignalId = global.stage.connect('before-update', this._syncGlass);
        }


        if (this._capsuleBox) {
            this._capsuleBox.ease({
                opacity: 255,
                scale_x: 1,
                scale_y: 1,
                duration: CARET_IN_MS,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        } else if (this._osdBox) {
            this._osdBox.ease({
                opacity: 255,
                scale_x: 1,
                scale_y: 1,
                duration: OSD_IN_MS,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        }

        this._select(this._nextIndex, false);
        try { this._items[this._selectedIndex]?.activate(true); } catch (_) {}
        _notifyDialogsInputSwitched();


        this._scheduleFade();

        return true;
    }

    _select(num, animate = true) {
        this._selectedIndex = num;
        if (this._capsuleBox) {
            this._setCaretPillPosition(num, animate);
        } else {
            this._setOsdPosition(num, animate);
        }
    }

    _next() {
        return (this._selectedIndex + 1) % this._items.length;
    }

    _previous() {
        return (this._selectedIndex - 1 + this._items.length) % this._items.length;
    }

    cycle(backward = false) {
        if (this._fadeTimeoutId) {
            GLib.source_remove(this._fadeTimeoutId);
            this._fadeTimeoutId = 0;
        }

        const newIndex = backward ? this._previous() : this._next();
        this._select(newIndex, true);
        try { this._items[this._selectedIndex]?.activate(true); } catch (_) {}
        _notifyDialogsInputSwitched();

        this._scheduleFade();
    }

    _keyPressHandler(keysym, action) {
        if (action === this._action || keysym === Clutter.KEY_space ||
            keysym === Clutter.KEY_Down || keysym === Clutter.KEY_Tab) {
            this._select(this._next(), true);
            try { this._items[this._selectedIndex]?.activate(true); } catch (_) {}
            return Clutter.EVENT_STOP;
        }

        if (action === this._actionBackward || keysym === Clutter.KEY_Up ||
            keysym === Clutter.KEY_ISO_Left_Tab || keysym === Clutter.KEY_Left) {
            this._select(this._previous(), true);
            try { this._items[this._selectedIndex]?.activate(true); } catch (_) {}
            return Clutter.EVENT_STOP;
        }

        if (keysym === Clutter.KEY_Right) {
            this._select(this._next(), true);
            try { this._items[this._selectedIndex]?.activate(true); } catch (_) {}
            return Clutter.EVENT_STOP;
        }

        if (keysym === Clutter.KEY_Escape) {
            this.fadeAndDestroy();
            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    vfunc_key_press_event(event) {
        const keysym = event.get_key_symbol();
        const action = global.display.get_keybinding_action(
            event.get_key_code(), event.get_state());

        if (this._keyPressHandler(keysym, action) !== Clutter.EVENT_PROPAGATE) {
            return Clutter.EVENT_STOP;
        }


        this.fadeAndDestroy();
        return Clutter.EVENT_PROPAGATE;
    }

    vfunc_key_release_event(event) {
        const symbol = event.get_key_symbol();
        const isSuper = (symbol === Clutter.KEY_Super_L || symbol === Clutter.KEY_Super_R);
        const isAlt = (symbol === Clutter.KEY_Alt_L || symbol === Clutter.KEY_Alt_R);
        const isControl = (symbol === Clutter.KEY_Control_L || symbol === Clutter.KEY_Control_R);
        const isShift = (symbol === Clutter.KEY_Shift_L || symbol === Clutter.KEY_Shift_R);

        let releasedModifier = false;
        if (this._modifierMask & (Clutter.ModifierType.SUPER_MASK | Clutter.ModifierType.MOD4_MASK)) {
            if (isSuper) releasedModifier = true;
        } else if (this._modifierMask & Clutter.ModifierType.MOD1_MASK) {
            if (isAlt) releasedModifier = true;
        } else if (this._modifierMask & Clutter.ModifierType.CONTROL_MASK) {
            if (isControl) releasedModifier = true;
        } else if (this._modifierMask & Clutter.ModifierType.SHIFT_MASK) {
            if (isShift) releasedModifier = true;
        }

        if (this._modifierMask) {
            const [x, y, mods] = global.get_pointer();
            if ((mods & this._modifierMask) === 0) {
                releasedModifier = true;
            }
        }

        if (releasedModifier) {
            this._finish();
        }
        return Clutter.EVENT_STOP;
    }

    _finish() {
        this._popModal();
    }

    _scheduleFade() {
        if (this._fadeTimeoutId)
            GLib.source_remove(this._fadeTimeoutId);

        const stay = this._capsuleBox ? CARET_STAY_MS : OSD_STAY_MS;
        this._fadeTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, stay, () => {
            this._fadeTimeoutId = 0;
            if (!this._capsuleBox) {
                this.fadeAndDestroy();
                return GLib.SOURCE_REMOVE;
            }
            this._isDestroying = true;  // the next switch opens a new capsule
            this._showSingle();
            this._fadeTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SINGLE_STAY_MS, () => {
                this._fadeTimeoutId = 0;
                const pill = this._singlePill;
                if (pill) {
                    pill.remove_transition('opacity');
                    pill.remove_transition('scale-x');
                    pill.remove_transition('scale-y');
                    pill.ease({
                        opacity: 0,
                        scale_x: 0.86,
                        scale_y: 0.86,
                        duration: SINGLE_OUT_MS,
                        mode: Clutter.AnimationMode.EASE_IN_QUAD,
                        onComplete: () => this.destroy(),
                    });
                } else {
                    this.destroy();
                }
                return GLib.SOURCE_REMOVE;
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    _popModal() {
        if (this._haveModal && this._grab) {
            try {
                Main.popModal(this._grab);
            } catch (_) {}
            this._grab = null;
            this._haveModal = false;
        }
    }

    fadeAndDestroy() {
        if (this._isDestroying) return;
        this._isDestroying = true;

        if (this._fadeTimeoutId) {
            GLib.source_remove(this._fadeTimeoutId);
            this._fadeTimeoutId = 0;
        }

        this._popModal();

        const target = this._singlePill || this._capsuleBox || this._osdBox || this;
        const duration = this._singlePill
            ? SINGLE_OUT_MS
            : (this._capsuleBox ? CARET_OUT_MS : OSD_OUT_MS);
        const endScale = this._singlePill ? 0.86 : (this._capsuleBox ? 0.9 : 0.92);

        target.remove_transition('opacity');
        target.remove_transition('scale-x');
        target.remove_transition('scale-y');
        target.ease({
            opacity: 0,
            scale_x: endScale,
            scale_y: endScale,
            duration,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => this.destroy(),
        });
    }

    _onDestroy() {
        if (this._fadeTimeoutId) {
            GLib.source_remove(this._fadeTimeoutId);
            this._fadeTimeoutId = 0;
        }
        if (this._stageSignalId) {
            global.stage.disconnect(this._stageSignalId);
            this._stageSignalId = 0;
        }
        if (this._glass) {
            this._glass.hide();
        }
        this._popModal();
    }
});

export class MacInputSwitcher {
    constructor() {
        this._enabled = false;
        this._origSwitchInputSource = null;
        this._origProtoSwitchInputSource = null;
        this._actionForward = 0;
        this._actionBackward = 0;
        this._activePopup = null;
        this._cursorHooked = false;
        this._glass = null;
        this._focusWindowId = 0;
    }

    async enable() {
        if (this._enabled) return;
        this._enabled = true;
        globalThis._macInputSwitcherInstance = this;

        try {
            const ext = Main.extensionManager.lookup('liquid-glass@thinkingcoding1231.gmail.com');
            const path = ext?.path || `${GLib.get_user_data_dir()}/gnome-shell/extensions/liquid-glass@thinkingcoding1231.gmail.com`;
            const glassMod = await import(`file://${path}/dist/rendering/backdropGlass.js`);
            const BackdropGlass = glassMod.BackdropGlass;

            this._glass = new BackdropGlass({
                extensionPath: path,
                settings: ext?.stateObj?._settings || null,
                logger: console,
                owner: 'input-switcher',
            });
            this._glass.setIsDock(false);
            this._glass.setCornerSmoothingEnabled(0.0);
            this._glass.setTintColor(0.0, 0.0, 0.0);
            this._glass.setTintStrength(0.05);
            this._glass.setBlurRadius(2.0);
            this._glass.setPadding(0);
            this._glass.setShadowIntensityMultiplier(0.28);
            this._glass.setShadowMaxRadius(14.0);
            this._glass.hide();
            Main.layoutManager.uiGroup.add_child(this._glass);
        } catch (err) {
            console.error('[MacInputSwitcher] glass init error:', err);
        }

        try {
            const km = await import('resource:///org/gnome/shell/ui/status/keyboard.js');
            const ism = km.getInputSourceManager();

            this._ism = ism;
            this._origSwitchInputSource = ism._switchInputSource ? ism._switchInputSource.bind(ism) : null;

            ism._switchInputSource = (display, window, event, binding) => {
                this._handleSwitch(display, window, event, binding);
            };

            const ismProto = Object.getPrototypeOf(ism);
            if (ismProto && ismProto._switchInputSource && !ismProto._switchInputSourceOrig) {
                ismProto._switchInputSourceOrig = ismProto._switchInputSource;
                this._origProtoSwitchInputSource = ismProto._switchInputSourceOrig;
                const self = this;
                ismProto._switchInputSource = function(display, window, event, binding) {
                    self._handleSwitch(display, window, event, binding);
                };
            }



            const Gio = (await import('gi://Gio')).default || imports.gi.Gio;
            const Meta = (await import('gi://Meta')).default || imports.gi.Meta;
            const Shell = (await import('gi://Shell')).default || imports.gi.Shell;

            const settings = new Gio.Settings({ schema_id: 'org.gnome.desktop.wm.keybindings' });

            try {
                Main.wm.removeKeybinding('switch-input-source');
                Main.wm.removeKeybinding('switch-input-source-backward');
            } catch (_) {}

            this._actionForward = Main.wm.addKeybinding(
                'switch-input-source',
                settings,
                Meta.KeyBindingFlags.NONE,
                Shell.ActionMode.ALL,
                (display, window, event, binding) => {
                    this._handleSwitch(display, window, event, binding);
                }
            );

            this._actionBackward = Main.wm.addKeybinding(
                'switch-input-source-backward',
                settings,
                Meta.KeyBindingFlags.NONE,
                Shell.ActionMode.ALL,
                (display, window, event, binding) => {
                    this._handleSwitch(display, window, event, binding);
                }
            );

            this._hookCaretTracking();
        } catch (e) {
            console.error('[MacInputSwitcher] enable error:', e);
        }
    }

    _hookCaretTracking() {
        const im = Main.inputMethod;
        if (!im || this._cursorHooked) return;
        this._cursorHooked = true;

        let currentRect = null;
        im._cursorRectTime = 0;

        Object.defineProperty(im, '_cursorRect', {
            get: () => currentRect,
            set: (v) => {
                // Apps repeat the same caret when the layout changes.
                const moved = !v || !currentRect || v.x !== currentRect.x || v.y !== currentRect.y;
                currentRect = v;
                im._cursorRectTime = v ? GLib.get_monotonic_time() : 0;
                if (moved && this._activePopup) {
                    this._activePopup.fadeAndDestroy();
                }
            },
            configurable: true,
            enumerable: true
        });


        this._focusWindowId = global.display.connect('notify::focus-window', () => {
            currentRect = null;
            im._cursorRectTime = 0;
            if (this._activePopup) {
                this._activePopup.fadeAndDestroy();
            }
        });
    }

    _handleSwitch(display, window, event, binding) {
        _notifyDialogsInputSwitched();
        if (!this._ism) return;
        if (this._ism._keyboardManager?.isLocked?.()) return;


        const sources = Object.values(this._ism.inputSources).sort((a, b) => a.index - b.index);
        if (sources.length < 2) return;


        if (this._activePopup) {
            if (!this._activePopup._isDestroying && this._activePopup.visible) {
                this._activePopup.cycle(binding ? binding.is_reversed() : false);
                return;
            } else {
                try { this._activePopup.destroy(); } catch (_) {}
                this._activePopup = null;
            }
        }

        const currentSource = this._ism.currentSource;
        let currentIndex = sources.findIndex(s => s.id === currentSource?.id);
        if (currentIndex === -1) currentIndex = 0;

        const backward = binding ? binding.is_reversed() : false;
        const nextIndex = backward
            ? (currentIndex - 1 + sources.length) % sources.length
            : (currentIndex + 1) % sources.length;

        const caretInfo = getActiveCaret();

        this._activePopup = new MacInputSourcePopup(
            sources,
            this._actionForward || this._ism._keybindingAction,
            this._actionBackward || this._ism._keybindingActionBackward,
            caretInfo,
            currentIndex,
            nextIndex,
            this._glass
        );

        this._activePopup.connect('destroy', () => {
            this._activePopup = null;
        });

        const bName = binding ? binding.get_name() : 'switch-input-source';
        const bMask = binding ? binding.get_mask() : Clutter.ModifierType.SUPER_MASK;

        if (!this._activePopup.show(backward, bName, bMask)) {
            this._activePopup.fadeAndDestroy();
            this._activePopup = null;
        }
    }

    disable() {
        if (!this._enabled) return;
        this._enabled = false;
        globalThis._macInputSwitcherInstance = null;

        if (this._activePopup) {
            try { this._activePopup.fadeAndDestroy(); } catch (_) {}
            this._activePopup = null;
        }

        try {
            Main.wm.removeKeybinding('switch-input-source');
            Main.wm.removeKeybinding('switch-input-source-backward');
            if (this._ism && this._origSwitchInputSource) {
                const Gio = imports.gi.Gio;
                const Meta = imports.gi.Meta;
                const Shell = imports.gi.Shell;
                const settings = new Gio.Settings({ schema_id: 'org.gnome.desktop.wm.keybindings' });
                Main.wm.addKeybinding(
                    'switch-input-source',
                    settings,
                    Meta.KeyBindingFlags.NONE,
                    Shell.ActionMode.ALL,
                    this._origSwitchInputSource
                );
                Main.wm.addKeybinding(
                    'switch-input-source-backward',
                    settings,
                    Meta.KeyBindingFlags.NONE,
                    Shell.ActionMode.ALL,
                    this._origSwitchInputSource
                );
            }
        } catch (_) {}

        if (this._ism && this._origSwitchInputSource) {
            this._ism._switchInputSource = this._origSwitchInputSource;
            this._origSwitchInputSource = null;
        }

        if (this._ism) {
            const ismProto = Object.getPrototypeOf(this._ism);
            if (ismProto && ismProto._switchInputSourceOrig) {
                ismProto._switchInputSource = ismProto._switchInputSourceOrig;
                delete ismProto._switchInputSourceOrig;
            }
            this._ism = null;
        }

        if (this._glass) {
            try { this._glass.destroy(); } catch (_) {}
            this._glass = null;
        }

        if (this._focusWindowId) {
            try { global.display.disconnect(this._focusWindowId); } catch (_) {}
            this._focusWindowId = 0;
        }
    }
}
