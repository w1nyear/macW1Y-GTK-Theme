import St from 'gi://St';
import Gio from 'gi://Gio';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Layout from 'resource:///org/gnome/shell/ui/layout.js';
import * as utils from '../conveniences/utils.js';
import { t, tf } from './mac_i18n.js';

const BlurModule = await utils.import_in_shell_only('gi://Blur');
const Shell = await utils.import_in_shell_only('gi://Shell');
const BlurOrShell = utils.is_usable_blur_module(BlurModule) ? BlurModule : Shell;

const MAX_VISIBLE_BANNERS = 4;
const DEFAULT_TIMEOUT_MS = 6000;
const HIDE_TIMEOUT_MS = 3000;
const SLIDE_DISTANCE = 450;
const ANIM_IN_DURATION = 320;
const ANIM_OUT_DURATION = 260;






export function safePangoMarkup(rawText) {
    if (!rawText || typeof rawText !== 'string') return '';
    let text = rawText.replace(/\r\n/g, '\n');


    text = text.replace(/&lt;(\/?[a-zA-Z0-9]+(?:\s+[^&>]*)?)&gt;/gi, '<$1>');
    text = text.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#39;/g, "'");


    text = text.replace(/<br\s*\/?>/gi, '\n');
    text = text.replace(/<p\b[^>]*>/gi, '').replace(/<\/p>/gi, '\n');


    text = text.replace(/<strong\b[^>]*>(.*?)<\/strong>/gi, '<b>$1</b>');
    text = text.replace(/<em\b[^>]*>(.*?)<\/em>/gi, '<i>$1</i>');
    text = text.replace(/<code\b[^>]*>(.*?)<\/code>/gi, '<tt>$1</tt>');
    text = text.replace(/<pre\b[^>]*>(.*?)<\/pre>/gi, '<tt>$1</tt>');
    text = text.replace(/<strike\b[^>]*>(.*?)<\/strike>/gi, '<s>$1</s>');
    text = text.replace(/<del\b[^>]*>(.*?)<\/del>/gi, '<s>$1</s>');
    text = text.replace(/<a\b[^>]*>(.*?)<\/a>/gi, '<u>$1</u>');



    text = text.replace(/(\*\*|__)(.*?)\1/g, '<b>$2</b>');

    text = text.replace(/(~~)(.*?)\1/g, '<s>$2</s>');

    text = text.replace(/`([^`]+)`/g, '<tt>$1</tt>');

    text = text.replace(/(^|[^\w])(\*|_)([^\*_]+?)\2([^\w]|$)/g, '$1<i>$3</i>$4');


    text = text.replace(/<\/?(?!b\b|i\b|u\b|s\b|tt\b|span\b|sub\b|sup\b|big\b|small\b)[a-zA-Z0-9_-]+(?:\s+[^>]*)?>/gi, '');


    const allowedTags = ['b', 'i', 'u', 's', 'tt', 'span', 'sub', 'sup', 'big', 'small'];
    for (const tag of allowedTags) {
        const openMatches = text.match(new RegExp('<' + tag + '(?:\\s+[^>]*)?>', 'gi')) || [];
        const closeMatches = text.match(new RegExp('<\/' + tag + '>', 'gi')) || [];
        const openCount = openMatches.length;
        const closeCount = closeMatches.length;

        if (closeCount > openCount) {
            let excess = closeCount - openCount;
            text = text.replace(new RegExp('<\/' + tag + '>', 'gi'), (match) => {
                if (excess > 0) {
                    excess--;
                    return '';
                }
                return match;
            });
        } else if (openCount > closeCount) {
            const deficit = openCount - closeCount;
            for (let d = 0; d < deficit; d++) {
                text += '</' + tag + '>';
            }
        }
    }


    text = text.replace(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/g, '&amp;');

    try {
        Pango.parse_markup(text, -1, '');
        return text;
    } catch (e) {

        let stripped = rawText
            .replace(/&lt;(\/?[a-zA-Z0-9_-]+(?:\s+[^&>]*)?)&gt;/gi, '')
            .replace(/<[^>]+>/g, '')
            .replace(/(\*\*|__|\*|_|~~|`)/g, '');
        return GLib.markup_escape_text(stripped, -1);
    }
}

