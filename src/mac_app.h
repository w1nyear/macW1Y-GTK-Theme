/* SPDX-License-Identifier: GPL-3.0-or-later */
/* mac_app.h — what the Tahoe-style programs share: window, toolbar, symbols, sheets */
#ifndef MAC_APP_H
#define MAC_APP_H
#include <adwaita.h>
#include <gtk/gtk.h>
#include <math.h>
#include <string.h>
#include "mac_i18n.h"
#include "mac_tahoe_segments.h"

static inline const char *MT(const char *en, const char *ru, const char *uk) {
    static int lang = -1;
    if (lang < 0) {
        const char *l = mac_get_locale();
        lang = !strcmp(l, "uk") ? 2 : !strcmp(l, "ru") ? 1 : 0;
    }
    return lang == 2 ? uk : lang == 1 ? ru : en;
}

/* 1 «файл», 2 «файла», 5 «файлов» */
static inline const char *mac_plural(guint n, const char *one, const char *few, const char *many) {
    if (!strcmp(MT("e", "r", "u"), "e")) return n == 1 ? one : many;
    guint d = n % 10, h = n % 100;
    if (d == 1 && h != 11) return one;
    if (d >= 2 && d <= 4 && (h < 12 || h > 14)) return few;
    return many;
}

/* ---- Symbols: thin rounded outlines on a 20 pt grid, in the colour of the text ---- */
typedef enum {
    G_XCIRCLE, G_INFO, G_MORE, G_CHEVDOWN, G_CHEVRIGHT, G_CHEVLEFT, G_FOLDER, G_FOLDER_PLUS, G_SIDEBAR, G_COMPOSE, G_CHECKLIST,
    G_TABLE, G_CLIP, G_MARKUP, G_SHARED, G_SHARE, G_SEARCH, G_PLUS, G_PLAY, G_PAUSE, G_BELL, G_ALARM,
    G_LASSO, G_PEN, G_SHAPES, G_TEXTBOX, G_SIGNATURE, G_PEOPLE, G_TRASH, G_UPDOWN, G_PIN, G_CHECK, G_ARROWCIRCLE,
    G_CLOSE, G_ERASER, G_MARKER, G_PENCIL, G_CRAYON, G_FOUNTAIN, G_REED, G_BRUSH, G_MONOLINE,
    G_BACKSPACE, G_CALC, G_OPS, G_CHIP, G_MATHNOTE, G_PLUSMINUS, G_SWAP,
} MacGlyph;

static inline void mg_round(cairo_t *c, double x, double y, double w, double h, double r) {
    cairo_new_sub_path(c);
    cairo_arc(c, x + w - r, y + r, r, -G_PI_2, 0);
    cairo_arc(c, x + w - r, y + h - r, r, 0, G_PI_2);
    cairo_arc(c, x + r, y + h - r, r, G_PI_2, G_PI);
    cairo_arc(c, x + r, y + r, r, G_PI, 1.5 * G_PI);
    cairo_close_path(c);
}
static inline void mg_line(cairo_t *c, double x1, double y1, double x2, double y2) {
    cairo_move_to(c, x1, y1);
    cairo_line_to(c, x2, y2);
}
static inline void mg_ring(cairo_t *c, double x, double y, double r) {
    cairo_new_sub_path(c);
    cairo_arc(c, x, y, r, 0, 2 * G_PI);
}

