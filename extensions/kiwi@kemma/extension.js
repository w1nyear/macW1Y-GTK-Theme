




import Gio from 'gi://Gio';
  try { globalThis.__kiwiModuleMark = (globalThis.__kiwiModuleMark ?? 0) + 1; } catch (_) {}
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

import { enable as tahoeQuickSettingsEnable, disable as tahoeQuickSettingsDisable } from './apps/tahoeControlCenter.js';
import { enable as tahoeNCEnable, disable as tahoeNCDisable } from './apps/tahoeNotifications.js';
import { enable as tahoeInkEnable, disable as tahoeInkDisable } from './apps/tahoeInk.js';
import { enable as topbarButtonsEnable, disable as topbarButtonsDisable } from './apps/topbarButtons.js';
import { enable as reduceWindowAnimationsEnable, disable as reduceWindowAnimationsDisable } from './apps/reduceWindowAnimations.js';
import { enable as gtkThemeSyncEnable, disable as gtkThemeSyncDisable } from './apps/gtkThemeSync.js';
import { enable as labelBlurEnable, disable as labelBlurDisable } from './apps/labelBlur.js';
import { enable as keyboardIndicatorEnable, disable as keyboardIndicatorDisable } from './apps/keyboardIndicator.js';
import { enable as macWindowManagementEnable, disable as macWindowManagementDisable } from './apps/macWindowManagement.js';
import { enable as windowControlsEnable, disable as windowControlsDisable } from './apps/windowControls.js';
import { enable as tahoeScreenCastEnable, disable as tahoeScreenCastDisable } from './apps/tahoeScreenCast.js';
import { enable as tahoeOSDEnable, disable as tahoeOSDDisable } from './apps/tahoeOSD.js';
import { enable as dockStacksEnable, disable as dockStacksDisable } from './apps/dockStacks.js';
import { enable as tahoeQuickLookEnable, disable as tahoeQuickLookDisable } from './apps/tahoeQuickLook.js';
import { enable as tahoeGetInfoEnable, disable as tahoeGetInfoDisable } from './apps/tahoeGetInfo.js';
import { enable as macAppNapEnable, disable as macAppNapDisable } from './apps/macAppNap.js';

export default class KiwiExtension extends Extension {
    _resolveDark() {
        try {
            const scheme = this._interfaceSettings?.get_string('color-scheme');
            return scheme === 'prefer-dark';
        } catch (_) {
            return false;
        }
    }

