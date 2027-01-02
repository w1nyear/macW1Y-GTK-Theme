import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { BadgeManager } from './badge.js';
import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import St from 'gi://St';
import Graphene from 'gi://Graphene';
import Shell from 'gi://Shell';
import Clutter from 'gi://Clutter';

const Point = Graphene.Point;

const ANIM_ICON_QUALITY = 2.0;
const ANIM_REENABLE_DELAY = 300;
// A hop on a recording of macOS: thrown up and falling back, one parabola of
// 720 ms, 0.38 of the icon high
const HOP_MS = 720;
const HOP_HEIGHT = 0.38;
const ATTENTION_PAUSE_MS = 1000;
const INTRO_MS = 714;
const ANIM_INTRO_HEIGHT = 0.4;
const ANIM_INTRO_SCALE_DURATION = 0.525;
const ANIM_INTRO_FADE_DURATION = 0.725;

export class Animator {
  constructor() {
    this._iconsContainer = null;
    this._timeline = null;
    this._separator = null;
    this._draggableHooks = [];
  }

  enable() {
    if (this._iconsContainer) return;
    this._initialized = false;
    this._iconsContainer = new St.Widget({
      name: 'iconsContainer',
      reactive: false,
      can_focus: false
    });

    Main.uiGroup.add_child(this._iconsContainer);

    this._dragging = false;
    this._oneShotId = null;
    this._relayout = 8;
    this._pivot = new Point();

    this._badgeManager = new BadgeManager();
    this._badgeManager.onRebuild = () => {

      this._startAnimation();
    };

    this._appSystemId = Shell.AppSystem.get_default().connectObject('app-state-changed', (sys, app) => {
      const appId = app?.get_id?.();
      if (appId === 'launchpad.desktop') {
        return;
      }
      if (app.get_state() === Shell.AppState.STARTING && this._launchAnimated()) {
        if (!this._launchingApps) this._launchingApps = new Set();
        this._launchingApps.add(app);
        const icon = this._findCloneForApp(app);
        if (icon) {
          icon._clickJump = 1.0;
          icon._launchBounceCount = 0;
        }
        this._startAnimation();
        this._ensureDockVisible();
      } else {
        if (this._launchingApps) {
          this._launchingApps.delete(app);
        }
      }
    }, this);
  }

  disable() {
    this._endAnimation();
    if (this._oneShotId) { clearTimeout(this._oneShotId); this._oneShotId = null; }
    this._resetAppwellHooks();
    this._disconnectDraggableHooks();
    if (this._appSystemId) {
      Shell.AppSystem.get_default().disconnectObject(this);
      this._appSystemId = null;
    }
    this._launchingApps = null;
    if (this._iconsContainer) {
      Main.uiGroup.remove_child(this._iconsContainer);
      this._iconsContainer.destroy();
      this._iconsContainer = null;
    }
    if (this._badgeManager) { this._badgeManager.destroy(); this._badgeManager = null; }
    if (this._separator) { this._separator.destroy(); this._separator = null; }
    if (this.dashContainer) this._restoreIcons();
  }

  _pauseForDrag() {
    if (!this._iconsContainer) {
      if (this._oneShotId) { clearTimeout(this._oneShotId); this._oneShotId = null; }
      return;
    }
    this._endAnimation();
    if (this._oneShotId) { clearTimeout(this._oneShotId); this._oneShotId = null; }
    this._resetAppwellHooks();
    if (this._iconsContainer) {
      Main.uiGroup.remove_child(this._iconsContainer);
      this._iconsContainer.destroy();
      this._iconsContainer = null;
    }
    if (this._badgeManager) { this._badgeManager.destroy(); this._badgeManager = null; }
    if (this._separator) { this._separator.destroy(); this._separator = null; }
    if (this.dashContainer) this._restoreIcons();
  }

  reloadIcons() {
    if (!this._iconsContainer) return;
    this._iconsContainer.get_children().forEach(c => {
      const realIcon = c._bin?.first_child ?? c._icon;
      if (realIcon) {
        realIcon.translation_x = 0;
        realIcon.translation_y = 0;
        realIcon.opacity = 255;
        realIcon.set_scale(1.0, 1.0);
      }
      const indBadge = c._appwell?._indicator?._notificationBadgeBin;
      if (this._isActorValid(indBadge)) {
        indBadge.translation_x = 0;
        indBadge.translation_y = 0;
      } else if (c._appwell?._indicator) {
        c._appwell._indicator._notificationBadgeBin = null;
      }
      this._setD2dBadgeOpacity(c._appwell, 255);
      this._syncLabelTranslation(c, realIcon, 0, 0);
      this._disconnectAppwellHooks(c._appwell);
      c.destroy();
    });
    this._iconsCount = 0;


    this._suppressIntro = true;
    this._startAnimation();
  }

