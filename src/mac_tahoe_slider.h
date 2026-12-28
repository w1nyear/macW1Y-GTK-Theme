#ifndef MAC_TAHOE_SLIDER_H
#define MAC_TAHOE_SLIDER_H

#include <gtk/gtk.h>
#include <adwaita.h>
#include <math.h>

typedef struct {
    double pos;          /* 0.0 .. 1.0 */
    double last_pos;
    double pos_vel;
    double glass_alpha;  /* 0.0 (white pill) .. 1.0 (Liquid Glass lens) */
    double stretch_x;    /* -1.15 .. +1.15 directional jelly stretch */
    double stretch_vel;
    double squash;       /* 0.0 .. 0.36 volume-preserving squash */
    double squash_vel;
    double drag_vel;
    double drag_over;
    double drag_last_ox;
    gint64 drag_last_us;
    gint64 last_tick_us;
    gint64 anim_start_us;
    guint anim_mode;     /* 0=idle/hold, 1=release-fade */
    gboolean pressed;
    gboolean dragging;
    guint tick_id;
    GtkWidget *widget;
} MacTahoeSliderData;

static void (*orig_scale_map)(GtkWidget *w) = NULL;
static void (*orig_scale_unmap)(GtkWidget *w) = NULL;
static void (*orig_scale_snapshot)(GtkWidget *w, GtkSnapshot *snapshot) = NULL;

static void mac_slider_free_data(gpointer p)
{
    MacTahoeSliderData *d = (MacTahoeSliderData *)p;
    if (!d) return;
    if (d->tick_id && d->widget) {
        gtk_widget_remove_tick_callback(d->widget, d->tick_id);
        d->tick_id = 0;
    }
    g_free(d);
}

static double mac_slider_get_norm_pos(GtkWidget *w)
{
    GtkAdjustment *adj = gtk_range_get_adjustment(GTK_RANGE(w));
    if (!adj) return 0.0;
    double lo = gtk_adjustment_get_lower(adj);
    double hi = gtk_adjustment_get_upper(adj);
    double ps = gtk_adjustment_get_page_size(adj);
    double span = (hi - ps) - lo;
    if (span <= 1e-9) span = hi - lo;
    if (span <= 1e-9) return 0.0;
    return CLAMP((gtk_adjustment_get_value(adj) - lo) / span, 0.0, 1.0);
}

static MacTahoeSliderData *mac_slider_get_data(GtkWidget *w)
{
    MacTahoeSliderData *d = g_object_get_data(G_OBJECT(w), "mac_tahoe_slider_data");
    if (!d) {
        d = g_new0(MacTahoeSliderData, 1);
        d->widget = w;
        d->pos = mac_slider_get_norm_pos(w);
        d->last_pos = d->pos;
        g_object_set_data_full(G_OBJECT(w), "mac_tahoe_slider_data", d, mac_slider_free_data);
    }
    return d;
}

static void mac_slider_step_spring(double *val, double *vel, double target, double k, double c, double dt)
{
    double acc = k * (target - *val) - c * (*vel);
    *vel += acc * dt;
    *val += (*vel) * dt;
}

