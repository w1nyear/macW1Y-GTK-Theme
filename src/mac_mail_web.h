/* SPDX-License-Identifier: GPL-3.0-or-later */
/* mac_mail_web.h — symbols of Mail, and WebKit: the letters are shown in it, new ones are written in it.
 * WebKit is loaded with the first letter, so the window is there at once. */
#ifndef MAC_MAIL_WEB_H
#define MAC_MAIL_WEB_H
#include "mac_app.h"
#include "mac_mail_net.h"

/* ---- Symbols, on a 20 pt grid: M L C Z, O x y r (ring), R x y w h r (rounded), F fills what is drawn ---- */
typedef enum { K_REPLY, K_REPLYALL, K_FORWARD, K_ARCHIVE, K_TRASH, K_JUNK, K_FOLDER, K_FLAG, K_FILTER, K_PERSON, K_CART, K_CHAT, K_HORN, K_TRAY, K_TRAYS, K_STAR, K_CLOCK, K_DOC, K_PLANE, K_GEAR, K_AT, K_GLASSES, K_HAND, K_LETTER, K_SMILE,
    K_FIELDS, K_LATER, K_UP, K_CLIP, K_CLIPS, K_FLAGF, K_STARF, K_WARN, K_RULES, K_SIGN, K_COMPOSE, K_FONT, K_DOWN, K_ALL, K_INFO, K_NOTJUNK, K_PHOTO, K_LIST, K_INDENT, K_OUTDENT, K_LEFT, K_CENTER, K_RIGHT, K_LINK, K_N } Glyph;
