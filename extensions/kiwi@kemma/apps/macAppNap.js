/**
 * macAppNap.js — macW1Y реалізація macOS App Nap + QoS (P/E-core scheduling) для GNOME Shell.
 *
 * 1) Визначає гібридні P-ядра (cpu_core) та E-ядра (cpu_atom), якщо вони є на CPU.
 * 2) Фоновим та перекритим вікнам (не у фокусі > 8 с і без аудіо) знижує CPU/IO пріоритет
 *    (nice +15, ionice idle) та переносить на E-ядра (taskset), звільняючи P-ядра для WindowServer
 *    (gnome-shell) та активної програми.
 * 3) При поверненні фокусу миттєво відновлює всі ядра, nice 0 та нормальний IO.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

const PROTECTED_WM_CLASSES = new Set([
    'gnome-shell', 'xwayland', 'antigravity', 'code', 'cursor',
    'org.gnome.shell', 'xdg-desktop-portal', 'mutter',
]);

const NAP_IDLE_MS = 8000;
const TICK_SEC = 3;

let _timerId = 0;
let _focusSigId = 0;
let _audioTimerId = 0;
const _lastActiveByPid = new Map();
const _nappedPids = new Set();
let _audioPids = new Set();
let _eCoresStr = null;
let _allCoresStr = null;

function _readCpuTopology() {
    try {
        const [okE, bytesE] = GLib.file_get_contents('/sys/devices/cpu_atom/cpus');
        const [okP, bytesP] = GLib.file_get_contents('/sys/devices/cpu_core/cpus');
        if (okE && bytesE && okP && bytesP) {
            const eStr = new TextDecoder().decode(bytesE).trim();
            const pStr = new TextDecoder().decode(bytesP).trim();
            if (eStr && pStr && eStr !== pStr) {
                _eCoresStr = eStr;
                const [okAll, bytesAll] = GLib.file_get_contents('/sys/devices/system/cpu/online');
                _allCoresStr = (okAll && bytesAll)
                    ? new TextDecoder().decode(bytesAll).trim()
                    : `${pStr},${eStr}`;
                return;
            }
        }
    } catch (_) {}
    _eCoresStr = null;
    _allCoresStr = null;
}

function _spawnQuiet(argv) {
    try {
        const proc = Gio.Subprocess.new(
            argv,
            Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE
        );
        proc.wait_async(null, () => {});
    } catch (_) {}
}

function _setPriority(pid, napped) {
    if (!pid || pid <= 1) return;
    const niceVal = napped ? '15' : '0';
    const ioClass = napped ? '3' : '2';
    const ioPrio = napped ? '7' : '0';
    const cpuMask = napped ? _eCoresStr : _allCoresStr;
    const tasksetCmd = cpuMask
        ? `for p in $pids; do taskset -apc ${cpuMask} "$p" >/dev/null 2>&1; done; `
        : '';
    // Застосовуємо до процесу та 2 рівнів нащадків (renderer-потоки Electron/Chromium/Snap)
    _spawnQuiet([
        '/bin/sh', '-c',
        `c1=$(pgrep -P ${pid} 2>/dev/null); ` +
        `c2=$(for x in $c1; do pgrep -P "$x" 2>/dev/null; done); ` +
        `pids="${pid} $c1 $c2"; ` +
        `renice -n ${niceVal} -p $pids >/dev/null 2>&1; ` +
        `ionice -c ${ioClass} -n ${ioPrio} -p $pids >/dev/null 2>&1; ` +
        tasksetCmd,
    ]);
}

function _refreshAudioPids() {
    try {
        const proc = Gio.Subprocess.new(
            ['pactl', 'list', 'sink-inputs'],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE
        );
        proc.communicate_utf8_async(null, null, (_p, res) => {
            try {
                const [ok, out] = proc.communicate_utf8_finish(res);
                if (!ok || !out) return;
                const next = new Set();
                for (const m of out.matchAll(/application\.process\.id\s*=\s*"(\d+)"/g)) {
                    const pid = parseInt(m[1], 10);
                    if (pid > 1) next.add(pid);
                }
                _audioPids = next;
            } catch (_) {}
        });
    } catch (_) {}
}

function _wakePid(pid) {
    if (!pid || pid <= 1) return;
    _lastActiveByPid.set(pid, Date.now());
    if (_nappedPids.has(pid)) {
        _nappedPids.delete(pid);
        _setPriority(pid, false);
    }
}

function _isProtectedWin(win) {
    try {
        const cls = (win.get_wm_class?.() || '').toLowerCase();
        const clsInst = (win.get_wm_class_instance?.() || '').toLowerCase();
        if (PROTECTED_WM_CLASSES.has(cls) || PROTECTED_WM_CLASSES.has(clsInst))
            return true;
    } catch (_) {}
    return false;
}

function _evaluateAppNap() {
    const now = Date.now();
    const actors = global.get_window_actors?.() || [];
    const focusWin = global.display?.focus_window || null;
    const focusPid = focusWin?.get_pid?.() || 0;
    if (focusPid > 1) _wakePid(focusPid);

    const normalPids = new Set();
    const activePids = new Set();
    if (focusPid > 1) activePids.add(focusPid);

    let normalWinCount = 0;
    for (const a of actors) {
        const w = a.meta_window;
        if (!w || w.get_window_type?.() !== Meta.WindowType.NORMAL) continue;
        normalWinCount++;
        const pid = w.get_pid?.() || 0;
        if (pid <= 1) continue;
        normalPids.add(pid);
        if (_isProtectedWin(w) || _audioPids.has(pid)) {
            activePids.add(pid);
            _wakePid(pid);
            continue;
        }
        if (!_lastActiveByPid.has(pid))
            _lastActiveByPid.set(pid, now);
    }

    for (const pid of Array.from(_nappedPids)) {
        if (!normalPids.has(pid)) _nappedPids.delete(pid);
    }
    for (const pid of Array.from(_lastActiveByPid.keys())) {
        if (!normalPids.has(pid)) _lastActiveByPid.delete(pid);
    }

    if (normalWinCount <= 4) {
        for (const pid of Array.from(_nappedPids)) {
            _nappedPids.delete(pid);
            _setPriority(pid, false);
        }
        return GLib.SOURCE_CONTINUE;
    }

    for (const pid of normalPids) {
        if (activePids.has(pid)) continue;
        const lastMs = _lastActiveByPid.get(pid) || now;
        if ((now - lastMs) >= NAP_IDLE_MS && !_nappedPids.has(pid)) {
            _nappedPids.add(pid);
            _setPriority(pid, true);
        }
    }
    return GLib.SOURCE_CONTINUE;
}

export function enable() {
    _readCpuTopology();
    // Гарантуємо gnome-shell (WindowServer) пріоритетний I/O та високий CPUWeight у systemd user slice
    _spawnQuiet([
        '/bin/sh', '-c',
        'ionice -c 2 -n 0 -p $(pgrep -u "$USER" -x gnome-shell | head -n1) >/dev/null 2>&1; ' +
        'systemctl --user set-property org.gnome.Shell@wayland.service CPUWeight=1000 IOWeight=1000 >/dev/null 2>&1',
    ]);

    if (!_focusSigId && global.display) {
        _focusSigId = global.display.connect('notify::focus-window', () => {
            const fw = global.display?.focus_window;
            const pid = fw?.get_pid?.() || 0;
            if (pid > 1) _wakePid(pid);
        });
    }
    if (!_audioTimerId) {
        _refreshAudioPids();
        _audioTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 6, () => {
            _refreshAudioPids();
            return GLib.SOURCE_CONTINUE;
        });
    }
    if (!_timerId) {
        _timerId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, TICK_SEC, _evaluateAppNap);
    }
}

export function disable() {
    if (_timerId) {
        try { GLib.source_remove(_timerId); } catch (_) {}
        _timerId = 0;
    }
    if (_audioTimerId) {
        try { GLib.source_remove(_audioTimerId); } catch (_) {}
        _audioTimerId = 0;
    }
    if (_focusSigId && global.display) {
        try { global.display.disconnect(_focusSigId); } catch (_) {}
        _focusSigId = 0;
    }
    for (const pid of Array.from(_nappedPids)) {
        _setPriority(pid, false);
    }
    _nappedPids.clear();
    _lastActiveByPid.clear();
    _audioPids.clear();
}
