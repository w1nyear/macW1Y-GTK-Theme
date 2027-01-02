import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Util from 'resource:///org/gnome/shell/misc/util.js';
import { applyGradientBlurFade } from './gradientBlurFade.js';
import { t, tf } from './mac_i18n.js';

const CACHE_DIR = GLib.build_filenamev([GLib.get_home_dir(), '.cache', 'mac-clipboard']);
const IMAGES_DIR = GLib.build_filenamev([CACHE_DIR, 'images']);
const HISTORY_FILE = GLib.build_filenamev([CACHE_DIR, 'history.json']);
const MAX_HISTORY_ITEMS = 80;
const DIALOG_WIDTH = 714;
const DIALOG_MAX_HEIGHT = 530;
const CORNER_RADIUS = 26;

const _gobjectToString = GObject.Object.prototype.toString;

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


try {
    GLib.mkdir_with_parents(IMAGES_DIR, 0o700);
    // Also tightens the directory created by earlier versions.
    Gio.File.new_for_path(CACHE_DIR).set_attribute_uint32('unix::mode', 0o700, Gio.FileQueryInfoFlags.NONE, null);
} catch (_) {}

function formatTimeAgo(timestamp) {
    if (!timestamp) return t('copied_just_now', 'Copied just now');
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

function getFileIconName(filename, isDir = false) {
    if (isDir) return 'folder-symbolic';
    const ext = filename.split('.').pop().toLowerCase();
    switch (ext) {
        case 'png': case 'jpg': case 'jpeg': case 'svg': case 'gif': case 'webp': case 'bmp':
            return 'image-x-generic-symbolic';
        case 'mp4': case 'mkv': case 'mov': case 'avi': case 'webm':
            return 'video-x-generic-symbolic';
        case 'mp3': case 'wav': case 'flac': case 'ogg': case 'm4a':
            return 'audio-x-generic-symbolic';
        case 'zip': case 'tar': case 'gz': case '7z': case 'rar': case 'deb':
            return 'package-x-generic-symbolic';
        case 'pdf':
            return 'application-pdf-symbolic';
        case 'txt': case 'md': case 'log':
            return 'text-x-generic-symbolic';
        case 'js': case 'ts': case 'py': case 'c': case 'cpp': case 'sh': case 'json': case 'html': case 'css':
            return 'text-x-script-symbolic';
        default:
            return 'text-x-generic-symbolic';
    }
}




class ClipboardStore {
    constructor() {
        this._items = [];
        this._listening = false;
        this._ownerChangedId = 0;
        this._saveTimeoutId = 0;
        this._lastCaptureHash = '';
        this._loadHistory();
        this._startWatcher();
    }

    _loadHistory() {
        try {
            if (GLib.file_test(HISTORY_FILE, GLib.FileTest.EXISTS)) {
                const [ok, contents] = GLib.file_get_contents(HISTORY_FILE);
                if (ok) {
                    const parsed = JSON.parse(new TextDecoder('utf-8').decode(contents));
                    if (Array.isArray(parsed)) {
                        this._items = parsed;
                    }
                }
            }
        } catch (e) {
            this._items = [];
        }
    }

    _scheduleSave() {
        if (this._saveTimeoutId) return;
        this._saveTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 800, () => {
            this._saveTimeoutId = 0;
            this._saveHistory();
            return GLib.SOURCE_REMOVE;
        });
    }

    _saveHistory() {
        try {
            const data = JSON.stringify(this._items.slice(0, MAX_HISTORY_ITEMS), null, 2);
            GLib.file_set_contents(HISTORY_FILE, data);
        } catch (_) {}
    }

    _startWatcher() {
        if (this._listening) return;
        try {
            const sel = global.display.get_selection();
            if (sel) {
                this._ownerChangedId = sel.connect('owner-changed', (_selection, selectionType) => {
                    if (selectionType === Meta.SelectionType.SELECTION_CLIPBOARD) {
                        this._handleClipboardChange();
                    }
                });
                this._listening = true;
            }
        } catch (e) {
            console.error('[MacClipboard] Failed to connect to selection owner-changed: ' + e);
        }
    }

    // The program that copied a picture encodes it anew for everyone who asks, and a big
    // one takes it a second each time: on copying and once more on every paste. With
    // nothing but the picture in the clipboard, keep the finished PNG and serve it from
    // here. Anything richer (files, text, the program's own data) stays with its owner.
    _keepImage(cb, mimes, mime, bytes) {
        if (mime !== 'image/png') return;
        const plain = m => m.startsWith('image/') || m === 'application/x-qt-image' ||
            /^(TARGETS|TIMESTAMP|MULTIPLE|SAVE_TARGETS)$/.test(m);
        if (!mimes.every(plain)) return;
        // it is in memory already: a screenshot, or the copy made here
        if (global.display.get_selection().get_mimetypes(Meta.SelectionType.SELECTION_CLIPBOARD).length === 1) return;
        this._ownChange = true;
        try {
            cb.set_content(St.ClipboardType.CLIPBOARD, mime, bytes);
        } finally {
            this._ownChange = false;
        }
    }

    _handleClipboardChange() {
        if (this._ownChange) return;
        this._changeSerial = (this._changeSerial ?? 0) + 1;
        if (this._captureId) GLib.source_remove(this._captureId);
        this._captureId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => {
            this._captureId = 0;
            this._captureCurrent();
            return GLib.SOURCE_REMOVE;
        });
    }

    _captureCurrent() {
        try {
            const cb = St.Clipboard.get_default();
            const mimes = Array.from(cb.get_mimetypes(St.ClipboardType.CLIPBOARD) || []);
            if (mimes.length === 0) return;
            // Password managers (KeePassXC, KDE) mark secrets with this type.
            if (mimes.includes('x-kde-passwordManagerHint')) return;


            if (mimes.some(m => m.startsWith('image/'))) {
                const imgMime = mimes.find(m => m === 'image/png') || mimes.find(m => m.startsWith('image/'));
                const serial = this._changeSerial;
                cb.get_content(St.ClipboardType.CLIPBOARD, imgMime, (_cb, bytes) => {
                    if (!bytes || bytes.get_size() === 0) return;
                    if (serial === this._changeSerial)
                        this._keepImage(cb, mimes, imgMime, bytes);
                    const size = bytes.get_size();
                    const hash = `img_${size}_${GLib.get_monotonic_time()}`;
                    if (this._lastCaptureHash === hash) return;
                    this._lastCaptureHash = hash;

                    const id = `item_${Date.now()}`;
                    const imgPath = GLib.build_filenamev([IMAGES_DIR, `${id}.png`]);
                    try {
                        // writing megabytes at once held up the whole screen
                        const file = Gio.File.new_for_path(imgPath);
                        file.replace_contents_bytes_async(bytes, null, false, Gio.FileCreateFlags.NONE, null, (f, res) => {
                            try { f.replace_contents_finish(res); } catch (_) {}
                        });

                        const item = {
                            id,
                            type: 'image',
                            title: t('clipboard_image', 'Зображення з буфера обміну'),
                            subtitle: tf('image_png', { size: (size / 1024).toFixed(1) }, `Зображення PNG • ${(size / 1024).toFixed(1)} КБ`),
                            imagePath: imgPath,
                            mimeType: imgMime,
                            timestamp: Date.now(),
                        };
                        this._pushItem(item);
                    } catch (_) {}
                });
                return;
            }


            if (mimes.includes('text/uri-list') || mimes.includes('x-special/gnome-copied-files')) {
                const targetMime = mimes.includes('text/uri-list') ? 'text/uri-list' : 'x-special/gnome-copied-files';
                cb.get_content(St.ClipboardType.CLIPBOARD, targetMime, (_cb, bytes) => {
                    let text = '';
                    if (bytes && bytes.get_size() > 0) {
                        try {
                            text = new TextDecoder('utf-8').decode(bytes.get_data());
                        } catch (_) {}
                    }
                    if (!text || !text.includes('file://')) {

                        cb.get_text(St.ClipboardType.CLIPBOARD, (_c, fallbackText) => {
                            if (fallbackText && fallbackText.includes('file://')) {
                                this._processFileText(fallbackText);
                            }
                        });
                        return;
                    }
                    this._processFileText(text);
                });
                return;
            }


            cb.get_text(St.ClipboardType.CLIPBOARD, (_cb, text) => {
                if (!text || text.trim().length === 0) return;
                const trimmed = text.trim();
                const hash = `txt_${trimmed}`;
                if (this._lastCaptureHash === hash) return;
                this._lastCaptureHash = hash;

                let type = 'text';
                let title = trimmed.split('\n')[0].trim();
                if (title.length > 70) {
                    title = title.slice(0, 68) + '…';
                }


                if (/^https?:\/\/[^\s]+$/i.test(trimmed)) {
                    type = 'link';
                } else if (/^#[0-9a-f]{3,8}$/i.test(trimmed)) {
                    type = 'color';
                }

                const lineCount = trimmed.split('\n').length;
                let subtitle = '';
                if (type === 'link') {
                    subtitle = tf('link', { url: trimmed.replace(/^https?:\/\//i, '').slice(0, 45) }, `Посилання • ${trimmed.replace(/^https?:\/\//i, '').slice(0, 45)}`);
                } else if (type === 'color') {
                    subtitle = tf('color_hex', { hex: trimmed }, `Колір HEX • ${trimmed}`);
                } else {
                    subtitle = lineCount > 1
                        ? tf('text_lines_chars', { lines: lineCount, chars: trimmed.length }, `Текст • ${lineCount} рядків, ${trimmed.length} симв.`)
                        : tf('text_chars', { chars: trimmed.length }, `Текст • ${trimmed.length} симв.`);
                }

                const item = {
                    id: `item_${Date.now()}`,
                    type,
                    title,
                    subtitle,
                    text: trimmed,
                    timestamp: Date.now(),
                };
                this._pushItem(item);
            });
        } catch (_) {}
    }

    _processFileText(text) {
        if (!text || !text.includes('file://')) return;
        const lines = text.split('\n')
            .map(l => l.trim().replace(/\r$/, ''))
            .filter(l => l.startsWith('file://'));
        if (lines.length === 0) return;

        const hash = `files_${lines.join('|')}`;
        if (this._lastCaptureHash === hash) return;
        this._lastCaptureHash = hash;

        const names = lines.map(u => {
            try {
                const unesc = decodeURIComponent(u.replace('file://', ''));
                return GLib.path_get_basename(unesc);
            } catch (_) {
                return t('file', 'File');
            }
        });

        const firstFile = names[0];
        const count = names.length;
        const title = count === 1 ? firstFile : tf('file_and_more', { file: firstFile, count: count - 1 }, `${firstFile} та ще ${count - 1} файлів`);
        const subtitle = count === 1 ? `${t('file', 'File')} • ${firstFile}` : tf('files', { count }, `Файли (${count} шт.)`);

        const item = {
            id: `item_${Date.now()}`,
            type: 'file',
            title,
            subtitle,
            uris: lines,
            rawText: text,
            firstFileName: firstFile,
            timestamp: Date.now(),
        };
        this._pushItem(item);
    }

    _pushItem(item) {

        const existingIdx = this._items.findIndex(it => {
            if (it.type !== item.type) return false;
            if (it.type === 'text' || it.type === 'link' || it.type === 'color') return it.text === item.text;
            if (it.type === 'file') return it.uris?.join('|') === item.uris?.join('|');
            return false;
        });

        if (existingIdx === 0) {

            this._items[0].timestamp = item.timestamp;
            this._scheduleSave();
            return;
        } else if (existingIdx > 0) {
            this._items.splice(existingIdx, 1);
        }

        this._items.unshift(item);
        if (this._items.length > MAX_HISTORY_ITEMS) {
            const removed = this._items.splice(MAX_HISTORY_ITEMS);
            for (const r of removed) {
                if (r.type === 'image' && r.imagePath) {
                    try { Gio.File.new_for_path(r.imagePath).delete(null); } catch (_) {}
                }
            }
        }
        this._scheduleSave();

        if (globalThis._macClipboardGlobalInstance?._isOpen) {
            globalThis._macClipboardGlobalInstance._refreshList();
        }
    }

    getItems() {
        return this._items;
    }

    moveToTop(item) {
        if (!item) return;
        const idx = this._items.findIndex(it => it.id === item.id);
        if (idx > 0) {
            this._items.splice(idx, 1);
            this._items.unshift(item);
            item.timestamp = Date.now();
        } else if (idx === -1) {
            this._items.unshift(item);
        } else {

            item.timestamp = Date.now();
        }
        this._scheduleSave();
        if (globalThis._macClipboardGlobalInstance?._isOpen) {
            globalThis._macClipboardGlobalInstance._refreshList();
        }
    }

    clear() {
        for (const it of this._items) {
            if (it.type === 'image' && it.imagePath) {
                try { Gio.File.new_for_path(it.imagePath).delete(null); } catch (_) {}
            }
        }
        this._items = [];
        this._scheduleSave();
    }

    deleteItem(id) {
        const idx = this._items.findIndex(it => it.id === id);
        if (idx >= 0) {
            const it = this._items[idx];
            if (it.type === 'image' && it.imagePath) {
                try { Gio.File.new_for_path(it.imagePath).delete(null); } catch (_) {}
            }
            this._items.splice(idx, 1);
            this._scheduleSave();
        }
    }

    restore(item) {
        if (!item) return;
        const cb = St.Clipboard.get_default();
        try {
            if (item.type === 'image' && item.imagePath) {
                const file = Gio.File.new_for_path(item.imagePath);
                if (file.query_exists(null)) {
                    const [ok, contents] = file.load_contents(null);
                    if (ok) {
                        const bytes = GLib.Bytes.new(contents);
                        cb.set_content(St.ClipboardType.CLIPBOARD, item.mimeType || 'image/png', bytes);
                    }
                }
            } else if (item.type === 'file' && item.uris) {
                const uriData = item.uris.join('\r\n') + '\r\n';
                const bytes = new GLib.Bytes(new TextEncoder().encode(uriData));
                cb.set_content(St.ClipboardType.CLIPBOARD, 'text/uri-list', bytes);
            } else if (item.text) {
                const trimmed = item.text.trim();
                this._lastCaptureHash = `txt_${trimmed}`;
                cb.set_text(St.ClipboardType.CLIPBOARD, item.text);
                try { cb.set_text(St.ClipboardType.PRIMARY, item.text); } catch (_) {}
            }
        } catch (_) {}
    }
}

const clipboardStore = new ClipboardStore();




export const MacClipboardDialog = GObject.registerClass({
    GTypeName: `MacClipboardDialog_${Math.floor(Math.random() * 1000000)}`,
}, class MacClipboardDialog extends Clutter.Actor {
    _init() {
        super._init({
            name: 'mac-clipboard-wrapper',
            reactive: true,
            visible: false,
        });

        this._isOpen = false;
        this._isAnimating = false;
        this._modalGrab = null;
        this._glass = null;
        this._stageSignalId = 0;
        this._selectedIndex = -1;
        this._rowButtons = [];
        this._displayedItems = [];


        this._backdrop = new Clutter.Actor({
            name: 'mac-clipboard-backdrop',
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


        this._box = new St.BoxLayout({
            name: 'mac-clipboard-box',
            style_class: 'mac-clipboard-box',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            can_focus: true,
            track_hover: true,
            clip_to_allocation: true,
        });
        this._box.set_style(
            'background-color: transparent !important; background: none !important; ' +
            `border-radius: ${CORNER_RADIUS}px !important; ` +
            'border: 1px solid rgba(255, 255, 255, 0.30) !important; ' +
            'box-shadow: none !important;'
        );
        this.add_child(this._box);
        this._syncLoopId = 0;
        this._isClosing = false;
        this._box.connect('notify::x', () => this._syncGlass());
        this._box.connect('notify::y', () => this._syncGlass());
        this._box.connect('notify::width', () => this._syncGlass());
        this._box.connect('notify::height', () => this._syncGlass());
        this._box.connect('notify::scale-x', () => this._syncGlass());
        this._box.connect('notify::scale-y', () => this._syncGlass());
        this._box.connect('notify::translation-x', () => this._syncGlass());
        this._box.connect('notify::translation-y', () => this._syncGlass());
        this._box.connect('notify::opacity', () => this._syncGlass());
        this._superOnlyPressed = false;
        this._inputSwitched = false;

        this.connect('destroy', () => {
            this.destroy();
        });

        this.connect('captured-event', (_actor, event) => {
            if (event.type() === Clutter.EventType.KEY_PRESS) {
                const symbol = event.get_key_symbol();
                const state = event.get_state();
                const isCtrl = (state & Clutter.ModifierType.CONTROL_MASK) !== 0;
                if (symbol === Clutter.KEY_Escape || (isCtrl && symbol === Clutter.KEY_space)) {
                    this.close();
                    return Clutter.EVENT_STOP;
                }
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this.connect('key-press-event', (_actor, event) => {
            const symbol = event.get_key_symbol();
            const state = event.get_state();
            const isCtrl = (state & Clutter.ModifierType.CONTROL_MASK) !== 0;
            if (symbol === Clutter.KEY_Escape || (isCtrl && symbol === Clutter.KEY_space)) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        // Clipboard UI is lazy too; do not build its glass surface while the
        // dialog is hidden during shell startup.
        this._initializingGlass = false;
        this._initGlassPromise = null;


        this._headerRow = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'height: 36px; min-height: 36px; padding: 0 16px; border-bottom: 1px solid rgba(255, 255, 255, 0.10);',
        });
        this._headerBox = this._headerRow;
        this._box.add_child(this._headerRow);

        let headerGicon = null;
        try {
            const home = GLib.get_home_dir();
            const candidates = [
                `${home}/.local/share/gnome-shell/extensions/appmenu@ChathurangaBW.github.io/icons/mac-clipboard-copy.svg`,
                `${home}/.local/share/icons/macW1Y/apps/scalable/edit-copy-symbolic.svg`,
            ];
            for (const p of candidates) {
                if (p && GLib.file_test(p, GLib.FileTest.EXISTS)) {
                    headerGicon = new Gio.FileIcon({ file: Gio.File.new_for_path(p) });
                    break;
                }
            }
        } catch (_) {}
        this._headerIcon = new St.Icon({
            icon_name: 'edit-paste-symbolic',
            gicon: headerGicon || null,
            icon_size: 22,
            style: 'color: rgba(255, 255, 255, 0.75); margin-left: 4px; margin-right: 12px; icon-shadow: 0 1px 2px rgba(0, 0, 0, 0.35);',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._headerRow.add_child(this._headerIcon);

        this._searchEntry = new St.Entry({
            style_class: 'mac-clipboard-search',
            style: 'font-size: 18px !important; font-weight: 600 !important; color: #ffffff !important; ' +
                   'hint-text-color: #ffffff !important; ' +
                   'text-shadow: 0 1px 1px rgba(0, 0, 0, 0.20) !important; ' +
                   'background-color: transparent !important; background: none !important; ' +
                   'border: none !important; box-shadow: none !important; outline: none !important;',
            hint_text: t('clipboard', 'Буфер обміну'),
            can_focus: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        if (this._searchEntry.clutter_text?.set_single_line_mode) {
            this._searchEntry.clutter_text.set_single_line_mode(true);
        }
        if (this._searchEntry.clutter_text) {
            try {
                if (typeof Clutter.Color === 'function')
                    this._searchEntry.clutter_text.set_color(new Clutter.Color({ red: 255, green: 255, blue: 255, alpha: 255 }));
            } catch (_) {}
        }
        this._headerRow.add_child(this._searchEntry);


        this._clearBtn = new St.Button({
            style_class: 'mac-clipboard-header-btn',
            style: 'padding: 2px 4px; border-radius: 8px; background-color: transparent; margin-right: 2px;',
            reactive: true,
            can_focus: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const clearIcon = new St.Icon({
            icon_name: 'view-more-horizontal-symbolic',
            icon_size: 18,
            style: 'color: rgba(255, 255, 255, 0.70);',
        });
        this._clearBtn.set_child(clearIcon);
        this._clearBtn.connect('clicked', () => {
            clipboardStore.clear();
            this._refreshList();
        });
        this._headerRow.add_child(this._clearBtn);


        try {
            this._headerIcon.translation_y = 5;
            this._searchEntry.translation_y = 5;
            this._clearBtn.translation_y = 5;
        } catch (_) {}


        const _separator = new St.Widget({
            style: 'height: 1px; min-height: 1px; background-color: rgba(255, 255, 255, 0.12); margin: 0 16px;',
            x_expand: true,
        });
        this._box.add_child(_separator);


        this._scrollWrapper = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: true,
        });
        this._box.add_child(this._scrollWrapper);

        this._scrollView = new St.ScrollView({
            style_class: 'mac-clipboard-scroll',
            style: 'padding: 6px 0;',
            x_expand: true,
            y_expand: true,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
        });
        this._scrollWrapper.add_child(this._scrollView);
        applyGradientBlurFade(this._scrollWrapper, 28.0, 36.0, this._scrollView);

        this._listContainer = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            style: 'padding: 4px 12px 12px 12px;',
        });
        this._scrollView.set_child(this._listContainer);


        const ct = this._searchEntry.clutter_text;
        ct.connect('text-changed', () => {
            this._refreshList();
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

            if (symbol === Clutter.KEY_Escape || (isCtrl && symbol === Clutter.KEY_space)) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            if (symbol === Clutter.KEY_Down) {
                this._moveSelection(1);
                return Clutter.EVENT_STOP;
            }
            if (symbol === Clutter.KEY_Up) {
                this._moveSelection(-1);
                return Clutter.EVENT_STOP;
            }
            if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter) {
                this._activateCurrent();
                return Clutter.EVENT_STOP;
            }
            if (symbol === Clutter.KEY_Delete) {
                this._deleteCurrent();
                return Clutter.EVENT_STOP;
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
    }

    _getThemeParams() {
        let isDark = true;
        try {
            const iface = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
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
        const tintR = isDark ? 0.16 : 1.0;
        const tintG = isDark ? 0.16 : 1.0;
        const tintB = isDark ? 0.18 : 1.0;
        const tintVal = isDark ? 0.16 : 1.0;
        const tintStrength = isDark ? 0.12 : 0.08;
        return { isDark, tintR, tintG, tintB, tintVal, tintStrength };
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

    _applyGlassUniforms() {
        if (!_isGlassAlive(this._glass)) return;
        const effect = this._glass._effect;
        if (!effect) return;

        const { isDark, tintR, tintG, tintB, tintStrength } = this._getThemeParams();
        const styling = this._readStyling() || {};

        let spotBlur = 8.0;
        if (typeof styling.spotlight_blur === 'number') {
            spotBlur = (styling.spotlight_blur === 1) ? 25.0 : styling.spotlight_blur;
        }
        const spotTint = (typeof styling.spotlight_tint === 'number')
            ? (styling.spotlight_tint / 100.0)
            : tintStrength;
        const spotShadow = (typeof styling.spotlight_shadow === 'number')
            ? (styling.spotlight_shadow / 100.0)
            : ((typeof styling.liquid_shadow === 'number') ? (styling.liquid_shadow / 100.0) : (isDark ? 0.35 : 0.22));
        const spotShadowRadius = Math.max(0.0, spotShadow * 50.0);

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

        try {
            effect.setSurfaceLightEnabled(true);
            effect._setFloat('displacement_scale', 85.0);
            effect._setFloat('ior', 1.50);
            effect._setFloat('max_z', 14.0);
            effect._setFloat('edge_smoothing', 1.33);
            effect._setFloat('profile_shape_n', 5.40);

            effect._setFloat('rim_intensity', 0.18);
            effect._setFloat('rim_width', 4.5);
            effect._setFloat('rim_power', 5.0);
            effect._setFloat('rim_directional_power', 2.7);
            effect._setFloat('rim_light_color_intensity', 1.6);

            effect._setFloat('specular_intensity', 0.15);
            effect._setFloat('sheen_intensity', 0.10);
            effect._setFloat('chroma_strength', 0.008);

            effect._setFloat('shadow_intensity', spotShadow);
            effect._setFloat('shadow_radius', spotShadowRadius);
            effect._setFloat('shadow_max_radius', 60.0);
            effect._setFloat('ao_intensity', 0.08);
            effect._setFloat('ao_radius', 2.5);

            effect.queue_repaint();
        } catch (_) {}
    }

    async _initGlass() {
        if (this._glass || this._initializingGlass) return;
        this._initializingGlass = true;
        try {
            const ext = Main.extensionManager.lookup('liquid-glass@thinkingcoding1231.gmail.com');
            const path = ext?.path || `${GLib.get_user_data_dir()}/gnome-shell/extensions/liquid-glass@thinkingcoding1231.gmail.com`;
            const mod = await import(`file://${path}/dist/rendering/backdropGlass.js`);
            const BackdropGlass = mod.BackdropGlass;

            this._glass = new BackdropGlass({
                extensionPath: path,
                settings: ext?.stateObj?._settings || null,
                logger: console,
                owner: 'clipboard',
                excludeActors: [this, this._box, this._backdrop],
            });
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

            this._box.set_style(
                'background-color: transparent !important; background: none !important; ' +
                `border-radius: ${CORNER_RADIUS}px !important; ` +
                'border: 1px solid rgba(255, 255, 255, 0.30) !important; ' +
                'box-shadow: none !important;'
            );

            this._glass.show();
            this._glass.opacity = (typeof this._box.opacity === 'number' && this._box.opacity > 0) ? this._box.opacity : 255;
            this._glass._backdropLocked = false;
            if (typeof this._glass.forceRefresh === 'function') {
                this._glass.forceRefresh(1);
            }
            this._applyGlassUniforms();
            this._syncGlass();
        } catch (_) {
        } finally {
            this._initializingGlass = false;
        }
    }

    _cancelSyncLoop() {
        if (this._syncLoopId) {
            try { GLib.source_remove(this._syncLoopId); } catch (_) {}
            this._syncLoopId = 0;
        }
    }

    _startSyncLoop(durationMs = 250) {
        this._cancelSyncLoop();
        const startTime = GLib.get_monotonic_time();
        const durationUs = durationMs * 1000;
        this._syncGlass();
        this._syncLoopId = GLib.timeout_add(GLib.PRIORITY_HIGH, 10, () => {
            const elapsed = GLib.get_monotonic_time() - startTime;
            this._syncGlass();
            if (elapsed >= durationUs) {
                this._syncLoopId = 0;
                return GLib.SOURCE_REMOVE;
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    _syncGlass() {
        if ((!this._isOpen && !this._isClosing) || !this._glass || this._glass.is_finalized?.()) return;
        const box = this._box;
        if (!box || !box.visible) {
            if (this._glass.visible) this._glass.hide();
            return;
        }

        const mon = Main.layoutManager.primaryMonitor;
        const scaleX = box.scale_x ?? 1.0;
        const scaleY = box.scale_y ?? 1.0;
        const rawW = box.width > 0 ? box.width : DIALOG_WIDTH;
        const rawH = box.height > 0 ? box.height : DIALOG_MAX_HEIGHT;

        const [boxScreenX, boxScreenY] = box.get_transformed_position();
        const localBgX = Math.round(boxScreenX - mon.x);
        const localBgY = Math.round(boxScreenY - mon.y);
        const bgW = Math.round(rawW * scaleX);
        const bgH = Math.round(rawH * scaleY);

        const targetOpacity = (typeof box.opacity === 'number') ? Math.max(0, Math.min(255, Math.round(box.opacity))) : 255;
        if (!this._glass.get_transition('opacity')) {
            if (this._glass.opacity !== targetOpacity) {
                this._glass.opacity = targetOpacity;
            }
        }
        if (targetOpacity > 0 && !this._glass.visible) this._glass.show();

        this._glass.set_position(mon.x, mon.y);
        this._glass.set_size(mon.width, mon.height);
        this._glass.setResolution(mon.width, mon.height);
        const { isDark, tintR, tintG, tintB, tintStrength } = this._getThemeParams();
        this._glass.setIsDock(false);
        this._glass.setTintColor(tintR, tintG, tintB);
        this._glass.setTintStrength(tintStrength);
        this._glass.setBlurRadius(8.0);
        this._glass.setCornerRadius(CORNER_RADIUS);
        this._glass.setGlassGeometry(localBgX, localBgY, bgW, bgH);
        const CLIP_PAD = 60;
        this._glass.set_clip(localBgX - CLIP_PAD, localBgY - CLIP_PAD, bgW + CLIP_PAD * 2, bgH + CLIP_PAD * 2);
    }

    open(options = {}) {
        if (this._isOpen) return;
        if (Main.overview?.visible) return;
        if (typeof globalThis._macCloseAllCenters === 'function') {
            globalThis._macCloseAllCenters('clipboard');
        } else {
            try { globalThis._tahoeQSClose?.(); } catch (_) {}
            try { globalThis._tahoeNCClose?.(true); } catch (_) {}
            try { globalThis._macSpotlightGlobalInstance?.close?.(true); } catch (_) {}
        }
        this._isOpen = true;
        this._isClosing = false;
        this._isActivating = false;
        this._cancelSyncLoop();
        this._box.remove_all_transitions();
        this.remove_all_transitions();
        if (_isGlassAlive(this._glass)) {
            try { this._glass.remove_all_transitions(); } catch (_) {}
        }

        const focused = global.display.get_focus_window();
        if (focused && !focused.is_destroyed?.()) {
            this._targetWindow = focused;
        } else {
            this._targetWindow = options.targetWindow || null;
        }

        const mon = Main.layoutManager.primaryMonitor;
        this.set_position(0, 0);
        this.set_size(mon.width, mon.height);

        this._backdrop.set_position(mon.x, mon.y);
        this._backdrop.set_size(mon.width, mon.height);
        this._backdrop.visible = true;

        const h = Math.min(DIALOG_MAX_HEIGHT, Math.round(mon.height * 0.75));
        const targetX = mon.x + Math.round((mon.width - DIALOG_WIDTH) / 2);

        const targetY = mon.y + Math.round(mon.height * 0.19);

        this._searchEntry.text = '';
        this._refreshList();

        if (!this.get_parent()) {
            Main.layoutManager.uiGroup.add_child(this);
        }
        this.visible = true;

        this._box.set_style(
            'background-color: transparent !important; background: none !important; ' +
            `border-radius: ${CORNER_RADIUS}px !important; ` +
            'border: 1px solid rgba(255, 255, 255, 0.30) !important; ' +
            'box-shadow: none !important;'
        );

        if (_isGlassAlive(this._glass)) {
            try {
                this._glass.remove_all_transitions();
                if (this._glass.get_parent() !== Main.layoutManager.uiGroup) {
                    Main.layoutManager.uiGroup.insert_child_below(this._glass, this);
                }
                Main.layoutManager.uiGroup.set_child_above_sibling(this._glass, null);
                Main.layoutManager.uiGroup.set_child_above_sibling(this, this._glass);
                this._glass.show();
                this._glass.opacity = 0;
                this._glass._backdropLocked = false;
                if (typeof this._glass.forceRefresh === 'function') {
                    this._glass.forceRefresh(1);
                }
                this._applyGlassUniforms();
                this._syncGlass();
            } catch (_) {
                try { this._glass?.destroy?.(); } catch (_) {}
                this._glass = null;
                this._initGlassPromise = this._initGlass();
                Main.layoutManager.uiGroup.set_child_above_sibling(this, null);
            }
        } else {
            try { this._glass?.destroy?.(); } catch (_) {}
            this._glass = null;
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
                    this._applyGlassUniforms();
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

        this._searchEntry.grab_key_focus();

        this._box.set_position(targetX, targetY);
        this._box.set_size(DIALOG_WIDTH, h);
        this._box.set_pivot_point(0.5, 0.5);
        this._box.translation_x = 0;
        this._box.translation_y = 0;
        this._box.scale_x = 1.12;
        this._box.scale_y = 1.12;
        this._box.opacity = 0;
        this._headerRow.opacity = 255;
        this._scrollWrapper.opacity = 255;

        if (_isGlassAlive(this._glass)) {
            this._glass.opacity = 0;
            this._glass.show();
            this._glass.ease({
                opacity: 255,
                duration: 220,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        }

        this._startSyncLoop(240);
        this._box.ease({
            opacity: 255,
            translation_x: 0,
            translation_y: 0,
            scale_x: 1.0,
            scale_y: 1.0,
            duration: 220,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                this._cancelSyncLoop();
                this._box.translation_x = 0;
                this._box.translation_y = 0;
                this._box.scale_x = 1.0;
                this._box.scale_y = 1.0;
                if (_isGlassAlive(this._glass)) {
                    this._glass.opacity = 255;
                    this._glass.backdropLocked = false;
                    try { this._glass.forceRefresh?.(1); } catch (_) {}
                }
                this._syncGlass();
            },
        });
    }

    close(immediate = false) {
        if (!this._isOpen && !this._isClosing) return;
        this._isOpen = false;
        this._isActivating = false;

        _saveMorphFrom('clipboard', this);

        if (this._modalGrab) {
            try { Main.popModal(this._modalGrab); } catch (_) {
                try { this._modalGrab.dismiss?.(); } catch (_) {}
            }
            this._modalGrab = null;
        } else {
            try { Main.popModal(this); } catch (_) {}
        }

        if (this._stageSignalId) {
            global.stage.disconnect(this._stageSignalId);
            this._stageSignalId = 0;
        }

        if (immediate) {
            this._cancelSyncLoop();
            this._isClosing = false;
            this._box.remove_all_transitions();
            this._box.opacity = 0;
            this._box.translation_x = 0;
            this._box.translation_y = 0;
            this._box.scale_x = 1.0;
            this._box.scale_y = 1.0;
            if (this._glass && !this._glass.is_finalized?.()) {
                try {
                    this._glass.remove_all_transitions();
                    this._glass.opacity = 0;
                    this._glass.visible = false;
                    this._glass.hide();
                    this._glass.backdropLocked = false;
                } catch (_) {}
            }
            this.visible = false;
            this._backdrop.visible = false;
            return;
        }

        this._isClosing = true;
        this._startSyncLoop(200);
        if (_isGlassAlive(this._glass)) {
            this._glass.ease({
                opacity: 0,
                duration: 180,
                mode: Clutter.AnimationMode.EASE_IN_QUAD,
            });
        }
        this._box.ease({
            opacity: 0,
            scale_x: 1.12,
            scale_y: 1.12,
            duration: 180,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => {
                if (this._isOpen) return;
                this._cancelSyncLoop();
                this._isClosing = false;
                this.visible = false;
                this._backdrop.visible = false;
                this._box.translation_x = 0;
                this._box.translation_y = 0;
                this._box.scale_x = 1.0;
                this._box.scale_y = 1.0;
                if (this._glass && !this._glass.is_finalized?.()) {
                    try {
                        this._glass.remove_all_transitions();
                        this._glass.visible = false;
                        this._glass.hide();
                        this._glass.backdropLocked = false;
                    } catch (_) {}
                }
            },
        });
    }

    toggle() {
        if (this._isOpen) {
            this.close();
        } else {
            this.open();
        }
    }

    _refreshList() {
        this._listContainer.destroy_all_children();
        this._rowButtons = [];
        this._selectedIndex = -1;

        const allItems = clipboardStore.getItems();
        const q = this._searchEntry.text.trim().toLowerCase();

        this._displayedItems = allItems.filter(it => {
            if (!q) return true;
            if (it.title?.toLowerCase().includes(q)) return true;
            if (it.subtitle?.toLowerCase().includes(q)) return true;
            if (it.text?.toLowerCase().includes(q)) return true;
            if (it.firstFileName?.toLowerCase().includes(q)) return true;
            return false;
        });

        if (this._displayedItems.length === 0) {
            const emptyLabel = new St.Label({
                text: q ? tf('nothing_found_for', { query: this._searchEntry.text }, `Нічого не знайдено за запитом "${this._searchEntry.text}"`) : t('clipboard_empty', 'Буфер обміну порожній'),
                style: 'color: rgba(255, 255, 255, 0.40); font-size: 14px; text-align: center; margin: 40px 0;',
                x_align: Clutter.ActorAlign.CENTER,
            });
            this._listContainer.add_child(emptyLabel);
            return;
        }

        this._displayedItems.forEach((item, index) => {
            const btn = new St.Button({
                style_class: 'mac-clipboard-row',
                style: 'padding: 8px 12px; margin: 2px 2px; border-radius: 12px; background-color: transparent !important;',
                reactive: true,
                can_focus: true,
                track_hover: true,
                x_expand: true,
            });

            const row = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                y_align: Clutter.ActorAlign.CENTER,
                x_expand: true,
            });
            btn.add_child(row);


            const iconSlot = new St.BoxLayout({
                style: 'width: 38px; height: 38px; min-width: 38px; min-height: 38px; border-radius: 9px; margin-right: 12px; clip-to-allocation: true;',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });

            if (item.type === 'image' && item.imagePath && GLib.file_test(item.imagePath, GLib.FileTest.EXISTS)) {
                iconSlot.set_style('width: 38px; height: 38px; min-width: 38px; min-height: 38px; border-radius: 9px; margin-right: 12px; background-color: rgba(0,0,0,0.30); clip-to-allocation: true;');
                const imgIcon = new St.Icon({
                    gicon: Gio.FileIcon.new(Gio.File.new_for_path(item.imagePath)),
                    icon_size: 38,
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                iconSlot.add_child(imgIcon);
            } else if (item.type === 'color' && item.text) {
                iconSlot.set_style(`width: 38px; height: 38px; min-width: 38px; min-height: 38px; border-radius: 9px; margin-right: 12px; background-color: ${item.text}; border: 1px solid rgba(255,255,255,0.20);`);
            } else {
                iconSlot.set_style('width: 38px; height: 38px; min-width: 38px; min-height: 38px; border-radius: 9px; margin-right: 12px; background-color: rgba(255,255,255,0.06);');
                let iconName = 'text-x-generic-symbolic';
                if (item.type === 'file') iconName = getFileIconName(item.firstFileName || '');
                else if (item.type === 'link') iconName = 'emblem-web-symbolic';

                const icon = new St.Icon({
                    icon_name: iconName,
                    icon_size: 22,
                    style: 'color: rgba(255, 255, 255, 0.85);',
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                iconSlot.add_child(icon);
            }
            row.add_child(iconSlot);


            const textCol = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            row.add_child(textCol);

            const titleLbl = new St.Label({
                text: item.title,
                style: 'font-size: 13.5px; font-weight: 600; color: #ffffff;',
                x_align: Clutter.ActorAlign.START,
            });
            textCol.add_child(titleLbl);

            const subText = `${item.subtitle} • ${formatTimeAgo(item.timestamp)}`;
            const subLbl = new St.Label({
                text: subText,
                style: 'font-size: 11px; color: rgba(255, 255, 255, 0.48); margin-top: 2px;',
                x_align: Clutter.ActorAlign.START,
            });
            textCol.add_child(subLbl);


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

                this._activateItem(item, copyIcon, false);
            });
            row.add_child(copyBtn);

            btn.connect('clicked', () => {

                this._activateItem(item, null, true);
            });
            btn.connect('notify::hover', () => {
                if (btn.hover && this._selectedIndex !== index) {
                    this._setSelectedIndex(index, false);
                }
            });

            this._rowButtons.push(btn);
            this._listContainer.add_child(btn);
        });

        this._setSelectedIndex(0, false);
    }

    _moveSelection(delta) {
        if (this._rowButtons.length === 0) return;
        const count = this._rowButtons.length;
        const next = this._selectedIndex < 0 ? 0 : (this._selectedIndex + delta + count) % count;
        this._setSelectedIndex(next, true);
    }

    _ensureScrollVisible(itemActor) {
        if (!this._scrollView || !itemActor) return;
        const doScroll = () => {
            try {
                const vAdj = this._scrollView.get_vadjustment?.() || this._scrollView.vadjustment;
                const content = this._scrollView.get_child?.();
                if (!vAdj || !content) return;
                const page = vAdj.page_size;
                const upper = vAdj.upper;
                if (!(page > 0) || !(upper > page)) return;
                const box = itemActor.get_allocation_box?.();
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
        if (this._selectedIndex >= 0 && this._rowButtons[this._selectedIndex]) {
            this._rowButtons[this._selectedIndex].set_style(
                'padding: 8px 12px; margin: 2px 2px; border-radius: 12px; background-color: transparent !important;'
            );
        }
        this._selectedIndex = index;
        if (index >= 0 && this._rowButtons[index]) {
            const btn = this._rowButtons[index];
            btn.set_style(
                'padding: 8px 12px; margin: 2px 2px; border-radius: 12px; background-color: rgba(255, 255, 255, 0.13) !important;'
            );
            if (fromKeyboard)
                this._ensureScrollVisible(btn);
        }
    }

    _activateCurrent() {
        if (this._selectedIndex >= 0 && this._displayedItems[this._selectedIndex]) {

            this._activateItem(this._displayedItems[this._selectedIndex], null, true);
        }
    }

    _deleteCurrent() {
        if (this._selectedIndex >= 0 && this._displayedItems[this._selectedIndex]) {
            const it = this._displayedItems[this._selectedIndex];
            clipboardStore.deleteItem(it.id);
            this._refreshList();
        }
    }

    _activateItem(item, iconWidget = null, doPaste = false) {
        if (!item || this._isActivating) return;
        this._isActivating = true;

        try { clipboardStore.restore(item); } catch (_) {}
        try { clipboardStore.moveToTop(item); } catch (_) {}

        if (!doPaste) {

            try { this.close(false); } catch (_) {}
            return;
        }


        const target = this._targetWindow;
        try { this.close(false); } catch (_) {}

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
                console.error(`[MacClipboard] Failed to create virtual keyboard device: ${e}`);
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
            try { console.error(`[MacClipboard] paste inject failed: ${e}`); } catch (_) {}
        }
    }

    destroy() {
        this._cancelSyncLoop();
        if (Main.overview) {
            try { Main.overview.disconnectObject(this); } catch (_) {}
        }
        if (this._stageSignalId) {
            try { global.stage.disconnect(this._stageSignalId); } catch (_) {}
            this._stageSignalId = 0;
        }
        if (this._systemModalSignalId) {
            try { Main.layoutManager.disconnect(this._systemModalSignalId); } catch (_) {}
            this._systemModalSignalId = 0;
        }
        if (this._screenshotSignalId && Main.screenshotUI) {
            try { Main.screenshotUI.disconnect(this._screenshotSignalId); } catch (_) {}
            this._screenshotSignalId = 0;
        }
        if (this._glass) {
            try { this._glass.destroy(); } catch (_) {}
            this._glass = null;
        }
        if (this._modalGrab) {
            try { this._modalGrab.dismiss(); } catch (_) {}
            this._modalGrab = null;
        }
        this._virtualDevice = null;
        this._targetWindow = null;
        super.destroy();
    }
});

export function ensureClipboardDialog() {
    if (globalThis._macClipboardGlobalInstance) {
        if (!globalThis._macClipboardGlobalInstance.get_parent() || globalThis._macClipboardGlobalInstance.is_finalized?.()) {
            try { globalThis._macClipboardGlobalInstance.destroy(); } catch (_) {}
            globalThis._macClipboardGlobalInstance = null;
        }
    }
    if (!globalThis._macClipboardGlobalInstance) {
        try {
            const strays = Main.layoutManager.uiGroup.get_children().filter(c => c.name === 'mac-clipboard-wrapper');
            strays.forEach(s => { try { s.destroy(); } catch (_) {} });
            const strayGlasses = Main.layoutManager.uiGroup.get_children().filter(c => c._owner === 'clipboard' || (c.name === 'liquid-glass-bg-actor' && c._owner === 'clipboard'));
            strayGlasses.forEach(g => { try { g.destroy(); } catch (_) {} });
        } catch (_) {}
        globalThis._macClipboardGlobalInstance = new MacClipboardDialog();
    }
    return globalThis._macClipboardGlobalInstance;
}

export function toggleClipboardDialog(options = {}) {
    if (typeof globalThis._macSpotlightToggle === 'function') {
        globalThis._macSpotlightToggle('clipboard');
        return;
    }
    if (typeof globalThis.toggleMacSpotlight === 'function') {
        globalThis.toggleMacSpotlight('clipboard');
        return;
    }
    import('./searchDialog.js')
        .then(mod => mod.toggleSearchDialog('clipboard'))
        .catch(e => console.error('[Clipboard] Failed to toggle spotlight clipboard:', e));
}

export function openClipboardDialog(options = {}) {
    toggleClipboardDialog(options);
}

export function closeClipboardDialog(immediate = true) {
    if (typeof globalThis.closeMacSpotlight === 'function') {
        globalThis.closeMacSpotlight(immediate);
    }
    if (globalThis._macClipboardGlobalInstance) {
        try { globalThis._macClipboardGlobalInstance.close(immediate); } catch (_) {}
    }
}

export function destroyClipboardDialog() {
    if (globalThis._macClipboardGlobalInstance) {
        try { globalThis._macClipboardGlobalInstance.destroy(); } catch (_) {}
        globalThis._macClipboardGlobalInstance = null;
    }
}

globalThis.toggleMacClipboard = toggleClipboardDialog;
globalThis.closeMacClipboard = closeClipboardDialog;
globalThis._macClipboardClose = closeClipboardDialog;
globalThis.destroyMacClipboard = destroyClipboardDialog;
globalThis.macClipboardStore = clipboardStore;
