// SPDX-License-Identifier: GPL-3.0-or-later
// macW1Y Hard System Stress & Frame-Drop Profiler (GNOME 46–51+)
// Exposes structured, read/benchmark-only compositor telemetry on org.macw1y.StressProfiler.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

import {
    togglePanel as _staticToggleControlCenter,
    closePanel as _staticCloseControlCenter,
    isPanelOpen as _staticIsControlCenterOpen,
    testOpenWifiSubmenu as _staticTestOpenWifiSubmenu,
    testOpenBluetoothSubmenu as _staticTestOpenBluetoothSubmenu,
    testOpenSoundSubmenu as _staticTestOpenSoundSubmenu,
    testOpenDisplaySubmenu as _staticTestOpenDisplaySubmenu,
    testOpenPowerModeSubmenu as _staticTestOpenPowerModeSubmenu,
} from './tahoeControlCenter.js';

let _ccHooks = null;
const toggleControlCenter = (...a) => (_ccHooks?.toggleControlCenter || globalThis._tahoeQSToggle || _staticToggleControlCenter)(...a);
const closeControlCenter = (...a) => (_ccHooks?.closeControlCenter || globalThis._tahoeQSClose || _staticCloseControlCenter)(...a);
const isControlCenterOpen = (...a) => (_ccHooks?.isControlCenterOpen || _staticIsControlCenterOpen)(...a);
const testOpenWifiSubmenu = (...a) => (_ccHooks?.testOpenWifiSubmenu || _staticTestOpenWifiSubmenu)(...a);
const testOpenBluetoothSubmenu = (...a) => (_ccHooks?.testOpenBluetoothSubmenu || _staticTestOpenBluetoothSubmenu)(...a);
const testOpenSoundSubmenu = (...a) => (_ccHooks?.testOpenSoundSubmenu || _staticTestOpenSoundSubmenu)(...a);
const testOpenDisplaySubmenu = (...a) => (_ccHooks?.testOpenDisplaySubmenu || _staticTestOpenDisplaySubmenu)(...a);
const testOpenPowerModeSubmenu = (...a) => (_ccHooks?.testOpenPowerModeSubmenu || _staticTestOpenPowerModeSubmenu)(...a);

import {
    openNC as _staticOpenNC,
    closeNC as _staticCloseNC,
    isNCOpen as _staticIsNCOpen,
} from './tahoeNotifications.js';

const openNC = () => {
    const m = Main.panel?.statusArea?.dateMenu?.menu;
    if (m?._tahoeNCHooked) return m.open();
    return _staticOpenNC();
};
const closeNC = (imm = false) => {
    if (imm && typeof globalThis._tahoeNCClose === 'function') return globalThis._tahoeNCClose(true);
    const m = Main.panel?.statusArea?.dateMenu?.menu;
    if (m?._tahoeNCHooked) return m.close();
    return _staticCloseNC(imm);
};
const isNCOpen = () => {
    const m = Main.panel?.statusArea?.dateMenu?.menu;
    if (m?._tahoeNCHooked) return Boolean(m.isOpen);
    return _staticIsNCOpen();
};

const IFACE_XML = `
<node>
  <interface name="org.macw1y.StressProfiler">
    <method name="Ping">
      <arg type="s" direction="out" name="info"/>
    </method>
    <method name="StartSampling">
      <arg type="s" direction="out" name="status_json"/>
    </method>
    <method name="ResetMark">
      <arg type="s" direction="out" name="prev_snapshot_json"/>
    </method>
    <method name="GetSnapshot">
      <arg type="b" direction="in" name="include_scene"/>
      <arg type="s" direction="out" name="snapshot_json"/>
    </method>
    <method name="StopSampling">
      <arg type="s" direction="out" name="final_snapshot_json"/>
    </method>
    <method name="GetWindowState">
      <arg type="s" direction="out" name="windows_json"/>
    </method>
    <method name="CloseWindowsExcept">
      <arg type="s" direction="in" name="keep_seq_json"/>
      <arg type="i" direction="out" name="closed_count"/>
    </method>
    <method name="RunScenario">
      <arg type="s" direction="in" name="scenario_name"/>
      <arg type="s" direction="in" name="arg_json"/>
      <arg type="s" direction="out" name="result_json"/>
    </method>
  </interface>
</node>`;

let _dbusImpl = null;
let _busOwnerId = 0;

let _sampling = false;
let _timeline = null;
let _stageBeforeId = 0;
let _stageAfterId = 0;
let _wmMapId = 0;
let _winCreatedId = 0;

let _refreshHz = 60.0;
let _budgetMs = 16.667;
let _markStartUs = 0;
let _lastFrameUs = 0;
let _beforePaintUs = 0;

