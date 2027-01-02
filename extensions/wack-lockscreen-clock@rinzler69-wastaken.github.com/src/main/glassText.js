import { CUTS } from './clockFont.js';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import PangoCairo from 'gi://PangoCairo';
import Pango from 'gi://Pango';
import St from 'gi://St';

// The glass of the lock screen: the date, the time and the password field.
//
// One texture holds two equally large halves: on top the wallpaper that lies behind the
// glass, below it its shape (the time in red, the date in green, the field in blue). The shader bends the
// upper half at the edges of the shape in the lower one and shows only the shape.

const DECLARATIONS = `
uniform float width;
uniform float height;
uniform float soften;
uniform float bright;
// Clutter makes the texture a little larger: two pixels before and one after the actor
#define size vec2(width, height)
#define half_way ((size.y - 3.0) * 0.5)

vec3 textAt(vec2 p) {
    p = clamp(p, vec2(0.5), vec2(size.x - 3.5, half_way - 0.5));
    return texture2D(cogl_sampler0, (p + vec2(2.0, 2.0 + half_way)) / size).rgb;
}

vec3 wallAt(vec2 p) {
    p = clamp(p, vec2(1.0), vec2(size.x - 4.0, half_way - 1.0));
    return texture2D(cogl_sampler0, (p + 2.0) / size).rgb;
}
`;

const CODE = `
vec2 p = cogl_tex_coord_in[0].xy * size - 2.0;
vec4 result = vec4(0.0);

if (p.y < half_way) {
    vec3 here = textAt(p);
    float cover = clamp(here.r + here.g + here.b, 0.0, 1.0);

    // macOS softens the corners of the figures a little
    if (soften > 0.5 && here.r > 0.0 && here.g + here.b == 0.0) {
        float soft = here.r;
        for (int i = 0; i < 12; i++) {
            float a = float(i) * 2.39996;
            soft += textAt(p + vec2(cos(a), sin(a)) * 4.0 * sqrt((float(i) + 0.5) / 12.0)).r;
        }
        here.r = smoothstep(0.38, 0.60, soft / 13.0) * step(0.02, here.r);
        cover = here.r;
    }

    // how deep inside a stroke this point is, and where its nearest edge is
    vec3 mass = here;
    vec2 toEdge = vec2(0.0);
    for (int i = 0; i < 36; i++) {
        float a = float(i) * 2.39996;
        float r = 7.5 * sqrt((float(i) + 0.5) / 36.0);
        vec2 d = vec2(cos(a), sin(a)) * r;
        vec3 m = textAt(p + d);
        mass += m;
        toEdge -= d * (m.r + m.g + m.b);
    }
    mass /= 37.0;
    float depth = mass.r + mass.g + mass.b;

    if (depth > 0.002) {
        float date = clamp(mass.g / depth, 0.0, 1.0);
        float shape = clamp(mass.b / depth, 0.0, 1.0);
        float len = length(toEdge);
        vec2 n = len > 0.5 ? toEdge / len : vec2(0.0);
        float edge = clamp((0.96 - depth) / 0.46, 0.0, 1.0) * (1.0 - date) * (1.0 - shape);

        vec3 wall = vec3(0.0);
        vec2 from = p - n * edge * edge * 16.0;
        for (int i = 0; i < 16; i++) {
            float a = float(i) * 2.39996;
            float r = 9.0 * sqrt((float(i) + 0.5) / 16.0);
            wall += wallAt(from + vec2(cos(a), sin(a)) * r);
        }
        wall /= 16.0;

        float light = dot(wall, vec3(0.299, 0.587, 0.114));
        vec3 glass = mix(vec3(light), wall, 1.25);
        // white glass would be lost on a white wall: there it is smoked
        vec3 body = mix(vec3(1.0), wall * 0.22, bright);
        glass = mix(glass, body, mix(mix(0.43, 0.88, date), 0.20, shape));

        float facing = dot(n, normalize(vec2(-0.5, -0.86)));
        float shine = pow(max(facing, 0.0), 1.6) + 0.55 * pow(max(-facing, 0.0), 2.2);
        glass *= 1.0 - 0.17 * edge * (1.0 - min(shine, 1.0));
        glass = mix(glass, vec3(1.0), clamp(shine * edge * edge * mix(0.95, 0.62, shape), 0.0, 0.92));

        // the password field is flat and dark: no refraction, no shine, no shadow
        glass = mix(glass, wall * 0.46 + 0.105, shape);

        float shadow = (1.0 - shape) * (1.0 - cover) * smoothstep(0.0, 0.75, depth) * (0.05 + 0.20 * light);
        result = vec4(clamp(glass, 0.0, 1.0) * cover, cover + shadow);
    }
}
cogl_color_out = result * cogl_color_in.a;
`;

