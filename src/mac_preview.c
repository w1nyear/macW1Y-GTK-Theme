/* SPDX-License-Identifier: GPL-3.0-or-later */
/* mac-preview — Native C GTK4/Libadwaita Preview app (Images & PDF) for macW1Y */

#include <adwaita.h>
#include <cairo.h>
#include <dlfcn.h>
#include <gdk-pixbuf/gdk-pixbuf.h>
#include <gio/gio.h>
#include <gtk/gtk.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "mac_i18n.h"

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

static const char *APP_CSS =
    "window.mac-preview-win,\n"
    "window.mac-preview-win.background {\n"
    "    background-color: @window_bg_color;\n"
    "    background-image: none;\n"
    "}\n"
    "window.mac-preview-win .content-pane,\n"
    "window.mac-preview-win .content-pane scrolledwindow,\n"
    "window.mac-preview-win .content-pane > box {\n"
    "    background-color: @window_bg_color;\n"
    "    background-image: none;\n"
    "}\n"
    "window.mac-preview-win .sidebar-pane {\n"
    "    background-color: alpha(@window_bg_color, 0.72);\n"
    "    border-right: 1px solid alpha(currentColor, 0.10);\n"
    "}\n"
    "window.mac-preview-win headerbar button.circular,\n"
    "window.mac-preview-win headerbar togglebutton.circular {\n"
    "    min-width: 32px;\n"
    "    min-height: 32px;\n"
    "    border-radius: 9999px;\n"
    "    padding: 0;\n"
    "}\n"
    "window.mac-preview-win headerbar button.mac-preview-save {\n"
    "    background-color: @accent_bg_color;\n"
    "    background: @accent_bg_color;\n"
    "    color: @accent_fg_color;\n"
    "    font-weight: 600;\n"
    "    min-height: 32px;\n"
    "    padding: 0 16px;\n"
    "    border-radius: 9999px;\n"
    "    border: none;\n"
    "}\n"
    "window.mac-preview-win headerbar button.mac-preview-save:disabled {\n"
    "    background-color: alpha(currentColor, 0.12);\n"
    "    background: alpha(currentColor, 0.12);\n"
    "    color: alpha(currentColor, 0.42);\n"
    "}\n"
    "window.mac-preview-win headerbar { min-height: 52px; }\n"
    ".mac-preview-title { font-weight: 700; font-size: 13px; line-height: 16px; margin: 0; padding: 0; }\n"
    ".mac-preview-sub { font-size: 11px; line-height: 13px; margin: 0; padding: 0; opacity: 0.65; }\n"
    ".mac-preview-thumb-list row { border-radius: 8px; padding: 6px; margin: 4px 8px; }\n"
    ".mac-preview-thumb-list row:selected {\n"
    "    background-color: alpha(@accent_bg_color, 0.22);\n"
    "    outline: 2px solid @accent_bg_color;\n"
    "}\n";

/* Runtime Poppler loader so build succeeds on every distro without poppler-glib-dev */
typedef struct {
    void *dl;
    gpointer (*doc_new_from_file)(const char *uri, const char *password, GError **err);
    int (*doc_get_n_pages)(gpointer doc);
    gpointer (*doc_get_page)(gpointer doc, int index);
    void (*page_get_size)(gpointer page, double *w, double *h);
    void (*page_render)(gpointer page, cairo_t *cr);
} PopplerApi;

static PopplerApi g_pop = { 0 };
static gboolean g_pop_tried = FALSE;

static gboolean ensure_poppler(void) {
    if (g_pop_tried) return g_pop.dl != NULL;
    g_pop_tried = TRUE;
    static const char *names[] = { "libpoppler-glib.so.8", "libpoppler-glib.so", NULL };
    for (int i = 0; names[i]; i++) {
        g_pop.dl = dlopen(names[i], RTLD_LAZY | RTLD_LOCAL);
        if (g_pop.dl) break;
    }
    if (!g_pop.dl) return FALSE;
    g_pop.doc_new_from_file = dlsym(g_pop.dl, "poppler_document_new_from_file");
    g_pop.doc_get_n_pages = dlsym(g_pop.dl, "poppler_document_get_n_pages");
    g_pop.doc_get_page = dlsym(g_pop.dl, "poppler_document_get_page");
    g_pop.page_get_size = dlsym(g_pop.dl, "poppler_page_get_size");
    g_pop.page_render = dlsym(g_pop.dl, "poppler_page_render");
    if (!g_pop.doc_new_from_file || !g_pop.doc_get_n_pages || !g_pop.doc_get_page ||
        !g_pop.page_get_size || !g_pop.page_render) {
        dlclose(g_pop.dl);
        g_pop.dl = NULL;
        return FALSE;
    }
    return TRUE;
}

