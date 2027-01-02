#ifndef MAC_TAHOE_SWITCH_H
#define MAC_TAHOE_SWITCH_H

/* The switch of macOS 27. At rest: a 36x16 track with a 21x13 white knob, as
 * measured on a System Settings screenshot. While it is pressed or moving the
 * knob is a lens of clear glass, larger than the track, with the track seen
 * through it. The curves below are read frame by frame (30 per second) from
 * Apple's own recording of the control (WWDC25, session 284, 17:43). */

#include <gtk/gtk.h>
#include <adwaita.h>
#include <math.h>

typedef struct {
    GtkWidget *widget;
    guint tick_id;
    gboolean pressed, dragging;
    double pos;               /* 0 off .. 1 on, may go a little past the ends */
    double from, to;          /* of the move */
    gint64 move_us;           /* when the move began, 0: none */
    double tint, tint_from;   /* colour of the track: 0 off .. 1 on */
    double size, size_from;   /* 0 knob .. 1 lens */
    double white, white_from; /* 1 white knob .. 0 clear glass */
    gint64 glass_us;          /* when the knob began to grow or to shrink */
    gboolean glass;           /* growing or grown */
    double drag_from, drag_to;
    double jelly, jelly_vel;  /* while it is dragged: + wider and lower */
    gint64 last_us;
} MacTahoeSwitchData;

static void (*orig_switch_map)(GtkWidget *w) = NULL;
static void (*orig_switch_unmap)(GtkWidget *w) = NULL;
static void (*orig_switch_snapshot)(GtkWidget *w, GtkSnapshot *snapshot) = NULL;

#define MAC_SWITCH_FRAME (1000.0 / 30.0)
/* one value for each frame of the recording */
static const float MAC_SWITCH_MOVE[]   = { 0, .29f, .63f, .85f, .90f, .935f, .967f, 1.008f, 1.035f, 1.055f, 1.06f, 1.055f, 1.045f, 1.035f, 1.025f, 1.015f, 1.005f, 1 };
static const float MAC_SWITCH_TALL[]   = { 0, .01f, .03f, .10f, .15f, .11f, .035f, -.01f, -.05f, -.076f, -.08f, -.076f, -.062f, -.035f, -.015f, -.005f, 0, 0 };
static const float MAC_SWITCH_WIDE[]   = { 0, .01f, 0, -.07f, -.09f, -.075f, -.02f, .04f, .085f, .11f, .11f, .105f, .09f, .065f, .035f, .015f, .005f, 0 };
static const float MAC_SWITCH_TINT[]   = { 0, .04f, .20f, .42f, .58f, .71f, .81f, .88f, .93f, .97f, 1 };
static const float MAC_SWITCH_GROW[]   = { 0, .30f, .78f, .91f, .96f, 1 };
static const float MAC_SWITCH_CLEAR[]  = { 0, .32f, .60f, .78f, .88f, .93f, .97f, 1 };
static const float MAC_SWITCH_SHRINK[] = { 0, .51f, .73f, .87f, .93f, 1 };
static const float MAC_SWITCH_WHITEN[] = { 0, .30f, .53f, .62f, .68f, .77f, .87f, .95f, 1 };
#define MAC_SWITCH_AT(t, ms) mac_switch_curve(t, G_N_ELEMENTS(t), ms)

static double mac_switch_curve(const float *v, int n, double ms)
{
    double x = ms / MAC_SWITCH_FRAME;
    if (x <= 0) return v[0];
    if (x >= n - 1) return v[n - 1];
    int i = (int)x;
    double t = x - i, a = v[MAX(i - 1, 0)], b = v[i], c = v[i + 1], d = v[MIN(i + 2, n - 1)];
    return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
}

