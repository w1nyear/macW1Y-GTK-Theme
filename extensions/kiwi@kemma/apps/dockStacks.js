// SPDX-License-Identifier: GPL-3.0-or-later

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {
    applyIconOffset, dashEndsWithSeparator, dashOf, disconnectAll, isTrashItem, makeDashItem,
    makeDashSeparator, makeStrip, prefersDark, scaleFactor, watchDocks,
} from './dockUtils.js';
import { applyLabelBlur } from './labelBlur.js';
import { t } from './mac_i18n.js';

const MAX_FILES = 11;
const FILE_ICON_SCALE = 1.18;
const ROW_SPACING = 1.12;
const FAN_START = 3;
const FAN_STEP = 1.4;
const NAME_LIMIT = 36;
const EDGE_MARGIN = 18;
const ROW_ANIMATION = 150;
const ROW_STAGGER = 12;
const DRAG_THRESHOLD_PX = 6;

const LIST_ATTRIBUTES = [
    'standard::name',
    'standard::display-name',
    'standard::is-hidden',
    'standard::is-backup',
    'standard::icon',
    'standard::type',
    'time::modified',
    'thumbnail::path',
].join(',');

let _enabled = false;
let _docks = [];
let _pinnedPaths = [];
let _configMonitor = null;
let _configMonitorId = 0;
let _globalSignals = [];
let _sources = {};
let _activeFan = null;
let _activeMenu = null;
let _menuGrab = null;
let _menuCaptureId = 0;
let _replaceId = 0;
let _dndSignals = [];
let _activeDndPaths = [];
let _lastDockDnd = null;
let _readingDndSelection = false;
let _lastDropAt = 0;
let _hoverInsertIndex = -1;
let _hoverCleanupTimeoutId = 0;
let _activeStackDrag = null;
let _stackDragMonitor = null;
let _stylingMonitor = null;
let _stylingMonitorId = 0;
let _justPinnedPath = null;

function _parseUriListText(text) {
    if (!text || typeof text !== 'string') return [];
    const out = [];
    for (const line of text.split(/\r?\n/)) {
        const s = line.trim();
        if (!s || s.startsWith('#') || s === 'copy' || s === 'cut') continue;
        let p = s;
        if (s.startsWith('file://')) {
            try {
                [p] = GLib.filename_from_uri(s);
            } catch (_) {
                p = decodeURIComponent(s.slice(7));
            }
        }
        if (p && p.startsWith('/') && GLib.file_test(p, GLib.FileTest.EXISTS) && !out.includes(p))
            out.push(p);
    }
    return out;
}

// A GTK 3 drag source (the desktop icons) answers one reader at a time: a second
// request made meanwhile, ours or the target application's, comes back empty.
// So every dock reader shares one request, made only while the pointer is over the dock.
function readDndText(mime) {
    const shared = globalThis._macDndRead ??= { pending: null };
    if (shared.pending)
        return shared.pending;
    const request = new Promise(resolve => {
        const out = Gio.MemoryOutputStream.new_resizable();
        const cancel = new Gio.Cancellable();
        let timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
            timer = 0;
            cancel.cancel();
            done('');
            return GLib.SOURCE_REMOVE;
        });
        const done = text => {
            if (timer)
                GLib.source_remove(timer);
            timer = 0;
            if (shared.pending === request)
                shared.pending = null;
            resolve(text);
        };
        try {
            const sel = global.display.get_selection();
            sel.transfer_async(Meta.SelectionType.SELECTION_DND, mime, -1, out, cancel, (_s, res) => {
                let text = '';
                try {
                    sel.transfer_finish(res);
                    out.close(null);
                    text = new TextDecoder().decode(out.steal_as_bytes().get_data());
                } catch (_) {}
                done(text);
            });
        } catch (_) {
            GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                done('');
                return GLib.SOURCE_REMOVE;
            });
        }
    });
    shared.pending = request;
    return request;
}

function _readSelectionDndUris() {
    if (_readingDndSelection)
        return;
    try {
        const sel = global.display?.get_selection?.();
        const mimes = sel?.get_mimetypes?.(Meta.SelectionType.SELECTION_DND) || [];
        const mime = mimes.includes('text/uri-list')
            ? 'text/uri-list'
            : (mimes.includes('x-special/gnome-copied-files') ? 'x-special/gnome-copied-files' : null);
        if (!mime) return;
        _readingDndSelection = true;
        readDndText(mime).then(text => {
            _readingDndSelection = false;
            const parsed = _parseUriListText(text);
            if (parsed.length > 0)
                _activeDndPaths = parsed;
        });
    } catch (_) {
        _readingDndSelection = false;
    }
}

function _isPointOverDock(x, y) {
    for (const info of _docks) {
        const box = info.dash?._boxContainer ?? info.dash;
        if (!box || !box.visible) continue;
        try {
            const [bx, by] = box.get_transformed_position();
            const [bw, bh] = box.get_transformed_size();
            if (x >= bx - 12 && x <= bx + bw + 12 && y >= by - 24 && y <= by + bh + 24)
                return true;
        } catch (_) {}
    }
    return false;
}

function _configPath() {
    return GLib.build_filenamev([GLib.get_user_config_dir(), 'macW1Y', 'dock-stacks.json']);
}

function _loadPinned() {
    const path = _configPath();
    try {
        if (!GLib.file_test(path, GLib.FileTest.EXISTS)) {
            _pinnedPaths = [];
            return;
        }
        const [ok, bytes] = GLib.file_get_contents(path);
        if (!ok || !bytes) {
            _pinnedPaths = [];
            return;
        }
        const data = JSON.parse(new TextDecoder().decode(bytes));
        if (Array.isArray(data)) {
            _pinnedPaths = data
                .map(x => (typeof x === 'string' ? x : x?.path))
                .filter(p => typeof p === 'string' && p.length > 0 && GLib.file_test(p, GLib.FileTest.EXISTS));
        } else {
            _pinnedPaths = [];
        }
    } catch (_) {
        _pinnedPaths = [];
    }
}

function _savePinned() {
    const path = _configPath();
    try {
        GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755);
        GLib.file_set_contents(path, JSON.stringify(_pinnedPaths, null, 2));
    } catch (e) {
        console.warn(`[dockStacks] save failed: ${e}`);
    }
}

export function pinPath(targetPath, insertIndex = -1) {
    if (!targetPath || !GLib.file_test(targetPath, GLib.FileTest.EXISTS))
        return false;
    const existingIdx = _pinnedPaths.indexOf(targetPath);
    if (existingIdx < 0) {
        _justPinnedPath = targetPath;
        if (insertIndex >= 0 && insertIndex <= _pinnedPaths.length)
            _pinnedPaths.splice(insertIndex, 0, targetPath);
        else
            _pinnedPaths.push(targetPath);
        _savePinned();
        _queueRebuildAll();
    } else if (insertIndex >= 0 && insertIndex !== existingIdx) {
        _pinnedPaths.splice(existingIdx, 1);
        const bounded = Math.min(Math.max(0, insertIndex), _pinnedPaths.length);
        _pinnedPaths.splice(bounded, 0, targetPath);
        _savePinned();
        _queueRebuildAll();
    }
    return true;
}

