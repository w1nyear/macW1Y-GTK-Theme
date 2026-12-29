#define _GNU_SOURCE
#include <adwaita.h>
#include <cairo.h>
#include <gio/gio.h>
#include <gtk/gtk.h>
#include <json-glib/json-glib.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/statvfs.h>
#include "mac_tahoe_switch.h"
#include "mac_tahoe_slider.h"

static const char *du_get_lang(void) {
    static char cached[16] = {0};
    if (!cached[0]) {
        const char *home = g_get_home_dir();
        if (home) {
            char *lf = g_build_filename(home, ".config", "mac-styling", "locale", NULL);
            char *contents = NULL;
            if (g_file_get_contents(lf, &contents, NULL, NULL) && contents) {
                g_strstrip(contents);
                if (contents[0]) g_strlcpy(cached, contents, sizeof(cached));
                g_free(contents);
            }
            g_free(lf);
        }
        if (!cached[0]) {
            const char *env = g_getenv("LC_ALL");
            if (!env || !env[0]) env = g_getenv("LC_MESSAGES");
            if (!env || !env[0]) env = g_getenv("LANG");
            if (env && env[0]) g_strlcpy(cached, env, sizeof(cached));
            else g_strlcpy(cached, "en", sizeof(cached));
        }
    }
    return cached;
}

static const char *du_tr(const char *uk, const char *ru, const char *en) {
    const char *l = du_get_lang();
    if (g_str_has_prefix(l, "ru")) return ru;
    if (g_str_has_prefix(l, "uk")) return uk;
    return en;
}

typedef struct {
    char name[64];
    char path[96];
    char fstype[32];
    char label[128];
    char mountpoint[256];
    char uuid[96];
    char model[128];
    char tran[32];
    char pttype[32];
    guint64 size_bytes;
    guint64 used_bytes;
    guint64 avail_bytes;
    gboolean is_disk;
    gboolean is_external;
    int disk_idx;
} DiskEntry;

typedef struct {
    GtkWidget *window;
    GtkWidget *sidebar_list;
    GtkWidget *hero_icon;
    GtkWidget *title_lbl;
    GtkWidget *subtitle_lbl;
    GtkWidget *os_lbl;
    GtkWidget *cap_box_lbl;
    GtkWidget *cap_sub_lbl;
    GtkWidget *usage_bar;
    GtkWidget *leg_used_val;
    GtkWidget *leg_other_val;
    GtkWidget *leg_free_val;
    GtkWidget *kv_mount;
    GtkWidget *kv_cap;
    GtkWidget *kv_avail;
    GtkWidget *kv_used;
    GtkWidget *kv_label;
    GtkWidget *kv_type;
    GtkWidget *kv_owners;
    GtkWidget *kv_conn;
    GtkWidget *kv_dev;
    GtkWidget *kv_uuid;
    GtkWidget *btn_mount_lbl;
    GtkWidget *sidebar_revealer;
    GtkWidget *right_wc;
    DiskEntry entries[64];
    int entry_count;
    int selected_idx;
    gboolean show_sidebar;
} MacDiskCtx;

static void format_size(guint64 bytes, char *buf, size_t len)
{
    double b = (double)bytes;
    if (b >= 1e12) snprintf(buf, len, "%.2f ТБ", b / 1e12);
    else if (b >= 1e9) snprintf(buf, len, "%.2f ГБ", b / 1e9);
    else if (b >= 1e6) snprintf(buf, len, "%.1f МБ", b / 1e6);
    else if (b >= 1e3) snprintf(buf, len, "%.0f КБ", b / 1e3);
    else snprintf(buf, len, "%llu Б", (unsigned long long)bytes);
    for (char *p = buf; *p; p++) {
        if (*p == '.') *p = ',';
    }
}

static void load_system_disks(MacDiskCtx *ctx)
{
    ctx->entry_count = 0;
    FILE *fp = popen("lsblk -J -b -o NAME,PATH,TYPE,FSTYPE,LABEL,MOUNTPOINT,UUID,MODEL,TRAN,PTTYPE,SIZE,RM 2>/dev/null", "r");
    if (!fp) return;

    GString *raw = g_string_new(NULL);
    char tmp[4096];
    size_t n;
    while ((n = fread(tmp, 1, sizeof(tmp), fp)) > 0) {
        g_string_append_len(raw, tmp, n);
    }
    pclose(fp);

    JsonParser *parser = json_parser_new();
    if (!json_parser_load_from_data(parser, raw->str, raw->len, NULL)) {
        g_object_unref(parser);
        g_string_free(raw, TRUE);
        return;
    }

    JsonNode *root = json_parser_get_root(parser);
    JsonObject *robj = root ? json_node_get_object(root) : NULL;
    JsonArray *bdevs = robj ? json_object_get_array_member(robj, "blockdevices") : NULL;
    if (bdevs) {
        guint len = json_array_get_length(bdevs);
        for (guint i = 0; i < len && ctx->entry_count < 64; i++) {
            JsonObject *dev = json_array_get_object_element(bdevs, i);
            const char *name = json_object_has_member(dev, "name") ? json_object_get_string_member(dev, "name") : "";
            if (!name || g_str_has_prefix(name, "loop") || g_str_has_prefix(name, "zram")) continue;

            int parent_idx = ctx->entry_count;
            DiskEntry *d = &ctx->entries[ctx->entry_count++];
            memset(d, 0, sizeof(*d));
            g_strlcpy(d->name, name, sizeof(d->name));
            if (json_object_has_member(dev, "path") && !json_object_get_null_member(dev, "path"))
                g_strlcpy(d->path, json_object_get_string_member(dev, "path"), sizeof(d->path));
            if (json_object_has_member(dev, "model") && !json_object_get_null_member(dev, "model"))
                g_strlcpy(d->model, json_object_get_string_member(dev, "model"), sizeof(d->model));
            if (json_object_has_member(dev, "tran") && !json_object_get_null_member(dev, "tran"))
                g_strlcpy(d->tran, json_object_get_string_member(dev, "tran"), sizeof(d->tran));
            if (json_object_has_member(dev, "pttype") && !json_object_get_null_member(dev, "pttype"))
                g_strlcpy(d->pttype, json_object_get_string_member(dev, "pttype"), sizeof(d->pttype));
            if (json_object_has_member(dev, "size"))
                d->size_bytes = (guint64)json_object_get_int_member(dev, "size");
            gboolean rm = json_object_has_member(dev, "rm") ? json_object_get_boolean_member(dev, "rm") : FALSE;
            d->is_disk = TRUE;
            d->is_external = (rm || g_strcmp0(d->tran, "usb") == 0);
            d->disk_idx = parent_idx;

            if (json_object_has_member(dev, "children")) {
                JsonArray *kids = json_object_get_array_member(dev, "children");
                guint klen = kids ? json_array_get_length(kids) : 0;
                for (guint j = 0; j < klen && ctx->entry_count < 64; j++) {
                    JsonObject *part = json_array_get_object_element(kids, j);
                    DiskEntry *p = &ctx->entries[ctx->entry_count++];
                    memset(p, 0, sizeof(*p));
                    if (json_object_has_member(part, "name") && !json_object_get_null_member(part, "name"))
                        g_strlcpy(p->name, json_object_get_string_member(part, "name"), sizeof(p->name));
                    if (json_object_has_member(part, "path") && !json_object_get_null_member(part, "path"))
                        g_strlcpy(p->path, json_object_get_string_member(part, "path"), sizeof(p->path));
                    if (json_object_has_member(part, "fstype") && !json_object_get_null_member(part, "fstype"))
                        g_strlcpy(p->fstype, json_object_get_string_member(part, "fstype"), sizeof(p->fstype));
                    if (json_object_has_member(part, "label") && !json_object_get_null_member(part, "label"))
                        g_strlcpy(p->label, json_object_get_string_member(part, "label"), sizeof(p->label));
                    if (json_object_has_member(part, "mountpoint") && !json_object_get_null_member(part, "mountpoint"))
                        g_strlcpy(p->mountpoint, json_object_get_string_member(part, "mountpoint"), sizeof(p->mountpoint));
                    if (json_object_has_member(part, "uuid") && !json_object_get_null_member(part, "uuid"))
                        g_strlcpy(p->uuid, json_object_get_string_member(part, "uuid"), sizeof(p->uuid));
                    if (json_object_has_member(part, "size"))
                        p->size_bytes = (guint64)json_object_get_int_member(part, "size");
                    g_strlcpy(p->tran, d->tran, sizeof(p->tran));
                    g_strlcpy(p->pttype, d->pttype, sizeof(p->pttype));
                    g_strlcpy(p->model, d->model, sizeof(p->model));
                    p->is_disk = FALSE;
                    p->is_external = d->is_external;
                    p->disk_idx = parent_idx;

                    if (p->mountpoint[0]) {
                        struct statvfs sv;
                        if (statvfs(p->mountpoint, &sv) == 0) {
                            p->avail_bytes = (guint64)sv.f_bavail * sv.f_frsize;
                            guint64 total = (guint64)sv.f_blocks * sv.f_frsize;
                            p->used_bytes = total > p->avail_bytes ? (total - p->avail_bytes) : 0;
                        }
                    }
                }
            }
        }
    }
    g_object_unref(parser);
    g_string_free(raw, TRUE);
}

static void draw_drive_icon_48(GtkDrawingArea *area G_GNUC_UNUSED, cairo_t *cr,
                               int w G_GNUC_UNUSED, int h G_GNUC_UNUSED, gpointer data G_GNUC_UNUSED)
{
    cairo_pattern_t *pat = cairo_pattern_create_linear(6, 4, 6, 44);
    cairo_pattern_add_color_stop_rgb(pat, 0.0, 0.78, 0.80, 0.83);
    cairo_pattern_add_color_stop_rgb(pat, 0.75, 0.62, 0.64, 0.68);
    cairo_pattern_add_color_stop_rgb(pat, 1.0, 0.45, 0.47, 0.51);
    cairo_set_source(cr, pat);
    cairo_new_sub_path(cr);
    cairo_arc(cr, 12, 8, 4, M_PI, 1.5 * M_PI);
    cairo_arc(cr, 36, 8, 4, 1.5 * M_PI, 0);
    cairo_arc(cr, 36, 40, 4, 0, 0.5 * M_PI);
    cairo_arc(cr, 12, 40, 4, 0.5 * M_PI, M_PI);
    cairo_close_path(cr);
    cairo_fill(cr);
    cairo_pattern_destroy(pat);

    cairo_set_source_rgba(cr, 0.25, 0.26, 0.29, 0.9);
    cairo_rectangle(cr, 8, 37, 32, 6);
    cairo_fill(cr);

    cairo_set_source_rgb(cr, 0.14, 0.54, 1.0);
    cairo_arc(cr, 37, 37, 8.5, 0, 2 * M_PI);
    cairo_fill(cr);
    cairo_set_source_rgb(cr, 1.0, 1.0, 1.0);
    cairo_set_line_width(cr, 1.4);
    cairo_arc(cr, 37, 37, 4.0, 0, 2 * M_PI);
    cairo_stroke(cr);
}

static void draw_usage_bar(GtkDrawingArea *area G_GNUC_UNUSED, cairo_t *cr,
                           int width, int height, gpointer user_data)
{
    MacDiskCtx *ctx = (MacDiskCtx *)user_data;
    double r = 4.0;

    cairo_new_sub_path(cr);
    cairo_arc(cr, r, r, r, M_PI, 1.5 * M_PI);
    cairo_arc(cr, width - r, r, r, 1.5 * M_PI, 0);
    cairo_arc(cr, width - r, height - r, r, 0, 0.5 * M_PI);
    cairo_arc(cr, r, height - r, r, 0.5 * M_PI, M_PI);
    cairo_close_path(cr);
    cairo_clip(cr);

    cairo_set_source_rgba(cr, 0.16, 0.16, 0.18, 0.65);
    cairo_paint(cr);

    if (ctx->selected_idx >= 0 && ctx->selected_idx < ctx->entry_count) {
        DiskEntry *e = &ctx->entries[ctx->selected_idx];
        double total = e->size_bytes > 0 ? (double)e->size_bytes : 1.0;
        double used_frac = CLAMP((double)e->used_bytes / total, 0.0, 1.0);
        double other_frac = e->is_disk ? 0.0 : 0.18;
        if (used_frac + other_frac > 0.95) other_frac = MAX(0.0, 0.95 - used_frac);

        double used_w = width * used_frac;
        double other_w = width * other_frac;
        if (used_w > 0) {
            cairo_set_source_rgba(cr, 0.14, 0.54, 1.0, 0.67);
            cairo_rectangle(cr, 0, 0, used_w, height);
            cairo_fill(cr);
        }
        if (other_w > 0) {
            cairo_set_source_rgba(cr, 0.39, 0.39, 0.41, 0.67);
            cairo_rectangle(cr, used_w, 0, other_w, height);
            cairo_fill(cr);
        }
    }

    cairo_reset_clip(cr);
    cairo_set_source_rgba(cr, 1.0, 1.0, 1.0, 0.24);
    cairo_set_line_width(cr, 1.0);
    cairo_new_sub_path(cr);
    cairo_arc(cr, r, r, r, M_PI, 1.5 * M_PI);
    cairo_arc(cr, width - r, r, r, 1.5 * M_PI, 0);
    cairo_arc(cr, width - r, height - r, r, 0, 0.5 * M_PI);
    cairo_arc(cr, r, height - r, r, 0.5 * M_PI, M_PI);
    cairo_close_path(cr);
    cairo_stroke(cr);
}

typedef struct {
    char name[64];
    char fstype[32];
    double size_gb;
    double min_gb;
    gboolean is_existing;
    gboolean is_small;
} PartSlice;

typedef struct {
    MacDiskCtx *ctx;
    DiskEntry *disk;
    GtkWidget *dlg;
    GtkWidget *pie_area;
    GtkWidget *ent_name;
    GtkWidget *dd_fmt;
    GtkWidget *ent_size;
    GtkWidget *lbl_used_info;
    GtkWidget *btn_apply;
    double total_gb;
    PartSlice slices[16];
    int count;
    int selected;
    PartSlice orig_slices[16];
    int orig_count;
    int orig_selected;
    int dragging_edge;
    double drag_start_x;
    double drag_start_y;
    double cx, cy, rad;
    gboolean updating_fields;
} PartitionState;

static double part_display_weight(const PartSlice *s)
{
    if (s->is_small) return 0.032; /* visually visible thin wedge like macOS '*' */
    return MAX(0.04, s->size_gb);
}

static void part_compute_angles(PartitionState *ps, double out_start[16], double out_end[16])
{
    double sum_small = 0.0, sum_big = 0.0;
    for (int i = 0; i < ps->count; i++) {
        if (ps->slices[i].is_small) sum_small += 0.032;
        else sum_big += MAX(0.1, ps->slices[i].size_gb);
    }
    double rem_frac = MAX(0.1, 1.0 - sum_small);
    double cur = -M_PI / 2.0;
    for (int i = 0; i < ps->count; i++) {
        double frac = ps->slices[i].is_small
                          ? 0.032
                          : rem_frac * (MAX(0.1, ps->slices[i].size_gb) / (sum_big > 0 ? sum_big : 1.0));
        out_start[i] = cur;
        cur += frac * 2.0 * M_PI;
        out_end[i] = cur;
    }
}

static void part_sync_fields(PartitionState *ps)
{
    if (!ps || ps->selected < 0 || ps->selected >= ps->count) return;
    ps->updating_fields = TRUE;
    PartSlice *s = &ps->slices[ps->selected];
    gtk_editable_set_text(GTK_EDITABLE(ps->ent_name), s->name);
    char sbuf[32];
    snprintf(sbuf, sizeof(sbuf), "%.1f", s->size_gb);
    for (char *p = sbuf; *p; p++) if (*p == '.') *p = ',';
    gtk_editable_set_text(GTK_EDITABLE(ps->ent_size), sbuf);

    const char *fmts[] = {"ext4", "btrfs", "exFAT", "FAT32"};
    guint sel = 0;
    for (guint i = 0; i < 4; i++) {
        if (g_ascii_strcasecmp(s->fstype, fmts[i]) == 0) { sel = i; break; }
    }
    gtk_drop_down_set_selected(GTK_DROP_DOWN(ps->dd_fmt), sel);
    ps->updating_fields = FALSE;
}