const LegacyEffect = Clutter.ShaderEffect.prototype.set_shader_source ? GObject.registerClass(
class WackGlassTextEffect extends Clutter.ShaderEffect {
    _init() {
        super._init();
        this.set_shader_source(`uniform sampler2D cogl_sampler0;\n${DECLARATIONS}\nvoid main() {${CODE}}`);
    }
}) : null;

function newEffect() {
    if (LegacyEffect)
        return new LegacyEffect();
    const snippet = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, DECLARATIONS, null);
    snippet.set_replace(CODE);
    return Clutter.ShaderEffect.new_with_snippet(snippet);
}

const PAD = 16;
const WIDER = 32;

const Glass = GObject.registerClass(
class WackGlass extends Clutter.Actor {
    /** @param {Function} getWallpaper - returns the actor with the wallpaper behind the glass */
    _init(getWallpaper) {
        super._init({ name: 'wack-glass', reactive: false });
        this._getWallpaper = getWallpaper;

        this._behind = new Clutter.Actor({ clip_to_allocation: true });
        this._clone = new Clutter.Clone();
        this._behind.add_child(this._clone);
        this._mask = new St.Widget({
            style: 'background-color: #000000;',
            clip_to_allocation: true,
        });
        this.add_child(this._behind);
        this.add_child(this._mask);

        this._effect = newEffect();
        this._effect.set_uniform_value('bright', 1e-6);
        this._effect.set_uniform_value('soften', 1 - 1e-6);
        this.add_effect(this._effect);

        // what lies behind it and where it is may change at any time, so look every frame
        this._drawn = '';
        global.stage.connectObject('before-update', () => this._follow(), this);
    }

    /** Covers this area, given in the coordinates of the parent. */
    _cover(x, y, w, h) {
        const wallpaper = this._getWallpaper();
        const [wx, wy] = wallpaper?.get_transformed_position() ?? [NaN, NaN];
        if (!Number.isFinite(wx + wy) || !(w > 0 && h > 0 && w < 4096 && h < 2048))
            return false;

        this.set_position(x, y);
        this.set_size(w, h * 2);
        this.set_clip(0, 0, w, h * 2);
        this._behind.set_size(w, h);
        this._mask.set_position(0, h);
        this._mask.set_size(w, h);

        if (this._clone.source !== wallpaper)
            this._clone.source = wallpaper;
        const [px, py] = [this.get_parent().x, this.get_parent().y];
        this._clone.set_position(wx - px - x, wy - py - y);
        // never whole numbers: those would be passed on as integers
        this._effect.set_uniform_value('width', w + 3 - 1e-6);
        this._effect.set_uniform_value('height', h * 2 + 3 - 1e-6);
        return true;
    }
});

