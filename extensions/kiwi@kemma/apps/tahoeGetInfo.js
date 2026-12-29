import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { t } from './mac_i18n.js';

const _LG_UUID = 'liquid-glass@thinkingcoding1231.gmail.com';
const _KIWI_DIR = GLib.path_get_dirname(GLib.path_get_dirname(
    Gio.File.new_for_uri(import.meta.url).get_path()));
const _ICON_DIR = `${_KIWI_DIR}/icons/quicklook`;
const SHADER_PADDING = 20;
const GI_RADIUS = 18;

let LiquidEffect = null;
let UnpickableActor = null;
let UILayerSampler = null;
let WindowCloneManager = null;
let setClipIfChanged = null;
let ensureGlassAllocated = null;
let syncGlassCaptureClip = null;
let queueGlassRedraw = null;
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
        glassRefreshDue = ut.glassRefreshDue ?? null;
        glassRefreshDone = ut.glassRefreshDone ?? null;
        _lgReady = !!(LiquidEffect && UnpickableActor && UILayerSampler && WindowCloneManager);
    }).catch(() => {});
}

const _GI_DBUS_IFACE = `
<node>
  <interface name="org.macw1y.GetInfo">
    <method name="ShowInfo">
      <arg type="s" direction="in" name="uri"/>
    </method>
    <method name="Close"/>
  </interface>
</node>`;

let _gi = null;
let _dbusId = 0;
let _dbusImpl = null;

