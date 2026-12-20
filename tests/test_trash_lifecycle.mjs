import assert from 'node:assert/strict';
import {readFile, writeFile, unlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';

const Gio = {FILE_ATTRIBUTE_TRASH_ITEM_COUNT: 'count', FILE_ATTRIBUTE_STANDARD_TYPE: 'type',
    FileQueryInfoFlags: {NONE: 0}, IOErrorEnum: {CANCELLED: 1}};
const GLib = {PRIORITY_LOW: 1};
class CancellableChild {
    cancelled = false;
    cancel() { this.cancelled = true; }
    is_cancelled() { return this.cancelled; }
}
const failure = {matches: () => false};
const deferred = () => {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return {promise, resolve, reject};
};

for (const dock of ['dash-to-dock@micxgx.gmail.com', 'dash2dock-motion@unmade.space', 'ubuntu-dock@ubuntu.com']) {
    const source = await readFile(new URL(`../extensions/${dock}/locations.js`, import.meta.url), 'utf8');
    const method = source.slice(source.indexOf('    async _updateTrash() {')).split('\n    launchAction(')[0];
    const moduleSource = `export default function(Gio, GLib, Utils, logError) { return ({${method}}); }`;
    const modulePath = join(tmpdir(), `macw1y-trash-test-${randomUUID()}.mjs`);
    let factory;
    await writeFile(modulePath, moduleSource, {flag: 'wx'});
    try {
        ({default: factory} = await import(pathToFileURL(modulePath).href));
    } finally {
        await unlink(modulePath);
    }
    const make = () => factory(Gio, GLib, {CancellableChild}, () => {});

    // A late completion of a cancelled request must not cancel its replacement.
    const actor = make(), first = deferred(), second = deferred();
    let calls = 0;
    actor.location = {query_info_async: () => (++calls === 1 ? first.promise : second.promise)};
    const old = actor._updateTrash();
    const next = actor._updateTrash();
    const current = actor._updateTrashCancellable;
    first.reject(failure);
    await old;
    assert.equal(current.is_cancelled(), false);
    second.resolve({has_attribute: () => true, get_attribute_uint32: () => 1});
    await next;
    assert.equal(actor.empty, false);
    assert.equal(actor._updateTrashCancellable, undefined);

    // Failed enumeration must close its handle, with the same uncancelled token.
    const fallback = make();
    let closed = false;
    fallback.location = {
        query_info_async: async () => { throw failure; },
        enumerate_children_async: async (_attr, _flags, _priority, token) => {
            assert.equal(token.is_cancelled(), false);
            return {
                next_files_async: async () => { throw failure; },
                close_async: async () => { closed = true; },
            };
        },
    };
    await fallback._updateTrash();
    assert.equal(closed, true);
    assert.equal(fallback._updateTrashCancellable, undefined);
}
console.log('Trash lifecycle: 6 regression scenarios passed across 3 docks.');