let _frameGapsMs = [];
let _paintTimesMs = [];
let _missedFrames = 0;
let _stutters16 = 0;
let _freezes50 = 0;
let _freezes100 = 0;
let _freezes500 = 0;
let _freezes1000 = 0;
let _maxGapMs = 0;
let _maxPaintMs = 0;

let _dockBounceFrames = 0;
let _dockBounceMissed = 0;
let _dockBounceMaxGapMs = 0;

let _pendingWinCreations = new Map(); // Meta.Window -> createdUs
let _activeMapSlices = [];            // { rec, startUs, endUs }
let _completedMapRecords = [];
let _winFirstFrameSigs = [];

function _detectRefreshRate() {
    try {
        const views = global.stage?.peek_stage_views?.() || [];
        let best = 0;
        for (const v of views) {
            const r = v?.get_refresh_rate?.() || 0;
            if (r > best)
                best = r;
        }
        if (best >= 24 && best <= 500)
            return best;
    } catch (_) {}
    return Number(globalThis._macGlassRefreshRateHz) || 60.0;
}

function _findDockContainer() {
    try {
        return Main.layoutManager?.uiGroup?.get_children?.()?.find(c => c?.name === 'dashtodockContainer') || null;
    } catch (_) {
        return null;
    }
}

function _isAnyDockIconBouncing() {
    try {
        const cup = Main.extensionManager?.lookup?.('cupertino-dock-lite@rinzler69-wastaken.github.com');
        const ic = cup?.stateObj?.animator?._iconsContainer;
        if (ic) {
            for (const icon of ic.get_children?.() || []) {
                if ((icon?._attentionJump || 0) > 0 || (icon?._introJump || 0) > 0)
                    return true;
                const real = icon?._appwell?.icon?._iconBin || icon?._bin;
                if (real && (Math.abs(real.translation_y || 0) > 0.75 || Math.abs(real.translation_x || 0) > 0.75))
                    return true;
            }
        }
    } catch (_) {}
    const d2d = _findDockContainer();
    const box = d2d?.dash?._box;
    if (!box)
        return false;
    try {
        for (const item of box.get_children()) {
            const child = item?.child;
            const iconActor = child?._iconActor || child?.icon?._iconBin || child?.icon || child;
            if (iconActor && (Math.abs(iconActor.translation_y || 0) > 0.75 || Math.abs(item.translation_y || 0) > 0.75))
                return true;
        }
    } catch (_) {}
    return false;
}

function _resetCounters() {
    _refreshHz = _detectRefreshRate();
    _budgetMs = 1000.0 / _refreshHz;
    _markStartUs = GLib.get_monotonic_time();
    _lastFrameUs = 0;
    _beforePaintUs = 0;
    _frameGapsMs = [];
    _paintTimesMs = [];
    _missedFrames = 0;
    _stutters16 = 0;
    _freezes50 = 0;
    _freezes100 = 0;
    _freezes500 = 0;
    _freezes1000 = 0;
    _maxGapMs = 0;
    _maxPaintMs = 0;
    _dockBounceFrames = 0;
    _dockBounceMissed = 0;
    _dockBounceMaxGapMs = 0;
    _completedMapRecords = [];
}

function _recordTick(nowUs, paintMs = 0) {
    if (_lastFrameUs > 0) {
        const dtMs = (nowUs - _lastFrameUs) / 1000.0;
        _frameGapsMs.push(dtMs);
        if (dtMs > _maxGapMs)
            _maxGapMs = dtMs;
        let missed = 0;
        if (dtMs > _budgetMs * 1.5) {
            missed = Math.max(0, Math.round(dtMs / _budgetMs) - 1);
            _missedFrames += missed;
        }
        if (dtMs > 16.7) _stutters16++;
        if (dtMs > 50.0) _freezes50++;
        if (dtMs > 100.0) _freezes100++;
        if (dtMs > 500.0) _freezes500++;
        if (dtMs > 1000.0) _freezes1000++;

        if (_isAnyDockIconBouncing()) {
            _dockBounceFrames++;
            _dockBounceMissed += missed;
            if (dtMs > _dockBounceMaxGapMs)
                _dockBounceMaxGapMs = dtMs;
        }

        if (_activeMapSlices.length > 0) {
            const keep = [];
            for (const sl of _activeMapSlices) {
                sl.rec.mapAnimFrames++;
                sl.rec.mapAnimMissed += missed;
                if (dtMs > sl.rec.mapAnimMaxGapMs)
                    sl.rec.mapAnimMaxGapMs = dtMs;
                if (nowUs <= sl.endUs)
                    keep.push(sl);
                else {
                    sl.rec.mapAnimSkipped = (sl.rec.mapAnimFrames <= 3 || sl.rec.mapAnimMaxGapMs >= 200);
                    _completedMapRecords.push(sl.rec);
                }
            }
            _activeMapSlices = keep;
        }
    }
    if (paintMs > 0) {
        _paintTimesMs.push(paintMs);
        if (paintMs > _maxPaintMs)
            _maxPaintMs = paintMs;
    }
    _lastFrameUs = nowUs;
}

