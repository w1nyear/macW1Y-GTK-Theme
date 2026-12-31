import {springTo, PANEL, LIST} from './tahoeSpring.js';
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import Pango from 'gi://Pango';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Util from 'resource:///org/gnome/shell/misc/util.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import { getAppFavorites } from 'resource:///org/gnome/shell/ui/appFavorites.js';
import { _ } from './i18n.js';
import { t, tf } from './mac_i18n.js';
import { applyGradientBlurFade } from './gradientBlurFade.js';

const RECENT_ITEMS_FILE = GLib.build_filenamev([GLib.get_user_data_dir(), 'recently-used.xbel']);
const CLIPBOARD_CACHE_FILE = GLib.build_filenamev([GLib.get_home_dir(), '.cache', 'mac-clipboard', 'history.json']);
const LAUNCHPAD_RECENTS_FILE = GLib.build_filenamev([GLib.get_user_config_dir(), 'mac-styling', 'launchpad_recents.json']);

function loadLaunchpadRecents() {
    if (!GLib.file_test(LAUNCHPAD_RECENTS_FILE, GLib.FileTest.EXISTS)) return [];
    try {
        const [ok, bytes] = GLib.file_get_contents(LAUNCHPAD_RECENTS_FILE);
        if (!ok || !bytes) return [];
        const parsed = JSON.parse(new TextDecoder('utf-8').decode(bytes));
        return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
        return [];
    }
}

function recordLaunchpadApp(app) {
    if (!app) return;
    const id = (typeof app.get_id === 'function') ? app.get_id() : (typeof app === 'string' ? app : null);
    if (!id || id === 'launchpad.desktop') return;
    try {
        let list = loadLaunchpadRecents();
        list = list.filter(x => x !== id);
        list.unshift(id);
        if (list.length > 50) list = list.slice(0, 50);
        const dir = GLib.path_get_dirname(LAUNCHPAD_RECENTS_FILE);
        GLib.mkdir_with_parents(dir, 0o755);
        GLib.file_set_contents(LAUNCHPAD_RECENTS_FILE, JSON.stringify(list, null, 2));
    } catch (_) {}
}
const ICONS_DIR = (() => {
    if (GLib.file_test('/usr/share/mactheme/icons', GLib.FileTest.IS_DIR)) {
        return '/usr/share/mactheme/icons';
    }
    const homeRepo = GLib.build_filenamev([GLib.get_home_dir(), 'macW1Y', 'icons']);
    if (GLib.file_test(homeRepo, GLib.FileTest.IS_DIR)) {
        return homeRepo;
    }
    return '/usr/share/mactheme/icons';
})();

const SEARCH_DEBOUNCE_MS = 180;
const DIALOG_WIDTH = 714;
const PILL_HEIGHT = 54;
const EXP_PILL_HEIGHT = 54;
const COLLAPSED_PILL_WIDTH = 480;
const BUTTONS_BOX_WIDTH = 192;
const BUTTON_SIZE = 50;
const CORNER_RADIUS = 26;
const EDGE_STYLE = '1px solid rgba(255, 255, 255, 0.30)';

const SPOTLIGHT_FALLBACK_STYLE =
    `background-color: rgba(30, 32, 40, 0.92) !important; ` +
    `border-radius: ${CORNER_RADIUS}px !important; ` +
    'border: 1px solid rgba(255, 255, 255, 0.15) !important; ' +
    'box-shadow: 0 20px 48px rgba(0, 0, 0, 0.55) !important;';

const SPOTLIGHT_GLASS_STYLE =
    'background-color: transparent !important; ' +
    'background: none !important; ' +
    `border-radius: ${CORNER_RADIUS}px !important; ` +
    'border: none !important; ' +
    'box-shadow: none !important;';

const APPS_CATEGORIES = [
    {
        id: 'social',
        get label() { return t('category_social', 'Соціальні'); },
        match: [
            'network', 'chat', 'instantmessaging', 'email', 'feed', 'telephony',
            'contactmanagement', 'social', 'news', 'telegram', 'discord', 'whatsapp',
            'zoom', 'slack', 'skype', 'signal', 'viber', 'messenger', 'webbrowser',
            'chrome', 'firefox', 'brave', 'edge', 'safari', 'opera'
        ]
    },
    {
        id: 'utility',
        get label() { return t('category_utilities', 'Утиліти'); },
        match: [
            'utility', 'system', 'settings', 'terminalemulator', 'terminal',
            'filemanager', 'archiving', 'monitor', 'security', 'clock', 'calculator',
            'preferences', 'help', 'desktopsettings', 'clocks', 'disks', 'ptyxis',
            'passwords', 'tweaks', 'core'
        ]
    },
    {
        id: 'productivity',
        get label() { return t('category_productivity_finance', 'Продуктивність та фінанси'); },
        match: [
            'office', 'development', 'texteditor', 'ide', 'editor', 'database',
            'finance', 'spreadsheet', 'wordprocessor', 'calendar', 'contacts',
            'libreoffice', 'opencode', 'code', 'sublime', 'notes'
        ]
    },
    {
        id: 'entertainment',
        get label() { return t('category_entertainment', 'Розваги'); },
        match: [
            'audiovideo', 'audio', 'video', 'player', 'recorder', 'music', 'tv',
            'spotify', 'netflix', 'youtube', 'vlc', 'mpv', 'multimedia'
        ]
    },
    {
        id: 'games',
        get label() { return t('category_games', 'Ігри'); },
        match: [
            'game', 'games', 'arcade', 'action', 'adventure', 'blocks', 'board',
            'card', 'emulator', 'simulation', 'sports', 'strategy', 'steam',
            'roblox', 'minecraft', 'prism'
        ]
    },
    {
        id: 'creativity',
        get label() { return t('category_creativity', 'Творчість'); },
        match: [
            'graphics', 'photography', 'publishing', 'rastergraphics', 'vectorgraphics',
            'scanning', 'capcut', 'gimp', 'inkscape', 'blender', 'obs', 'droidcam',
            'freeform', 'paint', 'drawing'
        ]
    },
    {
        id: 'reading',
        get label() { return t('category_reading', 'Інформація та читання'); },
        match: [
            'viewer', 'documentation', 'education', 'science', 'dictionary', 'book',
            'books', 'pdf', 'reader', 'document', 'evince', 'texinfo', 'characters'
        ]
    },
    {
        id: 'travel',
        get label() { return t('category_travel', 'Подорожі'); },
        match: [
            'travel', 'maps', 'geography', 'geoscience', 'navigation', 'weather', 'pogoda'
        ]
    },
    {
        id: 'other',
        get label() { return t('category_other', 'Інше'); },
        match: []
    }
];

const APPS_COLUMNS = 7;
const APPS_COLUMN_WIDTH = 94;
const APPS_ICON_SIZE = 52;

function formatTimeAgo(timestamp) {
    if (!timestamp) return '';
    const now = Date.now();
    const diff = Math.max(0, now - timestamp);
    const date = new Date(timestamp);
    const hh = String(date.getHours()).padStart(2, '0');
    const mm = String(date.getMinutes()).padStart(2, '0');

    if (diff < 60000) {
        return t('copied_just_now', 'Copied just now');
    }
    const today = new Date();
    if (date.toDateString() === today.toDateString()) {
        return tf('copied_time', { time: `${hh}:${mm}` }, `Copied ${hh}:${mm}`);
    }
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    if (date.toDateString() === yesterday.toDateString()) {
        return tf('yesterday_time', { time: `${hh}:${mm}` }, `Yesterday, ${hh}:${mm}`);
    }
    try {
        const dt = GLib.DateTime.new_from_unix_local(Math.floor(timestamp / 1000));
        if (dt) return dt.format('%d %b %H:%M');
    } catch (_) {}
    return `${date.getDate()} ${hh}:${mm}`;
}

const PILL_COLLAPSED_STYLE =
    'height: 52px; min-height: 52px; padding: 0 16px; ' +
    'background-color: transparent !important; ' +
    'background: none !important; ' +
    'border: 1px solid rgba(255, 255, 255, 0.28) !important; ' +
    'border-radius: 27px; ' +
    'box-shadow: none !important;';

const PILL_EXPANDED_STYLE =
    'height: 54px; min-height: 54px; padding: 0 16px; ' +
    'background-color: transparent !important; ' +
    'background: none !important; ' +
    'border: none !important; ' +
    'border-radius: 26px; ' +
    'box-shadow: none !important;';

const _gobjectToString = GObject.Object.prototype.toString;

function applyActorSmoothing(actor) {
    if (!actor) return actor;
    try {
        if (typeof actor.set_content_scaling_filters === 'function') {
            actor.set_content_scaling_filters(
                Clutter.ScalingFilter.TRILINEAR,
                Clutter.ScalingFilter.LINEAR
            );
        }
    } catch (_) {}

    try {
        if (typeof actor.connect === 'function') {
            actor.connect('notify::content', () => {
                try {
                    actor.set_content_scaling_filters(
                        Clutter.ScalingFilter.TRILINEAR,
                        Clutter.ScalingFilter.LINEAR
                    );
                } catch (_) {}
            });
            actor.connect('child-added', (_, child) => {
                applyActorSmoothing(child);
            });
        }
    } catch (_) {}

    try {
        if (typeof actor.get_children === 'function') {
            actor.get_children().forEach(applyActorSmoothing);
        }
    } catch (_) {}

    return actor;
}

function createSmoothAppIcon(app, targetSize = 32) {
    let icon = null;
    try {
        let shellApp = app;
        if (shellApp && typeof shellApp.create_icon_texture !== 'function' && typeof shellApp.get_id === 'function') {
            const id = shellApp.get_id();
            if (id) {
                shellApp = Shell.AppSystem.get_default().lookup_app(id);
            }
        }
        if (typeof shellApp?.create_icon_texture === 'function') {
            icon = shellApp.create_icon_texture(targetSize);
        }
    } catch (_) {}

    if (!icon) {
        let gicon = null;
        try {
            gicon = app?.get_icon?.() || null;
        } catch (_) {}
        if (gicon) {
            icon = new St.Icon({
                gicon,
                icon_size: targetSize,
            });
        } else {
            icon = new St.Icon({
                icon_name: 'application-x-executable',
                icon_size: targetSize,
            });
        }
    }

    icon.set_size(targetSize, targetSize);
    icon.x_align = Clutter.ActorAlign.CENTER;
    icon.y_align = Clutter.ActorAlign.CENTER;

    applyActorSmoothing(icon);
    return icon;
}

function getSystemAccentColor() {
    try {
        const settings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
        const name = settings.get_string('accent-color');
        const map = {
            'blue': '#3584e4',
            'teal': '#2190a4',
            'green': '#3a944c',
            'yellow': '#e5a50a',
            'orange': '#ed5b00',
            'red': '#e01b24',
            'pink': '#d56199',
            'purple': '#9141ac',
            'slate': '#6f8396',
        };
        return map[name] || '#ed5b00';
    } catch (_) {
        return '#ed5b00';
    }
}

function _isActorValid(actor) {
    if (!actor) return false;
    try {
        const desc = _gobjectToString.call(actor);
        if (desc.includes('(DISPOSED)') || desc.includes('(FINALIZED)')) return false;
        if (actor._cleanedUp) return false;
        return typeof actor.visible === 'boolean';
    } catch (_) {
        return false;
    }
}

function _isGlassAlive(glass) {
    if (!glass) return false;
    try {
        const desc = _gobjectToString.call(glass);
        if (desc.includes('(DISPOSED)') || desc.includes('(FINALIZED)')) return false;
        if (glass._cleanedUp || glass.is_finalized?.()) return false;
        return typeof glass.visible === 'boolean';
    } catch (_) {
        return false;
    }
}


function _saveMorphFrom() {
    try {
        globalThis._macMorphFrom = null;
    } catch (_) {}
}

function _consumeMorphFrom() {
    try {
        globalThis._macMorphFrom = null;
        return null;
    } catch (_) {
        return null;
    }
}

const BTN_NORMAL_STYLE =
    'width: 50px; min-width: 50px; height: 50px; min-height: 50px; ' +
    'border-radius: 25px; ' +
    'background-color: transparent !important; ' +
    'background: none !important; ' +
    'border: 1px solid rgba(255, 255, 255, 0.28) !important; ' +
    'box-shadow: none !important;';

const BTN_HOVER_STYLE =
    'width: 50px; min-width: 50px; height: 50px; min-height: 50px; ' +
    'border-radius: 25px; ' +
    'background-color: rgba(255, 255, 255, 0.16) !important; ' +
    'border: 1px solid rgba(255, 255, 255, 0.44) !important; ' +
    'box-shadow: none !important;';

const SETTINGS_PANELS = [
    { key: 'panel_wifi', fallback: 'Wi-Fi', match: ['wifi', 'вайфай', 'вай-фай', 'мережа', 'wi-fi', 'wlan', 'internet'], panel: 'wifi' },
    { key: 'panel_network', fallback: 'Network', match: ['network', 'мережа', 'сеть', 'ethernet', 'інтернет', 'lan', 'sieć', 'red'], panel: 'network' },
    { key: 'panel_bluetooth', fallback: 'Bluetooth', match: ['bluetooth', 'блютуз', 'bt'], panel: 'bluetooth' },
    { key: 'panel_appearance', fallback: 'Appearance', match: ['appearance', 'зовнішній вигляд', 'внешний вид', 'тема', 'шпалери', 'обои', 'background', 'dark', 'wygląd', 'aspecto'], panel: 'appearance' },
    { key: 'panel_notifications', fallback: 'Notifications', match: ['notifications', 'сповіщення', 'уведомления', 'alerts', 'powiadomienia', 'notificaciones'], panel: 'notifications' },
    { key: 'panel_search', fallback: 'Search', match: ['search', 'пошук', 'поиск', 'spotlight', 'szukaj', 'buscar'], panel: 'search' },
    { key: 'panel_applications', fallback: 'Applications', match: ['applications', 'програми', 'приложения', 'apps', 'aplikacje', 'aplicaciones'], panel: 'applications' },
    { key: 'panel_privacy', fallback: 'Privacy', match: ['privacy', 'конфіденційність', 'конфиденциальность', 'безпека', 'безопасность', 'security', 'prywatność', 'privacidad'], panel: 'privacy' },
    { key: 'panel_sound', fallback: 'Sound', match: ['sound', 'audio', 'звук', 'гучність', 'громкость', 'мікрофон', 'volume', 'dźwięk', 'sonido'], panel: 'sound' },
    { key: 'panel_power', fallback: 'Power', match: ['power', 'живлення', 'питание', 'акумулятор', 'батарея', 'енергозбереження', 'энергосбережение', 'battery', 'zasilanie', 'batería'], panel: 'power' },
    { key: 'panel_displays', fallback: 'Displays', match: ['displays', 'display', 'дисплей', 'екран', 'экран', 'монітор', 'монитор', 'роздільність', 'screen', 'ekrany', 'pantallas'], panel: 'display' },
    { key: 'panel_mouse', fallback: 'Mouse & Touchpad', match: ['mouse', 'touchpad', 'миша', 'мышь', 'трекпад', 'тачпад', 'cursor', 'mysz', 'ratón'], panel: 'mouse' },
    { key: 'panel_keyboard', fallback: 'Keyboard', match: ['keyboard', 'клавіатура', 'клавиатура', 'мова', 'язык', 'розкладка', 'input', 'klawiatura', 'teclado'], panel: 'keyboard' },
    { key: 'panel_printers', fallback: 'Printers', match: ['printers', 'принтери', 'принтеры', 'друк', 'печать', 'print', 'drukarki', 'impresoras'], panel: 'printers' },
    { key: 'panel_accessibility', fallback: 'Accessibility', match: ['accessibility', 'спеціальні можливості', 'специальные возможности', 'доступність', 'a11y', 'dostępność', 'accesibilidad'], panel: 'universal-access' },
    { key: 'panel_datetime', fallback: 'Date & Time', match: ['datetime', 'date', 'time', 'дата', 'час', 'время', 'годинник', 'clock', 'data', 'fecha'], panel: 'datetime' },
    { key: 'panel_about', fallback: 'About', match: ['about', 'про систему', 'о системе', 'характеристики', 'система', 'info', 'informacje', 'sistema'], panel: 'about' },
];

function getDocSvgForExt(ext) {
    const e = (ext || '').toLowerCase();
    switch (e) {
        case 'png':
            return `${ICONS_DIR}/mac-doc-png.svg`;
        case 'jpg':
        case 'jpeg':
            return `${ICONS_DIR}/mac-doc-jpeg.svg`;
        case 'svg':
            return `${ICONS_DIR}/mac-doc-svg.svg`;
        case 'webp':
            return `${ICONS_DIR}/mac-doc-webp.svg`;
        case 'pdf':
            return `${ICONS_DIR}/mac-doc-pdf.svg`;
        case 'docx':
        case 'doc':
            return `${ICONS_DIR}/mac-doc-docx.svg`;
        case 'xlsx':
        case 'xls':
            return `${ICONS_DIR}/mac-doc-xlsx.svg`;
        case 'pages':
            return `${ICONS_DIR}/mac-doc-pages.svg`;
        case 'zip':
            return `${ICONS_DIR}/mac-doc-zip.svg`;
        case 'tar':
        case 'gz':
        case '7z':
            return `${ICONS_DIR}/mac-doc-tar.svg`;
        case 'mp4':
        case 'mkv':
        case 'avi':
            return `${ICONS_DIR}/mac-doc-mp4.svg`;
        case 'mov':
            return `${ICONS_DIR}/mac-doc-mov.svg`;
        case 'txt':
        case 'md':
        case 'py':
        case 'js':
        case 'ts':
        case 'sh':
            return `${ICONS_DIR}/mac-doc-txt.svg`;
        default:
            return `${ICONS_DIR}/mac-doc-generic.svg`;
    }
}

function getFileCategory(ext) {
    const e = (ext || '').toLowerCase();
    if (['png', 'jpg', 'jpeg', 'webp', 'svg', 'gif', 'bmp'].includes(e)) return 'preview';
    if (['docx', 'doc', 'pages', 'odt', 'rtf', 'xlsx', 'xls', 'numbers', 'pptx', 'key'].includes(e)) return 'pages';
    if (e === 'pdf') return 'pdf';
    if (['mp4', 'mov', 'mkv', 'avi', 'webm', 'mp3', 'wav', 'flac'].includes(e)) return 'video';
    if (['txt', 'md', 'js', 'ts', 'py', 'sh', 'json', 'css', 'html', 'xml', 'conf'].includes(e)) return 'text';
    return 'other';
}

function createVectorIcon(name, size = 24) {
    const customPath = `${ICONS_DIR}/${name}.svg`;
    if (GLib.file_test(customPath, GLib.FileTest.EXISTS)) {
        const file = Gio.File.new_for_path(customPath);
        return new St.Icon({
            gicon: new Gio.FileIcon({ file }),
            icon_size: size,
        });
    }
    return new St.Icon({
        icon_name: name,
        icon_size: size,
    });
}

function openFileDirectly(uri) {
    if (!uri) return;
    try {
        const gfile = Gio.File.new_for_uri(uri);
        const path = gfile.get_path();
        if (path && GLib.file_test(path, GLib.FileTest.EXISTS)) {
            Util.spawn(['gio', 'open', path]);
            return;
        }
    } catch (_) {}
    try {
        Gio.AppInfo.launch_default_for_uri(uri, null);
    } catch (_) {
        try {
            Util.spawn(['xdg-open', uri]);
        } catch (e) {
            console.error(`[Spotlight] Failed to open ${uri}: ${e}`);
        }
    }
}

