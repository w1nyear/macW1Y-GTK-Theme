// SPDX-License-Identifier: GPL-3.0-or-later
// eds.js events|tasks|contacts: prints what the Evolution Data Server holds as
// one JSON line, and again after every change. {"toggle": [calendar, id]} on
// stdin marks a task done or not done.
import EDataServer from 'gi://EDataServer?version=1.2';
import ECal from 'gi://ECal?version=2.0';
import EBook from 'gi://EBook?version=1.2';
import EBookContacts from 'gi://EBookContacts?version=1.2';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import ICalGLib from 'gi://ICalGLib?version=3.0';
import system from 'system';

const what = system.programArgs[0] ?? 'events', DAY = 86400;
const loop = new GLib.MainLoop(null, false), registry = EDataServer.SourceRegistry.new_sync(null);
const EXT = {events: EDataServer.SOURCE_EXTENSION_CALENDAR, tasks: EDataServer.SOURCE_EXTENSION_TASK_LIST, contacts: EDataServer.SOURCE_EXTENSION_ADDRESS_BOOK}[what];
const open = new Map(); // uid -> {client, view, source}
const DONE = ICalGLib.PropertyStatus.COMPLETED, DONE_PROP = ICalGLib.PropertyKind.COMPLETED_PROPERTY;
// get_status() throws for a task that has no status at all
const isDone = ic => ic.get_first_property(ICalGLib.PropertyKind.STATUS_PROPERTY)?.get_value_as_string() === 'COMPLETED' || !!ic.get_first_property(DONE_PROP);
const EVERYONE = '(contains "x-evolution-any-field" "")';
let timer = 0;

const stamp = t => t && !t.is_null_time() ? t.as_timet_with_zone(t.get_timezone() ?? (t.is_utc() ? null : ECal.util_get_system_timezone())) : 0;
function colour(src) { try { return src.get_extension(EXT).dup_color?.() ?? src.get_extension(EXT).get_color(); } catch (_) { return null; } }

function wanted() {
    return registry.list_sources(EXT).filter(s => {
        if (!s.get_enabled()) return false;
        try { return what === 'contacts' || s.get_extension(EXT).get_selected(); } catch (_) { return true; }
    });
}
function connect() {
    const list = wanted(), ids = new Set(list.map(s => s.get_uid()));
    for (const uid of [...open.keys()]) if (!ids.has(uid)) { try { open.get(uid).view?.stop(); } catch (_) {} open.delete(uid); }
    for (const src of list) {
        if (open.has(src.get_uid())) continue;
        try {
            const o = {source: src};
            if (what === 'contacts') {
                o.client = EBook.BookClient.connect_sync(src, 5, null);
                [, o.view] = o.client.get_view_sync(EVERYONE, null);
            } else {
                o.client = ECal.Client.connect_sync(src, what === 'tasks' ? ECal.ClientSourceType.TASKS : ECal.ClientSourceType.EVENTS, 5, null);
                o.client.set_default_timezone(ECal.util_get_system_timezone());
                [, o.view] = o.client.get_view_sync('#t', null);
            }
            for (const sig of ['objects-added', 'objects-modified', 'objects-removed']) o.view.connect(sig, later);
            o.view.start();
            open.set(src.get_uid(), o);
        } catch (e) { printerr(`${e}`); }
    }
}
function later() {
    if (timer) return;
    timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => { timer = 0; tell(); return GLib.SOURCE_REMOVE; });
}