  showAll() {
    if (this._iconsContainer) this._iconsContainer.visible = true;
  }

  hideAll() {
    if (this._iconsContainer) this._iconsContainer.visible = false;
  }

  // "Animate opening applications" of the Dock settings page.
  _launchAnimated() {
    try {
      this._dockSettings ??= Main.extensionManager.lookup('dash2dock-motion@unmade.space')?.stateObj?.getSettings?.() ?? null;
      return this._dockSettings?.get_boolean('animate-launch') ?? true;
    } catch (_) {
      return true;
    }
  }

  isJumping() {
    if (!this._iconsContainer) return false;
    const icons = this._iconsContainer.get_children().filter(c => c.name !== 'cupertinisator-badge');


    return icons.some(i => (i._clickJump > 0) || (i._attentionJump > 0));
  }


  resumeUrgentBounce() {
    if (!this._iconsContainer || this.extension?.urgent_bounce === false) return;
    let resumed = false;
    this._iconsContainer.get_children().forEach(icon => {
      if (!icon._appwell?.urgent || icon._appwell._dashAnimatorUrgentBounceActive === false) return;
      icon._attentionCooldown = 0;
      if (!(icon._attentionJump > 0)) icon._attentionJump = 1.0;
      resumed = true;
    });
    if (resumed) this._startAnimation();
  }

  requestUrgentBounce(appwell, forceFirstRun = false) {
    if (this.extension?.urgent_bounce === false) return;
    if (!appwell) return;
    appwell._dashAnimatorUrgentBounceActive = true;


    if (forceFirstRun || !(appwell._dashAnimatorUrgentFirstRunRemaining > 0)) {
      appwell._dashAnimatorUrgentFirstRunRemaining = 3;
    }

    const icon = this._findCloneForAppwell(appwell);
    if (!icon) return;

    icon._attentionCooldown = 0;
    if (!(icon._attentionJump > 0)) icon._attentionJump = 1.0;
    this._startAnimation();
  }

  clearUrgentBounce(appwell) {
    if (!appwell) return;
    appwell._dashAnimatorUrgentBounceActive = false;
    appwell._dashAnimatorUrgentFirstRunRemaining = 0;

    const icon = this._findCloneForAppwell(appwell);
    if (!icon) return;

    icon._attentionJump = 0;
    icon._attentionCooldown = 0;
  }

  _findCloneForAppwell(appwell) {
    if (!this._iconsContainer) return null;
    return this._iconsContainer.get_children().find(icon => icon._appwell === appwell) ?? null;
  }

  _findCloneForApp(app) {
    if (!this._iconsContainer || !app) return null;
    return this._iconsContainer.get_children().find(icon => icon._appwell?.app === app) ?? null;
  }