static MacTahoeSwitchData *mac_switch_get_data(GtkWidget *w)
{
    MacTahoeSwitchData *d = g_object_get_data(G_OBJECT(w), "mac_tahoe_switch_data");
    if (d) return d;
    d = g_new0(MacTahoeSwitchData, 1);
    d->widget = w;
    d->pos = d->from = d->to = d->tint = gtk_switch_get_active(GTK_SWITCH(w)) ? 1.0 : 0.0;
    d->white = 1.0;
    g_object_set_data_full(G_OBJECT(w), "mac_tahoe_switch_data", d, g_free);
    return d;
}

static void mac_switch_rest(MacTahoeSwitchData *d)
{
    d->pos = d->from = d->tint = d->to;
    d->size = d->jelly = d->jelly_vel = 0.0;
    d->white = 1.0;
    d->move_us = d->glass_us = d->last_us = 0;
    d->glass = FALSE;
}

static void mac_switch_set_glass(MacTahoeSwitchData *d, gboolean on, gint64 now)
{
    if (d->glass == on) return;
    d->glass = on;
    d->glass_us = now;
    d->size_from = d->size;
    d->white_from = d->white;
}

static gboolean mac_switch_tick(GtkWidget *w, GdkFrameClock *fc, gpointer user_data)
{
    MacTahoeSwitchData *d = user_data;
    gint64 now = gdk_frame_clock_get_frame_time(fc);
    double dt = d->last_us ? CLAMP((now - d->last_us) / 1e6, 0.0, 0.035) : 0.0;
    d->last_us = now;

    double moved = d->move_us ? MAX(0.0, (now - d->move_us) / 1000.0) : 1e6;
    if (d->dragging) {
        double was = d->pos;
        d->pos += (d->drag_to - d->pos) * (1.0 - exp(-dt * 45.0));
        d->tint += ((d->pos >= 0.5 ? 1.0 : 0.0) - d->tint) * (1.0 - exp(-dt * 8.0));
        double speed = dt > 0 ? fabs(d->pos - was) / dt : 0.0;
        d->jelly_vel += ((CLAMP(speed * 0.02, 0.0, 0.11) - d->jelly) * 260.0 - d->jelly_vel * 16.0) * dt;
        d->jelly += d->jelly_vel * dt;
    } else {
        d->jelly *= exp(-dt * 12.0);
        if (d->move_us) {
            d->pos = d->from + (d->to - d->from) * MAC_SWITCH_AT(MAC_SWITCH_MOVE, moved);
            d->tint = d->tint_from + (d->to - d->tint_from) * MAC_SWITCH_AT(MAC_SWITCH_TINT, moved);
            /* a click: the glass goes back to white once the knob has arrived */
            if (!d->pressed && moved > 230.0) mac_switch_set_glass(d, FALSE, now);
            if (moved > (G_N_ELEMENTS(MAC_SWITCH_MOVE) - 1) * MAC_SWITCH_FRAME) d->move_us = 0;
        } else if (!d->pressed) {
            mac_switch_set_glass(d, FALSE, now);
        }
    }

    double ms = d->glass_us ? MAX(0.0, (now - d->glass_us) / 1000.0) : 1e6;
    if (d->glass) {
        d->size = d->size_from + (1.0 - d->size_from) * MAC_SWITCH_AT(MAC_SWITCH_GROW, ms);
        d->white = d->white_from * (1.0 - MAC_SWITCH_AT(MAC_SWITCH_CLEAR, ms));
    } else {
        d->size = d->size_from * (1.0 - MAC_SWITCH_AT(MAC_SWITCH_SHRINK, ms));
        d->white = d->white_from + (1.0 - d->white_from) * MAC_SWITCH_AT(MAC_SWITCH_WHITEN, ms);
    }
    gtk_widget_queue_draw(w);

    if (d->dragging || d->move_us || fabs(d->jelly) > 0.002 || ms < 300.0) return G_SOURCE_CONTINUE;
    if (!d->pressed) mac_switch_rest(d);
    d->last_us = 0;
    d->tick_id = 0;
    return G_SOURCE_REMOVE;
}

static gint64 mac_switch_now(GtkWidget *w)
{
    GdkFrameClock *fc = gtk_widget_get_frame_clock(w);
    return fc ? gdk_frame_clock_get_frame_time(fc) : g_get_monotonic_time();
}