export function unpinPath(targetPath) {
    const idx = _pinnedPaths.indexOf(targetPath);
    if (idx < 0)
        return false;
    let animated = false;
    for (const info of _docks) {
        const built = info.items?.find(b => b.path === targetPath);
        if (built?.item && built.item.get_stage?.()) {
            animated = true;
            try {
                built.item.remove_all_transitions();
                built.item.set_pivot_point(0.5, 0.5);
                built.item.ease({
                    width: 0,
                    opacity: 0,
                    scale_x: 0.25,
                    scale_y: 0.25,
                    duration: 180,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            } catch (_) {}
        }
    }
    if (animated) {
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 185, () => {
            const curIdx = _pinnedPaths.indexOf(targetPath);
            if (curIdx >= 0) {
                _pinnedPaths.splice(curIdx, 1);
                _savePinned();
                _queueRebuildAll();
            }
            return GLib.SOURCE_REMOVE;
        });
        return true;
    }
    _pinnedPaths.splice(idx, 1);
    _savePinned();
    _queueRebuildAll();
    return true;
}

function _isDir(path) {
    return GLib.file_test(path, GLib.FileTest.IS_DIR);
}

function _openUri(uri) {
    try {
        const ctx = global.create_app_launch_context?.(0, -1) ?? null;
        Gio.AppInfo.launch_default_for_uri(uri, ctx);
    } catch (e) {
        try {
            const proc = Gio.Subprocess.new(['gio', 'open', uri], Gio.SubprocessFlags.NONE);
            proc.wait_check_async(null, () => {});
        } catch (e2) {
            console.warn(`[dockStacks] failed to open ${uri}: ${e}`);
        }
    }
}

function _moveOrCopyFile(srcPath, destDir) {
    try {
        if (!_isDir(destDir))
            return false;
        const src = Gio.File.new_for_path(srcPath);
        if (!src.query_exists(null))
            return false;
        const baseName = src.get_basename();
        let dest = Gio.File.new_for_path(GLib.build_filenamev([destDir, baseName]));
        let idx = 1;
        while (dest.query_exists(null) && idx < 100) {
            const dot = baseName.lastIndexOf('.');
            const stem = dot > 0 ? baseName.slice(0, dot) : baseName;
            const ext = dot > 0 ? baseName.slice(dot) : '';
            dest = Gio.File.new_for_path(GLib.build_filenamev([destDir, `${stem} (${idx++})${ext}`]));
        }
        try {
            return src.move(dest, Gio.FileCopyFlags.NONE, null, null);
        } catch (_) {
            if (src.copy(dest, Gio.FileCopyFlags.NONE, null, null)) {
                try { src.delete(null); } catch (_d) {}
                return true;
            }
        }
    } catch (e) {
        console.warn(`[dockStacks] move/copy failed: ${e}`);
    }
    return false;
}

function _ellipsize(name) {
    return name.length > NAME_LIMIT ? `${name.slice(0, NAME_LIMIT - 1)}…` : name;
}

function _readLabelStyling() {
    let blur = 20;
    let tint = 20;
    let shadow = 25;
    try {
        const confPath = GLib.build_filenamev([GLib.get_user_config_dir(), 'mac-styling', 'styling.json']);
        if (GLib.file_test(confPath, GLib.FileTest.EXISTS)) {
            const [ok, bytes] = GLib.file_get_contents(confPath);
            if (ok) {
                const conf = JSON.parse(new TextDecoder().decode(bytes));
                if (typeof conf.label_blur === 'number') blur = conf.label_blur;
                if (typeof conf.label_tint === 'number') tint = conf.label_tint;
                if (typeof conf.label_shadow === 'number') shadow = conf.label_shadow;
            }
        }
    } catch (_) {}
    return { blur, tint, shadow };
}

function _applyFanLabelStyle(label, dark) {
    const { tint, shadow } = _readLabelStyling();
    const tintAlpha = Math.max(0.06, Math.min(0.88, (tint / 100.0) * 0.72 + 0.08)).toFixed(3);
    const shAlpha = ((shadow / 100.0) * 0.65).toFixed(3);
    const shBlur = Math.max(2, Math.round(shadow * 0.45));
    if (dark) {
        label.set_style(
            `background-color: rgba(34, 34, 38, ${tintAlpha}) !important; ` +
            `color: #f5f5f7 !important; ` +
            `border: 1px solid rgba(255, 255, 255, 0.14) !important; ` +
            `border-radius: 9999px !important; ` +
            `box-shadow: 0 0 1.5px rgba(255, 255, 255, 0.10), 0 2px ${shBlur}px rgba(0, 0, 0, ${shAlpha}) !important; ` +
            `text-shadow: 0 1px 2px rgba(0, 0, 0, 0.45) !important;`
        );
    } else {
        label.set_style(
            `background-color: rgba(245, 245, 247, ${tintAlpha}) !important; ` +
            `color: #1c1c1e !important; ` +
            `border: 1px solid rgba(0, 0, 0, 0.10) !important; ` +
            `border-radius: 9999px !important; ` +
            `box-shadow: 0 0 1.5px rgba(0, 0, 0, 0.08), 0 2px ${shBlur}px rgba(0, 0, 0, ${shAlpha}) !important;`
        );
    }
    try {
        applyLabelBlur(label);
    } catch (_) {}
}

function _loadStyledLabel(text, dark) {
    const label = new St.Label({
        text: _ellipsize(text),
        style_class: dark ? 'dash-label kiwi-fan-label dark' : 'dash-label kiwi-fan-label',
        y_align: Clutter.ActorAlign.CENTER,
    });
    _applyFanLabelStyle(label, dark);
    return label;
}

function _buildItemIcon(path, iconSize, gicon, thumbPath) {
    if (thumbPath && GLib.file_test(thumbPath, GLib.FileTest.EXISTS)) {
        try {
            const pb = GdkPixbuf.Pixbuf.new_from_file_at_scale(thumbPath, iconSize, iconSize, true);
            if (pb) {
                const img = St.ImageContent.new_with_preferred_size(pb.get_width(), pb.get_height());
                img.set_bytes(pb.read_pixel_bytes(),
                    pb.get_has_alpha() ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888,
                    pb.get_width(), pb.get_height(), pb.get_rowstride());
                return new St.Bin({
                    style_class: 'kiwi-fan-icon kiwi-fan-thumbnail',
                    width: pb.get_width(),
                    height: pb.get_height(),
                    child: new St.Widget({ width: pb.get_width(), height: pb.get_height(), content: img }),
                });
            }
        } catch (_) {}
    }
    return new St.Icon({
        style_class: 'kiwi-fan-icon kiwi-fan-file-icon',
        gicon: gicon || Gio.content_type_get_icon('application/octet-stream'),
        icon_size: iconSize,
    });
}

function _readFolderEntries(folderPath, callback) {
    const dir = Gio.File.new_for_path(folderPath);
    dir.enumerate_children_async(
        LIST_ATTRIBUTES,
        Gio.FileQueryInfoFlags.NONE,
        GLib.PRIORITY_DEFAULT,
        null,
        (_src, res) => {
            const entries = [];
            try {
                const enumerator = dir.enumerate_children_finish(res);
                let info;
                while ((info = enumerator.next_file(null)) !== null) {
                    if (info.get_is_hidden() || info.get_is_backup())
                        continue;
                    const name = info.get_name();
                    const childPath = GLib.build_filenamev([folderPath, name]);
                    const mtime = info.get_modification_date_time()?.to_unix() || 0;
                    entries.push({
                        name: info.get_display_name() || name,
                        path: childPath,
                        uri: Gio.File.new_for_path(childPath).get_uri(),
                        gicon: info.get_icon(),
                        thumbPath: info.get_attribute_byte_string('thumbnail::path'),
                        mtime,
                    });
                }
                enumerator.close(null);
            } catch (_) {}
            entries.sort((a, b) => b.mtime - a.mtime);
            callback(entries.slice(0, MAX_FILES));
        }
    );
}

function _closeMenu() {
    if (_menuCaptureId) {
        try { global.stage.disconnect(_menuCaptureId); } catch (_) {}
        _menuCaptureId = 0;
    }
    if (_menuGrab) {
        try { Main.popModal(_menuGrab); } catch (_) {}
        _menuGrab = null;
    }
    if (_activeMenu) {
        try {
            _activeMenu.close(false);
            Main.uiGroup.remove_child(_activeMenu.actor);
            _activeMenu.destroy();
        } catch (_) {}
        _activeMenu = null;
    }
}

function _showItemContextMenu(entry, itemActor, info) {
    _closeMenu();
    _closeFan();

    const menu = new PopupMenu.PopupMenu(itemActor, 0.5, St.Side.BOTTOM);
    Main.uiGroup.add_child(menu.actor);

    const isDir = _isDir(entry.path);
    const openLabel = isDir
        ? t('open_in_finder', 'Open in Finder')
        : t('open', 'Open');
    menu.addAction(openLabel, () => {
        _closeMenu();
        _openUri(Gio.File.new_for_path(entry.path).get_uri());
    });
    menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
    menu.addAction(t('remove_from_dock', 'Remove from Dock'), () => {
        _closeMenu();
        unpinPath(entry.path);
    });

    menu.open(true);
    _activeMenu = menu;
    menu.connect('open-state-changed', (_m, isOpen) => {
        if (!isOpen && _activeMenu === menu) {
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                if (_activeMenu === menu)
                    _closeMenu();
                return GLib.SOURCE_REMOVE;
            });
        }
    });
    try {
        _menuGrab = Main.pushModal(menu.actor);
    } catch (_) {}
    _menuCaptureId = global.stage.connect('captured-event', (_st, ev) => {
        const et = ev.type();
        if (et === Clutter.EventType.KEY_PRESS && ev.get_key_symbol() === Clutter.KEY_Escape) {
            _closeMenu();
            return Clutter.EVENT_STOP;
        }
        if (et === Clutter.EventType.BUTTON_PRESS) {
            const [bx, by] = ev.get_coords();
            const [mx, my] = menu.actor.get_transformed_position();
            const [mw, mh] = menu.actor.get_transformed_size();
            if (bx < mx || bx > mx + mw || by < my || by > my + mh) {
                _closeMenu();
                return Clutter.EVENT_STOP;
            }
        }
        return Clutter.EVENT_PROPAGATE;
    });
}