typedef struct {
    double x, y;
} Pt;

typedef struct {
    GtkWidget *window;
    AdwOverlaySplitView *split;
    GtkWidget *side_header;
    GtkWidget *header;
    GtkWidget *sidebar_btn;
    GtkWidget *save_btn;
    GtkWidget *title_lbl;
    GtkWidget *sub_lbl;
    GtkWidget *thumb_list;
    GtkWidget *view_stack;
    GtkWidget *canvas;

    char *file_path;
    GdkPixbuf *pixbuf;
    gpointer pdf_doc;
    int page_index;
    double zoom;
    gboolean fit_mode;
    int rotation;
    gboolean markup_enabled;
    double drag_ox, drag_oy;
    GPtrArray *strokes;
    GArray *active_stroke;
} PreviewState;

typedef struct {
    PreviewState *s;
    gpointer page;
    double orig_w;
    double orig_h;
} ThumbCtx;

static void sync_title_buttons(PreviewState *s) {
    gboolean show_sb = adw_overlay_split_view_get_show_sidebar(s->split);
    adw_header_bar_set_show_start_title_buttons(ADW_HEADER_BAR(s->side_header), show_sb);
    adw_header_bar_set_show_start_title_buttons(ADW_HEADER_BAR(s->header), !show_sb);
    adw_header_bar_set_show_end_title_buttons(ADW_HEADER_BAR(s->header), TRUE);
}

static void on_split_sidebar_notify(GObject *obj G_GNUC_UNUSED, GParamSpec *pspec G_GNUC_UNUSED, gpointer user_data) {
    PreviewState *s = (PreviewState *)user_data;
    gboolean show_sb = adw_overlay_split_view_get_show_sidebar(s->split);
    if (gtk_toggle_button_get_active(GTK_TOGGLE_BUTTON(s->sidebar_btn)) != show_sb) {
        gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(s->sidebar_btn), show_sb);
    }
    sync_title_buttons(s);
}

static void on_sidebar_btn_toggled(GtkToggleButton *btn, gpointer user_data) {
    PreviewState *s = (PreviewState *)user_data;
    adw_overlay_split_view_set_show_sidebar(s->split, gtk_toggle_button_get_active(btn));
    sync_title_buttons(s);
}

static void draw_pdf_thumb(GtkDrawingArea *area G_GNUC_UNUSED, cairo_t *cr, int w, int h, gpointer user_data) {
    ThumbCtx *tc = (ThumbCtx *)user_data;
    cairo_set_source_rgb(cr, 1.0, 1.0, 1.0);
    cairo_rectangle(cr, 0, 0, w, h);
    cairo_fill(cr);
    if (tc->page && tc->orig_w > 0 && tc->orig_h > 0 && g_pop.page_render) {
        cairo_scale(cr, (double)w / tc->orig_w, (double)h / tc->orig_h);
        g_pop.page_render(tc->page, cr);
    }
}

static void thumb_ctx_free(gpointer data) {
    ThumbCtx *tc = (ThumbCtx *)data;
    if (!tc) return;
    if (tc->page) g_object_unref(tc->page);
    g_free(tc);
}

static void clear_thumbs(PreviewState *s) {
    GtkListBoxRow *row;
    while ((row = gtk_list_box_get_row_at_index(GTK_LIST_BOX(s->thumb_list), 0)) != NULL) {
        gtk_list_box_remove(GTK_LIST_BOX(s->thumb_list), GTK_WIDGET(row));
    }
}

static void clear_strokes(PreviewState *s) {
    if (s->strokes) {
        for (guint i = 0; i < s->strokes->len; i++) {
            g_array_free((GArray *)g_ptr_array_index(s->strokes, i), TRUE);
        }
        g_ptr_array_set_size(s->strokes, 0);
    }
    s->active_stroke = NULL;
}

static void get_current_dims(PreviewState *s, double *out_w, double *out_h) {
    double pw = 0.0, ph = 0.0;
    if (s->pdf_doc && g_pop.doc_get_page && g_pop.page_get_size) {
        gpointer page = g_pop.doc_get_page(s->pdf_doc, s->page_index);
        if (page) {
            g_pop.page_get_size(page, &pw, &ph);
            g_object_unref(page);
        }
    } else if (s->pixbuf) {
        pw = (double)gdk_pixbuf_get_width(s->pixbuf);
        ph = (double)gdk_pixbuf_get_height(s->pixbuf);
    }
    if ((s->rotation % 180) != 0) {
        *out_w = ph;
        *out_h = pw;
    } else {
        *out_w = pw;
        *out_h = ph;
    }
}

