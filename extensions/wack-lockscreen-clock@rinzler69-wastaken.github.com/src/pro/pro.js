import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    CUPERTINO_PROMPT_VERTICAL_FRACTION,
} from '../main/constants.js';
import { _log, _logError, _setActorVisible, GDM_CROSSFADE_DURATION } from './gdmUtils.js';
import { GdmClockManager } from './gdmClockManager.js';
import { GdmWallpaperManager } from './gdmWallpaperManager.js';
import { GdmUserListManager } from './gdmUserListManager.js';
import { GdmMessageManager } from './gdmMessageManager.js';
import { GdmPromptStyling } from './gdmPromptStyling.js';
import { GdmAvatarManager } from './gdmAvatarManager.js';
import { GdmAnimationController } from './gdmAnimationController.js';
import { GdmPowerButtons } from './gdmPowerButtons.js';
import { PasswordIndicators, connectFailureShake } from '../main/passwordField.js';
import { clockLook } from '../main/clockFont.js';
import { AVATAR_TO_BOTTOM } from '../main/layoutManager.js';
import { LockscreenMenuBarManager } from '../main/lockscreenMenuBar.js';

const MESSAGE_PROMPT_GAP = 48;

function _getMacBootId() {
    try {
        const [ok, bytes] = GLib.file_get_contents('/proc/sys/kernel/random/boot_id');
        if (ok && bytes)
            return new TextDecoder().decode(bytes).trim() || 'boot';
    } catch (_) {}
    return 'boot';
}

function _hasCompletedColdBootSplash() {
    const bootId = _getMacBootId();
    try {
        const dir = Gio.File.new_for_path('/dev/shm');
        const iter = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
        let info;
        while ((info = iter.next_file(null)) !== null) {
            const name = info.get_name();
            if (!name.startsWith('.macw1y_gdm_boot_') && !name.startsWith('.macw1y_session_'))
                continue;
            try {
                const [ok, bytes] = GLib.file_get_contents(`/dev/shm/${name}`);
                if (ok && bytes && new TextDecoder().decode(bytes).trim() === bootId)
                    return true;
            } catch (_) {}
        }
    } catch (_) {}
    return false;
}

function _markBootSplashState(prefix) {
    const bootId = _getMacBootId();
    try {
        let uid = null;
        try {
            uid = new Gio.Credentials().get_unix_user();
        } catch (_) {}
        if (uid === null || uid === undefined)
            uid = (GLib.get_user_name() || 'user').replace(/[^a-zA-Z0-9_-]/g, '_');
        const path = `/dev/shm/${prefix}${uid}`;
        GLib.file_set_contents(path, `${bootId}\n`);
        try {
            Gio.File.new_for_path(path).set_attribute_uint32(
                'unix::mode', 0o644, Gio.FileQueryInfoFlags.NONE, null);
        } catch (_) {}
    } catch (_) {}
}

export class GdmManager {
    constructor(extension) {
        this._extension = extension;
        this._settings = extension.getSettings();
        this._interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
        this._active = false;
        this._dialog = null;
        this._dialogParent = null;
        this._menuBarManager = null;


        this._clockManager = new GdmClockManager(this);
        this._wallpaperManager = new GdmWallpaperManager(this);
        this._userListManager = new GdmUserListManager(this);
        this._messageManager = new GdmMessageManager(this);
        this._promptStyling = new GdmPromptStyling(this);
        this._avatarManager = new GdmAvatarManager(this);
        this._animController = new GdmAnimationController(this);
        this._powerButtons = new GdmPowerButtons(this);
        this._passwordIndicators = null;

        this._origEnsureUnlockDialog = null;
        this._findDialogTimeoutId = null;
        this._origShowPrompt = null;
        this._origOnReset = null;
        this._origVfuncAllocate = null;
        this._allocationHandlers = [];
        this._opacityId = null;
        this._cupertinoRestPromptContainer = null;
        this._cupertinoRestPrompt = null;
        this._currentWallpaperMetadata = null;
        this._lastWellH = undefined;
        this._lastYCenterFraction = undefined;
        this._selectedPromptMode = 'cupertino';
        this._legacyPromptChromeVisible = false;
        this._origAuthPromptReset = null;
        this._promptResetAnimating = false;
        this._verificationSucceeded = false;
        this._legacyPromptAnimationState = 'idle';
        this._hasAutoSelectedUser = false;
        this._skipLegacyPromptEntryAnimation = false;
        this._origLoginScreenSessionActivated = null;
        this._origOnSessionOpened = null;
        this._origStartSession = null;
        this._origOnVerificationComplete = null;
        this._userVerifierCompleteId = 0;
        this._userVerifierSessionOpenedId = 0;
        this._isNotListed = false;
        this._notListedButtonId = 0;
        this._origAskForUsername = null;
        this._origBeginVerificationForItem = null;
        this._origOnPrompted = null;
        this._origSetUserListExpanded = null;
        this._origAuthPromptCancel = null;
        this._origBindOpacity = null;
        this._gdmBootCover = null;
        this._bootRevealTimeoutId = 0;
        this._bootRevealIdleId = 0;
        this._bootRevealed = false;
    }