static inline void mac_glyph_draw(cairo_t *c, MacGlyph g) {
    cairo_set_line_width(c, 1.45);
    cairo_set_line_cap(c, CAIRO_LINE_CAP_ROUND);
    cairo_set_line_join(c, CAIRO_LINE_JOIN_ROUND);
    switch (g) {
    case G_XCIRCLE: mg_ring(c, 10, 10, 7.6); mg_line(c, 7.3, 7.3, 12.7, 12.7); mg_line(c, 12.7, 7.3, 7.3, 12.7); break;
    case G_CLOSE: mg_line(c, 6, 6, 14, 14); mg_line(c, 14, 6, 6, 14); break;
    case G_INFO:
        mg_ring(c, 10, 10, 7.6); mg_line(c, 9, 9.2, 10.2, 9.2); mg_line(c, 10.2, 9.2, 10.2, 13.6); mg_line(c, 8.7, 13.6, 11.7, 13.6);
        cairo_stroke(c); mg_ring(c, 10, 6.5, 1); cairo_fill(c); return;
    case G_MORE:
        for (int i = -1; i < 2; i++) mg_ring(c, 10 + i * 5, 10, 1.45);
        cairo_fill(c); return;
    case G_CHEVDOWN: mg_line(c, 6.5, 8.5, 10, 12); cairo_line_to(c, 13.5, 8.5); break;
    case G_CHEVLEFT: mg_line(c, 12, 5, 7, 10); cairo_line_to(c, 12, 15); break;
    case G_CHEVRIGHT: mg_line(c, 8, 6, 12, 10); cairo_line_to(c, 8, 14); break;
    case G_UPDOWN: mg_line(c, 7, 8, 10, 5); cairo_line_to(c, 13, 8); mg_line(c, 7, 12, 10, 15); cairo_line_to(c, 13, 12); break;
    case G_FOLDER:
    case G_FOLDER_PLUS: {
        double e = g == G_FOLDER ? 0 : 3.2;
        cairo_move_to(c, 18 - e, 11.5 - e);
        if (e > 0) {
            cairo_line_to(c, 14.8, 7.6);
            cairo_curve_to(c, 14.8, 6.6, 14.2, 6, 13.2, 6);
        } else {
            cairo_line_to(c, 18, 7.4);
            cairo_curve_to(c, 18, 6.4, 17.4, 5.8, 16.4, 5.8);
        }
        cairo_line_to(c, 9.4, 5.8); cairo_line_to(c, 7.9, 4.3); cairo_line_to(c, 3.6, 4.3);
        cairo_curve_to(c, 2.6, 4.3, 2, 4.9, 2, 5.9);
        cairo_line_to(c, 2, 14.2); cairo_curve_to(c, 2, 15.2, 2.6, 15.8, 3.6, 15.8);
        if (e > 0) {
            cairo_line_to(c, 10.6, 15.8); cairo_stroke(c);
            mg_line(c, 2, 8.9, 14.8, 8.9); cairo_stroke(c);
            mg_ring(c, 15.4, 14, 3.9); cairo_fill(c);
            cairo_save(c); cairo_set_operator(c, CAIRO_OPERATOR_DEST_OUT);
            cairo_set_line_width(c, 1.3); mg_line(c, 13.4, 14, 17.4, 14); mg_line(c, 15.4, 12, 15.4, 16); cairo_stroke(c); cairo_restore(c);
            return;
        }
        cairo_line_to(c, 16.4, 15.8); cairo_curve_to(c, 17.4, 15.8, 18, 15.2, 18, 14.2); cairo_close_path(c);
        mg_line(c, 2, 8.7, 18, 8.7); break;
    }
    case G_SIDEBAR:
        mg_round(c, 1.8, 3.6, 16.4, 12.8, 2.8); mg_line(c, 7.6, 3.6, 7.6, 16.4);
        for (int i = 0; i < 3; i++) mg_line(c, 4.1, 6.6 + i * 2.1, 5.3, 6.6 + i * 2.1);
        break;
    case G_COMPOSE:
        cairo_move_to(c, 10.6, 3.8); cairo_line_to(c, 5.4, 3.8); cairo_curve_to(c, 3.8, 3.8, 2.9, 4.7, 2.9, 6.3);
        cairo_line_to(c, 2.9, 14.7); cairo_curve_to(c, 2.9, 16.3, 3.8, 17.2, 5.4, 17.2);
        cairo_line_to(c, 13.8, 17.2); cairo_curve_to(c, 15.4, 17.2, 16.3, 16.3, 16.3, 14.7); cairo_line_to(c, 16.3, 9.6);
        mg_line(c, 8, 12.2, 8.7, 9.8); cairo_line_to(c, 16.2, 2.4); cairo_line_to(c, 17.9, 4.1); cairo_line_to(c, 10.4, 11.5); cairo_close_path(c);
        break;
    case G_CHECKLIST:
        mg_ring(c, 4.2, 5.6, 2.3); mg_ring(c, 4.2, 14.2, 2.3); mg_line(c, 9.4, 5.6, 18, 5.6); mg_line(c, 9.4, 14.2, 18, 14.2);
        cairo_stroke(c); cairo_set_line_width(c, 1.1); mg_line(c, 3.2, 5.7, 4, 6.5); cairo_line_to(c, 5.3, 4.7); break;
    case G_TABLE:
        mg_round(c, 2, 4, 16, 12.4, 2.2); mg_line(c, 2, 8.1, 18, 8.1); mg_line(c, 2, 12.2, 18, 12.2); mg_line(c, 10, 4, 10, 16.4); break;
    case G_CLIP:
        cairo_move_to(c, 13.6, 7.2); cairo_line_to(c, 7.6, 13.2); cairo_curve_to(c, 6.3, 14.5, 4.3, 12.6, 5.7, 11.2);
        cairo_line_to(c, 12.2, 4.7); cairo_curve_to(c, 14.6, 2.3, 18, 5.7, 15.6, 8.1);
        cairo_line_to(c, 8.7, 15); cairo_curve_to(c, 5, 18.6, -0.2, 13.4, 3.4, 9.8); cairo_line_to(c, 9.2, 4); break;
    case G_MARKUP:
        mg_ring(c, 10, 10, 8.2); cairo_stroke(c); mg_ring(c, 10, 10, 6.5); cairo_fill(c);
        cairo_save(c); cairo_set_operator(c, CAIRO_OPERATOR_DEST_OUT); cairo_set_line_width(c, 1.2);
        mg_line(c, 7.5, 14.6, 10, 5.4); cairo_line_to(c, 12.5, 14.6); mg_line(c, 8.4, 11.6, 11.6, 11.6); cairo_stroke(c); cairo_restore(c); return;
    case G_SHARED:
        mg_ring(c, 11, 9, 7.6); cairo_stroke(c); mg_ring(c, 11, 7.4, 2.6); cairo_fill(c);
        cairo_arc(c, 11, 15.2, 4.6, G_PI * 1.05, G_PI * 1.95); cairo_close_path(c); cairo_fill(c);
        cairo_save(c); cairo_set_operator(c, CAIRO_OPERATOR_DEST_OUT); mg_ring(c, 4.6, 14, 4.8); cairo_fill(c); cairo_restore(c);
        mg_ring(c, 4.6, 14, 3.8); cairo_fill(c);
        cairo_save(c); cairo_set_operator(c, CAIRO_OPERATOR_DEST_OUT); cairo_set_line_width(c, 1.2);
        mg_line(c, 3, 14.1, 4.2, 15.4); cairo_line_to(c, 6.3, 12.6); cairo_stroke(c); cairo_restore(c); return;
    case G_SHARE:
        cairo_move_to(c, 7, 7.4); cairo_line_to(c, 5.9, 7.4); cairo_curve_to(c, 4.7, 7.4, 4.1, 8, 4.1, 9.2);
        cairo_line_to(c, 4.1, 15.6); cairo_curve_to(c, 4.1, 16.8, 4.7, 17.4, 5.9, 17.4); cairo_line_to(c, 14.1, 17.4);
        cairo_curve_to(c, 15.3, 17.4, 15.9, 16.8, 15.9, 15.6); cairo_line_to(c, 15.9, 9.2); cairo_curve_to(c, 15.9, 8, 15.3, 7.4, 14.1, 7.4); cairo_line_to(c, 13, 7.4);
        mg_line(c, 10, 11.8, 10, 2.2); mg_line(c, 7.3, 4.9, 10, 2.2); cairo_line_to(c, 12.7, 4.9); break;
    case G_SEARCH: mg_ring(c, 8.6, 8.6, 5.6); mg_line(c, 12.8, 12.8, 17, 17); break;
    case G_PLUS: mg_line(c, 10, 3.6, 10, 16.4); mg_line(c, 3.6, 10, 16.4, 10); break;
    case G_CHECK: mg_line(c, 4, 10.6, 8.2, 15); cairo_line_to(c, 16, 4.8); break;
    case G_PLAY: cairo_move_to(c, 6, 3.8); cairo_line_to(c, 16.4, 10); cairo_line_to(c, 6, 16.2); cairo_close_path(c); cairo_fill_preserve(c); break;
    case G_PAUSE: mg_round(c, 5, 3.6, 3.6, 12.8, 1); mg_round(c, 11.4, 3.6, 3.6, 12.8, 1); cairo_fill(c); return;
    case G_BELL:
        cairo_move_to(c, 3.6, 14); cairo_curve_to(c, 5.6, 12, 5.2, 10, 5.4, 8); cairo_curve_to(c, 5.8, 2.4, 14.2, 2.4, 14.6, 8);
        cairo_curve_to(c, 14.8, 10, 14.4, 12, 16.4, 14); cairo_close_path(c); cairo_fill(c); cairo_arc(c, 10, 15.4, 2, 0, G_PI); cairo_fill(c); return;
    case G_ALARM:
        mg_ring(c, 10, 11, 6.6); cairo_fill(c); cairo_set_line_width(c, 2.2);
        mg_line(c, 2.4, 6, 5.6, 3.2); mg_line(c, 17.6, 6, 14.4, 3.2); mg_line(c, 5.2, 16.6, 4, 18); mg_line(c, 14.8, 16.6, 16, 18); cairo_stroke(c);
        cairo_save(c); cairo_set_operator(c, CAIRO_OPERATOR_DEST_OUT); cairo_set_line_width(c, 1.3);
        mg_line(c, 10, 7.2, 10, 11.2); cairo_line_to(c, 7, 11.2); cairo_stroke(c); cairo_restore(c); return;
    case G_LASSO: {
        const double d[] = {2.6, 2.4};
        mg_round(c, 3, 3, 14, 14, 3); cairo_set_dash(c, d, 2, 0); cairo_stroke(c); cairo_set_dash(c, NULL, 0, 0); return;
    }
    case G_SHAPES:
        mg_round(c, 2.4, 3, 10, 9, 2.4); cairo_stroke(c);
        cairo_save(c); cairo_set_operator(c, CAIRO_OPERATOR_DEST_OUT); mg_ring(c, 12.8, 12.4, 6.2); cairo_fill(c); cairo_restore(c);
        mg_ring(c, 12.8, 12.4, 4.9); break;
    case G_TEXTBOX: {
        mg_round(c, 2, 4, 16, 12, 2.4); mg_line(c, 7.4, 13.2, 10, 6.8); cairo_line_to(c, 12.6, 13.2); mg_line(c, 8.3, 11.2, 11.7, 11.2); break;
    }
    case G_SIGNATURE:
        cairo_set_line_width(c, 1.2);
        mg_line(c, 1, 9.6, 3.4, 12); mg_line(c, 3.4, 9.6, 1, 12);
        cairo_move_to(c, 4.6, 12.6); cairo_curve_to(c, 8, 9, 10, 4, 8.4, 3.8); cairo_curve_to(c, 6.6, 3.8, 6.6, 12.6, 8.4, 12.2);
        cairo_curve_to(c, 10, 12, 10.4, 8.6, 11.4, 8.8); cairo_curve_to(c, 12.4, 9, 10.8, 12.2, 12.2, 12.2);
        cairo_curve_to(c, 13.4, 12.2, 13.8, 9, 14.8, 9); cairo_curve_to(c, 15.8, 9, 14.6, 12, 16, 12); cairo_curve_to(c, 17, 12, 18, 11, 19, 10);
        mg_line(c, 1, 15.6, 19, 15.6); break;
    case G_PEOPLE:
        for (int i = 0; i < 2; i++) {
            double x = i ? 14 : 6.4;
            mg_ring(c, x, 6.6, i ? 2.2 : 2.6); cairo_fill(c);
            cairo_arc(c, x, 15.2, i ? 3.9 : 4.8, G_PI, 2 * G_PI); cairo_close_path(c); cairo_fill(c);
        }
        return;
    case G_TRASH:
        mg_line(c, 3.6, 5.2, 16.4, 5.2); mg_line(c, 8, 5, 8.2, 3); cairo_line_to(c, 11.8, 3); cairo_line_to(c, 12, 5);
        mg_line(c, 5, 5.2, 5.8, 16); cairo_curve_to(c, 5.9, 17, 6.4, 17.4, 7.4, 17.4); cairo_line_to(c, 12.6, 17.4);
        cairo_curve_to(c, 13.6, 17.4, 14.1, 17, 14.2, 16); cairo_line_to(c, 15, 5.2); mg_line(c, 8.2, 8, 8.4, 14.6); mg_line(c, 11.8, 8, 11.6, 14.6); break;
    case G_PIN: mg_line(c, 7, 3, 13, 3); mg_line(c, 8, 3, 7.6, 8.4); cairo_line_to(c, 5.4, 11.4); cairo_line_to(c, 14.6, 11.4); cairo_line_to(c, 12.4, 8.4); cairo_line_to(c, 12, 3); mg_line(c, 10, 11.4, 10, 17.4); break;
    case G_ARROWCIRCLE:
        mg_ring(c, 10, 10, 8); cairo_fill(c); cairo_save(c); cairo_set_operator(c, CAIRO_OPERATOR_DEST_OUT); cairo_set_line_width(c, 1.8);
        mg_line(c, 6, 10, 13.6, 10); mg_line(c, 10.6, 6.8, 13.8, 10); cairo_line_to(c, 10.6, 13.2); cairo_stroke(c); cairo_restore(c); return;
    case G_BACKSPACE:
        cairo_move_to(c, 6.6, 4.4); cairo_line_to(c, 16, 4.4); cairo_curve_to(c, 17.4, 4.4, 18.2, 5.2, 18.2, 6.6); cairo_line_to(c, 18.2, 13.4);
        cairo_curve_to(c, 18.2, 14.8, 17.4, 15.6, 16, 15.6); cairo_line_to(c, 6.6, 15.6); cairo_line_to(c, 1.8, 10.6); cairo_curve_to(c, 1.4, 10.2, 1.4, 9.8, 1.8, 9.4); cairo_close_path(c);
        mg_line(c, 9, 7.4, 14.2, 12.6); mg_line(c, 14.2, 7.4, 9, 12.6); break;
    case G_CALC:
        mg_round(c, 4.4, 2.2, 11.2, 15.6, 2.2); cairo_stroke(c); mg_round(c, 6.4, 4.4, 7.2, 2.6, .6); cairo_fill(c);
        for (int i = 0; i < 9; i++) { mg_ring(c, 7.2 + i % 3 * 2.8, 9.4 + i / 3 * 2.7, .85); cairo_fill(c); }
        return;
    case G_OPS:
        cairo_set_line_width(c, 1.3); mg_line(c, 3, 6, 8, 6); mg_line(c, 5.5, 3.5, 5.5, 8.5); mg_line(c, 12, 6, 17, 6);
        mg_line(c, 3.7, 12.2, 7.3, 15.8); mg_line(c, 7.3, 12.2, 3.7, 15.8); mg_line(c, 12, 14, 17, 14); cairo_stroke(c);
        mg_ring(c, 14.5, 11.8, .8); cairo_fill(c); mg_ring(c, 14.5, 16.2, .8); cairo_fill(c); return;
    case G_CHIP:
        cairo_set_line_width(c, 1.2); mg_round(c, 4.6, 4.6, 10.8, 10.8, 1.8); cairo_new_sub_path(c); mg_round(c, 7.6, 7.6, 4.8, 4.8, .8);
        for (int i = 0; i < 3; i++) { double q = 7.3 + i * 2.7; mg_line(c, q, 2.4, q, 4.6); mg_line(c, q, 15.4, q, 17.6); mg_line(c, 2.4, q, 4.6, q); mg_line(c, 15.4, q, 17.6, q); }
        break;
    case G_MATHNOTE:
        cairo_set_line_width(c, 1.25); mg_line(c, 2.5, 10, 17.5, 10); mg_line(c, 13.5, 2.5, 6.5, 17.5); mg_line(c, 3.4, 4, 5.4, 6.6); mg_line(c, 7.4, 4, 4.4, 8);
        mg_line(c, 12.6, 12.6, 16, 16.4); mg_line(c, 16, 12.6, 12.6, 16.4); break;
    case G_PLUSMINUS:
        cairo_set_line_width(c, 1.15); mg_line(c, 2.6, 6.2, 7.6, 6.2); mg_line(c, 5.1, 3.7, 5.1, 8.7); mg_line(c, 13, 3.4, 7, 16.6); mg_line(c, 12.4, 14, 17.4, 14); break;
    case G_SWAP:
        mg_line(c, 6.6, 16, 6.6, 4); mg_line(c, 3.6, 7, 6.6, 4); cairo_line_to(c, 9.6, 7); mg_line(c, 13.4, 4, 13.4, 16); mg_line(c, 10.4, 13, 13.4, 16); cairo_line_to(c, 16.4, 13); break;
    default: { /* drawing tools: a nib of its own shape over the holder */
        static const double tip[][3] = { /* half width, height, flat */
            [G_PEN - G_PEN] = {2.2, 6, 0}, [G_ERASER - G_PEN] = {3.4, 5, 1}, [G_MARKER - G_PEN] = {2.6, 5, .8}, [G_PENCIL - G_PEN] = {2.4, 6, .1},
            [G_CRAYON - G_PEN] = {2.6, 4, .45}, [G_FOUNTAIN - G_PEN] = {2.8, 7, 0}, [G_REED - G_PEN] = {2.4, 5, .9}, [G_BRUSH - G_PEN] = {2.2, 7, 0}, [G_MONOLINE - G_PEN] = {2.2, 5, .35},
        };
        const double *t = tip[g - G_PEN];
        double w = t[0] + .6, y = 3 + t[1];
        cairo_move_to(c, 10 - w * t[2], 3); cairo_line_to(c, 10 + w * t[2], 3); cairo_line_to(c, 10 + w, y); cairo_line_to(c, 10 + w, 17);
        cairo_line_to(c, 10 - w, 17); cairo_line_to(c, 10 - w, y); cairo_close_path(c);
        if (g == G_CRAYON || g == G_BRUSH || g == G_ERASER) cairo_fill_preserve(c);
        else mg_line(c, 10 - w, y + 1.4, 10 + w, y + 1.4);
        break;
    }
    }
    cairo_stroke(c);
}