static void draw_partition_pie(GtkDrawingArea *area G_GNUC_UNUSED, cairo_t *cr,
                               int width, int height, gpointer user_data)
{
    PartitionState *ps = (PartitionState *)user_data;
    double cx = width / 2.0;
    double cy = height / 2.0;
    double rad = MIN(width, height) / 2.0 - 10.0;
    ps->cx = cx;
    ps->cy = cy;
    ps->rad = rad;

    double a_start[16], a_end[16];
    part_compute_angles(ps, a_start, a_end);

    const double palette[6][3] = {
        {0.18, 0.56, 1.00},
        {0.22, 0.72, 0.94},
        {0.34, 0.48, 0.96},
        {0.18, 0.68, 0.76},
        {0.46, 0.44, 0.92},
        {0.24, 0.62, 0.88}
    };

    for (int i = 0; i < ps->count; i++) {
        PartSlice *s = &ps->slices[i];
        cairo_save(cr);
        cairo_move_to(cr, cx, cy);
        cairo_arc(cr, cx, cy, rad, a_start[i], a_end[i]);
        cairo_close_path(cr);

        if (s->is_small) {
            cairo_set_source_rgb(cr, 0.19, 0.19, 0.21);
        } else {
            const double *c = palette[i % 6];
            cairo_set_source_rgb(cr, c[0], c[1], c[2]);
        }
        cairo_fill_preserve(cr);
        cairo_clip(cr);

        if (s->is_existing && !s->is_small) {
            cairo_set_source_rgba(cr, 0.04, 0.22, 0.50, 0.34);
            cairo_set_line_width(cr, 2.0);
            for (double x = -rad * 2; x < rad * 2; x += 8.0) {
                cairo_move_to(cr, cx + x, cy - rad);
                cairo_line_to(cr, cx + x - rad, cy + rad);
            }
            cairo_stroke(cr);
        }
        cairo_restore(cr);

        double span = a_end[i] - a_start[i];
        double mid_a = (a_start[i] + a_end[i]) * 0.5;
        if (s->is_small) {
            cairo_select_font_face(cr, "Sans", CAIRO_FONT_SLANT_NORMAL, CAIRO_FONT_WEIGHT_BOLD);
            cairo_set_font_size(cr, 11.0);
            cairo_set_source_rgba(cr, 0.92, 0.92, 0.95, 0.95);
            double lx = cx + cos(mid_a) * (rad * 0.86);
            double ly = cy + sin(mid_a) * (rad * 0.86);
            cairo_move_to(cr, lx - 3.0, ly + 4.0);
            cairo_show_text(cr, "*");
        } else if (span > 0.38) {
            double lr = span > 3.5 ? rad * 0.45 : rad * 0.58;
            double lx = cx + cos(mid_a) * lr;
            double ly = cy + sin(mid_a) * lr;
            cairo_select_font_face(cr, "Sans", CAIRO_FONT_SLANT_NORMAL, CAIRO_FONT_WEIGHT_BOLD);
            cairo_set_font_size(cr, 10.5);
            cairo_set_source_rgb(cr, 1.0, 1.0, 1.0);
            cairo_text_extents_t ext;
            cairo_text_extents(cr, s->name, &ext);
            cairo_move_to(cr, lx - ext.width / 2.0, ly);
            cairo_show_text(cr, s->name);

            char sz[32];
            snprintf(sz, sizeof(sz), "%.0f ГБ", s->size_gb);
            cairo_select_font_face(cr, "Sans", CAIRO_FONT_SLANT_NORMAL, CAIRO_FONT_WEIGHT_NORMAL);
            cairo_set_font_size(cr, 9.5);
            cairo_text_extents(cr, sz, &ext);
            cairo_move_to(cr, lx - ext.width / 2.0, ly + 13.0);
            cairo_show_text(cr, sz);
        }
    }

    /* Sector dividers and selected highlight */
    for (int i = 0; i < ps->count; i++) {
        cairo_set_source_rgba(cr, 1.0, 1.0, 1.0, i == ps->selected ? 0.90 : 0.40);
        cairo_set_line_width(cr, i == ps->selected ? 2.0 : 1.2);
        cairo_move_to(cr, cx, cy);
        cairo_line_to(cr, cx + cos(a_start[i]) * rad, cy + sin(a_start[i]) * rad);
        cairo_stroke(cr);

        if (i == ps->selected) {
            cairo_set_source_rgba(cr, 1.0, 1.0, 1.0, 0.95);
            cairo_set_line_width(cr, 2.2);
            cairo_arc(cr, cx, cy, rad, a_start[i], a_end[i]);
            cairo_stroke(cr);
        }
    }

    /* Outer border */
    cairo_set_source_rgba(cr, 1.0, 1.0, 1.0, 0.30);
    cairo_set_line_width(cr, 1.5);
    cairo_arc(cr, cx, cy, rad, 0, 2 * M_PI);
    cairo_stroke(cr);

    /* Resize drag handles on boundaries between resizable slices */
    for (int i = 0; i < ps->count; i++) {
        int next = (i + 1) % ps->count;
        if (!ps->slices[i].is_small && !ps->slices[next].is_small && ps->count > 1) {
            double ang = a_end[i];
            double hx = cx + cos(ang) * rad;
            double hy = cy + sin(ang) * rad;
            cairo_set_source_rgb(cr, 1.0, 1.0, 1.0);
            cairo_arc(cr, hx, hy, 5.0, 0, 2 * M_PI);
            cairo_fill(cr);
            cairo_set_source_rgba(cr, 0.1, 0.1, 0.12, 0.85);
            cairo_set_line_width(cr, 1.2);
            cairo_arc(cr, hx, hy, 5.0, 0, 2 * M_PI);
            cairo_stroke(cr);
        }
    }
}

static void part_on_click(GtkGestureClick *gest G_GNUC_UNUSED, int n_press G_GNUC_UNUSED,
                          double x, double y, gpointer user_data)
{
    PartitionState *ps = (PartitionState *)user_data;
    double dx = x - ps->cx, dy = y - ps->cy;
    if (hypot(dx, dy) > ps->rad + 4.0) return;
    double ang = atan2(dy, dx);
    if (ang < -M_PI / 2.0) ang += 2.0 * M_PI;
    double a_start[16], a_end[16];
    part_compute_angles(ps, a_start, a_end);
    for (int i = 0; i < ps->count; i++) {
        if (ang >= a_start[i] && ang <= a_end[i]) {
            ps->selected = i;
            part_sync_fields(ps);
            gtk_widget_queue_draw(ps->pie_area);
            break;
        }
    }
}

static void part_on_drag_begin(GtkGestureDrag *gest G_GNUC_UNUSED, double x, double y, gpointer user_data)
{
    PartitionState *ps = (PartitionState *)user_data;
    ps->dragging_edge = -1;
    ps->drag_start_x = x;
    ps->drag_start_y = y;
    double a_start[16], a_end[16];
    part_compute_angles(ps, a_start, a_end);
    for (int i = 0; i < ps->count; i++) {
        int next = (i + 1) % ps->count;
        if (ps->slices[i].is_small || ps->slices[next].is_small || ps->count <= 1) continue;
        double hx = ps->cx + cos(a_end[i]) * ps->rad;
        double hy = ps->cy + sin(a_end[i]) * ps->rad;
        if (hypot(x - hx, y - hy) <= 18.0) {
            ps->dragging_edge = i;
            break;
        }
    }
}

static void part_on_drag_update(GtkGestureDrag *gest G_GNUC_UNUSED, double ox, double oy, gpointer user_data)
{
    PartitionState *ps = (PartitionState *)user_data;
    if (ps->dragging_edge < 0 || ps->dragging_edge >= ps->count) return;
    int i = ps->dragging_edge;
    int next = (i + 1) % ps->count;
    double x = ps->drag_start_x + ox;
    double y = ps->drag_start_y + oy;
    double ang = atan2(y - ps->cy, x - ps->cx);
    if (ang < -M_PI / 2.0) ang += 2.0 * M_PI;

    double a_start[16], a_end[16];
    part_compute_angles(ps, a_start, a_end);
    double span_pair = a_end[next] - a_start[i];
    if (next == 0) span_pair = (a_end[next] + 2.0 * M_PI) - a_start[i];
    if (span_pair <= 0.05) return;

    double rel = ang - a_start[i];
    if (rel < 0) rel += 2.0 * M_PI;
    double pair_gb = ps->slices[i].size_gb + ps->slices[next].size_gb;
    double frac = CLAMP(rel / span_pair, 0.08, 0.92);
    double new_a = MAX(ps->slices[i].min_gb, pair_gb * frac);
    double new_b = pair_gb - new_a;
    if (new_b < ps->slices[next].min_gb) {
        new_b = ps->slices[next].min_gb;
        new_a = pair_gb - new_b;
    }
    ps->slices[i].size_gb = new_a;
    ps->slices[next].size_gb = new_b;
    part_sync_fields(ps);
    gtk_widget_set_sensitive(ps->btn_apply, TRUE);
    gtk_widget_queue_draw(ps->pie_area);
}

static void part_on_drag_end(GtkGestureDrag *gest G_GNUC_UNUSED, double ox G_GNUC_UNUSED,
                             double oy G_GNUC_UNUSED, gpointer user_data)
{
    PartitionState *ps = (PartitionState *)user_data;
    ps->dragging_edge = -1;
}

static void part_on_add(GtkButton *btn G_GNUC_UNUSED, gpointer user_data)
{
    PartitionState *ps = (PartitionState *)user_data;
    if (ps->count >= 15) return;
    int idx = ps->selected;
    if (idx < 0 || idx >= ps->count || ps->slices[idx].is_small || ps->slices[idx].size_gb < 2.0) {
        for (int i = 0; i < ps->count; i++) {
            if (!ps->slices[i].is_small && ps->slices[i].size_gb >= 2.0) { idx = i; break; }
        }
    }
    if (idx < 0 || idx >= ps->count || ps->slices[idx].size_gb < 2.0) return;

    double half = ps->slices[idx].size_gb * 0.5;
    ps->slices[idx].size_gb = half;
    for (int i = ps->count; i > idx + 1; i--) {
        ps->slices[i] = ps->slices[i - 1];
    }
    PartSlice *ns = &ps->slices[idx + 1];
    memset(ns, 0, sizeof(*ns));
    snprintf(ns->name, sizeof(ns->name), du_tr("Новий том %d", "Новый том %d", "New Volume %d"), ps->count);
    g_strlcpy(ns->fstype, "ext4", sizeof(ns->fstype));
    ns->size_gb = half;
    ns->min_gb = 1.0;
    ns->is_existing = FALSE;
    ns->is_small = FALSE;
    ps->count++;
    ps->selected = idx + 1;
    part_sync_fields(ps);
    gtk_widget_set_sensitive(ps->btn_apply, TRUE);
    gtk_widget_queue_draw(ps->pie_area);
}

static void part_on_remove(GtkButton *btn G_GNUC_UNUSED, gpointer user_data)
{
    PartitionState *ps = (PartitionState *)user_data;
    if (ps->count <= 1 || ps->selected < 0 || ps->selected >= ps->count) return;
    if (ps->slices[ps->selected].is_small) return;
    int target = ps->selected > 0 && !ps->slices[ps->selected - 1].is_small
                     ? ps->selected - 1
                     : (ps->selected + 1 < ps->count ? ps->selected + 1 : -1);
    if (target < 0) return;
    ps->slices[target].size_gb += ps->slices[ps->selected].size_gb;
    for (int i = ps->selected; i < ps->count - 1; i++) {
        ps->slices[i] = ps->slices[i + 1];
    }
    ps->count--;
    ps->selected = target < ps->selected ? target : MAX(0, ps->selected - 1);
    part_sync_fields(ps);
    gtk_widget_set_sensitive(ps->btn_apply, TRUE);
    gtk_widget_queue_draw(ps->pie_area);
}

static void part_on_revert(GtkButton *btn G_GNUC_UNUSED, gpointer user_data)
{
    PartitionState *ps = (PartitionState *)user_data;
    ps->count = ps->orig_count;
    ps->selected = ps->orig_selected;
    memcpy(ps->slices, ps->orig_slices, sizeof(ps->slices));
    part_sync_fields(ps);
    gtk_widget_set_sensitive(ps->btn_apply, FALSE);
    gtk_widget_queue_draw(ps->pie_area);
}

static void part_on_name_changed(GtkEditable *ed, gpointer user_data)
{
    PartitionState *ps = (PartitionState *)user_data;
    if (ps->updating_fields || ps->selected < 0 || ps->selected >= ps->count) return;
    g_strlcpy(ps->slices[ps->selected].name, gtk_editable_get_text(ed), sizeof(ps->slices[ps->selected].name));
    gtk_widget_set_sensitive(ps->btn_apply, TRUE);
    gtk_widget_queue_draw(ps->pie_area);
}

static void part_on_size_changed(GtkEditable *ed, gpointer user_data)
{
    PartitionState *ps = (PartitionState *)user_data;
    if (ps->updating_fields || ps->selected < 0 || ps->selected >= ps->count || ps->count <= 1) return;
    char tmp[32];
    g_strlcpy(tmp, gtk_editable_get_text(ed), sizeof(tmp));
    for (char *p = tmp; *p; p++) if (*p == ',') *p = '.';
    double v = g_ascii_strtod(tmp, NULL);
    if (v <= 0.5) return;
    int i = ps->selected;
    int nb = (i + 1 < ps->count && !ps->slices[i + 1].is_small) ? i + 1 : (i > 0 && !ps->slices[i - 1].is_small ? i - 1 : -1);
    if (nb < 0) return;
    double pair_gb = ps->slices[i].size_gb + ps->slices[nb].size_gb;
    double clamped = CLAMP(v, ps->slices[i].min_gb, pair_gb - ps->slices[nb].min_gb);
    ps->slices[i].size_gb = clamped;
    ps->slices[nb].size_gb = pair_gb - clamped;
    gtk_widget_set_sensitive(ps->btn_apply, TRUE);
    gtk_widget_queue_draw(ps->pie_area);
}

static void refresh_details(MacDiskCtx *ctx)
{
    if (!ctx || !ctx->title_lbl || ctx->selected_idx < 0 || ctx->selected_idx >= ctx->entry_count) return;
    DiskEntry *e = &ctx->entries[ctx->selected_idx];

    const char *disp_name = e->label[0] ? e->label : (e->model[0] ? e->model : e->name);
    gtk_label_set_text(GTK_LABEL(ctx->title_lbl), disp_name);

    char sub[192];
    if (e->is_disk) {
        snprintf(sub, sizeof(sub), du_tr("Фізичний диск · %s", "Физический диск · %s", "Physical Disk · %s"), e->pttype[0] ? e->pttype : "GPT");
    } else {
        snprintf(sub, sizeof(sub), du_tr("Том %s · %s", "Том %s · %s", "Volume %s · %s"), e->fstype[0] ? e->fstype : "data",
                 e->mountpoint[0] ? du_tr("Підключено", "Подключено", "Mounted") : du_tr("Не підключено", "Не подключено", "Not Mounted"));
    }
    gtk_label_set_text(GTK_LABEL(ctx->subtitle_lbl), sub);
    gtk_label_set_text(GTK_LABEL(ctx->os_lbl), e->path);

    char cap_s[64], used_s[64], avail_s[64];
    format_size(e->size_bytes, cap_s, sizeof(cap_s));
    format_size(e->used_bytes, used_s, sizeof(used_s));
    format_size(e->avail_bytes > 0 ? e->avail_bytes : (e->size_bytes > e->used_bytes ? e->size_bytes - e->used_bytes : 0), avail_s, sizeof(avail_s));

    gtk_label_set_text(GTK_LABEL(ctx->cap_box_lbl), cap_s);
    gtk_label_set_text(GTK_LABEL(ctx->leg_used_val), used_s);
    gtk_label_set_text(GTK_LABEL(ctx->leg_other_val), "0 Б");
    gtk_label_set_text(GTK_LABEL(ctx->leg_free_val), avail_s);

    gtk_label_set_text(GTK_LABEL(ctx->kv_mount), e->mountpoint[0] ? e->mountpoint : "—");
    gtk_label_set_text(GTK_LABEL(ctx->kv_cap), cap_s);
    gtk_label_set_text(GTK_LABEL(ctx->kv_avail), avail_s);
    gtk_label_set_text(GTK_LABEL(ctx->kv_used), used_s);
    gtk_label_set_text(GTK_LABEL(ctx->kv_label), e->label[0] ? e->label : (e->model[0] ? e->model : "—"));
    gtk_label_set_text(GTK_LABEL(ctx->kv_type), e->is_disk ? du_tr("Пристрій зберігання", "Устройство хранения", "Storage Device") : (e->fstype[0] ? e->fstype : "—"));
    gtk_label_set_text(GTK_LABEL(ctx->kv_owners), e->mountpoint[0] ? du_tr("Увімкнено", "Включено", "Enabled") : du_tr("Вимкнено", "Выключено", "Disabled"));
    gtk_label_set_text(GTK_LABEL(ctx->kv_conn), e->tran[0] ? e->tran : "PCIe / NVMe");
    gtk_label_set_text(GTK_LABEL(ctx->kv_dev), e->name);
    gtk_label_set_text(GTK_LABEL(ctx->kv_uuid), e->uuid[0] ? e->uuid : "—");

    if (ctx->btn_mount_lbl) {
        gtk_label_set_text(GTK_LABEL(ctx->btn_mount_lbl), e->mountpoint[0] ? du_tr("Відключити", "Отключить", "Unmount") : du_tr("Підключити", "Подключить", "Mount"));
    }
    gtk_widget_queue_draw(ctx->usage_bar);
}

static void on_sidebar_row_selected(GtkListBox *box G_GNUC_UNUSED, GtkListBoxRow *row, gpointer user_data)
{
    MacDiskCtx *ctx = (MacDiskCtx *)user_data;
    if (!row) return;
    int idx = GPOINTER_TO_INT(g_object_get_data(G_OBJECT(row), "disk_idx"));
    ctx->selected_idx = idx;
    refresh_details(ctx);
}

static DiskEntry *get_selected_entry(MacDiskCtx *ctx)
{
    if (!ctx || ctx->selected_idx < 0 || ctx->selected_idx >= ctx->entry_count) return NULL;
    return &ctx->entries[ctx->selected_idx];
}

static gboolean is_system_protected(const DiskEntry *e)
{
    if (!e) return TRUE;
    if (g_strcmp0(e->mountpoint, "/") == 0 ||
        g_str_has_prefix(e->mountpoint, "/boot") ||
        g_strcmp0(e->mountpoint, "/home") == 0) {
        return TRUE;
    }
    return FALSE;
}

