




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
import { enable as fullscreenSpacesEnable, disable as fullscreenSpacesDisable } from './apps/moveFullscreenWindow.js';
import { enable as dockStacksEnable, disable as dockStacksDisable } from './apps/dockStacks.js';
import { enable as minimizedToDockEnable, disable as minimizedToDockDisable } from './apps/minimizedToDock.js';

export default class KiwiExtension extends Extension {
    _resolveDark() {
        try {
            const scheme = this._interfaceSettings?.get_string('color-scheme');
            return scheme === 'prefer-dark';
        } catch (_) {
            return false;
        }
    }

    // Quick Look and Get Info of 0.12. Quick Look needs GStreamer, so both are loaded
    // on their own: a missing library must not take the whole extension down.
    _loadFileViewers() {
        if (this._fileViewers)
            return;
        this._fileViewers = [];
        for (const name of ['tahoeQuickLook', 'tahoeGetInfo']) {
            import(`./apps/${name}.js`).then(mod => {
                if (!this._settings || !this._fileViewers)
                    return;
                mod.enable();
                this._fileViewers.push(mod);
            }).catch(e => console.warn(`[kiwi] ${name}: ${e}`));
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
                try { tahoeNCEnable(this._settings, gettextFunc); } catch (e) { console.warn(`[kiwi] tahoeNCEnable: ${e}`); }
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
            try { macWindowManagementEnable(); } catch (e) { console.warn(`[kiwi] macWindowManagement: ${e}`); }
            try {
                if (this._settings?.get_boolean('show-window-controls'))
                    windowControlsEnable(this);
                else
                    windowControlsDisable();
            } catch (e) { console.warn(`[kiwi] windowControls: ${e}`); }
            try { tahoeScreenCastEnable(this._settings, gettextFunc); } catch (e) { console.warn(`[kiwi] tahoeScreenCast: ${e}`); }
            try { dockStacksEnable(); } catch (e) { console.warn(`[kiwi] dockStacks: ${e}`); }
            try {
                if (this._settings.get_boolean('move-window-to-new-workspace'))
                    fullscreenSpacesEnable();
            } catch (e) { console.warn(`[kiwi] fullscreenSpaces: ${e}`); }
            this._syncMinimizedToDock();
            this._loadFileViewers();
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
            const kbUri = this.dir.get_child('apps').get_child('keyboardIndicator.js').get_uri();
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
            this._settingsChangedId = this._settings.connect('changed', (_settings, key) => {
                // Only the Dock depends on this one: do not reload every module.
                if (key === 'minimize-to-dock')
                    this._syncMinimizedToDock();
                else
                    this._on_settings_changed(key);
            });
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

    // On: thumbnails beside the Trash. Off: windows go into their app's icon.
    _syncMinimizedToDock() {
        try {
            if (this._settings?.get_boolean('minimize-to-dock'))
                minimizedToDockEnable();
            else
                minimizedToDockDisable();
        } catch (e) {
            console.warn(`[kiwi] minimizedToDock: ${e}`);
        }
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
    }

    disable() {
        for (const mod of this._fileViewers ?? []) {
            try { mod.disable(); } catch (e) { console.warn(`[kiwi] file viewers: ${e}`); }
        }
        this._fileViewers = null;
        globalThis._macKiwiReady = false;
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
        try { reduceWindowAnimationsDisable(); } catch (_) {}
        try { gtkThemeSyncDisable(); } catch (_) {}
        try {
            if (this._macWindowManagementMod) {
                this._macWindowManagementMod.disable();
                this._macWindowManagementMod = null;
            }
            macWindowManagementDisable();
            fullscreenSpacesDisable();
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
        try { minimizedToDockDisable(); } catch (_) {}
        try { dockStacksDisable(); } catch (_) {}

        this._settings = null;
    }
}
