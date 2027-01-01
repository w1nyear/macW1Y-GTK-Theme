// SPDX-License-Identifier: GPL-3.0-or-later
// Mission Control: the desktop stays where it is and at its full size, only the
// windows fly apart over it. An empty desktop says that it has no windows.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ControlsState} from 'resource:///org/gnome/shell/ui/overviewControls.js';
import {Workspace, WorkspaceBackground, WorkspaceLayout} from 'resource:///org/gnome/shell/ui/workspace.js';
import {WindowPreview} from 'resource:///org/gnome/shell/ui/windowPreview.js';
import {SecondaryMonitorDisplay, WorkspacesView} from 'resource:///org/gnome/shell/ui/workspacesView.js';

const EMPTY_TEXT = {
    uk: 'Немає відкритих програм',
    ru: 'Нет открытых программ',
};
const TOP_GAP = 0.036;
const BOTTOM_GAP = 0.028;
const SIDE_GAP = 0.01;
const DOCK_HEIGHT = 84;

function emptyText() {
    const lang = GLib.get_language_names()[0].slice(0, 2);
    return EMPTY_TEXT[lang] ?? 'No Available Windows';
}

// Space around the windows: the menu bar with the names of desktops, and the Dock
function getInsets(monitorIndex) {
    const {layoutManager} = Main;
    const monitor = layoutManager.monitors[monitorIndex] ?? layoutManager.primaryMonitor;
    const area = layoutManager.getWorkAreaForMonitor(monitor.index);
    const primary = monitor.index === layoutManager.primaryIndex;
    const side = Math.round(monitor.width * SIDE_GAP);
    const left = area.x - monitor.x;
    const right = monitor.x + monitor.width - area.x - area.width;
    let bottom = monitor.y + monitor.height - area.y - area.height;
    // A Dock that hides itself reserves no space, but comes out here
    if (primary && bottom < DOCK_HEIGHT && left < DOCK_HEIGHT && right < DOCK_HEIGHT)
        bottom = DOCK_HEIGHT;
    return {
        top: (primary ? Math.max(34, area.y - monitor.y) : 0) + Math.round(monitor.height * TOP_GAP),
        bottom: bottom + Math.round(monitor.height * BOTTOM_GAP),
        left: left + side,
        right: right + side,
        monitor,
    };
}

