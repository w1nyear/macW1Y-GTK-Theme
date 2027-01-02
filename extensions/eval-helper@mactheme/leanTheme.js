// SPDX-License-Identifier: GPL-3.0-or-later
// A lighter set of style rules. It is in place before the other extensions load: each of
// them brings a style sheet, and every sheet makes the shell match all its widgets again.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {orderBeforeLock} from './styleOrder.js';

// Every new widget is compared with every rule. The Dock brings one set of
// rules for each edge of the screen, and only one edge is in use.
class DockRules {
    constructor(changed) {
        this._sheets = new Map();
        this._inject = new InjectionManager();
        const sheets = this._sheets;
        this._inject.overrideMethod(St.Theme.prototype, 'unload_stylesheet', original => function (file) {
            const lean = sheets.get(file.get_uri());
            if (lean)
                original.call(this, lean);
            original.call(this, file);
        });
        const rules = this;
        this.early = new Map();
        this._inject.overrideMethod(St.Theme.prototype, 'load_stylesheet', original => function (file) {
            const early = rules.early.get(file.get_uri());
            if (early) {
                rules.early.delete(file.get_uri());
                if (this.get_custom_stylesheets().some(f => f.equal(early)))
                    return true;
            }
            return original.call(this, rules.lean(file));
        });
        const source = Gio.SettingsSchemaSource.get_default();
        const dir = `${GLib.get_user_data_dir()}/gnome-shell/extensions/dash2dock-motion@unmade.space/schemas`;
        try {
            const schema = Gio.SettingsSchemaSource.new_from_directory(dir, source, false)
                .lookup('org.gnome.shell.extensions.dash2dock-motion', true);
            this._settings = new Gio.Settings({settings_schema: schema});
            this._settings.connectObject('changed::dock-position', changed, this);
        } catch {}
    }

    // The sheet to load in place of the given one
    lean(file) {
        if (!this._settings || !file.get_uri().includes('/dash2dock-motion@'))
            return file;
        const side = ['top', 'right', 'bottom', 'left'][this._settings.get_enum('dock-position')];
        const [, bytes] = file.load_contents(null);
        const other = new RegExp(`#dashtodockContainer\\.(?!${side}\\b)(top|right|bottom|left)\\b`);
        const base = file.get_parent().get_uri();
        const css = new TextDecoder().decode(bytes).replace(/\/\*[^]*?\*\//g, '')
            .replace(/([^{}]+)\{([^{}]*)\}/g, (rule, names, body) => {
                const kept = names.split(',').filter(n => !other.test(n));
                return kept.length ? `${kept.join(',')}{${body}}` : '';
            })
            .replace(/url\(\s*["']?(?!\w+:|\/)([^"')]+)["']?\s*\)/g, `url("${base}/$1")`);
        const path = `${GLib.get_user_cache_dir()}/macw1y/dock-${side}.css`;
        GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755);
        GLib.file_set_contents(path, css);
        const lean = Gio.File.new_for_path(path);
        this._sheets.set(file.get_uri(), lean);
        return lean;
    }

    // The Dock has moved to another edge
    reload(theme) {
        for (const [uri, lean] of [...this._sheets]) {
            this._sheets.delete(uri);
            theme.unload_stylesheet(lean);
            theme.load_stylesheet(Gio.File.new_for_uri(uri));
        }
    }

    destroy() {
        this._inject.clear();
        this._settings?.disconnectObject(this);
        this.reload(St.ThemeContext.get_for_stage(global.stage).get_theme());
    }
}

// The style sheets the extensions are about to load, in the order they will do it
function comingSheets() {
    const manager = Main.extensionManager;
    const variant = Main.getStyleVariant();
    const names = [`${global.sessionMode}-${variant}.css`, `stylesheet-${variant}.css`,
        `${global.sessionMode}.css`, 'stylesheet.css'];
    return [...manager._extensions.values()]
        .sort(manager._compareExtensions.bind(manager))
        .filter(e => manager._enabledExtensions.includes(e.uuid) &&
            manager._extensionSupportsSessionMode(e.uuid) && !e.stylesheet)
        .map(e => names.map(n => e.dir.get_child(n)).find(f => f.query_exists(null)))
        .filter(Boolean);
}