static inline void mac_glyph_cb(GtkDrawingArea *a, cairo_t *c, int w, int h, gpointer d) {
    GdkRGBA col;
    gtk_widget_get_color(GTK_WIDGET(a), &col);
    cairo_push_group(c);
    cairo_translate(c, (w - MIN(w, h)) / 2.0, (h - MIN(w, h)) / 2.0);
    cairo_scale(c, MIN(w, h) / 20.0, MIN(w, h) / 20.0);
    cairo_set_source_rgb(c, col.red, col.green, col.blue);
    mac_glyph_draw(c, GPOINTER_TO_INT(d));
    cairo_pop_group_to_source(c);
    cairo_paint_with_alpha(c, col.alpha);
}

static inline GtkWidget *mac_glyph(MacGlyph g, int size) {
    GtkWidget *a = gtk_drawing_area_new();
    gtk_widget_set_size_request(a, size, size);
    gtk_widget_set_halign(a, GTK_ALIGN_CENTER);
    gtk_widget_set_valign(a, GTK_ALIGN_CENTER);
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(a), mac_glyph_cb, GINT_TO_POINTER(g), NULL);
    return a;
}
static inline void mac_glyph_set(GtkWidget *a, MacGlyph g) {
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(a), mac_glyph_cb, GINT_TO_POINTER(g), NULL);
    gtk_widget_queue_draw(a);
}