    enable() {
        _log('[WACK/GdmManager] enable() called, mode=' + Main.sessionMode.currentMode);
        if (Main.sessionMode.currentMode !== 'gdm') return;

        this._active = true;
        const isColdBootSplash = !_hasCompletedColdBootSplash();
        this._bootRevealed = !isColdBootSplash;
        globalThis._wackHandlesBootCover = true;
        if (isColdBootSplash) {
            this._ensureBootCover();
        } else {
            this._destroyBootCover();
            try {
                const leftover = Main.layoutManager?._gdmBootCover || globalThis._wackGdmBootCover;
                if (leftover) {
                    leftover.remove_all_transitions?.();
                    leftover.destroy();
                }
                if (Main.layoutManager?._gdmBootCover)
                    Main.layoutManager._gdmBootCover = null;
                globalThis._wackGdmBootCover = null;
            } catch (_) {}
        }

        const themeContext = St.ThemeContext.get_for_stage(global.stage);
        themeContext.connectObject('notify::theme', () => this._ensureStylesheetLoaded(), this);
        this._ensureStylesheetLoaded();

        if (Main.screenShield) {
            this._origEnsureUnlockDialog = Main.screenShield._ensureUnlockDialog;
            Main.screenShield._ensureUnlockDialog = (allowCancel) => {
                const res = this._origEnsureUnlockDialog.call(Main.screenShield, allowCancel);

                if (Main.screenShield._dialog && this._dialog !== Main.screenShield._dialog) {
                    if (this._dialog) {
                        this._teardown();
                    }
                    this._dialog = Main.screenShield._dialog;
                    this._setup();
                    this._applyWallpaper();
                    this._restartDialogFadeIn();
                }
                return res;
            };
        }

        const existingDialog = this._findLoginDialog();
        if (existingDialog) {
            this._dialog = existingDialog;
            this._setup();
            this._applyWallpaper();
            this._restartDialogFadeIn();
        } else {
            let attempts = 0;
            const pollForDialog = () => {
                const dlg = this._findLoginDialog();
                if (dlg && !this._dialog) {
                    this._dialog = dlg;
                    this._setup();
                    this._applyWallpaper();
                    this._restartDialogFadeIn();
                    this._findDialogTimeoutId = null;
                    return GLib.SOURCE_REMOVE;
                }
                attempts++;
                if (attempts < 100 && this._active) {
                    return GLib.SOURCE_CONTINUE;
                }
                this._findDialogTimeoutId = null;
                this._scheduleBootReveal(true);
                return GLib.SOURCE_REMOVE;
            };
            this._findDialogTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, pollForDialog);
            GLib.Source.set_name_by_id(this._findDialogTimeoutId, '[WACK] GdmManager.pollForDialog');
        }
    }

    disable() {
        this._active = false;

        const themeContext = St.ThemeContext.get_for_stage(global.stage);
        themeContext.disconnectObject(this);
        this._unloadStylesheet();

        if (this._origEnsureUnlockDialog && Main.screenShield) {
            Main.screenShield._ensureUnlockDialog = this._origEnsureUnlockDialog;
            this._origEnsureUnlockDialog = null;
        }

        if (this._findDialogTimeoutId) {
            GLib.source_remove(this._findDialogTimeoutId);
            this._findDialogTimeoutId = null;
        }

        this._teardown();
        this._destroyBootCover();
        globalThis._wackHandlesBootCover = false;
        this._settings = null;
        this._interfaceSettings = null;
    }

    _ensureBootCover() {
        if (this._bootRevealed || _hasCompletedColdBootSplash())
            return null;
        const uiGroup = Main.layoutManager?.uiGroup;
        if (!uiGroup)
            return null;

        if (!this._gdmBootCover) {
            const existing = Main.layoutManager?._gdmBootCover || globalThis._wackGdmBootCover ||
                uiGroup.get_children().find(c => c.name === 'gdmBootCover');
            if (existing) {
                this._gdmBootCover = existing;
                if (Main.layoutManager?._gdmBootCover === existing)
                    Main.layoutManager._gdmBootCover = null;
                globalThis._wackGdmBootCover = null;
            } else {
                const screenW = global.stage.width || global.screen_width || 1920;
                const screenH = global.stage.height || global.screen_height || 1080;
                this._gdmBootCover = new St.Widget({
                    name: 'gdmBootCover',
                    style: 'background-color: #000000;',
                    layout_manager: new Clutter.FixedLayout(),
                    x: 0,
                    y: 0,
                    width: screenW,
                    height: screenH,
                    opacity: 255,
                    reactive: true,
                });

                // Carry Plymouth's centered Apple logo & completed progress bar visually across the DRM handoff
                // so the black boot screen dissolves gently into GDM without an abrupt snap.
                try {
                    const logoPaths = [
                        '/usr/share/plymouth/themes/macw1y-boot/logo.png',
                        '/usr/share/plymouth/themes/apple-mac/logo.png',
                    ];
                    const foundLogo = logoPaths.find(p => GLib.file_test(p, GLib.FileTest.EXISTS));
                    if (foundLogo) {
                        const logoOverlay = new St.Widget({
                            name: 'macBootLogoOverlay',
                            layout_manager: new Clutter.FixedLayout(),
                            x: 0,
                            y: 0,
                            width: screenW,
                            height: screenH,
                            opacity: 255,
                        });
                        const logoH = Math.max(50, Math.round(screenH * 0.092));
                        const logoW = Math.round(logoH * 0.8125);
                        const logoActor = new St.Widget({
                            style: `background-image: url("file://${foundLogo}"); background-size: contain; background-repeat: no-repeat; background-position: center;`,
                            x: Math.round((screenW - logoW) / 2),
                            y: Math.round((screenH - logoH) / 2),
                            width: logoW,
                            height: logoH,
                        });
                        logoOverlay.add_child(logoActor);

                        const barW = Math.min(400, Math.max(180, Math.round(screenW * 0.14)));
                        const barH = Math.min(10, Math.max(4, Math.round(screenH * 0.0056)));
                        const barActor = new St.Widget({
                            style: `background-color: rgba(255, 255, 255, 0.92); border-radius: ${Math.max(2, Math.round(barH / 2))}px;`,
                            x: Math.round((screenW - barW) / 2),
                            y: Math.round(screenH * 0.93),
                            width: barW,
                            height: barH,
                        });
                        logoOverlay.add_child(barActor);
                        this._gdmBootCover.add_child(logoOverlay);
                    }
                } catch (_) {}

                uiGroup.add_child(this._gdmBootCover);
            }
        }

        try {
            this._gdmBootCover.remove_all_transitions?.();
            this._gdmBootCover.opacity = 255;
            this._gdmBootCover.visible = true;
            uiGroup.set_child_above_sibling(this._gdmBootCover, null);
        } catch (_) {}
        if (!this._bootCoverFailsafeId) {
            this._bootCoverFailsafeId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 6000, () => {
                this._bootCoverFailsafeId = 0;
                if (this._active && !this._bootRevealed)
                    this._scheduleBootReveal(true);
                else
                    this._destroyBootCover();
                return GLib.SOURCE_REMOVE;
            });
        }
        return this._gdmBootCover;
    }

    _destroyBootCover() {
        if (this._bootCoverFailsafeId) {
            GLib.source_remove(this._bootCoverFailsafeId);
            this._bootCoverFailsafeId = 0;
        }
        if (this._bootRevealTimeoutId) {
            GLib.source_remove(this._bootRevealTimeoutId);
            this._bootRevealTimeoutId = 0;
        }
        if (this._bootRevealIdleId) {
            GLib.source_remove(this._bootRevealIdleId);
            this._bootRevealIdleId = 0;
        }
        if (this._gdmBootCover) {
            try {
                this._gdmBootCover.remove_all_transitions?.();
                this._gdmBootCover.destroy();
            } catch (_) {}
            this._gdmBootCover = null;
        }
    }

    _scheduleBootReveal(immediate = false) {
        if (this._bootRevealed || !this._active)
            return;

        if (this._bootRevealIdleId) {
            GLib.source_remove(this._bootRevealIdleId);
            this._bootRevealIdleId = 0;
        }

        const runReveal = () => {
            if (this._bootRevealed || !this._active)
                return GLib.SOURCE_REMOVE;
            this._bootRevealed = true;
            _markBootSplashState('.macw1y_gdm_boot_');
            if (this._bootRevealTimeoutId) {
                GLib.source_remove(this._bootRevealTimeoutId);
                this._bootRevealTimeoutId = 0;
            }
            this._bootRevealIdleId = 0;

            const dialog = this._dialog;
            if (dialog) {
                dialog.remove_all_transitions();
                dialog.opacity = 255;
                if (!dialog._user && !this._isNotListed && dialog._userSelectionBox) {
                    const count = dialog._userList?._items?.size ?? 0;
                    if (count !== 1) {
                        this._positionUserList();
                        dialog._userSelectionBox.opacity = 255;
                        dialog._userSelectionBox.visible = true;
                    }
                }
            }
            if (this._clockManager?.clockWrapper) {
                this._clockManager.clockWrapper.remove_all_transitions();
                this._clockManager.clockWrapper.translation_y = 0;
                this._clockManager.clockWrapper.opacity = 255;
                this._clockManager.clockWrapper.visible = true;
                this._clockManager.positionClock();
            }
            if (Main.panel) {
                Main.panel.remove_all_transitions();
                Main.panel.translation_y = 0;
                Main.panel.opacity = 255;
            }

            const cover = this._gdmBootCover;
            if (cover) {
                try {
                    Main.layoutManager?.uiGroup?.set_child_above_sibling(cover, null);
                } catch (_) {}
                cover.remove_all_transitions();
                const fadeBlackBackdrop = () => {
                    if (!cover.get_stage?.()) {
                        if (this._gdmBootCover === cover)
                            this._gdmBootCover = null;
                        return;
                    }
                    cover.ease({
                        opacity: 0,
                        duration: 680,
                        mode: Clutter.AnimationMode.EASE_IN_OUT_CUBIC,
                        onComplete: () => {
                            if (this._gdmBootCover === cover)
                                this._gdmBootCover = null;
                            try { cover.destroy(); } catch (_) {}
                        },
                    });
                };
                const logoOverlay = cover.get_children?.().find(c => c.name === 'macBootLogoOverlay');
                if (logoOverlay) {
                    logoOverlay.remove_all_transitions();
                    logoOverlay.ease({
                        opacity: 0,
                        duration: 280,
                        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                        onComplete: () => {
                            try { logoOverlay.destroy(); } catch (_) {}
                            fadeBlackBackdrop();
                        },
                    });
                } else {
                    fadeBlackBackdrop();
                }
            }
            return GLib.SOURCE_REMOVE;
        };

        if (immediate) {
            this._bootRevealIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, runReveal);
        } else if (!this._bootRevealTimeoutId) {
            this._bootRevealTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1400, () => {
                this._bootRevealTimeoutId = 0;
                return runReveal();
            });
        }
    }

    _findLoginDialog() {
        if (Main.screenShield?._dialog)
            return Main.screenShield._dialog;
        const findInActor = (actor) => {
            if (!actor) return null;
            if (actor.has_style_class_name && actor.has_style_class_name('login-dialog'))
                return actor;
            if (actor.get_children) {
                for (const child of actor.get_children()) {
                    const res = findInActor(child);
                    if (res) return res;
                }
            }
            return null;
        };
        return findInActor(Main.layoutManager?.uiGroup);
    }

    _ensureStylesheetLoaded() {
        const themeContext = St.ThemeContext.get_for_stage(global.stage);
        const theme = themeContext.get_theme();
        if (!theme)
            return;

        const baseStylesheet = this._extension.dir.get_child('stylesheet.css');
        if (baseStylesheet.query_exists(null)) {
            theme.load_stylesheet(baseStylesheet);
        }

        const gdmStylesheet = this._extension.dir.get_child('src').get_child('pro').get_child('gdm.css');
        if (gdmStylesheet.query_exists(null)) {
            theme.load_stylesheet(gdmStylesheet);
        }

        _log('[WACK/GdmManager] Stylesheets loaded successfully');
    }

    _unloadStylesheet() {
        const themeContext = St.ThemeContext.get_for_stage(global.stage);
        const theme = themeContext.get_theme();
        if (!theme)
            return;

        const gdmStylesheet = this._extension.dir.get_child('src').get_child('pro').get_child('gdm.css');
        if (gdmStylesheet.query_exists(null)) {
            theme.unload_stylesheet(gdmStylesheet);
        }

        const baseStylesheet = this._extension.dir.get_child('stylesheet.css');
        if (baseStylesheet.query_exists(null)) {
            theme.unload_stylesheet(baseStylesheet);
        }

        _log('[WACK/GdmManager] Stylesheets unloaded');
    }

    _setup() {
        const dialog = this._dialog;
        if (!dialog) return;
        this._dialogParent = dialog.get_parent() || Main.screenShield?._lockDialogGroup || Main.layoutManager?.uiGroup;
        _log(`[WACK/GdmManager] _setup() started: dialog=${!!dialog}, parent=${!!this._dialogParent}`);

        this._verificationSucceeded = false;
        this._legacyPromptAnimationState = 'idle';
        this._skipLegacyPromptEntryAnimation = false;
        this._promptResetAnimating = false;
        this._isNotListed = false;

        if (dialog.vfunc_allocate) {
            this._origVfuncAllocate = dialog.vfunc_allocate;
            dialog.vfunc_allocate = (dialogBox) => {
                this._origVfuncAllocate.call(dialog, dialogBox);
                try {
                    this._clockManager?.positionClock(dialogBox);
                    this._userListManager?.positionUserList(dialogBox);
                    this._positionAuthPrompt(dialogBox);
                    this._powerButtons?.positionPowerButtons(dialogBox);
                } catch (allocErr) {
                    _logError(`[WACK/GdmManager] allocate error: ${allocErr.stack || allocErr}`);
                }
            };
        }

        if (dialog._loginScreenSessionActivated) {
            this._origLoginScreenSessionActivated = dialog._loginScreenSessionActivated.bind(dialog);
            dialog._loginScreenSessionActivated = (...args) => {
                _log('[WACK/GdmManager] _loginScreenSessionActivated called, resetting GDM state to idle');
                this._verificationSucceeded = false;
                this._legacyPromptAnimationState = 'idle';
                this._skipLegacyPromptEntryAnimation = false;
                this._promptResetAnimating = false;
                this._isNotListed = false;
                this._animController._legacySuccessFadeRunning = false;

                if (this._clockManager?.clockWrapper) {
                    this._clockManager.clockWrapper.remove_all_transitions();
                    this._clockManager.clockWrapper.opacity = 255;
                    this._clockManager.clockWrapper.scale_x = 1;
                    this._clockManager.clockWrapper.scale_y = 1;
                    this._clockManager.positionClock();
                }

                if (this._cupertinoRestPromptContainer) {
                    this._cupertinoRestPromptContainer.destroy();
                    this._cupertinoRestPromptContainer = null;
                    this._cupertinoRestPrompt = null;
                }

                if (dialog._authPrompt) {
                    dialog._authPrompt.remove_style_class_name('wack-cupertino-prompt');
                    dialog._authPrompt.remove_style_class_name('wack-gdm-legacy-prompt');
                    this._clearCupertinoPromptBackground();
                    dialog._authPrompt.translation_x = 0;
                    dialog._authPrompt.translation_y = 0;
                    dialog._authPrompt.scale_x = 1;
                    dialog._authPrompt.scale_y = 1;
                    dialog._authPrompt.opacity = 0;
                    dialog._authPrompt.visible = false;
                }

                this._setLegacyPromptChrome(false, false);
                this._setPromptBackgroundBlur(false, false);
                this._applyWallpaper(null);

                dialog._user = null;

                const res = this._origLoginScreenSessionActivated(...args);

                if (dialog._userSelectionBox) {
                    dialog._userSelectionBox.remove_all_transitions();
                    this._positionUserList();
                    dialog._userSelectionBox.opacity = 255;
                    dialog._userSelectionBox.visible = true;
                }

                this._powerButtons?.syncQuickSettingsVisibility();

                return res;
            };
        }

        try {
            this._wallpaperManager.setup(dialog, this._dialogParent);
            this._clockManager.setup(dialog, this._dialogParent);
            this._messageManager.setup(this._dialogParent);
            this._userListManager.setup(dialog);
            this._avatarManager.setup(dialog);


            if (!this._menuBarManager) {
                this._menuBarManager = new LockscreenMenuBarManager(this._extension);
                this._menuBarManager.setup();
            }

            _log('[WACK/GdmManager] Sub-managers setup completed');
        } catch (subErr) {
            _logError(`[WACK/GdmManager] Sub-manager setup error: ${subErr.stack || subErr}`);
        }


        if (Main.panel?._leftBox) {
            const mainBtn = Main.panel._leftBox.get_children().find(c => c.name === "gdm-main-menu");
            if (mainBtn) mainBtn.destroy();
        }


        if (dialog._bottomButtonGroup) {
            dialog._bottomButtonGroup.visible = false;
            dialog._bottomButtonGroup.opacity = 0;
            dialog._bottomButtonGroup.reactive = false;
            dialog._bottomButtonGroup.hide();
        }
        if (dialog._a11yMenuButton) {
            dialog._a11yMenuButton.visible = false;
            dialog._a11yMenuButton.opacity = 0;
            dialog._a11yMenuButton.hide();
        }


        if (dialog._userSelectionBox) {
            this._connectAllocation(dialog._userSelectionBox, () => {
                this._positionUserList();
                this._positionAuthPrompt();
            });
        }
        this._positionUserList();


        if (dialog._authPrompt) {
            this._connectAllocation(dialog._authPrompt, () => this._positionAuthPrompt());
        }
        if (this._messageManager.scrollView) {
            this._connectAllocation(this._messageManager.scrollView, () => this._positionAuthPrompt());
        }


        if (!dialog._user) {
            if (dialog._authPrompt) {
                dialog._authPrompt.visible = false;
                dialog._authPrompt.opacity = 0;
            }
            if (this._messageManager.scrollView) {
                this._messageManager.scrollView.visible = false;
                this._messageManager.scrollView.opacity = 0;
            }
            if (dialog._sessionMenuButton) {
                _setActorVisible(dialog._sessionMenuButton, false, 0);
            }
            if (dialog._userSelectionBox) {
                dialog._userSelectionBox.remove_all_transitions();
                const itemsCount = dialog._userList?._items?.size ?? 0;
                const waitingForSingleAutoSelect = !dialog._userListLoaded || itemsCount <= 1;
                if (waitingForSingleAutoSelect) {
                    // Keep picker hidden so single-user prompt never flashes at bottom before sliding up
                    dialog._userSelectionBox.opacity = 0;
                    dialog._userSelectionBox.visible = false;
                } else {
                    dialog._userSelectionBox.opacity = 255;
                    dialog._userSelectionBox.visible = true;
                    this._positionUserList();
                }
            }
        }


        if (dialog._loadUserList && !dialog._wackOrigLoadUserList) {
            this._wackOrigLoadUserList = dialog._loadUserList.bind(dialog);
            dialog._loadUserList = () => {
                this._wackOrigLoadUserList();
                this._autoSelectSingleUser(dialog);
            };
        }
        if (dialog._userListLoaded) {
            this._autoSelectSingleUser(dialog);
        }


        if (dialog._logoBin) {
            dialog._logoBin.opacity = 0;
        }

        let hasBeenFullyVisible = false;
        this._opacityId = dialog.connect('notify::opacity', () => {
            const op = dialog.opacity;
            if (op === 255) {
                if (!hasBeenFullyVisible) {
                    hasBeenFullyVisible = true;
                }
                if (this._clockManager?.clockWrapper) {
                    this._clockManager.clockWrapper.remove_all_transitions();
                    this._clockManager.clockWrapper.opacity = 255;
                    this._clockManager.clockWrapper.visible = true;
                }
                const messageActor = this._getLockscreenMessageActor();
                if (messageActor) {
                    if (this._selectedPromptMode !== 'wack' && !this._isNotListed && messageActor.visible) {
                        messageActor.opacity = 255;
                    } else {
                        _setActorVisible(messageActor, false, 0);
                    }
                }
            } else if (hasBeenFullyVisible) {
                if (this._clockManager?.clockWrapper && !this._verificationSucceeded) {
                    this._clockManager.clockWrapper.opacity = 255;
                    this._clockManager.clockWrapper.visible = true;
                }
                const messageActor = this._getLockscreenMessageActor();
                if (messageActor && !messageActor.get_transition('opacity')) {
                    if (this._selectedPromptMode !== 'wack' && !this._isNotListed && messageActor.visible) {
                        messageActor.opacity = op;
                    } else {
                        _setActorVisible(messageActor, false, 0);
                    }
                }
            }
        });

        this._origShowPrompt = dialog._showPrompt.bind(dialog);
        dialog._showPrompt = (...args) => {
            if (this._verificationSucceeded || this._legacyPromptAnimationState === 'success') {
                if (this._selectedPromptMode === 'wack')
                    this._resetLegacyPromptTransform();
                return;
            }

            if (this._promptResetAnimating || (!dialog._user && !this._isNotListed)) {
                return;
            }

            const wasAlreadyVisible = dialog._authPrompt?.visible;
            this._origShowPrompt(...args);







            if (wasAlreadyVisible && this._legacyPromptAnimationState === 'selection')
                return;

            this._onUserSelected();
        };

        this._origOnReset = dialog._onReset.bind(dialog);
        dialog._onReset = (...args) => {
            const resetType = args[1];





            if (!dialog._user && !this._isNotListed) {
                if (resetType === 0) {
                    this._origOnReset(...args);
                }
                return;
            }



            if (resetType === 2) {
                this._origOnReset(...args);
                return;
            }

            this._origOnReset(...args);

            if (!this._promptResetAnimating && !this._verificationSucceeded)
                this._onReset();
        };

        const markVerificationSuccess = () => {
            this._verificationSucceeded = true;
            this._legacyPromptAnimationState = 'success';
            this._skipLegacyPromptEntryAnimation = true;
            this._stopCursorBlink();
            if (this._selectedPromptMode === 'wack')
                this._resetLegacyPromptTransform();
        };

        const fadeOutOverlayActors = (duration = 250) => {
            if (this._clockManager?.clockWrapper) {
                this._clockManager.clockWrapper.remove_all_transitions();
                this._clockManager.clockWrapper.ease({
                    opacity: 0,
                    duration,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            }
            const messageActor = this._getLockscreenMessageActor();
            if (messageActor && messageActor.visible) {
                messageActor.remove_all_transitions();
                messageActor.ease({
                    opacity: 0,
                    duration,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            }
        };

        if (dialog._onSessionOpened) {
            this._origOnSessionOpened = dialog._onSessionOpened.bind(dialog);
            dialog._onSessionOpened = (...args) => {
                markVerificationSuccess();
                fadeOutOverlayActors(250);
                if (this._selectedPromptMode === 'wack') {
                    this._animateLegacyPromptSuccessFadeOut();
                    this._setLegacyPromptChrome(false, true);
                }
                return this._origOnSessionOpened(...args);
            };
        }

        if (dialog._bindOpacity) {
            this._origBindOpacity = dialog._bindOpacity.bind(dialog);
            dialog._bindOpacity = () => {
                const bgActors = new Set();
                if (this._wallpaperManager?.view) {
                    bgActors.add(this._wallpaperManager.view);
                    if (this._wallpaperManager.view.root)
                        bgActors.add(this._wallpaperManager.view.root);
                }
                if (dialog._backgroundGroup)
                    bgActors.add(dialog._backgroundGroup);
                if (Main.layoutManager?._backgroundGroup)
                    bgActors.add(Main.layoutManager._backgroundGroup);

                dialog._bindings = Main.layoutManager.uiGroup.get_children()
                    .filter(c => c !== Main.layoutManager.screenShieldGroup && !bgActors.has(c))
                    .map(c => dialog.bind_property('opacity', c, 'opacity', 0));
            };
        }

        if (dialog._startSession) {
            this._origStartSession = dialog._startSession.bind(dialog);
            dialog._startSession = (...args) => {
                markVerificationSuccess();
                if (this._wallpaperManager?.view) {
                    this._wallpaperManager.view.opacity = 255;
                    if (this._wallpaperManager.view.root)
                        this._wallpaperManager.view.root.opacity = 255;
                }
                fadeOutOverlayActors(250);
                if (dialog._authPrompt) {
                    dialog._authPrompt.ease({ opacity: 0, duration: 250, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
                }
                if (dialog._userSelectionBox) {
                    dialog._userSelectionBox.ease({ opacity: 0, duration: 250, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
                }
                if (Main.panel) {
                    Main.panel.ease({ opacity: 0, duration: 250, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
                }
                if (this._selectedPromptMode === 'wack') {
                    this._animateLegacyPromptSuccessFadeOut();
                    this._setLegacyPromptChrome(false, true);
                }
                return this._origStartSession(...args);
            };
        }

        if (dialog._onVerificationComplete) {
            this._origOnVerificationComplete = dialog._onVerificationComplete.bind(dialog);
            dialog._onVerificationComplete = (...args) => {
                markVerificationSuccess();
                return this._origOnVerificationComplete(...args);
            };
        }

        const userVerifier = dialog._userVerifier || dialog._authPrompt?._userVerifier;
        if (userVerifier) {
            this._userVerifierCompleteId = userVerifier.connect('verification-complete', () => {
                markVerificationSuccess();
            });
            this._userVerifierSessionOpenedId = userVerifier.connect('session-opened', () => {
                markVerificationSuccess();
            });
        }

        if (dialog._notListedButton) {
            this._notListedButtonId = dialog._notListedButton.connect('clicked', () => {
                this._isNotListed = true;
                this._updateLockscreenMessage();
            });
        }

        if (dialog._askForUsernameAndBeginVerification) {
            this._origAskForUsername = dialog._askForUsernameAndBeginVerification.bind(dialog);
            dialog._askForUsernameAndBeginVerification = (...args) => {
                this._isNotListed = true;
                this._updateLockscreenMessage();
                return this._origAskForUsername(...args);
            };
        }

        if (dialog._beginVerificationForItem) {
            this._origBeginVerificationForItem = dialog._beginVerificationForItem.bind(dialog);
            dialog._beginVerificationForItem = (...args) => {
                this._isNotListed = false;
                const item = args[0];
                const userLang = item?.user?.get_language() || null;
                if (userLang && this._clockManager)
                    this._clockManager.setUserLocale(userLang);
                return this._origBeginVerificationForItem(...args);
            };
        }

        if (dialog._onPrompted) {
            this._origOnPrompted = dialog._onPrompted.bind(dialog);
            dialog._onPrompted = (...args) => {
                if (this._promptResetAnimating || (!dialog._user && !this._isNotListed))
                    return;
                this._origOnPrompted(...args);
                this._animateSessionMenuButtonIn();
            };
        }

        if (dialog._setUserListExpanded) {
            this._origSetUserListExpanded = dialog._setUserListExpanded.bind(dialog);
            dialog._setUserListExpanded = (expanded) => {
                const wasVisible = dialog._userSelectionBox?.visible;
                this._origSetUserListExpanded(expanded);
                this._powerButtons?.syncQuickSettingsVisibility();
                if (expanded && dialog._userSelectionBox) {
                    this._positionUserList();
                    dialog._userSelectionBox.remove_all_transitions();
                    dialog._userSelectionBox.opacity = 255;
                    dialog._userSelectionBox.visible = true;
                }
            };
        }

        this._origAuthPromptReset = dialog._authPrompt.reset.bind(dialog._authPrompt);
        dialog._authPrompt.reset = (...args) => {
            const isVerified = this._verificationSucceeded ||
                this._legacyPromptAnimationState === 'success' ||
                (dialog._authPrompt?.verificationStatus === 3);

            if (isVerified) {
                markVerificationSuccess();
                return this._origAuthPromptReset(...args);
            }


            if (args[0]?.softReset) {
                if (!dialog._user && !this._isNotListed)
                    return undefined;
                return this._origAuthPromptReset(...args);
            }

            if (!dialog._user && !this._isNotListed && !dialog._authPrompt?.visible) {
                return this._origAuthPromptReset(...args);
            }

            if (this._promptResetAnimating)
                return undefined;

            this._promptResetAnimating = true;
            this._legacyPromptAnimationState = 'idle';

            if (this._selectedPromptMode === 'wack') {
                this._animateLegacyReturnToPicker();
                this._animateLegacyPromptOut(() => {
                    this._promptResetAnimating = false;
                    if (this._dialog?._authPrompt && this._origAuthPromptReset)
                        this._origAuthPromptReset(...args);
                });
            } else {
                this._animateCupertinoReturnToPicker();
                this._animateCupertinoPromptOut(() => {
                    this._promptResetAnimating = false;
                    if (this._dialog?._authPrompt && this._origAuthPromptReset)
                        this._origAuthPromptReset(...args);
                });
            }
            return undefined;
        };

        this._origAuthPromptCancel = dialog._authPrompt.cancel.bind(dialog._authPrompt);
        dialog._authPrompt.cancel = () => {
            if (dialog._authPrompt.verificationStatus === 3)
                return;

            dialog._user = null;
            this._isNotListed = false;




            dialog._authPrompt.verificationStatus = 4;
            this._origAuthPromptCancel();
        };

        if (dialog._authPrompt.setMessage) {
            this._origAuthPromptSetMessage = dialog._authPrompt.setMessage.bind(dialog._authPrompt);

            dialog._authPrompt.setMessage = (...args) => {
                this._origAuthPromptSetMessage(...args);
                if (this._promptStyling)
                    this._promptStyling.updatePromptMessageStyle();
            };
        }

        connectFailureShake(dialog._authPrompt, this,
            () => this._selectedPromptMode === 'cupertino');
        this._applyUserPresentation(this._currentWallpaperMetadata ?? null);
    }







    _applyUserPresentation(meta) {



        const defaultActions = this._wallpaperManager?.themeStore?.defaultTheme()?.meta?.systemActions;
        const systemActions = defaultActions ?? meta?.systemActions ?? (
            (this._settings && this._settings.settings_schema.has_key('cupertino-system-actions'))
                ? this._settings.get_boolean('cupertino-system-actions')
                : true
        );
        this._powerButtons.setEnabled(systemActions);
        const listUsers = this._wallpaperManager?.themeStore?.defaultTheme()?.meta?.loginWindowList;
        if (this._gdmSettings === undefined && listUsers !== undefined) {
            this._gdmSettings = new Gio.Settings({ schema_id: 'org.gnome.login-screen' });
            if (this._gdmSettings.get_boolean('disable-user-list') === listUsers)
                this._gdmSettings.set_boolean('disable-user-list', !listUsers);
        }

        const statusCorner = meta?.lockscreenMode !== 'wack' && (meta?.statusCorner ?? (this._settings ? this._settings.get_boolean('status-corner') : true));
        if (statusCorner)
            Main.panel.add_style_class_name('wack-status-corner');
        else
            Main.panel.remove_style_class_name('wack-status-corner');

        const authPrompt = this._dialog?._authPrompt;
        const indicators = meta?.passwordIndicators ?? (this._settings ? this._settings.get_boolean('password-indicators') : true);
        if (indicators && !this._passwordIndicators && authPrompt) {
            this._passwordIndicators = new PasswordIndicators(authPrompt);
        } else if (!indicators && this._passwordIndicators) {
            this._passwordIndicators.destroy();
            this._passwordIndicators = null;
        }

        const clock = this._clockManager?.clock;
        if (clock) {
            const clockWeight = meta?.clockLook ?? clockLook(this._settings);
            this._clockManager.setWeight(clockWeight);

            if (meta?.clockFormat !== undefined) {
                clock.setClockFormat(meta.clockFormat);
            } else {
                const override = this._settings?.get_string('clock-format') ?? 'system';
                const ifaceFormat = this._interfaceSettings?.get_string('clock-format') ?? '24h';
                clock.setClockFormat(override === 'system' ? ifaceFormat : override);
            }

            if (meta?.dateStyle !== undefined)
                clock.setDateStyle(meta.dateStyle);
            if (meta?.userLocale !== undefined)
                clock.setLocale(meta.userLocale);

            const clockTint = meta?.clockTint ?? (this._settings ? this._settings.get_boolean('clock-tint') : false);
            clock.setTint(clockTint);
        }
    }

    _restartDialogFadeIn() {
        const dialog = this._dialog;
        if (!dialog) return;

        if (!this._bootRevealed) {
            this._ensureBootCover();
            const wpGroup = this._wallpaperManager?.view?._group;
            if (wpGroup) {
                wpGroup.remove_all_transitions();
                wpGroup.visible = true;
                wpGroup.opacity = 255;
            }
            const bgGroup = Main.layoutManager?._backgroundGroup;
            if (bgGroup) {
                bgGroup.remove_all_transitions();
                bgGroup.opacity = 255;
            }
            const hasPromptReady = Boolean(dialog._user && dialog._authPrompt?.visible);
            const itemsCount = dialog._userList?._items?.size ?? 0;
            const hasMultiPickerReady = Boolean(dialog._userListLoaded && itemsCount > 1);
            if (hasPromptReady || hasMultiPickerReady) {
                this._scheduleBootReveal(true);
            } else {
                this._scheduleBootReveal(false);
            }
            return;
        }

        const FADE_DURATION = 950;
        const FADE_MODE = Clutter.AnimationMode.EASE_IN_OUT_CUBIC;


        const wpGroup = this._wallpaperManager?.view?._group;
        if (wpGroup) {
            wpGroup.remove_all_transitions();
            wpGroup.visible = true;
            wpGroup.opacity = 0;
            wpGroup.ease({
                opacity: 255,
                duration: FADE_DURATION,
                mode: FADE_MODE,
            });
        }


        const bgGroup = Main.layoutManager?._backgroundGroup;
        if (bgGroup) {
            bgGroup.remove_all_transitions();
            bgGroup.opacity = 0;
            bgGroup.ease({
                opacity: 255,
                duration: FADE_DURATION,
                mode: FADE_MODE,
            });
        }


        if (this._clockManager?.clockWrapper) {
            this._clockManager.clockWrapper.remove_all_transitions();
            this._clockManager.clockWrapper.visible = true;
            this._clockManager.positionClock();
            this._clockManager.clockWrapper.opacity = 0;
            this._clockManager.clockWrapper.translation_y = -20;
            this._clockManager.clockWrapper.ease({
                opacity: 255,
                translation_y: 0,
                duration: FADE_DURATION,
                mode: FADE_MODE,
            });
        }


        dialog.remove_all_transitions();
        dialog.opacity = 0;
        dialog.ease({
            opacity: 255,
            duration: FADE_DURATION,
            mode: FADE_MODE,
        });


        if (Main.panel) {
            Main.panel.remove_all_transitions();
            const panelHeight = Main.panel.height || 34;
            Main.panel.translation_y = -panelHeight;
            Main.panel.opacity = 0;
            Main.panel.ease({
                translation_y: 0,
                opacity: 255,
                duration: FADE_DURATION,
                mode: FADE_MODE,
            });
        }
    }

    _teardown() {
        if (Main.panel?._leftBox) {
            const mainBtn = Main.panel._leftBox.get_children().find(c => c.name === "gdm-main-menu");
            if (mainBtn) mainBtn.destroy();
        }
        this._verificationSucceeded = false;
        this._animController._legacySuccessFadeRunning = false;
        this._stopCursorBlink();
        this._promptResetAnimating = false;
        this._legacyPromptAnimationState = 'idle';
        this._skipLegacyPromptEntryAnimation = false;
        const dialog = this._dialog;

        this._wallpaperManager.teardown();
        this._clockManager.teardown();
        this._messageManager.teardown();
        this._userListManager.teardown(dialog);
        this._promptStyling.teardown();
        this._avatarManager.teardown();
        this._powerButtons.teardown();
        this._passwordIndicators?.destroy();
        this._passwordIndicators = null;

        if (this._menuBarManager) {
            this._menuBarManager.teardown();
            this._menuBarManager = null;
        }

        Main.panel.remove_style_class_name('wack-status-corner');
        dialog?._authPrompt?._userVerifier?.disconnectObject(this);

        if (this._cupertinoRestPromptContainer) {
            this._cupertinoRestPromptContainer.destroy();
            this._cupertinoRestPromptContainer = null;
            this._cupertinoRestPrompt = null;
        }

        if (this._opacityId && dialog) {
            dialog.disconnect(this._opacityId);
            this._opacityId = null;
        }

        if (this._origAuthPromptReset && dialog?._authPrompt) {
            dialog._authPrompt.reset = this._origAuthPromptReset;
            this._origAuthPromptReset = null;
        }
        if (this._origAuthPromptCancel && dialog?._authPrompt) {
            dialog._authPrompt.cancel = this._origAuthPromptCancel;
            this._origAuthPromptCancel = null;
        }
        if (this._origAuthPromptSetMessage && dialog?._authPrompt) {
            dialog._authPrompt.setMessage = this._origAuthPromptSetMessage;
            this._origAuthPromptSetMessage = null;
        }

        for (const { actor, id } of this._allocationHandlers)
            actor.disconnect(id);
        this._allocationHandlers = [];

        if (this._origVfuncAllocate && dialog) {
            dialog.vfunc_allocate = this._origVfuncAllocate;
            this._origVfuncAllocate = null;
        }
        if (this._origShowPrompt && dialog) {
            dialog._showPrompt = this._origShowPrompt;
            this._origShowPrompt = null;
        }
        if (this._origOnReset && dialog) {
            dialog._onReset = this._origOnReset;
            this._origOnReset = null;
        }
        if (this._origOnSessionOpened && dialog) {
            dialog._onSessionOpened = this._origOnSessionOpened;
            this._origOnSessionOpened = null;
        }
        if (this._origStartSession && dialog) {
            dialog._startSession = this._origStartSession;
            this._origStartSession = null;
        }
        if (this._origBindOpacity && dialog) {
            dialog._bindOpacity = this._origBindOpacity;
            this._origBindOpacity = null;
        }
        if (this._origOnVerificationComplete && dialog) {
            dialog._onVerificationComplete = this._origOnVerificationComplete;
            this._origOnVerificationComplete = null;
        }
        if (this._wackOrigLoadUserList && dialog) {
            dialog._loadUserList = this._wackOrigLoadUserList;
            this._wackOrigLoadUserList = null;
        }
        if (this._userVerifierCompleteId) {
            const uv = dialog?._userVerifier || dialog?._authPrompt?._userVerifier;
            if (uv)
                uv.disconnect(this._userVerifierCompleteId);
            this._userVerifierCompleteId = 0;
        }
        if (this._userVerifierSessionOpenedId) {
            const uv = dialog?._userVerifier || dialog?._authPrompt?._userVerifier;
            if (uv)
                uv.disconnect(this._userVerifierSessionOpenedId);
            this._userVerifierSessionOpenedId = 0;
        }
        if (this._notListedButtonId && dialog?._notListedButton) {
            dialog._notListedButton.disconnect(this._notListedButtonId);
            this._notListedButtonId = 0;
        }
        if (this._origAskForUsername && dialog) {
            dialog._askForUsernameAndBeginVerification = this._origAskForUsername;
            this._origAskForUsername = null;
        }
        if (this._origBeginVerificationForItem && dialog) {
            dialog._beginVerificationForItem = this._origBeginVerificationForItem;
            this._origBeginVerificationForItem = null;
        }
        if (this._origOnPrompted && dialog) {
            dialog._onPrompted = this._origOnPrompted;
            this._origOnPrompted = null;
        }
        if (this._origLoginScreenSessionActivated && dialog) {
            dialog._loginScreenSessionActivated = this._origLoginScreenSessionActivated;
            this._origLoginScreenSessionActivated = null;
        }
        if (this._origSetUserListExpanded && dialog) {
            dialog._setUserListExpanded = this._origSetUserListExpanded;
            this._origSetUserListExpanded = null;
        }

        if (dialog?._logoBin)
            dialog._logoBin.opacity = 255;

        if (dialog?._authPrompt) {
            dialog._authPrompt.translation_x = 0;
            dialog._authPrompt.translation_y = 0;
            dialog._authPrompt.remove_style_class_name('wack-cupertino-prompt');
            this._clearCupertinoPromptBackground();
            this._clearBottomButtonsBackground();
            if (dialog._authPrompt._message)
                dialog._authPrompt._message.remove_style_class_name('wack-cupertino-message');
            if (dialog._authPrompt._capsLockWarningLabel)
                dialog._authPrompt._capsLockWarningLabel.remove_style_class_name('wack-cupertino-caps-lock-warning');
        }

        if (dialog?._userSelectionBox) {
            dialog._userSelectionBox.translation_x = 0;
            dialog._userSelectionBox.translation_y = 0;
        }

        const systemBgActor = Main.layoutManager?._systemBackground;
        if (systemBgActor && systemBgActor.content?.background) {
            const bg = systemBgActor.content.background;
            bg.set_file(null, 0);
            let [res, color] = Cogl.Color.from_string('#282828');
            if (res)
                bg.set_color(color);
        }

        this._dialogParent = null;
        this._dialog = null;
    }

    _connectAllocation(actor, fn) {
        const id = actor.connect('notify::allocation', fn);
        this._allocationHandlers.push({ actor, id });
    }

    _positionAuthPrompt(dialogBox = null) {
        const authPrompt = this._dialog?._authPrompt;
        if (!authPrompt) return;
        if (this._selectedPromptMode === 'wack') return;
        const alloc = dialogBox || this._dialog.get_allocation_box();
        const w = alloc.x2 - alloc.x1;
        const h = alloc.y2 - alloc.y1;

        const restPrompt = this._cupertinoRestPrompt;
        const userWell = restPrompt?._userWell;
        const wellH = userWell ? (userWell.get_preferred_size()[3] || 0) : 0;
        const [, , promptW, promptH] = authPrompt.get_preferred_size();
        // the same place as on the lock screen
        const targetTopY = Math.max(50, Math.floor(h - AVATAR_TO_BOTTOM));
        const currentY = authPrompt.y || 0;
        authPrompt.translation_x = Math.floor(w / 2 - promptW / 2) - (authPrompt.x || 0);
        authPrompt.translation_y = targetTopY - currentY;

        const messageActor = this._getLockscreenMessageActor();
        if (!dialogBox && messageActor && messageActor.visible && !this._isNotListed && this._selectedPromptMode !== 'wack') {
            this._syncLockscreenMessageLayout();
            const msgW = this._messageManager.width;
            const msgH = this._messageManager.height;
            const msgX = alloc.x1 + Math.floor((w - msgW) / 2.0);
            const msgY = alloc.y1 + targetTopY - MESSAGE_PROMPT_GAP - msgH;
            messageActor.set_position(msgX, msgY);
        } else if (messageActor && (this._selectedPromptMode === 'wack' || this._isNotListed)) {
            _setActorVisible(messageActor, false, 0);
        }

        let yCenterFraction = null;
        let promptBounds = null;
        const entry = this._findPromptEntry(authPrompt) ?? restPrompt?._hintBox;
        if (entry) {
            const [xTrans, yTrans] = entry.get_transformed_position();
            const wTrans = entry.get_width() || 0;
            const hTrans = entry.get_height() || 0;
            const monitor = Main.layoutManager?.primaryMonitor;
            const monitorX = monitor ? monitor.x : 0;
            const monitorY = monitor ? monitor.y : 0;
            const monitorHeight = monitor ? monitor.height : 1080;
            const monitorWidth = monitor ? monitor.width : 1920;
            if (yTrans > 0 && monitorHeight > 0)
                yCenterFraction = (yTrans + hTrans / 2 - monitorY) / monitorHeight;
            if (wTrans > 0 && hTrans > 0 && monitorWidth > 0 && monitorHeight > 0 && xTrans >= monitorX && yTrans >= monitorY) {
                promptBounds = {
                    x1: Math.max(0, Math.min(1, (xTrans - monitorX) / monitorWidth)),
                    x2: Math.max(0, Math.min(1, (xTrans + wTrans - monitorX) / monitorWidth)),
                    y1: Math.max(0, Math.min(1, (yTrans - monitorY) / monitorHeight)),
                    y2: Math.max(0, Math.min(1, (yTrans + hTrans - monitorY) / monitorHeight)),
                };
            }
        }

        const wellChanged = wellH !== this._lastWellH;
        const yCenterChanged = yCenterFraction !== null &&
            (this._lastYCenterFraction === undefined || Math.abs(yCenterFraction - this._lastYCenterFraction) > 0.001);
        const boundsChanged = promptBounds && (!this._lastPromptBounds ||
            Math.abs(promptBounds.x1 - this._lastPromptBounds.x1) > 0.002 ||
            Math.abs(promptBounds.x2 - this._lastPromptBounds.x2) > 0.002 ||
            Math.abs(promptBounds.y1 - this._lastPromptBounds.y1) > 0.002);

        if (wellChanged || yCenterChanged || boundsChanged) {
            if (wellChanged) this._lastWellH = wellH;
            if (yCenterChanged) this._lastYCenterFraction = yCenterFraction;
            if (boundsChanged) this._lastPromptBounds = promptBounds;

            if (this._wallpaperManager?.themeStore) {
                const monitor = Main.layoutManager?.primaryMonitor;
                const monitorWidth = monitor ? monitor.width : 1920;
                const monitorHeight = monitor ? monitor.height : 1080;
                const layoutKey = `${monitorWidth}x${monitorHeight}@${wellH}:${yCenterFraction !== null ? yCenterFraction.toFixed(3) : '0'}`;

                const a11yButton = this._promptStyling._findA11yButton();
                const sessionButton = this._promptStyling._findSessionButton();
                const cancelButton = authPrompt.cancelButton ?? null;
                const avatarActor = authPrompt._userWell ?? null;
                const powerIcons = this._powerButtons?.getPowerIcons() ?? {};

                const getBounds = (actor) => {
                    if (!actor || !actor.get_transformed_position) return null;
                    const [ax, ay] = actor.get_transformed_position();
                    const aw = actor.get_width() || 0;
                    const ah = actor.get_height() || 0;
                    if (aw <= 0 || ah <= 0 || monitorWidth <= 0 || monitorHeight <= 0) return null;
                    const mx = monitor ? monitor.x : 0;
                    const my = monitor ? monitor.y : 0;
                    return {
                        x1: Math.max(0, Math.min(1, (ax - mx) / monitorWidth)),
                        x2: Math.max(0, Math.min(1, (ax + aw - mx) / monitorWidth)),
                        y1: Math.max(0, Math.min(1, (ay - my) / monitorHeight)),
                        y2: Math.max(0, Math.min(1, (ay + ah - my) / monitorHeight)),
                    };
                };

                this._wallpaperManager.themeStore.setLayout({
                    key: layoutKey,
                    wellH,
                    yCenterFraction,
                    bounds: {
                        prompt: promptBounds,
                        cancel: getBounds(cancelButton),
                        avatar: getBounds(avatarActor),
                        a11y: getBounds(a11yButton),
                        session: getBounds(sessionButton),
                        suspend: getBounds(powerIcons.suspend),
                        restart: getBounds(powerIcons.restart),
                        powerOff: getBounds(powerIcons.powerOff),
                    },
                });
            }
        }
    }


    _getLockscreenMessageActor() { return this._messageManager.getMessageActor(); }
    _syncLockscreenMessageLayout() { this._messageManager.syncLayout(); }
    _updateLockscreenMessage(metadata = null) { this._messageManager.update(metadata); }

    _setPromptBackgroundBlur(active, animate = true) { this._wallpaperManager.setPromptBackgroundBlur(active, animate); }
    _applyWallpaper(userName = null, animate = true, isExplicitSelection = false) { this._wallpaperManager.applyWallpaper(userName, animate, isExplicitSelection); }

    _positionClock(dialogBox = null) { this._clockManager.positionClock(dialogBox); }
    _positionUserList(dialogBox = null) { this._userListManager.positionUserList(dialogBox); }

    _startCursorBlink() { this._promptStyling.startCursorBlink(); }
    _stopCursorBlink() { this._promptStyling.stopCursorBlink(); }
    _findPromptEntry(actor) { return this._promptStyling.findPromptEntry(actor); }
    _clearCupertinoPromptBackground() { this._promptStyling.clearCupertinoPromptBackground(); }
    _clearBottomButtonsBackground() { this._promptStyling.clearBottomButtonsBackground(); }

    _setupGdmAvatarOverride() { this._avatarManager.setup(this._dialog); }
    _teardownGdmAvatarOverride() { this._avatarManager.teardown(); }

    _setLegacyPromptChrome(visible, animate = true) { this._animController.setLegacyPromptChrome(visible, animate); }
    _resetLegacyPromptTransform() { this._animController.resetLegacyPromptTransform(); }
    _animateSessionMenuButtonIn() { this._animController.animateSessionMenuButtonIn(); }
    _animateLegacyPromptOut(onComplete) { this._animController.animateLegacyPromptOut(onComplete); }
    _animateLegacyPromptSuccessFadeOut(onComplete) { this._animController.animateLegacyPromptSuccessFadeOut(onComplete); }
    _animateLegacyReturnToPicker() { this._animController.animateLegacyReturnToPicker(); }
    _animateCupertinoPromptOut(onComplete) { this._animController.animateCupertinoPromptOut(onComplete); }
    _animateCupertinoReturnToPicker() { this._animController.animateCupertinoReturnToPicker(); }
    _onUserSelected() { this._animController.onUserSelected(); }
    _onReset() { this._animController.onReset(); }

    _autoSelectSingleUser(dialog = null) {
        const targetDialog = dialog || this._dialog;
        if (!targetDialog || targetDialog._user || targetDialog._authPrompt?.visible || this._hasAutoSelectedUser)
            return;

        const checkAndActivate = () => {
            if (!targetDialog || targetDialog._user || targetDialog._authPrompt?.visible || this._hasAutoSelectedUser)
                return GLib.SOURCE_REMOVE;

            const userList = targetDialog._userList;
            if (!userList || !userList._items)
                return GLib.SOURCE_REMOVE;

            const items = Array.from(userList._items.values());
            if (items.length === 1) {
                const singleItem = items[0];
                if (singleItem) {
                    this._hasAutoSelectedUser = true;
                    if (targetDialog._userSelectionBox) {
                        targetDialog._userSelectionBox.opacity = 0;
                        targetDialog._userSelectionBox.visible = false;
                    }
                    _log('[WACK/GDM] Single user detected on boot, immediately activating password prompt');
                    if (typeof targetDialog._onUserListActivated === 'function') {
                        targetDialog._onUserListActivated(singleItem);
                    } else if (typeof singleItem.emit === 'function') {
                        singleItem.emit('activate');
                    }
                    if (!this._bootRevealed)
                        this._scheduleBootReveal(true);
                }
            } else if (items.length > 1) {
                if (targetDialog._userSelectionBox) {
                    this._positionUserList();
                    targetDialog._userSelectionBox.opacity = 255;
                    targetDialog._userSelectionBox.visible = true;
                }
                if (!this._bootRevealed)
                    this._scheduleBootReveal(true);
            } else if (targetDialog._userListLoaded && !this._bootRevealed) {
                this._scheduleBootReveal(true);
            }
            return GLib.SOURCE_REMOVE;
        };

        if (targetDialog._userListLoaded) {
            checkAndActivate();
        } else {
            GLib.idle_add(GLib.PRIORITY_DEFAULT, checkAndActivate);
        }
    }
}
