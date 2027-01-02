// SPDX-License-Identifier: GPL-3.0-or-later
// Colours of a widget. Three looks, as in macOS 27:
//   full   the widget's own colours, light or dark
//   clear  glass, and everything on it white (monochrome)
//   tinted the same on glass in the colour of the tint
const SYS = { // Apple's system colours: [light, dark]
    red: ['#ff383c', '#ff4245'], orange: ['#ff8d28', '#ff9230'], yellow: ['#ffcc00', '#ffd600'],
    green: ['#34c759', '#30d158'], mint: ['#00c8b3', '#00dac3'], teal: ['#00c3d0', '#00d2e0'],
    cyan: ['#00c0e8', '#3cd3fe'], blue: ['#0088ff', '#0091ff'], indigo: ['#6155f5', '#6d7cff'],
    purple: ['#cb30e0', '#db34f2'], pink: ['#ff2d55', '#ff375f'], brown: ['#ac7f5e', '#b78a66'],
    gray: ['#8e8e93', '#8e8e93'],
};

export function rgb(hex) {
    const m = String(hex).match(/^rgba?\(([^)]+)\)/);
    if (m) return m[1].split(',').slice(0, 3).map(v => Number(v) / 255);
    let h = String(hex).replace('#', '');
    if (h.length === 3) h = [...h].map(c => c + c).join('');
    return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255);
}
export const css = (c, a = 1) => `rgba(${c.map(v => Math.round(v * 255)).join(',')},${a})`;
export const alpha = (hex, a) => css(rgb(hex), a);

export function palette({look = 'full', dark = false, accent = '#0088ff'}) {
    const mono = look !== 'full';
    const ink = mono || dark ? '#ffffff' : '#000000'; // a tint colours the glass, not the text
    const light = !mono && !dark;
    return {
        look, mono, dark: mono || dark,
        bg: mono ? 'transparent' : dark ? '#1e1e20' : '#ffffff',
        text: alpha(ink, mono ? dark ? 0.82 : 0.9 : light ? 0.86 : 0.92),
        sec: alpha(ink, mono ? dark ? 0.6 : 0.68 : light ? 0.5 : 0.55),
        ter: alpha(ink, mono ? 0.5 : light ? 0.27 : 0.28),
        sep: alpha(ink, mono ? 0.22 : light ? 0.1 : 0.14),
        fill: alpha(ink, mono ? 0.16 : light ? 0.06 : 0.1),
        fill2: alpha(ink, mono ? 0.26 : light ? 0.11 : 0.18),
        ink, accent: mono ? ink : accent,
        // a system colour; in the monochrome looks there is one colour only
        c: name => mono ? ink : (SYS[name] ?? [name, name])[dark ? 1 : 0],
        // for content that sits on its own coloured card (weather, stocks)
        on(a = 1) { return mono ? alpha(ink, a * (dark ? 0.82 : 0.9)) : `rgba(255,255,255,${a})`; },
    };
}