/* ---- Widgets ---- */
static inline GtkWidget *mac_label(const char *text, const char *css, double xalign) {
    GtkWidget *l = gtk_label_new(text);
    gtk_label_set_xalign(GTK_LABEL(l), xalign);
    if (css) gtk_widget_add_css_class(l, css);
    return l;
}
static inline GtkWidget *mac_vbox(const char *css) {
    GtkWidget *b = gtk_box_new(GTK_ORIENTATION_VERTICAL, 0);
    if (css) gtk_widget_add_css_class(b, css);
    return b;
}
static inline GtkWidget *mac_hbox(const char *css) {
    GtkWidget *b = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
    if (css) gtk_widget_add_css_class(b, css);
    return b;
}
static inline GtkWidget *mac_spacer(void) {
    GtkWidget *s = mac_hbox(NULL);
    gtk_widget_set_hexpand(s, TRUE);
    return s;
}
static inline GtkWidget *mac_button(const char *label, const char *css, GCallback cb, gpointer data) {
    GtkWidget *b = gtk_button_new_with_label(label);
    gtk_widget_add_css_class(b, "ma-btn");
    if (css) gtk_widget_add_css_class(b, css);
    if (cb) g_signal_connect(b, "clicked", cb, data);
    return b;
}
/* A button of a toolbar capsule */
static inline GtkWidget *mac_tool(MacGlyph g, const char *tip, GCallback cb, gpointer data) {
    GtkWidget *b = gtk_button_new();
    gtk_button_set_child(GTK_BUTTON(b), mac_glyph(g, 20));
    gtk_widget_add_css_class(b, "ma-tool");
    gtk_widget_set_tooltip_text(b, tip);
    gtk_accessible_update_property(GTK_ACCESSIBLE(b), GTK_ACCESSIBLE_PROPERTY_LABEL, tip, -1);
    if (cb) g_signal_connect(b, "clicked", cb, data);
    return b;
}
static inline GtkWidget *mac_capsule(GtkWidget *first, ...) {
    GtkWidget *b = mac_hbox("ma-capsule");
    gtk_widget_set_valign(b, GTK_ALIGN_CENTER);
    va_list ap;
    va_start(ap, first);
    for (GtkWidget *w = first; w; w = va_arg(ap, GtkWidget *)) gtk_box_append(GTK_BOX(b), w);
    va_end(ap);
    return b;
}
static inline GtkWidget *mac_traffic(void) {
    GtkWidget *w = gtk_window_controls_new(GTK_PACK_START);
    gtk_window_controls_set_decoration_layout(GTK_WINDOW_CONTROLS(w), "close,minimize,maximize:");
    gtk_widget_set_valign(w, GTK_ALIGN_CENTER);
    return w;
}
/* Capsule of names of which one is chosen; cb(GtkToggleButton*, data), index in "idx" */
static inline GtkWidget *mac_segments(const char **names, int n, int active, GCallback toggled, gpointer data) {
    GtkWidget *b = mac_hbox("ma-capsule"), *first = NULL;
    gtk_widget_add_css_class(b, "ma-seg");
    gtk_widget_set_valign(b, GTK_ALIGN_CENTER);
    for (int i = 0; i < n; i++) {
        GtkWidget *t = gtk_toggle_button_new_with_label(names[i]);
        g_object_set_data(G_OBJECT(t), "idx", GINT_TO_POINTER(i));
        if (first) gtk_toggle_button_set_group(GTK_TOGGLE_BUTTON(t), GTK_TOGGLE_BUTTON(first));
        else first = t;
        gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(t), i == active);
        g_signal_connect(t, "toggled", toggled, data);
        gtk_box_append(GTK_BOX(b), t);
    }
    install_mac_tahoe_segments_hooks();
    mac_seg_attach(b);
    return b;
}

