// The switch of macOS 27 for the menus of the top panel: a 36x16 track with a
// 21x13 white knob that turns into a lens of clear glass while it is pressed or
// moving. Same drawing and same curves as src/mac_tahoe_switch.h, where their
// origin is explained; keep the two in step.
import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as utils from '../conveniences/utils.js';
import { set_uniform, upload_uniforms } from '../conveniences/shader_uniforms.js';

const H = 16, W = 36, KNOB_W = 21, KNOB_H = 13, PAD = 1.5;
const ROOM_X = 10, ROOM_TOP = 5, ROOM_BOTTOM = 12; // around the track, for the lens and its light
const FRAME = 1000 / 30;
const MOVE = [0, .29, .63, .85, .90, .935, .967, 1.008, 1.035, 1.055, 1.06, 1.055, 1.045, 1.035, 1.025, 1.015, 1.005, 1];
const TALL = [0, .01, .03, .10, .15, .11, .035, -.01, -.05, -.076, -.08, -.076, -.062, -.035, -.015, -.005, 0, 0];
const WIDE = [0, .01, 0, -.07, -.09, -.075, -.02, .04, .085, .11, .11, .105, .09, .065, .035, .015, .005, 0];
const TINT = [0, .04, .20, .42, .58, .71, .81, .88, .93, .97, 1];
const GROW = [0, .30, .78, .91, .96, 1];
const CLEAR = [0, .32, .60, .78, .88, .93, .97, 1];
const SHRINK = [0, .51, .73, .87, .93, 1];
const WHITEN = [0, .30, .53, .62, .68, .77, .87, .95, 1];

function at(v, ms) {
    const x = ms / FRAME, n = v.length;
    if (x <= 0) return v[0];
    if (x >= n - 1) return v[n - 1];
    const i = Math.floor(x), t = x - i;
    const a = v[Math.max(i - 1, 0)], b = v[i], c = v[i + 1], d = v[Math.min(i + 2, n - 1)];
    return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
}
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

