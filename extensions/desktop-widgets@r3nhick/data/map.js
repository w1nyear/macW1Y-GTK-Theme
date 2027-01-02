// SPDX-License-Identifier: GPL-3.0-or-later
// A map around a point, put together from OpenStreetMap's tiles into one file.
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import {shared, fetch} from '../lib/source.js';

const DIR = `${GLib.get_user_cache_dir()}/macw1y/widgets/maps`;
export const map = (lat, lon, w, h, zoom = 13) => {
    const n = 2 ** zoom, x = (lon + 180) / 360 * n * 256, q = lat * Math.PI / 180, y = (1 - Math.log(Math.tan(q) + 1 / Math.cos(q)) / Math.PI) / 2 * n * 256;
    const left = Math.round(x - w / 2), top = Math.round(y - h / 2), id = `${zoom}-${left}-${top}-${w}x${h}`;
    return shared(`map:${id}`, s => {
        const file = `${DIR}/${id}.png`;
        if (GLib.file_test(file, GLib.FileTest.EXISTS)) { s.value = file; return; }
        const all = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, w, h), jobs = [];
        all.fill(0xe8e6dfff);
        for (let i = Math.floor(left / 256); i * 256 < left + w; i++) for (let j = Math.floor(top / 256); j * 256 < top + h; j++) {
            jobs.push(fetch(`https://tile.openstreetmap.org/${zoom}/${(i % n + n) % n}/${j}.png`).then(b => {
                const l = GdkPixbuf.PixbufLoader.new();
                l.write(b); l.close();
                const t = l.get_pixbuf(), dx = Math.max(0, i * 256 - left), dy = Math.max(0, j * 256 - top), sx = Math.max(0, left - i * 256), sy = Math.max(0, top - j * 256);
                const cw = Math.min(256 - sx, w - dx), ch = Math.min(256 - sy, h - dy);
                if (cw > 0 && ch > 0) (t.get_has_alpha() ? flat(t) : t).copy_area(sx, sy, cw, ch, all, dx, dy);
            }));
        }
        Promise.all(jobs).then(() => { GLib.mkdir_with_parents(DIR, 0o700); all.savev(file, 'png', [], []); s.set(file); }).catch(e => console.debug(`[widgets] map: ${e}`));
    });
};
const flat = t => t.composite_color_simple(t.get_width(), t.get_height(), GdkPixbuf.InterpType.NEAREST, 255, 8, 0xffffff, 0xffffff);
