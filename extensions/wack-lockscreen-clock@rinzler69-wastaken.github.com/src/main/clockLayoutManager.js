import { clockLook } from './clockFont.js';
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    DATETIME_TOP_FRACTION,
    HINT_VERTICAL_FRACTION,
    HINT_NOTIF_MARGIN,
    FADE_OUT_SCALE,
    DATE_LABEL_HEIGHT,
    TIME_LABEL_HEIGHT_FALLBACK,
    centerClockLabel,
} from './constants.js';
import { getHintTextStyle } from './colorUtils.js';
import { GlassText } from './glassText.js';

export class ClockLayoutManager {
    constructor(extension) {
        this._extension = extension;
        this.clockWrapper = null;
        this.dateLabel = null;
        this.timeLabel = null;
        this.hintContainer = null;
        this.hint = null;
        this.overflowLabel = null;
        this.hintText = '';
        this.overflowActive = false;
    }

    /** The font and the weight of the clock, or whether there is one at all, from the settings. */
    syncLook() {
        this._extension._dialog?._clock?.setWeight?.(clockLook(this._extension._settings));
        if (this.clockWrapper)
            this.clockWrapper.visible = this.timeLabel?._wackLook?.shown ?? true;
        this.glass?.sync();
    }

    setup(dialog, lockDialogGroup) {
        const dateLabel = dialog._clock._dateOutput;
        const timeLabel = dialog._clock._time;
        dialog._clock.remove_child(dateLabel);
        dialog._clock.remove_child(timeLabel);

        this.clockWrapper = new Clutter.Actor();
        this.clockWrapper.set_pivot_point(0.5, 0.5);
        this.clockWrapper.add_child(dateLabel);
        this.clockWrapper.add_child(timeLabel);

        lockDialogGroup.add_child(this.clockWrapper);

        this.dateLabel = dateLabel;
        this.timeLabel = timeLabel;
        if (this.dateLabel) {
            this.dateLabel.set_style("color: #ffffff !important; font-family: 'Default Display', default, system-ui, sans-serif, sans-serif !important; font-size: 28px !important; font-weight: 600 !important; text-align: center !important; text-shadow: 0 1px 10px rgba(0, 0, 0, 0.42) !important; padding: 4px 8px !important;");
        }
        if (this.timeLabel) {
            this.timeLabel.add_style_class_name('wack-time');
            this.syncLook();
            this.timeLabel.ensure_style();
        }

        dateLabel.connectObject('notify::text', () => this.positionClock(), this);
        timeLabel.connectObject('notify::text', () => this.positionClock(), this);
        centerClockLabel(timeLabel, this.clockWrapper);
        centerClockLabel(dateLabel, this.clockWrapper);

        try {
            this.glass = new GlassText(timeLabel, dateLabel, () =>
                this._extension._wallpaperManager?.customWallpaperOverlay ?? dialog._backgroundGroup);
            this.clockWrapper.add_child(this.glass);
        } catch (e) {
            console.error(`[WACK] glass clock error: ${e}`);
        }

        this.positionClock();
        this.syncLook();

        this.hintContainer = new Clutter.Actor();
        lockDialogGroup.add_child(this.hintContainer);

        const hint = dialog._clock._hint;
        this.hintContainer.add_child(hint);
        this.hint = hint;
        this.hintText = hint.text;

        hint.connectObject(
            'notify::text', () => {
                if (!this.overflowActive && !this._extension._showingInhibitHint) {
                    this.hintText = hint.text;
                }
            },
            'notify::opacity', () => {
                const notifManager = this._extension._notifManager;
                const hasNotifs = notifManager ? notifManager.hasVisibleNotifs() : false;
                const suppressHint = this._extension._promptActive || (this._extension._lockscreenMode === 'cupertino' && !hasNotifs && !this.overflowActive);
                if (suppressHint && hint.opacity > 0) {
                    hint.remove_all_transitions();
                    hint.set_opacity(0);
                }
            },
            this
        );
        this.positionHint();

        this.overflowLabel = new St.Label({
            style_class: 'unlock-dialog-clock-hint',
            x_align: Clutter.ActorAlign.CENTER,
            opacity: 255,
            visible: false,
        });
        if (this._extension?._lastPromptColor || this._extension?._lastClockAlpha != null) {
            this.overflowLabel.set_style(getHintTextStyle(this._extension._lastPromptColor, this._extension._lastClockAlpha));
        }
        this.overflowActive = false;
        this.hintContainer.add_child(this.overflowLabel);
    }

    updateHintStyle(promptColor, alpha) {
        if (this.overflowLabel) {
            this.overflowLabel.set_style(getHintTextStyle(promptColor, alpha));
        }
        if (this.hint) {
            this.hint.set_style(getHintTextStyle(promptColor, alpha));
        }
    }

