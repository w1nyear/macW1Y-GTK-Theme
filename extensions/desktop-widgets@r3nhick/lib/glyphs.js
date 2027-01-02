// SPDX-License-Identifier: GPL-3.0-or-later
// Signs drawn by hand, each in a square of 100 x 100: weather and the few the
// icon theme lacks.
import {Cv, col, rrect} from './ui.js';

const P = Math.PI;
const fill = (cr, c) => { cr.setSourceRGBA(...c); cr.fill(); };
const line = (cr, c, w, ...pts) => { cr.setSourceRGBA(...c); cr.setLineWidth(w); cr.setLineCap(1); cr.setLineJoin(1); cr.moveTo(...pts[0]); pts.slice(1).forEach(p => cr.lineTo(...p)); cr.stroke(); };
const dot = (cr, c, x, y, r) => { cr.newSubPath(); cr.arc(x, y, r, 0, 2 * P); fill(cr, c); };

function sun(cr, c, x = 50, y = 50, k = 1) {
    dot(cr, c, x, y, 19 * k);
    for (let i = 0; i < 8; i++) {
        const a = i * P / 4, s = Math.sin(a), q = Math.cos(a);
        line(cr, c, 6.5 * k, [x + 29 * k * q, y + 29 * k * s], [x + 38 * k * q, y + 38 * k * s]);
    }
}
function moon(cr, c, x = 50, y = 50, k = 1) {
    cr.newSubPath();
    cr.arc(x, y, 30 * k, -0.28 * P, 1.05 * P);
    cr.arcNegative(x - 9 * k + 2 * k, y - 20 * k, 25 * k, 0.86 * P, 0.02 * P);
    cr.closePath();
    fill(cr, c);
}
function cloudPath(cr, x, y, k) { // its box is 76 x 46 around x, y
    cr.newSubPath();
    cr.arc(x - 22 * k, y + 8 * k, 15 * k, 0.5 * P, 1.45 * P);
    cr.arc(x - 3 * k, y - 5 * k, 20 * k, 1.1 * P, 1.82 * P);
    cr.arc(x + 23 * k, y + 7 * k, 16 * k, 1.42 * P, 0.5 * P);
    cr.closePath();
}
function cloud(cr, c, x = 50, y = 50, k = 1) { cloudPath(cr, x, y, k); fill(cr, c); }
// the part behind a cloud, with the gap SF Symbols leave around it
function behind(cr, draw, x, y, k) {
    cr.pushGroup();
    draw();
    cloudPath(cr, x, y, k);
    cr.setOperator(0); cr.setLineWidth(11 * k); cr.fillPreserve(); cr.stroke();
    cr.setOperator(2);
    cr.popGroupToSource(); cr.paint();
}
function drops(cr, c, n, y, len, w = 5.5) { for (let i = 0; i < n; i++) { const x = 50 + (i - (n - 1) / 2) * 15 + 3; line(cr, c, w, [x, y], [x - len * 0.45, y + len]); } }
function flakes(cr, c, n, y) { for (let i = 0; i < n; i++) dot(cr, c, 50 + (i - (n - 1) / 2) * 17, y + (i % 2) * 11, 4.6); }
function bolt(cr, c) {
    cr.moveTo(56, 58); cr.lineTo(40, 78); cr.lineTo(50, 78); cr.lineTo(45, 95); cr.lineTo(63, 72); cr.lineTo(52, 72); cr.closePath(); fill(cr, c);
}