  /** @param {number} ms time since the previous frame */
  _animate(ms = 0) {
    if (!this._iconsContainer || !this.dashContainer) {
      this._endAnimation();
      return;
    }
    this.dash = this.dashContainer.dash;
    this._iconsContainer.width = 1; this._iconsContainer.height = 1;

    let animateIcons = this._iconsContainer.get_children().filter(c => c.name !== 'cupertinisator-badge');
    if (this._iconsCount !== animateIcons.length) {
      this._relayout = 8;
      this._iconsCount = animateIcons.length;
    }

    let dock_position = 'bottom';
    let scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const pivot = this._pivot; pivot.x = 0.5; pivot.y = 1.0;
    let iconSize = (this.dash && this.dash.iconSize) ? this.dash.iconSize * (this.dash._dockScale || 1.0) * (this.extension.scale || 1.0) : 48;

    switch (this.dashContainer._position) {
      case 0: dock_position = 'top'; pivot.x = 0.5; pivot.y = 0.0; break;
      case 1: dock_position = 'right'; pivot.x = 1.0; pivot.y = 0.5; break;
      case 2: dock_position = 'bottom'; break;
      case 3: dock_position = 'left'; pivot.x = 0.0; pivot.y = 0.5; break;
    }

    let icons = this._findIcons();

    icons.forEach((c) => {
      let bin = c._bin;
      if (!bin) return;
      let found = false;
      for (let i = 0; i < animateIcons.length; i++) {
        if (animateIcons[i]._bin === bin) { found = true; break; }
      }
      if (!found) {
        let uiIcon = new St.Widget({ name: 'icon', width: iconSize, height: iconSize, visible: true, opacity: 0 });
        uiIcon.pivot_point = pivot; uiIcon._bin = bin; uiIcon._appwell = c._appwell;
        uiIcon._label = c._label ?? c.label ?? c._delegate?.label ?? c._appwell?.get_parent?.()?.label ?? c._appwell?.label;
        uiIcon._wasActive = false;
        uiIcon._introJump = 0;
        const cAppId = c._appwell?.app?.get_id?.();
        if (cAppId !== 'launchpad.desktop' && c._appwell?.app && (c._appwell.app.get_state() === Shell.AppState.STARTING || this._launchingApps?.has(c._appwell.app))) {
          uiIcon._clickJump = 1.0;
          uiIcon._launchBounceCount = 0;
        }

        if (bin.first_child) {
          let img = new St.Icon({ name: 'icon', icon_name: bin.first_child.icon_name || null, gicon: bin.first_child.gicon || null });
          img._source = bin; img.set_icon_size(iconSize * ANIM_ICON_QUALITY); img.set_scale(1 / ANIM_ICON_QUALITY, 1 / ANIM_ICON_QUALITY);
          try {
            img.set_content_scaling_filters(Clutter.ScalingFilter.TRILINEAR, Clutter.ScalingFilter.LINEAR);
            img.connect('notify::content', () => {
              try { img.set_content_scaling_filters(Clutter.ScalingFilter.TRILINEAR, Clutter.ScalingFilter.LINEAR); } catch (_) {}
            });
            img.connect('child-added', (_, child) => {
              try { child.set_content_scaling_filters(Clutter.ScalingFilter.TRILINEAR, Clutter.ScalingFilter.LINEAR); } catch (_) {}
            });
            img.get_children().forEach(child => {
              try { child.set_content_scaling_filters(Clutter.ScalingFilter.TRILINEAR, Clutter.ScalingFilter.LINEAR); } catch (_) {}
            });
          } catch (_) {}
          uiIcon.add_child(img);
          if (this._badgeManager) this._badgeManager.attachToIcon(uiIcon);
        }

        if (uiIcon._appwell && !uiIcon._appwell._dashAnimatorHooked) {
          uiIcon._appwell._dashAnimatorHooked = true;
          uiIcon._appwell.connectObject(
            'clicked',
            () => {
              if (!this._launchAnimated()) return;
              const clickedAppId = uiIcon._appwell.app?.get_id?.() || '';
              const isSingleBounceApp = (
                clickedAppId === 'launchpad.desktop' ||
                clickedAppId.includes('snap-store') ||
                clickedAppId.includes('software') ||
                clickedAppId.includes('store') ||
                clickedAppId.includes('app-center')
              );
              if (isSingleBounceApp) {
                uiIcon._clickJump = 1.0;
                uiIcon._launchBounceCount = 0;
                this._startAnimation();
                this._ensureDockVisible();
                return;
              }
              if (uiIcon._appwell.app && uiIcon._appwell.app.get_n_windows() === 0) {
                if (!this._launchingApps) this._launchingApps = new Set();
                this._launchingApps.add(uiIcon._appwell.app);
                uiIcon._clickJump = 1.0;
                uiIcon._launchBounceCount = 0;
                this._startAnimation();
                this._ensureDockVisible();
              }
            },
            this._iconsContainer
          );
          uiIcon._appwell.connectObject(
            'notify::urgent',
            () => {
              if (uiIcon._appwell.urgent) {
                this.requestUrgentBounce(uiIcon._appwell, true);
                if (this.extension?.urgent_bounce) this._ensureDockVisible();
              } else {
                this.clearUrgentBounce(uiIcon._appwell);
              }
            },
            this._iconsContainer
          );
        }

        if (this._initialized && !this._suppressIntro && c._appwell?.app && !(this.extension?._isHidden)) {
          let appId = c._appwell.app.get_id() ?? '';
          let isFavorite = AppFavorites.getAppFavorites().isFavorite(appId);
          let isLocationApp = !!c._appwell.app.location;
          if (!isFavorite && !isLocationApp) {
            uiIcon._introJump = 1.0;
          }
        }

        this._iconsContainer.add_child(uiIcon);
        this._connectDraggableHooks(c._draggable);
      }
    });


    this._suppressIntro = false;

    animateIcons.forEach((c) => {
      let orphan = true;
      for (let i = 0; i < icons.length; i++) { if (icons[i]._bin === c._bin) { orphan = false; break; } }
      if (orphan) {
        this._iconsContainer.remove_child(c);
      }
    });

    animateIcons = this._iconsContainer.get_children().filter(c => c.name !== 'cupertinisator-badge');


    animateIcons.forEach((icon) => {
      let bin = icon._bin;
      if (icon.width !== iconSize || icon.height !== iconSize) {
        icon.set_size(iconSize, iconSize);
      }


      if (!icon.first_child && bin.first_child) {
        let img = new St.Icon({ name: 'icon', icon_name: bin.first_child.icon_name || null, gicon: bin.first_child.gicon || null });
        img._source = bin; img.set_icon_size(iconSize * ANIM_ICON_QUALITY); img.set_scale(1 / ANIM_ICON_QUALITY, 1 / ANIM_ICON_QUALITY);
        icon.add_child(img);
        if (this._badgeManager) this._badgeManager.attachToIcon(icon);
      }

      if (icon.first_child) {
        const targetIconSize = iconSize * ANIM_ICON_QUALITY;
        if (icon.first_child.icon_size !== targetIconSize) {
          icon.first_child.set_icon_size(targetIconSize);
        }
        const src = icon._bin?.first_child;
        if (src) {
          if (src.gicon && icon.first_child.gicon !== src.gicon)
            icon.first_child.gicon = src.gicon;
          else if (src.icon_name && icon.first_child.icon_name !== src.icon_name)
            icon.first_child.icon_name = src.icon_name;
        }
      }
    });

    const isHidden = this.extension?._isHidden === true;

    let didAnimate = false;
    let anyLensMoved = false;
    animateIcons.forEach((icon) => {

      if (isHidden) {
        icon._introJump = 0;
      }

      if (!icon._bin.width || !icon._bin.height) {
        if (icon._introJump > 0) {
          didAnimate = true;
        }
        return;
      }

      if (icon._clickJump > 0) {
        icon._clickJump -= ms / HOP_MS;
        if (icon._clickJump <= 0) {
          const pendingHide = !!this.extension?._pendingHide;
          const jumpAppId = icon._appwell?.app?.get_id?.() || '';
          icon._launchBounceCount = (icon._launchBounceCount || 0) + 1;
          const isSingleBounceApp = (
            jumpAppId === 'launchpad.desktop' ||
            jumpAppId.includes('snap-store') ||
            jumpAppId.includes('software') ||
            jumpAppId.includes('store') ||
            jumpAppId.includes('app-center')
          );
          const isStillStarting = !isSingleBounceApp &&
            (icon._launchBounceCount < 8) &&
            icon._appwell?.app && (
              icon._appwell.app.get_state() === Shell.AppState.STARTING ||
              (this._launchingApps?.has(icon._appwell.app) && icon._appwell.app.get_n_windows() === 0)
            );
          if (!isHidden && !pendingHide && isStillStarting) {
            icon._clickJump = 1.0;
          } else {
            icon._clickJump = 0;
            icon._launchBounceCount = 0;
            if (this._launchingApps && icon._appwell?.app) {
              this._launchingApps.delete(icon._appwell.app);
            }
          }
        }
        didAnimate = true;
      }

      if (icon._introJump > 0) {
        icon._introJump -= ms / INTRO_MS;
        if (icon._introJump <= 0) {
          icon._introJump = 0;
        }
        didAnimate = true;
      }

      const urgentBounceEnabled = this.extension?.urgent_bounce !== false;
      if (!urgentBounceEnabled) {
        if (icon._appwell) icon._appwell._dashAnimatorUrgentBounceActive = false;
        icon._attentionJump = 0;
        icon._attentionCooldown = 0;
      }

      if (urgentBounceEnabled && icon._attentionJump > 0) {
        icon._attentionJump -= ms / HOP_MS;
        if (icon._attentionJump <= 0) {
          icon._attentionJump = 0;
          if (!isHidden) {

            if (icon._appwell?._dashAnimatorUrgentFirstRunRemaining > 0) {
              icon._appwell._dashAnimatorUrgentFirstRunRemaining--;
            }
            if (icon._appwell?.urgent && icon._appwell._dashAnimatorUrgentBounceActive !== false) {
              icon._attentionCooldown = ATTENTION_PAUSE_MS;
            }
          }


          if (this.extension?._pendingHide) {
            const anyFirstRunPending = this._iconsContainer?.get_children()
              .filter(c => c.name !== 'cupertinisator-badge')
              .some(c => (c._appwell?._dashAnimatorUrgentFirstRunRemaining ?? 0) > 0);
            if (!anyFirstRunPending) {
              this.extension._firePendingHide();
            }
          }
        }
        didAnimate = true;
      } else if (urgentBounceEnabled && !isHidden && !this.extension?._pendingHide && icon._appwell?.urgent && icon._appwell._dashAnimatorUrgentBounceActive !== false) {



        if (icon._attentionCooldown > 0) {
          icon._attentionCooldown -= ms;
          didAnimate = true;
        } else {
          icon._attentionJump = 1.0;
          didAnimate = true;
        }
      }

      const isJumping = (icon._clickJump > 0 || icon._introJump > 0 || icon._attentionJump > 0);
      const forceClone = icon._forceClone === true;
      const cloneActive = isJumping || forceClone;
      const realIcon = icon._bin?.first_child ?? icon._icon;

      if (!cloneActive) {
        if (icon._wasActive) {
          if (realIcon) {
            if (realIcon.translation_x !== 0 || realIcon.translation_y !== 0)
              anyLensMoved = true;
            realIcon.translation_x = 0;
            realIcon.translation_y = 0;
            realIcon.opacity = 255;
            realIcon.set_scale(1.0, 1.0);
          }
          if (icon._appwell?._indicator?._notificationBadgeBin) {
            icon._appwell._indicator._notificationBadgeBin.translation_x = 0;
            icon._appwell._indicator._notificationBadgeBin.translation_y = 0;
          }
          this._syncLabelTranslation(icon, realIcon, 0, 0);
          this._setD2dBadgeOpacity(icon._appwell, 255);
          icon.opacity = 0;
          icon._wasActive = false;
        }
        return;
      }

      icon._wasActive = true;
      icon.opacity = 0;

      let jX = 0, jY = 0;
      let scale = 1.0;
      let opacity = 255;

      if (icon._clickJump > 0) {
        let off = 4 * icon._clickJump * (1 - icon._clickJump) * iconSize * HOP_HEIGHT * scaleFactor;
        if (dock_position === 'bottom') jY = -off; else if (dock_position === 'top') jY = off; else if (dock_position === 'left') jX = off; else if (dock_position === 'right') jX = -off;
      } else if (icon._introJump > 0) {
        let t = icon._introJump;
        let p = 1.0 - t;
        let scale_duration = ANIM_INTRO_SCALE_DURATION;
        let fade_duration = ANIM_INTRO_FADE_DURATION;
        let off = 0;
        opacity = fade_duration > 0
          ? Math.min(255, Math.max(0, Math.round(Math.sin((Math.min(p, fade_duration) / fade_duration) * Math.PI / 2) * 255)))
          : 255;
        if (p <= scale_duration) {
          scale = Math.sin((p / scale_duration) * Math.PI / 2);
          off = iconSize * ANIM_INTRO_HEIGHT * scaleFactor;
        } else {
          scale = 1.0;
          let drop_p = (p - scale_duration) / (1.0 - scale_duration);
          off = Math.cos(drop_p * Math.PI / 2) * iconSize * ANIM_INTRO_HEIGHT * scaleFactor;
        }
        if (dock_position === 'bottom') jY = -off; else if (dock_position === 'top') jY = off; else if (dock_position === 'left') jX = off; else if (dock_position === 'right') jX = -off;
      } else if (urgentBounceEnabled && icon._attentionJump > 0) {
        let off = 4 * icon._attentionJump * (1 - icon._attentionJump) * iconSize * HOP_HEIGHT * scaleFactor;
        if (dock_position === 'bottom') jY = -off; else if (dock_position === 'top') jY = off; else if (dock_position === 'left') jX = off; else if (dock_position === 'right') jX = -off;
      }

      if (realIcon) {
        const bl = icon._bin?.get_parent?.();
        if (bl && bl.clip_to_view) {
          bl.clip_to_view = false;
        }
        if (realIcon.translation_x !== jX || realIcon.translation_y !== jY)
          anyLensMoved = true;
        realIcon.translation_x = jX;
        realIcon.translation_y = jY;
        if (icon._introJump > 0) {
          realIcon.opacity = opacity;
          realIcon.set_scale(scale, scale);
        } else {
          realIcon.opacity = 255;
          realIcon.set_scale(1.0, 1.0);
        }
      }

      const indBadge = icon._appwell?._indicator?._notificationBadgeBin;
      if (this._isActorValid(indBadge)) {
        indBadge.translation_x = jX;
        indBadge.translation_y = jY;
      } else if (icon._appwell?._indicator) {
        icon._appwell._indicator._notificationBadgeBin = null;
      }

      this._syncLabelTranslation(icon, realIcon, jX, jY);
    });

    if (anyLensMoved)
      this._syncGlassLenses();

    this._initialized = true;

    if (didAnimate)
      this._startAnimation();
    else
      this._endAnimation();
  }

