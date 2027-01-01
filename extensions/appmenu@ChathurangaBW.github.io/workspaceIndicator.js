import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { t } from './mac_i18n.js';

// Setting `reactive` turns :insensitive on and off, which restyles all that is
// inside, twice per opening of Mission Control. This only stops the clicks.
function setClickable(actor, on) {
    if (actor._macClickable === on)
        return;
    actor._macClickable = on;
    Shell.util_set_hidden_from_pick(actor, !on);
}

const INDICATOR_NAME = 'appmenu@ChathurangaBW.github.io-workspace-indicator';
const PANEL_NORMAL_HEIGHT = 34;
const PANEL_EXPANDED_HEIGHT = 114;
const DEFAULT_THUMB_WIDTH = 128;
const DEFAULT_THUMB_HEIGHT = 72;

const ACCENT_COLOR_MAP = {
    'blue':   '#3579f7',
    'teal':   '#30b0c7',
    'green':  '#78b956',
    'yellow': '#f6c844',
    'orange': '#e9893a',
    'red':    '#ec5f5d',
    'pink':   '#e45c9c',
    'purple': '#9a54a3',
    'slate':  '#8c8b8c',
    'brown':  '#a27447',
};

let _interfaceSettings = null;
function getSystemAccentColor() {
    try {
        _interfaceSettings ??= new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
        const name = _interfaceSettings.get_string('accent-color');
        return ACCENT_COLOR_MAP[name] || '#ff6a00';
    } catch (_) {
        return '#ff6a00';
    }
}

function getWorkspaceNames() {
    try {
        const settings = new Gio.Settings({ schema_id: 'org.gnome.desktop.wm.preferences' });
        const names = settings.get_strv('workspace-names');
        return Array.isArray(names) ? names : [];
    } catch (_) {
        return [];
    }
}

function getWorkspaceName(index) {
    const names = getWorkspaceNames();
    const desk = t('desktop', t('bookmark_desktop', 'Desktop'));
    if (names[index] && names[index].trim()) {
        const val = names[index].trim();
        const m = val.match(/^Робочий стіл\s*(\d+)$/i);
        if (m) {
            return `${desk} ${m[1]}`;
        }
        return val;
    }
    return `${desk} ${index + 1}`;
}

// Desktops in the bar show the wallpaper, as in Mission Control
function getWallpaperStyle() {
    try {
        const settings = new Gio.Settings({ schema_id: 'org.gnome.desktop.background' });
        const dark = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' })
            .get_string('color-scheme') === 'prefer-dark';
        const uri = settings.get_string(dark ? 'picture-uri-dark' : 'picture-uri') || settings.get_string('picture-uri');
        const file = Gio.File.new_for_uri(uri);
        if (file.query_exists(null))
            return `background-color: #1c1e24; background-image: url("${file.get_uri()}"); background-size: cover;`;
    } catch (_) {}
    return 'background-color: rgba(40, 42, 48, 0.55);';
}

function setWorkspaceName(index, name) {
    try {
        const desk = t('desktop', t('bookmark_desktop', 'Desktop'));
        const settings = new Gio.Settings({ schema_id: 'org.gnome.desktop.wm.preferences' });
        const names = settings.get_strv('workspace-names') || [];
        while (names.length <= index) {
            names.push(`${desk} ${names.length + 1}`);
        }
        names[index] = name.trim() || `${desk} ${index + 1}`;
        settings.set_strv('workspace-names', names);
    } catch (e) {
        console.error(`[SpacesBar] Failed to save workspace name: ${e}`);
    }
}

function registerGClass(baseName, classDef) {
    let name = baseName;
    if (GObject.type_from_name(name)) {
        name = `${baseName}_${GLib.random_int()}`;
    }
    return GObject.registerClass({ GTypeName: name }, classDef);
}

