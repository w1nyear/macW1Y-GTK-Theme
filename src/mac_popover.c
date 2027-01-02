#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <dlfcn.h>
#include <math.h>
#include <unistd.h>
#include "mac_tahoe_switch.h"
#include "mac_tahoe_slider.h"
#include "mac_tahoe_segments.h"
#include "mac_i18n.h"
#include <gtk/gtk.h>
#include <gsk/gsk.h>
#include <graphene.h>
#include <gio/gio.h>




static void (*orig_popover_hide)(GtkWidget *widget) = NULL;
static void (*orig_popover_map)(GtkWidget *widget) = NULL;
static void (*orig_popover_unmap)(GtkWidget *widget) = NULL;
static void (*orig_popover_snapshot)(GtkWidget *widget, GtkSnapshot *snapshot) = NULL;

typedef struct {
    guint tick_id;
    gint64 start_time;
    gboolean is_closing;
    gboolean is_opening;
    gboolean in_final_hide;
    double current_scale;
} MacPopoverAnimData;

static MacPopoverAnimData *get_popover_anim_data(GtkWidget *w) {
    MacPopoverAnimData *d = g_object_get_data(G_OBJECT(w), "mac_popover_anim_data");
    if (!d) {
        d = g_new0(MacPopoverAnimData, 1);
        d->current_scale = 1.0;
        g_object_set_data_full(G_OBJECT(w), "mac_popover_anim_data", d, g_free);
    }
    return d;
}

static void mac_popover_snapshot(GtkWidget *widget, GtkSnapshot *snapshot) {
    MacPopoverAnimData *d = get_popover_anim_data(widget);
    if (!d || (!d->is_opening && !d->is_closing)) {
        if (orig_popover_snapshot) orig_popover_snapshot(widget, snapshot);
        return;
    }

    double scale = d->current_scale;
    if (scale <= 0.0 || fabs(scale - 1.0) < 0.001) {
        if (orig_popover_snapshot) orig_popover_snapshot(widget, snapshot);
        return;
    }

    int w = gtk_widget_get_width(widget);
    int h = gtk_widget_get_height(widget);
    float cx = (float)w * 0.5f;
    float cy = 0.0f;
    if (GTK_IS_POPOVER(widget)) {
        GtkPositionType pos = gtk_popover_get_position(GTK_POPOVER(widget));
        if (pos == GTK_POS_TOP) {
            cy = (float)h;
        } else if (pos == GTK_POS_BOTTOM) {
            cy = 0.0f;
        } else if (pos == GTK_POS_LEFT) {
            cx = (float)w;
            cy = (float)h * 0.5f;
        } else if (pos == GTK_POS_RIGHT) {
            cx = 0.0f;
            cy = (float)h * 0.5f;
        }
    }

    graphene_point_t p1, p2;
    graphene_point_init(&p1, cx, cy);
    graphene_point_init(&p2, -cx, -cy);

    GskTransform *t = gsk_transform_translate(NULL, &p1);
    t = gsk_transform_scale(t, (float)scale, (float)scale);
    t = gsk_transform_translate(t, &p2);

    gtk_snapshot_save(snapshot);
    gtk_snapshot_transform(snapshot, t);
    gsk_transform_unref(t);

    if (orig_popover_snapshot) orig_popover_snapshot(widget, snapshot);

    gtk_snapshot_restore(snapshot);
}

static gboolean mac_popover_close_tick(GtkWidget *widget, GdkFrameClock *clock, gpointer user_data) {
    MacPopoverAnimData *d = (MacPopoverAnimData *)user_data;
    gint64 now = gdk_frame_clock_get_frame_time(clock);
    if (d->start_time == 0) {
        d->start_time = now;
        return G_SOURCE_CONTINUE;
    }
    gint64 elapsed = now - d->start_time;
    double p = (double)elapsed / 110000.0;
    if (p >= 1.0) p = 1.0;

    double opacity = 1.0 - (p * p);
    double scale = 1.0 - 0.05 * (p * p);
    d->current_scale = scale;
    gtk_widget_set_opacity(widget, (float)opacity);
    gtk_widget_queue_draw(widget);

    if (p >= 1.0) {
        d->tick_id = 0;
        d->is_closing = FALSE;
        d->in_final_hide = TRUE;
        d->current_scale = 1.0;
        gtk_widget_set_opacity(widget, 0.0f);
        if (orig_popover_hide) {
            orig_popover_hide(widget);
        }
        d->in_final_hide = FALSE;
        return G_SOURCE_REMOVE;
    }
    return G_SOURCE_CONTINUE;
}

static gboolean mac_popover_open_tick(GtkWidget *widget, GdkFrameClock *clock, gpointer user_data) {
    MacPopoverAnimData *d = (MacPopoverAnimData *)user_data;
    gint64 now = gdk_frame_clock_get_frame_time(clock);
    if (d->start_time == 0) {
        d->start_time = now;
        return G_SOURCE_CONTINUE;
    }
    gint64 elapsed = now - d->start_time;
    double p = (double)elapsed / 140000.0;
    if (p >= 1.0) p = 1.0;

    double ease = 1.0 - pow(1.0 - p, 3);
    double scale = 0.94 + 0.06 * ease;
    d->current_scale = scale;
    gtk_widget_set_opacity(widget, (float)ease);
    gtk_widget_queue_draw(widget);

    if (p >= 1.0) {
        d->tick_id = 0;
        d->is_opening = FALSE;
        d->current_scale = 1.0;
        gtk_widget_set_opacity(widget, 1.0f);
        return G_SOURCE_REMOVE;
    }
    return G_SOURCE_CONTINUE;
}

static void mac_popover_map(GtkWidget *w) {
    if (GTK_IS_POPOVER(w)) {
        gtk_popover_set_has_arrow(GTK_POPOVER(w), gtk_widget_has_css_class(w, "mac-sequoia-tile-popover"));
    }
    if (orig_popover_map) orig_popover_map(w);

    MacPopoverAnimData *d = get_popover_anim_data(w);
    if (d->tick_id && d->is_closing) {
        gtk_widget_remove_tick_callback(w, d->tick_id);
        d->tick_id = 0;
        d->is_closing = FALSE;
    }
    d->current_scale = 0.94;
    gtk_widget_set_opacity(w, 0.0f);
    d->is_opening = TRUE;
    d->is_closing = FALSE;
    d->start_time = 0;
    if (d->tick_id) gtk_widget_remove_tick_callback(w, d->tick_id);
    d->tick_id = gtk_widget_add_tick_callback(w, mac_popover_open_tick, d, NULL);
}

GtkWidget *gtk_popover_menu_new_from_model(GMenuModel *model) {
    static GtkWidget *(*orig_pnm)(GMenuModel *) = NULL;
    if (!orig_pnm) {
        orig_pnm = dlsym(RTLD_NEXT, "gtk_popover_menu_new_from_model");
    }
    GtkWidget *w = orig_pnm ? orig_pnm(model) : NULL;
    if (w && GTK_IS_POPOVER(w)) {
        gtk_popover_set_has_arrow(GTK_POPOVER(w), gtk_widget_has_css_class(w, "mac-sequoia-tile-popover"));
    }
    return w;
}