static void populate_sidebar(MacDiskCtx *ctx)
{
    if (!ctx || !ctx->sidebar_list) return;
    GtkWidget *child;
    while ((child = gtk_widget_get_first_child(ctx->sidebar_list)) != NULL) {
        gtk_list_box_remove(GTK_LIST_BOX(ctx->sidebar_list), child);
    }

    gboolean added_int = FALSE, added_ext = FALSE;
    for (int i = 0; i < ctx->entry_count; i++) {
        DiskEntry *e = &ctx->entries[i];
        if (!e->is_external && !added_int) {
            added_int = TRUE;
            GtkWidget *h = gtk_label_new(du_tr("Внутрішні", "Внутренние", "Internal"));
            gtk_widget_set_halign(h, GTK_ALIGN_START);
            gtk_widget_add_css_class(h, "mac-du-sb-header");
            GtkWidget *hr = gtk_list_box_row_new();
            gtk_list_box_row_set_selectable(GTK_LIST_BOX_ROW(hr), FALSE);
            gtk_list_box_row_set_activatable(GTK_LIST_BOX_ROW(hr), FALSE);
            gtk_list_box_row_set_child(GTK_LIST_BOX_ROW(hr), h);
            gtk_list_box_append(GTK_LIST_BOX(ctx->sidebar_list), hr);
        } else if (e->is_external && !added_ext) {
            added_ext = TRUE;
            GtkWidget *h = gtk_label_new(du_tr("Зовнішні", "Внешние", "External"));
            gtk_widget_set_halign(h, GTK_ALIGN_START);
            gtk_widget_add_css_class(h, "mac-du-sb-header");
            GtkWidget *hr = gtk_list_box_row_new();
            gtk_list_box_row_set_selectable(GTK_LIST_BOX_ROW(hr), FALSE);
            gtk_list_box_row_set_activatable(GTK_LIST_BOX_ROW(hr), FALSE);
            gtk_list_box_row_set_child(GTK_LIST_BOX_ROW(hr), h);
            gtk_list_box_append(GTK_LIST_BOX(ctx->sidebar_list), hr);
        }

        GtkWidget *row = gtk_list_box_row_new();
        g_object_set_data(G_OBJECT(row), "disk_idx", GINT_TO_POINTER(i));
        GtkWidget *rbox = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 5);
        if (e->is_disk) {
            GtkWidget *chev = gtk_image_new_from_icon_name("pan-down-symbolic");
            gtk_image_set_pixel_size(GTK_IMAGE(chev), 10);
            gtk_widget_add_css_class(chev, "mac-du-sb-chev");
            gtk_box_append(GTK_BOX(rbox), chev);
        } else {
            gtk_widget_set_margin_start(rbox, 24);
        }
        GtkWidget *ico = gtk_image_new_from_icon_name(e->is_disk ? "drive-harddisk-symbolic" : "drive-multidisk-symbolic");
        gtk_image_set_pixel_size(GTK_IMAGE(ico), 13);
        const char *lbl_txt = e->label[0] ? e->label : (e->model[0] && e->is_disk ? e->model : e->name);
        GtkWidget *lbl = gtk_label_new(lbl_txt);
        gtk_label_set_ellipsize(GTK_LABEL(lbl), PANGO_ELLIPSIZE_END);
        gtk_box_append(GTK_BOX(rbox), ico);
        gtk_box_append(GTK_BOX(rbox), lbl);
        gtk_list_box_row_set_child(GTK_LIST_BOX_ROW(row), rbox);
        gtk_list_box_append(GTK_LIST_BOX(ctx->sidebar_list), row);
    }

    if (ctx->selected_idx >= ctx->entry_count) ctx->selected_idx = ctx->entry_count > 0 ? 0 : -1;
    for (GtkWidget *r = gtk_widget_get_first_child(ctx->sidebar_list); r != NULL; r = gtk_widget_get_next_sibling(r)) {
        if (GPOINTER_TO_INT(g_object_get_data(G_OBJECT(r), "disk_idx")) == ctx->selected_idx &&
            gtk_list_box_row_get_selectable(GTK_LIST_BOX_ROW(r))) {
            gtk_list_box_select_row(GTK_LIST_BOX(ctx->sidebar_list), GTK_LIST_BOX_ROW(r));
            break;
        }
    }
}

static gboolean reload_disks_idle(gpointer user_data)
{
    MacDiskCtx *ctx = (MacDiskCtx *)user_data;
    char prev_path[96] = {0};
    DiskEntry *cur = get_selected_entry(ctx);
    if (cur) g_strlcpy(prev_path, cur->path, sizeof(prev_path));

    load_system_disks(ctx);
    if (prev_path[0]) {
        for (int i = 0; i < ctx->entry_count; i++) {
            if (g_strcmp0(ctx->entries[i].path, prev_path) == 0) {
                ctx->selected_idx = i;
                break;
            }
        }
    }
    populate_sidebar(ctx);
    refresh_details(ctx);
    return G_SOURCE_REMOVE;
}

static GtkWidget *make_sheet_dialog(MacDiskCtx *ctx, int w, int h, const char *title, const char *sub, GtkWidget **out_vbox)
{
    GtkWidget *dlg = gtk_window_new();
    gtk_window_set_transient_for(GTK_WINDOW(dlg), GTK_WINDOW(ctx->window));
    gtk_window_set_modal(GTK_WINDOW(dlg), TRUE);
    gtk_window_set_decorated(GTK_WINDOW(dlg), FALSE);
    gtk_window_set_default_size(GTK_WINDOW(dlg), w + 8, h > 0 ? h + 8 : -1);
    gtk_widget_add_css_class(dlg, "mac-du-sheet");

    GtkWidget *card = gtk_box_new(GTK_ORIENTATION_VERTICAL, 0);
    gtk_widget_add_css_class(card, "mac-du-sheet-card");
    gtk_widget_set_hexpand(card, TRUE);
    gtk_widget_set_vexpand(card, FALSE);
    gtk_window_set_child(GTK_WINDOW(dlg), card);

    GtkWidget *vbox = gtk_box_new(GTK_ORIENTATION_VERTICAL, 12);
    gtk_widget_set_margin_start(vbox, 20);
    gtk_widget_set_margin_end(vbox, 20);
    gtk_widget_set_margin_top(vbox, 16);
    gtk_widget_set_margin_bottom(vbox, 14);
    gtk_widget_set_hexpand(vbox, TRUE);
    gtk_widget_set_vexpand(vbox, FALSE);
    gtk_box_append(GTK_BOX(card), vbox);

    GtkWidget *top = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 14);
    GtkWidget *ico = gtk_drawing_area_new();
    gtk_widget_set_size_request(ico, 48, 48);
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(ico), draw_drive_icon_48, NULL, NULL);
    gtk_box_append(GTK_BOX(top), ico);

    GtkWidget *tbox = gtk_box_new(GTK_ORIENTATION_VERTICAL, 4);
    GtkWidget *t1 = gtk_label_new(title);
    gtk_widget_set_halign(t1, GTK_ALIGN_START);
    gtk_widget_add_css_class(t1, "mac-du-sheet-title");
    GtkWidget *t2 = gtk_label_new(sub);
    gtk_label_set_wrap(GTK_LABEL(t2), TRUE);
    gtk_widget_set_halign(t2, GTK_ALIGN_START);
    gtk_widget_add_css_class(t2, "mac-du-sheet-sub");
    gtk_box_append(GTK_BOX(tbox), t1);
    gtk_box_append(GTK_BOX(tbox), t2);
    gtk_box_append(GTK_BOX(top), tbox);
    gtk_box_append(GTK_BOX(vbox), top);

    *out_vbox = vbox;
    return dlg;
}

static void show_info_sheet(MacDiskCtx *ctx, const char *title, const char *body)
{
    GtkWidget *vbox = NULL;
    GtkWidget *dlg = make_sheet_dialog(ctx, 430, -1, title, body, &vbox);
    GtkWidget *bot = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
    GtkWidget *sp = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
    gtk_widget_set_hexpand(sp, TRUE);
    GtkWidget *ok = gtk_button_new_with_label("OK");
    gtk_widget_add_css_class(ok, "mac-du-btn-orange");
    g_signal_connect_swapped(ok, "clicked", G_CALLBACK(gtk_window_destroy), dlg);
    gtk_box_append(GTK_BOX(bot), sp);
    gtk_box_append(GTK_BOX(bot), ok);
    gtk_box_append(GTK_BOX(vbox), bot);
    gtk_window_present(GTK_WINDOW(dlg));
}

static void on_toggle_sidebar(GtkButton *btn G_GNUC_UNUSED, gpointer user_data)
{
    MacDiskCtx *ctx = (MacDiskCtx *)user_data;
    ctx->show_sidebar = !ctx->show_sidebar;
    gtk_revealer_set_reveal_child(GTK_REVEALER(ctx->sidebar_revealer), ctx->show_sidebar);
    if (ctx->right_wc) {
        gtk_widget_set_visible(ctx->right_wc, !ctx->show_sidebar);
    }
}

static gboolean read_udisks_key(const char *text, const char *key, char *out, size_t out_len)
{
    if (!text || !key || !out || out_len == 0) return FALSE;
    out[0] = '\0';
    size_t klen = strlen(key);
    const char *p = text;
    while ((p = strstr(p, key)) != NULL) {
        if ((p == text || p[-1] == ' ' || p[-1] == '\t' || p[-1] == '\n') && p[klen] == ':') {
            const char *val = p + klen + 1;
            while (*val == ' ' || *val == '\t') val++;
            const char *eol = strchr(val, '\n');
            size_t len = eol ? (size_t)(eol - val) : strlen(val);
            while (len > 0 && (val[len - 1] == '\r' || val[len - 1] == ' ')) len--;
            if (len >= 2 && val[0] == '\'' && val[len - 1] == '\'') {
                val++;
                len -= 2;
            }
            if (len >= out_len) len = out_len - 1;
            memcpy(out, val, len);
            out[len] = '\0';
            return TRUE;
        }
        p += klen;
    }
    return FALSE;
}

static gboolean query_drive_smart_summary(const char *block_path, char *out, size_t out_len)
{
    if (!block_path || !block_path[0] || !out || out_len == 0) return FALSE;
    out[0] = '\0';

    char *qpath = g_shell_quote(block_path);
    char cmd_blk[512];
    snprintf(cmd_blk, sizeof(cmd_blk), "udisksctl info -b %s 2>/dev/null", qpath);
    g_free(qpath);

    char blk_buf[4096] = {0};
    FILE *fp = popen(cmd_blk, "r");
    if (fp) {
        size_t n = fread(blk_buf, 1, sizeof(blk_buf) - 1, fp);
        blk_buf[n] = '\0';
        pclose(fp);
    }

    char drive_obj[256] = {0};
    if (!read_udisks_key(blk_buf, "Drive", drive_obj, sizeof(drive_obj)) || !drive_obj[0]) {
        snprintf(out, out_len, du_tr("Стан S.M.A.R.T.: недоступний (немає об'єкта UDisks2 Drive).", "Состояние S.M.A.R.T.: недоступно (нет объекта UDisks2 Drive).", "S.M.A.R.T. status: unavailable (no UDisks2 Drive object)."));
        return FALSE;
    }
    const char *drive_id = strrchr(drive_obj, '/');
    drive_id = drive_id ? drive_id + 1 : drive_obj;
    if (!drive_id[0] || g_strcmp0(drive_id, "/") == 0) {
        snprintf(out, out_len, du_tr("Стан S.M.A.R.T.: недоступний для віртуального пристрою.", "Состояние S.M.A.R.T.: недоступно для виртуального устройства.", "S.M.A.R.T. status: unavailable for virtual device."));
        return FALSE;
    }

    char *qdrv = g_shell_quote(drive_id);
    char cmd_drv[512];
    snprintf(cmd_drv, sizeof(cmd_drv), "udisksctl info -d %s 2>/dev/null", qdrv);
    g_free(qdrv);

    char drv_buf[8192] = {0};
    fp = popen(cmd_drv, "r");
    if (fp) {
        size_t n = fread(drv_buf, 1, sizeof(drv_buf) - 1, fp);
        drv_buf[n] = '\0';
        pclose(fp);
    }

    gboolean is_nvme = strstr(drv_buf, "org.freedesktop.UDisks2.NVMe.Controller:") != NULL;
    gboolean is_ata = strstr(drv_buf, "org.freedesktop.UDisks2.Drive.Ata:") != NULL;
    char serial[96] = {0}, rev[64] = {0}, temp_s[32] = {0}, hours_s[32] = {0}, sec_s[32] = {0};
    read_udisks_key(drv_buf, "Serial", serial, sizeof(serial));
    read_udisks_key(drv_buf, "Revision", rev, sizeof(rev));
    read_udisks_key(drv_buf, "SmartTemperature", temp_s, sizeof(temp_s));

    int temp_c = -1;
    if (temp_s[0]) {
        double tv = g_ascii_strtod(temp_s, NULL);
        if (tv > 150.0) tv -= 273.15;
        if (tv > 0.0 && tv < 150.0) temp_c = (int)(tv + 0.5);
    }

    if (is_nvme) {
        char warn[128] = {0}, selftest[64] = {0};
        read_udisks_key(drv_buf, "SmartCriticalWarning", warn, sizeof(warn));
        read_udisks_key(drv_buf, "SmartSelftestStatus", selftest, sizeof(selftest));
        read_udisks_key(drv_buf, "SmartPowerOnHours", hours_s, sizeof(hours_s));

        const char *health = warn[0] ? du_tr("Увага (критичне попередження NVMe)", "Внимание (критическое предупреждение NVMe)", "Warning (NVMe critical warning)")
            : (g_strcmp0(selftest, "success") == 0 ? du_tr("Норма (NVMe SMART OK)", "Норма (NVMe SMART OK)", "Healthy (NVMe SMART OK)") : du_tr("Підключено (NVMe SMART)", "Подключено (NVMe SMART)", "Connected (NVMe SMART)"));
        char temp_line[48] = "—";
        if (temp_c >= 0) snprintf(temp_line, sizeof(temp_line), "%d °C", temp_c);
        snprintf(out, out_len,
                 du_tr("Стан S.M.A.R.T.: %s\nТемпература: %s\nНапрацювання: %s год\nСерійний номер: %s | Прошивка: %s", "Состояние S.M.A.R.T.: %s\nТемпература: %s\nНаработка: %s ч\nСерийный номер: %s | Прошивка: %s", "S.M.A.R.T. status: %s\nTemperature: %s\nPower-on hours: %s h\nSerial: %s | Firmware: %s"),
                 health, temp_line, hours_s[0] ? hours_s : "—",
                 serial[0] ? serial : "—", rev[0] ? rev : "—");
        return TRUE;
    }

    if (is_ata) {
        char enabled[16] = {0}, failing[16] = {0}, bad_attrs[16] = {0};
        read_udisks_key(drv_buf, "SmartEnabled", enabled, sizeof(enabled));
        read_udisks_key(drv_buf, "SmartFailing", failing, sizeof(failing));
        read_udisks_key(drv_buf, "SmartNumAttributesFailing", bad_attrs, sizeof(bad_attrs));
        read_udisks_key(drv_buf, "SmartPowerOnSeconds", sec_s, sizeof(sec_s));

        if (g_strcmp0(enabled, "true") != 0) {
            snprintf(out, out_len, du_tr("Стан S.M.A.R.T.: вимкнено на контролері диска.\nСерійний номер: %s", "Состояние S.M.A.R.T.: отключено на контроллере диска.\nСерийный номер: %s", "S.M.A.R.T. status: disabled on disk controller.\nSerial: %s"),
                     serial[0] ? serial : "—");
            return FALSE;
        }
        long hours = sec_s[0] ? atol(sec_s) / 3600 : -1;
        char hours_line[32] = "—";
        if (hours >= 0) snprintf(hours_line, sizeof(hours_line), du_tr("%ld год", "%ld ч", "%ld h"), hours);
        char temp_line[48] = "—";
        if (temp_c >= 0) snprintf(temp_line, sizeof(temp_line), "%d °C", temp_c);
        const char *health = (g_strcmp0(failing, "true") == 0)
            ? du_tr("Попередження: виявлено збій S.M.A.R.T.", "Предупреждение: обнаружен сбой S.M.A.R.T.", "Warning: S.M.A.R.T. failure detected")
            : du_tr("Норма (ATA SMART OK)", "Норма (ATA SMART OK)", "Healthy (ATA SMART OK)");
        snprintf(out, out_len,
                 du_tr("Стан S.M.A.R.T.: %s\nТемпература: %s\nНапрацювання: %s | Пошкоджених атрибутів: %s\nСерійний номер: %s | Прошивка: %s", "Состояние S.M.A.R.T.: %s\nТемпература: %s\nНаработка: %s | Повреждённых атрибутов: %s\nСерийный номер: %s | Прошивка: %s", "S.M.A.R.T. status: %s\nTemperature: %s\nPower-on hours: %s | Failing attributes: %s\nSerial: %s | Firmware: %s"),
                 health, temp_line, hours_line, bad_attrs[0] ? bad_attrs : "0",
                 serial[0] ? serial : "—", rev[0] ? rev : "—");
        return TRUE;
    }

    snprintf(out, out_len, du_tr("Стан S.M.A.R.T.: не підтримується цим накопичувачем (напр. USB / SD).\nСерійний номер: %s", "Состояние S.M.A.R.T.: не поддерживается этим накопителем (напр. USB / SD).\nСерийный номер: %s", "S.M.A.R.T. status: not supported by this drive (e.g. USB / SD).\nSerial: %s"),
             serial[0] ? serial : "—");
    return FALSE;
}