static void mac_switch_run(MacTahoeSwitchData *d)
{
    if (!d->tick_id) d->tick_id = gtk_widget_add_tick_callback(d->widget, mac_switch_tick, d, NULL);
    gtk_widget_queue_draw(d->widget);
}

static void mac_switch_move_to(MacTahoeSwitchData *d, double to)
{
    gboolean still = FALSE;
    g_object_get(gtk_widget_get_settings(d->widget), "gtk-enable-animations", &still, NULL);
    d->to = to;
    if (!still || !gtk_widget_get_mapped(d->widget)) {
        mac_switch_rest(d);
        gtk_widget_queue_draw(d->widget);
        return;
    }
    gint64 now = mac_switch_now(d->widget);
    d->from = d->pos;
    d->tint_from = d->tint;
    d->move_us = now;
    mac_switch_set_glass(d, TRUE, now);
    mac_switch_run(d);
}

static void mac_switch_on_notify_active(GObject *obj, GParamSpec *pspec G_GNUC_UNUSED, gpointer user_data G_GNUC_UNUSED)
{
    MacTahoeSwitchData *d = mac_switch_get_data(GTK_WIDGET(obj));
    double to = gtk_switch_get_active(GTK_SWITCH(obj)) ? 1.0 : 0.0;
    if (!d->pressed && d->to != to) mac_switch_move_to(d, to);
}

/* x, y, width and height of the track inside the widget */
static void mac_switch_track(GtkWidget *w, float *x, float *y, float *tw, float *th)
{
    int aw = gtk_widget_get_width(w), ah = gtk_widget_get_height(w);
    *th = MIN(ah, 24);
    *tw = MIN((float)aw, *th * 2.25f);
    *x = (aw - *tw) * 0.5f;
    *y = (ah - *th) * 0.5f;
}

static void mac_switch_drag_begin(GtkGestureDrag *gesture, double x G_GNUC_UNUSED, double y G_GNUC_UNUSED, gpointer user_data)
{
    MacTahoeSwitchData *d = mac_switch_get_data(user_data);
    if (!gtk_widget_get_sensitive(d->widget)) return;
    gtk_gesture_set_state(GTK_GESTURE(gesture), GTK_EVENT_SEQUENCE_CLAIMED);
    d->pressed = TRUE;
    d->dragging = FALSE;
    mac_switch_set_glass(d, TRUE, mac_switch_now(d->widget));
    mac_switch_run(d);
}

static void mac_switch_drag_update(GtkGestureDrag *gesture G_GNUC_UNUSED, double dx, double dy G_GNUC_UNUSED, gpointer user_data)
{
    MacTahoeSwitchData *d = mac_switch_get_data(user_data);
    if (!d->pressed || (!d->dragging && fabs(dx) <= 3.0)) return;
    if (!d->dragging) {
        d->dragging = TRUE;
        d->move_us = 0;
        d->drag_from = d->pos;
    }
    float x, y, tw, th;
    mac_switch_track(d->widget, &x, &y, &tw, &th);
    double raw = d->drag_from + dx / MAX(6.0, tw - th * 1.5), in = CLAMP(raw, 0.0, 1.0);
    d->drag_to = in + CLAMP((raw - in) * 0.10, -0.12, 0.12); /* the ends give a little */
    mac_switch_run(d);
}

static void mac_switch_release(MacTahoeSwitchData *d, gboolean on)
{
    gboolean was = gtk_switch_get_active(GTK_SWITCH(d->widget));
    if (on != was) gtk_switch_set_active(GTK_SWITCH(d->widget), on);
    d->pressed = d->dragging = FALSE;
    /* a handler may have refused the change */
    mac_switch_move_to(d, gtk_switch_get_active(GTK_SWITCH(d->widget)) ? 1.0 : 0.0);
}

