/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Panes of macOS Tahoe's System Settings that GNOME does not have, and the
 * header cards of those it does. Included by mac_tahoe.c. */

#define TAHOE_SHELL "org.gnome.shell.extensions.macw1y-tahoe"
#define TAHOE_LOCK "org.gnome.shell.extensions.wack-lockscreen-clock"
#define TAHOE_IFACE "org.gnome.desktop.interface"
#define TAHOE_BG "org.gnome.desktop.background"

/* The colour lists show each colour as a dot before its name. */
static void tahoe_dot_setup(GtkSignalListItemFactory *f G_GNUC_UNUSED, GtkListItem *it, gpointer d G_GNUC_UNUSED) {
    GtkWidget *box = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 4), *dot = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
    gtk_widget_set_valign(dot, GTK_ALIGN_CENTER);
    gtk_box_append(GTK_BOX(box), dot);
    gtk_box_append(GTK_BOX(box), gtk_label_new(""));
    GtkWidget *check = gtk_image_new_from_icon_name("object-select-symbolic");
    gtk_widget_set_hexpand(check, TRUE);
    gtk_widget_set_halign(check, GTK_ALIGN_END);
    g_object_bind_property(it, "selected", check, "visible", G_BINDING_SYNC_CREATE);
    gtk_box_append(GTK_BOX(box), check);
    gtk_list_item_set_child(it, box);
}
static void tahoe_dot_bind(GtkSignalListItemFactory *f G_GNUC_UNUSED, GtkListItem *it, gpointer colors) {
    GtkWidget *dot = gtk_widget_get_first_child(gtk_list_item_get_child(it));
    gtk_widget_set_visible(dot, colors != NULL);
    gtk_label_set_text(GTK_LABEL(gtk_widget_get_next_sibling(dot)), gtk_string_object_get_string(gtk_list_item_get_item(it)));
    if (!colors) return;
    char *cls[] = { "tahoe-dot", g_strdup_printf("tahoe-swatch-%s", ((const char *const *)colors)[gtk_list_item_get_position(it)]), NULL };
    gtk_widget_set_css_classes(dot, (const char **)cls);
    g_free(cls[1]);
}
static void tahoe_list_look(AdwComboRow *row, const char *const *colors) {
    GtkListItemFactory *f = gtk_signal_list_item_factory_new();
    g_signal_connect(f, "setup", G_CALLBACK(tahoe_dot_setup), NULL);
    g_signal_connect(f, "bind", G_CALLBACK(tahoe_dot_bind), (gpointer)colors);
    adw_combo_row_set_factory(row, f);
    g_object_unref(f);
}

static void tahoe_color_dots(AdwPreferencesGroup *g, int index, const char *const *colors) {
    tahoe_list_look(ADW_COMBO_ROW(adw_preferences_group_get_row(g, index)), colors);
}

static AdwNavigationSplitView *tahoe_split_view(GtkWidget *from) {
    GtkRoot *root = gtk_widget_get_root(from);
    AdwNavigationSplitView *sv = NULL;
    if (root) find_navigation_split_view(GTK_WIDGET(root), &sv);
    return sv;
}

/* Opens a pane by its id, also one that has no row in the sidebar. */
static void tahoe_go(GtkWidget *from, const char *id) {
    AdwNavigationSplitView *sv = tahoe_split_view(from);
    GtkListBox *list = sv ? g_object_get_data(G_OBJECT(sv), "mac_main_listbox") : NULL;
    if (!list) return;
    for (GtkWidget *c = gtk_widget_get_first_child(GTK_WIDGET(list)); c; c = gtk_widget_get_next_sibling(c)) {
        if (!GTK_IS_LIST_BOX_ROW(c) || g_strcmp0(get_sidebar_row_panel_id(GTK_LIST_BOX_ROW(c)), id) != 0) continue;
        gtk_list_box_select_row(list, GTK_LIST_BOX_ROW(c));
        g_signal_emit_by_name(list, "row-activated", c);
        return;
    }
}
static void tahoe_go_cb(GtkWidget *w, gpointer id) { tahoe_go(w, id); }

static GtkWidget *tahoe_tile(const char *id, int size) {
    const TahoePanel *p = tahoe_panel(id);
    GtkWidget *im = gtk_image_new_from_icon_name(p ? p->icon : "tahoe-general-symbolic");
    gtk_image_set_pixel_size(GTK_IMAGE(im), size * 13 / 20);
    gtk_widget_set_size_request(im, size, size);
    gtk_widget_set_valign(im, GTK_ALIGN_CENTER);
    gtk_widget_set_halign(im, GTK_ALIGN_CENTER);
    gtk_widget_add_css_class(im, "tahoe-tile");
    char *cls = g_strdup_printf("tahoe-tile-%s", id);
    gtk_widget_add_css_class(im, cls);
    g_free(cls);
    cls = g_strdup_printf("tahoe-tile-s%d", size);
    gtk_widget_add_css_class(im, cls);
    g_free(cls);
    return im;
}

static GtkWidget *tahoe_nav_row(AdwPreferencesGroup *g, const char *id, const char *title) {
    GtkWidget *row = adw_action_row_new();
    adw_preferences_row_set_title(ADW_PREFERENCES_ROW(row), title);
    adw_action_row_add_prefix(ADW_ACTION_ROW(row), tahoe_tile(id, 20));
    GtkWidget *go = gtk_image_new_from_icon_name("go-next-symbolic");
    gtk_widget_add_css_class(go, "tahoe-chevron");
    adw_action_row_add_suffix(ADW_ACTION_ROW(row), go);
    gtk_list_box_row_set_activatable(GTK_LIST_BOX_ROW(row), TRUE);
    g_signal_connect(row, "activated", G_CALLBACK(tahoe_go_cb), (gpointer)id);
    gtk_widget_add_css_class(row, "tahoe-nav");
    adw_preferences_group_add(g, row);
    return row;
}

static GtkWidget *tahoe_text(const char *text, const char *cls) {
    GtkWidget *l = gtk_label_new(text);
    gtk_label_set_xalign(GTK_LABEL(l), 0);
    gtk_label_set_wrap(GTK_LABEL(l), TRUE);
    gtk_widget_add_css_class(l, cls);
    return l;
}

/* The card that says what the pane is for. */
static GtkWidget *tahoe_header_card(const char *id, const char *text) {
    GtkWidget *box = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 10);
    gtk_widget_add_css_class(box, "card");
    gtk_widget_add_css_class(box, "tahoe-header-card");
    GtkWidget *tile = tahoe_tile(id, 26);
    gtk_widget_set_valign(tile, GTK_ALIGN_START);
    gtk_box_append(GTK_BOX(box), tile);
    GtkWidget *col = gtk_box_new(GTK_ORIENTATION_VERTICAL, 1);
    gtk_widget_set_hexpand(col, TRUE);
    gtk_box_append(GTK_BOX(col), tahoe_text(!g_strcmp0(id, "privacy") ? T_("Конфиденциальность", "Privacy") : tahoe_panel_title(id), "tahoe-card-title"));
    gtk_box_append(GTK_BOX(col), tahoe_text(text, "tahoe-card-text"));
    gtk_box_append(GTK_BOX(box), col);
    return box;
}

static GtkWidget *tahoe_hero_card(const char *id, const char *text) {
    GtkWidget *box = gtk_box_new(GTK_ORIENTATION_VERTICAL, 0);
    gtk_widget_add_css_class(box, "card");
    gtk_widget_add_css_class(box, "tahoe-hero-card");
    gtk_box_append(GTK_BOX(box), tahoe_tile(id, 52));
    GtkWidget *t = gtk_label_new(tahoe_panel_title(id));
    gtk_widget_add_css_class(t, "tahoe-hero-title");
    gtk_box_append(GTK_BOX(box), t);
    GtkWidget *d = tahoe_text(text, "tahoe-card-text");
    gtk_label_set_xalign(GTK_LABEL(d), 0.5);
    gtk_label_set_justify(GTK_LABEL(d), GTK_JUSTIFY_CENTER);
    gtk_box_append(GTK_BOX(box), d);
    return box;
}

static GtkWidget *tahoe_sheet(GtkWidget *from, const char *title, AdwPreferencesPage *page, int width);
static GtkWidget *tahoe_page_finish(AdwPreferencesPage *page, const char *id) {
    GtkWidget *tv = adw_toolbar_view_new();
    GtkWidget *hb = adw_header_bar_new();
    gtk_widget_add_css_class(hb, "flat");
    adw_toolbar_view_add_top_bar(ADW_TOOLBAR_VIEW(tv), hb);
    adw_toolbar_view_set_content(ADW_TOOLBAR_VIEW(tv), GTK_WIDGET(page));
    GtkWidget *nav = GTK_WIDGET(adw_navigation_page_new(tv, tahoe_panel_title(id)));
    adw_navigation_page_set_tag(ADW_NAVIGATION_PAGE(nav), id);
    g_object_ref_sink(nav);
    return nav;
}

/* Buttons at the end of a pane, right-aligned under the last card. */
static GtkWidget *tahoe_button_bar(AdwPreferencesPage *page) {
    AdwPreferencesGroup *g = tahoe_group(page, NULL);
    GtkWidget *bar = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 10);
    gtk_widget_set_halign(bar, GTK_ALIGN_END);
    gtk_widget_add_css_class(bar, "tahoe-button-bar");
    adw_preferences_group_add(g, bar);
    return bar;
}
static GtkWidget *tahoe_button(const char *text) {
    GtkWidget *b = gtk_button_new_with_label(text);
    gtk_widget_add_css_class(b, "tahoe-push");
    gtk_widget_set_valign(b, GTK_ALIGN_CENTER);
    return b;
}

/* --------------------------------------------------- numbers behind a popup */

typedef struct { GSettings *s; const char *key; const guint *values; guint n; gboolean busy; } TahoeUint;
static void tahoe_uint_load(GSettings *s, const char *key, gpointer row) {
    TahoeUint *u = g_object_get_data(G_OBJECT(row), "tahoe");
    guint v = g_settings_get_uint(s, key), best = 0;
    for (guint i = 0; i < u->n; i++)
        if (ABS((gint64)u->values[i] - v) < ABS((gint64)u->values[best] - v)) best = i;
    u->busy = TRUE;
    adw_combo_row_set_selected(ADW_COMBO_ROW(row), best);
    u->busy = FALSE;
}
static void tahoe_uint_changed(GObject *o, GParamSpec *ps G_GNUC_UNUSED, gpointer d G_GNUC_UNUSED) {
    TahoeUint *u = g_object_get_data(o, "tahoe");
    guint i = adw_combo_row_get_selected(ADW_COMBO_ROW(o));
    if (!u->busy && i < u->n) g_settings_set_uint(u->s, u->key, u->values[i]);
}
static GtkWidget *tahoe_uint_combo(AdwPreferencesGroup *g, const char *title, GSettings *s, const char *key,
                                   const guint *values, const char *const *names) {
    GtkWidget *row = adw_combo_row_new();
    adw_preferences_row_set_title(ADW_PREFERENCES_ROW(row), title);
    adw_preferences_row_set_title_selectable(ADW_PREFERENCES_ROW(row), FALSE);
    tahoe_list_look(ADW_COMBO_ROW(row), NULL);
    TahoeUint *u = g_new0(TahoeUint, 1);
    u->s = s; u->key = key; u->values = values; u->n = g_strv_length((char **)names); u->busy = TRUE;
    g_object_set_data_full(G_OBJECT(row), "tahoe", u, g_free);
    GtkStringList *l = gtk_string_list_new(names);
    adw_combo_row_set_model(ADW_COMBO_ROW(row), G_LIST_MODEL(l));
    g_object_unref(l);
    g_signal_connect(row, "notify::selected", G_CALLBACK(tahoe_uint_changed), NULL);
    char *sig = g_strconcat("changed::", key, NULL);
    g_signal_connect_object(s, sig, G_CALLBACK(tahoe_uint_load), row, 0);
    g_free(sig);
    tahoe_uint_load(s, key, row);
    adw_preferences_group_add(g, row);
    return row;
}

/* --------------------------------------------------------------- Appearance */

static gboolean tahoe_dark(void) { return adw_style_manager_get_dark(adw_style_manager_get_default()); }

static void tahoe_rounded(cairo_t *cr, double x, double y, double w, double h, double r) {
    cairo_new_sub_path(cr);
    cairo_arc(cr, x + w - r, y + r, r, -G_PI / 2, 0);
    cairo_arc(cr, x + w - r, y + h - r, r, 0, G_PI / 2);
    cairo_arc(cr, x + r, y + h - r, r, G_PI / 2, G_PI);
    cairo_arc(cr, x + r, y + r, r, G_PI, 1.5 * G_PI);
    cairo_close_path(cr);
}

static void tahoe_paint_mode(cairo_t *cr, double w, double h, gboolean dark) {
    cairo_pattern_t *p = cairo_pattern_create_linear(0, 0, w, h);
    if (dark) {
        cairo_pattern_add_color_stop_rgb(p, 0, 0.09, 0.09, 0.36);
        cairo_pattern_add_color_stop_rgb(p, 0.55, 0.15, 0.22, 0.72);
        cairo_pattern_add_color_stop_rgb(p, 1, 0.03, 0.05, 0.22);
    } else {
        cairo_pattern_add_color_stop_rgb(p, 0, 0.78, 0.87, 0.95);
        cairo_pattern_add_color_stop_rgb(p, 0.5, 0.45, 0.66, 0.90);
        cairo_pattern_add_color_stop_rgb(p, 1, 0.86, 0.93, 0.98);
    }
    cairo_set_source(cr, p);
    cairo_paint(cr);
    cairo_pattern_destroy(p);
    cairo_set_source_rgba(cr, dark ? 0.55 : 1, dark ? 0.62 : 1, 1, dark ? 0.55 : 0.75); /* menu bar */
    cairo_rectangle(cr, 0, 0, w, 6);
    cairo_fill(cr);
    if (dark) cairo_set_source_rgb(cr, 0.16, 0.18, 0.24); else cairo_set_source_rgb(cr, 1, 1, 1);
    tahoe_rounded(cr, 5, 9, 50, 9, 2.5);
    cairo_fill(cr);
    cairo_set_source_rgb(cr, 0.16, 0.48, 0.97);
    tahoe_rounded(cr, 7, 10.5, 46, 6, 2);
    cairo_fill(cr);
    if (dark) cairo_set_source_rgb(cr, 0.10, 0.11, 0.13); else cairo_set_source_rgb(cr, 0.98, 0.98, 0.99);
    tahoe_rounded(cr, 14, 25, w, h, 5);
    cairo_fill(cr);
    static const double c[3][3] = { { 0.94, 0.40, 0.39 }, { 0.96, 0.78, 0.29 }, { 0.38, 0.77, 0.38 } };
    for (int i = 0; i < 3; i++) {
        cairo_set_source_rgb(cr, c[i][0], c[i][1], c[i][2]);
        cairo_arc(cr, 23.5 + i * 11, 34.5, 3.2, 0, 2 * G_PI);
        cairo_fill(cr);
    }
}
static void tahoe_draw_mode(GtkDrawingArea *a G_GNUC_UNUSED, cairo_t *cr, int w, int h, gpointer mode) {
    tahoe_rounded(cr, 0, 0, w, h, 6);
    cairo_clip(cr);
    if (g_strcmp0(mode, "auto") != 0) {
        tahoe_paint_mode(cr, w, h, g_strcmp0(mode, "dark") == 0);
        return;
    }
    cairo_save(cr);
    cairo_rectangle(cr, 0, 0, w / 2.0, h);
    cairo_clip(cr);
    tahoe_paint_mode(cr, w, h, FALSE);
    cairo_restore(cr);
    cairo_rectangle(cr, w / 2.0, 0, w / 2.0, h);
    cairo_clip(cr);
    tahoe_paint_mode(cr, w, h, TRUE);
}