function _percentile(arr, p) {
    if (!arr || arr.length === 0)
        return 0;
    const sorted = [...arr].sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * p)));
    return sorted[idx];
}

function _collectSceneStats() {
    let totalActors = 0;
    let totalClones = 0;
    let blurEffects = 0;
    let liquidEffects = 0;
    let leftbarBlurActors = 0;
    let glassBgActors = 0;

    const walk = (actor, depth) => {
        if (!actor || depth > 28)
            return;
        totalActors++;
        if (actor instanceof Clutter.Clone)
            totalClones++;
        const nm = actor.name || '';
        if (nm === 'mac-leftbar-blur')
            leftbarBlurActors++;
        else if (nm.startsWith('liquid-glass-'))
            glassBgActors++;
        try {
            const effs = actor.get_effects?.() || [];
            for (const e of effs) {
                const cn = e?.constructor?.name || '';
                if (cn.includes('Liquid') || e?._owner)
                    liquidEffects++;
                else if (cn.includes('Blur'))
                    blurEffects++;
            }
        } catch (_) {}
        let ch = null;
        try { ch = actor.get_first_child?.(); } catch (_) {}
        while (ch) {
            walk(ch, depth + 1);
            try { ch = ch.get_next_sibling?.(); } catch (_) { break; }
        }
    };
    try { walk(global.stage, 0); } catch (_) {}
    const winActors = global.get_window_actors?.()?.length || 0;
    return {
        windowActors: winActors,
        totalStageActors: totalActors,
        totalClones,
        liquidEffects,
        blurEffects,
        leftbarBlurActors,
        glassBgActors,
    };
}

function _buildSnapshot(includeScene = false) {
    const nowUs = GLib.get_monotonic_time();
    const durMs = Math.max(1, (nowUs - _markStartUs) / 1000.0);
    const frames = _frameGapsMs.length + (_lastFrameUs > 0 ? 1 : 0);
    const expected = Math.max(1, Math.round((durMs / 1000.0) * _refreshHz));
    const avgFps = frames > 1 ? ((frames - 1) / (durMs / 1000.0)) : 0;
    const minFps = _maxGapMs > 0 ? (1000.0 / _maxGapMs) : avgFps;
    const avgPaint = _paintTimesMs.length > 0
        ? (_paintTimesMs.reduce((a, b) => a + b, 0) / _paintTimesMs.length)
        : 0;

    // Flush any map slices still open into snapshot copy
    const allMaps = [
        ..._completedMapRecords,
        ..._activeMapSlices.map(s => ({
            ...s.rec,
            mapAnimSkipped: (s.rec.mapAnimFrames <= 3 || s.rec.mapAnimMaxGapMs >= 200),
        })),
    ];

    const snap = {
        refreshHz: Number(_refreshHz.toFixed(2)),
        frameBudgetMs: Number(_budgetMs.toFixed(2)),
        durationMs: Math.round(durMs),
        frames,
        expectedFrames: expected,
        missedFrames: _missedFrames,
        avgFps: Number(avgFps.toFixed(1)),
        minInstantFps: Number(minFps.toFixed(2)),
        maxGapMs: Number(_maxGapMs.toFixed(1)),
        p95GapMs: Number(_percentile(_frameGapsMs, 0.95).toFixed(1)),
        p99GapMs: Number(_percentile(_frameGapsMs, 0.99).toFixed(1)),
        avgPaintMs: Number(avgPaint.toFixed(2)),
        maxPaintMs: Number(_maxPaintMs.toFixed(2)),
        stutters16ms: _stutters16,
        freezes50ms: _freezes50,
        freezes100ms: _freezes100,
        freezes500ms: _freezes500,
        freezes1000ms: _freezes1000,
        dockBounce: {
            activeFrames: _dockBounceFrames,
            missedFrames: _dockBounceMissed,
            maxGapMs: Number(_dockBounceMaxGapMs.toFixed(1)),
        },
        mappedWindows: allMaps,
    };
    if (includeScene)
        snap.scene = _collectSceneStats();
    return snap;
}