// The sheet of the theme chosen in user-theme, if it is ours
function chosenTheme() {
    const uuid = 'user-theme@gnome-shell-extensions.gcampax.github.com';
    if (!Main.extensionManager._enabledExtensions.includes(uuid))
        return null;
    const dir = Main.extensionManager.lookup(uuid).dir.get_child('schemas').get_path();
    const schema = Gio.SettingsSchemaSource
        .new_from_directory(dir, Gio.SettingsSchemaSource.get_default(), false)
        .lookup('org.gnome.shell.extensions.user-theme', true);
    const name = new Gio.Settings({settings_schema: schema}).get_string('name');
    if (!name.startsWith('macW1Y'))
        return null;
    // the same places, in the same order, as user-theme looks in
    return [`${GLib.get_home_dir()}/.themes`, `${GLib.get_user_data_dir()}/themes`,
        ...GLib.get_system_data_dirs().map(d => `${d}/themes`)]
        .map(d => `${d}/${name}/gnome-shell/gnome-shell.css`)
        .find(path => GLib.file_test(path, GLib.FileTest.EXISTS)) ?? null;
}

class LeanTheme {
    constructor() {
        this._context = St.ThemeContext.get_for_stage(global.stage);
        this._dock = new DockRules(() => this._dock.reload(this._context.get_theme()));
        this._id = this._context.connect('changed', () => this._trim());
        const login = Main.layoutManager._startingUp || Main.layoutManager._macStartupRevealActive;
        if (login || orderBeforeLock()) {
            try {
                this._loadAtOnce(login);
            } catch (e) {
                console.warn(`[EvalHelper] early theme: ${e.message}`);
            }
        }
        this._trim();
    }

    // At login and after unlocking a dozen extensions load a sheet each, and the shell
    // styles every widget anew after each of them. Here the whole set is put in place
    // in one step.
    _loadAtOnce(login) {
        const path = login ? chosenTheme()
            : this._context.get_theme().application_stylesheet?.get_path();
        if (!path?.includes('/macW1Y'))
            return;
        const sheets = this._context.get_theme().get_custom_stylesheets();
        const early = new Map();
        for (const file of comingSheets()) {
            const lean = this._dock.lean(file);
            if (sheets.some(f => f.equal(lean)))
                continue;
            sheets.push(lean);
            early.set(file.get_uri(), lean);
        }
        const before = orderBeforeLock();
        if (before) {
            const place = f => {
                const i = before.indexOf(f.get_path());
                return i < 0 ? before.length : i;
            };
            sheets.sort((a, b) => place(a) - place(b));
        }
        const theme = new St.Theme({application_stylesheet: Gio.File.new_for_path(path)});
        this._dock.early = new Map();
        sheets.forEach(file => theme.load_stylesheet(file));
        this._dock.early = early;
        if (login) {
            Main.setThemeStylesheet(path);
            globalThis._macThemeLoaded = path;
        }
        this._context.set_theme(theme);
        // An extension that failed to start leaves its sheet unclaimed
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 20, () => {
            this._timer = 0;
            this._dropUnclaimed();
            return GLib.SOURCE_REMOVE;
        });
    }

    _dropUnclaimed() {
        const theme = this._context.get_theme();
        const left = [...this._dock.early.values()];
        this._dock.early = new Map();
        left.forEach(file => theme.unload_stylesheet(file));
    }

    _trim() {
        const theme = this._context.get_theme();
        if (!theme?.default_stylesheet || !theme.application_stylesheet)
            return;
        try {
            // Our theme is a whole one: the default one below it only doubles the rules
            if (!theme.application_stylesheet.get_uri().includes('/macW1Y'))
                return;
            const lean = new St.Theme({application_stylesheet: theme.application_stylesheet});
            const sheets = theme.get_custom_stylesheets().map(file => this._dock.lean(file));
            for (const file of new Map(sheets.map(f => [f.get_uri(), f])).values())
                lean.load_stylesheet(file);
            this._context.set_theme(lean);
        } catch (e) {
            console.warn(`[EvalHelper] theme: ${e.message}`);
        }
    }

    destroy() {
        this._context.disconnect(this._id);
        if (this._timer)
            GLib.source_remove(this._timer);
        delete globalThis._macThemeLoaded;
        this._dropUnclaimed();
        this._dock.destroy();
        Main.loadTheme();
    }
}

let _lean = null;

function update() {
    // The lock screen and the login screen keep the complete theme
    const wanted = Main.sessionMode.currentMode === 'user' || Main.sessionMode.currentMode === 'ubuntu';
    if (wanted)
        _lean ??= new LeanTheme();
    else
        disable();
}

function disable() {
    const lean = _lean;
    _lean = null;
    lean?.destroy();
}

export function enableLeanTheme() {
    Main.sessionMode.connectObject('updated', update, LeanTheme);
    update();
}

export function disableLeanTheme() {
    Main.sessionMode.disconnectObject(LeanTheme);
    disable();
}