static void on_draw(GtkDrawingArea *area G_GNUC_UNUSED, cairo_t *cr, int w, int h, gpointer user_data) {
    PreviewState *s = (PreviewState *)user_data;
    double iw = 0.0, ih = 0.0;
    get_current_dims(s, &iw, &ih);
    if (iw <= 0.0 || ih <= 0.0) return;

    double scale = s->fit_mode ? MIN((w - 32.0) / iw, (h - 32.0) / ih) : s->zoom;
    scale = MAX(0.05, scale);
    double dw = iw * scale, dh = ih * scale;
    double ox = (w - dw) * 0.5, oy = (h - dh) * 0.5;

    cairo_save(cr);
    cairo_translate(cr, w * 0.5, h * 0.5);
    cairo_rotate(cr, s->rotation * M_PI / 180.0);
    cairo_scale(cr, scale, scale);

    if (s->pdf_doc && g_pop.doc_get_page && g_pop.page_get_size && g_pop.page_render) {
        gpointer page = g_pop.doc_get_page(s->pdf_doc, s->page_index);
        if (page) {
            double pw = 0.0, ph = 0.0;
            g_pop.page_get_size(page, &pw, &ph);
            cairo_translate(cr, -pw * 0.5, -ph * 0.5);
            cairo_set_source_rgb(cr, 1.0, 1.0, 1.0);
            cairo_rectangle(cr, 0, 0, pw, ph);
            cairo_fill(cr);
            g_pop.page_render(page, cr);
            g_object_unref(page);
        }
    } else if (s->pixbuf) {
        double pw = (double)gdk_pixbuf_get_width(s->pixbuf);
        double ph = (double)gdk_pixbuf_get_height(s->pixbuf);
        cairo_translate(cr, -pw * 0.5, -ph * 0.5);
        gdk_cairo_set_source_pixbuf(cr, s->pixbuf, 0, 0);
        cairo_paint(cr);
    }
    cairo_restore(cr);

    if (s->strokes && s->strokes->len > 0) {
        cairo_save(cr);
        cairo_set_source_rgba(cr, 0.95, 0.22, 0.22, 0.92);
        cairo_set_line_width(cr, 3.0);
        cairo_set_line_cap(cr, CAIRO_LINE_CAP_ROUND);
        cairo_set_line_join(cr, CAIRO_LINE_JOIN_ROUND);
        for (guint i = 0; i < s->strokes->len; i++) {
            GArray *st = (GArray *)g_ptr_array_index(s->strokes, i);
            if (st->len < 2) continue;
            Pt p0 = g_array_index(st, Pt, 0);
            cairo_move_to(cr, ox + p0.x * dw, oy + p0.y * dh);
            for (guint j = 1; j < st->len; j++) {
                Pt pj = g_array_index(st, Pt, j);
                cairo_line_to(cr, ox + pj.x * dw, oy + pj.y * dh);
            }
            cairo_stroke(cr);
        }
        cairo_restore(cr);
    }
}

static gboolean to_norm(PreviewState *s, double x, double y, Pt *out) {
    int w = gtk_widget_get_width(s->canvas);
    int h = gtk_widget_get_height(s->canvas);
    double iw = 0.0, ih = 0.0;
    get_current_dims(s, &iw, &ih);
    if (iw <= 0.0 || ih <= 0.0) return FALSE;
    double scale = s->fit_mode ? MIN((w - 32.0) / iw, (h - 32.0) / ih) : s->zoom;
    scale = MAX(0.05, scale);
    double dw = iw * scale, dh = ih * scale;
    double ox = (w - dw) * 0.5, oy = (h - dh) * 0.5;
    out->x = (x - ox) / MAX(1.0, dw);
    out->y = (y - oy) / MAX(1.0, dh);
    return TRUE;
}

static void on_drag_begin(GtkGestureDrag *g G_GNUC_UNUSED, double x, double y, gpointer user_data) {
    PreviewState *s = (PreviewState *)user_data;
    if (!s->markup_enabled) return;
    s->drag_ox = x;
    s->drag_oy = y;
    Pt pt;
    if (to_norm(s, x, y, &pt)) {
        GArray *st = g_array_new(FALSE, FALSE, sizeof(Pt));
        g_array_append_val(st, pt);
        g_ptr_array_add(s->strokes, st);
        s->active_stroke = st;
    }
}