/** The time in red, in the shape its font asks for. */
function drawFigures(area, label) {
    const cr = area.get_context();
    const text = label.clutter_text;
    const look = label._wackLook ?? {};
    const kept = text.get_layout();
    const layout = kept.copy();
    layout.set_width(-1);
    layout.set_ellipsize(Pango.EllipsizeMode.NONE);
    const font = (kept.get_font_description() ?? text.font_description).copy();
    if (look.family) {
        font.set_family(look.family);
        font.set_weight(look.weight);
        if (look.scale)
            font.set_absolute_size(font.get_size() * (font.get_size_is_absolute() ? 1 : 96 / 72) * look.scale);
        // Pango only offers such a font in two weights, its axis has them all
        if (look.variable)
            font.set_variations(`wght=${look.weight}`);
        layout.set_font_description(font);
    }
    const shift = (text.width - layout.get_pixel_size()[0]) / 2;
    const drop = (kept.get_baseline() - layout.get_baseline()) / Pango.SCALE;
    const [ox, oy] = text.get_layout_offsets();
    const [x0, y0] = [WIDER + text.x + ox + shift, text.y + oy + drop];

    cr.moveTo(x0, y0);
    PangoCairo.layout_path(cr, layout);
    cr.setSourceRGB(1, 0, 0);
    if (look.rail) {
        // only the two edges of each stroke
        cr.setLineWidth(5.5);
        cr.clipPreserve();
        cr.stroke();
    } else {
        if (look.heaviest < look.weight) {
            cr.setLineWidth((look.weight - look.heaviest) * 0.016);
            cr.strokePreserve();
        }
        cr.fill();
    }

    if (look.stencil) {
        const base = layout.get_baseline() / Pango.SCALE;
        const cap = base - 0.716 * 134;
        cr.setSourceRGB(0, 0, 0);
        cr.setLineWidth(Math.max(4, (base - cap) * 0.055));
        [...label.text].forEach((char, i) => {
            const box = layout.index_to_pos(i);
            const [left, width] = [box.x / Pango.SCALE, box.width / Pango.SCALE];
            for (const [ax, ay, bx, by] of CUTS[char] ?? []) {
                cr.moveTo(x0 + left + ax * width, y0 + cap + ay * (base - cap));
                cr.lineTo(x0 + left + bx * width, y0 + cap + by * (base - cap));
                cr.stroke();
            }
        });
    }
    cr.$dispose();
}

