


uniform sampler2D tex;
uniform float radius;
uniform float width;
uniform float height;
uniform int corners_top;
uniform int corners_bottom;
uniform int straight_corners;

uniform float clip_x0;
uniform float clip_y0;
uniform float clip_width;
uniform float clip_height;




float sdRoundRect(vec2 p, vec2 center, vec2 half_size, float r_top, float r_bottom) {
    vec2 local_p = p - center;
    float r = (local_p.y < 0.0) ? r_top : r_bottom;
    vec2 q = abs(local_p) - half_size + vec2(r);
    return min(max(q.x, q.y), 0.0) + length(max(q, vec2(0.0))) - r;
}

vec4 getTexture(vec2 uv) {
    return texture2D(tex, clamp(uv, 0.0, 1.0));
}

void main(void) {
    vec2 uv = cogl_tex_coord_in[0].xy;
    vec2 pos = uv * vec2(width, height);
    vec4 c = getTexture(uv);

    vec4 bounds;
    if (clip_width < 0. || clip_height < 0.) {
        bounds = vec4(clip_x0, clip_y0, clip_x0 + width, clip_y0 + height);
    } else {
        bounds = vec4(clip_x0, clip_y0, clip_x0 + clip_width, clip_y0 + clip_height);
    }

    vec2 half_size = vec2(bounds.z - bounds.x, bounds.w - bounds.y) * 0.5;
    vec2 center = vec2(bounds.x + bounds.z, bounds.y + bounds.w) * 0.5;


    half_size = max(half_size, vec2(1.0));
    float max_r = min(half_size.x, half_size.y);
    float r_val = (straight_corners != 0) ? 0.0 : clamp(radius, 0.0, max_r);
    float r_top = (corners_top != 0) ? r_val : 0.0;
    float r_bottom = (corners_bottom != 0) ? r_val : 0.0;

    float dist = sdRoundRect(pos, center, half_size, r_top, r_bottom);

    vec2 local_p = pos - center;
    float r_active = (local_p.y < 0.0) ? r_top : r_bottom;
    bool has_shadow_margin = (clip_x0 > 1.0 || clip_y0 > 1.0);
    bool in_corner_quad = (abs(local_p.x) > half_size.x - r_active) && (abs(local_p.y) > half_size.y - r_active);

    float fw = max(fwidth(dist), 1.25);
    float alpha = 1.0 - smoothstep(-0.75 * fw, 0.75 * fw, dist - 0.5);

    if (has_shadow_margin && !in_corner_quad) {
        alpha = 1.0;
    }

    vec3 out_rgb = c.rgb * alpha;
    float out_a = c.a * alpha;

    if (has_shadow_margin && in_corner_quad && dist > 0.0) {
        float max_margin = max(1.0, max(clip_x0, clip_y0));
        float radial_falloff = exp(-dist * 0.18) * (1.0 - smoothstep(max_margin * 0.55, max_margin, dist));
        float sh_a = clamp(0.11 * radial_falloff * (1.0 - alpha), 0.0, 1.0);
        out_a = out_a + sh_a * (1.0 - out_a);
    }

    cogl_color_out = vec4(out_rgb, out_a);
}