static void on_drag_update(GtkGestureDrag *g G_GNUC_UNUSED, double dx, double dy, gpointer user_data) {
    PreviewState *s = (PreviewState *)user_data;
    if (!s->markup_enabled || !s->active_stroke) return;
    Pt pt;
    if (to_norm(s, s->drag_ox + dx, s->drag_oy + dy, &pt)) {
        g_array_append_val(s->active_stroke, pt);
        gtk_widget_queue_draw(s->canvas);
    }
}

static void on_drag_end(GtkGestureDrag *g G_GNUC_UNUSED, double dx G_GNUC_UNUSED, double dy G_GNUC_UNUSED, gpointer user_data) {
    ((PreviewState *)user_data)->active_stroke = NULL;
}

static void on_thumb_selected(GtkListBox *lb G_GNUC_UNUSED, GtkListBoxRow *row, gpointer user_data) {
    PreviewState *s = (PreviewState *)user_data;
    if (!row) return;
    s->page_index = GPOINTER_TO_INT(g_object_get_data(G_OBJECT(row), "mac_prev_page_idx"));
    gtk_widget_queue_draw(s->canvas);
}

static void load_file(PreviewState *s, const char *path) {
    if (!path || !g_file_test(path, G_FILE_TEST_IS_REGULAR)) return;
    g_free(s->file_path);
    s->file_path = g_canonicalize_filename(path, NULL);
    g_clear_object(&s->pixbuf);
    g_clear_object(&s->pdf_doc);
    s->page_index = 0;
    s->rotation = 0;
    s->fit_mode = TRUE;
    s->zoom = 1.0;
    clear_strokes(s);
    clear_thumbs(s);

    char *base = g_path_get_basename(s->file_path);
    gtk_label_set_text(GTK_LABEL(s->title_lbl), base);
    char *low = g_ascii_strdown(base, -1);
    g_free(base);

    if (g_str_has_suffix(low, ".pdf") && ensure_poppler()) {
        char *uri = g_filename_to_uri(s->file_path, NULL, NULL);
        if (uri) {
            s->pdf_doc = g_pop.doc_new_from_file(uri, NULL, NULL);
            g_free(uri);
        }
        if (s->pdf_doc) {
            int n = g_pop.doc_get_n_pages(s->pdf_doc);
            char *sub = g_strdup_printf("%d %s", n, mac_tr("preview_pages", "pages"));
            gtk_label_set_text(GTK_LABEL(s->sub_lbl), sub);
            g_free(sub);
            int limit = MIN(n, 60);
            for (int i = 0; i < limit; i++) {
                gpointer page = g_pop.doc_get_page(s->pdf_doc, i);
                if (!page) continue;
                double pw = 0.0, ph = 0.0;
                g_pop.page_get_size(page, &pw, &ph);
                int tw = 110;
                int th = MAX(40, (int)(tw * ph / MAX(1.0, pw)));
                GtkWidget *da = gtk_drawing_area_new();
                gtk_drawing_area_set_content_width(GTK_DRAWING_AREA(da), tw);
                gtk_drawing_area_set_content_height(GTK_DRAWING_AREA(da), th);
                ThumbCtx *tc = g_new0(ThumbCtx, 1);
                tc->s = s;
                tc->page = page;
                tc->orig_w = pw;
                tc->orig_h = ph;
                gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(da), draw_pdf_thumb, tc, thumb_ctx_free);
                GtkWidget *box = gtk_box_new(GTK_ORIENTATION_VERTICAL, 4);
                gtk_box_append(GTK_BOX(box), da);
                char *pnum = g_strdup_printf("%d", i + 1);
                GtkWidget *lbl = gtk_label_new(pnum);
                gtk_widget_add_css_class(lbl, "mac-preview-sub");
                gtk_box_append(GTK_BOX(box), lbl);
                g_free(pnum);
                GtkWidget *row = gtk_list_box_row_new();
                g_object_set_data(G_OBJECT(row), "mac_prev_page_idx", GINT_TO_POINTER(i));
                gtk_list_box_row_set_child(GTK_LIST_BOX_ROW(row), box);
                gtk_list_box_append(GTK_LIST_BOX(s->thumb_list), row);
                if (i == 0) gtk_list_box_select_row(GTK_LIST_BOX(s->thumb_list), GTK_LIST_BOX_ROW(row));
            }
            adw_overlay_split_view_set_show_sidebar(s->split, n > 1);
            gtk_widget_set_sensitive(s->save_btn, FALSE);
        }
    } else {
        s->pixbuf = gdk_pixbuf_new_from_file(s->file_path, NULL);
        if (s->pixbuf) {
            int pw = gdk_pixbuf_get_width(s->pixbuf);
            int ph = gdk_pixbuf_get_height(s->pixbuf);
            char *sub = g_strdup_printf("%d \xc3\x97 %d", pw, ph);
            gtk_label_set_text(GTK_LABEL(s->sub_lbl), sub);
            g_free(sub);
            int tw = 110;
            int th = MAX(40, (int)(tw * ph / MAX(1, pw)));
            GdkPixbuf *spb = gdk_pixbuf_scale_simple(s->pixbuf, tw, th, GDK_INTERP_BILINEAR);
            if (spb) {
                GdkTexture *tex = gdk_texture_new_for_pixbuf(spb);
                GtkWidget *pic = gtk_picture_new_for_paintable(GDK_PAINTABLE(tex));
                gtk_picture_set_can_shrink(GTK_PICTURE(pic), TRUE);
                GtkWidget *row = gtk_list_box_row_new();
                gtk_list_box_row_set_child(GTK_LIST_BOX_ROW(row), pic);
                gtk_list_box_append(GTK_LIST_BOX(s->thumb_list), row);
                gtk_list_box_select_row(GTK_LIST_BOX(s->thumb_list), GTK_LIST_BOX_ROW(row));
                g_object_unref(tex);
                g_object_unref(spb);
            }
            adw_overlay_split_view_set_show_sidebar(s->split, FALSE);
            gtk_widget_set_sensitive(s->save_btn, TRUE);
        }
    }
    g_free(low);
    gtk_stack_set_visible_child_name(GTK_STACK(s->view_stack), "viewer");
    sync_title_buttons(s);
    gtk_widget_queue_draw(s->canvas);
}