static void on_first_aid_fsck_done(GObject *source, GAsyncResult *res, gpointer user_data)
{
    GtkWidget *dlg = GTK_WIDGET(user_data);
    if (!GTK_IS_WIDGET(dlg)) return;
    GtkWidget *status_lbl = GTK_WIDGET(g_object_get_data(G_OBJECT(dlg), "status_lbl"));
    GSubprocess *proc = G_SUBPROCESS(source);
    GError *err = NULL;
    char *stdout_buf = NULL;
    char *stderr_buf = NULL;
    gboolean ok = g_subprocess_communicate_utf8_finish(proc, res, &stdout_buf, &stderr_buf, &err);

    char msg[1024];
    if (err) {
        snprintf(msg, sizeof(msg), du_tr("Помилка запуску перевірки: %s", "Ошибка запуска проверки: %s", "Failed to start check: %s"), err->message);
        g_error_free(err);
    } else if (!ok || !g_subprocess_get_successful(proc)) {
        int code = g_subprocess_get_if_exited(proc) ? g_subprocess_get_exit_status(proc) : -1;
        if (code == 126 || code == 127) {
            snprintf(msg, sizeof(msg), du_tr("Перевірку скасовано користувачем або pkexec недоступний.", "Проверка отменена пользователем или pkexec недоступен.", "Check cancelled by user or pkexec unavailable."));
        } else {
            const char *detail = (stdout_buf && stdout_buf[0]) ? stdout_buf : (stderr_buf && stderr_buf[0] ? stderr_buf : "Без деталей.");
            snprintf(msg, sizeof(msg), du_tr("fsck -n (код %d):\n%.700s", "fsck -n (код %d):\n%.700s", "fsck -n (exit %d):\n%.700s"), code, detail);
        }
    } else {
        const char *detail = (stdout_buf && stdout_buf[0]) ? stdout_buf : du_tr("fsck -n повернув код 0.", "fsck -n вернул код 0.", "fsck -n returned code 0.");
        snprintf(msg, sizeof(msg), du_tr("Перевірку fsck -n (лише читання) виконано (код 0):\n%.700s", "Проверка fsck -n (только чтение) выполнена (код 0):\n%.700s", "fsck -n (read-only) check completed (code 0):\n%.700s"), detail);
    }
    if (GTK_IS_LABEL(status_lbl))
        gtk_label_set_text(GTK_LABEL(status_lbl), msg);
    g_free(stdout_buf);
    g_free(stderr_buf);
}

static void on_first_aid_run(GtkButton *btn, gpointer user_data)
{
    GtkWidget *dlg = GTK_WIDGET(user_data);
    MacDiskCtx *ctx = (MacDiskCtx *)g_object_get_data(G_OBJECT(dlg), "ctx");
    GtkWidget *status_lbl = GTK_WIDGET(g_object_get_data(G_OBJECT(dlg), "status_lbl"));
    DiskEntry *e = get_selected_entry(ctx);
    if (!e) return;

    gtk_widget_set_sensitive(GTK_WIDGET(btn), FALSE);
    if (e->is_disk) {
        char smart[768] = {0};
        query_drive_smart_summary(e->path, smart, sizeof(smart));
        char msg[1024];
        snprintf(msg, sizeof(msg), du_tr("Діагностика диска «%s» (%s):\n%s", "Диагностика диска «%s» (%s):\n%s", "Disk diagnostics «%s» (%s):\n%s"), e->name, e->path, smart);
        gtk_label_set_text(GTK_LABEL(status_lbl), msg);
        return;
    }

    if (!e->mountpoint[0]) {
        gtk_label_set_text(GTK_LABEL(status_lbl), du_tr("Виконується перевірка fsck -n (лише читання)...", "Выполняется проверка fsck -n (только чтение)...", "Running fsck -n (read-only) check..."));
        GError *err = NULL;
        GSubprocess *proc = g_subprocess_new(
            G_SUBPROCESS_FLAGS_STDOUT_PIPE | G_SUBPROCESS_FLAGS_STDERR_PIPE,
            &err, "pkexec", "fsck", "-n", e->path, NULL);
        if (!proc) {
            char msg[512];
            snprintf(msg, sizeof(msg), du_tr("Не вдалося запустити fsck -n: %s", "Не удалось запустить fsck -n: %s", "Failed to start fsck -n: %s"), err ? err->message : du_tr("невідома помилка", "неизвестная ошибка", "unknown error"));
            if (err) g_error_free(err);
            gtk_label_set_text(GTK_LABEL(status_lbl), msg);
            return;
        }
        g_subprocess_communicate_utf8_async(proc, NULL, NULL, on_first_aid_fsck_done, dlg);
        g_object_unref(proc);
        return;
    }

    // Mounted partition: read real kernel error counter (ext4) or btrfs device stats without unmounting
    char err_path[256];
    snprintf(err_path, sizeof(err_path), "/sys/fs/ext4/%s/errors_count", e->name);
    char ext4_errs[64] = {0};
    if (g_file_test(err_path, G_FILE_TEST_EXISTS)) {
        FILE *efp = fopen(err_path, "r");
        if (efp) {
            if (fgets(ext4_errs, sizeof(ext4_errs), efp)) g_strstrip(ext4_errs);
            fclose(efp);
        }
    }

    char *qpath = g_shell_quote(e->path);
    char cmd[256];
    snprintf(cmd, sizeof(cmd), "lsblk -n -o NAME,FSTYPE,SIZE,MOUNTPOINT,FSUSE%% %s 2>&1", qpath);
    g_free(qpath);
    char out[512] = {0};
    FILE *fp = popen(cmd, "r");
    if (fp) {
        size_t n = fread(out, 1, sizeof(out) - 1, fp);
        out[n] = '\0';
        pclose(fp);
    }
    g_strstrip(out);

    char msg[896];
    if (ext4_errs[0]) {
        snprintf(msg, sizeof(msg),
                 "Змонтований том «%s» (%s):\nЗафіксованих помилок ext4 у ядрі: %s\n(Для повного fsck том потрібно спершу відключити)\n%s",
                 e->name, e->mountpoint, ext4_errs, out[0] ? out : "");
    } else {
        snprintf(msg, sizeof(msg),
                 du_tr("Змонтований том «%s» (%s):\nДля запуску fsck том потрібно відключити (розмонтувати).\n%s", "Смонтированный том «%s» (%s):\nДля запуска fsck том нужно отключить (размонтировать).\n%s", "Mounted volume «%s» (%s):\nUnmount the volume before running fsck.\n%s"),
                 e->name, e->mountpoint, out[0] ? out : du_tr("Немає даних.", "Нет данных.", "No data."));
    }
    gtk_label_set_text(GTK_LABEL(status_lbl), msg);
}

static void on_first_aid_clicked(GtkButton *btn G_GNUC_UNUSED, gpointer user_data)
{
    MacDiskCtx *ctx = (MacDiskCtx *)user_data;
    DiskEntry *e = get_selected_entry(ctx);
    char title[192], sub[256];
    snprintf(title, sizeof(title), du_tr("Запустити «Першу допомогу» на «%s»?", "Запустить «Первую помощь» для «%s»?", "Run First Aid on «%s»?"),
             e ? (e->label[0] ? e->label : (e->model[0] && e->is_disk ? e->model : e->name)) : du_tr("Диск", "Диск", "Disk"));
    snprintf(sub, sizeof(sub), du_tr("Перевірить том %s на наявність помилок файлової системи та структури.", "Проверит том %s на наличие ошибок файловой системы и структуры.", "Checks volume %s for filesystem and structure errors."),
             e && e->path[0] ? e->path : "");

    GtkWidget *vbox = NULL;
    GtkWidget *dlg = make_sheet_dialog(ctx, 460, -1, title, sub, &vbox);
    GtkWidget *status_lbl = gtk_label_new(du_tr("Готово до перевірки.", "Готово к проверке.", "Ready to check."));
    gtk_label_set_wrap(GTK_LABEL(status_lbl), TRUE);
    gtk_widget_set_halign(status_lbl, GTK_ALIGN_START);
    gtk_widget_add_css_class(status_lbl, "mac-du-sheet-sub");
    gtk_box_append(GTK_BOX(vbox), status_lbl);

    g_object_set_data(G_OBJECT(dlg), "ctx", ctx);
    g_object_set_data(G_OBJECT(dlg), "status_lbl", status_lbl);

    GtkWidget *bot = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
    GtkWidget *sp = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
    gtk_widget_set_hexpand(sp, TRUE);
    GtkWidget *b_cancel = gtk_button_new_with_label(du_tr("Закрити", "Закрыть", "Close"));
    GtkWidget *b_run = gtk_button_new_with_label(du_tr("Запустити", "Запустить", "Run"));
    gtk_widget_add_css_class(b_run, "mac-du-btn-orange");
    g_signal_connect_swapped(b_cancel, "clicked", G_CALLBACK(gtk_window_destroy), dlg);
    g_signal_connect(b_run, "clicked", G_CALLBACK(on_first_aid_run), dlg);
    gtk_box_append(GTK_BOX(bot), sp);
    gtk_box_append(GTK_BOX(bot), b_cancel);
    gtk_box_append(GTK_BOX(bot), b_run);
    gtk_box_append(GTK_BOX(vbox), bot);
    gtk_window_present(GTK_WINDOW(dlg));
}

static void on_priv_cmd_done(GObject *source, GAsyncResult *res, gpointer user_data)
{
    MacDiskCtx *ctx = (MacDiskCtx *)user_data;
    GSubprocess *proc = G_SUBPROCESS(source);
    GError *err = NULL;
    char *stdout_buf = NULL;
    char *stderr_buf = NULL;
    gboolean ok = g_subprocess_communicate_utf8_finish(proc, res, &stdout_buf, &stderr_buf, &err);
    if (!ok || !g_subprocess_get_successful(proc)) {
        const char *msg = (stderr_buf && stderr_buf[0]) ? stderr_buf : (err ? err->message : du_tr("Операцію скасовано або не вдалося виконати.", "Операция отменена или не выполнена.", "Operation cancelled or failed."));
        show_info_sheet(ctx, du_tr("Операція не виконана", "Операция не выполнена", "Operation Failed"), msg);
    }
    g_free(stdout_buf);
    g_free(stderr_buf);
    if (err) g_error_free(err);
    g_object_unref(proc);
    reload_disks_idle(ctx);
}

static void run_priv_shell(MacDiskCtx *ctx, const char *shell_script)
{
    GError *err = NULL;
    const char *argv[] = {"pkexec", "sh", "-c", shell_script, NULL};
    GSubprocess *proc = g_subprocess_newv(argv, G_SUBPROCESS_FLAGS_STDOUT_PIPE | G_SUBPROCESS_FLAGS_STDERR_PIPE, &err);
    if (!proc) {
        show_info_sheet(ctx, du_tr("Помилка запуску", "Ошибка запуска", "Launch Error"), err ? err->message : du_tr("Не вдалося запустити pkexec.", "Не удалось запустить pkexec.", "Failed to start pkexec."));
        if (err) g_error_free(err);
        return;
    }
    g_subprocess_communicate_utf8_async(proc, NULL, NULL, on_priv_cmd_done, ctx);
}

static gboolean split_part_dev(const char *part_path, char *disk_out, size_t disk_sz, int *part_num_out)
{
    if (!part_path || !part_path[0]) return FALSE;
    size_t len = strlen(part_path);
    size_t i = len;
    while (i > 0 && g_ascii_isdigit(part_path[i - 1])) i--;
    if (i == len || i == 0) return FALSE;
    *part_num_out = atoi(part_path + i);
    if (*part_num_out <= 0) return FALSE;
    if (part_path[i - 1] == 'p' && i > 1 && g_ascii_isdigit(part_path[i - 2])) i--;
    g_strlcpy(disk_out, part_path, MIN(disk_sz, i + 1));
    return TRUE;
}

static void on_remove_volume_confirm(GtkButton *btn G_GNUC_UNUSED, gpointer user_data)
{
    GtkWidget *dlg = GTK_WIDGET(user_data);
    MacDiskCtx *ctx = (MacDiskCtx *)g_object_get_data(G_OBJECT(dlg), "ctx");
    DiskEntry *e = get_selected_entry(ctx);
    if (e && !e->is_disk && !is_system_protected(e)) {
        char disk_dev[96];
        int pnum = 0;
        if (split_part_dev(e->path, disk_dev, sizeof(disk_dev), &pnum)) {
            char script[384];
            snprintf(script, sizeof(script), "umount '%s' >/dev/null 2>&1 || true; parted -s '%s' rm %d", e->path, disk_dev, pnum);
            run_priv_shell(ctx, script);
        }
    }
    gtk_window_destroy(GTK_WINDOW(dlg));
}

static void on_remove_volume_clicked(GtkButton *btn G_GNUC_UNUSED, gpointer user_data)
{
    MacDiskCtx *ctx = (MacDiskCtx *)user_data;
    DiskEntry *e = get_selected_entry(ctx);
    if (!e || e->is_disk || is_system_protected(e)) {
        show_info_sheet(ctx, du_tr("Видалення недоступне", "Удаление недоступно", "Delete Unavailable"),
                        e && e->is_disk ? du_tr("Виберіть конкретний розділ або том для видалення, а не фізичний диск.", "Выберите конкретный раздел или том для удаления, а не физический диск.", "Select a specific partition or volume to delete, not a physical disk.")
                                        : du_tr("Неможливо видалити активний системний розділ.", "Невозможно удалить активный системный раздел.", "Cannot delete an active system partition."));
        return;
    }
    char title[192], sub[256];
    snprintf(title, sizeof(title), du_tr("Видалити том «%s»?", "Удалить том «%s»?", "Delete volume «%s»?"), e->name);
    snprintf(sub, sizeof(sub), du_tr("Усі дані на %s буде очищено, а розділ буде відключено.", "Все данные на %s будут удалены, а раздел отключён.", "All data on %s will be erased and the partition will be removed."), e->path);
    GtkWidget *vbox = NULL;
    GtkWidget *dlg = make_sheet_dialog(ctx, 430, -1, title, sub, &vbox);
    g_object_set_data(G_OBJECT(dlg), "ctx", ctx);
    GtkWidget *bot = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
    GtkWidget *sp = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
    gtk_widget_set_hexpand(sp, TRUE);
    GtkWidget *b_cancel = gtk_button_new_with_label(du_tr("Скасувати", "Отмена", "Cancel"));
    GtkWidget *b_del = gtk_button_new_with_label(du_tr("Видалити", "Удалить", "Delete"));
    gtk_widget_add_css_class(b_del, "mac-du-btn-orange");
    g_signal_connect_swapped(b_cancel, "clicked", G_CALLBACK(gtk_window_destroy), dlg);
    g_signal_connect(b_del, "clicked", G_CALLBACK(on_remove_volume_confirm), dlg);
    gtk_box_append(GTK_BOX(bot), sp);
    gtk_box_append(GTK_BOX(bot), b_cancel);
    gtk_box_append(GTK_BOX(bot), b_del);
    gtk_box_append(GTK_BOX(vbox), bot);
    gtk_window_present(GTK_WINDOW(dlg));
}

static void on_erase_confirm(GtkButton *btn G_GNUC_UNUSED, gpointer user_data)
{
    GtkWidget *dlg = GTK_WIDGET(user_data);
    MacDiskCtx *ctx = (MacDiskCtx *)g_object_get_data(G_OBJECT(dlg), "ctx");
    GtkWidget *ent = GTK_WIDGET(g_object_get_data(G_OBJECT(dlg), "ent"));
    GtkWidget *fmt = GTK_WIDGET(g_object_get_data(G_OBJECT(dlg), "fmt"));
    DiskEntry *e = get_selected_entry(ctx);
    if (e && !is_system_protected(e) && !e->is_disk && e->path[0]) {
        const char *lbl_raw = gtk_editable_get_text(GTK_EDITABLE(ent));
        char *lbl_esc = g_shell_quote(lbl_raw && lbl_raw[0] ? lbl_raw : "Volume");
        guint sel = gtk_drop_down_get_selected(GTK_DROP_DOWN(fmt));
        char script[512];
        if (sel == 2) {
            snprintf(script, sizeof(script), "umount '%s' >/dev/null 2>&1 || true; mkfs.vfat -F 32 -n %s '%s'",
                     e->path, lbl_esc, e->path);
        } else {
            const char *fs_cmds[] = {"mkfs.ext4 -F", "mkfs.exfat", "mkfs.vfat -F 32", "mkfs.btrfs -f"};
            const char *fs_cmd = sel < 4 ? fs_cmds[sel] : "mkfs.ext4 -F";
            snprintf(script, sizeof(script), "umount '%s' >/dev/null 2>&1 || true; %s -L %s '%s'",
                     e->path, fs_cmd, lbl_esc, e->path);
        }
        g_free(lbl_esc);
        run_priv_shell(ctx, script);
    }
    gtk_window_destroy(GTK_WINDOW(dlg));
}