    positionClock() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor) return;
        const monitorX = monitor.x;
        const monitorY = monitor.y;
        const monitorWidth = monitor.width;
        const monitorHeight = monitor.height;

        const wrapper = this.clockWrapper;
        const dateLabel = this.dateLabel;
        const timeLabel = this.timeLabel;
        if (!wrapper || !dateLabel || !timeLabel) return;

        const topY = monitorY + Math.floor(monitorHeight * DATETIME_TOP_FRACTION);

        dateLabel.ensure_style();
        const [, dateHeight] = dateLabel.get_preferred_height(-1) || [0, 36];
        const effectiveDateH = Math.max(42, Math.ceil(dateHeight));
        const timeY = Math.max(10, effectiveDateH - 36);

        const oldDateConstraint = dateLabel.get_constraint('wack-clock-center-x');
        if (oldDateConstraint) {
            dateLabel.remove_constraint(oldDateConstraint);
        }
        const [, dateWidth] = dateLabel.get_preferred_width(-1) || [0, 200];
        const effectiveDateW = (dateWidth > 0 && dateWidth < monitorWidth) ? Math.ceil(dateWidth) : Math.min(600, monitorWidth);
        const dateX = Math.round((monitorWidth - effectiveDateW) / 2);

        dateLabel.set_position(dateX, 0);
        dateLabel.set_size(effectiveDateW, effectiveDateH);
        if (dateLabel.clutter_text) {
            dateLabel.clutter_text.set_line_alignment(Pango.Alignment.CENTER);
            dateLabel.clutter_text.set_x_align(Clutter.ActorAlign.CENTER);
        }
        dateLabel.set_x_align(Clutter.ActorAlign.CENTER);

        const oldTimeConstraint = timeLabel.get_constraint('wack-clock-center-x');
        if (oldTimeConstraint) {
            timeLabel.remove_constraint(oldTimeConstraint);
        }

        timeLabel.ensure_style();
        const pSize = timeLabel.clutter_text?.get_layout()?.get_pixel_size();
        const rawTimeW = (pSize && pSize[0] > 0) ? pSize[0] : (timeLabel.get_preferred_width(-1)[1] || 350);
        const rawTimeH = (pSize && pSize[1] > 0) ? pSize[1] : (timeLabel.get_preferred_height(-1)[1] || 166);
        const effectiveTimeW = Math.min(rawTimeW, monitorWidth);
        const effectiveTimeH = Math.max(120, Math.min(250, Math.ceil(rawTimeH)));
        const timeX = Math.round((monitorWidth - effectiveTimeW) / 2);

        timeLabel.set_position(timeX, timeY);
        timeLabel.set_size(effectiveTimeW, effectiveTimeH);
        if (timeLabel.clutter_text) {
            timeLabel.clutter_text.set_line_alignment(Pango.Alignment.CENTER);
            timeLabel.clutter_text.set_x_align(Clutter.ActorAlign.CENTER);
        }
        timeLabel.set_x_align(Clutter.ActorAlign.CENTER);
        timeLabel.visible = true;
        timeLabel.opacity = 255;

        wrapper.set_position(monitorX, topY);
        wrapper.set_size(monitorWidth, timeY + effectiveTimeH + 20);
        wrapper.set_pivot_point(0.5, 0.5);
        this.glass?.sync();
    }

    positionHint() {
        if (!this.hint) return;
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor) return;
        const monitorX = monitor.x;
        const monitorY = monitor.y;
        const monitorWidth = monitor.width;
        const monitorHeight = monitor.height;

        this.hint.set_width(-1);
        const [, natWidth] = this.hint.get_preferred_width(-1);
        const [, natHeight] = this.hint.get_preferred_height(-1);

        const notifBox = this._extension._dialog?._notificationsBox;
        const notifHeight = notifBox?.visible ? notifBox.height : 0;

        const idealY = monitorY + Math.floor(monitorHeight * HINT_VERTICAL_FRACTION);
        const notifTop = monitorY + monitorHeight - notifHeight - HINT_NOTIF_MARGIN - natHeight;
        const y = Math.min(idealY, notifTop);

        const x = monitorX + Math.floor((monitorWidth - natWidth) / 2);
        this.hint.set_position(x, y);
        this.hint.set_width(natWidth);
    }

    getClockAnimationParams() {
        const monitor = Main.layoutManager.primaryMonitor;
        const monitorY = monitor ? monitor.y : 0;
        const clockY = this.clockWrapper?.y ?? 0;
        const [, natHeight] = this.clockWrapper?.get_preferred_height(-1) ?? [0, 0];
        const [, dateHeight] = this.dateLabel?.get_preferred_height(-1) ?? [0, DATE_LABEL_HEIGHT];
        const [, timeHeight] = this.timeLabel?.get_preferred_height(-1) ?? [0, TIME_LABEL_HEIGHT_FALLBACK];
        const clockHeight = Math.max(natHeight, dateHeight + timeHeight, DATE_LABEL_HEIGHT + timeHeight);

        return {
            fadeOutScale: FADE_OUT_SCALE,
            slideUpDistance: Math.ceil(Math.max(128, clockY - monitorY + clockHeight + 48)),
        };
    }

    teardown(dialog, lockDialogGroup) {
        if (this.timeLabel) {
            this.timeLabel.disconnectObject(this);
        }
        if (this.hint) {
            this.hint.disconnectObject(this);
        }
        if (this.hintContainer) {
            if (this.overflowLabel) {
                this.hintContainer.remove_child(this.overflowLabel);
                this.overflowLabel.destroy();
                this.overflowLabel = null;
            }
            if (this.hint) {
                this.hintContainer.remove_child(this.hint);
            }
            if (lockDialogGroup) {
                lockDialogGroup.remove_child(this.hintContainer);
            }
            this.hintContainer.destroy();
            this.hintContainer = null;
        }
        if (this.glass) {
            this.glass.destroy();
            this.glass = null;
        }
        if (this.clockWrapper) {
            if (this.dateLabel)
                this.clockWrapper.remove_child(this.dateLabel);
            if (this.timeLabel)
                this.clockWrapper.remove_child(this.timeLabel);
            if (lockDialogGroup)
                lockDialogGroup.remove_child(this.clockWrapper);
            this.clockWrapper.destroy();
            this.clockWrapper = null;
        }
        this.dateLabel = null;
        this.timeLabel = null;
        this.hint = null;
    }
}