static void on_file_chosen(GObject *src, GAsyncResult *res, gpointer user_data) {
    PreviewState *s = (PreviewState *)user_data;
    GFile *gf = gtk_file_dialog_open_finish(GTK_FILE_DIALOG(src), res, NULL);
    if (gf) {
        char *path = g_file_get_path(gf);
        if (path) {
            load_file(s, path);
            g_free(path);
        }
        g_object_unref(gf);
    }
}

static void on_open_clicked(GtkButton *btn G_GNUC_UNUSED, gpointer user_data) {
    PreviewState *s = (PreviewState *)user_data;
    GtkFileDialog *dlg = gtk_file_dialog_new();
    gtk_file_dialog_set_title(dlg, mac_tr("preview_title", "Preview"));
    GtkFileFilter *flt = gtk_file_filter_new();
    gtk_file_filter_set_name(flt, "Images & PDF");
    static const char *mimes[] = { "image/png", "image/jpeg", "image/webp", "image/bmp", "image/gif", "image/svg+xml", "application/pdf", NULL };
    for (int i = 0; mimes[i]; i++) gtk_file_filter_add_mime_type(flt, mimes[i]);
    GListStore *store = g_list_store_new(GTK_TYPE_FILE_FILTER);
    g_list_store_append(store, flt);
    gtk_file_dialog_set_filters(dlg, G_LIST_MODEL(store));
    g_object_unref(flt);
    g_object_unref(store);
    gtk_file_dialog_open(dlg, GTK_WINDOW(s->window), NULL, on_file_chosen, s);
    g_object_unref(dlg);
}

static void on_rotate_left(GtkButton *b G_GNUC_UNUSED, gpointer u) {
    PreviewState *s = (PreviewState *)u;
    s->rotation = (s->rotation + 270) % 360;
    gtk_widget_queue_draw(s->canvas);
}

static void on_rotate_right(GtkButton *b G_GNUC_UNUSED, gpointer u) {
    PreviewState *s = (PreviewState *)u;
    s->rotation = (s->rotation + 90) % 360;
    gtk_widget_queue_draw(s->canvas);
}

static void on_zoom_in(GtkButton *b G_GNUC_UNUSED, gpointer u) {
    PreviewState *s = (PreviewState *)u;
    s->fit_mode = FALSE;
    s->zoom = CLAMP(s->zoom * 1.25, 0.15, 6.0);
    gtk_widget_queue_draw(s->canvas);
}

static void on_zoom_out(GtkButton *b G_GNUC_UNUSED, gpointer u) {
    PreviewState *s = (PreviewState *)u;
    s->fit_mode = FALSE;
    s->zoom = CLAMP(s->zoom / 1.25, 0.15, 6.0);
    gtk_widget_queue_draw(s->canvas);
}

