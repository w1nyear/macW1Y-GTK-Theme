import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gst from 'gi://Gst?version=1.0';
import GstApp from 'gi://GstApp?version=1.0';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import GdkPixbuf from 'gi://GdkPixbuf';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { t } from './mac_i18n.js';

try { Gst.init(null); } catch (_) {}

const _LG_UUID = 'liquid-glass@thinkingcoding1231.gmail.com';
const _KIWI_DIR = GLib.path_get_dirname(GLib.path_get_dirname(
    Gio.File.new_for_uri(import.meta.url).get_path()));
const _ICON_DIR = `${_KIWI_DIR}/icons/quicklook`;
const SHADER_PADDING = 20;
const QL_RADIUS = 22;

let LiquidEffect = null;
let UnpickableActor = null;
let UILayerSampler = null;
let WindowCloneManager = null;
let setClipIfChanged = null;
let ensureGlassAllocated = null;
let syncGlassCaptureClip = null;
let queueGlassRedraw = null;
let glassMarkDirty = null;
let glassRefreshDue = null;
let glassRefreshDone = null;
let _lgReady = false;

function _resolveLgBase() {
    const userExt = `${GLib.get_user_data_dir()}/gnome-shell/extensions/${_LG_UUID}/dist`;
    if (GLib.file_test(userExt, GLib.FileTest.IS_DIR))
        return `file://${userExt}`;
    const sysExt = `/usr/share/gnome-shell/extensions/${_LG_UUID}/dist`;
    if (GLib.file_test(sysExt, GLib.FileTest.IS_DIR))
        return `file://${sysExt}`;
    return null;
}

const _LG_BASE = _resolveLgBase();
if (_LG_BASE) {
    Promise.all([
        import(`${_LG_BASE}/liquidEffect.js`),
        import(`${_LG_BASE}/utils.js`),
    ]).then(([le, ut]) => {
        LiquidEffect = le.LiquidEffect ?? null;
        UnpickableActor = ut.UnpickableActor ?? null;
        UILayerSampler = ut.UILayerSampler ?? null;
        WindowCloneManager = ut.WindowCloneManager ?? null;
        setClipIfChanged = ut.setClipIfChanged ?? null;
        ensureGlassAllocated = ut.ensureGlassAllocated ?? null;
        syncGlassCaptureClip = ut.syncGlassCaptureClip ?? null;
        queueGlassRedraw = ut.queueGlassRedraw ?? null;
        glassMarkDirty = ut.glassMarkDirty ?? null;
        glassRefreshDue = ut.glassRefreshDue ?? null;
        glassRefreshDone = ut.glassRefreshDone ?? null;
        _lgReady = !!(LiquidEffect && UnpickableActor && UILayerSampler && WindowCloneManager);
    }).catch(e => console.warn(`[tahoe-ql] liquid-glass load failed: ${e}`));
}

const _QL_DBUS_IFACE = `
<node>
  <interface name="org.gnome.NautilusPreviewer">
    <method name="ShowFile">
      <arg type="s" direction="in" name="uri"/>
      <arg type="i" direction="in" name="xid"/>
      <arg type="b" direction="in" name="close_if_already_visible"/>
    </method>
    <method name="ShowFileAt">
      <arg type="s" direction="in" name="uri"/>
      <arg type="i" direction="in" name="x"/>
      <arg type="i" direction="in" name="y"/>
      <arg type="i" direction="in" name="w"/>
      <arg type="i" direction="in" name="h"/>
      <arg type="b" direction="in" name="close_if_already_visible"/>
    </method>
    <method name="ShowFileInWindow">
      <arg type="s" direction="in" name="uri"/>
      <arg type="i" direction="in" name="rx"/>
      <arg type="i" direction="in" name="ry"/>
      <arg type="i" direction="in" name="rw"/>
      <arg type="i" direction="in" name="rh"/>
      <arg type="b" direction="in" name="close_if_already_visible"/>
    </method>
    <method name="Close"/>
  </interface>
</node>`;

let _qlStyling = { blur: 18, tint: 34 };
let _ccBtnStyling = { blur: 14, tint: 18 };
let _qlStylingMonitor = null;

function _loadQlStyling() {
    try {
        const p = GLib.build_filenamev([GLib.get_user_config_dir(), 'mac-styling', 'styling.json']);
        const [ok, bytes] = GLib.file_get_contents(p);
        if (ok) {
            const d = JSON.parse(new TextDecoder().decode(bytes));
            const b = typeof d.spotlight_blur === 'number' ? d.spotlight_blur
                : (typeof d.cc_blur === 'number' ? d.cc_blur : 18);
            const tn = typeof d.spotlight_tint === 'number' ? d.spotlight_tint
                : (typeof d.cc_tint === 'number' ? d.cc_tint : 34);
            _qlStyling.blur = Math.max(0, Math.min(50, b));
            _qlStyling.tint = Math.max(22, Math.min(100, tn));
            if (typeof d.cc_blur === 'number')
                _ccBtnStyling.blur = Math.max(0, Math.min(50, d.cc_blur));
            if (typeof d.cc_tint === 'number')
                _ccBtnStyling.tint = Math.max(0, Math.min(100, d.cc_tint));
        }
    } catch (_) {}
}

function _qlGicon(name) {
    const p = `${_ICON_DIR}/${name}.svg`;
    if (GLib.file_test(p, GLib.FileTest.EXISTS))
        return Gio.FileIcon.new(Gio.File.new_for_path(p));
    return Gio.ThemedIcon.new(name);
}