  _resolveLabelActor(icon) {
    return icon?._appwell?.get_parent?.()?.label ??
      icon?._label ??
      icon?._appwell?.label ??
      icon?._appwell?.child?._delegate?.label ??
      icon?._appwell?._delegate?.label ??
      null;
  }

  _getAncestorScale(actor) {
    let sx = 1.0;
    let sy = 1.0;
    try {
      for (let p = actor?.get_parent?.(); p && p !== Main.uiGroup && p !== global.stage; p = p.get_parent?.()) {
        if (Number.isFinite(p.scale_x) && p.scale_x > 0)
          sx *= p.scale_x;
        if (Number.isFinite(p.scale_y) && p.scale_y > 0)
          sy *= p.scale_y;
      }
    } catch (_) {}
    return [sx, sy];
  }

  _syncLabelTranslation(icon, realIcon, jX, jY) {
    const labelActor = this._resolveLabelActor(icon);
    if (!labelActor)
      return;
    let tx = jX;
    let ty = jY;
    if (jX !== 0 || jY !== 0) {
      const [srcSx, srcSy] = realIcon ? this._getAncestorScale(realIcon) : [1.0, 1.0];
      const [dstSx, dstSy] = this._getAncestorScale(labelActor);
      tx = dstSx > 0 ? (jX * srcSx) / dstSx : jX * srcSx;
      ty = dstSy > 0 ? (jY * srcSy) / dstSy : jY * srcSy;
    }
    labelActor.translation_x = tx;
    labelActor.translation_y = ty;
    for (const sub of [labelActor._arrowTailActor, labelActor._blurActor, labelActor._blurArrowActor]) {
      if (sub) {
        sub.translation_x = tx;
        sub.translation_y = ty;
      }
    }
  }