/* default, dark, clear, tinted: the weather icon of the original */
static void tahoe_draw_icon_style(GtkDrawingArea *a G_GNUC_UNUSED, cairo_t *cr, int w, int h, gpointer style) {
    static const double bg[4][6] = {
        { 0.13, 0.36, 0.72, 0.33, 0.62, 0.93 }, { 0.10, 0.10, 0.11, 0.24, 0.24, 0.26 },
        { 0.52, 0.52, 0.54, 0.66, 0.66, 0.68 }, { 0.17, 0.50, 0.96, 0.36, 0.68, 1.00 } };
    int k = !g_strcmp0(style, "dark") ? 1 : !g_strcmp0(style, "clear") ? 2 : !g_strcmp0(style, "tinted") ? 3 : 0;
    tahoe_rounded(cr, 0, 0, w, h, w * 0.23);
    cairo_pattern_t *p = cairo_pattern_create_linear(0, 0, 0, h);
    cairo_pattern_add_color_stop_rgb(p, 0, bg[k][0], bg[k][1], bg[k][2]);
    cairo_pattern_add_color_stop_rgb(p, 1, bg[k][3], bg[k][4], bg[k][5]);
    cairo_set_source(cr, p);
    cairo_fill(cr);
    cairo_pattern_destroy(p);
    double u = w / 28.0;
    if (k < 2) cairo_set_source_rgb(cr, 0.99, 0.80, 0.18); else cairo_set_source_rgba(cr, 1, 1, 1, 0.75);
    cairo_arc(cr, 18.5 * u, 10.5 * u, 4.6 * u, 0, 2 * G_PI);
    cairo_fill(cr);
    cairo_set_source_rgba(cr, 1, 1, 1, k == 2 ? 0.85 : 0.95);
    cairo_arc(cr, 9.5 * u, 17 * u, 4 * u, 0, 2 * G_PI);
    cairo_arc(cr, 14 * u, 14 * u, 4.8 * u, 0, 2 * G_PI);
    cairo_arc(cr, 19 * u, 17.3 * u, 3.7 * u, 0, 2 * G_PI);
    cairo_rectangle(cr, 9.5 * u, 15 * u, 9.5 * u, 6 * u);
    cairo_set_fill_rule(cr, CAIRO_FILL_RULE_WINDING);
    cairo_fill(cr);
}

typedef void (*TahoePick)(GtkWidget *from, const char *value);
typedef struct { GtkWidget *box; TahoePick pick; } TahoeChoice;
static void tahoe_choice_mark(GtkWidget *box, const char *value) {
    GtkLabel *caption = g_object_get_data(G_OBJECT(box), "caption");
    int n = 0, at = 0;
    for (GtkWidget *c = gtk_widget_get_first_child(box); c; c = gtk_widget_get_next_sibling(c)) {
        if (g_strcmp0(g_object_get_data(G_OBJECT(c), "value"), value) == 0) {
            gtk_widget_add_css_class(c, "chosen");
            at = n;
            if (caption) gtk_label_set_text(caption, g_object_get_data(G_OBJECT(c), "name"));
        } else gtk_widget_remove_css_class(c, "chosen");
        n++;
    }
    /* the name stands under the chosen swatch */
    if (caption && n > 1) gtk_label_set_xalign(caption, (float)at / (n - 1));
}
static void tahoe_choice_clicked(GtkButton *b, gpointer data) {
    TahoeChoice *c = data;
    const char *v = g_object_get_data(G_OBJECT(b), "value");
    tahoe_choice_mark(c->box, v);
    c->pick(GTK_WIDGET(b), v);
}
static GtkWidget *tahoe_choice_new(const char *cls, int spacing, TahoePick pick) {
    GtkWidget *box = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, spacing);
    gtk_widget_add_css_class(box, cls);
    gtk_widget_set_valign(box, GTK_ALIGN_CENTER);
    TahoeChoice *c = g_new0(TahoeChoice, 1);
    c->box = box; c->pick = pick;
    g_object_set_data_full(G_OBJECT(box), "choice", c, g_free);
    return box;
}
static void tahoe_choice_add(GtkWidget *box, GtkWidget *picture, const char *value, const char *name) {
    GtkWidget *b = gtk_button_new();
    GtkWidget *col = gtk_box_new(GTK_ORIENTATION_VERTICAL, 2);
    GtkWidget *frame = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
    gtk_widget_add_css_class(frame, "tahoe-choice-frame");
    gtk_widget_set_halign(frame, GTK_ALIGN_CENTER);
    gtk_box_append(GTK_BOX(frame), picture);
    gtk_box_append(GTK_BOX(col), frame);
    if (!g_object_get_data(G_OBJECT(box), "caption")) {
        GtkWidget *l = gtk_label_new(name);
        gtk_widget_add_css_class(l, "tahoe-choice-name");
        gtk_box_append(GTK_BOX(col), l);
    }
    g_object_set_data_full(G_OBJECT(b), "name", g_strdup(name), g_free);
    gtk_button_set_child(GTK_BUTTON(b), col);
    gtk_widget_add_css_class(b, "tahoe-choice");
    gtk_accessible_update_property(GTK_ACCESSIBLE(b), GTK_ACCESSIBLE_PROPERTY_LABEL, name, -1);
    g_object_set_data(G_OBJECT(b), "value", (gpointer)value);
    g_signal_connect(b, "clicked", G_CALLBACK(tahoe_choice_clicked), g_object_get_data(G_OBJECT(box), "choice"));
    gtk_box_append(GTK_BOX(box), b);
}
static GtkWidget *tahoe_drawing(int w, int h, GtkDrawingAreaDrawFunc f, const char *arg) {
    GtkWidget *a = gtk_drawing_area_new();
    gtk_drawing_area_set_content_width(GTK_DRAWING_AREA(a), w);
    gtk_drawing_area_set_content_height(GTK_DRAWING_AREA(a), h);
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(a), f, (gpointer)arg, NULL);
    return a;
}
static void tahoe_title_top(GtkWidget *w) {
    for (GtkWidget *c = gtk_widget_get_first_child(w); c; c = gtk_widget_get_next_sibling(c)) {
        if (GTK_IS_BOX(c) && gtk_widget_has_css_class(c, "title")) gtk_widget_set_valign(c, GTK_ALIGN_START);
        else tahoe_title_top(c);
    }
}
static GtkWidget *tahoe_wide_row(AdwPreferencesGroup *g, const char *title, GtkWidget *suffix) {
    GtkWidget *row = adw_action_row_new();
    adw_preferences_row_set_title(ADW_PREFERENCES_ROW(row), title);
    gtk_widget_add_css_class(row, "tahoe-top-row");
    tahoe_title_top(row);
    adw_action_row_add_suffix(ADW_ACTION_ROW(row), suffix);
    adw_preferences_group_add(g, row);
    return row;
}

static void tahoe_pick_mode(GtkWidget *from G_GNUC_UNUSED, const char *v) {
    GSettings *t = tahoe_settings(TAHOE_SHELL), *ui = tahoe_settings(TAHOE_IFACE);
    if (t) g_settings_set_boolean(t, "appearance-auto", !g_strcmp0(v, "auto"));
    if (g_strcmp0(v, "auto") != 0) g_settings_set_string(ui, "color-scheme", !g_strcmp0(v, "dark") ? "prefer-dark" : "default");
}
static void tahoe_show_mode(GSettings *s G_GNUC_UNUSED, const char *key G_GNUC_UNUSED, gpointer box) {
    GSettings *t = tahoe_settings(TAHOE_SHELL), *ui = tahoe_settings(TAHOE_IFACE);
    char *c = g_settings_get_string(ui, "color-scheme");
    tahoe_choice_mark(box, t && g_settings_get_boolean(t, "appearance-auto") ? "auto" : !g_strcmp0(c, "prefer-dark") ? "dark" : "light");
    g_free(c);
}

static void tahoe_pick_accent(GtkWidget *from G_GNUC_UNUSED, const char *v) {
    GSettings *t = tahoe_settings(TAHOE_SHELL);
    gboolean multi = !g_strcmp0(v, "multicolor");
    if (t) g_settings_set_boolean(t, "accent-multicolor", multi);
    g_settings_set_string(tahoe_settings(TAHOE_IFACE), "accent-color", multi ? "blue" : v);
}
static void tahoe_show_accent(GSettings *s G_GNUC_UNUSED, const char *key G_GNUC_UNUSED, gpointer box) {
    GSettings *t = tahoe_settings(TAHOE_SHELL);
    char *c = g_settings_get_string(tahoe_settings(TAHOE_IFACE), "accent-color");
    tahoe_choice_mark(box, !g_strcmp0(c, "blue") && t && g_settings_get_boolean(t, "accent-multicolor") ? "multicolor" : c);
    g_free(c);
}
static void tahoe_pick_icon_style(GtkWidget *from G_GNUC_UNUSED, const char *v) {
    g_settings_set_string(tahoe_settings(TAHOE_SHELL), "icon-style", v);
}

/* Any colour for tinted icons: hue slider, colour picker, back to the accent */
typedef struct { GSettings *s; GtkWidget *mode, *row, *hue, *pick, *theme; guint later; gboolean busy; } TahoeTint;
static void tahoe_tint_free(gpointer data) {
    TahoeTint *t = data;
    if (t->later) g_source_remove(t->later);
    g_free(t);
}
static void tahoe_tint_show(GSettings *s G_GNUC_UNUSED, const char *key G_GNUC_UNUSED, gpointer row) {
    TahoeTint *t = g_object_get_data(G_OBJECT(row), "tahoe-tint");
    char *style = g_settings_get_string(t->s, "icon-style"), *v = g_settings_get_string(t->s, "icon-tint");
    gboolean tinted = !g_strcmp0(style, "tinted");
    gtk_widget_set_visible(t->mode, tinted || !g_strcmp0(style, "clear"));
    gtk_widget_set_visible(t->row, tinted);
    GdkRGBA c;
    gboolean own = gdk_rgba_parse(&c, v);
    gtk_widget_set_sensitive(t->theme, own);
    if (!own) adw_accent_color_to_rgba(adw_style_manager_get_accent_color(adw_style_manager_get_default()), &c);
    if (!t->later) {
        float h, sat, val;
        gtk_rgb_to_hsv(c.red, c.green, c.blue, &h, &sat, &val);
        t->busy = TRUE;
        gtk_color_dialog_button_set_rgba(GTK_COLOR_DIALOG_BUTTON(t->pick), &c);
        if (sat > 0.05) gtk_range_set_value(GTK_RANGE(t->hue), h);
        t->busy = FALSE;
    }
    g_free(style);
    g_free(v);
}
static void tahoe_tint_store(TahoeTint *t, const GdkRGBA *c) {
    char *hex = g_strdup_printf("#%02x%02x%02x", (int) (c->red * 255 + .5), (int) (c->green * 255 + .5), (int) (c->blue * 255 + .5));
    g_settings_set_string(t->s, "icon-tint", hex);
    g_free(hex);
}
static gboolean tahoe_tint_hue_later(gpointer data) {
    TahoeTint *t = data;
    GdkRGBA c = { .alpha = 1 };
    gtk_hsv_to_rgb(gtk_range_get_value(GTK_RANGE(t->hue)), 0.86, 0.98, &c.red, &c.green, &c.blue);
    tahoe_tint_store(t, &c);
    t->later = 0;
    tahoe_tint_show(NULL, NULL, t->row);
    return G_SOURCE_REMOVE;
}
static void tahoe_tint_hue(GtkRange *r G_GNUC_UNUSED, gpointer data) {
    TahoeTint *t = data;
    if (t->busy) return;
    if (t->later) g_source_remove(t->later);
    t->later = g_timeout_add(250, tahoe_tint_hue_later, t);
}
static void tahoe_tint_picked(GObject *b, GParamSpec *p G_GNUC_UNUSED, gpointer data) {
    TahoeTint *t = data;
    if (!t->busy) tahoe_tint_store(t, gtk_color_dialog_button_get_rgba(GTK_COLOR_DIALOG_BUTTON(b)));
}
static void tahoe_tint_theme(GtkButton *b G_GNUC_UNUSED, gpointer data) {
    g_settings_set_string(((TahoeTint *) data)->s, "icon-tint", "accent");
}
/* returns how many rows it added */
static int tahoe_tint_rows(AdwPreferencesGroup *g, GSettings *s) {
    GSettingsSchema *schema = NULL;
    g_object_get(s, "settings-schema", &schema, NULL);
    gboolean known = schema && g_settings_schema_has_key(schema, "icon-tint");
    if (schema) g_settings_schema_unref(schema);
    if (!known) return 0;
    static const char *const side[] = { "auto", "light", "dark", NULL };
    const char *names[] = { T_("Автоматически", "Automatic"), T_("Светлый", "Light"), T_("Тёмный", "Dark"), NULL };
    TahoeTint *t = g_new0(TahoeTint, 1);
    t->s = s;
    t->mode = tahoe_combo(g, T_("Вариант стиля", "Style variant"), s, "icon-style-mode", side, names);

    GtkWidget *box = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
    gtk_widget_set_valign(box, GTK_ALIGN_CENTER);
    t->hue = gtk_scale_new_with_range(GTK_ORIENTATION_HORIZONTAL, 0, 1, 0.005);
    gtk_scale_set_draw_value(GTK_SCALE(t->hue), FALSE);
    gtk_widget_add_css_class(t->hue, "tahoe-hue");
    gtk_widget_set_size_request(t->hue, 150, -1);
    GtkColorDialog *d = gtk_color_dialog_new();
    gtk_color_dialog_set_with_alpha(d, FALSE);
    t->pick = gtk_color_dialog_button_new(d);
    t->theme = tahoe_button(T_("Цвет темы", "Use Theme Color"));
    gtk_box_append(GTK_BOX(box), t->hue);
    gtk_box_append(GTK_BOX(box), t->pick);
    gtk_box_append(GTK_BOX(box), t->theme);
    t->row = adw_action_row_new();
    adw_preferences_row_set_title(ADW_PREFERENCES_ROW(t->row), T_("Оттенок значков", "Icon tint"));
    adw_action_row_add_suffix(ADW_ACTION_ROW(t->row), box);
    adw_preferences_group_add(g, t->row);
    g_object_set_data_full(G_OBJECT(t->row), "tahoe-tint", t, tahoe_tint_free);
    tahoe_tint_show(s, NULL, t->row);
    g_signal_connect(t->hue, "value-changed", G_CALLBACK(tahoe_tint_hue), t);
    g_signal_connect(t->pick, "notify::rgba", G_CALLBACK(tahoe_tint_picked), t);
    g_signal_connect(t->theme, "clicked", G_CALLBACK(tahoe_tint_theme), t);
    g_signal_connect_object(s, "changed::icon-style", G_CALLBACK(tahoe_tint_show), t->row, 0);
    g_signal_connect_object(s, "changed::icon-tint", G_CALLBACK(tahoe_tint_show), t->row, 0);
    return 2;
}

