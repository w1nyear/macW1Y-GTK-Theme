import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { WackCupertinoRestPrompt } from '../main/cupertinoPrompt.js';
import { getPromptNoteText } from '../main/mainUtils.js';
import { dressPrompt } from '../main/promptLook.js';
import { _log, _setActorVisible, GDM_CROSSFADE_DURATION } from './gdmUtils.js';

export class GdmAnimationController {
    constructor(gdmManager) {
        this._gdm = gdmManager;
        this._legacySuccessFadeRunning = false;
    }

    setLegacyPromptChrome(visible, animate = true) {
        const clock = this._gdm._clockManager?.clockWrapper;
        const dateMenu = Main.panel?.statusArea?.dateMenu;
        this._gdm._legacyPromptChromeVisible = visible;

        if (clock) {
            clock.remove_all_transitions();
            clock.opacity = 255;
            clock.visible = true;
            clock.scale_x = 1.0;
            clock.scale_y = 1.0;
        }

        if (!dateMenu)
            return;

        if (visible) {
            if (dateMenu.menu?.isOpen)
                dateMenu.menu.close();
            if (dateMenu.menu) {
                dateMenu.menu.sourceActor = dateMenu;
                if (dateMenu.menu._boxPointer) {
                    dateMenu.menu._boxPointer.setSourceAlignment(0.5);
                    dateMenu.menu._boxPointer.setPosition(dateMenu, 0.5);
                }
            }
        }

        dateMenu.remove_all_transitions();
        if (!animate) {
            dateMenu.opacity = visible ? 255 : 0;
            if (visible)
                dateMenu.show();
            else
                dateMenu.hide();
            return;
        }

        if (visible) {
            dateMenu.opacity = 0;
            dateMenu.show();
            dateMenu.ease({
                opacity: 255,
                duration: GDM_CROSSFADE_DURATION,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        } else {
            dateMenu.ease({
                opacity: 0,
                duration: GDM_CROSSFADE_DURATION,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => dateMenu.hide(),
            });
        }
    }

    resetLegacyPromptTransform() {
        const authPrompt = this._gdm._dialog?._authPrompt;
        if (!authPrompt)
            return;

        if (!this._legacySuccessFadeRunning)
            authPrompt.remove_all_transitions();
        authPrompt.set_pivot_point(0.5, 0.5);
        authPrompt.scale_x = 1;
        authPrompt.scale_y = 1;
        authPrompt.translation_x = 0;
        authPrompt.translation_y = 0;
    }

    animateLegacyPromptSuccessFadeOut(onComplete) {
        const authPrompt = this._gdm._dialog?._authPrompt;
        if (!authPrompt) {
            if (onComplete) onComplete();
            return;
        }

        if (this._legacySuccessFadeRunning) {
            if (onComplete) onComplete();
            return;
        }

        this.resetLegacyPromptTransform();
        authPrompt.visible = true;
        this._legacySuccessFadeRunning = true;
        authPrompt.remove_all_transitions();
        authPrompt.ease({
            opacity: 0,
            duration: GDM_CROSSFADE_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                this._legacySuccessFadeRunning = false;
                authPrompt.visible = false;
                if (onComplete) onComplete();
            },
        });
    }

    animateLegacyPromptIn() {
        const authPrompt = this._gdm._dialog?._authPrompt;
        if (!authPrompt)
            return;

        if (this._gdm._legacyPromptAnimationState !== 'selection') {
            this.resetLegacyPromptTransform();
            authPrompt.opacity = 255;
            authPrompt.visible = true;
            return;
        }

        authPrompt.remove_all_transitions();
        authPrompt.visible = true;
        authPrompt.set_pivot_point(0.5, 0.5);

        authPrompt.opacity = 0;
        authPrompt.scale_x = 0.5;
        authPrompt.scale_y = 0.5;
        authPrompt.translation_x = 0;
        authPrompt.translation_y = 200;
        authPrompt.ease({
            opacity: 255,
            scale_x: 1,
            scale_y: 1,
            translation_y: 0,
            duration: GDM_CROSSFADE_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    animateSessionMenuButtonIn() {
        const btn = this._gdm._dialog?._sessionMenuButton;
        if (!btn) return;

        if (!btn.visible && this._gdm._dialog?._shouldShowSessionMenuButton && this._gdm._dialog._shouldShowSessionMenuButton())
            btn.visible = true;
        if (!btn.visible) return;

        btn.remove_all_transitions();
        btn.opacity = 0;
        btn.ease({
            opacity: 255,
            duration: GDM_CROSSFADE_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    animateSessionMenuButtonOut() {
        const btn = this._gdm._dialog?._sessionMenuButton;
        if (!btn || !btn.visible) return;

        if (btn.close) btn.close();
        btn.remove_all_transitions();
        btn.ease({
            opacity: 0,
            duration: GDM_CROSSFADE_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                _setActorVisible(btn, false, 0);
            },
        });
    }

    animateLegacyPromptOut(onComplete) {
        _log('[WACK/GdmManager] _animateLegacyPromptOut called');
        _setActorVisible(this._gdm._getLockscreenMessageActor(), false, 0);
        this.animateSessionMenuButtonOut();
        if (this._gdm._verificationSucceeded || this._gdm._legacyPromptAnimationState === 'success') {
            this.animateLegacyPromptSuccessFadeOut(onComplete);
            return;
        }

        const authPrompt = this._gdm._dialog?._authPrompt;
        if (!authPrompt) {
            _log('[WACK/GdmManager] _animateLegacyPromptOut: no authPrompt, bailing');
            if (onComplete) onComplete();
            return;
        }

        authPrompt.remove_all_transitions();
        authPrompt.visible = true;
        authPrompt.set_pivot_point(0.5, 0.5);

        authPrompt.ease({
            opacity: 0,
            scale_x: 0.5,
            scale_y: 0.5,
            translation_y: 200,
            duration: GDM_CROSSFADE_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                _log('[WACK/GdmManager] _animateLegacyPromptOut: animation complete');
                this.resetLegacyPromptTransform();
                authPrompt.visible = false;
                authPrompt.opacity = 255;
                if (onComplete) onComplete();
            },
        });
    }

    animateLegacyReturnToPicker() {
        this.animateSessionMenuButtonOut();
        _setActorVisible(this._gdm._getLockscreenMessageActor(), false, 0);
        this.setLegacyPromptChrome(false, true);
        this._gdm._setPromptBackgroundBlur(false, true);
        this._gdm._applyWallpaper(null, true, true);

        const userSelection = this._gdm._dialog?._userSelectionBox;
        if (!userSelection)
            return;

        userSelection.remove_all_transitions();
        userSelection.opacity = 0;
        userSelection.show();
        this._gdm._positionUserList();
        this._gdm._powerButtons?.syncQuickSettingsVisibility();
        userSelection.ease({
            opacity: 255,
            duration: GDM_CROSSFADE_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    animateCupertinoPromptOut(onComplete) {
        _log('[WACK/GdmManager] _animateCupertinoPromptOut called');
        this.animateSessionMenuButtonOut();
        if (this._gdm._verificationSucceeded || this._gdm._legacyPromptAnimationState === 'success') {
            if (onComplete) onComplete();
            return;
        }

        const authPrompt = this._gdm._dialog?._authPrompt;
        const messageActor = this._gdm._getLockscreenMessageActor();

        if (messageActor && messageActor.visible) {
            messageActor.remove_all_transitions();
            messageActor.ease({
                opacity: 0,
                duration: GDM_CROSSFADE_DURATION,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    _setActorVisible(messageActor, false, 0);
                },
            });
        }

        if (!authPrompt) {
            if (onComplete) onComplete();
            return;
        }

        authPrompt.remove_all_transitions();
        authPrompt.visible = true;
        authPrompt.ease({
            opacity: 0,
            duration: GDM_CROSSFADE_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                _log('[WACK/GdmManager] _animateCupertinoPromptOut: animation complete');
                authPrompt.visible = false;
                authPrompt.opacity = 255;
                if (onComplete) onComplete();
            },
        });
    }

    animateCupertinoPromptIn() {
        const authPrompt = this._gdm._dialog?._authPrompt;
        if (!authPrompt)
            return;

        if (this._gdm._legacyPromptAnimationState !== 'selection') {
            authPrompt.opacity = 255;
            authPrompt.visible = true;
            return;
        }

        authPrompt.remove_all_transitions();
        authPrompt.visible = true;
        authPrompt.opacity = 0;
        authPrompt.ease({
            opacity: 255,
            duration: GDM_CROSSFADE_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    animateCupertinoReturnToPicker() {
        this._gdm._applyWallpaper(null, true, true);

        const userSelection = this._gdm._dialog?._userSelectionBox;
        if (!userSelection)
            return;

        userSelection.remove_all_transitions();
        userSelection.opacity = 0;
        userSelection.show();
        this._gdm._positionUserList();
        this._gdm._powerButtons?.syncQuickSettingsVisibility();
        userSelection.ease({
            opacity: 255,
            duration: GDM_CROSSFADE_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    onUserSelected() {
        _log('[WACK/GdmManager] _onUserSelected called');
        const authPrompt = this._gdm._dialog?._authPrompt;
        if (!authPrompt) return;
        this._gdm._verificationSucceeded = false;
        this._gdm._promptResetAnimating = false;
        this._gdm._skipLegacyPromptEntryAnimation = false;
        this._gdm._legacyPromptAnimationState = 'selection';
        this.animateSessionMenuButtonIn();
        this._gdm._powerButtons?.syncQuickSettingsVisibility();

        const selectedUser = this._gdm._dialog._user ? this._gdm._dialog._user.get_user_name() : null;
        this._gdm._applyWallpaper(selectedUser, true, true);

        this._gdm._selectedPromptMode = 'cupertino';
        this._gdm._setPromptBackgroundBlur(false);

        if (this._gdm._selectedPromptMode === 'wack') {
            this._gdm._teardownGdmAvatarOverride();
            authPrompt.translation_x = 0;
            authPrompt.translation_y = 0;
            authPrompt.add_style_class_name('wack-gdm-legacy-prompt');
            authPrompt.remove_style_class_name('wack-cupertino-prompt');
            if (authPrompt._message)
                authPrompt._message.remove_style_class_name('wack-cupertino-message');
            if (authPrompt._capsLockWarningLabel)
                authPrompt._capsLockWarningLabel.remove_style_class_name('wack-cupertino-caps-lock-warning');
            this._gdm._clearCupertinoPromptBackground();
            _setActorVisible(this._gdm._getLockscreenMessageActor(), false, 0);
            this.setLegacyPromptChrome(true);
            this.animateLegacyPromptIn();
            this._gdm._startCursorBlink();
            return;
        }

        this.setLegacyPromptChrome(false);
        if (this._gdm._clockManager?.clockWrapper) {
            this._gdm._clockManager.clockWrapper.remove_all_transitions();
            this._gdm._clockManager.clockWrapper.opacity = 255;
            this._gdm._clockManager.clockWrapper.visible = true;
            this._gdm._clockManager.positionClock();
        }
        this._gdm._setupGdmAvatarOverride();
        if (this._gdm._avatarManager)
            this._gdm._avatarManager.wrapGdmAvatar();
        authPrompt.remove_style_class_name('wack-gdm-legacy-prompt');

        if (this._gdm._cupertinoRestPromptContainer) {
            this._gdm._cupertinoRestPromptContainer.destroy();
        }

        this._gdm._cupertinoRestPromptContainer = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'wack-cupertino-rest',
            opacity: 0,
            visible: true,
        });
        this._gdm._cupertinoRestPromptContainer.set_position(-1000, -1000);
        this._gdm._cupertinoRestPrompt = new WackCupertinoRestPrompt(this._gdm._dialog._user, this._gdm._extension);
        if (this._gdm._avatarManager && this._gdm._avatarManager._lastAvatarColor) {
            this._gdm._cupertinoRestPrompt.updateVisuals(this._gdm._avatarManager._lastAvatarColor);
        }
        this._gdm._cupertinoRestPromptContainer.add_child(this._gdm._cupertinoRestPrompt);
        this._gdm._dialog.add_child(this._gdm._cupertinoRestPromptContainer);

        authPrompt.scale_x = 1;
        authPrompt.scale_y = 1;
        authPrompt.set_pivot_point(0, 0);
        authPrompt.add_style_class_name('wack-cupertino-prompt');

        const wallpaper = this._gdm._wallpaperManager?.view?._group;
        if (wallpaper) {
            dressPrompt(authPrompt, {
                holder: wallpaper.get_parent(),
                above: wallpaper,
                getWallpaper: () => this._gdm._wallpaperManager?.view?._group,
                getUser: () => this._gdm._dialog?._user,
                getHints: () => this._gdm._currentWallpaperMetadata?.passwordHints ?? true,
            });
        }

        if (authPrompt._message) {
            authPrompt._message.add_style_class_name('wack-cupertino-message');
            authPrompt._message.y_expand = false;
            authPrompt._message.opacity = 0;
            authPrompt._message.visible = false;
        }
        if (authPrompt._capsLockWarningLabel) {
            authPrompt._capsLockWarningLabel.add_style_class_name('wack-cupertino-caps-lock-warning');
            authPrompt._capsLockWarningLabel.y_expand = false;
        }

        const uw = authPrompt._userWell?.get_child();
        if (uw) {
            if (uw._avatar) {
                uw._avatar.opacity = 255;
                uw._avatar.visible = true;
            }
            if (uw._avatarButton) {
                uw._avatarButton.opacity = 255;
                uw._avatarButton.visible = true;
            }
        }


        const theme = this._gdm._wallpaperManager?.themeStore?.peek(selectedUser) ?? null;
        if (theme && this._gdm._promptStyling) {
            this._gdm._promptStyling.applyTheme(theme);
        }

        if (authPrompt._inputWell) {
            if (!authPrompt._wackHintLabel) {
                authPrompt._wackHintLabel = new St.Label({
                    style_class: 'wack-gdm-auth-subtitle',
                    text: getPromptNoteText(selectedUser),
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                authPrompt._inputWell.add_child(authPrompt._wackHintLabel);
            } else {
                authPrompt._wackHintLabel.text = getPromptNoteText(selectedUser);
                authPrompt._wackHintLabel.remove_style_class_name('wack-gdm-auth-subtitle-warning');
                authPrompt._wackHintLabel.visible = true;
                authPrompt._wackHintLabel.opacity = 255;
            }
        }


        if (!authPrompt._wackSetMessageWrapped) {
            authPrompt._wackSetMessageWrapped = true;
            const origSetMessage = (authPrompt.constructor?.prototype?.setMessage || authPrompt.setMessage).bind(authPrompt);
            authPrompt._wackOrigSetMessage = origSetMessage;
            authPrompt.setMessage = (message, type, wiggleParameters) => {
                origSetMessage(message, type, wiggleParameters);
                if (authPrompt._message) {
                    authPrompt._message.opacity = 0;
                    authPrompt._message.visible = false;
                    authPrompt._message.y_expand = false;
                }
                if (authPrompt._wackHintLabel) {
                    if (message && message.trim().length > 0) {
                        authPrompt._wackHintLabel.text = message;
                        // 3 is an error; a password hint is no reason for red
                        if (type === 3)
                            authPrompt._wackHintLabel.add_style_class_name('wack-gdm-auth-subtitle-warning');
                        else
                            authPrompt._wackHintLabel.remove_style_class_name('wack-gdm-auth-subtitle-warning');
                        authPrompt._wackHintLabel.visible = true;
                        authPrompt._wackHintLabel.opacity = 255;
                    } else {
                        authPrompt._wackHintLabel.text = getPromptNoteText(selectedUser);
                        authPrompt._wackHintLabel.remove_style_class_name('wack-gdm-auth-subtitle-warning');
                    }
                }
            };
        }

        const promptEntry = this._gdm._findPromptEntry(authPrompt);
        if (promptEntry?.clutter_text && !promptEntry._wackTextChangeId) {
            promptEntry._wackTextChangeId = promptEntry.clutter_text.connect('text-changed', () => {
                if (authPrompt._wackHintLabel &&
                    authPrompt._wackHintLabel.has_style_class_name('wack-gdm-auth-subtitle-warning')) {
                    authPrompt._wackHintLabel.text = getPromptNoteText(selectedUser);
                    authPrompt._wackHintLabel.remove_style_class_name('wack-gdm-auth-subtitle-warning');
                }
            });
        }

        this._gdm._updateLockscreenMessage();
        this._gdm._positionAuthPrompt();
        this._gdm._startCursorBlink();

        if (!this._gdm._bootRevealed) {
            if (authPrompt) {
                authPrompt.remove_all_transitions();
                authPrompt.visible = true;
                authPrompt.opacity = 255;
            }
            this._gdm._scheduleBootReveal(true);
            return;
        }

        this.animateCupertinoPromptIn();
    }

    onReset() {
        this._legacySuccessFadeRunning = false;
        this._gdm._stopCursorBlink();
        _log('[WACK/GdmManager] _onReset called');
        this._gdm._isNotListed = false;

        const authPrompt = this._gdm._dialog?._authPrompt;
        if (!authPrompt) return;

        if (authPrompt._wackHintLabel) {
            authPrompt._wackHintLabel.destroy();
            delete authPrompt._wackHintLabel;
        }

        if (authPrompt._wackOrigSetMessage) {
            authPrompt.setMessage = authPrompt._wackOrigSetMessage;
            delete authPrompt._wackOrigSetMessage;
        }
        const promptEntry = this._gdm._findPromptEntry(authPrompt);
        if (promptEntry?.clutter_text && promptEntry._wackTextChangeId) {
            promptEntry.clutter_text.disconnect(promptEntry._wackTextChangeId);
            delete promptEntry._wackTextChangeId;
        }

        this._gdm._setPromptBackgroundBlur(false, false);
        if (this._gdm._selectedPromptMode === 'wack') {
            this.setLegacyPromptChrome(false, false);
            this._gdm._teardownGdmAvatarOverride();
        }
        this._gdm._selectedPromptMode = 'cupertino';

        if (this._gdm._cupertinoRestPromptContainer) {
            this._gdm._cupertinoRestPromptContainer.destroy();
            this._gdm._cupertinoRestPromptContainer = null;
            this._gdm._cupertinoRestPrompt = null;
        }
        this._gdm._lastWellH = undefined;
        this._gdm._lastYCenterFraction = undefined;

        authPrompt.translation_x = 0;
        authPrompt.translation_y = 0;
        authPrompt.scale_x = 1;
        authPrompt.scale_y = 1;
        authPrompt.set_pivot_point(0, 0);
        authPrompt.opacity = 0;

        _setActorVisible(this._gdm._getLockscreenMessageActor(), false, 0);
        if (this._gdm._dialog?._sessionMenuButton)
            _setActorVisible(this._gdm._dialog._sessionMenuButton, false, 0);

        authPrompt.remove_style_class_name('wack-cupertino-prompt');
        authPrompt.remove_style_class_name('wack-gdm-legacy-prompt');
        this._gdm._clearCupertinoPromptBackground();

        if (authPrompt._message) {
            authPrompt._message.remove_style_class_name('wack-cupertino-message');
        }
        if (authPrompt._capsLockWarningLabel) {
            authPrompt._capsLockWarningLabel.remove_style_class_name('wack-cupertino-caps-lock-warning');
        }

        this._gdm._applyWallpaper(null, true, true);

        this._gdm._legacyPromptAnimationState = 'idle';
        this._gdm._skipLegacyPromptEntryAnimation = false;
        this._gdm._verificationSucceeded = false;

        if (this._gdm._clockManager?.clockWrapper) {
            this._gdm._clockManager.clockWrapper.remove_all_transitions();
            this._gdm._clockManager.clockWrapper.opacity = 255;
            this._gdm._clockManager.clockWrapper.visible = true;
            this._gdm._clockManager.positionClock();
        }
    }
}