static const char *const PATHS[K_N] = {
    [K_REPLY] = "M8.2 4.2 L2.6 9.4 L8.2 14.6 L8.2 11.6 C12.4 11.4 15.4 12.6 17.4 16 C17.2 10.8 14 7.4 8.2 7.2 Z",
    [K_REPLYALL] = "M10 4.6 L5 9.4 L10 14.2 L10 11.5 C13.8 11.3 16.6 12.4 18.4 15.4 C18.2 10.7 15.2 7.5 10 7.3 Z M6 4.9 L1.4 9.4 L6 13.9",
    [K_FORWARD] = "M11.8 4.2 L17.4 9.4 L11.8 14.6 L11.8 11.6 C7.6 11.4 4.6 12.6 2.6 16 C2.8 10.8 6 7.4 11.8 7.2 Z",
    [K_ARCHIVE] = "R2.4 3.6 15.2 4 1.2 M3.7 7.6 L3.7 14.6 C3.7 15.8 4.4 16.5 5.6 16.5 L14.4 16.5 C15.6 16.5 16.3 15.8 16.3 14.6 L16.3 7.6 M7.7 10.4 L12.3 10.4",
    [K_TRASH] = "M3.4 5.2 L16.6 5.2 M7.6 5 L7.6 3.8 C7.6 3 8.1 2.5 8.9 2.5 L11.1 2.5 C11.9 2.5 12.4 3 12.4 3.8 L12.4 5 M4.9 5.4 L5.5 15.8 C5.6 16.9 6.3 17.5 7.3 17.5 L12.7 17.5 C13.7 17.5 14.4 16.9 14.5 15.8 L15.1 5.4 M7.9 8 L8.1 14.6 M12.1 8 L11.9 14.6",
    [K_JUNK] = "R2.4 3.6 15.2 4 1.2 M3.7 7.6 L3.7 14.6 C3.7 15.8 4.4 16.5 5.6 16.5 L14.4 16.5 C15.6 16.5 16.3 15.8 16.3 14.6 L16.3 7.6 M8 9.9 L12 13.9 M12 9.9 L8 13.9",
    [K_NOTJUNK] = "R2.4 3.6 15.2 4 1.2 M3.7 7.6 L3.7 14.6 C3.7 15.8 4.4 16.5 5.6 16.5 L14.4 16.5 C15.6 16.5 16.3 15.8 16.3 14.6 L16.3 7.6 M10 14.4 L10 9.8 M7.9 11.7 L10 9.6 L12.1 11.7",
    [K_FOLDER] = "M2.4 6 C2.4 4.8 3.1 4.1 4.3 4.1 L7 4.1 C7.8 4.1 8.1 4.5 8.7 5 C9.2 5.5 9.5 5.7 10.2 5.7 L15.7 5.7 C16.9 5.7 17.6 6.4 17.6 7.6 L17.6 14 C17.6 15.2 16.9 15.9 15.7 15.9 L4.3 15.9 C3.1 15.9 2.4 15.2 2.4 14 Z M2.4 8.6 L17.6 8.6",
    [K_FLAG] = "M4.4 17.6 L4.4 3.4 C6.4 2.4 8.2 2.6 10 3.4 C11.8 4.2 13.6 4.4 15.8 3.5 L15.8 11.4 C13.6 12.3 11.8 12.1 10 11.3 C8.2 10.5 6.4 10.4 4.4 11.4",
    [K_FLAGF] = "M4.4 17.6 L4.4 3.4 C6.4 2.4 8.2 2.6 10 3.4 C11.8 4.2 13.6 4.4 15.8 3.5 L15.8 11.4 C13.6 12.3 11.8 12.1 10 11.3 C8.2 10.5 6.4 10.4 4.4 11.4 F",
    [K_FILTER] = "M3 6 L17 6 M5.6 10 L14.4 10 M8.2 14 L11.8 14",
    [K_PERSON] = "O10 6.4 3.1 F M4 16.4 C4 13 6.6 11.2 10 11.2 C13.4 11.2 16 13 16 16.4 Z F",
    [K_CART] = "M2 3.6 L4.2 3.6 L6.2 12.4 L15 12.4 L16.8 6 L4.9 6 M6.6 9.2 L15.8 9.2 S O7.4 15.6 1 F O13.8 15.6 1 F",
    [K_CHAT] = "M5 3.6 L15 3.6 C16.6 3.6 17.4 4.4 17.4 6 L17.4 11 C17.4 12.6 16.6 13.4 15 13.4 L9.4 13.4 L5.8 16.6 L5.8 13.4 L5 13.4 C3.4 13.4 2.6 12.6 2.6 11 L2.6 6 C2.6 4.4 3.4 3.6 5 3.6 Z M6 6.8 L14 6.8 M6 10 L11.4 10",
    [K_HORN] = "M3 8 L6 8 L15 3.8 L15 15.2 L6 11.6 L3 11.6 Z F M5.4 12 L6.6 16.4 L8.6 16.4 L7.8 12.6 M17.4 8 L17.4 11.4",
    [K_TRAY] = "M2.4 11 L5 4.9 C5.3 4.2 5.8 3.9 6.5 3.9 L13.5 3.9 C14.2 3.9 14.7 4.2 15 4.9 L17.6 11 L17.6 14.2 C17.6 15.4 16.9 16.1 15.7 16.1 L4.3 16.1 C3.1 16.1 2.4 15.4 2.4 14.2 Z M2.4 11 L6.8 11 C7 12.6 8.2 13.5 10 13.5 C11.8 13.5 13 12.6 13.2 11 L17.6 11",
    [K_TRAYS] = "M2.4 11.4 L4.4 4 C4.6 3.2 5.1 2.9 5.9 2.9 L14.1 2.9 C14.9 2.9 15.4 3.2 15.6 4 L17.6 11.4 L17.6 15 C17.6 16.2 16.9 16.9 15.7 16.9 L4.3 16.9 C3.1 16.9 2.4 16.2 2.4 15 Z M2.4 11.8 L7 11.8 C7.2 13.2 8.4 14 10 14 C11.6 14 12.8 13.2 13 11.8 L17.6 11.8 M4 8.6 L7.4 8.6 C7.7 9.8 8.7 10.6 10 10.6 C11.3 10.6 12.3 9.8 12.6 8.6 L16 8.6 M5.4 5.7 L14.6 5.7",
    [K_STAR] = "M10 2.4 L12.3 7.3 L17.6 7.9 L13.6 11.5 L14.7 16.8 L10 14.1 L5.3 16.8 L6.4 11.5 L2.4 7.9 L7.7 7.3 Z",
    [K_STARF] = "M10 2.4 L12.3 7.3 L17.6 7.9 L13.6 11.5 L14.7 16.8 L10 14.1 L5.3 16.8 L6.4 11.5 L2.4 7.9 L7.7 7.3 Z F",
    [K_CLOCK] = "O10 10 7.5 M10 5.4 L10 10 L6.6 10",
    [K_DOC] = "M4.4 4 C4.4 2.9 5 2.3 6.1 2.3 L10.6 2.3 L15.6 7.4 L15.6 16 C15.6 17.1 15 17.7 13.9 17.7 L6.1 17.7 C5 17.7 4.4 17.1 4.4 16 Z M10.4 2.6 L10.4 6.4 C10.4 7.1 10.8 7.5 11.5 7.5 L15.4 7.5",
    [K_PLANE] = "M17.6 2.4 L2.4 8.8 L8.6 11.4 L11.2 17.6 Z M17.6 2.4 L8.6 11.4",
    [K_GEAR] = "O10 10 5.8 O10 10 2.2 M10 1.9 L10 4.2 M10 15.8 L10 18.1 M1.9 10 L4.2 10 M15.8 10 L18.1 10 M4.3 4.3 L5.9 5.9 M14.1 14.1 L15.7 15.7 M4.3 15.7 L5.9 14.1 M14.1 5.9 L15.7 4.3",
    [K_AT] = "O10 10 3.1 M13.1 6.9 L13.1 11.2 C13.1 12.6 13.8 13.3 14.9 13.3 C16.5 13.3 17.5 12 17.5 10 C17.5 5.8 14.3 2.6 10 2.6 C5.7 2.6 2.5 5.8 2.5 10 C2.5 14.2 5.7 17.4 10 17.4 C11.6 17.4 13 17 14.1 16.3",
    [K_GLASSES] = "O5 10.6 3.4 O15 10.6 3.4 M8.4 10 C9.2 9.2 10.8 9.2 11.6 10",
    [K_HAND] = "M6 11 L6 5.2 C6 3.5 8.1 3.5 8.1 5.2 L8.1 9 L8.1 3.7 C8.1 2 10.3 2 10.3 3.7 L10.3 9 L10.3 4.5 C10.3 2.9 12.5 2.9 12.5 4.5 L12.5 9.8 L12.5 6.6 C12.5 5 14.6 5 14.6 6.6 L14.6 12.4 C14.6 15.8 12.8 17.8 10 17.8 C7.4 17.8 6 16.4 4.9 14.2 L3.2 10.8 C2.6 9.4 4.3 8.5 5.1 9.7 L6 11",
    [K_LETTER] = "R2.2 4.2 15.6 11.6 2 M2.8 5.4 L8.6 10.4 C9.5 11.2 10.5 11.2 11.4 10.4 L17.2 5.4",
    [K_SMILE] = "O10 10 7.5 S O7.4 8.2 .55 F O12.6 8.2 .55 F M6.4 11.6 C7.2 13.4 8.4 14.2 10 14.2 C11.6 14.2 12.8 13.4 13.6 11.6 Z",
    [K_FIELDS] = "R1.8 4.2 16.4 11.6 2 M5 7.6 L8.6 7.6 M5 10 L8.6 10 M11 7.6 L15 7.6 M5 12.4 L15 12.4",
    [K_LATER] = "M16.7 9 C16.3 5.4 13.4 2.6 9.8 2.6 C5.8 2.6 2.5 5.9 2.5 9.9 C2.5 13.5 5.1 16.5 8.6 17.1 M9.8 13 L9.8 6.6 M7.2 9 L9.8 6.4 L12.4 9 S O14.6 14.2 3.7 F",
    [K_UP] = "M10 16 L10 4.4 M5 9.2 L10 4.2 L15 9.2",
    [K_CLIP] = "M14.9 8.9 L9 14.8 C7.4 16.4 5.2 16.4 3.9 15.1 C2.6 13.8 2.6 11.7 4.1 10.2 L10.9 3.6 C12 2.5 13.6 2.5 14.6 3.4 C15.6 4.4 15.6 5.9 14.5 7 L8.2 13.2 C7.6 13.8 6.8 13.8 6.3 13.3 C5.8 12.8 5.8 12 6.4 11.4 L11.6 6.3",
    [K_CLIPS] = "M14.9 8.9 L9 14.8 C7.4 16.4 5.2 16.4 3.9 15.1 C2.6 13.8 2.6 11.7 4.1 10.2 L10.9 3.6 C12 2.5 13.6 2.5 14.6 3.4 C15.6 4.4 15.6 5.9 14.5 7 L8.2 13.2 C7.6 13.8 6.8 13.8 6.3 13.3 C5.8 12.8 5.8 12 6.4 11.4 L11.6 6.3",
    [K_WARN] = "M10 2.8 L18 16.6 L2 16.6 Z M10 7.8 L10 11.8 S O10 14.1 .5 F",
    [K_RULES] = "R2.2 7.2 15.6 10 1.8 M2.8 8.4 L8.6 12.8 C9.5 13.5 10.5 13.5 11.4 12.8 L17.2 8.4 M10 7 L10 1.8 M7.8 4 L10 1.8 L12.2 4",
    [K_SIGN] = "M2.4 12.6 C5 12.4 8.4 6.4 7.4 4.2 C6.4 2.2 4.4 6 5.4 10.4 C6.2 13.8 8 12.4 9 10.4 C9.6 12.8 10.6 12.6 11.4 10.8 C12 12.6 13 12.4 13.8 11.2 C14.6 12.4 16 12.4 17.6 11.8 M2.4 16.2 L17.6 16.2",
    [K_COMPOSE] = "M16.2 9.6 L16.2 14.4 C16.2 15.9 15.3 16.8 13.8 16.8 L5.6 16.8 C4.1 16.8 3.2 15.9 3.2 14.4 L3.2 6.2 C3.2 4.7 4.1 3.8 5.6 3.8 L10.4 3.8 M8 12 L8.5 9.6 L15.6 2.5 L17.5 4.4 L10.4 11.5 Z",
    [K_FONT] = "M2 15.4 L6.3 4.6 L10.6 15.4 M3.5 11.8 L9.1 11.8 M17.4 8.8 L17.4 15.4 O14.7 12.1 2.7",
    [K_DOWN] = "M6 8 L10 12 L14 8",
    [K_ALL] = "R2.6 2.6 6.2 6.2 1.6 R11.2 2.6 6.2 6.2 1.6 R2.6 11.2 6.2 6.2 1.6 R11.2 11.2 6.2 6.2 1.6",
    [K_INFO] = "O10 10 7.5 M10 9.2 L10 14 S O10 6.4 .6 F",
    [K_PHOTO] = "R2.2 3.8 15.6 12.4 2 O6.6 8 1.3 M2.8 14 L7.4 10.6 L10.4 12.8 L13.6 9.4 L17.4 12.8",
    [K_LIST] = "O3.6 5.4 .7 F O3.6 10 .7 F O3.6 14.6 .7 F M7.4 5.4 L17 5.4 M7.4 10 L17 10 M7.4 14.6 L17 14.6",
    [K_INDENT] = "M3 4.4 L17 4.4 M9.4 8.2 L17 8.2 M9.4 11.8 L17 11.8 M3 15.6 L17 15.6 S M3 7.8 L6 10 L3 12.2 Z F",
    [K_OUTDENT] = "M3 4.4 L17 4.4 M9.4 8.2 L17 8.2 M9.4 11.8 L17 11.8 M3 15.6 L17 15.6 S M6 7.8 L3 10 L6 12.2 Z F",
    [K_LEFT] = "M3 5 L17 5 M3 8.4 L12 8.4 M3 11.8 L17 11.8 M3 15.2 L12 15.2", [K_CENTER] = "M3 5 L17 5 M5.5 8.4 L14.5 8.4 M3 11.8 L17 11.8 M5.5 15.2 L14.5 15.2", [K_RIGHT] = "M3 5 L17 5 M8 8.4 L17 8.4 M3 11.8 L17 11.8 M8 15.2 L17 15.2",
    [K_LINK] = "M8.6 11.4 C7.2 10 7.2 8.2 8.6 6.8 L11.2 4.2 C12.6 2.8 14.4 2.8 15.8 4.2 C17.2 5.6 17.2 7.4 15.8 8.8 L14.2 10.4 M11.4 8.6 C12.8 10 12.8 11.8 11.4 13.2 L8.8 15.8 C7.4 17.2 5.6 17.2 4.2 15.8 C2.8 14.4 2.8 12.6 4.2 11.2 L5.8 9.6",
};
static void glyph_path(cairo_t *c, const char *p) {
    double v[6];
    while (*p) {
        char k = *p++;
        if (k == ' ') continue;
        int n = k == 'M' || k == 'L' ? 2 : k == 'C' ? 6 : k == 'O' ? 3 : k == 'R' ? 5 : 0;
        for (int i = 0; i < n; i++) { char *e; v[i] = g_ascii_strtod(p, &e); p = e; }
        if (k == 'M') cairo_move_to(c, v[0], v[1]);
        else if (k == 'L') cairo_line_to(c, v[0], v[1]);
        else if (k == 'C') cairo_curve_to(c, v[0], v[1], v[2], v[3], v[4], v[5]);
        else if (k == 'Z') cairo_close_path(c);
        else if (k == 'O') mg_ring(c, v[0], v[1], v[2]);
        else if (k == 'R') mg_round(c, v[0], v[1], v[2], v[3], v[4]);
        else if (k == 'S') cairo_stroke(c); /* what is before is only a line */
        else if (k == 'F') { cairo_fill_preserve(c); cairo_stroke(c); }
    }
    cairo_stroke(c);
}
static void glyph_draw(GtkDrawingArea *a, cairo_t *c, int w, int h, gpointer d) {
    GdkRGBA k;
    double s = MIN(w, h);
    gtk_widget_get_color(GTK_WIDGET(a), &k);
    cairo_push_group(c);
    cairo_translate(c, (w - s) / 2, (h - s) / 2);
    cairo_scale(c, s / 20, s / 20);
    cairo_set_source_rgb(c, k.red, k.green, k.blue);
    cairo_set_line_width(c, s < 15 ? 1.6 : 1.45);
    cairo_set_line_cap(c, CAIRO_LINE_CAP_ROUND);
    cairo_set_line_join(c, CAIRO_LINE_JOIN_ROUND);
    glyph_path(c, PATHS[GPOINTER_TO_INT(d)]);
    if (GPOINTER_TO_INT(d) == K_LATER) { cairo_set_operator(c, CAIRO_OPERATOR_CLEAR); cairo_set_line_width(c, 1.1); mg_line(c, 14.6, 12.2, 14.6, 14.4); cairo_line_to(c, 13, 14.4); cairo_stroke(c); }
    cairo_pop_group_to_source(c);
    cairo_paint_with_alpha(c, k.alpha);
}
static GtkWidget *glyph(Glyph g, int size) {
    GtkWidget *a = gtk_drawing_area_new();
    gtk_widget_set_size_request(a, size, size);
    gtk_widget_set_halign(a, GTK_ALIGN_CENTER);
    gtk_widget_set_valign(a, GTK_ALIGN_CENTER);
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(a), glyph_draw, GINT_TO_POINTER((int)g), NULL);
    return a;
}
static void glyph_set(GtkWidget *a, Glyph g) { gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(a), glyph_draw, GINT_TO_POINTER((int)g), NULL); gtk_widget_queue_draw(a); }
static GtkWidget *tool(Glyph g, const char *tip, GCallback cb, gpointer d) {
    GtkWidget *b = gtk_button_new();
    gtk_button_set_child(GTK_BUTTON(b), glyph(g, 20));
    gtk_widget_add_css_class(b, "ma-tool");
    gtk_widget_set_tooltip_text(b, tip);
    gtk_accessible_update_property(GTK_ACCESSIBLE(b), GTK_ACCESSIBLE_PROPERTY_LABEL, tip, -1);
    if (cb) g_signal_connect(b, "clicked", cb, d);
    return b;
}
static GtkWidget *tool_menu(Glyph g, const char *tip, GCallback cb, gpointer d) { /* with the small arrow */
    GtkWidget *b = tool(g, tip, cb, d), *h = mac_hbox(NULL), *k = gtk_button_get_child(GTK_BUTTON(b));
    g_object_ref(k);
    gtk_button_set_child(GTK_BUTTON(b), h);
    gtk_box_append(GTK_BOX(h), k);
    gtk_box_append(GTK_BOX(h), glyph(K_DOWN, 13));
    gtk_widget_set_halign(h, GTK_ALIGN_CENTER); /* the box is as wide as the button otherwise and the icons stay at its left edge */
    gtk_widget_add_css_class(b, "ml-wide");
    g_object_unref(k);
    return b;
}
static const char *const FLAGS[] = {"#ff3b30", "#ff9500", "#ffcc00", "#34c759", "#0a84ff", "#af52de", "#8e8e93"};