function _formatBytes(bytes) {
    if (!(bytes >= 0)) return '—';
    if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2).replace('.', ',')} GB`;
    if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1).replace('.', ',')} MB`;
    if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`;
    return `${bytes} B`;
}

function _formatDate(unixSec) {
    if (!unixSec) return '—';
    try {
        return GLib.DateTime.new_from_unix_local(unixSec).format('%e %b %Y at %H:%M:%S').trim();
    } catch (_) {
        return '—';
    }
}

function _formatMode(mode) {
    if (!(mode >= 0)) return '—';
    const perms = mode & 0o777;
    const ch = (b, c) => (perms & b) ? c : '-';
    return `${ch(0o400,'r')}${ch(0o200,'w')}${ch(0o100,'x')}${ch(0o040,'r')}${ch(0o020,'w')}${ch(0o010,'x')}${ch(0o004,'r')}${ch(0o002,'w')}${ch(0o001,'x')}`;
}

function _readStyling() {
    let blur = 18, tint = 34;
    try {
        const p = GLib.build_filenamev([GLib.get_user_config_dir(), 'mac-styling', 'styling.json']);
        const [ok, bytes] = GLib.file_get_contents(p);
        if (ok) {
            const d = JSON.parse(new TextDecoder().decode(bytes));
            blur = Math.max(0, Math.min(50, d.spotlight_blur ?? d.cc_blur ?? 18));
            tint = Math.max(24, Math.min(100, d.spotlight_tint ?? d.cc_tint ?? 34));
        }
    } catch (_) {}
    return { blur, tint };
}

function _makeGlassStack(monitor) {
    if (!_lgReady) return null;
    const st = _readStyling();
    const bgActor = new UnpickableActor({ visible: true, opacity: 255 });
    bgActor.set_name('liquid-glass-bg-actor-getinfo');
    bgActor.set_pivot_point(0, 0);

    const liquidBox = new UnpickableActor();
    liquidBox.set_clip_to_allocation(true);
    bgActor.add_child(liquidBox);

    const dummy = new UnpickableActor();
    dummy.set_size(1, 1);
    dummy.set_opacity(0);
    liquidBox.add_child(dummy);

    const cloneContainer = new UnpickableActor();
    liquidBox.add_child(cloneContainer);

    let lgSettings = null;
    try { lgSettings = new Gio.Settings({ schema_id: _LG_UUID }); } catch (_) {}
    const extensionPath = _LG_BASE.replace(/^file:\/\//, '').replace(/\/dist$/, '');
    const effect = new LiquidEffect({ extensionPath, settings: lgSettings, owner: 'tahoe-getinfo' });
    effect.setPadding(SHADER_PADDING);
    if (typeof effect.setShapeType === 'function') effect.setShapeType(0.0);
    else if (typeof effect._setFloat === 'function') effect._setFloat('shape_type', 0.0);
    effect.setCornerRadius(GI_RADIUS);
    effect.setIsDock(false);
    effect.setMultiRegionMode(true);
    effect.setBlurRadius(st.blur);
    effect.setTintColor(0.05, 0.05, 0.07);
    effect.setTintStrength(st.tint / 100.0);
    effect.setBrightness(0.98);
    effect.setContrast(1.06);
    effect.setSaturation(1.10);
    effect.setSurfaceLightEnabled(true);
    try {
        effect._setFloat('surface_light_enabled', 1.0);
        effect._setFloat('rim_intensity', 0.11);
        effect._setFloat('rim_width', 5.0);
        effect._setFloat('rim_power', 5.5);
        effect._setFloat('displacement_scale', 0.02);
        effect._setFloat('edge_smoothing', 1.33);
    } catch (_) {}
    liquidBox.add_effect(effect);

    const wcm = new WindowCloneManager(liquidBox, cloneContainer, 'lg-getinfo');
    const uiSampler = new UILayerSampler(bgActor, liquidBox, [global.windowGroup, global.window_group], cloneContainer, 'getinfo', []);
    wcm.rebuildClones();
    uiSampler.rebindSelf();
    uiSampler.refresh();

    return { bgActor, liquidBox, cloneContainer, effect, wcm, uiSampler, _lastExtraH: null, _lastResW: 0, _lastResH: 0, _syncedOnce: false };
}

function _syncGiGlass(g, forceStatic = false) {
    const s = g?.stack;
    if (!s || !g?.win || !g?.overlay?.mapped) return;
    if (g._animating && !forceStatic) return;
    try {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor) return;
        const st = _readStyling();
        const bw = g.win.width, bh = g.win.height;
        const bx = monitor.x + g.animGroup.x;
        const by = monitor.y + g.animGroup.y;
        const bgX = -g.animGroup.x, bgY = -g.animGroup.y;
        if (s.bgActor.x !== bgX || s.bgActor.y !== bgY) s.bgActor.set_position(bgX, bgY);
        if (s._lastResW !== monitor.width || s._lastResH !== monitor.height) {
            s._lastResW = monitor.width;
            s._lastResH = monitor.height;
            s.liquidBox.set_position(0, 0);
            s.liquidBox.set_size(monitor.width, monitor.height);
            s.effect.setResolution?.(monitor.width, monitor.height);
        }
        const m = SHADER_PADDING;
        const rx = (bx - monitor.x) - m, ry = (by - monitor.y) - m;
        const rw = bw + m * 2, rh = bh + m * 2;
        setClipIfChanged?.(s.bgActor, rx - 24, ry - 24, rw + 48, rh + 48);
        const extraH = ((Math.round(bw) * 73856093) ^ (Math.round(bh) * 19349663) ^
            (Math.round(rx) * 83492791) ^ (Math.round(ry) * 2654435761)) | 0;
        if (s._lastExtraH !== extraH) {
            s._lastExtraH = extraH;
            s.effect.setCornerRadius?.(GI_RADIUS);
            s.effect.setGlassRegions?.([{ x: rx, y: ry, w: rw, h: rh, tintR: 0.05, tintG: 0.05, tintB: 0.07, baseStrength: st.tint / 100.0 }]);
        }
        ensureGlassAllocated?.(s.bgActor);
        if (!forceStatic && !g.dragging && s._syncedOnce && glassRefreshDue && !glassRefreshDue(s.bgActor, extraH))
            return;
        s._syncedOnce = true;
        s.wcm?.setOffset(-monitor.x, -monitor.y);
        syncGlassCaptureClip?.({ cloneContainer: s.cloneContainer, effect: s.effect, originX: monitor.x, originY: monitor.y, uiSampler: s.uiSampler, windowCloneManager: s.wcm });
        if (forceStatic || !g.dragging) {
            s.uiSampler?.refresh?.();
            s.uiSampler?.sync?.(monitor.x, monitor.y, monitor.width, monitor.height);
            s.wcm?.sync?.();
        }
        s.effect?.markBackdropDirty?.();
        queueGlassRedraw?.(s.liquidBox, s.bgActor);
        glassRefreshDone?.(s.bgActor, extraH);
    } catch (_) {}
}

function _destroyGi(g) {
    if (!g) return;
    if (g.tickId) { try { global.compositor.get_laters().remove(g.tickId); } catch (_) {} g.tickId = 0; }
    if (g.stageKeyId) { try { global.stage.disconnect(g.stageKeyId); } catch (_) {} g.stageKeyId = 0; }
    if (g.dragMotionId) { try { global.stage.disconnect(g.dragMotionId); } catch (_) {} g.dragMotionId = 0; }
    if (g.dragReleaseId) { try { global.stage.disconnect(g.dragReleaseId); } catch (_) {} g.dragReleaseId = 0; }
    if (g.stack) {
        try {
            g.stack.effect?.cleanup?.();
            g.stack.uiSampler?.destroy?.();
            g.stack.wcm?.destroy?.();
            g.stack.bgActor?.destroy?.();
        } catch (_) {}
    }
    try { g.overlay?.destroy?.(); } catch (_) {}
}

export function closeGetInfo(immediate = false) {
    const g = _gi;
    if (!g || g._closing) return;
    g._closing = true;
    _gi = null;
    if (immediate) { _destroyGi(g); return; }
    g._animating = true;
    g.animGroup.remove_all_transitions();
    g.animGroup.ease({
        scale_x: 0.9, scale_y: 0.9, opacity: 0,
        duration: 150, mode: Clutter.AnimationMode.EASE_IN_CUBIC,
        onComplete: () => _destroyGi(g),
    });
}

function _makeSection(title, rows) {
    const sec = new St.BoxLayout({
        orientation: Clutter.Orientation.VERTICAL,
        x_expand: true,
        style: 'border-top: 1px solid rgba(255, 255, 255, 0.12); padding: 8px 0 4px 0; spacing: 5px;',
    });
    let open = true;
    const hdrBtn = new St.Button({
        reactive: true,
        x_align: Clutter.ActorAlign.START,
        style: 'background-color: transparent; padding: 2px 0;',
    });
    const hdrLbl = new St.Label({
        text: `▾  ${title}`,
        style: 'color: rgba(255, 255, 255, 0.92); font-size: 12px; font-weight: 700;',
    });
    hdrBtn.set_child(hdrLbl);
    sec.add_child(hdrBtn);

    const body = new St.BoxLayout({
        orientation: Clutter.Orientation.VERTICAL,
        x_expand: true,
        style: 'spacing: 4px; padding-left: 12px;',
    });
    for (const [k, v] of rows) {
        const row = new St.BoxLayout({ orientation: Clutter.Orientation.HORIZONTAL, x_expand: true, style: 'spacing: 8px;' });
        const kl = new St.Label({
            text: `${k}:`,
            width: 82,
            style: 'color: rgba(255, 255, 255, 0.56); font-size: 11.5px;',
        });
        const vl = new St.Label({
            text: v || '—',
            x_expand: true,
            style: 'color: rgba(255, 255, 255, 0.90); font-size: 11.5px;',
        });
        vl.clutter_text.set_line_wrap(true);
        vl.clutter_text.set_selectable(true);
        row.add_child(kl);
        row.add_child(vl);
        body.add_child(row);
    }
    sec.add_child(body);
    hdrBtn.connect('clicked', () => {
        open = !open;
        body.visible = open;
        hdrLbl.text = `${open ? '▾' : '▸'}  ${title}`;
    });
    return sec;
}

export function showGetInfo(uri) {
    if (!uri) return;
    closeGetInfo(true);

    const monitor = Main.layoutManager.primaryMonitor;
    if (!monitor) return;

    const file = Gio.File.new_for_uri(uri);
    const path = file.get_path() || uri;
    let info;
    try {
        info = file.query_info(
            'standard::name,standard::display-name,standard::size,standard::type,standard::content-type,standard::icon,time::modified,time::created,unix::mode,owner::user,owner::group',
            Gio.FileQueryInfoFlags.NONE, null
        );
    } catch (_) {
        return;
    }

    const isDir = info.get_file_type() === Gio.FileType.DIRECTORY;
    const name = info.get_display_name() || file.get_basename() || 'Info';
    const sizeBytes = info.get_size();
    const mime = info.get_content_type() || 'application/octet-stream';
    const kindDesc = Gio.content_type_get_description(mime) || mime;
    const parentPath = file.get_parent()?.get_path() || '/';
    const modDate = _formatDate(info.get_attribute_uint64('time::modified'));
    const creDate = _formatDate(info.get_attribute_uint64('time::created'));
    const owner = info.get_attribute_string('owner::user') || '—';
    const modeStr = _formatMode(info.get_attribute_uint32('unix::mode'));
    const defApp = Gio.AppInfo.get_default_for_type(mime, false);

    const winW = 320, winH = 510;
    const winX = Math.round(monitor.x + (monitor.width - winW) / 2);
    const winY = Math.round(monitor.y + (monitor.height - winH) / 2);

    const overlay = new Clutter.Actor({ reactive: false, x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height });
    overlay.set_name('mac-getinfo-overlay');

    const animGroup = new Clutter.Actor({ x: winX - monitor.x, y: winY - monitor.y, width: winW, height: winH, reactive: false });
    animGroup.set_pivot_point(0.5, 0.5);
    overlay.add_child(animGroup);

    const stack = _makeGlassStack(monitor);
    if (stack) animGroup.add_child(stack.bgActor);

    const win = new St.BoxLayout({
        orientation: Clutter.Orientation.VERTICAL,
        reactive: true,
        can_focus: true,
        x: 0, y: 0, width: winW, height: winH,
        clip_to_allocation: true,
        style: `background-color: rgba(16, 17, 22, 0.16); border: 1px solid rgba(255, 255, 255, 0.22); border-radius: ${GI_RADIUS}px;`,
    });
    animGroup.add_child(win);
    Main.layoutManager.uiGroup.add_child(overlay);

    const g = { overlay, animGroup, win, stack, _animating: true, dragging: false, _closing: false, tickId: 0, stageKeyId: 0, dragMotionId: 0, dragReleaseId: 0 };
    _gi = g;

    // Header
    const header = new St.BoxLayout({
        orientation: Clutter.Orientation.HORIZONTAL,
        x_expand: true,
        reactive: true,
        style: 'padding: 10px 12px 6px 12px; spacing: 8px;',
    });
    const closeBtn = new St.Button({
        reactive: true, width: 22, height: 22, y_align: Clutter.ActorAlign.CENTER,
        style: 'background-color: rgba(255,255,255,0.16); border-radius: 9999px;',
        child: new St.Icon({ gicon: Gio.FileIcon.new(Gio.File.new_for_path(`${_ICON_DIR}/ql-close.svg`)), icon_size: 11 }),
    });
    closeBtn.connect('clicked', () => closeGetInfo(false));
    const hTitle = new St.Label({
        text: `${name} — ${t('get_info', 'Властивості')}`,
        x_expand: true, y_align: Clutter.ActorAlign.CENTER,
        style: 'color: #ffffff; font-size: 12.5px; font-weight: 600;',
    });
    hTitle.clutter_text.set_ellipsize(Pango.EllipsizeMode.MIDDLE);
    header.add_child(closeBtn);
    header.add_child(hTitle);
    win.add_child(header);

    header.connect('button-press-event', (_a, event) => {
        if (event.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
        const [sx, sy] = event.get_coords();
        g.dragging = true;
        const startX = g.animGroup.x, startY = g.animGroup.y;
        g.dragMotionId = global.stage.connect('motion-event', (_st, ev) => {
            if (!g.dragging || _gi !== g) return Clutter.EVENT_PROPAGATE;
            const [cx, cy] = ev.get_coords();
            g.animGroup.x = Math.max(0, Math.min(monitor.width - winW, Math.round(startX + cx - sx)));
            g.animGroup.y = Math.max(32, Math.min(monitor.height - winH, Math.round(startY + cy - sy)));
            return Clutter.EVENT_PROPAGATE;
        });
        g.dragReleaseId = global.stage.connect('button-release-event', () => {
            g.dragging = false;
            if (g.dragMotionId) { try { global.stage.disconnect(g.dragMotionId); } catch (_) {} g.dragMotionId = 0; }
            if (g.dragReleaseId) { try { global.stage.disconnect(g.dragReleaseId); } catch (_) {} g.dragReleaseId = 0; }
            return Clutter.EVENT_PROPAGATE;
        });
        return Clutter.EVENT_STOP;
    });

    const scroll = new St.ScrollView({ x_expand: true, y_expand: true, style: 'padding: 4px 14px 14px 14px;' });
    const content = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL, x_expand: true, style: 'spacing: 8px;' });
    scroll.add_child(content);
    win.add_child(scroll);

    // Top summary row
    const topRow = new St.BoxLayout({ orientation: Clutter.Orientation.HORIZONTAL, x_expand: true, style: 'spacing: 12px; padding: 4px 0 6px 0;' });
    const iconGicon = isDir
        ? Gio.FileIcon.new(Gio.File.new_for_path(`${_ICON_DIR}/ql-folder.svg`))
        : (info.get_icon() ?? Gio.ThemedIcon.new('text-x-generic'));
    topRow.add_child(new St.Icon({ gicon: iconGicon, icon_size: 46, y_align: Clutter.ActorAlign.CENTER }));
    const topMeta = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_align: Clutter.ActorAlign.CENTER, style: 'spacing: 2px;' });
    const topName = new St.Label({ text: name, style: 'color: #fff; font-size: 14px; font-weight: 700;' });
    topName.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
    const topSize = new St.Label({ text: isDir ? t('ql_calculating', 'Підрахунок...') : _formatBytes(sizeBytes), style: 'color: rgba(255,255,255,0.72); font-size: 12px;' });
    topMeta.add_child(topName);
    topMeta.add_child(topSize);
    topRow.add_child(topMeta);
    content.add_child(topRow);

    const sizeRowVal = isDir ? t('ql_calculating', 'Підрахунок...') : `${_formatBytes(sizeBytes)} (${sizeBytes} B)`;
    content.add_child(_makeSection(t('gi_general', 'Загальне'), [
        [t('gi_kind', 'Тип'), kindDesc],
        [t('gi_size', 'Розмір'), sizeRowVal],
        [t('gi_where', 'Де'), parentPath],
        [t('gi_created', 'Створено'), creDate],
        [t('gi_modified', 'Змінено'), modDate],
    ]));

    content.add_child(_makeSection(t('gi_open_with', 'Відкривати у'), [
        [t('gi_app', 'Програма'), defApp ? defApp.get_name() : '—'],
        ['MIME', mime],
    ]));

    content.add_child(_makeSection(t('gi_permissions', 'Доступ і права'), [
        [t('gi_owner', 'Власник'), owner],
        [t('gi_rights', 'Права'), modeStr],
    ]));

    const actions = new St.BoxLayout({ orientation: Clutter.Orientation.HORIZONTAL, x_expand: true, style: 'spacing: 8px; padding-top: 6px;' });
    const copyBtn = new St.Button({
        reactive: true, x_expand: true, label: t('gi_copy_path', 'Копіювати шлях'),
        style: 'background-color: rgba(255,255,255,0.14); border-radius: 9999px; padding: 6px 12px; color: #fff; font-size: 11.5px; font-weight: 600;',
    });
    copyBtn.connect('clicked', () => {
        try { St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, path); } catch (_) {}
        copyBtn.label = `✓ ${t('copied', 'Скопійовано')}`;
    });
    const openBtn = new St.Button({
        reactive: true, x_expand: true, label: t('ql_open', 'Відкрити'),
        style: 'background-color: rgba(10, 132, 255, 0.72); border-radius: 9999px; padding: 6px 12px; color: #fff; font-size: 11.5px; font-weight: 600;',
    });
    openBtn.connect('clicked', () => {
        try { Gio.AppInfo.launch_default_for_uri(uri, null); } catch (_) {}
        closeGetInfo(false);
    });
    actions.add_child(copyBtn);
    actions.add_child(openBtn);
    content.add_child(actions);

    if (isDir) {
        try {
            const proc = Gio.Subprocess.new(['du', '-sb', path], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            proc.communicate_utf8_async(null, null, (_p, res) => {
                try {
                    const [, stdout] = proc.communicate_utf8_finish(res);
                    if (_gi !== g || g._closing) return;
                    const tb = parseInt((stdout || '').trim().split(/\s+/)[0], 10);
                    if (isFinite(tb)) topSize.text = _formatBytes(tb);
                } catch (_) {}
            });
        } catch (_) {}
    }

    g.stageKeyId = global.stage.connect('key-press-event', (_st, ev) => {
        if (_gi !== g || g._closing) return Clutter.EVENT_PROPAGATE;
        if (ev.get_key_symbol() === Clutter.KEY_Escape) {
            closeGetInfo(false);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    });

    try { win.get_allocation_box(); } catch (_) {}
    _syncGiGlass(g, true);
    animGroup.set_scale(0.9, 0.9);
    animGroup.opacity = 0;

    const tick = () => {
        g.tickId = 0;
        if (_gi !== g || !g.overlay?.mapped) return GLib.SOURCE_REMOVE;
        if (!g._animating) _syncGiGlass(g, false);
        try { g.tickId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, tick); } catch (_) { g.tickId = 0; }
        return GLib.SOURCE_REMOVE;
    };
    try { g.tickId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, tick); } catch (_) {}

    animGroup.ease({
        scale_x: 1, scale_y: 1, opacity: 255,
        duration: 190, mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        onComplete: () => { if (_gi === g && !g._closing) g._animating = false; },
    });
}

export function enable() {
    if (_dbusId) return;
    _dbusImpl = Gio.DBusExportedObject.wrapJSObject(_GI_DBUS_IFACE, {
        ShowInfo(uri) { showGetInfo(uri); },
        Close() { closeGetInfo(false); },
    });
    _dbusImpl.export(Gio.DBus.session, '/org/macw1y/GetInfo');
    _dbusId = Gio.bus_own_name(
        Gio.BusType.SESSION, 'org.macw1y.GetInfo',
        Gio.BusNameOwnerFlags.REPLACE | Gio.BusNameOwnerFlags.ALLOW_REPLACEMENT,
        null, null, null
    );
    globalThis._macGetInfo = { showInfo: showGetInfo, close: closeGetInfo };
}

export function disable() {
    closeGetInfo(true);
    if (_dbusImpl) { try { _dbusImpl.unexport(); } catch (_) {} _dbusImpl = null; }
    if (_dbusId) { try { Gio.bus_unown_name(_dbusId); } catch (_) {} _dbusId = 0; }
    delete globalThis._macGetInfo;
}
