#define _GNU_SOURCE
#include <cairo.h>
#include <dlfcn.h>
#include <gio/gio.h>
#include <gtk/gtk.h>
#include <adwaita.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

extern char *program_invocation_short_name;

static gboolean is_text_editor(void)
{
    static int cached = -1;
    if (cached != -1) return cached;
    const char *prg = program_invocation_short_name;
    if (prg && (strcmp(prg, "gnome-text-editor") == 0 ||
                strcmp(prg, "gnome-text-editor.orig") == 0 ||
                strcmp(prg, "org.gnome.TextEditor") == 0)) {
        cached = 1;
    } else {
        cached = 0;
    }
    return cached;
}

__attribute__((constructor))
void init_mac_textedit(void)
{
    if (is_text_editor()) {
        unsetenv("LD_PRELOAD");
    }
}

typedef struct {
    GtkWidget *window;
    GtkWidget *text_view;
    GtkWidget *title_label;
    GtkWidget *edited_label;
    GtkWidget *ruler;
    GtkWidget *btn_bold;
    GtkWidget *btn_italic;
    GtkWidget *btn_underline;
    GtkWidget *btn_strike;
    GtkWidget *btn_align_left;
    GtkWidget *btn_align_center;
    GtkWidget *btn_align_right;
    GtkWidget *btn_align_justify;
    GtkWidget *btn_font;
    GtkWidget *btn_weight;
    GtkWidget *btn_size;
    GtkWidget *btn_spacing;
    GtkCssProvider *font_provider;
    char font_family[64];
    char font_weight[32];
    int font_size;
    double line_spacing;
    gboolean has_formatting;
    gboolean updating_ui;
} MacTextEditCtx;

static gboolean g_mac_te_has_formatting = FALSE;

static void mac_te_free_ctx(gpointer data)
{
    MacTextEditCtx *ctx = (MacTextEditCtx *)data;
    if (!ctx) return;
    if (ctx->font_provider) {
        gtk_style_context_remove_provider_for_display(
            gdk_display_get_default(),
            GTK_STYLE_PROVIDER(ctx->font_provider));
        g_object_unref(ctx->font_provider);
    }
    g_free(ctx);
}

static const char *mac_te_tr(const char *uk, const char *ru, const char *en)
{
    const char *const *langs = g_get_language_names();
    if (langs) {
        for (int i = 0; langs[i]; i++) {
            if (g_str_has_prefix(langs[i], "uk")) return uk;
            if (g_str_has_prefix(langs[i], "ru")) return ru;
            if (g_str_has_prefix(langs[i], "en")) return en;
        }
    }
    return en;
}

static void mac_te_apply_font_css(MacTextEditCtx *ctx)
{
    if (!ctx || !ctx->font_provider) return;
    const char *weight_css = "400";
    if (g_strcmp0(ctx->font_weight, "Medium") == 0) weight_css = "500";
    else if (g_strcmp0(ctx->font_weight, "Semibold") == 0) weight_css = "600";
    else if (g_strcmp0(ctx->font_weight, "Bold") == 0) weight_css = "700";

    char family_css[256];
    if (g_strcmp0(ctx->font_family, "American Typewriter") == 0) {
        snprintf(family_css, sizeof(family_css),
                 "\"American Typewriter\", \"Nimbus Mono PS\", \"DejaVu Serif\", serif");
    } else {
        snprintf(family_css, sizeof(family_css),
                 "\"%s\", \"Default\", sans-serif", ctx->font_family);
    }

    char css[640];
    snprintf(css, sizeof(css),
             "window.mac-textedit-window textview,\n"
             "window.mac-textedit-window textview text {\n"
             "    font-family: %s;\n"
             "    font-size: %dpt;\n"
             "    font-weight: %s;\n"
             "}\n",
             family_css, ctx->font_size, weight_css);
    gtk_css_provider_load_from_string(ctx->font_provider, css);
}

static void mac_te_sync_theme(AdwStyleManager *sm, GParamSpec *pspec G_GNUC_UNUSED, GtkWidget *window)
{
    if (!window || !GTK_IS_WIDGET(window)) return;
    gboolean dark = sm ? adw_style_manager_get_dark(sm) : TRUE;
    if (dark) {
        gtk_widget_remove_css_class(window, "mac-theme-light");
        gtk_widget_add_css_class(window, "mac-theme-dark");
    } else {
        gtk_widget_remove_css_class(window, "mac-theme-dark");
        gtk_widget_add_css_class(window, "mac-theme-light");
    }
    MacTextEditCtx *ctx = g_object_get_data(G_OBJECT(window), "mac_te_ctx");
    if (ctx && ctx->ruler) {
        gtk_widget_queue_draw(ctx->ruler);
    }
}

static void mac_te_sync_title(MacTextEditCtx *ctx)
{
    if (!ctx || !ctx->window || !ctx->title_label) return;
    const char *raw = gtk_window_get_title(GTK_WINDOW(ctx->window));
    const char *untitled = mac_te_tr("Без назви", "Без названия", "Untitled");
    char clean[256];
    g_strlcpy(clean, untitled, sizeof(clean));
    if (raw && raw[0]) {
        g_strlcpy(clean, raw, sizeof(clean));
        /* Strip trailing " — Text Editor" / " – Текстовий редактор" / " - ..." */
        char *sep = strstr(clean, " — ");
        if (!sep) sep = strstr(clean, " \xe2\x80\x93 ");
        if (!sep) sep = strstr(clean, " - ");
        if (sep) *sep = '\0';
        if (g_str_has_prefix(clean, "• ")) {
            memmove(clean, clean + strlen("• "), strlen(clean) - strlen("• ") + 1);
        }
        /* Strip parenthesized directory path e.g. "README.md (~/Десктоп/macW1Y)" -> "README.md" */
        size_t len = strlen(clean);
        if (len > 3 && clean[len - 1] == ')') {
            char *paren = strrchr(clean, '(');
            if (paren && paren > clean && *(paren - 1) == ' ') {
                *(paren - 1) = '\0';
            }
        }
        if (g_strcmp0(clean, "Новий документ (Чернетка)") == 0 ||
            g_strcmp0(clean, "New Document") == 0 ||
            g_strcmp0(clean, "Новый документ (Черновик)") == 0 ||
            clean[0] == '\0') {
            g_strlcpy(clean, untitled, sizeof(clean));
        }
        if (ctx->has_formatting) {
            size_t clen = strlen(clean);
            if (clen > 4 && g_ascii_strcasecmp(clean + clen - 4, ".txt") == 0) {
                g_strlcpy(clean + clen - 4, ".md", 5);
            } else if (!strchr(clean, '.')) {
                g_strlcat(clean, ".md", sizeof(clean));
            }
        }
    }
    gtk_label_set_text(GTK_LABEL(ctx->title_label), clean);

    gboolean modified = FALSE;
    if (ctx->text_view && GTK_IS_TEXT_VIEW(ctx->text_view)) {
        GtkTextBuffer *buf = gtk_text_view_get_buffer(GTK_TEXT_VIEW(ctx->text_view));
        if (buf) modified = gtk_text_buffer_get_modified(buf);
    }
    if (ctx->edited_label) {
        gtk_widget_set_visible(ctx->edited_label, modified);
    }
}

static void mac_te_on_title_changed(GObject *obj G_GNUC_UNUSED, GParamSpec *pspec G_GNUC_UNUSED, gpointer user_data)
{
    mac_te_sync_title((MacTextEditCtx *)user_data);
}

static void mac_te_on_modified_changed(GtkTextBuffer *buf G_GNUC_UNUSED, gpointer user_data)
{
    mac_te_sync_title((MacTextEditCtx *)user_data);
}

static GtkTextTag *mac_te_ensure_tag(GtkTextBuffer *buf, const char *name)
{
    GtkTextTagTable *table = gtk_text_buffer_get_tag_table(buf);
    GtkTextTag *tag = gtk_text_tag_table_lookup(table, name);
    if (tag) return tag;
    if (g_strcmp0(name, "mac-bold") == 0) {
        tag = gtk_text_buffer_create_tag(buf, name, "weight", PANGO_WEIGHT_BOLD, NULL);
    } else if (g_strcmp0(name, "mac-italic") == 0) {
        tag = gtk_text_buffer_create_tag(buf, name, "style", PANGO_STYLE_ITALIC, NULL);
    } else if (g_strcmp0(name, "mac-underline") == 0) {
        tag = gtk_text_buffer_create_tag(buf, name, "underline", PANGO_UNDERLINE_SINGLE, NULL);
    } else if (g_strcmp0(name, "mac-strike") == 0) {
        tag = gtk_text_buffer_create_tag(buf, name, "strikethrough", TRUE, NULL);
    }
    return tag;
}

