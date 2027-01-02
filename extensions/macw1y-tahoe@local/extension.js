import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import {MonitorGroup, WorkspaceBackground, WorkspaceGroup} from 'resource:///org/gnome/shell/ui/workspaceAnimation.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';

const EDGE = 2;
const SLIDE_MS = 250;
const MINUTE = 60;

// key of the switch -> role in the panel
const ITEMS = {
    'menubar-wifi': 'macWifi',
    'menubar-bluetooth': 'macBluetooth',
    'menubar-battery': 'macBattery',
    'menubar-sound': 'macVolume',
    'menubar-input': 'keyboard',
};

// Sunrise and sunset, hours of local time (NOAA's short form, within a few minutes).
function sunHours(lat, lon, now) {
    const rad = Math.PI / 180;
    const day = now.get_day_of_year();
    const g = 2 * Math.PI / 365 * (day - 1);
    const eq = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) -
        0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
    const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) -
        0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g);
    const c = Math.cos(90.833 * rad) / (Math.cos(lat * rad) * Math.cos(decl)) - Math.tan(lat * rad) * Math.tan(decl);
    if (c > 1 || c < -1)
        return null; // polar day or night
    const ha = Math.acos(c) / rad;
    const tz = now.get_utc_offset() / 3.6e9;
    return [(720 - 4 * (lon + ha) - eq) / 60 + tz, (720 - 4 * (lon - ha) - eq) / 60 + tz];
}

class Appearance {
    constructor(settings) {
        this._s = settings;
        this._ui = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._night = new Gio.Settings({schema_id: 'org.gnome.settings-daemon.plugins.color'});
        settings.connectObject('changed::appearance-auto', () => this._sync(), this);
        this._sync();
    }

    _isNight() {
        const now = GLib.DateTime.new_now_local();
        const h = now.get_hour() + now.get_minute() / 60;
        let from = this._night.get_double('night-light-schedule-from');
        let to = this._night.get_double('night-light-schedule-to');
        const [lat, lon] = this._night.get_value('night-light-last-coordinates').deepUnpack();
        if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
            const sun = sunHours(lat, lon, now);
            if (sun)
                [to, from] = sun;
        }
        return from > to ? h >= from || h < to : h >= from && h < to;
    }

    _apply() {
        const want = this._isNight() ? 'prefer-dark' : 'default';
        const dark = this._ui.get_string('color-scheme') === 'prefer-dark';
        if (dark !== (want === 'prefer-dark'))
            this._ui.set_string('color-scheme', want);
        return GLib.SOURCE_CONTINUE;
    }

    _sync() {
        this._stop();
        if (!this._s.get_boolean('appearance-auto'))
            return;
        this._apply();
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, MINUTE, () => this._apply());
    }

    _stop() {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
    }

    destroy() {
        this._stop();
        this._s.disconnectObject(this);
    }
}

