#ifndef MAC_TAHOE_SEGMENTS_H
#define MAC_TAHOE_SEGMENTS_H

#include <gtk/gtk.h>
#include <adwaita.h>
#include <math.h>

typedef struct {
    GtkWidget *seg;
    double pill_x;         /* current pill left in seg coords */
    double pill_w;         /* current pill width in seg coords */
    double pill_x_vel;
    double pill_w_vel;
    double target_x;
    double target_w;
    double glass_alpha;    /* 0.0 (normal pill) .. 1.0 (enlarged Liquid Glass lens) */
    double stretch_x;      /* -1.15 .. +1.15 directional jelly stretch */
    double stretch_vel;
    double squash;         /* 0.0 .. 0.36 volume-preserving squash */
    double squash_vel;
    double drag_start_x;
    double drag_grab_off;  /* offset from pill center at grab start */
    double drag_last_x;
    double drag_vel;
    double drag_over;      /* rubber-band stretch past left/right edge */
    gint64 drag_last_us;
    gint64 last_tick_us;
    gint64 anim_start_us;
    gint64 press_us;
    gboolean initialized;
    gboolean pressed;
    gboolean is_hold;      /* TRUE once hold timer fires or |dx| >= 6px */
    gboolean internal_set; /* prevents feedback loop when we toggle a child */
    gboolean in_snapshot;
    int active_idx;
    int press_idx;
    int hover_idx;
    guint anim_mode;       /* 0=idle, 1=tap-slide, 2=release-morph */
    guint tick_id;
    guint hold_timer_id;
} MacTahoeSegData;

static void (*mac_seg_orig_box_snapshot)(GtkWidget *w, GtkSnapshot *snapshot) = NULL;
static void (*mac_seg_orig_box_unmap)(GtkWidget *w) = NULL;
static void (*mac_seg_orig_ss_snapshot)(GtkWidget *w, GtkSnapshot *snapshot) = NULL;
static void (*mac_seg_orig_ss_unmap)(GtkWidget *w) = NULL;
static void (*mac_seg_orig_vs_snapshot)(GtkWidget *w, GtkSnapshot *snapshot) = NULL;
static void (*mac_seg_orig_vs_unmap)(GtkWidget *w) = NULL;

static void mac_seg_step_spring(double *val, double *vel, double target, double k, double c, double dt)
{
    double acc = k * (target - *val) - c * (*vel);
    *vel += acc * dt;
    *val += (*vel) * dt;
}

static int mac_seg_collect_buttons(GtkWidget *seg, GtkWidget **out, int max_n)
{
    int n = 0;
    for (GtkWidget *c = gtk_widget_get_first_child(seg); c && n < max_n; c = gtk_widget_get_next_sibling(c)) {
        if (!gtk_widget_get_visible(c)) continue;
        if (GTK_IS_TOGGLE_BUTTON(c) || GTK_IS_BUTTON(c))
            out[n++] = c;
    }
    return n;
}

static gboolean mac_seg_btn_rect(GtkWidget *seg, GtkWidget *btn, double *ox, double *oy, double *ow, double *oh)
{
    graphene_rect_t b;
    if (!gtk_widget_compute_bounds(btn, seg, &b))
        return FALSE;
    if (b.size.width <= 0.5f || b.size.height <= 0.5f)
        return FALSE;
    if (ox) *ox = b.origin.x;
    if (oy) *oy = b.origin.y;
    if (ow) *ow = b.size.width;
    if (oh) *oh = b.size.height;
    return TRUE;
}

static int mac_seg_find_active(GtkWidget *seg, GtkWidget **btns, int n)
{
    for (int i = 0; i < n; i++) {
        if (GTK_IS_TOGGLE_BUTTON(btns[i]) && gtk_toggle_button_get_active(GTK_TOGGLE_BUTTON(btns[i])))
            return i;
        if (gtk_widget_get_state_flags(btns[i]) & GTK_STATE_FLAG_CHECKED)
            return i;
    }
    return (n > 0) ? 0 : -1;
}

static int mac_seg_hit_index(GtkWidget *seg, GtkWidget **btns, int n, double x)
{
    if (n <= 0) return -1;
    int best = 0;
    double best_d = 1e18;
    for (int i = 0; i < n; i++) {
        double bx, by, bw, bh;
        if (!mac_seg_btn_rect(seg, btns[i], &bx, &by, &bw, &bh))
            continue;
        if (x >= bx && x <= bx + bw)
            return i;
        double cx = bx + bw * 0.5;
        double dist = fabs(x - cx);
        if (dist < best_d) {
            best_d = dist;
            best = i;
        }
    }
    return best;
}

static void mac_seg_sync_target_to_idx(MacTahoeSegData *d, int idx)
{
    GtkWidget *btns[16];
    int n = mac_seg_collect_buttons(d->seg, btns, 16);
    if (idx < 0 || idx >= n) return;
    double bx, by, bw, bh;
    if (!mac_seg_btn_rect(d->seg, btns[idx], &bx, &by, &bw, &bh))
        return;
    d->target_x = bx;
    d->target_w = bw;
    if (!d->initialized) {
        d->pill_x = bx;
        d->pill_w = bw;
        d->initialized = TRUE;
    }
}

static void mac_seg_cancel_hold_timer(MacTahoeSegData *d)
{
    if (d->hold_timer_id) {
        g_source_remove(d->hold_timer_id);
        d->hold_timer_id = 0;
    }
}

static void mac_seg_free_data(gpointer p)
{
    MacTahoeSegData *d = (MacTahoeSegData *)p;
    if (!d) return;
    mac_seg_cancel_hold_timer(d);
    if (d->tick_id && d->seg) {
        gtk_widget_remove_tick_callback(d->seg, d->tick_id);
        d->tick_id = 0;
    }
    g_free(d);
}