function _startSampling() {
    _resetCounters();
    if (_sampling)
        return _buildSnapshot(false);
    _sampling = true;

    _stageBeforeId = global.stage.connect('before-paint', () => {
        _beforePaintUs = GLib.get_monotonic_time();
    });
    _stageAfterId = global.stage.connect('after-paint', () => {
        const nowUs = GLib.get_monotonic_time();
        const paintMs = _beforePaintUs > 0 ? ((nowUs - _beforePaintUs) / 1000.0) : 0;
        _recordTick(nowUs, paintMs);
        _beforePaintUs = 0;
    });

    // Heartbeat timeline forces Clutter's FrameClock to tick at monitor refresh rate
    // during active profiling so freezes/stalls are measured even when nothing repaints.
    try {
        _timeline = Clutter.Timeline.new_for_actor(global.stage, 3600 * 1000);
        _timeline.set_repeat_count(-1);
        _timeline.connect('new-frame', () => {
            // Queue lightweight stage redraw tick so after-paint fires on every vblank
            global.stage.queue_redraw();
        });
        _timeline.start();
    } catch (_) {}

    _winCreatedId = global.display.connect('window-created', (_d, win) => {
        if (!win) return;
        const createdUs = GLib.get_monotonic_time();
        _pendingWinCreations.set(win, createdUs);
        const actor = win.get_compositor_private?.();
        if (actor) {
            const ffId = actor.connect('first-frame', () => {
                try { actor.disconnect(ffId); } catch (_) {}
                win._macStressFirstFrameUs = GLib.get_monotonic_time();
            });
            _winFirstFrameSigs.push([actor, ffId]);
        }
    });

    _wmMapId = global.window_manager.connect('map', (_wm, actor) => {
        const win = actor?.meta_window;
        if (!win) return;
        const nowUs = GLib.get_monotonic_time();
        const createdUs = _pendingWinCreations.get(win) || nowUs;
        const ffUs = win._macStressFirstFrameUs || nowUs;
        const rec = {
            seq: win.get_stable_sequence?.() || 0,
            pid: win.get_pid?.() || 0,
            appId: win.get_gtk_application_id?.() || '',
            wmClass: win.get_wm_class?.() || '',
            title: win.get_title?.() || '',
            createToMapMs: Number(((nowUs - createdUs) / 1000.0).toFixed(1)),
            createToFirstFrameMs: Number(((ffUs - createdUs) / 1000.0).toFixed(1)),
            mapAnimFrames: 0,
            mapAnimMissed: 0,
            mapAnimMaxGapMs: 0,
            mapAnimSkipped: false,
        };
        _activeMapSlices.push({
            rec,
            startUs: nowUs,
            endUs: nowUs + 450000, // 450ms window open animation window
        });
    });

    return { started: true, refreshHz: _refreshHz, frameBudgetMs: Number(_budgetMs.toFixed(2)) };
}

function _stopSampling() {
    const snap = _buildSnapshot(true);
    _sampling = false;
    if (_timeline) {
        try { _timeline.stop(); } catch (_) {}
        _timeline = null;
    }
    if (_stageBeforeId) {
        try { global.stage.disconnect(_stageBeforeId); } catch (_) {}
        _stageBeforeId = 0;
    }
    if (_stageAfterId) {
        try { global.stage.disconnect(_stageAfterId); } catch (_) {}
        _stageAfterId = 0;
    }
    if (_wmMapId) {
        try { global.window_manager.disconnect(_wmMapId); } catch (_) {}
        _wmMapId = 0;
    }
    if (_winCreatedId) {
        try { global.display.disconnect(_winCreatedId); } catch (_) {}
        _winCreatedId = 0;
    }
    for (const [act, id] of _winFirstFrameSigs) {
        try { act.disconnect(id); } catch (_) {}
    }
    _winFirstFrameSigs = [];
    _pendingWinCreations.clear();
    _activeMapSlices = [];
    return snap;
}

function _sleepMs(ms) {
    return new Promise(resolve => {
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        });
    });
}

function _findActorByStyleClass(root, cls, depth = 0) {
    if (!root || depth > 20)
        return null;
    try {
        if (root.has_style_class_name?.(cls))
            return root;
    } catch (_) {}
    let ch = null;
    try { ch = root.get_first_child?.(); } catch (_) {}
    while (ch) {
        const found = _findActorByStyleClass(ch, cls, depth + 1);
        if (found)
            return found;
        try { ch = ch.get_next_sibling?.(); } catch (_) { break; }
    }
    return null;
}

function _findActorByName(root, targetName, depth = 0) {
    if (!root || depth > 20)
        return null;
    if (root.name === targetName)
        return root;
    let ch = null;
    try { ch = root.get_first_child?.(); } catch (_) {}
    while (ch) {
        const found = _findActorByName(ch, targetName, depth + 1);
        if (found)
            return found;
        try { ch = ch.get_next_sibling?.(); } catch (_) { break; }
    }
    return null;
}