static void on_erase_clicked(GtkButton *btn G_GNUC_UNUSED, gpointer user_data)
{
    MacDiskCtx *ctx = (MacDiskCtx *)user_data;
    DiskEntry *e = get_selected_entry(ctx);
    if (!e || e->is_disk || is_system_protected(e)) {
        show_info_sheet(ctx, du_tr("Стирання недоступне", "Стирание недоступно", "Erase Unavailable"),
                        e && e->is_disk ? du_tr("Виберіть конкретний несистемний розділ для стирання.", "Выберите конкретный несистемный раздел для стирания.", "Select a specific non-system partition to erase.")
                                        : du_tr("Захищено: неможливо стерти системний том (/, /boot, /home).", "Защищено: невозможно стереть системный том (/, /boot, /home).", "Protected: cannot erase system volume (/, /boot, /home)."));
        return;
    }
    char title[192];
    snprintf(title, sizeof(title), du_tr("Стерти «%s»?", "Стереть «%s»?", "Erase «%s»?"), e->label[0] ? e->label : e->name);
    GtkWidget *vbox = NULL;
    GtkWidget *dlg = make_sheet_dialog(ctx, 440, -1, title,
                                       du_tr("Стирання знищить усі дані на вибраному томі та відформатує його.", "Стирание уничтожит все данные на выбранном томе и отформатирует его.", "Erasing will destroy all data on the selected volume and format it."), &vbox);

    GtkWidget *grid = gtk_grid_new();
    gtk_grid_set_row_spacing(GTK_GRID(grid), 8);
    gtk_grid_set_column_spacing(GTK_GRID(grid), 10);
    GtkWidget *l1 = gtk_label_new("Ім'я:");
    gtk_widget_set_halign(l1, GTK_ALIGN_END);
    GtkWidget *ent = gtk_entry_new();
    gtk_editable_set_text(GTK_EDITABLE(ent), e->label[0] ? e->label : du_tr("Без назви", "Без названия", "Untitled"));
    gtk_widget_set_hexpand(ent, TRUE);
    gtk_widget_add_css_class(ent, "mac-du-entry-focus");
    GtkWidget *l2 = gtk_label_new(du_tr("Формат:", "Формат:", "Format:"));
    gtk_widget_set_halign(l2, GTK_ALIGN_END);
    const char *fmts[] = {"ext4", "exFAT", "FAT32", "btrfs", NULL};
    GtkWidget *fmt = gtk_drop_down_new_from_strings(fmts);
    gtk_grid_attach(GTK_GRID(grid), l1, 0, 0, 1, 1);
    gtk_grid_attach(GTK_GRID(grid), ent, 1, 0, 1, 1);
    gtk_grid_attach(GTK_GRID(grid), l2, 0, 1, 1, 1);
    gtk_grid_attach(GTK_GRID(grid), fmt, 1, 1, 1, 1);
    gtk_box_append(GTK_BOX(vbox), grid);

    g_object_set_data(G_OBJECT(dlg), "ctx", ctx);
    g_object_set_data(G_OBJECT(dlg), "ent", ent);
    g_object_set_data(G_OBJECT(dlg), "fmt", fmt);

    GtkWidget *bot = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
    GtkWidget *sp = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
    gtk_widget_set_hexpand(sp, TRUE);
    GtkWidget *b_cancel = gtk_button_new_with_label(du_tr("Скасувати", "Отмена", "Cancel"));
    GtkWidget *b_erase = gtk_button_new_with_label(du_tr("Стерти", "Стереть", "Erase"));
    gtk_widget_add_css_class(b_erase, "mac-du-btn-orange");
    g_signal_connect_swapped(b_cancel, "clicked", G_CALLBACK(gtk_window_destroy), dlg);
    g_signal_connect(b_erase, "clicked", G_CALLBACK(on_erase_confirm), dlg);
    gtk_box_append(GTK_BOX(bot), sp);
    gtk_box_append(GTK_BOX(bot), b_cancel);
    gtk_box_append(GTK_BOX(bot), b_erase);
    gtk_box_append(GTK_BOX(vbox), bot);
    gtk_window_present(GTK_WINDOW(dlg));
}

static void on_restore_clicked(GtkButton *btn G_GNUC_UNUSED, gpointer user_data)
{
    show_info_sheet((MacDiskCtx *)user_data, du_tr("Відновлення недоступне", "Восстановление недоступно", "Restore Unavailable"),
                    du_tr("Відновлення томів ще не реалізовано. Скористайтеся стандартною програмою «Диски» (gnome-disks).", "Восстановление томов ещё не реализовано. Воспользуйтесь стандартным приложением «Диски» (gnome-disks).", "Volume restore is not implemented yet. Use GNOME Disks (gnome-disks)."));
}

static void on_mount_toggle_clicked(GtkButton *btn G_GNUC_UNUSED, gpointer user_data)
{
    MacDiskCtx *ctx = (MacDiskCtx *)user_data;
    DiskEntry *e = get_selected_entry(ctx);
    if (!e || !e->path[0]) return;
    if (e->is_disk) {
        show_info_sheet(ctx, du_tr("Фізичний диск", "Физический диск", "Physical Disk"), du_tr("Виберіть конкретний том у бічній панелі, щоб підключити або відключити його.", "Выберите конкретный том на боковой панели, чтобы подключить или отключить его.", "Select a specific volume in the sidebar to mount or unmount it."));
        return;
    }
    if (is_system_protected(e) && e->mountpoint[0]) {
        show_info_sheet(ctx, du_tr("Відключення неможливе", "Отключение невозможно", "Unmount Unavailable"), du_tr("Неможливо відключити активний системний розділ.", "Невозможно отключить активный системный раздел.", "Cannot unmount an active system partition."));
        return;
    }
    char cmd[256];
    snprintf(cmd, sizeof(cmd), "udisksctl %s -b '%s' >/dev/null 2>&1 &",
             e->mountpoint[0] ? "unmount" : "mount", e->path);
    int rc = system(cmd);
    (void)rc;
    g_timeout_add(700, reload_disks_idle, ctx);
}

static void on_more_refresh_clicked(GtkButton *btn G_GNUC_UNUSED, gpointer user_data)
{
    GtkWidget *pop = GTK_WIDGET(user_data);
    MacDiskCtx *ctx = (MacDiskCtx *)g_object_get_data(G_OBJECT(pop), "ctx");
    gtk_popover_popdown(GTK_POPOVER(pop));
    reload_disks_idle(ctx);
}

static void on_more_smart_clicked(GtkButton *btn G_GNUC_UNUSED, gpointer user_data)
{
    GtkWidget *pop = GTK_WIDGET(user_data);
    MacDiskCtx *ctx = (MacDiskCtx *)g_object_get_data(G_OBJECT(pop), "ctx");
    gtk_popover_popdown(GTK_POPOVER(pop));
    DiskEntry *e = get_selected_entry(ctx);
    DiskEntry *disk = e;
    if (e && !e->is_disk && e->disk_idx >= 0 && e->disk_idx < ctx->entry_count) {
        disk = &ctx->entries[e->disk_idx];
    }
    char smart[768] = {0};
    if (disk && disk->path[0]) {
        query_drive_smart_summary(disk->path, smart, sizeof(smart));
    } else {
        snprintf(smart, sizeof(smart), du_tr("Пристрій не вибрано.", "Устройство не выбрано.", "No device selected."));
    }
    char info[1024];
    snprintf(info, sizeof(info), du_tr("Пристрій: %s\nМодель: %s\nІнтерфейс: %s\n%s", "Устройство: %s\nМодель: %s\nИнтерфейс: %s\n%s", "Device: %s\nModel: %s\nInterface: %s\n%s"),
             disk ? disk->path : "—",
             disk && disk->model[0] ? disk->model : "—",
             disk && disk->tran[0] ? disk->tran : "—",
             smart);
    show_info_sheet(ctx, du_tr("Інформація про диск і S.M.A.R.T.", "Информация о диске и S.M.A.R.T.", "Disk & S.M.A.R.T. Info"), info);
}

static gboolean read_fstab_for_uuid(const char *uuid, char *mp_out, size_t mp_sz,
                                    gboolean *auto_out, gboolean *gvfs_show_out,
                                    gboolean *ro_out, gboolean *noexec_out, gboolean *nofail_out)
{
    if (!uuid || !uuid[0]) return FALSE;
    FILE *f = fopen("/etc/fstab", "r");
    if (!f) return FALSE;
    char line[1024];
    gboolean found = FALSE;
    while (fgets(line, sizeof(line), f)) {
        char *s = g_strstrip(line);
        if (!s[0] || s[0] == '#') continue;
        if (!strstr(s, uuid)) continue;
        char **parts = g_strsplit_set(s, " \t", -1);
        int n = 0;
        char *toks[6] = {0};
        for (int i = 0; parts && parts[i] && n < 6; i++) {
            if (parts[i][0]) toks[n++] = parts[i];
        }
        if (n >= 4) {
            found = TRUE;
            if (mp_out && mp_sz > 0) g_strlcpy(mp_out, toks[1], mp_sz);
            const char *opts = toks[3];
            if (auto_out) *auto_out = (strstr(opts, "noauto") == NULL);
            if (gvfs_show_out) *gvfs_show_out = (strstr(opts, "x-gvfs-show") != NULL);
            if (ro_out) *ro_out = (g_strcmp0(opts, "ro") == 0 || strstr(opts, ",ro") != NULL || g_str_has_prefix(opts, "ro,"));
            if (noexec_out) *noexec_out = (strstr(opts, "noexec") != NULL);
            if (nofail_out) *nofail_out = (strstr(opts, "nofail") != NULL);
        }
        g_strfreev(parts);
        if (found) break;
    }
    fclose(f);
    return found;
}

static GtkWidget *make_mount_switch_row(const char *title, gboolean initial, GtkWidget **out_sw)
{
    GtkWidget *row = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 12);
    gtk_widget_set_margin_top(row, 2);
    gtk_widget_set_margin_bottom(row, 2);
    GtkWidget *lbl = gtk_label_new(title);
    gtk_widget_set_hexpand(lbl, TRUE);
    gtk_label_set_xalign(GTK_LABEL(lbl), 0.0f);
    gtk_widget_add_css_class(lbl, "mac-du-kv-val");
    GtkWidget *sw = gtk_switch_new();
    gtk_switch_set_active(GTK_SWITCH(sw), initial);
    gtk_widget_set_valign(sw, GTK_ALIGN_CENTER);
    gtk_box_append(GTK_BOX(row), lbl);
    gtk_box_append(GTK_BOX(row), sw);
    if (out_sw) *out_sw = sw;
    return row;
}

static void on_mount_options_apply(GtkButton *btn G_GNUC_UNUSED, gpointer user_data)
{
    GtkWidget *dlg = GTK_WIDGET(user_data);
    MacDiskCtx *ctx = (MacDiskCtx *)g_object_get_data(G_OBJECT(dlg), "ctx");
    GtkWidget *sw_auto = GTK_WIDGET(g_object_get_data(G_OBJECT(dlg), "sw_auto"));
    GtkWidget *sw_show = GTK_WIDGET(g_object_get_data(G_OBJECT(dlg), "sw_show"));
    GtkWidget *sw_ro = GTK_WIDGET(g_object_get_data(G_OBJECT(dlg), "sw_ro"));
    GtkWidget *sw_noexec = GTK_WIDGET(g_object_get_data(G_OBJECT(dlg), "sw_noexec"));
    GtkWidget *sw_nofail = GTK_WIDGET(g_object_get_data(G_OBJECT(dlg), "sw_nofail"));
    GtkWidget *ent_mp = GTK_WIDGET(g_object_get_data(G_OBJECT(dlg), "ent_mp"));
    const char *uuid = (const char *)g_object_get_data(G_OBJECT(dlg), "uuid");
    const char *fstype = (const char *)g_object_get_data(G_OBJECT(dlg), "fstype");

    if (uuid && uuid[0]) {
        gboolean auto_mnt = gtk_switch_get_active(GTK_SWITCH(sw_auto));
        gboolean show_sb = gtk_switch_get_active(GTK_SWITCH(sw_show));
        gboolean ro = gtk_switch_get_active(GTK_SWITCH(sw_ro));
        gboolean noexec = gtk_switch_get_active(GTK_SWITCH(sw_noexec));
        gboolean nofail = gtk_switch_get_active(GTK_SWITCH(sw_nofail));
        const char *mp_raw = gtk_editable_get_text(GTK_EDITABLE(ent_mp));
        char *mp_clean = g_strstrip(g_strdup(mp_raw ? mp_raw : ""));

        char *uuid_q = g_shell_quote(uuid);
        char script[2048];
        if (!auto_mnt || !mp_clean[0]) {
            snprintf(script, sizeof(script),
                     "grep -vF %s /etc/fstab > /etc/fstab.macdu.tmp && mv /etc/fstab.macdu.tmp /etc/fstab && systemctl daemon-reload",
                     uuid_q);
        } else {
            GString *opts = g_string_new("defaults");
            if (ro) g_string_append(opts, ",ro");
            if (noexec) g_string_append(opts, ",noexec");
            if (nofail) g_string_append(opts, ",nofail");
            if (show_sb) g_string_append(opts, ",x-gvfs-show");
            g_string_append(opts, ",nosuid,nodev");

            char *mp_q = g_shell_quote(mp_clean);
            const char *fs = (fstype && fstype[0]) ? fstype : "auto";
            snprintf(script, sizeof(script),
                     "mkdir -p %s && "
                     "(grep -vF %s /etc/fstab > /etc/fstab.macdu.tmp && mv /etc/fstab.macdu.tmp /etc/fstab) && "
                     "printf '/dev/disk/by-uuid/%%s %%s %%s %%s 0 2\\n' %s %s '%s' '%s' >> /etc/fstab && "
                     "systemctl daemon-reload && (mountpoint -q %s || mount %s || true)",
                     mp_q, uuid_q, uuid_q, mp_q, fs, opts->str, mp_q, mp_q);
            g_free(mp_q);
            g_string_free(opts, TRUE);
        }
        g_free(mp_clean);
        g_free(uuid_q);
        run_priv_shell(ctx, script);
    }
    gtk_window_destroy(GTK_WINDOW(dlg));
}

static void on_more_mount_options_clicked(GtkButton *btn G_GNUC_UNUSED, gpointer user_data)
{
    GtkWidget *pop = GTK_WIDGET(user_data);
    MacDiskCtx *ctx = (MacDiskCtx *)g_object_get_data(G_OBJECT(pop), "ctx");
    gtk_popover_popdown(GTK_POPOVER(pop));

    DiskEntry *e = get_selected_entry(ctx);
    if (!e || e->is_disk || !e->uuid[0]) {
        show_info_sheet(ctx, du_tr("Параметри монтування", "Параметры монтирования", "Mount Options"), du_tr("Виберіть том (розділ) із файловою системою та UUID у бічній панелі.", "Выберите том (раздел) с файловой системой и UUID на боковой панели.", "Select a volume (partition) with a filesystem and UUID in the sidebar."));
        return;
    }
    if (is_system_protected(e)) {
        show_info_sheet(ctx, du_tr("Системний том", "Системный том", "System Volume"), du_tr("Системні томи (/, /boot, /home) керуються системою автоматично.", "Системные тома (/, /boot, /home) управляются системой автоматически.", "System volumes (/, /boot, /home) are managed automatically."));
        return;
    }

    char mp_buf[256] = {0};
    gboolean auto_mnt = FALSE, show_sb = TRUE, ro = FALSE, noexec = FALSE, nofail = TRUE;
    gboolean in_fstab = read_fstab_for_uuid(e->uuid, mp_buf, sizeof(mp_buf), &auto_mnt, &show_sb, &ro, &noexec, &nofail);
    if (!in_fstab) {
        if (e->mountpoint[0]) {
            g_strlcpy(mp_buf, e->mountpoint, sizeof(mp_buf));
        } else {
            const char *uname = g_get_user_name();
            const char *lbl = (e->label[0]) ? e->label : e->uuid;
            snprintf(mp_buf, sizeof(mp_buf), "/run/media/%s/%s", uname ? uname : "user", lbl);
        }
    }

    char sub[320];
    snprintf(sub, sizeof(sub), "%s (%s • UUID: %s)",
             e->label[0] ? e->label : e->name,
             e->fstype[0] ? e->fstype : "auto",
             e->uuid);

    GtkWidget *vbox = NULL;
    GtkWidget *dlg = make_sheet_dialog(ctx, 480, -1, du_tr("Параметри монтування", "Параметры монтирования", "Mount Options"), sub, &vbox);

    GtkWidget *sw_auto = NULL, *sw_show = NULL, *sw_ro = NULL, *sw_noexec = NULL, *sw_nofail = NULL;
    gtk_box_append(GTK_BOX(vbox), make_mount_switch_row(du_tr("Монтувати при запуску системи", "Монтировать при запуске системы", "Mount at system startup"), auto_mnt, &sw_auto));
    gtk_box_append(GTK_BOX(vbox), make_mount_switch_row(du_tr("Показувати в інтерфейсі (x-gvfs-show)", "Показывать в интерфейсе (x-gvfs-show)", "Show in user interface (x-gvfs-show)"), show_sb, &sw_show));
    gtk_box_append(GTK_BOX(vbox), make_mount_switch_row(du_tr("Лише для читання (ro)", "Только для чтения (ro)", "Read-only (ro)"), ro, &sw_ro));
    gtk_box_append(GTK_BOX(vbox), make_mount_switch_row(du_tr("Заборонити запуск програм (noexec)", "Запретить запуск программ (noexec)", "Prevent program execution (noexec)"), noexec, &sw_noexec));
    gtk_box_append(GTK_BOX(vbox), make_mount_switch_row(du_tr("Не блокувати запуск без диска (nofail)", "Не блокировать запуск без диска (nofail)", "Do not block boot if missing (nofail)"), nofail, &sw_nofail));

    GtkWidget *mp_lbl = gtk_label_new(du_tr("Точка монтування:", "Точка монтирования:", "Mount point:"));
    gtk_label_set_xalign(GTK_LABEL(mp_lbl), 0.0f);
    gtk_widget_add_css_class(mp_lbl, "mac-du-kv-key");
    gtk_widget_set_margin_top(mp_lbl, 4);
    gtk_box_append(GTK_BOX(vbox), mp_lbl);

    GtkWidget *ent_mp = gtk_entry_new();
    gtk_editable_set_text(GTK_EDITABLE(ent_mp), mp_buf);
    gtk_box_append(GTK_BOX(vbox), ent_mp);

    GtkWidget *bot = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
    gtk_widget_set_margin_top(bot, 6);
    GtkWidget *sp = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
    gtk_widget_set_hexpand(sp, TRUE);
    GtkWidget *cancel = gtk_button_new_with_label(du_tr("Скасувати", "Отмена", "Cancel"));
    gtk_widget_add_css_class(cancel, "mac-du-btn-flat");
    GtkWidget *apply = gtk_button_new_with_label(du_tr("Застосувати", "Применить", "Apply"));
    gtk_widget_add_css_class(apply, "mac-du-btn-orange");
    g_signal_connect_swapped(cancel, "clicked", G_CALLBACK(gtk_window_destroy), dlg);
    g_signal_connect(apply, "clicked", G_CALLBACK(on_mount_options_apply), dlg);

    g_object_set_data(G_OBJECT(dlg), "ctx", ctx);
    g_object_set_data(G_OBJECT(dlg), "sw_auto", sw_auto);
    g_object_set_data(G_OBJECT(dlg), "sw_show", sw_show);
    g_object_set_data(G_OBJECT(dlg), "sw_ro", sw_ro);
    g_object_set_data(G_OBJECT(dlg), "sw_noexec", sw_noexec);
    g_object_set_data(G_OBJECT(dlg), "sw_nofail", sw_nofail);
    g_object_set_data(G_OBJECT(dlg), "ent_mp", ent_mp);
    g_object_set_data_full(G_OBJECT(dlg), "uuid", g_strdup(e->uuid), g_free);
    g_object_set_data_full(G_OBJECT(dlg), "fstype", g_strdup(e->fstype), g_free);

    gtk_box_append(GTK_BOX(bot), sp);
    gtk_box_append(GTK_BOX(bot), cancel);
    gtk_box_append(GTK_BOX(bot), apply);
    gtk_box_append(GTK_BOX(vbox), bot);
    gtk_window_present(GTK_WINDOW(dlg));
}

