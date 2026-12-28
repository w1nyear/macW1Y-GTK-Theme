#ifndef MAC_TAHOE_SWITCH_H
#define MAC_TAHOE_SWITCH_H

#include <gtk/gtk.h>
#include <adwaita.h>
#include <math.h>

typedef struct {
    double pos;          /* 0.0 (OFF) .. 1.0 (ON) */
    double pos_vel;
    double start_pos;
    double target_pos;
    double glass_alpha;  /* 0.0 (white pill) .. 1.0 (enlarged Liquid Glass lens) */
    double stretch_x;    /* -1.0 (left drag) .. +1.0 (right drag) */
    double stretch_vel;
    double squash;       /* 0.0 .. 0.35 height squash & width expand */
    double squash_vel;
    double drag_last_pos;
    double drag_target_pos;
    double drag_vel;
    double drag_over;
    gint64 drag_last_us;
    gint64 last_tick_us;
    gboolean dragging;
    gboolean pressed;
    gint64 anim_start_us;
    guint anim_mode;     /* 0=idle, 1=click-morph, 2=release-fade */
    guint tick_id;
    GtkWidget *widget;
} MacTahoeSwitchData;

static void (*orig_switch_map)(GtkWidget *w) = NULL;
static void (*orig_switch_unmap)(GtkWidget *w) = NULL;
static void (*orig_switch_snapshot)(GtkWidget *w, GtkSnapshot *snapshot) = NULL;

static const char *MAC_TAHOE_SWITCH_FRAG =
    "uniform sampler2D u_source;\n"
    "uniform vec4 u_lens;\n"        /* cx, cy, half_w, half_h in shader coords */
    "uniform vec4 u_track_color;\n" /* r, g, b, a of active/inactive track */
    "uniform float u_alpha;\n"
    "uniform float u_pos;\n"        /* 0.0 (OFF/left) .. 1.0 (ON/right) */
    "uniform float u_stretch;\n"    /* -1.25 .. +1.25 directional jelly stretch */
    "uniform float u_squash;\n"     /* 0.0 .. 0.45 velocity/drag squash */
    "float sdCapsule(vec2 p, vec2 b, float r) {\n"
    "    vec2 q = abs(p) - b + vec2(r);\n"
    "    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;\n"
    "}\n"
    "vec2 sdCapsuleDir(vec2 p, vec2 b, float r) {\n"
    "    vec2 q = abs(p) - b + vec2(r);\n"
    "    vec2 s = vec2(p.x < 0.0 ? -1.0 : 1.0, p.y < 0.0 ? -1.0 : 1.0);\n"
    "    if (q.x > 0.0 && q.y > 0.0) return normalize(q) * s;\n"
    "    return (q.x > q.y) ? vec2(s.x, 0.0) : vec2(0.0, s.y);\n"
    "}\n"
    "/* Желейна деформація простору: витягує бік, у який тягнуть, і помітно приплюскує висоту */\n"
    "vec2 jellyWarp(vec2 p, vec2 b, float stretch, float squash) {\n"
    "    float nx = clamp(p.x / max(b.x, 1.0), -1.6, 1.6);\n"
    "    float sDir = (stretch >= 0.0) ? 1.0 : -1.0;\n"
    "    float sMag = min(abs(stretch), 1.5);\n"
    "    float pullSide = smoothstep(-0.35, 1.0, nx * sDir) * sMag;\n"
    "    float waist = exp(-nx * nx * 1.6) * (sMag * 0.16 + squash * 0.18);\n"
    "    float xScale = 1.0 + squash * 0.72 + pullSide * 1.15;\n"
    "    float yScale = max(0.38, 1.0 - squash * 0.62 - pullSide * 0.34 - waist);\n"
    "    return vec2(p.x / xScale, p.y / yScale);\n"
    "}\n"
    "vec3 sampleInnerScene(vec2 pt, vec2 bIn, float rIn, float dir, vec3 trackCol, vec3 shellCol) {\n"
    "    vec2 pIn = pt - vec2(-dir * 3.5, 0.0);\n"
    "    float dIn = sdCapsule(pIn, bIn, rIn);\n"
    "    float inMask = 1.0 - smoothstep(-1.0, 1.0, dIn);\n"
    "    vec3 innerFill = mix(trackCol * 0.90 + vec3(0.06), trackCol, 0.85);\n"
    "    return mix(shellCol, innerFill, inMask);\n"
    "}\n"
    "void mainImage(out vec4 fragColor, in vec2 fragCoord, in vec2 resolution, in vec2 uv) {\n"
    "    vec4 base = GskTexture(u_source, uv);\n"
    "    vec2 pRaw = fragCoord - u_lens.xy;\n"
    "    vec2 b = u_lens.zw;\n"
    "    vec2 p = jellyWarp(pRaw, b, u_stretch, u_squash);\n"
    "    float r = min(b.x, b.y);\n"
    "    float d = sdCapsule(p, b, r);\n"
    "    float feather = 1.0;\n"
    "    float mask = (1.0 - smoothstep(-feather, feather, d)) * clamp(u_alpha, 0.0, 1.0);\n"
    "    if (mask <= 0.001) { fragColor = base; return; }\n"
    "    vec2 n2d = sdCapsuleDir(p, b, r);\n"
    "    float bevelW = clamp(min(b.x, b.y) * 0.85, 5.0, 12.0);\n"
    "    float depth = clamp(-d / bevelW, 0.0, 1.0);\n"
    "    float u = 1.0 - depth;\n"
    "    float slope = pow(u, 3.2) * 1.18;\n"
    "    vec3 normal = vec3(n2d * sin(slope), cos(slope));\n"
    "    vec3 refr = refract(vec3(0.0, 0.0, -1.0), normal, 1.0 / 1.56);\n"
    "    float dir = mix(-1.0, 1.0, clamp(u_pos, 0.0, 1.0));\n"
    "    vec2 bIn = vec2(max(2.0, b.x * 0.62), max(2.0, b.y * 0.48));\n"
    "    float rIn = min(bIn.x, bIn.y);\n"
    "    vec3 trackCol = clamp(u_track_color.rgb, 0.0, 1.0);\n"
    "    vec3 shellCol = vec3(0.11, 0.115, 0.128);\n"
    "    /* Оптична рефракція Снеліуса: refr.xy спрямований всередину (-n2d), тому p + refrPull заломлює внутрішній фон вверх і вниз на краї лінзи */\n"
    "    float edgeDamp = smoothstep(0.0, feather * 1.2, -d);\n"
    "    vec2 refrPull = vec2(refr.x * 9.0, refr.y * 22.0) * edgeDamp;\n"
    "    vec2 pRefr = p + refrPull;\n"
    "    vec2 chOff = n2d * 1.35 * edgeDamp;\n"
    "    float rC = sampleInnerScene(pRefr + chOff, bIn, rIn, dir, trackCol, shellCol).r;\n"
    "    vec3 gC  = sampleInnerScene(pRefr,         bIn, rIn, dir, trackCol, shellCol);\n"
    "    float bC = sampleInnerScene(pRefr - chOff, bIn, rIn, dir, trackCol, shellCol).b;\n"
    "    vec3 glass = vec3(rC, gC.g, bC);\n"
    "    /* Темна канавка розділення між центром і заломленими верхньою/нижньою дугами */\n"
    "    float rimBand = smoothstep(0.0, 0.9, -d) * (1.0 - smoothstep(0.9, 2.2, -d));\n"
    "    vec2 lightDir = normalize(vec2(-0.35, -0.94));\n"
    "    float dirRim = pow(max(0.0, dot(n2d, lightDir)), 1.6) * 0.65 + pow(max(0.0, dot(n2d, -lightDir)), 2.2) * 0.35;\n"
    "    float fresnel = pow(u, 3.0) * 0.18;\n"
    "    vec3 rimTint = mix(vec3(0.90), mix(vec3(1.0), trackCol, 0.55), 0.55);\n"
    "    glass += rimTint * (rimBand * (0.22 + dirRim * 0.45)) + vec3(1.0) * fresnel;\n"
    "    vec4 outGlass = vec4(clamp(glass, 0.0, 1.0), 1.0);\n"
    "    fragColor = mix(base, outGlass, mask);\n"
    "}\n";