static void mac_te_mark_formatted(MacTextEditCtx *ctx)
{
    if (!ctx) return;
    if (!ctx->has_formatting) {
        ctx->has_formatting = TRUE;
        g_mac_te_has_formatting = TRUE;
        mac_te_sync_title(ctx);
    }
}

static void mac_te_apply_tag_toggle(MacTextEditCtx *ctx, const char *tag_name, gboolean active)
{
    if (!ctx || ctx->updating_ui || !ctx->text_view) return;
    GtkTextBuffer *buf = gtk_text_view_get_buffer(GTK_TEXT_VIEW(ctx->text_view));
    if (!buf) return;
    GtkTextTag *tag = mac_te_ensure_tag(buf, tag_name);
    if (!tag) return;

    GtkTextIter start, end;
    if (!gtk_text_buffer_get_selection_bounds(buf, &start, &end)) {
        /* Apply to current word or entire buffer if nothing selected */
        gtk_text_buffer_get_bounds(buf, &start, &end);
    }
    if (active) {
        gtk_text_buffer_apply_tag(buf, tag, &start, &end);
    } else {
        gtk_text_buffer_remove_tag(buf, tag, &start, &end);
    }
    mac_te_mark_formatted(ctx);
}

static void mac_te_on_format_toggled(GtkToggleButton *btn, gpointer user_data)
{
    MacTextEditCtx *ctx = (MacTextEditCtx *)user_data;
    if (!ctx || ctx->updating_ui) return;
    const char *tag_name = g_object_get_data(G_OBJECT(btn), "mac_tag");
    if (tag_name) {
        mac_te_apply_tag_toggle(ctx, tag_name, gtk_toggle_button_get_active(btn));
    }
}

static void mac_te_on_align_clicked(GtkToggleButton *btn, gpointer user_data)
{
    MacTextEditCtx *ctx = (MacTextEditCtx *)user_data;
    if (!ctx || ctx->updating_ui || !ctx->text_view) return;
    if (!gtk_toggle_button_get_active(btn)) return;

    ctx->updating_ui = TRUE;
    GtkWidget *btns[4] = {ctx->btn_align_left, ctx->btn_align_center, ctx->btn_align_right, ctx->btn_align_justify};
    for (int i = 0; i < 4; i++) {
        if (btns[i] && btns[i] != GTK_WIDGET(btn)) {
            gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(btns[i]), FALSE);
        }
    }
    ctx->updating_ui = FALSE;

    GtkJustification just = GPOINTER_TO_INT(g_object_get_data(G_OBJECT(btn), "mac_just"));
    gtk_text_view_set_justification(GTK_TEXT_VIEW(ctx->text_view), just);
    if (just != GTK_JUSTIFY_LEFT) {
        mac_te_mark_formatted(ctx);
    }
}

static void mac_te_draw_align_icon(GtkDrawingArea *area G_GNUC_UNUSED, cairo_t *cr,
                                   int width, int height, gpointer user_data)
{
    int mode = GPOINTER_TO_INT(user_data); /* 0=left, 1=center, 2=right, 3=justify */
    double cx = width / 2.0;
    double cy = height / 2.0;
    double w_full = 12.0;
    double w_short = 8.0;

    cairo_set_source_rgba(cr, 0.96, 0.96, 0.97, 0.95);
    cairo_set_line_width(cr, 1.3);
    cairo_set_line_cap(cr, CAIRO_LINE_CAP_ROUND);

    for (int i = 0; i < 4; i++) {
        double y = cy - 4.5 + i * 3.0;
        double lw = (mode == 3) ? w_full : ((i % 2 == 0) ? w_full : w_short);
        double x0 = cx - w_full / 2.0;
        if (mode == 1) x0 = cx - lw / 2.0;
        else if (mode == 2) x0 = cx + w_full / 2.0 - lw;
        cairo_move_to(cr, x0, y);
        cairo_line_to(cr, x0 + lw, y);
    }
    cairo_stroke(cr);
}

static void mac_te_draw_highlight_swatch(GtkDrawingArea *area G_GNUC_UNUSED, cairo_t *cr,
                                         int width, int height, gpointer user_data G_GNUC_UNUSED)
{
    double cx = width / 2.0;
    double cy = height / 2.0;

    /* Letter A */
    cairo_select_font_face(cr, "Sans", CAIRO_FONT_SLANT_NORMAL, CAIRO_FONT_WEIGHT_BOLD);
    cairo_set_font_size(cr, 12.5);
    cairo_text_extents_t ext;
    cairo_text_extents(cr, "A", &ext);
    cairo_set_source_rgba(cr, 0.85, 0.85, 0.88, 0.92);
    cairo_move_to(cr, cx - ext.width / 2.0 - ext.x_bearing, cy + ext.height / 2.0);
    cairo_show_text(cr, "A");

    /* Red diagonal slash */
    cairo_set_source_rgba(cr, 1.0, 0.27, 0.23, 0.95);
    cairo_set_line_width(cr, 1.4);
    cairo_move_to(cr, cx - 6.0, cy + 6.5);
    cairo_line_to(cr, cx + 6.0, cy - 6.5);
    cairo_stroke(cr);
}

static void mac_te_draw_list_icon(GtkDrawingArea *area G_GNUC_UNUSED, cairo_t *cr,
                                  int width, int height, gpointer user_data G_GNUC_UNUSED)
{
    double cx = width / 2.0;
    double cy = height / 2.0;
    cairo_set_source_rgba(cr, 0.92, 0.92, 0.94, 0.92);
    cairo_set_line_width(cr, 1.3);
    cairo_set_line_cap(cr, CAIRO_LINE_CAP_ROUND);
    for (int i = 0; i < 3; i++) {
        double y = cy - 4.0 + i * 4.0;
        cairo_arc(cr, cx - 6.0, y, 1.1, 0, 2 * G_PI);
        cairo_fill(cr);
        cairo_move_to(cr, cx - 2.5, y);
        cairo_line_to(cr, cx + 7.0, y);
        cairo_stroke(cr);
    }
}

static void mac_te_draw_pen_icon(GtkDrawingArea *area G_GNUC_UNUSED, cairo_t *cr,
                                 int width, int height, gpointer user_data G_GNUC_UNUSED)
{
    double cx = width / 2.0;
    double cy = height / 2.0;
    cairo_set_source_rgba(cr, 0.88, 0.88, 0.92, 0.90);
    cairo_set_line_width(cr, 1.2);
    cairo_move_to(cr, cx - 5.0, cy + 5.0);
    cairo_line_to(cr, cx - 3.5, cy + 1.5);
    cairo_line_to(cr, cx + 3.5, cy - 5.5);
    cairo_line_to(cr, cx + 5.5, cy - 3.5);
    cairo_line_to(cr, cx - 1.5, cy + 3.5);
    cairo_close_path(cr);
    cairo_stroke(cr);
    cairo_move_to(cr, cx - 5.5, cy + 5.5);
    cairo_line_to(cr, cx + 5.5, cy + 5.5);
    cairo_stroke(cr);
}

static void mac_te_draw_circle_icon(GtkDrawingArea *area G_GNUC_UNUSED, cairo_t *cr,
                                    int width, int height, gpointer user_data G_GNUC_UNUSED)
{
    double cx = width / 2.0;
    double cy = height / 2.0;
    double dash[] = {2.0, 2.0};
    cairo_set_source_rgba(cr, 0.65, 0.65, 0.70, 0.85);
    cairo_set_line_width(cr, 1.2);
    cairo_set_dash(cr, dash, 2, 0);
    cairo_arc(cr, cx, cy, 5.5, 0, 2 * G_PI);
    cairo_stroke(cr);
}