static void on_zoom_fit(GtkButton *b G_GNUC_UNUSED, gpointer u) {
    PreviewState *s = (PreviewState *)u;
    s->fit_mode = TRUE;
    s->zoom = 1.0;
    gtk_widget_queue_draw(s->canvas);
}

static void on_markup_toggled(GtkToggleButton *b, gpointer u) {
    ((PreviewState *)u)->markup_enabled = gtk_toggle_button_get_active(b);
}

static void on_save_clicked(GtkButton *b G_GNUC_UNUSED, gpointer u) {
    PreviewState *s = (PreviewState *)u;
    if (!s->pixbuf || !s->file_path) return;
    GdkPixbuf *out = s->pixbuf;
    int steps = (s->rotation / 90) % 4;
    if (steps == 1) out = gdk_pixbuf_rotate_simple(s->pixbuf, GDK_PIXBUF_ROTATE_CLOCKWISE);
    else if (steps == 2) out = gdk_pixbuf_rotate_simple(s->pixbuf, GDK_PIXBUF_ROTATE_UPSIDEDOWN);
    else if (steps == 3) out = gdk_pixbuf_rotate_simple(s->pixbuf, GDK_PIXBUF_ROTATE_COUNTERCLOCKWISE);

    char *low = g_ascii_strdown(s->file_path, -1);
    const char *fmt = (g_str_has_suffix(low, ".jpg") || g_str_has_suffix(low, ".jpeg")) ? "jpeg" : "png";
    g_free(low);
    gdk_pixbuf_save(out, s->file_path, fmt, NULL, NULL);
    char *sub = g_strdup_printf("%d \xc3\x97 %d \xe2\x80\xa2 %s",
                                gdk_pixbuf_get_width(out), gdk_pixbuf_get_height(out),
                                mac_tr("preview_saved", "Saved"));
    gtk_label_set_text(GTK_LABEL(s->sub_lbl), sub);
    g_free(sub);
    if (out != s->pixbuf) g_object_unref(out);
}