function _formatBytes(bytes) {
    if (!(bytes >= 0)) return '—';
    if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1).replace('.', ',')} GB`;
    if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1).replace('.', ',')} MB`;
    if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`;
    return `${bytes} B`;
}

function _formatTime(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function _formatDate(unixSec) {
    if (!unixSec) return '';
    try {
        const dt = GLib.DateTime.new_from_unix_local(unixSec);
        return dt.format('%e %b %Y at %H:%M:%S').trim();
    } catch (_) {
        return '';
    }
}

function _xmlEscape(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function _makeBadgeIcon(extLabel, glyph = 'archive') {
    const ext = (extLabel || 'FILE').toUpperCase().slice(0, 6);
    const key = `${ext}_${glyph}`.replace(/[^A-Za-z0-9_]/g, '_');
    const outPath = `/tmp/mac-ql-badge-${key}.svg`;
    if (!GLib.file_test(outPath, GLib.FileTest.EXISTS)) {
        const inner = glyph === 'install'
            ? `<rect x="46" y="64" width="68" height="68" rx="16" fill="#232428"/>
               <rect x="64" y="106" width="32" height="10" rx="2.5" fill="#d9dadd"/>
               <path d="M80 76V100M80 100L70 90M80 100L90 90" stroke="#ffffff" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`
            : `<rect x="46" y="64" width="68" height="68" rx="16" fill="#232428"/>
               <rect x="62" y="82" width="36" height="30" rx="4" fill="none" stroke="#e5e5e7" stroke-width="3.2"/>
               <path d="M62 92H98M74 82V112" stroke="#e5e5e7" stroke-width="2.6"/>`;
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 198">
  <defs>
    <filter id="ds" x="-10%" y="-8%" width="120%" height="120%">
      <feDropShadow dx="0" dy="4" stdDeviation="4" flood-color="#000" flood-opacity="0.28"/>
    </filter>
  </defs>
  <path d="M16 8H112L144 40V182C144 188.6 138.6 194 132 194H16C9.4 194 4 188.6 4 182V20C4 13.4 9.4 8 16 8Z" fill="#f7f7f8" filter="url(#ds)"/>
  <path d="M112 8V32C112 36.4 115.6 40 120 40H144L112 8Z" fill="#d4d5d9"/>
  ${inner}
  <text x="74" y="176" text-anchor="middle" fill="#8e8e93" font-family="sans-serif" font-size="22" font-weight="600">${_xmlEscape(ext)}</text>
</svg>`;
        try {
            GLib.file_set_contents(outPath, svg);
        } catch (_) {}
    }
    return Gio.FileIcon.new(Gio.File.new_for_path(outPath));
}

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'ico', 'tiff', 'avif']);
const AUDIO_EXTS = new Set(['mp3', 'm4a', 'wav', 'ogg', 'flac', 'aac', 'opus', 'wma']);
const VIDEO_EXTS = new Set(['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'flv']);
const ARCHIVE_EXTS = new Set(['zip', 'tar', 'gz', 'tgz', 'xz', 'bz2', '7z', 'rar', 'zst']);
const TEXT_EXTS = new Set([
    'txt', 'md', 'markdown', 'log', 'json', 'xml', 'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg',
    'js', 'ts', 'jsx', 'tsx', 'py', 'c', 'h', 'cpp', 'hpp', 'rs', 'go', 'java', 'sh', 'bash',
    'css', 'scss', 'html', 'htm', 'csv', 'sql', 'service', 'timer',
]);

let _ql = null;
let _cachedStack = null;
let _cachedHbStack = null;
let _dbusId = 0;
let _dbusImpl = null;

function _makeGlassStack(monitor, isButtonLayer = false) {
    if (!_lgReady)
        return null;
    _loadQlStyling();
    const tag = isButtonLayer ? 'quicklook-hb' : 'quicklook';
    const bgActor = new UnpickableActor({ visible: false, opacity: 0 });
    bgActor.set_name(`liquid-glass-bg-actor-${tag}`);
    bgActor.set_pivot_point(0, 0);
    bgActor.set_clip(0, 0, 0, 0);

    const liquidBox = new UnpickableActor();
    liquidBox.set_name(`liquid-box-${tag}`);
    liquidBox.set_clip_to_allocation(true);
    bgActor.add_child(liquidBox);

    const dummy = new UnpickableActor();
    dummy.set_size(1, 1);
    dummy.set_opacity(0);
    liquidBox.add_child(dummy);

    const cloneContainer = new UnpickableActor();
    cloneContainer.set_name(`clone-container-${tag}`);
    liquidBox.add_child(cloneContainer);

    let lgSettings = null;
    try {
        lgSettings = new Gio.Settings({ schema_id: _LG_UUID });
    } catch (_) {}
    const extensionPath = _LG_BASE.replace(/^file:\/\//, '').replace(/\/dist$/, '');
    const effect = new LiquidEffect({
        extensionPath,
        settings: lgSettings,
        owner: `tahoe-${tag}`,
    });
    effect.setPadding(SHADER_PADDING);
    if (typeof effect.setShapeType === 'function')
        effect.setShapeType(0.0);
    else if (typeof effect._setFloat === 'function')
        effect._setFloat('shape_type', 0.0);
    effect.setCornerRadius(isButtonLayer ? 15 : QL_RADIUS);
    effect.setIsDock(false);
    effect.setMultiRegionMode(true);
    if (isButtonLayer) {
        effect.setBlurRadius(_ccBtnStyling.blur);
        effect.setTintColor(0.0, 0.0, 0.0);
        effect.setTintStrength(_ccBtnStyling.tint / 100.0);
        effect.setBrightness(1.03);
        effect.setContrast(1.02);
        effect.setSaturation(1.04);
    } else {
        effect.setBlurRadius(_qlStyling.blur);
        effect.setTintColor(0.05, 0.05, 0.07);
        effect.setTintStrength(_qlStyling.tint / 100.0);
        effect.setBrightness(0.98);
        effect.setContrast(1.06);
        effect.setSaturation(1.12);
    }
    effect.setSurfaceLightEnabled(true);
    try {
        effect._setFloat('surface_light_enabled', 1.0);
        effect._setFloat('rim_intensity', isButtonLayer ? 0.14 : 0.11);
        effect._setFloat('rim_width', isButtonLayer ? 4.5 : 5.0);
        effect._setFloat('rim_power', 5.5);
        effect._setFloat('displacement_scale', 0.02);
        effect._setFloat('edge_smoothing', 1.33);
    } catch (_) {}
    liquidBox.add_effect(effect);

    const wcm = new WindowCloneManager(liquidBox, cloneContainer, `lg-${tag}`);
    const exclusions = [global.windowGroup, global.window_group];
    const uiSampler = new UILayerSampler(bgActor, liquidBox, exclusions, cloneContainer, tag, []);
    wcm.rebuildClones();
    uiSampler.rebindSelf();
    uiSampler.refresh();

    return {
        bgActor,
        liquidBox,
        cloneContainer,
        effect,
        wcm,
        uiSampler,
        isButtonLayer,
        _lastExtraH: null,
        _lastResW: 0,
        _lastResH: 0,
        _syncedOnce: false,
        _structureDirty: true,
    };
}

function _syncQlGlass(q, forceStatic = false) {
    const s = q?.stack;
    if (!s || !q?.win || !q?.overlay?.mapped)
        return;
    if (q._animating && !forceStatic)
        return;
    try {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor) return;
        _loadQlStyling();
        if (s._appliedBlur !== _qlStyling.blur || s._appliedTint !== _qlStyling.tint) {
            s._appliedBlur = _qlStyling.blur;
            s._appliedTint = _qlStyling.tint;
            s.effect.setBlurRadius?.(_qlStyling.blur);
            s.effect.setTintStrength?.(_qlStyling.tint / 100.0);
            s._lastExtraH = null;
        }
        const bw = q.win.width;
        const bh = q.win.height;
        const bx = monitor.x + q.animGroup.x + q.win.x;
        const by = monitor.y + q.animGroup.y + q.win.y;
        if (!(bw > 1) || !(bh > 1) || !isFinite(bx) || !isFinite(by)) {
            if (s.bgActor.visible) s.bgActor.hide();
            return;
        }
        const bgX = -q.animGroup.x;
        const bgY = -q.animGroup.y;
        if (s.bgActor.x !== bgX || s.bgActor.y !== bgY)
            s.bgActor.set_position(bgX, bgY);
        if (s._lastResW !== monitor.width || s._lastResH !== monitor.height) {
            s._lastResW = monitor.width;
            s._lastResH = monitor.height;
            s.liquidBox.set_position(0, 0);
            s.liquidBox.set_size(monitor.width, monitor.height);
            s.effect.setResolution?.(monitor.width, monitor.height);
        }
        if (!s.bgActor.visible) s.bgActor.show();
        if (s.bgActor.opacity !== 255) s.bgActor.opacity = 255;

        const m = SHADER_PADDING;
        const rx = (bx - monitor.x) - m;
        const ry = (by - monitor.y) - m;
        const rw = bw + m * 2;
        const rh = bh + m * 2;
        setClipIfChanged?.(s.bgActor, rx - 24, ry - 24, rw + 48, rh + 48);

        const extraH = ((Math.round(bw * 2) * 73856093) ^ (Math.round(bh * 2) * 19349663) ^
            (Math.round(rx * 2) * 83492791) ^ (Math.round(ry * 2) * 2654435761)) | 0;
        if (s._lastExtraH !== extraH) {
            s._lastExtraH = extraH;
            s._structureDirty = true;
            s.effect.setCornerRadius?.(QL_RADIUS);
            s.effect.setGlassRegions?.([{
                x: rx, y: ry, w: rw, h: rh,
                tintR: 0.05, tintG: 0.05, tintB: 0.07,
                baseStrength: _qlStyling.tint / 100.0,
            }]);
        }

        ensureGlassAllocated?.(s.bgActor);
        const doHeavy = forceStatic || q.dragging || !s._syncedOnce || s._structureDirty ||
            (glassRefreshDue ? glassRefreshDue(s.bgActor, extraH) : true);
        if (!doHeavy) return;
        s._structureDirty = false;
        s._syncedOnce = true;

        s.wcm?.setOffset(-monitor.x, -monitor.y);
        syncGlassCaptureClip?.({
            cloneContainer: s.cloneContainer,
            effect: s.effect,
            originX: monitor.x,
            originY: monitor.y,
            uiSampler: s.uiSampler,
            windowCloneManager: s.wcm,
        });
        if (forceStatic || !q.dragging) {
            s.uiSampler?.refresh?.();
            s.uiSampler?.sync?.(monitor.x, monitor.y, monitor.width, monitor.height);
            s.wcm?.sync?.();
        }
        s.effect?.markBackdropDirty?.();
        queueGlassRedraw?.(s.liquidBox, s.bgActor);
        glassRefreshDone?.(s.bgActor, extraH);
    } catch (_) {}
}

function _syncHbGlass(q, forceStatic = false) {
    const s = q?.hbStack;
    if (!s || !q?.win || !q?.overlay?.mapped || !q.hbActors?.length)
        return;
    if (q._animating && !forceStatic)
        return;
    try {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor) return;
        _loadQlStyling();
        if (s._appliedBlur !== _ccBtnStyling.blur || s._appliedTint !== _ccBtnStyling.tint) {
            s._appliedBlur = _ccBtnStyling.blur;
            s._appliedTint = _ccBtnStyling.tint;
            s.effect.setBlurRadius?.(_ccBtnStyling.blur);
            s.effect.setTintStrength?.(_ccBtnStyling.tint / 100.0);
            s._lastExtraH = null;
        }
        const bgX = -q.animGroup.x;
        const bgY = -q.animGroup.y;
        if (s.bgActor.x !== bgX || s.bgActor.y !== bgY)
            s.bgActor.set_position(bgX, bgY);
        if (s._lastResW !== monitor.width || s._lastResH !== monitor.height) {
            s._lastResW = monitor.width;
            s._lastResH = monitor.height;
            s.liquidBox.set_position(0, 0);
            s.liquidBox.set_size(monitor.width, monitor.height);
            s.effect.setResolution?.(monitor.width, monitor.height);
        }
        if (!s.bgActor.visible) s.bgActor.show();
        if (s.bgActor.opacity !== 255) s.bgActor.opacity = 255;

        const m = SHADER_PADDING;
        const regions = [];
        let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
        let extraH = 0;
        const baseX = monitor.x + q.animGroup.x;
        const baseY = monitor.y + q.animGroup.y;
        for (const a of q.hbActors) {
            if (!a || !a.visible) continue;
            // Compute actor coordinates relative to animGroup (unscaled)
            let lx = 0, ly = 0;
            let cur = a;
            while (cur && cur !== q.animGroup) {
                lx += cur.x;
                ly += cur.y;
                cur = cur.get_parent();
            }
            const aw = a.width, ah = a.height;
            if (!(aw > 0) || !(ah > 0)) continue;
            const winW = q.win.width || 0;
            if (winW > 0 && (lx + aw > winW + 2 || lx < -2)) continue;
            const ax = baseX + lx;
            const ay = baseY + ly;
            const rx = (ax - monitor.x) - m;
            const ry = (ay - monitor.y) - m;
            const rw = aw + m * 2;
            const rh = ah + m * 2;
            regions.push({
                x: rx, y: ry, w: rw, h: rh,
                tintR: 0.0, tintG: 0.0, tintB: 0.0,
                baseStrength: _ccBtnStyling.tint / 100.0,
            });
            minX = Math.min(minX, rx);
            minY = Math.min(minY, ry);
            maxX = Math.max(maxX, rx + rw);
            maxY = Math.max(maxY, ry + rh);
            extraH = (extraH ^ (Math.round(rx) * 73856093) ^ (Math.round(ry) * 19349663) ^
                (Math.round(rw) * 83492791) ^ (Math.round(rh) * 2654435761)) | 0;
        }
        if (!regions.length) {
            if (s.bgActor.visible) s.bgActor.hide();
            return;
        }
        setClipIfChanged?.(s.bgActor, minX - 20, minY - 20, (maxX - minX) + 40, (maxY - minY) + 40);
        if (s._lastExtraH !== extraH) {
            s._lastExtraH = extraH;
            s.effect.setCornerRadius?.(15);
            s.effect.setGlassRegions?.(regions);
        }
        ensureGlassAllocated?.(s.bgActor);
        const doHeavy = forceStatic || q.dragging || !s._syncedOnce ||
            (glassRefreshDue ? glassRefreshDue(s.bgActor, extraH) : true);
        if (!doHeavy) return;
        s._syncedOnce = true;

        s.wcm?.setOffset(-monitor.x, -monitor.y);
        syncGlassCaptureClip?.({
            cloneContainer: s.cloneContainer,
            effect: s.effect,
            originX: monitor.x,
            originY: monitor.y,
            uiSampler: s.uiSampler,
            windowCloneManager: s.wcm,
        });
        if (forceStatic || !q.dragging) {
            s.uiSampler?.refresh?.();
            s.uiSampler?.sync?.(monitor.x, monitor.y, monitor.width, monitor.height);
            s.wcm?.sync?.();
        }
        s.effect?.markBackdropDirty?.();
        queueGlassRedraw?.(s.liquidBox, s.bgActor);
        glassRefreshDone?.(s.bgActor, extraH);
    } catch (_) {}
}

function _stopMedia(q) {
    if (!q) return;
    if (q.mediaTickId) {
        try { GLib.source_remove(q.mediaTickId); } catch (_) {}
        q.mediaTickId = 0;
    }
    if (q.playbin) {
        try { q.playbin.set_state(Gst.State.NULL); } catch (_) {}
        q.playbin = null;
    }
    q.videoSink = null;
    q.isPlaying = false;
}

function _destroyQl(q, cacheGlass = true) {
    if (!q) return;
    if (q.modalGrab) {
        try { Main.popModal(q.modalGrab); } catch (_) {}
        q.modalGrab = null;
    }
    _stopMedia(q);
    if (q.tickId) {
        try { global.compositor.get_laters().remove(q.tickId); } catch (_) {}
        q.tickId = 0;
    }
    if (q.stageKeyId) {
        try { global.stage.disconnect(q.stageKeyId); } catch (_) {}
        q.stageKeyId = 0;
    }
    if (q.dragMotionId) {
        try { global.stage.disconnect(q.dragMotionId); } catch (_) {}
        q.dragMotionId = 0;
    }
    if (q.dragReleaseId) {
        try { global.stage.disconnect(q.dragReleaseId); } catch (_) {}
        q.dragReleaseId = 0;
    }
    if (q.hbStack) {
        try {
            if (q.hbStack.bgActor.get_parent())
                q.hbStack.bgActor.get_parent().remove_child(q.hbStack.bgActor);
            if (cacheGlass && !_cachedHbStack) {
                q.hbStack.bgActor.visible = false;
                q.hbStack.bgActor.opacity = 0;
                _cachedHbStack = q.hbStack;
            } else {
                q.hbStack.effect?.cleanup?.();
                q.hbStack.uiSampler?.destroy?.();
                q.hbStack.wcm?.destroy?.();
                q.hbStack.bgActor?.destroy?.();
            }
        } catch (_) {}
        q.hbStack = null;
    }
    if (q.stack) {
        try {
            if (q.stack.bgActor.get_parent())
                q.stack.bgActor.get_parent().remove_child(q.stack.bgActor);
            if (cacheGlass && !_cachedStack) {
                q.stack.bgActor.visible = false;
                q.stack.bgActor.opacity = 0;
                _cachedStack = q.stack;
            } else {
                q.stack.effect?.cleanup?.();
                q.stack.uiSampler?.destroy?.();
                q.stack.wcm?.destroy?.();
                q.stack.bgActor?.destroy?.();
            }
        } catch (_) {}
        q.stack = null;
    }
    try { q.overlay?.destroy?.(); } catch (_) {}
}

let _lastQlToggleMs = 0;

export function closeQuickLook(immediate = false) {
    const q = _ql;
    if (!q || q._closing)
        return;
    _lastQlToggleMs = Date.now();
    q._closing = true;
    _ql = null;
    if (q.modalGrab) {
        try { Main.popModal(q.modalGrab); } catch (_) {}
        q.modalGrab = null;
    }
    try { if (q.overlay) q.overlay.reactive = false; } catch (_) {}
    _stopMedia(q);

    if (immediate) {
        _destroyQl(q, true);
        return;
    }
    try {
        const monitor = Main.layoutManager.primaryMonitor;
        const dx = q.originCx - ((monitor?.x ?? 0) + q.animGroup.x + q.win.width / 2);
        const dy = q.originCy - ((monitor?.y ?? 0) + q.animGroup.y + q.win.height / 2);
        q._animating = true;
        q.animGroup.remove_all_transitions();
        q.animGroup.set_pivot_point(0.5, 0.5);
        q.animGroup.ease({
            scale_x: 0.16,
            scale_y: 0.16,
            translation_x: dx,
            translation_y: dy,
            opacity: 0,
            duration: 175,
            mode: Clutter.AnimationMode.EASE_IN_CUBIC,
            onComplete: () => _destroyQl(q, true),
        });
    } catch (_) {
        _destroyQl(q, true);
    }
}

function _classifyFile(file, info) {
    const name = file.get_basename() || '';
    const ftype = info.get_file_type();
    if (ftype === Gio.FileType.DIRECTORY)
        return { kind: 'folder', ext: '' };
    const dot = name.lastIndexOf('.');
    const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
    const mime = info.get_content_type() || '';

    if (ext === 'desktop') return { kind: 'desktop', ext };
    if (ext === 'pdf' || mime === 'application/pdf') return { kind: 'pdf', ext: 'pdf' };
    if (IMAGE_EXTS.has(ext) || mime.startsWith('image/')) return { kind: 'image', ext };
    if (AUDIO_EXTS.has(ext) || mime.startsWith('audio/')) return { kind: 'audio', ext };
    if (VIDEO_EXTS.has(ext) || mime.startsWith('video/')) return { kind: 'video', ext };
    if (ARCHIVE_EXTS.has(ext)) return { kind: 'archive', ext };
    if (TEXT_EXTS.has(ext) || mime.startsWith('text/') || mime === 'application/json' || mime === 'application/javascript')
        return { kind: 'text', ext };
    return { kind: 'generic', ext: ext || 'file' };
}

function _buildMediaBar(q, hasVolumeTop = false) {
    const bar = new St.BoxLayout({
        orientation: Clutter.Orientation.HORIZONTAL,
        x_expand: true,
        style: 'background-color: rgba(255, 255, 255, 0.12); border: 1px solid rgba(255, 255, 255, 0.18); border-radius: 9999px; padding: 6px 14px; spacing: 10px;',
    });

    const mkIconBtn = (iconName, size = 18, cb) => {
        const b = new St.Button({
            reactive: true,
            can_focus: true,
            style: 'background-color: transparent; border-radius: 9999px; padding: 4px;',
            child: new St.Icon({ gicon: _qlGicon(iconName), icon_size: size }),
        });
        b.connect('clicked', cb);
        return b;
    };

    const seekRelative = (deltaSec) => {
        if (!q.playbin) return;
        try {
            const [ok, posNs] = q.playbin.query_position(Gst.Format.TIME);
            if (!ok) return;
            const next = Math.max(0, posNs + deltaSec * Gst.SECOND);
            q.playbin.seek_simple(Gst.Format.TIME, Gst.SeekFlags.FLUSH | Gst.SeekFlags.KEY_UNIT, next);
        } catch (_) {}
    };

    if (!hasVolumeTop)
        bar.add_child(mkIconBtn('ql-back15', 18, () => seekRelative(-15)));

    const playIcon = new St.Icon({ gicon: _qlGicon('ql-pause'), icon_size: 18 });
    const playBtn = new St.Button({
        reactive: true,
        can_focus: true,
        style: 'background-color: transparent; border-radius: 9999px; padding: 4px;',
        child: playIcon,
    });
    bar.add_child(playBtn);

    if (!hasVolumeTop)
        bar.add_child(mkIconBtn('ql-fwd15', 18, () => seekRelative(15)));

    const curLbl = new St.Label({
        text: '00:00',
        y_align: Clutter.ActorAlign.CENTER,
        style: 'color: rgba(255,255,255,0.85); font-size: 12px; font-weight: 500; min-width: 38px;',
    });
    const durLbl = new St.Label({
        text: '00:00',
        y_align: Clutter.ActorAlign.CENTER,
        style: 'color: rgba(255,255,255,0.75); font-size: 12px; font-weight: 500; min-width: 38px;',
    });

    const track = new St.Widget({
        reactive: true,
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
        height: 18,
        style: 'background-color: transparent;',
    });
    const trackBg = new St.Widget({
        height: 4,
        y: 7,
        style: 'background-color: rgba(255,255,255,0.28); border-radius: 9999px;',
    });
    const trackFill = new St.Widget({
        height: 4,
        y: 7,
        width: 0,
        style: 'background-color: rgba(255,255,255,0.92); border-radius: 9999px;',
    });
    const knob = new St.Widget({
        width: 12,
        height: 12,
        y: 3,
        x: 0,
        style: 'background-color: #ffffff; border-radius: 9999px; box-shadow: 0 1px 4px rgba(0,0,0,0.4);',
    });
    track.add_child(trackBg);
    track.add_child(trackFill);
    track.add_child(knob);
    track.connect('notify::width', () => {
        trackBg.width = Math.max(10, track.width);
    });
    track.connect('button-press-event', (_a, ev) => {
        if (!q.playbin || !(q.durationSec > 0)) return Clutter.EVENT_PROPAGATE;
        const [ex] = ev.get_coords();
        const [tx] = track.get_transformed_position();
        const frac = Math.max(0, Math.min(1, (ex - tx) / Math.max(1, track.width)));
        try {
            q.playbin.seek_simple(Gst.Format.TIME, Gst.SeekFlags.FLUSH | Gst.SeekFlags.KEY_UNIT,
                Math.floor(frac * q.durationSec * Gst.SECOND));
        } catch (_) {}
        return Clutter.EVENT_STOP;
    });

    bar.add_child(curLbl);
    bar.add_child(track);
    bar.add_child(durLbl);

    playBtn.connect('clicked', () => {
        if (!q.playbin) return;
        q.isPlaying = !q.isPlaying;
        q.playbin.set_state(q.isPlaying ? Gst.State.PLAYING : Gst.State.PAUSED);
        playIcon.gicon = _qlGicon(q.isPlaying ? 'ql-pause' : 'ql-play');
    });

    return {
        bar,
        updateProgress: (posSec, durSec) => {
            q.durationSec = durSec;
            curLbl.text = _formatTime(posSec);
            durLbl.text = _formatTime(durSec);
            const tw = Math.max(10, track.width);
            const frac = durSec > 0 ? Math.max(0, Math.min(1, posSec / durSec)) : 0;
            trackFill.width = Math.round(tw * frac);
            knob.x = Math.max(0, Math.min(tw - 12, Math.round(tw * frac - 6)));
        },
        setPlayingUI: (playing) => {
            playIcon.gicon = _qlGicon(playing ? 'ql-pause' : 'ql-play');
        },
    };
}

function _startMediaPlayback(q, uri, isVideo, videoActor, mediaBar, metaLabel) {
    try {
        const playbin = Gst.ElementFactory.make('playbin', null);
        if (!playbin) return;
        playbin.set_property('uri', uri);
        playbin.set_property('volume', 0.85);
        q.playbin = playbin;
        q.isPlaying = true;
        q.durationSec = 0;

        let videoImage = null;
        if (isVideo && videoActor) {
            const appsink = Gst.ElementFactory.make('appsink', null);
            if (appsink && typeof St.ImageContent === 'function') {
                appsink.set_property('emit-signals', false);
                appsink.set_property('drop', true);
                appsink.set_property('max-buffers', 1);
                try {
                    const caps = Gst.Caps.from_string('video/x-raw,format=RGBA');
                    appsink.set_property('caps', caps);
                } catch (_) {}
                playbin.set_property('video-sink', appsink);
                q.videoSink = appsink;
                videoImage = new St.ImageContent({ preferred_width: 640, preferred_height: 360 });
                videoActor.set_content(videoImage);
            }
        }

        playbin.set_state(Gst.State.PLAYING);
        q.mediaTickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 33, () => {
            if (_ql !== q || q._closing || !q.playbin) {
                q.mediaTickId = 0;
                return GLib.SOURCE_REMOVE;
            }
            try {
                const [okD, durNs] = q.playbin.query_duration(Gst.Format.TIME);
                const [okP, posNs] = q.playbin.query_position(Gst.Format.TIME);
                const durS = okD && durNs > 0 ? durNs / Gst.SECOND : q.durationSec;
                const posS = okP && posNs >= 0 ? posNs / Gst.SECOND : 0;
                mediaBar?.updateProgress(posS, durS);
                if (metaLabel && durS > 0 && !metaLabel._durSet) {
                    metaLabel._durSet = true;
                    metaLabel.text = `${t('ql_time', 'Час')}: ${_formatTime(durS)}`;
                }
                if (durS > 0 && posS >= durS - 0.12 && q.isPlaying) {
                    q.isPlaying = false;
                    q.playbin.set_state(Gst.State.PAUSED);
                    mediaBar?.setPlayingUI(false);
                }
            } catch (_) {}

            if (q.videoSink && videoImage) {
                try {
                    const sample = q.videoSink.try_pull_sample(0);
                    if (sample) {
                        const buf = sample.get_buffer();
                        const caps = sample.get_caps();
                        const st = caps?.get_structure(0);
                        const [, vw] = st.get_int('width');
                        const [, vh] = st.get_int('height');
                        const [okM, mapInfo] = buf.map(Gst.MapFlags.READ);
                        if (okM && vw > 0 && vh > 0) {
                            if (videoImage._vw !== vw || videoImage._vh !== vh) {
                                videoImage._vw = vw;
                                videoImage._vh = vh;
                                try {
                                    videoImage.preferred_width = vw;
                                    videoImage.preferred_height = vh;
                                } catch (_) {}
                            }
                            const parent = videoActor.get_parent();
                            if (parent && parent.width > 10 && parent.height > 10) {
                                const scale = Math.min(parent.width / vw, parent.height / vh);
                                const fw = Math.max(1, Math.round(vw * scale));
                                const fh = Math.max(1, Math.round(vh * scale));
                                if (Math.abs(videoActor.width - fw) > 1 || Math.abs(videoActor.height - fh) > 1) {
                                    videoActor.set_size(fw, fh);
                                }
                            }
                            const bytes = GLib.Bytes.new(mapInfo.data);
                            if (videoImage.set_bytes.length >= 6) {
                                const coglCtx = global.stage?.context?.get_backend?.()?.get_cogl_context?.()
                                    ?? Clutter.get_default_backend?.()?.get_cogl_context?.();
                                videoImage.set_bytes(
                                    coglCtx,
                                    bytes,
                                    Cogl.PixelFormat.RGBA_8888,
                                    vw, vh, vw * 4
                                );
                            } else {
                                videoImage.set_bytes(
                                    bytes,
                                    Cogl.PixelFormat.RGBA_8888,
                                    vw, vh, vw * 4
                                );
                            }
                            videoActor.queue_redraw();
                            buf.unmap(mapInfo);
                        }
                    }
                } catch (_) {}
            }
            return GLib.SOURCE_CONTINUE;
        });
    } catch (e) {
        console.warn(`[tahoe-ql] playback error: ${e}`);
    }
}

