// SPDX-License-Identifier: GPL-3.0-or-later
// All widgets. A module in widgets/ exports apps: [{id, name(), icon, kinds}]
// and a kind is {id, name(), desc(), sizes, options?(), build(ctx), open?}.
// options: [{key, label, type: 'choice'|'bool'|'text'|'city'|'folder'|'secret',
//   choices?: () => [[value, label]], def}]

const MODULES = ['batteries', 'calendar', 'clock', 'contacts', 'files', 'findmy', 'home', 'journal', 'music', 'news', 'notes', 'photos',
    'podcasts', 'reminders', 'screentime', 'shortcuts', 'stocks', 'tips', 'tv', 'weather'];

export const apps = [];
const kinds = new Map();
for (const m of MODULES) {
    try {
        const {app} = await import(`../widgets/${m}.js`);
        app.kinds.forEach(k => { k.app = app; kinds.set(k.id, k); });
        apps.push(app);
    } catch (e) { console.warn(`[widgets] ${m}: ${e}\n${e.stack ?? ''}`); }
}

const missing = {id: 'missing', name: () => '?', desc: () => '', sizes: ['small', 'medium', 'large', 'xlarge', 'xlportrait'], build: () => null, app: {id: 'missing', name: () => '?'}};
export const findKind = id => kinds.get(id) ?? missing;
export const hasKind = id => kinds.has(id);
export const defaults = kind => Object.fromEntries((kind.options?.() ?? []).map(o => [o.key, typeof o.def === 'function' ? o.def() : o.def]));