export function setLabelMarkup(label, rawText) {
    if (!label || !label.clutter_text) return;
    try {
        const markup = safePangoMarkup(rawText);
        label.clutter_text.use_markup = true;
        label.clutter_text.set_markup(markup);
    } catch (_) {
        label.clutter_text.use_markup = false;
        let clean = (rawText || '')
            .replace(/&lt;(\/?[a-zA-Z0-9_-]+(?:\s+[^&>]*)?)&gt;/gi, '')
            .replace(/<[^>]+>/g, '')
            .replace(/(\*\*|__|\*|_|~~|`)/g, '');
        label.clutter_text.set_text(clean);
    }
}








export function formatNotificationTimestamp(datetime) {
    let dt = datetime;
    if (!dt) {
        dt = GLib.DateTime.new_now_local();
    } else if (typeof dt.to_local === 'function') {
        dt = dt.to_local();
    }

    const now = GLib.DateTime.new_now_local();
    const today = GLib.DateTime.new_local(now.get_year(), now.get_month(), now.get_day_of_month(), 0, 0, 0);
    const notifDay = GLib.DateTime.new_local(dt.get_year(), dt.get_month(), dt.get_day_of_month(), 0, 0, 0);

    const diffSeconds = today.to_unix() - notifDay.to_unix();
    const diffDays = Math.round(diffSeconds / 86400);

    const timeStr = dt.format('%H:%M');

    if (diffDays <= 0) {
        return timeStr;
    } else if (diffDays === 1) {
        return tf('time_yesterday', { time: timeStr }, `Yesterday, ${timeStr}`);
    } else if (dt.get_year() === now.get_year()) {
        return `${dt.format('%d.%m')}, ${timeStr}`;
    } else {
        return `${dt.format('%d.%m.%Y')}, ${timeStr}`;
    }
}





export function formatRelativeNotifAge(datetime) {
    const now = GLib.DateTime.new_now_local();
    let dt = datetime;
    if (!dt)
        dt = now;
    const diffSec = Math.max(0, now.to_unix() - dt.to_unix());
    const min = Math.floor(diffSec / 60);
    if (min < 1)
        return t('time_just_now', 'just now');
    if (min < 60)
        return tf('time_mins_ago', { min }, `${min}m ago`);
    const h = Math.floor(min / 60);
    if (h < 24)
        return tf('time_hours_ago', { h }, `${h}h ago`);
    const d = Math.floor(h / 24);
    if (d < 7)
        return tf('time_days_ago', { d }, `${d}d ago`);
    return formatNotificationTimestamp(dt);
}

export function updateMacNotificationBadge(badge, count) {
    if (!badge) return;
    const n = Number(count) || 0;
    if (n <= 1) {
        badge.visible = false;
        return;
    }
    const str = `${n}`;
    badge.text = str;
    badge.visible = true;

    const baseStyle = 'background-color: #ffffff !important; color: #000000 !important; font-size: 11px !important; font-weight: 700 !important; border-radius: 9999px !important; text-align: center; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.40) !important; margin: 0 !important; line-height: 18px !important;';

    if (str.length <= 1) {
        badge.set_style(`${baseStyle} width: 18px !important; min-width: 18px !important; max-width: 18px !important; height: 18px !important; min-height: 18px !important; max-height: 18px !important; padding: 0 !important;`);
        try { badge.set_size(18, 18); } catch (_) {}
    } else {
        badge.set_style(`${baseStyle} width: auto !important; min-width: 18px !important; max-width: none !important; height: 18px !important; min-height: 18px !important; max-height: 18px !important; padding: 0px 5px !important;`);
        try { badge.set_size(-1, 18); } catch (_) {}
    }
}
globalThis._macUpdateNotificationBadge = updateMacNotificationBadge;

export function buildNotificationCard(source, notification, options = {}) {
    const {
        width = 440,
        onClose = null,
        onClick = null,
    } = options;


    let isDark = true;
    try {
        const iface = new Gio.Settings({ schema: 'org.gnome.desktop.interface' });
        const scheme = iface.get_string('color-scheme');
        if (scheme === 'prefer-dark') isDark = true;
        else if (scheme === 'prefer-light') isDark = false;
        else {
            const gtk = iface.get_string('gtk-theme') || '';
            isDark = gtk.toLowerCase().includes('dark');
        }
    } catch (_) {
        isDark = true;
    }

    let shadowVal = 0.25;
    try {
        const confPath = GLib.build_filenamev([GLib.get_user_config_dir(), 'mac-styling', 'styling.json']);
        if (GLib.file_test(confPath, GLib.FileTest.EXISTS)) {
            const [ok, bytes] = GLib.file_get_contents(confPath);
            if (ok && bytes) {
                const data = JSON.parse(new TextDecoder().decode(bytes));
                if (typeof data.notification_shadow === 'number')
                    shadowVal = Math.max(0, Math.min(100, data.notification_shadow)) / 100.0;
                else if (typeof data.spotlight_shadow === 'number')
                    shadowVal = Math.max(0, Math.min(100, data.spotlight_shadow)) / 100.0;
            }
        }
    } catch (_) {}

    let shadowCss = 'box-shadow: none !important;';
    let shadowHoverCss = 'box-shadow: none !important;';
    if (shadowVal > 0.02) {
        const sAlpha = (shadowVal * (isDark ? 0.35 : 0.18)).toFixed(2);
        const sBlur = Math.round(shadowVal * 24);
        const sY = Math.round(shadowVal * 6);
        shadowCss = `box-shadow: 0 ${sY}px ${sBlur}px rgba(0, 0, 0, ${sAlpha}) !important;`;
        const hAlpha = (shadowVal * (isDark ? 0.42 : 0.22)).toFixed(2);
        const hBlur = Math.round(shadowVal * 28);
        const hY = Math.round(shadowVal * 8);
        shadowHoverCss = `box-shadow: 0 ${hY}px ${hBlur}px rgba(0, 0, 0, ${hAlpha}) !important;`;
    }

    let notifRadius = 18;
    try {
        const f = Gio.File.new_for_path(GLib.get_home_dir() + '/.config/mac-styling/styling.json');
        if (f.query_exists(null)) {
            const [ok, b] = f.load_contents(null);
            if (ok) {
                const d = JSON.parse(new TextDecoder().decode(b));
                if (typeof d.notif_radius === 'number') notifRadius = Math.max(0, Math.min(48, d.notif_radius));
            }
        }
    } catch (_) {}

    const CARD_BASE_STYLE = isDark
        ? `background-color: rgba(30, 30, 32, 0.40) !important; border: 1px solid rgba(255, 255, 255, 0.16) !important; border-radius: ${notifRadius}px !important; ${shadowCss}`
        : `background-color: rgba(255, 255, 255, 0.40) !important; border: 1px solid rgba(255, 255, 255, 0.35) !important; border-radius: ${notifRadius}px !important; ${shadowCss}`;
    const CARD_HOVER_STYLE = isDark
        ? `background-color: rgba(45, 45, 48, 0.50) !important; border: 1px solid rgba(255, 255, 255, 0.22) !important; border-radius: ${notifRadius}px !important; ${shadowHoverCss}`
        : `background-color: rgba(255, 255, 255, 0.52) !important; border: 1px solid rgba(255, 255, 255, 0.45) !important; border-radius: ${notifRadius}px !important; ${shadowHoverCss}`;

    const CARD_PILL_STYLE = CARD_BASE_STYLE.replace(`border-radius: ${notifRadius}px !important;`, 'border-radius: 9999px !important;');
    const CARD_MID_STYLE = CARD_BASE_STYLE;

    const banner = new St.Button({
        style_class: 'mac-notification-banner',
        can_focus: true,
        reactive: true,
        track_hover: true,
        x_expand: false,
        y_expand: false,
        clip_to_allocation: false,
        layout_manager: new Clutter.BinLayout(),
    });
    banner.set_style(CARD_BASE_STYLE);
    if (width) {
        try { banner.set_width(width); } catch (_) {}
    }

    try {
        if (BlurOrShell?.BlurEffect) {
            let blurRad = 15;
            try {
                const f = Gio.File.new_for_path(GLib.get_home_dir() + '/.config/mac-styling/styling.json');
                if (f.query_exists(null)) {
                    const [ok, b] = f.load_contents(null);
                    if (ok) {
                        const d = JSON.parse(new TextDecoder().decode(b));
                        if (d.notification_blur !== undefined) blurRad = Number(d.notification_blur);
                    }
                }
            } catch (_) {}
            const blurParams = {
                name: 'notif-card-blur',
                mode: BlurOrShell.BlurMode?.BACKGROUND ?? 1,
                radius: blurRad,
            };
            const supportsCorner = Boolean(
                BlurOrShell.BlurEffect.list_properties?.()
                    ?.some?.(p => p.name === 'corner-radius')
            );
            if (supportsCorner) {
                blurParams.corner_radius = notifRadius;
            }
            const blurEffect = new BlurOrShell.BlurEffect(blurParams);
            banner.add_effect(blurEffect);
        }
    } catch (e) {
        console.warn(`[notifications_v4] Error adding BlurEffect to banner: ${e}`);
    }


    const mainBox = new St.BoxLayout({
        ...('orientation' in St.BoxLayout.prototype
                ? { orientation: Clutter.Orientation.HORIZONTAL }
                : { orientation: Clutter.Orientation.HORIZONTAL }),
        x_expand: true,
        y_expand: true,
        clip_to_allocation: true,
        style: 'padding: 13px 10px 14px 14px !important; spacing: 12px !important;',
    });
    banner.set_child(mainBox);


    const gicon = notification.gicon || source?.icon || source?.app?.get_app_info()?.get_icon() || null;
    const iconWrapper = new St.Widget({
        layout_manager: new Clutter.BinLayout(),
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.START,
        clip_to_allocation: false,
        style: 'width: 44px !important; height: 44px !important; margin-top: 2px !important;',
    });

    const iconBin = new St.Bin({
        style_class: 'mac-notification-icon-bin',
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
        clip_to_allocation: true,
        style: 'width: 44px !important; height: 44px !important; border-radius: 10px !important; background-color: rgba(255, 255, 255, 0.12) !important;',
    });
    const iconParams = {
        icon_size: 44,
        style_class: 'mac-notification-app-icon',
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
    };
    if (gicon) {
        iconParams.gicon = gicon;
    } else {
        iconParams.icon_name = 'dialog-information-symbolic';
    }
    const icon = new St.Icon(iconParams);
    iconBin.set_child(icon);
    iconWrapper.add_child(iconBin);

    const countBadge = new St.Label({
        text: '',
        style_class: 'mac-notification-count-badge',
        style: 'background-color: #ffffff !important; color: #000000 !important; font-size: 11px !important; font-weight: 700 !important; border-radius: 9999px !important; width: 18px !important; min-width: 18px !important; max-width: 18px !important; height: 18px !important; min-height: 18px !important; max-height: 18px !important; padding: 0 !important; margin: 0 !important; text-align: center; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.40) !important; line-height: 18px !important;',
        x_align: Clutter.ActorAlign.END,
        y_align: Clutter.ActorAlign.START,
        translation_x: 5,
        translation_y: -4,
        visible: false,
    });
    iconWrapper.add_child(countBadge);
    mainBox.add_child(iconWrapper);

    const bannerWidth = (typeof options?.width === 'number' && options.width > 0) ? options.width : 440;
    const padH = 28;
    const iconW = 56;
    const railW = 76;
    const contentW = Math.max(120, bannerWidth - padH - iconW - railW);


    const contentBox = new St.BoxLayout({
        ...('orientation' in St.BoxLayout.prototype
                ? { orientation: Clutter.Orientation.VERTICAL }
                : { orientation: Clutter.Orientation.VERTICAL }),
        x_expand: false,
        y_align: Clutter.ActorAlign.START,
        style_class: 'mac-notification-content-box',
        style: 'spacing: 2px !important;',
    });
    contentBox.set_width(contentW);
    contentBox.min_width = contentW;
    contentBox.max_width = contentW;
    mainBox.add_child(contentBox);


    const appHeaderBox = new St.BoxLayout({
        ...('orientation' in St.BoxLayout.prototype
                ? { orientation: Clutter.Orientation.HORIZONTAL }
                : { orientation: Clutter.Orientation.HORIZONTAL }),
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    contentBox.add_child(appHeaderBox);

    const isUrgent = (notification.urgency === 2);

    const appLabel = new St.Label({
        text: isUrgent ? t('urgent', 'URGENT') : (source?.title || t('notification', 'Notification')),
        style_class: isUrgent ? 'mac-notification-urgent' : 'mac-notification-app-name',
        y_align: Clutter.ActorAlign.CENTER,
    });
    appLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    appHeaderBox.add_child(appLabel);



    const rightRail = new St.Widget({
        layout_manager: new Clutter.BinLayout(),
        y_align: Clutter.ActorAlign.START,
        x_align: Clutter.ActorAlign.END,
    });
    rightRail.set_width(railW);
    rightRail.min_width = railW;
    rightRail.max_width = railW;
    rightRail.x_expand = false;
    mainBox.add_child(rightRail);

    const timeLabel = new St.Label({
        text: formatRelativeNotifAge(notification.datetime),
        style_class: 'mac-notification-time',
        x_align: Clutter.ActorAlign.END,
        y_align: Clutter.ActorAlign.START,
        style: 'color: rgba(255, 255, 255, 0.55) !important; font-size: 12px !important; margin-top: 3px !important;',
    });
    timeLabel.opacity = 255;
    timeLabel.visible = true;

    const extDir = `${GLib.get_home_dir()}/.local/share/gnome-shell/extensions/blur-my-shell@aunetx`;
    const closeIconPath = `${extDir}/assets/close.png`;
    const closeHoverIconPath = `${extDir}/assets/close-button-hover.png`;
    const giconNormal = Gio.icon_new_for_string(closeIconPath);
    const giconHover = Gio.icon_new_for_string(closeHoverIconPath);
    let closeIcon = new St.Icon({
        gicon: giconNormal,
        icon_size: 12,
    });
    const closeBtn = new St.Button({
        style_class: 'mac-notification-close-btn',
        child: closeIcon,
        x_align: Clutter.ActorAlign.END,
        y_align: Clutter.ActorAlign.START,
        reactive: true,
        can_focus: true,
        style: 'background-color: rgba(255, 255, 255, 0.14) !important; border: none !important; box-shadow: none !important; border-radius: 9999px !important; padding: 5px !important; width: 22px !important; height: 22px !important; margin-top: -6px !important; margin-right: -6px !important;',
    });
    closeBtn.opacity = 0;
    closeBtn.visible = false;
    closeBtn.connect('notify::hover', () => {
        closeIcon.gicon = closeBtn.hover ? giconHover : giconNormal;
        try {
            closeBtn.set_style(closeBtn.hover
                ? 'background-color: rgba(255, 255, 255, 0.26) !important; border: none !important; border-radius: 9999px !important; padding: 5px !important; width: 22px !important; height: 22px !important; margin-top: -6px !important; margin-right: -6px !important;'
                : 'background-color: rgba(255, 255, 255, 0.14) !important; border: none !important; border-radius: 9999px !important; padding: 5px !important; width: 22px !important; height: 22px !important; margin-top: -6px !important; margin-right: -6px !important;');
        } catch (_) {}
    });
    rightRail.add_child(timeLabel);
    banner.add_child(closeBtn);


    const rawTitle = (notification.title || '').trim();
    const appName = (source?.title || '').trim();
    const isDuplicateTitle = rawTitle.toLowerCase() === appName.toLowerCase();
    const titleLabel = new St.Label({
        style_class: 'mac-notification-title',
        x_expand: true,
    });
    if (rawTitle && !isDuplicateTitle) {
        setLabelMarkup(titleLabel, rawTitle);
        titleLabel.clutter_text.line_wrap = true;
        titleLabel.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        titleLabel.visible = true;
        contentBox.add_child(titleLabel);
    } else {
        titleLabel.visible = false;
    }


    const bodyText = notification.bannerBodyText || notification.body || '';
    const bodyLabel = new St.Label({
        style_class: 'mac-notification-body',
        x_expand: true,
    });
    setLabelMarkup(bodyLabel, bodyText);
    bodyLabel.clutter_text.single_line_mode = false;
    bodyLabel.clutter_text.line_wrap = true;
    bodyLabel.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    bodyLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    contentBox.add_child(bodyLabel);


    let actionsBox = null;
    if (notification.actions && notification.actions.length > 0) {
        actionsBox = new St.BoxLayout({
            style_class: 'mac-notification-actions-box',
            ...('orientation' in St.BoxLayout.prototype
                ? { orientation: Clutter.Orientation.HORIZONTAL }
                : { orientation: Clutter.Orientation.HORIZONTAL }),
            x_expand: false,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'margin-top: 4px !important; margin-bottom: 2px !important; spacing: 6px !important;',
            visible: true,
            opacity: 255,
        });
        actionsBox.set_width(contentW);
        actionsBox.max_width = contentW;
        for (const action of notification.actions) {
            const actBtn = new St.Button({
                style_class: 'mac-notification-action-btn',
                label: action.label,
                reactive: true,
                can_focus: true,
                x_expand: false,
                style: 'background-color: rgba(255, 255, 255, 0.16) !important; color: #ffffff !important; border: 1px solid rgba(255, 255, 255, 0.14) !important; border-radius: 9999px !important; padding: 1px 10px !important; min-height: 14px !important; height: 16px !important; font-size: 10px !important; font-weight: 600 !important; margin-right: 6px;',
            });
            actBtn.connect('notify::hover', () => {
                actBtn.set_style(actBtn.hover
                    ? 'background-color: rgba(255, 255, 255, 0.26) !important; color: #ffffff !important; border: 1px solid rgba(255, 255, 255, 0.20) !important; border-radius: 9999px !important; padding: 1px 10px !important; min-height: 14px !important; height: 16px !important; font-size: 10px !important; font-weight: 600 !important; margin-right: 6px;'
                    : 'background-color: rgba(255, 255, 255, 0.16) !important; color: #ffffff !important; border: 1px solid rgba(255, 255, 255, 0.14) !important; border-radius: 9999px !important; padding: 1px 10px !important; min-height: 14px !important; height: 16px !important; font-size: 10px !important; font-weight: 600 !important; margin-right: 6px;');
            });
            actBtn.connect('clicked', () => {
                try { action.activate(); } catch (e) { logError(e); }
                if (onClose) onClose(cardData);
            });
            actionsBox.add_child(actBtn);
        }
        contentBox.add_child(actionsBox);
    }


    let agoTimerId = 0;
    const updateAgo = () => {
        try {
            timeLabel.set_text(formatRelativeNotifAge(notification.datetime));
        } catch (_) {}
    };
    updateAgo();
    agoTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 30, () => {
        updateAgo();
        return GLib.SOURCE_CONTINUE;
    });

    const cardData = {
        banner,
        notification,
        source,
        closeBtn,
        timeLabel,
        titleLabel,
        bodyLabel,
        countBadge,
        actionsBox,
        content: mainBox,
        isClosing: false,
    };

    const dismissCardNow = () => {
        if (cardData.isClosing)
            return Clutter.EVENT_STOP;
        cardData.isClosing = true;
        if (onClose)
            onClose(cardData);
        return Clutter.EVENT_STOP;
    };
    closeBtn.connect('clicked', dismissCardNow);
    closeBtn.connect('button-press-event', dismissCardNow);

    banner.connect('clicked', () => {
        if (cardData.isClosing)
            return;
        if (onClick)
            onClick(cardData);
    });

    const isCardHovered = () => {
        if (banner.hover || closeBtn.hover) return true;
        if (actionsBox && actionsBox.visible) {
            const btns = actionsBox.get_children();
            for (let b of btns) {
                if (b.hover) return true;
            }
        }
        return false;
    };


    const updateHoverState = () => {
        if (cardData.isClosing)
            return;
        const hovered = isCardHovered();
        try {
            banner.set_style(hovered ? CARD_HOVER_STYLE : CARD_BASE_STYLE);
        } catch (_) {}

        closeBtn.remove_all_transitions();
        timeLabel.remove_all_transitions();

        if (hovered) {
            closeBtn.visible = true;
            closeBtn.ease({
                opacity: 255,
                duration: 150,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });

            timeLabel.opacity = 255;
            timeLabel.visible = true;
        } else {
            timeLabel.opacity = 255;
            timeLabel.visible = true;
            closeBtn.ease({
                opacity: 0,
                duration: 150,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    if (!cardData.isClosing && !isCardHovered()) {
                        closeBtn.visible = false;
                    }
                },
            });
        }
    };

    banner.connect('notify::hover', updateHoverState);
    closeBtn.connect('notify::hover', updateHoverState);
    if (actionsBox) {
        actionsBox.connect('notify::hover', updateHoverState);
        for (const actBtn of actionsBox.get_children()) {
            actBtn.connect('notify::hover', updateHoverState);
        }
    }

    banner.connect('destroy', () => {
        cardData.isClosing = true;
        if (agoTimerId) {
            try { GLib.Source.remove(agoTimerId); } catch (_) {}
            agoTimerId = 0;
        }
    });


    cardData.baseStyle = CARD_BASE_STYLE;
    cardData.hoverStyle = CARD_HOVER_STYLE;
    cardData.pillStyle = CARD_PILL_STYLE;
    cardData.midStyle = CARD_MID_STYLE;

    cardData.updateExpansion = () => {};
    cardData.updateHoverState = updateHoverState;
    cardData.refreshAgo = updateAgo;
    banner._updateExpansion = cardData.updateExpansion;
    banner._updateHoverState = updateHoverState;

    return cardData;
}
globalThis._macBuildNotificationCard = buildNotificationCard;







export class MacNotificationGroup {
    constructor(groupKey, options = {}) {
        this.groupKey = groupKey;
        this.options = options;
        this.isExpanded = false;
        this.items = [];
        this.isClosing = false;
        this.hovered = false;
        this.timeoutId = 0;

        this.actor = new St.BoxLayout({
            ...('orientation' in St.BoxLayout.prototype
                ? { orientation: Clutter.Orientation.VERTICAL }
                : { orientation: Clutter.Orientation.VERTICAL }),
            x_expand: true,
            y_expand: false,
            clip_to_allocation: false,
            reactive: false,
        });
        this.actor._macGroup = this;
        this.actor.getGlassSubcards = () => this.getGlassSubcards();
        this.actor.getGlassRegions = (mon) => this.getGlassRegions(mon);


        this.collapsedContainer = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_expand: false,
            reactive: false,
        });
        this.actor.add_child(this.collapsedContainer);


        this.spacer = new St.Widget({
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            height: 78,
            opacity: 0,
            reactive: false,
        });
        this.collapsedContainer.add_child(this.spacer);


        const handleExpandClick = () => {
            if (!this.isExpanded && this.items.length > 1) {
                this.expand();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        };

        let isDark = true;
        try {
            const iface = new Gio.Settings({ schema: 'org.gnome.desktop.interface' });
            const scheme = iface.get_string('color-scheme');
            if (scheme === 'prefer-dark') isDark = true;
            else if (scheme === 'prefer-light') isDark = false;
            else {
                const gtk = iface.get_string('gtk-theme') || '';
                isDark = gtk.toLowerCase().includes('dark');
            }
        } catch (_) {
            isDark = true;
        }


        let notifRadius = 18;
        try {
            const f = Gio.File.new_for_path(GLib.get_home_dir() + '/.config/mac-styling/styling.json');
            if (f.query_exists(null)) {
                const [ok, b] = f.load_contents(null);
                if (ok) {
                    const d = JSON.parse(new TextDecoder().decode(b));
                    if (typeof d.notif_radius === 'number') notifRadius = Math.max(0, Math.min(48, d.notif_radius));
                }
            }
        } catch (_) {}

        this.layer2 = new St.Widget({
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            height: 78,
            y_align: Clutter.ActorAlign.START,
            visible: false,
            reactive: true,
            style: isDark
                ? `background-color: rgba(30, 32, 38, 0.45) !important; border: 1px solid rgba(255, 255, 255, 0.10) !important; border-top: 1px solid rgba(255, 255, 255, 0.16) !important; border-radius: ${notifRadius}px !important; margin-left: 20px !important; margin-right: 20px !important; box-shadow: 0 4px 14px rgba(0, 0, 0, 0.30) !important;`
                : `background-color: rgba(230, 230, 236, 0.45) !important; border: 1px solid rgba(0, 0, 0, 0.08) !important; border-radius: ${notifRadius}px !important; margin-left: 20px !important; margin-right: 20px !important; box-shadow: 0 4px 14px rgba(0, 0, 0, 0.15) !important;`,
        });
        this.layer2.connect('button-press-event', handleExpandClick);
        this.collapsedContainer.add_child(this.layer2);

        this.layer1 = new St.Widget({
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            height: 78,
            y_align: Clutter.ActorAlign.START,
            visible: false,
            reactive: true,
            style: isDark
                ? `background-color: rgba(36, 38, 44, 0.55) !important; border: 1px solid rgba(255, 255, 255, 0.14) !important; border-top: 1px solid rgba(255, 255, 255, 0.20) !important; border-radius: ${notifRadius}px !important; margin-left: 10px !important; margin-right: 10px !important; box-shadow: 0 4px 14px rgba(0, 0, 0, 0.30) !important;`
                : `background-color: rgba(240, 240, 244, 0.55) !important; border: 1px solid rgba(0, 0, 0, 0.12) !important; border-radius: ${notifRadius}px !important; margin-left: 10px !important; margin-right: 10px !important; box-shadow: 0 4px 14px rgba(0, 0, 0, 0.15) !important;`,
        });
        this.layer1.connect('button-press-event', handleExpandClick);
        this.collapsedContainer.add_child(this.layer1);

        try {
            if (BlurOrShell?.BlurEffect) {
                const p1 = { name: 'layer1-blur', mode: BlurOrShell.BlurMode?.BACKGROUND ?? 1, radius: 20 };
                const p2 = { name: 'layer2-blur', mode: BlurOrShell.BlurMode?.BACKGROUND ?? 1, radius: 18 };
                if (BlurOrShell.BlurEffect.list_properties?.()?.some?.(p => p.name === 'corner-radius')) {
                    p1.corner_radius = notifRadius;
                    p2.corner_radius = notifRadius;
                }
                this.layer1.add_effect(new BlurOrShell.BlurEffect(p1));
                this.layer2.add_effect(new BlurOrShell.BlurEffect(p2));

                let _liveRedrawId = 0;
                const syncLiveRedraw = () => {
                    const shouldRun = this.layer1.visible || this.layer2.visible;
                    if (shouldRun && !_liveRedrawId) {
                        _liveRedrawId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(4, Math.round((globalThis._macGlassIntervalUs || 6060) / 1000)), () => {
                            if (this.layer1?.visible) this.layer1.queue_redraw();
                            if (this.layer2?.visible) this.layer2.queue_redraw();
                            return GLib.SOURCE_CONTINUE;
                        });
                    } else if (!shouldRun && _liveRedrawId) {
                        GLib.source_remove(_liveRedrawId);
                        _liveRedrawId = 0;
                    }
                };
                this.layer1.connect('notify::visible', syncLiveRedraw);
                this.layer2.connect('notify::visible', syncLiveRedraw);
                this.layer1.connect('destroy', () => {
                    if (_liveRedrawId) {
                        GLib.source_remove(_liveRedrawId);
                        _liveRedrawId = 0;
                    }
                });
                syncLiveRedraw();
            }
        } catch (_) {}


        this.topCardBox = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.START,
            reactive: false,
        });
        this.topCardBox.connect('notify::height', () => {
            if (!this.isExpanded && this.items.length > 1) {
                const h = this.topCardBox.height;
                if (h > 40 && h < 300) {
                    this._updateStackLayersGeometry(h);
                }
            }
        });
        this.collapsedContainer.add_child(this.topCardBox);


        this.expandedCardsBox = new St.BoxLayout({
            ...('orientation' in St.BoxLayout.prototype
                ? { orientation: Clutter.Orientation.VERTICAL }
                : { orientation: Clutter.Orientation.VERTICAL }),
            x_expand: true,
            y_expand: false,
            style: 'spacing: 8px;',
            visible: false,
        });
        this.actor.add_child(this.expandedCardsBox);


        this.collapseBtn = new St.Button({
            style_class: 'mac-notification-collapse-btn',
            label: t('collapse', 'Collapse'),
            style: 'background-color: rgba(255, 255, 255, 0.14); color: rgba(255, 255, 255, 0.85); font-size: 11px; font-weight: 500; border-radius: 9999px; padding: 4px 18px; margin: 6px auto 2px auto; border: 1px solid rgba(255, 255, 255, 0.18);',
            x_align: Clutter.ActorAlign.CENTER,
            reactive: true,
            can_focus: true,
            track_hover: true,
        });
        this.collapseBtn.connect('notify::hover', () => {
            this.collapseBtn.set_style(this.collapseBtn.hover
                ? 'background-color: rgba(255, 255, 255, 0.24); color: #ffffff; font-size: 11px; font-weight: 500; border-radius: 9999px; padding: 4px 18px; margin: 6px auto 2px auto; border: 1px solid rgba(255, 255, 255, 0.30);'
                : 'background-color: rgba(255, 255, 255, 0.14); color: rgba(255, 255, 255, 0.85); font-size: 11px; font-weight: 500; border-radius: 9999px; padding: 4px 18px; margin: 6px auto 2px auto; border: 1px solid rgba(255, 255, 255, 0.18);');
        });
        this.collapseBtn.connect('clicked', () => {
            this.collapse();
        });

        this.expandedCardsBox.connect('notify::height', () => {
            if (this.isExpanded && this.options.onGeometryChanged) {
                this.options.onGeometryChanged();
            }
        });
        this.collapsedContainer.connect('notify::height', () => {
            if (!this.isExpanded && this.options.onGeometryChanged) {
                this.options.onGeometryChanged();
            }
        });
    }

    addNotification(source, notification, isPrepend = true) {
        const cardData = buildNotificationCard(source, notification, {
            sigma: this.options.sigma || 3,
            isBanner: this.options.isBanner ?? true,
            onClose: () => {
                this.removeNotification(notification, true);
            },
            onClick: () => {
                if (this.isExpanded) {
                    try { notification.activate(); } catch (e) { logError(e); }
                    this.removeNotification(notification, false);
                } else {
                    if (this.items.length > 1) {
                        this.expand();
                    } else {
                        try { notification.activate(); } catch (e) { logError(e); }
                        this.removeNotification(notification, false);
                    }
                }
            },
        });

        const item = { source, notification, cardData, banner: cardData.banner };

        notification.connectObject('destroy', () => {
            this.removeNotification(notification, false);
        }, cardData.banner);

        const shouldAnimate = isPrepend && this.items.length > 0 && !this.isExpanded;
        const oldTopItem = this.items[0];

        if (isPrepend) {
            this.items.unshift(item);
        } else {
            this.items.push(item);
        }

        if (this.isExpanded) {
            this._renderExpanded();
            return item;
        }

        if (shouldAnimate && oldTopItem?.banner) {
            this._animateNewGrouping(oldTopItem, item);
        } else {
            this._renderCollapsed();
        }

        return item;
    }

    _updateStackLayersGeometry(cardH) {
        if (this.isExpanded) return;
        const effectiveCardH = Math.max(50, Math.round(cardH || 78));
        const extraBottom = (this.items.length >= 3) ? 16 : (this.items.length >= 2 ? 8 : 0);
        this.spacer.height = effectiveCardH + extraBottom;
        this.collapsedContainer.height = effectiveCardH + extraBottom;

        this.layer1.height = effectiveCardH;
        this.layer2.height = effectiveCardH;

        if (this.items.length >= 3) {
            this.layer2.visible = true;
            this.layer2.translation_y = 16;
            this.layer1.visible = true;
            this.layer1.translation_y = 8;
        } else if (this.items.length >= 2) {
            this.layer1.visible = true;
            this.layer1.translation_y = 8;
            this.layer2.visible = false;
        } else {
            this.layer1.visible = false;
            this.layer2.visible = false;
        }
    }

    _animateNewGrouping(oldTopItem, newItem) {
        this.expandedCardsBox.visible = false;
        this.collapsedContainer.visible = true;

        const oldBanner = oldTopItem.banner;
        const newBanner = newItem.banner;

        if (oldBanner.get_parent() !== this.topCardBox) {
            const p = oldBanner.get_parent();
            if (p) p.remove_child(oldBanner);
            this.topCardBox.add_child(oldBanner);
        }

        if (newBanner.get_parent()) {
            newBanner.get_parent().remove_child(newBanner);
        }
        this.topCardBox.add_child(newBanner);

        if (newItem.cardData?.countBadge) {
            updateMacNotificationBadge(newItem.cardData.countBadge, this.items.length);
        }

        const actualH = newBanner.height;
        let [_, prefH] = newBanner.get_preferred_height(380);
        let cardH = (actualH > 40 && actualH < 300) ? actualH : ((prefH > 40 && prefH < 300) ? prefH : 78);
        this._updateStackLayersGeometry(cardH);

        oldBanner.remove_all_transitions();
        oldBanner.set_pivot_point(0.5, 0.5);
        oldBanner.visible = true;

        newBanner.remove_all_transitions();
        newBanner.translation_x = 350;
        newBanner.translation_y = 0;
        newBanner.scale_x = 1.0;
        newBanner.scale_y = 1.0;
        newBanner.opacity = 0;
        newBanner.visible = true;

        if (this.options.onGeometryChanged) {
            this.options.onGeometryChanged();
        }


        oldBanner.ease({
            scale_x: 0.95,
            scale_y: 0.95,
            translation_y: 8,
            opacity: 0,
            duration: 280,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });


        newBanner.ease({
            translation_x: 0,
            opacity: 255,
            duration: 280,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                oldBanner.set_pivot_point(0, 0);
                this._renderCollapsed();
            },
        });
    }

    removeNotification(notification, userDismissed = false) {
        const idx = this.items.findIndex(it => it.notification === notification);
        if (idx === -1) return;

        const [removed] = this.items.splice(idx, 1);

        try {
            if (removed?.banner) {
                removed.banner.remove_all_transitions();
                const parent = removed.banner.get_parent();
                if (parent) parent.remove_child(removed.banner);
                removed.banner.destroy();
            }
        } catch (_) {}

        try {
            if (userDismissed) {
                notification.destroy(2);
            } else if (notification.isTransient) {
                notification.destroy(1);
            }
        } catch (_) {}

        if (this.items.length === 0) {
            this.destroy();
            if (this.options.onEmpty) this.options.onEmpty(this);
        } else {
            if (this.isExpanded && this.items.length === 1) {
                this.collapse();
            } else {
                this._updateView();
            }
        }
    }

    _updateView() {
        if (this.items.length === 0) {
            if (this.options.onEmpty) this.options.onEmpty(this);
            return;
        }

        if (this.isExpanded) {
            this._renderExpanded();
        } else {
            this._renderCollapsed();
        }
    }

    _renderCollapsed() {
        this.expandedCardsBox.visible = false;
        this.expandedCardsBox.remove_all_children();

        this.collapsedContainer.visible = true;

        const topItem = this.items[0];
        if (!topItem) {
            this.topCardBox.remove_all_children();
            this.layer1.visible = false;
            this.layer2.visible = false;
            this.spacer.height = 0;
            return;
        }

        for (const ch of this.topCardBox.get_children()) {
            if (ch !== topItem.banner) {
                ch.remove_all_transitions();
                this.topCardBox.remove_child(ch);
            }
        }

        if (topItem.banner.get_parent() !== this.topCardBox) {
            const p = topItem.banner.get_parent();
            if (p) p.remove_child(topItem.banner);
            this.topCardBox.add_child(topItem.banner);
        }

        topItem.banner.remove_all_transitions();
        topItem.banner.visible = true;
        topItem.banner.opacity = 255;
        topItem.banner.translation_x = 0;
        topItem.banner.translation_y = 0;
        topItem.banner.scale_x = 1.0;
        topItem.banner.scale_y = 1.0;

        if (topItem.cardData?.countBadge) {
            updateMacNotificationBadge(topItem.cardData.countBadge, this.items.length);
        }

        const actualH = topItem.banner.height;
        let [_, prefH] = topItem.banner.get_preferred_height(380);
        let cardH = (actualH > 40 && actualH < 300) ? actualH : ((prefH > 40 && prefH < 300) ? prefH : 78);
        this._updateStackLayersGeometry(cardH);

        if (!topItem.banner._macAllocConnId) {
            topItem.banner._macAllocConnId = topItem.banner.connect('notify::allocation', () => {
                if (!this.isExpanded && topItem.banner.height > 40) {
                    this._updateStackLayersGeometry(topItem.banner.height);
                }
            });
        }

        if (this.options.onGeometryChanged) {
            this.options.onGeometryChanged();
        }
    }

    _renderExpanded() {
        this.collapsedContainer.visible = false;
        this.topCardBox.remove_all_children();

        this.expandedCardsBox.visible = true;
        this.expandedCardsBox.remove_all_children();

        for (const item of this.items) {
            if (item.cardData?.countBadge) {
                item.cardData.countBadge.visible = false;
            }
            if (item.banner.get_parent()) {
                item.banner.get_parent().remove_child(item.banner);
            }
            this.expandedCardsBox.add_child(item.banner);
            item.banner.visible = true;
            item.banner.opacity = 255;
            item.banner.translation_x = 0;
            item.banner.translation_y = 0;
            item.banner.scale_x = 1.0;
            item.banner.scale_y = 1.0;
        }
        this.expandedCardsBox.add_child(this.collapseBtn);
        this.collapseBtn.visible = true;
        this.collapseBtn.opacity = 255;

        if (this.options.onGeometryChanged) {
            this.options.onGeometryChanged();
        }
    }

    expand() {
        if (this.isExpanded || this.items.length <= 1) return;
        this.isExpanded = true;

        let targetExpH = 0;
        for (const it of this.items) {
            let bH = 78;
            if (it.banner) {
                let [_, bNat] = it.banner.get_preferred_height(380);
                if (bNat > 30 && bNat < 500) bH = bNat;
                else if (it.banner.height > 30 && it.banner.height < 500) bH = it.banner.height;
            }
            targetExpH += Math.round(bH) + 8;
        }
        targetExpH += 36;
        if (typeof globalThis._macOnCardTargetHeightChange === 'function') {
            globalThis._macOnCardTargetHeightChange(this.actor, targetExpH, this.actor.height, true);
        }

        this.collapsedContainer.ease({
            opacity: 0,
            duration: 120,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                this.collapsedContainer.visible = false;
                this.collapsedContainer.opacity = 255;
            }
        });

        this.topCardBox.remove_all_children();

        this.expandedCardsBox.visible = true;
        this.expandedCardsBox.remove_all_children();


        for (let i = 0; i < this.items.length; i++) {
            const item = this.items[i];
            const banner = item.banner;
            if (item.cardData?.countBadge) {
                item.cardData.countBadge.visible = false;
            }
            if (banner.get_parent()) {
                banner.get_parent().remove_child(banner);
            }
            this.expandedCardsBox.add_child(banner);
            banner.visible = true;

            banner.opacity = 0;
            banner.translation_x = 0;
            banner.translation_y = -20 * (i + 1);
            banner.scale_x = 0.96;
            banner.scale_y = 0.96;

            banner.ease({
                opacity: 255,
                translation_y: 0,
                scale_x: 1.0,
                scale_y: 1.0,
                duration: 240 + i * 40,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: () => {
                    if (this.options.onGeometryChanged) this.options.onGeometryChanged();
                }
            });
        }

        this.collapseBtn.opacity = 0;
        this.expandedCardsBox.add_child(this.collapseBtn);
        this.collapseBtn.ease({
            opacity: 255,
            duration: 280,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });

        if (this.options.onExpand) this.options.onExpand(this);
        if (this.options.onGeometryChanged) this.options.onGeometryChanged();
    }

    collapse() {
        if (!this.isExpanded) return;
        this.isExpanded = false;

        let topH = 78;
        if (this.items[0]?.banner) {
            let [_, tNat] = this.items[0].banner.get_preferred_height(380);
            if (tNat > 30 && tNat < 300) topH = tNat;
            else if (this.items[0].banner.height > 30 && this.items[0].banner.height < 300) topH = this.items[0].banner.height;
        }
        const extra = (this.items.length >= 3) ? 16 : (this.items.length >= 2 ? 8 : 0);
        const targetCollH = topH + extra;
        if (typeof globalThis._macOnCardTargetHeightChange === 'function') {
            globalThis._macOnCardTargetHeightChange(this.actor, targetCollH, this.actor.height, false);
        }

        const count = this.items.length;
        for (let i = 1; i < count; i++) {
            const item = this.items[i];
            item.banner.ease({
                opacity: 0,
                translation_y: -16 * i,
                duration: 160,
                mode: Clutter.AnimationMode.EASE_IN_QUAD,
            });
        }
        this.collapseBtn.ease({
            opacity: 0,
            duration: 140,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
        });

        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 160, () => {
            this._renderCollapsed();
            return GLib.SOURCE_REMOVE;
        });

        if (this.options.onCollapse) this.options.onCollapse(this);
        if (this.options.onGeometryChanged) this.options.onGeometryChanged();
    }

    getGlassSubcards() {
        if (!this.actor.visible || this.isClosing) return [];
        if (!this.isExpanded) {
            const top = this.items[0];
            return top && top.banner.visible ? [top.banner] : [];
        } else {
            return this.items.map(it => it.banner).filter(b => b.visible);
        }
    }

    getGlassRegions(monitor) {
        if (!this.actor.visible || this.isDestroyed) return [];
        const regions = [];

        if (!this.isExpanded) {
            const topItem = this.items[0];
            if (topItem && topItem.banner.visible) {
                const [absX, absY] = topItem.banner.get_transformed_position();
                const [w, h] = topItem.banner.get_transformed_size();
                if (w > 0 && h > 0 && Number.isFinite(absX) && Number.isFinite(absY) && Number.isFinite(w) && Number.isFinite(h)) {
                    const extraBottom = (this.items.length >= 3) ? 14 : (this.items.length >= 2 ? 8 : 0);
                    regions.push({
                        x: Math.round(absX - monitor.x),
                        y: Math.round(absY - monitor.y),
                        w: Math.max(1, Math.round(w)),
                        h: Math.max(1, Math.round(h + extraBottom)),
                        tintR: 0.0,
                        tintG: 0.0,
                        tintB: 0.0,
                        baseStrength: 0.02,
                    });
                }
            }
        } else {
            for (const item of this.items) {
                const b = item.banner;
                if (!b.visible) continue;
                const [absX, absY] = b.get_transformed_position();
                const [w, h] = b.get_transformed_size();
                if (w > 0 && h > 0 && Number.isFinite(absX) && Number.isFinite(absY) && Number.isFinite(w) && Number.isFinite(h)) {
                    regions.push({
                        x: Math.round(absX - monitor.x),
                        y: Math.round(absY - monitor.y),
                        w: Math.max(1, Math.round(w)),
                        h: Math.max(1, Math.round(h)),
                        tintR: 0.0,
                        tintG: 0.0,
                        tintB: 0.0,
                        baseStrength: 0.02,
                    });
                }
            }
        }
        return regions;
    }

    destroy() {
        this.isClosing = true;
        this.isDestroyed = true;
        this.items.forEach(it => {
            try { it.notification.disconnectObject(it.banner); } catch (_) {}
            try {
                it.banner.remove_all_transitions();
                it.cardData?.closeBtn?.remove_all_transitions();
                it.cardData?.timeLabel?.remove_all_transitions();
                it.banner.destroy();
            } catch (_) {}
        });
        this.items = [];
        this.collapseBtn.remove_all_transitions();
        this.collapsedContainer.remove_all_transitions();
        this.actor.remove_all_transitions();
        this.actor.destroy();
    }
}

globalThis._MacNotificationGroup = MacNotificationGroup;
globalThis._macNotificationGroup = MacNotificationGroup;

export const NotificationsController = class NotificationsController {
    constructor(connections, settings, effects_manager) {
        this.connections = connections;
        this.settings = settings;
        this.effects_manager = effects_manager;
        this.enabled = false;
        this._stackBox = null;
        this._glass = null;
        this._activeGroups = new Map();
        this._pendingQueue = [];
        this._origOnRequestBanner = null;
        this._origAddSource = null;
        this.sigma = 3;
        this._bannerStageLoopId = 0;
    }

    enable() {
        if (this.enabled)
            return;

        if (!Main.messageTray) {
            this.connections.connect(Main.layoutManager, 'startup-complete', () => {
                this.enable();
            });
            return;
        }

        this.enabled = true;
        globalThis._macNotificationsController = this;


        this._stackBox = new St.BoxLayout({
            name: 'mac-notification-stack',
            style_class: 'mac-notification-stack',
            ...('orientation' in St.BoxLayout.prototype
                ? { orientation: Clutter.Orientation.VERTICAL }
                : { orientation: Clutter.Orientation.VERTICAL }),
            style: 'spacing: 12px;',
            y_align: Clutter.ActorAlign.START,
            x_align: Clutter.ActorAlign.END,
            x_expand: true,
            y_expand: true,
            reactive: false,
            track_hover: false,
            visible: false,
            clip_to_allocation: false,
        });


        const constraint = new Layout.MonitorConstraint({ primary: true });
        Main.layoutManager.panelBox.bind_property('visible',
            constraint, 'work-area',
            GObject.BindingFlags.SYNC_CREATE);
        this._stackBox.add_constraint(constraint);


        Main.layoutManager.addTopChrome(this._stackBox, {
            trackFullscreen: true,
        });


        if (Main.messageTray?._bannerBin) {
            Main.messageTray._bannerBin.visible = false;
        }


        this._origOnRequestBanner = Main.messageTray._onNotificationRequestBanner.bind(Main.messageTray);
        Main.messageTray._onNotificationRequestBanner = (source, notification) => {
            this._handleNotificationRequest(source, notification);
        };


        this._origAddSource = Main.messageTray._addSource.bind(Main.messageTray);
        Main.messageTray._addSource = (source) => {
            this._origAddSource(source);
            this._hookSource(source);
        };


        for (const source of Main.messageTray.getSources()) {
            this._hookSource(source);
        }


        this._initGlass();


        if (this.settings?.notification?.settings) {
            this.connections.connect(
                this.settings.notification.settings,
                'changed::sigma',
                () => {
                    const s = this.settings.notification.SIGMA ?? 20;
                    this.sigma = s;
                    if (this._glass && !this._glass.is_finalized?.()) {
                        this._glass.setBlurRadius(Math.max(1, Math.round(s / 6)));
                    }
                }
            );
        }
    }

    _getNotifThemeParams() {
        let isDark = true;
        try {
            const iface = new Gio.Settings({ schema: 'org.gnome.desktop.interface' });
            const scheme = iface.get_string('color-scheme');
            if (scheme === 'prefer-dark') isDark = true;
            else if (scheme === 'prefer-light') isDark = false;
            else {
                const gtk = iface.get_string('gtk-theme') || '';
                isDark = gtk.toLowerCase().includes('dark');
            }
        } catch (_) {
            isDark = true;
        }

        const tintVal = isDark ? 0.0 : 1.0;
        const baseStrength = 0.02;
        const tintStrength = 0.02;
        return { isDark, tintVal, baseStrength, tintStrength };
    }

    async _initGlass() {
        if (this._glass && !this._glass.is_finalized?.()) return;
        try {
            const ext = Main.extensionManager.lookup('liquid-glass@thinkingcoding1231.gmail.com');
            const path = ext?.path || `${GLib.get_user_data_dir()}/gnome-shell/extensions/liquid-glass@thinkingcoding1231.gmail.com`;
            const mod = await import(`file://${path}/dist/rendering/backdropGlass.js`);
            const BackdropGlass = mod.BackdropGlass;

            this._glass = new BackdropGlass({
                extensionPath: path,
                settings: ext?.stateObj?._settings || null,
                logger: console,
                owner: 'notification-banner',
            });
            const { tintVal, tintStrength } = this._getNotifThemeParams();
            this._glass.setIsDock(true);
            this._glass.setMultiRegionMode(true);
            this._glass.setCornerRadius(16.0);
            this._glass.setBlurRadius(24.0);
            this._glass.setTintStrength(tintStrength);
            this._glass.setTintColor(tintVal, tintVal, tintVal);
            this._glass.setBrightness(1.0);
            this._glass.setSaturation(1.0);
            this._glass.setContrast(1.0);
            this._glass.setPadding(0);
            try {
                const eff = this._glass.effect || this._glass._effect;
                if (eff) {
                    eff._setFloat('shadow_intensity', 0.0);
                    eff._setFloat('shadow_radius', 0.0);
                    eff._setFloat('shadow_max_radius', 0.0);
                }
            } catch (_) {}
            try { this._glass.set_clip(0, 0, 0, 0); } catch (_) {}
            this._glass.hide();

            if (this._stackBox) {
                Main.layoutManager.uiGroup.insert_child_below(this._glass, this._stackBox);
            }
        } catch (e) {
            console.error(`[NotificationsController] Error initializing BackdropGlass: ${e}`);
        }
    }

    _syncGlass(refreshSources = true) {
        if (!this._glass || this._glass.is_finalized?.()) return;
        if (!this.enabled || !this._activeGroups || this._activeGroups.size === 0) {
            if (this._glass.visible) this._glass.hide();
            if (this._bannerStageLoopId) {
                try { global.stage.disconnect(this._bannerStageLoopId); } catch (_) {}
                this._bannerStageLoopId = 0;
            }
            return;
        }

        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor) return;

        this._glass.set_position(monitor.x, monitor.y);
        this._glass.set_size(monitor.width, monitor.height);
        this._glass.setResolution(monitor.width, monitor.height);

        const regions = [];
        const { tintVal, baseStrength, tintStrength } = this._getNotifThemeParams();

        for (const [key, group] of this._activeGroups) {
            if (!group.actor.visible) continue;
            const groupRegions = group.getGlassRegions(monitor);
            for (const r of groupRegions) {
                r.tintR = tintVal;
                r.tintG = tintVal;
                r.tintB = tintVal;
                r.baseStrength = baseStrength;
                regions.push(r);
            }
        }

        if (!this._bannerStageLoopId && this._activeGroups && this._activeGroups.size > 0) {
            this._bannerStageLoopId = global.stage.connect('before-update', () => {
                if (this._activeGroups && this._activeGroups.size > 0) {
                    this._syncGlass(false);
                } else {
                    if (this._bannerStageLoopId) {
                        try { global.stage.disconnect(this._bannerStageLoopId); } catch (_) {}
                        this._bannerStageLoopId = 0;
                    }
                }
            });
        }

        if (regions.length > 0) {
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (const r of regions) {
                minX = Math.min(minX, r.x);
                minY = Math.min(minY, r.y);
                maxX = Math.max(maxX, r.x + r.w);
                maxY = Math.max(maxY, r.y + r.h);
            }
            const P = 80;
            const clipX = Math.max(0, Math.floor(minX - P));
            const clipY = Math.max(0, Math.floor(minY - P));
            const clipW = Math.min(monitor.width - clipX, Math.ceil(maxX - clipX + 2 * P));
            const clipH = Math.min(monitor.height - clipY, Math.ceil(maxY - clipY + 2 * P));

            try { this._glass.set_clip(clipX, clipY, clipW, clipH); } catch (_) {}
            try { this._glass._windowClones?.applyBgCloneClip?.([clipX + monitor.x, clipY + monitor.y, clipW, clipH]); } catch (_) {}

            this._glass.setTintColor(tintVal, tintVal, tintVal);
            this._glass.setTintStrength(tintStrength);
            this._glass.setBrightness(1.0);
            this._glass.setIsDock(true);
            this._glass.setGlassRegions(regions);
            if (!this._glass.visible) {
                this._glass.show();
                this._glass.opacity = 255;
            }
            if (refreshSources) {
                this._glass.syncSources();
            }
        } else {
            try { this._glass.set_clip(0, 0, 0, 0); } catch (_) {}
            try { this._glass._windowClones?.applyBgCloneClip?.(null); } catch (_) {}
            this._glass.hide();
        }
    }

    _hookSource(source) {
        if (!source || source._macBannerController === this) return;
        source._macBannerController = this;
        source._macBannerHooked = true;
        try { source.disconnectObject(this); } catch (_) {}
        source.connectObject(
            'notification-request-banner', (s, n) => {
                this._handleNotificationRequest(s, n);
            },
            this
        );
    }

    _handleNotificationRequest(source, notification) {
        if (!this.enabled) {
            if (this._origOnRequestBanner) {
                this._origOnRequestBanner(source, notification);
            }
            return;
        }

        const notifCenter = globalThis._macNotificationCenter ||
            Main.extensionManager?.lookup?.('blur-my-shell@aunetx')?.stateObj?._menubar_controller;


        let showBanners = true;
        try {
            const notifSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.notifications' });
            showBanners = notifSettings.get_boolean('show-banners');
        } catch (_) {}

        if (!showBanners) {
            notification.acknowledged = true;
            if (notifCenter && typeof notifCenter.addNotificationQuiet === 'function') {
                notifCenter.addNotificationQuiet(source, notification);
            }
            return;
        }


        const isCenterOpen = (notifCenter?._notifCenterOpen ?? false) ||
            (notifCenter?.isOpen ?? false) ||
            (Main.panel?.statusArea?.dateMenu?.menu?.isOpen ?? false);
        if (isCenterOpen) {
            notification.acknowledged = true;
            try { notification.playSound(); } catch (_e) {   }

            if (notifCenter && typeof notifCenter.addNotificationAnimated === 'function') {
                notifCenter.addNotificationAnimated(source, notification);
            }
            return;
        }


        if (notification.acknowledged)
            return;
        if (notification.urgency === 0)
            return;
        if (!notification.source?.policy?.showBanners && notification.urgency !== 2)
            return;
        if (Main.sessionMode.isLocked && !notification.source?.policy?.showInLockScreen)
            return;
        if (Main.layoutManager.primaryMonitor?.inFullscreen && notification.urgency !== 2)
            return;

        notification.acknowledged = true;
        try { notification.playSound(); } catch (_e) {   }

        if (!this._glass) {
            this._initGlass();
        }


        const groupKey = source?.id || source?.title || 'app';
        let group = this._activeGroups.get(groupKey);

        if (group) {

            group.addNotification(source, notification, true);
            this._startGroupTimer(group, DEFAULT_TIMEOUT_MS);
            this._syncGlass();
        } else {
            if (this._activeGroups.size < MAX_VISIBLE_BANNERS) {
                this._showNewGroup(source, notification, groupKey);
            } else {
                this._pendingQueue.push({ source, notification });
            }
        }
    }

    _showNewGroup(source, notification, groupKey) {
        const group = new MacNotificationGroup(groupKey, {
            sigma: this.sigma,
            isBanner: true,
            onGeometryChanged: () => this._syncGlass(),
            onExpand: (grp) => {
                this._pauseGroupTimer(grp);
                this._syncGlass();
            },
            onCollapse: (grp) => {
                this._startGroupTimer(grp, DEFAULT_TIMEOUT_MS);
                this._syncGlass();
            },
            onEmpty: (grp) => {
                this._dismissGroup(grp);
            },
        });

        group.addNotification(source, notification, true);
        this._activeGroups.set(groupKey, group);
        this._stackBox.add_child(group.actor);
        this._updateVisibility();

        if (this._glass) {
            this._glass._backdropLocked = false;
            if (typeof this._glass.forceRefresh === 'function') {
                this._glass.forceRefresh(1);
            }
            this._syncGlass();
        } else {
            this._syncGlass();
        }

        group.actor.opacity = 0;
        group.actor.translation_x = SLIDE_DISTANCE;
        // Same frame as the card, before-update alone is one frame late
        group.actor.connect('notify::translation-x', () => this._syncGlass(false));
        group.actor.ease({
            opacity: 255,
            translation_x: 0,
            duration: ANIM_IN_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                this._syncGlass();
                if (this._glass) {
                    this._glass.wakeFrameSync?.();
                }
            },
        });

        if (notification.urgency !== 2) {
            this._startGroupTimer(group, DEFAULT_TIMEOUT_MS);
        }
    }

    _startGroupTimer(group, ms) {
        this._pauseGroupTimer(group);
        if (group.isExpanded) return;

        group.timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            group.timeoutId = 0;
            this._dismissGroup(group);
            return GLib.SOURCE_REMOVE;
        });
    }

    _pauseGroupTimer(group) {
        if (group.timeoutId) {
            GLib.source_remove(group.timeoutId);
            group.timeoutId = 0;
        }
    }

    _dismissGroup(group) {
        if (!this._activeGroups.has(group.groupKey) || group.isClosing) return;
        group.isClosing = true;
        this._pauseGroupTimer(group);

        group.actor.remove_all_transitions();
        group.actor.ease({
            opacity: 0,
            translation_x: SLIDE_DISTANCE,
            duration: ANIM_OUT_DURATION,
            mode: Clutter.AnimationMode.EASE_IN_CUBIC,
            onComplete: () => {
                this._activeGroups.delete(group.groupKey);
                if (group.actor.get_parent() === this._stackBox) {
                    this._stackBox.remove_child(group.actor);
                }
                group.destroy();
                this._updateVisibility();
                this._checkPendingQueue();
            },
        });
    }

    _checkPendingQueue() {
        if (this._pendingQueue.length > 0 && this._activeGroups.size < MAX_VISIBLE_BANNERS) {
            const next = this._pendingQueue.shift();
            const groupKey = next.source?.id || next.source?.title || 'app';
            let existing = this._activeGroups.get(groupKey);
            if (existing) {
                existing.addNotification(next.source, next.notification, true);
            } else {
                this._showNewGroup(next.source, next.notification, groupKey);
            }
        }
    }

    _updateVisibility() {
        const hasBanners = this._activeGroups.size > 0;
        this._stackBox.visible = hasBanners;
        this._syncGlass();
    }

    getActiveBanners() {
        const all = [];
        for (const [k, group] of this._activeGroups) {
            for (const item of group.items) {
                all.push({ source: item.source, notification: item.notification, banner: item.banner });
            }
        }
        return all;
    }

    takeActiveBanners() {
        const all = this.getActiveBanners();
        for (const [k, group] of this._activeGroups) {
            this._pauseGroupTimer(group);
            if (group.actor.get_parent() === this._stackBox) {
                this._stackBox.remove_child(group.actor);
            }
            group.destroy();
        }
        this._activeGroups.clear();
        this._pendingQueue = [];
        this._updateVisibility();
        return all;
    }

    dismissAllBanners(immediate = false) {
        if (!this._activeGroups || this._activeGroups.size === 0)
            return;

        const groups = Array.from(this._activeGroups.values());
        this._activeGroups.clear();
        this._pendingQueue = [];

        for (const group of groups) {
            this._pauseGroupTimer(group);
            group.actor.remove_all_transitions();

            if (immediate) {
                if (group.actor.get_parent() === this._stackBox)
                    this._stackBox.remove_child(group.actor);
                group.destroy();
            } else {
                group.actor.ease({
                    opacity: 0,
                    translation_x: SLIDE_DISTANCE,
                    duration: 180,
                    mode: Clutter.AnimationMode.EASE_IN_CUBIC,
                    onComplete: () => {
                        if (group.actor.get_parent() === this._stackBox)
                            this._stackBox.remove_child(group.actor);
                        group.destroy();
                    },
                });
            }
        }

        this._updateVisibility();
    }

    disable() {
        if (!this.enabled)
            return;

        this.enabled = false;
        globalThis._macNotificationsController = null;

        if (this._bannerStageLoopId) {
            try { global.stage.disconnect(this._bannerStageLoopId); } catch (_) {}
            this._bannerStageLoopId = 0;
        }

        if (this._origOnRequestBanner && Main.messageTray) {
            Main.messageTray._onNotificationRequestBanner = this._origOnRequestBanner;
            this._origOnRequestBanner = null;
        }

        if (this._origAddSource && Main.messageTray) {
            Main.messageTray._addSource = this._origAddSource;
            this._origAddSource = null;
        }

        for (const source of (Main.messageTray?.getSources() || [])) {
            if (source._macBannerController === this || source._macBannerHooked) {
                source._macBannerController = null;
                source._macBannerHooked = false;
                try { source.disconnectObject(this); } catch (_) {}
            }
        }

        this.dismissAllBanners(true);

        if (this._glass) {
            try {
                try { this._glass.set_clip(0, 0, 0, 0); } catch (_) {}
            this._glass.hide();
                this._glass.destroy();
            } catch (_) {}
            this._glass = null;
        }

        if (this._stackBox) {
            Main.layoutManager.removeChrome(this._stackBox);
            this._stackBox.destroy();
            this._stackBox = null;
        }

        if (Main.messageTray?._bannerBin) {
            Main.messageTray._bannerBin.visible = true;
        }
    }
};

globalThis._macNotificationsControllerClass = NotificationsController;
