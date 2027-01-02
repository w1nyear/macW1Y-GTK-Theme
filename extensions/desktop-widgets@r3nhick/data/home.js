// SPDX-License-Identifier: GPL-3.0-or-later
// Accessories of Home Assistant. Its address is in the widget's options, its
// token in the keyring.
import {shared, poll, fetchJson} from '../lib/source.js';

let Secret = null;
try { Secret = (await import('gi://Secret?version=1')).default; } catch (_) {}
const schema = () => Secret.Schema.new('org.macw1y.Widgets', Secret.SchemaFlags.NONE, {service: Secret.SchemaAttributeType.STRING});
const KEY = {service: 'home-assistant'}, CAN = ['light', 'switch', 'fan', 'cover', 'lock', 'climate', 'scene', 'script', 'media_player', 'vacuum', 'sensor', 'binary_sensor', 'input_boolean'];
const token = () => new Promise(ok => { if (!Secret) ok(null); else Secret.password_lookup(schema(), KEY, null, (_s, r) => { try { ok(Secret.password_lookup_finish(r)); } catch (_) { ok(null); } }); });
export function keep(text) { if (Secret && text) Secret.password_store(schema(), KEY, Secret.COLLECTION_DEFAULT, 'macW1Y Home widget', text.trim(), null, (_s, r) => { try { Secret.password_store_finish(r); home.now?.(); } catch (e) { console.warn(`[widgets] keyring: ${e.message}`); } }); }
const base = u => { const t = u.trim().replace(/\/+$/, ''); return /^https?:/.test(t) ? t : `http://${t}`; };
const ask = async (url, path, body) => { const t = await token(); if (!t) throw new Error('no token'); return fetchJson(base(url) + path, {headers: {Authorization: `Bearer ${t}`}, ...body ? {method: 'POST', body: JSON.stringify(body)} : {}}); };
const home = {now: null};
// value: {things: [{id, kind, name, state, on, unit, value}], failed}
export const things = url => shared(`home:${url}`, s => {
    const look = async () => {
        try {
            const l = (await ask(url, '/api/states')).map(e => ({id: e.entity_id, kind: e.entity_id.split('.')[0], name: e.attributes.friendly_name ?? e.entity_id, state: e.state, unit: e.attributes.unit_of_measurement ?? '', cls: e.attributes.device_class ?? '', temp: e.attributes.current_temperature, bright: e.attributes.brightness ? Math.round(e.attributes.brightness / 2.55) : null}))
                .filter(e => CAN.includes(e.kind) && e.state !== 'unavailable').map(e => ({...e, on: ['on', 'open', 'unlocked', 'playing', 'heat', 'cool', 'heat_cool', 'auto', 'cleaning'].includes(e.state)}));
            s.set({things: l});
        } catch (e) { console.debug(`[widgets] home: ${e.message}`); s.set({things: s.value?.things ?? [], failed: true}); }
    };
    home.now = look; s.look = look;
    const end = poll(15, look);
    return () => { home.now = null; end(); };
});
export async function press(url, t) {
    const call = {scene: 'scene/turn_on', script: 'script/turn_on', lock: t.on ? 'lock/lock' : 'lock/unlock', cover: 'cover/toggle', media_player: 'media_player/media_play_pause', vacuum: t.on ? 'vacuum/return_to_base' : 'vacuum/start', climate: t.on ? 'climate/turn_off' : 'climate/turn_on'}[t.kind] ?? `${t.kind}/toggle`;
    if (['sensor', 'binary_sensor'].includes(t.kind)) return;
    try { await ask(url, `/api/services/${call}`, {entity_id: t.id}); } catch (e) { console.warn(`[widgets] home: ${e.message}`); }
    things(url).look?.();
}