function makeSmoothInertialScrollView(scrollView, isHorizontal = false) {
    if (!scrollView) return;
    let targetVal = null;
    let timeline = null;
    let frameId = 0;

    const getAdj = () => {
        return isHorizontal
            ? (scrollView.get_hadjustment?.() || scrollView.hadjustment)
            : (scrollView.get_vadjustment?.() || scrollView.vadjustment);
    };

    const stopPhysics = () => {
        if (timeline) {
            if (frameId) {
                try { timeline.disconnect(frameId); } catch (_) {}
                frameId = 0;
            }
            try { timeline.stop(); } catch (_) {}
            timeline = null;
        }
        targetVal = null;
    };

    const startPhysics = () => {
        if (timeline) return;
        let lastTimeUs = GLib.get_monotonic_time();
        timeline = new Clutter.Timeline({ actor: scrollView, duration: 2000, repeat_count: -1 });
        frameId = timeline.connect('new-frame', () => {
            const adj = getAdj();
            if (!adj || targetVal === null) {
                stopPhysics();
                return;
            }
            const nowUs = GLib.get_monotonic_time();
            const dtSec = Math.min(0.05, Math.max(0.001, (nowUs - lastTimeUs) / 1000000.0));
            lastTimeUs = nowUs;

            const min = adj.get_lower();
            const max = Math.max(min, adj.get_upper() - adj.get_page_size());
            targetVal = Math.max(min, Math.min(max, targetVal));
            const current = adj.get_value();
            const diff = targetVal - current;

            if (Math.abs(diff) < 0.5) {
                adj.set_value(targetVal);
                stopPhysics();
                return;
            }

            const alpha = 1.0 - Math.exp(-18.0 * dtSec);
            adj.set_value(current + diff * alpha);
        });
        timeline.start();
    };

    scrollView.connect('scroll-event', (_actor, event) => {
        const adj = getAdj();
        if (!adj)
            return Clutter.EVENT_PROPAGATE;

        const dir = event.get_scroll_direction();
        const min = adj.get_lower();
        const max = Math.max(min, adj.get_upper() - adj.get_page_size());

        // Touchpad / high-res smooth scroll: apply 1:1 directly without runaway inertia
        if (dir === Clutter.ScrollDirection.SMOOTH) {
            const [dx, dy] = event.get_scroll_delta();
            const raw = isHorizontal
                ? (Math.abs(dx) > 0.0001 ? dx : dy)
                : dy;
            if (Math.abs(raw) > 0.0001) {
                stopPhysics();
                const step = Math.max(36, Math.min(64, (adj.get_step_increment?.() || 48)));
                const next = Math.max(min, Math.min(max, adj.get_value() + raw * step));
                adj.set_value(next);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }

        // Discrete mouse wheel: smooth frame-rate-independent ease toward target
        let stepDelta = 0;
        const wheelStep = 64;
        if (dir === Clutter.ScrollDirection.DOWN || dir === Clutter.ScrollDirection.RIGHT) {
            stepDelta = wheelStep;
        } else if (dir === Clutter.ScrollDirection.UP || dir === Clutter.ScrollDirection.LEFT) {
            stepDelta = -wheelStep;
        }

        if (stepDelta !== 0) {
            const base = (targetVal !== null) ? targetVal : adj.get_value();
            targetVal = Math.max(min, Math.min(max, base + stepDelta));
            startPhysics();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    });

    scrollView.connect('destroy', stopPhysics);
    scrollView._stopInertiaPhysics = stopPhysics;
}

export const MacSpotlightDialog = GObject.registerClass({
    GTypeName: `MacSpotlightDialog_${Math.floor(Math.random() * 1000000)}`,
}, class MacSpotlightDialog extends Clutter.Actor {
    _init() {
        super._init({
            name: 'mac-spotlight-wrapper',
            reactive: true,
            visible: false,
        });

        this._isOpen = false;
        this._isAnimating = false;
        this._isCollapsing = false;
        this._mode = 'search';
        this._buttonsCollapsed = false;
        this._activeFilter = null;
        this._selectedAppsCategory = null;
        this._appsCategoryButtons = [];
        this._hasArrowNavigatedApps = false;
        this._isKeyboardNavigating = false;

        this._appSystem = Shell.AppSystem.get_default();
        this._resultButtons = [];
        this._selectedIndex = -1;
        this._appsGridButtons = [];
        this._selectedAppIndex = -1;
        this._firstRecommendedApp = null;
        this._mouseMoved = false;
        this._initialPointerX = 0;
        this._initialPointerY = 0;
        this._debounceId = 0;
        this._lastQuery = '';
        this._modalGrab = null;
        this._superOnlyPressed = false;
        this._inputSwitched = false;


        this._backdrop = new Clutter.Actor({
            name: 'mac-spotlight-backdrop',
            reactive: true,
            visible: false,
        });
        this._backdrop.connect('button-press-event', () => {
            this.close();
            return Clutter.EVENT_STOP;
        });
        this.add_child(this._backdrop);

        if (Main.overview) {
            Main.overview.connectObject('showing', () => {
                this.close(true);
            }, this);
        }


        this._box = new St.BoxLayout({
            name: 'mac-spotlight-box',
            style_class: 'mac-spotlight-box',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            can_focus: true,
            track_hover: true,
            clip_to_allocation: false,
        });
        this._box.set_style(SPOTLIGHT_GLASS_STYLE);
        this._box._isUsingFallback = false;
        this._box.set_offscreen_redirect(Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY);
        this.add_child(this._box);
        this._box.connect('motion-event', (_actor, event) => {
            if (!this._mouseMoved) {
                const [x, y] = event.get_coords();
                if (Math.abs(x - this._initialPointerX) > 2 || Math.abs(y - this._initialPointerY) > 2) {
                    this._mouseMoved = true;
                }
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._syncLoopId = 0;
        this._isClosing = false;
        this._glassSyncQueued = false;
        this._appsDefaultLoaded = false;
        this._appsButtonsBuilt = false;
        try {
            this._appSystem.connect('installed-changed', () => {
                this._appsDefaultLoaded = false;
                this._appsButtonsBuilt = false;
            });
        } catch (_) {}

        const reqSync = () => this._requestGlassSync();
        this._box.connect('notify::height', reqSync);
        this._box.connect('notify::width', reqSync);
        this._box.connect('notify::x', reqSync);
        this._box.connect('notify::y', reqSync);
        this._box.connect('notify::scale-x', reqSync);
        this._box.connect('notify::scale-y', reqSync);
        this._box.connect('notify::translation-x', reqSync);
        this._box.connect('notify::translation-y', reqSync);
        this._box.connect('notify::opacity', reqSync);

        this.connect('destroy', () => {
            this._onDestroy();
        });

        this._glass = null;
        this._glassResolutionKey = null;
        globalThis._macSpotlightDialog = this;
        this._cachedStyling = undefined;
        this._cachedThemeParams = null;
        this._interfaceSettings = null;
        this._initializingGlass = false;
        this._stageSignalId = 0;
        this._lastGeometryKey = null;
        this._cachedRecentFiles = null;
        this._cachedRecentFilesTime = 0;

        this._setupStylingMonitor();

        try {
            this._systemModalSignalId = Main.layoutManager.connect('system-modal-opened', () => {
                if (this._isOpen) this.close(true);
            });
            if (Main.screenshotUI) {
                this._screenshotSignalId = Main.screenshotUI.connect('open-state-changed', (_ui, open) => {
                    if (open && this._isOpen) this.close(true);
                });
            }
        } catch (_) {}


        this._topRow = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
            style: 'height: 54px; min-height: 54px;',
            clip_to_allocation: false,
        });
        this._box.add_child(this._topRow);


        this._searchPill = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            y_align: Clutter.ActorAlign.CENTER,
            width: COLLAPSED_PILL_WIDTH,
            style: PILL_COLLAPSED_STYLE,
            reactive: true,
        });
        this._searchPill.connect('button-press-event', () => {
            this._entry.grab_key_focus();
            return Clutter.EVENT_PROPAGATE;
        });
        this._searchPill.connect('notify::width', reqSync);
        this._topRow.add_child(this._searchPill);

        this._searchIcon = new St.Icon({
            icon_name: 'system-search-symbolic',
            icon_size: 20,
            style: 'color: rgba(255, 255, 255, 0.85); margin-left: 0px; margin-right: 14px;',
            y_align: Clutter.ActorAlign.CENTER,
            reactive: true,
            track_hover: true,
        });
        this._searchIcon.connect('button-press-event', () => {
            if (this._mode !== 'search') {
                this._setMode('search');
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._searchIcon.connect('notify::hover', () => {
            if (this._mode !== 'search') {
                this._searchIcon.opacity = (this._searchIcon.hover && this._mouseMoved) ? 255 : 200;
            } else {
                this._searchIcon.opacity = 255;
            }
        });
        this._searchIcon.connect('motion-event', (_actor, event) => {
            if (!this._mouseMoved) {
                const [x, y] = event.get_coords();
                if (Math.abs(x - this._initialPointerX) > 2 || Math.abs(y - this._initialPointerY) > 2) {
                    this._mouseMoved = true;
                }
            }
            if (this._mouseMoved && this._mode !== 'search') {
                this._searchIcon.opacity = this._searchIcon.hover ? 255 : 200;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._searchPill.add_child(this._searchIcon);


        this._entryPillBox = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            clip_to_allocation: false,
        });

        this._ghostLabel = new St.Label({
            style_class: 'mac-spotlight-ghost-label',
            style: 'font-size: 19px !important; font-weight: 500 !important; font-family: Inter, default, system-ui, sans-serif, BlinkMacSystemFont, "Default Display", sans-serif !important; ' +
                   'color: #ffffff !important; padding: 0px !important; margin: 0px !important; background: none !important; border: none !important;',
            y_align: Clutter.ActorAlign.CENTER,
            x_align: Clutter.ActorAlign.START,
            x_expand: true,
            visible: false,
            reactive: false,
        });
        this._ghostLabel.clutter_text.set_use_markup(true);
        this._entryPillBox.add_child(this._ghostLabel);

        this._entry = new St.Entry({
            style_class: 'mac-spotlight-entry',
            style: 'font-size: 19px !important; font-weight: 500 !important; font-family: Inter, default, system-ui, sans-serif, BlinkMacSystemFont, "Default Display", sans-serif !important; ' +
                   'color: #ffffff !important; ' +
                   'hint-text-color: #ffffff !important; ' +
                   'text-shadow: 0 1px 1px rgba(0, 0, 0, 0.10) !important; ' +
                   'caret-color: #ffffff !important; ' +
                   'padding: 0px !important; margin: 0px !important; ' +
                   'background-color: transparent !important; background: none !important; ' +
                   'border: none !important; box-shadow: none !important; outline: none !important;',
            hint_text: t('spotlight_search', 'Пошук Spotlight'),
            can_focus: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        if (this._entry.clutter_text?.set_single_line_mode) {
            this._entry.clutter_text.set_single_line_mode(true);
        }
        if (this._entry.clutter_text) {
            try {
                if (typeof Clutter.Color === 'function') {
                    const white = new Clutter.Color({ red: 255, green: 255, blue: 255, alpha: 255 });
                    this._entry.clutter_text.set_color(white);
                    if (typeof this._entry.clutter_text.set_cursor_color === 'function') {
                        this._entry.clutter_text.set_cursor_color(white);
                    }
                }
            } catch (_) {}
        }
        this._entryPillBox.add_child(this._entry);
        this._searchPill.add_child(this._entryPillBox);


        this._searchSpacer = new St.Widget({
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._searchPill.add_child(this._searchSpacer);


        this._firstAppMiniBtn = new St.Button({
            style: 'width: 26px; height: 26px; border-radius: 6px; background-color: transparent; margin-right: 6px; padding: 0px;',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
            reactive: true,
            can_focus: true,
            track_hover: true,
        });
        this._firstAppMiniBtn.connect('clicked', () => {
            if (this._firstRecommendedApp) {
                recordLaunchpadApp(this._firstRecommendedApp);
                this._appsDefaultLoaded = false;
                this.close();
                this._firstRecommendedApp.activate();
            }
        });
        this._firstAppMiniBtn.connect('notify::hover', () => {
            this._firstAppMiniBtn.opacity = this._firstAppMiniBtn.hover ? 190 : 255;
        });
        this._searchPill.add_child(this._firstAppMiniBtn);


        this._optionsBtn = new St.Button({
            style: 'width: 32px; height: 32px; border-radius: 16px; background-color: transparent; margin-right: 2px;',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
            reactive: true,
            can_focus: true,
        });
        const optionsLbl = new St.Label({
            text: '•••',
            style: 'font-size: 11px; font-weight: bold; color: #ffffff; text-shadow: 0 1px 1px rgba(0, 0, 0, 0.20);',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._optionsBtn.set_child(optionsLbl);
        this._optionsBtn.connect('clicked', () => {
            if (this._mode === 'files') {
                this._loadFilesView();
            } else if (this._mode === 'apps') {
                this._appsDefaultLoaded = false;
                this._selectedAppsCategory = null;
                this._buildAppsCategoryButtons();
                this._appsDefaultLoaded = false;
                this._loadAppsView();
            } else if (this._mode === 'clipboard') {
                if (globalThis.macClipboardStore) {
                    globalThis.macClipboardStore.clear();
                    this._loadClipboardView();
                }
            }
        });
        this._searchPill.add_child(this._optionsBtn);


        try {
            this._searchIcon.translation_y = 0;
            this._entry.translation_y = 0;
            this._optionsBtn.translation_y = 0;
            if (this._firstAppMiniBtn) this._firstAppMiniBtn.translation_y = 0;
        } catch (_) {}


        this._buttonsBox = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'margin-left: 16px; width: 192px; min-width: 192px; height: 54px; padding-right: 8px;',
            clip_to_allocation: false,
        });
        this._topRow.add_child(this._buttonsBox);


        this._btnApps = this._createCircleButton('mac-spotlight-apps', t('applications', 'Центр програм'), () => {
            this._setMode(this._mode === 'apps' ? 'search' : 'apps');
        });
        this._buttonsBox.add_child(this._btnApps);


        const gap1 = new St.Widget({ width: 10, height: 1 });
        this._buttonsBox.add_child(gap1);


        this._btnFiles = this._createCircleButton('mac-spotlight-files', t('category_file', 'Файли'), () => {
            this._setMode(this._mode === 'files' ? 'search' : 'files');
        });
        this._buttonsBox.add_child(this._btnFiles);


        const gap2 = new St.Widget({ width: 10, height: 1 });
        this._buttonsBox.add_child(gap2);


        this._btnClipboard = this._createCircleButton('mac-spotlight-clipboard', t('clipboard', 'Буфер обміну'), () => {
            this._setMode(this._mode === 'clipboard' ? 'search' : 'clipboard');
        });
        this._buttonsBox.add_child(this._btnClipboard);


        this._resultsWrapper = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
            clip_to_allocation: true,
            visible: false,
            opacity: 0,
        });
        this._box.add_child(this._resultsWrapper);


        this._searchView = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
            clip_to_allocation: true,
            visible: true,
        });
        this._resultsWrapper.add_child(this._searchView);

        this._divider = new St.Widget({
            style_class: 'mac-spotlight-divider',
            style: 'height: 1px; min-height: 1px; background-color: rgba(255, 255, 255, 0.12); margin: 2px 20px 8px 20px;',
        });
        this._searchView.add_child(this._divider);

        this._scrollWrapper = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: true,
        });
        this._searchView.add_child(this._scrollWrapper);

        const setupScrollbarConstraints = (scrollView) => {
            const apply = () => {
                try {
                    for (const child of scrollView.get_children()) {
                        if (child instanceof St.ScrollBar) {
                            child.style = 'padding: 0 !important; margin: 6px 4px 8px 0 !important;';
                        }
                    }
                } catch (_) {}
            };
            apply();
            scrollView.connect('child-added', apply);
        };

        this._scrollView = new St.ScrollView({
            style_class: 'mac-spotlight-scroll',
            overlay_scrollbars: true,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            hscrollbar_policy: St.PolicyType.NEVER,
            x_expand: true,
            y_expand: true,
            style: 'max-height: 472px;',
        });
        this._scrollWrapper.add_child(this._scrollView);
        setupScrollbarConstraints(this._scrollView);
        applyGradientBlurFade(this._scrollWrapper, 28.0, 36.0, this._scrollView);

        this._resultsBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            style: 'padding: 0 10px 12px 10px;',
        });
        this._scrollView.add_child(this._resultsBox);

        this._bottomFade = new St.Widget({
            style: 'background: none !important; background-color: transparent !important;',
            height: 0,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.END,
            reactive: false,
        });
        this._scrollWrapper.add_child(this._bottomFade);


        this._filesView = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
            clip_to_allocation: true,
            visible: false,
        });
        this._resultsWrapper.add_child(this._filesView);


        this._filterPillsRow = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            style: 'padding: 4px 18px 12px 18px;',
        });
        this._filesView.add_child(this._filterPillsRow);
        this._initFilterPills();

        this._filesScrollWrapper = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: true,
            style: 'max-height: 414px;',
        });
        this._filesView.add_child(this._filesScrollWrapper);

        this._filesScrollView = new St.ScrollView({
            style_class: 'mac-spotlight-scroll',
            overlay_scrollbars: true,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            hscrollbar_policy: St.PolicyType.NEVER,
            x_expand: true,
            y_expand: true,
            style: 'max-height: 414px;',
        });
        this._filesScrollWrapper.add_child(this._filesScrollView);
        setupScrollbarConstraints(this._filesScrollView);
        applyGradientBlurFade(this._filesScrollWrapper, 28.0, 36.0, this._filesScrollView);

        this._filesContentBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            style: 'padding: 0 14px 14px 14px;',
        });
        this._filesScrollView.add_child(this._filesContentBox);


        this._appsView = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
            clip_to_allocation: true,
            visible: false,
        });
        this._resultsWrapper.add_child(this._appsView);


        this._appsDivider = new St.Widget({
            x_expand: true,
            style: 'height: 1px; min-height: 1px; background-color: rgba(255, 255, 255, 0.10); margin: 0 21px 10px 21px;',
        });
        this._appsView.add_child(this._appsDivider);

const HORIZONTAL_GRADIENT_FADE_SHADER = `
    uniform sampler2D tex;
    uniform float width;
    uniform float height;
    uniform float fade_offset_left;
    uniform float fade_offset_right;
    uniform float fade_edges_left;
    uniform float fade_edges_right;

    void main() {
        vec2 uv = cogl_tex_coord_in[0].st;
        float x = uv.x * max(1.0, width);

        float t = 0.0;
        if (fade_edges_left > 0.5 && x < fade_offset_left && fade_offset_left > 0.0) {
            float dist_left = x;
            float p_left = clamp(1.0 - (dist_left / fade_offset_left), 0.0, 1.0);
            t = max(t, p_left);
        }
        if (fade_edges_right > 0.5 && x > (width - fade_offset_right) && fade_offset_right > 0.0) {
            float dist_right = width - x;
            float p_right = clamp(1.0 - (dist_right / fade_offset_right), 0.0, 1.0);
            t = max(t, p_right);
        }

        vec4 sharp = texture2D(tex, uv);
        if (t <= 0.001) {
            cogl_color_out = sharp;
            return;
        }

        float alpha_fade = 1.0 - smoothstep(0.15, 1.0, t);
        cogl_color_out = sharp * clamp(alpha_fade, 0.0, 1.0);
    }
`;

function _setShaderFloat(effect, name, val) {
    try {
        effect.set_uniform_value(name, parseFloat(val) + 0.0001);
    } catch (_) {}
}

let AppmenuHorizontalFadeEffect = globalThis.__AppmenuHorizontalFadeEffect;
if (!AppmenuHorizontalFadeEffect) {
    AppmenuHorizontalFadeEffect = GObject.registerClass(
    class AppmenuHorizontalFadeEffect extends Clutter.ShaderEffect {
        constructor(leftOffset = 26.0, rightOffset = 26.0) {
            super();
            if (typeof this.set_shader_source === 'function') {
                try {
                    this.set_shader_source(HORIZONTAL_GRADIENT_FADE_SHADER);
                } catch (_) {}
            }
            this._leftOffset = leftOffset;
            this._rightOffset = rightOffset;
            this._fadeLeft = false;
            this._fadeRight = false;
            this._targetActor = null;
            this._scrollView = null;
            this._adj = null;
            this._updateAdj = null;
        }
    });
    globalThis.__AppmenuHorizontalFadeEffect = AppmenuHorizontalFadeEffect;
}

AppmenuHorizontalFadeEffect.prototype.attachTo = function(actor, scrollView = null) {
    if (!actor) return;
    try {
        this.set_shader_source(HORIZONTAL_GRADIENT_FADE_SHADER);
    } catch (_) {}
    this._targetActor = actor;
    actor.add_effect(this);

    actor.connectObject('notify::allocation', () => this.updateBounds(), this);
    actor.connectObject('destroy', () => this.detach(), this);

    let sv = scrollView;
    if (!sv) {
        if (actor.hadjustment) {
            sv = actor;
        } else if (actor.get_children) {
            const findSv = (node) => {
                if (!node) return null;
                if (node.hadjustment || (node instanceof St.ScrollView)) return node;
                if (node.get_children) {
                    for (const c of node.get_children()) {
                        const found = findSv(c);
                        if (found) return found;
                    }
                }
                return null;
            };
            sv = findSv(actor);
        }
    }

    const adj = sv ? (sv.hadjustment || (sv.get_hadjustment && sv.get_hadjustment())) : null;
    if (adj) {
        this._adj = adj;
        const onAdjChanged = () => {
            const val = adj.value;
            const upper = adj.upper;
            const page = adj.page_size;
            const canScroll = upper > page + 1.0;

            const fadeLeft = canScroll && val > 1.0;
            const fadeRight = canScroll && val < (upper - page - 1.0);

            if (fadeLeft !== this._fadeLeft || fadeRight !== this._fadeRight) {
                this._fadeLeft = fadeLeft;
                this._fadeRight = fadeRight;
                _setShaderFloat(this, 'fade_edges_left', fadeLeft ? 1.0 : 0.0);
                _setShaderFloat(this, 'fade_edges_right', fadeRight ? 1.0 : 0.0);
                this.queue_repaint();
            }
        };
        this._updateAdj = onAdjChanged;
        adj.connectObject('changed', onAdjChanged, 'notify::value', onAdjChanged, 'notify::upper', onAdjChanged, 'notify::page-size', onAdjChanged, this);
        onAdjChanged();

        if (sv) {
            this._scrollView = sv;
            sv.connectObject('scroll-event', (_actor, event) => {
                const direction = event.get_scroll_direction();
                let delta = 0;
                if (direction === Clutter.ScrollDirection.UP) {
                    delta = -1;
                } else if (direction === Clutter.ScrollDirection.DOWN) {
                    delta = 1;
                } else if (direction === Clutter.ScrollDirection.SMOOTH) {
                    const [dx, dy] = event.get_scroll_delta();
                    delta = (Math.abs(dx) > Math.abs(dy)) ? dx : dy;
                }
                if (delta !== 0) {
                    const lower = adj.lower;
                    const upper = adj.upper;
                    const pageSize = adj.page_size;
                    const maxVal = Math.max(lower, upper - pageSize);
                    if (maxVal > lower) {
                        const step = Math.max(30, adj.step_increment || 40);
                        adj.value = Math.clamp(adj.value + delta * step, lower, maxVal);
                        return Clutter.EVENT_STOP;
                    }
                }
                return Clutter.EVENT_PROPAGATE;
            }, this);
        }
    }
    this.updateBounds();
};

AppmenuHorizontalFadeEffect.prototype.detach = function() {
    if (this._scrollView) {
        this._scrollView.disconnectObject(this);
        this._scrollView = null;
    }
    if (this._adj) {
        this._adj.disconnectObject(this);
        this._adj = null;
    }
    this._updateAdj = null;
    if (this._targetActor) {
        this._targetActor.disconnectObject(this);
        this._targetActor = null;
    }
};

AppmenuHorizontalFadeEffect.prototype.updateBounds = function() {
    if (!this._targetActor) return;
    const [w, h] = this._targetActor.get_size();
    if (w > 0 && h > 0) {
        _setShaderFloat(this, 'width', w);
        _setShaderFloat(this, 'height', h);
        _setShaderFloat(this, 'fade_offset_left', this._leftOffset);
        _setShaderFloat(this, 'fade_offset_right', this._rightOffset);
        _setShaderFloat(this, 'fade_edges_left', this._fadeLeft ? 1.0 : 0.0);
        _setShaderFloat(this, 'fade_edges_right', this._fadeRight ? 1.0 : 0.0);
        this.queue_repaint();
    }
    if (this._updateAdj) {
        this._updateAdj();
    }
};