typedef struct { GSettings *s; const char *key, *value; } TahoeRadio;
static void tahoe_radio_toggled(GtkCheckButton *b, gpointer data) {
    TahoeRadio *r = data;
    char *now = g_settings_get_string(r->s, r->key);
    if (gtk_check_button_get_active(b) && g_strcmp0(now, r->value) != 0) g_settings_set_string(r->s, r->key, r->value);
    g_free(now);
}
static void tahoe_radios(AdwPreferencesGroup *g, const char *title, GSettings *s, const char *key,
                         const char *const *values, const char *const *names) {
    GtkWidget *row = adw_preferences_row_new();
    gtk_list_box_row_set_activatable(GTK_LIST_BOX_ROW(row), FALSE);
    GtkWidget *box = gtk_box_new(GTK_ORIENTATION_VERTICAL, 6);
    gtk_widget_add_css_class(box, "tahoe-radios");
    gtk_box_append(GTK_BOX(box), tahoe_text(title, "title"));
    char *cur = g_settings_get_string(s, key);
    GtkCheckButton *first = NULL;
    for (guint i = 0; values[i]; i++) {
        GtkWidget *b = gtk_check_button_new_with_label(names[i]);
        if (first) gtk_check_button_set_group(GTK_CHECK_BUTTON(b), first); else first = GTK_CHECK_BUTTON(b);
        gtk_check_button_set_active(GTK_CHECK_BUTTON(b), !g_strcmp0(cur, values[i]));
        TahoeRadio *r = g_new0(TahoeRadio, 1);
        r->s = s; r->key = key; r->value = values[i];
        g_object_set_data_full(G_OBJECT(b), "tahoe", r, g_free);
        g_signal_connect(b, "toggled", G_CALLBACK(tahoe_radio_toggled), r);
        gtk_box_append(GTK_BOX(box), b);
    }
    g_free(cur);
    gtk_list_box_row_set_child(GTK_LIST_BOX_ROW(row), box);
    adw_preferences_group_add(g, row);
}

static GtkWidget *tahoe_build_appearance(void) {
    GSettings *t = tahoe_settings(TAHOE_SHELL), *ui = tahoe_settings(TAHOE_IFACE);
    AdwPreferencesPage *page = ADW_PREFERENCES_PAGE(adw_preferences_page_new());
    AdwPreferencesGroup *g = tahoe_group(page, NULL);

    GtkWidget *box = tahoe_choice_new("tahoe-modes", 4, tahoe_pick_mode);
    if (t) tahoe_choice_add(box, tahoe_drawing(67, 45, tahoe_draw_mode, "auto"), "auto", T_("Авто", "Auto"));
    tahoe_choice_add(box, tahoe_drawing(67, 45, tahoe_draw_mode, "light"), "light", T_("Светлое", "Light"));
    tahoe_choice_add(box, tahoe_drawing(67, 45, tahoe_draw_mode, "dark"), "dark", T_("Тёмное", "Dark"));
    tahoe_show_mode(NULL, NULL, box);
    g_signal_connect_object(ui, "changed::color-scheme", G_CALLBACK(tahoe_show_mode), box, 0);
    if (t) g_signal_connect_object(t, "changed::appearance-auto", G_CALLBACK(tahoe_show_mode), box, 0);
    tahoe_wide_row(g, T_("Оформление", "Appearance"), box);

    g = tahoe_group(page, NULL);
    tahoe_nav_row(g, "mac-styling", "Liquid Glass");

    g = tahoe_group(page, T_("Тема", "Theme"));
    static const char *const acc[] = { "multicolor", "blue", "purple", "pink", "red", "orange", "yellow", "green", "slate" };
    const char *accn[] = { T_("Многоцветный", "Multicolor"), T_("Синий", "Blue"), T_("Лиловый", "Purple"), T_("Розовый", "Pink"),
        T_("Красный", "Red"), T_("Оранжевый", "Orange"), T_("Жёлтый", "Yellow"), T_("Зелёный", "Green"), T_("Графитовый", "Graphite") };
    box = tahoe_choice_new("tahoe-accents", 0, tahoe_pick_accent);
    GtkWidget *caption = gtk_label_new(""), *accents = gtk_box_new(GTK_ORIENTATION_VERTICAL, 1);
    gtk_widget_add_css_class(caption, "tahoe-choice-name");
    g_object_set_data(G_OBJECT(box), "caption", caption);
    gtk_box_append(GTK_BOX(accents), box);
    gtk_box_append(GTK_BOX(accents), caption);
    for (guint i = 0; i < G_N_ELEMENTS(acc); i++) {
        GtkWidget *dot = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
        gtk_widget_add_css_class(dot, "tahoe-swatch");
        char *cls = g_strdup_printf("tahoe-swatch-%s", acc[i]);
        gtk_widget_add_css_class(dot, cls);
        g_free(cls);
        tahoe_choice_add(box, dot, acc[i], accn[i]);
    }
    tahoe_show_accent(NULL, NULL, box);
    g_signal_connect_object(ui, "changed::accent-color", G_CALLBACK(tahoe_show_accent), box, 0);
    if (t) g_signal_connect_object(t, "changed::accent-multicolor", G_CALLBACK(tahoe_show_accent), box, 0);
    tahoe_wide_row(g, T_("Цвет", "Color"), accents);
    if (!t) return tahoe_page_finish(page, "appearance");

    static const char *const col[] = { "automatic", "blue", "purple", "pink", "red", "orange", "yellow", "green", "graphite", NULL };
    const char *coln[] = { T_("Автоматически", "Automatic"), T_("Синий", "Blue"), T_("Лиловый", "Purple"), T_("Розовый", "Pink"),
        T_("Красный", "Red"), T_("Оранжевый", "Orange"), T_("Жёлтый", "Yellow"), T_("Зелёный", "Green"), T_("Графитовый", "Graphite"), NULL };
    tahoe_combo(g, T_("Цвет выделенного текста", "Text highlight color"), t, "highlight-color", col, coln);
    tahoe_color_dots(g, 1, col);

    g = tahoe_group(page, NULL);
    static const char *const sty[] = { "default", "dark", "clear", "tinted" };
    const char *styn[] = { T_("По умолчанию", "Default"), T_("Тёмный", "Dark"), T_("Прозрачный", "Clear"), T_("Тонированный", "Tinted") };
    box = tahoe_choice_new("tahoe-styles", 0, tahoe_pick_icon_style);
    for (guint i = 0; i < G_N_ELEMENTS(sty); i++)
        tahoe_choice_add(box, tahoe_drawing(28, 28, tahoe_draw_icon_style, sty[i]), sty[i], styn[i]);
    char *cur = g_settings_get_string(t, "icon-style");
    tahoe_choice_mark(box, cur);
    g_free(cur);
    tahoe_wide_row(g, T_("Стиль значков", "Icon style"), box);
    int more = tahoe_tint_rows(g, t);
    tahoe_combo(g, T_("Цвет папок", "Folder color"), t, "folder-color", col, coln);
    tahoe_color_dots(g, 1 + more, col);

    g = tahoe_group(page, T_("Окна", "Windows"));
    static const char *const sz[] = { "small", "medium", "large", NULL };
    const char *szn[] = { T_("Маленький", "Small"), T_("Средний", "Medium"), T_("Большой", "Large"), NULL };
    tahoe_combo(g, T_("Размер значков в боковом меню", "Sidebar icon size"), t, "sidebar-icon-size", sz, szn);
    tahoe_switch(g, T_("Оттенять фон окон цветом обоев", "Tint window background with wallpaper color"), t, "tint-windows");

    g = tahoe_group(page, NULL);
    static const char *const sb[] = { "auto", "scrolling", "always", NULL };
    const char *sbn[] = { T_("Автоматически, в зависимости от мыши или трекпада", "Automatically based on mouse or trackpad"),
        T_("При прокручивании", "When scrolling"), T_("Всегда", "Always"), NULL };
    tahoe_radios(g, T_("Показывать полосы прокрутки", "Show scroll bars"), t, "scroll-bars", sb, sbn);
    static const char *const sc[] = { "page", "jump", NULL };
    const char *scn[] = { T_("Переход к следующей странице", "Jump to the next page"),
        T_("Переход к месту, обозначенному мышью", "Jump to the spot that’s clicked"), NULL };
    tahoe_radios(g, T_("При нажатии полосы прокрутки выполнять", "Click in the scroll bar to"), t, "scroll-click", sc, scn);

    return tahoe_page_finish(page, "appearance");
}

/* Options the original does not have stay out of its page. */
static void tahoe_dock_more(GtkWidget *b, gpointer s) {
    AdwPreferencesPage *page = ADW_PREFERENCES_PAGE(adw_preferences_page_new());
    AdwPreferencesGroup *g = tahoe_group(page, NULL);
    static const char *const clk[] = { "minimize", "focus-or-previews", NULL };
    const char *clkn[] = { T_("Убирать окно в Dock", "Minimize window"), T_("Показывать окна", "Show windows"), NULL };
    tahoe_combo(g, T_("Клик на значке открытого приложения", "Click the icon of an open app to"), s, "click-action", clk, clkn);
    tahoe_switch(g, T_("Показывать открытые приложения в Dock", "Show open apps in the Dock"), s, "show-running");
    tahoe_switch(g, T_("Анимировать значки, требующие внимания", "Animate icons that need attention"), s, "dance-urgent-applications");
    tahoe_switch(g, T_("Показывать Корзину", "Show Trash"), s, "show-trash");
    tahoe_switch(g, T_("Показывать Dock на всех мониторах", "Show the Dock on every display"), s, "multi-monitor");
    tahoe_sheet(b, T_("Дополнительно", "Advanced"), page, 460);
}

/* ----------------------------------------------------------------- Menu Bar */

static void tahoe_menu_item(AdwPreferencesGroup *g, GSettings *s, const char *key, const char *tile, const char *title, GtkWidget *suffix) {
    GtkWidget *row = adw_action_row_new();
    adw_preferences_row_set_title(ADW_PREFERENCES_ROW(row), title);
    gtk_widget_add_css_class(row, "tahoe-item-row");
    gtk_widget_add_css_class(row, "tahoe-nav");
    adw_action_row_add_prefix(ADW_ACTION_ROW(row), tahoe_tile(tile, 20));
    GtkWidget *c = gtk_check_button_new();
    gtk_widget_set_valign(c, GTK_ALIGN_CENTER);
    if (key) {
        g_settings_bind(s, key, c, "active", G_SETTINGS_BIND_DEFAULT);
        adw_action_row_set_activatable_widget(ADW_ACTION_ROW(row), c);
    } else {
        gtk_widget_set_opacity(c, 0); /* the clock is always there */
        gtk_widget_set_can_target(c, FALSE);
        gtk_widget_set_focusable(c, FALSE);
    }
    adw_action_row_add_prefix(ADW_ACTION_ROW(row), c);
    if (suffix) adw_action_row_add_suffix(ADW_ACTION_ROW(row), suffix);
    adw_preferences_group_add(g, row);
}

/* A sheet over the window, as the buttons with an ellipsis open on a Mac. */
static GtkWidget *tahoe_sheet(GtkWidget *from, const char *title, AdwPreferencesPage *page, int width) {
    AdwDialog *d = adw_dialog_new();
    adw_dialog_set_title(d, title);
    adw_dialog_set_content_width(d, width);
    gtk_widget_add_css_class(GTK_WIDGET(d), "tahoe-sheet");
    gtk_widget_add_css_class(GTK_WIDGET(page), "tahoe-sheet-page");
    GtkWidget *box = gtk_box_new(GTK_ORIENTATION_VERTICAL, 0);
    gtk_box_append(GTK_BOX(box), GTK_WIDGET(page));
    gtk_widget_set_vexpand(GTK_WIDGET(page), TRUE);
    GtkWidget *bar = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
    gtk_widget_set_halign(bar, GTK_ALIGN_END);
    gtk_widget_add_css_class(bar, "tahoe-sheet-bar");
    GtkWidget *ok = tahoe_button(T_("Готово", "Done"));
    gtk_widget_add_css_class(ok, "suggested-action");
    g_signal_connect_swapped(ok, "clicked", G_CALLBACK(adw_dialog_close), d);
    gtk_box_append(GTK_BOX(bar), ok);
    gtk_box_append(GTK_BOX(box), bar);
    adw_dialog_set_child(d, box);
    adw_dialog_set_default_widget(d, ok);
    adw_dialog_present(d, from);
    return GTK_WIDGET(d);
}

static void tahoe_clock_options(GtkWidget *b, gpointer d G_GNUC_UNUSED) {
    GSettings *ui = tahoe_settings(TAHOE_IFACE);
    AdwPreferencesPage *page = ADW_PREFERENCES_PAGE(adw_preferences_page_new());
    AdwPreferencesGroup *g = tahoe_group(page, T_("Дата", "Date"));
    tahoe_switch(g, T_("Показывать дату", "Show date"), ui, "clock-show-date");
    tahoe_switch(g, T_("Показывать день недели", "Show the day of the week"), ui, "clock-show-weekday");
    g = tahoe_group(page, T_("Время", "Time"));
    static const char *const f[] = { "24h", "12h", NULL };
    const char *fn[] = { T_("24-часовой", "24-hour"), T_("12-часовой", "12-hour"), NULL };
    tahoe_combo(g, T_("Формат", "Format"), ui, "clock-format", f, fn);
    tahoe_switch(g, T_("Показывать секунды", "Display the time with seconds"), ui, "clock-show-seconds");
    tahoe_sheet(b, T_("Параметры часов", "Clock Options"), page, 440);
}

static gboolean tahoe_has_sysfs(const char *dir, const char *prefix) {
    GDir *d = g_dir_open(dir, 0, NULL);
    const char *n;
    gboolean r = FALSE;
    while (d && !r && (n = g_dir_read_name(d))) r = g_str_has_prefix(n, prefix);
    if (d) g_dir_close(d);
    return r;
}

static GtkWidget *tahoe_build_menubar(void) {
    GSettings *t = tahoe_settings(TAHOE_SHELL);
    AdwPreferencesPage *page = ADW_PREFERENCES_PAGE(adw_preferences_page_new());
    if (!t) return tahoe_page_finish(page, "menubar");
    AdwPreferencesGroup *g = tahoe_group(page, NULL);
    static const char *const hide[] = { "always", "fullscreen", NULL };
    const char *hiden[] = { T_("Всегда", "Always"), T_("Только в полноэкранном режиме", "In Full Screen Only"), NULL };
    tahoe_combo(g, T_("Автоматически скрывать и показывать строку меню", "Automatically hide and show the menu bar"), t, "menubar-autohide", hide, hiden);
    tahoe_switch(g, T_("Показывать фон строки меню", "Show menu bar background"), t, "menubar-background");

    g = tahoe_group(page, T_("Элементы управления строкой меню", "Menu Bar Controls"));
    GtkWidget *b = tahoe_button(T_("Параметры часов…", "Clock Options…"));
    g_signal_connect(b, "clicked", G_CALLBACK(tahoe_clock_options), NULL);
    tahoe_menu_item(g, t, NULL, "clock", T_("Часы", "Clock"), b);
    tahoe_menu_item(g, t, "menubar-spotlight", "search", "Spotlight", NULL);
    if (tahoe_has_sysfs("/sys/class/net", "wl"))
        tahoe_menu_item(g, t, "menubar-wifi", "wifi", "Wi-Fi", NULL);
    if (tahoe_has_sysfs("/sys/class/bluetooth", "hci"))
        tahoe_menu_item(g, t, "menubar-bluetooth", "bluetooth", "Bluetooth", NULL);
    if (tahoe_has_sysfs("/sys/class/power_supply", "BAT"))
        tahoe_menu_item(g, t, "menubar-battery", "power", T_("Аккумулятор", "Battery"), NULL);
    tahoe_menu_item(g, t, "menubar-sound", "sound", T_("Звук", "Sound"), NULL);
    tahoe_menu_item(g, t, "menubar-input", "keyboard", T_("Меню ввода", "Input menu"), NULL);
    return tahoe_page_finish(page, "menubar");
}

