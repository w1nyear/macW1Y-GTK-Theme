// SPDX-License-Identifier: GPL-3.0-or-later
// Asks for a folder and prints its path.
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import system from 'system';

Gtk.init();
const loop = new GLib.MainLoop(null, false);
new Gtk.FileDialog({title: system.programArgs[0] ?? '', modal: false}).select_folder(null, null, (d, r) => {
    try { print(d.select_folder_finish(r).get_path()); } catch (e) { if (!e.matches?.(Gtk.DialogError, Gtk.DialogError.DISMISSED)) printerr(`${e}`); }
    loop.quit();
});
loop.run();