async function _runScenarioImpl(name, args = {}) {
    const wasSampling = _sampling;
    if (!wasSampling)
        _startSampling();
    _resetCounters();

    const extra = {};
    let ok = true;
    let detail = 'OK';

    try {
        if (name === 'idle_baseline') {
            await _sleepMs(args.durationMs || 1500);
        } else if (name === 'control_center_open') {
            if (isControlCenterOpen()) {
                closeControlCenter(true);
                await _sleepMs(120);
                _resetCounters();
            }
            const t0 = GLib.get_monotonic_time();
            toggleControlCenter();
            let panelFirstUs = 0;
            let glassFirstUs = 0;
            for (let i = 0; i < 45; i++) {
                await _sleepMs(15);
                if (!panelFirstUs && isControlCenterOpen())
                    panelFirstUs = GLib.get_monotonic_time();
                if (!glassFirstUs) {
                    const g = _findActorByName(Main.layoutManager.uiGroup, 'liquid-glass-bg-actor-qs');
                    if (g && g.visible && g.opacity > 10)
                        glassFirstUs = GLib.get_monotonic_time();
                }
            }
            extra.panelAppearMs = panelFirstUs ? Number(((panelFirstUs - t0) / 1000).toFixed(1)) : -1;
            extra.glassAppearMs = glassFirstUs ? Number(((glassFirstUs - t0) / 1000).toFixed(1)) : -1;
            extra.glassLagMs = (panelFirstUs && glassFirstUs)
                ? Number(((glassFirstUs - panelFirstUs) / 1000).toFixed(1))
                : 0;
            ok = isControlCenterOpen();
            detail = ok ? `open=${extra.panelAppearMs}ms glassLag=${extra.glassLagMs}ms` : 'CC did not open';
        } else if (name === 'control_center_close') {
            if (!isControlCenterOpen()) {
                toggleControlCenter();
                await _sleepMs(350);
                _resetCounters();
            }
            closeControlCenter(false);
            await _sleepMs(480);
            ok = !isControlCenterOpen();
        } else if (name.startsWith('cc_submenu_')) {
            const sub = name.replace('cc_submenu_', '');
            if (!isControlCenterOpen()) {
                toggleControlCenter();
                await _sleepMs(380);
                _resetCounters();
            }
            let opened = false;
            if (sub === 'wifi') opened = await testOpenWifiSubmenu();
            else if (sub === 'bluetooth') opened = await testOpenBluetoothSubmenu();
            else if (sub === 'sound') opened = await testOpenSoundSubmenu();
            else if (sub === 'display') opened = await testOpenDisplaySubmenu();
            else if (sub === 'power') opened = await testOpenPowerModeSubmenu();
            await _sleepMs(450);

            // Now test reverse-morph closing by clicking submenu header title
            const popup = _findActorByName(Main.layoutManager.uiGroup, 'tahoe-submenu-popup');
            const titleLbl = popup ? _findActorByStyleClass(popup, 'mac-menu-header-title') : null;
            if (titleLbl) {
                titleLbl.emit('button-release-event', Clutter.get_current_event());
            } else {
                closeControlCenter(false);
            }
            await _sleepMs(450);
            ok = Boolean(opened);
            detail = opened ? `submenu ${sub} open+reverse-close` : `submenu ${sub} unavailable`;
        } else if (name === 'notification_center_open_close') {
            if (isNCOpen()) {
                closeNC(true);
                await _sleepMs(120);
                _resetCounters();
            }
            openNC();
            await _sleepMs(500);
            const wasOpen = isNCOpen();
            // Test Clear-All pill expand if visible
            const clearBtn = _findActorByStyleClass(Main.layoutManager.uiGroup, 'tahoe-nc-clear');
            if (clearBtn && clearBtn.visible) {
                try { clearBtn.emit('clicked', 1); } catch (_) {}
                await _sleepMs(260);
            }
            closeNC(false);
            await _sleepMs(450);
            ok = wasOpen;
        } else if (name === 'notifications_stack_closed_nc') {
            if (isNCOpen()) {
                closeNC(true);
                await _sleepMs(150);
                _resetCounters();
            }
            for (let i = 1; i <= 4; i++) {
                GLib.spawn_command_line_async(
                    `notify-send -a "macW1Y Stress" "Сповіщення #${i}" "Перевірка стеку повідомлень та анімації появи"`
                );
                await _sleepMs(340);
            }
            await _sleepMs(750);
        } else if (name === 'notifications_live_inside_open_nc') {
            if (!isNCOpen()) {
                openNC();
                await _sleepMs(420);
                _resetCounters();
            }
            for (let i = 1; i <= 3; i++) {
                GLib.spawn_command_line_async(
                    `notify-send -a "macW1Y Stress" "Живе сповіщення у Центрі #${i}" "Перевірка з'їжджання списку вниз"`
                );
                await _sleepMs(360);
            }
            await _sleepMs(600);
            closeNC(false);
            await _sleepMs(400);
        } else if (name === 'menudialog_modal_alert') {
            const t0 = GLib.get_monotonic_time();
            const dlg = new ModalDialog.ModalDialog({ styleClass: 'mac-stress-alert-dialog' });
            const box = new St.BoxLayout({ vertical: true, style: 'spacing: 8px;' });
            box.add_child(new St.Label({ text: 'Жорстка перевірка MenuDialog', style: 'font-weight: 700;' }));
            box.add_child(new St.Label({ text: 'Вимірювання синхронності появи вікна та шейдера скла Liquid Glass.' }));
            dlg.contentLayout.add_child(box);
            dlg.addButton({ label: 'OK', action: () => dlg.close(), default: true });

            let dialogVisibleUs = 0;
            let glassVisibleUs = 0;
            const watchId = global.stage.connect('after-paint', () => {
                const now = GLib.get_monotonic_time();
                if (!dialogVisibleUs && dlg.dialogLayout?.mapped && dlg.dialogLayout.opacity > 15)
                    dialogVisibleUs = now;
                if (!glassVisibleUs) {
                    const glass = dlg.backgroundStack?.get_children?.()?.find(c => c.name === 'liquid-glass-dialog-actor');
                    if (glass && glass.mapped && glass.visible && glass.opacity > 15)
                        glassVisibleUs = now;
                }
            });

            dlg.open();
            await _sleepMs(550);
            try { global.stage.disconnect(watchId); } catch (_) {}
            dlg.close();
            await _sleepMs(380);
            try { dlg.destroy(); } catch (_) {}

            extra.dialogAppearMs = dialogVisibleUs ? Number(((dialogVisibleUs - t0) / 1000).toFixed(1)) : -1;
            extra.glassAppearMs = glassVisibleUs ? Number(((glassVisibleUs - t0) / 1000).toFixed(1)) : -1;
            extra.glassLagMs = (dialogVisibleUs && glassVisibleUs)
                ? Number(((glassVisibleUs - dialogVisibleUs) / 1000).toFixed(1))
                : (dialogVisibleUs && !glassVisibleUs ? 9999 : 0);
            extra.glassMissing = !glassVisibleUs;
            detail = `dialog=${extra.dialogAppearMs}ms glass=${extra.glassAppearMs}ms lag=${extra.glassLagMs}ms`;
        } else if (name === 'dock_magnify_sweep') {
            const d2d = _findDockContainer();
            const mag = d2d?._magnifier || d2d?._dock?._magnifier;
            const hoverBox = mag?._hoverBox || d2d?.dash?._box;
            if (mag && hoverBox) {
                const [bx, by] = hoverBox.get_transformed_position();
                const [bw, bh] = hoverBox.get_transformed_size();
                const cy = by + bh * 0.5;
                const steps = 45;
                for (let i = 0; i <= steps; i++) {
                    const x = bx + (bw * i) / steps;
                    mag._debugPointer = [x, cy];
                    mag._syncTarget?.();
                    await _sleepMs(14);
                }
                for (let i = steps; i >= 0; i--) {
                    const x = bx + (bw * i) / steps;
                    mag._debugPointer = [x, cy];
                    mag._syncTarget?.();
                    await _sleepMs(14);
                }
                mag._debugPointer = null;
                mag._syncTarget?.();
                await _sleepMs(280);
                detail = `swept ${Math.round(bw)}px across dock`;
            } else {
                ok = false;
                detail = 'DockMagnifier not found';
            }
        } else if (name === 'dock_bounce_under_load') {
            const d2d = _findDockContainer();
            const items = d2d?.dash?._box?.get_children?.() || [];
            const cup = Main.extensionManager?.lookup?.('cupertino-dock-lite@rinzler69-wastaken.github.com');
            const animator = cup?.stateObj?.animator;
            const bouncedIcons = [];
            let triggered = 0;
            for (const item of items) {
                const appIcon = item?.child?._delegate || item?.child;
                if (!appIcon) continue;
                if (animator && typeof animator.requestUrgentBounce === 'function') {
                    try {
                        animator.requestUrgentBounce(appIcon, true);
                        bouncedIcons.push(appIcon);
                        triggered++;
                    } catch (_) {}
                } else if (typeof appIcon.animateLaunch === 'function') {
                    try {
                        appIcon.animateLaunch();
                        triggered++;
                    } catch (_) {}
                }
                if (triggered >= 3)
                    break;
            }
            await _sleepMs(1350);
            if (animator && typeof animator.clearUrgentBounce === 'function') {
                for (const ai of bouncedIcons) {
                    try { animator.clearUrgentBounce(ai); } catch (_) {}
                }
            }
            ok = triggered > 0;
            detail = `bounced ${triggered} dock icons (${animator ? 'cupertino' : 'd2d'})`;
        } else if (name === 'dock_context_menu_hover') {
            const d2d = _findDockContainer();
            const items = d2d?.dash?._box?.get_children?.() || [];
            let targetIcon = null;
            for (const item of items) {
                const appIcon = item?.child?._delegate || item?.child;
                if (appIcon && typeof appIcon.popupMenu === 'function') {
                    targetIcon = appIcon;
                    break;
                }
            }
            if (targetIcon) {
                targetIcon.popupMenu();
                await _sleepMs(320);
                const menu = targetIcon._menu;
                const menuItems = menu?._getMenuItems?.() || [];
                let hoveredCount = 0;
                const hoverStepsMs = [];
                for (const mi of menuItems) {
                    if (!mi?.actor || !mi.actor.visible || !mi.actor.reactive)
                        continue;
                    const ht0 = GLib.get_monotonic_time();
                    try {
                        mi.actor.set_hover?.(true);
                        mi.setActive?.(true);
                    } catch (_) {}
                    await _sleepMs(55);
                    hoverStepsMs.push((GLib.get_monotonic_time() - ht0) / 1000.0);
                    try {
                        mi.actor.set_hover?.(false);
                        mi.setActive?.(false);
                    } catch (_) {}
                    hoveredCount++;
                }
                extra.hoveredItems = hoveredCount;
                extra.maxHoverStepMs = hoverStepsMs.length ? Number(Math.max(...hoverStepsMs).toFixed(1)) : 0;
                try { menu?.close?.(true); } catch (_) {}
                await _sleepMs(250);
                detail = `hovered ${hoveredCount} items, maxStep=${extra.maxHoverStepMs}ms`;
            } else {
                ok = false;
                detail = 'No dock icon with popupMenu found';
            }
        } else if (name === 'topbar_menudialog_hover') {
            const sa = Main.panel?.statusArea || {};
            let targetBtn = null;
            for (const k of Object.keys(sa)) {
                if (k === 'quickSettings' || k === 'dateMenu')
                    continue;
                const btn = sa[k];
                if (btn?.menu && typeof btn.menu.open === 'function' && btn.visible) {
                    const items = btn.menu._getMenuItems?.() || [];
                    if (items.length >= 2) {
                        targetBtn = btn;
                        extra.menuRole = k;
                        break;
                    }
                }
            }
            if (targetBtn) {
                targetBtn.menu.open(true);
                await _sleepMs(300);
                const items = targetBtn.menu._getMenuItems?.() || [];
                let hovered = 0;
                for (const mi of items.slice(0, 10)) {
                    if (!mi?.actor?.visible) continue;
                    try {
                        mi.actor.set_hover?.(true);
                        mi.setActive?.(true);
                    } catch (_) {}
                    await _sleepMs(50);
                    try {
                        mi.actor.set_hover?.(false);
                        mi.setActive?.(false);
                    } catch (_) {}
                    hovered++;
                }
                extra.hoveredItems = hovered;
                targetBtn.menu.close(true);
                await _sleepMs(260);
                detail = `role=${extra.menuRole} hovered=${hovered}`;
            } else {
                ok = false;
                detail = 'No topbar menu with >=2 items found';
            }
        } else if (name === 'launchpad_open_close') {
            const toggleLp = () => {
                if (typeof globalThis.toggleMacApplications === 'function') {
                    globalThis.toggleMacApplications();
                    return 'toggleMacApplications';
                }
                if (Main.overview.visible)
                    Main.overview.hide();
                else
                    Main.overview.showApps();
                return 'overview.showApps';
            };
            const mode = toggleLp();
            await _sleepMs(650);
            toggleLp();
            await _sleepMs(550);
            detail = `mode=${mode}`;
        } else if (name === 'spotlight_open_search_close') {
            if (typeof globalThis._macSpotlightToggle === 'function') {
                try { globalThis._macSpotlightGlobalInstance?.close?.(true); } catch (_) {}
                await _sleepMs(100);
                _resetCounters();
                globalThis._macSpotlightToggle();
                await _sleepMs(380);
                const inst = globalThis._macSpotlightGlobalInstance;
                const entry = inst?._searchEntry || inst?.searchEntry || inst?._entry;
                if (entry && typeof entry.set_text === 'function') {
                    const q = 'nautilus';
                    for (let i = 1; i <= q.length; i++) {
                        entry.set_text(q.slice(0, i));
                        await _sleepMs(65);
                    }
                    await _sleepMs(250);
                    entry.set_text('');
                }
                if (inst?.close)
                    inst.close(false);
                else
                    globalThis._macSpotlightToggle();
                await _sleepMs(380);
            } else {
                ok = false;
                detail = '_macSpotlightToggle unavailable';
            }
        } else if (name === 'quicklook_open_close') {
            if (globalThis._macQuickLook?.showFile) {
                const uri = args.uri || `file://${GLib.get_home_dir()}`;
                globalThis._macQuickLook.showFile(uri, { x: 400, y: 300, w: 64, h: 64 }, false);
                await _sleepMs(520);
                globalThis._macQuickLook.close(false);
                await _sleepMs(380);
            } else {
                ok = false;
                detail = '_macQuickLook unavailable';
            }
        } else if (name === 'overview_open_close') {
            if (Main.overview.visible) {
                Main.overview.hide();
                await _sleepMs(400);
                _resetCounters();
            }
            Main.overview.show();
            await _sleepMs(850);
            Main.overview.hide();
            await _sleepMs(850);
        } else {
            ok = false;
            detail = `Unknown scenario: ${name}`;
        }
    } catch (e) {
        ok = false;
        detail = `${e?.message || e}`;
    }

    const metrics = _buildSnapshot(false);
    if (!wasSampling)
        _stopSampling();
    return { scenario: name, ok, detail, metrics, extra };
}