#include "mac_tahoe_more.c"


static GtkWidget *tahoe_build_focus(void) {
    AdwPreferencesPage *page = ADW_PREFERENCES_PAGE(adw_preferences_page_new());
    GSettings *n = tahoe_settings("org.gnome.desktop.notifications");
    AdwPreferencesGroup *g;
    if (!tahoe_focus_modes(page)) {
        g = tahoe_group(page, NULL);
        GtkWidget *row = adw_switch_row_new();
        adw_preferences_row_set_title(ADW_PREFERENCES_ROW(row), T_("Не беспокоить", "Do Not Disturb"));
        adw_action_row_add_prefix(ADW_ACTION_ROW(row), tahoe_tile("focus", 26));
        g_settings_bind(n, "show-banners", row, "active", G_SETTINGS_BIND_INVERT_BOOLEAN);
        adw_preferences_group_add(g, row);
    }
    g = tahoe_group(page, NULL);
    tahoe_nav_row(g, "notifications", T_("Уведомления приложений", "Application notifications"));
    return tahoe_page_finish(page, "focus");
}

/* -------------------------------------------------------------- Lock Screen */

static void tahoe_lock_after_load(GSettings *s, const char *key G_GNUC_UNUSED, gpointer row) {
    static const guint v[] = { 0, 5, 60, 300, 900, 3600 };
    guint d = g_settings_get_uint(s, "lock-delay"), i = 0;
    while (i + 1 < G_N_ELEMENTS(v) && v[i] < d) i++;
    if (!g_settings_get_boolean(s, "lock-enabled")) i = G_N_ELEMENTS(v);
    if (adw_combo_row_get_selected(ADW_COMBO_ROW(row)) != i) adw_combo_row_set_selected(ADW_COMBO_ROW(row), i);
}
static void tahoe_lock_after_changed(GObject *o, GParamSpec *ps G_GNUC_UNUSED, gpointer s) {
    static const guint v[] = { 0, 5, 60, 300, 900, 3600 };
    guint i = adw_combo_row_get_selected(ADW_COMBO_ROW(o));
    gboolean on = i < G_N_ELEMENTS(v);
    if (g_settings_get_boolean(s, "lock-enabled") != on) g_settings_set_boolean(s, "lock-enabled", on);
    if (on && g_settings_get_uint(s, "lock-delay") != v[i]) g_settings_set_uint(s, "lock-delay", v[i]);
}

static void tahoe_message_edit(GtkWidget *b, gpointer s) {
    AdwPreferencesPage *page = ADW_PREFERENCES_PAGE(adw_preferences_page_new());
    AdwPreferencesGroup *g = tahoe_group(page, NULL);
    GtkWidget *row = adw_entry_row_new();
    adw_preferences_row_set_title(ADW_PREFERENCES_ROW(row), T_("Сообщение на заблокированном экране", "Message on the locked screen"));
    g_settings_bind(s, "cupertino-lockscreen-message-text", row, "text", G_SETTINGS_BIND_DEFAULT);
    adw_preferences_group_add(g, row);
    tahoe_sheet(b, T_("Сообщение", "Message"), page, 420);
}

static void tahoe_bool_popup_load(GSettings *s, const char *key, gpointer row) {
    guint i = g_settings_get_boolean(s, key) ? 0 : 1;
    if (adw_combo_row_get_selected(ADW_COMBO_ROW(row)) != i) adw_combo_row_set_selected(ADW_COMBO_ROW(row), i);
}
static void tahoe_bool_popup_changed(GObject *o, GParamSpec *ps G_GNUC_UNUSED, gpointer s) {
    const char *key = g_object_get_data(o, "key");
    gboolean on = adw_combo_row_get_selected(ADW_COMBO_ROW(o)) == 0;
    if (g_settings_get_boolean(s, key) != on) g_settings_set_boolean(s, key, on);
}
static void tahoe_bool_popup(AdwPreferencesGroup *g, const char *title, GSettings *s, const char *key, const char *yes, const char *no) {
    GtkWidget *row = adw_combo_row_new();
    adw_preferences_row_set_title(ADW_PREFERENCES_ROW(row), title);
    const char *names[] = { yes, no, NULL };
    GtkStringList *l = gtk_string_list_new(names);
    adw_combo_row_set_model(ADW_COMBO_ROW(row), G_LIST_MODEL(l));
    g_object_unref(l);
    tahoe_list_look(ADW_COMBO_ROW(row), NULL);
    g_object_set_data(G_OBJECT(row), "key", (gpointer)key);
    tahoe_bool_popup_load(s, key, row);
    g_signal_connect(row, "notify::selected", G_CALLBACK(tahoe_bool_popup_changed), s);
    char *sig = g_strconcat("changed::", key, NULL);
    g_signal_connect_object(s, sig, G_CALLBACK(tahoe_bool_popup_load), row, 0);
    g_free(sig);
    adw_preferences_group_add(g, row);
}

static GtkWidget *tahoe_build_lockscreen(void) {
    AdwPreferencesPage *page = ADW_PREFERENCES_PAGE(adw_preferences_page_new());
    GSettings *ses = tahoe_settings("org.gnome.desktop.session"), *ss = tahoe_settings("org.gnome.desktop.screensaver"), *lk = tahoe_settings(TAHOE_LOCK);
    AdwPreferencesGroup *g = tahoe_group(page, NULL);
    static const guint idle[] = { 60, 120, 180, 300, 600, 1200, 1800, 3600, 7200, 10800, 0 };
    const char *idlen[] = { T_("Через 1 минуту", "For 1 minute"), T_("Через 2 минуты", "For 2 minutes"), T_("Через 3 минуты", "For 3 minutes"),
        T_("Через 5 минут", "For 5 minutes"), T_("Через 10 минут", "For 10 minutes"), T_("Через 20 минут", "For 20 minutes"),
        T_("Через 30 минут", "For 30 minutes"), T_("Через 1 час", "For 1 hour"), T_("Через 2 часа", "For 2 hours"),
        T_("Через 3 часа", "For 3 hours"), T_("Никогда", "Never"), NULL };
    tahoe_uint_combo(g, T_("Выключать дисплей в неактивном режиме", "Turn display off when inactive"), ses, "idle-delay", idle, idlen);
    GtkWidget *row = adw_combo_row_new();
    adw_preferences_row_set_title(ADW_PREFERENCES_ROW(row), T_("Запрашивать пароль после выключения дисплея", "Require password after display is turned off"));
    const char *lockn[] = { T_("Сразу", "Immediately"), T_("Через 5 секунд", "After 5 seconds"), T_("Через 1 минуту", "After 1 minute"),
        T_("Через 5 минут", "After 5 minutes"), T_("Через 15 минут", "After 15 minutes"), T_("Через 1 час", "After 1 hour"), T_("Никогда", "Never"), NULL };
    GtkStringList *l = gtk_string_list_new(lockn);
    adw_combo_row_set_model(ADW_COMBO_ROW(row), G_LIST_MODEL(l));
    g_object_unref(l);
    tahoe_list_look(ADW_COMBO_ROW(row), NULL);
    tahoe_lock_after_load(ss, NULL, row);
    g_signal_connect(row, "notify::selected", G_CALLBACK(tahoe_lock_after_changed), ss);
    g_signal_connect_object(ss, "changed::lock-delay", G_CALLBACK(tahoe_lock_after_load), row, 0);
    g_signal_connect_object(ss, "changed::lock-enabled", G_CALLBACK(tahoe_lock_after_load), row, 0);
    adw_preferences_group_add(g, row);

    if (lk) {
        g = tahoe_group(page, NULL);
        if (tahoe_has(lk, "show-password-hints")) tahoe_switch(g, T_("Показывать подсказки для паролей", "Show password hints"), lk, "show-password-hints");
        row = adw_action_row_new();
        adw_preferences_row_set_title(ADW_PREFERENCES_ROW(row), T_("Показывать сообщение на заблокированном экране", "Show message when locked"));
        GtkWidget *sw = gtk_switch_new(), *b = tahoe_button(T_("Задать…", "Set…"));
        gtk_widget_set_valign(sw, GTK_ALIGN_CENTER);
        g_settings_bind(lk, "cupertino-lockscreen-message-enable", sw, "active", G_SETTINGS_BIND_DEFAULT);
        g_object_bind_property(sw, "active", b, "sensitive", G_BINDING_SYNC_CREATE);
        g_signal_connect(b, "clicked", G_CALLBACK(tahoe_message_edit), lk);
        adw_action_row_add_suffix(ADW_ACTION_ROW(row), sw);
        adw_action_row_add_suffix(ADW_ACTION_ROW(row), b);
        adw_preferences_group_add(g, row);
        g = tahoe_group(page, T_("При смене пользователя", "When Switching User"));
        if (tahoe_has(lk, "login-window-list")) tahoe_bool_popup(g, T_("Окно входа показывает", "Login window shows"), lk, "login-window-list",
            T_("Список пользователей", "List of users"), T_("Имя и пароль", "Name and password"));
        tahoe_switch(g, T_("Показывать кнопки «Режим сна», «Перезагрузить» и «Выключить»", "Show the Sleep, Restart, and Shut Down buttons"), lk, "cupertino-system-actions");
    }
    GtkWidget *bar = tahoe_button_bar(page), *b = tahoe_button(T_("Универсальный доступ…", "Accessibility Options…"));
    g_signal_connect(b, "clicked", G_CALLBACK(tahoe_go_cb), "universal-access");
    gtk_box_append(GTK_BOX(bar), b);
    return tahoe_page_finish(page, "lockscreen");
}

/* ----------------------------------------------------------- Login password */

static void tahoe_users_cb(GtkWidget *b, gpointer d G_GNUC_UNUSED) { tahoe_go(b, "users"); }
static GtkWidget *tahoe_build_password(void) {
    AdwPreferencesPage *page = ADW_PREFERENCES_PAGE(adw_preferences_page_new());
    AdwPreferencesGroup *g = tahoe_group(page, T_("Пароль", "Password"));
    GtkWidget *row = adw_action_row_new();
    adw_preferences_row_set_title(ADW_PREFERENCES_ROW(row), T_("Для этого пользователя задан пароль для входа.", "A login password has been set for this user."));
    GtkWidget *b = tahoe_button(T_("Изменить…", "Change…"));
    g_signal_connect(b, "clicked", G_CALLBACK(tahoe_users_cb), NULL);
    adw_action_row_add_suffix(ADW_ACTION_ROW(row), b);
    adw_preferences_group_add(g, row);
    return tahoe_page_finish(page, "password");
}

/* ---------------------------------------------------------------- Wallpaper */

typedef struct { char *light, *dark, *name; } TahoeWall;
static void tahoe_wall_free(gpointer p) { TahoeWall *w = p; g_free(w->light); g_free(w->dark); g_free(w->name); g_free(w); }

static GtkWidget *tahoe_wall_now_pic, *tahoe_wall_now_name, *tahoe_wall_photos;

typedef struct { char *path; int w, h; } TahoeThumb;
static void tahoe_thumb_free(gpointer p) { TahoeThumb *t = p; g_free(t->path); g_free(t); }
/* A timed wallpaper is a schedule that names its pictures: the first one stands for it. */
static char *tahoe_wall_file(const char *path) {
    char *text = NULL, *found = NULL;
    if (!g_str_has_suffix(path, ".xml") || !g_file_get_contents(path, &text, NULL, NULL)) return g_strdup(path);
    GRegex *re = g_regex_new("<(?:file|from|to|size[^>]*)>\\s*(/[^<]+?)\\s*<", 0, 0, NULL);
    GMatchInfo *m = NULL;
    if (g_regex_match(re, text, 0, &m)) found = g_match_info_fetch(m, 1);
    g_match_info_free(m);
    g_regex_unref(re);
    g_free(text);
    return found ? found : g_strdup(path);
}
static void tahoe_thumb_thread(gpointer data, gpointer u G_GNUC_UNUSED) {
    GTask *task = data;
    TahoeThumb *t = g_task_get_task_data(task);
    GError *e = NULL;
    GdkPixbuf *p = NULL;
    char *path = tahoe_wall_file(t->path);
    /* Large photos take a second to decode, so the small copy is kept. */
    GStatBuf st = {0};
    g_stat(path, &st);
    char *id = g_strdup_printf("%s|%ld|%ld|%dx%d", path, (long)st.st_mtime, (long)st.st_size, t->w, t->h);
    char *sum = g_compute_checksum_for_string(G_CHECKSUM_MD5, id, -1);
    char *dir = g_build_filename(g_get_user_cache_dir(), "macw1y", "wallpapers", NULL);
    char *kept = g_strdup_printf("%s/%s.png", dir, sum);
    if (g_file_test(kept, G_FILE_TEST_EXISTS)) p = gdk_pixbuf_new_from_file(kept, NULL);
    if (!p) {
        /* A little over the frame, so that the usual shapes still cover it. */
        int side = MAX(t->w, t->h) * 5 / 4;
        p = gdk_pixbuf_new_from_file_at_scale(path, side, side, TRUE, &e);
        if (p && g_mkdir_with_parents(dir, 0700) == 0) {
            char *part = g_strdup_printf("%s.%p", kept, (void *)task);
            if (gdk_pixbuf_save(p, part, "png", NULL, NULL)) g_rename(part, kept); else g_unlink(part);
            g_free(part);
        }
    }
    g_free(id); g_free(sum); g_free(dir); g_free(kept); g_free(path);
    if (p) g_task_return_pointer(task, p, g_object_unref); else g_task_return_error(task, e);
    g_object_unref(task);
}
static void tahoe_draw_thumb(GtkDrawingArea *a, cairo_t *cr, int w, int h, gpointer d G_GNUC_UNUSED) {
    GdkPixbuf *p = g_object_get_data(G_OBJECT(a), "pixbuf");
    if (!p) return;
    double pw = gdk_pixbuf_get_width(p), ph = gdk_pixbuf_get_height(p), k = MAX(w / pw, h / ph);
    cairo_translate(cr, (w - pw * k) / 2, (h - ph * k) / 2);
    cairo_scale(cr, k, k);
    gdk_cairo_set_source_pixbuf(cr, p, 0, 0);
    cairo_paint(cr);
}
static void tahoe_thumb_done(GObject *o, GAsyncResult *res, gpointer d G_GNUC_UNUSED) {
    GError *e = NULL;
    GdkPixbuf *p = g_task_propagate_pointer(G_TASK(res), &e);
    if (!p) {
        g_warning("wallpaper preview: %s", e ? e->message : "?");
        g_clear_error(&e);
        return;
    }
    g_object_set_data_full(o, "pixbuf", p, g_object_unref);
    gtk_widget_queue_draw(GTK_WIDGET(o));
}
static void tahoe_picture_load(GtkWidget *pic, const char *path, int w, int h) {
    int k = 2; /* sharp on a scaled screen too */
    GTask *task = g_task_new(pic, NULL, tahoe_thumb_done, NULL);
    TahoeThumb *t = g_new0(TahoeThumb, 1);
    t->path = g_strdup(path); t->w = w * k; t->h = h * k;
    g_task_set_task_data(task, t, tahoe_thumb_free);
    /* One at a time, in the order of the page: the JPEG XL loader of glycin
     * stalls when asked for several pictures at once. */
    static GThreadPool *pool;
    if (!pool) pool = g_thread_pool_new(tahoe_thumb_thread, NULL, 1, FALSE, NULL);
    g_thread_pool_push(pool, task, NULL);
    if (pic == tahoe_wall_now_pic) g_thread_pool_move_to_front(pool, task);
}
static GtkWidget *tahoe_picture(const char *path, int w, int h) {
    GtkWidget *pic = tahoe_drawing(w, h, tahoe_draw_thumb, NULL);
    gtk_widget_set_halign(pic, GTK_ALIGN_CENTER);
    gtk_widget_set_valign(pic, GTK_ALIGN_START);
    gtk_widget_set_overflow(pic, GTK_OVERFLOW_HIDDEN);
    gtk_widget_add_css_class(pic, "tahoe-wall-pic");
    if (path) tahoe_picture_load(pic, path, w, h);
    return pic;
}