static GskGLShader *mac_switch_get_shader(GtkWidget *w)
{
    static GskGLShader *s_shader = NULL;
    static gboolean s_tried = FALSE;
    static gboolean s_compiled = FALSE;
    if (!s_tried) {
        s_tried = TRUE;
        GBytes *bytes = g_bytes_new_static(MAC_TAHOE_SWITCH_FRAG, strlen(MAC_TAHOE_SWITCH_FRAG));
        s_shader = gsk_gl_shader_new_from_bytes(bytes);
        g_bytes_unref(bytes);
    }
    if (s_shader && !s_compiled) {
        GtkNative *nat = gtk_widget_get_native(w);
        GskRenderer *rend = nat ? gtk_native_get_renderer(nat) : NULL;
        if (rend) {
            GError *err = NULL;
            if (gsk_gl_shader_compile(s_shader, rend, &err)) {
                s_compiled = TRUE;
            } else {
                if (err) g_error_free(err);
                g_clear_object(&s_shader);
            }
        }
    }
    return (s_shader && s_compiled) ? s_shader : NULL;
}

static void mac_switch_free_data(gpointer p)
{
    MacTahoeSwitchData *d = (MacTahoeSwitchData *)p;
    if (!d) return;
    if (d->tick_id && d->widget) {
        gtk_widget_remove_tick_callback(d->widget, d->tick_id);
        d->tick_id = 0;
    }
    g_free(d);
}

static MacTahoeSwitchData *mac_switch_get_data(GtkWidget *w)
{
    MacTahoeSwitchData *d = g_object_get_data(G_OBJECT(w), "mac_tahoe_switch_data");
    if (!d) {
        d = g_new0(MacTahoeSwitchData, 1);
        d->widget = w;
        gboolean active = gtk_switch_get_active(GTK_SWITCH(w));
        d->pos = active ? 1.0 : 0.0;
        d->target_pos = d->pos;
        d->start_pos = d->pos;
        g_object_set_data_full(G_OBJECT(w), "mac_tahoe_switch_data", d, mac_switch_free_data);
    }
    return d;
}