static void mac_switch_drag_end(GtkGestureDrag *gesture G_GNUC_UNUSED, double dx G_GNUC_UNUSED, double dy G_GNUC_UNUSED, gpointer user_data)
{
    MacTahoeSwitchData *d = mac_switch_get_data(user_data);
    if (d->pressed) mac_switch_release(d, d->dragging ? d->drag_to >= 0.5 : !gtk_switch_get_active(GTK_SWITCH(d->widget)));
}

static void mac_switch_drag_cancel(GtkGesture *gesture G_GNUC_UNUSED, GdkEventSequence *seq G_GNUC_UNUSED, gpointer user_data)
{
    MacTahoeSwitchData *d = mac_switch_get_data(user_data);
    if (d->pressed) mac_switch_release(d, gtk_switch_get_active(GTK_SWITCH(d->widget)));
}

static void mac_switch_ensure_bound(GtkWidget *w)
{
    if (g_object_get_data(G_OBJECT(w), "mac_tahoe_switch_bound")) return;
    g_object_set_data(G_OBJECT(w), "mac_tahoe_switch_bound", GINT_TO_POINTER(1));
    gtk_widget_add_css_class(w, "mac-tahoe-switch");
    /* The track is drawn here: the one of the style sheet would show under it. */
    static GtkCssProvider *bare = NULL;
    if (!bare) {
        bare = gtk_css_provider_new();
        gtk_css_provider_load_from_string(bare, "switch.mac-tahoe-switch { background: none; border: none; box-shadow: none; }");
        gtk_style_context_add_provider_for_display(gtk_widget_get_display(w), GTK_STYLE_PROVIDER(bare), 30000);
    }
    mac_switch_get_data(w);
    gtk_widget_set_overflow(w, GTK_OVERFLOW_VISIBLE);
    g_signal_connect(w, "notify::active", G_CALLBACK(mac_switch_on_notify_active), NULL);

    /* The gestures of GtkSwitch would cancel ours. */
    GListModel *ctrls = gtk_widget_observe_controllers(w);
    for (guint i = 0, n = g_list_model_get_n_items(ctrls); i < n; i++) {
        GtkEventController *c = g_list_model_get_item(ctrls, i);
        if (GTK_IS_GESTURE_PAN(c) || GTK_IS_GESTURE_CLICK(c)) gtk_event_controller_set_propagation_phase(c, GTK_PHASE_NONE);
        g_object_unref(c);
    }
    g_object_unref(ctrls);

    GtkGesture *drag = gtk_gesture_drag_new();
    gtk_gesture_single_set_button(GTK_GESTURE_SINGLE(drag), 1);
    gtk_event_controller_set_propagation_phase(GTK_EVENT_CONTROLLER(drag), GTK_PHASE_CAPTURE);
    g_signal_connect(drag, "drag-begin", G_CALLBACK(mac_switch_drag_begin), w);
    g_signal_connect(drag, "drag-update", G_CALLBACK(mac_switch_drag_update), w);
    g_signal_connect(drag, "drag-end", G_CALLBACK(mac_switch_drag_end), w);
    g_signal_connect(drag, "cancel", G_CALLBACK(mac_switch_drag_cancel), w);
    gtk_widget_add_controller(w, GTK_EVENT_CONTROLLER(drag));
}

static void mac_switch_map(GtkWidget *w)
{
    if (orig_switch_map) orig_switch_map(w);
    mac_switch_ensure_bound(w);
}

static void mac_switch_unmap(GtkWidget *w)
{
    MacTahoeSwitchData *d = g_object_get_data(G_OBJECT(w), "mac_tahoe_switch_data");
    if (d) {
        if (d->tick_id) gtk_widget_remove_tick_callback(w, d->tick_id);
        d->tick_id = 0;
        d->pressed = d->dragging = FALSE;
        d->to = gtk_switch_get_active(GTK_SWITCH(w)) ? 1.0 : 0.0;
        mac_switch_rest(d);
    }
    if (orig_switch_unmap) orig_switch_unmap(w);
}

