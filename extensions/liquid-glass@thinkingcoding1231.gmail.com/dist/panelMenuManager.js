import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import GLib from 'gi://GLib';
import St from 'gi://St';
import { UIManager } from './uiManager.js?v=fix3';




const PANEL_MENU_PREFIX = 'panel-menu';
const PANEL_MENU_GAP_PX = 4;

function _wrapPanelMenuGap(menu) {
    const bp = menu?._boxPointer;
    if (!bp || bp._macw1yOrigReposition || typeof bp._reposition !== 'function')
        return;
    const orig = bp._reposition;
    bp._macw1yOrigReposition = orig;
    bp._reposition = function(allocationBox) {
        orig.call(this, allocationBox);
        if (this._arrowSide !== St.Side.TOP || !Main.panel?.visible)
            return;
        const src = this._sourceActor;
        if (!src || !(Main.panel._rightBox?.contains(src) || Main.panel._centerBox?.contains(src)))
            return;
        const [, panelY] = Main.panel.get_transformed_position();
        const minY = Math.round(panelY + Main.panel.height) + PANEL_MENU_GAP_PX;
        if (allocationBox.y1 < minY) {
            allocationBox.set_origin(allocationBox.x1, minY);
        }
    };
}

function _unwrapPanelMenuGap(menu) {
    const bp = menu?._boxPointer;
    if (!bp || !bp._macw1yOrigReposition)
        return;
    bp._reposition = bp._macw1yOrigReposition;
    delete bp._macw1yOrigReposition;
}

const LEGACY_KEYS = {
    keyboard: 'enable-keyboard-menu-glass',
    vitalsMenu: 'enable-vitals-menu-glass',
};
export class PanelMenuManager {
    _path;
    _settings;
    _logger;
    _signals = [];
    _buttons = new Map();