static void tahoe_wall_show_now(GSettings *s, const char *key G_GNUC_UNUSED, gpointer d G_GNUC_UNUSED) {
    if (!tahoe_wall_now_pic) return;
    char *opt = g_settings_get_string(s, "picture-options");
    if (!g_strcmp0(opt, "none")) {
        char *c = g_settings_get_string(s, "primary-color");
        g_object_set_data(G_OBJECT(tahoe_wall_now_pic), "pixbuf", NULL);
        gtk_widget_queue_draw(tahoe_wall_now_pic);
        gtk_label_set_text(GTK_LABEL(tahoe_wall_now_name), T_("Цвет", "Color"));
        g_free(c);
    } else {
        char *uri = g_settings_get_string(s, tahoe_dark() ? "picture-uri-dark" : "picture-uri");
        char *path = g_filename_from_uri(uri, NULL, NULL);
        if (path) {
            tahoe_picture_load(tahoe_wall_now_pic, path, 154, 96);
            char *base = g_path_get_basename(path), *dot = strrchr(base, '.');
            if (dot && dot != base) *dot = 0;
            const char *known = g_object_get_data(G_OBJECT(tahoe_wall_now_name), "name-of");
            const char *name = g_object_get_data(G_OBJECT(tahoe_wall_now_name), "name");
            gtk_label_set_text(GTK_LABEL(tahoe_wall_now_name), known && name && !g_strcmp0(known, uri) ? name :
                !g_strcmp0(base, "background") ? T_("Своё изображение", "Your picture") : base);
            g_free(base);
        }
        g_free(path);
        g_free(uri);
    }
    g_free(opt);
}
static void tahoe_wall_set(const char *light, const char *dark, const char *name) {
    GSettings *s = tahoe_settings(TAHOE_BG);
    g_object_set_data_full(G_OBJECT(tahoe_wall_now_name), "name-of", g_strdup(tahoe_dark() && dark ? dark : light), g_free);
    g_object_set_data_full(G_OBJECT(tahoe_wall_now_name), "name", g_strdup(name), g_free);
    g_settings_delay(s);
    g_settings_set_string(s, "picture-options", "zoom");
    g_settings_set_string(s, "picture-uri", light);
    g_settings_set_string(s, "picture-uri-dark", dark ? dark : light);
    g_settings_apply(s);
    tahoe_wall_show_now(s, NULL, NULL);
}
static void tahoe_wall_clicked(GtkButton *b, gpointer d G_GNUC_UNUSED) {
    TahoeWall *w = g_object_get_data(G_OBJECT(b), "wall");
    tahoe_wall_set(w->light, w->dark, w->name);
}
static void tahoe_color_clicked(GtkButton *b, gpointer d G_GNUC_UNUSED) {
    GSettings *s = tahoe_settings(TAHOE_BG);
    g_settings_delay(s);
    g_settings_set_string(s, "primary-color", g_object_get_data(G_OBJECT(b), "color"));
    g_settings_set_string(s, "color-shading-type", "solid");
    g_settings_set_string(s, "picture-options", "none");
    g_settings_apply(s);
}

static GtkWidget *tahoe_wall_button(GtkWidget *pic, const char *name) {
    GtkWidget *b = gtk_button_new(), *col = gtk_box_new(GTK_ORIENTATION_VERTICAL, 4);
    gtk_widget_add_css_class(b, "tahoe-wall");
    gtk_box_append(GTK_BOX(col), pic);
    if (name) {
        GtkWidget *l = gtk_label_new(name);
        gtk_label_set_ellipsize(GTK_LABEL(l), PANGO_ELLIPSIZE_END);
        gtk_label_set_max_width_chars(GTK_LABEL(l), 12);
        gtk_widget_add_css_class(l, "tahoe-choice-name");
        gtk_box_append(GTK_BOX(col), l);
    }
    gtk_button_set_child(GTK_BUTTON(b), col);
    return b;
}
static GtkWidget *tahoe_wall_strip(AdwPreferencesPage *page, const char *title) {
    AdwPreferencesGroup *g = tahoe_group(page, title);
    GtkWidget *sw = gtk_scrolled_window_new(), *box = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 9);
    gtk_scrolled_window_set_policy(GTK_SCROLLED_WINDOW(sw), GTK_POLICY_EXTERNAL, GTK_POLICY_NEVER);
    gtk_scrolled_window_set_propagate_natural_height(GTK_SCROLLED_WINDOW(sw), TRUE);
    gtk_widget_add_css_class(sw, "tahoe-wall-strip");
    gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(sw), box);
    adw_preferences_group_add(g, sw);
    return box;
}
static void tahoe_wall_add(GtkWidget *strip, TahoeWall *w) {
    char *path = g_filename_from_uri(w->light, NULL, NULL);
    GtkWidget *b = tahoe_wall_button(tahoe_picture(path, 103, 68), w->name);
    g_object_set_data_full(G_OBJECT(b), "wall", w, tahoe_wall_free);
    g_signal_connect(b, "clicked", G_CALLBACK(tahoe_wall_clicked), NULL);
    gtk_box_append(GTK_BOX(strip), b);
    g_free(path);
}

/* gnome-background-properties: name, filename, filename-dark */
typedef struct { GPtrArray *out; TahoeWall *cur; char *tag; gboolean own_name; } TahoeXml;
static void tahoe_xml_start(GMarkupParseContext *c G_GNUC_UNUSED, const char *el, const char **an, const char **av, gpointer u, GError **e G_GNUC_UNUSED) {
    TahoeXml *x = u;
    if (!g_strcmp0(el, "wallpaper")) {
        x->cur = g_new0(TahoeWall, 1);
        for (int i = 0; an[i]; i++) if (!g_strcmp0(an[i], "deleted") && !g_strcmp0(av[i], "true")) g_clear_pointer(&x->cur, tahoe_wall_free);
    }
    g_free(x->tag);
    x->tag = g_strdup(el);
    for (int i = 0; an[i]; i++) if (g_str_has_suffix(an[i], "lang")) g_clear_pointer(&x->tag, g_free);
}
static void tahoe_xml_text(GMarkupParseContext *c G_GNUC_UNUSED, const char *text, gsize n G_GNUC_UNUSED, gpointer u, GError **e G_GNUC_UNUSED) {
    TahoeXml *x = u;
    if (!x->cur || !x->tag) return;
    char *t = g_strstrip(g_strdup(text));
    if (*t && !g_strcmp0(x->tag, "name") && !x->cur->name) x->cur->name = g_strdup(t);
    else if (*t && !g_strcmp0(x->tag, "filename") && !x->cur->light) x->cur->light = g_filename_to_uri(t, NULL, NULL);
    else if (*t && !g_strcmp0(x->tag, "filename-dark") && !x->cur->dark) x->cur->dark = g_filename_to_uri(t, NULL, NULL);
    g_free(t);
}
static void tahoe_xml_end(GMarkupParseContext *c G_GNUC_UNUSED, const char *el, gpointer u, GError **e G_GNUC_UNUSED) {
    TahoeXml *x = u;
    g_clear_pointer(&x->tag, g_free);
    if (g_strcmp0(el, "wallpaper") != 0 || !x->cur) return;
    char *p = x->cur->light ? g_filename_from_uri(x->cur->light, NULL, NULL) : NULL;
    if (p && g_file_test(p, G_FILE_TEST_EXISTS) && !g_str_has_suffix(p, ".xml")) g_ptr_array_add(x->out, x->cur);
    else tahoe_wall_free(x->cur);
    g_free(p);
    x->cur = NULL;
}
static GPtrArray *tahoe_wall_list(void) {
    static const GMarkupParser parser = { tahoe_xml_start, tahoe_xml_end, tahoe_xml_text, NULL, NULL };
    TahoeXml x = { g_ptr_array_new(), NULL, NULL, FALSE };
    const char *const *dirs = g_get_system_data_dirs();
    for (int i = 0; dirs[i]; i++) {
        char *dir = g_build_filename(dirs[i], "gnome-background-properties", NULL);
        GDir *d = g_dir_open(dir, 0, NULL);
        const char *n;
        while (d && (n = g_dir_read_name(d))) {
            char *f = g_build_filename(dir, n, NULL), *txt = NULL;
            gsize len = 0;
            if (g_str_has_suffix(n, ".xml") && g_file_get_contents(f, &txt, &len, NULL)) {
                GMarkupParseContext *c = g_markup_parse_context_new(&parser, 0, &x, NULL);
                g_markup_parse_context_parse(c, txt, len, NULL);
                g_markup_parse_context_free(c);
                g_clear_pointer(&x.cur, tahoe_wall_free);
                g_clear_pointer(&x.tag, g_free);
            }
            g_free(txt);
            g_free(f);
        }
        if (d) g_dir_close(d);
        g_free(dir);
    }
    return x.out;
}

static gboolean tahoe_is_image(const char *n) {
    char *l = g_ascii_strdown(n, -1);
    gboolean r = g_str_has_suffix(l, ".jpg") || g_str_has_suffix(l, ".jpeg") || g_str_has_suffix(l, ".png") ||
        g_str_has_suffix(l, ".webp") || g_str_has_suffix(l, ".jxl") || g_str_has_suffix(l, ".avif") || g_str_has_suffix(l, ".heic");
    g_free(l);
    return r;
}
static void tahoe_wall_folder(GtkWidget *strip, const char *dir, int depth) {
    GDir *d = g_dir_open(dir, 0, NULL);
    const char *n;
    while (d && (n = g_dir_read_name(d))) {
        char *f = g_build_filename(dir, n, NULL);
        if (g_file_test(f, G_FILE_TEST_IS_DIR)) {
            if (depth) tahoe_wall_folder(strip, f, depth - 1);
        } else if (tahoe_is_image(n)) {
            TahoeWall *w = g_new0(TahoeWall, 1);
            w->light = g_filename_to_uri(f, NULL, NULL);
            w->name = g_strdup(n);
            char *dot = strrchr(w->name, '.');
            if (dot) *dot = 0;
            tahoe_wall_add(strip, w);
        }
        g_free(f);
    }
    if (d) g_dir_close(d);
}

static void tahoe_photo_chosen(GObject *o, GAsyncResult *res, gpointer d G_GNUC_UNUSED) {
    GFile *f = gtk_file_dialog_open_finish(GTK_FILE_DIALOG(o), res, NULL);
    if (!f) return;
    /* A copy, so that the wallpaper stays when the original goes away. */
    char *dir = g_build_filename(g_get_user_data_dir(), "backgrounds", NULL), *base = g_file_get_basename(f);
    g_mkdir_with_parents(dir, 0755);
    GFile *to = g_file_new_build_filename(dir, base, NULL);
    GError *e = NULL;
    gboolean was = g_file_query_exists(to, NULL);
    if (!was && !g_file_copy(f, to, G_FILE_COPY_NONE, NULL, NULL, NULL, &e)) {
        g_warning("wallpaper: %s", e->message);
        g_clear_error(&e);
    } else {
        char *uri = g_file_get_uri(to), *dot = strrchr(base, '.');
        if (dot) *dot = 0;
        tahoe_wall_set(uri, NULL, base);
        if (!was) {
            TahoeWall *w = g_new0(TahoeWall, 1);
            w->light = g_strdup(uri);
            w->name = g_strdup(base);
            tahoe_wall_add(tahoe_wall_photos, w);
        }
        g_free(uri);
    }
    g_free(dir); g_free(base);
    g_object_unref(to); g_object_unref(f);
}
static void tahoe_photo_add(GtkWidget *b, gpointer d G_GNUC_UNUSED) {
    GtkFileDialog *dlg = gtk_file_dialog_new();
    GtkFileFilter *ff = gtk_file_filter_new();
    gtk_file_filter_add_pixbuf_formats(ff);
    gtk_file_dialog_set_default_filter(dlg, ff);
    g_object_unref(ff);
    gtk_file_dialog_set_title(dlg, T_("Добавить фото", "Add Photo"));
    gtk_file_dialog_open(dlg, GTK_WINDOW(gtk_widget_get_root(b)), NULL, tahoe_photo_chosen, NULL);
    g_object_unref(dlg);
}