static void mac_popover_hide(GtkWidget *w) {
    MacPopoverAnimData *d = get_popover_anim_data(w);
    if (d->in_final_hide) {
        if (orig_popover_hide) orig_popover_hide(w);
        return;
    }

    if (!gtk_widget_get_mapped(w) || !gtk_widget_get_visible(w)) {
        if (orig_popover_hide) orig_popover_hide(w);
        return;
    }

    if (d->is_closing) return;

    if (d->tick_id && d->is_opening) {
        gtk_widget_remove_tick_callback(w, d->tick_id);
        d->tick_id = 0;
        d->is_opening = FALSE;
    }

    d->is_closing = TRUE;
    d->is_opening = FALSE;
    d->start_time = 0;
    d->tick_id = gtk_widget_add_tick_callback(w, mac_popover_close_tick, d, NULL);
}

static void mac_popover_unmap(GtkWidget *w) {
    MacPopoverAnimData *d = get_popover_anim_data(w);
    if (d->tick_id) {
        gtk_widget_remove_tick_callback(w, d->tick_id);
        d->tick_id = 0;
    }
    d->is_closing = FALSE;
    d->is_opening = FALSE;
    gtk_widget_set_opacity(w, 0.0f);
    if (orig_popover_unmap) orig_popover_unmap(w);
}

static void install_mac_popover_hooks(void) {
    static gboolean installed = FALSE;
    if (installed) return;
    installed = TRUE;

    GtkWidgetClass *klass = GTK_WIDGET_CLASS(g_type_class_ref(GTK_TYPE_POPOVER));
    if (klass) {
        orig_popover_map = klass->map;
        klass->map = mac_popover_map;
        orig_popover_unmap = klass->unmap;
        klass->unmap = mac_popover_unmap;
        orig_popover_hide = klass->hide;
        klass->hide = mac_popover_hide;
        orig_popover_snapshot = klass->snapshot;
        klass->snapshot = mac_popover_snapshot;
    }
}




static void (*orig_wc_map)(GtkWidget *widget) = NULL;
static void (*orig_wc_snapshot)(GtkWidget *widget, GtkSnapshot *snapshot) = NULL;

typedef struct {
    gboolean is_dragging;
    gboolean is_holding;
    guint hold_timer_id;
    GtkGesture *gesture;
    GtkWidget *wc_widget;
    double start_x, start_y;
    double offset_x, offset_y;
    double cur_sx, cur_sy;
    double cur_tx, cur_ty;
    double vel_sx, vel_sy;
    double vel_tx, vel_ty;
    double anchor_ox, anchor_oy;
    double button_radius_x, button_radius_y;
    guint tick_id;
    gint64 last_time;
    int target_button_idx;
} MacWcDragData;

static MacWcDragData *get_wc_drag_data(GtkWidget *w) {
    MacWcDragData *d = g_object_get_data(G_OBJECT(w), "mac_wc_drag_data");
    if (!d) {
        d = g_new0(MacWcDragData, 1);
        d->cur_sx = 1.0;
        d->cur_sy = 1.0;
        d->button_radius_x = 8.0;
        d->button_radius_y = 8.0;
        g_object_set_data_full(G_OBJECT(w), "mac_wc_drag_data", d, g_free);
    }
    return d;
}

static gboolean mac_wc_spring_tick(GtkWidget *widget, GdkFrameClock *clock, gpointer user_data) {
    MacWcDragData *d = (MacWcDragData *)user_data;
    gint64 now = gdk_frame_clock_get_frame_time(clock);
    if (d->last_time == 0) {
        d->last_time = now;
        return G_SOURCE_CONTINUE;
    }
    double dt = (double)(now - d->last_time) / 1000000.0;
    d->last_time = now;
    if (dt > 0.05) dt = 0.05;
    if (dt <= 0.0) return G_SOURCE_CONTINUE;

    double stiffness = 280.0;
    double damping = 16.0;

    double f_sx = -stiffness * (d->cur_sx - 1.0) - damping * d->vel_sx;
    d->vel_sx += f_sx * dt;
    d->cur_sx += d->vel_sx * dt;

    double f_sy = -stiffness * (d->cur_sy - 1.0) - damping * d->vel_sy;
    d->vel_sy += f_sy * dt;
    d->cur_sy += d->vel_sy * dt;


    d->anchor_ox *= exp(-14.0 * dt);
    d->anchor_oy *= exp(-14.0 * dt);

    d->cur_tx = 0.0;
    d->cur_ty = 0.0;

    gtk_widget_queue_draw(widget);

    gboolean settled = (fabs(d->cur_sx - 1.0) < 0.005) &&
                       (fabs(d->cur_sy - 1.0) < 0.005) &&
                       (fabs(d->anchor_ox) < 0.05) &&
                       (fabs(d->anchor_oy) < 0.05) &&
                       (fabs(d->vel_sx) < 0.01) &&
                       (fabs(d->vel_sy) < 0.01);

    if (settled) {
        d->cur_sx = 1.0;
        d->cur_sy = 1.0;
        d->cur_tx = 0.0;
        d->cur_ty = 0.0;
        d->anchor_ox = 0.0;
        d->anchor_oy = 0.0;
        d->vel_sx = 0.0; d->vel_sy = 0.0;
        d->vel_tx = 0.0; d->vel_ty = 0.0;
        d->tick_id = 0;
        return G_SOURCE_REMOVE;
    }
    return G_SOURCE_CONTINUE;
}

static gboolean on_wc_hold_timeout(gpointer user_data) {
    MacWcDragData *d = (MacWcDragData *)user_data;
    d->hold_timer_id = 0;
    if (d->is_dragging) {
        d->is_holding = TRUE;
        d->cur_sx = 1.15;
        d->cur_sy = 1.15;
        d->cur_tx = 0.0;
        d->cur_ty = 0.0;
        d->anchor_ox = 0.0;
        d->anchor_oy = 0.0;
        if (d->gesture) {
            gtk_gesture_set_state(d->gesture, GTK_EVENT_SEQUENCE_CLAIMED);
        }
        if (d->wc_widget) {
            gtk_widget_queue_draw(d->wc_widget);
        }
    }
    return G_SOURCE_REMOVE;
}

