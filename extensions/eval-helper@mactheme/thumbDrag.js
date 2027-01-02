// The part of the floating screenshot thumbnail that other applications can see.
// Only a window of a real client can start a drag that other windows accept, so this
// invisible one lies exactly over the thumbnail the shell draws, takes the pointer
// and tells the shell (one line on stdout per event) what the user does with it.
import Gdk from 'gi://Gdk?version=4.0';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

const [path, width, height, dark] = [ARGV[0], Number(ARGV[1]), Number(ARGV[2]), ARGV[3] === '1'];
const PAD = 5;

const say = (...words) => {
    print(words.join(' '));
};

Gtk.init();
const loop = new GLib.MainLoop(null, false);

const css = new Gtk.CssProvider();
const sheet = `
window.mac-thumb, window.mac-thumb > * { background: none; border: none; box-shadow: none; margin: 0; padding: 0; min-width: 0; min-height: 0; }
/* GTK never shows a window that has nothing at all to draw */
window.mac-thumb > .mac-thumb-area { background: rgba(127,127,127,0.008); }
.mac-thumb-card {
    padding: ${PAD}px; border-radius: 12px;
    background: ${dark ? 'rgba(34,34,38,0.88)' : 'rgba(248,248,252,0.90)'};
    border: 1px solid ${dark ? 'rgba(255,255,255,0.24)' : 'rgba(0,0,0,0.14)'};
    box-shadow: none;
}
.mac-thumb-card > * { border-radius: 8px; }
dragicon, dragicon > * { background: none; box-shadow: none; }
`;
if (css.load_from_string) css.load_from_string(sheet);
else css.load_from_data(sheet, -1);
Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), css, Gtk.STYLE_PROVIDER_PRIORITY_USER + 1);

const file = Gio.File.new_for_path(path);

const card = () => {
    const w = width - 2 * PAD - 2;
    const h = height - 2 * PAD - 2;
    let inner = null;
    try {
        const [, pw, ph] = GdkPixbuf.Pixbuf.get_file_info(path);
        // twice the size keeps it sharp on a HiDPI screen; cropped like the thumbnail
        const k = Math.max(w * 2 / pw, h * 2 / ph);
        const scaled = GdkPixbuf.Pixbuf.new_from_file_at_scale(path,
            Math.max(w * 2, Math.round(pw * k)), Math.max(h * 2, Math.round(ph * k)), false);
        const cut = scaled.new_subpixbuf(Math.floor((scaled.get_width() - w * 2) / 2),
            Math.floor((scaled.get_height() - h * 2) / 2), w * 2, h * 2);
        inner = new Gtk.Picture({
            paintable: Gdk.Texture.new_for_pixbuf(cut),
            can_shrink: true,
            overflow: Gtk.Overflow.HIDDEN,
        });
    } catch (_) {
        inner = new Gtk.Image({ icon_name: 'video-x-generic', pixel_size: 48 });
    }
    inner.set_size_request(w, h);
    const box = new Gtk.Box({ css_classes: ['mac-thumb-card'] });
    box.append(inner);
    return box;
};

const win = new Gtk.Window({
    title: 'macw1y-thumbnail',
    decorated: false,
    resizable: false,
    css_classes: ['mac-thumb'],
});
win.set_default_size(width, height);
const area = new Gtk.Box({ width_request: width, height_request: height, css_classes: ['mac-thumb-area'] });
win.set_child(area);

// made in advance: the drag must lift off without waiting for the picture to be read
const lifted = card();

let dragging = false;
const source = new Gtk.DragSource({ actions: Gdk.DragAction.COPY | Gdk.DragAction.MOVE });
let grip = [width / 2, height / 2];
source.connect('prepare', (_s, x, y) => {
    grip = [x, y];
    // the list as bytes: every application asks for it; the other form is for sandboxed
    // (Flatpak) ones, which get the file through the document portal
    const list = new TextEncoder().encode(`${file.get_uri()}\r\n`);
    return Gdk.ContentProvider.new_union([
        Gdk.ContentProvider.new_for_bytes('text/uri-list', new GLib.Bytes(list)),
        Gdk.ContentProvider.new_for_value(Gdk.FileList.new_from_array([file])),
    ]);
});
source.connect('drag-begin', (_s, drag) => {
    dragging = true;
    Gtk.DragIcon.get_for_drag(drag).set_child(lifted);
    drag.set_hotspot(Math.round(grip[0]), Math.round(grip[1]));
    say('drag-begin');
});
let refused = false;
source.connect('drag-cancel', () => {
    refused = true;
    return true; // no flight back: the shell shows the thumbnail in its place again
});
source.connect('drag-end', () => {
    dragging = false;
    say('drag-end', refused ? 'refused' : 'taken');
    refused = false;
});
area.add_controller(source);

const click = new Gtk.GestureClick({ button: 1 });
click.connect('released', () => {
    if (!dragging)
        say('click');
});
area.add_controller(click);

const motion = new Gtk.EventControllerMotion();
motion.connect('enter', () => say('enter'));
motion.connect('leave', () => say('leave'));
area.add_controller(motion);

const scroll = new Gtk.EventControllerScroll({ flags: Gtk.EventControllerScrollFlags.BOTH_AXES });
scroll.connect('scroll', (c, dx) => {
    const wheel = c.get_unit() === Gdk.ScrollUnit.WHEEL;
    say('scroll', wheel ? 'wheel' : 'touch', dx.toFixed(3), c.get_current_event_time());
    return true;
});
scroll.connect('scroll-end', () => say('scroll-end'));
area.add_controller(scroll);

win.connect('close-request', () => {
    loop.quit();
    return false;
});
win.present();
loop.run();
System.exit(0);