/* ---- WebKit ---- */
static struct {
    gboolean tried, ok;
    gpointer ctx, session, set;
    GType (*view_type)(void);
    gpointer (*ucm_new)(void), (*context_new)(void), (*session_new)(void), (*settings_new)(void), (*evaluate_finish)(gpointer, GAsyncResult *, GError **), (*action_of)(gpointer), (*request_of)(gpointer), (*print_new)(gpointer);
    void (*scheme)(gpointer, const char *, gpointer, gpointer, GDestroyNotify), (*load)(gpointer, const char *, const char *), (*finish)(gpointer, GInputStream *, gint64, const char *), (*finish_error)(gpointer, GError *), (*evaluate)(gpointer, const char *, gssize, const char *, const char *, GCancellable *, GAsyncReadyCallback, gpointer),
        (*background)(gpointer, const GdkRGBA *), (*ignore)(gpointer), (*use)(gpointer), (*zoom)(gpointer, double);
    gboolean (*handler)(gpointer, const char *, const char *), (*gesture)(gpointer);
    const char *(*uri_of)(gpointer), *(*scheme_uri)(gpointer);
    char *(*text_of)(gpointer);
    int (*print_run)(gpointer, GtkWindow *);
    gpointer (*finder)(gpointer);
    const char *(*hit_link)(gpointer);
    gboolean (*hit_selected)(gpointer);
    void (*edit)(gpointer, const char *);
    void (*find)(gpointer, const char *, guint32, guint), (*find_next)(gpointer), (*find_prev)(gpointer), (*find_end)(gpointer);
} WK;
static void part_scheme(gpointer req, gpointer u G_GNUC_UNUSED) { /* macmail://part/<message>/<number>: a picture inside a letter */
    long id = 0;
    int idx = -1;
    MmMsg *m = sscanf(WK.scheme_uri(req), "macmail://part/%ld/%d", &id, &idx) == 2 ? msg_load(id) : NULL;
    if (m && idx >= 0 && idx < (int)m->all->len && g_str_has_prefix(((MmPart *)m->all->pdata[idx])->type, "image/")) {
        MmPart *p = m->all->pdata[idx];
        GBytes *b = mm_data(p);
        GInputStream *s = g_memory_input_stream_new_from_bytes(b);
        WK.finish(req, s, (gint64)g_bytes_get_size(b), p->type);
        g_object_unref(s); g_bytes_unref(b);
    } else { GError *e = g_error_new_literal(G_IO_ERROR, G_IO_ERROR_NOT_FOUND, "none"); WK.finish_error(req, e); g_error_free(e); }
    mm_free(m);
}
static gboolean web_open(void) {
    if (WK.tried) return WK.ok;
    WK.tried = TRUE;
    GModule *m = g_module_open("libwebkitgtk-6.0.so.4", G_MODULE_BIND_LAZY);
    if (!m) return FALSE;
    const struct { const char *n; gpointer f; } F[] = {{"webkit_web_view_get_type", &WK.view_type}, {"webkit_user_content_manager_new", &WK.ucm_new}, {"webkit_web_context_new", &WK.context_new}, {"webkit_network_session_new_ephemeral", &WK.session_new}, {"webkit_settings_new", &WK.settings_new},
        {"webkit_web_view_evaluate_javascript_finish", &WK.evaluate_finish}, {"webkit_navigation_policy_decision_get_navigation_action", &WK.action_of}, {"webkit_navigation_action_get_request", &WK.request_of}, {"webkit_print_operation_new", &WK.print_new}, {"webkit_web_context_register_uri_scheme", &WK.scheme},
        {"webkit_web_view_load_html", &WK.load}, {"webkit_uri_scheme_request_finish", &WK.finish}, {"webkit_uri_scheme_request_finish_error", &WK.finish_error}, {"webkit_web_view_evaluate_javascript", &WK.evaluate}, {"webkit_web_view_set_background_color", &WK.background}, {"webkit_policy_decision_ignore", &WK.ignore},
        {"webkit_policy_decision_use", &WK.use}, {"webkit_web_view_set_zoom_level", &WK.zoom}, {"webkit_user_content_manager_register_script_message_handler", &WK.handler}, {"webkit_navigation_action_is_user_gesture", &WK.gesture}, {"webkit_uri_request_get_uri", &WK.uri_of}, {"webkit_uri_scheme_request_get_uri", &WK.scheme_uri},
        {"jsc_value_to_string", &WK.text_of}, {"webkit_print_operation_run_dialog", &WK.print_run},
        {"webkit_hit_test_result_get_link_uri", &WK.hit_link}, {"webkit_hit_test_result_context_is_selection", &WK.hit_selected}, {"webkit_web_view_execute_editing_command", &WK.edit}, {"webkit_web_view_get_find_controller", &WK.finder}, {"webkit_find_controller_search", &WK.find}, {"webkit_find_controller_search_next", &WK.find_next}, {"webkit_find_controller_search_previous", &WK.find_prev}, {"webkit_find_controller_search_finish", &WK.find_end}};
    for (gsize i = 0; i < G_N_ELEMENTS(F); i++) if (!g_module_symbol(m, F[i].n, F[i].f)) { g_warning("mail: no %s", F[i].n); return FALSE; }
    WK.ctx = WK.context_new();
    WK.session = WK.session_new(); /* nothing of the letters stays: no cookies, no cache */
    WK.scheme(WK.ctx, "macmail", part_scheme, NULL, NULL);
    WK.set = WK.settings_new();
    g_object_set(WK.set, "enable-webgl", FALSE, "enable-media", FALSE, "enable-page-cache", FALSE, "enable-html5-database", FALSE, "enable-html5-local-storage", FALSE, "enable-back-forward-navigation-gestures", FALSE, NULL);
    return WK.ok = TRUE;
}
static void open_uri(const char *u) { g_app_info_launch_default_for_uri(u, NULL, NULL); }
static void (*mail_mailto)(const char *uri);
static gboolean web_policy(gpointer v G_GNUC_UNUSED, gpointer dec, int type, gpointer u G_GNUC_UNUSED) {
    if (type > 1) return FALSE;
    gpointer act = WK.action_of(dec);
    const char *uri = WK.uri_of(WK.request_of(act));
    if (!uri || g_str_has_prefix(uri, "about:") || g_str_has_prefix(uri, "macmail:")) return FALSE;
    if (WK.gesture(act)) { /* pressed by the person: into the browser */
        if (g_str_has_prefix(uri, "mailto:")) { if (mail_mailto) mail_mailto(uri); }
        else if (g_str_has_prefix(uri, "http://") || g_str_has_prefix(uri, "https://") || g_str_has_prefix(uri, "tel:")) open_uri(uri);
    }
    WK.ignore(dec);
    return TRUE;
}
static gboolean web_nomenu(void) { return TRUE; }
/* cb(manager, JSCValue, d): the page says webkit.messageHandlers.m.postMessage(text) */
static GtkWidget *web_view(GCallback cb, gpointer d, gboolean menu) {
    if (!web_open()) return NULL;
    gpointer ucm = WK.ucm_new();
    WK.handler(ucm, "m", NULL);
    g_signal_connect(ucm, "script-message-received::m", cb, d);
    GtkWidget *w = g_object_new(WK.view_type(), "web-context", WK.ctx, "network-session", WK.session, "settings", WK.set, "user-content-manager", ucm, NULL);
    g_object_unref(ucm);
    GdkRGBA none = {0, 0, 0, 0};
    WK.background(w, &none);
    g_signal_connect(w, "decide-policy", G_CALLBACK(web_policy), NULL);
    if (!menu) g_signal_connect(w, "context-menu", G_CALLBACK(web_nomenu), NULL);
    return w;
}
static void web_js(GtkWidget *w, const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    char *s = g_strdup_vprintf(fmt, ap);
    va_end(ap);
    WK.evaluate(w, s, -1, NULL, NULL, NULL, NULL, NULL);
    g_free(s);
}
static char *js_str(const char *s) { /* a string of JavaScript */
    GString *o = g_string_new("\"");
    for (; *s; s++) {
        if (*s == '"' || *s == '\\') g_string_append_printf(o, "\\%c", *s);
        else if (*s == '\n') g_string_append(o, "\\n"); else if (*s == '<') g_string_append(o, "\\x3c");
        else if ((guchar)*s < 32) g_string_append_printf(o, "\\x%02x", *s);
        else if (!strncmp(s, "\xe2\x80\xa8", 3) || !strncmp(s, "\xe2\x80\xa9", 3)) { g_string_append(o, " "); s += 2; }
        else g_string_append_c(o, *s);
    }
    g_string_append_c(o, '"');
    return g_string_free(o, FALSE);
}