/* ---- Menu made of plain rows ---- */
static inline GtkWidget *mac_menu(GtkWidget *parent) {
    GtkWidget *p = gtk_popover_new();
    gtk_popover_set_has_arrow(GTK_POPOVER(p), FALSE);
    gtk_widget_add_css_class(p, "ma-menu");
    gtk_popover_set_child(GTK_POPOVER(p), mac_vbox(NULL));
    gtk_widget_set_parent(p, parent);
    g_signal_connect(p, "closed", G_CALLBACK(gtk_widget_unparent), NULL);
    return p;
}
static inline void mac_menu_close(GtkWidget *b, gpointer d G_GNUC_UNUSED) {
    GtkWidget *p = gtk_widget_get_ancestor(b, GTK_TYPE_POPOVER);
    if (p) gtk_popover_popdown(GTK_POPOVER(p));
}
static inline GtkWidget *mac_menu_add(GtkWidget *menu, const char *text, gboolean checked, GCallback cb, gpointer data) {
    GtkWidget *b = gtk_button_new(), *row = mac_hbox(NULL), *mark = mac_glyph(G_CHECK, 12);
    gtk_widget_set_opacity(mark, checked ? 1 : 0);
    gtk_box_set_spacing(GTK_BOX(row), 6);
    gtk_box_append(GTK_BOX(row), mark);
    gtk_box_append(GTK_BOX(row), mac_label(text, NULL, 0));
    gtk_button_set_child(GTK_BUTTON(b), row);
    gtk_widget_add_css_class(b, "ma-item");
    gtk_box_append(GTK_BOX(gtk_popover_get_child(GTK_POPOVER(menu))), b);
    if (cb) g_signal_connect(b, "clicked", cb, data);
    g_signal_connect_after(b, "clicked", G_CALLBACK(mac_menu_close), NULL);
    return b;
}
static inline void mac_menu_sep(GtkWidget *menu) {
    gtk_box_append(GTK_BOX(gtk_popover_get_child(GTK_POPOVER(menu))), gtk_separator_new(GTK_ORIENTATION_HORIZONTAL));
}