function _closeFan() {
    if (!_activeFan)
        return;
    const { overlay, grab, rows, info, dragCleanup, trackId } = _activeFan;
    _activeFan = null;
    if (trackId) {
        try { global.stage.disconnect(trackId); } catch (_) {}
    }
    if (dragCleanup) {
        try { dragCleanup(); } catch (_) {}
    }
    try { Main.popModal(grab); } catch (_) {}
    if (info?.container) {
        try {
            info.dash.requiresVisibility = false;
            info.container._ignoreHover = false;
            info.container._box?.sync_hover?.();
            info.container._updateDashVisibility?.();
        } catch (_) {}
    }
    overlay.reactive = false;
    rows.forEach((row, idx) => {
        const delay = (rows.length - 1 - idx) * ROW_STAGGER;
        row.label?.ease({ opacity: 0, duration: ROW_ANIMATION, delay, mode: Clutter.AnimationMode.EASE_IN_QUAD });
        row.ease({
            translation_x: 0,
            translation_y: row._startYOffset || 0,
            opacity: 0,
            duration: ROW_ANIMATION,
            delay,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onStopped: () => {
                if (idx === 0) {
                    try {
                        Main.layoutManager.removeChrome(overlay);
                        overlay.destroy();
                    } catch (_) {}
                }
            },
        });
    });
    if (rows.length === 0) {
        try {
            Main.layoutManager.removeChrome(overlay);
            overlay.destroy();
        } catch (_) {}
    }
}