/* The six clock fonts of macOS, the same as in the lock screen's clockFont.js. */
typedef struct { const char *id, *families[4]; int heaviest; gboolean variable, stencil, rail; } TahoeClockFont;
static const TahoeClockFont TAHOE_CLOCKS[] = {
    { "display", { "Default Display" }, 0, FALSE, FALSE, FALSE },
    { "rounded", { "Default Rounded" }, 0, FALSE, FALSE, FALSE },
    { "stencil", { "Default Display" }, 0, FALSE, TRUE, FALSE },
    { "serif", { "New York", "Noto Serif" }, 0, TRUE, FALSE, FALSE },
    { "slab", { "Rockwell", "Roboto Slab", "URW Bookman", "Noto Serif" }, 600, FALSE, FALSE, FALSE },
    { "rail", { "Default Display" }, 0, FALSE, FALSE, TRUE },
};
static const char *tahoe_clock_family(const TahoeClockFont *f) {
    static GHashTable *have = NULL;
    if (!have) {
        PangoFontFamily **all = NULL;
        int n = 0;
        have = g_hash_table_new(g_str_hash, g_str_equal);
        pango_font_map_list_families(pango_cairo_font_map_get_default(), &all, &n);
        for (int i = 0; i < n; i++) g_hash_table_add(have, g_strdup(pango_font_family_get_name(all[i])));
        g_free(all);
    }
    for (guint i = 0; i < G_N_ELEMENTS(f->families) && f->families[i]; i++)
        if (g_hash_table_contains(have, f->families[i])) return f->families[i];
    return f->families[0];
}
static const TahoeClockFont *tahoe_clock_font(GSettings *lk) {
    char *id = g_settings_get_string(lk, "clock-font");
    const TahoeClockFont *f = &TAHOE_CLOCKS[0];
    for (guint i = 0; i < G_N_ELEMENTS(TAHOE_CLOCKS); i++) if (!strcmp(TAHOE_CLOCKS[i].id, id)) f = &TAHOE_CLOCKS[i];
    g_free(id);
    return f;
}
/* Draws the figures with their middle at cx and their feet at base. */
static void tahoe_clock_draw(cairo_t *cr, const TahoeClockFont *f, int weight, const char *text, double size, double cx, double base, const GdkRGBA *c) {
    PangoLayout *l = pango_cairo_create_layout(cr);
    PangoFontDescription *d = pango_font_description_new();
    pango_font_description_set_family(d, tahoe_clock_family(f));
    pango_font_description_set_weight(d, weight / 100 * 100);
    pango_font_description_set_absolute_size(d, size * PANGO_SCALE);
    if (f->variable) {
        char *v = g_strdup_printf("wght=%d", weight);
        pango_font_description_set_variations(d, v);
        g_free(v);
    }
    pango_layout_set_font_description(l, d);
    pango_layout_set_text(l, text, -1);
    int w;
    pango_layout_get_pixel_size(l, &w, NULL);
    double x = cx - w / 2.0, y = base - pango_layout_get_baseline(l) / (double)PANGO_SCALE, cap = size * 0.716;
    cairo_push_group(cr);
    gdk_cairo_set_source_rgba(cr, c);
    cairo_move_to(cr, x, y);
    pango_cairo_layout_path(cr, l);
    if (f->rail) {
        cairo_clip_preserve(cr);
        cairo_set_line_width(cr, size * 0.05);
        cairo_stroke(cr);
    } else {
        if (f->heaviest && f->heaviest < weight) {
            cairo_set_line_width(cr, (weight - f->heaviest) * size * 0.00012);
            cairo_stroke_preserve(cr);
        }
        cairo_fill(cr);
    }
    if (f->stencil) {
        cairo_set_operator(cr, CAIRO_OPERATOR_CLEAR);
        cairo_set_line_width(cr, size * 0.045);
        for (int i = 0; text[i]; i++) {
            PangoRectangle r;
            pango_layout_index_to_pos(l, i, &r);
            double gx = x + r.x / (double)PANGO_SCALE, gw = r.width / (double)PANGO_SCALE, t = base - cap;
            if (text[i] == '1') { cairo_move_to(cr, gx + gw * .30, t + cap * .36); cairo_line_to(cr, gx + gw * .62, t - cap * .06); }
            if (text[i] == '2') { cairo_move_to(cr, gx + gw * .36, t + cap * 1.02); cairo_line_to(cr, gx + gw * .72, t + cap * .62); }
            cairo_stroke(cr);
        }
    }
    cairo_pop_group_to_source(cr);
    cairo_paint(cr);
    pango_font_description_free(d);
    g_object_unref(l);
}

static void tahoe_clock_choice_draw(GtkDrawingArea *a, cairo_t *cr, int w, int h, gpointer font) {
    GSettings *lk = tahoe_settings(TAHOE_LOCK);
    GdkRGBA c;
    gtk_widget_get_color(GTK_WIDGET(a), &c);
    c.alpha *= 0.78;
    tahoe_clock_draw(cr, font, g_settings_get_int(lk, "clock-weight-level"), "12", 31, w / 2.0, h / 2.0 + 11, &c);
}
static void tahoe_clock_choices_sync(GSettings *lk, const char *key G_GNUC_UNUSED, gpointer box) {
    const TahoeClockFont *now = tahoe_clock_font(lk);
    int i = 0;
    for (GtkWidget *b = gtk_widget_get_first_child(box); b; b = gtk_widget_get_next_sibling(b), i++) {
        if (&TAHOE_CLOCKS[i] == now) gtk_widget_add_css_class(b, "chosen"); else gtk_widget_remove_css_class(b, "chosen");
        gtk_widget_queue_draw(gtk_button_get_child(GTK_BUTTON(b)));
    }
}
static void tahoe_clock_choose(GtkWidget *b, gpointer font) {
    (void)b;
    g_settings_set_string(tahoe_settings(TAHOE_LOCK), "clock-font", ((const TahoeClockFont *)font)->id);
}
static void tahoe_clock_weight(GtkRange *r, gpointer lk) {
    int v = (int)round(gtk_range_get_value(r) / 100) * 100;
    if (g_settings_get_int(lk, "clock-weight-level") != v) g_settings_set_int(lk, "clock-weight-level", v);
}

static gboolean tahoe_pop_drop(gpointer pop) {
    gtk_widget_unparent(pop);
    return G_SOURCE_REMOVE;
}
static void tahoe_pop_closed(GtkPopover *pop, gpointer tip) {
    gtk_widget_set_opacity(tip, 0);
    g_timeout_add(300, tahoe_pop_drop, pop);
}
/* The popover's arrow. The shell puts glass under the whole popover, so the arrow cannot be a part of it. */
static void tahoe_tip_draw(GtkDrawingArea *a, cairo_t *cr, int w, int h, gpointer d G_GNUC_UNUSED) {
    GdkRGBA c;
    gtk_widget_get_color(GTK_WIDGET(a), &c);
    double m = w / 2.0;
    cairo_move_to(cr, 0, h);
    cairo_curve_to(cr, m * .35, h, m * .7, 1, m, 1);
    cairo_curve_to(cr, m * 1.3, 1, w - m * .35, h, w, h);
    gdk_cairo_set_source_rgba(cr, &c);
    cairo_fill_preserve(cr);
    GdkRGBA edge = { .5, .5, .5, .45 };
    gdk_cairo_set_source_rgba(cr, &edge);
    cairo_set_line_width(cr, 1);
    cairo_stroke(cr);
}

static void tahoe_popup_arrows(GtkWidget *w);
static void tahoe_lock_clock(GtkWidget *b, gpointer lk) {
    GtkWidget *pop = gtk_popover_new();
    gtk_widget_add_css_class(pop, "tahoe-clock-pop");
    gtk_popover_set_position(GTK_POPOVER(pop), GTK_POS_BOTTOM);
    gtk_popover_set_offset(GTK_POPOVER(pop), 0, 10);
    GtkWidget *list = gtk_list_box_new();
    gtk_list_box_set_selection_mode(GTK_LIST_BOX(list), GTK_SELECTION_NONE);
    gtk_widget_add_css_class(list, "boxed-list");
    gtk_widget_add_css_class(list, "tahoe-clock-card");
    gtk_widget_set_size_request(list, 363, -1);

    AdwPreferencesGroup *tmp = ADW_PREFERENCES_GROUP(adw_preferences_group_new());
    g_object_ref_sink(tmp);
    static const char *const show[] = { "lock", "never", NULL };
    const char *shown[] = { T_("На экране блокировки", "On Lock Screen"), T_("Никогда", "Never"), NULL };
    GtkWidget *row = tahoe_combo(tmp, T_("Показывать большие часы", "Show large clock"), lk, "show-large-clock", show, shown);
    g_object_ref(row);
    adw_preferences_group_remove(tmp, row);
    gtk_list_box_append(GTK_LIST_BOX(list), row);
    g_object_unref(row);
    g_object_unref(tmp);

    row = gtk_list_box_row_new();
    gtk_list_box_row_set_activatable(GTK_LIST_BOX_ROW(row), FALSE);
    GtkWidget *box = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
    gtk_box_set_homogeneous(GTK_BOX(box), TRUE);
    gtk_widget_add_css_class(box, "tahoe-clock-fonts");
    const char *names[] = { T_("Стандартный", "Standard"), T_("Скруглённый", "Rounded"), T_("Трафарет", "Stencil"),
        T_("С засечками", "Serif"), T_("Брусковый", "Slab"), T_("Контурный", "Rails") };
    for (guint i = 0; i < G_N_ELEMENTS(TAHOE_CLOCKS); i++) {
        GtkWidget *c = gtk_button_new();
        gtk_widget_add_css_class(c, "tahoe-clock-font");
        gtk_widget_set_halign(c, GTK_ALIGN_CENTER);
        gtk_button_set_child(GTK_BUTTON(c), tahoe_drawing(36, 36, tahoe_clock_choice_draw, (gpointer)&TAHOE_CLOCKS[i]));
        gtk_accessible_update_property(GTK_ACCESSIBLE(c), GTK_ACCESSIBLE_PROPERTY_LABEL, names[i], -1);
        g_signal_connect(c, "clicked", G_CALLBACK(tahoe_clock_choose), (gpointer)&TAHOE_CLOCKS[i]);
        gtk_box_append(GTK_BOX(box), c);
    }
    gtk_list_box_row_set_child(GTK_LIST_BOX_ROW(row), box);
    gtk_list_box_append(GTK_LIST_BOX(list), row);
    g_signal_connect_object(lk, "changed::clock-font", G_CALLBACK(tahoe_clock_choices_sync), box, 0);
    g_signal_connect_object(lk, "changed::clock-weight-level", G_CALLBACK(tahoe_clock_choices_sync), box, 0);
    tahoe_clock_choices_sync(lk, NULL, box);

    row = adw_action_row_new();
    adw_preferences_row_set_title(ADW_PREFERENCES_ROW(row), T_("Толщина", "Weight"));
    GtkWidget *scale = gtk_scale_new_with_range(GTK_ORIENTATION_HORIZONTAL, 100, 900, 100);
    gtk_scale_set_draw_value(GTK_SCALE(scale), FALSE);
    gtk_widget_set_size_request(scale, 190, -1);
    gtk_widget_set_valign(scale, GTK_ALIGN_CENTER);
    gtk_range_set_value(GTK_RANGE(scale), g_settings_get_int(lk, "clock-weight-level"));
    g_signal_connect(scale, "value-changed", G_CALLBACK(tahoe_clock_weight), lk);
    adw_action_row_add_suffix(ADW_ACTION_ROW(row), scale);
    gtk_list_box_append(GTK_LIST_BOX(list), row);

    gtk_popover_set_child(GTK_POPOVER(pop), list);
    gtk_widget_set_parent(pop, b);
    g_signal_connect(pop, "closed", G_CALLBACK(tahoe_pop_closed), gtk_widget_get_next_sibling(b));
    gtk_widget_set_opacity(gtk_widget_get_next_sibling(b), 1);
    tahoe_popup_arrows(list);
    gtk_popover_popup(GTK_POPOVER(pop));
}

/* The small lock screen over the picture of the wallpaper. */
static void tahoe_wall_now_draw(GtkDrawingArea *a, cairo_t *cr, int w, int h, gpointer d) {
    cairo_save(cr);
    tahoe_draw_thumb(a, cr, w, h, d);
    cairo_restore(cr);
    GSettings *lk = tahoe_settings(TAHOE_LOCK);
    if (!tahoe_has(lk, "clock-font")) return;
    GdkRGBA white = { 1, 1, 1, 0.72 };
    char *show = g_settings_get_string(lk, "show-large-clock");
    if (strcmp(show, "never")) tahoe_clock_draw(cr, tahoe_clock_font(lk), g_settings_get_int(lk, "clock-weight-level"), "9:07", 26, w / 2.0, 33, &white);
    g_free(show);
    gdk_cairo_set_source_rgba(cr, &white);
    const double bars[][4] = { { 32, 5, 2, 1 }, { 16, 83, 3, 1.5 }, { 32, 88, 2, 1 } };
    for (guint i = 0; i < G_N_ELEMENTS(bars); i++) cairo_rectangle(cr, (w - bars[i][0]) / 2, bars[i][1], bars[i][0], bars[i][2]);
    cairo_fill(cr);
    cairo_arc(cr, w / 2.0, 78, 4, 0, 2 * G_PI);
    cairo_fill(cr);
}
static void tahoe_wall_now_again(GSettings *s G_GNUC_UNUSED, const char *k G_GNUC_UNUSED, gpointer pic) { gtk_widget_queue_draw(pic); }