static void on_wc_drag_begin(GtkGestureDrag *gesture, double start_x, double start_y, gpointer user_data) {
    GtkWidget *wc = GTK_WIDGET(user_data);

    MacWcDragData *d = get_wc_drag_data(wc);
    if (d->tick_id) {
        gtk_widget_remove_tick_callback(wc, d->tick_id);
        d->tick_id = 0;
    }
    if (d->hold_timer_id) {
        g_source_remove(d->hold_timer_id);
        d->hold_timer_id = 0;
    }

    d->gesture = GTK_GESTURE(gesture);
    d->wc_widget = wc;
    d->is_dragging = TRUE;
    d->is_holding = FALSE;
    d->start_x = start_x;
    d->start_y = start_y;
    d->offset_x = 0;
    d->offset_y = 0;
    d->cur_sx = 1.0;
    d->cur_sy = 1.0;
    d->cur_tx = 0;
    d->cur_ty = 0;
    d->anchor_ox = 0;
    d->anchor_oy = 0;
    d->vel_sx = 0; d->vel_sy = 0;
    d->vel_tx = 0; d->vel_ty = 0;
    d->button_radius_x = 8.0;
    d->button_radius_y = 8.0;


    gtk_gesture_set_state(GTK_GESTURE(gesture), GTK_EVENT_SEQUENCE_NONE);


    int b_idx = 0;
    int found_idx = -1;
    double min_dist_to_center = 1e9;
    int closest_idx = 0;

    for (GtkWidget *child = gtk_widget_get_first_child(wc); child != NULL; child = gtk_widget_get_next_sibling(child), b_idx++) {
        graphene_rect_t b;
        if (gtk_widget_compute_bounds(child, wc, &b)) {
            double center_x = (double)b.origin.x + (double)b.size.width * 0.5;
            double dist_to_center = fabs(start_x - center_x);
            if (dist_to_center < min_dist_to_center) {
                min_dist_to_center = dist_to_center;
                closest_idx = b_idx;
            }
            if (start_x >= (double)b.origin.x - 2.0 && start_x <= (double)b.origin.x + (double)b.size.width + 2.0) {
                found_idx = b_idx;
            }
        }
    }
    if (found_idx >= 0) {
        d->target_button_idx = found_idx;
    } else if (min_dist_to_center < 50.0) {
        d->target_button_idx = closest_idx;
    } else {
        if (start_x < 24.0) d->target_button_idx = 0;
        else if (start_x < 46.0) d->target_button_idx = 1;
        else d->target_button_idx = 2;
    }


    b_idx = 0;
    for (GtkWidget *child = gtk_widget_get_first_child(wc); child != NULL; child = gtk_widget_get_next_sibling(child), b_idx++) {
        if (b_idx == d->target_button_idx) {
            graphene_rect_t b;
            if (gtk_widget_compute_bounds(child, wc, &b)) {
                if (b.size.width > 4.0f) d->button_radius_x = (double)b.size.width * 0.5;
                if (b.size.height > 4.0f) d->button_radius_y = (double)b.size.height * 0.5;
            }
            break;
        }
    }


    d->hold_timer_id = g_timeout_add(280, on_wc_hold_timeout, d);
}

static void on_wc_drag_update(GtkGestureDrag *gesture, double offset_x, double offset_y, gpointer user_data) {
    GtkWidget *wc = GTK_WIDGET(user_data);
    MacWcDragData *d = get_wc_drag_data(wc);
    if (!d->is_dragging) return;

    d->offset_x = offset_x;
    d->offset_y = offset_y;

    double dist = hypot(offset_x, offset_y);
    if (!d->is_holding && dist > 5.0) {
        if (d->hold_timer_id) {
            g_source_remove(d->hold_timer_id);
            d->hold_timer_id = 0;
        }
        d->is_holding = TRUE;
        if (d->gesture) {
            gtk_gesture_set_state(d->gesture, GTK_EVENT_SEQUENCE_CLAIMED);
        }
    }

    if (!d->is_holding) return;

    if (dist > 0.5) {

        double stretch = 1.12 + fmin(dist * 0.022, 0.40);
        double compress = fmax(0.72, 1.12 / sqrt(stretch / 1.12));


        double t_axis = (dist > 0.001) ? (offset_x * offset_x) / (dist * dist) : 0.5;
        d->cur_sx = compress + (stretch - compress) * t_axis;
        d->cur_sy = stretch - (stretch - compress) * t_axis;

        double u_x = (dist > 0.001) ? (offset_x / dist) : 0.0;
        double u_y = (dist > 0.001) ? (offset_y / dist) : 0.0;
        double blend = CLAMP(dist / 5.0, 0.0, 1.0);





        d->anchor_ox = -d->button_radius_x * u_x * blend;
        d->anchor_oy = -d->button_radius_y * u_y * blend;

        d->cur_tx = 0.0;
        d->cur_ty = 0.0;
    } else {
        d->cur_sx = 1.15;
        d->cur_sy = 1.15;
        d->cur_tx = 0.0;
        d->cur_ty = 0.0;
        d->anchor_ox = 0.0;
        d->anchor_oy = 0.0;
    }

    gtk_widget_queue_draw(wc);
}

static void on_wc_drag_end(GtkGestureDrag *gesture, double offset_x, double offset_y, gpointer user_data) {
    GtkWidget *wc = GTK_WIDGET(user_data);
    MacWcDragData *d = get_wc_drag_data(wc);
    if (!d->is_dragging) return;
    d->is_dragging = FALSE;

    if (d->hold_timer_id) {
        g_source_remove(d->hold_timer_id);
        d->hold_timer_id = 0;
    }

    if (!d->is_holding) {

        d->cur_sx = 1.0;
        d->cur_sy = 1.0;
        d->cur_tx = 0.0;
        d->cur_ty = 0.0;
        d->anchor_ox = 0.0;
        d->anchor_oy = 0.0;
        gtk_widget_queue_draw(wc);
        gtk_gesture_set_state(GTK_GESTURE(gesture), GTK_EVENT_SEQUENCE_DENIED);
        return;
    }

    d->is_holding = FALSE;
    d->last_time = 0;
    if (d->tick_id == 0) {
        d->tick_id = gtk_widget_add_tick_callback(wc, mac_wc_spring_tick, d, NULL);
    }


    if (!gtk_widget_contains(wc, d->start_x + offset_x, d->start_y + offset_y)) {
        gtk_widget_remove_css_class(wc, "mac-controls-hover");
        for (GtkWidget *child = gtk_widget_get_first_child(wc); child != NULL; child = gtk_widget_get_next_sibling(child)) {
            gtk_widget_remove_css_class(child, "mac-group-hover");
        }
    }
}