function events() {
    const now = new Date(), from = new Date(now.getFullYear(), now.getMonth(), 1).getTime() / 1000 - 7 * DAY, to = from + 75 * DAY, all = [];
    for (const [cal, {client}] of open) {
        try {
            client.generate_instances_sync(from, to, null, (ic, s, e) => {
                const a = ic.get_dtstart();
                all.push({cal, id: ic.get_uid(), title: ic.get_summary() ?? '', place: ic.get_location() ?? '', start: stamp(s), end: stamp(e) || stamp(s), all: !!a?.is_date()});
                return true;
            });
        } catch (e) { printerr(`${e}`); }
    }
    // a whole day has no time zone: it begins at midnight here
    return all.sort((a, b) => a.start - b.start || (b.all - a.all));
}
function tasks() {
    const all = [];
    for (const [cal, {client}] of open) {
        try {
            const [, list] = client.get_object_list_sync('#t', null);
            for (const ic of list) {
                const due = ic.get_due();
                let prio = 0;
                const p = ic.get_first_property(ICalGLib.PropertyKind.PRIORITY_PROPERTY);
                try { prio = p?.get_priority() ?? 0; } catch (_) {}
                all.push({cal, id: ic.get_uid(), title: ic.get_summary() ?? '', due: stamp(due), dated: !!due?.is_date?.(), done: isDone(ic), prio});
            }
        } catch (e) { printerr(`${e}`); }
    }
    return all.sort((a, b) => (a.due || 9e12) - (b.due || 9e12));
}
function contacts() {
    const all = [], dir = `${GLib.get_user_runtime_dir()}/macw1y-contacts`;
    for (const [cal, {client}] of open) {
        try {
            const [, list] = client.get_contacts_sync(EVERYONE, null);
            for (const c of list) {
                const id = c.id, name = c.full_name || c.file_as; // get_const() gives nothing to JavaScript
                if (!name) continue;
                let photo = null;
                try {
                    const ph = c.photo;
                    if (ph?.type === EBookContacts.ContactPhotoType.URI) photo = ph.get_uri();
                    else if (ph) {
                        const [data] = ph.get_inlined();
                        if (data?.length) {
                            GLib.mkdir_with_parents(dir, 0o700);
                            const f = `${dir}/${GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, id, -1).slice(0, 24)}`;
                            GLib.file_set_contents(f, data);
                            photo = GLib.filename_to_uri(f, null);
                        }
                    }
                } catch (_) {}
                const first = (...f) => f.map(x => c[x]).find(Boolean) ?? '';
                all.push({cal, id, name, photo, mail: first('email_1', 'email_2'), phone: first('mobile_phone', 'home_phone', 'business_phone', 'primary_phone')});
            }
        } catch (e) { printerr(`${e}`); }
    }
    return all.sort((a, b) => a.name.localeCompare(b.name));
}
function tell() {
    const calendars = [...open].map(([id, {source}]) => ({id, name: source.get_display_name(), color: colour(source)}));
    print(JSON.stringify({calendars, [what]: {events, tasks, contacts}[what]()}));
}
function toggle([cal, id]) {
    const client = open.get(cal)?.client;
    if (!client) return;
    const [, ic] = client.get_object_sync(id, null, null), done = isDone(ic);
    ic.set_status(done ? ICalGLib.PropertyStatus.NEEDSACTION : DONE);
    const old = ic.get_first_property(DONE_PROP);
    if (old) ic.remove_property(old);
    if (!done) ic.add_property(ICalGLib.Property.new_completed(ICalGLib.Time.new_current_with_zone(ICalGLib.Timezone.get_utc_timezone())));
    client.modify_object_sync(ic, ECal.ObjModType.THIS, ECal.OperationFlags.NONE, null);
    later();
}

connect(); tell();
for (const s of ['source-added', 'source-removed', 'source-changed', 'source-enabled', 'source-disabled']) registry.connect(s, () => { connect(); later(); });
if (what === 'events') GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 1800, () => { later(); return GLib.SOURCE_CONTINUE; });
let Unix = null;
try { Unix = (await import('gi://GioUnix?version=2.0')).default; } catch (_) {}
const input = new Gio.DataInputStream({base_stream: new (Unix?.InputStream ?? Gio.UnixInputStream)({fd: 0, close_fd: false})});
const read = () => input.read_line_async(GLib.PRIORITY_DEFAULT, null, (i, r) => {
    const [t] = i.read_line_finish_utf8(r);
    if (t === null) { loop.quit(); return; }
    try { const m = JSON.parse(t); if (m.toggle) toggle(m.toggle); } catch (e) { printerr(`${e}`); }
    read();
});
read();
await loop.runAsync();