    _on_settings_changed(key) {
        const gettextFunc = this.gettext ? this.gettext.bind(this) : (m => m);
        try {
            tahoeInkEnable();
        } catch (e) {
            console.warn(`[kiwi] tahoeInkEnable: ${e}`);
        }

        // Fast synchronous init on extension enable (avoids multi-second async import?v=... stalls)
        if (key === null) {
            const isGdm = Main.sessionMode?.currentMode === 'gdm' || Main.sessionMode?.isGreeter;
            if (!isGdm) {
                try {
                    tahoeNCEnable(this._settings, gettextFunc);
                    this._tahoeNC = { disable: tahoeNCDisable };
                } catch (e) { console.warn(`[kiwi] tahoeNCEnable: ${e}`); }
            }
            try { tahoeQuickSettingsEnable(this._settings, gettextFunc); } catch (e) { console.warn(`[kiwi] tahoeQuickSettingsEnable: ${e}`); }
            try { topbarButtonsEnable(); } catch (e) { console.warn(`[kiwi] topbarButtons: ${e}`); }
            try { keyboardIndicatorEnable(this._settings); } catch (e) { console.warn(`[kiwi] keyboardIndicator: ${e}`); }
            try { labelBlurEnable(); } catch (e) { console.warn(`[kiwi] labelBlur: ${e}`); }
            try { tahoeOSDEnable(); this._tahoeOSD = { disable: tahoeOSDDisable }; } catch (e) { console.warn(`[kiwi] tahoeOSD: ${e}`); }
            if (isGdm)
                return;
            try {
                reduceWindowAnimationsEnable();
            } catch (_) {}
            try {
                const wmUri = `${this.dir.get_child('apps').get_child('macWindowManagement.js').get_uri()}?v=${Date.now()}`;
                import(wmUri).then(mod => {
                    if (!this._settings) return;
                    if (this._macWindowManagementMod && this._macWindowManagementMod !== mod) {
                        try { this._macWindowManagementMod.disable(); } catch (_) {}
                    }
                    this._macWindowManagementMod = mod;
                    try { mod.enable(); } catch (e) { console.warn(`[kiwi] macWindowManagement: ${e}`); }
                }).catch(() => {
                    try { macWindowManagementEnable(); } catch (e) { console.warn(`[kiwi] macWindowManagement: ${e}`); }
                });
            } catch (e) { console.warn(`[kiwi] macWindowManagement: ${e}`); }
            try {
                if (this._settings?.get_boolean('show-window-controls'))
                    windowControlsEnable(this);
                else
                    windowControlsDisable();
            } catch (e) { console.warn(`[kiwi] windowControls: ${e}`); }
            try { tahoeScreenCastEnable(this._settings, gettextFunc); } catch (e) { console.warn(`[kiwi] tahoeScreenCast: ${e}`); }
            try { dockStacksEnable(); } catch (e) { console.warn(`[kiwi] dockStacks: ${e}`); }
            try {
                const qlUri = `${this.dir.get_child('apps').get_child('tahoeQuickLook.js').get_uri()}?v=${Date.now()}`;
                import(qlUri).then(mod => {
                    if (!this._settings) return;
                    if (this._tahoeQL && this._tahoeQL !== mod) {
                        try { this._tahoeQL.disable(); } catch (_) {}
                    }
                    this._tahoeQL = mod;
                    try { mod.enable(); } catch (e) { console.warn(`[kiwi] tahoeQuickLook: ${e}`); }
                }).catch(() => {
                    try { tahoeQuickLookEnable(); this._tahoeQL = { disable: tahoeQuickLookDisable }; } catch (e) { console.warn(`[kiwi] tahoeQuickLook: ${e}`); }
                });
            } catch (e) { console.warn(`[kiwi] tahoeQuickLook: ${e}`); }
            try { tahoeGetInfoEnable(); this._tahoeGI = { disable: tahoeGetInfoDisable }; } catch (e) { console.warn(`[kiwi] tahoeGetInfo: ${e}`); }
            return;
        }

        try {
            const ncUri = `${this.dir.get_child('apps').get_child('tahoeNotifications.js').get_uri()}?v=${Date.now()}`;
            import(ncUri).then(mod => {
                if (this._tahoeNC && this._tahoeNC !== mod) {
                    try { this._tahoeNC.disable(); } catch (_) {}
                }
                this._tahoeNC = mod;
                mod.enable(this._settings, gettextFunc);
            }).catch(e => {
                console.warn(`[kiwi] tahoeNCEnable dynamic import failed: ${e}`);
                tahoeNCEnable(this._settings, gettextFunc);
            });
        } catch (e) {
            console.warn(`[kiwi] tahoeNCEnable: ${e}`);
        }
        try {
            const ccUri = `${this.dir.get_child('apps').get_child('tahoeControlCenter.js').get_uri()}?v=${Date.now()}`;
            import(ccUri).then(mod => {
                if (this._tahoeCC && this._tahoeCC !== mod) {
                    try { this._tahoeCC.disable(); } catch (_) {}
                }
                this._tahoeCC = mod;
                mod.enable(this._settings, gettextFunc);
            }).catch(e => {
                console.warn(`[kiwi] tahoeQuickSettingsEnable dynamic import failed: ${e}`);
                tahoeQuickSettingsEnable(this._settings, gettextFunc);
            });
        } catch (e) {
            console.warn(`[kiwi] tahoeQuickSettingsEnable: ${e}`);
        }
        try {
            const tbUri = this.dir.get_child('apps').get_child('topbarButtons.js').get_uri();
            import(tbUri).then(mod => {
                if (this._topbarButtonsMod && this._topbarButtonsMod !== mod) {
                    try { this._topbarButtonsMod.disable(); } catch (_) {}
                }
                this._topbarButtonsMod = mod;
                mod.enable();
            }).catch(e => {
                console.warn(`[kiwi] topbarButtons dynamic import failed: ${e}`);
                topbarButtonsEnable();
            });
        } catch (e) {
            console.warn(`[kiwi] topbarButtons: ${e}`);
        }
        try {
            const kbUri = `${this.dir.get_child('apps').get_child('keyboardIndicator.js').get_uri()}?v=${Date.now()}`;
            import(kbUri).then(mod => {
                if (this._keyboardIndicatorMod && this._keyboardIndicatorMod !== mod) {
                    try { this._keyboardIndicatorMod.disable(); } catch (_) {}
                }
                this._keyboardIndicatorMod = mod;
                mod.enable(this._settings);
            }).catch(e => {
                console.warn(`[kiwi] keyboardIndicator dynamic import failed: ${e}`);
                keyboardIndicatorEnable(this._settings);
            });
        } catch (e) {
            console.warn(`[kiwi] keyboardIndicator: ${e}`);
        }
        try {
            const lbUri = this.dir.get_child('apps').get_child('labelBlur.js').get_uri();
            import(lbUri).then(mod => {
                if (this._labelBlurMod && this._labelBlurMod !== mod) {
                    try { this._labelBlurMod.disable(); } catch (_) {}
                }
                this._labelBlurMod = mod;
                mod.enable();
            }).catch(e => {
                console.warn(`[kiwi] labelBlur dynamic import failed: ${e}`);
                labelBlurEnable();
            });
        } catch (e) {
            console.warn(`[kiwi] labelBlur: ${e}`);
        }
        try {
            const osdUri = this.dir.get_child('apps').get_child('tahoeOSD.js').get_uri();
            import(osdUri).then(mod => {
                if (this._tahoeOSD && this._tahoeOSD !== mod) {
                    try { this._tahoeOSD.disable(); } catch (_) {}
                }
                this._tahoeOSD = mod;
                mod.enable();
            }).catch(e => {
                console.warn(`[kiwi] tahoeOSD dynamic import failed: ${e}`);
            });
        } catch (e) {
            console.warn(`[kiwi] tahoeOSD: ${e}`);
        }

        try {
            reduceWindowAnimationsEnable();
        } catch (_) {}

        try {
            const wmUri = this.dir.get_child('apps').get_child('macWindowManagement.js').get_uri();
            import(wmUri).then(mod => {
                if (this._macWindowManagementMod && this._macWindowManagementMod !== mod) {
                    try { this._macWindowManagementMod.disable(); } catch (_) {}
                }
                this._macWindowManagementMod = mod;
                mod.enable();
            }).catch(e => {
                console.warn(`[kiwi] macWindowManagement dynamic import failed: ${e}`);
                macWindowManagementEnable();
            });
        } catch (e) {
            console.warn(`[kiwi] macWindowManagement: ${e}`);
        }

        try {
            const wcUri = this.dir.get_child('apps').get_child('windowControls.js').get_uri();
            import(wcUri).then(mod => {
                if (this._windowControlsMod && this._windowControlsMod !== mod) {
                    try { this._windowControlsMod.disable(); } catch (_) {}
                }
                this._windowControlsMod = mod;
                if (this._settings?.get_boolean('show-window-controls'))
                    mod.enable(this);
                else
                    mod.disable();
            }).catch(e => {
                console.warn(`[kiwi] windowControls dynamic import failed: ${e}`);
                if (this._settings?.get_boolean('show-window-controls'))
                    windowControlsEnable(this);
                else
                    windowControlsDisable();
            });
        } catch (e) {
            console.warn(`[kiwi] windowControls: ${e}`);
        }

        try {
            const scUri = this.dir.get_child('apps').get_child('tahoeScreenCast.js').get_uri();
            import(scUri).then(mod => {
                if (this._tahoeScreenCastMod && this._tahoeScreenCastMod !== mod) {
                    try { this._tahoeScreenCastMod.disable(); } catch (_) {}
                }
                this._tahoeScreenCastMod = mod;
                mod.enable(this._settings, gettextFunc);
            }).catch(e => {
                console.warn(`[kiwi] tahoeScreenCast dynamic import failed: ${e}`);
                tahoeScreenCastEnable(this._settings, gettextFunc);
            });
        } catch (e) {
            console.warn(`[kiwi] tahoeScreenCast: ${e}`);
        }

        try { dockStacksEnable(); } catch (e) { console.warn(`[kiwi] dockStacks: ${e}`); }
    }