static void on_more_clicked(GtkButton *btn, gpointer user_data)
{
    MacDiskCtx *ctx = (MacDiskCtx *)user_data;
    GtkWidget *pop = gtk_popover_new();
    gtk_widget_add_css_class(pop, "mac-du-popover");
    gtk_widget_set_parent(pop, GTK_WIDGET(btn));
    g_object_set_data(G_OBJECT(pop), "ctx", ctx);

    GtkWidget *box = gtk_box_new(GTK_ORIENTATION_VERTICAL, 4);
    GtkWidget *b_ref = gtk_button_new_with_label(du_tr("Оновити список дисків", "Обновить список дисков", "Refresh Disks"));
    GtkWidget *b_smt = gtk_button_new_with_label(du_tr("Інформація про S.M.A.R.T.", "Информация о S.M.A.R.T.", "S.M.A.R.T. Info"));
    GtkWidget *b_mnt = gtk_button_new_with_label(du_tr("Параметри монтування…", "Параметры монтирования…", "Mount Options…"));
    gtk_widget_add_css_class(b_ref, "flat");
    gtk_widget_add_css_class(b_smt, "flat");
    gtk_widget_add_css_class(b_mnt, "flat");
    g_signal_connect(b_ref, "clicked", G_CALLBACK(on_more_refresh_clicked), pop);
    g_signal_connect(b_smt, "clicked", G_CALLBACK(on_more_smart_clicked), pop);
    g_signal_connect(b_mnt, "clicked", G_CALLBACK(on_more_mount_options_clicked), pop);
    gtk_box_append(GTK_BOX(box), b_ref);
    gtk_box_append(GTK_BOX(box), b_smt);
    gtk_box_append(GTK_BOX(box), b_mnt);
    gtk_popover_set_child(GTK_POPOVER(pop), box);
    gtk_popover_popup(GTK_POPOVER(pop));
}

static void on_add_volume_confirm(GtkButton *btn G_GNUC_UNUSED, gpointer user_data)
{
    GtkWidget *dlg = GTK_WIDGET(user_data);
    MacDiskCtx *ctx = (MacDiskCtx *)g_object_get_data(G_OBJECT(dlg), "ctx");
    GtkWidget *ent = GTK_WIDGET(g_object_get_data(G_OBJECT(dlg), "ent"));
    GtkWidget *fmt = GTK_WIDGET(g_object_get_data(G_OBJECT(dlg), "fmt"));
    DiskEntry *e = get_selected_entry(ctx);
    DiskEntry *disk = (e && e->disk_idx >= 0 && e->disk_idx < ctx->entry_count) ? &ctx->entries[e->disk_idx] : e;
    if (disk && disk->path[0]) {
        const char *lbl_raw = gtk_editable_get_text(GTK_EDITABLE(ent));
        char *lbl_esc = g_shell_quote(lbl_raw && lbl_raw[0] ? lbl_raw : "Volume");
        guint sel = gtk_drop_down_get_selected(GTK_DROP_DOWN(fmt));
        const char *mkfs_flag = (sel == 1) ? "mkfs.btrfs -f -L" : (sel == 2) ? "mkfs.exfat -L" : (sel == 3) ? "mkfs.vfat -F 32 -n" : "mkfs.ext4 -F -L";
        char script[1536];
        snprintf(script, sizeof(script),
                 "FREE=$(parted -ms '%s' unit MiB print free | awk -F: '/free/{gsub(/MiB/,\"\"); s=$2+0; e=$3+0; if(e-s>max){max=e-s; ms=s; me=e}} END{if(max>=32) printf \"%%.0fMiB %%.0fMiB\", ms, me}'); "
                 "[ -n \"$FREE\" ] || { echo 'Немає вільного нерозподіленого місця на диску.' >&2; exit 1; }; "
                 "set -- $FREE; parted -s '%s' mkpart primary \"$1\" \"$2\"; partprobe '%s' || true; sleep 1; "
                 "NEWP=$(lsblk -lnpo NAME,TYPE '%s' | awk '$2==\"part\"{p=$1} END{print p}'); "
                 "[ -n \"$NEWP\" ] && %s %s \"$NEWP\"",
                 disk->path, disk->path, disk->path, disk->path, mkfs_flag, lbl_esc);
        g_free(lbl_esc);
        run_priv_shell(ctx, script);
    }
    gtk_window_destroy(GTK_WINDOW(dlg));
}

static void on_add_volume_clicked(GtkButton *btn G_GNUC_UNUSED, gpointer user_data)
{
    MacDiskCtx *ctx = (MacDiskCtx *)user_data;
    GtkWidget *vbox = NULL;
    GtkWidget *dlg = make_sheet_dialog(ctx, 440, -1, du_tr("Додати том у контейнер?", "Добавить том в контейнер?", "Add volume to container?"),
                                       du_tr("Усередині контейнера томи використовують спільний простір для зберігання.", "Внутри контейнера тома используют общее пространство хранения.", "Volumes inside a container share storage space."), &vbox);

    GtkWidget *grid = gtk_grid_new();
    gtk_grid_set_row_spacing(GTK_GRID(grid), 8);
    gtk_grid_set_column_spacing(GTK_GRID(grid), 10);
    GtkWidget *l1 = gtk_label_new("Ім'я:");
    gtk_widget_set_halign(l1, GTK_ALIGN_END);
    GtkWidget *ent = gtk_entry_new();
    gtk_editable_set_text(GTK_EDITABLE(ent), du_tr("Без назви", "Без названия", "Untitled"));
    gtk_widget_set_hexpand(ent, TRUE);
    gtk_widget_add_css_class(ent, "mac-du-entry-focus");
    GtkWidget *l2 = gtk_label_new(du_tr("Формат:", "Формат:", "Format:"));
    gtk_widget_set_halign(l2, GTK_ALIGN_END);
    const char *fmts[] = {"ext4", "btrfs", "exFAT", "FAT32", NULL};
    GtkWidget *fmt = gtk_drop_down_new_from_strings(fmts);
    gtk_grid_attach(GTK_GRID(grid), l1, 0, 0, 1, 1);
    gtk_grid_attach(GTK_GRID(grid), ent, 1, 0, 1, 1);
    gtk_grid_attach(GTK_GRID(grid), l2, 0, 1, 1, 1);
    gtk_grid_attach(GTK_GRID(grid), fmt, 1, 1, 1, 1);
    gtk_box_append(GTK_BOX(vbox), grid);

    g_object_set_data(G_OBJECT(dlg), "ctx", ctx);
    g_object_set_data(G_OBJECT(dlg), "ent", ent);
    g_object_set_data(G_OBJECT(dlg), "fmt", fmt);

    GtkWidget *bot = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
    GtkWidget *b_opts = gtk_button_new_with_label(du_tr("Параметри розміру...", "Параметры размера...", "Size Options..."));
    GtkWidget *spacer = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
    gtk_widget_set_hexpand(spacer, TRUE);
    GtkWidget *b_cancel = gtk_button_new_with_label(du_tr("Скасувати", "Отмена", "Cancel"));
    GtkWidget *b_add = gtk_button_new_with_label(du_tr("Додати", "Добавить", "Add"));
    gtk_widget_add_css_class(b_add, "mac-du-btn-orange");
    g_signal_connect_swapped(b_cancel, "clicked", G_CALLBACK(gtk_window_destroy), dlg);
    g_signal_connect(b_add, "clicked", G_CALLBACK(on_add_volume_confirm), dlg);
    gtk_box_append(GTK_BOX(bot), b_opts);
    gtk_box_append(GTK_BOX(bot), spacer);
    gtk_box_append(GTK_BOX(bot), b_cancel);
    gtk_box_append(GTK_BOX(bot), b_add);
    gtk_box_append(GTK_BOX(vbox), bot);

    gtk_window_present(GTK_WINDOW(dlg));
}

static void on_partition_apply_cb(GtkButton *btn G_GNUC_UNUSED, gpointer user_data)
{
    PartitionState *ps = (PartitionState *)user_data;
    MacDiskCtx *ctx = ps->ctx;
    DiskEntry *disk = ps->disk;
    if (disk && disk->path[0]) {
        gboolean has_protected = FALSE;
        for (int i = 0; i < ctx->entry_count; i++) {
            if (!ctx->entries[i].is_disk && ctx->entries[i].disk_idx == disk->disk_idx && is_system_protected(&ctx->entries[i])) {
                has_protected = TRUE;
                break;
            }
        }
        if (has_protected && ps->count == ps->orig_count) {
            show_info_sheet(ctx, du_tr("Системний диск захищено", "Системный диск защищён", "System Disk Protected"), "Зміна розміру змонтованих системних розділів (/, /boot, /home) на льоту неможлива.");
        } else if (ps->count > ps->orig_count) {
            PartSlice *ns = &ps->slices[ps->count - 1];
            char *lbl_esc = g_shell_quote(ns->name[0] ? ns->name : "NewVolume");
            const char *mkfs_cmd = (g_ascii_strcasecmp(ns->fstype, "btrfs") == 0) ? "mkfs.btrfs -f -L"
                                 : (g_ascii_strcasecmp(ns->fstype, "exFAT") == 0) ? "mkfs.exfat -L"
                                 : (g_ascii_strcasecmp(ns->fstype, "FAT32") == 0) ? "mkfs.vfat -F 32 -n"
                                 : "mkfs.ext4 -F -L";
            long mb = (long)(ns->size_gb * 1000.0);
            char script[1536];
            snprintf(script, sizeof(script),
                     "FREE=$(parted -ms '%s' unit MiB print free | awk -F: '/free/{gsub(/MiB/,\"\"); s=$2+0; e=$3+0; if(e-s>max){max=e-s; ms=s; me=e}} END{if(max>=32){end=ms+%ld; if(end>me) end=me; printf \"%%.0fMiB %%.0fMiB\", ms, end}}'); "
                     "[ -n \"$FREE\" ] || { echo 'Недостатньо вільного нерозподіленого місця на диску.' >&2; exit 1; }; "
                     "set -- $FREE; parted -s '%s' mkpart primary \"$1\" \"$2\"; partprobe '%s' || true; sleep 1; "
                     "NEWP=$(lsblk -lnpo NAME,TYPE '%s' | awk '$2==\"part\"{p=$1} END{print p}'); "
                     "[ -n \"$NEWP\" ] && %s %s \"$NEWP\"",
                     disk->path, mb, disk->path, disk->path, disk->path, mkfs_cmd, lbl_esc);
            g_free(lbl_esc);
            run_priv_shell(ctx, script);
        } else if (ps->count < ps->orig_count && !has_protected) {
            int rem_num = ps->orig_count;
            char script[256];
            snprintf(script, sizeof(script), "parted -s '%s' rm %d", disk->path, rem_num);
            run_priv_shell(ctx, script);
        } else {
            show_info_sheet(ctx, du_tr("Операція розділу", "Операция раздела", "Partition Operation"), du_tr("Додайте новий розділ із вільного місця або виберіть несистемний диск.", "Добавьте новый раздел из свободного места или выберите несистемный диск.", "Add a new partition from free space or select a non-system disk."));
        }
    }
    gtk_window_destroy(GTK_WINDOW(ps->dlg));
}