/* ---- Sheets over the dimmed window ---- */
static inline gboolean mac_sheet_remove_cb(gpointer data) {
    GtkWidget *layer = GTK_WIDGET(data);
    GtkWidget *ov = gtk_widget_get_parent(layer);
    if (ov && GTK_IS_OVERLAY(ov))
        gtk_overlay_remove_overlay(GTK_OVERLAY(ov), layer);
    g_object_unref(layer);
    return G_SOURCE_REMOVE;
}
static inline gboolean mac_sheet_open_tick(GtkWidget *scrim, GdkFrameClock *c G_GNUC_UNUSED, gpointer d G_GNUC_UNUSED) {
    if (!g_object_get_data(G_OBJECT(scrim), "ma-closing"))
        gtk_widget_add_css_class(scrim, "open");
    return G_SOURCE_REMOVE;
}
static inline void mac_sheet_close(GtkWidget *any) {
    GtkWidget *layer = gtk_widget_has_css_class(any, "ma-scrim") ? any : NULL;
    for (GtkWidget *w = any; w && !layer; w = gtk_widget_get_parent(w))
        if (gtk_widget_has_css_class(w, "ma-scrim")) layer = w;
    GtkWidget *ov = layer ? gtk_widget_get_parent(layer) : NULL;
    if (!ov || g_object_get_data(G_OBJECT(layer), "ma-closing")) return;
    g_object_set_data(G_OBJECT(layer), "ma-closing", GINT_TO_POINTER(1));
    gtk_widget_set_sensitive(gtk_overlay_get_child(GTK_OVERLAY(ov)), TRUE);
    gtk_widget_set_can_target(layer, FALSE);
    gtk_widget_remove_css_class(layer, "open");
    g_timeout_add(200, mac_sheet_remove_cb, g_object_ref(layer));
}
static inline gboolean mac_sheet_key(GtkEventControllerKey *k, guint key, guint code G_GNUC_UNUSED, GdkModifierType st G_GNUC_UNUSED, gpointer d G_GNUC_UNUSED) {
    if (key != GDK_KEY_Escape) return FALSE;
    mac_sheet_close(gtk_event_controller_get_widget(GTK_EVENT_CONTROLLER(k)));
    return TRUE;
}
static inline GtkWidget *mac_sheet(GtkWidget *win, GtkWidget *content, const char *css) {
    GtkWidget *ov = g_object_get_data(G_OBJECT(win), "ma-overlay"), *scrim = mac_vbox("ma-scrim"), *card = mac_vbox("ma-sheet");
    if (css) gtk_widget_add_css_class(card, css);
    gtk_widget_set_halign(card, GTK_ALIGN_CENTER);
    gtk_widget_set_valign(card, GTK_ALIGN_CENTER);
    gtk_widget_set_vexpand(card, TRUE);
    gtk_box_append(GTK_BOX(card), content);
    gtk_box_append(GTK_BOX(scrim), card);
    gtk_widget_set_sensitive(gtk_overlay_get_child(GTK_OVERLAY(ov)), FALSE);
    gtk_overlay_add_overlay(GTK_OVERLAY(ov), scrim);
    gtk_widget_add_tick_callback(scrim, mac_sheet_open_tick, NULL, NULL);
    GtkEventController *k = gtk_event_controller_key_new();
    gtk_event_controller_set_propagation_phase(k, GTK_PHASE_CAPTURE);
    g_signal_connect(k, "key-pressed", G_CALLBACK(mac_sheet_key), NULL);
    gtk_widget_add_controller(scrim, k);
    return scrim;
}
typedef void (*MacAnswer)(int answer, gpointer data);
typedef struct { MacAnswer cb; gpointer data; } MacAlert;
static inline void mac_alert_clicked(GtkWidget *b, gpointer u) {
    MacAlert a = *(MacAlert *)u;
    int i = GPOINTER_TO_INT(g_object_get_data(G_OBJECT(b), "idx"));
    mac_sheet_close(b);
    if (a.cb) a.cb(i, a.data);
}
/* buttons: from the top, the first one is the default; the last answer is Cancel */
static inline void mac_alert(GtkWidget *win, const char *title, const char *text, const char **buttons, MacAnswer cb, gpointer data) {
    GtkWidget *box = mac_vbox("ma-alert"), *t = mac_label(title, "ma-alert-title", 0), *b = mac_label(text, "ma-alert-text", 0);
    gtk_label_set_wrap(GTK_LABEL(t), TRUE);
    gtk_label_set_wrap(GTK_LABEL(b), TRUE);
    gtk_label_set_max_width_chars(GTK_LABEL(t), 26);
    gtk_label_set_max_width_chars(GTK_LABEL(b), 28);
    gtk_box_append(GTK_BOX(box), t);
    gtk_box_append(GTK_BOX(box), b);
    MacAlert *a = g_new(MacAlert, 1);
    *a = (MacAlert){cb, data};
    g_object_set_data_full(G_OBJECT(box), "alert", a, g_free);
    GtkWidget *def = NULL;
    for (int i = 0; buttons[i]; i++) {
        GtkWidget *w = mac_button(buttons[i], i ? "ma-wide" : "ma-default", G_CALLBACK(mac_alert_clicked), a);
        gtk_widget_add_css_class(w, "ma-wide");
        g_object_set_data(G_OBJECT(w), "idx", GINT_TO_POINTER(i));
        gtk_box_append(GTK_BOX(box), w);
        if (!i) def = w;
    }
    mac_sheet(win, box, "ma-sheet-alert");
    gtk_widget_grab_focus(def);
}