    enable() {
        try {
            this._settings = this.getSettings('org.gnome.shell.extensions.kiwi');
        } catch (_) {
            this._settings = new Gio.Settings({ schema_id: 'org.gnome.shell.extensions.kiwi' });
        }
        if (this._settings) {
            this._settingsChangedId = this._settings.connect('changed', (_settings, key) => this._on_settings_changed(key));
        }
        try {
            this._interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
        } catch (_) {
            this._interfaceSettings = null;
        }

        if (!(Main.sessionMode?.currentMode === 'gdm' || Main.sessionMode?.isGreeter)) {
            try {
                gtkThemeSyncEnable();
            } catch (_) {}
        }

        this._setupMutualExclusion();
        this._on_settings_changed(null);
        globalThis._macKiwiReady = true;
    }

    _setupMutualExclusion() {
        globalThis._macCloseAllCenters = function(except) {
            if (except !== 'qs') {
                try {
                    if (typeof globalThis._tahoeQSClose === 'function')
                        globalThis._tahoeQSClose();
                } catch (_) {}
            }
            if (except !== 'nc') {
                try {
                    if (typeof globalThis._tahoeNCClose === 'function')
                        globalThis._tahoeNCClose(true);
                } catch (_) {}
                try {
                    if (typeof globalThis._tahoeNotificationCenterClose === 'function')
                        globalThis._tahoeNotificationCenterClose();
                } catch (_) {}
            }
            if (except !== 'spotlight') {
                try {
                    if (globalThis._macSpotlightGlobalInstance?._isOpen)
                        globalThis._macSpotlightGlobalInstance.close(true);
                    else if (typeof globalThis._macSpotlightClose === 'function')
                        globalThis._macSpotlightClose(true);
                } catch (_) {}
            }
            if (except !== 'clipboard') {
                try {
                    if (globalThis._macClipboardGlobalInstance?._isOpen)
                        globalThis._macClipboardGlobalInstance.close(true);
                    else if (typeof globalThis._macClipboardClose === 'function')
                        globalThis._macClipboardClose(true);
                } catch (_) {}
            }
            if (except !== 'panelMenu') {
                try {
                    const active = Main.panel?.menuManager?.activeMenu;
                    if (active && active !== Main.panel?.statusArea?.quickSettings?.menu && active !== Main.panel?.statusArea?.dateMenu?.menu)
                        active.close(1);
                } catch (_) {}
            }
        };

        try {
            const mm = Main.panel?.menuManager;
            if (mm && !this._origMenuOpenState) {
                this._origMenuOpenState = mm._onMenuOpenState;
                const self = this;
                mm._onMenuOpenState = function(menu, open) {
                    if (open) {
                        let except = 'panelMenu';
                        if (menu === Main.panel.statusArea?.quickSettings?.menu) {
                            except = 'qs';
                        } else if (menu === Main.panel.statusArea?.dateMenu?.menu) {
                            except = 'nc';
                        }
                        if (typeof globalThis._macCloseAllCenters === 'function') {
                            globalThis._macCloseAllCenters(except);
                        }
                    }
                    return self._origMenuOpenState ? self._origMenuOpenState.call(this, menu, open) : undefined;
                };
            }
        } catch (_) {}
        try { macAppNapEnable(); } catch (_) {}
    }