function applyAppmenuHorizontalFade(actor, leftOffset = 26.0, rightOffset = 26.0, scrollView = null) {
    if (!actor) return null;
    let target = actor;
    let scroll = scrollView;
    if (!scroll && actor.hadjustment) {
        scroll = actor;
        if (actor.get_parent()) {
            target = actor.get_parent();
        }
    }
    const effect = new AppmenuHorizontalFadeEffect(leftOffset, rightOffset);
    effect.attachTo(target, scroll);
    return effect;
}


        this._appsCategoryWrapper = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            style: 'height: 24px; min-height: 24px; max-height: 24px; margin-bottom: 8px; margin-left: 18px; margin-right: 18px;',
        });
        this._appsView.add_child(this._appsCategoryWrapper);

        this._appsCategoryScrollView = new St.ScrollView({
            style_class: 'mac-category-scroll',
            overlay_scrollbars: true,
            vscrollbar_policy: St.PolicyType.NEVER,
            hscrollbar_policy: St.PolicyType.EXTERNAL,
            enable_mouse_scrolling: true,
            x_expand: true,
            style: 'height: 24px; min-height: 24px; max-height: 24px;',
        });
        this._appsCategoryWrapper.add_child(this._appsCategoryScrollView);
        applyAppmenuHorizontalFade(this._appsCategoryWrapper, 24.0, 24.0, this._appsCategoryScrollView);
        makeSmoothInertialScrollView(this._appsCategoryScrollView, true);

        this._appsCategoryRow = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'height: 20px; min-height: 20px;',
        });
        this._appsCategoryScrollView.add_child(this._appsCategoryRow);
        this._buildAppsCategoryButtons();
        this._appsButtonsBuilt = true;
        this._appsPrewarmTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 3, () => {
            this._appsPrewarmTimerId = 0;
            if (!this._destroyed && !this._appsDefaultLoaded) {
                try { this._loadAppsView(); } catch (_) {}
            }
            return GLib.SOURCE_REMOVE;
        });

        try {
            for (const child of this._appsCategoryScrollView.get_children()) {
                if (child instanceof St.ScrollBar) {
                    child.hide();
                    child.opacity = 0;
                    child.height = 0;
                    child.width = 0;
                    child.visible = false;
                }
            }
        } catch (_) {}

        this._appsScrollWrapper = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: true,
            style: 'height: 418px; min-height: 418px; max-height: 418px;',
        });
        this._appsView.add_child(this._appsScrollWrapper);

        this._appsScrollView = new St.ScrollView({
            style_class: 'mac-spotlight-scroll',
            overlay_scrollbars: true,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            hscrollbar_policy: St.PolicyType.NEVER,
            x_expand: true,
            y_expand: true,
            style: 'height: 418px; min-height: 418px; max-height: 418px;',
        });
        this._appsScrollWrapper.add_child(this._appsScrollView);
        setupScrollbarConstraints(this._appsScrollView);
        applyGradientBlurFade(this._appsScrollWrapper, 28.0, 36.0, this._appsScrollView);
        makeSmoothInertialScrollView(this._appsScrollView, false);

        this._appsContentBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            style: 'padding: 3px 21px 14px 21px;',
        });
        this._appsScrollView.add_child(this._appsContentBox);


        this._clipboardView = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
            clip_to_allocation: true,
            visible: false,
        });
        this._resultsWrapper.add_child(this._clipboardView);

        this._clipboardScrollWrapper = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: true,
            style: 'max-height: 460px;',
        });
        this._clipboardView.add_child(this._clipboardScrollWrapper);

        this._clipboardScrollView = new St.ScrollView({
            style_class: 'mac-spotlight-scroll',
            overlay_scrollbars: true,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            hscrollbar_policy: St.PolicyType.NEVER,
            x_expand: true,
            y_expand: true,
            style: 'max-height: 460px;',
        });
        this._clipboardScrollWrapper.add_child(this._clipboardScrollView);
        setupScrollbarConstraints(this._clipboardScrollView);
        applyGradientBlurFade(this._clipboardScrollWrapper, 28.0, 36.0, this._clipboardScrollView);

        this._clipboardContentBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            style: 'padding: 10px 14px 14px 14px;',
        });
        this._clipboardScrollView.add_child(this._clipboardContentBox);


        const ct = this._entry.clutter_text;
        ct.connect('text-changed', () => {
            const text = this._entry.get_text() || '';
            const hasText = text.trim().length > 0;
            if (this._mode === 'search') {
                if (hasText && !this._buttonsCollapsed) {
                    this._collapseButtonsAndExpandPill();
                } else if (!hasText && this._buttonsCollapsed) {
                    this._uncollapseButtonsAndContractPill();
                }
            } else if (this._mode === 'apps') {
                if (!hasText) {
                    this._updateAppsAutocomplete([], '');
                }
            }
            this._scheduleSearch();
        });
        ct.connect('key-press-event', (_actor, event) => {
            const symbol = event.get_key_symbol();
            const state = event.get_state();
            const isCtrl = (state & Clutter.ModifierType.CONTROL_MASK) !== 0;
            const isSuper = (state & (Clutter.ModifierType.SUPER_MASK | Clutter.ModifierType.MOD4_MASK)) !== 0;

            if (symbol === Clutter.KEY_Super_L || symbol === Clutter.KEY_Super_R) {
                this._superOnlyPressed = true;
                this._inputSwitched = false;
                return Clutter.EVENT_STOP;
            }

            this._superOnlyPressed = false;

            if (isSuper && symbol === Clutter.KEY_space) {
                this._inputSwitched = true;
                globalThis._lastInputSwitchTime = GLib.get_monotonic_time();
                const isShift = (state & Clutter.ModifierType.SHIFT_MASK) !== 0;
                try {
                    if (globalThis._macInputSwitcherInstance) {
                        globalThis._macInputSwitcherInstance._handleSwitch(null, null, event, {
                            is_reversed: () => isShift,
                            get_name: () => 'switch-input-source',
                            get_mask: () => state
                        });
                    } else {
                        Main.panel.statusArea.keyboard?._inputSourceManager?._modifiersSwitcher();
                    }
                } catch (_) {}
                return Clutter.EVENT_STOP;
            }

            if (symbol === Clutter.KEY_Escape) {
                if (this._mode !== 'search') {
                    this._setMode('search');
                    return Clutter.EVENT_STOP;
                }
                this.close();
                return Clutter.EVENT_STOP;
            }

            if (isCtrl && symbol === Clutter.KEY_space) {
                this.close();
                return Clutter.EVENT_STOP;
            }

            if (symbol === Clutter.KEY_BackSpace && this._mode === 'apps' && this._entry.text.length === 0) {
                if (this._hasArrowNavigatedApps || this._selectedAppIndex >= 0) {
                    this._hasArrowNavigatedApps = false;
                    this._isKeyboardNavigating = false;
                    this._setSelectedAppIndex(-1, false, false);
                    this._clearAutocompleteDisplay();
                    return Clutter.EVENT_STOP;
                }
            }

            if (symbol === Clutter.KEY_BackSpace && this._mode !== 'search' && this._entry.text.length === 0) {
                this._setMode('search');
                return Clutter.EVENT_STOP;
            }

            if (this._mode === 'search') {
                if (symbol === Clutter.KEY_Tab || (symbol === Clutter.KEY_Right && ct.get_cursor_position() >= this._entry.text.length)) {
                    const selItem = this._resultButtons[this._selectedIndex]?.itemData;
                    if (selItem) {
                        const title = selItem.title || selItem.name || '';
                        if (title && title.toLowerCase() !== this._entry.text.toLowerCase()) {
                            this._entry.text = title;
                            ct.set_cursor_position(title.length);
                            return Clutter.EVENT_STOP;
                        }
                    }
                }
                if (symbol === Clutter.KEY_Down) {
                    this._resetPointerTracking();
                    this._moveSelection(1);
                    return Clutter.EVENT_STOP;
                }
                if (symbol === Clutter.KEY_Up) {
                    this._resetPointerTracking();
                    this._moveSelection(-1);
                    return Clutter.EVENT_STOP;
                }
                if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter) {
                    this._activateCurrent();
                    return Clutter.EVENT_STOP;
                }
            } else if (this._mode === 'apps') {

                if (symbol === Clutter.KEY_Tab || (symbol === Clutter.KEY_Right && ct.get_cursor_position() >= this._entry.text.length)) {
                    if (this._firstRecommendedApp) {
                        const appName = this._firstRecommendedApp.get_name() || '';
                        if (appName && appName.toLowerCase() !== this._entry.text.toLowerCase()) {
                            this._entry.text = appName;
                            ct.set_cursor_position(appName.length);
                            return Clutter.EVENT_STOP;
                        }
                    }
                }

                const total = this._appsGridButtons ? this._appsGridButtons.length : 0;
                if (total > 0) {
                    let handled = false;
                    let next = this._selectedAppIndex >= 0 ? this._selectedAppIndex : -1;
                    if (symbol === Clutter.KEY_Down) {
                        next = next < 0 ? 0 : Math.min(next + APPS_COLUMNS, total - 1);
                        handled = true;
                    } else if (symbol === Clutter.KEY_Up) {
                        next = next < 0 ? total - 1 : Math.max(next - APPS_COLUMNS, 0);
                        handled = true;
                    } else if (symbol === Clutter.KEY_Right) {
                        if (this._entry.text.length === 0 || ct.get_cursor_position() >= this._entry.text.length) {
                            next = next < 0 ? 0 : (next + 1) % total;
                            handled = true;
                        }
                    } else if (symbol === Clutter.KEY_Left) {
                        if (this._entry.text.length === 0 || ct.get_cursor_position() === 0) {
                            next = next < 0 ? total - 1 : (next - 1 + total) % total;
                            handled = true;
                        }
                    } else if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter) {
                        const idx = this._selectedAppIndex >= 0 ? this._selectedAppIndex : 0;
                        const btn = this._appsGridButtons[idx];
                        if (btn?._app) {
                            recordLaunchpadApp(btn._app);
                            this._appsDefaultLoaded = false;
                            this.close();
                            btn._app.activate();
                        } else if (this._firstRecommendedApp) {
                            recordLaunchpadApp(this._firstRecommendedApp);
                            this._appsDefaultLoaded = false;
                            this.close();
                            this._firstRecommendedApp.activate();
                        }
                        return Clutter.EVENT_STOP;
                    }
                    if (handled) {
                        this._hasArrowNavigatedApps = true;
                        this._isKeyboardNavigating = true;
                        this._resetPointerTracking();
                        this._setSelectedAppIndex(next, true, true);
                        return Clutter.EVENT_STOP;
                    }
                } else if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter) {
                    if (this._firstRecommendedApp) {
                        recordLaunchpadApp(this._firstRecommendedApp);
                        this._appsDefaultLoaded = false;
                        this.close();
                        this._firstRecommendedApp.activate();
                        return Clutter.EVENT_STOP;
                    }
                }
            }

            return Clutter.EVENT_PROPAGATE;
        });

        ct.connect('key-release-event', (_actor, event) => {
            const symbol = event.get_key_symbol();
            if (symbol === Clutter.KEY_Super_L || symbol === Clutter.KEY_Super_R) {
                const now = GLib.get_monotonic_time();
                const switchedRecently = this._inputSwitched || ((now - (globalThis._lastInputSwitchTime || 0)) < 2000000);
                const wasSuperOnly = this._superOnlyPressed && !switchedRecently;

                this._superOnlyPressed = false;
                this._inputSwitched = false;

                if (switchedRecently) {
                    return Clutter.EVENT_STOP;
                }

                if (wasSuperOnly) {
                    this.close(true);
                    Main.overview.show();
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_STOP;
            }

            if (symbol === Clutter.KEY_space) {
                const now = GLib.get_monotonic_time();
                if (this._inputSwitched || ((now - (globalThis._lastInputSwitchTime || 0)) < 2000000)) {
                    return Clutter.EVENT_STOP;
                }
            }

            return Clutter.EVENT_PROPAGATE;
        });

        // Create the glass only when Spotlight is opened. Constructing it
        // during extension startup queries theme nodes before the actor is on
        // stage and stalls the first real opening.
        this._initializingGlass = false;
        this._initGlassPromise = null;


        const disp = global.display;
        if (disp) {
            disp.connectObject?.(
                'notify::focus-window', () => {
                    if (this._isOpen && isSpotlightBlocked()) this.close(true);
                },
                'in-fullscreen-changed', () => {
                    if (this._isOpen && isSpotlightBlocked()) this.close(true);
                },
                'grab-op-begin', () => {
                    if (this._isOpen && isSpotlightBlocked()) this.close(true);
                },
                this
            );
        }
        const cursorTracker = global.backend?.get_cursor_tracker?.();
        if (cursorTracker) {
            cursorTracker.connectObject?.('visibility-changed', () => {
                if (this._isOpen && isSpotlightBlocked()) this.close(true);
            }, this);
        }
    }

    _createCircleButton(iconName, tooltipText, onClick) {
        const btn = new St.Button({
            style: BTN_NORMAL_STYLE,
            reactive: true,
            can_focus: true,
            track_hover: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const icon = createVectorIcon(iconName, 22);
        icon.style = 'color: rgba(255, 255, 255, 0.88);';
        btn.set_child(icon);

        btn.connect('notify::hover', () => {
            if (!this._mouseMoved) {
                btn.set_style(BTN_NORMAL_STYLE);
                return;
            }
            btn.set_style(btn.hover ? BTN_HOVER_STYLE : BTN_NORMAL_STYLE);
            try { this._syncGlass(); } catch (_) {}
        });

        btn.connect('motion-event', (_actor, event) => {
            if (!this._mouseMoved) {
                const [x, y] = event.get_coords();
                if (Math.abs(x - this._initialPointerX) > 2 || Math.abs(y - this._initialPointerY) > 2) {
                    this._mouseMoved = true;
                }
            }
            if (this._mouseMoved) {
                btn.set_style(btn.hover ? BTN_HOVER_STYLE : BTN_NORMAL_STYLE);
                try { this._syncGlass(); } catch (_) {}
            }
            return Clutter.EVENT_PROPAGATE;
        });

        btn.connect('clicked', () => {
            onClick?.();
        });

        return btn;
    }

    _buildAppsCategoryButtons() {
        if (!this._appsCategoryRow) return;
        this._appsCategoryRow.destroy_all_children();
        this._appsCategoryButtons = [];


        const allApps = this._getAllApps();
        const presentCategoryIds = new Set();
        for (const app of allApps) {
            const c = this._getAppCategory(app);
            if (c) presentCategoryIds.add(c);
        }

        const visibleCategories = APPS_CATEGORIES.filter(cat => presentCategoryIds.has(cat.id));

        visibleCategories.forEach(cat => {
            const isSelected = (this._selectedAppsCategory === cat.id);
            const btn = new St.Button({
                style_class: 'mac-category-pill',
                reactive: true,
                can_focus: true,
                y_align: Clutter.ActorAlign.CENTER,
            });

            const pillBg = isSelected ? 'rgba(255, 255, 255, 0.28)' : 'rgba(255, 255, 255, 0.12)';
            const pillShadow = isSelected ? 'box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15);' : 'box-shadow: none;';
            btn.set_style(
                `background-color: ${pillBg}; ` +
                'color: #ffffff !important; ' +
                'border: none !important; ' +
                `${pillShadow} ` +
                'border-radius: 6px; ' +
                'height: 20px; ' +
                'padding: 0 8px; ' +
                'margin: 0 3px; ' +
                'font-size: 11px; ' +
                'font-weight: 500;'
            );

            const label = new St.Label({
                text: cat.label,
                style: 'color: #ffffff !important; font-size: 11px !important; font-weight: 500 !important; text-shadow: 0 1px 1px rgba(0, 0, 0, 0.10) !important;',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
            if (label.clutter_text) {
                label.clutter_text.set_ellipsize(Pango.EllipsizeMode.NONE);
                label.clutter_text.set_line_wrap(false);
            }
            btn.set_child(label);

            btn.connect('clicked', () => {
                if (this._selectedAppsCategory === cat.id) {
                    this._selectedAppsCategory = null;
                } else {
                    this._selectedAppsCategory = cat.id;
                }
                this._buildAppsCategoryButtons();
                this._loadAppsView(this._entry.text.trim());
            });

            btn.connect('notify::hover', () => {
                const hover = btn.hover && this._mouseMoved;
                const active = (this._selectedAppsCategory === cat.id);
                if (active) {
                    btn.set_style(
                        'background-color: rgba(255, 255, 255, 0.32); ' +
                        'border: none !important; ' +
                        'box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15); ' +
                        'color: #ffffff !important; border-radius: 6px; height: 20px; padding: 0 8px; margin: 0 3px; font-size: 11px; font-weight: 500;'
                    );
                } else {
                    const bg = hover ? 'rgba(255, 255, 255, 0.20)' : 'rgba(255, 255, 255, 0.12)';
                    btn.set_style(
                        `background-color: ${bg}; ` +
                        'border: none !important; ' +
                        'box-shadow: none; ' +
                        'color: #ffffff !important; border-radius: 6px; height: 20px; padding: 0 8px; margin: 0 3px; font-size: 11px; font-weight: 500;'
                    );
                }
            });

            btn.connect('motion-event', (_actor, event) => {
                if (!this._mouseMoved) {
                    const [x, y] = event.get_coords();
                    if (Math.abs(x - this._initialPointerX) > 2 || Math.abs(y - this._initialPointerY) > 2) {
                        this._mouseMoved = true;
                    }
                }
                if (this._mouseMoved) {
                    const active = (this._selectedAppsCategory === cat.id);
                    if (!active) {
                        btn.set_style(
                            'background-color: rgba(255, 255, 255, 0.20); ' +
                            'border: none !important; ' +
                            'box-shadow: none; ' +
                            'color: #ffffff !important; border-radius: 6px; height: 20px; padding: 0 8px; margin: 0 3px; font-size: 11px; font-weight: 500;'
                        );
                    }
                }
                return Clutter.EVENT_PROPAGATE;
            });

            this._appsCategoryRow.add_child(btn);
            this._appsCategoryButtons.push(btn);
        });
    }

    _getAppCategory(app) {
        const info = app.get_app_info?.() || app;
        let catStr = '';
        let idStr = (app.get_id?.() || '').toLowerCase();
        let nameStr = (app.get_name?.() || '').toLowerCase();
        try {
            catStr = (info.get_categories?.() || '').toLowerCase();
        } catch (_) {}

        const searchHaystack = `${catStr} ${idStr} ${nameStr}`;

        const priorityOrder = ['creativity', 'games', 'reading', 'travel', 'entertainment', 'social', 'productivity', 'utility'];
        for (const catId of priorityOrder) {
            const cat = APPS_CATEGORIES.find(c => c.id === catId);
            if (!cat) continue;
            for (const m of cat.match) {
                if (searchHaystack.includes(m)) {
                    return cat.id;
                }
            }
        }
        return 'other';
    }

    _getAllApps() {
        const installed = this._appSystem.get_installed() || [];
        const seen = new Set();
        const seenNames = new Set();
        const apps = [];

        for (const info of installed) {
            const id = info.get_id?.();
            if (!id || seen.has(id) || id.startsWith('applications-') ||
                id === 'launchpad.desktop' || id === 'wine.desktop' || id === 'winetricks.desktop' ||
                id.startsWith('winecfg') || id.startsWith('wine-wineboot')) continue;
            if (info.get_nodisplay?.()) continue;
            if (info.should_show && !info.should_show()) continue;
            seen.add(id);

            const app = this._appSystem.lookup_app(id);
            const rawName = app?.get_name?.();
            if (app && rawName) {
                const nameKey = rawName.trim().toLowerCase();
                if (seenNames.has(nameKey)) continue;
                seenNames.add(nameKey);
                apps.push(app);
            }
        }

        return apps;
    }

    _getRecentApps(allApps) {
        const recent = [];
        const seen = new Set();
        const appMap = new Map();
        for (const a of allApps) {
            const id = a?.get_id?.();
            if (id) appMap.set(id, a);
        }

        // 1. Prioritize Launchpad MRU recents (most recently opened via Launchpad first)
        const lpRecents = loadLaunchpadRecents();
        for (const id of lpRecents) {
            if (id && id !== 'launchpad.desktop' && !seen.has(id)) {
                let app = appMap.get(id);
                if (!app && this._appSystem) {
                    try { app = this._appSystem.lookup_app(id); } catch (_) {}
                }
                if (app && app.get_name?.()) {
                    seen.add(id);
                    recent.push(app);
                    if (recent.length >= APPS_COLUMNS) break;
                }
            }
        }

        // 2. Fill remaining slots with Shell.AppUsage most_used
        if (recent.length < APPS_COLUMNS) {
            let usage = null;
            try { usage = Shell.AppUsage.get_default(); } catch (_) {}
            const mostUsed = usage?.get_most_used?.() || [];
            for (const app of mostUsed) {
                const id = app?.get_id?.();
                if (id && id !== 'launchpad.desktop' && !seen.has(id) && appMap.has(id)) {
                    seen.add(id);
                    recent.push(app);
                    if (recent.length >= APPS_COLUMNS) break;
                }
            }
        }

        // 3. Fill remaining slots with Favorites
        if (recent.length < APPS_COLUMNS) {
            try {
                const favs = getAppFavorites().getFavorites();
                for (const app of favs) {
                    const id = app?.get_id?.();
                    if (id && id !== 'launchpad.desktop' && !seen.has(id) && appMap.has(id)) {
                        seen.add(id);
                        recent.push(app);
                        if (recent.length >= APPS_COLUMNS) break;
                    }
                }
            } catch (_) {}
        }

        // 4. Fill remaining slots with allApps
        if (recent.length < APPS_COLUMNS) {
            for (const app of allApps) {
                const id = app?.get_id?.();
                if (id && !seen.has(id)) {
                    seen.add(id);
                    recent.push(app);
                    if (recent.length >= APPS_COLUMNS) break;
                }
            }
        }

        return recent.slice(0, APPS_COLUMNS);
    }

    _filterApps(query) {
        const allApps = this._getAllApps();
        const q = (query || '').toLowerCase().trim();
        const category = this._selectedAppsCategory;

        if (q) {
            const recentList = loadLaunchpadRecents();
            const recentRank = new Map(recentList.map((id, idx) => [id, idx]));
            return allApps.filter(app => {
                const name = (app.get_name() || '').toLowerCase();
                const desc = (app.get_description?.() || '').toLowerCase();
                const exec = (app.get_executable?.() || '').toLowerCase();
                const id = (app.get_id() || '').toLowerCase();
                let keywords = '';
                try {
                    const info = app.get_app_info?.();
                    keywords = (info?.get_keywords?.() || []).join(' ').toLowerCase();
                } catch (_) {}

                const matchesQuery = name.includes(q) ||
                                     desc.includes(q) ||
                                     exec.includes(q) ||
                                     id.includes(q) ||
                                     keywords.includes(q);

                if (!matchesQuery) return false;
                if (category && this._getAppCategory(app) !== category) return false;
                return true;
            }).sort((a, b) => {
                const ra = recentRank.has(a.get_id?.()) ? recentRank.get(a.get_id()) : -1;
                const rb = recentRank.has(b.get_id?.()) ? recentRank.get(b.get_id()) : -1;
                if (ra >= 0 && rb >= 0) return ra - rb;
                if (ra >= 0) return -1;
                if (rb >= 0) return 1;
                const aName = (a.get_name() || '').toLowerCase();
                const bName = (b.get_name() || '').toLowerCase();
                const aStarts = aName.startsWith(q);
                const bStarts = bName.startsWith(q);
                if (aStarts && !bStarts) return -1;
                if (!aStarts && bStarts) return 1;
                return a.get_name().localeCompare(b.get_name());
            });
        }

        if (category) {
            return allApps.filter(app => this._getAppCategory(app) === category)
                          .sort((a, b) => a.get_name().localeCompare(b.get_name()));
        }

        const recentApps = this._getRecentApps(allApps);
        const recentIds = new Set(recentApps.map(a => a.get_id()));

        const remaining = allApps
            .filter(a => !recentIds.has(a.get_id()))
            .sort((a, b) => a.get_name().localeCompare(b.get_name()));

        return [...recentApps, ...remaining];
    }

    _initFilterPills() {
        const filters = [
            { id: 'preview', label: t('preview', 'Перегляд') },
            { id: 'pages', label: 'Pages' },
            { id: 'pdf', label: 'PDF' },
            { id: 'video', label: 'QuickTime Player' },
            { id: 'text', label: 'TextEdit' },
        ];

        this._filterButtons = [];
        for (const f of filters) {
            const btn = new St.Button({
                style: 'background-color: rgba(255, 255, 255, 0.12); ' +
                       'border-radius: 14px; ' +
                       'padding: 5px 14px; ' +
                       'margin-right: 8px;',
                reactive: true,
                can_focus: true,
                track_hover: true,
            });

            const lbl = new St.Label({
                text: f.label,
                style: 'font-size: 13px; font-weight: 600; color: #ffffff !important; text-shadow: 0 1px 1px rgba(0, 0, 0, 0.20);',
            });
            btn.set_child(lbl);

            btn.connect('clicked', () => {
                if (this._activeFilter === f.id) {
                    this._activeFilter = null;
                } else {
                    this._activeFilter = f.id;
                }
                this._updateFilterPillsStyle();
                this._loadFilesView();
            });

            btn.connect('notify::hover', () => {
                if (btn.hover && this._mouseMoved && this._activeFilter !== f.id) {
                    btn.set_style(
                        'background-color: rgba(255, 255, 255, 0.22); ' +
                        'border-radius: 14px; ' +
                        'padding: 5px 14px; ' +
                        'margin-right: 8px;'
                    );
                } else if (!btn.hover && this._activeFilter !== f.id) {
                    btn.set_style(
                        'background-color: rgba(255, 255, 255, 0.12); ' +
                        'border-radius: 14px; ' +
                        'padding: 5px 14px; ' +
                        'margin-right: 8px;'
                    );
                }
            });

            btn.connect('motion-event', (_actor, event) => {
                if (!this._mouseMoved) {
                    const [x, y] = event.get_coords();
                    if (Math.abs(x - this._initialPointerX) > 2 || Math.abs(y - this._initialPointerY) > 2) {
                        this._mouseMoved = true;
                    }
                }
                if (this._mouseMoved && this._activeFilter !== f.id) {
                    btn.set_style(
                        'background-color: rgba(255, 255, 255, 0.22); ' +
                        'border-radius: 14px; ' +
                        'padding: 5px 14px; ' +
                        'margin-right: 8px;'
                    );
                }
                return Clutter.EVENT_PROPAGATE;
            });

            btn._filterId = f.id;
            btn._label = lbl;
            this._filterButtons.push(btn);
            this._filterPillsRow.add_child(btn);
        }
    }

    _updateFilterPillsStyle() {
        for (const btn of this._filterButtons) {
            if (this._activeFilter === btn._filterId) {
                btn.set_style(
                    'background-color: rgba(255, 255, 255, 0.35); ' +
                    'border-radius: 14px; ' +
                    'padding: 5px 14px; ' +
                    'margin-right: 8px;'
                );
                btn._label.set_style('font-size: 13px; font-weight: 700; color: #ffffff !important; text-shadow: 0 1px 1px rgba(0, 0, 0, 0.20);');
            } else {
                btn.set_style(
                    'background-color: rgba(255, 255, 255, 0.12); ' +
                    'border-radius: 14px; ' +
                    'padding: 5px 14px; ' +
                    'margin-right: 8px;'
                );
                btn._label.set_style('font-size: 13px; font-weight: 600; color: #ffffff !important; text-shadow: 0 1px 1px rgba(0, 0, 0, 0.20);');
            }
        }
    }

    _invalidateGlassStyleCache() {
        this._cachedThemeParams = null;
        this._lastGeometryKey = null;
        if (this._isOpen || this._isClosing)
            this._requestGlassSync();
    }

    _setGlassResolution(mon) {
        if (!_isGlassAlive(this._glass) || typeof this._glass.setResolution !== 'function' || !mon)
            return;

        const width = Math.max(1, Math.round(mon.width || 1));
        const height = Math.max(1, Math.round(mon.height || 1));
        const key = `${width}x${height}`;
        if (this._glassResolutionKey === key)
            return;

        this._glass.setResolution(width, height);
        this._glassResolutionKey = key;
    }

    _getThemeParams() {
        if (this._cachedThemeParams)
            return this._cachedThemeParams;

        let isDark = true;
        try {
            if (!this._interfaceSettings) {
                this._interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
                this._interfaceSettings.connectObject(
                    'changed::color-scheme', () => this._invalidateGlassStyleCache(),
                    'changed::gtk-theme', () => this._invalidateGlassStyleCache(),
                    this
                );
            }
            const scheme = this._interfaceSettings.get_string('color-scheme');
            if (scheme === 'prefer-dark') isDark = true;
            else if (scheme === 'prefer-light') isDark = false;
            else {
                const gtk = this._interfaceSettings.get_string('gtk-theme') || '';
                isDark = gtk.toLowerCase().includes('dark');
            }
        } catch (_) {
            isDark = true;
        }
        const tintR = isDark ? 0.16 : 1.0;
        const tintG = isDark ? 0.16 : 1.0;
        const tintB = isDark ? 0.18 : 1.0;
        const tintVal = isDark ? 0.16 : 1.0;
        const tintStrength = isDark ? 0.12 : 0.08;
        this._cachedThemeParams = { isDark, tintR, tintG, tintB, tintVal, tintStrength };
        return this._cachedThemeParams;
    }

    _readStyling() {
        if (this._cachedStyling !== undefined)
            return this._cachedStyling;

        try {
            const confPath = GLib.build_filenamev([GLib.get_user_config_dir(), 'mac-styling', 'styling.json']);
            const confFile = Gio.File.new_for_path(confPath);
            if (!confFile.query_exists(null)) {
                this._cachedStyling = null;
                return this._cachedStyling;
            }
            const [ok, bytes] = confFile.load_contents(null);
            if (!ok) {
                this._cachedStyling = null;
                return this._cachedStyling;
            }
            let text = new TextDecoder('utf-8').decode(bytes);
            this._cachedStyling = JSON.parse(text);
            return this._cachedStyling;
        } catch (_) {
            this._cachedStyling = null;
            return this._cachedStyling;
        }
    }

    _setupStylingMonitor() {
        try {
            const confPath = GLib.build_filenamev([GLib.get_user_config_dir(), 'mac-styling', 'styling.json']);
            const confFile = Gio.File.new_for_path(confPath);
            this._stylingMonitor = confFile.monitor_file(Gio.FileMonitorFlags.NONE, null);
            this._stylingMonitor.connect('changed', (_m, _f, _of, eventType) => {
                if (eventType === Gio.FileMonitorEvent.CHANGES_DONE_HINT ||
                    eventType === Gio.FileMonitorEvent.CHANGED ||
                    eventType === Gio.FileMonitorEvent.CREATED ||
                    eventType === Gio.FileMonitorEvent.DELETED ||
                    eventType === Gio.FileMonitorEvent.MOVED_OUT) {
                    this._cachedStyling = undefined;
                    this._lastGeometryKey = null;
                    if (this._appsPrewarmTimerId) {
            try { GLib.source_remove(this._appsPrewarmTimerId); } catch (_) {}
            this._appsPrewarmTimerId = 0;
        }
        if (this._glass) {
                        this._applyGlassUniforms();
                        this._syncGlass();
                        try { this._glass.forceRefresh?.(1); } catch (_) {}
                    }
                }
            });
        } catch (e) {
            console.error('[Spotlight] Error setting up styling monitor:', e);
        }
    }

    _applyGlassUniforms() {
        if (this._destroyed || !_isActorValid(this) || !_isGlassAlive(this._glass)) return;
        const effect = this._glass.effect || this._glass._effect;
        if (!effect) return;

        this._lastGeometryKey = null;
        const { isDark, tintR, tintG, tintB, tintStrength } = this._getThemeParams();
        const styling = this._readStyling() || {};

        let spotBlur = 25.0;
        if (typeof styling.spotlight_blur === 'number') {
            spotBlur = (styling.spotlight_blur === 1) ? 25.0 : styling.spotlight_blur;
        }
        const spotTint = (typeof styling.spotlight_tint === 'number')
            ? (styling.spotlight_tint / 100.0)
            : ((typeof styling.liquid_tint === 'number') ? (styling.liquid_tint / 100.0) : tintStrength);
        const spotShadow = (typeof styling.spotlight_shadow === 'number')
            ? (styling.spotlight_shadow / 100.0)
            : ((typeof styling.liquid_shadow === 'number') ? (styling.liquid_shadow / 100.0) : (isDark ? 0.35 : 0.22));
        const spotShadowRadius = Math.max(0.0, spotShadow * 50.0);

        // Global Liquid Glass parameters
        const refraction = (typeof styling.liquid_refraction === 'number') ? (styling.liquid_refraction / 100.0) : 0.60;
        const chroma = (typeof styling.liquid_chroma === 'number') ? (styling.liquid_chroma / 100.0 * 0.04) : 0.008;
        const rim = (typeof styling.liquid_rim === 'number') ? (styling.liquid_rim / 100.0 * 0.40) : 0.18;
        const specular = (typeof styling.liquid_specular === 'number') ? (styling.liquid_specular / 100.0 * 0.40) : 0.0;

        const mon = Main.layoutManager.primaryMonitor;
        this._setGlassResolution(mon);

        this._glass.setIsDock(false);
        this._glass.setCornerSmoothingEnabled(0.0);
        this._glass.setCornerRadius(CORNER_RADIUS);
        this._glass.setTintColor(tintR, tintG, tintB);
        this._glass.setTintStrength(spotTint);
        this._glass.setBrightness(1.0);
        this._glass.setContrast(1.0);
        this._glass.setSaturation(1.0);
        this._glass.setBlurRadius(spotBlur);
        this._glass.setPadding(0);

        if (this._backdrop) {
            const hasText = (this._entry && this._entry.get_text) ? this._entry.get_text().trim().length > 0 : false;
            const hasResults = this._resultsWrapper && this._resultsWrapper.visible && (this._box?.height > PILL_HEIGHT + 10);
            const isExpanded = this._buttonsCollapsed || hasText || hasResults || this._mode !== 'search';
            const dimAlpha = isExpanded ? Math.min(0.5, spotTint * 0.5) : 0.0;
            this._backdrop.style = `background-color: rgba(0, 0, 0, ${dimAlpha.toFixed(2)}) !important;`;
        }

        try {
            effect.setSurfaceLightEnabled(true);
            effect._setFloat('displacement_scale', refraction * 140.0);
            effect._setFloat('ior', 1.0 + refraction * 0.85);
            effect._setFloat('max_z', 14.0);
            effect._setFloat('edge_smoothing', 1.33);
            effect._setFloat('profile_shape_n', 5.40);

            effect._setFloat('rim_intensity', rim);
            effect._setFloat('rim_width', 4.5);
            effect._setFloat('rim_power', 5.0);
            effect._setFloat('rim_directional_power', 2.7);
            effect._setFloat('rim_light_color_intensity', 1.6);

            effect._setFloat('specular_intensity', specular);
            effect._setFloat('sheen_intensity', specular > 0.001 ? 0.10 : 0.0);
            effect._setFloat('chroma_strength', chroma);

            effect._setFloat('shadow_intensity', spotShadow);
            effect._setFloat('shadow_radius', spotShadowRadius);
            effect._setFloat('shadow_max_radius', 60.0);
            effect._setFloat('light_angle_deg', 90.0);
            effect._setFloat('ao_intensity', 0.08);
            effect._setFloat('ao_radius', 2.5);

            effect.queue_repaint();
        } catch (_) {}
    }

    _getFallbackStyle() {
        const styling = this._readStyling() || {};
        const spotShadow = (typeof styling.spotlight_shadow === 'number')
            ? (styling.spotlight_shadow / 100.0)
            : ((typeof styling.liquid_shadow === 'number') ? (styling.liquid_shadow / 100.0) : 0.35);
        const shadowAlpha = (spotShadow * 0.85).toFixed(2);
        const shadowBlur = Math.round(spotShadow * 48);
        const shadowY = Math.round(spotShadow * 20);
        const shadowCss = spotShadow > 0
            ? `box-shadow: 0 ${shadowY}px ${shadowBlur}px rgba(0, 0, 0, ${shadowAlpha}) !important;`
            : 'box-shadow: none !important;';
        return `background-color: rgba(30, 32, 40, 0.92) !important; ` +
            `border-radius: ${CORNER_RADIUS}px !important; ` +
            'border: 1px solid rgba(255, 255, 255, 0.15) !important; ' +
            shadowCss;
    }

    async _initGlass() {
        if (this._glass || this._initializingGlass) return;
        this._initializingGlass = true;
        try {
            const ext = Main.extensionManager.lookup('liquid-glass@thinkingcoding1231.gmail.com');
            const path = ext?.path || `${GLib.get_user_data_dir()}/gnome-shell/extensions/liquid-glass@thinkingcoding1231.gmail.com`;
            const mod = await import(`file://${path}/dist/rendering/backdropGlass.js`);
            const BackdropGlass = mod.BackdropGlass;
            if (this._destroyed || !_isActorValid(this))
                return;

            this._glass = new BackdropGlass({
                extensionPath: path,
                settings: ext?.stateObj?._settings || null,
                logger: console,
                owner: 'spotlight',
                excludeActors: [this, this._box, this._backdrop],
            });
            if (this._destroyed || !_isActorValid(this)) {
                try { this._glass.destroy(); } catch (_) {}
                this._glass = null;
                return;
            }
            this._glassResolutionKey = null;
            const mon = Main.layoutManager.primaryMonitor;
            if (mon) {
                this._glass.set_position(mon.x, mon.y);
                this._glass.set_size(mon.width, mon.height);
                this._setGlassResolution(mon);
            }
            this._glass.addExclusion(this);
            this._glass.addExclusion(this._box);
            this._glass.addExclusion(this._backdrop);
            this._applyGlassUniforms();
            this._glass.hide();
            this._glass.opacity = 0;

            if (this._glass.get_parent() !== Main.layoutManager.uiGroup) {
                Main.layoutManager.uiGroup.insert_child_below(this._glass, this);
            }

            if (!this._isOpen) {
                return;
            }

            Main.layoutManager.uiGroup.set_child_above_sibling(this._glass, null);
            Main.layoutManager.uiGroup.set_child_above_sibling(this, this._glass);
            this._glass.show();
            this._glass.opacity = (typeof this._box.opacity === 'number' && this._box.opacity > 0) ? this._box.opacity : 255;
            this._glass._backdropLocked = false;
            if (typeof this._glass.forceRefresh === 'function') {
                this._glass.forceRefresh(1);
            }
            this._applyGlassUniforms();
            this._syncGlass();
        } catch (e) {
            console.error(`[Spotlight] Error initializing BackdropGlass: ${e}`);
        } finally {
            this._initializingGlass = false;
        }
    }

    _collapseButtonsAndExpandPill() {
        if (this._isCollapsing) {
            this._isCollapsing = false;
            try { this._box.remove_all_transitions(); } catch (_) {}
            try { this._resultsWrapper.remove_all_transitions(); } catch (_) {}
            try { this._searchPill.remove_all_transitions(); } catch (_) {}
            try { this._buttonsBox.remove_all_transitions(); } catch (_) {}
            this._cancelSyncLoop();
        }
        if (this._buttonsCollapsed) return;
        this._buttonsCollapsed = true;


        try { this._buttonsBox.remove_all_transitions(); } catch (_) {}
        this._buttonsBox.ease({
            opacity: 0,
            scale_x: 0.85,
            scale_y: 0.85,
            duration: 120,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (this._buttonsCollapsed) {
                    this._buttonsBox.visible = false;
                }
            },
        });

        if (_isGlassAlive(this._glass)) {
            this._box.set_style(SPOTLIGHT_GLASS_STYLE);
            this._box._isUsingFallback = false;
        } else {
            this._box.set_style(this._getFallbackStyle());
            this._box._isUsingFallback = true;
        }

        this._searchPill.set_style(PILL_EXPANDED_STYLE);
        try { this._searchPill.remove_all_transitions(); } catch (_) {}
        springTo(this._searchPill, {width: DIALOG_WIDTH}, PANEL);


        this._topRow.set_style('height: 54px; min-height: 54px;');

        this._lastGeometryKey = null;
        this._requestGlassSync();
    }

    _uncollapseButtonsAndContractPill(onComplete) {
        if (!this._buttonsCollapsed || this._isCollapsing) {
            if (typeof onComplete === 'function') onComplete();
            return;
        }
        this._isCollapsing = true;


        try { this._resultsWrapper.remove_all_transitions(); } catch (_) {}
        this._resultsWrapper.ease({
            opacity: 0,
            translation_y: 6,
            duration: 120,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => {
                this._resultsWrapper.visible = false;
            },
        });


        try { this._searchPill.remove_all_transitions(); } catch (_) {}
        springTo(this._searchPill, {width: COLLAPSED_PILL_WIDTH}, PANEL);


        try { this._box.remove_all_transitions(); } catch (_) {}
        springTo(this._box, {
            height: PILL_HEIGHT,
            onComplete: () => {
                this._cancelSyncLoop();
                this._isCollapsing = false;
                this._buttonsCollapsed = false;

                this._resultsWrapper.visible = false;
                this._resultsWrapper.opacity = 0;
                this._resultsWrapper.translation_y = 0;
                this._resultsBox.destroy_all_children();
                this._resultButtons = [];
                this._selectedIndex = -1;
                this._lastQuery = '';
                this._resetPointerTracking();
                this._clearAutocompleteDisplay();

                this._box.set_style(
                    'background-color: transparent !important; ' +
                    'background: none !important; ' +
                    `border-radius: ${CORNER_RADIUS}px !important; ` +
                    'border: none !important; ' +
                    'box-shadow: none !important;'
                );

                this._searchPill.set_style(PILL_COLLAPSED_STYLE);
                this._searchPill.width = COLLAPSED_PILL_WIDTH;
                this._topRow.set_style('height: 54px; min-height: 54px;');

                this._buttonsBox.set_style('margin-left: 16px; width: 192px; min-width: 192px; height: 54px; padding-right: 8px;');
                this._buttonsBox.visible = true;
                this._buttonsBox.scale_x = 0.85;
                this._buttonsBox.scale_y = 0.85;
                this._buttonsBox.translation_x = 0;
                this._buttonsBox.translation_y = 0;
                this._buttonsBox.opacity = 0;

                for (const btn of [this._btnApps, this._btnFiles, this._btnClipboard]) {
                    if (btn) {
                        try { btn.remove_all_transitions(); } catch (_) {}
                        btn.scale_x = 1.0;
                        btn.scale_y = 1.0;
                        btn.translation_x = 0;
                        btn.translation_y = 0;
                        btn.opacity = 255;
                    }
                }

                try { this._buttonsBox.remove_all_transitions(); } catch (_) {}
                this._startSyncLoop(180);
                this._buttonsBox.ease({
                    opacity: 255,
                    scale_x: 1.0,
                    scale_y: 1.0,
                    duration: 140,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: () => {
                        this._lastGeometryKey = null;
                        this._syncGlass();
                    },
                });

                this._lastGeometryKey = null;
                this._syncGlass();
                if (typeof onComplete === 'function') {
                    try { onComplete(); } catch (_) {}
                }
            },
        }, PANEL);
    }

    _cancelSyncLoop() {
        if (this._syncLoopId) {
            try { global.compositor.get_laters().remove(this._syncLoopId); } catch (_) {}
            try { GLib.source_remove(this._syncLoopId); } catch (_) {}
            this._syncLoopId = 0;
        }
    }

    _startSyncLoop(durationMs = 300) {
        this._cancelSyncLoop();
        this._requestGlassSync();
        const endUs = GLib.get_monotonic_time() + durationMs * 1000;
        const tick = () => {
            if (!this._isOpen && !this._isClosing) {
                this._syncLoopId = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._syncGlass();
            if (GLib.get_monotonic_time() >= endUs) {
                this._syncLoopId = 0;
                this._lastGeometryKey = null;
                this._syncGlass();
                return GLib.SOURCE_REMOVE;
            }
            this._syncLoopId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, tick);
            return GLib.SOURCE_REMOVE;
        };
        this._syncLoopId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, tick);
    }

    _requestGlassSync() {
        if (this._glassSyncQueued) return;
        this._glassSyncQueued = true;
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._glassSyncQueued = false;
            if (this._isOpen || this._isClosing) {
                this._syncGlass();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _resetPointerTracking() {
        this._mouseMoved = false;
        try {
            const [px, py] = global.get_pointer();
            this._initialPointerX = px;
            this._initialPointerY = py;
        } catch (_) {
            this._initialPointerX = 0;
            this._initialPointerY = 0;
        }
    }

    _syncGlass() {
        try {
            if (!this._isOpen && !this._isClosing) {
                if (_isGlassAlive(this._glass)) {
                    this._glass.hide();
                    this._glass.opacity = 0;
                }
                return;
            }
            if (!_isGlassAlive(this._glass)) {
                return;
            }

            const box = this._box;
            if (!box || !_isActorValid(box) || !box.visible) {
                return;
            }

            const mon = Main.layoutManager.primaryMonitor;
            const scaleX = box.scale_x ?? 1.0;
            const scaleY = box.scale_y ?? 1.0;
            const rawW = box.width > 0 ? box.width : DIALOG_WIDTH;
            const rawH = box.height > 0 ? box.height : PILL_HEIGHT;

            const targetOpacity = (typeof box.opacity === 'number') ? Math.max(0, Math.min(255, Math.round(box.opacity))) : 255;
            if (!this._glass.get_transition('opacity')) {
                if (this._glass.opacity !== targetOpacity) {
                    this._glass.opacity = targetOpacity;
                }
            }
            if (targetOpacity > 0 && !this._glass.visible) {
                this._glass.show();
            }


            if (this._glass.scale_x !== 1.0) this._glass.scale_x = 1.0;
            if (this._glass.scale_y !== 1.0) this._glass.scale_y = 1.0;
            if (this._glass.translation_x !== 0) this._glass.translation_x = 0;
            if (this._glass.translation_y !== 0) this._glass.translation_y = 0;
            if (this._glass.x !== mon.x || this._glass.y !== mon.y) {
                this._glass.set_position(mon.x, mon.y);
            }
            if (this._glass.width !== mon.width || this._glass.height !== mon.height) {
                this._glass.set_size(mon.width, mon.height);
            }
            this._setGlassResolution(mon);

            if (this._box && this._box._isUsingFallback) {
                this._box.set_style(SPOTLIGHT_GLASS_STYLE);
                this._box._isUsingFallback = false;
            }

            const hasText = (this._entry && this._entry.get_text) ? this._entry.get_text().trim().length > 0 : false;
            const hasResults = this._resultsWrapper && this._resultsWrapper.visible && (box.height > PILL_HEIGHT + 10);
            const isExpanded = this._buttonsCollapsed || hasText || hasResults || this._mode !== 'search' || this._isCollapsing;

            const { isDark, tintR, tintG, tintB, tintStrength } = this._getThemeParams();
            const styling = this._readStyling() || {};
            const spotTint = (typeof styling.spotlight_tint === 'number')
                ? (styling.spotlight_tint / 100.0)
                : ((typeof styling.liquid_tint === 'number') ? (styling.liquid_tint / 100.0) : tintStrength);

            if (!isExpanded && this._searchPill && this._btnApps && this._btnFiles && this._btnClipboard) {
                const pillPos = this._searchPill.get_transformed_position();
                const b1Pos = this._btnApps.get_transformed_position();
                const b2Pos = this._btnFiles.get_transformed_position();
                const b3Pos = this._btnClipboard.get_transformed_position();

                const pillX = Math.round(pillPos[0] - mon.x);
                const pillY = Math.round(pillPos[1] - mon.y);
                const pillW = Math.round((this._searchPill.width || COLLAPSED_PILL_WIDTH) * scaleX);
                const pillH = Math.round((this._searchPill.height || PILL_HEIGHT) * scaleY);

                const btnScaleX = scaleX * (this._buttonsBox?.scale_x ?? 1.0);
                const btnScaleY = scaleY * (this._buttonsBox?.scale_y ?? 1.0);

                const b1X = Math.round(b1Pos[0] - mon.x);
                const b1Y = Math.round(b1Pos[1] - mon.y);
                const b1W = Math.round((this._btnApps.width || BUTTON_SIZE) * btnScaleX);
                const b1H = Math.round((this._btnApps.height || BUTTON_SIZE) * btnScaleY);

                const b2X = Math.round(b2Pos[0] - mon.x);
                const b2Y = Math.round(b2Pos[1] - mon.y);
                const b2W = Math.round((this._btnFiles.width || BUTTON_SIZE) * btnScaleX);
                const b2H = Math.round((this._btnFiles.height || BUTTON_SIZE) * btnScaleY);

                const b3X = Math.round(b3Pos[0] - mon.x);
                const b3Y = Math.round(b3Pos[1] - mon.y);
                const b3W = Math.round((this._btnClipboard.width || BUTTON_SIZE) * btnScaleX);
                const b3H = Math.round((this._btnClipboard.height || BUTTON_SIZE) * btnScaleY);

                const b1Hover = this._mouseMoved && this._btnApps.hover;
                const b2Hover = this._mouseMoved && this._btnFiles.hover;
                const b3Hover = this._mouseMoved && this._btnClipboard.hover;
                const regions = [
                    { x: pillX, y: pillY, w: pillW, h: pillH, tintR, tintG, tintB, baseStrength: 0.0 },
                    { x: b1X, y: b1Y, w: b1W, h: b1H, tintR: b1Hover ? 1.0 : tintR, tintG: b1Hover ? 1.0 : tintG, tintB: b1Hover ? 1.0 : tintB, baseStrength: b1Hover ? 0.15 : 0.0 },
                    { x: b2X, y: b2Y, w: b2W, h: b2H, tintR: b2Hover ? 1.0 : tintR, tintG: b2Hover ? 1.0 : tintG, tintB: b2Hover ? 1.0 : tintB, baseStrength: b2Hover ? 0.15 : 0.0 },
                    { x: b3X, y: b3Y, w: b3W, h: b3H, tintR: b3Hover ? 1.0 : tintR, tintG: b3Hover ? 1.0 : tintG, tintB: b3Hover ? 1.0 : tintB, baseStrength: b3Hover ? 0.15 : 0.0 },
                ];

                const minX = Math.min(pillX, b1X, b2X, b3X);
                const minY = Math.min(pillY, b1Y, b2Y, b3Y);
                const maxX = Math.max(pillX + pillW, b1X + b1W, b2X + b2W, b3X + b3W);
                const maxY = Math.max(pillY + pillH, b1Y + b1H, b2Y + b2H, b3Y + b3H);

                const key = `m:${pillX},${pillY},${pillW},${pillH}:${b1X},${b1Y},${b1W},${b1H}:${b2X},${b2Y},${b2W},${b2H}:${b3X},${b3Y},${b3W},${b3H}:${b1Hover}:${b2Hover}:${b3Hover}:${spotTint}`;
                if (this._lastGeometryKey === key) return;
                this._lastGeometryKey = key;

                if (this._backdrop) {
                    this._backdrop.style = 'background-color: transparent !important;';
                }

                const CLIP_PAD = 60;
                this._glass.setMultiRegionMode(true);
                this._glass.setTintColor(tintR, tintG, tintB);
                this._glass.setTintStrength(spotTint);
                this._glass.setCornerRadius(27);
                this._glass.setGlassRegions(regions);
                this._glass.set_clip(minX - CLIP_PAD, minY - CLIP_PAD, (maxX - minX) + CLIP_PAD * 2, (maxY - minY) + CLIP_PAD * 2);
                this._glass.wakeFrameSync?.();
            } else {
                const [boxScreenX, boxScreenY] = box.get_transformed_position();
                const localBgX = Math.round(boxScreenX - mon.x);
                const localBgY = Math.round(boxScreenY - mon.y);
                const bgW = Math.round(rawW * scaleX);
                const bgH = Math.round(rawH * scaleY);

                const key = `s:${localBgX},${localBgY},${bgW},${bgH}:${spotTint}`;
                if (this._lastGeometryKey === key) return;
                this._lastGeometryKey = key;

                if (this._backdrop) {
                    const dimAlpha = Math.min(0.5, spotTint * 0.5);
                    this._backdrop.style = `background-color: rgba(0, 0, 0, ${dimAlpha.toFixed(2)}) !important;`;
                }

                this._glass.setMultiRegionMode(false);
                this._glass.setTintColor(tintR, tintG, tintB);
                this._glass.setTintStrength(spotTint);
                this._glass.setCornerRadius(CORNER_RADIUS);
                this._glass.setGlassGeometry(localBgX, localBgY, bgW, bgH);
                const CLIP_PAD = 60;
                this._glass.set_clip(localBgX - CLIP_PAD, localBgY - CLIP_PAD, bgW + CLIP_PAD * 2, bgH + CLIP_PAD * 2);
                this._glass.wakeFrameSync?.();
            }
        } catch (err) {
            console.error('[Spotlight] _syncGlass error:', err);
        }
    }

    _setMode(newMode) {
        if (this._mode === newMode) return;
        this._mode = newMode;
        this._resetPointerTracking();
        this._entry.text = '';
        this._updateAppsAutocomplete([], '');

        if (newMode === 'search') {
            this._searchIcon.set_gicon(null);
            this._searchIcon.icon_name = 'system-search-symbolic';
            this._searchIcon.icon_size = 20;
            this._searchIcon.set_style('color: rgba(255, 255, 255, 0.85); margin-left: 0px; margin-right: 14px;');
            this._entry.hint_text = t('spotlight_search', 'Пошук Spotlight');
            this._optionsBtn.visible = false;
            this._selectedAppsCategory = null;

            this._uncollapseButtonsAndContractPill(() => {
                this._filesView.visible = false;
                this._appsView.visible = false;
                this._clipboardView.visible = false;
                this._searchView.visible = true;
            });
        } else {
            this._collapseButtonsAndExpandPill();
            try { this._buttonsBox.remove_all_transitions(); } catch (_) {}
            this._buttonsBox.visible = false;
            this._buttonsBox.opacity = 0;


            this._searchView.visible = false;
            this._filesView.visible = (newMode === 'files');
            this._appsView.visible = (newMode === 'apps');
            this._clipboardView.visible = (newMode === 'clipboard');

            if (newMode === 'files') {
                const f = Gio.File.new_for_path(`${ICONS_DIR}/mac-spotlight-files.svg`);
                this._searchIcon.set_gicon(new Gio.FileIcon({ file: f }));
                this._searchIcon.icon_size = 20;
                this._searchIcon.set_style('color: rgba(255, 255, 255, 0.85); margin-left: 0px; margin-right: 14px;');
                this._updateFilesHintText();
                this._optionsBtn.visible = true;
                this._loadFilesView();
                this._expandToHeight(530);
            } else if (newMode === 'apps') {
                const f = Gio.File.new_for_path(`${ICONS_DIR}/mac-spotlight-apps.svg`);
                this._searchIcon.set_gicon(new Gio.FileIcon({ file: f }));
                this._searchIcon.icon_size = 26;
                this._searchIcon.set_style('color: rgba(255, 255, 255, 0.85); margin-left: 0px; margin-right: 14px;');
                this._entry.hint_text = t('applications', 'Програми');
                this._optionsBtn.visible = true;
                this._selectedAppsCategory = null;
                if (!this._appsButtonsBuilt) {
                    this._buildAppsCategoryButtons();
                    this._appsButtonsBuilt = true;
                }
                this._loadAppsView();
                try {
                    const vAdj = this._appsScrollView?.get_vadjustment?.() || this._appsScrollView?.vadjustment;
                    if (vAdj) vAdj.set_value(0);
                } catch (_) {}
                try {
                    const hAdj = this._appsCategoryScrollView?.get_hadjustment?.() || this._appsCategoryScrollView?.hadjustment;
                    if (hAdj) hAdj.set_value(0);
                } catch (_) {}
                this._expandToHeight(530);
            } else if (newMode === 'clipboard') {
                const f = Gio.File.new_for_path(`${ICONS_DIR}/mac-spotlight-clipboard.svg`);
                this._searchIcon.set_gicon(new Gio.FileIcon({ file: f }));
                this._searchIcon.icon_size = 20;
                this._searchIcon.set_style('color: rgba(255, 255, 255, 0.85); margin-left: 0px; margin-right: 14px;');
                this._entry.hint_text = t('search_clipboard', 'Пошук у буфері');
                this._optionsBtn.visible = true;
                this._loadClipboardView();
                this._expandToHeight(530);
            }
        }
    }

    _expandToHeight(targetHeight) {
        if (!this._resultsWrapper.visible) {
            this._resultsWrapper.visible = true;
            this._resultsWrapper.opacity = 0;
        }

        try { this._resultsWrapper.remove_all_transitions(); } catch (_) {}
        this._resultsWrapper.translation_y = 8;

        try { this._box.remove_all_transitions(); } catch (_) {}
        springTo(this._box, {
            height: targetHeight,
            onComplete: () => {
                this._lastGeometryKey = null;
                this._syncGlass();
            },
        }, PANEL);

        this._resultsWrapper.ease({
            opacity: 255,
            translation_y: 0,
            duration: 240,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });

        this._lastGeometryKey = null;
        this._requestGlassSync();
    }

    open(initialMode = 'search') {
        if (this._isOpen) {
            if (this._mode !== initialMode) {
                this._setMode(initialMode);
            }
            return;
        }
        if (isSpotlightBlocked()) return;
        if (Main.overview?.visible) return;
        try {
            const component = initialMode === 'apps'
                ? 'launchpad'
                : (initialMode === 'search' ? 'spotlight' : `spotlight-${initialMode}`);
            globalThis.MacAnimationCache?.beginUiCapture?.(component);
        } catch (_) {}
        if (typeof globalThis._macCloseAllCenters === 'function') {
            globalThis._macCloseAllCenters('spotlight');
        } else {
            try { globalThis._tahoeQSClose?.(); } catch (_) {}
            try { globalThis._tahoeNCClose?.(true); } catch (_) {}
            try { globalThis._macClipboardGlobalInstance?.close?.(true); } catch (_) {}
            try { globalThis._macApplicationsGlobalInstance?.close?.(true); } catch (_) {}
        }
        this._isOpen = true;
        this._isClosing = false;
        this._resetPointerTracking();
        const focused = global.display.get_focus_window();
        if (focused && !focused.is_destroyed?.()) {
            this._targetWindow = focused;
        } else {
            this._targetWindow = null;
        }
        this._cancelSyncLoop();
        this._box.remove_all_transitions();
        this.remove_all_transitions();
        if (_isGlassAlive(this._glass)) {
            try { this._glass.remove_all_transitions(); } catch (_) {}
        }
        this._activeFilter = null;

        const isExpandedMode = (initialMode === 'apps' || initialMode === 'clipboard' || initialMode === 'files');
        const targetHeight = isExpandedMode ? 530 : PILL_HEIGHT;

        const mon = Main.layoutManager.primaryMonitor;
        this.set_position(0, 0);
        this.set_size(mon.width, mon.height);

        this._backdrop.set_position(mon.x, mon.y);
        this._backdrop.set_size(mon.width, mon.height);
        this._backdrop.visible = true;

        const x = mon.x + Math.round((mon.width - DIALOG_WIDTH) / 2);
        const y = mon.y + Math.round(mon.height * 0.19);

        this._box.set_position(x, y);
        this._box.set_size(DIALOG_WIDTH, targetHeight);
        this._box.set_pivot_point(0.5, 0.5);
        this._box.translation_x = 0;
        this._box.translation_y = -6;
        this._box.scale_x = 1.04;
        this._box.scale_y = 1.04;
        this._box.opacity = 0;

        if (isExpandedMode) {
            this._mode = initialMode;
            this._buttonsCollapsed = true;
            this._isCollapsing = false;

            try { this._searchPill.remove_all_transitions(); } catch (_) {}
            this._searchPill.set_size(DIALOG_WIDTH, PILL_HEIGHT);
            this._searchPill.width = DIALOG_WIDTH;
            this._searchPill.scale_x = 1.0;
            this._searchPill.scale_y = 1.0;
            this._searchPill.translation_x = 0;
            this._searchPill.translation_y = 0;
            this._searchPill.opacity = 255;
            this._searchPill.set_style(PILL_EXPANDED_STYLE);
            this._topRow.set_style('height: 54px; min-height: 54px;');

            try { this._buttonsBox.remove_all_transitions(); } catch (_) {}
            this._buttonsBox.visible = false;
            this._buttonsBox.opacity = 0;

            this._searchIcon.translation_y = 0;
            this._entry.translation_y = 0;
            this._optionsBtn.translation_y = 0;
            this._optionsBtn.visible = true;

            this._searchView.visible = false;
            this._filesView.visible = (initialMode === 'files');
            this._appsView.visible = (initialMode === 'apps');
            this._clipboardView.visible = (initialMode === 'clipboard');

            if (!this._appsGIcon) {
                this._appsGIcon = new Gio.FileIcon({ file: Gio.File.new_for_path(`${ICONS_DIR}/mac-spotlight-apps.svg`) });
                this._clipboardGIcon = new Gio.FileIcon({ file: Gio.File.new_for_path(`${ICONS_DIR}/mac-spotlight-clipboard.svg`) });
                this._filesGIcon = new Gio.FileIcon({ file: Gio.File.new_for_path(`${ICONS_DIR}/mac-spotlight-files.svg`) });
                try {
                    Shell.AppSystem.get_default().connect('installed-changed', () => {
                        this._appsButtonsBuilt = false;
                        this._appsDefaultLoaded = false;
                    });
                } catch (_) {}
            }

            if (initialMode === 'apps') {
                this._searchIcon.set_gicon(this._appsGIcon);
                this._searchIcon.icon_size = 26;
                this._searchIcon.set_style('color: rgba(255, 255, 255, 0.85); margin-left: 0px; margin-right: 14px;');
                this._entry.hint_text = t('applications', 'Програми');
                this._selectedAppsCategory = null;
                if (!this._appsButtonsBuilt) {
                    this._buildAppsCategoryButtons();
                    this._appsButtonsBuilt = true;
                }
                this._loadAppsView();
                try {
                    const vAdj = this._appsScrollView?.get_vadjustment?.() || this._appsScrollView?.vadjustment;
                    if (vAdj) vAdj.set_value(0);
                } catch (_) {}
                try {
                    const hAdj = this._appsCategoryScrollView?.get_hadjustment?.() || this._appsCategoryScrollView?.hadjustment;
                    if (hAdj) hAdj.set_value(0);
                } catch (_) {}
            } else if (initialMode === 'clipboard') {
                this._searchIcon.set_gicon(this._clipboardGIcon);
                this._searchIcon.icon_size = 20;
                this._searchIcon.set_style('color: rgba(255, 255, 255, 0.85); margin-left: 0px; margin-right: 14px;');
                this._entry.hint_text = t('search_clipboard', 'Пошук у буфері');
                this._loadClipboardView();
            } else if (initialMode === 'files') {
                this._searchIcon.set_gicon(this._filesGIcon);
                this._searchIcon.icon_size = 20;
                this._searchIcon.set_style('color: rgba(255, 255, 255, 0.85); margin-left: 0px; margin-right: 14px;');
                this._updateFilesHintText();
                this._loadFilesView();
            }

            this._resultsWrapper.visible = true;
            this._resultsWrapper.opacity = 255;
            this._resultsWrapper.translation_y = 0;
        } else {
            this._mode = 'search';
            this._buttonsCollapsed = false;
            this._isCollapsing = false;

            try { this._searchPill.remove_all_transitions(); } catch (_) {}
            this._searchPill.set_size(COLLAPSED_PILL_WIDTH, PILL_HEIGHT);
            this._searchPill.width = COLLAPSED_PILL_WIDTH;
            this._searchPill.scale_x = 1.0;
            this._searchPill.scale_y = 1.0;
            this._searchPill.translation_x = 0;
            this._searchPill.translation_y = 0;
            this._searchPill.opacity = 255;
            this._searchPill.set_style(PILL_COLLAPSED_STYLE);
            this._topRow.set_style('height: 54px; min-height: 54px;');
            this._searchPillPrepped = true;

            try { this._buttonsBox.remove_all_transitions(); } catch (_) {}
            this._buttonsBox.set_style('margin-left: 16px; width: 192px; min-width: 192px; height: 54px; padding-right: 8px;');
            this._buttonsBox.visible = true;
            this._buttonsBox.opacity = 255;
            this._buttonsBox.scale_x = 1.0;
            this._buttonsBox.scale_y = 1.0;
            this._buttonsBox.translation_x = 0;
            this._buttonsBox.translation_y = 0;

            this._box.set_style(SPOTLIGHT_GLASS_STYLE);
            this._box._isUsingFallback = false;

            for (const btn of [this._btnApps, this._btnFiles, this._btnClipboard]) {
                if (btn) {
                    try { btn.remove_all_transitions(); } catch (_) {}
                    btn.scale_x = 1.0;
                    btn.scale_y = 1.0;
                    btn.translation_x = 0;
                    btn.translation_y = 0;
                    btn.opacity = 255;
                }
            }

            this._searchIcon.set_gicon(null);
            this._searchIcon.icon_name = 'system-search-symbolic';
            this._searchIcon.translation_y = 0;
            this._entry.translation_y = 0;
            this._optionsBtn.translation_y = 0;
            this._optionsBtn.visible = false;

            this._resultsWrapper.visible = false;
            this._resultsWrapper.opacity = 0;
            this._searchView.visible = true;
            this._filesView.visible = false;
            this._appsView.visible = false;
            this._clipboardView.visible = false;

            this._entry.text = '';
        this._updateAppsAutocomplete([], '');
            this._entry.hint_text = t('spotlight_search', 'Пошук Spotlight');
            this._lastQuery = '';
            this._resultsBox.destroy_all_children();
            this._resultButtons = [];
            this._selectedIndex = -1;
        }

        if (!this.get_parent()) {
            Main.layoutManager.uiGroup.add_child(this);
        }
        this.visible = true;

        if (_isGlassAlive(this._glass)) {
            try {
                this._glass.remove_all_transitions();
                this._glass.set_pivot_point(0, 0);
                this._glass.scale_x = 1.0;
                this._glass.scale_y = 1.0;
                this._glass.translation_x = 0;
                this._glass.translation_y = 0;
                if (this._glass.get_parent() !== Main.layoutManager.uiGroup) {
                    Main.layoutManager.uiGroup.insert_child_below(this._glass, this);
                }
                Main.layoutManager.uiGroup.set_child_above_sibling(this._glass, null);
                Main.layoutManager.uiGroup.set_child_above_sibling(this, this._glass);
                this._glass.show();
                this._glass.opacity = 0;
                this._glass.set_position(mon.x, mon.y);
                this._glass.set_size(mon.width, mon.height);
                this._setGlassResolution(mon);
                this._applyGlassUniforms();
                this._lastGeometryKey = null;
                this._syncGlass();
                this._glass._backdropLocked = false;
                try {
                    this._glass.forceRefresh?.(1);
                    this._glass.wakeFrameSync?.();
                } catch (_) {}
            } catch (err) {
                this._glass = null;
                this._glassResolutionKey = null;
                this._initGlassPromise = this._initGlass();
                Main.layoutManager.uiGroup.set_child_above_sibling(this, null);
            }
        } else {
            this._glass = null;
            this._glassResolutionKey = null;
            this._initGlassPromise = this._initGlass();
            Main.layoutManager.uiGroup.set_child_above_sibling(this, null);
            if (this._initGlassPromise) {
                this._initGlassPromise.then(() => {
                    if (!this._isOpen || !_isGlassAlive(this._glass)) return;
                    if (this._glass.get_parent() !== Main.layoutManager.uiGroup) {
                        Main.layoutManager.uiGroup.insert_child_below(this._glass, this);
                    }
                    Main.layoutManager.uiGroup.set_child_above_sibling(this._glass, null);
                    Main.layoutManager.uiGroup.set_child_above_sibling(this, this._glass);
                    this._glass.show();
                    this._glass.set_position(mon.x, mon.y);
                    this._glass.set_size(mon.width, mon.height);
                    this._setGlassResolution(mon);
                    this._applyGlassUniforms();
                    this._lastGeometryKey = null;
                    this._syncGlass();
                }).catch(() => {});
            }
        }

        try {
            this._modalGrab = Main.pushModal(this, { actionMode: Shell.ActionMode.ALL });
        } catch (_) {
            try {
                if (global.stage.grab) {
                    this._modalGrab = global.stage.grab(this);
                }
            } catch (_) {}
        }

        this._entry.grab_key_focus();
        try {
            if (this._entry?.clutter_text?.set_cursor_color) {
                this._entry.clutter_text.set_cursor_color(new Clutter.Color({ red: 255, green: 255, blue: 255, alpha: 255 }));
            }
        } catch (_) {}

        if (!this._stageSignalId) {
            this._stageSignalId = global.stage.connect('before-update', () => {
                if (!this._isOpen && !this._isClosing)
                    return;
                const animating = Boolean(
                    !this._isClosing && (
                        this._isCollapsing ||
                        this._box?.get_transition('scale-x') ||
                        this._box?.get_transition('height') ||
                        this._searchPill?.get_transition('width')
                    )
                );
                if (animating || !this._lastGeometryKey) {
                    this._syncGlass();
                }
            });
        }

        const ANIM_DURATION = 240;
        const ANIM_MODE = Clutter.AnimationMode.EASE_OUT_CUBIC;

        const startSpotlightReveal = () => {
            if (!this._isOpen || this._isClosing)
                return GLib.SOURCE_REMOVE;
            this._box.ease({
                opacity: 255,
                translation_x: 0,
                translation_y: 0,
                scale_x: 1.0,
                scale_y: 1.0,
                duration: ANIM_DURATION,
                mode: ANIM_MODE,
                onComplete: () => {
                    this._box.translation_x = 0;
                    this._box.translation_y = 0;
                    this._box.scale_x = 1.0;
                    this._box.scale_y = 1.0;
                    if (_isGlassAlive(this._glass)) {
                        this._glass.translation_x = 0;
                        this._glass.translation_y = 0;
                        this._glass.scale_x = 1.0;
                        this._glass.scale_y = 1.0;
                        this._glass.opacity = 255;
                        this._glass._backdropLocked = false;
                        try { this._glass.forceRefresh?.(1); } catch (_) {}
                    }
                    this._lastGeometryKey = null;
                    this._syncGlass();
                },
            });

            if (_isGlassAlive(this._glass)) {
                this._glass.ease({
                    opacity: 255,
                    duration: ANIM_DURATION,
                    mode: ANIM_MODE,
                });
            }
            return GLib.SOURCE_REMOVE;
        };

        // The first frame loads the icons and can take longer than the whole
        // movement: paint it unseen and start the clock afterwards
        this._box.opacity = 1;
        let framesLeft = 12;
        let lastFrame = 0;
        const updateId = global.stage.connect('before-update', () => {
            const now = GLib.get_monotonic_time();
            if (now - lastFrame < 5000)
                return; // the other monitor's half of the same frame
            const steady = lastFrame && now - lastFrame < 30000;
            lastFrame = now;
            if (!steady && --framesLeft > 0) {
                this._box.queue_redraw();
                return;
            }
            global.stage.disconnect(updateId);
            startSpotlightReveal();
        });
        this._box.queue_redraw();
    }

    close(immediate = false) {
        if (!this._isOpen && !this._isClosing) return;
        if (this._entry?.text?.trim() || this._selectedAppsCategory) {
            this._appsDefaultLoaded = false;
        }
        try { globalThis.MacAnimationCache?.beginUiCapture?.('spotlight-close'); } catch (_) {}
        this._isOpen = false;
        this._hasArrowNavigatedApps = false;
        this._isKeyboardNavigating = false;
        try { this._appsCategoryScrollView?._stopInertiaPhysics?.(); } catch (_) {}
        try { this._appsScrollView?._stopInertiaPhysics?.(); } catch (_) {}
        try { this._clearAutocompleteDisplay?.(); } catch (_) {}

        _saveMorphFrom('spotlight', this);

        if (this._modalGrab) {
            try { Main.popModal(this._modalGrab); } catch (_) {
                try { this._modalGrab.dismiss?.(); } catch (_) {}
            }
            this._modalGrab = null;
        } else {
            try { Main.popModal(this); } catch (_) {}
        }

        const hideGlass = () => {
            try {
                if (this._box && !this._box._isUsingFallback) {
                    this._box.set_style(this._getFallbackStyle());
                    this._box._isUsingFallback = true;
                }
                if (_isGlassAlive(this._glass)) {
                    this._glass.remove_all_transitions();
                    this._glass.scale_x = 1.0;
                    this._glass.scale_y = 1.0;
                    this._glass.translation_x = 0;
                    this._glass.translation_y = 0;
                    this._glass.opacity = 0;
                    this._glass.visible = false;
                    this._glass.hide();
                    this._glass._backdropLocked = false;
                }
            } catch (_) {}
        };

        if (immediate) {
            if (this._stageSignalId) {
                try { global.stage.disconnect(this._stageSignalId); } catch (_) {}
                this._stageSignalId = 0;
            }
            this._cancelSyncLoop();
            this._isClosing = false;
            this._isCollapsing = false;
            this._buttonsCollapsed = false;
            this._lastGeometryKey = null;
            hideGlass();
            this._box.remove_all_transitions();
            this._resultsWrapper.remove_all_transitions();
            this._box.opacity = 0;
            this._box.translation_x = 0;
            this._box.translation_y = 0;
            this._box.scale_x = 1.0;
            this._box.scale_y = 1.0;
            try { this._searchPill.remove_all_transitions(); } catch (_) {}
            this._searchPill.scale_x = 1.0;
            this._searchPill.scale_y = 1.0;
            this._searchPill.translation_x = 0;
            this._searchPill.translation_y = 0;
            this._searchPill.opacity = 255;
            try { this._buttonsBox.remove_all_transitions(); } catch (_) {}
            this._buttonsBox.scale_x = 1.0;
            this._buttonsBox.scale_y = 1.0;
            this._buttonsBox.translation_x = 0;
            this._buttonsBox.translation_y = 0;
            this._buttonsBox.opacity = 255;
            this._buttonsBox.visible = true;
            for (const btn of [this._btnApps, this._btnFiles, this._btnClipboard]) {
                if (btn) {
                    try { btn.remove_all_transitions(); } catch (_) {}
                    btn.scale_x = 1.0;
                    btn.scale_y = 1.0;
                    btn.translation_x = 0;
                    btn.translation_y = 0;
                    btn.opacity = 255;
                }
            }
            this.visible = false;
            this._backdrop.visible = false;
            this._entry.text = '';
        this._updateAppsAutocomplete([], '');
            this._resultsWrapper.visible = false;
            this._resultsBox.destroy_all_children();
            this._resultButtons = [];
            this._box.set_size(DIALOG_WIDTH, PILL_HEIGHT);
            try {
                const vAdj = this._appsScrollView?.get_vadjustment?.() || this._appsScrollView?.vadjustment;
                if (vAdj) vAdj.set_value(0);
            } catch (_) {}
            try {
                const hAdj = this._appsCategoryScrollView?.get_hadjustment?.() || this._appsCategoryScrollView?.hadjustment;
                if (hAdj) hAdj.set_value(0);
            } catch (_) {}
            return;
        }

        this._isClosing = true;
        this._isCollapsing = false;
        this._backdrop.visible = false;

        const CLOSE_DURATION = 200;
        const CLOSE_MODE = Clutter.AnimationMode.EASE_OUT_CUBIC;


        try { this._searchPill.remove_all_transitions(); } catch (_) {}
        this._searchPill.ease({
            opacity: 0,
            duration: CLOSE_DURATION,
            mode: CLOSE_MODE,
        });

        if (this._buttonsBox.visible) {
            try { this._buttonsBox.remove_all_transitions(); } catch (_) {}
            this._buttonsBox.ease({
                opacity: 0,
                duration: CLOSE_DURATION,
                mode: CLOSE_MODE,
            });
        }

        if (this._resultsWrapper.visible) {
            try { this._resultsWrapper.remove_all_transitions(); } catch (_) {}
            this._resultsWrapper.ease({
                opacity: 0,
                duration: CLOSE_DURATION,
                mode: CLOSE_MODE,
            });
        }

        this._box.ease({
            opacity: 0,
            scale_x: 1.04,
            scale_y: 1.04,
            translation_y: -6,
            duration: CLOSE_DURATION,
            mode: CLOSE_MODE,
            onComplete: () => {
                if (this._isOpen) return;
                if (this._stageSignalId) {
                    try { global.stage.disconnect(this._stageSignalId); } catch (_) {}
                    this._stageSignalId = 0;
                }
                this._cancelSyncLoop();
                this._isClosing = false;
                this._isCollapsing = false;
                this._buttonsCollapsed = false;
                this._lastGeometryKey = null;
                hideGlass();
                this.visible = false;
                GLib.idle_add(GLib.PRIORITY_LOW, () => {
                    if (this._destroyed || this._isOpen)
                        return GLib.SOURCE_REMOVE;
                    this._entry.text = '';
                    this._updateAppsAutocomplete([], '');
                    this._resultsWrapper.visible = false;
                    this._resultsWrapper.opacity = 0;
                    this._resultsBox.destroy_all_children();
                    this._resultButtons = [];
                    this._box.set_size(DIALOG_WIDTH, PILL_HEIGHT);
                    try {
                        const vAdj = this._appsScrollView?.get_vadjustment?.() || this._appsScrollView?.vadjustment;
                        if (vAdj) vAdj.set_value(0);
                    } catch (_) {}
                    try {
                        const hAdj = this._appsCategoryScrollView?.get_hadjustment?.() || this._appsCategoryScrollView?.hadjustment;
                        if (hAdj) hAdj.set_value(0);
                    } catch (_) {}
                    this._box.translation_x = 0;
                    this._box.translation_y = 0;
                    this._box.scale_x = 1.0;
                    this._box.scale_y = 1.0;
                    this._box.set_style(SPOTLIGHT_GLASS_STYLE);
                    this._box._isUsingFallback = false;
                    try { this._searchPill.remove_all_transitions(); } catch (_) {}
                    this._searchPill.opacity = 255;
                    this._searchPill.scale_x = 1.0;
                    this._searchPill.scale_y = 1.0;
                    this._searchPill.translation_x = 0;
                    this._searchPill.translation_y = 0;
                    this._searchPill.set_size(COLLAPSED_PILL_WIDTH, PILL_HEIGHT);
                    this._searchPill.width = COLLAPSED_PILL_WIDTH;
                    this._searchPill.set_style(PILL_COLLAPSED_STYLE);
                    try { this._buttonsBox.remove_all_transitions(); } catch (_) {}
                    this._buttonsBox.opacity = 255;
                    this._buttonsBox.visible = true;
                    this._buttonsBox.scale_x = 1.0;
                    this._buttonsBox.scale_y = 1.0;
                    this._buttonsBox.translation_x = 0;
                    this._buttonsBox.translation_y = 0;
                    for (const btn of [this._btnApps, this._btnFiles, this._btnClipboard]) {
                        if (btn) {
                            try { btn.remove_all_transitions(); } catch (_) {}
                            btn.scale_x = 1.0;
                            btn.scale_y = 1.0;
                            btn.translation_x = 0;
                            btn.translation_y = 0;
                            btn.opacity = 255;
                        }
                    }
                    return GLib.SOURCE_REMOVE;
                });
            },
        });

        if (_isGlassAlive(this._glass)) {
            this._glass.ease({
                opacity: 0,
                duration: CLOSE_DURATION,
                mode: CLOSE_MODE,
            });
        }
    }

    toggle() {
        if (this._isOpen)
            this.close();
        else
            this.open();
    }

    _scheduleSearch() {
        if (this._debounceId) {
            GLib.source_remove(this._debounceId);
            this._debounceId = 0;
        }
        this._debounceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SEARCH_DEBOUNCE_MS, () => {
            this._debounceId = 0;
            this._performSearch();
            return GLib.SOURCE_REMOVE;
        });
    }

    _performSearch() {
        const raw = this._entry.get_text();
        const query = raw.trim();
        this._lastQuery = query;

        if (this._mode === 'files') {
            this._loadFilesView(query);
            return;
        }
        if (this._mode === 'apps') {
            this._loadAppsView(query);
            return;
        }
        if (this._mode === 'clipboard') {
            this._loadClipboardView(query);
            return;
        }


        if (query.length === 0) {
            this._uncollapseButtonsAndContractPill();
            return;
        }

        if (!this._buttonsCollapsed) {
            this._collapseButtonsAndExpandPill();
        }


        const results = [];
        if (query.startsWith('~') || query.startsWith('/')) {
            results.push(...this._searchDirectory(query));
        }
        results.push(...this._searchApps(query));
        results.push(...this._searchSettings(query));
        results.push(...this._searchRecent(query));

        const fallbacks = [
            {
                type: 'fallback-nautilus',
                title: t('search_in_nautilus', 'Шукати в Nautilus'),
                subtitle: tf('find_in_file_manager', { query }, `Знайти «${query}» у файловому менеджері`),
                iconName: 'org.gnome.Nautilus',
                query,
            },
            {
                type: 'fallback-web',
                title: t('search_the_web', 'Шукати в інтернеті'),
                subtitle: tf('find_via_google', { query }, `Google: «${query}»`),
                iconName: 'web-browser',
                query,
            },
            {
                type: 'fallback-gemini',
                title: t('ask_gemini', 'Запит у Gemini'),
                subtitle: tf('ask_ai_about', { query }, `Запитати штучний інтелект про «${query}»`),
                iconName: 'star-new-symbolic',
                query,
            },
        ];

        let finalItems = [];
        if (results.length > 0) {
            finalItems = results.slice(0, 6).concat(fallbacks);
        } else {
            finalItems = fallbacks;
        }

        this._renderResults(finalItems);
    }

    _searchApps(query) {
        const q = query.toLowerCase().trim();
        if (!q) return [];
        const apps = this._getAllApps();
        const hits = [];

        for (const app of apps) {
            const name = app.get_name() || '';
            const desc = app.get_description() || '';
            const id = app.get_id() || '';
            const appInfo = app.get_app_info ? app.get_app_info() : null;
            const exec = appInfo?.get_executable?.() || '';
            const keywords = (appInfo?.get_keywords?.() || []).join(' ');
            const text = `${name} ${desc} ${id} ${exec} ${keywords}`.toLowerCase();

            let score = 99;
            const nameLower = name.toLowerCase();
            const idLower = id.toLowerCase();
            const execLower = exec.toLowerCase();

            if (nameLower === q || idLower === q) {
                score = 1;
            } else if (nameLower.startsWith(q) || idLower.startsWith(q) || execLower.startsWith(q)) {
                score = 2;
            } else if (text.includes(q)) {
                score = 3;
            }

            if (score < 99) {
                hits.push({
                    type: 'app',
                    title: name,
                    subtitle: desc || id,
                    app,
                    id,
                    score,
                    category: t('category_app', 'Програма'),
                });
            }
        }
        const recentList = loadLaunchpadRecents();
        const recentRank = new Map(recentList.map((id, idx) => [id, idx]));
        return hits.sort((a, b) => {
            const ra = recentRank.has(a.id) ? recentRank.get(a.id) : -1;
            const rb = recentRank.has(b.id) ? recentRank.get(b.id) : -1;
            if (ra >= 0 && rb >= 0) return ra - rb;
            if (ra >= 0) return -1;
            if (rb >= 0) return 1;
            if (a.score !== b.score) return a.score - b.score;
            return a.title.localeCompare(b.title);
        });
    }

    _searchSettings(query) {
        const q = query.toLowerCase();
        const hits = [];

        for (const p of SETTINGS_PANELS) {
            const title = t(p.key, p.fallback);
            let score = 99;
            if (title.toLowerCase().startsWith(q)) score = 1;
            else if (p.match.some(m => m.includes(q) || q.includes(m))) score = 2;

            if (score < 99) {
                hits.push({
                    type: 'setting',
                    title,
                    subtitle: t('settings', 'Параметри системи'),
                    panel: p.panel,
                    iconName: 'preferences-system-symbolic',
                    score,
                    category: t('category_setting', 'Параметри'),
                });
            }
        }
        return hits.sort((a, b) => a.score - b.score);
    }

    _searchRecent(query) {
        const q = query.toLowerCase();
        const allFiles = this._getAllRecentFiles();
        const hits = [];

        for (const item of allFiles) {
            if (item.name.toLowerCase().includes(q) || item.path.toLowerCase().includes(q)) {
                hits.push({
                    type: 'file',
                    title: item.name,
                    subtitle: item.path,
                    uri: item.uri,
                    category: t('category_file', 'Файл'),
                });
                if (hits.length >= 5) break;
            }
        }
        return hits;
    }

    _searchDirectory(query) {
        const hits = [];
        try {
            let expandedPath = query;
            if (expandedPath.startsWith('~')) {
                expandedPath = GLib.get_home_dir() + expandedPath.slice(1);
            }
            const lastSlash = expandedPath.lastIndexOf('/');
            const dirPath = lastSlash === 0 ? '/' : (lastSlash > 0 ? expandedPath.slice(0, lastSlash) : expandedPath);
            const prefix = lastSlash >= 0 ? expandedPath.slice(lastSlash + 1).toLowerCase() : '';

            if (GLib.file_test(dirPath, GLib.FileTest.IS_DIR)) {
                const dir = Gio.File.new_for_path(dirPath);
                const enumerator = dir.enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NONE, null);
                let info;
                while ((info = enumerator.next_file(null)) !== null && hits.length < 10) {
                    const name = info.get_name();
                    if (!prefix || name.toLowerCase().startsWith(prefix)) {
                        const isDir = info.get_file_type() === Gio.FileType.DIRECTORY;
                        const fullPath = GLib.build_filenamev([dirPath, name]);
                        hits.push({
                            type: 'dir-item',
                            title: name,
                            subtitle: fullPath,
                            path: fullPath,
                            isDir,
                            iconName: isDir ? 'folder' : 'text-x-generic',
                            category: isDir ? t('folder', 'Папка') : t('file', 'Файл'),
                        });
                    }
                }
            }
        } catch (_) {}
        return hits;
    }

    _renderResults(items) {
        this._resultsBox.destroy_all_children();
        this._resultButtons = [];
        this._selectedIndex = -1;

        if (!items || items.length === 0) {
            this._resultsWrapper.ease({
                opacity: 0,
                translation_y: 6,
                duration: 120,
                mode: Clutter.AnimationMode.EASE_IN_QUAD,
                onComplete: () => {
                    this._resultsWrapper.visible = false;
                },
            });
            springTo(this._box, {
                height: EXP_PILL_HEIGHT,
                onComplete: () => {
                    this._lastGeometryKey = null;
                    this._syncGlass();
                },
            }, PANEL);
            return;
        }

        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            const btn = new St.Button({
                style_class: 'mac-spotlight-item',
                style: 'padding: 8px 12px; margin: 2px 4px; border-radius: 10px;',
                reactive: true,
                can_focus: true,
                track_hover: true,
                x_expand: true,
            });

            const row = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            btn.set_child(row);


            const iconSlot = new St.Widget({
                style_class: 'mac-spotlight-icon-slot',
                layout_manager: new Clutter.BinLayout(),
                width: 36,
                height: 36,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                style: 'margin-right: 12px;',
            });

            let iconActor;
            if (item.type === 'app' && item.app) {
                iconActor = createSmoothAppIcon(item.app, 32);
            } else if (item.iconName) {
                iconActor = new St.Icon({
                    icon_name: item.iconName,
                    icon_size: 32,
                    style: item.type === 'fallback-gemini' ? 'color: #388bfd;' : 'color: rgba(255, 255, 255, 0.90);',
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                iconActor.set_size(32, 32);
                applyActorSmoothing(iconActor);
            } else {
                iconActor = new St.Icon({
                    icon_name: 'text-x-generic',
                    icon_size: 32,
                    style: 'color: rgba(255, 255, 255, 0.90);',
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                iconActor.set_size(32, 32);
            }
            iconActor.x_align = Clutter.ActorAlign.CENTER;
            iconActor.y_align = Clutter.ActorAlign.CENTER;
            iconSlot.add_child(iconActor);
            row.add_child(iconSlot);


            const textBox = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            row.add_child(textBox);

            const titleLbl = new St.Label({
                text: item.title,
                style_class: 'mac-spotlight-item-title',
                style: 'font-size: 14px; font-weight: 600; color: #ffffff !important; text-shadow: 0 1px 1px rgba(0, 0, 0, 0.20);',
                x_align: Clutter.ActorAlign.START,
            });
            textBox.add_child(titleLbl);

            if (item.subtitle) {
                const subLbl = new St.Label({
                    text: item.subtitle,
                    style_class: 'mac-spotlight-item-subtitle',
                    style: 'font-size: 11px; color: rgba(255, 255, 255, 0.85) !important; text-shadow: 0 1px 1px rgba(0, 0, 0, 0.15);',
                    x_align: Clutter.ActorAlign.START,
                });
                textBox.add_child(subLbl);
            }


            if (item.category) {
                const badge = new St.Label({
                    text: item.category,
                    style_class: 'mac-spotlight-item-badge',
                    style: 'font-size: 11px; font-weight: 500; color: #ffffff !important; padding: 2px 8px; border-radius: 6px; background-color: rgba(255, 255, 255, 0.15); margin-left: 8px;',
                    y_align: Clutter.ActorAlign.CENTER,
                });
                row.add_child(badge);
            }

            btn.itemData = item;
            if (item.type === 'app' && item.app) {
                btn._delegate = {
                    app: item.app,
                    getDragActor: () => {
                        return createSmoothAppIcon(item.app, 48);
                    },
                    getDragActorSource: () => btn,
                };
                const draggable = DND.makeDraggable(btn, {
                    restoreOnSuccess: false,
                    dragActorOpacity: 255,
                });
                draggable.connect('drag-begin', () => {
                    this.close();
                });
            }
            btn.connect('clicked', () => {
                this._activate(item);
            });
            btn.connect('notify::hover', () => {
                if (btn.hover && this._mouseMoved && this._selectedIndex !== i) {
                    this._setSelectedIndex(i, false);
                }
            });
            btn.connect('motion-event', (_actor, event) => {
                if (!this._mouseMoved) {
                    const [x, y] = event.get_coords();
                    if (Math.abs(x - this._initialPointerX) > 2 || Math.abs(y - this._initialPointerY) > 2) {
                        this._mouseMoved = true;
                    }
                }
                if (this._mouseMoved && this._selectedIndex !== i) {
                    this._setSelectedIndex(i, false);
                }
                return Clutter.EVENT_PROPAGATE;
            });

            this._resultButtons.push(btn);
            this._resultsBox.add_child(btn);
        }

        const visibleCount = Math.min(items.length, 8);
        const targetHeight = EXP_PILL_HEIGHT + 12 + visibleCount * 48;
        this._expandToHeight(targetHeight);

        this._resetPointerTracking();
        this._setSelectedIndex(0);
    }

    _ensureScrollVisible(scrollView, itemActor) {
        if (!scrollView || !itemActor) return;
        const doScroll = () => {
            try {
                const vAdj = scrollView.get_vadjustment?.() || scrollView.vadjustment;
                const content = scrollView.get_child?.();
                if (!vAdj || !content) return;
                const page = vAdj.page_size;
                const upper = vAdj.upper;
                if (!(page > 0) || !(upper > page)) return;
                let target = itemActor;
                while (target && target.get_parent?.() !== content) {
                    target = target.get_parent?.();
                }
                const box = (target || itemActor).get_allocation_box?.();
                if (!box) return;
                const y1 = box.y1;
                const y2 = box.y2;
                const cur = vAdj.value;
                const pad = 6;
                if (y1 < cur + pad) {
                    vAdj.set_value(Math.max(0, y1 - pad));
                } else if (y2 > cur + page - pad) {
                    vAdj.set_value(Math.min(Math.max(0, upper - page), y2 - page + pad));
                }
            } catch (_) {}
        };
        doScroll();
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            doScroll();
            return GLib.SOURCE_REMOVE;
        });
    }

    _setSelectedIndex(index, fromKeyboard = false) {
        if (this._selectedIndex === index && !fromKeyboard)
            return;
        if (this._selectedIndex >= 0 && this._resultButtons[this._selectedIndex]) {
            this._resultButtons[this._selectedIndex].remove_style_class_name('selected');
            this._resultButtons[this._selectedIndex].set_style(
                'padding: 8px 12px; margin: 2px 4px; border-radius: 10px; background-color: transparent;'
            );
        }

        this._selectedIndex = index;
        if (this._selectedIndex >= 0 && this._resultButtons[this._selectedIndex]) {
            const btn = this._resultButtons[this._selectedIndex];
            btn.add_style_class_name('selected');
            btn.set_style(
                'padding: 8px 12px; margin: 2px 4px; border-radius: 10px; background-color: rgba(255, 255, 255, 0.16);'
            );
            if (fromKeyboard)
                this._ensureScrollVisible(this._scrollView, btn);

            if (this._mode === 'search' && btn.itemData) {
                this._updateSearchResultDisplay(btn.itemData);
            }
        }
    }

    _moveSelection(delta) {
        if (this._resultButtons.length === 0) return;
        this._resetPointerTracking();
        let next = this._selectedIndex + delta;
        if (next < 0) next = this._resultButtons.length - 1;
        if (next >= this._resultButtons.length) next = 0;
        this._setSelectedIndex(next, true);
    }

    _activateCurrent() {
        let idx = this._selectedIndex;
        if (idx < 0 && this._resultButtons.length > 0) idx = 0;
        if (idx >= 0 && this._resultButtons[idx]) {
            this._activate(this._resultButtons[idx].itemData);
        }
    }

    _activate(item) {
        if (!item) return;
        this.close();

        switch (item.type) {
            case 'app':
                if (item.app) {
                    try {
                        let shellApp = item.app;
                        if (shellApp && typeof shellApp.activate !== 'function' && typeof shellApp.get_id === 'function') {
                            const id = shellApp.get_id();
                            if (id) {
                                shellApp = Shell.AppSystem.get_default().lookup_app(id);
                            }
                        }
                        if (typeof shellApp?.activate === 'function') {
                            recordLaunchpadApp(shellApp);
                            this._appsDefaultLoaded = false;
                            shellApp.activate();
                        } else if (typeof shellApp?.open_new_window === 'function') {
                            recordLaunchpadApp(shellApp);
                            this._appsDefaultLoaded = false;
                            shellApp.open_new_window(-1);
                        } else if (typeof item.app?.launch === 'function') {
                            recordLaunchpadApp(item.app);
                            this._appsDefaultLoaded = false;
                            item.app.launch([], null);
                        } else {
                            const appInfo = item.app?.get_app_info?.() || item.app;
                            if (typeof appInfo?.launch === 'function') {
                                recordLaunchpadApp(item.app);
                                this._appsDefaultLoaded = false;
                                appInfo.launch([], null);
                            }
                        }
                    } catch (e) {
                        try {
                            const appInfo = item.app.get_app_info?.() || item.app;
                            if (typeof appInfo?.launch === 'function') {
                                appInfo.launch([], null);
                            }
                        } catch (_) {}
                    }
                }
                break;
            case 'setting':
                if (item.panel) Util.spawn(['gnome-control-center', item.panel]);
                break;
            case 'file':
                if (item.uri) openFileDirectly(item.uri);
                break;
            case 'dir-item':
                if (item.path) {
                    if (item.isDir) {
                        Util.spawn(['nautilus', item.path]);
                    } else {
                        openFileDirectly(`file://${encodeURI(item.path)}`);
                    }
                }
                break;
            case 'fallback-nautilus':
                Util.spawn(['nautilus', '--search', item.query]);
                break;
            case 'fallback-web':
                Util.spawn(['xdg-open', `https://www.google.com/search?q=${encodeURIComponent(item.query)}`]);
                break;
            case 'fallback-gemini':
                Util.spawn(['xdg-open', `https://gemini.google.com/app?q=${encodeURIComponent(item.query)}`]);
                break;
        }
    }




    _getAllRecentFiles() {
        const now = Date.now();
        if (this._cachedRecentFiles && this._cachedRecentFilesTime && (now - this._cachedRecentFilesTime < 15000)) {
            return this._cachedRecentFiles;
        }

        const files = [];
        const seen = new Set();


        try {
            if (GLib.file_test(RECENT_ITEMS_FILE, GLib.FileTest.EXISTS)) {
                const [ok, bytes] = GLib.file_get_contents(RECENT_ITEMS_FILE);
                if (ok) {
                    const xml = new TextDecoder('utf-8').decode(bytes);
                    const matches = [...xml.matchAll(/<bookmark href="([^"]+)"[\s\S]*?(?:<title>([^<]*)<\/title>)?[\s\S]*?<\/bookmark>/g)];
                    let count = 0;
                    for (let i = matches.length - 1; i >= 0 && count < 50; i--) {
                        const m = matches[i];
                        const uri = m[1];
                        if (!uri || !uri.startsWith('file://')) continue;
                        const path = decodeURIComponent(uri.replace('file://', ''));
                        if (seen.has(path)) continue;
                        if (!GLib.file_test(path, GLib.FileTest.EXISTS)) continue;
                        seen.add(path);
                        count++;

                        let title = m[2];
                        if (!title) {
                            title = path.split('/').pop() || t('file', 'File');
                        }
                        const ext = path.split('.').pop().toLowerCase();
                        files.push({
                            name: title,
                            path,
                            uri,
                            ext,
                            category: getFileCategory(ext),
                            iconSvg: getDocSvgForExt(ext),
                        });
                    }
                }
            }
        } catch (_) {}


        const dirs = [
            GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD),
            GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOCUMENTS),
            GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES),
            GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DESKTOP),
        ].filter(Boolean);
        const picsDir = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES);
        if (picsDir) {
            dirs.push(GLib.build_filenamev([picsDir, 'Screenshots']));
            dirs.push(GLib.build_filenamev([picsDir, 'Знімки екрана']));
            dirs.push(GLib.build_filenamev([picsDir, 'Zrzuty ekranu']));
        }
        for (const d of dirs) {
            try {
                if (!GLib.file_test(d, GLib.FileTest.IS_DIR)) continue;
                const dir = Gio.File.new_for_path(d);
                const enumerator = dir.enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NONE, null);
                let info;
                let dirCount = 0;
                while ((info = enumerator.next_file(null)) !== null && dirCount < 15) {
                    if (info.get_file_type() !== Gio.FileType.REGULAR) continue;
                    const name = info.get_name();
                    if (name.startsWith('.')) continue;
                    const path = GLib.build_filenamev([d, name]);
                    if (seen.has(path)) continue;
                    seen.add(path);
                    dirCount++;
                    const ext = name.split('.').pop().toLowerCase();
                    files.push({
                        name,
                        path,
                        uri: `file://${encodeURI(path)}`,
                        ext,
                        category: getFileCategory(ext),
                        iconSvg: getDocSvgForExt(ext),
                    });
                }
            } catch (_) {}
        }

        this._cachedRecentFiles = files;
        this._cachedRecentFilesTime = now;
        return files;
    }

    _updateFilesHintText(count = this._lastFilesCount) {
        if (!this._entry) return;
        if (typeof count === 'number') {
            this._entry.hint_text = tf('files', { count }, `Файли (${count} шт.)`);
        } else {
            this._entry.hint_text = t('category_file', 'Файли');
        }
    }

    _loadFilesView(query = '') {
        this._filesContentBox.destroy_all_children();

        let allFiles = this._getAllRecentFiles();


        if (this._activeFilter) {
            allFiles = allFiles.filter(f => f.category === this._activeFilter);
        }


        if (query) {
            const q = query.toLowerCase();
            allFiles = allFiles.filter(f => f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q));
        }

        this._lastFilesCount = allFiles.length;
        if (this._mode === 'files') {
            this._updateFilesHintText(allFiles.length);
        }

        if (allFiles.length === 0) {
            const emptyLbl = new St.Label({
                text: t('no_files_found', 'Немає файлів'),
                style: 'font-size: 14px; color: rgba(255, 255, 255, 0.45); margin: 40px auto;',
                x_align: Clutter.ActorAlign.CENTER,
            });
            this._filesContentBox.add_child(emptyLbl);
            return;
        }


        const suggestions = allFiles.slice(0, 5);
        const suggTitle = new St.Label({
            text: t('suggestions', 'Пропозиції'),
            style: 'font-size: 13px; font-weight: 700; color: #ffffff !important; margin: 4px 6px 10px 6px; text-shadow: 0 1px 1px rgba(0, 0, 0, 0.20);',
            x_align: Clutter.ActorAlign.START,
        });
        this._filesContentBox.add_child(suggTitle);

        const suggRow = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            style: 'margin-bottom: 14px;',
        });
        this._filesContentBox.add_child(suggRow);

        for (const file of suggestions) {
            const card = this._createFileCard(file);
            suggRow.add_child(card);
        }


        const recents = allFiles.slice(5);
        if (recents.length > 0) {
            const recentTitle = new St.Label({
                text: t('recent', 'Недавні'),
                style: 'font-size: 13px; font-weight: 700; color: #ffffff !important; margin: 10px 6px 10px 6px; text-shadow: 0 1px 1px rgba(0, 0, 0, 0.20);',
                x_align: Clutter.ActorAlign.START,
            });
            this._filesContentBox.add_child(recentTitle);

            let currentRow = null;
            for (let i = 0; i < recents.length; i++) {
                if (i % 5 === 0) {
                    currentRow = new St.BoxLayout({
                        orientation: Clutter.Orientation.HORIZONTAL,
                        x_expand: true,
                        style: 'margin-bottom: 10px;',
                    });
                    this._filesContentBox.add_child(currentRow);
                }
                const card = this._createFileCard(recents[i]);
                currentRow.add_child(card);
            }
        }
    }

    _createFileCard(file) {
        const btn = new St.Button({
            style: 'width: 124px; min-width: 124px; padding: 8px 4px; border-radius: 12px; margin-right: 4px;',
            reactive: true,
            can_focus: true,
            track_hover: true,
        });

        const col = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        btn.set_child(col);


        const gfile = Gio.File.new_for_path(file.iconSvg);
        const icon = new St.Icon({
            gicon: new Gio.FileIcon({ file: gfile }),
            icon_size: 58,
            x_align: Clutter.ActorAlign.CENTER,
        });
        col.add_child(icon);


        const titleLbl = new St.Label({
            text: file.name,
            style: 'font-size: 11px; font-weight: 500; color: #ffffff !important; text-shadow: 0 1px 1px rgba(0, 0, 0, 0.20) !important; text-align: center; margin-top: 6px; max-width: 112px;',
            x_align: Clutter.ActorAlign.CENTER,
        });
        if (titleLbl.clutter_text) {
            titleLbl.clutter_text.set_line_wrap(true);
            titleLbl.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        }
        col.add_child(titleLbl);

        btn.connect('notify::hover', () => {
            if (btn.hover && this._mouseMoved) {
                btn.set_style('width: 124px; min-width: 124px; padding: 8px 4px; border-radius: 12px; margin-right: 4px; background-color: rgba(255, 255, 255, 0.12);');
            } else {
                btn.set_style('width: 124px; min-width: 124px; padding: 8px 4px; border-radius: 12px; margin-right: 4px; background-color: transparent;');
            }
        });
        btn.connect('motion-event', (_actor, event) => {
            if (!this._mouseMoved) {
                const [x, y] = event.get_coords();
                if (Math.abs(x - this._initialPointerX) > 2 || Math.abs(y - this._initialPointerY) > 2) {
                    this._mouseMoved = true;
                }
            }
            if (this._mouseMoved) {
                btn.set_style('width: 124px; min-width: 124px; padding: 8px 4px; border-radius: 12px; margin-right: 4px; background-color: rgba(255, 255, 255, 0.12);');
            }
            return Clutter.EVENT_PROPAGATE;
        });

        btn.connect('clicked', () => {
            this.close();
            openFileDirectly(file.uri);
        });

        return btn;
    }

    _clearAutocompleteDisplay() {
        this._firstRecommendedApp = null;
        if (this._ghostLabel) {
            this._ghostLabel.clutter_text.set_text('');
            this._ghostLabel.set_style(
                'font-size: 19px !important; font-weight: 500 !important; ' +
                'font-family: Inter, default, system-ui, sans-serif, BlinkMacSystemFont, "Default Display", sans-serif !important; ' +
                'color: #ffffff !important; padding: 0px !important; margin: 0px !important; ' +
                'background: none !important; border: none !important;'
            );
            this._ghostLabel.visible = false;
        }
        if (this._entryPillBox) {
            this._entryPillBox.set_style('background-color: transparent !important; background: none !important; border: none !important; padding: 0px !important;');
            this._entryPillBox.x_expand = true;
        }
        if (this._searchSpacer) {
            this._searchSpacer.visible = false;
        }
        if (this._firstAppMiniBtn) {
            this._firstAppMiniBtn.visible = false;
        }
        if (this._entry) {
            if (this._mode === 'search') {
                this._entry.hint_text = t('spotlight_search', 'Пошук Spotlight');
            } else if (this._mode === 'apps') {
                this._entry.hint_text = t('applications', 'Програми');
            } else if (this._mode === 'files') {
                this._updateFilesHintText();
            } else if (this._mode === 'clipboard') {
                this._entry.hint_text = t('search_clipboard', 'Пошук у буфері');
            }
        }
    }

    _updateAppSelectionDisplay(app) {
        if (!app) {
            this._clearAutocompleteDisplay();
            return;
        }
        this._firstRecommendedApp = app;
        const appName = app.get_name() || '';
        const typedText = this._entry.get_text() || '';

        // Clear entry hint_text so "Програми" is NEVER displayed simultaneously with recommendation
        if (this._entry) {
            this._entry.hint_text = '';
        }

        const escapePango = (str) => {
            return (str || '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&apos;');
        };

        let ghostMarkup = '';
        let textWidth = 0;
        if (typedText.length > 0) {
            try {
                const [w] = this._entry.clutter_text.get_layout().get_pixel_size();
                textWidth = w;
            } catch (_) {}

            if (appName.toLowerCase().startsWith(typedText.toLowerCase())) {
                const suffix = appName.slice(typedText.length);
                ghostMarkup = `<span foreground="#ffffff88">${escapePango(suffix)} — ${escapePango(t('action_open', 'Відкрити'))}</span>`;
            } else {
                ghostMarkup = `<span foreground="#ffffff88"> — ${escapePango(appName)} — ${escapePango(t('action_open', 'Відкрити'))}</span>`;
            }
        } else {
            // When navigating with arrow keys (no typed text):
            // Display appName in solid white (#ffffff) and " — Відкрити" in dimmed white (#ffffff88)
            ghostMarkup = `<span foreground="#ffffff">${escapePango(appName)}</span><span foreground="#ffffff88"> — ${escapePango(t('action_open', 'Відкрити'))}</span>`;
            textWidth = 0;
        }

        if (this._ghostLabel) {
            try {
                this._ghostLabel.clutter_text.set_markup(ghostMarkup);
                this._ghostLabel.x_expand = true;
                this._ghostLabel.set_style(
                    'font-size: 19px !important; font-weight: 500 !important; ' +
                    'font-family: Inter, default, system-ui, sans-serif, BlinkMacSystemFont, "Default Display", sans-serif !important; ' +
                    'color: #ffffff !important; padding: 0px !important; margin: 0px 0px 0px ' + textWidth + 'px !important; ' +
                    'background: none !important; border: none !important;'
                );
                this._ghostLabel.visible = true;
            } catch (_) {}
        }

        if (this._entryPillBox) {
            this._entryPillBox.set_style(
                'background-color: rgba(255, 255, 255, 0.18) !important; ' +
                'border-radius: 10px !important; ' +
                'padding: 3px 12px !important;'
            );
            this._entryPillBox.x_expand = false;
        }

        if (this._searchSpacer) {
            this._searchSpacer.visible = true;
        }

        if (this._firstAppMiniBtn) {
            try {
                const miniIcon = createSmoothAppIcon(app, 22);
                this._firstAppMiniBtn.set_child(miniIcon);
                this._firstAppMiniBtn.visible = true;
            } catch (_) {}
        }
    }

    _updateAppsAutocomplete(apps = [], query = '') {
        const q = (query || '').trim();
        if (this._mode !== 'apps') {
            this._clearAutocompleteDisplay();
            return;
        }

        if (q.length > 0) {
            if (!apps || apps.length === 0) {
                this._clearAutocompleteDisplay();
                return;
            }
            this._updateAppSelectionDisplay(apps[0]);
            return;
        }

        if (this._hasArrowNavigatedApps && this._selectedAppIndex >= 0 && this._appsGridButtons[this._selectedAppIndex]?._app) {
            this._updateAppSelectionDisplay(this._appsGridButtons[this._selectedAppIndex]._app);
        } else {
            this._clearAutocompleteDisplay();
        }
    }

    _updateSearchResultDisplay(item) {
        if (!item || this._mode !== 'search') return;
        const title = item.title || item.name || '';
        const action = item.action || (item.type === 'calc' ? t('action_copy', 'Скопіювати') : t('action_open', 'Відкрити'));
        const typedText = this._entry.get_text() || '';

        // Clear entry hint_text so "Пошук Spotlight" is NEVER displayed simultaneously with recommendation
        if (this._entry) {
            this._entry.hint_text = '';
        }

        const escapePango = (str) => {
            return (str || '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&apos;');
        };

        let ghostMarkup = '';
        let textWidth = 0;
        if (typedText.length > 0) {
            try {
                const [w] = this._entry.clutter_text.get_layout().get_pixel_size();
                textWidth = w;
            } catch (_) {}

            if (title.toLowerCase().startsWith(typedText.toLowerCase())) {
                const suffix = title.slice(typedText.length);
                ghostMarkup = `<span foreground="#ffffff88">${escapePango(suffix)} — ${escapePango(action)}</span>`;
            } else {
                ghostMarkup = `<span foreground="#ffffff88"> — ${escapePango(title)} — ${escapePango(action)}</span>`;
            }
        } else {
            // When navigating with arrow keys (no typed text):
            // Display title in solid white (#ffffff) and " — action" in dimmed white (#ffffff88)
            ghostMarkup = `<span foreground="#ffffff">${escapePango(title)}</span><span foreground="#ffffff88"> — ${escapePango(action)}</span>`;
            textWidth = 0;
        }

        if (this._ghostLabel) {
            try {
                this._ghostLabel.clutter_text.set_markup(ghostMarkup);
                this._ghostLabel.x_expand = true;
                this._ghostLabel.set_style(
                    'font-size: 19px !important; font-weight: 500 !important; ' +
                    'font-family: Inter, default, system-ui, sans-serif, BlinkMacSystemFont, "Default Display", sans-serif !important; ' +
                    'color: #ffffff !important; padding: 0px !important; margin: 0px 0px 0px ' + textWidth + 'px !important; ' +
                    'background: none !important; border: none !important;'
                );
                this._ghostLabel.visible = true;
            } catch (_) {}
        }

        if (this._entryPillBox) {
            this._entryPillBox.set_style(
                'background-color: rgba(255, 255, 255, 0.18) !important; ' +
                'border-radius: 10px !important; ' +
                'padding: 3px 12px !important;'
            );
            this._entryPillBox.x_expand = false;
        }

        if (this._searchSpacer) {
            this._searchSpacer.visible = true;
        }
        if (this._firstAppMiniBtn) {
            this._firstAppMiniBtn.visible = false;
        }
    }

    _loadAppsView(query = '') {
        const q = (query || '').trim();
        const hasFilter = !!q || !!this._selectedAppsCategory;

        if (!hasFilter && this._appsDefaultLoaded && this._appsContentBox.get_n_children() > 0) {
            try {
                const vAdj = this._appsScrollView?.get_vadjustment?.() || this._appsScrollView?.vadjustment;
                if (vAdj) vAdj.set_value(0);
            } catch (_) {}
            try {
                const hAdj = this._appsCategoryScrollView?.get_hadjustment?.() || this._appsCategoryScrollView?.hadjustment;
                if (hAdj) hAdj.set_value(0);
            } catch (_) {}
            this._setSelectedAppIndex(this._hasArrowNavigatedApps ? 0 : -1, this._hasArrowNavigatedApps);
            return;
        }

        this._appsContentBox.destroy_all_children();
        this._appsGridButtons = [];
        this._selectedAppIndex = -1;
        this._firstRecommendedApp = null;

        const apps = this._filterApps(q);

        if (apps.length === 0) {
            this._updateAppsAutocomplete([], q);
            const emptyLbl = new St.Label({
                text: t('no_apps_found', 'Немає програм'),
                style: 'font-size: 14px; color: rgba(255, 255, 255, 0.45); margin: 40px auto;',
                x_align: Clutter.ActorAlign.CENTER,
            });
            this._appsContentBox.add_child(emptyLbl);
            if (!hasFilter) this._appsDefaultLoaded = true;
            return;
        }

        this._updateAppsAutocomplete(apps, q);

        let currentRow = null;
        for (let i = 0; i < apps.length; i++) {
            if (!hasFilter && i === APPS_COLUMNS) {
                const sep = new St.Widget({
                    x_expand: true,
                    style: 'height: 1px; min-height: 1px; background-color: rgba(255, 255, 255, 0.12); margin: 4px 6px 8px 6px;',
                });
                this._appsContentBox.add_child(sep);
            }

            if (i % APPS_COLUMNS === 0) {
                currentRow = new St.BoxLayout({
                    orientation: Clutter.Orientation.HORIZONTAL,
                    x_expand: true,
                    style: 'margin-bottom: 7px;',
                });
                this._appsContentBox.add_child(currentRow);
            }

            const app = apps[i];
            const btn = this._createAppGridItem(app, i);
            currentRow.add_child(btn);
            this._appsGridButtons.push(btn);
        }

        if (this._appsGridButtons.length > 0) {
            this._resetPointerTracking();
            this._setSelectedAppIndex(-1, false);
            this._clearAutocompleteDisplay();
        }

        try {
            const vAdj = this._appsScrollView?.get_vadjustment?.() || this._appsScrollView?.vadjustment;
            if (vAdj) vAdj.set_value(0);
        } catch (_) {}
        try {
            const hAdj = this._appsCategoryScrollView?.get_hadjustment?.() || this._appsCategoryScrollView?.hadjustment;
            if (hAdj) hAdj.set_value(0);
        } catch (_) {}

        if (!hasFilter) {
            this._appsDefaultLoaded = true;
        } else {
            this._appsDefaultLoaded = false;
        }
    }

    _setSelectedAppIndex(index, updateAutocomplete = true, isKeyboard = false) {
        if (this._selectedAppIndex === index && !isKeyboard)
            return;
        if (this._selectedAppIndex >= 0 && this._appsGridButtons[this._selectedAppIndex]) {
            const prev = this._appsGridButtons[this._selectedAppIndex];
            prev.remove_style_class_name('selected');
            if (prev._outlineActor) {
                prev._outlineActor.remove_all_transitions();
                prev._outlineActor.ease({
                    opacity: 0,
                    duration: 120,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: () => {
                        prev._outlineActor.set_style('width: 44px; height: 44px; min-width: 44px; min-height: 44px; max-width: 44px; max-height: 44px; border: 2.5px solid transparent; border-radius: 13.5px; background-color: transparent;');
                    },
                });
            } else {
                const icon = prev._iconActor || (prev._iconBox ? prev._iconBox.get_first_child() : null);
                if (icon) {
                    icon.set_style('border: 2.5px solid transparent; border-radius: 13.5px; icon-shadow: 0 1px 1.5px rgba(0, 0, 0, 0.18); background-color: transparent;');
                }
            }
        }

        this._selectedAppIndex = index;
        if (this._selectedAppIndex >= 0 && this._appsGridButtons[this._selectedAppIndex]) {
            const curr = this._appsGridButtons[this._selectedAppIndex];
            curr.add_style_class_name('selected');
            const accent = getSystemAccentColor();
            if (curr._outlineActor) {
                curr._outlineActor.remove_all_transitions();
                if (isKeyboard) {
                    curr._outlineActor.set_style(`width: 44px; height: 44px; min-width: 44px; min-height: 44px; max-width: 44px; max-height: 44px; border: 2.5px solid ${accent}; border-radius: 13.5px; background-color: transparent;`);
                    curr._outlineActor.ease({
                        opacity: Math.round(255 * 0.85),
                        duration: 140,
                        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    });
                } else {
                    curr._outlineActor.set_style('width: 44px; height: 44px; min-width: 44px; min-height: 44px; max-width: 44px; max-height: 44px; border: 1.5px solid rgba(255, 255, 255, 0.28); border-radius: 13.5px; background-color: rgba(255, 255, 255, 0.18);');
                    curr._outlineActor.ease({
                        opacity: 255,
                        duration: 140,
                        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    });
                }
            } else {
                const icon = curr._iconActor || (curr._iconBox ? curr._iconBox.get_first_child() : null);
                if (icon) {
                    if (isKeyboard) {
                        icon.set_style(`border: 2.5px solid ${accent}; border-radius: 13.5px; icon-shadow: 0 1px 1.5px rgba(0, 0, 0, 0.18); background-color: transparent;`);
                    } else {
                        icon.set_style('border: 1.5px solid rgba(255, 255, 255, 0.28); border-radius: 13.5px; background-color: rgba(255, 255, 255, 0.18); icon-shadow: 0 1px 1.5px rgba(0, 0, 0, 0.18);');
                    }
                }
            }
            if (isKeyboard)
                this._ensureScrollVisible(this._appsScrollView, curr);

            if (updateAutocomplete && curr._app) {
                this._updateAppSelectionDisplay(curr._app);
            }
        }
    }

    _createAppGridItem(app, index) {
        const item = new St.Button({
            style_class: 'mac-app-grid-item',
            reactive: true,
            can_focus: true,
            track_hover: true,
            x_expand: false,
            y_align: Clutter.ActorAlign.START,
        });

        item.set_width(APPS_COLUMN_WIDTH);
        item.width = APPS_COLUMN_WIDTH;
        const baseStyle = `width: ${APPS_COLUMN_WIDTH}px; min-width: ${APPS_COLUMN_WIDTH}px; max-width: ${APPS_COLUMN_WIDTH}px; height: 75px; min-height: 75px; max-height: 75px; margin: 0 1px; padding: 2px 2px 4px 2px; border-radius: 11px; background-color: transparent !important; background: none !important; border: none !important; box-shadow: none !important; outline: none !important;`;
        item.set_style(baseStyle);

        const box = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });
        item.set_child(box);

        const iconBox = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'margin-bottom: 3px; width: 52px; height: 52px;',
        });
        const iconActor = createSmoothAppIcon(app, APPS_ICON_SIZE);
        iconActor.x_align = Clutter.ActorAlign.CENTER;
        iconActor.y_align = Clutter.ActorAlign.CENTER;
        iconActor.set_style('border: none !important; icon-shadow: 0 1px 1.5px rgba(0, 0, 0, 0.18);');
        iconBox.add_child(iconActor);

        const outlineActor = new St.Widget({
            style: 'width: 44px; height: 44px; min-width: 44px; min-height: 44px; max-width: 44px; max-height: 44px; border: 2.5px solid transparent; border-radius: 13.5px;',
            reactive: false,
            opacity: 0,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        iconBox.add_child(outlineActor);

        box.add_child(iconBox);
        item._iconBox = iconBox;
        item._iconActor = iconActor;
        item._outlineActor = outlineActor;

        const label = new St.Label({
            text: app.get_name() || '',
            style_class: 'mac-app-title',
            style: `font-size: 11px !important; color: #ffffff !important; ` +
                   `text-align: center !important; font-weight: 500 !important; ` +
                   `text-shadow: 0 1px 1px rgba(0, 0, 0, 0.10) !important; ` +
                   `width: ${APPS_COLUMN_WIDTH - 4}px; max-width: ${APPS_COLUMN_WIDTH - 4}px;`,
            x_align: Clutter.ActorAlign.CENTER,
        });
        if (label.clutter_text) {
            label.clutter_text.set_line_wrap(false);
            label.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        }
        box.add_child(label);

        item._app = app;
        item.connect('notify::hover', () => {
            if (item.hover && this._mouseMoved) {
                this._isKeyboardNavigating = false;
                this._hasArrowNavigatedApps = true;
                this._setSelectedAppIndex(index, true, false);
            } else if (!item.hover && this._selectedAppIndex === index && !this._isKeyboardNavigating) {
                GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
                    if (!this._isKeyboardNavigating && this._selectedAppIndex === index) {
                        const hovered = this._appsGridButtons.some(b => b.hover);
                        if (!hovered) {
                            this._setSelectedAppIndex(-1, false, false);
                            this._clearAutocompleteDisplay();
                        }
                    }
                    return GLib.SOURCE_REMOVE;
                });
            }
        });

        item.connect('motion-event', (_actor, event) => {
            if (!this._mouseMoved) {
                const [x, y] = event.get_coords();
                if (Math.abs(x - this._initialPointerX) > 2 || Math.abs(y - this._initialPointerY) > 2) {
                    this._mouseMoved = true;
                }
            }
            if (this._mouseMoved && (this._selectedAppIndex !== index || this._isKeyboardNavigating)) {
                this._isKeyboardNavigating = false;
                this._hasArrowNavigatedApps = true;
                this._setSelectedAppIndex(index, true, false);
            }
            return Clutter.EVENT_PROPAGATE;
        });

        item.connect('clicked', () => {
            recordLaunchpadApp(app);
            this._appsDefaultLoaded = false;
            this.close();
            app.activate();
        });


        item._delegate = item;
        item.app = app;
        item.is_window_backed = () => false;
        item.getDragActor = () => createSmoothAppIcon(app, APPS_ICON_SIZE);
        item.getDragActorSource = () => item;
        try {
            const draggable = DND.makeDraggable(item, {
                restoreOnSuccess: false,
                dragActorOpacity: 255,
            });
            draggable.connect('drag-begin', () => {
                this.close();
            });
        } catch (_) {}

        return item;
    }




    _loadClipboardView(query = '') {
        this._clipboardContentBox.destroy_all_children();

        let items = [];
        try {
            if (GLib.file_test(CLIPBOARD_CACHE_FILE, GLib.FileTest.EXISTS)) {
                const [ok, bytes] = GLib.file_get_contents(CLIPBOARD_CACHE_FILE);
                if (ok) {
                    items = JSON.parse(new TextDecoder('utf-8').decode(bytes));
                }
            }
        } catch (_) {}

        if (query) {
            const q = query.toLowerCase();
            items = items.filter(it => {
                const t = (it.title || '').toLowerCase();
                const s = (it.subtitle || '').toLowerCase();
                const txt = (it.text || '').toLowerCase();
                return t.includes(q) || s.includes(q) || txt.includes(q);
            });
        }

        if (items.length === 0) {
            const emptyLbl = new St.Label({
                text: t('clipboard_empty', 'Буфер обміну порожній'),
                style: 'font-size: 14px; color: rgba(255, 255, 255, 0.45); margin: 40px auto;',
                x_align: Clutter.ActorAlign.CENTER,
            });
            this._clipboardContentBox.add_child(emptyLbl);
            return;
        }

        for (const item of items.slice(0, 30)) {
            const rowBtn = new St.Button({
                style: 'padding: 8px 12px; margin-bottom: 4px; border-radius: 12px; background-color: rgba(255, 255, 255, 0.06);',
                reactive: true,
                can_focus: true,
                track_hover: true,
                x_expand: true,
            });

            const row = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            rowBtn.set_child(row);


            const iconSlot = new St.BoxLayout({
                style: 'width: 38px; height: 38px; min-width: 38px; min-height: 38px; border-radius: 9px; margin-right: 12px; clip-to-allocation: true;',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });

            if (item.type === 'image' && item.imagePath && GLib.file_test(item.imagePath, GLib.FileTest.EXISTS)) {
                iconSlot.set_style('width: 38px; height: 38px; min-width: 38px; min-height: 38px; border-radius: 9px; margin-right: 12px; background-color: rgba(0, 0, 0, 0.30); clip-to-allocation: true;');
                const imgUri = Gio.File.new_for_path(item.imagePath).get_uri();
                const imgPreview = new St.Widget({
                    x_expand: true,
                    y_expand: true,
                    style: `background-image: url("${imgUri}"); background-size: contain; background-position: center; background-repeat: no-repeat;`,
                });
                applyActorSmoothing(imgPreview);
                iconSlot.add_child(imgPreview);
            } else if (item.type === 'color' && item.text) {
                iconSlot.set_style(`width: 38px; height: 38px; min-width: 38px; min-height: 38px; border-radius: 9px; margin-right: 12px; background-color: ${item.text}; border: 1px solid rgba(255, 255, 255, 0.20);`);
            } else {
                iconSlot.set_style('width: 38px; height: 38px; min-width: 38px; min-height: 38px; border-radius: 9px; margin-right: 12px; background-color: rgba(255, 255, 255, 0.06);');
                let iconName = 'text-x-generic-symbolic';
                if (item.type === 'file') iconName = 'folder-symbolic';
                else if (item.type === 'link') iconName = 'emblem-web-symbolic';

                const icon = new St.Icon({
                    icon_name: iconName,
                    icon_size: 22,
                    style: 'color: rgba(255, 255, 255, 0.85);',
                    x_expand: true,
                    y_expand: true,
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                iconSlot.add_child(icon);
            }
            row.add_child(iconSlot);


            const textBox = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            row.add_child(textBox);

            const titleLbl = new St.Label({
                text: item.title || item.text || t('item', 'Item'),
                style: 'font-size: 13.5px; font-weight: 600; color: #ffffff;',
                x_align: Clutter.ActorAlign.START,
            });
            if (titleLbl.clutter_text) {
                titleLbl.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
            }
            textBox.add_child(titleLbl);

            const timeStr = item.timestamp ? ` • ${formatTimeAgo(item.timestamp)}` : '';
            const subText = `${item.subtitle || ''}${timeStr}`.trim();
            if (subText) {
                const subLbl = new St.Label({
                    text: subText,
                    style: 'font-size: 11px; color: rgba(255, 255, 255, 0.48); margin-top: 2px;',
                    x_align: Clutter.ActorAlign.START,
                });
                textBox.add_child(subLbl);
            }


            const copyBtn = new St.Button({
                style_class: 'mac-clipboard-copy-btn',
                style: 'width: 32px; height: 32px; min-width: 32px; min-height: 32px; border-radius: 9999px; background-color: rgba(255, 255, 255, 0.08); margin-left: 8px;',
                reactive: true,
                can_focus: true,
                track_hover: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            const copyIcon = new St.Icon({
                icon_name: 'edit-copy-symbolic',
                icon_size: 15,
                style: 'color: rgba(255, 255, 255, 0.85);',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
            copyBtn.set_child(copyIcon);

            copyBtn.connect('clicked', () => {
                if (globalThis.macClipboardStore) {
                    globalThis.macClipboardStore.restore(item);
                    try { globalThis.macClipboardStore.moveToTop?.(item); } catch (_) {}
                }
                this.close();
            });
            row.add_child(copyBtn);

            rowBtn.connect('notify::hover', () => {
                if (rowBtn.hover && this._mouseMoved) {
                    rowBtn.set_style('padding: 8px 12px; margin-bottom: 4px; border-radius: 12px; background-color: rgba(255, 255, 255, 0.16);');
                } else {
                    rowBtn.set_style('padding: 8px 12px; margin-bottom: 4px; border-radius: 12px; background-color: rgba(255, 255, 255, 0.06);');
                }
            });

            rowBtn.connect('motion-event', (_actor, event) => {
                if (!this._mouseMoved) {
                    const [x, y] = event.get_coords();
                    if (Math.abs(x - this._initialPointerX) > 2 || Math.abs(y - this._initialPointerY) > 2) {
                        this._mouseMoved = true;
                    }
                }
                if (this._mouseMoved) {
                    rowBtn.set_style('padding: 8px 12px; margin-bottom: 4px; border-radius: 12px; background-color: rgba(255, 255, 255, 0.16);');
                }
                return Clutter.EVENT_PROPAGATE;
            });

            rowBtn.connect('clicked', () => {
                if (globalThis.macClipboardStore) {
                    globalThis.macClipboardStore.restore(item);
                    try { globalThis.macClipboardStore.moveToTop?.(item); } catch (_) {}
                }
                const target = this._targetWindow;
                this.close();
                if (target && !target.is_destroyed?.()) {
                    try {
                        const now = global.get_current_time();
                        target.activate(now);
                        target.focus(now);
                    } catch (_) {}
                }
                GLib.timeout_add(GLib.PRIORITY_DEFAULT, 120, () => {
                    this._injectPasteKey(target);
                    return GLib.SOURCE_REMOVE;
                });
            });

            this._clipboardContentBox.add_child(rowBtn);
        }
    }

    _isTerminalWindow(win) {
        if (!win) return false;
        try {
            const wmClass = (win.get_wm_class?.() || '').toLowerCase();
            const title = (win.get_title?.() || '').toLowerCase();
            const appId = (win.get_gtk_application_id?.() || '').toLowerCase();
            return wmClass.includes('terminal') ||
                   wmClass.includes('ptyxis') ||
                   wmClass.includes('alacritty') ||
                   wmClass.includes('kitty') ||
                   wmClass.includes('konsole') ||
                   wmClass.includes('tilix') ||
                   wmClass.includes('wezterm') ||
                   wmClass.includes('xterm') ||
                   appId.includes('terminal') ||
                   appId.includes('ptyxis');
        } catch (_) {
            return false;
        }
    }

    _getVirtualDevice() {
        if (!this._virtualDevice) {
            try {
                const seat = (typeof Clutter.get_default_backend === 'function' ? Clutter.get_default_backend() : (global.stage?.get_context?.() || global.stage?.context)?.get_backend?.() || global.backend)?.get_default_seat?.();
                this._virtualDevice = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
            } catch (e) {
                console.error(`[MacSpotlight] Failed to create virtual keyboard device: ${e}`);
            }
        }
        return this._virtualDevice;
    }

    _injectPasteKey(targetWindow = null) {
        try {
            const win = targetWindow || this._targetWindow || global.display.get_focus_window();
            if (win && !win.is_destroyed?.()) {
                try {
                    const now = global.get_current_time();
                    win.activate(now);
                    win.focus(now);
                } catch (_) {}
            }

            const isTerminal = this._isTerminalWindow(win);
            const vd = this._getVirtualDevice();
            if (!vd) return;

            const KEY_CTRL = 29;
            const KEY_SHIFT = 42;
            const KEY_V = 47;

            const t = GLib.get_monotonic_time();
            vd.notify_key(t, KEY_CTRL, Clutter.KeyState.PRESSED);
            if (isTerminal) {
                vd.notify_key(t + 4000, KEY_SHIFT, Clutter.KeyState.PRESSED);
            }
            vd.notify_key(t + 8000, KEY_V, Clutter.KeyState.PRESSED);
            vd.notify_key(t + 28000, KEY_V, Clutter.KeyState.RELEASED);
            if (isTerminal) {
                vd.notify_key(t + 32000, KEY_SHIFT, Clutter.KeyState.RELEASED);
            }
            vd.notify_key(t + 36000, KEY_CTRL, Clutter.KeyState.RELEASED);
        } catch (e) {
            try { console.error(`[MacSpotlight] paste inject failed: ${e}`); } catch (_) {}
        }
    }

    _onDestroy() {
        this._destroyed = true;
        this._cancelSyncLoop();
        try { this._interfaceSettings?.disconnectObject(this); } catch (_) {}
        this._interfaceSettings = null;
        this._cachedStyling = undefined;
        this._cachedThemeParams = null;
        if (Main.overview) {
            try { Main.overview.disconnectObject(this); } catch (_) {}
        }
        if (this._stageSignalId) {
            try { global.stage.disconnect(this._stageSignalId); } catch (_) {}
            this._stageSignalId = 0;
        }
        if (this._debounceId) {
            try { GLib.source_remove(this._debounceId); } catch (_) {}
            this._debounceId = 0;
        }
        if (this._systemModalSignalId) {
            try { Main.layoutManager.disconnect(this._systemModalSignalId); } catch (_) {}
            this._systemModalSignalId = 0;
        }
        if (this._screenshotSignalId && Main.screenshotUI) {
            try { Main.screenshotUI.disconnect(this._screenshotSignalId); } catch (_) {}
            this._screenshotSignalId = 0;
        }
        if (this._stylingMonitor) {
            try { this._stylingMonitor.cancel(); } catch (_) {}
            this._stylingMonitor = null;
        }
        if (globalThis._macSpotlightDialog === this) {
            delete globalThis._macSpotlightDialog;
        }
        if (this._appsPrewarmTimerId) {
            try { GLib.source_remove(this._appsPrewarmTimerId); } catch (_) {}
            this._appsPrewarmTimerId = 0;
        }
        if (this._glass) {
            try { this._glass.destroy(); } catch (_) {}
            this._glass = null;
            this._glassResolutionKey = null;
        }
        if (global.display) {
            try { global.display.disconnectObject(this); } catch (_) {}
        }
        const cursorTracker = global.backend?.get_cursor_tracker?.();
        if (cursorTracker) {
            try { cursorTracker.disconnectObject(this); } catch (_) {}
        }
        this._virtualDevice = null;
        this._targetWindow = null;
    }

    destroy() {
        this._onDestroy();
        super.destroy();
    }
});

let _spotlightDialog = null;

export function isSpotlightBlocked() {
    if (typeof globalThis.isMacSpotlightBlocked === 'function' && globalThis.isMacSpotlightBlocked !== isSpotlightBlocked) {
        return globalThis.isMacSpotlightBlocked();
    }
    try {
        if (Main.sessionMode?.isLocked ||
            Main.sessionMode?.currentMode === 'unlock-dialog' ||
            Main.sessionMode?.currentMode === 'gdm') {
            return true;
        }

        const disp = global.display;
        if (!disp) return false;

        const fw = typeof disp.get_focus_window === 'function' ? disp.get_focus_window() : null;
        if (fw && !fw.is_destroyed?.()) {
            const winType = typeof fw.get_window_type === 'function' ? fw.get_window_type() : 0;

            if (winType === 1 || fw.get_title?.()?.includes('Desktop Icons')) {
                return false;
            }

            if (typeof fw.is_fullscreen === 'function' && fw.is_fullscreen()) {
                return true;
            }
            if (fw.fullscreen) {
                return true;
            }

            const wmClass = (fw.get_wm_class?.() || '').toLowerCase();
            const isGame = (
                wmClass.includes('steam_app_') ||
                wmClass.includes('gamescope') ||
                wmClass === 'wine' || wmClass === 'wine64' ||
                wmClass.endsWith('.exe') ||
                wmClass === 'retroarch' ||
                wmClass === 'lutris' ||
                wmClass === 'heroic' ||
                wmClass === 'ryujinx' ||
                wmClass === 'yuzu' ||
                wmClass === 'rpcs3' ||
                wmClass === 'pcsx2' ||
                wmClass === 'dosbox' ||
                wmClass === 'ppsspp'
            );
            if (isGame) {
                if (fw.maximized_horizontally && fw.maximized_vertically) {
                    return true;
                }
                if (typeof fw.is_screen_sized === 'function' && fw.is_screen_sized()) {
                    return true;
                }
                if (typeof fw.is_monitor_sized === 'function' && fw.is_monitor_sized()) {
                    return true;
                }
            }
        }

        const curMon = typeof disp.get_current_monitor === 'function' ? disp.get_current_monitor() : -1;
        if (curMon >= 0 && typeof disp.get_monitor_in_fullscreen === 'function') {
            if (disp.get_monitor_in_fullscreen(curMon)) {
                return true;
            }
        }
        if (Main.layoutManager?.primaryMonitor?.inFullscreen) {
            return true;
        }
        if (Main.layoutManager?.monitors?.some?.(m => m?.inFullscreen)) {
            return true;
        }

        return false;
    } catch (_) {
        return false;
    }
}
globalThis.isMacSpotlightBlocked = isSpotlightBlocked;

export function ensureSearchDialog() {
    if (_spotlightDialog) {
        let isDead = false;
        try {
            if (!_spotlightDialog.get_parent() || !_isActorValid(_spotlightDialog)) {
                isDead = true;
            }
        } catch (_) {
            isDead = true;
        }
        if (isDead) {
            try { _spotlightDialog.destroy(); } catch (_) {}
            _spotlightDialog = null;
        }
    }
    if (!_spotlightDialog) {
        try {
            const strays = Main.layoutManager.uiGroup.get_children().filter(c => c.name === 'mac-spotlight-wrapper');
            strays.forEach(s => { try { s.destroy(); } catch (_) {} });
        } catch (_) {}
        _spotlightDialog = new MacSpotlightDialog();
    }
    globalThis._macSpotlightGlobalInstance = _spotlightDialog;
    globalThis._macSpotlightToggle = toggleSearchDialog;
    globalThis.toggleMacSpotlight = toggleSearchDialog;
    globalThis.closeMacSpotlight = closeSearchDialog;
    return _spotlightDialog;
}

export async function prewarmSpotlight() {
    try {
        const dlg = ensureSearchDialog();
        if (dlg && !dlg.get_parent()) {
            dlg.visible = false;
            Main.layoutManager.uiGroup.add_child(dlg);
        }
        if (dlg && !dlg._glass) {
            await dlg._initGlass().catch(() => {});
        }
        if (dlg && !dlg._appsButtonsBuilt) {
            dlg._buildAppsCategoryButtons?.();
            dlg._appsButtonsBuilt = true;
        }
        if (dlg && !dlg._appsDefaultLoaded) {
            dlg._loadAppsView?.();
        }
        if (dlg && !dlg._isOpen && !dlg._gpuPrewarmed) {
            dlg._gpuPrewarmed = true;
            try {
                const mon = Main.layoutManager.primaryMonitor;
                if (mon) {
                    dlg.set_position(0, 0);
                    dlg.set_size(mon.width, mon.height);
                }
                dlg.reactive = false;
                // Fully transparent actors are never painted, so their icons would
                // still be loaded on the first real opening: 1 of 255 is unseen
                dlg.opacity = 1;
                dlg._box.opacity = 255;
                dlg._box.set_position(mon.x + Math.round((mon.width - DIALOG_WIDTH) / 2),
                    mon.y + Math.round(mon.height * 0.19));
                dlg._box.set_size(DIALOG_WIDTH, 530);
                dlg._backdrop.visible = false;
                dlg._resultsWrapper.visible = true;
                dlg._resultsWrapper.opacity = 255;
                dlg._searchView.visible = false;
                dlg.visible = true;
                if (dlg._appsView) dlg._appsView.visible = true;
                if (_isGlassAlive(dlg._glass)) {
                    dlg._glass.opacity = 1;
                    dlg._glass.show();
                    if (mon) {
                        dlg._glass.set_position(mon.x, mon.y);
                        dlg._glass.set_size(mon.width, mon.height);
                    }
                    dlg._setGlassResolution?.(mon);
                    dlg._applyGlassUniforms?.();
                }
                await new Promise(res => {
                    GLib.timeout_add(GLib.PRIORITY_LOW, 400, () => {
                        dlg.opacity = 255;
                        dlg.reactive = true;
                        if (!dlg._isOpen) {
                            dlg._box.opacity = 0;
                            // The app grid stays laid out inside the hidden window: hiding it
                            // would drop its layout and stall the first opening
                            dlg.visible = false;
                            dlg.opacity = 255;
                            dlg.reactive = true;
                            if (_isGlassAlive(dlg._glass)) {
                                dlg._glass.opacity = 0;
                                dlg._glass.hide();
                            }
                        }
                        res();
                        return GLib.SOURCE_REMOVE;
                    });
                });
            } catch (_) {
                dlg.visible = false;
                dlg.opacity = 255;
                dlg.reactive = true;
            }
        }
        if (!_rewarmThemeId)
            scheduleRewarm();
        return true;
    } catch (_) {
        return false;
    }
}
globalThis._macPrewarmSpotlight = prewarmSpotlight;

// Styles are dropped whenever the theme is reloaded, which also happens a few
// seconds after login: warm up again then, while nobody uses the computer
let _rewarmId = 0;
let _rewarmThemeId = 0;
export function scheduleRewarm(seconds = 6) {
    if (!_rewarmThemeId) {
        _rewarmThemeId = St.ThemeContext.get_for_stage(global.stage)
            .connect('changed', () => scheduleRewarm());
    }
    if (_rewarmId)
        GLib.source_remove(_rewarmId);
    _rewarmId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, seconds, () => {
        const idle = global.backend.get_core_idle_monitor().get_idletime() > 1500;
        if (!idle || !_spotlightDialog || _spotlightDialog._isOpen || _spotlightDialog._isClosing ||
            Main.overview.visible || Main.modalCount > 0)
            return GLib.SOURCE_CONTINUE;
        _rewarmId = 0;
        _spotlightDialog._gpuPrewarmed = false;
        prewarmSpotlight();
        return GLib.SOURCE_REMOVE;
    });
}

export function cancelRewarm() {
    if (_rewarmId)
        GLib.source_remove(_rewarmId);
    if (_rewarmThemeId)
        St.ThemeContext.get_for_stage(global.stage).disconnect(_rewarmThemeId);
    _rewarmId = _rewarmThemeId = 0;
}

export function toggleSearchDialog(initialMode = 'search') {
    ensureSearchDialog();
    const mode = (typeof initialMode === 'string' && initialMode) ? initialMode : 'search';

    if (_spotlightDialog._isOpen) {
        if (_spotlightDialog._mode === mode) {
            _spotlightDialog.close();
            return;
        } else {
            _spotlightDialog._setMode(mode);
            return;
        }
    }

    if (isSpotlightBlocked()) {
        return;
    }

    const isClipboardOpen = !!(globalThis._macClipboardGlobalInstance?._isOpen);
    const isNCOpen = !!(globalThis._tahoeNCOpen ||
                        (typeof globalThis.__tahoeNC?.isNCOpen === 'function' && globalThis.__tahoeNC.isNCOpen()) ||
                        Main.panel.statusArea?.dateMenu?.menu?.isOpen);
    const isQSOpen = !!(globalThis._tahoeQSIsOpen ||
                        Main.panel.statusArea?.quickSettings?.menu?.isOpen);
    const isAppsOpen = !!(globalThis._macApplicationsGlobalInstance?._isOpen ||
                          globalThis._macAppsMenuGlobalInstance?._isOpen);

    if (isClipboardOpen || isNCOpen || isQSOpen || isAppsOpen) {
        try { globalThis._macClipboardGlobalInstance?.close?.(false); } catch (_) {}
        try { globalThis._tahoeNCClose?.(false); } catch (_) {}
        try { globalThis.__tahoeNC?.closeNC?.(false); } catch (_) {}
        try { globalThis._tahoeQSClose?.(); } catch (_) {}
        try { globalThis._macApplicationsGlobalInstance?.close?.(false); } catch (_) {}
        try { globalThis._macAppsMenuGlobalInstance?.close?.(false); } catch (_) {}
        if (Main.panel.statusArea?.dateMenu?.menu?.isOpen) {
            try { Main.panel.statusArea.dateMenu.menu.close(true); } catch (_) {}
        }
        if (Main.panel.statusArea?.quickSettings?.menu?.isOpen) {
            try { Main.panel.statusArea.quickSettings.menu.close(true); } catch (_) {}
        }
        return;
    }

    if (typeof globalThis._macCloseAllCenters === 'function') {
        globalThis._macCloseAllCenters('spotlight');
    }
    if (Main.overview?.visible) {
        Main.overview.hide();
    }
    _spotlightDialog.open(mode);
}

export function toggleApplicationsDialog() {
    toggleSearchDialog('apps');
}

export function toggleClipboardDialog() {
    toggleSearchDialog('clipboard');
}

export function closeSearchDialog(immediate = true) {
    if (_spotlightDialog) {
        _spotlightDialog.close(immediate);
    }
}

export function destroySearchDialog() {
    cancelRewarm();
    if (_spotlightDialog) {
        try { _spotlightDialog.destroy(); } catch (_) {}
        _spotlightDialog = null;
    }
}

globalThis._macSpotlightToggle = toggleSearchDialog;
globalThis.toggleMacSpotlight = toggleSearchDialog;
globalThis.toggleMacApplications = (mode = 'apps') => toggleSearchDialog(typeof mode === 'string' ? mode : 'apps');
globalThis.toggleApplicationsMenu = () => toggleSearchDialog('apps');
globalThis.toggleMacClipboard = (mode = 'clipboard') => toggleSearchDialog(typeof mode === 'string' ? mode : 'clipboard');
globalThis.closeMacSpotlight = closeSearchDialog;
globalThis._macSpotlightClose = closeSearchDialog;
globalThis._macSyncSpotlightStyling = () => {
    if (_spotlightDialog) {
        _spotlightDialog._cachedStyling = undefined;
        _spotlightDialog._lastGeometryKey = null;
        if (typeof _spotlightDialog._applyGlassUniforms === 'function') {
            _spotlightDialog._applyGlassUniforms();
        }
        if (typeof _spotlightDialog._syncGlass === 'function') {
            _spotlightDialog._syncGlass();
        }
        if (_spotlightDialog._glass && typeof _spotlightDialog._glass.forceRefresh === 'function') {
            _spotlightDialog._glass.forceRefresh(1);
        }
    }
};