export class MissionControl {
    enable() {
        this._display = Main.overview._overview.controls._workspacesDisplay;
        this._state = Main.overview._overview.controls._stateAdjustment;
        this._inject = new InjectionManager();
        const part = this;

        // The background follows this value into a smaller rounded card
        this._inject.overrideMethod(WorkspaceBackground.prototype, '_init', original => function (monitorIndex) {
            original.call(this, monitorIndex, new St.Adjustment({lower: 0, upper: 1, value: 0}));
        });

        this._inject.overrideMethod(WorkspaceLayout.prototype, '_createBestLayout', original => function (area) {
            const {top, bottom, left, right} = getInsets(this._monitorIndex);
            const inner = area.copy();
            inner.x += left;
            inner.y += top;
            inner.width -= left + right;
            inner.height -= top + bottom;
            return original.call(this, inner);
        });
        this._inject.overrideMethod(WorkspaceLayout.prototype, '_getWindowSlots', original => function (box) {
            const {top, bottom, left, right, monitor} = getInsets(this._monitorIndex);
            const scale = box.get_width() / monitor.width;
            const inner = box.copy();
            inner.x1 += left * scale;
            inner.x2 -= right * scale;
            inner.y1 += top * scale;
            inner.y2 -= bottom * scale;
            return original.call(this, inner);
        });

        // Neighbouring desktops lie side by side, without gaps and of the same size
        this._inject.overrideMethod(WorkspacesView.prototype, '_getSpacing', () => () => 0);
        this._inject.overrideMethod(WorkspacesView.prototype, '_updateWorkspacesState', original => function () {
            original.call(this);
            for (const workspace of this._workspaces)
                workspace.set_scale(1, 1);
        });
        this._inject.overrideMethod(SecondaryMonitorDisplay.prototype, '_getWorkspacesBoxForState', original =>
            function (state, box, ...args) {
                return state === ControlsState.WINDOW_PICKER ? box.copy() : original.call(this, state, box, ...args);
            });

        this._inject.overrideMethod(Workspace.prototype, '_init', original => function (...args) {
            original.apply(this, args);
            part._addEmptyLabel(this);
        });

        // The icon of the program comes with its name, under the pointer
        this._inject.overrideMethod(WindowPreview.prototype, '_init', original => function (...args) {
            original.apply(this, args);
            this._icon.opacity = 0;
        });
        for (const name of ['showOverlay', 'hideOverlay']) {
            this._inject.overrideMethod(WindowPreview.prototype, name, original => function (animate) {
                original.call(this, animate);
                this._icon.ease({opacity: this._overlayShown ? 255 : 0, duration: animate ? 150 : 0, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            });
        }

        this._inject.overrideMethod(this._display, 'prepareToEnterOverview', original => function (...args) {
            original.apply(this, args);
            part._showDesktopIcons();
        });

        this._stateId = this._state.connect('notify::value', () => this._syncState());
        this._overviewIds = [
            Main.overview.connect('showing', () => this._hideBackdrops()),
            Main.overview.connect('hidden', () => this._removeDesktopIcons()),
        ];
    }

    disable() {
        this._inject.clear();
        this._state.disconnect(this._stateId);
        this._overviewIds.forEach(id => Main.overview.disconnect(id));
        this._removeDesktopIcons();
        for (const workspace of this._workspaces())
            workspace._macEmptyLabel?.destroy();
    }

    _workspaces() {
        return (this._display._workspacesViews ?? []).flatMap(view => {
            const inner = view._workspacesView ?? view;
            return inner._workspaces ?? (inner._workspace ? [inner._workspace] : []);
        });
    }

    // Nothing is seen of the blurred wallpapers behind the desktop: do not paint them
    _hideBackdrops() {
        for (const child of Main.layoutManager.overviewGroup.get_children()) {
            if (child.name === 'mac-overview-wallpaper-group')
                child.hide();
        }
        global.blur_my_shell?._overview_blur?.overview_background_group?.hide();
    }

    _addEmptyLabel(workspace) {
        const label = new St.Label({
            text: emptyText(),
            style_class: 'mac-no-windows',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
            y_expand: true,
            opacity: 0,
        });
        label.translation_y = -Math.round((Main.layoutManager.monitors[workspace.monitorIndex]?.height ?? 0) * 0.023);
        workspace.add_child(label);
        workspace._macEmptyLabel = label;
        label.connect('destroy', () => (workspace._macEmptyLabel = null));
        const sync = () => this._syncEmptyLabel(workspace);
        workspace._container.connectObject('child-added', sync, 'child-removed', sync, label);
        sync();
    }

    _syncEmptyLabel(workspace) {
        const label = workspace._macEmptyLabel;
        if (!label)
            return;
        label.visible = workspace._container.get_n_children() === 0;
        label.opacity = 255 * Math.clamp(this._state.value * 2 - 1, 0, 1);
    }

    _syncState() {
        for (const workspace of this._workspaces())
            this._syncEmptyLabel(workspace);
        if (this._icons)
            this._icons.forEach(icons => (icons.opacity = 255 * (1 - Math.clamp(this._state.value, 0, 1))));
    }

    // Desktop icons fade out in place, between the wallpaper and the windows
    _showDesktopIcons() {
        this._removeDesktopIcons();
        this._icons = [];
        const active = global.workspace_manager.get_active_workspace();
        const actors = global.window_group.get_children().filter(actor =>
            actor.meta_window?.get_gtk_application_id?.() === 'com.rastersoft.ding' ||
            actor.meta_window?.get_title?.()?.startsWith('Desktop Icons'));
        for (const workspace of this._workspaces()) {
            if (workspace.metaWorkspace && workspace.metaWorkspace !== active)
                continue;
            const monitor = Main.layoutManager.monitors[workspace.monitorIndex];
            for (const source of actors) {
                if (!monitor || source.meta_window.get_monitor() !== workspace.monitorIndex)
                    continue;
                const holder = new Clutter.Actor({x_expand: true, y_expand: true});
                holder.add_child(new Clutter.Clone({
                    source,
                    x: source.x - monitor.x,
                    y: source.y - monitor.y,
                    width: source.width,
                    height: source.height,
                }));
                workspace.insert_child_above(holder, workspace._background);
                holder.connect('destroy', () => {
                    this._icons = this._icons?.filter(icons => icons !== holder) ?? null;
                });
                this._icons.push(holder);
            }
        }
        this._syncState();
    }

    _removeDesktopIcons() {
        const icons = this._icons ?? [];
        this._icons = null;
        icons.forEach(holder => holder.destroy());
    }
}