  _ensureDockVisible() {
    if (!this.dashContainer?._animateIn)
      return;
    const slideX = this.dashContainer._slider?.slide_x;
    if (this.dashContainer._dockState === 2 && (!Number.isFinite(slideX) || slideX >= 0.999))
      return;
    this.dashContainer._animateIn(0.2, 0);
  }

  _syncGlassLenses() {
    try { global._liquidGlassDockSync?.(); } catch (_) {}
  }

  _findIcons() { return this.extension._findIcons(); }
  _get_position(obj) { return obj ? obj.get_transformed_position() : [0, 0]; }

  _beginAnimation() {
    if (this._timeline) return;
    // Runs with the frames of the monitor: a timer of its own missed some of them
    this._timeline = new Clutter.Timeline({ actor: global.stage, duration: 1000, repeat_count: -1 });
    this._timeline.connect('new-frame', timeline => {
      const ms = Math.min(50, timeline.get_delta()) / St.Settings.get().slow_down_factor;
      this._animate(ms);
    });
    this._timeline.start();
  }

  _endAnimation() {
    this._timeline?.stop();
    this._timeline = null;
    this._relayout = 0;
    this._restoreCloneHandoffs();

    if (this.extension?._pendingHide) {
      this.extension._firePendingHide();
    }
  }