static void on_partition_clicked(GtkButton *btn G_GNUC_UNUSED, gpointer user_data)
{
    MacDiskCtx *ctx = (MacDiskCtx *)user_data;
    DiskEntry *e = get_selected_entry(ctx);
    DiskEntry *disk = (e && e->disk_idx >= 0 && e->disk_idx < ctx->entry_count)
                          ? &ctx->entries[e->disk_idx]
                          : e;

    char hdr[192];
    snprintf(hdr, sizeof(hdr), du_tr("Розбити «%s» на розділи?", "Разбить «%s» на разделы?", "Partition «%s»?"), disk ? (disk->model[0] ? disk->model : disk->name) : du_tr("Диск", "Диск", "Disk"));
    GtkWidget *vbox = NULL;
    GtkWidget *dlg = make_sheet_dialog(ctx, 720, 440, hdr,
                                       du_tr("Натисніть «+», щоб додати розділ. Поточні розділи позначено штрихуванням; перетягуйте межу для зміни розміру.", "Нажмите «+», чтобы добавить раздел. Текущие разделы отмечены штриховкой; перетаскивайте границу для изменения размера.", "Click «+» to add a partition. Existing partitions are shaded; drag dividers to resize."),
                                       &vbox);

    PartitionState *ps = g_new0(PartitionState, 1);
    ps->ctx = ctx;
    ps->disk = disk;
    ps->dlg = dlg;
    ps->dragging_edge = -1;
    ps->total_gb = disk && disk->size_bytes > 0 ? (double)disk->size_bytes / 1e9 : 256.0;
    g_object_set_data_full(G_OBJECT(dlg), "part_state", ps, g_free);

    int disk_idx = disk ? disk->disk_idx : -1;
    for (int i = 0; i < ctx->entry_count && ps->count < 14; i++) {
        DiskEntry *p = &ctx->entries[i];
        if (!p->is_disk && p->disk_idx == disk_idx) {
            PartSlice *s = &ps->slices[ps->count];
            g_strlcpy(s->name, p->label[0] ? p->label : p->name, sizeof(s->name));
            g_strlcpy(s->fstype, p->fstype[0] ? p->fstype : "ext4", sizeof(s->fstype));
            s->size_gb = MAX(0.1, (double)p->size_bytes / 1e9);
            s->min_gb = MAX(1.0, (double)p->used_bytes / 1e9 + 1.0);
            s->is_existing = TRUE;
            s->is_small = (s->size_gb / ps->total_gb) < 0.03;
            if (!s->is_small || ps->selected == 0) ps->selected = ps->count;
            ps->count++;
        }
    }
    if (ps->count == 0) {
        ps->count = 1;
        g_strlcpy(ps->slices[0].name, disk ? disk->name : du_tr("Том", "Том", "Volume"), sizeof(ps->slices[0].name));
        g_strlcpy(ps->slices[0].fstype, "ext4", sizeof(ps->slices[0].fstype));
        ps->slices[0].size_gb = ps->total_gb;
        ps->slices[0].min_gb = 2.0;
        ps->slices[0].is_existing = TRUE;
        ps->selected = 0;
    }
    ps->orig_count = ps->count;
    ps->orig_selected = ps->selected;
    memcpy(ps->orig_slices, ps->slices, sizeof(ps->slices));

    GtkWidget *mid = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 24);
    gtk_widget_set_vexpand(mid, TRUE);
    GtkWidget *pie_col = gtk_box_new(GTK_ORIENTATION_VERTICAL, 10);
    ps->pie_area = gtk_drawing_area_new();
    gtk_widget_set_size_request(ps->pie_area, 260, 260);
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(ps->pie_area), draw_partition_pie, ps, NULL);

    GtkGesture *click = gtk_gesture_click_new();
    g_signal_connect(click, "pressed", G_CALLBACK(part_on_click), ps);
    gtk_widget_add_controller(ps->pie_area, GTK_EVENT_CONTROLLER(click));

    GtkGesture *drag = gtk_gesture_drag_new();
    g_signal_connect(drag, "drag-begin", G_CALLBACK(part_on_drag_begin), ps);
    g_signal_connect(drag, "drag-update", G_CALLBACK(part_on_drag_update), ps);
    g_signal_connect(drag, "drag-end", G_CALLBACK(part_on_drag_end), ps);
    gtk_widget_add_controller(ps->pie_area, GTK_EVENT_CONTROLLER(drag));
    gtk_box_append(GTK_BOX(pie_col), ps->pie_area);

    GtkWidget *pm = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
    gtk_widget_set_halign(pm, GTK_ALIGN_CENTER);
    gtk_widget_add_css_class(pm, "linked");
    GtkWidget *b_add = gtk_button_new_with_label("+");
    GtkWidget *b_rem = gtk_button_new_with_label("−");
    g_signal_connect(b_add, "clicked", G_CALLBACK(part_on_add), ps);
    g_signal_connect(b_rem, "clicked", G_CALLBACK(part_on_remove), ps);
    gtk_box_append(GTK_BOX(pm), b_add);
    gtk_box_append(GTK_BOX(pm), b_rem);
    gtk_box_append(GTK_BOX(pie_col), pm);
    gtk_box_append(GTK_BOX(mid), pie_col);

    GtkWidget *info_col = gtk_box_new(GTK_ORIENTATION_VERTICAL, 10);
    gtk_widget_set_valign(info_col, GTK_ALIGN_CENTER);
    gtk_widget_set_hexpand(info_col, TRUE);
    GtkWidget *h_dev = gtk_label_new(du_tr("Інформація про пристрій", "Информация об устройстве", "Device Information"));
    gtk_widget_set_halign(h_dev, GTK_ALIGN_START);
    gtk_widget_add_css_class(h_dev, "mac-du-sheet-title");
    gtk_box_append(GTK_BOX(info_col), h_dev);

    char d_sz[64] = "—";
    if (disk) format_size(disk->size_bytes, d_sz, sizeof(d_sz));
    char d_info[256];
    snprintf(d_info, sizeof(d_info), du_tr("Пристрій:  %s\nСхема:     Таблиця розділів GUID\nРозмір:    %s", "Устройство:  %s\nСхема:     Таблица разделов GUID\nРазмер:    %s", "Device:  %s\nScheme:  GUID Partition Table\nSize:    %s"),
             disk ? (disk->model[0] ? disk->model : disk->name) : "—", d_sz);
    GtkWidget *l_dev = gtk_label_new(d_info);
    gtk_widget_set_halign(l_dev, GTK_ALIGN_START);
    gtk_widget_add_css_class(l_dev, "mac-du-sheet-sub");
    gtk_box_append(GTK_BOX(info_col), l_dev);

    GtkWidget *h_part = gtk_label_new(du_tr("Інформація про розділ", "Информация о разделе", "Partition Information"));
    gtk_widget_set_halign(h_part, GTK_ALIGN_START);
    gtk_widget_add_css_class(h_part, "mac-du-sheet-title");
    gtk_box_append(GTK_BOX(info_col), h_part);

    GtkWidget *pg = gtk_grid_new();
    gtk_grid_set_row_spacing(GTK_GRID(pg), 8);
    gtk_grid_set_column_spacing(GTK_GRID(pg), 10);
    ps->ent_name = gtk_entry_new();
    const char *pf_opts[] = {"ext4", "btrfs", "exFAT", "FAT32", NULL};
    ps->dd_fmt = gtk_drop_down_new_from_strings(pf_opts);
    GtkWidget *sz_box = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 6);
    ps->ent_size = gtk_entry_new();
    gtk_widget_set_hexpand(ps->ent_size, TRUE);
    GtkWidget *gb_lbl = gtk_label_new("ГБ");
    gtk_box_append(GTK_BOX(sz_box), ps->ent_size);
    gtk_box_append(GTK_BOX(sz_box), gb_lbl);

    gtk_grid_attach(GTK_GRID(pg), gtk_label_new("Ім'я:"), 0, 0, 1, 1);
    gtk_grid_attach(GTK_GRID(pg), ps->ent_name, 1, 0, 1, 1);
    gtk_grid_attach(GTK_GRID(pg), gtk_label_new(du_tr("Формат:", "Формат:", "Format:")), 0, 1, 1, 1);
    gtk_grid_attach(GTK_GRID(pg), ps->dd_fmt, 1, 1, 1, 1);
    gtk_grid_attach(GTK_GRID(pg), gtk_label_new(du_tr("Розмір:", "Размер:", "Size:")), 0, 2, 1, 1);
    gtk_grid_attach(GTK_GRID(pg), sz_box, 1, 2, 1, 1);
    gtk_box_append(GTK_BOX(info_col), pg);

    GtkWidget *note = gtk_label_new(du_tr("* Маленький розділ, відображуваний розмір якого більший за фактичний.", "* Маленький раздел, отображаемый размер которого больше фактического.", "* Small partition whose displayed size is larger than actual."));
    gtk_label_set_wrap(GTK_LABEL(note), TRUE);
    gtk_widget_set_halign(note, GTK_ALIGN_START);
    gtk_widget_add_css_class(note, "mac-du-sheet-sub");
    gtk_box_append(GTK_BOX(info_col), note);

    gtk_box_append(GTK_BOX(mid), info_col);
    gtk_box_append(GTK_BOX(vbox), mid);

    GtkWidget *bot = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
    GtkWidget *b_help = gtk_button_new_with_label("?");
    GtkWidget *b_rev = gtk_button_new_with_label(du_tr("Повернути", "Вернуть", "Revert"));
    GtkWidget *spacer = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
    gtk_widget_set_hexpand(spacer, TRUE);
    GtkWidget *b_cancel = gtk_button_new_with_label(du_tr("Скасувати", "Отмена", "Cancel"));
    ps->btn_apply = gtk_button_new_with_label(du_tr("Застосувати", "Применить", "Apply"));
    gtk_widget_add_css_class(ps->btn_apply, "mac-du-btn-orange");
    gtk_widget_set_sensitive(ps->btn_apply, FALSE);

    g_signal_connect(b_rev, "clicked", G_CALLBACK(part_on_revert), ps);
    g_signal_connect_swapped(b_cancel, "clicked", G_CALLBACK(gtk_window_destroy), dlg);
    g_signal_connect(ps->btn_apply, "clicked", G_CALLBACK(on_partition_apply_cb), ps);
    g_signal_connect(ps->ent_name, "changed", G_CALLBACK(part_on_name_changed), ps);
    g_signal_connect(ps->ent_size, "changed", G_CALLBACK(part_on_size_changed), ps);

    gtk_box_append(GTK_BOX(bot), b_help);
    gtk_box_append(GTK_BOX(bot), b_rev);
    gtk_box_append(GTK_BOX(bot), spacer);
    gtk_box_append(GTK_BOX(bot), b_cancel);
    gtk_box_append(GTK_BOX(bot), ps->btn_apply);
    gtk_box_append(GTK_BOX(vbox), bot);

    part_sync_fields(ps);
    gtk_window_present(GTK_WINDOW(dlg));
}



static void draw_pie_icon_16(GtkDrawingArea *area G_GNUC_UNUSED, cairo_t *cr,
                             int w, int h, gpointer data G_GNUC_UNUSED)
{
    double cx = w * 0.5, cy = h * 0.5;
    double r = MIN(w, h) * 0.42;
    cairo_set_source_rgba(cr, 0.88, 0.88, 0.90, 0.94);
    cairo_set_line_width(cr, 1.25);
    cairo_arc(cr, cx, cy, r, 0, 2 * M_PI);
    cairo_stroke(cr);
    cairo_move_to(cr, cx, cy);
    cairo_line_to(cr, cx, cy - r);
    cairo_move_to(cr, cx, cy);
    cairo_line_to(cr, cx + r * 0.82, cy + r * 0.56);
    cairo_stroke(cr);
}

static GtkWidget *make_toolbar_action(const char *icon_name, const char *text, GCallback cb, gpointer data, GtkWidget **out_lbl)
{
    GtkWidget *col = gtk_box_new(GTK_ORIENTATION_VERTICAL, 2);
    gtk_widget_set_valign(col, GTK_ALIGN_START);

    GtkWidget *btn = gtk_button_new();
    gtk_widget_add_css_class(btn, "mac-du-circle-btn");
    gtk_widget_set_size_request(btn, 28, 28);
    gtk_widget_set_halign(btn, GTK_ALIGN_CENTER);
    gtk_widget_set_valign(btn, GTK_ALIGN_START);

    if (g_strcmp0(icon_name, "mac-pie") == 0) {
        GtkWidget *da = gtk_drawing_area_new();
        gtk_widget_set_size_request(da, 14, 14);
        gtk_widget_set_halign(da, GTK_ALIGN_CENTER);
        gtk_widget_set_valign(da, GTK_ALIGN_CENTER);
        gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(da), draw_pie_icon_16, NULL, NULL);
        gtk_button_set_child(GTK_BUTTON(btn), da);
    } else {
        GtkWidget *img = gtk_image_new_from_icon_name(icon_name);
        gtk_image_set_pixel_size(GTK_IMAGE(img), 14);
        gtk_button_set_child(GTK_BUTTON(btn), img);
    }

    GtkWidget *lbl = gtk_label_new(text);
    gtk_widget_add_css_class(lbl, "mac-du-tb-lbl");
    gtk_widget_set_halign(lbl, GTK_ALIGN_CENTER);

    gtk_box_append(GTK_BOX(col), btn);
    gtk_box_append(GTK_BOX(col), lbl);

    if (out_lbl) *out_lbl = lbl;
    if (cb) g_signal_connect(btn, "clicked", cb, data);
    return col;
}

static GtkWidget *make_view_toolbar_action(GCallback cb, gpointer data)
{
    GtkWidget *col = gtk_box_new(GTK_ORIENTATION_VERTICAL, 2);
    gtk_widget_set_valign(col, GTK_ALIGN_START);

    GtkWidget *btn = gtk_button_new();
    gtk_widget_add_css_class(btn, "mac-du-pill-btn");
    gtk_widget_set_size_request(btn, 40, 28);
    gtk_widget_set_halign(btn, GTK_ALIGN_CENTER);
    gtk_widget_set_valign(btn, GTK_ALIGN_START);

    GtkWidget *inner = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 3);
    gtk_widget_set_halign(inner, GTK_ALIGN_CENTER);
    gtk_widget_set_valign(inner, GTK_ALIGN_CENTER);
    GtkWidget *ico = gtk_image_new_from_icon_name("view-sidebar-symbolic");
    gtk_image_set_pixel_size(GTK_IMAGE(ico), 13);
    GtkWidget *arr = gtk_image_new_from_icon_name("pan-down-symbolic");
    gtk_image_set_pixel_size(GTK_IMAGE(arr), 9);
    gtk_box_append(GTK_BOX(inner), ico);
    gtk_box_append(GTK_BOX(inner), arr);
    gtk_button_set_child(GTK_BUTTON(btn), inner);

    GtkWidget *lbl = gtk_label_new(du_tr("Вигляд", "Вид", "View"));
    gtk_widget_add_css_class(lbl, "mac-du-tb-lbl");
    gtk_widget_set_halign(lbl, GTK_ALIGN_CENTER);

    gtk_box_append(GTK_BOX(col), btn);
    gtk_box_append(GTK_BOX(col), lbl);
    if (cb) g_signal_connect(btn, "clicked", cb, data);
    return col;
}

static GtkWidget *make_kv_row(const char *key, GtkWidget **val_out)
{
    GtkWidget *row = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
    GtkWidget *kl = gtk_label_new(key);
    gtk_widget_set_halign(kl, GTK_ALIGN_START);
    gtk_widget_add_css_class(kl, "mac-du-kv-key");
    GtkWidget *vl = gtk_label_new("—");
    gtk_widget_set_halign(vl, GTK_ALIGN_END);
    gtk_widget_set_hexpand(vl, TRUE);
    gtk_label_set_ellipsize(GTK_LABEL(vl), PANGO_ELLIPSIZE_END);
    gtk_widget_add_css_class(vl, "mac-du-kv-val");
    gtk_box_append(GTK_BOX(row), kl);
    gtk_box_append(GTK_BOX(row), vl);
    *val_out = vl;
    return row;
}