function _buildWindow(uri, originRect, skipZoom = false) {
    const monitor = Main.layoutManager.primaryMonitor;
    if (!monitor) return;

    const file = Gio.File.new_for_uri(uri);
    const path = file.get_path() || uri;
    let info;
    try {
        info = file.query_info(
            'standard::name,standard::display-name,standard::size,standard::type,standard::content-type,standard::icon,time::modified',
            Gio.FileQueryInfoFlags.NONE, null
        );
    } catch (e) {
        console.warn(`[tahoe-ql] query_info failed for ${uri}: ${e}`);
        return;
    }

    const { kind, ext } = _classifyFile(file, info);
    const displayName = info.get_display_name() || file.get_basename() || 'Preview';
    const sizeBytes = info.get_size();
    const modUnix = info.get_attribute_uint64('time::modified');
    const mime = info.get_content_type() || 'application/octet-stream';
    const defaultApp = Gio.AppInfo.get_default_for_type(mime, false);
    const appName = defaultApp ? defaultApp.get_name() : '';

    const isCompact = (kind === 'folder' || kind === 'generic' || kind === 'archive' || kind === 'desktop');
    let winW = isCompact ? 580 : (kind === 'audio' ? 620 : 780);
    let winH = kind === 'archive' ? 335 : (isCompact ? 275 : (kind === 'audio' ? 265 : 540));
    if (kind === 'text' || kind === 'pdf') {
        winW = 740;
        winH = 580;
    }
    winW = Math.min(winW, monitor.width - 80);
    winH = Math.min(winH, monitor.height - 100);
    const winX = Math.round(monitor.x + (monitor.width - winW) / 2);
    const winY = Math.round(monitor.y + (monitor.height - winH) / 2);

    const overlay = new Clutter.Actor({
        reactive: true,
        x: monitor.x,
        y: monitor.y,
        width: monitor.width,
        height: monitor.height,
    });
    overlay.set_name('mac-quicklook-overlay');

    const animGroup = new Clutter.Actor({
        x: winX - monitor.x,
        y: winY - monitor.y,
        width: winW,
        height: winH,
        reactive: false,
    });
    animGroup.set_pivot_point(0.5, 0.5);
    overlay.add_child(animGroup);

    const stack = _cachedStack ?? _makeGlassStack(monitor, false);
    _cachedStack = null;
    if (stack) {
        animGroup.add_child(stack.bgActor);
        stack.bgActor.opacity = 255;
        stack.bgActor.visible = true;
    }

    const hbStack = _cachedHbStack ?? _makeGlassStack(monitor, true);
    _cachedHbStack = null;
    if (hbStack) {
        animGroup.add_child(hbStack.bgActor);
        hbStack.bgActor.opacity = 255;
        hbStack.bgActor.visible = true;
    }

    const win = new St.BoxLayout({
        orientation: Clutter.Orientation.VERTICAL,
        reactive: true,
        can_focus: true,
        x: 0,
        y: 0,
        width: winW,
        height: winH,
        clip_to_allocation: true,
        style: `background-color: rgba(16, 17, 22, 0.14); border: 1px solid rgba(255, 255, 255, 0.22); border-radius: ${QL_RADIUS}px; box-shadow: none;`,
    });
    animGroup.add_child(win);

    Main.layoutManager.uiGroup.add_child(overlay);
    try {
        Main.layoutManager.uiGroup.set_child_above_sibling(overlay, null);
    } catch (_) {}

    const originCx = originRect ? (originRect.x + originRect.w / 2) : (monitor.x + monitor.width / 2);
    const originCy = originRect ? (originRect.y + originRect.h / 2) : (monitor.y + monitor.height / 2);

    const q = {
        overlay,
        animGroup,
        win,
        stack,
        hbStack,
        hbActors: [],
        _animating: !skipZoom,
        _skipZoom: skipZoom,
        uri,
        path,
        kind,
        expanded: false,
        baseW: winW,
        baseH: winH,
        originCx,
        originCy,
        dragging: false,
        _closing: false,
        tickId: 0,
        stageKeyId: 0,
        dragMotionId: 0,
        dragReleaseId: 0,
        mediaTickId: 0,
        playbin: null,
        videoSink: null,
        isPlaying: false,
        durationSec: 0,
        siblings: null,
        siblingIdx: -1,
    };
    _ql = q;

    // Load parent folder siblings asynchronously for Left/Right navigation
    try {
        const parent = file.get_parent();
        if (parent) {
            const showHidden = (file.get_basename() || '').startsWith('.');
            parent.enumerate_children_async(
                'standard::name,standard::display-name',
                Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_LOW,
                null,
                (_p, res) => {
                    try {
                        const en = parent.enumerate_children_finish(res);
                        const list = [];
                        let fi;
                        while ((fi = en.next_file(null)) !== null) {
                            const n = fi.get_name();
                            if (!n || (!showHidden && n.startsWith('.'))) continue;
                            list.push(parent.get_child(n).get_uri());
                        }
                        en.close(null);
                        list.sort((a, b) => a.localeCompare(b));
                        if (_ql === q && !q._closing) {
                            q.siblings = list;
                            q.siblingIdx = list.indexOf(uri);
                        }
                    } catch (_) {}
                }
            );
        }
    } catch (_) {}

    // Header Bar
    const header = new St.BoxLayout({
        orientation: Clutter.Orientation.HORIZONTAL,
        width: winW,
        x_expand: true,
        reactive: true,
        clip_to_allocation: true,
        style: 'padding: 8px 10px 6px 12px; spacing: 8px;',
    });

    // Global-style macOS traffic lights (Close + Fullscreen only, no glass shader)
    const tlBox = new St.BoxLayout({
        orientation: Clutter.Orientation.HORIZONTAL,
        reactive: true,
        track_hover: true,
        y_align: Clutter.ActorAlign.CENTER,
        style: 'spacing: 8px; padding-right: 2px;',
    });
    const mkTrafficLight = (colorHex, glyphChar, glyphColor, cb) => {
        const glyph = new St.Label({
            text: glyphChar,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            opacity: 0,
            style: `color: ${glyphColor}; font-size: 10px; font-weight: 900; line-height: 10px;`,
        });
        const btn = new St.Button({
            reactive: true,
            track_hover: true,
            can_focus: true,
            width: 14,
            height: 14,
            y_align: Clutter.ActorAlign.CENTER,
            style: `background-color: ${colorHex}; border-radius: 9999px; border: 1px solid rgba(0, 0, 0, 0.24); padding: 0;`,
            child: glyph,
        });
        btn.connect('clicked', cb);
        btn._glyph = glyph;
        return btn;
    };
    const tlClose = mkTrafficLight('#ff5f57', '×', 'rgba(77, 0, 0, 0.85)', () => closeQuickLook(false));
    const tlExpand = mkTrafficLight('#28c840', '⤢', 'rgba(0, 66, 16, 0.85)', () => {
        q.expanded = !q.expanded;
        const tw = q.expanded ? Math.round(monitor.width * 0.86) : q.baseW;
        const th = q.expanded ? Math.round(monitor.height * 0.84) : q.baseH;
        const tx = Math.round((monitor.width - tw) / 2);
        const ty = Math.round((monitor.height - th) / 2);
        header.width = tw;
        q.animGroup.remove_all_transitions();
        q.win.remove_all_transitions();
        q.animGroup.ease({
            x: tx, y: ty, width: tw, height: th,
            duration: 240,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
        q.win.ease({
            width: tw, height: th,
            duration: 240,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
    });
    const syncTlHover = () => {
        const op = (tlBox.hover || tlClose.hover || tlExpand.hover) ? 255 : 0;
        tlClose._glyph.opacity = op;
        tlExpand._glyph.opacity = op;
    };
    tlBox.connect('notify::hover', syncTlHover);
    tlClose.connect('notify::hover', syncTlHover);
    tlExpand.connect('notify::hover', syncTlHover);
    tlBox.add_child(tlClose);
    tlBox.add_child(tlExpand);
    header.add_child(tlBox);

    const mkCircleBtn = (iconName, cb) => {
        const b = new St.Button({
            style_class: 'mac-tahoe-hb-btn',
            reactive: true,
            track_hover: true,
            can_focus: true,
            width: 28,
            height: 28,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({ gicon: _qlGicon(iconName), icon_size: 14 }),
        });
        b.connect('clicked', cb);
        return b;
    };

    const titleLbl = new St.Label({
        text: isCompact ? '' : displayName,
        width: 0,
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
        style: 'color: #ffffff; font-size: 13px; font-weight: 600; padding-left: 6px;',
    });
    titleLbl.clutter_text.set_ellipsize(Pango.EllipsizeMode.MIDDLE);
    header.add_child(titleLbl);

    const shareBtn = mkCircleBtn('ql-share', () => {
        try {
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, q.path);
            shareBtn.style = 'background-color: rgba(52, 199, 89, 0.45); border-radius: 9999px; padding: 0;';
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 900, () => {
                if (_ql === q && !q._closing)
                    shareBtn.style = null;
                return GLib.SOURCE_REMOVE;
            });
        } catch (_) {}
    });
    header.add_child(shareBtn);

    if (kind !== 'folder' && appName) {
        const openText = `${t('ql_open_with', 'Відкрити у')} ${appName}`;
        const openPill = new St.Button({
            style_class: 'mac-tahoe-hb-pill',
            reactive: true,
            can_focus: true,
            height: 28,
            y_align: Clutter.ActorAlign.CENTER,
            label: openText,
            style: 'max-width: 190px; padding: 0 14px !important; background-color: rgba(28, 28, 32, 0.46); border: 1px solid rgba(255, 255, 255, 0.16); border-radius: 9999px;',
        });
        try { openPill.get_child()?.clutter_text?.set_ellipsize(Pango.EllipsizeMode.END); } catch (_) {}
        q.hbActors.push(openPill);
        openPill.connect('clicked', () => {
            try {
                if (kind === 'desktop') {
                    const appInfo = Gio.DesktopAppInfo.new_from_filename(path);
                    appInfo?.launch([], null);
                } else {
                    Gio.AppInfo.launch_default_for_uri(uri, null);
                }
            } catch (_) {}
            closeQuickLook(false);
        });
        header.add_child(openPill);
    }

    win.add_child(header);

    // Drag support on header
    header.connect('button-press-event', (_a, event) => {
        if (event.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
        const target = global.stage.get_event_actor(event);
        if (target && target !== header && target !== titleLbl)
            return Clutter.EVENT_PROPAGATE;
        const [sx, sy] = event.get_coords();
        q.dragging = true;
        const startX = q.animGroup.x;
        const startY = q.animGroup.y;
        q.dragMotionId = global.stage.connect('motion-event', (_st, ev) => {
            if (!q.dragging || _ql !== q) return Clutter.EVENT_PROPAGATE;
            const [cx, cy] = ev.get_coords();
            q.animGroup.x = Math.max(0, Math.min(monitor.width - q.win.width, Math.round(startX + cx - sx)));
            q.animGroup.y = Math.max(32, Math.min(monitor.height - q.win.height, Math.round(startY + cy - sy)));
            return Clutter.EVENT_PROPAGATE;
        });
        q.dragReleaseId = global.stage.connect('button-release-event', () => {
            q.dragging = false;
            if (q.dragMotionId) { try { global.stage.disconnect(q.dragMotionId); } catch (_) {} q.dragMotionId = 0; }
            if (q.dragReleaseId) { try { global.stage.disconnect(q.dragReleaseId); } catch (_) {} q.dragReleaseId = 0; }
            return Clutter.EVENT_PROPAGATE;
        });
        return Clutter.EVENT_STOP;
    });

    // Body by file type
    const body = new St.BoxLayout({
        orientation: Clutter.Orientation.VERTICAL,
        x_expand: true,
        y_expand: true,
        style: 'padding: 2px 6px 6px 6px;',
    });
    win.add_child(body);

    if (kind === 'audio' || kind === 'video') {
        const volRow = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            x_align: Clutter.ActorAlign.END,
            style: 'padding: 0 0 4px 0;',
        });
        const volPill = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            reactive: true,
            height: 30,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'padding: 0 12px !important; spacing: 10px; background-color: rgba(28, 28, 32, 0.72); border: 1px solid rgba(255, 255, 255, 0.16); border-radius: 9999px;',
        });
        const volW = 104;
        const volTrack = new St.Widget({
            reactive: true,
            width: volW,
            height: 18,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const volBg = new St.Widget({
            width: volW, height: 4, y: 7,
            style: 'background-color: rgba(255,255,255,0.28); border-radius: 9999px;',
        });
        const volFill = new St.Widget({
            width: Math.round(volW * 0.85), height: 4, y: 7,
            style: 'background-color: rgba(255,255,255,0.92); border-radius: 9999px;',
        });
        const volKnob = new St.Widget({
            width: 12, height: 12, y: 3, x: Math.round(volW * 0.85) - 6,
            style: 'background-color: #ffffff; border-radius: 9999px; box-shadow: 0 1px 4px rgba(0,0,0,0.4);',
        });
        volTrack.add_child(volBg);
        volTrack.add_child(volFill);
        volTrack.add_child(volKnob);
        const setVolFromX = (ex) => {
            const [tx] = volTrack.get_transformed_position();
            const frac = Math.max(0, Math.min(1, (ex - tx) / volW));
            volFill.width = Math.round(volW * frac);
            volKnob.x = Math.max(0, Math.min(volW - 12, Math.round(volW * frac - 6)));
            try { q.playbin?.set_property('volume', frac); } catch (_) {}
        };
        volTrack.connect('button-press-event', (_a, ev) => {
            setVolFromX(ev.get_coords()[0]);
            return Clutter.EVENT_STOP;
        });
        volTrack.connect('motion-event', (_a, ev) => {
            if (ev.get_state() & Clutter.ModifierType.BUTTON1_MASK)
                setVolFromX(ev.get_coords()[0]);
            return Clutter.EVENT_PROPAGATE;
        });
        volPill.add_child(volTrack);
        volPill.add_child(new St.Icon({
            gicon: _qlGicon('ql-volume'),
            icon_size: 14,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        volRow.add_child(volPill);
        body.add_child(volRow);
    }

    if (kind === 'folder' || kind === 'generic' || kind === 'archive' || kind === 'desktop') {
        const split = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'spacing: 28px; padding: 0 18px;',
        });
        let gicon = null;
        let iconW = 148, iconH = 148;
        if (kind === 'folder') {
            gicon = _qlGicon('ql-folder');
            iconW = 176;
            iconH = 148;
        } else if (kind === 'desktop') {
            try {
                const dinfo = Gio.DesktopAppInfo.new_from_filename(path);
                gicon = dinfo?.get_icon() ?? info.get_icon();
            } catch (_) {
                gicon = info.get_icon();
            }
        } else if (kind === 'archive') {
            gicon = _makeBadgeIcon(ext, 'archive');
            iconW = 132;
            iconH = 164;
        } else {
            const isPkg = ['ipa', 'deb', 'rpm', 'appimage', 'apk', 'dmg', 'pkg', 'exe'].includes(ext);
            gicon = _makeBadgeIcon(ext, isPkg ? 'install' : 'archive');
            iconW = 132;
            iconH = 164;
        }
        let bigIcon;
        const iconFile = gicon?.get_file?.();
        if (iconFile) {
            const iUri = iconFile.get_uri().replace(/"/g, '%22');
            bigIcon = new St.Bin({
                width: iconW,
                height: iconH,
                y_align: Clutter.ActorAlign.CENTER,
                style: `background-image: url("${iUri}"); background-size: contain; background-position: center; background-repeat: no-repeat;`,
            });
        } else {
            bigIcon = new St.Icon({
                gicon,
                icon_size: 148,
                y_align: Clutter.ActorAlign.CENTER,
            });
        }
        split.add_child(bigIcon);

        const metaCol = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'spacing: 6px;',
        });
        let titleText = displayName;
        if (kind === 'desktop') {
            try {
                const dinfo = Gio.DesktopAppInfo.new_from_filename(path);
                if (dinfo?.get_name()) titleText = dinfo.get_name();
            } catch (_) {}
        }
        const nameLbl = new St.Label({
            text: titleText,
            style: 'color: #ffffff; font-size: 20px; font-weight: 700;',
        });
        nameLbl.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        const subLbl = new St.Label({
            text: kind === 'folder' ? t('ql_calculating', 'Підрахунок...') : _formatBytes(sizeBytes),
            style: 'color: rgba(255, 255, 255, 0.72); font-size: 13px; font-weight: 500;',
        });
        const modLbl = new St.Label({
            text: modUnix ? `${t('ql_last_modified', 'Змінено')}: ${_formatDate(modUnix)}` : '',
            style: 'color: rgba(255, 255, 255, 0.56); font-size: 12px;',
        });
        metaCol.add_child(nameLbl);
        metaCol.add_child(subLbl);
        metaCol.add_child(modLbl);
        split.add_child(metaCol);
        body.add_child(split);

        if (kind === 'folder') {
            try {
                const proc = Gio.Subprocess.new(['du', '-sb', path], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
                proc.communicate_utf8_async(null, null, (_p, res) => {
                    try {
                        const [, stdout] = proc.communicate_utf8_finish(res);
                        if (_ql !== q || q._closing) return;
                        const totalB = parseInt((stdout || '').trim().split(/\s+/)[0], 10);
                        let itemCount = 0;
                        try {
                            const en = file.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
                            while (en.next_file(null)) itemCount++;
                            en.close(null);
                        } catch (_) {}
                        subLbl.text = `${isFinite(totalB) ? _formatBytes(totalB) : '—'}, ${itemCount} items`;
                    } catch (_) {}
                });
            } catch (_) {}
        }
    } else if (kind === 'image') {
        const safeUri = file.get_uri().replace(/"/g, '%22');
        const imgBox = new St.Bin({
            x_expand: true,
            y_expand: true,
            style: `border-radius: 12px; background-image: url("${safeUri}"); background-size: contain; background-position: center; background-repeat: no-repeat;`,
        });
        body.add_child(imgBox);
    } else if (kind === 'audio') {
        const topSplit = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'spacing: 28px; padding: 0 22px;',
        });
        topSplit.add_child(new St.Icon({
            gicon: _qlGicon('ql-audio-note'),
            icon_size: 142,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        const timeLbl = new St.Label({
            text: `${t('ql_time', 'Час')}: --:--`,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'color: rgba(255, 255, 255, 0.88); font-size: 15px; font-weight: 500;',
        });
        topSplit.add_child(timeLbl);
        body.add_child(topSplit);

        const mediaBar = _buildMediaBar(q, false);
        body.add_child(mediaBar.bar);
        _startMediaPlayback(q, uri, false, null, mediaBar, timeLbl);
    } else if (kind === 'video') {
        const videoBox = new St.Bin({
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.FILL,
            clip_to_allocation: true,
            style: 'border-radius: 10px;',
        });
        const videoActor = new Clutter.Actor({
            width: 320,
            height: 180,
            x_expand: false,
            y_expand: false,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            content_gravity: Clutter.ContentGravity.RESIZE_ASPECT,
        });
        videoBox.set_child(videoActor);
        body.add_child(videoBox);

        const mediaBar = _buildMediaBar(q, true);
        const barWrap = new St.Bin({
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            style: 'padding: 8px 6px 2px 6px;',
            child: mediaBar.bar,
        });
        body.add_child(barWrap);
        _startMediaPlayback(q, uri, true, videoActor, mediaBar, null);
    } else if (kind === 'text') {
        const frame = new St.ScrollView({
            x_expand: true,
            y_expand: true,
            style: 'background-color: rgba(20, 21, 24, 0.88); border-radius: 12px; padding: 14px; border: 1px solid rgba(255,255,255,0.08);',
        });
        const txtBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        const txtLbl = new St.Label({
            text: 'Loading...',
            x_expand: true,
            style: 'color: #e6e7ea; font-family: monospace; font-size: 12.5px;',
        });
        txtLbl.clutter_text.set_line_wrap(true);
        txtLbl.clutter_text.set_selectable(true);
        txtBox.add_child(txtLbl);
        frame.add_child(txtBox);
        body.add_child(frame);

        file.load_contents_async(null, (_f, res) => {
            try {
                const [ok, bytes] = file.load_contents_finish(res);
                if (!ok || _ql !== q || q._closing) return;
                const slice = bytes.length > 65536 ? bytes.slice(0, 65536) : bytes;
                let str = new TextDecoder('utf-8', { fatal: false }).decode(slice);
                if (bytes.length > 65536) str += '\n\n… (truncated preview)';
                txtLbl.text = str;
            } catch (e) {
                txtLbl.text = `Error: ${e.message}`;
            }
        });
    } else if (kind === 'pdf') {
        const frame = new St.ScrollView({
            x_expand: true,
            y_expand: true,
            style: 'background-color: rgba(20, 21, 24, 0.55); border-radius: 12px; padding: 10px;',
        });
        const pagesBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            style: 'spacing: 10px;',
        });
        pagesBox.add_child(new St.Label({ text: 'Rendering PDF...', style: 'color: #fff;' }));
        frame.add_child(pagesBox);
        body.add_child(frame);

        const prefix = `/tmp/mac-ql-pdf-${Date.now()}`;
        try {
            const proc = Gio.Subprocess.new(
                ['pdftoppm', '-png', '-r', '140', '-f', '1', '-l', '3', path, prefix],
                Gio.SubprocessFlags.NONE
            );
            proc.wait_async(null, (_p, res) => {
                try {
                    proc.wait_finish(res);
                    if (_ql !== q || q._closing) return;
                    pagesBox.destroy_all_children();
                    for (let i = 1; i <= 3; i++) {
                        const imgPath = `${prefix}-${i}.png`;
                        if (!GLib.file_test(imgPath, GLib.FileTest.EXISTS)) continue;
                        const pb = GdkPixbuf.Pixbuf.new_from_file_at_scale(imgPath, winW - 60, -1, true);
                        const pageUri = Gio.File.new_for_path(imgPath).get_uri().replace(/"/g, '%22');
                        pagesBox.add_child(new St.Bin({
                            width: pb.get_width(),
                            height: pb.get_height(),
                            x_align: Clutter.ActorAlign.CENTER,
                            style: `border-radius: 8px; background-image: url("${pageUri}"); background-size: contain; background-repeat: no-repeat;`,
                        }));
                    }
                } catch (_) {}
            });
        } catch (_) {}
    }

    // Click outside QuickLook window closes it immediately
    overlay.connect('button-press-event', (_ov, ev) => {
        if (_ql !== q || q._closing) return Clutter.EVENT_PROPAGATE;
        const [ex, ey] = ev.get_coords();
        const [wx, wy] = win.get_transformed_position();
        const [ww, wh] = win.get_transformed_size();
        if (ex < wx || ex > wx + ww || ey < wy || ey > wy + wh) {
            closeQuickLook(false);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    });
    try {
        q.modalGrab = Main.pushModal(overlay, { actionMode: Shell.ActionMode.POPUP });
    } catch (_) {
        q.modalGrab = null;
    }
    try { win.grab_key_focus(); } catch (_) {}

    // Keyboard close (Space/Escape) & sibling navigation (Left/Right)
    q.stageKeyId = global.stage.connect('key-press-event', (_st, ev) => {
        if (_ql !== q || q._closing) return Clutter.EVENT_PROPAGATE;
        if (ev.get_flags() & Clutter.EventFlags.REPEAT) return Clutter.EVENT_STOP;
        const sym = ev.get_key_symbol();
        if (sym === Clutter.KEY_Escape || sym === Clutter.KEY_space) {
            if (sym === Clutter.KEY_space && (Date.now() - _lastQlToggleMs) < 400)
                return Clutter.EVENT_STOP;
            closeQuickLook(false);
            return Clutter.EVENT_STOP;
        }
        if ((sym === Clutter.KEY_Left || sym === Clutter.KEY_Right) && q.siblings?.length > 1) {
            const delta = sym === Clutter.KEY_Right ? 1 : -1;
            const nextIdx = (q.siblingIdx + delta + q.siblings.length) % q.siblings.length;
            const nextUri = q.siblings[nextIdx];
            const savedSiblings = q.siblings;
            const savedOrigin = { x: q.originCx - 24, y: q.originCy - 24, w: 48, h: 48 };
            showQuickLook(nextUri, savedOrigin, false, true);
            if (_ql) {
                _ql.siblings = savedSiblings;
                _ql.siblingIdx = nextIdx;
            }
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    });

    // Populate glass shaders ONCE synchronously before starting GPU zoom animation
    try { win.get_allocation_box(); } catch (_) {}
    _syncQlGlass(q, true);
    _syncHbGlass(q, true);

    // Zoom-in from file position animation (or instant fade when stepping Left/Right)
    if (q._skipZoom) {
        animGroup.set_pivot_point(0.5, 0.5);
        animGroup.set_scale(1.0, 1.0);
        animGroup.translation_x = 0;
        animGroup.translation_y = 0;
        animGroup.opacity = 255;
        q._animating = false;
    } else {
        const startDx = originCx - (winX + winW / 2);
        const startDy = originCy - (winY + winH / 2);
        animGroup.set_pivot_point(0.5, 0.5);
        animGroup.set_scale(0.16, 0.16);
        animGroup.translation_x = startDx;
        animGroup.translation_y = startDy;
        animGroup.opacity = 0;

        animGroup.ease({
            scale_x: 1.0,
            scale_y: 1.0,
            translation_x: 0,
            translation_y: 0,
            opacity: 255,
            duration: 220,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                if (_ql === q && !q._closing)
                    q._animating = false;
            },
        });
    }

    // BEFORE_REDRAW glass sync tick (skips heavy work while zooming)
    const tick = () => {
        q.tickId = 0;
        if (_ql !== q || !q.overlay?.mapped)
            return GLib.SOURCE_REMOVE;
        if (!q._animating) {
            _syncQlGlass(q, false);
            _syncHbGlass(q, false);
        }
        try {
            q.tickId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, tick);
        } catch (_) {
            q.tickId = 0;
        }
        return GLib.SOURCE_REMOVE;
    };
    try {
        q.tickId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, tick);
    } catch (_) {}
}

export function showQuickLook(uri, originRect = null, closeIfAlreadyVisible = true, skipZoom = false) {
    if (!uri) return;
    if (!skipZoom && (Date.now() - _lastQlToggleMs) < 400) return;
    if (_ql && !_ql._closing) {
        if (closeIfAlreadyVisible && _ql.uri === uri) {
            closeQuickLook(false);
            return;
        }
        closeQuickLook(true);
    }
    _lastQlToggleMs = Date.now();
    if (!originRect) {
        const [px, py] = global.get_pointer();
        originRect = { x: px - 24, y: py - 24, w: 48, h: 48 };
    }
    _buildWindow(uri, originRect, skipZoom);
}

export function prewarmQuickLook() {
    if (_ql || !_lgReady)
        return;
    const monitor = Main.layoutManager.primaryMonitor;
    if (!monitor) return;
    try {
        if (!_cachedStack) _cachedStack = _makeGlassStack(monitor, false);
        if (!_cachedHbStack) _cachedHbStack = _makeGlassStack(monitor, true);
    } catch (_) {}
}

export function enable() {
    if (_dbusId) return;
    _loadQlStyling();
    try {
        const confPath = GLib.build_filenamev([GLib.get_user_config_dir(), 'mac-styling', 'styling.json']);
        _qlStylingMonitor = Gio.File.new_for_path(confPath).monitor_file(Gio.FileMonitorFlags.NONE, null);
        _qlStylingMonitor.connect('changed', () => {
            _loadQlStyling();
            if (_ql?.stack) _ql.stack._lastExtraH = null;
        });
    } catch (_) {}

    const impl = {
        ShowFile(uri, _xid, closeIfVisible) {
            showQuickLook(uri, null, closeIfVisible);
        },
        ShowFileAt(uri, x, y, w, h, closeIfVisible) {
            const rect = (w > 0 && h > 0) ? { x, y, w, h } : null;
            showQuickLook(uri, rect, closeIfVisible);
        },
        ShowFileInWindow(uri, rx, ry, rw, rh, closeIfVisible) {
            let rect = null;
            if (rw > 0 && rh > 0) {
                try {
                    const fw = global.display.get_focus_window()?.get_frame_rect();
                    if (fw)
                        rect = { x: Math.round(fw.x + rx), y: Math.round(fw.y + ry), w: Math.round(rw), h: Math.round(rh) };
                } catch (_) {}
            }
            showQuickLook(uri, rect, closeIfVisible);
        },
        Close() {
            closeQuickLook(false);
        },
    };
    _dbusImpl = Gio.DBusExportedObject.wrapJSObject(_QL_DBUS_IFACE, impl);
    _dbusImpl.export(Gio.DBus.session, '/org/gnome/NautilusPreviewer');
    _dbusId = Gio.bus_own_name(
        Gio.BusType.SESSION,
        'org.gnome.NautilusPreviewer',
        Gio.BusNameOwnerFlags.REPLACE | Gio.BusNameOwnerFlags.ALLOW_REPLACEMENT,
        null, null, null
    );

    globalThis._macQuickLook = {
        showFile: showQuickLook,
        close: closeQuickLook,
        prewarm: prewarmQuickLook,
        isOpen: () => !!_ql && !_ql._closing,
    };

    GLib.timeout_add(GLib.PRIORITY_LOW, 2500, () => {
        prewarmQuickLook();
        return GLib.SOURCE_REMOVE;
    });
}

export function disable() {
    closeQuickLook(true);
    if (_cachedStack) {
        try {
            _cachedStack.effect?.cleanup?.();
            _cachedStack.uiSampler?.destroy?.();
            _cachedStack.wcm?.destroy?.();
            _cachedStack.bgActor?.destroy?.();
        } catch (_) {}
        _cachedStack = null;
    }
    if (_cachedHbStack) {
        try {
            _cachedHbStack.effect?.cleanup?.();
            _cachedHbStack.uiSampler?.destroy?.();
            _cachedHbStack.wcm?.destroy?.();
            _cachedHbStack.bgActor?.destroy?.();
        } catch (_) {}
        _cachedHbStack = null;
    }
    if (_qlStylingMonitor) {
        try { _qlStylingMonitor.cancel(); } catch (_) {}
        _qlStylingMonitor = null;
    }
    if (_dbusImpl) {
        try { _dbusImpl.unexport(); } catch (_) {}
        _dbusImpl = null;
    }
    if (_dbusId) {
        try { Gio.bus_unown_name(_dbusId); } catch (_) {}
        _dbusId = 0;
    }
    delete globalThis._macQuickLook;
}