static void mac_switch_step_spring(double *val, double *vel, double target, double k, double c, double dt)
{
    double acc = k * (target - *val) - c * (*vel);
    *vel += acc * dt;
    *val += (*vel) * dt;
}

static gboolean mac_switch_tick(GtkWidget *w, GdkFrameClock *fc, gpointer user_data)
{
    MacTahoeSwitchData *d = (MacTahoeSwitchData *)user_data;
    gint64 now = fc ? gdk_frame_clock_get_frame_time(fc) : g_get_monotonic_time();
    if (d->anim_start_us == 0) d->anim_start_us = now;
    if (d->last_tick_us == 0) d->last_tick_us = now;
    double dt = CLAMP((double)(now - d->last_tick_us) / 1000000.0, 0.001, 0.035);
    d->last_tick_us = now;
    double elapsed_ms = (double)(now - d->anim_start_us) / 1000.0;

    /* Під час перетягування: згладжене 1:1 слідування за курсором і повільніша, плавна пружина желе */
    if (d->dragging) {
        d->pos += (d->drag_target_pos - d->pos) * MIN(1.0, dt * 28.0);
        if (d->drag_last_us > 0 && (now - d->drag_last_us) > 55000) {
            d->drag_vel *= 0.82;
        }
        double target_sx = CLAMP(d->drag_vel * 0.075 + d->drag_over * 1.15, -1.15, 1.15);
        double target_sq = CLAMP(fabs(d->drag_vel) * 0.042 + fabs(d->drag_over) * 0.36, 0.0, 0.36);
        mac_switch_step_spring(&d->stretch_x, &d->stretch_vel, target_sx, 175.0, 17.5, dt);
        mac_switch_step_spring(&d->squash, &d->squash_vel, target_sq, 175.0, 18.0, dt);
    } else {
        double target_stretch = 0.0;
        double target_squash = 0.0;
        if (d->anim_mode == 1) {
            target_stretch = CLAMP(d->pos_vel * 0.035, -0.25, 0.25);
            target_squash = CLAMP(fabs(d->pos_vel) * 0.022, 0.0, 0.12);
        } else if (d->anim_mode == 2) {
            target_stretch = CLAMP(d->pos_vel * 0.10, -0.85, 0.85);
            target_squash = CLAMP(fabs(d->pos_vel) * 0.05, 0.0, 0.28);
        }
        mac_switch_step_spring(&d->stretch_x, &d->stretch_vel, target_stretch, 190.0, 16.5, dt);
        mac_switch_step_spring(&d->squash, &d->squash_vel, target_squash, 190.0, 17.5, dt);
    }

    if (d->anim_mode == 1) {
        if (elapsed_ms < 90.0) {
            d->glass_alpha = fmax(d->glass_alpha, CLAMP(elapsed_ms / 90.0, 0.0, 1.0));
        } else if (elapsed_ms < 240.0) {
            d->glass_alpha = 1.0;
        } else {
            double mt = CLAMP((elapsed_ms - 240.0) / 180.0, 0.0, 1.0);
            d->glass_alpha = 1.0 - (1.0 - pow(1.0 - mt, 3.0));
        }
        if (elapsed_ms >= 40.0) {
            mac_switch_step_spring(&d->pos, &d->pos_vel, d->target_pos, 220.0, 18.0, dt);
            d->pos = CLAMP(d->pos, -0.06, 1.06);
        }

        gtk_widget_queue_draw(w);
        gboolean pos_settled = fabs(d->pos - d->target_pos) < 0.004 && fabs(d->pos_vel) < 0.03;
        gboolean jelly_settled = fabs(d->stretch_x) < 0.008 && fabs(d->stretch_vel) < 0.03 &&
                                 fabs(d->squash) < 0.005 && fabs(d->squash_vel) < 0.03;
        if (elapsed_ms >= 420.0 && pos_settled && jelly_settled) {
            d->pos = d->target_pos;
            d->pos_vel = 0.0;
            d->stretch_x = 0.0;
            d->stretch_vel = 0.0;
            d->squash = 0.0;
            d->squash_vel = 0.0;
            d->glass_alpha = 0.0;
            d->anim_mode = 0;
            d->tick_id = 0;
            d->last_tick_us = 0;
            return G_SOURCE_REMOVE;
        }
        return G_SOURCE_CONTINUE;
    } else if (d->anim_mode == 2) {
        double t = CLAMP(elapsed_ms / 280.0, 0.0, 1.0);
        double ease = 1.0 - pow(1.0 - t, 3.0);
        mac_switch_step_spring(&d->pos, &d->pos_vel, d->target_pos, 210.0, 17.5, dt);
        d->pos = CLAMP(d->pos, -0.06, 1.06);
        d->glass_alpha = 1.0 - ease;
        gtk_widget_queue_draw(w);
        gboolean pos_settled = fabs(d->pos - d->target_pos) < 0.004 && fabs(d->pos_vel) < 0.03;
        gboolean jelly_settled = fabs(d->stretch_x) < 0.008 && fabs(d->stretch_vel) < 0.03 &&
                                 fabs(d->squash) < 0.005 && fabs(d->squash_vel) < 0.03;
        if (t >= 1.0 && pos_settled && jelly_settled) {
            d->pos = d->target_pos;
            d->pos_vel = 0.0;
            d->stretch_x = 0.0;
            d->stretch_vel = 0.0;
            d->squash = 0.0;
            d->squash_vel = 0.0;
            d->glass_alpha = 0.0;
            d->anim_mode = 0;
            d->tick_id = 0;
            d->last_tick_us = 0;
            return G_SOURCE_REMOVE;
        }
        return G_SOURCE_CONTINUE;
    } else if (d->pressed) {
        double t = CLAMP(elapsed_ms / 95.0, 0.0, 1.0);
        d->glass_alpha = d->dragging ? 1.0 : (1.0 - pow(1.0 - t, 3.0));
        gtk_widget_queue_draw(w);
        gboolean jelly_active = d->dragging || fabs(d->stretch_x) > 0.006 || fabs(d->squash) > 0.004;
        if (t >= 1.0 && !jelly_active) {
            d->glass_alpha = 1.0;
            d->stretch_x = 0.0;
            d->squash = 0.0;
            d->tick_id = 0;
            d->last_tick_us = 0;
            return G_SOURCE_REMOVE;
        }
        return G_SOURCE_CONTINUE;
    }

    d->tick_id = 0;
    d->last_tick_us = 0;
    return G_SOURCE_REMOVE;
}