/* ---- drawing ---- */
static inline float mac_sw_step(float a, float b, float x)
{
    float t = CLAMP((x - a) / (b - a), 0.0f, 1.0f);
    return t * t * (3.0f - 2.0f * t);
}
/* distance to a capsule lying on the x axis: below zero inside */
static inline float mac_sw_capsule(float x, float y, float hx, float hy)
{
    float r = MIN(hx, hy), qx = fabsf(x) - (hx - r), qy = fabsf(y) - (hy - r);
    return hypotf(MAX(qx, 0.0f), MAX(qy, 0.0f)) + MIN(MAX(qx, qy), 0.0f) - r;
}
typedef struct { float r, g, b, a; } MacSwPx; /* premultiplied */
static inline void mac_sw_over(MacSwPx *p, float r, float g, float b, float a)
{
    p->r = r * a + p->r * (1 - a); p->g = g * a + p->g * (1 - a);
    p->b = b * a + p->b * (1 - a); p->a = a + p->a * (1 - a);
}

/* The track and the lens over it, as one picture. Everything is in the units
 * of the widget; u is the height of the track. */
static void mac_switch_lens(GtkWidget *w, GtkSnapshot *snapshot, const GdkRGBA *col, gboolean dark,
                            float tx, float ty, float tw, float th, float cx, float hx, float hy, float white, float hue, float sens)
{
    float u = th, cy = ty + th * 0.5f, glass = 1.0f - white, tcx = tx + tw * 0.5f;
    GtkNative *nat = gtk_widget_get_native(w);
    GdkSurface *surf = nat ? gtk_native_get_surface(nat) : NULL;
    float sc = (float)ceil(surf ? gdk_surface_get_scale(surf) : 1.0) * 2.0f, aa = 0.75f / sc;
    int x0 = (int)floorf(MIN(tx, cx - hx) - 0.5f * u), x1 = (int)ceilf(MAX(tx + tw, cx + hx) + 0.5f * u);
    int y0 = (int)floorf(MIN(ty, cy - hy) - 0.3f * u), y1 = (int)ceilf(MAX(ty + th, cy + hy) + 0.75f * u);
    int pw = (int)((x1 - x0) * sc), ph = (int)((y1 - y0) * sc);
    float *out = g_new(float, (gsize)pw * ph * 4), *o = out;
    float r = col->red, g = col->green, b = col->blue, ta = col->alpha;
    /* how far the track goes on beyond the left and the right end of the lens */
    float goes_l = mac_sw_step(0.0f, 0.35f * u, (cx - hx) - tx), goes_r = mac_sw_step(0.0f, 0.35f * u, (tx + tw) - (cx + hx));
    float rl = MIN(hx, hy), ax = hx - rl;

    for (int iy = 0; iy < ph; iy++) for (int ix = 0; ix < pw; ix++, o += 4) {
        float x = x0 + (ix + 0.5f) / sc, y = y0 + (iy + 0.5f) / sc, dx = x - cx, dy = y - cy;
        float d = mac_sw_capsule(dx, dy, hx, hy), in = 1.0f - mac_sw_step(-aa, aa, d);
        MacSwPx p = { 0, 0, 0, 0 };
        if (in < 1.0f) {
            /* the glass lets coloured light fall below it */
            float s = mac_sw_capsule(dx, dy - 0.22f * u, hx, hy);
            mac_sw_over(&p, r * 0.9f, g * 0.9f, b * 0.9f, glass * ta * 0.13f * (1.0f - mac_sw_step(-0.25f * u, 0.5f * u, s)));
            float t = 1.0f - mac_sw_step(-aa, aa, mac_sw_capsule(x - tcx, dy, tw * 0.5f, th * 0.5f));
            mac_sw_over(&p, r, g, b, t * ta);
            mac_sw_over(&p, 0, 0, 0, t * 0.16f * glass * (1.0f - mac_sw_step(0.0f, 0.10f * u, d))); /* contact shadow */
        }
        if (in > 0.0f) {
            MacSwPx q = { 0, 0, 0, 0 };
            float e = -d;                                       /* depth below the edge */
            float mx = CLAMP(dx, -ax, ax), nx = dx - mx;        /* away from the middle line */
            float pull = 1.0f / (1.0f - 0.24f * glass * CLAMP((hy - 0.4f * u) / (0.235f * u), 0.0f, 1.0f));
            float sx = mx + nx * pull, sy = dy * pull;
            float t = 1.0f - mac_sw_step(-aa * 1.6f, aa * 1.6f, mac_sw_capsule(cx + sx - tcx, sy, tw * 0.5f, th * 0.5f));
            /* where the track goes on, the round end of the lens bends it over the light band */
            float rim = hy - 0.05f * u, core = 0.5f * u / pull, half = MAX(0.02f * u, (rim - core) * 0.5f);
            float off = CLAMP((fabsf(dy) - (rim + core) * 0.5f) / half, -1.0f, 1.0f);
            float tip = 0.40f * u + half * 1.6f * (1.0f - sqrtf(1.0f - off * off)), soft = 0.03f * u;
            float side = goes_l * (1.0f - mac_sw_step(tip - soft, tip + soft, dx + hx)) + goes_r * (1.0f - mac_sw_step(tip - soft, tip + soft, hx - dx));
            side = CLAMP(side, 0.0f, 1.0f) * glass;
            t = MAX(t, side);
            float lift = 1.0f + 0.06f * glass;
            mac_sw_over(&q, 1, 1, 1, (dark ? 0.03f : 0.55f) * glass * (1.0f - t)); /* the band */
            mac_sw_over(&q, MIN(r * lift, 1), MIN(g * lift, 1), MIN(b * lift, 1), t * ta);
            mac_sw_over(&q, 1, 1, 1, 0.20f * (goes_l * (1.0f - mac_sw_step(0.0f, 0.40f * u, dx + hx)) + goes_r * (1.0f - mac_sw_step(0.0f, 0.40f * u, hx - dx))) * glass);
            /* the edge: a dark line above, a light one below and at the sides */
            float up = e < u && rl > 0 ? -dy / rl : 0.0f, line = 1.0f - mac_sw_step(0.035f * u, 0.085f * u, e);
            float top = mac_sw_step(0.15f, 0.95f, up), low = mac_sw_step(-0.25f, 0.9f, -up);
            mac_sw_over(&q, r * 0.55f, g * 0.55f, b * 0.55f, glass * line * top * (0.35f + 0.5f * ta));
            mac_sw_over(&q, 1 - (1 - r) * hue, 1 - (1 - g) * hue, 1 - (1 - b) * hue, glass * line * low * 0.85f);
            mac_sw_over(&q, 1, 1, 1, white);
            p.r += (q.r - p.r) * in; p.g += (q.g - p.g) * in; p.b += (q.b - p.b) * in; p.a += (q.a - p.a) * in;
        }
        o[0] = p.r * sens; o[1] = p.g * sens; o[2] = p.b * sens; o[3] = p.a * sens;
    }
    GBytes *bytes = g_bytes_new_take(out, (gsize)pw * ph * 4 * sizeof(float));
    GdkTexture *tex = gdk_memory_texture_new(pw, ph, GDK_MEMORY_R32G32B32A32_FLOAT_PREMULTIPLIED, bytes, (gsize)pw * 4 * sizeof(float));
    g_bytes_unref(bytes);
    gtk_snapshot_append_texture(snapshot, tex, &GRAPHENE_RECT_INIT(x0, y0, pw / sc, ph / sc));
    g_object_unref(tex);
}