export const MacMissionControlSpacesBar = registerGClass(
    'MacMissionControlSpacesBar',
class MacMissionControlSpacesBar extends St.BoxLayout {
    _init() {
        super._init({
            name: 'mac-spaces-bar',
            reactive: true,
            track_hover: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.START,
        });
        this.orientation = Clutter.Orientation.VERTICAL;

        this._isExpanded = false;
        this._isHiding = false;
        this._isRenaming = false;
        this._allowHover = false;
        this._activeRenameFinish = null;
        this._expandTimeoutId = 0;
        this._collapseTimeoutId = 0;
        this._stageMotionId = 0;
        this._labelButtons = [];
        this._labelWidgets = [];
        this._activeIdx = -1;
        this._pillAllocId = 0;


        this._labelsLayer = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            style: 'height: 34px;',
            reactive: true,
            track_hover: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });


        this._pillWrapper = new Clutter.Actor({
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.FILL,
        });


        this._pillIndicator = new St.Widget({
            style: 'background-color: rgba(255, 255, 255, 0.22); border-radius: 6px;',
            reactive: false,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.START,
            x_expand: false,
            y_expand: false,
            visible: false,
        });
        this._pillWrapper.add_child(this._pillIndicator);
        this._labelsLayer.add_child(this._pillWrapper);


        this._buttonsBox = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            y_align: Clutter.ActorAlign.CENTER,
            x_align: Clutter.ActorAlign.CENTER,
            style: 'height: 34px;',
            reactive: true,
            track_hover: true,
        });
        this._labelsLayer.add_child(this._buttonsBox);

        this._labelsBox = this._labelsLayer;
        this.add_child(this._labelsBox);


        this._thumbnailsBox = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            y_align: Clutter.ActorAlign.START,
            x_align: Clutter.ActorAlign.CENTER,
            style: 'margin-top: 10px; margin-bottom: 6px;',
            visible: false,
            reactive: true,
            track_hover: true,
        });
        this.add_child(this._thumbnailsBox);

        this.connect('notify::hover', () => {
            if (!this._allowHover || this._isHiding || !Main.overview.visible || Main.overview._hiding) {
                return;
            }
            if (this.hover) {
                this._requestExpand();
            } else {
                this._requestCollapse();
            }
        });

        this._thumbnailsBox.connect('notify::hover', () => {
            if (!this._allowHover || this._isHiding || !Main.overview.visible || Main.overview._hiding) {
                return;
            }
            if (this._thumbnailsBox.hover) {
                if (this._collapseTimeoutId) {
                    GLib.source_remove(this._collapseTimeoutId);
                    this._collapseTimeoutId = 0;
                }
            } else {
                this._requestCollapse();
            }
        });
    }

    _isPointerInSpacesBar() {
        try {
            const [px, py] = global.get_pointer();
            const [sx, sy] = this.get_transformed_position();
            const [sw, sh] = this.get_transformed_size();
            const top = 0;
            const bottom = Math.max(sy + sh, this._isExpanded ? PANEL_EXPANDED_HEIGHT : PANEL_NORMAL_HEIGHT);
            const left = Math.max(0, sx - 20);
            const right = sx + sw + 20;
            return (px >= left && px <= right && py >= top && py <= bottom);
        } catch (_) {
            return false;
        }
    }

    _requestExpand() {
        if (!this._allowHover || this._isHiding || !Main.overview.visible || Main.overview._hiding) {
            return;
        }
        if (this._isExpanded) return;

        if (this._collapseTimeoutId) {
            GLib.source_remove(this._collapseTimeoutId);
            this._collapseTimeoutId = 0;
        }

        if (this._expandTimeoutId) return;

        this._expandTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 180, () => {
            this._expandTimeoutId = 0;
            if (!this._allowHover || this._isHiding || !Main.overview.visible || Main.overview._hiding) {
                return GLib.SOURCE_REMOVE;
            }
            if (this._isPointerInSpacesBar() || this.hover) {
                this._expand();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _requestCollapse() {
        if (this._isRenaming) return;
        if (!this._isExpanded) return;

        if (this._expandTimeoutId) {
            GLib.source_remove(this._expandTimeoutId);
            this._expandTimeoutId = 0;
        }

        if (this._collapseTimeoutId) return;

        this._collapseTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
            this._collapseTimeoutId = 0;
            if (this._isRenaming) return GLib.SOURCE_REMOVE;
            if (!this._isPointerInSpacesBar()) {
                this._collapse();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _startStageMotionTracking() {
        if (this._stageMotionId) return;
        this._stageMotionId = global.stage.connect('motion-event', (_actor, event) => {
            if (!this._isExpanded || this._isRenaming) return Clutter.EVENT_PROPAGATE;
            const [x, y] = event.get_coords();
            if (y > PANEL_EXPANDED_HEIGHT + 10) {
                this._requestCollapse();
            } else if (this._isPointerInSpacesBar()) {
                if (this._collapseTimeoutId) {
                    GLib.source_remove(this._collapseTimeoutId);
                    this._collapseTimeoutId = 0;
                }
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    _stopStageMotionTracking() {
        if (this._stageMotionId) {
            try {
                global.stage.disconnect(this._stageMotionId);
            } catch (_) {}
            this._stageMotionId = 0;
        }
    }

    _isDescendant(actor, ancestor) {
        let cur = actor;
        while (cur) {
            if (cur === ancestor) return true;
            cur = cur.get_parent ? cur.get_parent() : null;
        }
        return false;
    }

    update(animate = true) {
        const wsManager = global.workspace_manager;
        const count = wsManager.get_n_workspaces();
        const activeIdx = wsManager.get_active_workspace_index();

        let needsRebuild = this._labelButtons.length !== count;
        if (!needsRebuild) {
            for (let i = 0; i < count; i++) {
                if (this._labelWidgets[i]?.text !== getWorkspaceName(i)) {
                    needsRebuild = true;
                    break;
                }
            }
        }

        if (needsRebuild) {
            this._buildLabels();
        } else {
            this.setActiveWorkspace(activeIdx, animate);
        }

        if (this._isExpanded) {
            this._buildThumbnails();
        }
    }

    _buildLabels() {
        if (this._pillAllocId) {
            this._buttonsBox.disconnect(this._pillAllocId);
            this._pillAllocId = 0;
        }

        this._buttonsBox.destroy_all_children();
        this._labelButtons = [];
        this._labelWidgets = [];

        const wsManager = global.workspace_manager;
        const count = wsManager.get_n_workspaces();
        const activeIdx = wsManager.get_active_workspace_index();
        this._activeIdx = activeIdx;

        for (let i = 0; i < count; i++) {
            const ws = wsManager.get_workspace_by_index(i);
            const name = getWorkspaceName(i);
            const isActive = (i === activeIdx);

            const btn = new St.Button({
                style: 'background-color: transparent; border-radius: 6px; padding: 2px 12px; margin: 0 4px;',
                reactive: true,
                can_focus: true,
                track_hover: true,
                y_align: Clutter.ActorAlign.CENTER,
            });

            const lbl = new St.Label({
                text: name,
                style: isActive
                    ? 'font-size: 13px; font-weight: 600; color: #ffffff;'
                    : 'font-size: 13px; font-weight: 400; color: rgba(255, 255, 255, 0.75);',
                y_align: Clutter.ActorAlign.CENTER,
            });
            btn.set_child(lbl);

            btn.connect('notify::hover', () => {
                if (!this._allowHover || this._isHiding || !Main.overview.visible || Main.overview._hiding) {
                    return;
                }
                if (btn.hover) {
                    this._requestExpand();
                    if (i !== this._activeIdx) {
                        btn.set_style('background-color: rgba(255, 255, 255, 0.12); border-radius: 6px; padding: 2px 12px; margin: 0 4px;');
                        lbl.set_style('font-size: 13px; font-weight: 500; color: #ffffff;');
                    }
                } else if (!btn.hover && i !== this._activeIdx) {
                    btn.set_style('background-color: transparent; border-radius: 6px; padding: 2px 12px; margin: 0 4px;');
                    lbl.set_style('font-size: 13px; font-weight: 400; color: rgba(255, 255, 255, 0.75);');
                    if (!this._isPointerInSpacesBar()) {
                        this._requestCollapse();
                    }
                }
            });

            btn.connect('clicked', () => {
                ws.activate(global.get_current_time());
                Main.overview.hide();
            });

            this._buttonsBox.add_child(btn);
            this._labelButtons.push(btn);
            this._labelWidgets.push(lbl);
        }


        this._syncPillPosition(false);
    }

    _syncPillPosition(animate = false) {
        if (this._activeIdx < 0 || this._activeIdx >= this._labelButtons.length) {
            this._pillIndicator.visible = false;
            return;
        }
        const btn = this._labelButtons[this._activeIdx];
        if (!btn) {
            this._pillIndicator.visible = false;
            return;
        }

        if (btn.allocation.get_width() <= 0 || this._buttonsBox.allocation.get_width() <= 0) {
            if (!this._pillAllocId) {
                this._pillAllocId = this._buttonsBox.connect('notify::allocation', () => {
                    if (this._pillAllocId) {
                        this._buttonsBox.disconnect(this._pillAllocId);
                        this._pillAllocId = 0;
                    }
                    this._syncPillPosition(false);
                });
            }
            return;
        }

        this._pillIndicator.visible = true;
        const targetX = this._buttonsBox.allocation.x1 + btn.allocation.x1;
        const targetY = this._buttonsBox.allocation.y1 + btn.allocation.y1;
        const targetW = btn.allocation.get_width();
        const targetH = btn.allocation.get_height();

        this._pillIndicator.remove_all_transitions();
        if (animate) {
            this._pillIndicator.ease({
                translation_x: targetX,
                translation_y: targetY,
                width: targetW,
                height: targetH,
                duration: 250,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        } else {
            this._pillIndicator.translation_x = targetX;
            this._pillIndicator.translation_y = targetY;
            this._pillIndicator.width = targetW;
            this._pillIndicator.height = targetH;
        }
    }

    setActiveWorkspace(index, animate = true) {
        if (index < 0 || index >= this._labelButtons.length)
            return;
        this._activeIdx = index;

        for (let i = 0; i < this._labelWidgets.length; i++) {
            const lbl = this._labelWidgets[i];
            const btn = this._labelButtons[i];
            if (i === index) {
                lbl.set_style('font-size: 13px; font-weight: 600; color: #ffffff;');
                btn.set_style('background-color: transparent; border-radius: 6px; padding: 2px 12px; margin: 0 4px;');
            } else {
                lbl.set_style('font-size: 13px; font-weight: 400; color: rgba(255, 255, 255, 0.75);');
                if (!btn.hover)
                    btn.set_style('background-color: transparent; border-radius: 6px; padding: 2px 12px; margin: 0 4px;');
            }
        }

        this._syncPillPosition(animate);

        if (this._isExpanded) {
            this._buildThumbnails();
        }
    }

    onScrollProgress(val) {
        if (this._labelButtons.length <= 1)
            return;
        const n = this._labelButtons.length;
        const clamped = Math.max(0, Math.min(n - 1, val));
        const i0 = Math.floor(clamped);
        const i1 = Math.min(n - 1, i0 + 1);
        const frac = clamped - i0;

        const btn0 = this._labelButtons[i0];
        const btn1 = this._labelButtons[i1];
        if (!btn0 || !btn1 || btn0.allocation.get_width() <= 0 || btn1.allocation.get_width() <= 0 || this._buttonsBox.allocation.get_width() <= 0)
            return;

        const x0 = this._buttonsBox.allocation.x1 + btn0.allocation.x1;
        const x1 = this._buttonsBox.allocation.x1 + btn1.allocation.x1;
        const w0 = btn0.allocation.get_width();
        const w1 = btn1.allocation.get_width();
        const y = this._buttonsBox.allocation.y1 + btn0.allocation.y1;
        const h = btn0.allocation.get_height();

        const curX = x0 + (x1 - x0) * frac;
        const curW = w0 + (w1 - w0) * frac;

        this._pillIndicator.visible = true;
        this._pillIndicator.remove_all_transitions();
        this._pillIndicator.translation_x = Math.round(curX);
        this._pillIndicator.translation_y = Math.round(y);
        this._pillIndicator.width = Math.round(curW);
        this._pillIndicator.height = Math.round(h);

        const nearest = Math.round(clamped);
        if (nearest !== this._activeIdx) {
            this._activeIdx = nearest;
            for (let i = 0; i < this._labelWidgets.length; i++) {
                const lbl = this._labelWidgets[i];
                if (i === nearest) {
                    lbl.set_style('font-size: 13px; font-weight: 600; color: #ffffff;');
                } else {
                    lbl.set_style('font-size: 13px; font-weight: 400; color: rgba(255, 255, 255, 0.75);');
                }
            }
        }
    }

    _buildThumbnails(editingIdx = -1, animateIdx = -1) {
        if (this._activeRenameFinish && editingIdx === -1) {
            this._activeRenameFinish(true);
        }

        this._thumbnailsBox.destroy_all_children();

        const wsManager = global.workspace_manager;
        const actualCount = wsManager.get_n_workspaces();
        const count = Math.max(actualCount, editingIdx >= 0 ? editingIdx + 1 : 0);
        const activeIdx = wsManager.get_active_workspace_index();
        const mon = Main.layoutManager.primaryMonitor;

        let thumbWidth = DEFAULT_THUMB_WIDTH;
        let thumbHeight = DEFAULT_THUMB_HEIGHT;
        const maxAvailableWidth = (mon ? mon.width : 1920) - 240;
        if (count * (thumbWidth + 14) + 70 > maxAvailableWidth) {
            thumbWidth = Math.max(68, Math.floor((maxAvailableWidth - 70) / count) - 14);
            thumbHeight = Math.round(thumbWidth * 9 / 16);
        }

        const monW = mon ? mon.width : 1920;
        const monH = mon ? mon.height : 1080;
        const monX = mon ? mon.x : 0;
        const monY = mon ? mon.y : 0;
        const scaleX = thumbWidth / monW;
        const scaleY = thumbHeight / monH;
        const wallpaper = getWallpaperStyle();

        for (let i = 0; i < count; i++) {
            const ws = wsManager.get_workspace_by_index(Math.min(i, actualCount - 1));
            const name = getWorkspaceName(i);
            const isActive = (i === activeIdx);

            const itemCol = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.START,
                style: `margin: 0 6px; width: ${thumbWidth + 10}px;`,
                reactive: true,
                track_hover: true,
            });


            const accent = getSystemAccentColor();
            const cardBtn = new St.Button({
                style: isActive
                    ? `width: ${thumbWidth}px; height: ${thumbHeight}px; border: 2px solid ${accent}; border-radius: 6px; ${wallpaper} padding: 0;`
                    : `width: ${thumbWidth}px; height: ${thumbHeight}px; border: 1px solid rgba(255, 255, 255, 0.22); border-radius: 6px; ${wallpaper} padding: 0;`,
                reactive: true,
                can_focus: true,
                track_hover: true,
                x_align: Clutter.ActorAlign.CENTER,
            });
            cardBtn.set_pivot_point(0.5, 0.5);


            const desktopCanvas = new Clutter.Actor({
                width: thumbWidth,
                height: thumbHeight,
                clip_to_allocation: true,
            });
            cardBtn.set_child(desktopCanvas);


            if (ws) {
                try {
                    const windows = ws.list_windows().filter(w => !w.is_skip_taskbar() && !w.minimized);
                    for (const win of windows) {
                        const rect = win.get_frame_rect();
                        const wx = Math.max(2, Math.min(thumbWidth - 10, Math.round((rect.x - monX) * scaleX)));
                        const wy = Math.max(2, Math.min(thumbHeight - 8, Math.round((rect.y - monY) * scaleY)));
                        const ww = Math.max(10, Math.min(thumbWidth - wx - 2, Math.round(rect.width * scaleX)));
                        const wh = Math.max(8, Math.min(thumbHeight - wy - 2, Math.round(rect.height * scaleY)));

                        const miniWin = new St.Widget({
                            style: isActive
                                ? 'background-color: rgba(255, 255, 255, 0.32); border: 1px solid rgba(255, 255, 255, 0.55); border-radius: 2px;'
                                : 'background-color: rgba(255, 255, 255, 0.18); border: 1px solid rgba(255, 255, 255, 0.30); border-radius: 2px;',
                            x: wx,
                            y: wy,
                            width: ww,
                            height: wh,
                        });
                        desktopCanvas.add_child(miniWin);
                    }
                } catch (_) {}
            }

            // The close button overlaps the card's corner, as in Mission Control
            const cardWrap = new St.Widget({
                layout_manager: new Clutter.FixedLayout(),
                width: thumbWidth,
                height: thumbHeight,
                x_align: Clutter.ActorAlign.CENTER,
            });
            cardWrap.add_child(cardBtn);
            itemCol.add_child(cardWrap);

            const closeBtn = this._createCloseButton(i, actualCount);
            cardWrap.add_child(closeBtn);


            const nameContainer = new St.Bin({
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                style: `width: ${thumbWidth + 10}px; margin-top: 5px; min-height: 20px;`,
            });
            itemCol.add_child(nameContainer);

            const nameBtn = new St.Button({
                style: 'background-color: transparent; border: none; padding: 2px 6px; border-radius: 4px;',
                reactive: true,
                can_focus: true,
                track_hover: true,
                x_align: Clutter.ActorAlign.CENTER,
            });
            const nameLbl = new St.Label({
                text: name,
                style: 'font-size: 11px; font-weight: 500; color: #ffffff; text-align: center;',
            });
            if (nameLbl.clutter_text) {
                nameLbl.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
            }
            nameBtn.set_child(nameLbl);
            nameContainer.set_child(nameBtn);


            nameContainer.opacity = (i === editingIdx) ? 255 : 0;

            const onHoverChange = (isHover) => {
                if (this._isRenaming && nameContainer.get_child() instanceof St.Entry) {
                    return;
                }
                closeBtn.setShown(isHover && !this._isRenaming);
                if (isHover) {
                    cardBtn.ease({
                        scale_x: 1.08,
                        scale_y: 1.08,
                        duration: 160,
                        mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    });
                    nameContainer.ease({
                        opacity: 255,
                        duration: 160,
                        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    });
                } else {
                    cardBtn.ease({
                        scale_x: 1.0,
                        scale_y: 1.0,
                        duration: 160,
                        mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    });
                    if (i !== editingIdx) {
                        nameContainer.ease({
                            opacity: 0,
                            duration: 140,
                            mode: Clutter.AnimationMode.EASE_IN_QUAD,
                        });
                    }
                }
            };

            cardBtn.connect('notify::hover', () => onHoverChange(cardBtn.hover || itemCol.hover || nameBtn.hover || closeBtn.hover));
            itemCol.connect('notify::hover', () => onHoverChange(cardBtn.hover || itemCol.hover || nameBtn.hover || closeBtn.hover));
            nameBtn.connect('notify::hover', () => onHoverChange(cardBtn.hover || itemCol.hover || nameBtn.hover || closeBtn.hover));


            cardBtn.connect('clicked', () => {
                if (ws) {
                    ws.activate(global.get_current_time());
                }
                Main.overview.hide();
            });


            closeBtn.connect('notify::hover', () => onHoverChange(cardBtn.hover || itemCol.hover || nameBtn.hover || closeBtn.hover));
            closeBtn.connect('clicked', () => this._removeWorkspace(ws));

            nameBtn.connect('clicked', () => {
                this._startInlineRename(i, nameContainer, name, thumbWidth);
            });


            if (i === animateIdx) {
                itemCol.set_pivot_point(0.5, 0.5);
                itemCol.scale_x = 0.3;
                itemCol.scale_y = 0.3;
                itemCol.opacity = 0;
                itemCol.ease({
                    scale_x: 1.0,
                    scale_y: 1.0,
                    opacity: 255,
                    duration: 250,
                    mode: Clutter.AnimationMode.EASE_OUT_BACK,
                });
            }


            if (i === editingIdx) {
                this._startInlineRename(i, nameContainer, name, thumbWidth);
            }

            this._thumbnailsBox.add_child(itemCol);
        }
    }

    _createCloseButton(index, count) {
        const btn = new St.Button({
            style: 'width: 20px; height: 20px; padding: 0; border-radius: 10px; background-color: rgba(60, 60, 64, 0.92); border: 1px solid rgba(255, 255, 255, 0.28); box-shadow: 0 1px 4px rgba(0, 0, 0, 0.45);',
            reactive: true,
            track_hover: true,
            can_focus: true,
            x: -7,
            y: -7,
            opacity: 0,
            visible: false,
            accessible_name: `${t('close', 'Close')} ${getWorkspaceName(index)}`,
        });
        btn.set_child(new St.Icon({
            icon_name: 'window-close-symbolic',
            icon_size: 10,
            style: 'color: #ffffff;',
        }));
        btn.setShown = shown => {
            // The last desktop cannot be removed
            if (shown && count < 2)
                return;
            btn.remove_all_transitions();
            if (shown)
                btn.show();
            btn.ease({
                opacity: shown ? 255 : 0,
                duration: 140,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    if (!shown)
                        btn.hide();
                },
            });
        };
        return btn;
    }

    // Windows of the removed desktop move to its neighbour, as on macOS.
    _removeWorkspace(ws) {
        const wsManager = global.workspace_manager;
        const count = wsManager.get_n_workspaces();
        const index = ws?.index() ?? -1;
        if (index < 0 || count < 2)
            return;

        // Default names carry the desktop's number, so only custom ones move along
        const desk = t('desktop', t('bookmark_desktop', 'Desktop'));
        const kept = [];
        for (let i = 0; i < count; i++) {
            if (i !== index)
                kept.push([getWorkspaceName(i), i]);
        }
        const names = kept.map(([name, i], n) =>
            name === `${desk} ${i + 1}` ? `${desk} ${n + 1}` : name);

        wsManager.remove_workspace(ws, global.get_current_time());
        try {
            new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'})
                .set_strv('workspace-names', names);
        } catch (_) {}

        this._buildThumbnails();
    }

    _createPlusButton() {
        const size = 18;
        const btn = new St.Button({
            name: 'mac-spaces-plus-btn',
            style: 'width: 38px; height: 34px; padding: 0; margin: 0; background-color: transparent; border-radius: 6px;',
            reactive: true,
            can_focus: true,
            track_hover: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const icon = new St.DrawingArea({
            width: size,
            height: size,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        let strokeAlpha = 0.88;
        icon.connect('repaint', area => {
            const cr = area.get_context();
            const [w, h] = area.get_surface_size();
            const cx = w / 2;
            const cy = h / 2;
            const arm = Math.min(w, h) * 0.44;
            cr.setLineCap(1); // CAIRO_LINE_CAP_ROUND
            cr.setLineWidth(1.9);
            cr.setSourceRGBA(1, 1, 1, strokeAlpha);
            cr.moveTo(cx - arm, cy);
            cr.lineTo(cx + arm, cy);
            cr.moveTo(cx, cy - arm);
            cr.lineTo(cx, cy + arm);
            cr.stroke();
            cr.$dispose();
        });
        btn.set_child(icon);

        btn.connect('notify::hover', () => {
            strokeAlpha = btn.hover ? 1.0 : 0.88;
            icon.queue_repaint();
            btn.set_style(btn.hover
                ? 'width: 38px; height: 34px; padding: 0; margin: 0; background-color: rgba(255, 255, 255, 0.14); border-radius: 6px;'
                : 'width: 38px; height: 34px; padding: 0; margin: 0; background-color: transparent; border-radius: 6px;');
        });

        btn.connect('clicked', () => {
            this._onPlusClicked();
        });

        return btn;
    }

    _onPlusClicked() {
        const wsManager = global.workspace_manager;
        const currentCount = wsManager.get_n_workspaces();
        const newCount = currentCount + 1;

        try {
            const mutterSettings = new Gio.Settings({ schema_id: 'org.gnome.mutter' });
            if (mutterSettings.get_boolean('dynamic-workspaces')) {
                mutterSettings.set_boolean('dynamic-workspaces', false);
            }
        } catch (_) {}

        try {
            const wmSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.wm.preferences' });
            wmSettings.set_int('num-workspaces', newCount);
        } catch (_) {}

        wsManager.append_new_workspace(false, global.get_current_time());

        const newIdx = newCount - 1;
        const desk = t('desktop', t('bookmark_desktop', 'Desktop'));
        const defaultName = `${desk} ${newCount}`;
        setWorkspaceName(newIdx, defaultName);

        this._expand();
        this._buildThumbnails(newIdx, newIdx);
    }

    _startInlineRename(idx, nameContainer, currentName, thumbWidth) {
        if (this._activeRenameFinish) {
            this._activeRenameFinish(true);
        }

        this._isRenaming = true;
        nameContainer.opacity = 255;

        const accent = getSystemAccentColor();
        const entry = new St.Entry({
            text: currentName,
            can_focus: true,
            style: `font-size: 11px; font-weight: 500; color: #ffffff; background-color: rgba(20, 20, 25, 0.90); border: 1.5px solid ${accent}; border-radius: 4px; padding: 2px 4px; text-align: center; width: ${thumbWidth}px;`,
        });

        nameContainer.set_child(entry);

        let committed = false;
        let stageClickId = 0;

        const finish = (save) => {
            if (committed) return;
            committed = true;
            this._activeRenameFinish = null;
            if (stageClickId) {
                global.stage.disconnect(stageClickId);
                stageClickId = 0;
            }
            this._isRenaming = false;

            if (save) {
                const newName = entry.get_text()?.trim() || currentName;
                setWorkspaceName(idx, newName);
            }
            this.update();
        };

        this._activeRenameFinish = finish;

        entry.clutter_text.connect('key-press-event', (_actor, event) => {
            const sym = event.get_key_symbol();
            if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter) {
                finish(true);
                return Clutter.EVENT_STOP;
            }
            if (sym === Clutter.KEY_Escape) {
                finish(false);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });


        stageClickId = global.stage.connect('button-press-event', (_stage, event) => {
            const actor = event.get_source ? event.get_source() : null;
            if (actor !== entry && !this._isDescendant(actor, entry)) {
                finish(true);
            }
            return Clutter.EVENT_PROPAGATE;
        });

        entry.clutter_text.connect('notify::has-focus', () => {
            if (!entry.clutter_text.has_focus) {
                finish(true);
            }
        });

        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            if (!committed && entry.clutter_text) {
                global.stage.set_key_focus(entry.clutter_text);
                entry.clutter_text.set_selection(0, -1);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _getWorkspacesDisplay() {
        const controls = Main.overview?._overview?.controls ?? Main.overview?._overview?._controls ?? Main.overview?._controls;
        return controls?._workspacesDisplay ?? null;
    }

    _expand() {
        if (this._isHiding || !Main.overview.visible || Main.overview._hiding) return;
        if (this._isExpanded) return;
        this._isExpanded = true;

        if (this._expandTimeoutId) {
            GLib.source_remove(this._expandTimeoutId);
            this._expandTimeoutId = 0;
        }

        this._buildThumbnails();
        this._labelsBox.visible = false;
        this._thumbnailsBox.visible = true;

        Main.layoutManager.panelBox.remove_transition('height');
        Main.panel.remove_transition('height');

        Main.layoutManager.panelBox.ease({
            height: PANEL_EXPANDED_HEIGHT,
            duration: 220,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
        Main.panel.ease({
            height: PANEL_EXPANDED_HEIGHT,
            duration: 220,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });

        const height = Main.layoutManager.primaryMonitor?.height ?? 1080;
        this._scaleWindows((height - (PANEL_EXPANDED_HEIGHT - PANEL_NORMAL_HEIGHT) - 8) / height, 220);

        this._startStageMotionTracking();
    }

    _collapse(instant = false) {
        if (this._isRenaming) return;
        if (this._expandTimeoutId) {
            GLib.source_remove(this._expandTimeoutId);
            this._expandTimeoutId = 0;
        }
        if (this._collapseTimeoutId) {
            GLib.source_remove(this._collapseTimeoutId);
            this._collapseTimeoutId = 0;
        }
        this._stopStageMotionTracking();

        if (!this._isExpanded && !instant) return;
        this._isExpanded = false;

        if (this._activeRenameFinish) {
            this._activeRenameFinish(true);
        }

        this._thumbnailsBox.visible = false;
        this._labelsBox.visible = true;

        Main.layoutManager.panelBox.remove_transition('height');
        Main.panel.remove_transition('height');

        if (instant || this._isHiding || !Main.overview.visible || Main.overview._hiding) {
            Main.layoutManager.panelBox.height = PANEL_NORMAL_HEIGHT;
            Main.panel.height = PANEL_NORMAL_HEIGHT;
        } else {
            Main.layoutManager.panelBox.ease({
                height: PANEL_NORMAL_HEIGHT,
                duration: 200,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
            Main.panel.ease({
                height: PANEL_NORMAL_HEIGHT,
                duration: 200,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        }

        const still = instant || this._isHiding || !Main.overview.visible || Main.overview._hiding;
        this._scaleWindows(1.0, still ? 0 : 200);
    }

    // The windows make room for the thumbnails; the desktop under them stays full size
    _scaleWindows(scale, duration) {
        const view = this._getWorkspacesDisplay()?._workspacesViews?.[Main.layoutManager.primaryIndex];
        for (const {_container: windows} of view?._workspaces ?? []) {
            windows.set_pivot_point(0.5, 0.92);
            windows.remove_transition('scale-x');
            windows.remove_transition('scale-y');
            if (duration > 0)
                windows.ease({scale_x: scale, scale_y: scale, duration, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
            else
                windows.set_scale(scale, scale);
        }
    }

    onOverviewHiding() {
        this._isHiding = true;
        this._allowHover = false;
        if (this._expandTimeoutId) {
            GLib.source_remove(this._expandTimeoutId);
            this._expandTimeoutId = 0;
        }
        if (this._collapseTimeoutId) {
            GLib.source_remove(this._collapseTimeoutId);
            this._collapseTimeoutId = 0;
        }
        this._stopStageMotionTracking();
        if (this._activeRenameFinish) {
            this._activeRenameFinish(true);
        }
        this._isRenaming = false;
        this._collapse(true);
    }

    destroy() {
        this._isHiding = true;
        this._allowHover = false;
        if (this._expandTimeoutId) {
            GLib.source_remove(this._expandTimeoutId);
            this._expandTimeoutId = 0;
        }
        if (this._collapseTimeoutId) {
            GLib.source_remove(this._collapseTimeoutId);
            this._collapseTimeoutId = 0;
        }
        this._stopStageMotionTracking();
        if (this._activeRenameFinish) {
            this._activeRenameFinish(true);
        }
        if (this._pillAllocId) {
            this._buttonsBox.disconnect(this._pillAllocId);
            this._pillAllocId = 0;
        }
        this._collapse(true);
        super.destroy();
    }
});

const WorkspaceIndicatorButton = registerGClass(
    'WorkspaceIndicatorButton',
class WorkspaceIndicatorButton extends PanelMenu.Button {
    _init() {
        super._init(0.0, 'AppMenu Workspace Indicator');
        this.add_style_class_name('appmenu-workspace-indicator-button');
        this._label = new St.Label({
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'appmenu-workspace-indicator-label',
        });
        this.add_child(this._label);
    }

    update(activeIndex, count) {
        const safeCount = Math.max(1, count);
        const dots = [];
        for (let i = 0; i < safeCount; i++)
            dots.push(i === activeIndex ? '●' : '○');
        this._label.set_text(dots.join(' '));
    }
});

export class WorkspaceIndicatorController {
    constructor(settings) {
        this._settings = settings;
        this._indicator = null;
        this._workspaceManager = global.workspace_manager;
        this._signals = [];
        this._settingsSignals = [];
        this._overviewSignals = [];
        this._stateAdjustment = null;
        this._stateAdjustmentSignalId = 0;
        this._wsScrollAdj = null;
        this._wsScrollSignalId = 0;
        this._spacesBar = new MacMissionControlSpacesBar();
        this._cornerPlusBtn = null;

        this._connect();
        this._syncVisibility();
        this._connectOverview();
    }

    _ensureCornerPlusBtn() {
        if (!this._cornerPlusBtn && this._spacesBar) {
            this._cornerPlusBtn = this._spacesBar._createPlusButton();
            this._cornerPlusBtn.opacity = 0;
            this._cornerPlusBtn.visible = false;
            setClickable(this._cornerPlusBtn, false);
        }
        if (this._cornerPlusBtn && !this._cornerPlusBtn.get_parent()) {
            Main.layoutManager.uiGroup.add_child(this._cornerPlusBtn);
        }
        this._positionCornerPlusBtn();
    }

    _positionCornerPlusBtn() {
        if (!this._cornerPlusBtn)
            return;
        const m = Main.layoutManager.primaryMonitor;
        if (!m)
            return;
        const btnW = 38;
        const btnH = PANEL_NORMAL_HEIGHT;
        this._cornerPlusBtn.set_size(btnW, btnH);
        this._cornerPlusBtn.set_position(m.x + m.width - btnW - 10, m.y);
        if (this._cornerPlusBtn.get_parent() === Main.layoutManager.uiGroup) {
            const pb = Main.layoutManager.panelBox;
            if (pb && pb.get_parent() === Main.layoutManager.uiGroup) {
                Main.layoutManager.uiGroup.set_child_above_sibling(this._cornerPlusBtn, pb);
            }
        }
    }

    _destroyCornerPlusBtn() {
        if (this._cornerPlusBtn) {
            this._cornerPlusBtn.destroy();
            this._cornerPlusBtn = null;
        }
    }

    destroy() {
        this._disconnectOverview();
        this._disconnect();
        this._destroyIndicator();
        this._destroyCornerPlusBtn();
        if (this._spacesBar) {
            this._spacesBar.destroy();
            this._spacesBar = null;
        }
        this._settings = null;
        this._workspaceManager = null;
    }

    _connectOverview() {
        if (Main.overview) {
            this._setupHideGnomeWorkspaceThumbnails();

            const controls = Main.overview?._overview?.controls ?? Main.overview?._overview?._controls ?? Main.overview?._controls;
            this._stateAdjustment = controls?._stateAdjustment ?? null;
            if (this._stateAdjustment) {
                this._stateAdjustmentSignalId = this._stateAdjustment.connect('notify::value', () => {
                    this._onOverviewProgressChanged();
                });
            }

            const wsDisplay = controls?._workspacesDisplay;
            this._wsScrollAdj = wsDisplay?._scrollAdjustment ?? null;
            if (this._wsScrollAdj) {
                this._wsScrollSignalId = this._wsScrollAdj.connect('notify::value', () => {
                    if (this._spacesBar && this._spacesBar.visible && !this._spacesBar._isExpanded) {
                        this._spacesBar.onScrollProgress(this._wsScrollAdj.value);
                    }
                });
            }

            this._overviewSignals = [
                Main.overview.connect('showing', () => this._onOverviewShowing()),
                Main.overview.connect('shown', () => this._onOverviewShown()),
                Main.overview.connect('hiding', () => this._onOverviewHiding()),
                Main.overview.connect('hidden', () => this._onOverviewHidden()),
            ];

            if (Main.overview.visible) {
                this._onOverviewShowing();
                this._applyOverviewTransitionProgress(1.0);
            } else {
                this._applyOverviewTransitionProgress(0.0);
            }
        }
    }

    _setupHideGnomeWorkspaceThumbnails() {
        try {
            const controls = Main.overview?._overview?.controls;
            const tb = controls?._thumbnailsBox;
            if (!tb) return;

            if (!tb._origUpdateShouldShow) {
                tb._origUpdateShouldShow = tb._updateShouldShow;
                tb._updateShouldShow = function() {
                    this._shouldShow = false;
                    this.notify('should-show');
                };
            }

            if (!tb._macShouldShowPropertyOverridden) {
                tb._macShouldShowPropertyOverridden = true;
                Object.defineProperty(tb, 'shouldShow', {
                    get: () => false,
                    configurable: true,
                });
            }

            // Hidden, but still built for every space on each opening of the overview,
            // with a clone of every window, before its first frame
            const proto = Object.getPrototypeOf(tb);
            if (!proto._macCreateThumbnails) {
                const create = proto._createThumbnails;
                const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
                proto._macCreateThumbnails = create;
                proto._createThumbnails = function () {
                    if (this === Main.overview._overview?.controls?._thumbnailsBox ||
                        mutter.get_boolean('workspaces-only-on-primary'))
                        return;
                    create.call(this);
                };
            }

            this._hideGnomeThumbnails();
        } catch (e) {
            console.error(`[WorkspaceIndicator] Error hiding GNOME thumbnails: ${e}`);
        }
    }

    _hideGnomeThumbnails() {
        try {
            const controls = Main.overview?._overview?.controls;
            const tb = controls?._thumbnailsBox;
            if (tb) {
                tb._shouldShow = false;
                tb.visible = false;
                tb.opacity = 0;
                tb.expandFraction = 0.0;
                controls._updateThumbnailsBox?.(false);
            }
        } catch (_) {}
    }

    _restoreGnomeWorkspaceThumbnails() {
        try {
            const controls = Main.overview?._overview?.controls;
            const tb = controls?._thumbnailsBox;
            if (!tb) return;

            const proto = Object.getPrototypeOf(tb);
            if (proto._macCreateThumbnails) {
                proto._createThumbnails = proto._macCreateThumbnails;
                delete proto._macCreateThumbnails;
            }
            if (tb._origUpdateShouldShow) {
                tb._updateShouldShow = tb._origUpdateShouldShow;
                delete tb._origUpdateShouldShow;
            }
            if (tb._macShouldShowPropertyOverridden) {
                delete tb.shouldShow;
                delete tb._macShouldShowPropertyOverridden;
            }
            tb._updateShouldShow?.();
            controls._updateThumbnailsBox?.(false);
        } catch (_) {}
    }

    _disconnectOverview() {
        this._restoreGnomeWorkspaceThumbnails();

        if (this._wsScrollAdj && this._wsScrollSignalId) {
            this._wsScrollAdj.disconnect(this._wsScrollSignalId);
            this._wsScrollSignalId = 0;
            this._wsScrollAdj = null;
        }

        if (this._stateAdjustment && this._stateAdjustmentSignalId) {
            this._stateAdjustment.disconnect(this._stateAdjustmentSignalId);
            this._stateAdjustmentSignalId = 0;
            this._stateAdjustment = null;
        }

        if (Main.overview) {
            for (const id of this._overviewSignals) {
                Main.overview.disconnect(id);
            }
        }
        this._overviewSignals = [];

        this._applyOverviewTransitionProgress(0.0);
    }

    _applyOverviewTransitionProgress(progress) {
        const v = Math.min(1.0, Math.max(0.0, progress));
        const iconOpacity = Math.round(255 * (1.0 - v));
        const barOpacity = Math.round(255 * v);

        if (this._lastIconOpacity === iconOpacity && this._lastBarOpacity === barOpacity) {
            return;
        }
        this._lastIconOpacity = iconOpacity;
        this._lastBarOpacity = barOpacity;

        const iconReactive = (v <= 0.05);
        const barReactive = (v >= 0.95);
        const barVisible = (v > 0.005);


        if (Main.panel && Main.panel._leftBox) {
            if (Main.panel._leftBox.opacity !== iconOpacity) Main.panel._leftBox.opacity = iconOpacity;
            setClickable(Main.panel._leftBox, iconReactive);
        }


        if (Main.panel && Main.panel._rightBox) {
            if (Main.panel._rightBox.opacity !== iconOpacity) Main.panel._rightBox.opacity = iconOpacity;
            setClickable(Main.panel._rightBox, iconReactive);
        }


        if (Main.panel && Main.panel._centerBox) {
            for (const child of Main.panel._centerBox.get_children()) {
                if (child === this._spacesBar) continue;
                if (child.opacity !== iconOpacity) child.opacity = iconOpacity;
                setClickable(child, iconReactive);
            }
        }


        if (this._spacesBar) {
            if (this._spacesBar.opacity !== barOpacity) this._spacesBar.opacity = barOpacity;
            if (this._spacesBar.visible !== barVisible) this._spacesBar.visible = barVisible;
            setClickable(this._spacesBar, barReactive);
        }
        if (this._cornerPlusBtn) {
            if (this._cornerPlusBtn.opacity !== barOpacity) this._cornerPlusBtn.opacity = barOpacity;
            if (this._cornerPlusBtn.visible !== barVisible) this._cornerPlusBtn.visible = barVisible;
            setClickable(this._cornerPlusBtn, barReactive);
        }
    }

    _onOverviewProgressChanged() {
        if (!this._stateAdjustment) return;
        this._applyOverviewTransitionProgress(this._stateAdjustment.value);
    }

    _onOverviewShowing() {
        this._hideGnomeThumbnails();

        if (this._spacesBar) {
            this._spacesBar._isHiding = false;
            this._spacesBar._allowHover = false;
            this._spacesBar._collapse(true);
        }


        Main.layoutManager.panelBox.remove_transition('height');
        Main.panel.remove_transition('height');
        Main.layoutManager.panelBox.height = PANEL_NORMAL_HEIGHT;
        Main.panel.height = PANEL_NORMAL_HEIGHT;
        Main.layoutManager.panelBox.opacity = 255;
        Main.layoutManager.panelBox.translation_y = 0;


        if (Main.panel?._centerBox && !this._spacesBar.get_parent()) {
            Main.panel._centerBox.add_child(this._spacesBar);
        }
        this._ensureCornerPlusBtn();

        if (!this._wsScrollAdj) {
            const controls = Main.overview?._overview?.controls ?? Main.overview?._overview?._controls ?? Main.overview?._controls;
            const wsDisplay = controls?._workspacesDisplay;
            this._wsScrollAdj = wsDisplay?._scrollAdjustment ?? null;
            if (this._wsScrollAdj) {
                this._wsScrollSignalId = this._wsScrollAdj.connect('notify::value', () => {
                    if (this._spacesBar && this._spacesBar.visible && !this._spacesBar._isExpanded) {
                        this._spacesBar.onScrollProgress(this._wsScrollAdj.value);
                    }
                });
            }
        }

        this._spacesBar.visible = true;
        this._spacesBar.update(false);

        if (this._stateAdjustment) {
            this._onOverviewProgressChanged();
        } else {

            if (Main.panel?._leftBox) {
                Main.panel._leftBox.remove_all_transitions();
                Main.panel._leftBox.ease({
                    opacity: 0,
                    duration: 250,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
                setClickable(Main.panel._leftBox, false);
            }
            if (Main.panel?._rightBox) {
                Main.panel._rightBox.remove_all_transitions();
                Main.panel._rightBox.ease({
                    opacity: 0,
                    duration: 250,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
                setClickable(Main.panel._rightBox, false);
            }
            if (this._spacesBar) {
                this._spacesBar.remove_all_transitions();
                this._spacesBar.opacity = 0;
                this._spacesBar.visible = true;
                this._spacesBar.ease({
                    opacity: 255,
                    duration: 250,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: () => {
                        setClickable(this._spacesBar, true);
                    },
                });
            }
            if (this._cornerPlusBtn) {
                this._cornerPlusBtn.remove_all_transitions();
                this._cornerPlusBtn.opacity = 0;
                this._cornerPlusBtn.visible = true;
                this._cornerPlusBtn.ease({
                    opacity: 255,
                    duration: 250,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: () => {
                        setClickable(this._cornerPlusBtn, true);
                    },
                });
            }
        }
    }

    _onOverviewShown() {
        if (this._spacesBar) {
            this._spacesBar._isHiding = false;
            this._spacesBar._allowHover = true;
        }
        this._applyOverviewTransitionProgress(1.0);
    }

    _onOverviewHiding() {
        if (this._spacesBar) {
            this._spacesBar._allowHover = false;
            this._spacesBar._isHiding = true;
            this._spacesBar.onOverviewHiding();
            setClickable(this._spacesBar, false);
        }


        Main.layoutManager.panelBox.remove_transition('height');
        Main.panel.remove_transition('height');
        Main.layoutManager.panelBox.height = PANEL_NORMAL_HEIGHT;
        Main.panel.height = PANEL_NORMAL_HEIGHT;
        Main.layoutManager.panelBox.opacity = 255;
        Main.layoutManager.panelBox.translation_y = 0;

        if (this._stateAdjustment) {
            this._onOverviewProgressChanged();
        } else {

            if (Main.panel?._leftBox) {
                Main.panel._leftBox.remove_all_transitions();
                Main.panel._leftBox.ease({
                    opacity: 255,
                    duration: 250,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: () => {
                        setClickable(Main.panel._leftBox, true);
                    },
                });
            }
            if (Main.panel?._rightBox) {
                Main.panel._rightBox.remove_all_transitions();
                Main.panel._rightBox.ease({
                    opacity: 255,
                    duration: 250,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: () => {
                        setClickable(Main.panel._rightBox, true);
                    },
                });
            }
            if (this._spacesBar) {
                this._spacesBar.remove_all_transitions();
                this._spacesBar.ease({
                    opacity: 0,
                    duration: 250,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: () => {
                        this._spacesBar.visible = false;
                    },
                });
            }
            if (this._cornerPlusBtn) {
                setClickable(this._cornerPlusBtn, false);
                this._cornerPlusBtn.remove_all_transitions();
                this._cornerPlusBtn.ease({
                    opacity: 0,
                    duration: 250,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: () => {
                        this._cornerPlusBtn.visible = false;
                    },
                });
            }
        }
    }

    _onOverviewHidden() {
        this._applyOverviewTransitionProgress(0.0);

        if (this._spacesBar) {
            this._spacesBar._allowHover = false;
            this._spacesBar._isHiding = false;
            this._spacesBar._collapse(true);
        }

        Main.layoutManager.panelBox.remove_transition('height');
        Main.panel.remove_transition('height');
        Main.layoutManager.panelBox.height = PANEL_NORMAL_HEIGHT;
        Main.panel.height = PANEL_NORMAL_HEIGHT;
        Main.layoutManager.panelBox.opacity = 255;
        Main.layoutManager.panelBox.translation_y = 0;
    }

    _connect() {
        if (this._workspaceManager) {
            this._signals = [
                this._workspaceManager.connect('active-workspace-changed', () => this._update()),
                this._workspaceManager.connect('notify::n-workspaces', () => this._update()),
                this._workspaceManager.connect('workspace-added', () => this._update()),
                this._workspaceManager.connect('workspace-removed', () => this._update()),
            ];
        }

        if (this._settings) {
            this._settingsSignals = [
                this._settings.connect('changed::show-workspace-indicator', () => this._syncVisibility()),
                this._settings.connect('changed::workspace-indicator-position', () => this._recreateIndicator()),
            ];
        }
    }

    _disconnect() {
        if (this._workspaceManager) {
            for (const id of this._signals)
                this._workspaceManager.disconnect(id);
        }
        this._signals = [];

        if (this._settings) {
            for (const id of this._settingsSignals)
                this._settings.disconnect(id);
        }
        this._settingsSignals = [];
    }

    _enabled() {
        try {
            return this._settings?.get_boolean('show-workspace-indicator') ?? false;
        } catch (_e) {
            return false;
        }
    }

    _position() {
        try {
            return this._settings?.get_string('workspace-indicator-position') || 'right';
        } catch (_e) {
            return 'right';
        }
    }

    _syncVisibility() {
        if (this._enabled())
            this._ensureIndicator();
        else
            this._destroyIndicator();
    }

    _recreateIndicator() {
        const wasEnabled = this._indicator !== null;
        this._destroyIndicator();
        if (wasEnabled && this._enabled())
            this._ensureIndicator();
    }

    _ensureIndicator() {
        if (this._indicator)
            return;

        this._indicator = new WorkspaceIndicatorButton();
        const position = this._position() === 'left' ? 'left' : 'right';
        Main.panel.addToStatusArea(INDICATOR_NAME, this._indicator, 2, position);
        this._update();
    }

    _destroyIndicator() {
        if (this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }
    }

    _update() {
        if (this._spacesBar && this._spacesBar.visible) {
            this._spacesBar.update(true);
        }

        if (!this._indicator || !this._workspaceManager)
            return;

        const active = this._workspaceManager.get_active_workspace_index();
        const count = this._workspaceManager.get_n_workspaces();
        this._indicator.update(active, count);
    }
}