    _menus = new Map();
    _idleId = 0;
    _active = false;
    _origOpen = null;
    constructor(_path, _settings, _logger) {
        this._path = _path;
        this._settings = _settings;
        this._logger = _logger;
    }
    setup() {
        this._active = true;
        if (!this._origOpen && PopupMenu?.PopupMenu?.prototype?.open) {
            this._origOpen = PopupMenu.PopupMenu.prototype.open;
            const self = this;
            PopupMenu.PopupMenu.prototype.open = function(animate) {
                try {
                    if (this.box) {
                        this.box.opacity = 255;
                        this.box.set_scale(1.0, 1.0);
                    }
                    if (this._liquidGlassUIManager) {
                        if (this._liquidGlassUIManager.animActor) {
                            this._liquidGlassUIManager.animActor.opacity = 255;
                            this._liquidGlassUIManager.animActor.set_scale(1.0, 1.0);
                        }
                        if (this._liquidGlassUIManager.bgActor) {
                            this._liquidGlassUIManager.bgActor._isClosingAnimation = false;
                            this._liquidGlassUIManager.bgActor.set_scale(1.0, 1.0);
                            this._liquidGlassUIManager.bgActor.set_pivot_point(0.0, 0.0);
                            const op = (this.actor ? this.actor.opacity : 255);
                            this._liquidGlassUIManager.bgActor.opacity = op;
                            this._liquidGlassUIManager.bgActor.visible = (op > 0);
                        }
                    }
                    if (!this._lgForceBoxOpacity) {
                        this._lgForceBoxOpacity = this.connect('open-state-changed', (m, open) => {
                            if (open) {
                                if (m.box) {
                                    m.box.opacity = 255;
                                    m.box.set_scale(1.0, 1.0);
                                }
                                if (m._liquidGlassUIManager?.animActor) {
                                    m._liquidGlassUIManager.animActor.opacity = 255;
                                    m._liquidGlassUIManager.animActor.set_scale(1.0, 1.0);
                                }
                            }
                        });
                    }
                } catch (_) {}
                try {
                    if (self._active && !this._liquidGlassUIManager && this.actor && this.box) {
                        const existing = self._menus.get(this);
                        if (existing?.manager) {
                            this._liquidGlassUIManager = existing.manager;
                        } else {
                            const reserved = new Set([
                                Main.panel.statusArea.dateMenu?.menu,
                                Main.panel.statusArea.quickSettings?.menu,
                            ]);
                            if (!reserved.has(this)) {
                                const prev = this._liquidGlassUIManager;
                                if (prev) {
                                    try { prev.cleanup(); } catch (_) {}
                                    this._liquidGlassUIManager = null;
                                }
                                const mgr = new UIManager(
                                    self._path,
                                    self._settings,
                                    self._logger,
                                    { menu: this },
                                    false,
                                    'enable-extra-menu-glass',
                                    PANEL_MENU_PREFIX,
                                    'popup-menu'
                                );
                                this._liquidGlassUIManager = mgr;
                                self._menus.set(this, { name: 'popup-menu', manager: mgr });
                                mgr.setup();
                                if (mgr.bgActor) {
                                    mgr.bgActor.visible = true;
                                    mgr.bgActor.opacity = (this.actor ? this.actor.opacity : 255);
                                }
                                try {
                                    mgr._syncGeometry?.();
                                    glassForceRefresh?.(mgr.bgActor);
                                    mgr.wakeFrameSync?.();
                                } catch (_) {}
                                this.actor.connect('destroy', () => {
                                    try {
                                        this._liquidGlassUIManager?.cleanup();
                                        this._liquidGlassUIManager = null;
                                        self._menus.delete(this);
                                    } catch (_) {}
                                });
                            }
                        }
                    }
                } catch (e) {
                    try { self._logger?.log(`[Liquid Glass] PopupMenu open hook error: ${e}`); } catch (_) {}
                }
                return self._origOpen.call(this, animate);
            };
        }
        const schedule = () => this._scheduleScan();
        const watch = (target, signal) => {
            this._signals.push({ target, id: target.connect(signal, schedule) });
        };

        const panel = Main.panel;
        for (const box of [panel._leftBox, panel._centerBox, panel._rightBox]) {
            watch(box, 'child-added');
            watch(box, 'child-removed');
        }
        watch(Main.extensionManager, 'extension-state-changed');
        for (const key of ['enable-extra-menu-glass', 'disabled-extra-menus', ...Object.values(LEGACY_KEYS)])
            watch(this._settings, `changed::${key}`);
        try { this._scan(); } catch (_) {}
        this._scheduleScan();
    }
    _scheduleScan() {
        if (!this._active || this._idleId)
            return;
        this._idleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._idleId = 0;
            this._scan();
            return GLib.SOURCE_REMOVE;
        });
    }
    _scan() {
        const panel = Main.panel;
        const buttons = new Set();
        const wanted = new Map();

        const wantedNames = new Map();
        const detected = [];
        const disabled = new Set(this._settings.get_strv('disabled-extra-menus'));
        const enabled = this._settings.get_boolean('enable-extra-menu-glass');
        const reserved = new Set([panel.statusArea.dateMenu?.menu, panel.statusArea.quickSettings?.menu]);
        for (const [name, button] of Object.entries(panel.statusArea)) {
            if (!button || !panel.contains(button.container ?? button))
                continue;
            buttons.add(button);
            if (!this._buttons.has(button)) {
                this._buttons.set(button, [
                    button.connect('menu-set', () => this._scheduleScan()),
                    button.connect('destroy', () => {
                        this._buttons.delete(button);
                        this._scheduleScan();
                    }),
                ]);
            }
            const menu = button.menu;


            if (!(menu instanceof PopupMenu.PopupMenu) || reserved.has(menu) || !menu.actor || !menu.box)
                continue;
            detected.push(name);
            const allowed = LEGACY_KEYS[name]
                ? this._settings.get_boolean(LEGACY_KEYS[name]) : !disabled.has(name);
            if (enabled && allowed) {
                wanted.set(menu, button);
                wantedNames.set(menu, name);
            }
        }
        for (const [button, ids] of this._buttons) {
            if (buttons.has(button))
                continue;
            for (const id of ids)
                button.disconnect(id);
            this._buttons.delete(button);
        }

        for (const [menu, entry] of this._menus) {
            if (wanted.has(menu))
                continue;
            this._menus.delete(menu);
            _unwrapPanelMenuGap(menu);
            if (menu._liquidGlassUIManager === entry.manager) {
                menu._liquidGlassUIManager = null;
            }
            try {
                entry.manager.cleanup();
            }
            catch (e) {
                this._logger.log(`[Liquid Glass] Menu cleanup (${entry.name}): ${e}`);
            }
        }
        for (const [menu, button] of wanted) {
            if (menu._liquidGlassUIManager && menu._liquidGlassUIManager._torndown) {
                menu._liquidGlassUIManager = null;
            }
            if (this._menus.has(menu)) {
                menu._liquidGlassUIManager = this._menus.get(menu)?.manager ?? null;
                continue;
            }
            const name = wantedNames.get(menu) ?? '?';
            let manager = null;
            try {
                manager = new UIManager(this._path, this._settings, this._logger, button, false, 'enable-extra-menu-glass', PANEL_MENU_PREFIX, `menu:${name}`);
                manager.setup();
                _wrapPanelMenuGap(menu);
                this._menus.set(menu, { name, manager });
                menu._liquidGlassUIManager = manager;
            }
            catch (e) {
                try {
                    manager?.cleanup();
                }
                catch (_) {   }
                this._logger.log(`[Liquid Glass] Could not attach panel menu glass to "${name}": ${e}`);
            }
        }
        detected.sort();
        if (JSON.stringify(detected) !== JSON.stringify(this._settings.get_strv('detected-extra-menus')))
            this._settings.set_strv('detected-extra-menus', detected);
    }







    _teardownStep(name, fn) {
        try {
            fn();
        }
        catch (e) {
            try {
                this._logger?.log(`[Liquid Glass] PanelMenuManager.${name} failed during cleanup: ${e}`);
            }
            catch (_) {
                console.error(`[Liquid Glass] PanelMenuManager.${name} failed during cleanup: ${e}`);
            }
        }
    }
    cleanup() {


        this._active = false;
        this._teardownStep('idleScan', () => {
            if (this._idleId)
                GLib.Source.remove(this._idleId);
            this._idleId = 0;
        });
        this._teardownStep('signals', () => {
            for (const { target, id } of this._signals) {
                try {
                    target.disconnect(id);
                }
                catch (e) { }
            }
            this._signals = [];
        });
        this._teardownStep('buttonSignals', () => {
            for (const [button, ids] of this._buttons)
                for (const id of ids) {
                    try {
                        button.disconnect(id);
                    }
                    catch (e) { }
                }
            this._buttons.clear();
        });

        for (const [menu, { name, manager }] of this._menus) {
            _unwrapPanelMenuGap(menu);
            if (menu._liquidGlassUIManager === manager) {
                menu._liquidGlassUIManager = null;
            }
            this._teardownStep(`menu(${name})`, () => manager.cleanup());
        }
        this._menus.clear();
        this._teardownStep('popupMenuHook', () => {
            if (this._origOpen && PopupMenu?.PopupMenu?.prototype) {
                PopupMenu.PopupMenu.prototype.open = this._origOpen;
                this._origOpen = null;
            }
        });
        this._teardownStep('detectedList', () => this._settings.set_strv('detected-extra-menus', []));
    }
}