static GtkWidget *tahoe_build_wallpaper(void) {
    GSettings *s = tahoe_settings(TAHOE_BG), *lk = tahoe_settings(TAHOE_LOCK);
    if (!tahoe_has(lk, "clock-font")) lk = NULL;
    AdwPreferencesPage *page = ADW_PREFERENCES_PAGE(adw_preferences_page_new());
    gtk_widget_add_css_class(GTK_WIDGET(page), "tahoe-wall-page");
    AdwPreferencesGroup *g = tahoe_group(page, NULL);
    GtkWidget *top = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 10), *col = gtk_box_new(GTK_ORIENTATION_VERTICAL, 10);
    tahoe_wall_now_pic = tahoe_picture(NULL, 154, 96);
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(tahoe_wall_now_pic), tahoe_wall_now_draw, NULL, NULL);
    if (lk) {
        const char *const sig[] = { "changed::clock-font", "changed::clock-weight-level", "changed::show-large-clock" };
        for (guint i = 0; i < G_N_ELEMENTS(sig); i++) g_signal_connect_object(lk, sig[i], G_CALLBACK(tahoe_wall_now_again), tahoe_wall_now_pic, 0);
    }
    gtk_widget_set_valign(tahoe_wall_now_pic, GTK_ALIGN_START);
    gtk_box_append(GTK_BOX(top), tahoe_wall_now_pic);
    gtk_widget_set_hexpand(col, TRUE);
    GtkWidget *list = gtk_list_box_new(), *row = adw_combo_row_new();
    gtk_list_box_set_selection_mode(GTK_LIST_BOX(list), GTK_SELECTION_NONE);
    gtk_widget_add_css_class(list, "boxed-list");
    tahoe_wall_now_name = gtk_label_new("");
    gtk_widget_set_halign(tahoe_wall_now_name, GTK_ALIGN_START);
    gtk_label_set_ellipsize(GTK_LABEL(tahoe_wall_now_name), PANGO_ELLIPSIZE_END);
    gtk_widget_set_hexpand(tahoe_wall_now_name, TRUE);
    adw_action_row_add_prefix(ADW_ACTION_ROW(row), tahoe_wall_now_name);
    gtk_list_box_append(GTK_LIST_BOX(list), row);
    static const char *const fit[] = { "zoom", "scaled", "stretched", "centered", "wallpaper", "spanned", NULL };
    const char *fitn[] = { T_("Заполнить экран", "Fill Screen"), T_("По размеру экрана", "Fit to Screen"), T_("Растянуть", "Stretch to Fill Screen"),
        T_("По центру", "Center"), T_("Плитка", "Tile"), T_("На все мониторы", "Across all displays"), NULL };
    TahoeCombo *c = g_new0(TahoeCombo, 1);
    c->s = s; c->key = "picture-options"; c->values = fit; c->n = g_strv_length((char **)fit); c->busy = TRUE;
    g_object_set_data_full(G_OBJECT(row), "tahoe", c, g_free);
    GtkStringList *l = gtk_string_list_new(fitn);
    adw_combo_row_set_model(ADW_COMBO_ROW(row), G_LIST_MODEL(l));
    g_object_unref(l);
    tahoe_list_look(ADW_COMBO_ROW(row), NULL);
    tahoe_combo_from_settings(s, "picture-options", row);
    g_signal_connect(row, "notify::selected", G_CALLBACK(tahoe_combo_changed), NULL);
    g_signal_connect_object(s, "changed::picture-options", G_CALLBACK(tahoe_combo_from_settings), row, 0);
    row = adw_switch_row_new();
    adw_preferences_row_set_title(ADW_PREFERENCES_ROW(row), T_("Показывать на всех пространствах", "Show on all Spaces"));
    /* GNOME has one wallpaper for all of them */
    adw_switch_row_set_active(ADW_SWITCH_ROW(row), TRUE);
    gtk_widget_set_sensitive(row, FALSE);
    gtk_list_box_append(GTK_LIST_BOX(list), row);
    gtk_box_append(GTK_BOX(col), list);
    if (lk) {
        GtkWidget *b = tahoe_button(T_("Вид часов…", "Clock Appearance…"));
        GtkWidget *tipped = gtk_box_new(GTK_ORIENTATION_VERTICAL, 0), *tip = tahoe_drawing(26, 11, tahoe_tip_draw, NULL);
        gtk_widget_set_halign(tipped, GTK_ALIGN_END);
        gtk_widget_set_halign(tip, GTK_ALIGN_CENTER);
        gtk_widget_add_css_class(tip, "tahoe-clock-tip");
        gtk_widget_set_opacity(tip, 0);
        g_signal_connect(b, "clicked", G_CALLBACK(tahoe_lock_clock), lk);
        gtk_box_append(GTK_BOX(tipped), b);
        gtk_box_append(GTK_BOX(tipped), tip);
        gtk_box_append(GTK_BOX(col), tipped);
    }
    gtk_box_append(GTK_BOX(top), col);
    adw_preferences_group_add(g, top);

    GPtrArray *all = tahoe_wall_list();
    GtkWidget *dyn = NULL, *still = NULL;
    for (guint i = 0; i < all->len; i++) {
        TahoeWall *w = g_ptr_array_index(all, i);
        if (!w->dark) continue;
        if (!dyn) dyn = tahoe_wall_strip(page, T_("Динамические обои", "Dynamic Wallpapers"));
        tahoe_wall_add(dyn, w);
    }
    tahoe_wall_photos = tahoe_wall_strip(page, T_("Ваши фото", "Your Photos"));
    GtkWidget *add = gtk_box_new(GTK_ORIENTATION_VERTICAL, 2);
    gtk_widget_set_size_request(add, 103, 68);
    gtk_widget_add_css_class(add, "tahoe-wall-add");
    GtkWidget *im = gtk_image_new_from_icon_name("list-add-symbolic");
    gtk_widget_set_vexpand(im, TRUE);
    gtk_box_append(GTK_BOX(add), im);
    GtkWidget *al = gtk_label_new(T_("Добавить фото…", "Add Photo…"));
    gtk_widget_add_css_class(al, "tahoe-choice-name");
    gtk_box_append(GTK_BOX(add), al);
    GtkWidget *b = tahoe_wall_button(add, NULL);
    g_signal_connect(b, "clicked", G_CALLBACK(tahoe_photo_add), NULL);
    gtk_box_append(GTK_BOX(tahoe_wall_photos), b);
    char *mine = g_build_filename(g_get_user_data_dir(), "backgrounds", NULL);
    tahoe_wall_folder(tahoe_wall_photos, mine, 0);
    g_free(mine);
    for (guint i = 0; i < all->len; i++) {
        TahoeWall *w = g_ptr_array_index(all, i);
        if (w->dark) continue;
        if (!still) still = tahoe_wall_strip(page, T_("Изображения", "Pictures"));
        tahoe_wall_add(still, w);
    }
    g_ptr_array_unref(all);

    static const char *const colors[] = { "#0a5fb4", "#2f8fdd", "#37b3a4", "#4e9a4a", "#d9a520", "#dd6b20", "#c93a3a", "#c04a86", "#7a4fb5", "#5f6672", "#2b2d31", "#000000" };
    GtkWidget *cs = tahoe_wall_strip(page, T_("Цвета", "Colors"));
    for (guint i = 0; i < G_N_ELEMENTS(colors); i++) {
        GtkWidget *sw = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
        gtk_widget_set_size_request(sw, 103, 68);
        gtk_widget_add_css_class(sw, "tahoe-wall-pic");
        char *cls = g_strdup_printf("tahoe-wall-c%u", i);
        gtk_widget_add_css_class(sw, cls);
        g_free(cls);
        b = tahoe_wall_button(sw, NULL);
        g_object_set_data(G_OBJECT(b), "color", (gpointer)colors[i]);
        g_signal_connect(b, "clicked", G_CALLBACK(tahoe_color_clicked), NULL);
        gtk_box_append(GTK_BOX(cs), b);
    }
    GString *css = g_string_new(NULL);
    for (guint i = 0; i < G_N_ELEMENTS(colors); i++) g_string_append_printf(css, ".tahoe-wall-c%u { background-color: %s; }\n", i, colors[i]);
    GtkCssProvider *prov = gtk_css_provider_new();
    gtk_css_provider_load_from_string(prov, css->str);
    g_string_free(css, TRUE);
    gtk_style_context_add_provider_for_display(gdk_display_get_default(), GTK_STYLE_PROVIDER(prov), GTK_STYLE_PROVIDER_PRIORITY_APPLICATION + 901);
    g_object_unref(prov);

    tahoe_wall_show_now(s, NULL, NULL);
    g_signal_connect(s, "changed", G_CALLBACK(tahoe_wall_show_now), NULL);
    return tahoe_page_finish(page, "wallpaper");
}

/* -------------------------------------------------------------------- Mouse */

static GtkWidget *tahoe_slider_row(AdwPreferencesGroup *g, const char *title, const char *lo, const char *hi, double min, double max, double step) {
    GtkWidget *row;
    GtkWidget *sc = tahoe_scale(title, lo, hi, min, max, step, &row);
    adw_preferences_group_add(g, row);
    return sc;
}
/* The original goes from slow to fast, the setting is the longest pause. */
static void tahoe_dbl_changed(GtkRange *r, gpointer s) {
    int v = 1100 - (int)gtk_range_get_value(r);
    if (g_settings_get_int(s, "double-click") != v) g_settings_set_int(s, "double-click", v);
}
static void tahoe_dbl_load(GSettings *s, const char *key, gpointer r) {
    double v = 1100 - g_settings_get_int(s, key);
    if (fabs(gtk_range_get_value(r) - v) > 0.5) gtk_range_set_value(r, v);
}
static void tahoe_mouse_more(GtkWidget *b, gpointer s) {
    AdwPreferencesPage *page = ADW_PREFERENCES_PAGE(adw_preferences_page_new());
    AdwPreferencesGroup *g = tahoe_group(page, NULL);
    static const char *const acc[] = { "default", "adaptive", "flat", NULL };
    const char *accn[] = { T_("Стандартное", "Default"), T_("Включено", "On"), T_("Выключено", "Off"), NULL };
    tahoe_combo(g, T_("Ускорение курсора", "Pointer acceleration"), s, "accel-profile", acc, accn);
    tahoe_switch(g, T_("Нажатие средней кнопки двумя кнопками сразу", "Middle click by pressing both buttons"), s, "middle-click-emulation");
    tahoe_sheet(b, T_("Дополнительно", "Advanced"), page, 420);
}
static void tahoe_hand_load(GSettings *s, const char *key, gpointer row) {
    guint i = g_settings_get_boolean(s, key);
    if (adw_combo_row_get_selected(row) != i) adw_combo_row_set_selected(row, i);
}
static void tahoe_hand_changed(GObject *o, GParamSpec *ps G_GNUC_UNUSED, gpointer s) {
    gboolean left = adw_combo_row_get_selected(ADW_COMBO_ROW(o)) == 1;
    if (g_settings_get_boolean(s, "left-handed") != left) g_settings_set_boolean(s, "left-handed", left);
}
static GtkWidget *tahoe_build_mouse(void) {
    GSettings *s = tahoe_settings("org.gnome.desktop.peripherals.mouse");
    AdwPreferencesPage *page = ADW_PREFERENCES_PAGE(adw_preferences_page_new());
    AdwPreferencesGroup *g = tahoe_group(page, NULL);
    const char *lo = T_("Медленно", "Slow"), *hi = T_("Быстро", "Fast");
    GtkWidget *sc = tahoe_slider_row(g, T_("Скорость перемещения", "Tracking speed"), lo, hi, -1, 1, 0.05);
    g_settings_bind(s, "speed", gtk_range_get_adjustment(GTK_RANGE(sc)), "value", G_SETTINGS_BIND_DEFAULT);
    tahoe_switch(g, T_("Естественная прокрутка", "Natural scrolling"), s, "natural-scroll");
    GtkWidget *row = adw_combo_row_new();
    adw_preferences_row_set_title(ADW_PREFERENCES_ROW(row), T_("Вспомогательный клик", "Secondary click"));
    const char *side[] = { T_("Клик справа", "Click Right Side"), T_("Клик слева", "Click Left Side"), NULL };
    GtkStringList *l = gtk_string_list_new(side);
    tahoe_list_look(ADW_COMBO_ROW(row), NULL);
    adw_combo_row_set_model(ADW_COMBO_ROW(row), G_LIST_MODEL(l));
    g_object_unref(l);
    tahoe_hand_load(s, "left-handed", row);
    g_signal_connect(row, "notify::selected", G_CALLBACK(tahoe_hand_changed), s);
    g_signal_connect_object(s, "changed::left-handed", G_CALLBACK(tahoe_hand_load), row, 0);
    adw_preferences_group_add(g, row);
    sc = tahoe_slider_row(g, T_("Скорость двойного клика", "Double-click speed"), lo, hi, 100, 1000, 50);
    tahoe_dbl_load(s, "double-click", sc);
    g_signal_connect(sc, "value-changed", G_CALLBACK(tahoe_dbl_changed), s);
    g_signal_connect_object(s, "changed::double-click", G_CALLBACK(tahoe_dbl_load), sc, 0);
    GtkWidget *bar = tahoe_button_bar(page), *b = tahoe_button(T_("Дополнительно…", "Advanced…"));
    g_signal_connect(b, "clicked", G_CALLBACK(tahoe_mouse_more), s);
    gtk_box_append(GTK_BOX(bar), b);
    if (tahoe_has_sysfs("/sys/class/bluetooth", "hci")) {
        b = tahoe_button(T_("Настроить мышь Bluetooth…", "Set Up Bluetooth Mouse…"));
        g_signal_connect(b, "clicked", G_CALLBACK(tahoe_go_cb), "bluetooth");
        gtk_box_append(GTK_BOX(bar), b);
    }
    return tahoe_page_finish(page, "pointer");
}
static gboolean tahoe_has_touchpad(void) {
    char *t = NULL;
    gboolean r = FALSE;
    if (g_file_get_contents("/proc/bus/input/devices", &t, NULL, NULL)) r = strstr(t, "ouchpad") || strstr(t, "TouchPad") || strstr(t, "rackpad");
    g_free(t);
    return r;
}

/* ---------------------------------------------------- the list of own panes */

typedef struct { const char *id; GtkWidget *(*build)(void); GtkWidget *nav; } TahoePane;
static TahoePane TAHOE_PANES[] = {
    { "dock", get_tahoe_dock_page, NULL },
    { "appearance", tahoe_build_appearance, NULL },
    { "menubar", tahoe_build_menubar, NULL },
    { "wallpaper", tahoe_build_wallpaper, NULL },
    { "focus", tahoe_build_focus, NULL },
    { "lockscreen", tahoe_build_lockscreen, NULL },
    { "password", tahoe_build_password, NULL },
    { "pointer", tahoe_build_mouse, NULL },
    { "storage", tahoe_build_storage, NULL },
    { "login", tahoe_build_login, NULL },
};
static TahoePane *tahoe_pane(const char *id) {
    for (gsize i = 0; id && i < G_N_ELEMENTS(TAHOE_PANES); i++)
        if (!g_strcmp0(TAHOE_PANES[i].id, id)) return &TAHOE_PANES[i];
    return NULL;
}
static gboolean tahoe_is_own_pane(const char *id) { return tahoe_pane(id) != NULL; }

static void tahoe_open_pane(AdwNavigationSplitView *sv, GtkListBox *box, GtkListBoxRow *row, const char *id) {
    TahoePane *p = tahoe_pane(id);
    if (!p) return;
    if (!p->nav) p->nav = p->build();
    adw_navigation_split_view_set_content(sv, ADW_NAVIGATION_PAGE(p->nav));
    adw_navigation_split_view_set_show_content(sv, TRUE);
    if (box && row) gtk_list_box_select_row(box, row);
    update_window_active_panel_id(sv, p->id);
    schedule_update_panel_headerbar(sv);
}

static gboolean tahoe_open_env_later(gpointer data) {
    AdwNavigationSplitView *sv = ADW_NAVIGATION_SPLIT_VIEW(data);
    if (!g_object_get_data(G_OBJECT(sv), "mac_user_navigated")) tahoe_go(GTK_WIDGET(sv), g_getenv("MAC_SETTINGS_OPEN_PANE"));
    return G_SOURCE_REMOVE;
}

/* Rows of our own panes, and out of sight those Tahoe keeps inside others. */
static void tahoe_add_rows(AdwNavigationSplitView *sv, GtkListBox *list) {
    if (g_object_get_data(G_OBJECT(sv), "mac_dock_row")) return;
    g_object_set_data(G_OBJECT(sv), "mac_main_listbox", list);
    adw_navigation_split_view_set_min_sidebar_width(sv, 215);
    adw_navigation_split_view_set_max_sidebar_width(sv, 215);
    for (GtkWidget *w = GTK_WIDGET(list); w && w != GTK_WIDGET(sv); w = gtk_widget_get_parent(w)) {
        gtk_widget_set_size_request(w, -1, -1);
        if (GTK_IS_SCROLLED_WINDOW(w)) gtk_scrolled_window_set_min_content_width(GTK_SCROLLED_WINDOW(w), -1);
    }
    GtkRoot *root = gtk_widget_get_root(GTK_WIDGET(sv));
    if (GTK_IS_WINDOW(root)) {
        /* 723 points wide, as the original; the height is the user's */
        int w = 0, h = 0;
        gtk_window_get_default_size(GTK_WINDOW(root), &w, &h);
        gtk_window_unmaximize(GTK_WINDOW(root));
        gtk_window_set_default_size(GTK_WINDOW(root), 723, w == 723 && h > 400 ? h : 625);
    }
    for (gsize i = 0; i <= G_N_ELEMENTS(TAHOE_PANES); i++) {
        const char *id = i < G_N_ELEMENTS(TAHOE_PANES) ? TAHOE_PANES[i].id : "users";
        GtkListBoxRow *row = GTK_LIST_BOX_ROW(gtk_list_box_row_new());
        g_object_set_data(G_OBJECT(row), "tahoe_pane", (gpointer)id);
        GtkWidget *grid = gtk_grid_new();
        gtk_widget_set_hexpand(grid, TRUE);
        gtk_grid_set_column_spacing(GTK_GRID(grid), 6);
        gtk_grid_attach(GTK_GRID(grid), gtk_image_new_from_icon_name("tahoe-general-symbolic"), 0, 0, 1, 1);
        GtkWidget *label = gtk_label_new("");
        gtk_widget_set_hexpand(label, TRUE);
        gtk_label_set_xalign(GTK_LABEL(label), 0);
        gtk_grid_attach(GTK_GRID(grid), label, 1, 0, 1, 1);
        gtk_list_box_row_set_child(row, grid);
        MacPanelRowData *d = g_new0(MacPanelRowData, 1);
        d->row = row;
        d->id = g_strdup(id);
        g_object_set_data_full(G_OBJECT(row), "data", d, (GDestroyNotify)g_free);
        gtk_list_box_append(list, GTK_WIDGET(row));
        if (i == 0) g_object_set_data(G_OBJECT(sv), "mac_dock_row", row);
    }
    if (g_getenv("MAC_SETTINGS_OPEN_PANE"))
        for (int ms = 100; ms <= 700; ms += 300) g_timeout_add(ms, tahoe_open_env_later, sv);
}
static const char *const TAHOE_TUCKED[] = { "background", "mac-styling", "multitasking", "widgets", "color", "sharing", "applications", "storage", "login", NULL };
static void tahoe_tuck_row(GtkWidget *row, const char *id) {
    if (id && g_strv_contains(TAHOE_TUCKED, id)) gtk_widget_set_visible(row, FALSE);
    if (!g_strcmp0(id, "mouse") && !tahoe_has_touchpad()) gtk_widget_set_visible(row, FALSE);
}