static void mac_te_draw_ruler(GtkDrawingArea *area, cairo_t *cr, int width, int height, gpointer user_data)
{
    MacTextEditCtx *ctx = (MacTextEditCtx *)user_data;
    gboolean dark = TRUE;
    if (ctx && ctx->window) {
        dark = gtk_widget_has_css_class(ctx->window, "mac-theme-dark");
    }

    /* Background */
    if (dark) cairo_set_source_rgb(cr, 0.137, 0.137, 0.145); /* #232325 */
    else cairo_set_source_rgb(cr, 0.91, 0.91, 0.925);
    cairo_paint(cr);

    /* Top and bottom hairline borders */
    if (dark) cairo_set_source_rgba(cr, 1.0, 1.0, 1.0, 0.06);
    else cairo_set_source_rgba(cr, 0.0, 0.0, 0.0, 0.08);
    cairo_set_line_width(cr, 1.0);
    cairo_move_to(cr, 0, 0.5);
    cairo_line_to(cr, width, 0.5);
    cairo_stroke(cr);

    if (dark) cairo_set_source_rgba(cr, 1.0, 1.0, 1.0, 0.12);
    else cairo_set_source_rgba(cr, 0.0, 0.0, 0.0, 0.14);
    cairo_move_to(cr, 0, height - 0.5);
    cairo_line_to(cr, width, height - 0.5);
    cairo_stroke(cr);

    /* Horizontal divider between tab-stop lane and tick lane */
    double lane_y = 12.5;
    if (dark) cairo_set_source_rgba(cr, 1.0, 1.0, 1.0, 0.10);
    else cairo_set_source_rgba(cr, 0.0, 0.0, 0.0, 0.12);
    cairo_move_to(cr, 0, lane_y);
    cairo_line_to(cr, width, lane_y);
    cairo_stroke(cr);

    /* Ruler ticks & numbers (0, 2, 4, 6...) */
    double origin_x = 12.0;
    double step_per_2 = 56.0; /* 2 units = 56px */
    double quarter = step_per_2 / 8.0; /* 0.25 unit = 7px */

    cairo_select_font_face(cr, "Sans", CAIRO_FONT_SLANT_NORMAL, CAIRO_FONT_WEIGHT_NORMAL);
    cairo_set_font_size(cr, 9.5);

    int max_steps = (int)((width - origin_x) / quarter) + 2;
    for (int s = 0; s <= max_steps; s++) {
        double x = floor(origin_x + s * quarter) + 0.5;
        if (x > width - 4) break;
        double tick_h = 2.5;
        if (s % 8 == 0) tick_h = 7.0;      /* major (0, 2, 4...) */
        else if (s % 4 == 0) tick_h = 5.0; /* odd integers (1, 3, 5...) */
        else if (s % 2 == 0) tick_h = 3.5; /* halves */

        if (dark) cairo_set_source_rgba(cr, 0.78, 0.78, 0.82, s % 8 == 0 ? 0.85 : 0.45);
        else cairo_set_source_rgba(cr, 0.2, 0.2, 0.24, s % 8 == 0 ? 0.85 : 0.45);

        cairo_move_to(cr, x, lane_y);
        cairo_line_to(cr, x, lane_y + tick_h);
        cairo_stroke(cr);

        if (s % 8 == 0) {
            char num[16];
            snprintf(num, sizeof(num), "%d", (s / 8) * 2);
            if (dark) cairo_set_source_rgba(cr, 0.84, 0.84, 0.87, 0.90);
            else cairo_set_source_rgba(cr, 0.15, 0.15, 0.18, 0.90);
            cairo_move_to(cr, x + 2.5, height - 3.5);
            cairo_show_text(cr, num);
        }
    }

    /* Tab stop triangles (▶) along top lane */
    double tab_step = 42.0;
    for (double tx = origin_x + tab_step; tx < width - 28.0; tx += tab_step) {
        if (dark) cairo_set_source_rgba(cr, 0.75, 0.75, 0.78, 0.80);
        else cairo_set_source_rgba(cr, 0.25, 0.25, 0.28, 0.80);
        cairo_move_to(cr, tx, 3.0);
        cairo_line_to(cr, tx + 5.0, 6.5);
        cairo_line_to(cr, tx, 10.0);
        cairo_close_path(cr);
        cairo_fill(cr);
    }

    /* Left indent / margin marker (⊤ + ▼) at origin_x */
    if (dark) cairo_set_source_rgba(cr, 0.80, 0.80, 0.84, 0.92);
    else cairo_set_source_rgba(cr, 0.2, 0.2, 0.24, 0.92);
    cairo_set_line_width(cr, 1.5);
    cairo_move_to(cr, origin_x - 4.0, 3.0);
    cairo_line_to(cr, origin_x + 4.0, 3.0);
    cairo_stroke(cr);
    cairo_move_to(cr, origin_x - 4.0, 6.0);
    cairo_line_to(cr, origin_x + 4.0, 6.0);
    cairo_line_to(cr, origin_x, 11.0);
    cairo_close_path(cr);
    cairo_fill(cr);

    /* Right margin marker (▼) near right edge */
    double rx = width - 14.0;
    cairo_move_to(cr, rx - 4.5, 5.5);
    cairo_line_to(cr, rx + 4.5, 5.5);
    cairo_line_to(cr, rx, 11.0);
    cairo_close_path(cr);
    cairo_fill(cr);
}

static void mac_te_on_font_chosen(GSimpleAction *action G_GNUC_UNUSED, GVariant *param, gpointer user_data)
{
    MacTextEditCtx *ctx = (MacTextEditCtx *)user_data;
    const char *family = g_variant_get_string(param, NULL);
    if (!ctx || !family) return;
    g_strlcpy(ctx->font_family, family, sizeof(ctx->font_family));
    if (ctx->btn_font) {
        GtkWidget *lbl = g_object_get_data(G_OBJECT(ctx->btn_font), "mac_lbl");
        if (lbl) gtk_label_set_text(GTK_LABEL(lbl), family);
    }
    mac_te_apply_font_css(ctx);
    mac_te_mark_formatted(ctx);
}

static void mac_te_on_weight_chosen(GSimpleAction *action G_GNUC_UNUSED, GVariant *param, gpointer user_data)
{
    MacTextEditCtx *ctx = (MacTextEditCtx *)user_data;
    const char *w = g_variant_get_string(param, NULL);
    if (!ctx || !w) return;
    g_strlcpy(ctx->font_weight, w, sizeof(ctx->font_weight));
    if (ctx->btn_weight) {
        GtkWidget *lbl = g_object_get_data(G_OBJECT(ctx->btn_weight), "mac_lbl");
        if (lbl) gtk_label_set_text(GTK_LABEL(lbl), w);
    }
    mac_te_apply_font_css(ctx);
    mac_te_mark_formatted(ctx);
}

static void mac_te_on_size_chosen(GSimpleAction *action G_GNUC_UNUSED, GVariant *param, gpointer user_data)
{
    MacTextEditCtx *ctx = (MacTextEditCtx *)user_data;
    const char *sz_str = g_variant_get_string(param, NULL);
    if (!ctx || !sz_str) return;
    int sz = atoi(sz_str);
    if (sz < 6 || sz > 96) return;
    ctx->font_size = sz;
    if (ctx->btn_size) {
        GtkWidget *lbl = g_object_get_data(G_OBJECT(ctx->btn_size), "mac_lbl");
        if (lbl) gtk_label_set_text(GTK_LABEL(lbl), sz_str);
    }
    mac_te_apply_font_css(ctx);
    mac_te_mark_formatted(ctx);
}

static void mac_te_on_spacing_chosen(GSimpleAction *action G_GNUC_UNUSED, GVariant *param, gpointer user_data)
{
    MacTextEditCtx *ctx = (MacTextEditCtx *)user_data;
    const char *sp_str = g_variant_get_string(param, NULL);
    if (!ctx || !sp_str || !ctx->text_view) return;
    double val = g_ascii_strtod(sp_str, NULL);
    if (val < 1.0) val = 1.0;
    ctx->line_spacing = val;
    int px = (int)round((val - 1.0) * 14.0);
    gtk_text_view_set_pixels_above_lines(GTK_TEXT_VIEW(ctx->text_view), px / 2);
    gtk_text_view_set_pixels_below_lines(GTK_TEXT_VIEW(ctx->text_view), px / 2);
    gtk_text_view_set_pixels_inside_wrap(GTK_TEXT_VIEW(ctx->text_view), px);
    if (ctx->btn_spacing) {
        GtkWidget *lbl = g_object_get_data(G_OBJECT(ctx->btn_spacing), "mac_lbl");
        if (lbl) {
            char disp[16];
            snprintf(disp, sizeof(disp), "%.1f", val);
            for (char *p = disp; *p; p++) if (*p == '.') *p = ',';
            gtk_label_set_text(GTK_LABEL(lbl), disp);
        }
    }
    if (val > 1.01) {
        mac_te_mark_formatted(ctx);
    }
}