static gboolean mac_seg_tick(GtkWidget *w, GdkFrameClock *fc, gpointer user_data)
{
    MacTahoeSegData *d = (MacTahoeSegData *)user_data;
    gint64 now = fc ? gdk_frame_clock_get_frame_time(fc) : g_get_monotonic_time();
    if (d->anim_start_us == 0) d->anim_start_us = now;
    if (d->last_tick_us == 0) d->last_tick_us = now;
    double dt = CLAMP((double)(now - d->last_tick_us) / 1000000.0, 0.001, 0.035);
    d->last_tick_us = now;
    double elapsed_ms = (double)(now - d->anim_start_us) / 1000.0;

    if (d->is_hold && d->pressed) {
        /* Smoothly inflate into Liquid Glass lens & track pointer with jelly physics */
        double t = CLAMP(elapsed_ms / 110.0, 0.0, 1.0);
        d->glass_alpha = fmax(d->glass_alpha, 1.0 - pow(1.0 - t, 3.0));
        if (d->drag_last_us > 0 && (now - d->drag_last_us) > 55000)
            d->drag_vel *= 0.82;
        double target_sx = CLAMP(d->drag_over * 1.15 + d->drag_vel * 0.045, -1.15, 1.15);
        double target_sq = CLAMP(fabs(d->drag_vel) * 0.032 + fabs(d->drag_over) * 0.32, 0.0, 0.34);
        mac_seg_step_spring(&d->pill_x, &d->pill_x_vel, d->target_x, 380.0, 32.0, dt);
        mac_seg_step_spring(&d->pill_w, &d->pill_w_vel, d->target_w, 260.0, 26.0, dt);
        mac_seg_step_spring(&d->stretch_x, &d->stretch_vel, target_sx, 175.0, 17.5, dt);
        mac_seg_step_spring(&d->squash, &d->squash_vel, target_sq, 175.0, 18.0, dt);
        gtk_widget_queue_draw(w);
        return G_SOURCE_CONTINUE;
    }

    if (d->anim_mode == 1) {
        /* Quick tap: smooth spring slide from button to button, subtle jelly stretch */
        mac_seg_step_spring(&d->pill_x, &d->pill_x_vel, d->target_x, 280.0, 26.0, dt);
        mac_seg_step_spring(&d->pill_w, &d->pill_w_vel, d->target_w, 280.0, 26.0, dt);
        double target_sx = CLAMP(d->pill_x_vel * 0.00055, -0.35, 0.35);
        double target_sq = CLAMP(fabs(d->pill_x_vel) * 0.00028, 0.0, 0.14);
        mac_seg_step_spring(&d->stretch_x, &d->stretch_vel, target_sx, 210.0, 19.0, dt);
        mac_seg_step_spring(&d->squash, &d->squash_vel, target_sq, 210.0, 19.0, dt);
        d->glass_alpha *= pow(0.05, dt * 3.0);
        if (d->glass_alpha < 0.01) d->glass_alpha = 0.0;

        gtk_widget_queue_draw(w);
        gboolean pos_ok = fabs(d->pill_x - d->target_x) < 0.25 && fabs(d->pill_x_vel) < 2.0 &&
                          fabs(d->pill_w - d->target_w) < 0.25 && fabs(d->pill_w_vel) < 2.0;
        gboolean jelly_ok = fabs(d->stretch_x) < 0.008 && fabs(d->stretch_vel) < 0.05 &&
                            fabs(d->squash) < 0.005 && fabs(d->squash_vel) < 0.05;
        if (pos_ok && jelly_ok && d->glass_alpha <= 0.01) {
            d->pill_x = d->target_x; d->pill_w = d->target_w;
            d->pill_x_vel = d->pill_w_vel = 0.0;
            d->stretch_x = d->stretch_vel = 0.0;
            d->squash = d->squash_vel = 0.0;
            d->glass_alpha = 0.0;
            d->anim_mode = 0;
            d->tick_id = 0;
            d->last_tick_us = 0;
            return G_SOURCE_REMOVE;
        }
        return G_SOURCE_CONTINUE;
    }

    if (d->anim_mode == 2) {
        /* Release from hold/drag: glass lens morphs back to crisp resting pill */
        double t = CLAMP(elapsed_ms / 260.0, 0.0, 1.0);
        double ease = 1.0 - pow(1.0 - t, 3.0);
        d->glass_alpha = 1.0 - ease;
        mac_seg_step_spring(&d->pill_x, &d->pill_x_vel, d->target_x, 260.0, 25.0, dt);
        mac_seg_step_spring(&d->pill_w, &d->pill_w_vel, d->target_w, 260.0, 25.0, dt);
        mac_seg_step_spring(&d->stretch_x, &d->stretch_vel, 0.0, 190.0, 17.0, dt);
        mac_seg_step_spring(&d->squash, &d->squash_vel, 0.0, 190.0, 18.0, dt);

        gtk_widget_queue_draw(w);
        gboolean pos_ok = fabs(d->pill_x - d->target_x) < 0.25 && fabs(d->pill_x_vel) < 2.0 &&
                          fabs(d->pill_w - d->target_w) < 0.25 && fabs(d->pill_w_vel) < 2.0;
        gboolean jelly_ok = fabs(d->stretch_x) < 0.008 && fabs(d->stretch_vel) < 0.05 &&
                            fabs(d->squash) < 0.005 && fabs(d->squash_vel) < 0.05;
        if (t >= 1.0 && pos_ok && jelly_ok) {
            d->pill_x = d->target_x; d->pill_w = d->target_w;
            d->pill_x_vel = d->pill_w_vel = 0.0;
            d->stretch_x = d->stretch_vel = 0.0;
            d->squash = d->squash_vel = 0.0;
            d->glass_alpha = 0.0;
            d->anim_mode = 0;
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

static void mac_seg_ensure_tick(MacTahoeSegData *d)
{
    if (!d->tick_id && d->seg) {
        d->last_tick_us = 0;
        d->tick_id = gtk_widget_add_tick_callback(d->seg, mac_seg_tick, d, NULL);
    }
}

static void mac_seg_enter_hold(MacTahoeSegData *d, double cur_x)
{
    if (d->is_hold) return;
    d->is_hold = TRUE;
    d->anim_start_us = g_get_monotonic_time();
    d->anim_mode = 0;
    d->drag_over = 0.0;
    d->drag_vel = 0.0;
    d->drag_last_x = cur_x;
    d->drag_last_us = d->anim_start_us;

    GtkWidget *btns[16];
    int n = mac_seg_collect_buttons(d->seg, btns, 16);
    int hit = mac_seg_hit_index(d->seg, btns, n, cur_x);
    if (hit >= 0) {
        d->hover_idx = hit;
        mac_seg_sync_target_to_idx(d, hit);
    }
    /* If user grabbed inside the active pill, preserve grab offset; otherwise center pill under finger/cursor */
    double cx = d->pill_x + d->pill_w * 0.5;
    if (cur_x >= d->pill_x - 6.0 && cur_x <= d->pill_x + d->pill_w + 6.0)
        d->drag_grab_off = cur_x - cx;
    else
        d->drag_grab_off = 0.0;

    mac_seg_ensure_tick(d);
    gtk_widget_queue_draw(d->seg);
}

static gboolean mac_seg_hold_timeout_cb(gpointer user_data)
{
    MacTahoeSegData *d = (MacTahoeSegData *)user_data;
    d->hold_timer_id = 0;
    if (d->pressed && !d->is_hold)
        mac_seg_enter_hold(d, d->drag_last_x);
    return G_SOURCE_REMOVE;
}

static void mac_seg_activate_index(MacTahoeSegData *d, int idx)
{
    GtkWidget *btns[16];
    int n = mac_seg_collect_buttons(d->seg, btns, 16);
    if (idx < 0 || idx >= n) return;
    d->active_idx = idx;
    mac_seg_sync_target_to_idx(d, idx);
    d->internal_set = TRUE;
    if (GTK_IS_TOGGLE_BUTTON(btns[idx])) {
        if (!gtk_toggle_button_get_active(GTK_TOGGLE_BUTTON(btns[idx])))
            gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(btns[idx]), TRUE);
    } else if (GTK_IS_BUTTON(btns[idx])) {
        g_signal_emit_by_name(btns[idx], "clicked");
    }
    d->internal_set = FALSE;
}

static void mac_seg_on_btn_toggled(GtkToggleButton *btn, gpointer user_data)
{
    MacTahoeSegData *d = (MacTahoeSegData *)user_data;
    if (d->internal_set || !gtk_toggle_button_get_active(btn))
        return;
    GtkWidget *btns[16];
    int n = mac_seg_collect_buttons(d->seg, btns, 16);
    for (int i = 0; i < n; i++) {
        if (btns[i] == GTK_WIDGET(btn)) {
            if (i != d->active_idx) {
                d->active_idx = i;
                mac_seg_sync_target_to_idx(d, i);
                if (!d->is_hold) {
                    d->anim_mode = 1;
                    d->anim_start_us = g_get_monotonic_time();
                    mac_seg_ensure_tick(d);
                }
            }
            break;
        }
    }
}

static void mac_seg_drag_begin(GtkGestureDrag *g, double start_x, double start_y G_GNUC_UNUSED, gpointer user_data)
{
    MacTahoeSegData *d = (MacTahoeSegData *)user_data;
    GtkWidget *btns[16];
    int n = mac_seg_collect_buttons(d->seg, btns, 16);
    if (n <= 0) return;

    int cur_active = mac_seg_find_active(d->seg, btns, n);
    if (cur_active >= 0) {
        d->active_idx = cur_active;
        mac_seg_sync_target_to_idx(d, cur_active);
    }

    d->pressed = TRUE;
    d->is_hold = FALSE;
    d->drag_start_x = start_x;
    d->drag_last_x = start_x;
    d->drag_vel = 0.0;
    d->drag_over = 0.0;
    d->press_us = g_get_monotonic_time();
    d->drag_last_us = d->press_us;
    d->press_idx = mac_seg_hit_index(d->seg, btns, n, start_x);
    d->hover_idx = d->press_idx;

    /* Claim sequence so GtkToggleButton doesn't fire prematurely on press/release */
    gtk_gesture_set_state(GTK_GESTURE(g), GTK_EVENT_SEQUENCE_CLAIMED);

    mac_seg_cancel_hold_timer(d);
    d->hold_timer_id = g_timeout_add(260, mac_seg_hold_timeout_cb, d);
}

static void mac_seg_drag_update(GtkGestureDrag *g G_GNUC_UNUSED, double offset_x, double offset_y G_GNUC_UNUSED, gpointer user_data)
{
    MacTahoeSegData *d = (MacTahoeSegData *)user_data;
    if (!d->pressed) return;
    double cur_x = d->drag_start_x + offset_x;
    gint64 now = g_get_monotonic_time();

    /* Moving >= 12px while pressed immediately distinguishes hold/drag from a tap */
    if (!d->is_hold && fabs(offset_x) >= 12.0) {
        mac_seg_cancel_hold_timer(d);
        mac_seg_enter_hold(d, cur_x);
    }

    if (d->is_hold) {
        GtkWidget *btns[16];
        int n = mac_seg_collect_buttons(d->seg, btns, 16);
        if (n <= 0) return;

        double first_x = 0, last_x = 0, last_w = 0, by = 0, bh = 0;
        if (!mac_seg_btn_rect(d->seg, btns[0], &first_x, &by, NULL, &bh) ||
            !mac_seg_btn_rect(d->seg, btns[n - 1], &last_x, &by, &last_w, &bh))
            return;
        double min_x = first_x;
        double max_x = last_x + last_w - d->pill_w;
        double raw_x = cur_x - d->drag_grab_off - d->pill_w * 0.5;

        if (raw_x < min_x) {
            double over = min_x - raw_x;
            d->drag_over = -CLAMP(over / 42.0, 0.0, 1.0);
            d->target_x = min_x - MIN(over * 0.16, 8.0);
        } else if (raw_x > max_x) {
            double over = raw_x - max_x;
            d->drag_over = CLAMP(over / 42.0, 0.0, 1.0);
            d->target_x = max_x + MIN(over * 0.16, 8.0);
        } else {
            d->drag_over = 0.0;
            d->target_x = raw_x;
        }

        double dt_s = CLAMP((double)(now - d->drag_last_us) / 1000000.0, 0.002, 0.08);
        double vx = (cur_x - d->drag_last_x) / dt_s;
        d->drag_vel = d->drag_vel * 0.45 + CLAMP(vx / 320.0, -2.5, 2.5) * 0.55;
        d->drag_last_x = cur_x;
        d->drag_last_us = now;

        int hit = mac_seg_hit_index(d->seg, btns, n, d->target_x + d->pill_w * 0.5);
        if (hit >= 0 && hit != d->hover_idx) {
            d->hover_idx = hit;
            double hb_x, hb_y, hb_w, hb_h;
            if (mac_seg_btn_rect(d->seg, btns[hit], &hb_x, &hb_y, &hb_w, &hb_h))
                d->target_w = hb_w;
        }
        mac_seg_ensure_tick(d);
    } else {
        d->drag_last_x = cur_x;
    }
}

static void mac_seg_drag_end(GtkGestureDrag *g G_GNUC_UNUSED, double offset_x, double offset_y G_GNUC_UNUSED, gpointer user_data)
{
    MacTahoeSegData *d = (MacTahoeSegData *)user_data;
    mac_seg_cancel_hold_timer(d);
    gboolean was_hold = d->is_hold;
    d->pressed = FALSE;
    d->is_hold = FALSE;
    d->drag_over = 0.0;
    d->drag_vel = 0.0;

    if (was_hold) {
        /* Release from hold/drag: activate hovered tab and morph glass back to pill */
        if (d->hover_idx >= 0)
            mac_seg_activate_index(d, d->hover_idx);
        else
            mac_seg_sync_target_to_idx(d, d->active_idx);
        d->anim_mode = 2;
        d->anim_start_us = g_get_monotonic_time();
        mac_seg_ensure_tick(d);
    } else {
        /* Quick tap: smooth slide from old button to tapped button */
        GtkWidget *btns[16];
        int n = mac_seg_collect_buttons(d->seg, btns, 16);
        int target = mac_seg_hit_index(d->seg, btns, n, d->drag_start_x + offset_x);
        if (target >= 0) {
            mac_seg_activate_index(d, target);
            d->anim_mode = 1;
            d->anim_start_us = g_get_monotonic_time();
            mac_seg_ensure_tick(d);
        }
    }
}

static void mac_seg_drag_cancel(GtkGesture *g G_GNUC_UNUSED, GdkEventSequence *seq G_GNUC_UNUSED, gpointer user_data)
{
    MacTahoeSegData *d = (MacTahoeSegData *)user_data;
    mac_seg_cancel_hold_timer(d);
    gboolean was_hold = d->is_hold;
    d->pressed = FALSE;
    d->is_hold = FALSE;
    d->drag_over = 0.0;
    d->drag_vel = 0.0;
    if (was_hold) {
        mac_seg_sync_target_to_idx(d, d->active_idx);
        d->anim_mode = 2;
        d->anim_start_us = g_get_monotonic_time();
        mac_seg_ensure_tick(d);
    }
}

static void mac_seg_attach(GtkWidget *seg)
{
    if (!seg || g_object_get_data(G_OBJECT(seg), "mac_tahoe_seg_data"))
        return;

    MacTahoeSegData *d = g_new0(MacTahoeSegData, 1);
    d->seg = seg;
    d->active_idx = -1;
    d->press_idx = -1;
    d->hover_idx = -1;
    g_object_set_data_full(G_OBJECT(seg), "mac_tahoe_seg_data", d, mac_seg_free_data);
    gtk_widget_add_css_class(seg, "mac-glass-seg");

    /* Attach capture-phase drag gesture to distinguish tap vs hold-and-drag cleanly */
    GtkGesture *drag = gtk_gesture_drag_new();
    gtk_gesture_single_set_button(GTK_GESTURE_SINGLE(drag), 1);
    gtk_event_controller_set_propagation_phase(GTK_EVENT_CONTROLLER(drag), GTK_PHASE_CAPTURE);
    g_signal_connect(drag, "drag-begin", G_CALLBACK(mac_seg_drag_begin), d);
    g_signal_connect(drag, "drag-update", G_CALLBACK(mac_seg_drag_update), d);
    g_signal_connect(drag, "drag-end", G_CALLBACK(mac_seg_drag_end), d);
    g_signal_connect(drag, "cancel", G_CALLBACK(mac_seg_drag_cancel), d);
    gtk_widget_add_controller(seg, GTK_EVENT_CONTROLLER(drag));

    /* Observe child toggle buttons so programmatic tab switches (shortcuts) also slide */
    for (GtkWidget *c = gtk_widget_get_first_child(seg); c; c = gtk_widget_get_next_sibling(c)) {
        if (GTK_IS_TOGGLE_BUTTON(c)) {
            g_signal_connect(c, "toggled", G_CALLBACK(mac_seg_on_btn_toggled), d);
        }
    }

    /* Ensure CSS hides the static checked button fill so our sliding pill is the single indicator */
    static gboolean s_css_done = FALSE;
    if (!s_css_done) {
        s_css_done = TRUE;
        GtkCssProvider *p = gtk_css_provider_new();
        gtk_css_provider_load_from_string(p,
            ".mac-glass-seg { background: none; background-image: none; box-shadow: none; }\n"
            ".mac-glass-seg > button:checked, .mac-glass-seg > button:checked:hover,\n"
            ".mac-glass-seg > button:active, .mac-glass-seg > button:hover {\n"
            "  background: none; background-image: none; box-shadow: none; }\n"
            ".mac-glass-seg > button { background: none; background-image: none; }\n");
        GdkDisplay *disp = gdk_display_get_default();
        if (disp) {
            gtk_style_context_add_provider_for_display(disp, GTK_STYLE_PROVIDER(p),
                GTK_STYLE_PROVIDER_PRIORITY_USER + 20);
        }
        g_object_unref(p);
    }
}

static const char *MAC_TAHOE_SEG_FRAG =
    "uniform sampler2D u_source;\n"
    "uniform vec4 u_lens;\n"     /* cx, cy, half_w, half_h in shader coords */
    "uniform float u_alpha;\n"   /* 0..1 glass morph strength */
    "uniform float u_stretch;\n" /* directional jelly stretch */
    "uniform float u_squash;\n"  /* volume-preserving squash */
    "uniform float u_dark;\n"    /* 1.0 = dark mode, 0.0 = light mode */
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
    "vec2 jellyWarp(vec2 p, vec2 b, float stretch, float squash) {\n"
    "    float nx = clamp(p.x / max(b.x, 1.0), -1.5, 1.5);\n"
    "    float sDir = (stretch >= 0.0) ? 1.0 : -1.0;\n"
    "    float sMag = min(abs(stretch), 1.25);\n"
    "    float pullSide = smoothstep(-0.35, 1.0, nx * sDir) * sMag;\n"
    "    float waist = exp(-nx * nx * 1.6) * (sMag * 0.06 + squash * 0.08);\n"
    "    float xScale = 1.0 + squash * 0.30 + pullSide * 0.24;\n"
    "    float yScale = max(0.66, 1.0 - squash * 0.22 - pullSide * 0.10 - waist);\n"
    "    return vec2(p.x / xScale, p.y / yScale);\n"
    "}\n"
    "void mainImage(out vec4 fragColor, in vec2 fragCoord, in vec2 resolution, in vec2 uv) {\n"
    "    vec4 base = GskTexture(u_source, uv);\n"
    "    vec2 pRaw = fragCoord - u_lens.xy;\n"
    "    vec2 b = u_lens.zw;\n"
    "    vec2 p = jellyWarp(pRaw, b, u_stretch, u_squash);\n"
    "    float r = min(b.x, b.y);\n"
    "    float d = sdCapsule(p, b, r);\n"
    "    float ga = clamp(u_alpha, 0.0, 1.0);\n"
    "    if (d >= 4.0) { fragColor = base; return; }\n"
    "    /* Soft contact shadow outside the lifted glass lens */\n"
    "    vec4 outBase = base;\n"
    "    if (d > -0.5) {\n"
    "        float sdt = clamp(1.0 - (d + 0.5) / 4.5, 0.0, 1.0);\n"
    "        float sha = sdt * sdt * mix(0.18, 0.34, u_dark) * ga;\n"
    "        outBase = vec4(outBase.rgb * (1.0 - sha), max(outBase.a, sha));\n"
    "    }\n"
    "    float mask = (1.0 - smoothstep(-0.75, 0.75, d)) * ga;\n"
    "    if (mask <= 0.002) { fragColor = outBase; return; }\n"
    "    vec2 n2d = sdCapsuleDir(p, b, r);\n"
    "    float bevelW = clamp(r * 0.72, 6.0, 15.0);\n"
    "    float depth = clamp(-d / bevelW, 0.0, 1.0);\n"
    "    float u = 1.0 - depth;\n"
    "    float slope = pow(u, 2.8) * 1.15;\n"
    "    vec3 normal = vec3(n2d * sin(slope), cos(slope));\n"
    "    vec3 refr = refract(vec3(0.0, 0.0, -1.0), normal, 1.0 / 1.52);\n"
    "    float edgeDamp = smoothstep(0.0, 1.2, -d);\n"
    "    /* Center optical magnification + real Snell bevel refraction of u_source (no duplicate text) */\n"
    "    vec2 magPull = -pRaw * (0.075 * ga) * (1.0 - u * u * 0.55);\n"
    "    vec2 refrPull = refr.xy * vec2(15.0, 22.0) * edgeDamp * ga;\n"
    "    vec2 samplePx = clamp(fragCoord + magPull + refrPull, vec2(0.5), resolution - vec2(0.5));\n"
    "    vec2 sUV = samplePx / max(resolution, vec2(1.0));\n"
    "    /* Subtle chromatic dispersion only right at the curved rim */\n"
    "    float ch = 1.1 * u * u * edgeDamp * ga;\n"
    "    vec2 chUV = (n2d * ch) / max(resolution, vec2(1.0));\n"
    "    vec3 gCol;\n"
    "    gCol.r = GskTexture(u_source, clamp(sUV + chUV, vec2(0.0), vec2(1.0))).r;\n"
    "    vec4 midS = GskTexture(u_source, sUV);\n"
    "    gCol.g = midS.g;\n"
    "    gCol.b = GskTexture(u_source, clamp(sUV - chUV, vec2(0.0), vec2(1.0))).b;\n"
    "    /* Clear glass tint & crisp directional specular rim */\n"
    "    vec3 tint = mix(vec3(1.0), vec3(0.92, 0.94, 0.98), u_dark);\n"
    "    float bodyAlpha = midS.a;\n"
    "    float rt1 = smoothstep(0.0, 0.85, -d);\n"
    "    float rt2 = smoothstep(0.95, 2.3, -d);\n"
    "    float rimBand = rt1 * (1.0 - rt2);\n"
    "    vec2 lightDir = normalize(vec2(-0.35, -0.94));\n"
    "    float dirRim = pow(max(0.0, dot(n2d, lightDir)), 1.5) * 0.72 + pow(max(0.0, dot(n2d, -lightDir)), 2.2) * 0.38;\n"
    "    float fresnel = pow(u, 3.4) * mix(0.16, 0.14, u_dark);\n"
    "    float rimGlow = rimBand * (0.28 + dirRim * 0.56) + fresnel;\n"
    "    float glassA = clamp(max(bodyAlpha, mix(0.16, 0.14, u_dark) + rimGlow), 0.0, 1.0);\n"
    "    vec3 col = clamp(gCol + tint * (mix(0.06, 0.045, u_dark) * (1.0 - bodyAlpha * 0.35) + rimGlow), 0.0, glassA);\n"
    "    fragColor = mix(outBase, vec4(col, glassA), mask);\n"
    "}\n";

#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wdeprecated-declarations"
static GskGLShader *mac_seg_get_shader(GtkWidget *w)
{
    static GskGLShader *s_shader = NULL;
    static gboolean s_tried = FALSE;
    static gboolean s_compiled = FALSE;
    if (!s_tried) {
        s_tried = TRUE;
        GBytes *bytes = g_bytes_new_static(MAC_TAHOE_SEG_FRAG, strlen(MAC_TAHOE_SEG_FRAG));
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
#pragma GCC diagnostic pop

static void mac_seg_draw_glass_lens(GtkSnapshot *snapshot, double cx, double cy, double bw, double bh,
                                    double ga, double sx, double sq, gboolean is_dark)
{
    float bx = (float)(bw * 0.5);
    float by = (float)(bh * 0.5);
    float br = fminf(bx, by);
    float sDir = (sx >= 0.0) ? 1.0f : -1.0f;
    float sMag = (float)fmin(fabs(sx), 1.25);
    float fsq = (float)CLAMP(sq, 0.0, 0.36);

    float max_x_ext = bx * (1.0f + fsq * 0.38f + sMag * 0.32f) + 6.0f;
    float max_y_ext = by + 6.0f;
    int x0 = (int)floor(cx - max_x_ext);
    int y0 = (int)floor(cy - max_y_ext);
    int x1 = (int)ceil(cx + max_x_ext);
    int y1 = (int)ceil(cy + max_y_ext);
    int tex_scale = 2;
    int pw = MAX(1, (x1 - x0) * tex_scale);
    int ph = MAX(1, (y1 - y0) * tex_scale);

    gsize byte_len = (gsize)pw * (gsize)ph * 4;
    guint8 *buf = g_malloc0(byte_len);

    float bevelW = CLAMP(br * 0.65f, 6.0f, 13.0f);
    float ldx = -0.35f, ldy = -0.94f;
    float fga = (float)CLAMP(ga, 0.0, 1.0);

    for (int iy = 0; iy < ph; iy++) {
        float py_raw = ((float)y0 + ((float)iy + 0.5f) / (float)tex_scale) - (float)cy;
        for (int ix = 0; ix < pw; ix++) {
            float px_raw = ((float)x0 + ((float)ix + 0.5f) / (float)tex_scale) - (float)cx;

            float nx = CLAMP(px_raw / fmaxf(bx, 1.0f), -1.5f, 1.5f);
            float pull_t = CLAMP((nx * sDir + 0.35f) / 1.35f, 0.0f, 1.0f);
            float pullSide = (pull_t * pull_t * (3.0f - 2.0f * pull_t)) * sMag;
            float waist = expf(-nx * nx * 1.6f) * (sMag * 0.06f + fsq * 0.08f);
            float xScale = 1.0f + fsq * 0.30f + pullSide * 0.24f;
            float yScale = fmaxf(0.66f, 1.0f - fsq * 0.22f - pullSide * 0.10f - waist);

            float px = px_raw / xScale;
            float py = py_raw / yScale;

            float qx = fabsf(px) - bx + br;
            float qy = fabsf(py) - by + br;
            float mq = fmaxf(qx, qy);
            float d = (mq < 0.0f ? mq : 0.0f) + hypotf(fmaxf(qx, 0.0f), fmaxf(qy, 0.0f)) - br;

            if (d >= 3.5f) continue;

            /* Soft contact drop shadow outside lens */
            float sh_a = 0.0f;
            if (d > -0.5f) {
                float sdt = CLAMP(1.0f - (d + 0.5f) / 4.0f, 0.0f, 1.0f);
                sh_a = sdt * sdt * (is_dark ? 0.30f : 0.16f) * fga;
            }

            if (d >= 0.45f) {
                if (sh_a > 0.002f) {
                    gsize idx = ((gsize)iy * (gsize)pw + (gsize)ix) * 4;
                    buf[idx + 3] = (guint8)(sh_a * 255.0f + 0.5f);
                }
                continue;
            }

            float mt = CLAMP((d + 0.45f) / 0.90f, 0.0f, 1.0f);
            float mask = (1.0f - mt * mt * (3.0f - 2.0f * mt)) * fga;

            float n2x, n2y;
            float sxs = (px < 0.0f) ? -1.0f : 1.0f;
            float sys = (py < 0.0f) ? -1.0f : 1.0f;
            if (qx > 0.0f && qy > 0.0f) {
                float ql = hypotf(qx, qy);
                n2x = (qx / ql) * sxs;
                n2y = (qy / ql) * sys;
            } else if (qx > qy) {
                n2x = sxs; n2y = 0.0f;
            } else {
                n2x = 0.0f; n2y = sys;
            }

            float depth = CLAMP(-d / bevelW, 0.0f, 1.0f);
            float u = 1.0f - depth;
            float fresnel = powf(u, 3.2f);
            float dotL = n2x * ldx + n2y * ldy;
            float dirRim = powf(fmaxf(0.0f, dotL), 1.5f) * 0.72f + powf(fmaxf(0.0f, -dotL), 2.2f) * 0.38f;
            float rt1 = CLAMP(-d / 0.45f, 0.0f, 1.0f);
            float rt2 = CLAMP((-d - 0.85f) / 0.95f, 0.0f, 1.0f);
            float rimBand = (rt1 * rt1 * (3.0f - 2.0f * rt1)) * (1.0f - (rt2 * rt2 * (3.0f - 2.0f * rt2)));

            /* Crystal-clear translucent lens shell (keeps tab text razor-sharp inside) */
            float base_a = is_dark ? 0.14f : 0.22f;
            float rim_a = rimBand * (0.28f + dirRim * 0.54f) + fresnel * (is_dark ? 0.18f : 0.22f);
            float out_a = CLAMP((base_a + rim_a) * mask, 0.0f, 0.92f);

            float glass_l = is_dark ? (0.86f + 0.14f * rimBand) : 1.0f;
            float spec = CLAMP(rim_a / fmaxf(base_a + rim_a, 0.001f), 0.0f, 1.0f);
            float body_l = is_dark ? 0.92f : 1.0f;
            float col = body_l * (1.0f - spec) + glass_l * spec;

            gsize idx = ((gsize)iy * (gsize)pw + (gsize)ix) * 4;
            buf[idx + 0] = (guint8)(col * out_a * 255.0f + 0.5f);
            buf[idx + 1] = (guint8)(col * out_a * 255.0f + 0.5f);
            buf[idx + 2] = (guint8)(col * out_a * 255.0f + 0.5f);
            buf[idx + 3] = (guint8)(out_a * 255.0f + 0.5f);
        }
    }

    GBytes *bytes = g_bytes_new_take(buf, byte_len);
    GdkTexture *tex = gdk_memory_texture_new(pw, ph, GDK_MEMORY_B8G8R8A8_PREMULTIPLIED, bytes, (gsize)pw * 4);
    g_bytes_unref(bytes);
    gtk_snapshot_append_texture(snapshot, tex, &GRAPHENE_RECT_INIT((float)x0, (float)y0, (float)(x1 - x0), (float)(y1 - y0)));
    g_object_unref(tex);
}

static gboolean mac_seg_is_switcher(GtkWidget *w)
{
    if (!w) return FALSE;
    const char *tname = G_OBJECT_TYPE_NAME(w);
    return gtk_widget_has_css_class(w, "ma-seg") ||
           g_strcmp0(tname, "GtkStackSwitcher") == 0 ||
           g_strcmp0(tname, "AdwViewSwitcher") == 0;
}

static void mac_seg_snapshot_impl(GtkWidget *w, GtkSnapshot *snapshot, void (*orig)(GtkWidget *, GtkSnapshot *))
{
    if (!mac_seg_is_switcher(w)) {
        if (orig) orig(w, snapshot);
        return;
    }
    if (!g_object_get_data(G_OBJECT(w), "mac_tahoe_seg_data"))
        mac_seg_attach(w);

    MacTahoeSegData *d = g_object_get_data(G_OBJECT(w), "mac_tahoe_seg_data");
    if (!d || d->in_snapshot) {
        if (orig) orig(w, snapshot);
        return;
    }

    int aw = gtk_widget_get_width(w);
    int ah = gtk_widget_get_height(w);
    GtkWidget *btns[16];
    int n = mac_seg_collect_buttons(w, btns, 16);
    if (aw <= 0 || ah <= 0 || n <= 0) {
        if (orig) orig(w, snapshot);
        return;
    }

    int cur_active = mac_seg_find_active(w, btns, n);
    if (cur_active >= 0) {
        if (!d->initialized) {
            d->active_idx = cur_active;
            mac_seg_sync_target_to_idx(d, cur_active);
        } else if (!d->is_hold && d->anim_mode == 0 && cur_active != d->active_idx) {
            d->active_idx = cur_active;
            mac_seg_sync_target_to_idx(d, cur_active);
            d->anim_mode = 1;
            d->anim_start_us = g_get_monotonic_time();
            mac_seg_ensure_tick(d);
        } else if (!d->is_hold && d->anim_mode == 0) {
            /* Keep resting pill locked cleanly after window resize */
            double bx, by, bw, bh;
            if (mac_seg_btn_rect(w, btns[cur_active], &bx, &by, &bw, &bh)) {
                d->pill_x = d->target_x = bx;
                d->pill_w = d->target_w = bw;
            }
        }
    }

    AdwStyleManager *sm = adw_style_manager_get_default();
    gboolean is_dark = sm ? adw_style_manager_get_dark(sm) : TRUE;

    d->in_snapshot = TRUE;

    /* Active pill geometry */
    double bx = 0, by = 3, bw = 0, bh = MAX(1.0, ah - 6.0);
    if (d->active_idx >= 0 && d->active_idx < n)
        mac_seg_btn_rect(w, btns[d->active_idx], &bx, &by, &bw, &bh);
    float px = (float)d->pill_x;
    float py = (float)by;
    float pw = (float)MAX(20.0, d->pill_w);
    float ph = (float)MAX(18.0, bh);
    double ga = CLAMP(d->glass_alpha, 0.0, 1.0);
    float sq = (float)CLAMP(d->squash, 0.0, 0.34);
    float sx = (float)CLAMP(d->stretch_x, -1.15, 1.15);

    /* Render track + pill + child buttons once into an offscreen node when using GL refraction shader */
    GskGLShader *shader = (ga > 0.01) ? mac_seg_get_shader(w) : NULL;
    GtkSnapshot *target = shader ? gtk_snapshot_new() : snapshot;

    /* 1. Capsule track pill */
    graphene_rect_t tr_rect = GRAPHENE_RECT_INIT(0.0f, 0.0f, (float)aw, (float)ah);
    GskRoundedRect tr_rr;
    gsk_rounded_rect_init_from_rect(&tr_rr, &tr_rect, (float)ah * 0.5f);
    GdkRGBA track_col = is_dark
        ? (GdkRGBA){ 1.0f, 1.0f, 1.0f, 0.08f }
        : (GdkRGBA){ 0.0f, 0.0f, 0.0f, 0.065f };
    gtk_snapshot_push_rounded_clip(target, &tr_rr);
    gtk_snapshot_append_color(target, &track_col, &tr_rect);
    gtk_snapshot_pop(target);

    /* Subtle hairline border around capsule */
    GdkRGBA tr_border = is_dark
        ? (GdkRGBA){ 1.0f, 1.0f, 1.0f, 0.13f }
        : (GdkRGBA){ 0.0f, 0.0f, 0.0f, 0.09f };
    GdkRGBA bc[4] = { tr_border, tr_border, tr_border, tr_border };
    float bw_arr[4] = { 0.75f, 0.75f, 0.75f, 0.75f };
    gtk_snapshot_append_border(target, &tr_rr, bw_arr, bc);

    /* 2. Resting / sliding pill behind tab text (fades cleanly into glass lens on hold) */
    if (ga < 0.99) {
        float w_cur = pw * (1.0f + sq * 0.18f + fabsf(sx) * 0.08f);
        float h_cur = ph * (1.0f - sq * 0.10f);
        float x_cur = px + (pw - w_cur) * 0.5f;
        float y_cur = py + (ph - h_cur) * 0.5f;
        graphene_rect_t pr = GRAPHENE_RECT_INIT(x_cur, y_cur, w_cur, h_cur);
        GskRoundedRect prr;
        gsk_rounded_rect_init_from_rect(&prr, &pr, h_cur * 0.5f);
        float pa = (float)(1.0 - ga);
        GdkRGBA fill = is_dark
            ? (GdkRGBA){ 1.0f, 1.0f, 1.0f, 0.17f * pa }
            : (GdkRGBA){ 1.0f, 1.0f, 1.0f, 0.92f * pa };
        if (!is_dark && pa > 0.1f) {
            GdkRGBA sh = { 0.0f, 0.0f, 0.0f, 0.10f * pa };
            gtk_snapshot_append_outset_shadow(target, &prr, &sh, 0.0f, 1.0f, 0.0f, 3.0f);
        }
        gtk_snapshot_push_rounded_clip(target, &prr);
        gtk_snapshot_append_color(target, &fill, &pr);
        gtk_snapshot_pop(target);
    }

    /* 3. Render tab buttons ONCE (sharp text, never duplicated) */
    for (GtkWidget *c = gtk_widget_get_first_child(w); c; c = gtk_widget_get_next_sibling(c)) {
        if (gtk_widget_get_visible(c))
            gtk_widget_snapshot_child(w, c, target);
    }

    /* 4. Enlarged Liquid Glass lens with real Snell refraction of u_source during hold/drag */
    if (shader) {
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wdeprecated-declarations"
        GskRenderNode *bg_node = gtk_snapshot_free_to_node(target);
        double cx = (double)px + (double)pw * 0.5;
        double cy = (double)py + (double)ph * 0.5;
        double gw = (double)pw + 18.0 * ga;
        double gh = (double)ph + 12.0 * ga;
        float pad_x = (float)(gw * 0.45 + 24.0);
        float pad_y = 20.0f;
        graphene_rect_t shader_bounds = GRAPHENE_RECT_INIT(
            MIN(-pad_x, (float)(cx - gw * 0.5) - pad_x),
            MIN(-pad_y, (float)(cy - gh * 0.5) - pad_y),
            MAX((float)aw + pad_x * 2.0f, (float)gw + pad_x * 2.0f),
            MAX((float)ah + pad_y * 2.0f, (float)gh + pad_y * 2.0f)
        );
        GskShaderArgsBuilder *ab = gsk_shader_args_builder_new(shader, NULL);
        graphene_vec4_t lens_vec;
        graphene_vec4_init(&lens_vec,
                           (float)cx - shader_bounds.origin.x,
                           (float)cy - shader_bounds.origin.y,
                           (float)(gw * 0.5),
                           (float)(gh * 0.5));
        gsk_shader_args_builder_set_vec4(ab, 0, &lens_vec);
        gsk_shader_args_builder_set_float(ab, 1, (float)ga);
        gsk_shader_args_builder_set_float(ab, 2, sx);
        gsk_shader_args_builder_set_float(ab, 3, sq);
        gsk_shader_args_builder_set_float(ab, 4, is_dark ? 1.0f : 0.0f);
        GBytes *args = gsk_shader_args_builder_free_to_args(ab);

        gtk_snapshot_push_gl_shader(snapshot, shader, &shader_bounds, args);
        if (bg_node) {
            gtk_snapshot_append_node(snapshot, bg_node);
            gsk_render_node_unref(bg_node);
        }
        gtk_snapshot_gl_shader_pop_texture(snapshot);
        gtk_snapshot_pop(snapshot);
        g_bytes_unref(args);
#pragma GCC diagnostic pop
    } else if (ga > 0.01) {
        /* Fallback without GL shader: draw translucent specular shell directly (NO second text draw!) */
        double cx = (double)px + (double)pw * 0.5;
        double cy = (double)py + (double)ph * 0.5;
        double gw = (double)pw + 18.0 * ga;
        double gh = (double)ph + 12.0 * ga;
        mac_seg_draw_glass_lens(snapshot, cx, cy, gw, gh, ga, sx, sq, is_dark);
    }

    d->in_snapshot = FALSE;
}

static void mac_seg_unmap_impl(GtkWidget *w, void (*orig)(GtkWidget *))
{
    MacTahoeSegData *d = g_object_get_data(G_OBJECT(w), "mac_tahoe_seg_data");
    if (d) {
        mac_seg_cancel_hold_timer(d);
        d->pressed = FALSE;
        d->is_hold = FALSE;
        if (d->tick_id) {
            gtk_widget_remove_tick_callback(w, d->tick_id);
            d->tick_id = 0;
        }
        d->glass_alpha = 0.0;
        d->stretch_x = d->stretch_vel = 0.0;
        d->squash = d->squash_vel = 0.0;
        d->anim_mode = 0;
    }
    if (orig) orig(w);
}

static void mac_seg_box_snapshot(GtkWidget *w, GtkSnapshot *snapshot) { mac_seg_snapshot_impl(w, snapshot, mac_seg_orig_box_snapshot); }
static void mac_seg_box_unmap(GtkWidget *w) { mac_seg_unmap_impl(w, mac_seg_orig_box_unmap); }
static void mac_seg_ss_snapshot(GtkWidget *w, GtkSnapshot *snapshot) { mac_seg_snapshot_impl(w, snapshot, mac_seg_orig_ss_snapshot); }
static void mac_seg_ss_unmap(GtkWidget *w) { mac_seg_unmap_impl(w, mac_seg_orig_ss_unmap); }
static void mac_seg_vs_snapshot(GtkWidget *w, GtkSnapshot *snapshot) { mac_seg_snapshot_impl(w, snapshot, mac_seg_orig_vs_snapshot); }
static void mac_seg_vs_unmap(GtkWidget *w) { mac_seg_unmap_impl(w, mac_seg_orig_vs_unmap); }

static void install_mac_tahoe_segments_hooks(void)
{
    static gboolean installed = FALSE;
    if (installed) return;
    installed = TRUE;

    g_type_ensure(GTK_TYPE_BOX);
    GtkWidgetClass *bk = GTK_WIDGET_CLASS(g_type_class_ref(GTK_TYPE_BOX));
    if (bk) {
        mac_seg_orig_box_snapshot = bk->snapshot;
        bk->snapshot = mac_seg_box_snapshot;
        mac_seg_orig_box_unmap = bk->unmap;
        bk->unmap = mac_seg_box_unmap;
    }

    g_type_ensure(GTK_TYPE_STACK_SWITCHER);
    GtkWidgetClass *sk = GTK_WIDGET_CLASS(g_type_class_ref(GTK_TYPE_STACK_SWITCHER));
    if (sk && sk != bk) {
        mac_seg_orig_ss_snapshot = sk->snapshot;
        sk->snapshot = mac_seg_ss_snapshot;
        mac_seg_orig_ss_unmap = sk->unmap;
        sk->unmap = mac_seg_ss_unmap;
    }

    GType vs_type = g_type_from_name("AdwViewSwitcher");
    if (!vs_type) vs_type = adw_view_switcher_get_type();
    if (vs_type) {
        GtkWidgetClass *vk = GTK_WIDGET_CLASS(g_type_class_ref(vs_type));
        if (vk && vk != bk && vk != sk) {
            mac_seg_orig_vs_snapshot = vk->snapshot;
            vk->snapshot = mac_seg_vs_snapshot;
            mac_seg_orig_vs_unmap = vk->unmap;
            vk->unmap = mac_seg_vs_unmap;
        }
    }
}

#endif