    disable() {
        try { macAppNapDisable(); } catch (_) {}
        globalThis._macKiwiReady = false;
        try {
            globalThis.__macStressProfilerMod?.disable?.();
            delete globalThis.__macStressProfilerMod;
        } catch (_) {}
        if (this._origMenuOpenState && Main.panel?.menuManager) {
            Main.panel.menuManager._onMenuOpenState = this._origMenuOpenState;
            this._origMenuOpenState = null;
        }

        if (this._settingsChangedId && this._settings) {
            this._settings.disconnect(this._settingsChangedId);
            this._settingsChangedId = null;
        }
        this._interfaceSettings = null;

        try {
            if (this._topbarButtonsMod) {
                this._topbarButtonsMod.disable();
                this._topbarButtonsMod = null;
            }
            topbarButtonsDisable();
        } catch (_) {}
        try {
            if (this._keyboardIndicatorMod) {
                this._keyboardIndicatorMod.disable();
                this._keyboardIndicatorMod = null;
            }
            keyboardIndicatorDisable();
        } catch (_) {}
        try {
            if (this._tahoeCC) {
                this._tahoeCC.disable();
                this._tahoeCC = null;
            }
            tahoeQuickSettingsDisable();
        } catch (_) {}
        try {
            if (this._tahoeNC) {
                this._tahoeNC.disable();
                this._tahoeNC = null;
            }
            tahoeNCDisable();
        } catch (_) {}
        try { tahoeInkDisable(); } catch (_) {}
        try {
            if (this._labelBlurMod) {
                this._labelBlurMod.disable();
                this._labelBlurMod = null;
            }
            labelBlurDisable();
        } catch (_) {}
        try {
            if (this._tahoeOSD) {
                this._tahoeOSD.disable();
                this._tahoeOSD = null;
            }
        } catch (_) {}
        try {
            if (this._tahoeQL) {
                this._tahoeQL.disable();
                this._tahoeQL = null;
            }
            tahoeQuickLookDisable();
        } catch (_) {}
        try {
            if (this._tahoeGI) {
                this._tahoeGI.disable();
                this._tahoeGI = null;
            }
            tahoeGetInfoDisable();
        } catch (_) {}
        try { reduceWindowAnimationsDisable(); } catch (_) {}
        try { gtkThemeSyncDisable(); } catch (_) {}
        try {
            if (this._macWindowManagementMod) {
                this._macWindowManagementMod.disable();
                this._macWindowManagementMod = null;
            }
            macWindowManagementDisable();
        } catch (_) {}
        try {
            if (this._windowControlsMod) {
                this._windowControlsMod.disable();
                this._windowControlsMod = null;
            }
            windowControlsDisable();
        } catch (_) {}
        try {
            if (this._tahoeScreenCastMod) {
                this._tahoeScreenCastMod.disable();
                this._tahoeScreenCastMod = null;
            }
            tahoeScreenCastDisable();
        } catch (_) {}
        try { dockStacksDisable(); } catch (_) {}

        this._settings = null;
    }
}