export function enable(ccHooks = null) {
    if (ccHooks)
        _ccHooks = ccHooks;
    if (_dbusImpl)
        return;
    const impl = {
        Ping() {
            return JSON.stringify({
                ok: true,
                refreshHz: _detectRefreshRate(),
                windows: global.get_window_actors?.()?.length || 0,
            });
        },
        StartSampling() {
            return JSON.stringify(_startSampling());
        },
        ResetMark() {
            const prev = _buildSnapshot(false);
            _resetCounters();
            return JSON.stringify(prev);
        },
        GetSnapshot(includeScene) {
            return JSON.stringify(_buildSnapshot(Boolean(includeScene)));
        },
        StopSampling() {
            return JSON.stringify(_stopSampling());
        },
        GetWindowState() {
            const actors = global.get_window_actors?.() || [];
            const list = [];
            for (const a of actors) {
                const w = a?.meta_window;
                if (!w) continue;
                list.push({
                    seq: w.get_stable_sequence?.() || 0,
                    pid: w.get_pid?.() || 0,
                    appId: w.get_gtk_application_id?.() || '',
                    wmClass: w.get_wm_class?.() || '',
                    title: w.get_title?.() || '',
                    type: w.get_window_type?.() ?? -1,
                });
            }
            return JSON.stringify(list);
        },
        CloseWindowsExcept(keepSeqJson) {
            let keep = new Set();
            try { keep = new Set(JSON.parse(keepSeqJson || '[]')); } catch (_) {}
            let closed = 0;
            const actors = global.get_window_actors?.() || [];
            const ts = global.get_current_time?.() || 0;
            for (const a of actors) {
                const w = a?.meta_window;
                if (!w) continue;
                const seq = w.get_stable_sequence?.() || 0;
                const appId = (w.get_gtk_application_id?.() || '').toLowerCase();
                const wmCls = (w.get_wm_class?.() || '').toLowerCase();
                if (keep.has(seq) || appId.includes('antigravity') || wmCls.includes('antigravity') ||
                    appId === 'com.rastersoft.ding' || wmCls === 'com.rastersoft.ding')
                    continue;
                try {
                    w.delete(ts);
                    closed++;
                } catch (_) {}
            }
            return closed;
        },
        RunScenarioAsync(params, invocation) {
            const [scenarioName, argJson] = params;
            let parsedArgs = {};
            try { parsedArgs = JSON.parse(argJson || '{}'); } catch (_) {}
            _runScenarioImpl(scenarioName, parsedArgs).then(res => {
                invocation.return_value(new GLib.Variant('(s)', [JSON.stringify(res)]));
            }).catch(err => {
                invocation.return_value(new GLib.Variant('(s)', [JSON.stringify({
                    scenario: scenarioName,
                    ok: false,
                    detail: String(err),
                })]));
            });
        },
    };

    try {
        _dbusImpl = Gio.DBusExportedObject.wrapJSObject(IFACE_XML, impl);
        _dbusImpl.export(Gio.DBus.session, '/org/macw1y/StressProfiler');
        _busOwnerId = Gio.bus_own_name(
            Gio.BusType.SESSION,
            'org.macw1y.StressProfiler',
            Gio.BusNameOwnerFlags.REPLACE | Gio.BusNameOwnerFlags.ALLOW_REPLACEMENT,
            null, null, null
        );
    } catch (e) {
        console.warn(`[stressProfiler] export failed: ${e}`);
    }
}

export function disable() {
    if (_sampling)
        _stopSampling();
    if (_busOwnerId) {
        try { Gio.bus_unown_name(_busOwnerId); } catch (_) {}
        _busOwnerId = 0;
    }
    if (_dbusImpl) {
        try { _dbusImpl.unexport(); } catch (_) {}
        _dbusImpl = null;
    }
}