// kinds: clear, partly, cloudy, fog, drizzle, rain, heavy, sleet, snow, thunder
export function Weather(kind, night, size, mono = null, o = {}) {
    const white = col(mono ?? '#ffffff'), y = mono ? white : col('#ffd426'), blue = mono ? white : col('#64d2ff'), lo = white;
    return Cv(size, size, cr => {
        cr.scale(size / 100, size / 100);
        const star = (x, yy, k) => night ? moon(cr, mono ? white : col('#ffffff'), x, yy, k) : sun(cr, y, x, yy, k);
        switch (kind) {
        case 'clear': star(50, 50, 1.12); break;
        case 'partly': behind(cr, () => star(night ? 66 : 63, 37, 0.84), 44, 60, 1); cloud(cr, lo, 44, 60, 1); break;
        case 'cloudy': behind(cr, () => cloud(cr, [...lo.slice(0, 3), 0.72], 66, 38, 0.7), 46, 57, 1.05); cloud(cr, lo, 46, 57, 1.05); break;
        case 'fog': cloud(cr, lo, 50, 38, 1); for (const q of [72, 86]) line(cr, [...lo.slice(0, 3), 0.75], 6, [20, q], [80, q]); break;
        case 'drizzle': cloud(cr, lo, 50, 38, 1); drops(cr, blue, 4, 72, 9); break;
        case 'rain': cloud(cr, lo, 50, 36, 1); drops(cr, blue, 4, 69, 18); break;
        case 'heavy': cloud(cr, lo, 50, 34, 1); drops(cr, blue, 5, 66, 26); break;
        case 'sleet': cloud(cr, lo, 50, 36, 1); drops(cr, blue, 2, 69, 18); flakes(cr, white, 3, 74); break;
        case 'snow': cloud(cr, lo, 50, 36, 1); flakes(cr, white, 4, 72); break;
        case 'thunder': cloud(cr, lo, 50, 36, 1); bolt(cr, mono ? white : y); break;
        }
    }, o);
}