class MenuBar {
    constructor(settings) {
        this._s = settings;
        this._box = Main.layoutManager.panelBox;
        settings.connectObject(
            'changed::menubar-autohide', () => this._syncHide(),
            'changed::menubar-background', () => this._syncBackground(), this);
        for (const key of Object.keys(ITEMS))
            settings.connectObject(`changed::${key}`, () => this._syncItem(key), this);
        settings.connectObject('changed::menubar-spotlight', () => this._syncSpotlight(), this);
        this._syncSpotlight();
        Main.layoutManager.connectObject('monitors-changed', () => this._syncHide(), this);
        this._syncHide();
        this._syncBackground();
        // The buttons are made by other extensions a moment later.
        this._later = GLib.timeout_add(GLib.PRIORITY_LOW, 2500, () => {
            this._later = 0;
            for (const key of Object.keys(ITEMS)) {
                if (this._s.get_user_value(key) !== null)
                    this._syncItem(key);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncItem(key) {
        const button = Main.panel.statusArea[ITEMS[key]];
        const actor = button?.container ?? button;
        if (!actor)
            return;
        actor.visible = this._s.get_boolean(key);
        button.visible = actor.visible;
    }

    _syncSpotlight() {
        this._spotlight?.destroy();
        this._spotlight = null;
        if (!this._s.get_boolean('menubar-spotlight'))
            return;
        const button = new PanelMenu.Button(0.5, 'Spotlight', true);
        button.add_child(new St.Icon({icon_name: 'system-search-symbolic', style_class: 'system-status-icon', icon_size: 16}));
        button.connect('button-press-event', () => {
            globalThis.toggleMacSpotlight?.();
            return Clutter.EVENT_STOP;
        });
        // Between the status icons and the Control Centre.
        const right = Main.panel._rightBox;
        const centre = Main.panel.statusArea['ydotool-trigger-button']?.container;
        const at = centre ? right.get_children().indexOf(centre) : 0;
        Main.panel.addToStatusArea('spotlight', button, Math.max(at, 0), 'right');
        this._spotlight = button;
    }

    _syncBackground() {
        this._bg?.destroy();
        this._bg = null;
        if (!this._s.get_boolean('menubar-background'))
            return;
        this._ui ??= new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        const paint = () => {
            const dark = this._ui.get_string('color-scheme') === 'prefer-dark';
            this._bg?.set_style(`background-color: ${dark ? 'rgba(30,32,35,0.92)' : 'rgba(246,246,248,0.92)'};`);
        };
        this._bg = new St.Widget({name: 'macw1y-menubar-background', reactive: false});
        this._bg.add_constraint(new Clutter.BindConstraint({source: this._box, coordinate: Clutter.BindCoordinate.ALL}));
        const parent = this._box.get_parent();
        parent.insert_child_below(this._bg, this._box);
        const follow = () => {
            if (!this._bg)
                return;
            this._bg.visible = this._box.visible;
            this._bg.translation_y = this._box.translation_y;
        };
        this._box.connectObject('notify::visible', follow, 'notify::translation-y', follow, this._bg);
        this._ui.connectObject('changed::color-scheme', paint, this._bg);
        paint();
        follow();
    }

    _setStruts(on) {
        const tracked = Main.layoutManager._trackedActors?.find(t => t.actor === this._box);
        if (!tracked || tracked.affectsStruts === on)
            return;
        tracked.affectsStruts = on;
        Main.layoutManager._queueUpdateRegions();
    }

    _slide(shown) {
        if (this._shown === shown)
            return;
        this._shown = shown;
        this._box.ease({
            translation_y: shown ? 0 : -this._box.height,
            duration: SLIDE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
        if (this._watch)
            GLib.source_remove(this._watch);
        this._watch = 0;
        if (!shown)
            return;
        this._watch = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
            const [x, y] = global.get_pointer();
            const over = x >= this._box.x && x < this._box.x + this._box.width &&
                y >= this._box.y && y <= this._box.y + this._box.height + 4;
            const menu = Main.panel.menuManager?.activeMenu?.isOpen || Main.overview.visible || Main.actionMode !== 1;
            if (over || menu)
                return GLib.SOURCE_CONTINUE;
            this._watch = 0;
            this._slide(false);
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncHide() {
        this._edge?.destroy();
        this._edge = null;
        if (this._watch)
            GLib.source_remove(this._watch);
        this._watch = 0;
        const hide = this._s.get_string('menubar-autohide') === 'always';
        this._setStruts(!hide);
        this._shown = undefined;
        if (!hide) {
            if (this._box.translation_y !== 0)
                this._slide(true);
            if (this._watch)
                GLib.source_remove(this._watch);
            this._watch = 0;
            return;
        }
        const m = Main.layoutManager.primaryMonitor;
        if (!m)
            return;
        this._edge = new Clutter.Actor({name: 'macw1y-menubar-edge', reactive: true, x: m.x, y: m.y, width: m.width, height: EDGE});
        this._edge.connect('enter-event', () => {
            if (!m.inFullscreen)
                this._slide(true);
            return Clutter.EVENT_PROPAGATE;
        });
        Main.layoutManager.addTopChrome(this._edge);
        this._slide(false);
    }

    destroy() {
        this._s.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        if (this._later)
            GLib.source_remove(this._later);
        if (this._watch)
            GLib.source_remove(this._watch);
        this._later = this._watch = 0;
        this._edge?.destroy();
        this._bg?.destroy();
        this._spotlight?.destroy();
        this._edge = this._bg = this._spotlight = null;
        this._box.remove_all_transitions();
        this._box.translation_y = 0;
        this._setStruts(true);
    }
}

class VolumeFeedback {
    constructor(settings) {
        this._mixer = Volume.getMixerControl();
        this._mixer.connectObject('default-sink-changed', () => this._follow(), this);
        this._s = settings;
        this._follow();
    }

    _follow() {
        this._sink?.disconnectObject(this);
        this._sink = this._mixer.get_default_sink();
        this._last = this._sink?.volume;
        this._sink?.connectObject('notify::volume', () => {
            const v = this._sink.volume;
            if (v === this._last)
                return;
            this._last = v;
            if (this._wait || !this._s.get_boolean('volume-feedback'))
                return;
            this._wait = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 120, () => {
                this._wait = 0;
                global.display.get_sound_player().play_from_theme('audio-volume-change', 'Volume', null);
                return GLib.SOURCE_REMOVE;
            });
        }, this);
    }

    destroy() {
        if (this._wait)
            GLib.source_remove(this._wait);
        this._sink?.disconnectObject(this);
        this._mixer.disconnectObject(this);
    }
}

// The clock of the original: "Tue 30 Dec 9:41", as Clock Options allow.
class Clock {
    constructor() {
        this._menu = Main.panel.statusArea.dateMenu;
        this._clock = this._menu?._clock;
        if (!this._clock)
            return;
        this._ui = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._clock.connectObject('notify::clock', () => this._show(), this);
        this._ui.connectObject('changed', (_s, key) => {
            if (key.startsWith('clock-'))
                this._show();
        }, this);
        this._show();
    }

    _show() {
        const now = GLib.DateTime.new_now_local();
        const parts = [];
        if (this._ui.get_boolean('clock-show-weekday'))
            parts.push(now.format('%a'));
        if (this._ui.get_boolean('clock-show-date'))
            parts.push(now.format('%-e %b'));
        const seconds = this._ui.get_boolean('clock-show-seconds') ? ':%S' : '';
        parts.push(this._ui.get_string('clock-format') === '12h'
            ? now.format(`%-I:%M${seconds}`) + (now.get_hour() < 12 ? ' AM' : ' PM')
            : now.format(`%-H:%M${seconds}`));
        this._menu._clockDisplay.text = parts.join(' ');
    }

    destroy() {
        this._clock?.disconnectObject(this);
        this._ui?.disconnectObject(this);
        if (this._clock)
            this._menu._clockDisplay.text = this._clock.clock;
    }
}

// The chime at the start of a session, once per login.
class StartupSound {
    constructor(settings) {
        this._id = Main.layoutManager._startingUp && settings.get_boolean('startup-sound')
            ? Main.layoutManager.connect('startup-complete', () => this._play()) : 0;
    }

    _play() {
        const file = Gio.File.new_for_path('/usr/share/sounds/macW1Y/stereo/desktop-login.ogg');
        if (file.query_exists(null))
            global.display.get_sound_player().play_from_file(file, 'Startup', null);
        this.destroy();
    }

    destroy() {
        if (this._id)
            Main.layoutManager.disconnect(this._id);
        this._id = 0;
    }
}

// Applications take their colours from files, which a small program writes.
/* The installer puts the same theme into the shell and into ~/.themes, and the
 * shell then checks every widget against each of its two thousand rules twice.
 * The copy below says nothing new, so the theme goes without it. */
// A program started the usual way first copies the memory map of the shell,
// some 18 ms in which nothing moves. Without file descriptors to close, GLib
// takes posix_spawn instead; the shell opens all its own ones close-on-exec.
class QuickSpawn {
    constructor() {
        const start = this._new = Gio.Subprocess.new;
        this._line = GLib.spawn_command_line_async;
        Gio.Subprocess.new = (argv, flags) =>
            start.call(Gio.Subprocess, argv, flags | Gio.SubprocessFlags.INHERIT_FDS);
        GLib.spawn_command_line_async = line => {
            const [, argv] = GLib.shell_parse_argv(line);
            Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
            return true;
        };
    }

    destroy() {
        Gio.Subprocess.new = this._new;
        GLib.spawn_command_line_async = this._line;
    }
}

// A desktop slides with everything that is on it. Desktop icons hide their
// window from the window list, and the menu bar comes back only when the slide
// from a full-screen window is over, so both used to pop in at the end.
class SpaceContents {
    constructor() {
        this._inject = new InjectionManager();
        this._inject.overrideMethod(WorkspaceBackground.prototype, '_createWindows', original => function () {
            original.call(this);
            const shown = new Set(this._windowRecords.map(r => r.windowActor));
            for (const actor of global.window_group.get_children()) {
                const window = actor.meta_window;
                if (window?.customJS_ding?.hideFromWindowList && !shown.has(actor) && this._windowIsOnThisMonitor(window))
                    this.add_child(this._createClone(actor));
            }
        });
        // A new wallpaper actor for each desktop and monitor cost the slide its
        // first frames; the one on screen can be shown as many times as needed.
        this._inject.overrideMethod(WorkspaceBackground.prototype, '_createBackground', original => function () {
            const source = Main.layoutManager._bgManagers[this._monitor.index]?.backgroundActor;
            if (!source) {
                original.call(this);
                return;
            }
            this.add_child(new Clutter.Clone({source, width: this._monitor.width, height: this._monitor.height}));
            this._bgManager = {destroy() {}};
        });
        // The glass of a sidebar is an actor behind the window.
        this._inject.overrideMethod(WorkspaceGroup.prototype, '_createClone', original => function (actor) {
            const clone = original.call(this, actor);
            const glass = globalThis._macSidebarGlass?.(actor.meta_window);
            if (glass) {
                glass.set_position(glass._macOrigin[0] - this._monitor.x, glass._macOrigin[1] - this._monitor.y);
                clone.bind_property('visible', glass, 'visible', GObject.BindingFlags.SYNC_CREATE);
                clone.connect('destroy', () => glass.destroy());
                clone.connect('parent-set', () => {
                    const group = clone.get_parent();
                    if (group && !glass.get_parent())
                        group.insert_child_below(glass, clone);
                });
                clone._macGlass = glass;
            }
            return clone;
        });
        this._inject.overrideMethod(WorkspaceGroup.prototype, '_syncStacking', original => function () {
            original.call(this);
            for (const {clone} of this._windowRecords) {
                if (clone._macGlass)
                    this.set_child_below_sibling(clone._macGlass, clone);
            }
        });
        const part = this;
        this._inject.overrideMethod(MonitorGroup.prototype, '_init', original => function (monitor, indices, moving) {
            original.call(this, monitor, indices, moving);
            if (monitor.index === Main.layoutManager.primaryIndex)
                part._menuBars(this, monitor);
        });
    }

    _menuBars(slide, monitor) {
        const full = g => g.workspace._macWasFullscreen || g.workspace.list_windows().some(w => w.get_monitor() === monitor.index && w.is_fullscreen());
        const groups = slide._workspaceGroups;
        // Between two desktops the menu bar stands still.
        if (!groups.some(full))
            return;
        const box = Main.layoutManager.panelBox;
        for (const group of groups) {
            if (full(group)) {
                // A full-screen space has no wallpaper, only black
                group._background?.add_child(new St.Widget({
                    style: 'background-color: black;', width: monitor.width, height: monitor.height,
                }));
                continue;
            }
            group.add_child(new Clutter.Clone({source: box, width: monitor.width, height: Main.panel.height}));
        }
        // The Dock goes down and comes up along with the slide, not after it.
        const dock = Main.layoutManager.uiGroup.get_children().find(a => a.name === 'dashtodockContainer' && a._monitor?.index === monitor.index);
        const shown = groups.map(g => full(g) ? 0 : 1);
        const follow = () => {
            const p = Math.max(0, Math.min(groups.length - 1, slide.progress));
            const at = Math.floor(p);
            dock.followSlide(shown[at] + ((shown[at + 1] ?? shown[at]) - shown[at]) * (p - at));
        };
        if (dock?.followSlide && dock.has_style_class_name('fixed')) {
            slide.connect('notify::progress', follow);
            slide.connect('destroy', () => dock.endSlide());
            follow();
        }
        this._slides = (this._slides ?? 0) + 1;
        box.opacity = 0;
        slide.connect('destroy', () => {
            if (--this._slides === 0)
                box.opacity = 255;
        });
    }

    destroy() {
        this._inject.clear();
        Main.layoutManager.panelBox.opacity = 255;
    }
}

class Look {
    constructor(settings) {
        this._s = settings;
        this._ui = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._bg = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
        for (const key of ['highlight-color', 'folder-color', 'sidebar-icon-size', 'tint-windows', 'scroll-bars', 'scroll-click'])
            settings.connectObject(`changed::${key}`, () => this._queue(), this);
        for (const key of ['icon-style', 'icon-style-mode', 'icon-tint'])
            settings.connectObject(`changed::${key}`, () => this._queue(150, true), this);
        this._ui.connectObject('changed::accent-color', () => this._queue(),
            // The theme switcher replaces gtk.css, so this goes after it.
            'changed::color-scheme', () => this._queue(2500), this);
        this._bg.connectObject('changed', () => this._queue(1000), this);
        // A new program needs its icon in the chosen style too
        Shell.AppSystem.get_default().connectObject('installed-changed', () => {
            if (settings.get_string('icon-style') !== 'default')
                this._queue(3000);
        }, this);
        this._queue(4000);
    }

    _dockIcons() {
        const out = [];
        try {
            const dc = Main.layoutManager.uiGroup.get_children().find(c => c.get_name?.() === 'dashtodockContainer');
            const dash = dc?.dash || dc?._dock?.dash;
            for (const item of dash?._box?.get_children?.() ?? []) {
                const icon = item?.child?.icon?.icon || item?.child?.icon;
                if (icon && typeof icon.ease === 'function')
                    out.push(icon);
            }
            const apps = dash?._showAppsIcon?.icon?.icon || dash?._showAppsIcon?.icon;
            if (apps && typeof apps.ease === 'function')
                out.push(apps);
        } catch (_) {}
        return out;
    }

    _animateIconsOut() {
        const icons = this._dockIcons();
        if (!icons.length)
            return;
        this._animatedIcons = icons;
        icons.forEach((icon, i) => {
            try {
                icon.remove_all_transitions();
                icon.set_pivot_point(0.5, 0.5);
                icon.ease({
                    opacity: 55,
                    scale_x: 0.86,
                    scale_y: 0.86,
                    duration: 160,
                    delay: Math.min(i * 8, 120),
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            } catch (_) {}
        });
        if (this._animSafetyId)
            GLib.source_remove(this._animSafetyId);
        this._animSafetyId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2600, () => {
            this._animSafetyId = 0;
            this._animateIconsIn();
            return GLib.SOURCE_REMOVE;
        });
    }

    _animateIconsIn() {
        if (this._animSafetyId) {
            GLib.source_remove(this._animSafetyId);
            this._animSafetyId = 0;
        }
        const icons = this._animatedIcons?.length ? this._animatedIcons : this._dockIcons();
        this._animatedIcons = null;
        icons.forEach((icon, i) => {
            try {
                if (icon.is_finalized?.())
                    return;
                icon.remove_all_transitions();
                icon.set_pivot_point(0.5, 0.5);
                icon.ease({
                    opacity: 255,
                    scale_x: 1.0,
                    scale_y: 1.0,
                    duration: 300,
                    delay: Math.min(i * 10, 140),
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    onComplete: i === icons.length - 1 ? () => {
                        try { global._liquidGlassDockSync?.(); } catch (_) {}
                    } : undefined,
                });
            } catch (_) {}
        });
    }

    _queue(delay = 150, animate = false) {
        if (animate)
            this._animatePending = true;
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = GLib.timeout_add(GLib.PRIORITY_LOW, delay, () => {
            this._timer = 0;
            const doAnim = !!this._animatePending;
            this._animatePending = false;
            const tool = [`${GLib.get_home_dir()}/.local/bin/mac-tahoe-look`, '/usr/local/bin/mac-tahoe-look']
                .find(p => GLib.file_test(p, GLib.FileTest.IS_EXECUTABLE));
            if (tool) {
                if (doAnim)
                    this._animateIconsOut();
                try {
                    const proc = Gio.Subprocess.new([tool], Gio.SubprocessFlags.NONE);
                    if (doAnim) {
                        proc.wait_async(null, () => {
                            this._animateIconsIn();
                        });
                    }
                } catch (_) {
                    if (doAnim)
                        this._animateIconsIn();
                }
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    destroy() {
        if (this._timer)
            GLib.source_remove(this._timer);
        if (this._animSafetyId) {
            GLib.source_remove(this._animSafetyId);
            this._animSafetyId = 0;
        }
        for (const icon of this._animatedIcons ?? []) {
            try {
                if (!icon.is_finalized?.()) {
                    icon.remove_all_transitions();
                    icon.set({opacity: 255, scale_x: 1.0, scale_y: 1.0});
                }
            } catch (_) {}
        }
        this._animatedIcons = null;
        this._s.disconnectObject(this);
        Shell.AppSystem.get_default().disconnectObject(this);
        this._ui.disconnectObject(this);
        this._bg.disconnectObject(this);
    }
}

/* Focus: one mode at a time keeps banners away, by hand or by its schedule */
class Focus {
    constructor(settings) {
        this._s = settings;
        this._n = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        if (!this._n.get_boolean('show-banners') && !settings.get_string('focus-active'))
            settings.set_string('focus-active', 'dnd');
        this._ids = [settings.connect('changed::focus-active', () => this._apply()),
            settings.connect('changed::focus-schedule', () => this._tick())];
        this._nid = this._n.connect('changed::show-banners', () => {
            const quiet = !this._n.get_boolean('show-banners'), now = settings.get_string('focus-active');
            if (quiet !== !!now)
                settings.set_string('focus-active', quiet ? 'dnd' : '');
        });
        this._due = settings.get_string('focus-active');
        if (!this._plan()[this._due]?.[0])
            this._due = '';
        this._apply();
        this._tick();
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 20, () => {
            this._tick();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _plan() {
        return this._s.get_value('focus-schedule').deepUnpack();
    }

    _dueNow() {
        const t = GLib.DateTime.new_now_local(), now = t.get_hour() * 60 + t.get_minute(), day = t.get_day_of_week();
        const at = v => { const [h, m] = v.split(':').map(Number); return h * 60 + m; };
        const on = (d, days) => days === 0 || (days === 1) === (d <= 5);
        for (const [id, [enabled, from, to, days]] of Object.entries(this._plan())) {
            const a = at(from), b = at(to);
            if (!enabled || a === b || Number.isNaN(a + b))
                continue;
            if (a < b ? now >= a && now < b && on(day, days)
                : (now >= a && on(day, days)) || (now < b && on(day === 1 ? 7 : day - 1, days))) /* over midnight */
                return id;
        }
        return '';
    }

    _tick() {
        const due = this._dueNow();
        if (due === this._due)
            return; /* only the ends of a schedule switch, what the user does between them stays */
        const was = this._due;
        this._due = due;
        if (due || this._s.get_string('focus-active') === was)
            this._s.set_string('focus-active', due);
    }

    _apply() {
        const show = !this._s.get_string('focus-active');
        if (this._n.get_boolean('show-banners') !== show)
            this._n.set_boolean('show-banners', show);
    }

    destroy() {
        GLib.source_remove(this._timer);
        this._ids.forEach(id => this._s.disconnect(id));
        this._n.disconnect(this._nid);
    }
}

export default class Tahoe extends Extension {
    enable() {
        this._settings = this.getSettings();
        globalThis._macTahoeSettings = this._settings;
        this._parts = [QuickSpawn, Appearance, MenuBar, Clock, VolumeFeedback, StartupSound, SpaceContents, Look, Focus].map(Part => {
            try {
                return new Part(this._settings);
            } catch (e) {
                logError(e, `macw1y-tahoe: ${Part.name}`);
                return null;
            }
        });
    }

    disable() {
        this._parts.forEach(p => p?.destroy());
        this._parts = null;
        delete globalThis._macTahoeSettings;
        this._settings = null;
    }
}