  _restoreCloneHandoffs() {
    if (!this._iconsContainer) return;

    let anyLensMoved = false;
    this._iconsContainer.get_children().forEach(icon => {
      const realIcon = icon._bin?.first_child ?? icon._icon;
      if (realIcon) {
        if (realIcon.translation_x !== 0 || realIcon.translation_y !== 0)
          anyLensMoved = true;
        realIcon.translation_x = 0;
        realIcon.translation_y = 0;
        realIcon.opacity = 255;
        realIcon.set_scale(1.0, 1.0);
      }
      const indBadge = icon._appwell?._indicator?._notificationBadgeBin;
      if (this._isActorValid(indBadge)) {
        indBadge.translation_x = 0;
        indBadge.translation_y = 0;
      } else if (icon._appwell?._indicator) {
        icon._appwell._indicator._notificationBadgeBin = null;
      }
      this._syncLabelTranslation(icon, realIcon, 0, 0);
      this._setD2dBadgeOpacity(icon._appwell, 255);
      if (icon._badge) icon._badge.visible = false;
      icon.set_scale(1.0, 1.0);
      icon.opacity = 0;
    });
    if (anyLensMoved)
      this._syncGlassLenses();
  }

  _startAnimation() { this._beginAnimation(); }

  _restoreIcons() {
    const draggedActor = this.extension?._draggedSourceActor;
    const draggedContainer = this.extension?._draggedContainer;

    let anyLensMoved = false;
    this._findIcons().forEach(c => {
      if (!c || !c._bin) return;
      if (draggedActor && (c._appwell === draggedActor || c.child === draggedActor || c._bin === draggedActor)) {
        return;
      }
      const realIcon = c._bin?.first_child ?? c._icon;
      if (realIcon) {
        if (realIcon.translation_x !== 0 || realIcon.translation_y !== 0)
          anyLensMoved = true;
        realIcon.translation_x = 0;
        realIcon.translation_y = 0;
        realIcon.opacity = 255;
        realIcon.set_scale(1.0, 1.0);
      }
      const indBadge = c._appwell?._indicator?._notificationBadgeBin;
      if (this._isActorValid(indBadge)) {
        indBadge.translation_x = 0;
        indBadge.translation_y = 0;
      } else if (c._appwell?._indicator) {
        c._appwell._indicator._notificationBadgeBin = null;
      }
      this._setD2dBadgeOpacity(c._appwell, 255);
      if (this.dashContainer && this.dash) {
        let sz = this.dash.iconSize * (this.dash._dockScale || 1.0) * (this.extension.scale || 1.0);
        if (this.dashContainer._position % 2 === 0) {
          c._bin.set_width(sz); if (c._appwell?.get_parent()) c._appwell.get_parent().set_width(-1);
        } else {
          c._bin.set_height(sz); if (c._appwell?.get_parent()) c._appwell.get_parent().set_height(-1);
        }
      }
    });
    if (this.dash?._box) {
      this.dash._box.get_children().forEach(c => {
        if (draggedContainer && (c === draggedContainer || c.contains?.(draggedActor))) {
          c.visible = false;
          c.opacity = 0;
          return;
        }
        if (c.first_child) c.first_child.opacity = 255;
      });
    }
    if (anyLensMoved)
      this._syncGlassLenses();
  }