const DRAW = {
    arrow: (cr, c) => { cr.moveTo(90, 10); cr.lineTo(56, 88); cr.lineTo(49, 51); cr.lineTo(12, 44); cr.closePath(); cr.setLineJoin(1); cr.setLineWidth(6); cr.setSourceRGBA(...c); cr.fillPreserve(); cr.stroke(); },
    news: (cr, c) => { cr.setSourceRGBA(...c); for (const pts of [[[14, 14], [40, 14], [86, 60], [86, 86], [60, 86], [14, 40]], [[58, 14], [86, 14], [86, 42]], [[14, 58], [42, 86], [14, 86]]]) { cr.moveTo(...pts[0]); pts.slice(1).forEach(p => cr.lineTo(...p)); cr.closePath(); cr.fill(); } },
    note: (cr, c) => { dot(cr, c, 30, 76, 14); dot(cr, c, 74, 66, 14); line(cr, c, 8, [40, 76], [40, 26], [84, 16], [84, 66]); cr.moveTo(36, 22); cr.lineTo(88, 10); cr.lineTo(88, 30); cr.lineTo(36, 42); cr.closePath(); fill(cr, c); },
    podcast: (cr, c) => { cr.setSourceRGBA(...c); cr.setLineWidth(8); cr.setLineCap(1); for (const r of [40, 25]) { cr.newSubPath(); cr.arc(50, 46, r, 0.75 * P, 0.25 * P); cr.stroke(); } dot(cr, c, 50, 44, 10); rrect(cr, 41, 58, 18, 34, 9); fill(cr, c); },
    tv: (cr, c) => { cr.setSourceRGBA(...c); cr.setLineWidth(7); rrect(cr, 9, 20, 82, 52, 9); cr.stroke(); line(cr, c, 7, [34, 86], [66, 86]); },
    bulb: (cr, c) => { cr.newSubPath(); cr.arc(50, 38, 27, 0.68 * P, 0.32 * P); cr.lineTo(62, 72); cr.lineTo(38, 72); cr.closePath(); fill(cr, c); line(cr, c, 6, [40, 81], [60, 81]); line(cr, c, 6, [44, 91], [56, 91]); },
    pin: (cr, c) => { cr.newSubPath(); cr.arc(50, 38, 27, 0.85 * P, 0.15 * P); cr.lineTo(50, 92); cr.closePath(); fill(cr, c); },
    house: (cr, c) => { cr.setLineJoin(1); cr.moveTo(50, 14); cr.lineTo(90, 48); cr.lineTo(80, 48); cr.lineTo(80, 86); cr.lineTo(20, 86); cr.lineTo(20, 48); cr.lineTo(10, 48); cr.closePath(); fill(cr, c); },
    hourglass: (cr, c) => { line(cr, c, 8, [26, 12], [74, 12]); line(cr, c, 8, [26, 88], [74, 88]); cr.moveTo(32, 14); cr.lineTo(68, 14); cr.lineTo(68, 30); cr.lineTo(54, 50); cr.lineTo(68, 70); cr.lineTo(68, 86); cr.lineTo(32, 86); cr.lineTo(32, 70); cr.lineTo(46, 50); cr.lineTo(32, 30); cr.closePath(); fill(cr, c); },
    layers: (cr, c) => { for (const [y, a] of [[62, 0.55], [46, 0.75], [30, 1]]) { cr.moveTo(50, y - 20); cr.lineTo(88, y); cr.lineTo(50, y + 20); cr.lineTo(12, y); cr.closePath(); fill(cr, [c[0], c[1], c[2], c[3] * a]); } },
    chart: (cr, c) => { line(cr, c, 8, [10, 66], [30, 44], [46, 58], [66, 26], [90, 40]); },
    book: (cr, c) => { cr.setSourceRGBA(...c); for (const f of [1, -1]) { cr.moveTo(50, 26); cr.curveTo(50 + 12 * f, 14, 50 + 30 * f, 14, 50 + 40 * f, 20); cr.lineTo(50 + 40 * f, 78); cr.curveTo(50 + 30 * f, 72, 50 + 12 * f, 72, 50 + 2 * f, 84); cr.closePath(); cr.fill(); } },
    flame: (cr, c) => { cr.moveTo(52, 8); cr.curveTo(56, 30, 82, 40, 78, 66); cr.curveTo(76, 84, 62, 92, 50, 92); cr.curveTo(34, 92, 21, 80, 22, 62); cr.curveTo(23, 50, 31, 44, 34, 34); cr.curveTo(40, 40, 42, 44, 42, 48); cr.curveTo(50, 40, 54, 24, 52, 8); fill(cr, c); },
    bolt: (cr, c) => { cr.moveTo(58, 6); cr.lineTo(22, 56); cr.lineTo(48, 56); cr.lineTo(40, 94); cr.lineTo(78, 42); cr.lineTo(52, 42); cr.closePath(); fill(cr, c); },
    play: (cr, c) => { cr.setLineJoin(1); cr.setLineWidth(8); cr.moveTo(28, 18); cr.lineTo(80, 50); cr.lineTo(28, 82); cr.closePath(); cr.setSourceRGBA(...c); cr.fillPreserve(); cr.stroke(); },
    pause: (cr, c) => { rrect(cr, 24, 16, 18, 68, 5); fill(cr, c); rrect(cr, 58, 16, 18, 68, 5); fill(cr, c); },
    next: (cr, c) => { for (const x of [8, 48]) { cr.moveTo(x, 26); cr.lineTo(x + 42, 50); cr.lineTo(x, 74); cr.closePath(); fill(cr, c); } },
    list: (cr, c) => { for (const y of [26, 50, 74]) { dot(cr, c, 17, y, 7); line(cr, c, 8, [36, y], [88, y]); } },
    drop: (cr, c) => { cr.moveTo(50, 8); cr.curveTo(60, 30, 80, 46, 80, 64); cr.curveTo(80, 82, 66, 93, 50, 93); cr.curveTo(34, 93, 20, 82, 20, 64); cr.curveTo(20, 46, 40, 30, 50, 8); fill(cr, c); },
};
export const sign = name => cr => DRAW[name](cr, [1, 1, 1, 1]);
export function Glyph(name, size, colour, o = {}) {
    return Cv(size, size, cr => { cr.scale(size / 100, size / 100); DRAW[name](cr, col(colour)); }, o);
}
export const drawGlyph = (cr, name, x, y, size, colour) => { cr.save(); cr.translate(x, y); cr.scale(size / 100, size / 100); DRAW[name](cr, col(colour)); cr.restore(); };