static void mac_te_on_list_chosen(GSimpleAction *action G_GNUC_UNUSED, GVariant *param, gpointer user_data)
{
    MacTextEditCtx *ctx = (MacTextEditCtx *)user_data;
    const char *kind = g_variant_get_string(param, NULL);
    if (!ctx || !kind || !ctx->text_view) return;
    GtkTextBuffer *buf = gtk_text_view_get_buffer(GTK_TEXT_VIEW(ctx->text_view));
    if (!buf) return;
    GtkTextIter iter;
    gtk_text_buffer_get_iter_at_mark(buf, &iter, gtk_text_buffer_get_insert(buf));
    gtk_text_iter_set_line_offset(&iter, 0);
    const char *prefix = (g_strcmp0(kind, "numbered") == 0) ? "1. " : "• ";
    gtk_text_buffer_insert(buf, &iter, prefix, -1);
    mac_te_mark_formatted(ctx);
}

static void mac_te_on_highlight_chosen(GSimpleAction *action G_GNUC_UNUSED, GVariant *param, gpointer user_data)
{
    MacTextEditCtx *ctx = (MacTextEditCtx *)user_data;
    const char *color_name = g_variant_get_string(param, NULL);
    if (!ctx || !color_name || !ctx->text_view) return;
    GtkTextBuffer *buf = gtk_text_view_get_buffer(GTK_TEXT_VIEW(ctx->text_view));
    if (!buf) return;
    GtkTextIter start, end;
    if (!gtk_text_buffer_get_selection_bounds(buf, &start, &end)) {
        gtk_text_buffer_get_bounds(buf, &start, &end);
    }
    const char *hl_tags[] = {"mac-hl-yellow", "mac-hl-green", "mac-hl-blue", "mac-hl-pink"};
    GtkTextTagTable *table = gtk_text_buffer_get_tag_table(buf);
    for (int i = 0; i < 4; i++) {
        GtkTextTag *old = gtk_text_tag_table_lookup(table, hl_tags[i]);
        if (old) gtk_text_buffer_remove_tag(buf, old, &start, &end);
    }
    if (g_strcmp0(color_name, "none") == 0) return;

    char tag_name[32];
    snprintf(tag_name, sizeof(tag_name), "mac-hl-%s", color_name);
    GtkTextTag *tag = gtk_text_tag_table_lookup(table, tag_name);
    if (!tag) {
        const char *hex = "#ffd60a";
        if (g_strcmp0(color_name, "green") == 0) hex = "#30d158";
        else if (g_strcmp0(color_name, "blue") == 0) hex = "#0a84ff";
        else if (g_strcmp0(color_name, "pink") == 0) hex = "#ff375f";
        GdkRGBA bg;
        gdk_rgba_parse(&bg, hex);
        bg.alpha = 0.35f;
        tag = gtk_text_buffer_create_tag(buf, tag_name, "background-rgba", &bg, NULL);
    }
    gtk_text_buffer_apply_tag(buf, tag, &start, &end);
    mac_te_mark_formatted(ctx);
}

static void mac_te_on_pen_clicked(GtkButton *btn G_GNUC_UNUSED, gpointer user_data)
{
    MacTextEditCtx *ctx = (MacTextEditCtx *)user_data;
    if (!ctx || !ctx->text_view) return;
    GtkTextBuffer *buf = gtk_text_view_get_buffer(GTK_TEXT_VIEW(ctx->text_view));
    if (!buf) return;
    GtkTextIter start, end;
    if (!gtk_text_buffer_get_selection_bounds(buf, &start, &end)) {
        gtk_text_buffer_get_bounds(buf, &start, &end);
    }
    gtk_text_buffer_remove_all_tags(buf, &start, &end);
}

static void mac_te_on_circle_clicked(GtkButton *btn G_GNUC_UNUSED, gpointer user_data)
{
    MacTextEditCtx *ctx = (MacTextEditCtx *)user_data;
    if (!ctx || !ctx->text_view) return;
    GtkTextBuffer *buf = gtk_text_view_get_buffer(GTK_TEXT_VIEW(ctx->text_view));
    if (!buf) return;
    GtkTextIter iter;
    gtk_text_buffer_get_iter_at_mark(buf, &iter, gtk_text_buffer_get_insert(buf));
    gtk_text_iter_set_line_offset(&iter, 0);
    gtk_text_buffer_insert(buf, &iter, "- [ ] ", -1);
    mac_te_mark_formatted(ctx);
}

static void mac_te_on_color_rgba_changed(GObject *obj, GParamSpec *pspec G_GNUC_UNUSED, gpointer user_data)
{
    MacTextEditCtx *ctx = (MacTextEditCtx *)user_data;
    if (!ctx || !ctx->text_view) return;
    const GdkRGBA *rgba = gtk_color_dialog_button_get_rgba(GTK_COLOR_DIALOG_BUTTON(obj));
    if (!rgba) return;
    GtkTextBuffer *buf = gtk_text_view_get_buffer(GTK_TEXT_VIEW(ctx->text_view));
    if (!buf) return;
    char tag_name[64];
    snprintf(tag_name, sizeof(tag_name), "mac-fg-%02x%02x%02x",
             (int)(rgba->red * 255), (int)(rgba->green * 255), (int)(rgba->blue * 255));
    GtkTextTagTable *table = gtk_text_buffer_get_tag_table(buf);
    GtkTextTag *tag = gtk_text_tag_table_lookup(table, tag_name);
    if (!tag) {
        tag = gtk_text_buffer_create_tag(buf, tag_name, "foreground-rgba", rgba, NULL);
    }
    GtkTextIter start, end;
    if (!gtk_text_buffer_get_selection_bounds(buf, &start, &end)) {
        gtk_text_buffer_get_bounds(buf, &start, &end);
    }
    gtk_text_buffer_apply_tag(buf, tag, &start, &end);
    mac_te_mark_formatted(ctx);
}

static GtkWidget *mac_te_make_pill_dropdown(const char *label_text, const char *chevron,
                                            const char *css_class, GMenuModel *menu)
{
    GtkWidget *mbtn = gtk_menu_button_new();
    gtk_widget_add_css_class(mbtn, css_class);
    gtk_menu_button_set_menu_model(GTK_MENU_BUTTON(mbtn), menu);

    GtkWidget *box = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 4);
    GtkWidget *lbl = gtk_label_new(label_text);
    gtk_label_set_ellipsize(GTK_LABEL(lbl), PANGO_ELLIPSIZE_NONE);
    gtk_widget_add_css_class(lbl, "mac-te-pill-label");
    GtkWidget *chev = gtk_label_new(chevron);
    gtk_widget_add_css_class(chev, "mac-te-chevron");
    gtk_box_append(GTK_BOX(box), lbl);
    gtk_box_append(GTK_BOX(box), chev);
    gtk_menu_button_set_child(GTK_MENU_BUTTON(mbtn), box);
    g_object_set_data(G_OBJECT(mbtn), "mac_lbl", lbl);
    return mbtn;
}