static void mac_switch_snapshot(GtkWidget *w, GtkSnapshot *snapshot)
{
    mac_switch_ensure_bound(w);
    MacTahoeSwitchData *d = mac_switch_get_data(w);
    if (gtk_widget_get_width(w) <= 0 || gtk_widget_get_height(w) <= 0) {
        if (orig_switch_snapshot) orig_switch_snapshot(w, snapshot);
        return;
    }
    float x, y, tw, th;
    mac_switch_track(w, &x, &y, &tw, &th);

    gboolean dark = adw_style_manager_get_dark(adw_style_manager_get_default());
    GdkRGBA on = { 0.0f, 0.478f, 1.0f, 1.0f }, ink;
    G_GNUC_BEGIN_IGNORE_DEPRECATIONS
    gtk_style_context_lookup_color(gtk_widget_get_style_context(w), "accent_bg_color", &on);
    G_GNUC_END_IGNORE_DEPRECATIONS
    GtkWidget *parent = gtk_widget_get_parent(w); /* a switch that is on has white text of its own */
    gtk_widget_get_color(parent ? parent : w, &ink);
    if (ink.alpha > 0.1f) dark = ink.red + ink.green + ink.blue > 1.5f;
    float off = dark ? 1.0f : 0.0f, off_a = 0.10f, k = (float)CLAMP(d->tint, 0.0, 1.0);
    /* mixed premultiplied, so that the middle of the way is not dirty */
    GdkRGBA col = { 0, 0, 0, off_a + (on.alpha - off_a) * k };
    col.red = (off * off_a * (1 - k) + on.red * on.alpha * k) / col.alpha;
    col.green = (off * off_a * (1 - k) + on.green * on.alpha * k) / col.alpha;
    col.blue = (off * off_a * (1 - k) + on.blue * on.alpha * k) / col.alpha;
    float sens = gtk_widget_is_sensitive(w) ? 1.0f : 0.5f;

    float pad = th * 1.5f / 16.0f, kw = th * 21.0f / 16.0f, kh = th * 13.0f / 16.0f;
    float cx = x + pad + kw * 0.5f + (float)d->pos * (tw - kw - 2.0f * pad), cy = y + th * 0.5f;

    if (d->tick_id || d->size > 0.001 || d->white < 0.999) {
        double ms = d->move_us && d->last_us ? (d->last_us - d->move_us) / 1000.0 : 1e6;
        /* a short way shakes the glass less */
        double way = MIN(1.0, fabs(d->to - d->from)) * d->size;
        double wide = MAC_SWITCH_AT(MAC_SWITCH_WIDE, ms) * way + d->jelly, tall = MAC_SWITCH_AT(MAC_SWITCH_TALL, ms) * way - d->jelly * 0.75;
        float s = (float)d->size;
        float hx = (kw + (th * 1.96f - kw) * s) * 0.5f * (float)(1.0 + wide), hy = (kh + (th * 1.27f - kh) * s) * 0.5f * (float)(1.0 + tall);
        mac_switch_lens(w, snapshot, &col, dark, x, y, tw, th, cx, hx, hy, (float)CLAMP(d->white, 0.0, 1.0), 0.45f * k, sens);
        return;
    }

    GskRoundedRect rr;
    if (sens < 1.0f) gtk_snapshot_push_opacity(snapshot, sens);
    gsk_rounded_rect_init_from_rect(&rr, &GRAPHENE_RECT_INIT(x, y, tw, th), th * 0.5f);
    gtk_snapshot_push_rounded_clip(snapshot, &rr);
    gtk_snapshot_append_color(snapshot, &col, &rr.bounds);
    gtk_snapshot_pop(snapshot);
    gsk_rounded_rect_init_from_rect(&rr, &GRAPHENE_RECT_INIT(cx - kw * 0.5f, cy - kh * 0.5f, kw, kh), kh * 0.5f);
    gtk_snapshot_append_outset_shadow(snapshot, &rr, &(GdkRGBA){ 0, 0, 0, 0.10f }, 0, th * 0.06f, 0, th * 0.45f);
    gtk_snapshot_push_rounded_clip(snapshot, &rr);
    gtk_snapshot_append_color(snapshot, &(GdkRGBA){ 1, 1, 1, 1 }, &rr.bounds);
    gtk_snapshot_pop(snapshot);
    if (sens < 1.0f) gtk_snapshot_pop(snapshot);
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