static void mac_wc_snapshot(GtkWidget *widget, GtkSnapshot *snapshot) {
    MacWcDragData *d = get_wc_drag_data(widget);
    if (!d || (!d->is_holding && fabs(d->cur_sx - 1.0) < 0.001 && fabs(d->cur_sy - 1.0) < 0.001 && fabs(d->anchor_ox) < 0.01 && fabs(d->anchor_oy) < 0.01)) {
        if (orig_wc_snapshot) orig_wc_snapshot(widget, snapshot);
        return;
    }


    GtkWidget *target_child = NULL;
    int idx = 0;
    for (GtkWidget *child = gtk_widget_get_first_child(widget);
         child != NULL;
         child = gtk_widget_get_next_sibling(child), idx++) {
        if (idx == d->target_button_idx) {
            target_child = child;
        } else {
            gtk_widget_snapshot_child(widget, child, snapshot);
        }
    }


    if (target_child) {
        graphene_rect_t bounds;
        float cx, cy;
        if (gtk_widget_compute_bounds(target_child, widget, &bounds)) {
            cx = bounds.origin.x + bounds.size.width * 0.5f;
            cy = bounds.origin.y + bounds.size.height * 0.5f;
        } else {
            float cw = (float)gtk_widget_get_width(target_child);
            float ch = (float)gtk_widget_get_height(target_child);
            if (cw < 4.0f) cw = 16.0f;
            if (ch < 4.0f) ch = 16.0f;
            cx = (float)d->target_button_idx * 21.0f + cw * 0.5f;
            cy = ch * 0.5f;
        }


        float ax = cx + (float)d->anchor_ox;
        float ay = cy + (float)d->anchor_oy;

        graphene_point_t p1, p2;
        graphene_point_init(&p1, ax, ay);
        graphene_point_init(&p2, -ax, -ay);

        GskTransform *t = gsk_transform_translate(NULL, &p1);
        t = gsk_transform_scale(t, (float)d->cur_sx, (float)d->cur_sy);
        t = gsk_transform_translate(t, &p2);

        gtk_snapshot_save(snapshot);
        gtk_snapshot_transform(snapshot, t);
        gsk_transform_unref(t);

        gtk_widget_snapshot_child(widget, target_child, snapshot);

        gtk_snapshot_restore(snapshot);
    }
}

static void on_wc_motion_enter(GtkEventControllerMotion *ctrl, double x, double y, gpointer user_data) {
    GtkWidget *wc = GTK_WIDGET(user_data);
    gtk_widget_add_css_class(wc, "mac-controls-hover");
    for (GtkWidget *child = gtk_widget_get_first_child(wc);
         child != NULL;
         child = gtk_widget_get_next_sibling(child)) {
        gtk_widget_add_css_class(child, "mac-group-hover");
    }
}

static void on_wc_motion_leave(GtkEventControllerMotion *ctrl, gpointer user_data) {
    GtkWidget *wc = GTK_WIDGET(user_data);
    MacWcDragData *d = get_wc_drag_data(wc);
    if (d && (d->is_dragging || d->is_holding)) {

        return;
    }
    gtk_widget_remove_css_class(wc, "mac-controls-hover");
    for (GtkWidget *child = gtk_widget_get_first_child(wc);
         child != NULL;
         child = gtk_widget_get_next_sibling(child)) {
        gtk_widget_remove_css_class(child, "mac-group-hover");
    }
}

/* One pane of the little screen on a tile button, in fractions of the screen */
typedef struct { double x, y, w, h; gboolean ghost; } MacTilePane;
typedef struct {
    const char *action, *key, *fallback;
    MacTilePane panes[4];
} MacTileSpec;

static const MacTileSpec MAC_TILES_MOVE[4] = {
    { "left",   "tile_left",   "Left",   { { 0, 0, .5, 1, 0 } } },
    { "right",  "tile_right",  "Right",  { { .5, 0, .5, 1, 0 } } },
    { "top",    "tile_top",    "Top",    { { 0, 0, 1, .5, 0 } } },
    { "bottom", "tile_bottom", "Bottom", { { 0, .5, 1, .5, 0 } } },
};
static const MacTileSpec MAC_TILES_ARRANGE[4] = {
    { "fill", "tile_fill", "Fill", { { 0, 0, 1, 1, 0 } } },
    { "arrange:left-right", "tile_left_right", "Left & Right",
      { { 0, 0, .5, 1, 0 }, { .5, 0, .5, 1, 1 } } },
    { "arrange:left-quarters", "tile_left_quarters", "Left & Quarters",
      { { 0, 0, .5, 1, 0 }, { .5, 0, .5, .5, 1 }, { .5, .5, .5, .5, 1 } } },
    { "arrange:quarters", "tile_quarters", "Quarters",
      { { 0, 0, .5, .5, 0 }, { .5, 0, .5, .5, 0 }, { 0, .5, .5, .5, 0 }, { .5, .5, .5, .5, 0 } } },
};

typedef struct {
    GtkWidget *max_btn;
    GtkWidget *popover;
    guint show_timer;
    guint hide_timer;
    gboolean pointer_in_btn;
    gboolean pointer_in_pop;
} MacSequoiaTileData;

static void free_sequoia_tile_data(gpointer data) {
    MacSequoiaTileData *td = (MacSequoiaTileData *)data;
    if (!td) return;
    if (td->show_timer) g_source_remove(td->show_timer);
    if (td->hide_timer) g_source_remove(td->hide_timer);
    g_free(td);
}

static void tile_round_rect(cairo_t *cr, double x, double y, double w, double h, double r) {
    cairo_new_sub_path(cr);
    cairo_arc(cr, x + w - r, y + r, r, -G_PI / 2, 0);
    cairo_arc(cr, x + w - r, y + h - r, r, 0, G_PI / 2);
    cairo_arc(cr, x + r, y + h - r, r, G_PI / 2, G_PI);
    cairo_arc(cr, x + r, y + r, r, G_PI, 3 * G_PI / 2);
    cairo_close_path(cr);
}

static void draw_tile_icon(GtkDrawingArea *area, cairo_t *cr, int w, int h, gpointer user_data) {
    const MacTileSpec *spec = user_data;
    GdkRGBA fg;
    gtk_widget_get_color(GTK_WIDGET(area), &fg);
    cairo_set_source_rgba(cr, fg.red, fg.green, fg.blue, fg.alpha);
    tile_round_rect(cr, 0.75, 0.75, w - 1.5, h - 1.5, 3.2);
    cairo_set_line_width(cr, 1.5);
    cairo_stroke(cr);

    const double in = 3.0, gap = 1.0;   /* frame plus the air inside it; between panes */
    const double iw = w - 2 * in, ih = h - 2 * in;
    for (int i = 0; i < 4 && spec->panes[i].w > 0; i++) {
        const MacTilePane *p = &spec->panes[i];
        double x1 = in + p->x * iw + (p->x > 0 ? gap / 2 : 0);
        double y1 = in + p->y * ih + (p->y > 0 ? gap / 2 : 0);
        double x2 = in + (p->x + p->w) * iw - (p->x + p->w < 1 ? gap / 2 : 0);
        double y2 = in + (p->y + p->h) * ih - (p->y + p->h < 1 ? gap / 2 : 0);
        cairo_set_source_rgba(cr, fg.red, fg.green, fg.blue, fg.alpha * (p->ghost ? 0.36 : 1.0));
        tile_round_rect(cr, x1, y1, x2 - x1, y2 - y1, 1.0);
        cairo_fill(cr);
    }
}

static void call_wm_tile_async(const char *action) {
    GDBusConnection *bus = g_bus_get_sync(G_BUS_TYPE_SESSION, NULL, NULL);
    if (!bus) return;
    g_dbus_connection_call(
        bus,
        "org.macw1y.WindowManager",
        "/org/macw1y/WindowManager",
        "org.macw1y.WindowManager",
        "TileFocusedWindow",
        g_variant_new("(s)", action),
        G_VARIANT_TYPE("(b)"),
        G_DBUS_CALL_FLAGS_NONE,
        1000,
        NULL,
        NULL,
        NULL
    );
    g_object_unref(bus);
}