static gboolean mac_slider_tick(GtkWidget *w, GdkFrameClock *fc, gpointer user_data)
{
    MacTahoeSliderData *d = (MacTahoeSliderData *)user_data;
    gint64 now = fc ? gdk_frame_clock_get_frame_time(fc) : g_get_monotonic_time();
    if (d->anim_start_us == 0) d->anim_start_us = now;
    if (d->last_tick_us == 0) d->last_tick_us = now;
    double dt = CLAMP((double)(now - d->last_tick_us) / 1000000.0, 0.001, 0.035);
    d->last_tick_us = now;
    double elapsed_ms = (double)(now - d->anim_start_us) / 1000.0;

    if (d->pressed) {
        double t = CLAMP(elapsed_ms / 95.0, 0.0, 1.0);
        d->glass_alpha = d->dragging ? 1.0 : fmax(d->glass_alpha, 1.0 - pow(1.0 - t, 3.0));
        if (d->drag_last_us > 0 && (now - d->drag_last_us) > 55000) {
            d->drag_vel *= 0.82;
        }
        double target_sx = CLAMP(d->drag_vel * 0.075 + d->drag_over * 1.10, -1.15, 1.15);
        double target_sq = CLAMP(fabs(d->drag_vel) * 0.042 + fabs(d->drag_over) * 0.34, 0.0, 0.36);
        mac_slider_step_spring(&d->stretch_x, &d->stretch_vel, target_sx, 175.0, 17.5, dt);
        mac_slider_step_spring(&d->squash, &d->squash_vel, target_sq, 175.0, 18.0, dt);
        gtk_widget_queue_draw(w);
        return G_SOURCE_CONTINUE;
    } else if (d->anim_mode == 1) {
        double t = CLAMP(elapsed_ms / 280.0, 0.0, 1.0);
        double ease = 1.0 - pow(1.0 - t, 3.0);
        d->glass_alpha = 1.0 - ease;
        mac_slider_step_spring(&d->stretch_x, &d->stretch_vel, 0.0, 190.0, 16.5, dt);
        mac_slider_step_spring(&d->squash, &d->squash_vel, 0.0, 190.0, 17.5, dt);
        gtk_widget_queue_draw(w);
        gboolean jelly_settled = fabs(d->stretch_x) < 0.008 && fabs(d->stretch_vel) < 0.03 &&
                                 fabs(d->squash) < 0.005 && fabs(d->squash_vel) < 0.03;
        if (t >= 1.0 && jelly_settled) {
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
    }

    d->tick_id = 0;
    d->last_tick_us = 0;
    return G_SOURCE_REMOVE;
}

static void mac_slider_start_tick(GtkWidget *w, MacTahoeSliderData *d, guint mode)
{
    d->anim_mode = mode;
    d->anim_start_us = 0;
    if (!d->tick_id) {
        d->tick_id = gtk_widget_add_tick_callback(w, mac_slider_tick, d, NULL);
    }
    gtk_widget_queue_draw(w);
}

static void mac_slider_on_value_changed(GtkRange *range, gpointer user_data G_GNUC_UNUSED)
{
    GtkWidget *w = GTK_WIDGET(range);
    MacTahoeSliderData *d = mac_slider_get_data(w);
    double np = mac_slider_get_norm_pos(w);
    gint64 now = g_get_monotonic_time();
    double dt = d->drag_last_us > 0 ? CLAMP((double)(now - d->drag_last_us) / 1000000.0, 0.012, 0.05) : 0.016;
    if (d->pressed || d->dragging) {
        double inst_vel = (np - d->last_pos) / dt;
        d->drag_vel = d->drag_vel * 0.70 + inst_vel * 0.30;
    }
    d->last_pos = np;
    d->pos = np;
    d->drag_last_us = now;
    gtk_widget_queue_draw(w);
}

static void mac_slider_drag_begin(GtkGestureDrag *gesture G_GNUC_UNUSED, double start_x G_GNUC_UNUSED, double start_y G_GNUC_UNUSED, gpointer user_data)
{
    GtkWidget *w = GTK_WIDGET(user_data);
    if (!gtk_widget_get_sensitive(w)) return;
    MacTahoeSliderData *d = mac_slider_get_data(w);
    d->pressed = TRUE;
    d->dragging = FALSE;
    d->drag_vel = 0.0;
    d->drag_over = 0.0;
    d->drag_last_ox = 0.0;
    d->drag_last_us = g_get_monotonic_time();
    d->last_pos = mac_slider_get_norm_pos(w);
    mac_slider_start_tick(w, d, 0);
}

static void mac_slider_drag_update(GtkGestureDrag *gesture G_GNUC_UNUSED, double offset_x, double offset_y, gpointer user_data)
{
    GtkWidget *w = GTK_WIDGET(user_data);
    MacTahoeSliderData *d = mac_slider_get_data(w);
    if (!d->pressed) return;
    GtkOrientation orient = gtk_orientable_get_orientation(GTK_ORIENTABLE(w));
    double main_off = (orient == GTK_ORIENTATION_HORIZONTAL) ? offset_x : offset_y;
    if (!d->dragging && fabs(main_off) > 2.5) {
        d->dragging = TRUE;
    }
    if (d->dragging) {
        double delta = main_off - d->drag_last_ox;
        d->drag_last_ox = main_off;
        double np = mac_slider_get_norm_pos(w);
        /* Якщо досягли краю (0.0 або 1.0), але курсор тягне далі — гнучке натягнення желе */
        if (np <= 0.002 && delta < 0.0) {
            d->drag_over = CLAMP(d->drag_over + delta / 34.0, -1.0, 0.0);
        } else if (np >= 0.998 && delta > 0.0) {
            d->drag_over = CLAMP(d->drag_over + delta / 34.0, 0.0, 1.0);
        } else {
            d->drag_over *= 0.65;
        }
        d->glass_alpha = 1.0;
        if (!d->tick_id)
            mac_slider_start_tick(w, d, 0);
        gtk_widget_queue_draw(w);
    }
}

static void mac_slider_drag_end(GtkGestureDrag *gesture G_GNUC_UNUSED, double offset_x G_GNUC_UNUSED, double offset_y G_GNUC_UNUSED, gpointer user_data)
{
    GtkWidget *w = GTK_WIDGET(user_data);
    MacTahoeSliderData *d = mac_slider_get_data(w);
    if (!d->pressed) return;
    d->pressed = FALSE;
    d->dragging = FALSE;
    d->drag_over = 0.0;
    d->drag_vel = 0.0;
    mac_slider_start_tick(w, d, 1);
}

static void mac_slider_drag_cancel(GtkGesture *gesture G_GNUC_UNUSED, GdkEventSequence *seq G_GNUC_UNUSED, gpointer user_data)
{
    GtkWidget *w = GTK_WIDGET(user_data);
    MacTahoeSliderData *d = mac_slider_get_data(w);
    if (!d->pressed && !d->dragging) return;
    d->pressed = FALSE;
    d->dragging = FALSE;
    d->drag_over = 0.0;
    d->drag_vel = 0.0;
    mac_slider_start_tick(w, d, 1);
}

static void mac_slider_ensure_bound(GtkWidget *w)
{
    if (!g_object_get_data(G_OBJECT(w), "mac_tahoe_slider_bound")) {
        g_object_set_data(G_OBJECT(w), "mac_tahoe_slider_bound", GINT_TO_POINTER(1));
        gtk_widget_add_css_class(w, "mac-tahoe-slider");
        mac_slider_get_data(w);
        gtk_widget_set_overflow(w, GTK_OVERFLOW_VISIBLE);
        g_signal_connect(w, "value-changed", G_CALLBACK(mac_slider_on_value_changed), NULL);

        GtkGesture *drag = gtk_gesture_drag_new();
        gtk_gesture_single_set_button(GTK_GESTURE_SINGLE(drag), 1);
        gtk_event_controller_set_propagation_phase(GTK_EVENT_CONTROLLER(drag), GTK_PHASE_CAPTURE);
        g_signal_connect(drag, "drag-begin", G_CALLBACK(mac_slider_drag_begin), w);
        g_signal_connect(drag, "drag-update", G_CALLBACK(mac_slider_drag_update), w);
        g_signal_connect(drag, "drag-end", G_CALLBACK(mac_slider_drag_end), w);
        g_signal_connect(drag, "cancel", G_CALLBACK(mac_slider_drag_cancel), w);
        gtk_widget_add_controller(w, GTK_EVENT_CONTROLLER(drag));
    }
}

static void mac_slider_map(GtkWidget *w)
{
    if (orig_scale_map) orig_scale_map(w);
    mac_slider_ensure_bound(w);
}

static void mac_slider_unmap(GtkWidget *w)
{
    MacTahoeSliderData *d = g_object_get_data(G_OBJECT(w), "mac_tahoe_slider_data");
    if (d && d->tick_id) {
        gtk_widget_remove_tick_callback(w, d->tick_id);
        d->tick_id = 0;
    }
    if (orig_scale_unmap) orig_scale_unmap(w);
}

static void mac_slider_snapshot(GtkWidget *w, GtkSnapshot *snapshot)
{
    mac_slider_ensure_bound(w);
    MacTahoeSliderData *d = mac_slider_get_data(w);
    int aw = gtk_widget_get_width(w);
    int ah = gtk_widget_get_height(w);
    if (aw <= 0 || ah <= 0) {
        if (orig_scale_snapshot) orig_scale_snapshot(w, snapshot);
        return;
    }

    double ga = CLAMP(d->glass_alpha, 0.0, 1.0);
    GskRenderNode *bg_node = NULL;
    if (ga > 0.01 && orig_scale_snapshot) {
        GtkSnapshot *bg_snap = gtk_snapshot_new();
        orig_scale_snapshot(w, bg_snap);
        bg_node = gtk_snapshot_free_to_node(bg_snap);
        if (bg_node) {
            gtk_snapshot_append_node(snapshot, bg_node);
        }
    } else if (orig_scale_snapshot) {
        orig_scale_snapshot(w, snapshot);
    }

    GdkRectangle rr = { 0, 0, aw, ah };
    gtk_range_get_range_rect(GTK_RANGE(w), &rr);
    int s_start = 0, s_end = 0;
    gtk_range_get_slider_range(GTK_RANGE(w), &s_start, &s_end);
    GtkOrientation orient = gtk_orientable_get_orientation(GTK_ORIENTABLE(w));

    float cx, cy;
    float thumb_w, thumb_h;
    if (orient == GTK_ORIENTATION_HORIZONTAL) {
        cx = (s_end > s_start) ? ((float)(s_start + s_end) * 0.5f) : ((float)rr.x + (float)rr.width * (float)mac_slider_get_norm_pos(w));
        cy = (float)rr.y + (float)rr.height * 0.5f;
        thumb_w = 26.0f;
        thumb_h = 18.0f;
    } else {
        cx = (float)rr.x + (float)rr.width * 0.5f;
        cy = (s_end > s_start) ? ((float)(s_start + s_end) * 0.5f) : ((float)rr.y + (float)rr.height * (float)mac_slider_get_norm_pos(w));
        thumb_w = 18.0f;
        thumb_h = 26.0f;
    }

    double sens = gtk_widget_get_sensitive(w) ? 1.0 : 0.45;
    float sq = (float)CLAMP(d->squash, 0.0, 0.36);
    float sx = (float)CLAMP(d->stretch_x, -1.15, 1.15);

    /* Звичайна біла пілюля (така сама як у перемикачів, без тіні) */
    if (ga < 0.99) {
        double wa = (1.0 - ga) * sens;
        float w_cur = thumb_w + (float)ga * 6.0f;
        float h_cur = thumb_h + (float)ga * 4.0f;
        float x_cur = cx - w_cur * 0.5f;
        float y_cur = cy - h_cur * 0.5f;
        float r_cur = fminf(w_cur, h_cur) * 0.5f;
        GskRoundedRect wr;
        gsk_rounded_rect_init_from_rect(&wr, &GRAPHENE_RECT_INIT(x_cur, y_cur, w_cur, h_cur), r_cur);
        gtk_snapshot_push_rounded_clip(snapshot, &wr);
        GdkRGBA wc = { 1.0f, 1.0f, 1.0f, (float)wa };
        gtk_snapshot_append_color(snapshot, &wc, &GRAPHENE_RECT_INIT(x_cur, y_cur, w_cur, h_cur));
        gtk_snapshot_pop(snapshot);
    }

    /* Чисте скло Liquid Glass: заломлює реальну полоску слайдера (trough + highlight + marks) без кастомного меншого фону */
    if (ga > 0.01) {
        float gw = thumb_w + 10.0f * (float)ga;
        float gh = thumb_h + 6.0f * (float)ga;
        float lens_cx = cx + ((orient == GTK_ORIENTATION_HORIZONTAL) ? (sx * 2.5f) : 0.0f);
        float lens_cy = cy + ((orient == GTK_ORIENTATION_VERTICAL) ? (sx * 2.5f) : 0.0f);

        float bx = gw * 0.5f;
        float by = gh * 0.5f;
        float br = fminf(bx, by);
        float sMag = fminf(fabsf(sx), 1.5f);
        float max_x_ext = (orient == GTK_ORIENTATION_HORIZONTAL) ? (bx * (1.0f + sq * 0.45f + sMag * 0.52f) + 6.0f) : (bx + 6.0f);
        float max_y_ext = (orient == GTK_ORIENTATION_VERTICAL) ? (by * (1.0f + sq * 0.45f + sMag * 0.52f) + 6.0f) : (by + 6.0f);

        int x0 = (int)floorf(lens_cx - max_x_ext);
        int y0 = (int)floorf(lens_cy - max_y_ext);
        int x1 = (int)ceilf(lens_cx + max_x_ext);
        int y1 = (int)ceilf(lens_cy + max_y_ext);
        int rw = MAX(1, x1 - x0);
        int rh = MAX(1, y1 - y0);
        int tex_scale = 2;
        int pw = rw * tex_scale;
        int ph = rh * tex_scale;

        /* Захоплюємо реальні пікселі треку/підсвітки слайдера під лінзою */
        guint8 *bg_buf = g_malloc0((gsize)pw * (gsize)ph * 4);
        GtkNative *nat = gtk_widget_get_native(w);
        GskRenderer *rend = nat ? gtk_native_get_renderer(nat) : NULL;
        if (rend && bg_node) {
            GskTransform *sc = gsk_transform_scale(NULL, (float)tex_scale, (float)tex_scale);
            GskRenderNode *scaled_node = gsk_transform_node_new(bg_node, sc);
            gsk_transform_unref(sc);
            graphene_rect_t vp = GRAPHENE_RECT_INIT((float)(x0 * tex_scale), (float)(y0 * tex_scale), (float)pw, (float)ph);
            GdkTexture *bg_tex = gsk_renderer_render_texture(rend, scaled_node, &vp);
            gsk_render_node_unref(scaled_node);
            if (bg_tex) {
                gdk_texture_download(bg_tex, bg_buf, (gsize)pw * 4);
                g_object_unref(bg_tex);
            }
        }

        gsize byte_len = (gsize)pw * (gsize)ph * 4;
        guint8 *buf = g_malloc0(byte_len);

        float sDir = (sx >= 0.0f) ? 1.0f : -1.0f;
        float bevelW = CLAMP(br * 0.85f, 5.0f, 11.0f);
        float eta = 1.0f / 1.56f;
        float ldx = -0.3492f, ldy = -0.9370f;

        for (int iy = 0; iy < ph; iy++) {
            float py_raw = ((float)y0 + ((float)iy + 0.5f) / (float)tex_scale) - lens_cy;
            for (int ix = 0; ix < pw; ix++) {
                float px_raw = ((float)x0 + ((float)ix + 0.5f) / (float)tex_scale) - lens_cx;

                /* Желейна деформація */
                float main_raw = (orient == GTK_ORIENTATION_HORIZONTAL) ? px_raw : py_raw;
                float cross_raw = (orient == GTK_ORIENTATION_HORIZONTAL) ? py_raw : px_raw;
                float main_b = (orient == GTK_ORIENTATION_HORIZONTAL) ? bx : by;
                float nx = CLAMP(main_raw / fmaxf(main_b, 1.0f), -1.6f, 1.6f);
                float pull_t = CLAMP((nx * sDir + 0.35f) / 1.35f, 0.0f, 1.0f);
                float pullSide = (pull_t * pull_t * (3.0f - 2.0f * pull_t)) * sMag;
                float waist = expf(-nx * nx * 1.6f) * (sMag * 0.08f + sq * 0.10f);
                float mScale = 1.0f + sq * 0.42f + pullSide * 0.48f;
                float cScale = fmaxf(0.58f, 1.0f - sq * 0.34f - pullSide * 0.16f - waist);
                float px = (orient == GTK_ORIENTATION_HORIZONTAL) ? (main_raw / mScale) : (cross_raw / cScale);
                float py = (orient == GTK_ORIENTATION_HORIZONTAL) ? (cross_raw / cScale) : (main_raw / mScale);

                /* Капсульний SDF */
                float qx = fabsf(px) - bx + br;
                float qy = fabsf(py) - by + br;
                float mq = fmaxf(qx, qy);
                float d_sdf = (mq < 0.0f ? mq : 0.0f) + hypotf(fmaxf(qx, 0.0f), fmaxf(qy, 0.0f)) - br;

                if (d_sdf >= 0.45f) continue;
                float mt = CLAMP((d_sdf + 0.45f) / 0.90f, 0.0f, 1.0f);
                float mask = (1.0f - mt * mt * (3.0f - 2.0f * mt)) * (float)ga;
                if (mask <= 0.002f) continue;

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

                float depth = CLAMP(-d_sdf / bevelW, 0.0f, 1.0f);
                float u = 1.0f - depth;
                float slope = powf(u, 3.0f) * 1.18f;
                float nxy = sinf(slope);
                float nz = cosf(slope);

                /* Оптична рефракція Снелла (заломлює реальний трек слайдера вгору та вниз) */
                float k = 1.0f - eta * eta * (1.0f - nz * nz);
                float fac = -eta * nz + sqrtf(fmaxf(0.0f, k));
                float refrX = -fac * n2x * nxy;
                float refrY = -fac * n2y * nxy;

                float ed_t = CLAMP(-d_sdf / 0.45f, 0.0f, 1.0f);
                float edgeDamp = ed_t * ed_t * (3.0f - 2.0f * ed_t);
                float sx_sample = ((float)ix + 0.5f) + refrX * 9.0f * (float)tex_scale * edgeDamp;
                float sy_sample = ((float)iy + 0.5f) + refrY * 22.0f * (float)tex_scale * edgeDamp;

                int x_a = CLAMP((int)floorf(sx_sample - 0.5f), 0, pw - 1);
                int y_a = CLAMP((int)floorf(sy_sample - 0.5f), 0, ph - 1);
                int x_b = MIN(x_a + 1, pw - 1);
                int y_b = MIN(y_a + 1, ph - 1);
                float fx = CLAMP((sx_sample - 0.5f) - (float)x_a, 0.0f, 1.0f);
                float fy = CLAMP((sy_sample - 0.5f) - (float)y_a, 0.0f, 1.0f);

                gsize i00 = ((gsize)y_a * (gsize)pw + (gsize)x_a) * 4;
                gsize i10 = ((gsize)y_a * (gsize)pw + (gsize)x_b) * 4;
                gsize i01 = ((gsize)y_b * (gsize)pw + (gsize)x_a) * 4;
                gsize i11 = ((gsize)y_b * (gsize)pw + (gsize)x_b) * 4;

                float bgCh[4];
                for (int c = 0; c < 4; c++) {
                    float v00 = (float)bg_buf[i00 + c];
                    float v10 = (float)bg_buf[i10 + c];
                    float v01 = (float)bg_buf[i01 + c];
                    float v11 = (float)bg_buf[i11 + c];
                    float top = v00 + (v10 - v00) * fx;
                    float bot = v01 + (v11 - v01) * fx;
                    bgCh[c] = (top + (bot - top) * fy) / 255.0f;
                }

                /* Чистий скляний блік на межі лінзи */
                float rt1 = CLAMP(-d_sdf / 0.45f, 0.0f, 1.0f);
                float rt2 = CLAMP((-d_sdf - 0.55f) / 0.65f, 0.0f, 1.0f);
                float rimBand = (rt1 * rt1 * (3.0f - 2.0f * rt1)) * (1.0f - (rt2 * rt2 * (3.0f - 2.0f * rt2)));
                float dotL = n2x * ldx + n2y * ldy;
                float dirRim = powf(fmaxf(0.0f, dotL), 1.6f) * 0.65f + powf(fmaxf(0.0f, -dotL), 2.2f) * 0.35f;
                float fresnel = powf(u, 4.0f) * 0.12f;
                float rimStrength = rimBand * (0.28f + dirRim * 0.55f);

                float addGlow = (rimStrength + fresnel) * mask;
                float outB = CLAMP(bgCh[0] * mask + addGlow, 0.0f, 1.0f);
                float outG = CLAMP(bgCh[1] * mask + addGlow, 0.0f, 1.0f);
                float outR = CLAMP(bgCh[2] * mask + addGlow, 0.0f, 1.0f);
                float outA = CLAMP(bgCh[3] * mask + (rimStrength + fresnel * 0.45f) * mask, 0.0f, 1.0f);

                gsize idx = ((gsize)iy * (gsize)pw + (gsize)ix) * 4;
                buf[idx + 0] = (guint8)(outB * 255.0f + 0.5f);
                buf[idx + 1] = (guint8)(outG * 255.0f + 0.5f);
                buf[idx + 2] = (guint8)(outR * 255.0f + 0.5f);
                buf[idx + 3] = (guint8)(outA * 255.0f + 0.5f);
            }
        }

        g_free(bg_buf);
        GBytes *bytes = g_bytes_new_take(buf, byte_len);
        GdkTexture *tex = gdk_memory_texture_new(pw, ph, GDK_MEMORY_B8G8R8A8_PREMULTIPLIED, bytes, (gsize)pw * 4);
        g_bytes_unref(bytes);
        gtk_snapshot_append_texture(snapshot, tex, &GRAPHENE_RECT_INIT((float)x0, (float)y0, (float)rw, (float)rh));
        g_object_unref(tex);
    }

    if (bg_node) gsk_render_node_unref(bg_node);
}

static void install_mac_tahoe_slider_hooks(void)
{
    static gboolean installed = FALSE;
    if (installed) return;
    installed = TRUE;

    GType scale_type = GTK_TYPE_SCALE;
    GtkWidgetClass *wc = GTK_WIDGET_CLASS(g_type_class_ref(scale_type));
    if (wc) {
        orig_scale_map = wc->map;
        orig_scale_unmap = wc->unmap;
        orig_scale_snapshot = wc->snapshot;
        wc->map = mac_slider_map;
        wc->unmap = mac_slider_unmap;
        wc->snapshot = mac_slider_snapshot;
    }
}

#endif