  _resetAppwellHooks() {
    if (!this._iconsContainer) return;
    this._iconsContainer.get_children().forEach(icon => {
      this._disconnectAppwellHooks(icon._appwell);
    });
  }

  _disconnectAppwellHooks(appwell) {
    if (!appwell) return;

    appwell.disconnectObject(this._iconsContainer);
    appwell._dashAnimatorHooked = false;
  }

  _connectDraggableHooks(draggable) {
    if (!draggable || this._draggableHooks.some(d => d === draggable)) return;

    draggable.connectObject(
      'drag-begin', () => {
        this._dragging = true;
        this.extension?._onDragBegin?.(draggable);
        this._pauseForDrag();
        this.extension?._hideDraggedSourceActor?.();
      },
      'drag-cancelled', () => {
        if (this._dragging && this.extension?._draggedAppId) {
          const isOutside = !this.extension._isPointerOverDock(40);
          if (isOutside) {
            const appId = this.extension._draggedAppId;
            const favs = AppFavorites.getAppFavorites();
            if (appId !== 'launchpad.desktop' && favs.isFavorite(appId)) {
              favs.removeFavorite(appId);
              try {
                global.display.get_sound_player().play_from_theme('trash-empty', 'Unpin', null);
              } catch (_) {}
            }
            if (draggable._dragActor) {
              try {
                draggable._dragActor.destroy();
                draggable._dragActor = null;
              } catch (_) {}
            }
          }
        }
        this._dragging = false;
        this.extension?._cleanUpDragState?.();
      },
      'drag-end', (_d, eventTime, success) => {

        if (this._dragging && this.extension?._draggedAppId && success === false) {
          const isOutside = !this.extension._isPointerOverDock(40);
          if (isOutside) {
            const appId = this.extension._draggedAppId;
            const favs = AppFavorites.getAppFavorites();
            if (appId !== 'launchpad.desktop' && favs.isFavorite(appId)) {
              favs.removeFavorite(appId);
              try {
                global.display.get_sound_player().play_from_theme('trash-empty', 'Unpin', null);
              } catch (_) {}
            }
          }
        }
        this._dragging = false;

        this.extension?._cleanUpDragState?.();

        if (globalThis._activeDndDragActor) {
          globalThis._activeDndDragActor = null;
        }
        try {
          const lg = Main.extensionManager?.lookup('liquid-glass@thinkingcoding1231.gmail.com')?.stateObj;
          const dm = lg?._dashDocks?.[0]?.manager;
          if (dm) {
            dm.effect?.markBackdropDirty?.();
            dm.wakeFrameSync?.();
          }
        } catch (_) {}

        if (draggable) {
          draggable.disconnectObject(this);
        }
        this._draggableHooks = this._draggableHooks.filter(d => d !== draggable);
        if (this.extension?.animator === this) {
          if (this._oneShotId) {
            clearTimeout(this._oneShotId);
          }
          this._oneShotId = setTimeout(() => {
            this._oneShotId = null;
            if (this.extension?.animator !== this) return;
            this.enable();
            this.extension._iconsDirty = true;
            this._startAnimation();
          }, ANIM_REENABLE_DELAY);
        }
      },
      this
    );
    this._draggableHooks.push(draggable);
  }