const SHADER = `
uniform sampler2D tex;
uniform float area_w;
uniform float area_h;
uniform float size_w;
uniform float size_h;
uniform float lens_x;
uniform float lens_w;
uniform float lens_h;
uniform float white;
uniform float red;
uniform float green;
uniform float blue;
uniform float alpha;
uniform float hue;
uniform float dark;
const float U = ${H}.0;
float cap(vec2 p, vec2 h) {
    float r = min(h.x, h.y);
    vec2 q = abs(p) - (h - r);
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
vec4 over(vec4 p, vec3 c, float a) { return vec4(c * a + p.rgb * (1.0 - a), a + p.a * (1.0 - a)); }
void main() {
    vec4 u_area = vec4(area_w, area_h, size_w, size_h), u_lens = vec4(lens_x, lens_w, lens_h, white);
    vec4 u_color = vec4(red, green, blue, alpha);
    vec2 room = vec2(${W + ROOM_X * 2}.0, ${H + ROOM_TOP + ROOM_BOTTOM}.0);
    vec2 px = (cogl_tex_coord_in[0].st * u_area.xy - (u_area.xy - u_area.zw) * 0.667) / u_area.zw * room;
    float aa = 0.6 * room.x / u_area.z;
    vec2 track = px - vec2(${ROOM_X + W / 2}.0, ${ROOM_TOP + H / 2}.0), p = vec2(px.x - u_lens.x, track.y);
    vec2 h = u_lens.yz, half_track = vec2(${W / 2}.0, ${H / 2}.0);
    vec3 col = u_color.rgb;
    float ta = u_color.a, glass = 1.0 - white;
    float left = u_lens.x - ${ROOM_X}.0 - h.x, right = ${ROOM_X + W}.0 - u_lens.x - h.x;
    float goes_l = smoothstep(0.0, 0.35 * U, left), goes_r = smoothstep(0.0, 0.35 * U, right);
    float d = cap(p, h), inside = 1.0 - smoothstep(-aa, aa, d);

    vec4 o = vec4(0.0);
    o = over(o, col * 0.9, glass * ta * 0.13 * (1.0 - smoothstep(-0.25 * U, 0.5 * U, cap(p - vec2(0.0, 0.22 * U), h))));
    float t = 1.0 - smoothstep(-aa, aa, cap(track, half_track));
    o = over(o, col, t * ta);
    o = over(o, vec3(0.0), t * 0.16 * glass * (1.0 - smoothstep(0.0, 0.10 * U, d)));
    o = over(o, vec3(0.0), white * 0.09 * (1.0 - smoothstep(0.0, 0.4 * U, cap(p - vec2(0.0, 1.0), h))));

    float e = -d, rl = min(h.x, h.y), ax = h.x - rl;
    float mx = clamp(p.x, -ax, ax);
    float pull = 1.0 / (1.0 - 0.24 * glass * clamp((h.y - 0.4 * U) / (0.235 * U), 0.0, 1.0));
    vec2 s = vec2(mx + (p.x - mx) * pull, p.y * pull);
    t = 1.0 - smoothstep(-aa * 1.6, aa * 1.6, cap(vec2(track.x - p.x + s.x, s.y), half_track));
    float rim = h.y - 0.05 * U, core = 0.5 * U / pull, half_band = max(0.02 * U, (rim - core) * 0.5);
    float off = clamp((abs(p.y) - (rim + core) * 0.5) / half_band, -1.0, 1.0);
    float tip = 0.40 * U + half_band * 1.6 * (1.0 - sqrt(1.0 - off * off)), soft = 0.03 * U;
    float side = goes_l * (1.0 - smoothstep(tip - soft, tip + soft, p.x + h.x)) + goes_r * (1.0 - smoothstep(tip - soft, tip + soft, h.x - p.x));
    t = max(t, clamp(side, 0.0, 1.0) * glass);
    vec4 q = vec4(0.0);
    q = over(q, vec3(1.0), mix(0.55, 0.03, dark) * glass * (1.0 - t));
    q = over(q, min(col * (1.0 + 0.06 * glass), vec3(1.0)), t * ta);
    q = over(q, vec3(1.0), 0.20 * (goes_l * (1.0 - smoothstep(0.0, 0.40 * U, p.x + h.x)) + goes_r * (1.0 - smoothstep(0.0, 0.40 * U, h.x - p.x))) * glass);
    float up = e < U ? -p.y / rl : 0.0, line = 1.0 - smoothstep(0.035 * U, 0.085 * U, e);
    q = over(q, col * 0.55, glass * line * smoothstep(0.15, 0.95, up) * (0.35 + 0.5 * ta));
    q = over(q, vec3(1.0) - (vec3(1.0) - col) * hue, glass * line * smoothstep(-0.25, 0.9, -up) * 0.85);
    q = over(q, vec3(1.0), white);
    o = mix(o, q, inside);
    cogl_color_out = o * cogl_color_in.a + texture2D(tex, cogl_tex_coord_in[0].st) * 0.0;
}`;

// Registered once for each shell session, also when the extension is reloaded.
const GlassEffect = globalThis.__macTahoeSwitchEffect ??= utils.register_shader_effect({GTypeName: 'MacTahoeSwitchEffect'},
    class MacTahoeSwitchEffect extends Clutter.ShaderEffect {
        constructor() {
            super();
            utils.initialize_shader_effect(this, SHADER);
        }

        vfunc_paint_target(node, context) {
            const [ok, w, h] = this.get_target_size();
            if (ok) {
                // the texture is three pixels larger than what it shows
                set_uniform(this, 'area_w', w);
                set_uniform(this, 'area_h', h);
                set_uniform(this, 'size_w', w - 3);
                set_uniform(this, 'size_h', h - 3);
            }
            upload_uniforms(this);
            super.vfunc_paint_target(node, context);
        }
    }, SHADER);