static GtkWidget *mac_te_build_toolbar(MacTextEditCtx *ctx)
{
    /* Register GSimpleActionGroup on window for dropdown menus */
    GSimpleActionGroup *grp = g_simple_action_group_new();
    const GActionEntry entries[] = {
        { "font", mac_te_on_font_chosen, "s", NULL, NULL },
        { "weight", mac_te_on_weight_chosen, "s", NULL, NULL },
        { "size", mac_te_on_size_chosen, "s", NULL, NULL },
        { "spacing", mac_te_on_spacing_chosen, "s", NULL, NULL },
        { "list", mac_te_on_list_chosen, "s", NULL, NULL },
        { "highlight", mac_te_on_highlight_chosen, "s", NULL, NULL },
    };
    g_action_map_add_action_entries(G_ACTION_MAP(grp), entries, G_N_ELEMENTS(entries), ctx);
    gtk_widget_insert_action_group(ctx->window, "macte", G_ACTION_GROUP(grp));
    g_object_unref(grp);

    GtkWidget *bar = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 4);
    gtk_widget_add_css_class(bar, "mac-te-toolbar");
    gtk_widget_set_hexpand(bar, TRUE);

    /* 1. [ B | I | U | S ] */
    GtkWidget *biu = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
    gtk_widget_add_css_class(biu, "mac-te-seg");

    struct { const char *lbl; const char *tag; const char *cls; GtkWidget **out; } fmt_btns[4] = {
        { "B", "mac-bold", "mac-te-b", &ctx->btn_bold },
        { "I", "mac-italic", "mac-te-i", &ctx->btn_italic },
        { "U", "mac-underline", "mac-te-u", &ctx->btn_underline },
        { "S", "mac-strike", "mac-te-s", &ctx->btn_strike },
    };
    for (int i = 0; i < 4; i++) {
        if (i > 0) {
            GtkWidget *sep = gtk_separator_new(GTK_ORIENTATION_VERTICAL);
            gtk_widget_add_css_class(sep, "mac-te-seg-sep");
            gtk_box_append(GTK_BOX(biu), sep);
        }
        GtkWidget *b = gtk_toggle_button_new_with_label(fmt_btns[i].lbl);
        gtk_widget_add_css_class(b, "mac-te-seg-btn");
        gtk_widget_add_css_class(b, fmt_btns[i].cls);
        g_object_set_data(G_OBJECT(b), "mac_tag", (gpointer)fmt_btns[i].tag);
        g_signal_connect(b, "toggled", G_CALLBACK(mac_te_on_format_toggled), ctx);
        gtk_box_append(GTK_BOX(biu), b);
        *fmt_btns[i].out = b;
    }
    gtk_box_append(GTK_BOX(bar), biu);

    /* 3. Text color swatch */
    GtkColorDialog *cdlg = gtk_color_dialog_new();
    GtkWidget *color_btn = gtk_color_dialog_button_new(cdlg);
    GdkRGBA init_col = {1.0f, 1.0f, 1.0f, 1.0f};
    gtk_color_dialog_button_set_rgba(GTK_COLOR_DIALOG_BUTTON(color_btn), &init_col);
    gtk_widget_add_css_class(color_btn, "mac-te-color-btn");
    g_signal_connect(color_btn, "notify::rgba", G_CALLBACK(mac_te_on_color_rgba_changed), ctx);
    g_object_unref(cdlg);
    gtk_box_append(GTK_BOX(bar), color_btn);

    /* 4. Highlight / background swatch (A with red slash) */
    GMenu *hl_menu = g_menu_new();
    g_menu_append(hl_menu, mac_te_tr("Без виділення", "Без выделения", "No Highlight"), "macte.highlight('none')");
    g_menu_append(hl_menu, mac_te_tr("Жовтий", "Желтый", "Yellow"), "macte.highlight('yellow')");
    g_menu_append(hl_menu, mac_te_tr("Зелений", "Зеленый", "Green"), "macte.highlight('green')");
    g_menu_append(hl_menu, mac_te_tr("Блакитний", "Голубой", "Blue"), "macte.highlight('blue')");
    g_menu_append(hl_menu, mac_te_tr("Рожевий", "Розовый", "Pink"), "macte.highlight('pink')");
    GtkWidget *hl_btn = gtk_menu_button_new();
    gtk_widget_add_css_class(hl_btn, "mac-te-pill");
    gtk_menu_button_set_menu_model(GTK_MENU_BUTTON(hl_btn), G_MENU_MODEL(hl_menu));
    g_object_unref(hl_menu);
    GtkWidget *hl_da = gtk_drawing_area_new();
    gtk_widget_set_size_request(hl_da, 14, 14);
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(hl_da), mac_te_draw_highlight_swatch, NULL, NULL);
    gtk_menu_button_set_child(GTK_MENU_BUTTON(hl_btn), hl_da);
    gtk_box_append(GTK_BOX(bar), hl_btn);

    /* 5. [ American Typewriter ⌄ ] */
    GMenu *font_menu = g_menu_new();
    const char *fonts[] = {"American Typewriter", "Helvetica", "SF Pro", "Default Mono", "Arial", "Georgia", "DejaVu Sans"};
    for (int i = 0; i < 7; i++) {
        char act[96];
        snprintf(act, sizeof(act), "macte.font('%s')", fonts[i]);
        g_menu_append(font_menu, fonts[i], act);
    }
    ctx->btn_font = mac_te_make_pill_dropdown("American Typewriter", "⌄", "mac-te-pill-font", G_MENU_MODEL(font_menu));
    g_object_unref(font_menu);
    gtk_box_append(GTK_BOX(bar), ctx->btn_font);

    /* 6. [ Regular ⌄ ] */
    GMenu *weight_menu = g_menu_new();
    const char *weights[] = {"Regular", "Medium", "Semibold", "Bold"};
    for (int i = 0; i < 4; i++) {
        char act[96];
        snprintf(act, sizeof(act), "macte.weight('%s')", weights[i]);
        g_menu_append(weight_menu, weights[i], act);
    }
    ctx->btn_weight = mac_te_make_pill_dropdown("Regular", "⌄", "mac-te-pill-weight", G_MENU_MODEL(weight_menu));
    g_object_unref(weight_menu);
    gtk_box_append(GTK_BOX(bar), ctx->btn_weight);

    /* 7. [ 12 ▾ ] */
    GMenu *size_menu = g_menu_new();
    const char *sizes[] = {"10", "11", "12", "13", "14", "16", "18", "24", "36"};
    for (int i = 0; i < 9; i++) {
        char act[64];
        snprintf(act, sizeof(act), "macte.size('%s')", sizes[i]);
        g_menu_append(size_menu, sizes[i], act);
    }
    ctx->btn_size = mac_te_make_pill_dropdown("12", "▾", "mac-te-pill-dark", G_MENU_MODEL(size_menu));
    g_object_unref(size_menu);
    gtk_box_append(GTK_BOX(bar), ctx->btn_size);

    /* 8. [ ≡ | ≡ | ≡ | ≡ ] Alignment */
    GtkWidget *align_seg = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
    gtk_widget_add_css_class(align_seg, "mac-te-seg");
    GtkJustification justs[4] = {GTK_JUSTIFY_LEFT, GTK_JUSTIFY_CENTER, GTK_JUSTIFY_RIGHT, GTK_JUSTIFY_FILL};
    GtkWidget **align_outs[4] = {&ctx->btn_align_left, &ctx->btn_align_center, &ctx->btn_align_right, &ctx->btn_align_justify};
    for (int i = 0; i < 4; i++) {
        if (i > 0) {
            GtkWidget *sep = gtk_separator_new(GTK_ORIENTATION_VERTICAL);
            gtk_widget_add_css_class(sep, "mac-te-seg-sep");
            gtk_box_append(GTK_BOX(align_seg), sep);
        }
        GtkWidget *b = gtk_toggle_button_new();
        gtk_widget_add_css_class(b, "mac-te-seg-btn");
        gtk_widget_add_css_class(b, "mac-te-align-btn");
        GtkWidget *da = gtk_drawing_area_new();
        gtk_widget_set_size_request(da, 12, 12);
        gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(da), mac_te_draw_align_icon, GINT_TO_POINTER(i), NULL);
        gtk_button_set_child(GTK_BUTTON(b), da);
        g_object_set_data(G_OBJECT(b), "mac_just", GINT_TO_POINTER(justs[i]));
        if (i == 0) gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(b), TRUE);
        g_signal_connect(b, "toggled", G_CALLBACK(mac_te_on_align_clicked), ctx);
        gtk_box_append(GTK_BOX(align_seg), b);
        *align_outs[i] = b;
    }
    gtk_box_append(GTK_BOX(bar), align_seg);

    /* 9. [ ☰ ▾ ] List */
    GMenu *list_menu = g_menu_new();
    g_menu_append(list_menu, "• Bulleted List", "macte.list('bullet')");
    g_menu_append(list_menu, "1. Numbered List", "macte.list('numbered')");
    GtkWidget *list_btn = gtk_menu_button_new();
    gtk_widget_add_css_class(list_btn, "mac-te-pill");
    gtk_menu_button_set_menu_model(GTK_MENU_BUTTON(list_btn), G_MENU_MODEL(list_menu));
    g_object_unref(list_menu);
    GtkWidget *lbox = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 3);
    GtkWidget *lda = gtk_drawing_area_new();
    gtk_widget_set_size_request(lda, 12, 12);
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(lda), mac_te_draw_list_icon, NULL, NULL);
    GtkWidget *lchev = gtk_label_new("▾");
    gtk_widget_add_css_class(lchev, "mac-te-chevron");
    gtk_box_append(GTK_BOX(lbox), lda);
    gtk_box_append(GTK_BOX(lbox), lchev);
    gtk_menu_button_set_child(GTK_MENU_BUTTON(list_btn), lbox);
    gtk_box_append(GTK_BOX(bar), list_btn);

    /* 10. [ 1,0 ⌄ ] Line spacing */
    GMenu *sp_menu = g_menu_new();
    const char *spacings[] = {"1.0", "1.15", "1.5", "2.0"};
    const char *sp_labels[] = {"1,0", "1,15", "1,5", "2,0"};
    for (int i = 0; i < 4; i++) {
        char act[64];
        snprintf(act, sizeof(act), "macte.spacing('%s')", spacings[i]);
        g_menu_append(sp_menu, sp_labels[i], act);
    }
    ctx->btn_spacing = mac_te_make_pill_dropdown("1,0", "⌄", "mac-te-pill-spacing", G_MENU_MODEL(sp_menu));
    g_object_unref(sp_menu);
    gtk_box_append(GTK_BOX(bar), ctx->btn_spacing);

    /* 11. [ ✎ | ◯ ] Rightmost segmented buttons */
    GtkWidget *rseg = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
    gtk_widget_add_css_class(rseg, "mac-te-seg");
    GtkWidget *pen_btn = gtk_button_new();
    gtk_widget_add_css_class(pen_btn, "mac-te-seg-btn");
    GtkWidget *pen_da = gtk_drawing_area_new();
    gtk_widget_set_size_request(pen_da, 12, 12);
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(pen_da), mac_te_draw_pen_icon, NULL, NULL);
    gtk_button_set_child(GTK_BUTTON(pen_btn), pen_da);
    g_signal_connect(pen_btn, "clicked", G_CALLBACK(mac_te_on_pen_clicked), ctx);
    gtk_box_append(GTK_BOX(rseg), pen_btn);

    GtkWidget *rsep = gtk_separator_new(GTK_ORIENTATION_VERTICAL);
    gtk_widget_add_css_class(rsep, "mac-te-seg-sep");
    gtk_box_append(GTK_BOX(rseg), rsep);

    GtkWidget *cir_btn = gtk_button_new();
    gtk_widget_add_css_class(cir_btn, "mac-te-seg-btn");
    GtkWidget *cir_da = gtk_drawing_area_new();
    gtk_widget_set_size_request(cir_da, 12, 12);
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(cir_da), mac_te_draw_circle_icon, NULL, NULL);
    gtk_button_set_child(GTK_BUTTON(cir_btn), cir_da);
    g_signal_connect(cir_btn, "clicked", G_CALLBACK(mac_te_on_circle_clicked), ctx);
    gtk_box_append(GTK_BOX(rseg), cir_btn);
    gtk_box_append(GTK_BOX(bar), rseg);

    return bar;
}