static void on_tile_item_clicked(GtkButton *btn, gpointer user_data) {
    MacSequoiaTileData *td = (MacSequoiaTileData *)user_data;
    const char *action = (const char *)g_object_get_data(G_OBJECT(btn), "mac_tile_action");
    if (action) {
        call_wm_tile_async(action);
    }
    if (td && td->popover) {
        gtk_popover_popdown(GTK_POPOVER(td->popover));
    }
}

static GtkWidget *make_tile_item(const char *label, const char *action, gboolean has_arrow, MacSequoiaTileData *td) {
    GtkWidget *btn = gtk_button_new();
    gtk_widget_add_css_class(btn, "flat");
    gtk_widget_add_css_class(btn, "mac-tile-item");
    g_object_set_data_full(G_OBJECT(btn), "mac_tile_action", g_strdup(action), g_free);
    g_signal_connect(btn, "clicked", G_CALLBACK(on_tile_item_clicked), td);

    GtkWidget *box = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
    GtkWidget *lbl = gtk_label_new(label);
    gtk_label_set_xalign(GTK_LABEL(lbl), 0.0f);
    gtk_label_set_ellipsize(GTK_LABEL(lbl), PANGO_ELLIPSIZE_END);
    gtk_label_set_max_width_chars(GTK_LABEL(lbl), 22);
    gtk_widget_set_hexpand(lbl, TRUE);
    gtk_box_append(GTK_BOX(box), lbl);
    if (has_arrow) {
        GtkWidget *chev = gtk_label_new("\u203A");
        gtk_widget_add_css_class(chev, "mac-tile-chevron");
        gtk_box_append(GTK_BOX(box), chev);
    }
    gtk_button_set_child(GTK_BUTTON(btn), box);
    return btn;
}

static void append_tile_section(GtkBox *root, const char *title, const MacTileSpec *specs, MacSequoiaTileData *td) {
    GtkWidget *sec = gtk_label_new(title);
    gtk_label_set_xalign(GTK_LABEL(sec), 0.0f);
    gtk_widget_add_css_class(sec, "mac-tile-section-label");
    gtk_box_append(root, sec);

    GtkWidget *row = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
    gtk_box_set_homogeneous(GTK_BOX(row), TRUE);
    gtk_widget_add_css_class(row, "mac-tile-row");
    for (int i = 0; i < 4; i++) {
        const MacTileSpec *spec = &specs[i];
        const char *name = mac_tr(spec->key, spec->fallback);
        GtkWidget *btn = gtk_button_new();
        gtk_widget_add_css_class(btn, "flat");
        gtk_widget_add_css_class(btn, "mac-tile-cell");
        gtk_widget_set_halign(btn, GTK_ALIGN_CENTER);
        gtk_accessible_update_property(GTK_ACCESSIBLE(btn), GTK_ACCESSIBLE_PROPERTY_LABEL, name, -1);
        g_object_set_data_full(G_OBJECT(btn), "mac_tile_action", g_strdup(spec->action), g_free);
        g_signal_connect(btn, "clicked", G_CALLBACK(on_tile_item_clicked), td);
        GtkWidget *da = gtk_drawing_area_new();
        gtk_drawing_area_set_content_width(GTK_DRAWING_AREA(da), 25);
        gtk_drawing_area_set_content_height(GTK_DRAWING_AREA(da), 19);
        gtk_widget_set_halign(da, GTK_ALIGN_CENTER);
        gtk_widget_set_valign(da, GTK_ALIGN_CENTER);
        gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(da), draw_tile_icon, (gpointer)spec, NULL);
        gtk_button_set_child(GTK_BUTTON(btn), da);
        gtk_box_append(GTK_BOX(row), btn);
    }
    gtk_box_append(root, row);
}

static void populate_tile_popover(MacSequoiaTileData *td) {
    GtkWidget *root = gtk_box_new(GTK_ORIENTATION_VERTICAL, 0);

    append_tile_section(GTK_BOX(root), mac_tr("tile_move_resize", "Move & Resize"), MAC_TILES_MOVE, td);
    gtk_box_append(GTK_BOX(root), gtk_separator_new(GTK_ORIENTATION_HORIZONTAL));
    append_tile_section(GTK_BOX(root), mac_tr("tile_fill_arrange", "Fill & Arrange"), MAC_TILES_ARRANGE, td);
    gtk_box_append(GTK_BOX(root), gtk_separator_new(GTK_ORIENTATION_HORIZONTAL));
    gtk_box_append(GTK_BOX(root), make_tile_item(mac_tr("tile_full_screen", "Full Screen"), "fullscreen", TRUE, td));

    /* Query monitors dynamically via org.macw1y.WindowManager.ListMonitors */
    GDBusConnection *bus = g_bus_get_sync(G_BUS_TYPE_SESSION, NULL, NULL);
    if (bus) {
        GVariant *res = g_dbus_connection_call_sync(
            bus,
            "org.macw1y.WindowManager",
            "/org/macw1y/WindowManager",
            "org.macw1y.WindowManager",
            "ListMonitors",
            NULL,
            G_VARIANT_TYPE("(s)"),
            G_DBUS_CALL_FLAGS_NONE,
            150,
            NULL,
            NULL
        );
        if (res) {
            const char *json_str = NULL;
            g_variant_get(res, "(&s)", &json_str);
            /* Simple monitor count check: only show Move to <Monitor> if > 1 monitor */
            if (json_str && strstr(json_str, "\"index\":1")) {
                gtk_box_append(GTK_BOX(root), gtk_separator_new(GTK_ORIENTATION_HORIZONTAL));
                const char *p = json_str;
                int mon_idx = 0;
                while ((p = strstr(p, "\"name\":\"")) != NULL && mon_idx < 4) {
                    p += 8;
                    const char *q = strchr(p, '"');
                    if (!q) break;
                    char *mname = g_strndup(p, (gsize)(q - p));
                    gboolean is_cur = (strstr(q, "\"is_current\":true") != NULL &&
                                       (strstr(q, "}") == NULL || strstr(q, "\"is_current\":true") < strstr(q, "}")));
                    if (!is_cur) {
                        char *mlabel = g_strdup_printf("%s %s", mac_tr("tile_move_to", "Move to"), mname);
                        char *mact = g_strdup_printf("move-monitor:%d", mon_idx);
                        gtk_box_append(GTK_BOX(root), make_tile_item(mlabel, mact, FALSE, td));
                        g_free(mlabel);
                        g_free(mact);
                    }
                    g_free(mname);
                    mon_idx++;
                    p = q;
                }
            }
            g_variant_unref(res);
        }
        g_object_unref(bus);
    }

    gtk_popover_set_child(GTK_POPOVER(td->popover), root);
}