function _showFolderFan(entry, buttonActor, info) {
    _closeFan();
    _closeMenu();

    _readFolderEntries(entry.path, entries => {
        if (!_enabled)
            return;

        const scale = scaleFactor();
        const dark = prefersDark();
        const iconPx = Math.round(info.dash.iconSize * FILE_ICON_SCALE);
        const [bx, by] = buttonActor.get_transformed_position();
        const [bw] = buttonActor.get_transformed_size();
        const anchorX = bx + bw / 2;
        const anchorY = by;

        const overlay = new St.Widget({
            reactive: true,
            width: global.stage.width,
            height: global.stage.height,
        });
        Main.layoutManager.addChrome(overlay, { affectsStruts: false, trackFullscreen: false });

        const rows = [];
        const spacing = Math.round(iconPx * ROW_SPACING);

        const buildRow = (labelText, iconWidget, index, onActivate, dragPath = null) => {
            const row = new St.BoxLayout({
                reactive: true,
                track_hover: true,
                style: 'spacing: 10px;',
            });
            const label = _loadStyledLabel(labelText, dark);
            label.opacity = 0;
            row.label = label;
            row.add_child(label);
            row.add_child(iconWidget);
            overlay.add_child(row);

            const [, prefW] = row.get_preferred_width(-1);
            const [, prefH] = row.get_preferred_height(-1);
            const [, iconW] = iconWidget.get_preferred_width(-1);
            const mon = Main.layoutManager.findMonitorForActor(buttonActor) || Main.layoutManager.primaryMonitor;
            const arcX = Math.round(index * 4.5 * scale + (index * index) * 0.45 * scale);

            const rawTargetX = Math.round(anchorX + arcX - prefW + iconW / 2);
            const targetX = Math.max(
                mon.x + EDGE_MARGIN,
                Math.min(mon.x + mon.width - EDGE_MARGIN - prefW, rawTargetX)
            );
            const baseBottomY = Math.round(anchorY - 10 * scale - iconPx * 0.45);
            const targetY = Math.max(
                mon.y + EDGE_MARGIN,
                Math.round(baseBottomY - index * spacing - prefH / 2)
            );

            const tilt = FAN_START + index * FAN_STEP;
            row._fanMeta = { index, prefW, prefH, iconW, arcX, mon };
            row.set_position(targetX, targetY);
            row.set_pivot_point(0.85, 0.5);
            row.set_content_scaling_filters?.(Clutter.ScalingFilter.TRILINEAR, Clutter.ScalingFilter.LINEAR);
            iconWidget.set_content_scaling_filters?.(Clutter.ScalingFilter.TRILINEAR, Clutter.ScalingFilter.LINEAR);
            row._startYOffset = anchorY - targetY;
            row.translation_y = row._startYOffset;
            row.opacity = 0;

            const delay = index * ROW_STAGGER;
            row.ease({
                translation_y: 0,
                rotation_angle_z: tilt,
                opacity: 255,
                duration: ROW_ANIMATION,
                delay,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
            label.ease({
                opacity: 255,
                duration: ROW_ANIMATION,
                delay: delay + 30,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });

            if (dragPath) {
                let pressed = false, dragging = false, px = 0, py = 0, dragPill = null, capId = 0;
                const clearDrag = () => {
                    if (capId) {
                        try { overlay.disconnect(capId); } catch (_) {}
                        capId = 0;
                    }
                    if (dragPill) {
                        try { dragPill.destroy(); } catch (_) {}
                        dragPill = null;
                    }
                    pressed = false;
                    dragging = false;
                };
                row.connect('destroy', clearDrag);
                row.connect('button-press-event', (_a, ev) => {
                    if (ev.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
                    [px, py] = ev.get_coords();
                    pressed = true;
                    dragging = false;
                    capId = overlay.connect('captured-event', (_st, cev) => {
                        const et = cev.type();
                        if ((et === Clutter.EventType.MOTION || et === Clutter.EventType.TOUCH_UPDATE) && pressed) {
                            const [mx, my] = cev.get_coords();
                            if (!dragging && Math.hypot(mx - px, my - py) >= DRAG_THRESHOLD_PX) {
                                dragging = true;
                                dragPill = _loadStyledLabel(GLib.path_get_basename(dragPath), dark);
                                dragPill.set_position(Math.round(mx - 12), Math.round(my - 12));
                                Main.layoutManager.uiGroup.add_child(dragPill);
                            } else if (dragging && dragPill) {
                                dragPill.set_position(Math.round(mx - 12), Math.round(my - 12));
                            }
                            return Clutter.EVENT_PROPAGATE;
                        }
                        if ((et === Clutter.EventType.TOUCH_END ||
                            (et === Clutter.EventType.BUTTON_RELEASE && cev.get_button() === 1)) && pressed) {
                            const [rx, ry] = cev.get_coords();
                            const wasDragging = dragging;
                            clearDrag();
                            if (wasDragging) {
                                if (!globalThis._macDockStacksDropFile?.(rx, ry, dragPath)) {
                                    const desktopDir = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DESKTOP);
                                    if (desktopDir)
                                        _moveOrCopyFile(dragPath, desktopDir);
                                }
                                _closeFan();
                            } else {
                                _closeFan();
                                onActivate();
                            }
                            return Clutter.EVENT_STOP;
                        }
                        return Clutter.EVENT_PROPAGATE;
                    });
                    return Clutter.EVENT_STOP;
                });
            } else {
                row.connect('button-release-event', (_a, ev) => {
                    if (ev.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
                    _closeFan();
                    onActivate();
                    return Clutter.EVENT_STOP;
                });
            }

            rows.push(row);
        };

        // 11 files bottom-to-top, then "Open in Finder" at the top
        entries.forEach((child, idx) => {
            const iconWidget = _buildItemIcon(child.path, iconPx, child.gicon, child.thumbPath);
            buildRow(child.name, iconWidget, idx, () => _openUri(child.uri), child.path);
        });

        const moreBtn = new St.Bin({
            style_class: dark ? 'kiwi-fan-more dark' : 'kiwi-fan-more',
            width: iconPx,
            height: iconPx,
            child: new St.Icon({
                style_class: dark ? 'kiwi-fan-more-icon dark' : 'kiwi-fan-more-icon',
                icon_name: 'mail-forward-symbolic',
                icon_size: Math.round(iconPx * 0.45),
            }),
        });
        buildRow(
            t('open_in_finder', 'Open in Finder'),
            moreBtn,
            entries.length,
            () => _openUri(Gio.File.new_for_path(entry.path).get_uri()),
            null
        );

        let lastAnchorX = Math.round(anchorX);
        let lastAnchorY = Math.round(anchorY);
        const trackId = global.stage.connect('before-update', () => {
            if (!_activeFan || _activeFan.overlay !== overlay)
                return;
            try {
                if (!buttonActor.get_stage?.())
                    return;
                const [nbx, nby] = buttonActor.get_transformed_position();
                const [nbw] = buttonActor.get_transformed_size();
                const curX = Math.round(nbx + nbw / 2);
                const curY = Math.round(nby);
                if (curX === lastAnchorX && curY === lastAnchorY)
                    return;
                lastAnchorX = curX;
                lastAnchorY = curY;
                const baseBottomY = Math.round(curY - 10 * scale - iconPx * 0.45);
                for (const r of rows) {
                    const m = r._fanMeta;
                    if (!m) continue;
                    const rx = Math.max(
                        m.mon.x + EDGE_MARGIN,
                        Math.min(m.mon.x + m.mon.width - EDGE_MARGIN - m.prefW, Math.round(curX + m.arcX - m.prefW + m.iconW / 2))
                    );
                    const ry = Math.max(
                        m.mon.y + EDGE_MARGIN,
                        Math.round(baseBottomY - m.index * spacing - m.prefH / 2)
                    );
                    r.set_position(rx, ry);
                    r._startYOffset = curY - ry;
                }
            } catch (_) {}
        });

        overlay.connect('motion-event', (_a, ev) => {
            if (info?.container) {
                try {
                    const [mx, my] = ev.get_coords();
                    const [cx, cy] = info.container.get_transformed_position();
                    const [cw, ch] = info.container.get_transformed_size();
                    if (mx >= cx - 10 && mx <= cx + cw + 10 && my >= cy - 16 && my <= cy + ch + 16) {
                        info.container.delegate?._startAnimation?.();
                        Main.extensionManager.lookup('cupertino-dock-lite@rinzler69-wastaken.github.com')?.stateObj?._startAnimation?.();
                    }
                } catch (_) {}
            }
            return Clutter.EVENT_PROPAGATE;
        });

        overlay.connect('button-press-event', () => {
            _closeFan();
            return Clutter.EVENT_STOP;
        });
        overlay.connect('key-press-event', (_a, ev) => {
            const sym = ev.get_key_symbol();
            if (sym === Clutter.KEY_Escape) {
                _closeFan();
                return Clutter.EVENT_STOP;
            }
            if (sym === Clutter.KEY_Print || sym === Clutter.KEY_Sys_Req || sym === Clutter.KEY_3270_PrintScreen) {
                _closeFan();
                GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    try { Main.screenshotUI?.open(); } catch (_) {}
                    return GLib.SOURCE_REMOVE;
                });
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        const grab = Main.pushModal(overlay);
        if (info?.container) {
            try {
                info.dash.requiresVisibility = true;
                info.container._updateDashVisibility?.();
            } catch (_) {}
        }
        _activeFan = { overlay, grab, rows, info, trackId };
    });
}

function _stackIconWidget(entry, dash) {
    const scale = scaleFactor();
    const box = new St.Widget({
        style_class: 'kiwi-downloads-stack',
        layout_manager: new Clutter.BinLayout(),
        width: Math.round(dash.iconSize * scale),
        height: Math.round(dash.iconSize * scale),
    });
    const isDir = _isDir(entry.path);
    let gicon = null;
    try {
        const f = Gio.File.new_for_path(entry.path);
        const fi = f.query_info('standard::icon', Gio.FileQueryInfoFlags.NONE, null);
        gicon = fi.get_icon();
    } catch (_) {}
    if (!gicon) {
        gicon = Gio.content_type_get_icon(isDir ? 'inode/directory' : 'application/octet-stream');
    }
    const icon = new St.Icon({
        gicon,
        icon_size: dash.iconSize,
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
    });
    icon.set_pivot_point(0.5, 0.5);
    icon.set_scale(0.88, 0.88);
    box.add_child(icon);
    return box;
}

function _bindDndDelegate(strip, dash) {
    strip.reactive = true;
    strip._delegate = {
        handleDragOver: (source, actor, x, y, time) => {
            try {
                const [sx, sy] = strip.get_transformed_position();
                const [dx, dy] = dash.get_transformed_position();
                return dash.handleDragOver(source, actor, sx + x - dx, sy + y - dy, time);
            } catch (_) {
                return dash.handleDragOver?.(source, actor, x, y, time);
            }
        },
        acceptDrop: (source, actor, x, y, time) => {
            try {
                const [sx, sy] = strip.get_transformed_position();
                const [dx, dy] = dash.get_transformed_position();
                return dash.acceptDrop(source, actor, sx + x - dx, sy + y - dy, time);
            } catch (_) {
                return dash.acceptDrop?.(source, actor, x, y, time);
            }
        },
    };
}

function _adoptTrashToStrip(info) {
    if (!info?.dash?._box || !info?.dash?._boxContainer || !info.strip)
        return;
    const trashActor = info.dash._box.get_children().find(isTrashItem) ??
        info.trashStrip?.get_children?.()?.find(isTrashItem) ?? null;
    if (!trashActor)
        return;
    if (!info.trashStrip) {
        info.trashStrip = makeStrip(info.dash, 'kiwi-trash-strip');
        _bindDndDelegate(info.trashStrip, info.dash);
        info.dash._macTrashStrip = info.trashStrip;
    }
    if (info.trashStrip.get_parent() !== info.dash._boxContainer) {
        info.dash._boxContainer.insert_child_above(info.trashStrip, info.strip);
    } else {
        info.dash._boxContainer.set_child_above_sibling(info.trashStrip, info.strip);
    }
    if (trashActor.get_parent() !== info.trashStrip) {
        trashActor.get_parent()?.remove_child(trashActor);
        info.trashStrip.add_child(trashActor);
        trashActor.visible = true;
        try { trashActor.show?.(false); } catch (_) {}
    }
    info.trashStrip.show();
}

function _restoreTrashToBox(info) {
    if (!info?.trashStrip || !info?.dash?._box)
        return;
    for (const child of [...info.trashStrip.get_children()]) {
        info.trashStrip.remove_child(child);
        info.dash._box.add_child(child);
        child.visible = true;
        try { child.show?.(false); } catch (_) {}
    }
    if (info.trashStrip.get_parent())
        info.trashStrip.get_parent().remove_child(info.trashStrip);
    info.trashStrip.hide();
}

function _isPointOverTrash(info, x, y) {
    const trashActor = info.trashStrip?.get_children?.()?.find(isTrashItem) ??
        info.dash?._box?.get_children?.()?.find(isTrashItem) ?? null;
    if (!trashActor || !trashActor.visible)
        return false;
    try {
        const [tx, ty] = trashActor.get_transformed_position();
        const [tw, th] = trashActor.get_transformed_size();
        return tw > 0 && th > 0 &&
            x >= tx + 4 && x <= tx + tw - 4 &&
            y >= ty + 4 && y <= ty + th - 4;
    } catch (_) {
        return false;
    }
}

function _clearFolderHover(info) {
    if (info?.hoveredFolder) {
        const btn = info.hoveredFolder;
        info.hoveredFolder = null;
        try {
            btn.remove_transition('scale_x');
            btn.remove_transition('scale_y');
            btn.ease({
                scale_x: 1,
                scale_y: 1,
                duration: 120,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
            btn.set_style(null);
        } catch (_) {}
    }
}

function _hideDropPlaceholder(info, immediate = false) {
    if (!info)
        return;
    info.dropPlaceholderVisible = false;
    info.dropPlaceholderPos = -1;
    const slot = info.dropPlaceholder;
    if (!slot)
        return;
    info.dropPlaceholder = null;
    const finalize = () => {
        try { slot.destroy(); } catch (_) {}
        if (_pinnedPaths.length === 0 && !info.dropPlaceholderVisible && info.strip) {
            if (info.separator) {
                try { info.separator.destroy(); } catch (_) {}
                info.separator = null;
            }
            _restoreTrashToBox(info);
            if (info.strip.get_parent())
                info.strip.get_parent().remove_child(info.strip);
            info.strip.hide();
        }
        try { info.strip?.queue_relayout?.(); } catch (_) {}
        try { info.trashStrip?.queue_relayout?.(); } catch (_) {}
        try { info.dash?._boxContainer?.queue_relayout?.(); } catch (_) {}
    };
    if (immediate) {
        finalize();
        return;
    }
    try {
        slot.remove_transition('width');
        slot.ease({
            width: 0,
            opacity: 0,
            duration: 130,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: finalize,
        });
    } catch (_) {
        finalize();
    }
}

function _computeStripInsertIndex(info, x) {
    if (!info?.items || info.items.length === 0)
        return 0;
    try {
        const [sx] = info.strip.get_transformed_position();
        if (x < sx - 4)
            return info.items.length;
    } catch (_) {}
    for (let i = 0; i < info.items.length; i++) {
        const item = info.items[i].item;
        if (!item || !item.visible)
            continue;
        try {
            const [ix] = item.get_transformed_position();
            const [iw] = item.get_transformed_size();
            if (x < ix + iw / 2)
                return i;
        } catch (_) {}
    }
    return info.items.length;
}

function _setHoverState(x, y, active) {
    if (_hoverCleanupTimeoutId) {
        try { GLib.source_remove(_hoverCleanupTimeoutId); } catch (_) {}
        _hoverCleanupTimeoutId = 0;
    }
    if (!active || !_enabled) {
        _hoverInsertIndex = -1;
        for (const info of _docks) {
            _clearFolderHover(info);
            _hideDropPlaceholder(info, false);
        }
        return;
    }

    _hoverCleanupTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 700, () => {
        _hoverCleanupTimeoutId = 0;
        const [px, py, mods] = global.get_pointer();
        const lmbDown = (mods & Clutter.ModifierType.BUTTON1_MASK) !== 0;
        if (!lmbDown || !_isPointOverDock(px, py)) {
            _setHoverState(0, 0, false);
        } else {
            return GLib.SOURCE_CONTINUE;
        }
        return GLib.SOURCE_REMOVE;
    });

    let targetInfo = null;
    for (const info of _docks) {
        const box = info.dash?._boxContainer ?? info.dash;
        if (!box || !box.visible)
            continue;
        try {
            const [bx, by] = box.get_transformed_position();
            const [bw, bh] = box.get_transformed_size();
            if (x >= bx - 16 && x <= bx + bw + 16 && y >= by - 28 && y <= by + bh + 24) {
                targetInfo = info;
                break;
            }
        } catch (_) {}
    }

    for (const info of _docks) {
        if (info !== targetInfo) {
            _clearFolderHover(info);
            _hideDropPlaceholder(info, false);
        }
    }

    if (!targetInfo || _isPointOverTrash(targetInfo, x, y)) {
        _hoverInsertIndex = -1;
        if (targetInfo) {
            _clearFolderHover(targetInfo);
            _hideDropPlaceholder(targetInfo, false);
        }
        return;
    }

    for (const built of targetInfo.items) {
        if (!built.isDir || !targetInfo.strip.visible || !built.item.visible)
            continue;
        try {
            const [ix, iy] = built.item.get_transformed_position();
            const [iw, ih] = built.item.get_transformed_size();
            if (x >= ix + 2 && x <= ix + iw - 2 && y >= iy - 6 && y <= iy + ih + 6) {
                if (targetInfo.hoveredFolder !== built.button) {
                    _clearFolderHover(targetInfo);
                    targetInfo.hoveredFolder = built.button;
                    built.button.set_pivot_point(0.5, 0.5);
                    built.button.ease({
                        scale_x: 1.18,
                        scale_y: 1.18,
                        duration: 120,
                        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    });
                }
                _hoverInsertIndex = -1;
                _hideDropPlaceholder(targetInfo, false);
                return;
            }
        } catch (_) {}
    }

    _clearFolderHover(targetInfo);

    if (targetInfo.strip.get_parent() !== targetInfo.dash._boxContainer) {
        targetInfo.dash._boxContainer.insert_child_above(targetInfo.strip, targetInfo.dash._box);
    }
    targetInfo.strip.show();
    if (!targetInfo.separator && !dashEndsWithSeparator(targetInfo.dash)) {
        targetInfo.separator = makeDashSeparator(targetInfo.dash);
        targetInfo.strip.insert_child_at_index(targetInfo.separator, 0);
    }
    _adoptTrashToStrip(targetInfo);

    const idx = _computeStripInsertIndex(targetInfo, x);
    _hoverInsertIndex = idx;
    const scale = scaleFactor();
    const slotWidth = Math.round((targetInfo.dash.iconSize || 48) * scale);
    const childOffset = targetInfo.separator ? 1 : 0;

    if (!targetInfo.dropPlaceholder) {
        const slot = new St.Widget({
            name: 'kiwi-stacks-drop-placeholder',
            width: 2,
            height: slotWidth,
            y_align: Clutter.ActorAlign.CENTER,
            reactive: false,
            opacity: 0,
            style: 'background-color: transparent; border: none; box-shadow: none; margin: 0 4px;',
        });
        targetInfo.dropPlaceholder = slot;
        targetInfo.dropPlaceholderVisible = true;
        targetInfo.dropPlaceholderPos = idx;
        targetInfo.strip.insert_child_at_index(slot, childOffset + idx);
        slot.ease({
            width: slotWidth,
            opacity: 255,
            duration: 150,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
        try { targetInfo.strip?.queue_relayout?.(); } catch (_) {}
        try { targetInfo.trashStrip?.queue_relayout?.(); } catch (_) {}
        try { targetInfo.dash._boxContainer?.queue_relayout?.(); } catch (_) {}
    } else if (targetInfo.dropPlaceholderPos !== idx) {
        targetInfo.dropPlaceholderPos = idx;
        targetInfo.strip.set_child_at_index(targetInfo.dropPlaceholder, childOffset + idx);
        try { targetInfo.strip?.queue_relayout?.(); } catch (_) {}
        try { targetInfo.dash._boxContainer?.queue_relayout?.(); } catch (_) {}
    }
}

function _buildDockItem(entry, info) {
    const dash = info.dash;
    const isDir = _isDir(entry.path);
    const button = new St.Button({
        style_class: 'kiwi-downloads-item kiwi-stack-item',
        can_focus: true,
        track_hover: true,
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
    });
    button.set_child(_stackIconWidget(entry, dash));
    applyIconOffset(dash, button);

    button._delegate = {
        getDragActor: () => _stackIconWidget(entry, dash),
        getDragActorSource: () => button,
    };

    button.connect('clicked', () => {
        if (isDir)
            _showFolderFan(entry, button, info);
        else
            _openUri(Gio.File.new_for_path(entry.path).get_uri());
    });
    button.connect('button-press-event', (_a, ev) => {
        if (ev.get_button() === 3) {
            _closeFan();
            _showItemContextMenu(entry, button, info);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    });

    const draggable = DND.makeDraggable(button, {
        manualMode: false,
        dragActorMaxSize: Math.round((dash.iconSize || 48) * scaleFactor()),
        dragActorOpacity: 255,
    });
    draggable.connect('drag-begin', () => {
        _activeStackDrag = { entry, button, info, draggable };
        try { button.get_parent()?.hideLabel?.(); } catch (_) {}
        try { _closeMenu(); } catch (_) {}
        try { _closeFan(); } catch (_) {}
        try { info.dash.requiresVisibility = true; } catch (_) {}
        button.set_pivot_point(0.5, 0.5);
        button.remove_all_transitions();
        button.ease({
            opacity: 0,
            scale_x: 0.25,
            scale_y: 0.25,
            duration: 150,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
        const da = draggable._dragActor;
        if (da) {
            da.set_pivot_point(0.5, 0.5);
            da.scale_x = 0.78;
            da.scale_y = 0.78;
            da.ease({
                scale_x: 1.08,
                scale_y: 1.08,
                duration: 160,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        }
    });
    const finishStackDrag = (wasCancelled) => {
        const active = _activeStackDrag;
        if (active?.button === button)
            _activeStackDrag = null;
        try { info.dash.requiresVisibility = false; } catch (_) {}

        if (wasCancelled && active?.button === button) {
            const [px, py] = global.get_pointer();
            const overDock = _isPointOverDock(px, py);
            const actor = draggable._dragActor;
            draggable._dragActor = null;
            if (!overDock) {
                if (actor && actor.get_stage()) {
                    try {
                        actor.remove_all_transitions();
                        actor.set_pivot_point(0.5, 0.5);
                        actor.ease({
                            opacity: 0,
                            scale_x: 0.25,
                            scale_y: 0.25,
                            duration: 150,
                            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                            onComplete: () => {
                                try { actor.destroy(); } catch (_) {}
                            },
                        });
                    } catch (_) {
                        try { actor.destroy(); } catch (_d) {}
                    }
                }
                try {
                    global.display.get_sound_player().play_from_theme('trash-empty', 'Unpin', null);
                } catch (_) {}
                GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    unpinPath(entry.path);
                    return GLib.SOURCE_REMOVE;
                });
                return;
            }
            if (actor && actor.get_stage()) {
                try { actor.destroy(); } catch (_) {}
            }
            const currentIdx = _pinnedPaths.indexOf(entry.path);
            const targetIdx = _computeStripInsertIndex(info, px);
            const adjIdx = targetIdx > currentIdx ? targetIdx - 1 : targetIdx;
            if (currentIdx >= 0 && adjIdx !== currentIdx) {
                GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    pinPath(entry.path, adjIdx);
                    return GLib.SOURCE_REMOVE;
                });
                return;
            }
        }

        try {
            if (button.get_stage?.()) {
                button.remove_all_transitions();
                button.ease({
                    opacity: 255,
                    scale_x: 1.0,
                    scale_y: 1.0,
                    duration: 160,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            }
        } catch (_) {}
    };
    draggable.connect('drag-cancelled', () => finishStackDrag(true));
    draggable.connect('drag-end', (_d, _t, success) => {
        if (success)
            finishStackDrag(false);
    });

    const item = makeDashItem(dash, button, GLib.path_get_basename(entry.path));
    item.visible = true;
    item.opacity = 255;
    item.set_scale(1, 1);
    return { path: entry.path, item, button, isDir };
}

function _syncSeparator(info) {
    if (!info?.dash?._box || !info?.strip || !_enabled)
        return;
    const hasPinned = _pinnedPaths.length > 0;
    const dashHasSep = dashEndsWithSeparator(info.dash);
    if (!hasPinned || dashHasSep) {
        if (info.separator) {
            try { info.separator.destroy(); } catch (_) {}
            info.separator = null;
        }
    } else if (!info.separator) {
        info.separator = makeDashSeparator(info.dash);
        info.strip.insert_child_at_index(info.separator, 0);
    }
}

function _rebuildDockInfo(info) {
    if (!info?.strip)
        return;
    _activeStackDrag = null;
    _clearFolderHover(info);
    _hideDropPlaceholder(info, true);

    for (const built of info.items) {
        try { built.item.destroy(); } catch (_) {}
    }
    info.items = [];

    if (info.separator) {
        try { info.separator.destroy(); } catch (_) {}
        info.separator = null;
    }

    if (_pinnedPaths.length === 0) {
        _restoreTrashToBox(info);
        if (info.strip.get_parent())
            info.strip.get_parent().remove_child(info.strip);
        info.strip.hide();
        try { info.strip.queue_relayout(); } catch (_) {}
        try { info.trashStrip?.queue_relayout?.(); } catch (_) {}
        try { info.dash._boxContainer?.queue_relayout?.(); } catch (_) {}
        return;
    }

    if (info.strip.get_parent() !== info.dash._boxContainer) {
        info.dash._boxContainer.insert_child_above(info.strip, info.dash._box);
    }
    info.strip.show();
    if (!dashEndsWithSeparator(info.dash)) {
        info.separator = makeDashSeparator(info.dash);
        info.strip.add_child(info.separator);
    }

    for (const path of _pinnedPaths) {
        try {
            const built = _buildDockItem({ path }, info);
            info.strip.add_child(built.item);
            built.item.visible = true;
            if (path === _justPinnedPath) {
                built.item.set_pivot_point(0.5, 0.5);
                built.item.opacity = 0;
                built.item.set_scale(0.25, 0.25);
                built.item.ease({
                    opacity: 255,
                    scale_x: 1.0,
                    scale_y: 1.0,
                    duration: 240,
                    mode: Clutter.AnimationMode.EASE_OUT_BACK,
                });
                built.button.set_pivot_point(0.5, 0.5);
                built.button.set_scale(0.25, 0.25);
                built.button.ease({
                    scale_x: 1.0,
                    scale_y: 1.0,
                    duration: 240,
                    mode: Clutter.AnimationMode.EASE_OUT_BACK,
                });
            } else {
                built.item.opacity = 255;
                built.item.set_scale(1, 1);
            }
            info.items.push(built);
        } catch (e) {
            console.warn(`[dockStacks] build item failed for ${path}: ${e}`);
        }
    }
    _justPinnedPath = null;
    _adoptTrashToStrip(info);
    try { info.strip.queue_relayout(); } catch (_) {}
    try { info.trashStrip?.queue_relayout?.(); } catch (_) {}
    try { info.dash._boxContainer?.queue_relayout?.(); } catch (_) {}
}

function _queueRebuildAll() {
    if (_replaceId || !_enabled)
        return;
    _replaceId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        _replaceId = 0;
        for (const info of _docks)
            _rebuildDockInfo(info);
        return GLib.SOURCE_REMOVE;
    });
}

function _attachDock(dockContainer) {
    const dash = dashOf(dockContainer);
    if (!dash?._box || !dash._boxContainer)
        return;
    if (_docks.some(d => d.dash === dash))
        return;

    const strip = makeStrip(dash, 'kiwi-stacks-strip');
    _bindDndDelegate(strip, dash);
    if (_pinnedPaths.length > 0)
        dash._boxContainer.insert_child_above(strip, dash._box);

    const info = {
        dash,
        container: dockContainer,
        strip,
        trashStrip: null,
        separator: null,
        dropPlaceholder: null,
        dropPlaceholderVisible: false,
        dropPlaceholderPos: -1,
        hoveredFolder: null,
        items: [],
        signals: [],
    };

    const scheduleSepSync = () => {
        if (info.sepSyncId)
            return;
        info.sepSyncId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            info.sepSyncId = 0;
            _syncSeparator(info);
            return GLib.SOURCE_REMOVE;
        });
    };

    const boxAddedId = dash._box.connect('child-added', (_box, child) => {
        if (isTrashItem(child) && (info.strip.visible || _pinnedPaths.length > 0)) {
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                if (_enabled && (info.strip.visible || _pinnedPaths.length > 0))
                    _adoptTrashToStrip(info);
                return GLib.SOURCE_REMOVE;
            });
        }
        scheduleSepSync();
    });
    info.signals.push([dash._box, boxAddedId]);

    const boxRemovedId = dash._box.connect('child-removed', () => {
        scheduleSepSync();
    });
    info.signals.push([dash._box, boxRemovedId]);

    const destroyId = dash.connect('destroy', () => _detachDock(info, false));
    info.signals.push([dash, destroyId]);

    _docks.push(info);
    _rebuildDockInfo(info);
}

function _detachDock(info, removeActors = true) {
    if (info.sepSyncId) {
        try { GLib.source_remove(info.sepSyncId); } catch (_) {}
        info.sepSyncId = 0;
    }
    disconnectAll(info.signals);
    info.signals = [];
    if (removeActors) {
        _restoreTrashToBox(info);
    }
    if (info.dash && info.dash._macTrashStrip === info.trashStrip)
        delete info.dash._macTrashStrip;
    for (const built of info.items) {
        try { if (removeActors) built.item.destroy(); } catch (_) {}
    }
    info.items = [];
    if (removeActors) {
        try { info.dropPlaceholder?.destroy(); } catch (_) {}
        try { info.separator?.destroy(); } catch (_) {}
        try { info.strip?.destroy(); } catch (_) {}
        try { info.trashStrip?.destroy(); } catch (_) {}
    }
    const idx = _docks.indexOf(info);
    if (idx >= 0)
        _docks.splice(idx, 1);
}

function _dropPathsAt(x, y, paths) {
    if (!paths || paths.length === 0 || !_enabled)
        return false;
    const insertIdx = _hoverInsertIndex >= 0 ? _hoverInsertIndex : -1;
    let handled = false;
    for (const p of paths) {
        if (globalThis._macDockStacksDropFile?.(x, y, p))
            handled = true;
        else if (pinPath(p, insertIdx))
            handled = true;
    }
    _lastDropAt = Date.now();
    _setHoverState(0, 0, false);
    return handled;
}

export function enable() {
    if (_enabled)
        return;
    _enabled = true;
    _loadPinned();

    try {
        const cfgFile = Gio.File.new_for_path(_configPath());
        GLib.mkdir_with_parents(cfgFile.get_parent().get_path(), 0o755);
        _configMonitor = cfgFile.monitor_file(Gio.FileMonitorFlags.NONE, null);
        _configMonitorId = _configMonitor.connect('changed', (_m, _f, _o, ev) => {
            if (ev === Gio.FileMonitorEvent.CHANGED || ev === Gio.FileMonitorEvent.CREATED) {
                _loadPinned();
                _queueRebuildAll();
            }
        });
    } catch (_) {}

    try {
        const stylingFile = Gio.File.new_for_path(
            GLib.build_filenamev([GLib.get_user_config_dir(), 'mac-styling', 'styling.json'])
        );
        _stylingMonitor = stylingFile.monitor_file(Gio.FileMonitorFlags.NONE, null);
        _stylingMonitorId = _stylingMonitor.connect('changed', () => {
            if (_activeFan?.rows) {
                const dark = prefersDark();
                for (const row of _activeFan.rows) {
                    if (row.label)
                        _applyFanLabelStyle(row.label, dark);
                }
            }
        });
    } catch (_) {}

    globalThis._macDockStacksDropFile = (x, y, filePath) => {
        for (const info of _docks) {
            if (!info.strip?.visible)
                continue;
            for (const built of info.items) {
                if (!built.isDir || !built.item.visible || filePath === built.path)
                    continue;
                const [ix, iy] = built.item.get_transformed_position();
                const [iw, ih] = built.item.get_transformed_size();
                if (x >= ix + 2 && x <= ix + iw - 2 && y >= iy - 6 && y <= iy + ih + 6)
                    return _moveOrCopyFile(filePath, built.path);
            }
        }
        return false;
    };

    globalThis._macDockStacksPinPath = pinPath;
    globalThis._macDockStacksHover = _setHoverState;
    globalThis._macDockStacksOver = _isPointOverDock;
    globalThis._macDockStacksGetHoverIndex = () => _hoverInsertIndex;
    globalThis._macDockStacksPinDropped = _dropPathsAt;

    globalThis._macDockStacksPinAt = (x, y, filePath) => {
        if (_isPointOverDock(x, y))
            return pinPath(filePath, _hoverInsertIndex >= 0 ? _hoverInsertIndex : -1);
        return false;
    };

    watchDocks({
        attach: _attachDock,
        count: () => _docks.length,
        globalSignals: _globalSignals,
        sources: _sources,
    });

    if (!_stackDragMonitor) {
        _stackDragMonitor = {
            dragMotion: (dragEvent) => {
                if (!_activeStackDrag)
                    return DND.DragMotionResult.CONTINUE;
                const overDock = _isPointOverDock(dragEvent.x, dragEvent.y);
                return overDock ? DND.DragMotionResult.CONTINUE : DND.DragMotionResult.MOVE_DROP;
            },
        };
        DND.addDragMonitor(_stackDragMonitor);
    }

    try {
        const dnd = global.backend?.get_dnd?.();
        if (dnd) {
            _dndSignals.push([dnd, dnd.connect('dnd-enter', () => {
                _activeDndPaths = [];
                _lastDockDnd = null;
            })]);
            _dndSignals.push([dnd, dnd.connect('dnd-position-change', (_d, x, y) => {
                if (_isPointOverDock(x, y)) {
                    if (_activeDndPaths.length === 0)
                        _readSelectionDndUris();
                    _lastDockDnd = { x, y, ts: GLib.get_monotonic_time() };
                    _setHoverState(x, y, true);
                } else {
                    _lastDockDnd = null;
                    _setHoverState(0, 0, false);
                }
            })]);
            _dndSignals.push([dnd, dnd.connect('dnd-leave', () => {
                const last = _lastDockDnd;
                const capturedPaths = [..._activeDndPaths];
                _lastDockDnd = null;
                GLib.timeout_add(GLib.PRIORITY_DEFAULT, 45, () => {
                    try {
                        const [px, py, mods] = global.get_pointer();
                        const lmbDown = (mods & Clutter.ModifierType.BUTTON1_MASK) !== 0;
                        const overDock = _isPointOverDock(px, py) || Boolean(last);
                        const paths = _activeDndPaths.length > 0 ? [..._activeDndPaths] : capturedPaths;
                        const dropX = last ? last.x : px;
                        const dropY = last ? last.y : py;
                        const recentlyHandled = (Date.now() - _lastDropAt) < 500;
                        if (!lmbDown && overDock && paths.length > 0 && _enabled && !recentlyHandled) {
                            let overTrash = false;
                            for (const info of _docks) {
                                if (_isPointOverTrash(info, dropX, dropY)) {
                                    overTrash = true;
                                    break;
                                }
                            }
                            if (!overTrash) {
                                _dropPathsAt(dropX, dropY, paths);
                            }
                            for (const info of _docks) {
                                try { info.dash?._forceCleanupDragPlaceholder?.(); } catch (_) {}
                            }
                            _activeDndPaths = [];
                        } else if (!lmbDown) {
                            _setHoverState(0, 0, false);
                        }
                    } catch (_) {
                        _setHoverState(0, 0, false);
                    }
                    return GLib.SOURCE_REMOVE;
                });
            })]);
        }
    } catch (e) {
        console.warn(`[dockStacks] Meta.Dnd hook failed: ${e}`);
    }
}

export function disable() {
    _enabled = false;
    _activeStackDrag = null;
    if (_stackDragMonitor) {
        try { DND.removeDragMonitor(_stackDragMonitor); } catch (_) {}
        _stackDragMonitor = null;
    }
    if (_hoverCleanupTimeoutId) {
        try { GLib.source_remove(_hoverCleanupTimeoutId); } catch (_) {}
        _hoverCleanupTimeoutId = 0;
    }
    _closeFan();
    _closeMenu();
    for (const [obj, id] of _dndSignals) {
        try { obj.disconnect(id); } catch (_) {}
    }
    _dndSignals = [];
    _activeDndPaths = [];
    _lastDockDnd = null;
    _hoverInsertIndex = -1;
    if (_replaceId) {
        try { GLib.source_remove(_replaceId); } catch (_) {}
        _replaceId = 0;
    }
    if (_sources.watch) {
        try { GLib.source_remove(_sources.watch); } catch (_) {}
        _sources.watch = 0;
    }
    if (_configMonitor) {
        try { _configMonitor.disconnect(_configMonitorId); } catch (_) {}
        try { _configMonitor.cancel(); } catch (_) {}
        _configMonitor = null;
        _configMonitorId = 0;
    }
    if (_stylingMonitor) {
        try { _stylingMonitor.disconnect(_stylingMonitorId); } catch (_) {}
        try { _stylingMonitor.cancel(); } catch (_) {}
        _stylingMonitor = null;
        _stylingMonitorId = 0;
    }
    disconnectAll(_globalSignals);
    _globalSignals = [];
    delete globalThis._macDockStacksDropFile;
    delete globalThis._macDockStacksPinAt;
    delete globalThis._macDockStacksPinPath;
    delete globalThis._macDockStacksHover;
    delete globalThis._macDockStacksOver;
    delete globalThis._macDockStacksGetHoverIndex;
    delete globalThis._macDockStacksPinDropped;
    for (const info of [..._docks])
        _detachDock(info, true);
}