/* ---- Window ---- */
static const char *MAC_APP_CSS =
    "window.ma-win .ma-content { background-color: @window_bg_color; color: @window_fg_color; }\n"
    "window.ma-win .ma-bar { padding: 8px 10px; min-height: 36px; }\n"
    "window.ma-win .ma-title { font-size: 13px; font-weight: 700; }\n"
    "window.ma-win .ma-sub { font-size: 11px; color: alpha(currentColor, .55); }\n"
    "window.ma-win .ma-capsule { min-height: 34px; border-radius: 999px; padding: 0 1px; background-color: alpha(@window_fg_color, .07);"
    " box-shadow: inset 0 0 0 .5px alpha(@window_fg_color, .13), inset 0 1px 0 alpha(white, .07); }\n"
    "window.ma-win button.ma-tool, window.ma-win .ma-seg > button { min-height: 28px; min-width: 32px; padding: 0 3px; margin: 3px 2px; border: none; box-shadow: none;"
    " border-radius: 999px; background: none; color: alpha(@window_fg_color, .88); font-size: 13px; font-weight: 500; outline: none; }\n"
    "window.ma-win .ma-seg > button { padding: 0 14px; }\n"
    "window.ma-win button.ma-tool:hover, window.ma-win .ma-seg > button:hover { background-color: alpha(@window_fg_color, .07); }\n"
    "window.ma-win button.ma-tool:active, window.ma-win button.ma-tool.on, window.ma-win .ma-seg > button:checked { background-color: alpha(@window_fg_color, .13); }\n"
    "window.ma-win button.ma-tool:disabled { color: alpha(@window_fg_color, .28); }\n"
    "window.ma-win entry.ma-search { min-height: 34px; border-radius: 999px; padding: 0 11px; border: none; outline: none; font-size: 13px;"
    " background-color: alpha(@window_fg_color, .07); box-shadow: inset 0 0 0 .5px alpha(@window_fg_color, .13); }\n"
    "window.ma-win entry.ma-search:focus-within { box-shadow: 0 0 0 3px alpha(@accent_bg_color, .55); }\n"
    "window.ma-win button.ma-btn, .ma-sheet button.ma-btn { min-height: 22px; padding: 1px 14px; border: none; border-radius: 7px; font-size: 13px; font-weight: 500;"
    " background-image: none; background-color: alpha(@window_fg_color, .11); color: @window_fg_color; box-shadow: none; }\n"
    "window.ma-win button.ma-btn:hover { background-color: alpha(@window_fg_color, .16); }\n"
    "window.ma-win button.ma-btn.ma-default { background-color: @accent_bg_color; color: @accent_fg_color; }\n"
    "window.ma-win button.ma-btn.ma-wide { min-height: 28px; border-radius: 999px; margin-top: 6px; }\n"
    "window.ma-win .ma-scrim { background-color: rgba(0,0,0,.28); opacity: 0; transition: opacity 180ms cubic-bezier(0.22, 1, 0.36, 1); }\n"
    "window.ma-win .ma-scrim.open { opacity: 1; }\n"
    "window.ma-win .ma-sheet { background-color: mix(@window_bg_color, @window_fg_color, .06); color: @window_fg_color; border-radius: 16px;"
    " box-shadow: inset 0 0 0 1px alpha(@window_fg_color, .1), 0 18px 50px rgba(0,0,0,.45);"
    " opacity: 0; transform: translateY(-10px) scale(0.92);"
    " transition: opacity 180ms cubic-bezier(0.22, 1, 0.36, 1), transform 240ms cubic-bezier(0.2, 1.18, 0.32, 1); }\n"
    "window.ma-win .ma-scrim.open .ma-sheet { opacity: 1; transform: none; }\n"
    "window.ma-win .ma-sheet-alert { border-radius: 26px; }\n"
    "window.ma-win .ma-alert { padding: 20px 16px 16px; min-width: 228px; }\n"
    "window.ma-win .ma-alert-title { font-size: 13px; font-weight: 700; margin: 0 6px 10px; }\n"
    "window.ma-win .ma-alert-text { font-size: 13px; margin: 0 6px 12px; }\n"
    "popover.ma-menu > contents { padding: 5px; border-radius: 12px; }\n"
    "popover.ma-menu button.ma-item { min-height: 22px; padding: 0 12px 0 6px; border: none; border-radius: 6px; background: none; box-shadow: none; font-size: 13px; font-weight: 400; }\n"
    "popover.ma-menu button.ma-item:focus-visible { outline: none; background-color: alpha(currentColor, .1); }\n"
    "popover.ma-menu button.ma-item:hover { background-color: @accent_bg_color; color: @accent_fg_color; }\n"
    "popover.ma-menu separator { margin: 5px 10px; min-height: 1px; background-color: alpha(currentColor, .14); }\n"
    "window.ma-win .mac-du-sidebar { background: none; }\n";