static void on_pop_motion_enter(GtkEventControllerMotion *ctrl G_GNUC_UNUSED, double x G_GNUC_UNUSED, double y G_GNUC_UNUSED, gpointer user_data) {
    MacSequoiaTileData *td = (MacSequoiaTileData *)user_data;
    td->pointer_in_pop = TRUE;
    if (td->hide_timer) {
        g_source_remove(td->hide_timer);
        td->hide_timer = 0;
    }
}

static void on_pop_motion_leave(GtkEventControllerMotion *ctrl G_GNUC_UNUSED, gpointer user_data) {
    MacSequoiaTileData *td = (MacSequoiaTileData *)user_data;
    td->pointer_in_pop = FALSE;
}

static gboolean tile_show_timeout_cb(gpointer user_data) {
    MacSequoiaTileData *td = (MacSequoiaTileData *)user_data;
    td->show_timer = 0;
    if (!td->pointer_in_btn || !GTK_IS_WIDGET(td->max_btn) || !gtk_widget_get_mapped(td->max_btn)) {
        return G_SOURCE_REMOVE;
    }
    if (!td->popover) {
        td->popover = gtk_popover_new();
        gtk_popover_set_has_arrow(GTK_POPOVER(td->popover), TRUE);
        gtk_popover_set_position(GTK_POPOVER(td->popover), GTK_POS_BOTTOM);
        gtk_popover_set_autohide(GTK_POPOVER(td->popover), TRUE);
        gtk_widget_add_css_class(td->popover, "mac-sequoia-tile-popover");
        gtk_widget_set_parent(td->popover, td->max_btn);
        /* as in macOS: the arrow under the button, the menu mostly to the right of it */
        gtk_widget_set_halign(td->popover, GTK_ALIGN_START);
        gtk_popover_set_offset(GTK_POPOVER(td->popover), -26, 0);

        GtkEventController *pm = gtk_event_controller_motion_new();
        g_signal_connect(pm, "enter", G_CALLBACK(on_pop_motion_enter), td);
        g_signal_connect(pm, "leave", G_CALLBACK(on_pop_motion_leave), td);
        gtk_widget_add_controller(td->popover, pm);
    }
    call_wm_tile_async("menu");   /* the glass under this menu needs an arrow too */
    populate_tile_popover(td);
    gtk_popover_popup(GTK_POPOVER(td->popover));
    return G_SOURCE_REMOVE;
}

static gboolean tile_hide_timeout_cb(gpointer user_data) {
    MacSequoiaTileData *td = (MacSequoiaTileData *)user_data;
    td->hide_timer = 0;
    if (!td->pointer_in_btn && !td->pointer_in_pop && td->popover) {
        gtk_popover_popdown(GTK_POPOVER(td->popover));
    }
    return G_SOURCE_REMOVE;
}

static void on_max_btn_enter(GtkEventControllerMotion *ctrl G_GNUC_UNUSED, double x G_GNUC_UNUSED, double y G_GNUC_UNUSED, gpointer user_data) {
    MacSequoiaTileData *td = (MacSequoiaTileData *)user_data;
    td->pointer_in_btn = TRUE;
    if (td->hide_timer) {
        g_source_remove(td->hide_timer);
        td->hide_timer = 0;
    }
    if (!td->show_timer) {
        td->show_timer = g_timeout_add(400, tile_show_timeout_cb, td);
    }
}

static void on_max_btn_leave(GtkEventControllerMotion *ctrl G_GNUC_UNUSED, gpointer user_data) {
    MacSequoiaTileData *td = (MacSequoiaTileData *)user_data;
    td->pointer_in_btn = FALSE;
    if (td->show_timer) {
        g_source_remove(td->show_timer);
        td->show_timer = 0;
    }
    if (!td->hide_timer && td->popover && gtk_widget_get_visible(td->popover)) {
        td->hide_timer = g_timeout_add(240, tile_hide_timeout_cb, td);
    }
}

static void on_max_btn_right_click(GtkGestureClick *gesture G_GNUC_UNUSED, int n_press G_GNUC_UNUSED, double x G_GNUC_UNUSED, double y G_GNUC_UNUSED, gpointer user_data) {
    MacSequoiaTileData *td = (MacSequoiaTileData *)user_data;
    td->pointer_in_btn = TRUE;
    if (td->show_timer) {
        g_source_remove(td->show_timer);
        td->show_timer = 0;
    }
    tile_show_timeout_cb(td);
}

static void install_sequoia_tile_on_wc(GtkWidget *wc) {
    for (GtkWidget *child = gtk_widget_get_first_child(wc);
         child != NULL;
         child = gtk_widget_get_next_sibling(child)) {
        if (!gtk_widget_has_css_class(child, "maximize")) continue;
        if (g_object_get_data(G_OBJECT(child), "mac_sequoia_tile_data")) continue;

        MacSequoiaTileData *td = g_new0(MacSequoiaTileData, 1);
        td->max_btn = child;
        g_object_set_data_full(G_OBJECT(child), "mac_sequoia_tile_data", td, free_sequoia_tile_data);

        GtkEventController *motion = gtk_event_controller_motion_new();
        g_signal_connect(motion, "enter", G_CALLBACK(on_max_btn_enter), td);
        g_signal_connect(motion, "leave", G_CALLBACK(on_max_btn_leave), td);
        gtk_widget_add_controller(child, motion);

        GtkGesture *rclick = gtk_gesture_click_new();
        gtk_gesture_single_set_button(GTK_GESTURE_SINGLE(rclick), 3);
        g_signal_connect(rclick, "pressed", G_CALLBACK(on_max_btn_right_click), td);
        gtk_widget_add_controller(child, GTK_EVENT_CONTROLLER(rclick));
    }
}

static void mac_wc_map(GtkWidget *w) {
    if (orig_wc_map) orig_wc_map(w);

    if (!g_object_get_data(G_OBJECT(w), "mac_wc_gesture_installed")) {
        g_object_set_data(G_OBJECT(w), "mac_wc_gesture_installed", GINT_TO_POINTER(1));

        GtkGesture *gesture = gtk_gesture_drag_new();
        gtk_gesture_single_set_button(GTK_GESTURE_SINGLE(gesture), 1);
        gtk_event_controller_set_propagation_phase(GTK_EVENT_CONTROLLER(gesture), GTK_PHASE_CAPTURE);
        g_signal_connect(gesture, "drag-begin", G_CALLBACK(on_wc_drag_begin), w);
        g_signal_connect(gesture, "drag-update", G_CALLBACK(on_wc_drag_update), w);
        g_signal_connect(gesture, "drag-end", G_CALLBACK(on_wc_drag_end), w);
        gtk_widget_add_controller(w, GTK_EVENT_CONTROLLER(gesture));

        GtkEventController *motion = gtk_event_controller_motion_new();
        gtk_event_controller_set_propagation_phase(motion, GTK_PHASE_CAPTURE);
        g_signal_connect(motion, "enter", G_CALLBACK(on_wc_motion_enter), w);
        g_signal_connect(motion, "leave", G_CALLBACK(on_wc_motion_leave), w);
        gtk_widget_add_controller(w, motion);
    }
    install_sequoia_tile_on_wc(w);
}