/* ---- What people read ---- */
static char *when_text(gint64 t, int style) { /* 0 list, 1 letter, 2 in a sentence */
    GDateTime *d = g_date_time_new_from_unix_local(t), *n = g_date_time_new_now_local();
    if (!d) { g_date_time_unref(n); return g_strdup(""); }
    static int h12 = -1;
    if (h12 < 0) { GSettings *s = g_settings_new("org.gnome.desktop.interface"); char *f = g_settings_get_string(s, "clock-format"); h12 = !strcmp(f, "12h"); g_free(f); g_object_unref(s); }
    const char *hm = h12 ? "%-I:%M %p" : "%H:%M";
    char *r, *f;
    gboolean today = g_date_time_get_year(d) == g_date_time_get_year(n) && g_date_time_get_day_of_year(d) == g_date_time_get_day_of_year(n);
    GDateTime *y = g_date_time_add_days(n, -1);
    gboolean yest = g_date_time_get_year(d) == g_date_time_get_year(y) && g_date_time_get_day_of_year(d) == g_date_time_get_day_of_year(y);
    if (style != 2 && today) r = g_date_time_format(d, hm);
    else if (style == 0) r = yest ? g_strdup(MT("Yesterday", "Вчера", "Вчора")) : g_date_time_format(d, MT("%-m/%-d/%y", "%d.%m.%y", "%d.%m.%y"));
    else { f = g_strdup_printf(MT("%%B %%-e, %%Y at %s", "%%-e %%B %%Y г. в %s", "%%-e %%B %%Y р. о %s"), hm); r = g_date_time_format(d, f); g_free(f); }
    g_date_time_unref(d); g_date_time_unref(n); g_date_time_unref(y);
    return r;
}
static char *size_text(gint64 n) { return g_format_size((guint64)MAX(n, 0)); }
static const char *AVATAR[][2] = {{"#ff9f6b", "#f2635f"}, {"#7fc6f7", "#3d8be8"}, {"#9ad97b", "#4caf50"}, {"#c9a3f5", "#8d62d9"}, {"#ffd36b", "#f0a72e"}, {"#8fe0d4", "#2fa99a"}, {"#f7a3c8", "#df5f98"}, {"#b9c0cc", "#7f8899"}};
static char *initials(const char *name, const char *addr) {
    const char *s = *name ? name : addr;
    GString *o = g_string_new(NULL);
    char **w = g_strsplit(s, " ", -1);
    int n = 0, last = -1;
    for (int i = 0; w[i]; i++) if (g_unichar_isalnum(g_utf8_get_char(w[i]))) last = i;
    for (int i = 0; w[i] && n < 2; i++) if (g_unichar_isalnum(g_utf8_get_char(w[i])) && (!n || i == last) && *name + n) { g_string_append_unichar(o, g_unichar_toupper(g_utf8_get_char(w[i]))); n++; }
    g_strfreev(w);
    return g_string_free(o, FALSE);
}
static char *people_html(const char *list, int max) {
    GPtrArray *l = mm_addrs(list);
    GString *o = g_string_new(NULL);
    for (guint i = 0; i < l->len && (int)i < max; i++) {
        MmAddr *a = l->pdata[i];
        char *n = g_markup_escape_text(*a->name ? a->name : a->addr, -1), *t = g_markup_escape_text(a->addr, -1);
        g_string_append_printf(o, "%s<span class=\"who\" data-a=\"%s\" title=\"%s\">%s</span>", i ? ", " : "", t, t, n);
        g_free(n); g_free(t);
    }
    if ((int)l->len > max) g_string_append_printf(o, MT(" &amp; %d more", " и ещё %d", " і ще %d"), (int)l->len - max);
    g_ptr_array_unref(l);
    return g_string_free(o, FALSE);
}
static const char *role_name(const char *r, const char *name) {
    if (!strcmp(r, "inbox")) return MT("Inbox", "Входящие", "Вхідні");
    if (!strcmp(r, "drafts")) return MT("Drafts", "Черновики", "Чернетки");
    if (!strcmp(r, "sent")) return MT("Sent", "Отправленные", "Надіслані");
    if (!strcmp(r, "junk")) return MT("Junk", "Спам", "Спам");
    if (!strcmp(r, "trash")) return MT("Trash", "Корзина", "Смітник");
    if (!strcmp(r, "archive")) return MT("Archive", "Архив", "Архів");
    if (!strcmp(r, "all")) return MT("All Mail", "Вся почта", "Уся пошта");
    return name;
}
static char *svg(Glyph g, int size) { /* the same symbols for the page */
    GString *o = g_string_new(NULL);
    double v[6];
    g_string_append_printf(o, "<svg width=\"%d\" height=\"%d\" viewBox=\"0 0 20 20\" stroke=\"currentColor\" stroke-width=\"1.4\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"", size, size);
    for (const char *p = PATHS[g]; *p;) {
        char k = *p++;
        if (k == ' ') continue;
        if (k == 'F' || k == 'S') { g_string_append_printf(o, "\" fill=\"%s\"/><path d=\"", k == 'F' ? "currentColor" : "none"); continue; }
        int n = k == 'M' || k == 'L' ? 2 : k == 'C' ? 6 : k == 'O' ? 3 : k == 'R' ? 5 : 0;
        for (int i = 0; i < n; i++) { char *e; v[i] = g_ascii_strtod(p, &e); p = e; }
        char b[6][G_ASCII_DTOSTR_BUF_SIZE];
        if (k == 'O') { double x = v[0], r = v[2]; v[0] = x - r; v[3] = 2 * r; v[4] = -2 * r; for (int i = 0; i < 5; i++) g_ascii_dtostr(b[i], sizeof b[i], v[i]); g_string_append_printf(o, "M%s %sa%s %s 0 1 0 %s 0a%s %s 0 1 0 %s 0", b[0], b[1], b[2], b[2], b[3], b[2], b[2], b[4]); }
        else if (k == 'R') { double w = v[2] - 2 * v[4], h = v[3] - 2 * v[4]; char x[G_ASCII_DTOSTR_BUF_SIZE], ww[G_ASCII_DTOSTR_BUF_SIZE], hh[G_ASCII_DTOSTR_BUF_SIZE]; g_ascii_dtostr(x, sizeof x, v[0] + v[4]); g_ascii_dtostr(ww, sizeof ww, w); g_ascii_dtostr(hh, sizeof hh, h); g_ascii_dtostr(b[1], sizeof b[1], v[1]); g_ascii_dtostr(b[4], sizeof b[4], v[4]);
            g_string_append_printf(o, "M%s %sh%sa%s %s 0 0 1 %s %sv%sa%s %s 0 0 1 -%s %sh-%sa%s %s 0 0 1 -%s -%sv-%sa%s %s 0 0 1 %s -%s", x, b[1], ww, b[4], b[4], b[4], b[4], hh, b[4], b[4], b[4], b[4], ww, b[4], b[4], b[4], b[4], hh, b[4], b[4], b[4], b[4]); }
        else { g_string_append_c(o, k); for (int i = 0; i < n; i++) { g_ascii_dtostr(b[i], sizeof b[i], v[i]); g_string_append_printf(o, "%s%s", i ? " " : "", b[i]); } }
    }
    g_string_append(o, "\" fill=\"none\"/></svg>");
    return g_string_free(o, FALSE);
}

/* ---- The page of a conversation ---- */
static gboolean replace_ci(char **s, const char *re, const char *by) {
    GRegex *r = g_regex_new(re, G_REGEX_CASELESS | G_REGEX_DOTALL, 0, NULL);
    char *n = r ? g_regex_replace(r, *s, -1, 0, by, 0, NULL) : NULL;
    if (r) g_regex_unref(r);
    if (!n) return FALSE;
    g_free(*s);
    *s = n;
    return TRUE;
}
static gboolean addr_known(const char *a) { return db_int("SELECT 1 FROM vips WHERE addr=?", "s", a) || db_int("SELECT sent FROM people WHERE addr=?", "s", a) > 0; }
/* The text of the letter without anything that could run */
static char *letter_inner(gint64 id, MmMsg *m, gboolean *html) {
    GPtrArray *b = g_ptr_array_new();
    GString *in = g_string_new(NULL);
    *html = FALSE;
    mm_bodies(m->root, b);
    for (guint i = 0; i < b->len; i++) {
        MmPart *p = b->pdata[i];
        char *t = mm_part_text(p);
        if (strcmp(p->type, "text/html")) { char *x = mm_text_html(t); g_free(t); t = x; }
        else {
            *html = TRUE;
            replace_ci(&t, "<(script|object|embed|iframe|frameset|noscript)\\b[^>]*>.*?</\\1\\s*>", "");
            replace_ci(&t, "</?(script|object|embed|base|iframe|frame|frameset|link|meta|form|html|!doctype)\\b[^>]*>", "");
            replace_ci(&t, "<head\\b[^>]*>|</head>|</body>", "");
            replace_ci(&t, "<body\\b", "<div");
            for (guint k = 0; k < m->all->len; k++) { /* pictures that came with the letter */
                MmPart *q = m->all->pdata[k];
                if (!q->cid || !*q->cid) continue;
                char *esc = g_regex_escape_string(q->cid, -1), *re = g_strdup_printf("cid:%s", esc), *by = g_strdup_printf("macmail://part/%ld/%d", (long)id, q->idx);
                replace_ci(&t, re, by);
                g_free(esc); g_free(re); g_free(by);
            }
        }
        g_string_append(in, t);
        g_free(t);
    }
    g_ptr_array_unref(b);
    return g_string_free(in, FALSE);
}
/* The same as a page of its own: no scripts, nothing from the network unless allowed */
static char *letter_doc(gint64 id, MmMsg *m, gboolean remote, gboolean dark, gboolean *blocked, gboolean *paper) {
    GString *o = g_string_new(NULL);
    gboolean html;
    char *in = letter_inner(id, m, &html);
    static GRegex *net = NULL, *ink = NULL;
    if (!net) net = g_regex_new("(src|background|srcset)\\s*=\\s*[\"']?\\s*(https?:)?//|url\\(\\s*[\"']?\\s*(https?:)?//", G_REGEX_CASELESS | G_REGEX_OPTIMIZE, 0, NULL);
    if (!ink) ink = g_regex_new("bgcolor\\s*=|background(-color)?\\s*:|[^-]color\\s*:\\s*(#|rgb|black)|<font[^>]*color", G_REGEX_CASELESS | G_REGEX_OPTIMIZE, 0, NULL);
    *blocked = !remote && g_regex_match(net, in, 0, NULL);
    *paper = html && dark && g_regex_match(ink, in, 0, NULL); /* made for white paper */
    g_string_append_printf(o, "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src macmail: data:%s; style-src 'unsafe-inline'%s; font-src data:%s\"><base target=\"_top\">"
        "<style>html{color-scheme:%s}body{margin:0;padding:0;font:%dpx Helvetica,Inter,sans-serif;line-height:1.24;color:%s;overflow-wrap:break-word;overflow-y:hidden}.plain{white-space:pre-wrap}a{color:%s}img{max-width:100%%;height:auto}table{max-width:100%%}"
        "blockquote[type=cite]{margin:0 0 0 1px;padding-left:9px;border-left:2px solid #6a5ae0;color:%s}blockquote[type=cite] blockquote[type=cite]{border-color:#2f9e44;color:%s}blockquote[type=cite] blockquote[type=cite] blockquote[type=cite]{border-color:#b5383a;color:#c4585a}pre{white-space:pre-wrap}</style></head><body>",
        remote ? " https: http:" : "", remote ? " https:" : "", remote ? " https:" : "", dark && !*paper ? "dark" : "light", (int)opt("font-size", 13), dark && !*paper ? "#e9e9ea" : "#111", dark && !*paper ? "#5aa9ff" : "#0068da",
        dark && !*paper ? "#a79dff" : "#4f3fd0", dark && !*paper ? "#7bd88f" : "#237a36");
    g_string_append(o, in);
    g_string_append(o, "</body></html>");
    g_free(in);
    return g_string_free(o, FALSE);
}
static const char *PAGE_CSS =
    "*{box-sizing:border-box}html{color-scheme:light dark}body{margin:0;padding:66px 21px 24px;font:12px 'SF Pro Text',Inter,system-ui,sans-serif;color:var(--fg);-webkit-user-select:none;cursor:default}"
    ".top{font-size:11px;color:var(--dim);display:flex;justify-content:space-between;padding:0 1px 14px}"
    ".l{position:relative;margin-bottom:26px}.h{position:relative;display:flex;padding:0 0 13px;border-bottom:1px solid var(--line)}.av{width:32px;height:32px;border-radius:50%;color:#fff;font:600 13px Inter,sans-serif;display:flex;align-items:center;justify-content:center;flex:none;margin:1px 9px 0 0}"
    ".m{flex:1;min-width:0}.n{font-size:13px;font-weight:700;line-height:17px}.s{line-height:16px;margin-top:1px;-webkit-user-select:text}.t{color:var(--dim);line-height:15px;margin-top:2px;font-size:11.5px}.t b{font-weight:400;color:var(--fg);margin-right:5px}.t div{margin-top:2px}"
    ".r{text-align:right;color:var(--dim);font-size:11px;white-space:nowrap;padding:1px 0 0 12px;display:flex;flex-direction:column;align-items:flex-end;gap:3px}.r svg{vertical-align:-2px}.r .d{color:var(--acc);cursor:pointer;font-size:11.5px}.r .i{height:14px}"
    ".star{position:absolute;left:-17px;top:9px;color:var(--dim);opacity:0;cursor:pointer}.h:hover .star,.star.on{opacity:1}.star.on{color:#f5b800}"
    ".act{position:absolute;left:50%;bottom:-14px;transform:translateX(-50%);display:flex;background:var(--pop);border-radius:14px;box-shadow:0 0 0 .5px var(--line),0 2px 9px rgba(0,0,0,.16);opacity:0;transition:opacity .15s;z-index:3}.h:hover .act,.act:hover{opacity:1}"
    ".act span{padding:6px 10px;color:var(--dim);display:flex}.act span:hover{color:var(--fg)}iframe{width:100%;border:0;display:block;margin-top:15px;height:20px}.paper iframe{background:#fff;border-radius:8px;padding:12px}"
    ".note{display:flex;align-items:center;gap:8px;margin-top:12px;padding:7px 11px;border-radius:9px;background:var(--box);color:var(--dim)}.note span{flex:1}.note a{color:var(--acc);cursor:pointer;white-space:nowrap}"
    ".f{display:flex;flex-wrap:wrap;gap:8px;margin-top:16px}.f div{display:flex;align-items:center;gap:8px;padding:7px 12px 7px 9px;border-radius:9px;background:var(--box);max-width:260px;cursor:pointer}.f div:hover{background:var(--line)}.f .fn{padding:0;background:none!important;display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.f small{display:block;color:var(--dim)}"
    ".short .h{border:0;padding-bottom:0}.short iframe,.short .f,.short .note,.short .act,.short .t{display:none}.short{margin-bottom:12px;padding:9px 12px;border-radius:10px;background:var(--box);cursor:pointer}.pre{display:none;color:var(--dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.short .pre{display:block}.who{-webkit-user-select:text}.tag{display:inline-block;width:9px;height:9px;border-radius:50%;margin-left:5px}";
static const char *PAGE_JS =
    "const say=t=>webkit.messageHandlers.m.postMessage(t);function fit(f){const d=f.contentDocument;if(!d||!d.body)return;const g=()=>{f.style.height='20px';const h=Math.max(d.body.scrollHeight,d.documentElement.scrollHeight),w=d.documentElement.scrollWidth,c=f.clientWidth;"
    "if(w>c+4&&c>50){const z=c/w;d.body.style.zoom=z;f.style.height=Math.ceil(Math.max(d.body.scrollHeight*1,20))+2+'px'}else f.style.height=h+2+'px'};g();d.querySelectorAll('img').forEach(i=>i.addEventListener('load',g));let last=f.clientWidth;new ResizeObserver(()=>{if(Math.abs(f.clientWidth-last)>1){last=f.clientWidth;d.body.style.zoom=1;g()}}).observe(f);"
    "d.addEventListener('mouseover',e=>{const a=e.target.closest&&e.target.closest('a');say('over '+(a?a.href:''))});}"
    "function key(e){if(e.ctrlKey||e.metaKey||e.altKey)return;if(['Delete','Backspace','ArrowUp','ArrowDown','Escape'].includes(e.key)){e.preventDefault();say('key '+e.key)}}document.addEventListener('keydown',key);"
    "document.addEventListener('click',e=>{const t=e.target.closest('[data-do]');if(t){e.stopPropagation();say(t.dataset.do);return}const l=e.target.closest('.l');if(l&&l.classList.contains('short')){l.classList.remove('short');const f=l.querySelector('iframe');if(f)fit(f);say('open '+l.dataset.id);return}const h=e.target.closest('.h');if(h&&document.querySelectorAll('.l').length>1&&e.detail==1&&!getSelection().toString()&&!e.target.closest('.who'))l.classList.add('short')});"
    "document.querySelectorAll('iframe').forEach(f=>{f.addEventListener('load',()=>fit(f));if(f.contentDocument&&f.contentDocument.readyState=='complete')fit(f)});"
    "function step(n){const l=[...document.querySelectorAll('.l')];let i=l.findIndex(x=>x.getBoundingClientRect().top>60);if(i<0)i=l.length;const t=l[Math.max(0,Math.min(l.length-1,n>0?i+(l[i]&&l[i].getBoundingClientRect().top<90?1:0):i-2+1*(i==0)))];if(t)scrollTo({top:t.offsetTop-66,behavior:'smooth'})}";

static char *hexa_of(const GdkRGBA *c) { return g_strdup_printf("#%02x%02x%02x", (int)(c->red * 255 + .5), (int)(c->green * 255 + .5), (int)(c->blue * 255 + .5)); }
/* ids: the letters of the conversation in the order they are shown; allowed: may take pictures from the network */
static char *reader_page(GArray *ids, GHashTable *allowed, GHashTable *details, gboolean dark) {
    GString *o = g_string_new(NULL);
    char *acc = hexa_of(&mac_accent), *nonce = g_uuid_string_random();
    g_string_append_printf(o, "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; frame-src 'self' about:; img-src macmail: data: https: http:; style-src 'unsafe-inline' https:; font-src data: https:; script-src 'nonce-%s'\"><style>"
        ":root{--fg:%s;--dim:%s;--line:%s;--box:%s;--pop:%s;--acc:%s}%s</style></head><body>", nonce, dark ? "#ececed" : "#1d1d1f", dark ? "#98989d" : "#85858a", dark ? "rgba(255,255,255,.13)" : "rgba(0,0,0,.12)", dark ? "rgba(255,255,255,.07)" : "rgba(0,0,0,.05)", dark ? "#3a3b3d" : "#fff", acc, PAGE_CSS);
    g_string_append_printf(o, "<div class=\"top\"><span>%u %s</span></div>", ids->len, mac_plural(ids->len, MT("Message", "сообщение", "лист"), MT("Messages", "сообщения", "листи"), MT("Messages", "сообщений", "листів")));
    char *sfold = svg(K_FOLDER, 13), *sclip = svg(K_CLIP, 13), *sflag = svg(K_FLAGF, 13), *sreply = svg(K_REPLY, 16), *sall = svg(K_REPLYALL, 16), *sfwd = svg(K_FORWARD, 16), *strash = svg(K_TRASH, 16), *sdoc = svg(K_DOC, 22), *spic = svg(K_PHOTO, 22), *star = svg(K_STAR, 13), *starf = svg(K_STARF, 13);
    gint64 newest = 0, when = 0;
    for (guint i = 0; i < ids->len; i++) { gint64 id = g_array_index(ids, gint64, i), d = db_int("SELECT date FROM msgs WHERE id=?", "i", id); if (d >= when) { when = d; newest = id; } }
    for (guint i = 0; i < ids->len; i++) {
        gint64 id = g_array_index(ids, gint64, i);
        sqlite3_stmt *q = db_q("SELECT m.fname, m.faddr, m.tos, m.ccs, m.subject, m.date, m.flags, m.color, m.att, m.unsub, m.body, m.preview, b.name, b.role, a.name, m.bcc, m.reply FROM msgs m JOIN boxes b ON b.id=m.box JOIN accounts a ON a.id=m.account WHERE m.id=?", "i", id);
        if (sqlite3_step(q) != SQLITE_ROW) { sqlite3_finalize(q); continue; }
        const char *name = col(q, 0), *addr = col(q, 1);
        int flags = sqlite3_column_int(q, 6), color = sqlite3_column_int(q, 7) % 7;
        gboolean full = g_hash_table_contains(details, GINT_TO_POINTER((int)id)), open = id == newest || !(flags & MF_SEEN), vip = db_int("SELECT 1 FROM vips WHERE addr=?", "s", addr);
        char *in = initials(name, addr), *n = g_markup_escape_text(*name ? name : addr, -1), *a = g_markup_escape_text(addr, -1), *s = g_markup_escape_text(*col(q, 4) ? col(q, 4) : MT("No Subject", "Без темы", "Без теми"), -1), *to = people_html(col(q, 2), full ? 500 : 2), *cc = people_html(col(q, 3), full ? 500 : 1),
            *dt = when_text(sqlite3_column_int64(q, 5), 1), *pre = g_markup_escape_text(col(q, 11), -1), *box = g_markup_escape_text(!strcmp(col(q, 13), "inbox") ? MT("Inbox", "Входящие", "Вхідні") : role_name(col(q, 13), col(q, 12)), -1), *acn = g_markup_escape_text(col(q, 14), -1);
        const char **g = AVATAR[g_str_hash(addr) % G_N_ELEMENTS(AVATAR)];
        gboolean remote = !opt("block-remote", 1) || g_hash_table_contains(allowed, GINT_TO_POINTER((int)id)), blocked = FALSE, paper = FALSE;
        MmMsg *m = msg_load(id);
        char *doc = m ? letter_doc(id, m, remote && !(flags & MF_JUNK), dark, &blocked, &paper) : NULL, *edoc = doc ? g_markup_escape_text(doc, -1) : NULL;
        g_string_append_printf(o, "<div class=\"l%s%s\" data-id=\"%ld\"><div class=\"h\"><span class=\"star%s\" data-do=\"vip %s\" title=\"VIP\">%s</span><div class=\"av\" style=\"background:linear-gradient(%s,%s)\">%s</div><div class=\"m\"><div class=\"n\"><span class=\"who\" data-a=\"%s\" title=\"%s\">%s</span></div><div class=\"s\">%s</div>",
            open ? "" : " short", paper ? " paper" : "", (long)id, vip ? " on" : "", a, vip ? starf : star, g[0], g[1], in, a, a, n, s);
        if (*in == 0) { /* nothing to show in the ring */ }
        g_string_append_printf(o, "<div class=\"pre\">%s</div><div class=\"t\"><b>%s</b>%s", pre, MT("To:", "Кому:", "Кому:"), to);
        if (*cc) g_string_append_printf(o, "%s<b>%s</b>%s%s", full ? "<div>" : ", &nbsp;", MT("Cc:", "Копия:", "Копія:"), cc, full ? "</div>" : "");
        if (full) {
            char *rt = people_html(col(q, 16), 20), *bc = people_html(col(q, 15), 100);
            if (*bc) g_string_append_printf(o, "<div><b>%s</b>%s</div>", MT("Bcc:", "Скрытая:", "Прихована:"), bc);
            if (*rt) g_string_append_printf(o, "<div><b>%s</b>%s</div>", MT("Reply-To:", "Ответить:", "Відповісти:"), rt);
            g_string_append_printf(o, "<div><b>%s</b>%s</div>", MT("From:", "От:", "Від:"), a);
            g_free(rt); g_free(bc);
        }
        g_string_append_printf(o, "</div></div><div class=\"r\"><span>%s %s – %s &nbsp; %s</span><span class=\"i\">", sfold, box, acn, dt);
        if (flags & MF_ANSWERED) g_string_append(o, sreply);
        if (sqlite3_column_int(q, 8)) g_string_append(o, sclip);
        if (flags & MF_FLAGGED) g_string_append_printf(o, " <span style=\"color:%s\">%s</span>", FLAGS[color], sflag);
        g_string_append_printf(o, "</span><span class=\"d\" data-do=\"details %ld\">%s</span></div><div class=\"act\"><span data-do=\"trash %ld\" title=\"%s\">%s</span><span data-do=\"reply %ld\" title=\"%s\">%s</span><span data-do=\"all %ld\" title=\"%s\">%s</span><span data-do=\"forward %ld\" title=\"%s\">%s</span>",
            (long)id, full ? MT("Hide", "Скрыть", "Сховати") : MT("Details", "Подробнее", "Докладніше"), (long)id, MT("Delete", "Удалить", "Видалити"), strash, (long)id, MT("Reply", "Ответить", "Відповісти"), sreply, (long)id, MT("Reply All", "Ответить всем", "Відповісти всім"), sall, (long)id, MT("Forward", "Переслать", "Переслати"), sfwd);
        if (sqlite3_column_int(q, 8)) g_string_append_printf(o, "<span data-do=\"files %ld\" title=\"%s\">%s</span>", (long)id, MT("Save Attachments", "Сохранить вложения", "Зберегти вкладення"), sclip);
        g_string_append(o, "</div></div>");
        if (flags & MF_JUNK) g_string_append_printf(o, "<div class=\"note\"><span>%s</span><a data-do=\"notjunk %ld\">%s</a></div>", MT("Mail thinks this message is junk.", "Почта считает это письмо спамом.", "Пошта вважає цей лист спамом."), (long)id, MT("Move to Inbox", "Переместить во «Входящие»", "Перемістити у «Вхідні»"));
        if (!strcmp(col(q, 13), "drafts")) g_string_append_printf(o, "<div class=\"note\"><span>%s</span><a data-do=\"edit %ld\">%s</a></div>", MT("This is a draft.", "Это черновик.", "Це чернетка."), (long)id, MT("Edit", "Править", "Редагувати"));
        if (g_str_has_prefix(col(q, 9), "<")) g_string_append_printf(o, "<div class=\"note\"><span>%s</span><a data-do=\"unsub %ld\">%s</a></div>", MT("This message is from a mailing list.", "Это письмо из списка рассылки.", "Цей лист зі списку розсилки."), (long)id, MT("Unsubscribe", "Отписаться", "Відписатися"));
        if (blocked) g_string_append_printf(o, "<div class=\"note\"><span>%s</span><a data-do=\"remote %ld\">%s</a></div>", MT("Remote content is not loaded: the sender would learn that you have read this.", "Внешнее содержимое не загружено: отправитель узнал бы, что письмо прочитано.", "Зовнішній вміст не завантажено: відправник дізнався б, що лист прочитано."), (long)id, MT("Load Remote Content", "Загрузить", "Завантажити"));
        if (edoc) g_string_append_printf(o, "<iframe sandbox=\"allow-same-origin allow-top-navigation-by-user-activation\" srcdoc=\"%s\"></iframe>", edoc);
        else g_string_append_printf(o, "<div class=\"note\"><span>%s</span></div>", sqlite3_column_int(q, 10) == 2 ? MT("This message is no longer on the server.", "Этого письма больше нет на сервере.", "Цього листа більше немає на сервері.") : MT("The message has not been downloaded yet.", "Письмо ещё не загружено.", "Лист ще не завантажено."));
        GString *f = g_string_new(NULL);
        for (guint k = 0; m && k < m->all->len; k++) {
            MmPart *p = m->all->pdata[k];
            if (!mm_is_file(p) || (p->cid && doc && ({ char *u = g_strdup_printf("macmail://part/%ld/%d", (long)id, p->idx); gboolean used = strstr(doc, u) != NULL; g_free(u); used; }))) continue;
            char *fn = g_markup_escape_text(p->name && *p->name ? p->name : MT("Attachment", "Вложение", "Вкладення"), -1), *sz = size_text((gint64)(!strcmp(p->enc, "base64") ? p->len * 57 / 78 : p->len));
            gboolean pic = g_str_has_prefix(p->type, "image/") && p->len < 14000000 && strcmp(p->type, "image/heic") && strcmp(p->type, "image/tiff");
            if (pic) g_string_append_printf(o, "<img src=\"macmail://part/%ld/%d\" style=\"max-width:100%%;margin-top:14px;border-radius:4px;display:block\" data-do=\"file %ld %d\">", (long)id, p->idx, (long)id, p->idx);
            else g_string_append_printf(f, "<div data-do=\"file %ld %d\" title=\"%s\">%s<span class=\"fn\">%s<small>%s</small></span></div>", (long)id, p->idx, fn, g_str_has_prefix(p->type, "image/") ? spic : sdoc, fn, sz);
            g_free(fn); g_free(sz);
        }
        if (f->len) g_string_append_printf(o, "<div class=\"f\">%s</div>", f->str);
        g_string_append(o, "</div>");
        g_string_free(f, TRUE);
        mm_free(m);
        sqlite3_finalize(q);
        g_free(in); g_free(n); g_free(a); g_free(s); g_free(to); g_free(cc); g_free(dt); g_free(pre); g_free(box); g_free(acn); g_free(doc); g_free(edoc);
    }
    g_string_append_printf(o, "<script nonce=\"%s\">%s</script></body></html>", nonce, PAGE_JS);
    g_free(sfold); g_free(sclip); g_free(sflag); g_free(sreply); g_free(sall); g_free(sfwd); g_free(strash); g_free(sdoc); g_free(spic); g_free(star); g_free(starf); g_free(acc); g_free(nonce);
    return g_string_free(o, FALSE);
}
#endif
