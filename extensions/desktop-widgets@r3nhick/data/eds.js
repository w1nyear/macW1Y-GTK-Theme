// SPDX-License-Identifier: GPL-3.0-or-later
// Calendars, tasks and contacts of GNOME (Evolution Data Server). A helper
// process talks to it, because its calls can take seconds.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {shared, poll} from '../lib/source.js';

const DIR = GLib.path_get_dirname(GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]));

// value: {calendars, events, tasks, contacts, failed}
const open = what => shared(`eds:${what}`, s => {
    let proc = null, out = null, over = false, wait = 0, tries = 0;
    const run = () => {
        proc = Gio.Subprocess.new(['gjs', '-m', `${DIR}/subprocess/eds.js`, what], Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        const lines = new Gio.DataInputStream({base_stream: proc.get_stdout_pipe()});
        out = proc.get_stdin_pipe();
        const next = () => lines.read_line_async(GLib.PRIORITY_LOW, null, (l, r) => {
            let t = null;
            try { [t] = l.read_line_finish_utf8(r); } catch (_) {}
            if (over) return;
            if (t === null) { // the helper ended
                if (!s.value) s.set({calendars: [], events: [], tasks: [], contacts: [], failed: true});
                if (tries++ < 5) wait = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 20 * tries, () => { wait = 0; run(); return GLib.SOURCE_REMOVE; });
                return;
            }
            try { s.set({calendars: [], events: [], tasks: [], contacts: [], ...JSON.parse(t)}); } catch (e) { console.warn(`[widgets] eds: ${e}`); }
            next();
        });
        next();
    };
    s.send = m => { try { out?.write_all(new TextEncoder().encode(`${JSON.stringify(m)}\n`), null); } catch (e) { console.warn(`[widgets] eds: ${e}`); } };
    run();
    return () => { over = true; if (wait) GLib.source_remove(wait); s.send = null; proc?.force_exit(); };
});
export const agenda = () => open('events');
export const tasks = () => open('tasks');
export const people = () => open('contacts');
// A tick for widgets that show the time of day.
export const minute = shared('minute', s => {
    let id = 0;
    const next = () => { s.set(Date.now()); id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60000 - Date.now() % 60000 + 30, () => { id = 0; next(); return GLib.SOURCE_REMOVE; }); };
    next();
    return () => { if (id) GLib.source_remove(id); };
});
export const today = shared('today', s => poll(20, () => { const d = new Date().setHours(0, 0, 0, 0); if (d !== s.value) s.set(d); }));