/** accent: () => css colour. Returns {actor, getState, setState(on, animate)}. */
export function createSwitch(initial, onToggle, accent) {
    let state = Boolean(initial);
    let pos = state ? 1 : 0, from = pos, to = pos, tint = pos, tintFrom = pos;
    let size = 0, sizeFrom = 0, white = 1, whiteFrom = 1, jelly = 0, jellyVel = 0;
    let moveAt = 0, glassAt = 0, last = 0, now = 0;
    let glass = false, pressed = false, drag = null, grab = null;

    const actor = new St.Widget({
        style: `width: ${W}px !important; height: ${H}px !important; padding: 0 !important; margin: 0 !important; background: transparent !important; border: none !important; box-shadow: none !important;`,
        reactive: true, can_focus: true, clip_to_allocation: false,
        accessible_role: Atk.Role.TOGGLE_BUTTON,
        x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.CENTER,
        layout_manager: new Clutter.FixedLayout(),
    });
    const picture = new St.Widget({
        x: -ROOM_X, y: -ROOM_TOP, width: W + ROOM_X * 2, height: H + ROOM_TOP + ROOM_BOTTOM,
        style: 'background-color: rgba(0,0,0,0.01) !important; border: none !important; box-shadow: none !important;',
    });
    const effect = new GlassEffect();
    picture.add_effect(effect);
    actor.add_child(picture);

    const draw = () => {
        const [, a] = parse(accent());
        const ink = actor.get_stage() ? actor.get_theme_node().get_foreground_color() : null;
        const dark = !ink || ink.red + ink.green + ink.blue > 380;
        const offInk = dark ? 1 : 0, offA = dark ? 0.16 : 0.10, k = clamp(tint, 0, 1), alpha = offA + (1 - offA) * k;
        const color = [0, 1, 2].map(i => (offInk * offA * (1 - k) + a[i] * k) / alpha);
        const ms = moveAt ? now - moveAt : 1e6, way = Math.min(1, Math.abs(to - from)) * size;
        const wide = at(WIDE, ms) * way + jelly, tall = at(TALL, ms) * way - jelly * 0.75;
        const values = {
            lens_x: ROOM_X + PAD + KNOB_W / 2 + pos * (W - KNOB_W - PAD * 2),
            lens_w: (KNOB_W + (H * 1.96 - KNOB_W) * size) / 2 * (1 + wide),
            lens_h: (KNOB_H + (H * 1.27 - KNOB_H) * size) / 2 * (1 + tall),
            white: clamp(white, 0, 1),
            red: color[0], green: color[1], blue: color[2], alpha,
            hue: 0.45 * k, dark: dark ? 1 : 0,
        };
        for (const name in values) set_uniform(effect, name, values[name]);
    };
    const setGlass = on => {
        if (glass === on) return;
        glass = on;
        glassAt = now;
        sizeFrom = size;
        whiteFrom = white;
    };
    const rest = () => {
        timeline.stop();
        pos = from = tint = to;
        size = jelly = jellyVel = moveAt = glassAt = last = 0;
        white = 1;
        glass = false;
    };
    const timeline = new Clutter.Timeline({actor, duration: 1000, repeat_count: -1});
    const clock = () => GLib.get_monotonic_time() / 1000;
    const run = () => { if (!timeline.is_playing()) { last = 0; timeline.start(); } };
    timeline.connect('new-frame', () => {
        now = clock();
        const dt = last ? clamp((now - last) / 1000, 0, 0.035) : 0;
        last = now;
        const moved = moveAt ? now - moveAt : 1e6;
        if (drag?.on) {
            const was = pos;
            pos += (drag.to - pos) * (1 - Math.exp(-dt * 45));
            tint += ((pos >= 0.5 ? 1 : 0) - tint) * (1 - Math.exp(-dt * 8));
            const speed = dt > 0 ? Math.abs(pos - was) / dt : 0;
            jellyVel += ((clamp(speed * 0.02, 0, 0.11) - jelly) * 260 - jellyVel * 16) * dt;
            jelly += jellyVel * dt;
        } else {
            jelly *= Math.exp(-dt * 12);
            if (moveAt) {
                pos = from + (to - from) * at(MOVE, moved);
                tint = tintFrom + (to - tintFrom) * at(TINT, moved);
                if (!pressed && moved > 230) setGlass(false);
                if (moved > (MOVE.length - 1) * FRAME) moveAt = 0;
            } else if (!pressed) {
                setGlass(false);
            }
        }
        const ms = glassAt ? now - glassAt : 1e6;
        size = glass ? sizeFrom + (1 - sizeFrom) * at(GROW, ms) : sizeFrom * (1 - at(SHRINK, ms));
        white = glass ? whiteFrom * (1 - at(CLEAR, ms)) : whiteFrom + (1 - whiteFrom) * at(WHITEN, ms);
        if (!drag?.on && !moveAt && Math.abs(jelly) <= 0.002 && ms >= 300) {
            if (pressed) timeline.stop();
            else rest();
        }
        draw();
    });
    const moveTo = (on, animate) => {
        state = on;
        to = on ? 1 : 0;
        if (!animate || !actor.mapped || !St.Settings.get().enable_animations) {
            rest();
            draw();
            return;
        }
        now = clock();
        from = pos;
        tintFrom = tint;
        moveAt = now;
        setGlass(true);
        run();
    };
    const toggled = on => {
        const changed = on !== state;
        moveTo(on, true);
        if (changed) onToggle?.(state);
    };

    const endGrab = () => { grab?.dismiss(); grab = null; };
    actor.connect('button-press-event', (_a, ev) => {
        if (ev.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
        now = clock();
        pressed = true;
        drag = {x: ev.get_coords()[0], from: pos, to: pos, on: false};
        setGlass(true);
        run();
        grab = global.stage.grab(actor);
        return Clutter.EVENT_STOP;
    });
    actor.connect('motion-event', (_a, ev) => {
        if (!drag) return Clutter.EVENT_PROPAGATE;
        const dx = (ev.get_coords()[0] - drag.x) / (actor.get_transformed_size()[0] / W || 1);
        if (!drag.on && Math.abs(dx) > 3) {
            drag.on = true;
            moveAt = 0;
        }
        if (drag.on) {
            const raw = drag.from + dx / (W - KNOB_W - PAD * 2), inside = clamp(raw, 0, 1);
            drag.to = inside + clamp((raw - inside) * 0.10, -0.12, 0.12);
            run();
        }
        return Clutter.EVENT_STOP;
    });
    actor.connect('button-release-event', () => {
        if (!drag) return Clutter.EVENT_PROPAGATE;
        const on = drag.on ? drag.to >= 0.5 : !state;
        drag = null;
        pressed = false;
        endGrab();
        toggled(on);
        return Clutter.EVENT_STOP;
    });
    actor.connect('key-press-event', (_a, ev) => {
        if (![Clutter.KEY_space, Clutter.KEY_Return, Clutter.KEY_KP_Enter].includes(ev.get_key_symbol())) return Clutter.EVENT_PROPAGATE;
        toggled(!state);
        return Clutter.EVENT_STOP;
    });
    actor.connect('notify::mapped', () => {
        if (!actor.mapped) {
            drag = null;
            pressed = false;
            endGrab();
            rest();
        }
        draw();
    });
    actor.connect('style-changed', () => draw());
    actor.connect('destroy', () => {
        endGrab();
        timeline.stop();
    });
    draw();
    return {actor, getState: () => state, setState: (on, animate = false) => {
        if (Boolean(on) !== state || !animate) moveTo(Boolean(on), animate);
    }};
}

function parse(css) {
    const m = /^#([0-9a-f]{6})/i.exec(css), n = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(css);
    if (m) return [true, [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16) / 255)];
    return n ? [true, [n[1], n[2], n[3]].map(x => x / 255)] : [false, [0, 0.478, 1]];
}