static void mac_switch_start_tick(GtkWidget *w, MacTahoeSwitchData *d, guint mode)
{
    d->anim_mode = mode;
    d->anim_start_us = 0;
    if (!d->tick_id) {
        d->tick_id = gtk_widget_add_tick_callback(w, mac_switch_tick, d, NULL);
    }
    gtk_widget_queue_draw(w);
}

static void mac_switch_on_notify_active(GObject *obj, GParamSpec *pspec G_GNUC_UNUSED, gpointer user_data G_GNUC_UNUSED)
{
    GtkWidget *w = GTK_WIDGET(obj);
    MacTahoeSwitchData *d = mac_switch_get_data(w);
    gboolean active = gtk_switch_get_active(GTK_SWITCH(w));
    double target = active ? 1.0 : 0.0;
    if (d->dragging || d->pressed) return;
    if (fabs(d->target_pos - target) > 0.01) {
        d->start_pos = d->pos;
        d->target_pos = target;
        mac_switch_start_tick(w, d, 1);
    }
}

static void mac_switch_drag_begin(GtkGestureDrag *gesture, double start_x G_GNUC_UNUSED, double start_y G_GNUC_UNUSED, gpointer user_data)
{
    GtkWidget *w = GTK_WIDGET(user_data);
    if (!gtk_widget_get_sensitive(w)) return;
    MacTahoeSwitchData *d = mac_switch_get_data(w);
    d->pressed = TRUE;
    d->dragging = FALSE;
    d->drag_over = 0.0;
    d->start_pos = d->pos;
    d->drag_last_pos = d->pos;
    d->drag_target_pos = d->pos;
    d->drag_vel = 0.0;
    d->drag_over = 0.0;
    d->drag_last_us = g_get_monotonic_time();
    d->pos_vel = 0.0;
    gtk_gesture_set_state(GTK_GESTURE(gesture), GTK_EVENT_SEQUENCE_CLAIMED);
    mac_switch_start_tick(w, d, 0);
}

static void mac_switch_drag_update(GtkGestureDrag *gesture, double offset_x, double offset_y G_GNUC_UNUSED, gpointer user_data)
{
    GtkWidget *w = GTK_WIDGET(user_data);
    MacTahoeSwitchData *d = mac_switch_get_data(w);
    if (!d->pressed) return;
    if (!d->dragging && fabs(offset_x) > 3.0) {
        d->dragging = TRUE;
        gtk_gesture_set_state(GTK_GESTURE(gesture), GTK_EVENT_SEQUENCE_CLAIMED);
    }
    if (d->dragging) {
        double aw = (double)MAX(48, gtk_widget_get_width(w));
        double ah = (double)MAX(24, gtk_widget_get_height(w));
        double tw = MIN(aw, 48.0);
        double th = MIN(ah, 24.0);
        double thumb_w = MAX((th - 6.0) + 8.0, tw * 0.56);
        double travel = MAX(8.0, tw - thumb_w - 6.0);
        double raw_pos = d->start_pos + offset_x / travel;
        double clamped = CLAMP(raw_pos, 0.0, 1.0);
        double over = CLAMP((raw_pos - clamped) * 0.45, -1.0, 1.0); /* плавне гнучке тягнення на краях */
        d->drag_target_pos = clamped;
        d->drag_over = over;
        gint64 now = g_get_monotonic_time();
        double dt = d->drag_last_us > 0 ? CLAMP((double)(now - d->drag_last_us) / 1000000.0, 0.012, 0.05) : 0.016;
        double inst_vel = (clamped - d->drag_last_pos) / dt;
        d->drag_vel = d->drag_vel * 0.72 + inst_vel * 0.28;
        d->drag_last_pos = clamped;
        d->drag_last_us = now;
        d->glass_alpha = 1.0;
        if (!d->tick_id)
            mac_switch_start_tick(w, d, 0);
        gtk_widget_queue_draw(w);
    }
}