static void install_mac_wc_hooks(void) {
    static gboolean installed = FALSE;
    if (installed) return;
    installed = TRUE;

    g_type_ensure(GTK_TYPE_WINDOW_CONTROLS);
    GtkWidgetClass *klass = GTK_WIDGET_CLASS(g_type_class_ref(GTK_TYPE_WINDOW_CONTROLS));
    if (klass) {
        orig_wc_map = klass->map;
        klass->map = mac_wc_map;
        orig_wc_snapshot = klass->snapshot;
        klass->snapshot = mac_wc_snapshot;
    }
}

/* =========================================================================
 * Global Dynamic Leftbar Detection & Live Width Publisher for ALL GTK4 Apps
 * ========================================================================= */
static void (*orig_win_map)(GtkWidget *widget) = NULL;
static void (*orig_win_unmap)(GtkWidget *widget) = NULL;
static void (*orig_win_size_allocate)(GtkWidget *widget, int width, int height, int baseline) = NULL;

static void mac_sync_window_leftbar(GtkWidget *win);

static void on_split_view_state_notify(GObject *obj G_GNUC_UNUSED, GParamSpec *pspec G_GNUC_UNUSED, gpointer user_data) {
    GtkWidget *win = GTK_WIDGET(user_data);
    if (win && GTK_IS_WINDOW(win) && gtk_widget_get_mapped(win)) {
        mac_sync_window_leftbar(win);
    }
}

static void mac_bind_split_view_signals(GtkWidget *split, GtkWidget *win) {
    if (!split || !win) return;
    if (g_object_get_data(G_OBJECT(split), "mac_lb_split_bound")) return;
    g_object_set_data(G_OBJECT(split), "mac_lb_split_bound", GINT_TO_POINTER(1));
    if (g_object_class_find_property(G_OBJECT_GET_CLASS(split), "collapsed")) {
        g_signal_connect_object(split, "notify::collapsed", G_CALLBACK(on_split_view_state_notify), win, 0);
    }
    if (g_object_class_find_property(G_OBJECT_GET_CLASS(split), "show-sidebar")) {
        g_signal_connect_object(split, "notify::show-sidebar", G_CALLBACK(on_split_view_state_notify), win, 0);
    }
}

static GtkWidget *mac_find_active_sidebar_widget(GtkWidget *node, GtkWidget *win, int depth) {
    if (!node || depth > 12 || !gtk_widget_get_visible(node) || !gtk_widget_get_mapped(node)) {
        return NULL;
    }

    const char *tname = G_OBJECT_TYPE_NAME(node);
    if (tname && (strcmp(tname, "AdwOverlaySplitView") == 0 || strcmp(tname, "AdwNavigationSplitView") == 0)) {
        mac_bind_split_view_signals(node, win);
        gboolean collapsed = FALSE;
        gboolean show_sb = TRUE;
        if (g_object_class_find_property(G_OBJECT_GET_CLASS(node), "collapsed")) {
            g_object_get(node, "collapsed", &collapsed, NULL);
        }
        if (g_object_class_find_property(G_OBJECT_GET_CLASS(node), "show-sidebar")) {
            g_object_get(node, "show-sidebar", &show_sb, NULL);
        }
        if (collapsed || !show_sb) {
            return NULL;
        }
    }

    if (gtk_widget_has_css_class(node, "sidebar-pane") ||
        gtk_widget_has_css_class(node, "navigation-sidebar-pane") ||
        gtk_widget_has_css_class(node, "mac-settings-sidebar") ||
        gtk_widget_has_css_class(node, "mac-du-sidebar")) {
        return node;
    }

    for (GtkWidget *c = gtk_widget_get_first_child(node); c != NULL; c = gtk_widget_get_next_sibling(c)) {
        if (GTK_IS_POPOVER(c)) continue;
        GtkWidget *found = mac_find_active_sidebar_widget(c, win, depth + 1);
        if (found) return found;
    }
    return NULL;
}

static void mac_publish_pid_leftbar_width_file(const char *suffix, int sb_width) {
    static int s_last_main = -999;
    static int s_last_dlg = -999;
    int *last = (suffix && *suffix) ? &s_last_dlg : &s_last_main;
    if (*last == sb_width) return;
    *last = sb_width;

    const char *rt = g_get_user_runtime_dir();
    if (!rt || !*rt) return;

    char *dir = g_build_filename(rt, "macw1y-lb", NULL);
    g_mkdir_with_parents(dir, 0700);
    char pid_buf[48];
    snprintf(pid_buf, sizeof(pid_buf), "%d%s", (int)getpid(), (suffix && *suffix) ? suffix : "");
    char *fpath = g_build_filename(dir, pid_buf, NULL);

    char val_buf[32];
    int len = snprintf(val_buf, sizeof(val_buf), "%d\n", sb_width);
    g_file_set_contents(fpath, val_buf, len, NULL);

    g_free(fpath);
    g_free(dir);
}

static void mac_remove_pid_leftbar_file_suffix(const char *suffix) {
    const char *rt = g_get_user_runtime_dir();
    if (!rt || !*rt) return;
    char pid_buf[48];
    snprintf(pid_buf, sizeof(pid_buf), "%d%s", (int)getpid(), (suffix && *suffix) ? suffix : "");
    char *fpath = g_build_filename(rt, "macw1y-lb", pid_buf, NULL);
    unlink(fpath);
    g_free(fpath);
}

/* One process may own windows with and without a sidebar: each one has a file of its own, "PID-wID" */
static void mac_window_leftbar_file(GtkWidget *win, int sb_width) {
    guint id = GTK_IS_APPLICATION_WINDOW(win) ? gtk_application_window_get_id(GTK_APPLICATION_WINDOW(win)) : 0;
    const char *rt = g_get_user_runtime_dir();
    if (!id || !rt || !*rt) return;
    /* 0: not told yet, 1: no file, otherwise the width + 2 */
    int was = GPOINTER_TO_INT(g_object_get_data(G_OBJECT(win), "mac_lb_w")), now = sb_width < 0 ? 1 : sb_width + 2;
    if (was == now) return;
    g_object_set_data(G_OBJECT(win), "mac_lb_w", GINT_TO_POINTER(now));
    char name[64], val[32];
    snprintf(name, sizeof(name), "%d-w%u", (int)getpid(), id);
    char *dir = g_build_filename(rt, "macw1y-lb", NULL), *path = g_build_filename(dir, name, NULL);
    if (sb_width < 0) unlink(path);
    else {
        g_mkdir_with_parents(dir, 0700);
        int len = snprintf(val, sizeof(val), "%d\n", sb_width);
        g_file_set_contents(path, val, len, NULL);
    }
    g_free(path);
    g_free(dir);
}