/* mac-tahoe-look writes the accent of the system to macw1y-user.css. GTK reads that file
 * only at start, so an open window watches it to change colour at once. */
static GdkRGBA mac_accent = {.208, .475, .969, 1}; /* the same colour for what is drawn by hand */
static void (*mac_accent_changed)(void);
static void accent_read(GtkCssProvider *p) {
    char *f = g_build_filename(g_get_user_config_dir(), "gtk-4.0", "macw1y-user.css", NULL), *t = NULL;
    if (g_file_get_contents(f, &t, NULL, NULL)) {
        GString *def = g_string_new(NULL), *var = g_string_new(":root {\n");
        char **l = g_strsplit(t, "\n", -1);
        for (int i = 0; l[i]; i++) {
            if (g_str_has_prefix(l[i], "@define-color accent_bg_color ")) {
                char *c = g_strdup(l[i] + strlen("@define-color accent_bg_color "));
                GdkRGBA got;
                c[strcspn(c, ";")] = 0;
                if (gdk_rgba_parse(&got, g_strstrip(c))) mac_accent = got;
                g_free(c);
            }
            if (g_str_has_prefix(l[i], "@define-color accent_")) g_string_append_printf(def, "%s\n", l[i]);
            else if (g_str_has_prefix(l[i], "  --accent-")) g_string_append_printf(var, "%s\n", l[i]);
        }
        if (def->len) {
            g_string_append_printf(def, "%s}\n", var->str);
            gtk_css_provider_load_from_string(p, def->str);
            if (mac_accent_changed) mac_accent_changed();
        }
        g_strfreev(l); g_string_free(def, TRUE); g_string_free(var, TRUE);
    }
    g_free(t); g_free(f);
}
static void accent_changed(GFileMonitor *m G_GNUC_UNUSED, GFile *a G_GNUC_UNUSED, GFile *b G_GNUC_UNUSED, GFileMonitorEvent e, gpointer p) {
    if (e != G_FILE_MONITOR_EVENT_DELETED && e != G_FILE_MONITOR_EVENT_CHANGED) accent_read(p);
}
static void accent_follow(void) {
    GtkCssProvider *p = gtk_css_provider_new();
    char *path = g_build_filename(g_get_user_config_dir(), "gtk-4.0", "macw1y-user.css", NULL);
    GFile *f = g_file_new_for_path(path);
    GFileMonitor *m = g_file_monitor_file(f, G_FILE_MONITOR_WATCH_MOVES, NULL, NULL); /* lives as long as the program */
    if (m) g_signal_connect(m, "changed", G_CALLBACK(accent_changed), p);
    accent_read(p);
    gtk_style_context_add_provider_for_display(gdk_display_get_default(), GTK_STYLE_PROVIDER(p), GTK_STYLE_PROVIDER_PRIORITY_USER + 2);
    g_object_unref(f); g_free(path);
}
static inline void mac_css(const char *css) {
    accent_follow();
    GtkCssProvider *p = gtk_css_provider_new();
    gtk_css_provider_load_from_string(p, css);
    gtk_style_context_add_provider_for_display(gdk_display_get_default(), GTK_STYLE_PROVIDER(p), GTK_STYLE_PROVIDER_PRIORITY_USER + 3);
    g_object_unref(p);
}

/* The content goes into the overlay stored as "ma-overlay" */
static inline GtkWidget *mac_window(GtkApplication *app, const char *title, int w, int h, const char *css) {
    static gboolean loaded = FALSE;
    if (!loaded) mac_css(MAC_APP_CSS);
    loaded = TRUE;
    GtkWidget *win = adw_application_window_new(app), *ov = gtk_overlay_new();
    gtk_window_set_title(GTK_WINDOW(win), title);
    gtk_window_set_default_size(GTK_WINDOW(win), w, h);
    gtk_widget_add_css_class(win, "ma-win");
    if (css) gtk_widget_add_css_class(win, css);
    adw_application_window_set_content(ADW_APPLICATION_WINDOW(win), ov);
    g_object_set_data(G_OBJECT(win), "ma-overlay", ov);
    return win;
}
static inline void mac_window_content(GtkWidget *win, GtkWidget *child) {
    gtk_overlay_set_child(GTK_OVERLAY(g_object_get_data(G_OBJECT(win), "ma-overlay")), child);
}
static inline GtkWidget *mac_drag(GtkWidget *bar) {
    GtkWidget *h = gtk_window_handle_new();
    gtk_window_handle_set_child(GTK_WINDOW_HANDLE(h), bar);
    return h;
}
#endif