static void mac_switch_drag_end(GtkGestureDrag *gesture G_GNUC_UNUSED, double offset_x G_GNUC_UNUSED, double offset_y G_GNUC_UNUSED, gpointer user_data)
{
    GtkWidget *w = GTK_WIDGET(user_data);
    MacTahoeSwitchData *d = mac_switch_get_data(w);
    if (!d->pressed) return;
    d->pressed = FALSE;

    gboolean cur_active = gtk_switch_get_active(GTK_SWITCH(w));
    gboolean next_active = d->dragging ? (d->pos >= 0.5) : !cur_active;
    gboolean was_dragging = d->dragging;
    d->dragging = FALSE;
    d->drag_over = 0.0;

    d->start_pos = d->pos;
    d->target_pos = next_active ? 1.0 : 0.0;
    if (next_active != cur_active) {
        gtk_switch_set_active(GTK_SWITCH(w), next_active);
    }
    mac_switch_start_tick(w, d, was_dragging ? 2 : 1);
}

static void mac_switch_drag_cancel(GtkGesture *gesture G_GNUC_UNUSED, GdkEventSequence *seq G_GNUC_UNUSED, gpointer user_data)
{
    GtkWidget *w = GTK_WIDGET(user_data);
    MacTahoeSwitchData *d = mac_switch_get_data(w);
    if (!d->pressed && !d->dragging) return;
    d->pressed = FALSE;
    d->dragging = FALSE;
    d->drag_over = 0.0;
    d->target_pos = gtk_switch_get_active(GTK_SWITCH(w)) ? 1.0 : 0.0;
    mac_switch_start_tick(w, d, 2);
}

static void mac_switch_ensure_bound(GtkWidget *w)
{
    if (!g_object_get_data(G_OBJECT(w), "mac_tahoe_switch_bound")) {
        g_object_set_data(G_OBJECT(w), "mac_tahoe_switch_bound", GINT_TO_POINTER(1));
        gtk_widget_add_css_class(w, "mac-tahoe-switch");
        mac_switch_get_data(w);
        gtk_widget_set_overflow(w, GTK_OVERFLOW_VISIBLE);
        g_signal_connect(w, "notify::active", G_CALLBACK(mac_switch_on_notify_active), NULL);

        /* Вимикаємо вбудовані GtkGesturePan / GtkGestureClick всередині GtkSwitch,
           щоб вони не скасовували наш GtkGestureDrag при русі курсора з затиснутою ЛКМ */
        GListModel *ctrls = gtk_widget_observe_controllers(w);
        if (ctrls) {
            guint n = g_list_model_get_n_items(ctrls);
            for (guint i = 0; i < n; i++) {
                GtkEventController *c = GTK_EVENT_CONTROLLER(g_list_model_get_item(ctrls, i));
                if (GTK_IS_GESTURE_PAN(c) || GTK_IS_GESTURE_CLICK(c)) {
                    gtk_event_controller_set_propagation_phase(c, GTK_PHASE_NONE);
                }
                g_object_unref(c);
            }
            g_object_unref(ctrls);
        }

        GtkGesture *drag = gtk_gesture_drag_new();
        gtk_gesture_single_set_button(GTK_GESTURE_SINGLE(drag), 1);
        gtk_event_controller_set_propagation_phase(GTK_EVENT_CONTROLLER(drag), GTK_PHASE_CAPTURE);
        g_signal_connect(drag, "drag-begin", G_CALLBACK(mac_switch_drag_begin), w);
        g_signal_connect(drag, "drag-update", G_CALLBACK(mac_switch_drag_update), w);
        g_signal_connect(drag, "drag-end", G_CALLBACK(mac_switch_drag_end), w);
        g_signal_connect(drag, "cancel", G_CALLBACK(mac_switch_drag_cancel), w);
        gtk_widget_add_controller(w, GTK_EVENT_CONTROLLER(drag));
    }
}

static void mac_switch_map(GtkWidget *w)
{
    if (orig_switch_map) orig_switch_map(w);
    mac_switch_ensure_bound(w);
}

static void mac_switch_unmap(GtkWidget *w)
{
    MacTahoeSwitchData *d = g_object_get_data(G_OBJECT(w), "mac_tahoe_switch_data");
    if (d && d->tick_id) {
        gtk_widget_remove_tick_callback(w, d->tick_id);
        d->tick_id = 0;
    }
    if (orig_switch_unmap) orig_switch_unmap(w);
}