  _disconnectDraggableHook(draggable) {
    if (draggable) {
      draggable.disconnectObject(this);
    }
  }

  _disconnectDraggableHooks() {
    this._draggableHooks.forEach(draggable => this._disconnectDraggableHook(draggable));
    this._draggableHooks = [];
  }

  _isActorValid(actor) {
    if (!actor) return false;
    try {
      if (typeof actor.get_stage !== 'function' || !actor.get_stage()) return false;
      if (typeof actor.get_parent !== 'function' || !actor.get_parent()) return false;
      return true;
    } catch (_) {
      return false;
    }
  }

  _getD2dBadgeBin(appwell) {
    const container = appwell?._iconContainer;
    if (!container || !this._isActorValid(container)) return null;
    if (this._isActorValid(container._notificationBadgeBin)) return container._notificationBadgeBin;
    container._notificationBadgeBin = null;

    try {
      const children = container.get_children();
      const badgeBin = children.find(child => {
        try {
          if (!this._isActorValid(child)) return false;
          const grandChildren = child.get_children();
          return grandChildren.some(c => this._isActorValid(c) && c.has_style_class_name('notification-badge'));
        } catch (_) { return false; }
      }) ?? null;

      if (badgeBin && this._isActorValid(badgeBin)) {
        container._notificationBadgeBin = badgeBin;
        return badgeBin;
      }
    } catch (_) {}
    return null;
  }

  _setD2dBadgeOpacity(appwell, opacity) {
    try {
      const badgeBin = this._getD2dBadgeBin(appwell);
      if (this._isActorValid(badgeBin)) {
        if (opacity === 0) {
          badgeBin.translation_x = -9999;
        } else {
          badgeBin.translation_x = 0;
          badgeBin.opacity = 255;
        }
      }
    } catch (_) {}
  }


  _getD2dBadgeCount(appwell) {
    const badgeBin = this._getD2dBadgeBin(appwell);
    if (!badgeBin) return 0;

    const text = this._findBadgeText(badgeBin);
    if (text.includes('+')) return 100;

    const count = Number.parseInt(text, 10);
    if (Number.isFinite(count) && count > 0) return count;

    return badgeBin.visible ? 1 : 0;
  }

  _findBadgeText(actor) {
    if (!actor) return '';
    const text = actor.get_text ? actor.get_text() : '';
    if (text) return text;

    const children = actor.get_children();
    for (const child of children) {
      const childText = this._findBadgeText(child);
      if (childText) return childText;
    }
    return '';
  }
}