static void find_widgets_recursive(GtkWidget *w, AdwToolbarView **tv, AdwHeaderBar **hb, GtkTextView **txt)
{
    if (!w) return;
    if (!*tv && ADW_IS_TOOLBAR_VIEW(w)) *tv = ADW_TOOLBAR_VIEW(w);
    if (!*hb && ADW_IS_HEADER_BAR(w)) *hb = ADW_HEADER_BAR(w);
    if (!*txt && GTK_IS_TEXT_VIEW(w)) *txt = GTK_TEXT_VIEW(w);
    for (GtkWidget *c = gtk_widget_get_first_child(w); c != NULL; c = gtk_widget_get_next_sibling(c)) {
        find_widgets_recursive(c, tv, hb, txt);
    }
}

static void hide_non_controls_recursive(GtkWidget *w)
{
    if (!w) return;
    if (GTK_IS_WINDOW_CONTROLS(w)) return;
    if (GTK_IS_BUTTON(w) || GTK_IS_MENU_BUTTON(w) || GTK_IS_TOGGLE_BUTTON(w) || ADW_IS_SPLIT_BUTTON(w)) {
        gtk_widget_set_visible(w, FALSE);
        return;
    }
    for (GtkWidget *c = gtk_widget_get_first_child(w); c != NULL; c = gtk_widget_get_next_sibling(c)) {
        hide_non_controls_recursive(c);
    }
}

static void clear_headerbar_children(AdwHeaderBar *hb)
{
    if (!hb) return;
    hide_non_controls_recursive(GTK_WIDGET(hb));
}

static void mac_te_on_banner_revealed(GObject *obj, GParamSpec *pspec G_GNUC_UNUSED, gpointer user_data G_GNUC_UNUSED)
{
    if (ADW_IS_BANNER(obj) && adw_banner_get_revealed(ADW_BANNER(obj))) {
        adw_banner_set_revealed(ADW_BANNER(obj), FALSE);
        gtk_widget_set_visible(GTK_WIDGET(obj), FALSE);
    }
}

static void hide_inner_toolbar_views_recursive(GtkWidget *w, AdwToolbarView *outer_tv)
{
    if (!w) return;
    if (ADW_IS_TAB_BAR(w)) {
        gtk_widget_set_visible(w, FALSE);
        return;
    }
    if (ADW_IS_BANNER(w)) {
        adw_banner_set_revealed(ADW_BANNER(w), FALSE);
        gtk_widget_set_visible(w, FALSE);
        if (!g_object_get_data(G_OBJECT(w), "mac_te_banner_hooked")) {
            g_object_set_data(G_OBJECT(w), "mac_te_banner_hooked", GINT_TO_POINTER(1));
            g_signal_connect(w, "notify::revealed", G_CALLBACK(mac_te_on_banner_revealed), NULL);
        }
        return;
    }
    if (ADW_IS_TOOLBAR_VIEW(w) && ADW_TOOLBAR_VIEW(w) != outer_tv) {
        adw_toolbar_view_set_reveal_top_bars(ADW_TOOLBAR_VIEW(w), FALSE);
    }
    for (GtkWidget *c = gtk_widget_get_first_child(w); c != NULL; c = gtk_widget_get_next_sibling(c)) {
        hide_inner_toolbar_views_recursive(c, outer_tv);
    }
}