static void mac_switch_snapshot(GtkWidget *w, GtkSnapshot *snapshot)
{
    mac_switch_ensure_bound(w);
    MacTahoeSwitchData *d = mac_switch_get_data(w);
    int aw = gtk_widget_get_width(w);
    int ah = gtk_widget_get_height(w);
    if (aw <= 0 || ah <= 0) {
        if (orig_switch_snapshot) orig_switch_snapshot(w, snapshot);
        return;
    }

    float tw = (float)MIN(aw, 48);
    float th = (float)MIN(ah, 24);
    float tx0 = ((float)aw - tw) * 0.5f;
    float ty = ((float)ah - th) * 0.5f;
    float tr = th * 0.5f;

    GdkRGBA accent = { 0.204f, 0.780f, 0.349f, 1.0f };
    AdwStyleManager *sm = adw_style_manager_get_default();
    if (sm) {
        GdkRGBA *sys_acc = adw_style_manager_get_accent_color_rgba(sm);
        if (sys_acc) {
            accent = *sys_acc;
            gdk_rgba_free(sys_acc);
        }
    }
    double p = CLAMP(d->pos, 0.0, 1.0);
    double sens = gtk_widget_get_sensitive(w) ? 1.0 : 0.45;
    GdkRGBA off_col = { 0.47f, 0.47f, 0.50f, (float)(0.42 * sens) };
    GdkRGBA tr_col = {
        (float)(off_col.red + (accent.red - off_col.red) * p),
        (float)(off_col.green + (accent.green - off_col.green) * p),
        (float)(off_col.blue + (accent.blue - off_col.blue) * p),
        (float)(off_col.alpha + (sens - off_col.alpha) * p),
    };

    float pad = 3.0f;
    float thumb_h = th - pad * 2.0f;
    float thumb_w = MAX(thumb_h + 8.0f, tw * 0.56f);
    float travel = MAX(0.0f, tw - thumb_w - pad * 2.0f);
    float tx = tx0 + pad + (float)p * travel;
    float thumb_y = ty + pad;

    float sq = (float)CLAMP(d->squash, 0.0, 0.42);
    float sx = (float)CLAMP(d->stretch_x, -1.25, 1.25);
    double ga = CLAMP(d->glass_alpha, 0.0, 1.0);
    GskGLShader *shader = (ga > 0.01) ? mac_switch_get_shader(w) : NULL;

    GtkSnapshot *target = shader ? gtk_snapshot_new() : snapshot;

    /* Track pill (no outer shadow) */
    GskRoundedRect track_rr;
    gsk_rounded_rect_init_from_rect(&track_rr, &GRAPHENE_RECT_INIT(tx0, ty, tw, th), tr);
    gtk_snapshot_push_rounded_clip(target, &track_rr);
    gtk_snapshot_append_color(target, &tr_col, &GRAPHENE_RECT_INIT(tx0, ty, tw, th));
    gtk_snapshot_pop(target);

    /* White pill thumb (fades into Liquid Glass + squash/stretch during motion) */
    if (ga < 0.99) {
        double wa = (1.0 - ga) * sens;
        float sc = 1.0f + 0.14f * (float)ga;
        float w_cur = thumb_w * sc * (1.0f + sq * 0.70f + fabsf(sx) * 0.32f);
        float h_cur = thumb_h * sc * (1.0f - sq * 0.38f - fabsf(sx) * 0.14f);
        float x_cur = tx + (thumb_w - w_cur) * 0.5f + sx * 7.5f;
        float y_cur = thumb_y + (thumb_h - h_cur) * 0.5f;
        GskRoundedRect wr;
        gsk_rounded_rect_init_from_rect(&wr, &GRAPHENE_RECT_INIT(x_cur, y_cur, w_cur, h_cur), h_cur * 0.5f);
        gtk_snapshot_push_rounded_clip(target, &wr);
        GdkRGBA wc = { 1.0f, 1.0f, 1.0f, (float)wa };
        gtk_snapshot_append_color(target, &wc, &GRAPHENE_RECT_INIT(x_cur, y_cur, w_cur, h_cur));
        gtk_snapshot_pop(target);
    }

    if (shader) {
        GskRenderNode *bg_node = gtk_snapshot_free_to_node(target);
        float gw = thumb_w + 10.0f * (float)ga;
        float gh = th + 4.0f * (float)ga;
        float cx = tx + thumb_w * 0.5f + sx * 5.0f;
        float cy = ty + th * 0.5f;

        graphene_rect_t shader_bounds = GRAPHENE_RECT_INIT(
            MIN(-44.0f, cx - gw * 1.15f - 10.0f),
            MIN(ty - 10.0f, cy - gh * 0.85f - 6.0f),
            MAX(tw + 88.0f, gw * 2.3f + 24.0f),
            MAX(th + 20.0f, gh * 1.7f + 12.0f)
        );
        GskShaderArgsBuilder *ab = gsk_shader_args_builder_new(shader, NULL);
        graphene_vec4_t lens_vec;
        graphene_vec4_init(&lens_vec,
                           cx - shader_bounds.origin.x,
                           cy - shader_bounds.origin.y,
                           gw * 0.5f,
                           gh * 0.5f);
        graphene_vec4_t track_vec;
        graphene_vec4_init(&track_vec,
                           tr_col.red,
                           tr_col.green,
                           tr_col.blue,
                           tr_col.alpha);
        gsk_shader_args_builder_set_vec4(ab, 0, &lens_vec);
        gsk_shader_args_builder_set_vec4(ab, 1, &track_vec);
        gsk_shader_args_builder_set_float(ab, 2, (float)ga);
        gsk_shader_args_builder_set_float(ab, 3, (float)p);
        gsk_shader_args_builder_set_float(ab, 4, sx);
        gsk_shader_args_builder_set_float(ab, 5, sq);
        GBytes *args = gsk_shader_args_builder_free_to_args(ab);

        gtk_snapshot_push_gl_shader(snapshot, shader, &shader_bounds, args);
        if (bg_node) {
            gtk_snapshot_append_node(snapshot, bg_node);
            gsk_render_node_unref(bg_node);
        }
        gtk_snapshot_gl_shader_pop_texture(snapshot);
        gtk_snapshot_pop(snapshot);
        g_bytes_unref(args);
    } else if (ga > 0.01) {
        /* Universal Liquid Glass + Jelly Squash/Stretch + Snell Refraction (works on Vulkan, NGL, GL, Cairo) */
        float gw = thumb_w + 10.0f * (float)ga;
        float gh = th + 4.0f * (float)ga;
        float cx = tx + thumb_w * 0.5f + sx * 3.5f;
        float cy = ty + th * 0.5f;

        float bx = gw * 0.5f;
        float by = gh * 0.5f;
        float br = fminf(bx, by);
        float max_x_ext = bx * (1.0f + sq * 0.45f + fminf(fabsf(sx), 1.5f) * 0.52f) + 6.0f;
        float max_y_ext = by + 6.0f;

        int x0 = (int)floorf(cx - max_x_ext);
        int y0 = (int)floorf(cy - max_y_ext);
        int x1 = (int)ceilf(cx + max_x_ext);
        int y1 = (int)ceilf(cy + max_y_ext);
        int tex_scale = 2;
        int pw = MAX(1, (x1 - x0) * tex_scale);
        int ph = MAX(1, (y1 - y0) * tex_scale);

        gsize byte_len = (gsize)pw * (gsize)ph * 4;
        guint8 *buf = g_malloc0(byte_len);

        float sDir = (sx >= 0.0f) ? 1.0f : -1.0f;
        float sMag = fminf(fabsf(sx), 1.5f);
        float dir = (float)(-1.0 + 2.0 * p);
        float bInX = fmaxf(2.0f, bx * 0.62f);
        float bInY = fmaxf(2.0f, by * 0.48f);
        float rIn = fminf(bInX, bInY);
        float bevelW = CLAMP(br * 0.85f, 5.0f, 12.0f);
        float eta = 1.0f / 1.56f;
        float ldx = -0.3492f, ldy = -0.9370f;

        float trR = CLAMP(tr_col.red, 0.0f, 1.0f);
        float trG = CLAMP(tr_col.green, 0.0f, 1.0f);
        float trB = CLAMP(tr_col.blue, 0.0f, 1.0f);
        float inR = (trR * 0.92f + 0.06f) * 0.15f + trR * 0.85f;
        float inG = (trG * 0.92f + 0.06f) * 0.15f + trG * 0.85f;
        float inB = (trB * 0.92f + 0.06f) * 0.15f + trB * 0.85f;
        float shR = 0.11f, shG = 0.115f, shB = 0.128f;
        float rimTintR = 0.90f * 0.45f + (1.0f * 0.45f + trR * 0.55f) * 0.55f;
        float rimTintG = 0.90f * 0.45f + (1.0f * 0.45f + trG * 0.55f) * 0.55f;
        float rimTintB = 0.90f * 0.45f + (1.0f * 0.45f + trB * 0.55f) * 0.55f;

        for (int iy = 0; iy < ph; iy++) {
            float py_raw = ((float)y0 + ((float)iy + 0.5f) / (float)tex_scale) - cy;
            for (int ix = 0; ix < pw; ix++) {
                float px_raw = ((float)x0 + ((float)ix + 0.5f) / (float)tex_scale) - cx;

                /* Jelly warp: plump jelly stretch + volume-preserving vertical squash */
                float nx = CLAMP(px_raw / fmaxf(bx, 1.0f), -1.6f, 1.6f);
                float pull_t = CLAMP((nx * sDir + 0.35f) / 1.35f, 0.0f, 1.0f);
                float pullSide = (pull_t * pull_t * (3.0f - 2.0f * pull_t)) * sMag;
                float waist = expf(-nx * nx * 1.6f) * (sMag * 0.08f + sq * 0.10f);
                float xScale = 1.0f + sq * 0.42f + pullSide * 0.48f;
                float yScale = fmaxf(0.58f, 1.0f - sq * 0.34f - pullSide * 0.16f - waist);

                float px = px_raw / xScale;
                float py = py_raw / yScale;

                /* Outer capsule SDF */
                float qx = fabsf(px) - bx + br;
                float qy = fabsf(py) - by + br;
                float mq = fmaxf(qx, qy);
                float d = (mq < 0.0f ? mq : 0.0f) + hypotf(fmaxf(qx, 0.0f), fmaxf(qy, 0.0f)) - br;

                if (d >= 0.45f) continue;
                float mt = CLAMP((d + 0.45f) / 0.90f, 0.0f, 1.0f);
                float mask = (1.0f - mt * mt * (3.0f - 2.0f * mt)) * (float)ga;
                if (mask <= 0.002f) continue;

                /* Capsule normal */
                float n2x, n2y;
                float sx_sign = (px < 0.0f) ? -1.0f : 1.0f;
                float sy_sign = (py < 0.0f) ? -1.0f : 1.0f;
                if (qx > 0.0f && qy > 0.0f) {
                    float ql = hypotf(qx, qy);
                    n2x = (qx / ql) * sx_sign;
                    n2y = (qy / ql) * sy_sign;
                } else if (qx > qy) {
                    n2x = sx_sign; n2y = 0.0f;
                } else {
                    n2x = 0.0f; n2y = sy_sign;
                }

                float depth = CLAMP(-d / bevelW, 0.0f, 1.0f);
                float u = 1.0f - depth;
                float slope = powf(u, 3.0f) * 1.18f;
                float nxy = sinf(slope);
                float nz = cosf(slope);

                /* Snell refraction */
                float k = 1.0f - eta * eta * (1.0f - nz * nz);
                float fac = -eta * nz + sqrtf(fmaxf(0.0f, k));
                float refrX = -fac * n2x * nxy;
                float refrY = -fac * n2y * nxy;

                float ed_t = CLAMP(-d / 0.45f, 0.0f, 1.0f);
                float edgeDamp = ed_t * ed_t * (3.0f - 2.0f * ed_t);
                float rpx = px + refrX * 9.0f * edgeDamp;
                float rpy = py + refrY * 22.0f * edgeDamp;

                /* Crystal-clear single-sample refraction (no chromatic blur) */
                float sptx = rpx - (-dir * 3.5f);
                float spty = rpy;
                float iqx = fabsf(sptx) - bInX + rIn;
                float iqy = fabsf(spty) - bInY + rIn;
                float imq = fmaxf(iqx, iqy);
                float id = (imq < 0.0f ? imq : 0.0f) + hypotf(fmaxf(iqx, 0.0f), fmaxf(iqy, 0.0f)) - rIn;
                float it = CLAMP((id + 0.35f) / 0.70f, 0.0f, 1.0f);
                float imask = 1.0f - it * it * (3.0f - 2.0f * it);
                float outRGB[3] = {
                    shR + (inR - shR) * imask,
                    shG + (inG - shG) * imask,
                    shB + (inB - shB) * imask
                };

                /* Crisp specular rim & clear glass fresnel */
                float rt1 = CLAMP(-d / 0.45f, 0.0f, 1.0f);
                float rt2 = CLAMP((-d - 0.55f) / 0.65f, 0.0f, 1.0f);
                float rimBand = (rt1 * rt1 * (3.0f - 2.0f * rt1)) * (1.0f - (rt2 * rt2 * (3.0f - 2.0f * rt2)));
                float dotL = n2x * ldx + n2y * ldy;
                float dirRim = powf(fmaxf(0.0f, dotL), 1.6f) * 0.65f + powf(fmaxf(0.0f, -dotL), 2.2f) * 0.35f;
                float fresnel = powf(u, 4.0f) * 0.10f;
                float rimStrength = rimBand * (0.24f + dirRim * 0.50f);

                float rCol = CLAMP(outRGB[0] + rimTintR * rimStrength + fresnel, 0.0f, 1.0f);
                float gCol = CLAMP(outRGB[1] + rimTintG * rimStrength + fresnel, 0.0f, 1.0f);
                float bCol = CLAMP(outRGB[2] + rimTintB * rimStrength + fresnel, 0.0f, 1.0f);

                gsize idx = ((gsize)iy * (gsize)pw + (gsize)ix) * 4;
                buf[idx + 0] = (guint8)(bCol * mask * 255.0f + 0.5f);
                buf[idx + 1] = (guint8)(gCol * mask * 255.0f + 0.5f);
                buf[idx + 2] = (guint8)(rCol * mask * 255.0f + 0.5f);
                buf[idx + 3] = (guint8)(mask * 255.0f + 0.5f);
            }
        }

        GBytes *bytes = g_bytes_new_take(buf, byte_len);
        GdkTexture *tex = gdk_memory_texture_new(pw, ph, GDK_MEMORY_B8G8R8A8_PREMULTIPLIED, bytes, (gsize)pw * 4);
        g_bytes_unref(bytes);
        gtk_snapshot_append_texture(snapshot, tex, &GRAPHENE_RECT_INIT((float)x0, (float)y0, (float)(x1 - x0), (float)(y1 - y0)));
        g_object_unref(tex);
    }
}

static void install_mac_tahoe_switch_hooks(void)
{
    static gboolean installed = FALSE;
    if (installed) return;
    installed = TRUE;

    g_type_ensure(GTK_TYPE_SWITCH);
    GtkWidgetClass *klass = GTK_WIDGET_CLASS(g_type_class_ref(GTK_TYPE_SWITCH));
    if (klass) {
        orig_switch_map = klass->map;
        klass->map = mac_switch_map;
        orig_switch_unmap = klass->unmap;
        klass->unmap = mac_switch_unmap;
        orig_switch_snapshot = klass->snapshot;
        klass->snapshot = mac_switch_snapshot;
    }
}

#endif