/** The time and the date made of glass. */
export const GlassText = GObject.registerClass(
class WackGlassText extends Glass {
    /**
     * @param {St.Label} time - stays in place for the layout, but is no longer drawn itself
     * @param {St.Label} date - the same
     * @param {Function} getWallpaper - see Glass
     */
    _init(time, date, getWallpaper) {
        super._init(getWallpaper);
        const figures = new St.DrawingArea();
        figures.connect('repaint', () => drawFigures(figures, time));
        const copy = new St.Label();
        copy.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._mask.add_child(figures);
        this._mask.add_child(copy);
        this.connect('destroy', () => {
            if (this._repaintId)
                GLib.source_remove(this._repaintId);
            this._repaintId = 0;
        });
        this._pairs = [{ label: time, copy: figures }, { label: date, copy, color: '#00ff00' }];
    }

    /** @param {number} bright - 0 for most wallpapers, 1 where white would not be seen */
    setBright(bright) {
        this._effect.set_uniform_value('bright', Math.min(1, bright) - 1e-6);
        this._effect.queue_repaint();
    }

    sync() {
        this._drawn = '';
        // without a new frame nobody would look
        this.queue_redraw();
    }

    /** Asked for within a frame, a repaint would only be seen with the next change. */
    _repaintSoon(figures) {
        this._repaintId ||= GLib.idle_add(GLib.PRIORITY_HIGH_IDLE, () => {
            this._repaintId = 0;
            figures.queue_repaint();
            this._effect.queue_repaint();
            return GLib.SOURCE_REMOVE;
        });
    }

    _follow() {
        const wallpaper = this._getWallpaper();
        if (!this.mapped || !wallpaper)
            return;
        const { x: px, y: py } = this.get_parent();
        const key = [px, py, ...wallpaper.get_transformed_position(), wallpaper.width, wallpaper.height,
            ...this._pairs.flatMap(({ label }) =>
                [label.x, label.y, label.width, label.height, label.text, label.get_style(),
                    JSON.stringify(label._wackLook)])].join();
        if (key === this._drawn)
            return;

        const x = Math.floor(Math.min(...this._pairs.map(({ label }) => label.x))) - WIDER - PAD;
        const y = Math.floor(Math.min(...this._pairs.map(({ label }) => label.y))) - PAD;
        const right = Math.max(...this._pairs.map(({ label }) => label.x + label.width));
        const bottom = Math.max(...this._pairs.map(({ label }) => label.y + label.height));
        if (!this._cover(x, y, Math.ceil(right) + WIDER + PAD - x, Math.ceil(bottom) + PAD - y))
            return;
        this._drawn = key;

        for (const { label, copy, color } of this._pairs) {
            // wider: another font may need more room, and tight letter spacing would cut the last figure
            copy.set_position(label.x - x - WIDER, label.y - y);
            copy.set_size(label.width + WIDER * 2, label.height);
            // the label itself only keeps the place now
            label.clutter_text.opacity = 0;
            if (!color) {
                this._effect.set_uniform_value('soften', label._wackLook?.rail ? 1e-6 : 1 - 1e-6);
                this._repaintSoon(copy);
                continue;
            }
            const style = (label.get_style() ?? '')
                .replace(/(^|;)\s*color:[^;]*/g, '')
                .replace(/text-shadow:[^;]*/g, '')
                // an empty declaration would take the colour after it along
                .split(';').map(part => part.trim()).filter(Boolean).join('; ');
            copy.style_class = label.style_class;
            copy.set_style(`${style}; color: ${color} !important; text-shadow: none !important;`);
            copy.ensure_style();
            const text = label.clutter_text;
            copy.clutter_text.set_text(text.text);
            copy.clutter_text.set_line_alignment(text.get_line_alignment());
            copy.clutter_text.set_x_align(text.get_x_align());
        }
    }
});

/** Round glass behind other actors, such as the password field. */
export const GlassCapsules = GObject.registerClass(
class WackGlassCapsules extends Glass {
    /**
     * @param {Function} getActors - the actors to lie behind, at the moment
     * @param {Function} getWallpaper - see Glass
     */
    _init(getActors, getWallpaper) {
        super._init(getWallpaper);
        this._getActors = getActors;
    }

    _follow() {
        const actors = this._getActors().filter(actor => actor?.mapped);
        const opacity = actors[0]?.get_paint_opacity() ?? 0;
        if (this.opacity !== opacity)
            this.opacity = opacity;
        this.visible = opacity > 0;
        if (!this.visible)
            return;

        const boxes = actors.map(actor => {
            const [x, y] = actor.get_transformed_position();
            return [x, y, ...actor.get_transformed_size()].map(Math.round);
        });
        const key = boxes.join();
        if (key === this._drawn)
            return;

        const [px, py] = [this.get_parent().x, this.get_parent().y];
        const x = Math.min(...boxes.map(b => b[0])) - PAD;
        const y = Math.min(...boxes.map(b => b[1])) - PAD;
        const w = Math.max(...boxes.map(b => b[0] + b[2])) + PAD - x;
        const h = Math.max(...boxes.map(b => b[1] + b[3])) + PAD - y;
        if (!this._cover(x - px, y - py, w, h))
            return;
        this._drawn = key;
        this._mask.destroy_all_children();
        for (const [bx, by, bw, bh] of boxes) {
            this._mask.add_child(new St.Widget({
                style: `background-color: #0000ff; border-radius: ${Math.round(bh / 2)}px;`,
                x: bx - x, y: by - y, width: bw, height: bh,
            }));
        }
    }
});