static void on_activate(GtkApplication *app, gpointer user_data G_GNUC_UNUSED)
{
    GtkWidget *window = adw_application_window_new(app);
    gtk_window_set_default_size(GTK_WINDOW(window), 820, 500);
    gtk_widget_add_css_class(window, "mac-du-window");

    GtkCssProvider *prov = gtk_css_provider_new();
    const char *css =
        ".mac-du-right { background-color: @window_bg_color; color: @window_fg_color; border-top-right-radius: 24px; border-bottom-right-radius: 24px; }\n"
        ".mac-du-sb-top { min-height: 0; padding: 10px 10px 6px 10px; background: transparent; }\n"
        ".mac-du-sb-top windowcontrols { padding: 0; margin: 0; border-spacing: 6px; }\n"
        ".mac-du-sb-top windowcontrols button { min-width: 16px; min-height: 16px; margin: 0; }\n"
        ".mac-du-sb-header { font-size: 11px; font-weight: 600; color: alpha(@window_fg_color, 0.48); padding: 6px 12px 2px 12px; }\n"
        ".mac-du-sb-list { background: transparent; padding-top: 2px; }\n"
        ".mac-du-sb-list row { margin: 1.5px 10px; padding: 2px 8px; min-height: 26px; border-radius: 8px; color: @window_fg_color; font-size: 12.5px; }\n"
        ".mac-du-sb-list row:hover:not(:selected) { background-color: alpha(@window_fg_color, 0.06); }\n"
        ".mac-du-sb-list row:selected { background-color: @accent_bg_color; color: @accent_fg_color; font-weight: 600; }\n"
        ".mac-du-sb-chev { color: alpha(@window_fg_color, 0.45); }\n"
        ".mac-du-headerbar { background-color: transparent; border-bottom: 1px solid alpha(@window_fg_color, 0.08); border-top-right-radius: 24px; padding: 6px 10px 4px 10px; }\n"
        ".mac-du-win-title { font-size: 13.5px; font-weight: 700; color: @window_fg_color; margin-left: 4px; margin-top: 7px; }\n"
        "window.mac-du-window .mac-du-headerbar button.mac-du-circle-btn { min-width: 30px; min-height: 30px; padding: 0; margin: 0; border-radius: 999px; color: @window_fg_color; }\n"
        "window.mac-du-window .mac-du-headerbar button.mac-du-pill-btn { min-width: 40px; min-height: 30px; padding: 0 8px; margin: 0; border-radius: 999px; color: @window_fg_color; }\n"
        ".mac-du-tb-lbl { font-size: 9.5px; color: alpha(@window_fg_color, 0.62); margin: 0; padding: 0; }\n"
        ".mac-du-pm-capsule { min-height: 30px; border-radius: 999px; background-color: alpha(@window_fg_color, 0.06); border: 1px solid alpha(@window_fg_color, 0.10); }\n"
        "window.mac-du-window .mac-du-headerbar button.mac-du-pm-btn { min-height: 28px; min-width: 28px; padding: 0; margin: 0; border: none; box-shadow: none; background: transparent; background-image: none; color: @window_fg_color; font-size: 14px; font-weight: 400; }\n"
        "window.mac-du-window .mac-du-headerbar button.mac-du-pm-btn:hover { background-color: alpha(@window_fg_color, 0.12); }\n"
        ".mac-du-pm-left { border-radius: 999px 0 0 999px; }\n"
        ".mac-du-pm-right { border-radius: 0 999px 999px 0; }\n"
        ".mac-du-pm-sep { background-color: alpha(@window_fg_color, 0.14); min-width: 1px; margin: 5px 0; }\n"
        ".mac-du-hero-title { font-size: 18px; font-weight: 700; color: @window_fg_color; }\n"
        ".mac-du-hero-sub { font-size: 11.5px; color: alpha(@window_fg_color, 0.62); }\n"
        ".mac-du-cap-box { border: 1px solid alpha(@window_fg_color, 0.16); border-radius: 6px; padding: 5px 24px; font-size: 14px; font-weight: 600; color: @window_fg_color; }\n"
        ".mac-du-cap-sub { font-size: 9px; color: alpha(@window_fg_color, 0.56); }\n"
        ".mac-du-leg-lbl { font-size: 11.5px; color: alpha(@window_fg_color, 0.85); }\n"
        ".mac-du-leg-val { font-size: 11px; color: alpha(@window_fg_color, 0.56); }\n"
        ".mac-du-kv-frame { background-color: alpha(@window_fg_color, 0.03); border: 1px solid alpha(@window_fg_color, 0.08); border-radius: 8px; padding: 10px 14px; }\n"
        ".mac-du-kv-key { font-size: 11.5px; color: alpha(@window_fg_color, 0.62); }\n"
        ".mac-du-kv-val { font-size: 11.5px; color: @window_fg_color; }\n"
        ".mac-du-kv-sep-h { background-color: alpha(@window_fg_color, 0.08); min-height: 1px; margin: 1px 0; }\n"
        ".mac-du-kv-sep-v { background-color: alpha(@window_fg_color, 0.08); min-width: 1px; margin: 0 10px; }\n"
        ".mac-du-sheet { background-color: transparent; background-image: none; border: none; box-shadow: none; }\n"
        ".mac-du-sheet-card { background-color: @card_bg_color; color: @window_fg_color; border-radius: 14px; border: 1px solid alpha(@window_fg_color, 0.14); box-shadow: 0 10px 28px rgba(0,0,0,0.38); margin: 4px; }\n"
        ".mac-du-sheet-title { font-size: 13.5px; font-weight: 700; color: @window_fg_color; }\n"
        ".mac-du-sheet-sub { font-size: 11.5px; color: alpha(@window_fg_color, 0.68); }\n"
        ".mac-du-entry-focus { border: 1.5px solid @accent_bg_color; border-radius: 8px; }\n"
        ".mac-du-btn-orange { background-color: @accent_bg_color; background-image: none; color: @accent_fg_color; font-weight: 600; border-radius: 8px; border: none; }\n";
    gtk_css_provider_load_from_string(prov, css);
    gtk_style_context_add_provider_for_display(gdk_display_get_default(), GTK_STYLE_PROVIDER(prov), GTK_STYLE_PROVIDER_PRIORITY_USER);
    g_object_unref(prov);

    MacDiskCtx *ctx = g_new0(MacDiskCtx, 1);
    ctx->window = window;
    ctx->show_sidebar = TRUE;
    g_object_set_data_full(G_OBJECT(window), "mac_du_ctx", ctx, g_free);
    load_system_disks(ctx);

    GtkWidget *root_hbox = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
    adw_application_window_set_content(ADW_APPLICATION_WINDOW(window), root_hbox);

    ctx->sidebar_revealer = gtk_revealer_new();
    gtk_revealer_set_transition_type(GTK_REVEALER(ctx->sidebar_revealer), GTK_REVEALER_TRANSITION_TYPE_SLIDE_RIGHT);
    gtk_revealer_set_reveal_child(GTK_REVEALER(ctx->sidebar_revealer), TRUE);

    GtkWidget *sb_box = gtk_box_new(GTK_ORIENTATION_VERTICAL, 0);
    gtk_widget_set_size_request(sb_box, 208, -1);
    gtk_widget_add_css_class(sb_box, "mac-du-sidebar");

    GtkWidget *sb_handle = gtk_window_handle_new();
    GtkWidget *sb_top = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
    gtk_widget_add_css_class(sb_top, "mac-du-sb-top");
    GtkWidget *sb_wc = gtk_window_controls_new(GTK_PACK_START);
    gtk_widget_set_valign(sb_wc, GTK_ALIGN_START);
    gtk_box_append(GTK_BOX(sb_top), sb_wc);
    gtk_window_handle_set_child(GTK_WINDOW_HANDLE(sb_handle), sb_top);
    gtk_box_append(GTK_BOX(sb_box), sb_handle);

    GtkWidget *sb_scroll = gtk_scrolled_window_new();
    gtk_widget_set_vexpand(sb_scroll, TRUE);
    ctx->sidebar_list = gtk_list_box_new();
    gtk_widget_add_css_class(ctx->sidebar_list, "mac-du-sb-list");
    g_signal_connect(ctx->sidebar_list, "row-selected", G_CALLBACK(on_sidebar_row_selected), ctx);

    populate_sidebar(ctx);

    gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(sb_scroll), ctx->sidebar_list);
    gtk_box_append(GTK_BOX(sb_box), sb_scroll);
    gtk_revealer_set_child(GTK_REVEALER(ctx->sidebar_revealer), sb_box);
    gtk_box_append(GTK_BOX(root_hbox), ctx->sidebar_revealer);

    GtkWidget *right_vbox = gtk_box_new(GTK_ORIENTATION_VERTICAL, 0);
    gtk_widget_add_css_class(right_vbox, "mac-du-right");
    gtk_widget_set_hexpand(right_vbox, TRUE);
    gtk_box_append(GTK_BOX(root_hbox), right_vbox);

    GtkWidget *hb_handle = gtk_window_handle_new();
    GtkWidget *hb = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
    gtk_widget_add_css_class(hb, "mac-du-headerbar");
    gtk_window_handle_set_child(GTK_WINDOW_HANDLE(hb_handle), hb);

    ctx->right_wc = gtk_window_controls_new(GTK_PACK_START);
    gtk_widget_set_visible(ctx->right_wc, FALSE);
    gtk_widget_set_valign(ctx->right_wc, GTK_ALIGN_START);
    gtk_widget_set_margin_top(ctx->right_wc, 7);
    gtk_box_append(GTK_BOX(hb), ctx->right_wc);

    gtk_box_append(GTK_BOX(hb), make_view_toolbar_action(G_CALLBACK(on_toggle_sidebar), ctx));
    GtkWidget *wtitle = gtk_label_new(du_tr("Дискова утиліта", "Дисковая утилита", "Disk Utility"));
    gtk_widget_add_css_class(wtitle, "mac-du-win-title");
    gtk_widget_set_valign(wtitle, GTK_ALIGN_START);
    gtk_box_append(GTK_BOX(hb), wtitle);

    GtkWidget *hb_spacer = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
    gtk_widget_set_hexpand(hb_spacer, TRUE);
    gtk_box_append(GTK_BOX(hb), hb_spacer);

    GtkWidget *vol_box = gtk_box_new(GTK_ORIENTATION_VERTICAL, 2);
    gtk_widget_set_valign(vol_box, GTK_ALIGN_START);
    GtkWidget *pm = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
    gtk_widget_add_css_class(pm, "mac-du-pm-capsule");
    gtk_widget_set_halign(pm, GTK_ALIGN_CENTER);
    gtk_widget_set_overflow(pm, GTK_OVERFLOW_HIDDEN);
    GtkWidget *b_plus = gtk_button_new_with_label("+");
    gtk_widget_add_css_class(b_plus, "mac-du-pm-btn");
    gtk_widget_add_css_class(b_plus, "mac-du-pm-left");
    gtk_widget_set_size_request(b_plus, 26, 26);
    GtkWidget *pm_sep = gtk_separator_new(GTK_ORIENTATION_VERTICAL);
    gtk_widget_add_css_class(pm_sep, "mac-du-pm-sep");
    GtkWidget *b_minus = gtk_button_new_with_label("−");
    gtk_widget_add_css_class(b_minus, "mac-du-pm-btn");
    gtk_widget_add_css_class(b_minus, "mac-du-pm-right");
    gtk_widget_set_size_request(b_minus, 26, 26);
    g_signal_connect(b_plus, "clicked", G_CALLBACK(on_add_volume_clicked), ctx);
    g_signal_connect(b_minus, "clicked", G_CALLBACK(on_remove_volume_clicked), ctx);
    gtk_box_append(GTK_BOX(pm), b_plus);
    gtk_box_append(GTK_BOX(pm), pm_sep);
    gtk_box_append(GTK_BOX(pm), b_minus);
    GtkWidget *vol_lbl = gtk_label_new(du_tr("Том", "Том", "Volume"));
    gtk_widget_add_css_class(vol_lbl, "mac-du-tb-lbl");
    gtk_widget_set_halign(vol_lbl, GTK_ALIGN_CENTER);
    gtk_box_append(GTK_BOX(vol_box), pm);
    gtk_box_append(GTK_BOX(vol_box), vol_lbl);
    gtk_box_append(GTK_BOX(hb), vol_box);

    gtk_box_append(GTK_BOX(hb), make_toolbar_action("emblem-ok-symbolic", du_tr("Перша допомога", "Первая помощь", "First Aid"), G_CALLBACK(on_first_aid_clicked), ctx, NULL));
    gtk_box_append(GTK_BOX(hb), make_toolbar_action("mac-pie", du_tr("Розбити на розділи", "Разбить на разделы", "Partition"), G_CALLBACK(on_partition_clicked), ctx, NULL));
    gtk_box_append(GTK_BOX(hb), make_toolbar_action("edit-clear-all-symbolic", du_tr("Стерти", "Стереть", "Erase"), G_CALLBACK(on_erase_clicked), ctx, NULL));
    gtk_box_append(GTK_BOX(hb), make_toolbar_action("edit-undo-symbolic", du_tr("Відновити", "Восстановить", "Restore"), G_CALLBACK(on_restore_clicked), ctx, NULL));
    gtk_box_append(GTK_BOX(hb), make_toolbar_action("media-eject-symbolic", du_tr("Відключити", "Отключить", "Unmount"), G_CALLBACK(on_mount_toggle_clicked), ctx, &ctx->btn_mount_lbl));

    GtkWidget *chev_col = gtk_box_new(GTK_ORIENTATION_VERTICAL, 2);
    gtk_widget_set_valign(chev_col, GTK_ALIGN_START);
    GtkWidget *chev_btn = gtk_button_new_from_icon_name("pan-end-symbolic");
    gtk_widget_add_css_class(chev_btn, "mac-du-circle-btn");
    gtk_widget_set_size_request(chev_btn, 28, 28);
    g_signal_connect(chev_btn, "clicked", G_CALLBACK(on_more_clicked), ctx);
    GtkWidget *chev_sp = gtk_label_new(" ");
    gtk_widget_add_css_class(chev_sp, "mac-du-tb-lbl");
    gtk_box_append(GTK_BOX(chev_col), chev_btn);
    gtk_box_append(GTK_BOX(chev_col), chev_sp);
    gtk_box_append(GTK_BOX(hb), chev_col);

    gtk_box_append(GTK_BOX(right_vbox), hb_handle);

    GtkWidget *content = gtk_box_new(GTK_ORIENTATION_VERTICAL, 12);
    gtk_widget_set_hexpand(content, TRUE);
    gtk_widget_set_vexpand(content, TRUE);
    gtk_widget_set_margin_start(content, 20);
    gtk_widget_set_margin_end(content, 20);
    gtk_widget_set_margin_top(content, 14);
    gtk_widget_set_margin_bottom(content, 16);
    gtk_box_append(GTK_BOX(right_vbox), content);

    GtkWidget *hero = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 14);
    ctx->hero_icon = gtk_drawing_area_new();
    gtk_widget_set_size_request(ctx->hero_icon, 48, 48);
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(ctx->hero_icon), draw_drive_icon_48, NULL, NULL);
    gtk_box_append(GTK_BOX(hero), ctx->hero_icon);

    GtkWidget *hero_mid = gtk_box_new(GTK_ORIENTATION_VERTICAL, 2);
    gtk_widget_set_hexpand(hero_mid, TRUE);
    ctx->title_lbl = gtk_label_new(du_tr("Диск", "Диск", "Disk"));
    gtk_widget_set_halign(ctx->title_lbl, GTK_ALIGN_START);
    gtk_widget_add_css_class(ctx->title_lbl, "mac-du-hero-title");
    ctx->subtitle_lbl = gtk_label_new("—");
    gtk_widget_set_halign(ctx->subtitle_lbl, GTK_ALIGN_START);
    gtk_widget_add_css_class(ctx->subtitle_lbl, "mac-du-hero-sub");
    ctx->os_lbl = gtk_label_new("—");
    gtk_widget_set_halign(ctx->os_lbl, GTK_ALIGN_START);
    gtk_widget_add_css_class(ctx->os_lbl, "mac-du-hero-sub");
    gtk_box_append(GTK_BOX(hero_mid), ctx->title_lbl);
    gtk_box_append(GTK_BOX(hero_mid), ctx->subtitle_lbl);
    gtk_box_append(GTK_BOX(hero_mid), ctx->os_lbl);
    gtk_box_append(GTK_BOX(hero), hero_mid);

    GtkWidget *cap_col = gtk_box_new(GTK_ORIENTATION_VERTICAL, 4);
    ctx->cap_box_lbl = gtk_label_new("0 ГБ");
    gtk_widget_add_css_class(ctx->cap_box_lbl, "mac-du-cap-box");
    ctx->cap_sub_lbl = gtk_label_new(du_tr("ВИКОРИСТОВУЄТЬСЯ СИСТЕМОЮ", "ИСПОЛЬЗУЕТСЯ СИСТЕМОЙ", "USED BY SYSTEM"));
    gtk_widget_add_css_class(ctx->cap_sub_lbl, "mac-du-cap-sub");
    gtk_box_append(GTK_BOX(cap_col), ctx->cap_box_lbl);
    gtk_box_append(GTK_BOX(cap_col), ctx->cap_sub_lbl);
    gtk_box_append(GTK_BOX(hero), cap_col);
    gtk_box_append(GTK_BOX(content), hero);

    ctx->usage_bar = gtk_drawing_area_new();
    gtk_widget_set_size_request(ctx->usage_bar, -1, 16);
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(ctx->usage_bar), draw_usage_bar, ctx, NULL);
    gtk_box_append(GTK_BOX(content), ctx->usage_bar);

    GtkWidget *leg = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 24);
    const char *leg_titles[3] = {du_tr("<span foreground='#248aff'>●</span> Зайнято", "<span foreground='#248aff'>●</span> Занято", "<span foreground='#248aff'>●</span> Used"), du_tr("<span foreground='#8e8e93'>●</span> Інші томи", "<span foreground='#8e8e93'>●</span> Другие тома", "<span foreground='#8e8e93'>●</span> Other Volumes"), "<span foreground='#8e8e93'>○</span> Вільно"};
    GtkWidget **leg_vals[3] = {&ctx->leg_used_val, &ctx->leg_other_val, &ctx->leg_free_val};
    for (int i = 0; i < 3; i++) {
        GtkWidget *col = gtk_box_new(GTK_ORIENTATION_VERTICAL, 2);
        gtk_widget_set_hexpand(col, TRUE);
        GtkWidget *tl = gtk_label_new(NULL);
        gtk_label_set_markup(GTK_LABEL(tl), leg_titles[i]);
        gtk_widget_set_halign(tl, GTK_ALIGN_START);
        gtk_widget_add_css_class(tl, "mac-du-leg-lbl");
        GtkWidget *vl = gtk_label_new("0 ГБ");
        gtk_widget_set_halign(vl, GTK_ALIGN_START);
        gtk_widget_add_css_class(vl, "mac-du-leg-val");
        gtk_box_append(GTK_BOX(col), tl);
        gtk_box_append(GTK_BOX(col), vl);
        gtk_box_append(GTK_BOX(leg), col);
        *leg_vals[i] = vl;
    }
    gtk_box_append(GTK_BOX(content), leg);

    GtkWidget *kv_grid = gtk_grid_new();
    gtk_grid_set_row_spacing(GTK_GRID(kv_grid), 5);
    gtk_grid_set_column_spacing(GTK_GRID(kv_grid), 0);
    gtk_widget_add_css_class(kv_grid, "mac-du-kv-frame");

    GtkWidget *left_rows[5] = {
        make_kv_row(du_tr("Точка підключення:", "Точка подключения:", "Mount Point:"), &ctx->kv_mount),
        make_kv_row(du_tr("Ємність:", "Ёмкость:", "Capacity:"), &ctx->kv_cap),
        make_kv_row(du_tr("Доступно:", "Доступно:", "Available:"), &ctx->kv_avail),
        make_kv_row(du_tr("Зайнято:", "Занято:", "Used:"), &ctx->kv_used),
        make_kv_row(du_tr("Назва:", "Название:", "Name:"), &ctx->kv_label),
    };
    GtkWidget *right_rows[5] = {
        make_kv_row(du_tr("Тип:", "Тип:", "Type:"), &ctx->kv_type),
        make_kv_row(du_tr("Власники:", "Владельцы:", "Owners:"), &ctx->kv_owners),
        make_kv_row(du_tr("Підключення:", "Подключение:", "Connection:"), &ctx->kv_conn),
        make_kv_row(du_tr("Пристрій:", "Устройство:", "Device:"), &ctx->kv_dev),
        make_kv_row("UUID:", &ctx->kv_uuid),
    };
    for (int r = 0; r < 5; r++) {
        gtk_widget_set_hexpand(left_rows[r], TRUE);
        gtk_widget_set_hexpand(right_rows[r], TRUE);
        gtk_grid_attach(GTK_GRID(kv_grid), left_rows[r], 0, r * 2, 1, 1);
        gtk_grid_attach(GTK_GRID(kv_grid), right_rows[r], 2, r * 2, 1, 1);
        if (r < 4) {
            GtkWidget *sh1 = gtk_separator_new(GTK_ORIENTATION_HORIZONTAL);
            gtk_widget_add_css_class(sh1, "mac-du-kv-sep-h");
            gtk_grid_attach(GTK_GRID(kv_grid), sh1, 0, r * 2 + 1, 1, 1);
            GtkWidget *sh2 = gtk_separator_new(GTK_ORIENTATION_HORIZONTAL);
            gtk_widget_add_css_class(sh2, "mac-du-kv-sep-h");
            gtk_grid_attach(GTK_GRID(kv_grid), sh2, 2, r * 2 + 1, 1, 1);
        }
    }
    GtkWidget *sv = gtk_separator_new(GTK_ORIENTATION_VERTICAL);
    gtk_widget_add_css_class(sv, "mac-du-kv-sep-v");
    gtk_grid_attach(GTK_GRID(kv_grid), sv, 1, 0, 1, 9);
    gtk_box_append(GTK_BOX(content), kv_grid);

    if (ctx->entry_count > 0) {
        for (int i = 0; i < ctx->entry_count; i++) {
            if (g_strcmp0(ctx->entries[i].mountpoint, "/") == 0) {
                ctx->selected_idx = i;
                break;
            }
        }
        for (GtkWidget *r = gtk_widget_get_first_child(ctx->sidebar_list); r != NULL; r = gtk_widget_get_next_sibling(r)) {
            if (GPOINTER_TO_INT(g_object_get_data(G_OBJECT(r), "disk_idx")) == ctx->selected_idx &&
                gtk_list_box_row_get_selectable(GTK_LIST_BOX_ROW(r))) {
                gtk_list_box_select_row(GTK_LIST_BOX(ctx->sidebar_list), GTK_LIST_BOX_ROW(r));
                break;
            }
        }
        refresh_details(ctx);
    }

    gtk_window_present(GTK_WINDOW(window));
}

int main(int argc, char **argv)
{
    adw_init();
    install_mac_tahoe_switch_hooks();
    install_mac_tahoe_slider_hooks();
    GtkApplication *app = gtk_application_new("org.gnome.DiskUtility", G_APPLICATION_DEFAULT_FLAGS);
    g_signal_connect(app, "activate", G_CALLBACK(on_activate), NULL);
    int status = g_application_run(G_APPLICATION(app), argc, argv);
    g_object_unref(app);
    return status;
}