static gboolean mac_fix_textedit_window(gpointer user_data)
{
    GtkWindow *window = GTK_WINDOW(user_data);
    if (!window || !GTK_IS_WINDOW(window)) return G_SOURCE_REMOVE;

    if (g_object_get_data(G_OBJECT(window), "mac_te_styled")) {
        return G_SOURCE_REMOVE;
    }

    AdwToolbarView *tv = NULL;
    AdwHeaderBar *hb = NULL;
    GtkTextView *txt = NULL;
    find_widgets_recursive(GTK_WIDGET(window), &tv, &hb, &txt);
    if (!tv || !hb) return G_SOURCE_REMOVE;

    gtk_widget_add_css_class(GTK_WIDGET(window), "mac-textedit-window");

    if (!g_object_get_data(G_OBJECT(window), "mac_te_theme_hooked")) {
        g_object_set_data(G_OBJECT(window), "mac_te_theme_hooked", GINT_TO_POINTER(1));
        AdwStyleManager *sm = adw_style_manager_get_default();
        mac_te_sync_theme(sm, NULL, GTK_WIDGET(window));
        if (sm) {
            g_signal_connect_object(sm, "notify::dark", G_CALLBACK(mac_te_sync_theme), window, 0);
        }
    }

    static gboolean css_loaded = FALSE;
    if (!css_loaded) {
        css_loaded = TRUE;
        GtkCssProvider *provider = gtk_css_provider_new();
        const char *css =
            "window.mac-textedit-window,\n"
            "window.mac-textedit-window.background {\n"
            "    background-color: #1c1c1e;\n"
            "    background-image: none;\n"
            "}\n"
            "window.mac-textedit-window.mac-theme-light,\n"
            "window.mac-textedit-window.mac-theme-light.background {\n"
            "    background-color: #ffffff;\n"
            "}\n"
            "window.mac-textedit-window.csd:not(.maximized):not(.fullscreen) {\n"
            "    border-radius: 24px;\n"
            "    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.13);\n"
            "}\n"
            "window.mac-textedit-window.mac-theme-light.csd:not(.maximized):not(.fullscreen) {\n"
            "    box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.10);\n"
            "}\n"
            "window.mac-textedit-window toolbarview > .top-bar {\n"
            "    background-color: #2b2b2d;\n"
            "    background-image: none;\n"
            "    border: none;\n"
            "    box-shadow: none;\n"
            "    min-height: 0px;\n"
            "    padding: 0px;\n"
            "    margin: 0px;\n"
            "    border-spacing: 0px;\n"
            "}\n"
            "window.mac-textedit-window.mac-theme-light toolbarview > .top-bar {\n"
            "    background-color: #f0f0f3;\n"
            "}\n"
            "window.mac-textedit-window toolbarview > .top-bar > box {\n"
            "    padding: 0px;\n"
            "    margin: 0px;\n"
            "    border-spacing: 0px;\n"
            "}\n"
            "window.mac-textedit-window page toolbarview > .top-bar,\n"
            "window.mac-textedit-window page toolbarview > revealer.top-bar {\n"
            "    min-height: 0px;\n"
            "    opacity: 0;\n"
            "}\n"
            "window.mac-textedit-window headerbar {\n"
            "    background-color: #2b2b2d;\n"
            "    background-image: none;\n"
            "    border: none;\n"
            "    box-shadow: none;\n"
            "    min-height: 32px;\n"
            "    padding: 3px 14px 0px 4px;\n"
            "    margin: 0px;\n"
            "}\n"
            "window.mac-textedit-window headerbar > windowhandle,\n"
            "window.mac-textedit-window headerbar > windowhandle > box {\n"
            "    min-height: 32px;\n"
            "    padding-top: 0px;\n"
            "    padding-bottom: 0px;\n"
            "    padding-left: 0px;\n"
            "    margin-top: 0px;\n"
            "    margin-bottom: 0px;\n"
            "}\n"
            "window.mac-textedit-window headerbar windowcontrols {\n"
            "    min-height: 30px;\n"
            "    padding: 0px 8px 0px 12px;\n"
            "    margin: 0px;\n"
            "    border-spacing: 7px;\n"
            "}\n"
            "window.mac-textedit-window headerbar windowcontrols button {\n"
            "    min-height: 14px;\n"
            "    min-width: 14px;\n"
            "    padding: 0px;\n"
            "    margin-top: 6px;\n"
            "    margin-bottom: 6px;\n"
            "}\n"
            "window.mac-textedit-window banner,\n"
            "window.mac-textedit-window banner > revealer {\n"
            "    min-height: 0px;\n"
            "    max-height: 0px;\n"
            "    opacity: 0;\n"
            "    margin: 0px;\n"
            "    padding: 0px;\n"
            "}\n"
            "window.mac-textedit-window.mac-theme-light headerbar {\n"
            "    background-color: #f0f0f3;\n"
            "}\n"
            "window.mac-textedit-window .mac-te-title-icon {\n"
            "    color: #d1d1d6;\n"
            "    margin-left: 4px;\n"
            "}\n"
            "window.mac-textedit-window.mac-theme-light .mac-te-title-icon {\n"
            "    color: #3a3a3c;\n"
            "}\n"
            "window.mac-textedit-window .mac-te-title {\n"
            "    font-family: \"Default Display\", \"SF Pro Text\", sans-serif;\n"
            "    font-size: 12.5px;\n"
            "    font-weight: 700;\n"
            "    color: #f5f5f7;\n"
            "}\n"
            "window.mac-textedit-window.mac-theme-light .mac-te-title {\n"
            "    color: #1d1d1f;\n"
            "}\n"
            "window.mac-textedit-window .mac-te-edited {\n"
            "    font-family: \"Default Display\", \"SF Pro Text\", sans-serif;\n"
            "    font-size: 12.5px;\n"
            "    font-weight: 400;\n"
            "    color: #8e8e93;\n"
            "}\n"
            "window.mac-textedit-window .mac-te-toolbar {\n"
            "    background-color: #2b2b2d;\n"
            "    padding: 2px 10px 5px 10px;\n"
            "    margin: 0px;\n"
            "    min-height: 0px;\n"
            "}\n"
            "window.mac-textedit-window.mac-theme-light .mac-te-toolbar {\n"
            "    background-color: #f0f0f3;\n"
            "}\n"
            "window.mac-textedit-window .mac-te-pill,\n"
            "window.mac-textedit-window .mac-te-pill-font,\n"
            "window.mac-textedit-window .mac-te-pill-weight,\n"
            "window.mac-textedit-window .mac-te-pill-dark,\n"
            "window.mac-textedit-window .mac-te-pill-spacing,\n"
            "window.mac-textedit-window .mac-te-color-btn {\n"
            "    background: transparent;\n"
            "    background-image: none;\n"
            "    border: none;\n"
            "    box-shadow: none;\n"
            "    padding: 0;\n"
            "    margin: 0;\n"
            "    min-height: 0px;\n"
            "    min-width: 0px;\n"
            "}\n"
            "window.mac-textedit-window .mac-te-toolbar button,\n"
            "window.mac-textedit-window button.mac-te-icon-btn,\n"
            "window.mac-textedit-window .mac-te-pill > button,\n"
            "window.mac-textedit-window .mac-te-pill-font > button,\n"
            "window.mac-textedit-window .mac-te-pill-weight > button,\n"
            "window.mac-textedit-window .mac-te-pill-dark > button,\n"
            "window.mac-textedit-window .mac-te-pill-spacing > button {\n"
            "    min-height: 20px;\n"
            "    min-width: 0px;\n"
            "    padding: 1px 6px;\n"
            "    margin: 0;\n"
            "    border-radius: 5px;\n"
            "    background-color: #3a3a3d;\n"
            "    background-image: none;\n"
            "    color: #f5f5f7;\n"
            "    border: 1px solid rgba(255, 255, 255, 0.08);\n"
            "    box-shadow: none;\n"
            "    font-size: 11px;\n"
            "}\n"
            "window.mac-textedit-window .mac-te-pill-dark > button {\n"
            "    background-color: #1f1f21;\n"
            "}\n"
            "window.mac-textedit-window.mac-theme-light button.mac-te-icon-btn,\n"
            "window.mac-textedit-window.mac-theme-light .mac-te-pill > button,\n"
            "window.mac-textedit-window.mac-theme-light .mac-te-pill-font > button,\n"
            "window.mac-textedit-window.mac-theme-light .mac-te-pill-weight > button,\n"
            "window.mac-textedit-window.mac-theme-light .mac-te-pill-dark > button,\n"
            "window.mac-textedit-window.mac-theme-light .mac-te-pill-spacing > button {\n"
            "    background-color: #ffffff;\n"
            "    color: #1d1d1f;\n"
            "    border: 1px solid rgba(0, 0, 0, 0.12);\n"
            "}\n"
            "window.mac-textedit-window .mac-te-chevron {\n"
            "    font-size: 9px;\n"
            "    color: #aeaeb2;\n"
            "}\n"
            "window.mac-textedit-window .mac-te-seg {\n"
            "    background-color: #3a3a3d;\n"
            "    border-radius: 5px;\n"
            "    border: 1px solid rgba(255, 255, 255, 0.08);\n"
            "    min-height: 20px;\n"
            "    padding: 0;\n"
            "}\n"
            "window.mac-textedit-window.mac-theme-light .mac-te-seg {\n"
            "    background-color: #ffffff;\n"
            "    border: 1px solid rgba(0, 0, 0, 0.12);\n"
            "}\n"
            "window.mac-textedit-window .mac-te-seg-sep {\n"
            "    min-width: 1px;\n"
            "    background-color: rgba(255, 255, 255, 0.10);\n"
            "    margin: 3px 0;\n"
            "}\n"
            "window.mac-textedit-window .mac-te-seg > button.mac-te-seg-btn,\n"
            "window.mac-textedit-window .mac-te-seg > button.toggle.mac-te-seg-btn {\n"
            "    min-width: 20px;\n"
            "    min-height: 20px;\n"
            "    padding: 0 5px;\n"
            "    margin: 0;\n"
            "    border-radius: 4px;\n"
            "    background: transparent;\n"
            "    background-image: none;\n"
            "    border: none;\n"
            "    box-shadow: none;\n"
            "    color: #e5e5ea;\n"
            "    font-size: 11px;\n"
            "}\n"
            "window.mac-textedit-window.mac-theme-light .mac-te-seg > button.mac-te-seg-btn,\n"
            "window.mac-textedit-window.mac-theme-light .mac-te-seg > button.toggle.mac-te-seg-btn {\n"
            "    color: #1d1d1f;\n"
            "}\n"
            "window.mac-textedit-window .mac-te-seg > button.mac-te-seg-btn:checked {\n"
            "    background-color: @accent_bg_color;\n"
            "    color: @accent_fg_color;\n"
            "}\n"
            "window.mac-textedit-window .mac-te-b { font-weight: 800; }\n"
            "window.mac-textedit-window .mac-te-i { font-style: italic; font-family: Georgia, serif; }\n"
            "window.mac-textedit-window .mac-te-u { text-decoration: underline; }\n"
            "window.mac-textedit-window .mac-te-s { text-decoration: line-through; }\n"
            "window.mac-textedit-window .mac-te-color-btn button {\n"
            "    min-width: 18px;\n"
            "    min-height: 13px;\n"
            "    padding: 0px 2px;\n"
            "    margin: 0;\n"
            "    border-radius: 4px;\n"
            "    background-color: #3a3a3d;\n"
            "    background-image: none;\n"
            "    border: 1px solid rgba(255, 255, 255, 0.10);\n"
            "    box-shadow: none;\n"
            "}\n"
            "window.mac-textedit-window .mac-te-color-btn colorswatch {\n"
            "    min-width: 14px;\n"
            "    min-height: 9px;\n"
            "}\n"
            "window.mac-textedit-window textview,\n"
            "window.mac-textedit-window textview text {\n"
            "    background-color: #1c1c1e;\n"
            "    color: #f5f5f7;\n"
            "    caret-color: @accent_bg_color;\n"
            "}\n"
            "window.mac-textedit-window.mac-theme-light textview,\n"
            "window.mac-textedit-window.mac-theme-light textview text {\n"
            "    background-color: #ffffff;\n"
            "    color: #1d1d1f;\n"
            "    caret-color: @accent_bg_color;\n"
            "}\n"
            "window.mac-textedit-window textview {\n"
            "    padding: 8px 12px;\n"
            "}\n"
            "window.mac-textedit-window tabbar,\n"
            "window.mac-textedit-window statusbar,\n"
            "window.mac-textedit-window toolbarview > .bottom-bar {\n"
            "    min-height: 0px;\n"
            "    opacity: 0;\n"
            "}\n";
        gtk_css_provider_load_from_string(provider, css);
        gtk_style_context_add_provider_for_display(
            gdk_display_get_default(),
            GTK_STYLE_PROVIDER(provider),
            GTK_STYLE_PROVIDER_PRIORITY_USER + 500);
        g_object_unref(provider);
    }

    MacTextEditCtx *ctx = g_new0(MacTextEditCtx, 1);
    ctx->window = GTK_WIDGET(window);
    ctx->text_view = txt ? GTK_WIDGET(txt) : NULL;
    g_strlcpy(ctx->font_family, "American Typewriter", sizeof(ctx->font_family));
    g_strlcpy(ctx->font_weight, "Regular", sizeof(ctx->font_weight));
    ctx->font_size = 12;
    ctx->line_spacing = 1.0;
    ctx->font_provider = gtk_css_provider_new();
    gtk_style_context_add_provider_for_display(
        gdk_display_get_default(),
        GTK_STYLE_PROVIDER(ctx->font_provider),
        GTK_STYLE_PROVIDER_PRIORITY_USER + 510);
    mac_te_apply_font_css(ctx);
    g_object_set_data_full(G_OBJECT(window), "mac_te_ctx", ctx, mac_te_free_ctx);

    /* Configure HeaderBar: traffic lights on left + title + "— Змінено" */
    adw_header_bar_set_show_title(hb, FALSE);
    adw_header_bar_set_title_widget(hb, NULL);
    adw_header_bar_set_show_start_title_buttons(hb, TRUE);
    adw_header_bar_set_show_end_title_buttons(hb, FALSE);
    clear_headerbar_children(hb);

    GtkWidget *title_box = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 5);
    ctx->title_label = gtk_label_new(mac_te_tr("Без назви", "Без названия", "Untitled"));
    gtk_widget_add_css_class(ctx->title_label, "mac-te-title");
    ctx->edited_label = gtk_label_new(mac_te_tr("— Змінено", "— Изменено", "— Edited"));
    gtk_widget_add_css_class(ctx->edited_label, "mac-te-edited");
    gtk_widget_set_visible(ctx->edited_label, FALSE);

    gtk_box_append(GTK_BOX(title_box), ctx->title_label);
    gtk_box_append(GTK_BOX(title_box), ctx->edited_label);
    adw_header_bar_pack_start(hb, title_box);

    g_signal_connect_object(window, "notify::title", G_CALLBACK(mac_te_on_title_changed), ctx, 0);

    if (txt) {
        if (g_object_class_find_property(G_OBJECT_GET_CLASS(txt), "show-line-numbers")) {
            g_object_set(txt, "show-line-numbers", FALSE, NULL);
        }
        if (g_object_class_find_property(G_OBJECT_GET_CLASS(txt), "show-right-margin")) {
            g_object_set(txt, "show-right-margin", FALSE, NULL);
        }
        if (g_object_class_find_property(G_OBJECT_GET_CLASS(txt), "highlight-current-line")) {
            g_object_set(txt, "highlight-current-line", FALSE, NULL);
        }
        GtkTextBuffer *buf = gtk_text_view_get_buffer(txt);
        if (buf) {
            g_signal_connect_object(buf, "modified-changed", G_CALLBACK(mac_te_on_modified_changed), ctx, 0);
        }
    }
    mac_te_sync_title(ctx);

    /* Add Formatting Toolbar & Ruler to AdwToolbarView */
    GtkWidget *toolbar = mac_te_build_toolbar(ctx);
    adw_toolbar_view_add_top_bar(tv, toolbar);

    ctx->ruler = gtk_drawing_area_new();
    gtk_widget_set_size_request(ctx->ruler, -1, 24);
    gtk_widget_set_hexpand(ctx->ruler, TRUE);
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(ctx->ruler), mac_te_draw_ruler, ctx, NULL);
    adw_toolbar_view_add_top_bar(tv, ctx->ruler);

    hide_inner_toolbar_views_recursive(GTK_WIDGET(window), tv);
    adw_toolbar_view_set_reveal_bottom_bars(tv, FALSE);
    int tb_min_w = 0, tb_nat_w = 0;
    gtk_widget_measure(toolbar, GTK_ORIENTATION_HORIZONTAL, -1, &tb_min_w, &tb_nat_w, NULL, NULL);
    int lock_w = MAX(tb_nat_w, tb_min_w) + 8;
    gtk_widget_set_size_request(GTK_WIDGET(window), lock_w, 320);
    gtk_window_set_default_size(window, MAX(660, lock_w), 460);
    g_object_set_data(G_OBJECT(window), "mac_te_styled", GINT_TO_POINTER(1));
    return G_SOURCE_REMOVE;
}