/* ------------------------------------------- header cards of GNOME's panels */

static AdwPreferencesPage *tahoe_find_page(GtkWidget *w) {
    if (!w) return NULL;
    if (ADW_IS_PREFERENCES_PAGE(w)) return ADW_PREFERENCES_PAGE(w);
    if (ADW_IS_NAVIGATION_VIEW(w)) {
        /* the first page of the panel, not one opened from it */
        GListModel *stack = adw_navigation_view_get_navigation_stack(ADW_NAVIGATION_VIEW(w));
        GtkWidget *first = g_list_model_get_item(stack, 0);
        AdwPreferencesPage *p = tahoe_find_page(first);
        g_clear_object(&first);
        g_object_unref(stack);
        return p;
    }
    for (GtkWidget *c = gtk_widget_get_first_child(w); c; c = gtk_widget_get_next_sibling(c)) {
        AdwPreferencesPage *p = tahoe_find_page(c);
        if (p) return p;
    }
    return NULL;
}

static GtkWidget *tahoe_by_id(GtkWidget *w, const char *id) {
    if (GTK_IS_BUILDABLE(w) && !g_strcmp0(gtk_buildable_get_buildable_id(GTK_BUILDABLE(w)), id)) return w;
    for (GtkWidget *c = gtk_widget_get_first_child(w); c; c = gtk_widget_get_next_sibling(c)) {
        GtkWidget *r = tahoe_by_id(c, id);
        if (r) return r;
    }
    return NULL;
}
static GtkWidget *tahoe_by_icon(GtkWidget *w, const char *icon) {
    if (GTK_IS_IMAGE(w)) {
        const char *n = gtk_image_get_icon_name(GTK_IMAGE(w));
        return n && strstr(n, icon) ? gtk_widget_get_ancestor(w, GTK_TYPE_LIST_BOX_ROW) : NULL;
    }
    for (GtkWidget *c = gtk_widget_get_first_child(w); c; c = gtk_widget_get_next_sibling(c)) {
        GtkWidget *r = tahoe_by_icon(c, icon);
        if (r) return r;
    }
    return NULL;
}
static GtkWidget *tahoe_by_title(GtkWidget *w, const char *part) {
    if (ADW_IS_PREFERENCES_ROW(w)) {
        const char *t = adw_preferences_row_get_title(ADW_PREFERENCES_ROW(w));
        return t && strstr(t, part) ? w : NULL;
    }
    for (GtkWidget *c = gtk_widget_get_first_child(w); c; c = gtk_widget_get_next_sibling(c)) {
        GtkWidget *r = tahoe_by_title(c, part);
        if (r) return r;
    }
    return NULL;
}
static void tahoe_move_row(GtkWidget *row, AdwPreferencesGroup *to) {
    GtkWidget *from = row ? gtk_widget_get_ancestor(row, ADW_TYPE_PREFERENCES_GROUP) : NULL;
    if (!from) return;
    g_object_ref(row);
    adw_preferences_group_remove(ADW_PREFERENCES_GROUP(from), row);
    adw_preferences_group_add(to, row);
    g_object_unref(row);
    if (!adw_preferences_group_get_row(ADW_PREFERENCES_GROUP(from), 0)) gtk_widget_set_visible(from, FALSE);
}

/* GNOME draws bare outlines before its rows; the original draws tiles. */
static void tahoe_tile_rows(GtkWidget *w) {
    static const struct { const char *icon, *tone; } tones[] = {
        { "Settings-time", "blue" }, { "Settings-region", "blue" }, { "Settings-users", "blue" }, { "Settings-remote", "blue" },
        { "Settings-location", "blue" }, { "Settings-seeing", "blue" }, { "device-security", "blue" }, { "hearing", "red" }, { "zoom", "black" },
        { "utilities-terminal", "black" }, { "screen-lock", "black" }, { "camera", "green" }, { "microphone", "orange" }, { "night-light", "orange" },
        { "Settings-", "gray" }, { "system-update", "gray" }, { "software-update", "gray" }, { "applets-screenshooter", "gray" }, { "tahoe-", "gray" } };
    if (GTK_IS_IMAGE(w)) {
        const char *n = gtk_image_get_icon_name(GTK_IMAGE(w));
        if (!n || gtk_widget_has_css_class(w, "tahoe-tile") || !gtk_widget_get_ancestor(w, GTK_TYPE_LIST_BOX_ROW)) return;
        for (gsize i = 0; i < G_N_ELEMENTS(tones); i++) {
            if (!strstr(n, tones[i].icon) || !g_strcmp0(n, "tahoe-popup-symbolic")) continue;
            char *cls = g_strdup_printf("tahoe-tone-%s", tones[i].tone);
            gtk_widget_add_css_class(w, "tahoe-tile");
            gtk_widget_add_css_class(w, "tahoe-tile-s20");
            gtk_widget_add_css_class(w, cls);
            gtk_image_set_pixel_size(GTK_IMAGE(w), 14);
            gtk_widget_set_size_request(w, 20, 20);
            gtk_widget_set_valign(w, GTK_ALIGN_CENTER);
            gtk_widget_set_margin_start(w, 0);
            gtk_widget_set_margin_end(w, 0);
            gtk_widget_add_css_class(gtk_widget_get_ancestor(w, GTK_TYPE_LIST_BOX_ROW), "tahoe-nav");
            g_free(cls);
            break;
        }
        return;
    }
    for (GtkWidget *c = gtk_widget_get_first_child(w); c; c = gtk_widget_get_next_sibling(c)) tahoe_tile_rows(c);
}

/* Which panel is shown inside the content page. */
static const char *tahoe_panel_in(GtkWidget *w) {
    const char *id = get_panel_id_from_widget(w);
    for (GtkWidget *c = gtk_widget_get_first_child(w); c && !id; c = gtk_widget_get_next_sibling(c)) id = tahoe_panel_in(c);
    return id;
}

static void tahoe_popup_arrows(GtkWidget *w) {
    if (GTK_IS_IMAGE(w)) {
        const char *n = gtk_image_get_icon_name(GTK_IMAGE(w));
        if (n && (!g_strcmp0(n, "adw-dropdown-symbolic") || !g_strcmp0(n, "pan-down-symbolic"))) {
            gtk_image_set_from_icon_name(GTK_IMAGE(w), "tahoe-popup-symbolic");
            gtk_widget_add_css_class(w, "tahoe-popup");
        }
        return;
    }
    for (GtkWidget *c = gtk_widget_get_first_child(w); c; c = gtk_widget_get_next_sibling(c)) tahoe_popup_arrows(c);
}

static void tahoe_mark_titled(GtkWidget *w) {
    if (GTK_IS_LIST_BOX_ROW(w)) tahoe_popup_arrows(w);
    if (ADW_IS_PREFERENCES_GROUP(w)) {
        const char *t = adw_preferences_group_get_title(ADW_PREFERENCES_GROUP(w));
        if (t && *t) gtk_widget_add_css_class(w, "tahoe-titled");
    }
    for (GtkWidget *c = gtk_widget_get_first_child(w); c; c = gtk_widget_get_next_sibling(c)) tahoe_mark_titled(c);
}

static void tahoe_decorate(GtkWidget *root, const char *id) {
    if (!id) id = tahoe_panel_in(root);
    if (g_getenv("MAC_SETTINGS_DEBUG")) g_printerr("tahoe: panel %s, page %p\n", id ? id : "-", (void *)tahoe_find_page(root));
    if (g_getenv("MAC_SETTINGS_DEBUG") && tahoe_split_view(root)) {
        for (GtkWidget *w = GTK_WIDGET(adw_navigation_split_view_get_sidebar(tahoe_split_view(root))); w; w = gtk_widget_get_first_child(w)) {
            int m, n;
            gtk_widget_measure(w, GTK_ORIENTATION_HORIZONTAL, -1, &m, &n, NULL, NULL);
            g_printerr("side %s %d %d of %d\n", G_OBJECT_TYPE_NAME(w), m, n, gtk_widget_get_width(w));
        }
    }
    tahoe_mark_titled(root);
    if (id && !tahoe_is_own_pane(id)) tahoe_tile_rows(root);
    if (!id) return; /* the panel is not there yet */
    if (!id || tahoe_is_own_pane(id)) return;
    AdwPreferencesPage *page = tahoe_find_page(root);
    if (!page || g_object_get_data(G_OBJECT(page), "tahoe_decorated")) return;
    g_object_set_data(G_OBJECT(page), "tahoe_decorated", GINT_TO_POINTER(1));
    const char *text = NULL;
    if (!g_strcmp0(id, "universal-access")) text = T_("Настройте Mac так, как удобно Вам: здесь собраны функции универсального доступа для зрения, слуха, моторики и ввода текста.", "Personalize Mac in ways that work best for you with accessibility features for vision, hearing, motor, and typing.");
    else if (!g_strcmp0(id, "notifications")) text = T_("Укажите, когда и как показывать уведомления, воспроизводить ли звук и каким приложениям разрешено их отправлять.", "Customize when and how notifications appear, if they play a sound, and which apps can send them.");
    else if (!g_strcmp0(id, "search")) text = T_("Spotlight помогает быстро находить на компьютере приложения, файлы и настройки.", "Spotlight helps you quickly find apps, files, and settings on your computer.");
    else if (!g_strcmp0(id, "wellbeing")) text = T_("Узнайте, сколько времени Вы проводите за экраном, и задайте лимиты и напоминания о перерывах.", "Get insights about your screen time and set limits and break reminders.");
    else if (!g_strcmp0(id, "privacy")) text = T_("Управляйте доступом приложений к Вашим данным, геопозиции, камере и микрофону, а также средствами защиты.", "Control which apps can access your data, location, camera, and microphone, and manage safety protections.");
    AdwPreferencesGroup *g = ADW_PREFERENCES_GROUP(adw_preferences_group_new());
    if (text) {
        adw_preferences_group_add(g, tahoe_header_card(id, text));
        adw_preferences_page_insert(page, g, 0);
        return;
    }
    if (!g_strcmp0(id, "system")) {
        adw_preferences_group_add(g, tahoe_hero_card(id, T_("Управляйте основными параметрами Mac: обновлениями ПО, языком системы, датой и временем, общим доступом и другими.", "Manage your overall setup and preferences for Mac, such as software updates, device language, sharing, and more.")));
        adw_preferences_page_insert(page, g, 0);
        GtkWidget *p = GTK_WIDGET(page), *about = tahoe_by_id(p, "about_row"), *own = tahoe_by_title(p, "macW1Y"),
            *os = tahoe_by_icon(p, "system-update"), *time = tahoe_by_id(p, "datetime_row"), *region = tahoe_by_id(p, "region_row"),
            *remote = tahoe_by_id(p, "remote_desktop_row"), *ssh = tahoe_by_icon(p, "utilities-terminal"), *users = tahoe_by_id(p, "users_row");
        g = ADW_PREFERENCES_GROUP(adw_preferences_group_new());
        adw_preferences_page_insert(page, g, 1);
        tahoe_move_row(about, g);
        if (os) adw_preferences_row_set_title(ADW_PREFERENCES_ROW(os), T_("Обновление ПО", "Software Update"));
        tahoe_move_row(os, g);
        if (own != os) tahoe_move_row(own, g);
        tahoe_nav_row(g, "storage", T_("Хранилище", "Storage"));
        g = ADW_PREFERENCES_GROUP(adw_preferences_group_new());
        adw_preferences_page_insert(page, g, 2);
        tahoe_move_row(time, g);
        tahoe_move_row(region, g);
        tahoe_nav_row(g, "login", T_("Объекты входа и расширения", "Login Items & Extensions"));
        tahoe_nav_row(g, "sharing", T_("Общий доступ", "Sharing"));
        tahoe_move_row(remote, g);
        tahoe_move_row(ssh, g);
        tahoe_general_extra(g);
        if (users) gtk_widget_set_visible(users, FALSE); /* a pane of its own */
        GtkWidget *left = users ? gtk_widget_get_ancestor(users, ADW_TYPE_PREFERENCES_GROUP) : NULL;
        if (left && !adw_preferences_group_get_row(ADW_PREFERENCES_GROUP(left), 1)) gtk_widget_set_visible(left, FALSE);
    } else if (!g_strcmp0(id, "display")) {
        adw_preferences_page_add(page, g);
        tahoe_nav_row(g, "color", T_("Цветовой профиль", "Color profile"));
    } else if (!g_strcmp0(id, "power")) {
        /* The game mode is written for the cores of one laptop. */
        char *cpu = NULL;
        g_file_get_contents("/proc/cpuinfo", &cpu, NULL, NULL);
        GtkWidget *game = tahoe_by_id(GTK_WIDGET(page), "game_mode_section");
        if (game && !(cpu && strstr(cpu, "13420H"))) gtk_widget_set_visible(game, FALSE);
        g_free(cpu);
        g_object_ref_sink(g);
        g_object_unref(g);
    } else if (!g_strcmp0(id, "sound")) {
        GSettings *t = tahoe_settings(TAHOE_SHELL), *snd = tahoe_settings("org.gnome.desktop.sound");
        adw_preferences_group_set_title(g, T_("Звуковые эффекты", "Sound Effects"));
        GtkWidget *alert = tahoe_by_id(GTK_WIDGET(page), "alert_sound_row");
        GtkWidget *old = alert ? gtk_widget_get_ancestor(alert, ADW_TYPE_PREFERENCES_GROUP) : NULL;
        GtkWidget *levels = old ? adw_preferences_group_get_row(ADW_PREFERENCES_GROUP(old), 0) : NULL;
        tahoe_move_row(alert, g);
        if (levels != alert) tahoe_move_row(levels, g);
        tahoe_switch(g, T_("Воспроизводить звук при запуске", "Play sound on startup"), t, "startup-sound");
        tahoe_switch(g, T_("Звуковые эффекты интерфейса", "Play user interface sound effects"), snd, "event-sounds");
        tahoe_switch(g, T_("Воспроизводить звуковой сигнал при изменении громкости", "Play feedback when volume is changed"), t, "volume-feedback");
        adw_preferences_page_insert(page, g, 0);
    } else {
        g_object_ref_sink(g);
        g_object_unref(g);
    }
}
