// SPDX-License-Identifier: GPL-3.0-or-later
// What the Shortcuts widgets can do: a few actions of the system and every app.
import Gio from 'gi://Gio';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {tr} from '../lib/i18n.js';
import {shared} from '../lib/source.js';

const flip = (schema, key, a, b) => { const s = new Gio.Settings({schema_id: schema}); if (b === undefined) s.set_boolean(key, !s.get_boolean(key)); else s.set_string(key, s.get_string(key) === a ? b : a); };
const is = (schema, key, v) => { const s = new Gio.Settings({schema_id: schema}); return v === undefined ? s.get_boolean(key) : s.get_string(key) === v; };
const UI = 'org.gnome.desktop.interface', NL = 'org.gnome.settings-daemon.plugins.color', DND = 'org.gnome.desktop.notifications';

// {id, name, icon, color, on?, run}
export const ACTIONS = () => [
    {id: 'dark', name: tr('Dark Mode', 'Тёмный режим', 'Темний режим'), icon: 'weather-clear-night-symbolic', color: ['#5e5ce6', '#3634a3'], on: () => is(UI, 'color-scheme', 'prefer-dark'), run: () => flip(UI, 'color-scheme', 'prefer-dark', 'default')},
    {id: 'focus', name: tr('Do Not Disturb', 'Не беспокоить', 'Не турбувати'), icon: 'notifications-disabled-symbolic', color: ['#7d7aff', '#5856d6'], on: () => !is(DND, 'show-banners'), run: () => flip(DND, 'show-banners')},
    {id: 'night', name: tr('Night Light', 'Ночной свет', 'Нічне світло'), icon: 'night-light-symbolic', color: ['#ffb340', '#ff8a00'], on: () => is(NL, 'night-light-enabled'), run: () => flip(NL, 'night-light-enabled')},
    {id: 'shot', name: tr('Screenshot', 'Снимок экрана', 'Знімок екрана'), icon: 'camera-photo-symbolic', color: ['#64d2ff', '#0a84ff'], run: () => Main.screenshotUI.open()},
    {id: 'lock', name: tr('Lock Screen', 'Заблокировать', 'Заблокувати'), icon: 'system-lock-screen-symbolic', color: ['#8e8e93', '#636366'], run: () => Main.screenShield?.lock(true)},
    {id: 'search', name: tr('Search', 'Поиск', 'Пошук'), icon: 'system-search-symbolic', color: ['#30d158', '#248a3d'], run: () => Main.overview.show()},
    {id: 'trash', name: tr('Open Trash', 'Открыть Корзину', 'Відкрити Смітник'), icon: 'user-trash-symbolic', color: ['#ac8e68', '#7f6545'], run: () => Gio.AppInfo.launch_default_for_uri('trash:///', null)},
    {id: 'mute', name: tr('Mute', 'Без звука', 'Без звуку'), icon: 'audio-volume-muted-symbolic', color: ['#ff6482', '#ff2d55'], on: () => !!sink()?.is_muted, run: () => { const s = sink(); s?.change_is_muted(!s.is_muted); }},
];
const sink = () => Main.panel.statusArea.quickSettings?._volumeOutput?._output?._control?.get_default_sink?.() ?? null;
// redraws the buttons that show a state
export const states = shared('actions', s => {
    const ids = [[UI, 'color-scheme'], [DND, 'show-banners'], [NL, 'night-light-enabled']].map(([schema, key]) => { const g = new Gio.Settings({schema_id: schema}); return [g, g.connect(`changed::${key}`, () => s.changed())]; });
    s.value = true;
    return () => ids.forEach(([g, id]) => g.disconnect(id));
});
export const appList = () => Shell.AppSystem.get_default().get_installed().filter(a => a.should_show()).map(a => [`app:${a.get_id()}`, a.get_display_name()]).sort((a, b) => a[1].localeCompare(b[1]));
export const choices = () => [...ACTIONS().map(a => [a.id, a.name]), ...appList()];
export function find(id) {
    if (!id?.startsWith('app:')) return ACTIONS().find(a => a.id === id) ?? null;
    const app = Shell.AppSystem.get_default().lookup_app(id.slice(4));
    if (!app) return null;
    return {id, name: app.get_name(), gicon: app.get_icon() ?? null, color: ['#8e8e93', '#636366'], run: () => { Main.overview.hide(); app.activate(); }};
}