static void (*orig_gtk_window_present)(GtkWindow *window) = NULL;
void gtk_window_present(GtkWindow *window)
{
    if (!orig_gtk_window_present) {
        orig_gtk_window_present = dlsym(RTLD_NEXT, "gtk_window_present");
    }
    if (orig_gtk_window_present) {
        orig_gtk_window_present(window);
    }
    if (is_text_editor() && window) {
        mac_fix_textedit_window(window);
        g_idle_add_full(G_PRIORITY_DEFAULT_IDLE, mac_fix_textedit_window,
                        g_object_ref(window), g_object_unref);
    }
}

static void (*orig_gtk_window_present_with_time)(GtkWindow *window, guint32 timestamp) = NULL;
void gtk_window_present_with_time(GtkWindow *window, guint32 timestamp)
{
    if (!orig_gtk_window_present_with_time) {
        orig_gtk_window_present_with_time = dlsym(RTLD_NEXT, "gtk_window_present_with_time");
    }
    if (orig_gtk_window_present_with_time) {
        orig_gtk_window_present_with_time(window, timestamp);
    }
    if (is_text_editor() && window) {
        mac_fix_textedit_window(window);
        g_idle_add_full(G_PRIORITY_DEFAULT_IDLE, mac_fix_textedit_window,
                        g_object_ref(window), g_object_unref);
    }
}

static void (*orig_gtk_file_dialog_set_initial_name)(GtkFileDialog *dialog, const char *name) = NULL;
void gtk_file_dialog_set_initial_name(GtkFileDialog *dialog, const char *name)
{
    if (!orig_gtk_file_dialog_set_initial_name) {
        orig_gtk_file_dialog_set_initial_name = dlsym(RTLD_NEXT, "gtk_file_dialog_set_initial_name");
    }
    if (orig_gtk_file_dialog_set_initial_name) {
        if (is_text_editor() && g_mac_te_has_formatting && name && name[0]) {
            char buf[256];
            g_strlcpy(buf, name, sizeof(buf));
            size_t len = strlen(buf);
            if (len > 4 && g_ascii_strcasecmp(buf + len - 4, ".txt") == 0) {
                g_strlcpy(buf + len - 4, ".md", 5);
                orig_gtk_file_dialog_set_initial_name(dialog, buf);
                return;
            } else if (!strchr(buf, '.')) {
                g_strlcat(buf, ".md", sizeof(buf));
                orig_gtk_file_dialog_set_initial_name(dialog, buf);
                return;
            }
        }
        orig_gtk_file_dialog_set_initial_name(dialog, name);
    }
}