static void mac_sync_window_leftbar(GtkWidget *win) {
    if (!win || !GTK_IS_WINDOW(win)) return;
    if (gtk_widget_has_css_class(win, "desktopwindow")) return;

    gboolean is_dialog = (gtk_window_get_transient_for(GTK_WINDOW(win)) != NULL) ||
                         gtk_window_get_modal(GTK_WINDOW(win));

    int win_w = gtk_widget_get_width(win);
    int win_h = gtk_widget_get_height(win);
    int sb_w = 0;

    if (gtk_widget_get_mapped(win) && win_w >= (is_dialog ? 480 : 320) && (!is_dialog || win_h >= 280)) {
        GtkWidget *sb = mac_find_active_sidebar_widget(win, win, 0);
        if (sb) {
            graphene_rect_t b;
            if (gtk_widget_compute_bounds(sb, win, &b)) {
                int w = (int)lroundf(b.size.width);
                if (w >= 110 && w <= win_w - 100 && b.origin.x <= 24.0f) {
                    sb_w = w;
                }
            }
        }
    }

    gboolean has_cls = gtk_widget_has_css_class(win, "mac-has-leftbar");
    if (sb_w > 0 && !has_cls) {
        gtk_widget_add_css_class(win, "mac-has-leftbar");
    } else if (sb_w <= 0 && has_cls) {
        gtk_widget_remove_css_class(win, "mac-has-leftbar");
    }

    if (is_dialog) {
        if (sb_w > 0) {
            g_object_set_data(G_OBJECT(win), "mac_lb_dlg", GINT_TO_POINTER(1));
            mac_publish_pid_leftbar_width_file("-dlg", sb_w);
        } else if (GPOINTER_TO_INT(g_object_get_data(G_OBJECT(win), "mac_lb_dlg"))) {
            g_object_set_data(G_OBJECT(win), "mac_lb_dlg", GINT_TO_POINTER(0));
            mac_publish_pid_leftbar_width_file("-dlg", 0);
        }
    } else {
        mac_window_leftbar_file(win, sb_w);
        mac_publish_pid_leftbar_width_file("", sb_w);
    }
}

static gboolean mac_deferred_leftbar_sync(gpointer data) {
    GtkWidget *win = GTK_WIDGET(data);
    if (GTK_IS_WINDOW(win) && gtk_widget_get_mapped(win)) {
        mac_sync_window_leftbar(win);
    }
    g_object_unref(win);
    return G_SOURCE_REMOVE;
}

static GtkCssProvider *s_global_lb_prov = NULL;
static GFileMonitor *s_global_lb_mon = NULL;

static void on_global_leftbar_css_changed(GFileMonitor *mon G_GNUC_UNUSED,
                                          GFile *file,
                                          GFile *other G_GNUC_UNUSED,
                                          GFileMonitorEvent ev,
                                          gpointer user_data G_GNUC_UNUSED) {
    if (!s_global_lb_prov || !file) return;
    if (ev == G_FILE_MONITOR_EVENT_CHANGES_DONE_HINT ||
        ev == G_FILE_MONITOR_EVENT_CREATED ||
        ev == G_FILE_MONITOR_EVENT_CHANGED) {
        char *path = g_file_get_path(file);
        if (path && g_file_test(path, G_FILE_TEST_EXISTS)) {
            gtk_css_provider_load_from_path(s_global_lb_prov, path);
        }
        g_free(path);
    }
}

static gboolean ensure_global_leftbar_css_monitor_idle(gpointer data G_GNUC_UNUSED) {
    if (s_global_lb_prov) return G_SOURCE_REMOVE;
    GdkDisplay *dpy = gdk_display_get_default();
    if (!dpy) return G_SOURCE_REMOVE;
    char *lb_css = g_build_filename(g_get_user_config_dir(), "gtk-4.0", "macw1y-leftbar.css", NULL);
    if (lb_css) {
        s_global_lb_prov = gtk_css_provider_new();
        if (g_file_test(lb_css, G_FILE_TEST_EXISTS)) {
            gtk_css_provider_load_from_path(s_global_lb_prov, lb_css);
        }
        gtk_style_context_add_provider_for_display(
            dpy,
            GTK_STYLE_PROVIDER(s_global_lb_prov),
            GTK_STYLE_PROVIDER_PRIORITY_USER + 1);
        GFile *f = g_file_new_for_path(lb_css);
        s_global_lb_mon = g_file_monitor_file(f, G_FILE_MONITOR_NONE, NULL, NULL);
        if (s_global_lb_mon) {
            g_signal_connect(s_global_lb_mon, "changed", G_CALLBACK(on_global_leftbar_css_changed), NULL);
        }
        g_object_unref(f);
        g_free(lb_css);
    }
    return G_SOURCE_REMOVE;
}

static void mac_win_map(GtkWidget *w) {
    if (orig_win_map) orig_win_map(w);
    if (!s_global_lb_prov) {
        ensure_global_leftbar_css_monitor_idle(NULL);
    }
    mac_sync_window_leftbar(w);
    g_idle_add(mac_deferred_leftbar_sync, g_object_ref(w));
}

static void mac_win_unmap(GtkWidget *w) {
    if (GTK_IS_WINDOW(w)) {
        if (GPOINTER_TO_INT(g_object_get_data(G_OBJECT(w), "mac_lb_dlg"))) {
            g_object_set_data(G_OBJECT(w), "mac_lb_dlg", GINT_TO_POINTER(0));
            mac_remove_pid_leftbar_file_suffix("-dlg");
        } else if (gtk_window_get_transient_for(GTK_WINDOW(w)) == NULL &&
                   !gtk_window_get_modal(GTK_WINDOW(w))) {
            mac_window_leftbar_file(w, -1);
            mac_remove_pid_leftbar_file_suffix("");
        }
    }
    if (orig_win_unmap) orig_win_unmap(w);
}

static void mac_win_size_allocate(GtkWidget *w, int width, int height, int baseline) {
    if (orig_win_size_allocate) orig_win_size_allocate(w, width, height, baseline);
    mac_sync_window_leftbar(w);
}

static void install_mac_window_leftbar_hooks(void) {
    static gboolean installed = FALSE;
    if (installed) return;
    installed = TRUE;

    g_type_ensure(GTK_TYPE_WINDOW);
    GtkWidgetClass *klass = GTK_WIDGET_CLASS(g_type_class_ref(GTK_TYPE_WINDOW));
    if (klass) {
        orig_win_map = klass->map;
        klass->map = mac_win_map;
        orig_win_unmap = klass->unmap;
        klass->unmap = mac_win_unmap;
        orig_win_size_allocate = klass->size_allocate;
        klass->size_allocate = mac_win_size_allocate;
    }
}

__attribute__((visibility("default")))
void mac_popover_init(void) {
    static gboolean s_all_inited = FALSE;
    if (s_all_inited) return;
    if (!dlsym(RTLD_DEFAULT, "gtk_init")) {
        return;
    }
    s_all_inited = TRUE;
    g_type_ensure(GTK_TYPE_POPOVER);
    install_mac_popover_hooks();
    install_mac_wc_hooks();
    install_mac_tahoe_switch_hooks();
    install_mac_tahoe_slider_hooks();
    install_mac_tahoe_segments_hooks();
    install_mac_window_leftbar_hooks();
}

__attribute__((constructor))
static void ctor_mac_popover(void) {
    mac_popover_init();
}