static void on_activate(GtkApplication *app, gpointer user_data) {
    const char *initial_path = (const char *)user_data;

    GtkCssProvider *prov = gtk_css_provider_new();
    gtk_css_provider_load_from_string(prov, APP_CSS);
    GdkDisplay *dpy = gdk_display_get_default();
    if (dpy) {
        gtk_style_context_add_provider_for_display(dpy, GTK_STYLE_PROVIDER(prov), GTK_STYLE_PROVIDER_PRIORITY_USER + 2);
    }
    g_object_unref(prov);

    PreviewState *s = g_new0(PreviewState, 1);
    s->zoom = 1.0;
    s->fit_mode = TRUE;
    s->strokes = g_ptr_array_new();

    s->window = adw_application_window_new(app);
    gtk_window_set_default_size(GTK_WINDOW(s->window), 960, 680);
    gtk_widget_add_css_class(s->window, "mac-preview-win");

    s->split = ADW_OVERLAY_SPLIT_VIEW(adw_overlay_split_view_new());
    adw_overlay_split_view_set_min_sidebar_width(s->split, 170);
    adw_overlay_split_view_set_max_sidebar_width(s->split, 220);
    adw_application_window_set_content(ADW_APPLICATION_WINDOW(s->window), GTK_WIDGET(s->split));

    GtkWidget *side_box = gtk_box_new(GTK_ORIENTATION_VERTICAL, 0);
    gtk_widget_add_css_class(side_box, "sidebar-pane");
    s->side_header = adw_header_bar_new();
    adw_header_bar_set_decoration_layout(ADW_HEADER_BAR(s->side_header), "close,minimize,maximize:");
    adw_header_bar_set_show_start_title_buttons(ADW_HEADER_BAR(s->side_header), TRUE);
    adw_header_bar_set_show_end_title_buttons(ADW_HEADER_BAR(s->side_header), FALSE);
    gtk_box_append(GTK_BOX(side_box), s->side_header);

    GtkWidget *side_scroll = gtk_scrolled_window_new();
    gtk_widget_set_vexpand(side_scroll, TRUE);
    gtk_box_append(GTK_BOX(side_box), side_scroll);

    s->thumb_list = gtk_list_box_new();
    gtk_widget_add_css_class(s->thumb_list, "navigation-sidebar");
    gtk_widget_add_css_class(s->thumb_list, "mac-preview-thumb-list");
    g_signal_connect(s->thumb_list, "row-selected", G_CALLBACK(on_thumb_selected), s);
    gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(side_scroll), s->thumb_list);
    adw_overlay_split_view_set_sidebar(s->split, side_box);

    GtkWidget *content_box = gtk_box_new(GTK_ORIENTATION_VERTICAL, 0);
    gtk_widget_add_css_class(content_box, "content-pane");
    s->header = adw_header_bar_new();
    adw_header_bar_set_decoration_layout(ADW_HEADER_BAR(s->header), "close,minimize,maximize:");
    adw_header_bar_set_show_start_title_buttons(ADW_HEADER_BAR(s->header), TRUE);
    adw_header_bar_set_show_end_title_buttons(ADW_HEADER_BAR(s->header), TRUE);

    s->sidebar_btn = gtk_toggle_button_new();
    gtk_button_set_icon_name(GTK_BUTTON(s->sidebar_btn), "sidebar-show-symbolic");
    gtk_widget_add_css_class(s->sidebar_btn, "circular");
    g_signal_connect(s->sidebar_btn, "toggled", G_CALLBACK(on_sidebar_btn_toggled), s);
    adw_header_bar_pack_start(ADW_HEADER_BAR(s->header), s->sidebar_btn);

    GtkWidget *open_btn = gtk_button_new_from_icon_name("document-open-symbolic");
    gtk_widget_add_css_class(open_btn, "circular");
    gtk_widget_set_tooltip_text(open_btn, mac_tr("action_open", "Open"));
    g_signal_connect(open_btn, "clicked", G_CALLBACK(on_open_clicked), s);
    adw_header_bar_pack_start(ADW_HEADER_BAR(s->header), open_btn);

    GtkWidget *tbox = gtk_box_new(GTK_ORIENTATION_VERTICAL, 0);
    s->title_lbl = gtk_label_new(mac_tr("preview_title", "Preview"));
    gtk_widget_add_css_class(s->title_lbl, "mac-preview-title");
    s->sub_lbl = gtk_label_new("");
    gtk_widget_add_css_class(s->sub_lbl, "mac-preview-sub");
    gtk_widget_set_valign(tbox, GTK_ALIGN_CENTER);
    gtk_box_append(GTK_BOX(tbox), s->title_lbl);
    gtk_box_append(GTK_BOX(tbox), s->sub_lbl);
    adw_header_bar_set_title_widget(ADW_HEADER_BAR(s->header), tbox);

    GtkWidget *rl = gtk_button_new_from_icon_name("object-rotate-left-symbolic");
    gtk_widget_add_css_class(rl, "circular");
    gtk_widget_set_tooltip_text(rl, mac_tr("preview_rotate_left", "Rotate Left"));
    g_signal_connect(rl, "clicked", G_CALLBACK(on_rotate_left), s);
    adw_header_bar_pack_end(ADW_HEADER_BAR(s->header), rl);

    GtkWidget *rr = gtk_button_new_from_icon_name("object-rotate-right-symbolic");
    gtk_widget_add_css_class(rr, "circular");
    gtk_widget_set_tooltip_text(rr, mac_tr("preview_rotate_right", "Rotate Right"));
    g_signal_connect(rr, "clicked", G_CALLBACK(on_rotate_right), s);
    adw_header_bar_pack_end(ADW_HEADER_BAR(s->header), rr);

    GtkWidget *zi = gtk_button_new_from_icon_name("zoom-in-symbolic");
    gtk_widget_add_css_class(zi, "circular");
    g_signal_connect(zi, "clicked", G_CALLBACK(on_zoom_in), s);
    adw_header_bar_pack_end(ADW_HEADER_BAR(s->header), zi);

    GtkWidget *zf = gtk_button_new_from_icon_name("zoom-fit-best-symbolic");
    gtk_widget_add_css_class(zf, "circular");
    g_signal_connect(zf, "clicked", G_CALLBACK(on_zoom_fit), s);
    adw_header_bar_pack_end(ADW_HEADER_BAR(s->header), zf);

    GtkWidget *zo = gtk_button_new_from_icon_name("zoom-out-symbolic");
    gtk_widget_add_css_class(zo, "circular");
    g_signal_connect(zo, "clicked", G_CALLBACK(on_zoom_out), s);
    adw_header_bar_pack_end(ADW_HEADER_BAR(s->header), zo);

    GtkWidget *mk = gtk_toggle_button_new();
    gtk_button_set_icon_name(GTK_BUTTON(mk), "document-edit-symbolic");
    gtk_widget_add_css_class(mk, "circular");
    gtk_widget_set_tooltip_text(mk, mac_tr("preview_markup", "Markup"));
    g_signal_connect(mk, "toggled", G_CALLBACK(on_markup_toggled), s);
    adw_header_bar_pack_end(ADW_HEADER_BAR(s->header), mk);

    s->save_btn = gtk_button_new_with_label(mac_tr("preview_save", "Save"));
    gtk_widget_add_css_class(s->save_btn, "suggested-action");
    gtk_widget_add_css_class(s->save_btn, "pill");
    gtk_widget_add_css_class(s->save_btn, "mac-preview-save");
    gtk_widget_set_sensitive(s->save_btn, FALSE);
    g_signal_connect(s->save_btn, "clicked", G_CALLBACK(on_save_clicked), s);
    adw_header_bar_pack_end(ADW_HEADER_BAR(s->header), s->save_btn);

    gtk_box_append(GTK_BOX(content_box), s->header);

    s->view_stack = gtk_stack_new();
    gtk_widget_set_vexpand(s->view_stack, TRUE);
    gtk_widget_set_hexpand(s->view_stack, TRUE);
    gtk_box_append(GTK_BOX(content_box), s->view_stack);

    GtkWidget *empty = adw_status_page_new();
    adw_status_page_set_icon_name(ADW_STATUS_PAGE(empty), "image-x-generic-symbolic");
    adw_status_page_set_title(ADW_STATUS_PAGE(empty), mac_tr("preview_title", "Preview"));
    adw_status_page_set_description(ADW_STATUS_PAGE(empty), mac_tr("preview_no_file", "Open an image or PDF"));
    GtkWidget *eopen = gtk_button_new_with_label(mac_tr("action_open", "Open"));
    gtk_widget_add_css_class(eopen, "suggested-action");
    gtk_widget_add_css_class(eopen, "pill");
    gtk_widget_set_halign(eopen, GTK_ALIGN_CENTER);
    g_signal_connect(eopen, "clicked", G_CALLBACK(on_open_clicked), s);
    adw_status_page_set_child(ADW_STATUS_PAGE(empty), eopen);
    gtk_stack_add_named(GTK_STACK(s->view_stack), empty, "empty");

    GtkWidget *scroll = gtk_scrolled_window_new();
    gtk_widget_set_vexpand(scroll, TRUE);
    gtk_widget_set_hexpand(scroll, TRUE);
    gtk_stack_add_named(GTK_STACK(s->view_stack), scroll, "viewer");

    s->canvas = gtk_drawing_area_new();
    gtk_widget_set_vexpand(s->canvas, TRUE);
    gtk_widget_set_hexpand(s->canvas, TRUE);
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(s->canvas), on_draw, s, NULL);
    gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(scroll), s->canvas);

    GtkGesture *drag = gtk_gesture_drag_new();
    g_signal_connect(drag, "drag-begin", G_CALLBACK(on_drag_begin), s);
    g_signal_connect(drag, "drag-update", G_CALLBACK(on_drag_update), s);
    g_signal_connect(drag, "drag-end", G_CALLBACK(on_drag_end), s);
    gtk_widget_add_controller(s->canvas, GTK_EVENT_CONTROLLER(drag));

    adw_overlay_split_view_set_content(s->split, content_box);
    g_signal_connect(s->split, "notify::show-sidebar", G_CALLBACK(on_split_sidebar_notify), s);
    adw_overlay_split_view_set_show_sidebar(s->split, FALSE);
    sync_title_buttons(s);

    if (initial_path && g_file_test(initial_path, G_FILE_TEST_IS_REGULAR)) {
        load_file(s, initial_path);
    } else {
        gtk_label_set_text(GTK_LABEL(s->sub_lbl), mac_tr("preview_no_file", "Open an image or PDF"));
        gtk_stack_set_visible_child_name(GTK_STACK(s->view_stack), "empty");
    }

    gtk_window_present(GTK_WINDOW(s->window));
}

int main(int argc, char **argv) {
    const char *path = (argc > 1 && strcmp(argv[1], "--help") != 0) ? argv[1] : NULL;
    if (argc > 1 && (strcmp(argv[1], "--help") == 0 || strcmp(argv[1], "-h") == 0)) {
        printf("Usage: mac-preview [image-or-pdf]\n");
        return 0;
    }
    AdwApplication *app = adw_application_new("org.macw1y.Preview", G_APPLICATION_NON_UNIQUE);
    g_signal_connect(app, "activate", G_CALLBACK(on_activate), (gpointer)path);
    int rc = g_application_run(G_APPLICATION(app), 0, NULL);
    g_object_unref(app);
    return rc;
}
