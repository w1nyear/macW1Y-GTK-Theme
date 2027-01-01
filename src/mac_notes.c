/* SPDX-License-Identifier: GPL-3.0-or-later */
/* mac-notes — Notes of macOS Tahoe: folders, rich text, checklists, tables, attachments, drawing */
#include <json-glib/json-glib.h>
#include <stdlib.h>
#include <langinfo.h>
#include "mac_app.h"
#include "mac_math.h"
#include "mac_ink.h"

/* ---- Notes ---- */
enum { T_PEN, T_MONO, T_MARKER, T_PENCIL, T_CRAYON, T_FOUNTAIN, T_REED, T_BRUSH, T_ERASER, T_SHAPE, T_TEXT, T_LASSO };
typedef struct { float x, y, p; } Pt;
typedef struct { int tool, kind; double w; GdkRGBA c; GArray *pts; char *text; gboolean sel; } Stroke;
typedef struct { char *text; JsonArray *spans, *objs; GPtrArray *strokes; char *folder; gint64 made, changed, deleted; gboolean pinned, shared; } Note;

static struct {
    GtkApplication *app;
    GtkWidget *win, *side, *folders, *list, *lt_title, *lt_sub, *lt_traffic, *lt_toggle, *view, *layer, *stamp, *tools, *bar, *search, *found, *empty, *tool_btn, *tool_icon, *dot, *over;
    GtkWidget *aa, *lock[8];
    GtkTextBuffer *buf;
    GtkTextTag *tag[16];
    GPtrArray *notes, *dirs; /* Note, char* */
    Note *cur;
    char *folder;            /* NULL: shared; "\1": recently deleted */
    char *query;
    int fmt, para;           /* what is typed next */
    gboolean loading, dirty, markup, filling;
    guint save_id, sort;
    int tool, shape, lasso_move;
    double width;
    GdkRGBA color;
    Stroke *draw;
    double lx, ly, ox, oy;
    GPtrArray *sign;
    int math;                /* how answers come: MR_… */
    gboolean want_math;
} S;
#define TRASH "\1"
#define MATH "\2" /* the folder Calculator opens */

enum { B_BOLD, B_ITALIC, B_UNDER, B_STRIKE, P_TITLE, P_HEAD, P_SUB, P_MONO, P_QUOTE, X_LINK, X_DONE, X_ANS, X_FIND, N_TAGS };
static const char *TAGS[N_TAGS] = {"bold", "italic", "underline", "strike", "title", "heading", "subheading", "mono", "quote", "link", "done", "answer", "find"};
#define IS_PARA(i) ((i) >= P_TITLE && (i) <= P_QUOTE)

static const char *main_dir(void) { return MT("Notes", "Заметки", "Нотатки"); }
static const char *dir_name(const char *d) { return !*d ? main_dir() : !strcmp(d, MATH) ? MT("Math Notes", "Математические заметки", "Математичні нотатки") : d; }
static void fill_list(void);
static void fill_folders(void);
static void open_note(Note *n);
static void changed(void);

static void stroke_free(gpointer p) { Stroke *s = p; g_array_unref(s->pts); g_free(s->text); g_free(s); }
static Stroke *stroke_new(int tool, double w, GdkRGBA c) {
    Stroke *s = g_new0(Stroke, 1);
    s->tool = tool; s->w = w; s->c = c;
    s->pts = g_array_new(FALSE, FALSE, sizeof(Pt));
    return s;
}
static void note_free(gpointer p) {
    Note *n = p;
    g_free(n->text); g_free(n->folder);
    if (n->spans) json_array_unref(n->spans);
    if (n->objs) json_array_unref(n->objs);
    g_ptr_array_unref(n->strokes);
    g_free(n);
}
static Note *note_new(const char *folder) {
    Note *n = g_new0(Note, 1);
    n->text = g_strdup("");
    n->folder = g_strdup(folder);
    n->made = n->changed = g_get_real_time() / G_USEC_PER_SEC;
    n->spans = json_array_new(); n->objs = json_array_new();
    n->strokes = g_ptr_array_new_with_free_func(stroke_free);
    return n;
}
static char *data_path(const char *f) { return g_build_filename(g_get_user_data_dir(), "mac-notes", f, NULL); }

/* The text without marks of attached objects */
static char *plain(const char *t) {
    GString *o = g_string_new(NULL);
    for (const char *p = t; *p; p = g_utf8_next_char(p)) if (g_utf8_get_char(p) != 0xFFFC) g_string_append_unichar(o, g_utf8_get_char(p));
    return g_string_free(o, FALSE);
}
static void note_lines(Note *n, char **title, char **rest) {
    char *p = plain(n->text), **l = g_strsplit(p, "\n", 40);
    *title = *rest = NULL;
    for (int i = 0; l[i] && !*rest; i++) {
        char *s = g_strstrip(l[i]);
        if (!*s) continue;
        if (!*title) *title = g_strdup(s);
        else *rest = g_strndup(s, 400);
    }
    if (*rest && !g_utf8_validate(*rest, -1, NULL)) { char *v = g_utf8_make_valid(*rest, -1); g_free(*rest); *rest = v; }
    if (!*title) *title = g_strdup(MT("New Note", "Новая заметка", "Нова нотатка"));
    if (!*rest) *rest = g_strdup(n->strokes->len ? MT("Handwritten note", "Рукописная заметка", "Рукописна нотатка") : json_array_get_length(n->objs) ? MT("Attachment", "Вложение", "Вкладення") : MT("No additional text", "Нет дополнительного текста", "Немає додаткового тексту"));
    g_strfreev(l);
    g_free(p);
}

/* ---- Saving ---- */
static JsonNode *strokes_json(GPtrArray *a) {
    JsonArray *out = json_array_new();
    for (guint i = 0; i < a->len; i++) {
        Stroke *s = a->pdata[i];
        JsonObject *o = json_object_new();
        JsonArray *p = json_array_new();
        char *c = gdk_rgba_to_string(&s->c);
        for (guint k = 0; k < s->pts->len; k++) {
            Pt q = g_array_index(s->pts, Pt, k);
            json_array_add_double_element(p, roundf(q.x * 10) / 10); json_array_add_double_element(p, roundf(q.y * 10) / 10); json_array_add_double_element(p, roundf(q.p * 100) / 100);
        }
        json_object_set_int_member(o, "tool", s->tool); json_object_set_int_member(o, "kind", s->kind);
        json_object_set_double_member(o, "w", s->w); json_object_set_string_member(o, "c", c);
        if (s->text) json_object_set_string_member(o, "text", s->text);
        json_object_set_array_member(o, "p", p);
        json_array_add_object_element(out, o);
        g_free(c);
    }
    JsonNode *n = json_node_new(JSON_NODE_ARRAY);
    json_node_take_array(n, out);
    return n;
}
static JsonArray *arr(JsonObject *o, const char *k) { JsonNode *n = json_object_get_member(o, k); return n && JSON_NODE_HOLDS_ARRAY(n) ? json_node_get_array(n) : NULL; }
static void strokes_load(GPtrArray *out, JsonArray *a) {
    for (guint i = 0; a && i < json_array_get_length(a); i++) {
        JsonObject *o = json_array_get_object_element(a, i);
        GdkRGBA c = {0, 0, 0, 1};
        gdk_rgba_parse(&c, json_object_get_string_member_with_default(o, "c", "black"));
        Stroke *s = stroke_new(json_object_get_int_member_with_default(o, "tool", 1), json_object_get_double_member_with_default(o, "w", 2), c);
        s->kind = json_object_get_int_member_with_default(o, "kind", 0);
        s->text = g_strdup(json_object_get_string_member_with_default(o, "text", NULL));
        JsonArray *p = arr(o, "p");
        for (guint k = 0; p && k + 2 < json_array_get_length(p); k += 3) {
            Pt q = {json_array_get_double_element(p, k), json_array_get_double_element(p, k + 1), json_array_get_double_element(p, k + 2)};
            g_array_append_val(s->pts, q);
        }
        if (s->pts->len) g_ptr_array_add(out, s);
        else stroke_free(s);
    }
}
static void store_all(void) {
    JsonObject *root = json_object_new();
    JsonArray *notes = json_array_new(), *dirs = json_array_new();
    for (guint i = 0; i < S.dirs->len; i++) json_array_add_string_element(dirs, S.dirs->pdata[i]);
    for (guint i = 0; i < S.notes->len; i++) {
        Note *n = S.notes->pdata[i];
        JsonObject *o = json_object_new();
        json_object_set_string_member(o, "text", n->text); json_object_set_string_member(o, "folder", n->folder);
        json_object_set_int_member(o, "created", n->made); json_object_set_int_member(o, "modified", n->changed);
        if (n->deleted) json_object_set_int_member(o, "deleted", n->deleted);
        if (n->pinned) json_object_set_boolean_member(o, "pinned", TRUE);
        if (n->shared) json_object_set_boolean_member(o, "shared", TRUE);
        json_object_set_array_member(o, "spans", json_array_ref(n->spans));
        json_object_set_array_member(o, "objects", json_array_ref(n->objs));
        json_object_set_member(o, "strokes", strokes_json(n->strokes));
        json_array_add_object_element(notes, o);
    }
    json_object_set_int_member(root, "version", 1);
    json_object_set_int_member(root, "mathResults", S.math);
    json_object_set_array_member(root, "folders", dirs);
    json_object_set_array_member(root, "notes", notes);
    if (S.sign->len) json_object_set_member(root, "signature", strokes_json(S.sign));
    JsonNode *rn = json_node_new(JSON_NODE_OBJECT);
    json_node_take_object(rn, root);
    char *t = json_to_string(rn, FALSE), *f = data_path("notes.json"), *d = g_path_get_dirname(f);
    GError *e = NULL;
    g_mkdir_with_parents(d, 0700);
    if (!g_file_set_contents_full(f, t, -1, G_FILE_SET_CONTENTS_CONSISTENT | G_FILE_SET_CONTENTS_DURABLE, 0600, &e)) {
        const char *b[] = {MT("OK", "OK", "OK"), NULL};
        if (S.win) mac_alert(S.win, MT("The notes could not be saved", "Не удалось сохранить заметки", "Не вдалося зберегти нотатки"), e->message, b, NULL, NULL);
        g_error_free(e);
    }
    json_node_unref(rn);
    g_free(t); g_free(f); g_free(d);
}
static void load_all(void) {
    S.notes = g_ptr_array_new_with_free_func(note_free);
    S.dirs = g_ptr_array_new_with_free_func(g_free);
    S.sign = g_ptr_array_new_with_free_func(stroke_free);
    char *f = data_path("notes.json");
    JsonParser *ps = json_parser_new();
    gboolean ok = json_parser_load_from_file(ps, f, NULL) && JSON_NODE_HOLDS_OBJECT(json_parser_get_root(ps));
    if (!ok && g_file_test(f, G_FILE_TEST_EXISTS)) { /* never write over what could not be read */
        char *bad = g_strdup_printf("%s.broken-%" G_GINT64_FORMAT, f, g_get_real_time() / G_USEC_PER_SEC);
        if (rename(f, bad)) g_error("%s", f);
        g_free(bad);
    }
    if (ok) {
        JsonObject *o = json_node_get_object(json_parser_get_root(ps));
        S.math = CLAMP(json_object_get_int_member_with_default(o, "mathResults", 1), 0, 2);
        JsonArray *a = arr(o, "folders");
        for (guint i = 0; a && i < json_array_get_length(a); i++) g_ptr_array_add(S.dirs, g_strdup(json_array_get_string_element(a, i)));
        a = arr(o, "notes");
        gint64 old = g_get_real_time() / G_USEC_PER_SEC - 30 * 86400;
        for (guint i = 0; a && i < json_array_get_length(a); i++) {
            JsonObject *e = json_array_get_object_element(a, i);
            gint64 del = json_object_get_int_member_with_default(e, "deleted", 0);
            if (del && del < old) continue; /* a month in Recently Deleted, as in macOS */
            Note *n = note_new(json_object_get_string_member_with_default(e, "folder", ""));
            g_free(n->text);
            n->text = g_strdup(json_object_get_string_member_with_default(e, "text", ""));
            n->made = json_object_get_int_member_with_default(e, "created", 0); n->changed = json_object_get_int_member_with_default(e, "modified", 0);
            n->deleted = del;
            n->pinned = json_object_get_boolean_member_with_default(e, "pinned", FALSE); n->shared = json_object_get_boolean_member_with_default(e, "shared", FALSE);
            JsonArray *x;
            if ((x = arr(e, "spans"))) { json_array_unref(n->spans); n->spans = json_array_ref(x); }
            if ((x = arr(e, "objects"))) { json_array_unref(n->objs); n->objs = json_array_ref(x); }
            strokes_load(n->strokes, arr(e, "strokes"));
            g_ptr_array_add(S.notes, n);
        }
        strokes_load(S.sign, arr(o, "signature"));
    }
    g_object_unref(ps);
    g_free(f);
}

/* ---- Objects inside the text ---- */
static GtkWidget *obj_widget(JsonObject *o);
static GtkWidget *graph_widget(JsonObject *o);
static void math_soon(void);
static void math_place(void);
static void math_run(gboolean edit);
static void insert_obj(GtkTextIter *it, JsonObject *o) {
    GtkTextChildAnchor *a = gtk_text_buffer_create_child_anchor(S.buf, it);
    GtkWidget *w = obj_widget(o);
    g_object_set_data_full(G_OBJECT(a), "obj", o, (GDestroyNotify)json_object_unref);
    gtk_text_view_add_child_at_anchor(GTK_TEXT_VIEW(S.view), w, a);
}
static void line_bounds(GtkTextIter *it, GtkTextIter *a, GtkTextIter *b) {
    *a = *b = *it;
    gtk_text_iter_set_line_offset(a, 0);
    if (!gtk_text_iter_ends_line(b)) gtk_text_iter_forward_to_line_end(b);
}
static void on_check(GtkCheckButton *c, gpointer u) {
    if (S.loading) return;
    gboolean on = gtk_check_button_get_active(c);
    json_object_set_boolean_member(u, "on", on);
    GtkTextIter it, a, b;
    gtk_text_buffer_get_start_iter(S.buf, &it);
    do {
        GtkTextChildAnchor *an = gtk_text_iter_get_child_anchor(&it);
        if (!an || g_object_get_data(G_OBJECT(an), "obj") != u) continue;
        line_bounds(&it, &a, &b);
        if (on) gtk_text_buffer_apply_tag(S.buf, S.tag[X_DONE], &a, &b);
        else gtk_text_buffer_remove_tag(S.buf, S.tag[X_DONE], &a, &b);
        break;
    } while (gtk_text_iter_forward_char(&it));
    changed();
}
static JsonArray *cells(JsonObject *o) { return json_object_get_array_member(o, "rows"); }
static void on_cell(GtkEditable *e, gpointer u) {
    if (S.loading) return;
    JsonArray *r = json_array_get_array_element(cells(u), GPOINTER_TO_INT(g_object_get_data(G_OBJECT(e), "r")));
    guint c = GPOINTER_TO_INT(g_object_get_data(G_OBJECT(e), "c")), n = json_array_get_length(r);
    JsonArray *copy = json_array_new();
    for (guint i = 0; i < n; i++) json_array_add_string_element(copy, i == c ? gtk_editable_get_text(e) : json_array_get_string_element(r, i));
    while (json_array_get_length(r)) json_array_remove_element(r, 0);
    for (guint i = 0; i < n; i++) json_array_add_string_element(r, json_array_get_string_element(copy, i));
    json_array_unref(copy);
    changed();
}
static void table_fill(GtkWidget *g, JsonObject *o);
static void table_act(GtkWidget *b, gpointer u) {
    GtkWidget *g = g_object_get_data(G_OBJECT(b), "grid");
    JsonObject *o = g_object_get_data(G_OBJECT(g), "obj");
    JsonArray *rows = cells(o);
    guint nr = json_array_get_length(rows), nc = json_array_get_length(json_array_get_array_element(rows, 0));
    int act = GPOINTER_TO_INT(u), r = GPOINTER_TO_INT(g_object_get_data(G_OBJECT(b), "r")), c = GPOINTER_TO_INT(g_object_get_data(G_OBJECT(b), "c"));
    JsonArray *n = json_array_new();
    for (guint i = 0; i < nr; i++) {
        JsonArray *src = json_array_get_array_element(rows, i), *x = json_array_new();
        if (act == 2 && (int)i == r && nr > 1) { json_array_unref(x); continue; }
        for (guint k = 0; k < nc; k++) {
            if (!(act == 3 && (int)k == c && nc > 1)) json_array_add_string_element(x, json_array_get_string_element(src, k));
            if (act == 1 && (int)k == c) json_array_add_string_element(x, "");
        }
        json_array_add_array_element(n, x);
        if (act == 0 && (int)i == r) {
            x = json_array_new();
            for (guint k = 0; k < nc; k++) json_array_add_string_element(x, "");
            json_array_add_array_element(n, x);
        }
    }
    json_object_set_array_member(o, "rows", n);
    table_fill(g, o);
    changed();
}
static void table_menu(GtkGestureClick *k, int n G_GNUC_UNUSED, double x G_GNUC_UNUSED, double y G_GNUC_UNUSED, gpointer u) {
    GtkWidget *e = gtk_event_controller_get_widget(GTK_EVENT_CONTROLLER(k)), *m = mac_menu(e);
    const char *t[] = {MT("Add Row Below", "Добавить строку ниже", "Додати рядок нижче"), MT("Add Column After", "Добавить столбец справа", "Додати стовпець праворуч"), MT("Delete Row", "Удалить строку", "Видалити рядок"), MT("Delete Column", "Удалить столбец", "Видалити стовпець")};
    for (int i = 0; i < 4; i++) {
        GtkWidget *b = mac_menu_add(m, t[i], FALSE, G_CALLBACK(table_act), GINT_TO_POINTER(i));
        g_object_set_data(G_OBJECT(b), "grid", u);
        g_object_set_data(G_OBJECT(b), "r", g_object_get_data(G_OBJECT(e), "r")); g_object_set_data(G_OBJECT(b), "c", g_object_get_data(G_OBJECT(e), "c"));
    }
    gtk_gesture_set_state(GTK_GESTURE(k), GTK_EVENT_SEQUENCE_CLAIMED);
    gtk_popover_popup(GTK_POPOVER(m));
}
static void table_fill(GtkWidget *g, JsonObject *o) {
    GtkWidget *w;
    gboolean was = S.loading;
    S.loading = TRUE;
    while ((w = gtk_widget_get_first_child(g))) gtk_grid_remove(GTK_GRID(g), w);
    JsonArray *rows = cells(o);
    for (guint r = 0; r < json_array_get_length(rows); r++) {
        JsonArray *a = json_array_get_array_element(rows, r);
        for (guint c = 0; c < json_array_get_length(a); c++) {
            GtkWidget *e = gtk_text_new();
            gtk_editable_set_text(GTK_EDITABLE(e), json_array_get_string_element(a, c));
            gtk_widget_add_css_class(e, "nt-cell");
            gtk_widget_set_size_request(e, 104, -1);
            g_object_set_data(G_OBJECT(e), "r", GINT_TO_POINTER(r)); g_object_set_data(G_OBJECT(e), "c", GINT_TO_POINTER(c));
            g_signal_connect(e, "changed", G_CALLBACK(on_cell), o);
            GtkGesture *k = gtk_gesture_click_new();
            gtk_gesture_single_set_button(GTK_GESTURE_SINGLE(k), GDK_BUTTON_SECONDARY);
            gtk_event_controller_set_propagation_phase(GTK_EVENT_CONTROLLER(k), GTK_PHASE_CAPTURE);
            g_signal_connect(k, "pressed", G_CALLBACK(table_menu), g);
            gtk_widget_add_controller(e, GTK_EVENT_CONTROLLER(k));
            gtk_grid_attach(GTK_GRID(g), e, c, r, 1, 1);
        }
    }
    S.loading = was;
}
static void open_file(GtkGestureClick *k G_GNUC_UNUSED, int n G_GNUC_UNUSED, double x G_GNUC_UNUSED, double y G_GNUC_UNUSED, gpointer u) {
    char *p = data_path(json_object_get_string_member((JsonObject *)u, "file"));
    GFile *f = g_file_new_for_path(p);
    GtkFileLauncher *l = gtk_file_launcher_new(f);
    gtk_file_launcher_launch(l, GTK_WINDOW(S.win), NULL, NULL, NULL);
    g_object_unref(l); g_object_unref(f); g_free(p);
}
static GtkWidget *obj_widget(JsonObject *o) {
    const char *t = json_object_get_string_member_with_default(o, "type", "");
    GtkWidget *w;
    if (!strcmp(t, "check")) {
        w = gtk_check_button_new();
        gtk_widget_add_css_class(w, "nt-check");
        gtk_check_button_set_active(GTK_CHECK_BUTTON(w), json_object_get_boolean_member_with_default(o, "on", FALSE));
        gtk_widget_set_focusable(w, FALSE);
        g_signal_connect(w, "toggled", G_CALLBACK(on_check), o);
        return w;
    }
    if (!strcmp(t, "table")) {
        w = gtk_grid_new();
        gtk_widget_add_css_class(w, "nt-table");
        g_object_set_data(G_OBJECT(w), "obj", o);
        table_fill(w, o);
        return w;
    }
    if (!strcmp(t, "graph")) return graph_widget(o);
    char *p = data_path(json_object_get_string_member_with_default(o, "file", ""));
    GdkTexture *tx = !strcmp(t, "image") ? gdk_texture_new_from_filename(p, NULL) : NULL;
    if (tx) {
        int iw = gdk_texture_get_width(tx), ih = gdk_texture_get_height(tx);
        double k = MIN(1, 420.0 / iw);
        w = gtk_picture_new_for_paintable(GDK_PAINTABLE(tx));
        gtk_widget_set_size_request(w, iw * k, ih * k);
        gtk_widget_add_css_class(w, "nt-image");
        gtk_widget_set_overflow(w, GTK_OVERFLOW_HIDDEN);
        g_object_unref(tx);
    } else {
        w = mac_hbox("nt-file");
        gtk_box_set_spacing(GTK_BOX(w), 10);
        char *type = g_content_type_guess(p, NULL, 0, NULL);
        GIcon *ic = g_content_type_get_icon(type);
        GtkWidget *i = gtk_image_new_from_gicon(ic), *l = mac_label(json_object_get_string_member_with_default(o, "name", "?"), NULL, 0);
        gtk_image_set_pixel_size(GTK_IMAGE(i), 32);
        gtk_label_set_ellipsize(GTK_LABEL(l), PANGO_ELLIPSIZE_MIDDLE);
        gtk_label_set_max_width_chars(GTK_LABEL(l), 32);
        gtk_box_append(GTK_BOX(w), i); gtk_box_append(GTK_BOX(w), l);
        g_object_unref(ic); g_free(type);
    }
    GtkGesture *k = gtk_gesture_click_new();
    g_signal_connect(k, "released", G_CALLBACK(open_file), o);
    gtk_widget_add_controller(w, GTK_EVENT_CONTROLLER(k));
    g_free(p);
    return w;
}

/* ---- The note in the editor ---- */
static void keep_editor(void) {
    Note *n = S.cur;
    if (!n || !S.dirty) return;
    S.dirty = FALSE;
    GtkTextIter a, b;
    gtk_text_buffer_get_bounds(S.buf, &a, &b);
    g_free(n->text);
    n->text = gtk_text_buffer_get_slice(S.buf, &a, &b, TRUE);
    json_array_unref(n->spans); json_array_unref(n->objs);
    n->spans = json_array_new(); n->objs = json_array_new();
    for (int t = 0; t < X_FIND; t++) {
        GtkTextIter i = a;
        if (!gtk_text_iter_starts_tag(&i, S.tag[t]) && !gtk_text_iter_forward_to_tag_toggle(&i, S.tag[t])) continue;
        do {
            if (!gtk_text_iter_starts_tag(&i, S.tag[t])) continue;
            JsonObject *o = json_object_new();
            json_object_set_string_member(o, "tag", TAGS[t]);
            json_object_set_int_member(o, "from", gtk_text_iter_get_offset(&i));
            gtk_text_iter_forward_to_tag_toggle(&i, S.tag[t]);
            json_object_set_int_member(o, "to", gtk_text_iter_get_offset(&i));
            json_array_add_object_element(n->spans, o);
        } while (gtk_text_iter_starts_tag(&i, S.tag[t]) || gtk_text_iter_forward_to_tag_toggle(&i, S.tag[t]));
    }
    GtkTextIter i = a;
    do {
        GtkTextChildAnchor *an = gtk_text_iter_get_child_anchor(&i);
        JsonObject *o = an ? g_object_get_data(G_OBJECT(an), "obj") : NULL;
        if (o) json_array_add_object_element(n->objs, json_object_ref(o));
    } while (gtk_text_iter_forward_char(&i));
}
static gboolean save_now(gpointer u G_GNUC_UNUSED) {
    S.save_id = 0;
    keep_editor();
    store_all();
    fill_folders();
    fill_list();
    return G_SOURCE_REMOVE;
}
static void changed(void) {
    if (S.loading || !S.cur) return;
    S.dirty = TRUE;
    S.cur->changed = g_get_real_time() / G_USEC_PER_SEC;
    if (S.save_id) g_source_remove(S.save_id);
    S.save_id = g_timeout_add(500, save_now, NULL);
}
static void flush(void) {
    if (S.save_id) { g_source_remove(S.save_id); S.save_id = 0; keep_editor(); store_all(); }
}
static void find_links(void) {
    static GRegex *re;
    if (!re) re = g_regex_new("(https?://|www\\.)[^\\s\\x{FFFC}<>\"]*[^\\s\\x{FFFC}<>\".,;:!?)\\]]", G_REGEX_OPTIMIZE, 0, NULL);
    GtkTextIter a, b;
    gtk_text_buffer_get_bounds(S.buf, &a, &b);
    char *t = gtk_text_buffer_get_slice(S.buf, &a, &b, TRUE);
    gtk_text_buffer_remove_tag(S.buf, S.tag[X_LINK], &a, &b);
    gtk_text_buffer_remove_tag(S.buf, S.tag[X_FIND], &a, &b);
    GMatchInfo *m;
    g_regex_match(re, t, 0, &m);
    for (; g_match_info_matches(m); g_match_info_next(m, NULL)) {
        int s, e;
        g_match_info_fetch_pos(m, 0, &s, &e);
        gtk_text_buffer_get_iter_at_offset(S.buf, &a, g_utf8_pointer_to_offset(t, t + s));
        gtk_text_buffer_get_iter_at_offset(S.buf, &b, g_utf8_pointer_to_offset(t, t + e));
        gtk_text_buffer_apply_tag(S.buf, S.tag[X_LINK], &a, &b);
    }
    g_match_info_free(m);
    g_free(t);
    if (S.query && *S.query) {
        gtk_text_buffer_get_start_iter(S.buf, &a);
        while (gtk_text_iter_forward_search(&a, S.query, GTK_TEXT_SEARCH_CASE_INSENSITIVE | GTK_TEXT_SEARCH_TEXT_ONLY, &a, &b, NULL)) { gtk_text_buffer_apply_tag(S.buf, S.tag[X_FIND], &a, &b); a = b; }
    }
}
static void layer_size(void) {
    double h = 0;
    for (guint i = 0; S.cur && i < S.cur->strokes->len; i++) {
        Stroke *s = S.cur->strokes->pdata[i];
        for (guint k = 0; k < s->pts->len; k++) h = MAX(h, g_array_index(s->pts, Pt, k).y + 30);
    }
    gtk_widget_set_size_request(S.view, -1, h);
    gtk_widget_queue_draw(S.layer);
}
static void update_state(void) {
    gboolean ed = S.cur && !S.cur->deleted;
    for (guint i = 0; i < G_N_ELEMENTS(S.lock); i++) if (S.lock[i]) gtk_widget_set_sensitive(S.lock[i], i < 5 ? ed && (!S.markup || i == 4) : S.cur != NULL);
    gtk_text_view_set_editable(GTK_TEXT_VIEW(S.view), ed);
    gtk_widget_set_visible(S.over, S.cur != NULL);
    gtk_widget_set_visible(S.empty, S.cur == NULL);
    if (!ed) S.markup = FALSE;
    gtk_widget_set_visible(S.bar, S.markup);
    gtk_widget_set_can_target(S.layer, S.markup);
    gtk_widget_set_cursor_from_name(S.layer, S.markup ? "crosshair" : NULL);
    if (S.markup) gtk_widget_add_css_class(S.lock[4], "on");
    else gtk_widget_remove_css_class(S.lock[4], "on");
}
static gboolean drop_empty(void) {
    Note *n = S.cur;
    if (!n || n->strokes->len || json_array_get_length(n->objs)) return FALSE;
    char *p = g_strstrip(g_strdup(n->text));
    gboolean e = !*p;
    g_free(p);
    if (e) { S.cur = NULL; S.dirty = FALSE; g_ptr_array_remove(S.notes, n); }
    return e;
}
static void open_note(Note *n) {
    if (n == S.cur && n) return;
    flush();
    if (n && drop_empty()) { store_all(); }
    S.cur = n;
    S.loading = TRUE;
    gtk_text_buffer_set_text(S.buf, "", 0);
    if (n) {
        GtkTextIter it;
        guint k = 0;
        const char *p = n->text;
        gtk_text_buffer_begin_irreversible_action(S.buf);
        gtk_text_buffer_get_end_iter(S.buf, &it);
        while (*p) {
            const char *q = strstr(p, "\xEF\xBF\xBC");
            gtk_text_buffer_insert(S.buf, &it, p, q ? q - p : -1);
            if (!q) break;
            if (k < json_array_get_length(n->objs)) insert_obj(&it, json_object_ref(json_array_get_object_element(n->objs, k++)));
            p = q + 3;
            gtk_text_buffer_get_end_iter(S.buf, &it);
        }
        for (guint i = 0; i < json_array_get_length(n->spans); i++) {
            JsonObject *o = json_array_get_object_element(n->spans, i);
            for (int t = 0; t < X_FIND; t++) {
                GtkTextIter a, b;
                if (strcmp(TAGS[t], json_object_get_string_member_with_default(o, "tag", ""))) continue;
                gtk_text_buffer_get_iter_at_offset(S.buf, &a, json_object_get_int_member(o, "from"));
                gtk_text_buffer_get_iter_at_offset(S.buf, &b, json_object_get_int_member(o, "to"));
                gtk_text_buffer_apply_tag(S.buf, S.tag[t], &a, &b);
            }
        }
        find_links();
        gtk_text_buffer_end_irreversible_action(S.buf);
        gtk_text_buffer_get_start_iter(S.buf, &it);
        gtk_text_buffer_place_cursor(S.buf, &it);
        GDateTime *d = g_date_time_new_from_unix_local(n->changed);
        char *t = g_date_time_format(d, MT("%e %B %Y at %H:%M", "%e %B %Y г. в %H:%M", "%e %B %Y р. о %H:%M"));
        gtk_label_set_text(GTK_LABEL(S.stamp), g_strstrip(t));
        g_free(t); g_date_time_unref(d);
        S.fmt = 0;
        S.para = *n->text ? 0 : P_TITLE;
    }
    S.loading = FALSE;
    S.dirty = FALSE;
    update_state();
    layer_size();
    math_run(FALSE);
}

/* ---- Typing ---- */
static int line_para(GtkTextIter *it) {
    GtkTextIter a = *it;
    gtk_text_iter_set_line_offset(&a, 0);
    for (int t = P_TITLE; t <= P_QUOTE; t++) if (gtk_text_iter_has_tag(&a, S.tag[t])) return t;
    return 0;
}
static void on_mark(GtkTextBuffer *b, GtkTextIter *it, GtkTextMark *m, gpointer u G_GNUC_UNUSED) {
    if (S.loading || m != gtk_text_buffer_get_insert(b)) return;
    math_place();
    GtkTextIter p = *it, a, e;
    line_bounds(it, &a, &e);
    if (!gtk_text_iter_equal(&a, &e)) S.para = line_para(it);
    else if (gtk_text_iter_get_offset(it) || gtk_text_buffer_get_char_count(b)) S.para = line_para(it);
    if (!gtk_text_iter_starts_line(&p)) gtk_text_iter_backward_char(&p);
    S.fmt = 0;
    for (int t = B_BOLD; t <= B_STRIKE; t++) if (gtk_text_iter_has_tag(&p, S.tag[t])) S.fmt |= 1 << t;
}
static void on_insert(GtkTextBuffer *b, GtkTextIter *end, const char *t G_GNUC_UNUSED, int len, gpointer u G_GNUC_UNUSED) {
    if (S.loading) return;
    GtkTextIter a = *end;
    gtk_text_iter_backward_chars(&a, g_utf8_strlen(t, len));
    for (int k = 0; k < X_LINK; k++) {
        if (S.para == k ? k > 0 : k <= B_STRIKE && S.fmt >> k & 1) gtk_text_buffer_apply_tag(b, S.tag[k], &a, end);
        else gtk_text_buffer_remove_tag(b, S.tag[k], &a, end);
    }
    gtk_text_buffer_remove_tag(b, S.tag[X_ANS], &a, end);
}
static void on_changed(GtkTextBuffer *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    if (S.loading) return;
    S.loading = TRUE;
    find_links();
    S.loading = FALSE;
    math_soon();
    changed();
}
#include "mac_notes_math.h"

static JsonObject *check_obj(void) { JsonObject *o = json_object_new(); json_object_set_string_member(o, "type", "check"); json_object_set_boolean_member(o, "on", FALSE); return o; }
static gboolean is_check(GtkTextIter *it) {
    GtkTextChildAnchor *a = gtk_text_iter_get_child_anchor(it);
    JsonObject *o = a ? g_object_get_data(G_OBJECT(a), "obj") : NULL;
    return o && !strcmp(json_object_get_string_member(o, "type"), "check");
}
/* A line that begins with a mark of a list goes on with the next mark */
static char *list_mark(GtkTextIter *a, GtkTextIter *e, int *chars) {
    char *t = gtk_text_buffer_get_slice(S.buf, a, e, TRUE), *next = NULL;
    *chars = 0;
    if (g_str_has_prefix(t, "•\t") || g_str_has_prefix(t, "–\t")) { *chars = 2; next = g_strndup(t, strchr(t, '\t') + 1 - t); }
    else {
        char *q;
        long n = strtol(t, &q, 10);
        if (q > t && q - t < 5 && g_str_has_prefix(q, ".\t")) { *chars = q - t + 2; next = g_strdup_printf("%ld.\t", n + 1); }
    }
    g_free(t);
    return next;
}
static void set_para(int p) {
    GtkTextIter a, b;
    gtk_text_buffer_get_selection_bounds(S.buf, &a, &b);
    gtk_text_iter_set_line_offset(&a, 0);
    if (!gtk_text_iter_ends_line(&b)) gtk_text_iter_forward_to_line_end(&b);
    gtk_text_iter_forward_char(&b);
    for (int t = P_TITLE; t <= P_QUOTE; t++) gtk_text_buffer_remove_tag(S.buf, S.tag[t], &a, &b);
    if (p) gtk_text_buffer_apply_tag(S.buf, S.tag[p], &a, &b);
    S.para = p;
    changed();
}
static void toggle_fmt(int t) {
    GtkTextIter a, b;
    if (gtk_text_buffer_get_selection_bounds(S.buf, &a, &b)) {
        if (gtk_text_iter_has_tag(&a, S.tag[t])) gtk_text_buffer_remove_tag(S.buf, S.tag[t], &a, &b);
        else gtk_text_buffer_apply_tag(S.buf, S.tag[t], &a, &b);
        changed();
    }
    S.fmt ^= 1 << t;
}
static gboolean paste_done(gpointer u G_GNUC_UNUSED);
static gboolean on_key(GtkEventControllerKey *k G_GNUC_UNUSED, guint key, guint code G_GNUC_UNUSED, GdkModifierType st, gpointer u G_GNUC_UNUSED) {
    if (!S.cur || S.cur->deleted) return FALSE;
    GtkTextIter it, a, e;
    if (st & (GDK_CONTROL_MASK | GDK_SUPER_MASK)) {
        if (st & GDK_SHIFT_MASK) {
            switch (gdk_keyval_to_lower(key)) {
            case GDK_KEY_t: set_para(P_TITLE); return TRUE;
            case GDK_KEY_h: set_para(P_HEAD); return TRUE;
            case GDK_KEY_j: set_para(P_SUB); return TRUE;
            case GDK_KEY_b: set_para(0); return TRUE;
            case GDK_KEY_m: set_para(P_MONO); return TRUE;
            }
            return FALSE;
        }
        switch (key) {
        case GDK_KEY_b: toggle_fmt(B_BOLD); return TRUE;
        case GDK_KEY_i: toggle_fmt(B_ITALIC); return TRUE;
        case GDK_KEY_u: toggle_fmt(B_UNDER); return TRUE;
        case GDK_KEY_v: return paste_done(NULL);
        }
        return FALSE;
    }
    if (key != GDK_KEY_Return && key != GDK_KEY_KP_Enter && key != GDK_KEY_BackSpace) return FALSE;
    if (!(st & GDK_SHIFT_MASK) && math_key(key)) return TRUE;
    if (key == GDK_KEY_BackSpace) return FALSE;
    gtk_text_buffer_get_iter_at_mark(S.buf, &it, gtk_text_buffer_get_insert(S.buf));
    line_bounds(&it, &a, &e);
    int n = 0;
    gboolean chk = is_check(&a);
    char *next = chk ? NULL : list_mark(&a, &e, &n);
    if (chk || next) {
        int len = gtk_text_iter_get_line_offset(&e);
        if (len <= (chk ? 1 : n)) gtk_text_buffer_delete(S.buf, &a, &e); /* an empty item ends the list */
        else {
            gtk_text_buffer_insert_at_cursor(S.buf, "\n", 1);
            if (next) gtk_text_buffer_insert_at_cursor(S.buf, next, -1);
            else {
                gtk_text_buffer_get_iter_at_mark(S.buf, &it, gtk_text_buffer_get_insert(S.buf));
                insert_obj(&it, check_obj());
            }
        }
        g_free(next);
        gtk_text_view_scroll_mark_onscreen(GTK_TEXT_VIEW(S.view), gtk_text_buffer_get_insert(S.buf));
        return TRUE;
    }
    if (S.para >= P_TITLE && S.para <= P_SUB) {
        gtk_text_buffer_delete_selection(S.buf, TRUE, TRUE);
        gtk_text_buffer_insert_at_cursor(S.buf, "\n", 1);
        gtk_text_buffer_get_iter_at_mark(S.buf, &it, gtk_text_buffer_get_insert(S.buf));
        if (gtk_text_iter_ends_line(&it)) S.para = 0;
        gtk_text_view_scroll_mark_onscreen(GTK_TEXT_VIEW(S.view), gtk_text_buffer_get_insert(S.buf));
        return TRUE;
    }
    return FALSE;
}
static void on_click_text(GtkGestureClick *g, int n, double x, double y, gpointer u G_GNUC_UNUSED) {
    int bx, by;
    GtkTextIter it, a, b;
    if (n == 2 && math_number()) return;
    if (n != 1 || gtk_text_buffer_get_has_selection(S.buf)) return;
    gtk_text_view_window_to_buffer_coords(GTK_TEXT_VIEW(S.view), GTK_TEXT_WINDOW_WIDGET, x, y, &bx, &by);
    if (!gtk_text_view_get_iter_at_location(GTK_TEXT_VIEW(S.view), &it, bx, by) || !gtk_text_iter_has_tag(&it, S.tag[X_LINK])) return;
    a = b = it;
    if (!gtk_text_iter_starts_tag(&a, S.tag[X_LINK])) gtk_text_iter_backward_to_tag_toggle(&a, S.tag[X_LINK]);
    gtk_text_iter_forward_to_tag_toggle(&b, S.tag[X_LINK]);
    char *t = gtk_text_buffer_get_text(S.buf, &a, &b, FALSE), *url = g_str_has_prefix(t, "http") ? g_strdup(t) : g_strconcat("https://", t, NULL);
    GtkUriLauncher *l = gtk_uri_launcher_new(url);
    gtk_uri_launcher_launch(l, GTK_WINDOW(S.win), NULL, NULL, NULL);
    g_object_unref(l); g_free(t); g_free(url);
    gtk_gesture_set_state(GTK_GESTURE(g), GTK_EVENT_SEQUENCE_CLAIMED);
}

/* ---- Attachments ---- */
static void add_object(JsonObject *o, gboolean own_line) {
    GtkTextIter it;
    gtk_text_buffer_delete_selection(S.buf, TRUE, TRUE);
    gtk_text_buffer_get_iter_at_mark(S.buf, &it, gtk_text_buffer_get_insert(S.buf));
    if (own_line && !gtk_text_iter_starts_line(&it)) gtk_text_buffer_insert(S.buf, &it, "\n", 1);
    insert_obj(&it, o);
    if (own_line) gtk_text_buffer_insert_at_cursor(S.buf, "\n", 1);
    changed();
    gtk_widget_grab_focus(S.view);
}
static char *media_name(const char *ext) {
    char *d = data_path("media"), *u = g_uuid_string_random(), *r = g_strdup_printf("media/%s%s", u, ext ? ext : "");
    g_mkdir_with_parents(d, 0700);
    g_free(d); g_free(u);
    return r;
}
static void add_file(GFile *f) {
    char *name = g_file_get_basename(f), *dot = strrchr(name, '.'), *rel = media_name(dot), *to = data_path(rel);
    GFile *t = g_file_new_for_path(to);
    GError *e = NULL;
    if (g_file_copy(f, t, 0, NULL, NULL, NULL, &e)) {
        char *type = g_content_type_guess(name, NULL, 0, NULL);
        JsonObject *o = json_object_new();
        json_object_set_string_member(o, "type", g_content_type_is_mime_type(type, "image/*") ? "image" : "file");
        json_object_set_string_member(o, "file", rel);
        json_object_set_string_member(o, "name", name);
        add_object(o, TRUE);
        g_free(type);
    } else {
        const char *b[] = {"OK", NULL};
        mac_alert(S.win, MT("The file could not be attached", "Не удалось прикрепить файл", "Не вдалося прикріпити файл"), e->message, b, NULL, NULL);
        g_error_free(e);
    }
    g_object_unref(t); g_free(name); g_free(rel); g_free(to);
}
static void on_file(GObject *o, GAsyncResult *r, gpointer u G_GNUC_UNUSED) {
    GListModel *l = gtk_file_dialog_open_multiple_finish(GTK_FILE_DIALOG(o), r, NULL);
    for (guint i = 0; l && i < g_list_model_get_n_items(l); i++) { GFile *f = g_list_model_get_item(l, i); if (S.cur) add_file(f); g_object_unref(f); }
    if (l) g_object_unref(l);
}
static void on_attach(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    GtkFileDialog *d = gtk_file_dialog_new();
    gtk_file_dialog_set_title(d, MT("Attach File", "Прикрепить файл", "Прикріпити файл"));
    gtk_file_dialog_open_multiple(d, GTK_WINDOW(S.win), NULL, on_file, NULL);
    g_object_unref(d);
}
static void on_texture(GObject *c, GAsyncResult *r, gpointer u G_GNUC_UNUSED) {
    GdkTexture *t = gdk_clipboard_read_texture_finish(GDK_CLIPBOARD(c), r, NULL);
    if (!t) return;
    char *rel = media_name(".png"), *to = data_path(rel);
    if (S.cur && gdk_texture_save_to_png(t, to)) {
        JsonObject *o = json_object_new();
        json_object_set_string_member(o, "type", "image"); json_object_set_string_member(o, "file", rel); json_object_set_string_member(o, "name", "image.png");
        add_object(o, TRUE);
    }
    g_free(rel); g_free(to);
    g_object_unref(t);
}
static gboolean paste_done(gpointer u G_GNUC_UNUSED) {
    GdkClipboard *c = gtk_widget_get_clipboard(S.view);
    GdkContentFormats *f = gdk_clipboard_get_formats(c);
    if (gdk_content_formats_contain_gtype(f, G_TYPE_STRING) || !gdk_content_formats_contain_gtype(f, GDK_TYPE_TEXTURE)) return FALSE;
    gdk_clipboard_read_texture_async(c, NULL, on_texture, NULL);
    return TRUE;
}
static gboolean on_drop(GtkDropTarget *t G_GNUC_UNUSED, const GValue *v, double x G_GNUC_UNUSED, double y G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    if (!S.cur || S.cur->deleted) return FALSE;
    GSList *l = gdk_file_list_get_files(g_value_get_boxed(v));
    for (GSList *i = l; i; i = i->next) add_file(i->data);
    g_slist_free(l);
    return TRUE;
}
static void on_checklist(GtkWidget *w G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    GtkTextIter a, b, i;
    gtk_text_buffer_get_selection_bounds(S.buf, &a, &b);
    int from = gtk_text_iter_get_line(&a), to = gtk_text_iter_get_line(&b);
    gtk_text_buffer_get_iter_at_line(S.buf, &i, from);
    gboolean off = is_check(&i);
    for (int l = from; l <= to; l++) {
        gtk_text_buffer_get_iter_at_line(S.buf, &i, l);
        if (off && is_check(&i)) {
            GtkTextIter e = i, x, y;
            gtk_text_iter_forward_char(&e);
            line_bounds(&i, &x, &y);
            gtk_text_buffer_remove_tag(S.buf, S.tag[X_DONE], &x, &y);
            gtk_text_buffer_delete(S.buf, &i, &e);
        } else if (!off && !is_check(&i)) insert_obj(&i, check_obj());
    }
    changed();
    gtk_widget_grab_focus(S.view);
}
static void on_table(GtkWidget *w G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    JsonObject *o = json_object_new();
    JsonArray *rows = json_array_new();
    for (int r = 0; r < 2; r++) {
        JsonArray *a = json_array_new();
        for (int c = 0; c < 2; c++) json_array_add_string_element(a, "");
        json_array_add_array_element(rows, a);
    }
    json_object_set_string_member(o, "type", "table");
    json_object_set_array_member(o, "rows", rows);
    add_object(o, TRUE);
}

/* ---- Styles of the text ---- */
static void aa_fmt(GtkWidget *b, gpointer u) { toggle_fmt(GPOINTER_TO_INT(u)); mac_menu_close(b, NULL); gtk_widget_grab_focus(S.view); }
static void aa_para(GtkWidget *b G_GNUC_UNUSED, gpointer u) { set_para(GPOINTER_TO_INT(u)); gtk_widget_grab_focus(S.view); }
static void aa_list(GtkWidget *b G_GNUC_UNUSED, gpointer u) {
    int kind = GPOINTER_TO_INT(u), num = 1;
    GtkTextIter a, e;
    gtk_text_buffer_get_selection_bounds(S.buf, &a, &e);
    int from = gtk_text_iter_get_line(&a), to = gtk_text_iter_get_line(&e);
    for (int l = from; l <= to; l++) {
        GtkTextIter i, x, y;
        gtk_text_buffer_get_iter_at_line(S.buf, &i, l);
        line_bounds(&i, &x, &y);
        int n;
        char *has = list_mark(&x, &y, &n), mark[16];
        gboolean same = has && ((kind == 0 && g_str_has_prefix(has, "•")) || (kind == 1 && g_str_has_prefix(has, "–")) || (kind == 2 && g_ascii_isdigit(*has)));
        if (has) { y = x; gtk_text_iter_forward_chars(&y, n); gtk_text_buffer_delete(S.buf, &x, &y); }
        if (!same) {
            if (kind == 2) snprintf(mark, sizeof mark, "%d.\t", num++);
            else strcpy(mark, kind ? "–\t" : "•\t");
            gtk_text_buffer_insert(S.buf, &x, mark, -1);
        }
        g_free(has);
    }
    gtk_widget_grab_focus(S.view);
}
static void on_aa(GtkWidget *w, gpointer u G_GNUC_UNUSED) {
    GtkWidget *m = mac_menu(w), *box = gtk_popover_get_child(GTK_POPOVER(m)), *row = mac_hbox("nt-biu");
    static const char *l[] = {"<b>B</b>", "<i>I</i>", "<u>U</u>", "<s>S</s>"};
    gtk_box_set_homogeneous(GTK_BOX(row), TRUE);
    for (int i = 0; i < 4; i++) {
        GtkWidget *b = gtk_button_new(), *x = gtk_label_new(NULL);
        gtk_label_set_markup(GTK_LABEL(x), l[i]);
        gtk_button_set_child(GTK_BUTTON(b), x);
        if (S.fmt >> i & 1) gtk_widget_add_css_class(b, "on");
        g_signal_connect(b, "clicked", G_CALLBACK(aa_fmt), GINT_TO_POINTER(i));
        gtk_box_append(GTK_BOX(row), b);
    }
    gtk_box_append(GTK_BOX(box), row);
    const struct { const char *t, *css; int p; } st[] = {{MT("Title", "Название", "Назва"), "nt-s1", P_TITLE}, {MT("Heading", "Заголовок", "Заголовок"), "nt-s2", P_HEAD}, {MT("Subheading", "Подзаголовок", "Підзаголовок"), "nt-s3", P_SUB},
        {MT("Body", "Основной текст", "Основний текст"), "nt-s4", 0}, {MT("Monostyled", "Моноширинный", "Моноширинний"), "nt-s5", P_MONO}, {MT("Block Quote", "Цитата", "Цитата"), "nt-s4", P_QUOTE}};
    for (guint i = 0; i < G_N_ELEMENTS(st); i++) gtk_widget_add_css_class(mac_menu_add(m, st[i].t, S.para == st[i].p, G_CALLBACK(aa_para), GINT_TO_POINTER(st[i].p)), st[i].css);
    mac_menu_sep(m);
    const char *ls[] = {MT("•  Bulleted List", "•  Маркированный список", "•  Маркований список"), MT("–  Dashed List", "–  Список с тире", "–  Список із тире"), MT("1. Numbered List", "1. Нумерованный список", "1. Нумерований список")};
    for (int i = 0; i < 3; i++) mac_menu_add(m, ls[i], FALSE, G_CALLBACK(aa_list), GINT_TO_POINTER(i));
    gtk_popover_popup(GTK_POPOVER(m));
}

/* ---- Drawing ---- */
static void paint(cairo_t *c, Stroke *s) {
    guint n = s->pts->len;
    Pt *p = (Pt *)s->pts->data;
    double al = s->c.alpha, w = s->w;
    if (!n) return;
    cairo_save(c);
    cairo_set_line_cap(c, CAIRO_LINE_CAP_ROUND);
    cairo_set_line_join(c, CAIRO_LINE_JOIN_ROUND);
    cairo_set_source_rgba(c, s->c.red, s->c.green, s->c.blue, al);
    if (s->tool == T_TEXT) {
        PangoLayout *l = pango_cairo_create_layout(c);
        PangoFontDescription *f = pango_font_description_from_string("Default");
        pango_font_description_set_absolute_size(f, (12 + w * 2) * PANGO_SCALE);
        pango_layout_set_font_description(l, f);
        pango_layout_set_text(l, s->text ? s->text : "", -1);
        cairo_move_to(c, p[0].x, p[0].y);
        pango_cairo_show_layout(c, l);
        pango_font_description_free(f);
        g_object_unref(l);
    } else if (s->tool == T_SHAPE && n > 1) {
        double x = MIN(p[0].x, p[1].x), y = MIN(p[0].y, p[1].y), W = fabs(p[1].x - p[0].x), H = fabs(p[1].y - p[0].y);
        cairo_set_line_width(c, w);
        if (s->kind == 0) mg_round(c, x, y, W, H, MIN(8, MIN(W, H) / 2));
        else if (s->kind == 1 && W > 1 && H > 1) { cairo_save(c); cairo_translate(c, x + W / 2, y + H / 2); cairo_scale(c, W / 2, H / 2); mg_ring(c, 0, 0, 1); cairo_restore(c); }
        else {
            mg_line(c, p[0].x, p[0].y, p[1].x, p[1].y);
            if (s->kind == 3) {
                double a = atan2(p[1].y - p[0].y, p[1].x - p[0].x), k = 8 + w * 2;
                mg_line(c, p[1].x - k * cos(a - .5), p[1].y - k * sin(a - .5), p[1].x, p[1].y);
                cairo_line_to(c, p[1].x - k * cos(a + .5), p[1].y - k * sin(a + .5));
            }
        }
        cairo_stroke(c);
    } else if (s->tool == T_MONO || s->tool == T_MARKER || s->tool == T_PENCIL || s->tool == T_BRUSH || n == 1) {
        int pass = s->tool == T_BRUSH ? 3 : 1;
        gboolean soft = s->tool == T_MARKER || s->tool == T_BRUSH;
        if (soft) cairo_push_group(c);
        if (s->tool == T_MARKER) cairo_set_line_cap(c, CAIRO_LINE_CAP_SQUARE);
        for (int k = 0; k < pass; k++) {
            cairo_set_source_rgba(c, s->c.red, s->c.green, s->c.blue, s->tool == T_PENCIL ? al * .72 : s->tool == T_BRUSH ? .45 : 1);
            cairo_set_line_width(c, s->tool == T_MARKER ? w * 4 + 5 : s->tool == T_BRUSH ? (w * 3 + 4) * (1 - k * .28) : s->tool == T_PENCIL ? w * .8 : w);
            cairo_move_to(c, p[0].x, p[0].y);
            for (guint i = 1; i + 1 < n; i++) {
                double mx = (p[i].x + p[i + 1].x) / 2, my = (p[i].y + p[i + 1].y) / 2, x0, y0;
                cairo_get_current_point(c, &x0, &y0);
                cairo_curve_to(c, x0 + (p[i].x - x0) * 2 / 3, y0 + (p[i].y - y0) * 2 / 3, mx + (p[i].x - mx) * 2 / 3, my + (p[i].y - my) * 2 / 3, mx, my);
            }
            cairo_line_to(c, p[n - 1].x, p[n - 1].y);
            cairo_stroke(c);
        }
        if (soft) { cairo_pop_group_to_source(c); cairo_paint_with_alpha(c, s->tool == T_MARKER ? al * .42 : al * .5); }
    } else {
        double last = w;
        for (guint i = 1; i < n; i++) {
            double dx = p[i].x - p[i - 1].x, dy = p[i].y - p[i - 1].y, d = hypot(dx, dy), a = atan2(dy, dx), k;
            if (s->tool == T_PEN) k = w * (1.25 - MIN(.75, d / 26)) * (.5 + p[i].p);                         /* the faster, the thinner */
            else if (s->tool == T_FOUNTAIN) k = w * (.45 + 1.1 * fabs(sin(a + G_PI / 4)));                /* the nib is held at 45 degrees */
            else if (s->tool == T_REED) k = w * (.25 + 2.1 * fabs(sin(a + G_PI / 5)));
            else k = w * 1.7;
            last += (k - last) * .35;
            cairo_set_line_width(c, MAX(.5, last));
            mg_line(c, p[i - 1].x, p[i - 1].y, p[i].x, p[i].y);
            cairo_stroke(c);
        }
        if (s->tool == T_CRAYON) { /* grains of the paper */
            GRand *r = g_rand_new_with_seed(n * 31 + (guint)(p[0].x * 7));
            cairo_set_operator(c, CAIRO_OPERATOR_DEST_OUT);
            for (guint i = 0; i < n * 3; i++) {
                Pt q = p[i % n];
                cairo_arc(c, q.x + g_rand_double_range(r, -w, w), q.y + g_rand_double_range(r, -w, w), g_rand_double_range(r, .2, .7), 0, 7);
                cairo_fill(c);
            }
            g_rand_free(r);
        }
    }
    cairo_restore(c);
}
static void bounds(Stroke *s, double *x0, double *y0, double *x1, double *y1) {
    for (guint i = 0; i < s->pts->len; i++) {
        Pt q = g_array_index(s->pts, Pt, i);
        double ex = s->tool == T_TEXT ? 90 : 0, ey = s->tool == T_TEXT ? 20 : 0;
        *x0 = MIN(*x0, q.x); *y0 = MIN(*y0, q.y); *x1 = MAX(*x1, q.x + ex); *y1 = MAX(*y1, q.y + ey);
    }
}
static gboolean sel_bounds(double *b) {
    b[0] = b[1] = 1e9; b[2] = b[3] = -1e9;
    for (guint i = 0; S.cur && i < S.cur->strokes->len; i++) { Stroke *s = S.cur->strokes->pdata[i]; if (s->sel) bounds(s, b, b + 1, b + 2, b + 3); }
    return b[2] > -1e8;
}
static void draw_layer(GtkDrawingArea *a G_GNUC_UNUSED, cairo_t *c, int w G_GNUC_UNUSED, int h G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    if (!S.cur) return;
    cairo_push_group(c);
    for (guint i = 0; i < S.cur->strokes->len; i++) paint(c, S.cur->strokes->pdata[i]);
    if (S.draw && S.draw->tool != T_LASSO) paint(c, S.draw);
    cairo_pop_group_to_source(c);
    cairo_paint(c);
    math_draw(c);
    double b[4];
    const double dash[] = {5, 4};
    cairo_set_dash(c, dash, 2, 0);
    cairo_set_line_width(c, 1);
    cairo_set_source_rgba(c, .45, .45, .5, .9);
    if (S.draw && S.draw->tool == T_LASSO && !S.lasso_move && S.draw->pts->len > 1) {
        Pt p = g_array_index(S.draw->pts, Pt, 0), q = g_array_index(S.draw->pts, Pt, S.draw->pts->len - 1);
        cairo_rectangle(c, p.x, p.y, q.x - p.x, q.y - p.y);
        cairo_stroke(c);
    } else if (sel_bounds(b)) { mg_round(c, b[0] - 7, b[1] - 7, b[2] - b[0] + 14, b[3] - b[1] + 14, 5); cairo_stroke(c); }
}
static void unselect(void) { for (guint i = 0; S.cur && i < S.cur->strokes->len; i++) ((Stroke *)S.cur->strokes->pdata[i])->sel = FALSE; }
static void erase(double x, double y) {
    for (guint i = 0; i < S.cur->strokes->len; i++) {
        Stroke *s = S.cur->strokes->pdata[i];
        gboolean hit = FALSE;
        double r = 7 + s->w / 2;
        if (s->tool == T_SHAPE || s->tool == T_TEXT) {
            double b[4] = {1e9, 1e9, -1e9, -1e9};
            bounds(s, b, b + 1, b + 2, b + 3);
            hit = x > b[0] - r && x < b[2] + r && y > b[1] - r && y < b[3] + r;
        } else for (guint k = 0; k < s->pts->len && !hit; k++) { Pt q = g_array_index(s->pts, Pt, k); hit = hypot(q.x - x, q.y - y) < r; }
        if (hit) { g_ptr_array_remove_index(S.cur->strokes, i--); changed(); }
    }
}
static void text_done(GtkEntry *e, gpointer u) {
    const char *t = gtk_editable_get_text(GTK_EDITABLE(e));
    if (S.cur && *t) {
        Stroke *s = stroke_new(T_TEXT, S.width, S.color);
        Pt *p = u;
        g_array_append_val(s->pts, *p);
        s->text = g_strdup(t);
        g_ptr_array_add(S.cur->strokes, s);
        changed(); layer_size();
    }
    gtk_popover_popdown(GTK_POPOVER(gtk_widget_get_ancestor(GTK_WIDGET(e), GTK_TYPE_POPOVER)));
}
static void d_begin(GtkGestureDrag *g, double x, double y, gpointer u G_GNUC_UNUSED) {
    if (!S.cur) return;
    gtk_widget_grab_focus(S.layer);
    S.ox = S.lx = x; S.oy = S.ly = y;
    S.lasso_move = FALSE;
    if (S.tool == T_ERASER) { erase(x, y); layer_size(); math_soon(); return; }
    if (S.tool == T_TEXT) {
        GtkWidget *p = gtk_popover_new(), *e = gtk_entry_new();
        GdkRectangle r = {x, y, 1, 1};
        Pt *q = g_new(Pt, 1);
        *q = (Pt){x, y, 1};
        gtk_entry_set_placeholder_text(GTK_ENTRY(e), MT("Text", "Текст", "Текст"));
        g_object_set_data_full(G_OBJECT(e), "pt", q, g_free);
        g_signal_connect(e, "activate", G_CALLBACK(text_done), q);
        gtk_popover_set_child(GTK_POPOVER(p), e);
        gtk_popover_set_pointing_to(GTK_POPOVER(p), &r);
        gtk_widget_set_parent(p, S.layer);
        g_signal_connect(p, "closed", G_CALLBACK(gtk_widget_unparent), NULL);
        gtk_popover_popup(GTK_POPOVER(p));
        gtk_gesture_set_state(GTK_GESTURE(g), GTK_EVENT_SEQUENCE_DENIED);
        return;
    }
    if (S.tool == T_LASSO) {
        double b[4];
        S.lasso_move = sel_bounds(b) && x > b[0] - 8 && x < b[2] + 8 && y > b[1] - 8 && y < b[3] + 8;
        if (!S.lasso_move) unselect();
    }
    double pr = .5;
    GdkEvent *ev = gtk_event_controller_get_current_event(GTK_EVENT_CONTROLLER(g));
    if (ev) gdk_event_get_axis(ev, GDK_AXIS_PRESSURE, &pr);
    Pt p = {x, y, pr};
    S.draw = stroke_new(S.tool, S.width, S.color);
    S.draw->kind = S.shape;
    g_array_append_val(S.draw->pts, p);
    gtk_widget_queue_draw(S.layer);
}
static void d_update(GtkGestureDrag *g, double dx, double dy, gpointer u G_GNUC_UNUSED) {
    double x = S.ox + dx, y = S.oy + dy, pr = .5;
    if (!S.cur) return;
    if (S.tool == T_ERASER) { erase(x, y); gtk_widget_queue_draw(S.layer); math_soon(); return; }
    if (!S.draw) return;
    if (S.lasso_move) {
        for (guint i = 0; i < S.cur->strokes->len; i++) {
            Stroke *s = S.cur->strokes->pdata[i];
            for (guint k = 0; s->sel && k < s->pts->len; k++) { Pt *q = &g_array_index(s->pts, Pt, k); q->x += x - S.lx; q->y += y - S.ly; }
        }
        S.lx = x; S.ly = y;
        gtk_widget_queue_draw(S.layer);
        return;
    }
    GdkEvent *ev = gtk_event_controller_get_current_event(GTK_EVENT_CONTROLLER(g));
    if (ev) gdk_event_get_axis(ev, GDK_AXIS_PRESSURE, &pr);
    Pt p = {x, y, pr};
    if ((S.tool == T_SHAPE || S.tool == T_LASSO) && S.draw->pts->len > 1) g_array_index(S.draw->pts, Pt, 1) = p;
    else if (S.tool == T_SHAPE || S.tool == T_LASSO || hypot(x - S.lx, y - S.ly) > 1.2) { g_array_append_val(S.draw->pts, p); S.lx = x; S.ly = y; }
    gtk_widget_queue_draw(S.layer);
}
static void d_end(GtkGestureDrag *g G_GNUC_UNUSED, double dx, double dy, gpointer u G_GNUC_UNUSED) {
    Stroke *d = S.draw;
    S.draw = NULL;
    if (!d) return;
    if (d->tool == T_LASSO) {
        double x0 = MIN(S.ox, S.ox + dx), y0 = MIN(S.oy, S.oy + dy), x1 = MAX(S.ox, S.ox + dx), y1 = MAX(S.oy, S.oy + dy);
        for (guint i = 0; !S.lasso_move && i < S.cur->strokes->len; i++) {
            double b[4] = {1e9, 1e9, -1e9, -1e9};
            Stroke *s = S.cur->strokes->pdata[i];
            bounds(s, b, b + 1, b + 2, b + 3);
            s->sel = b[0] < x1 && b[2] > x0 && b[1] < y1 && b[3] > y0;
        }
        stroke_free(d);
        if (S.lasso_move) changed();
    } else if (d->tool == T_SHAPE && d->pts->len < 2) stroke_free(d);
    else { g_ptr_array_add(S.cur->strokes, d); changed(); }
    S.lasso_move = FALSE;
    layer_size();
    math_soon();
}
static gboolean layer_key(GtkEventControllerKey *k G_GNUC_UNUSED, guint key, guint code G_GNUC_UNUSED, GdkModifierType st, gpointer u G_GNUC_UNUSED) {
    if (!S.markup || !S.cur) return FALSE;
    if (key == GDK_KEY_BackSpace || key == GDK_KEY_Delete) {
        for (guint i = 0; i < S.cur->strokes->len; i++) if (((Stroke *)S.cur->strokes->pdata[i])->sel) g_ptr_array_remove_index(S.cur->strokes, i--);
    } else if ((st & (GDK_CONTROL_MASK | GDK_SUPER_MASK)) && key == GDK_KEY_z) { if (S.cur->strokes->len) g_ptr_array_set_size(S.cur->strokes, S.cur->strokes->len - 1); }
    else return FALSE;
    changed(); layer_size(); math_soon();
    return TRUE;
}
static void show_tool(void) {
    static const MacGlyph g[] = {G_PEN, G_MONOLINE, G_MARKER, G_PENCIL, G_CRAYON, G_FOUNTAIN, G_REED, G_BRUSH, G_ERASER};
    static int pen = T_MONO;
    if (S.tool <= T_ERASER) pen = S.tool;
    mac_glyph_set(S.tool_icon, g[pen]);
    g_object_set_data(G_OBJECT(S.tool_btn), "pen", GINT_TO_POINTER(pen));
    const int ids[] = {T_LASSO, -1, -2, T_SHAPE, T_TEXT, -3};
    GtkWidget **b = g_object_get_data(G_OBJECT(S.bar), "btn");
    for (int i = 0; i < 6; i++) {
        gboolean on = ids[i] == S.tool || (ids[i] == -1 && S.tool <= T_ERASER);
        if (on) gtk_widget_add_css_class(b[i], "nt-on");
        else gtk_widget_remove_css_class(b[i], "nt-on");
    }
    if (S.tool != T_LASSO) unselect();
    gtk_widget_queue_draw(S.layer);
}
static const double WIDTHS[] = {1.2, 2, 3.2, 5, 8};
static void squiggle(GtkDrawingArea *a, cairo_t *c, int w, int h, gpointer u) {
    GdkRGBA k;
    gtk_widget_get_color(GTK_WIDGET(a), &k);
    cairo_translate(c, w / 2.0, h / 2.0);
    cairo_set_source_rgb(c, k.red, k.green, k.blue);
    cairo_set_line_width(c, .9 + GPOINTER_TO_INT(u) * .9);
    cairo_set_line_cap(c, CAIRO_LINE_CAP_ROUND);
    cairo_move_to(c, -6.5, -2.5);
    cairo_curve_to(c, -5, -8, 1, -8, -1, -2);
    cairo_curve_to(c, -3, 4, -1.5, 5.5, 2, .5);
    cairo_curve_to(c, 4, -2, 2, 6, 7, 6);
    cairo_stroke(c);
}
static void pick_width(GtkWidget *b, gpointer u) {
    S.width = WIDTHS[GPOINTER_TO_INT(u)];
    for (GtkWidget *x = gtk_widget_get_first_child(gtk_widget_get_parent(b)); x; x = gtk_widget_get_next_sibling(x)) gtk_widget_remove_css_class(x, "on");
    gtk_widget_add_css_class(b, "on");
}
static void pick_tool(GtkWidget *b G_GNUC_UNUSED, gpointer u) { S.tool = GPOINTER_TO_INT(u); show_tool(); }
static void tool_menu(GtkWidget *w) {
    static const MacGlyph g[] = {G_PEN, G_MONOLINE, G_MARKER, G_PENCIL, G_CRAYON, G_FOUNTAIN, G_REED, G_BRUSH, G_ERASER};
    const char *t[] = {MT("Pen", "Ручка", "Ручка"), MT("Monoline", "Тонкая линия", "Тонка лінія"), MT("Marker", "Маркер", "Маркер"), MT("Pencil", "Карандаш", "Олівець"), MT("Crayon", "Мелок", "Крейда"),
        MT("Fountain Pen", "Перьевая ручка", "Перова ручка"), MT("Reed", "Тростниковое перо", "Очеретяне перо"), MT("Watercolor", "Акварель", "Акварель"), MT("Eraser", "Ластик", "Гумка")};
    GtkWidget *p = mac_menu(w), *box = gtk_popover_get_child(GTK_POPOVER(p)), *row = mac_hbox("nt-widths");
    gtk_popover_set_position(GTK_POPOVER(p), GTK_POS_TOP);
    gtk_widget_add_css_class(p, "nt-tools");
    gtk_box_set_homogeneous(GTK_BOX(row), TRUE);
    for (int i = 0; i < 5; i++) {
        GtkWidget *b = gtk_button_new(), *d = gtk_drawing_area_new();
        gtk_widget_set_size_request(d, 23, 23);
        gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(d), squiggle, GINT_TO_POINTER(i), NULL);
        gtk_button_set_child(GTK_BUTTON(b), d);
        gtk_widget_set_halign(b, GTK_ALIGN_CENTER);
        if (S.width == WIDTHS[i]) gtk_widget_add_css_class(b, "on");
        g_signal_connect(b, "clicked", G_CALLBACK(pick_width), GINT_TO_POINTER(i));
        gtk_box_append(GTK_BOX(row), b);
    }
    gtk_box_append(GTK_BOX(box), row);
    for (int i = 0; i < 9; i++) {
        GtkWidget *b = mac_menu_add(p, t[i], S.tool == i, G_CALLBACK(pick_tool), GINT_TO_POINTER(i)), *r = gtk_button_get_child(GTK_BUTTON(b));
        gtk_box_insert_child_after(GTK_BOX(r), mac_glyph(g[i], 15), gtk_widget_get_first_child(r));
    }
    gtk_popover_popup(GTK_POPOVER(p));
}
static void draw_dot(GtkDrawingArea *a G_GNUC_UNUSED, cairo_t *c, int w, int h, gpointer u) {
    GdkRGBA *k = u ? u : &S.color;
    double r = MIN(w, h) / 2.0 - 1;
    gdk_cairo_set_source_rgba(c, k);
    cairo_arc(c, w / 2.0, h / 2.0, r, 0, 2 * G_PI);
    cairo_fill_preserve(c);
    cairo_set_source_rgba(c, .5, .5, .5, .5);
    cairo_set_line_width(c, .7);
    cairo_stroke(c);
}
static void set_color(const GdkRGBA *k) {
    S.color = *k;
    for (guint i = 0; S.cur && i < S.cur->strokes->len; i++) { Stroke *s = S.cur->strokes->pdata[i]; if (s->sel) { s->c = *k; changed(); } }
    gtk_widget_queue_draw(S.dot); gtk_widget_queue_draw(S.layer);
}
static void on_swatch(GtkWidget *b, gpointer u G_GNUC_UNUSED) { set_color(g_object_get_data(G_OBJECT(b), "rgba")); mac_menu_close(b, NULL); }
static void on_color(GObject *o, GAsyncResult *r, gpointer u G_GNUC_UNUSED) {
    GdkRGBA *k = gtk_color_dialog_choose_rgba_finish(GTK_COLOR_DIALOG(o), r, NULL);
    if (k) { set_color(k); gdk_rgba_free(k); }
}
static void more_colors(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    GtkColorDialog *d = gtk_color_dialog_new();
    gtk_color_dialog_choose_rgba(d, GTK_WINDOW(S.win), &S.color, NULL, on_color, NULL);
    g_object_unref(d);
}
static void color_menu(GtkWidget *w) {
    static const char *hex[] = {"#000000", "#8e8e93", "#ffffff", "#ff3b30", "#ff9500", "#ffcc00", "#34c759", "#00c7be", "#007aff", "#5856d6", "#af52de", "#ff2d55"};
    GtkWidget *p = mac_menu(w), *g = gtk_grid_new();
    gtk_popover_set_position(GTK_POPOVER(p), GTK_POS_TOP);
    gtk_widget_add_css_class(g, "nt-colors");
    for (int i = 0; i < 12; i++) {
        GtkWidget *b = gtk_button_new(), *d = gtk_drawing_area_new();
        GdkRGBA *k = g_new(GdkRGBA, 1);
        gdk_rgba_parse(k, hex[i]);
        gtk_widget_set_size_request(d, 22, 22);
        gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(d), draw_dot, k, NULL);
        gtk_button_set_child(GTK_BUTTON(b), d);
        g_object_set_data_full(G_OBJECT(b), "rgba", k, g_free);
        g_signal_connect(b, "clicked", G_CALLBACK(on_swatch), NULL);
        gtk_grid_attach(GTK_GRID(g), b, i % 6, i / 6, 1, 1);
    }
    gtk_box_append(GTK_BOX(gtk_popover_get_child(GTK_POPOVER(p))), g);
    mac_menu_add(p, MT("More Colors…", "Другие цвета…", "Інші кольори…"), FALSE, G_CALLBACK(more_colors), NULL);
    gtk_popover_popup(GTK_POPOVER(p));
}
static void pick_shape(GtkWidget *b G_GNUC_UNUSED, gpointer u) { S.tool = T_SHAPE; S.shape = GPOINTER_TO_INT(u); show_tool(); }

/* The signature: drawn once, then put into any note */
static void sign_put(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    double q[4] = {1e9, 1e9, -1e9, -1e9};
    if (!S.cur || !S.sign->len) return;
    for (guint i = 0; i < S.sign->len; i++) bounds(S.sign->pdata[i], q, q + 1, q + 2, q + 3);
    double k = MIN(1, 190 / MAX(1, q[2] - q[0]));
    GtkAdjustment *v = gtk_scrolled_window_get_vadjustment(GTK_SCROLLED_WINDOW(gtk_overlay_get_child(GTK_OVERLAY(S.over))));
    double ox = gtk_widget_get_width(S.layer) / 2.0 - (q[2] - q[0]) * k / 2, oy = gtk_adjustment_get_value(v) + gtk_adjustment_get_page_size(v) * .6;
    unselect();
    for (guint i = 0; i < S.sign->len; i++) {
        Stroke *s = S.sign->pdata[i], *n = stroke_new(s->tool, s->w * k, S.color);
        for (guint j = 0; j < s->pts->len; j++) { Pt p = g_array_index(s->pts, Pt, j); p.x = ox + (p.x - q[0]) * k; p.y = oy + (p.y - q[1]) * k; g_array_append_val(n->pts, p); }
        n->sel = TRUE;
        g_ptr_array_add(S.cur->strokes, n);
    }
    S.tool = T_LASSO; /* ready to be moved to its place */
    show_tool();
    changed(); layer_size();
}
static void pad_draw(GtkDrawingArea *a, cairo_t *c, int w, int h, gpointer u) {
    GPtrArray *l = u;
    GdkRGBA k;
    gtk_widget_get_color(GTK_WIDGET(a), &k);
    cairo_set_source_rgba(c, k.red, k.green, k.blue, .25);
    mg_line(c, 24, h - 44.5, w - 24, h - 44.5);
    cairo_set_line_width(c, 1);
    cairo_stroke(c);
    for (guint i = 0; i < l->len; i++) { ((Stroke *)l->pdata[i])->c = k; paint(c, l->pdata[i]); }
}
static void pad_begin(GtkGestureDrag *g, double x, double y, gpointer u) {
    Stroke *s = stroke_new(T_PEN, 3, (GdkRGBA){0, 0, 0, 1});
    Pt p = {x, y, .5};
    (void)g;
    g_array_append_val(s->pts, p);
    g_ptr_array_add(u, s);
}
static void pad_move(GtkGestureDrag *g, double dx, double dy, gpointer u) {
    GPtrArray *l = u;
    double x, y;
    if (!l->len) return;
    gtk_gesture_drag_get_start_point(g, &x, &y);
    Pt p = {x + dx, y + dy, .5};
    g_array_append_val(((Stroke *)l->pdata[l->len - 1])->pts, p);
    gtk_widget_queue_draw(gtk_event_controller_get_widget(GTK_EVENT_CONTROLLER(g)));
}
static void pad_clear(GtkWidget *b, gpointer u) { g_ptr_array_set_size(u, 0); gtk_widget_queue_draw(g_object_get_data(G_OBJECT(b), "pad")); }
static void pad_done(GtkWidget *b, gpointer u) {
    GPtrArray *l = u;
    if (l->len) {
        g_ptr_array_set_size(S.sign, 0);
        while (l->len) g_ptr_array_add(S.sign, g_ptr_array_steal_index(l, 0));
    }
    mac_sheet_close(b);
    sign_put(NULL, NULL);
}
static void close_sheet(GtkWidget *b, gpointer u G_GNUC_UNUSED) { mac_sheet_close(b); }
static void sign_sheet(GtkWidget *w G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    GPtrArray *l = g_ptr_array_new_with_free_func(stroke_free);
    GtkWidget *b = mac_vbox("nt-sign"), *pad = gtk_drawing_area_new(), *r = mac_hbox(NULL), *x = mac_button(MT("Clear", "Очистить", "Очистити"), NULL, G_CALLBACK(pad_clear), l);
    g_object_set_data_full(G_OBJECT(b), "list", l, (GDestroyNotify)g_ptr_array_unref);
    g_object_set_data(G_OBJECT(x), "pad", pad);
    gtk_widget_set_size_request(pad, 420, 170);
    gtk_widget_add_css_class(pad, "nt-pad");
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(pad), pad_draw, l, NULL);
    GtkGesture *g = gtk_gesture_drag_new();
    g_signal_connect(g, "drag-begin", G_CALLBACK(pad_begin), l); g_signal_connect(g, "drag-update", G_CALLBACK(pad_move), l);
    gtk_widget_add_controller(pad, GTK_EVENT_CONTROLLER(g));
    gtk_box_append(GTK_BOX(b), mac_label(MT("Sign with the mouse", "Распишитесь мышью", "Розпишіться мишею"), "ma-title", .5));
    gtk_box_append(GTK_BOX(b), pad);
    gtk_box_set_spacing(GTK_BOX(r), 10);
    gtk_box_append(GTK_BOX(r), x); gtk_box_append(GTK_BOX(r), mac_spacer());
    gtk_box_append(GTK_BOX(r), mac_button(MT("Cancel", "Отменить", "Скасувати"), NULL, G_CALLBACK(close_sheet), NULL));
    gtk_box_append(GTK_BOX(r), mac_button(MT("Done", "Готово", "Готово"), "ma-default", G_CALLBACK(pad_done), l));
    gtk_box_append(GTK_BOX(b), r);
    mac_sheet(S.win, b, NULL);
}
static void on_bar(GtkWidget *b, gpointer u) {
    switch (GPOINTER_TO_INT(u)) {
    case 0: S.tool = T_LASSO; show_tool(); break;
    case 1: S.tool = GPOINTER_TO_INT(g_object_get_data(G_OBJECT(b), "pen")); show_tool(); tool_menu(b); break;
    case 2: color_menu(b); break;
    case 3: {
        GtkWidget *m = mac_menu(b);
        const char *t[] = {MT("Rectangle", "Прямоугольник", "Прямокутник"), MT("Oval", "Овал", "Овал"), MT("Line", "Линия", "Лінія"), MT("Arrow", "Стрелка", "Стрілка")};
        gtk_popover_set_position(GTK_POPOVER(m), GTK_POS_TOP);
        for (int i = 0; i < 4; i++) mac_menu_add(m, t[i], S.tool == T_SHAPE && S.shape == i, G_CALLBACK(pick_shape), GINT_TO_POINTER(i));
        gtk_popover_popup(GTK_POPOVER(m));
        break;
    }
    case 4: S.tool = T_TEXT; show_tool(); break;
    case 5:
        if (!S.sign->len) sign_sheet(NULL, NULL);
        else {
            GtkWidget *m = mac_menu(b);
            gtk_popover_set_position(GTK_POPOVER(m), GTK_POS_TOP);
            mac_menu_add(m, MT("Insert Signature", "Вставить подпись", "Вставити підпис"), FALSE, G_CALLBACK(sign_put), NULL);
            mac_menu_add(m, MT("New Signature…", "Новая подпись…", "Новий підпис…"), FALSE, G_CALLBACK(sign_sheet), NULL);
            gtk_popover_popup(GTK_POPOVER(m));
        }
    }
}
static void on_markup(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    S.markup = !S.markup;
    unselect();
    update_state();
    layer_size();
    math_place();
    gtk_widget_grab_focus(S.markup ? S.layer : S.view);
}

/* ---- Sharing ---- */
static char *markdown(Note *n) {
    GString *o = g_string_new(NULL);
    guint k = 0;
    gboolean first = TRUE;
    char **l = g_strsplit(n->text, "\n", -1);
    for (int i = 0; l[i]; i++) {
        if (first && *l[i]) { g_string_append(o, "# "); first = FALSE; }
        for (const char *p = l[i]; *p; p = g_utf8_next_char(p)) {
            if (g_utf8_get_char(p) != 0xFFFC) { g_string_append_unichar(o, g_utf8_get_char(p)); continue; }
            if (k >= json_array_get_length(n->objs)) continue;
            JsonObject *e = json_array_get_object_element(n->objs, k++);
            const char *t = json_object_get_string_member(e, "type");
            if (!strcmp(t, "graph")) {
                JsonArray *a = arr(e, "eqs");
                for (guint c = 0; a && c < json_array_get_length(a); c++) { JsonObject *q = json_array_get_object_element(a, c); g_string_append_printf(o, "%s`%s = %s`", c ? ", " : "", json_object_get_string_member_with_default(q, "name", "y"), json_object_get_string_member_with_default(q, "expr", "")); }
            } else if (!strcmp(t, "check")) g_string_append(o, json_object_get_boolean_member(e, "on") ? "- [x] " : "- [ ] ");
            else if (!strcmp(t, "table")) {
                JsonArray *rows = cells(e);
                for (guint r = 0; r < json_array_get_length(rows); r++) {
                    JsonArray *a = json_array_get_array_element(rows, r);
                    for (guint c = 0; c < json_array_get_length(a); c++) g_string_append_printf(o, "| %s ", json_array_get_string_element(a, c));
                    g_string_append(o, "|\n");
                    for (guint c = 0; !r && c < json_array_get_length(a); c++) g_string_append(o, "| --- ");
                    if (!r) g_string_append(o, "|\n");
                }
            } else {
                char *f = data_path(json_object_get_string_member(e, "file"));
                g_string_append_printf(o, "%s[%s](<%s>)", strcmp(t, "image") ? "" : "!", json_object_get_string_member_with_default(e, "name", ""), f);
                g_free(f);
            }
        }
        if (l[i + 1]) g_string_append_c(o, '\n');
    }
    g_strfreev(l);
    return g_string_free(o, FALSE);
}
static void set_shared(gboolean on) { S.cur->shared = on; store_all(); fill_folders(); fill_list(); }
static void sh_mail(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    flush();
    char *t, *r, *m = plain(S.cur->text);
    note_lines(S.cur, &t, &r);
    char *es = g_uri_escape_string(t, NULL, FALSE), *eb = g_uri_escape_string(m, NULL, FALSE), *url = g_strdup_printf("mailto:?subject=%s&body=%s", es, eb);
    GtkUriLauncher *l = gtk_uri_launcher_new(url);
    gtk_uri_launcher_launch(l, GTK_WINDOW(S.win), NULL, NULL, NULL);
    g_object_unref(l);
    set_shared(TRUE);
    g_free(t); g_free(r); g_free(m); g_free(es); g_free(eb); g_free(url);
}
static void sh_copy(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    flush();
    char *m = plain(S.cur->text);
    gdk_clipboard_set_text(gtk_widget_get_clipboard(S.win), m);
    g_free(m);
}
static void on_export(GObject *o, GAsyncResult *r, gpointer u) {
    GFile *f = gtk_file_dialog_save_finish(GTK_FILE_DIALOG(o), r, NULL);
    GError *e = NULL;
    if (f && !g_file_replace_contents(f, u, strlen(u), NULL, FALSE, 0, NULL, NULL, &e)) {
        const char *b[] = {"OK", NULL};
        mac_alert(S.win, MT("Export failed", "Не удалось экспортировать", "Не вдалося експортувати"), e->message, b, NULL, NULL);
        g_error_free(e);
    }
    if (f) g_object_unref(f);
    g_free(u);
}
static void sh_export(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    flush();
    char *t, *r;
    note_lines(S.cur, &t, &r);
    char *n = g_strdup_printf("%.60s.md", g_strdelimit(t, "/\\:*?\"<>|", '-')), *v = g_utf8_make_valid(n, -1);
    GtkFileDialog *d = gtk_file_dialog_new();
    gtk_file_dialog_set_initial_name(d, v);
    gtk_file_dialog_save(d, GTK_WINDOW(S.win), NULL, on_export, markdown(S.cur));
    g_object_unref(d); g_free(t); g_free(r); g_free(n); g_free(v);
}
static void sh_mark(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { set_shared(!S.cur->shared); }
static void on_share(GtkWidget *b, gpointer people) {
    GtkWidget *m = mac_menu(b);
    mac_menu_add(m, MT("Send by Mail…", "Отправить по почте…", "Надіслати поштою…"), FALSE, G_CALLBACK(sh_mail), NULL);
    if (people) mac_menu_add(m, S.cur->shared ? MT("Remove from Shared", "Убрать из общих", "Прибрати з поширених") : MT("Add to Shared", "Добавить в общие", "Додати до поширених"), FALSE, G_CALLBACK(sh_mark), NULL);
    else {
        mac_menu_add(m, MT("Copy Text", "Скопировать текст", "Скопіювати текст"), FALSE, G_CALLBACK(sh_copy), NULL);
        mac_menu_add(m, MT("Export as Markdown…", "Экспорт в Markdown…", "Експорт у Markdown…"), FALSE, G_CALLBACK(sh_export), NULL);
    }
    gtk_popover_popup(GTK_POPOVER(m));
}

/* A menu for a row hangs on the pane, as the action makes the rows anew */
static GtkWidget *row_menu(GtkWidget *row, double x, double y) {
    GtkWidget *pane = gtk_widget_get_parent(gtk_widget_get_ancestor(row, GTK_TYPE_SCROLLED_WINDOW)), *m = mac_menu(pane);
    graphene_point_t p = GRAPHENE_POINT_INIT(x, y), q = p;
    if (!gtk_widget_compute_point(row, pane, &p, &q)) q = p;
    gtk_popover_set_pointing_to(GTK_POPOVER(m), &(GdkRectangle){q.x, q.y, 1, 1});
    gtk_widget_set_halign(m, GTK_ALIGN_START);
    gtk_popover_set_position(GTK_POPOVER(m), GTK_POS_BOTTOM);
    return m;
}

/* ---- Actions with notes ---- */
static Note *arg_note(GtkWidget *b) { Note *n = g_object_get_data(G_OBJECT(b), "note"); return g_ptr_array_find(S.notes, n, NULL) ? n : NULL; }
static void after(void) { store_all(); fill_folders(); fill_list(); }
static void n_pin(GtkWidget *b, gpointer u G_GNUC_UNUSED) { Note *n = arg_note(b); if (n) { n->pinned = !n->pinned; after(); } }
static void n_delete(GtkWidget *b, gpointer u G_GNUC_UNUSED) {
    Note *n = arg_note(b);
    if (!n) return;
    flush();
    if (n == S.cur) open_note(NULL);
    n->deleted = g_get_real_time() / G_USEC_PER_SEC;
    after();
}
static void wipe_answer(int a, gpointer u) {
    if (a || !g_ptr_array_find(S.notes, u, NULL)) return;
    if (u == S.cur) open_note(NULL);
    g_ptr_array_remove(S.notes, u);
    after();
}
static void n_wipe(GtkWidget *b, gpointer u G_GNUC_UNUSED) {
    const char *t[] = {MT("Delete", "Удалить", "Видалити"), MT("Cancel", "Отменить", "Скасувати"), NULL};
    mac_alert(S.win, MT("Delete this note forever?", "Удалить заметку навсегда?", "Видалити нотатку назавжди?"), MT("This cannot be undone.", "Это действие нельзя отменить.", "Цю дію не можна скасувати."), t, wipe_answer, arg_note(b));
}
static void n_recover(GtkWidget *b, gpointer u G_GNUC_UNUSED) {
    Note *n = arg_note(b);
    if (!n) return;
    gboolean ok = !*n->folder;
    for (guint i = 0; i < S.dirs->len; i++) ok |= !strcmp(S.dirs->pdata[i], n->folder);
    if (!ok) { g_free(n->folder); n->folder = g_strdup(""); }
    n->deleted = 0;
    if (n == S.cur) open_note(NULL);
    after();
}
static void n_copy(GtkWidget *b, gpointer u G_GNUC_UNUSED) {
    Note *n = arg_note(b);
    if (!n) return;
    flush();
    Note *c = note_new(n->folder);
    g_free(c->text);
    c->text = g_strdup(n->text);
    json_array_unref(c->spans); json_array_unref(c->objs);
    JsonNode *x = json_node_new(JSON_NODE_ARRAY), *y;
    json_node_set_array(x, n->objs);
    char *s = json_to_string(x, FALSE); /* objects are changed in place: a copy needs its own */
    y = json_from_string(s, NULL);
    c->objs = json_array_ref(json_node_get_array(y)); c->spans = json_array_ref(n->spans);
    g_free(s); json_node_unref(x); json_node_unref(y);
    x = strokes_json(n->strokes);
    strokes_load(c->strokes, json_node_get_array(x));
    json_node_unref(x);
    g_ptr_array_add(S.notes, c);
    after();
}
static void n_move(GtkWidget *b, gpointer u G_GNUC_UNUSED) {
    Note *n = arg_note(b);
    if (!n) return;
    g_free(n->folder);
    n->folder = g_strdup(g_object_get_data(G_OBJECT(b), "dir"));
    after();
}
static void note_menu(GtkWidget *m, Note *n) {
    GtkWidget *b;
#define ADD(t, cb) (b = mac_menu_add(m, t, FALSE, G_CALLBACK(cb), NULL), g_object_set_data(G_OBJECT(b), "note", n))
    if (n->deleted) {
        ADD(MT("Recover", "Восстановить", "Відновити"), n_recover);
        ADD(MT("Delete Forever…", "Удалить навсегда…", "Видалити назавжди…"), n_wipe);
    } else {
        ADD(n->pinned ? MT("Unpin Note", "Открепить заметку", "Відкріпити нотатку") : MT("Pin Note", "Закрепить заметку", "Закріпити нотатку"), n_pin);
        ADD(MT("Duplicate Note", "Дублировать заметку", "Дублювати нотатку"), n_copy);
        ADD(MT("Delete", "Удалить", "Видалити"), n_delete);
        if (S.dirs->len) {
            mac_menu_sep(m);
            for (int i = -1; i < (int)S.dirs->len; i++) {
                const char *d = i < 0 ? "" : S.dirs->pdata[i];
                if (!strcmp(d, n->folder)) continue;
                char *t = g_strdup_printf(MT("Move to “%s”", "Переместить в «%s»", "Перемістити в «%s»"), dir_name(d));
                ADD(t, n_move);
                g_object_set_data_full(G_OBJECT(b), "dir", g_strdup(d), g_free);
                g_free(t);
            }
        }
    }
    gtk_popover_popup(GTK_POPOVER(m));
}
static void on_note_more(GtkWidget *b, gpointer u G_GNUC_UNUSED) {
    if (!S.cur) return;
    GtkWidget *m = mac_menu(b);
    const char *t[] = {MT("Insert Math Results", "Вставлять результаты вычислений", "Вставляти результати обчислень"), MT("Suggest Math Results", "Предлагать результаты вычислений", "Пропонувати результати обчислень"), MT("Math Results Off", "Без результатов вычислений", "Без результатів обчислень")};
    note_menu(m, S.cur);
    mac_menu_sep(m);
    for (int i = 0; i < 3; i++) mac_menu_add(m, t[i], S.math == i, G_CALLBACK(set_results), GINT_TO_POINTER(i));
}
static void on_row_menu(GtkGestureClick *g, int k G_GNUC_UNUSED, double x, double y, gpointer n) {
    note_menu(row_menu(gtk_event_controller_get_widget(GTK_EVENT_CONTROLLER(g)), x, y), n);
}
static void on_new(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    if (!S.folder || !strcmp(S.folder, TRASH)) { g_free(S.folder); S.folder = g_strdup(""); fill_folders(); }
    if (S.query) { g_clear_pointer(&S.query, g_free); gtk_editable_set_text(GTK_EDITABLE(S.search), ""); gtk_widget_set_visible(S.search, FALSE); gtk_widget_set_visible(S.tools, TRUE); }
    Note *n = note_new(S.folder);
    g_ptr_array_add(S.notes, n);
    open_note(n);
    fill_list();
    gtk_widget_grab_focus(S.view);
}
/* What «Math Notes» in Calculator opens: a new note in their own folder */
static void new_math(void) {
    gboolean have = FALSE;
    for (guint i = 0; i < S.dirs->len; i++) have |= !strcmp(S.dirs->pdata[i], MATH);
    if (!have) g_ptr_array_insert(S.dirs, 0, g_strdup(MATH));
    if (S.markup) on_markup(NULL, NULL);
    flush();
    if (drop_empty()) open_note(NULL);
    g_free(S.folder);
    S.folder = g_strdup(MATH);
    fill_folders();
    on_new(NULL, NULL);
    S.para = 0;
}
static void set_sort(GtkWidget *b G_GNUC_UNUSED, gpointer u) { S.sort = GPOINTER_TO_INT(u); fill_list(); }
static void on_list_more(GtkWidget *b, gpointer u G_GNUC_UNUSED) {
    GtkWidget *m = mac_menu(b);
    const char *t[] = {MT("Sort by Date Edited", "По дате изменения", "За датою змінення"), MT("Sort by Date Created", "По дате создания", "За датою створення"), MT("Sort by Title", "По названию", "За назвою")};
    for (guint i = 0; i < 3; i++) mac_menu_add(m, t[i], S.sort == i, G_CALLBACK(set_sort), GINT_TO_POINTER(i));
    gtk_popover_popup(GTK_POPOVER(m));
}

/* ---- List of notes ---- */
static gboolean shown(Note *n) {
    if (S.query && *S.query) {
        if (n->deleted) return FALSE;
        char *a = g_utf8_casefold(n->text, -1), *b = g_utf8_casefold(S.query, -1);
        gboolean ok = strstr(a, b) != NULL;
        g_free(a); g_free(b);
        return ok;
    }
    if (S.folder && !strcmp(S.folder, TRASH)) return n->deleted != 0;
    if (n->deleted) return FALSE;
    return S.folder ? !strcmp(n->folder, S.folder) : n->shared;
}
static int by_order(gconstpointer pa, gconstpointer pb) {
    const Note *a = *(Note *const *)pa, *b = *(Note *const *)pb;
    if (a->pinned != b->pinned) return b->pinned - a->pinned;
    if (S.sort == 2) return g_utf8_collate(a->text, b->text);
    gint64 x = S.sort ? a->made : a->changed, y = S.sort ? b->made : b->changed;
    return (y > x) - (y < x);
}
static char *group_of(Note *n) {
    if (n->pinned) return g_strdup(MT("Pinned", "Закреплённые", "Закріплені"));
    if (S.sort == 2) return g_strdup(MT("Notes", "Заметки", "Нотатки"));
    GDateTime *now = g_date_time_new_now_local(), *d = g_date_time_new_from_unix_local(S.sort ? n->made : n->changed), *day = g_date_time_new_local(g_date_time_get_year(now), g_date_time_get_month(now), g_date_time_get_day_of_month(now), 0, 0, 0);
    gint64 ago = g_date_time_difference(day, d);
    char *r;
    if (ago <= 0) r = g_strdup(MT("Today", "Сегодня", "Сьогодні"));
    else if (ago <= G_TIME_SPAN_DAY) r = g_strdup(MT("Yesterday", "Вчера", "Вчора"));
    else if (ago <= 7 * G_TIME_SPAN_DAY) r = g_strdup(MT("Previous 7 Days", "Последние 7 дней", "Останні 7 днів"));
    else if (ago <= 30 * G_TIME_SPAN_DAY) r = g_strdup(MT("Previous 30 Days", "Последние 30 дней", "Останні 30 днів"));
    else if (g_date_time_get_year(d) == g_date_time_get_year(now)) r = g_date_time_format(d, "%OB");
    else r = g_date_time_format(d, "%Y");
    if (*r) { char *u = g_utf8_strup(r, g_utf8_next_char(r) - r), *t = g_strconcat(u, g_utf8_next_char(r), NULL); g_free(u); g_free(r); r = t; }
    g_date_time_unref(now); g_date_time_unref(d); g_date_time_unref(day);
    return r;
}
static char *when(gint64 t) {
    GDateTime *now = g_date_time_new_now_local(), *d = g_date_time_new_from_unix_local(t), *day = g_date_time_new_local(g_date_time_get_year(now), g_date_time_get_month(now), g_date_time_get_day_of_month(now), 0, 0, 0);
    gint64 ago = g_date_time_difference(day, d);
    char *r = ago <= 0 ? g_date_time_format(d, "%H:%M") : ago <= G_TIME_SPAN_DAY ? g_strdup(MT("Yesterday", "Вчера", "Вчора")) : ago <= 6 * G_TIME_SPAN_DAY ? g_date_time_format(d, "%A") : g_date_time_format(d, "%d.%m.%y");
    g_date_time_unref(now); g_date_time_unref(d); g_date_time_unref(day);
    return r;
}
static void list_header(GtkListBoxRow *r, GtkListBoxRow *before, gpointer u G_GNUC_UNUSED) {
    const char *a = g_object_get_data(G_OBJECT(r), "group"), *b = before ? g_object_get_data(G_OBJECT(before), "group") : NULL;
    gtk_list_box_row_set_header(r, g_strcmp0(a, b) ? mac_label(a, "nt-group", 0) : NULL);
}
static void fill_list(void) {
    GtkWidget *w;
    S.filling = TRUE;
    while ((w = GTK_WIDGET(gtk_list_box_get_row_at_index(GTK_LIST_BOX(S.list), 0)))) gtk_list_box_remove(GTK_LIST_BOX(S.list), w);
    GPtrArray *l = g_ptr_array_new();
    for (guint i = 0; i < S.notes->len; i++) if (shown(S.notes->pdata[i])) g_ptr_array_add(l, S.notes->pdata[i]);
    g_ptr_array_sort(l, by_order);
    for (guint i = 0; i < l->len; i++) {
        Note *n = l->pdata[i];
        char *t, *r, *d = when(n->changed);
        note_lines(n, &t, &r);
        GtkWidget *row = gtk_list_box_row_new(), *b = mac_hbox(NULL), *ic = n->shared ? mac_glyph(G_PEOPLE, 14) : mac_hbox(NULL), *v = mac_vbox(NULL), *h = mac_hbox(NULL), *a = mac_label(t, "nt-ct", 0), *e = mac_label(r, "nt-ce", 0);
        gtk_widget_set_size_request(ic, 25, 16);
        gtk_widget_set_valign(ic, GTK_ALIGN_START);
        if (n->shared) gtk_widget_set_margin_top(ic, 1);
        gtk_label_set_ellipsize(GTK_LABEL(a), PANGO_ELLIPSIZE_END); gtk_label_set_ellipsize(GTK_LABEL(e), PANGO_ELLIPSIZE_END);
        gtk_widget_set_hexpand(e, TRUE);
        gtk_box_append(GTK_BOX(h), mac_label(d, "nt-cd", 0)); gtk_box_append(GTK_BOX(h), e);
        gtk_box_append(GTK_BOX(v), a); gtk_box_append(GTK_BOX(v), h);
        gtk_widget_set_valign(b, GTK_ALIGN_CENTER);
        gtk_box_append(GTK_BOX(b), ic); gtk_box_append(GTK_BOX(b), v);
        gtk_list_box_row_set_child(GTK_LIST_BOX_ROW(row), b);
        g_object_set_data(G_OBJECT(row), "note", n);
        g_object_set_data_full(G_OBJECT(row), "group", group_of(n), g_free);
        GtkGesture *g = gtk_gesture_click_new();
        gtk_gesture_single_set_button(GTK_GESTURE_SINGLE(g), GDK_BUTTON_SECONDARY);
        g_signal_connect(g, "pressed", G_CALLBACK(on_row_menu), n);
        gtk_widget_add_controller(row, GTK_EVENT_CONTROLLER(g));
        gtk_list_box_append(GTK_LIST_BOX(S.list), row);
        if (n == S.cur) gtk_list_box_select_row(GTK_LIST_BOX(S.list), GTK_LIST_BOX_ROW(row));
        g_free(t); g_free(r); g_free(d);
    }
    gtk_label_set_text(GTK_LABEL(S.lt_title), S.query && *S.query ? MT("Search", "Поиск", "Пошук") : !S.folder ? MT("Shared", "Общие", "Поширені") : !strcmp(S.folder, TRASH) ? MT("Recently Deleted", "Недавно удалённые", "Недавно видалені") : dir_name(S.folder));
    char *c = g_strdup_printf("%u %s", l->len, mac_plural(l->len, MT("note", "заметка", "нотатка"), MT("notes", "заметки", "нотатки"), MT("notes", "заметок", "нотаток")));
    gtk_label_set_text(GTK_LABEL(S.lt_sub), c);
    g_free(c);
    g_ptr_array_unref(l);
    S.filling = FALSE;
}
static gboolean refill(gpointer u G_GNUC_UNUSED) { fill_folders(); fill_list(); return G_SOURCE_REMOVE; }
static void on_note_row(GtkListBox *l G_GNUC_UNUSED, GtkListBoxRow *r, gpointer u G_GNUC_UNUSED) {
    if (S.filling || !r) return;
    Note *n = g_object_get_data(G_OBJECT(r), "note"), *old = S.cur;
    guint cnt = S.notes->len;
    open_note(n);
    if (old && cnt != S.notes->len) g_idle_add(refill, NULL); /* an empty note was dropped */
}

/* ---- Folders ---- */
static void on_folder(GtkListBox *l G_GNUC_UNUSED, GtkListBoxRow *r, gpointer u G_GNUC_UNUSED) {
    if (S.filling || !r) return;
    const char *d = g_object_get_data(G_OBJECT(r), "dir");
    if (!g_strcmp0(d, S.folder)) return;
    g_free(S.folder);
    S.folder = g_strdup(d);
    flush();
    if (drop_empty()) { store_all(); g_idle_add(refill, NULL); }
    open_note(NULL);
    fill_list();
    GtkListBoxRow *f = gtk_list_box_get_row_at_index(GTK_LIST_BOX(S.list), 0);
    if (f) gtk_list_box_select_row(GTK_LIST_BOX(S.list), f);
}
static void name_done(GtkWidget *e, gpointer u) {
    GtkWidget *en = GTK_IS_ENTRY(e) ? e : g_object_get_data(G_OBJECT(e), "entry");
    char *n = g_strstrip(g_strdup(gtk_editable_get_text(GTK_EDITABLE(en)))), *old = u;
    gboolean ok = *n && strcmp(n, main_dir()) && strcmp(n, dir_name(MATH)) && *n != 1 && *n != 2;
    for (guint i = 0; i < S.dirs->len; i++) ok &= !!strcmp(S.dirs->pdata[i], n);
    if (!ok) { gtk_widget_error_bell(en); g_free(n); return; }
    if (old) {
        for (guint i = 0; i < S.dirs->len; i++) if (!strcmp(S.dirs->pdata[i], old)) { char *was = S.dirs->pdata[i]; S.dirs->pdata[i] = g_strdup(n); if (was != old) g_free(was); }
        for (guint i = 0; i < S.notes->len; i++) { Note *x = S.notes->pdata[i]; if (!strcmp(x->folder, old)) { g_free(x->folder); x->folder = g_strdup(n); } }
    } else g_ptr_array_add(S.dirs, g_strdup(n));
    g_free(S.folder);
    S.folder = n;
    if (!old) open_note(NULL);
    mac_sheet_close(e);
    after();
}
static void folder_sheet(const char *old) {
    GtkWidget *b = mac_vbox("nt-name"), *e = gtk_entry_new(), *r = mac_hbox(NULL), *ok;
    char *o = g_strdup(old);
    g_object_set_data_full(G_OBJECT(b), "old", o, g_free);
    gtk_editable_set_text(GTK_EDITABLE(e), old ? old : MT("New Folder", "Новая папка", "Нова тека"));
    gtk_widget_add_css_class(e, "nt-entry");
    gtk_box_append(GTK_BOX(b), mac_label(old ? MT("Rename Folder", "Переименовать папку", "Перейменувати теку") : MT("New Folder", "Новая папка", "Нова тека"), "ma-title", 0));
    gtk_box_append(GTK_BOX(b), e);
    gtk_box_set_spacing(GTK_BOX(r), 10);
    gtk_widget_set_halign(r, GTK_ALIGN_END);
    gtk_box_append(GTK_BOX(r), mac_button(MT("Cancel", "Отменить", "Скасувати"), NULL, G_CALLBACK(close_sheet), NULL));
    gtk_box_append(GTK_BOX(r), ok = mac_button("OK", "ma-default", G_CALLBACK(name_done), o));
    g_object_set_data(G_OBJECT(ok), "entry", e);
    g_signal_connect(e, "activate", G_CALLBACK(name_done), o);
    gtk_box_append(GTK_BOX(b), r);
    mac_sheet(S.win, b, NULL);
    gtk_widget_grab_focus(e);
}
static void on_new_folder(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { folder_sheet(NULL); }
static void f_rename(GtkWidget *b, gpointer u G_GNUC_UNUSED) { folder_sheet(g_object_get_data(G_OBJECT(b), "dir")); }
static void f_delete(GtkWidget *b, gpointer u G_GNUC_UNUSED) {
    char *d = g_strdup(g_object_get_data(G_OBJECT(b), "dir"));
    open_note(NULL);
    for (guint i = 0; i < S.notes->len; i++) { Note *n = S.notes->pdata[i]; if (!strcmp(n->folder, d) && !n->deleted) n->deleted = g_get_real_time() / G_USEC_PER_SEC; }
    for (guint i = 0; i < S.dirs->len; i++) if (!strcmp(S.dirs->pdata[i], d)) g_ptr_array_remove_index(S.dirs, i--);
    g_free(S.folder);
    S.folder = g_strdup("");
    g_free(d);
    after();
}
static void folder_menu(GtkGestureClick *g, int k G_GNUC_UNUSED, double x, double y, gpointer u G_GNUC_UNUSED) {
    GtkWidget *w = gtk_event_controller_get_widget(GTK_EVENT_CONTROLLER(g)), *m = row_menu(w, x, y), *a = mac_menu_add(m, MT("Rename Folder…", "Переименовать папку…", "Перейменувати теку…"), FALSE, G_CALLBACK(f_rename), NULL),
        *b = mac_menu_add(m, MT("Delete Folder", "Удалить папку", "Видалити теку"), FALSE, G_CALLBACK(f_delete), NULL);
    char *d = g_object_get_data(G_OBJECT(w), "dir");
    gtk_widget_set_visible(a, strcmp(d, MATH) != 0);
    g_object_set_data_full(G_OBJECT(a), "dir", g_strdup(d), g_free); g_object_set_data_full(G_OBJECT(b), "dir", g_strdup(d), g_free);
    gtk_popover_popup(GTK_POPOVER(m));
}
static void folder_row(const char *dir, const char *name, MacGlyph g, guint count) {
    GtkWidget *r = gtk_list_box_row_new(), *b = mac_hbox(NULL), *i = mac_glyph(g, 18), *l = mac_label(name, "nt-fn", 0);
    char c[16];
    snprintf(c, sizeof c, "%u", count);
    if (g == G_PEOPLE) {
        GtkWidget *sq = mac_vbox("nt-blue");
        mac_glyph_set(i, g);
        gtk_widget_set_size_request(i, 15, 15);
        gtk_widget_set_vexpand(i, TRUE);
        gtk_box_append(GTK_BOX(sq), i);
        gtk_widget_set_size_request(sq, 20, 20);
        gtk_widget_set_valign(sq, GTK_ALIGN_CENTER);
        i = sq;
    }
    gtk_label_set_ellipsize(GTK_LABEL(l), PANGO_ELLIPSIZE_END);
    gtk_widget_set_hexpand(l, TRUE);
    gtk_box_append(GTK_BOX(b), i); gtk_box_append(GTK_BOX(b), l); gtk_box_append(GTK_BOX(b), mac_label(c, "nt-fc", 1));
    gtk_list_box_row_set_child(GTK_LIST_BOX_ROW(r), b);
    g_object_set_data_full(G_OBJECT(r), "dir", g_strdup(dir), g_free);
    if (dir && *dir && strcmp(dir, TRASH)) {
        GtkGesture *k = gtk_gesture_click_new();
        gtk_gesture_single_set_button(GTK_GESTURE_SINGLE(k), GDK_BUTTON_SECONDARY);
        g_signal_connect(k, "pressed", G_CALLBACK(folder_menu), NULL);
        gtk_widget_add_controller(r, GTK_EVENT_CONTROLLER(k));
    }
    gtk_list_box_append(GTK_LIST_BOX(S.folders), r);
    if (!g_strcmp0(dir, S.folder)) gtk_list_box_select_row(GTK_LIST_BOX(S.folders), GTK_LIST_BOX_ROW(r));
}
static void folder_header(GtkListBoxRow *r, GtkListBoxRow *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    const char *d = g_object_get_data(G_OBJECT(r), "dir");
    gtk_list_box_row_set_header(r, d && !*d ? mac_label(MT("On My Mac", "На моём Mac", "На моєму Mac"), "nt-acc", 0) : NULL);
}
static void fill_folders(void) {
    GtkWidget *w;
    guint sh = 0, tr = 0, mn = 0;
    S.filling = TRUE;
    while ((w = GTK_WIDGET(gtk_list_box_get_row_at_index(GTK_LIST_BOX(S.folders), 0)))) gtk_list_box_remove(GTK_LIST_BOX(S.folders), w);
    for (guint i = 0; i < S.notes->len; i++) { Note *n = S.notes->pdata[i]; if (n->deleted) tr++; else { sh += n->shared; mn += !*n->folder; } }
    if (!sh && !S.folder) S.folder = g_strdup("");
    if (!tr && S.folder && !strcmp(S.folder, TRASH)) { g_free(S.folder); S.folder = g_strdup(""); }
    if (sh) folder_row(NULL, MT("Shared", "Общие", "Поширені"), G_PEOPLE, sh);
    folder_row("", main_dir(), G_FOLDER, mn);
    for (guint i = 0; i < S.dirs->len; i++) {
        guint c = 0;
        for (guint k = 0; k < S.notes->len; k++) { Note *n = S.notes->pdata[k]; c += !n->deleted && !strcmp(n->folder, S.dirs->pdata[i]); }
        folder_row(S.dirs->pdata[i], dir_name(S.dirs->pdata[i]), strcmp(S.dirs->pdata[i], MATH) ? G_FOLDER : G_MATHNOTE, c);
    }
    if (tr) folder_row(TRASH, MT("Recently Deleted", "Недавно удалённые", "Недавно видалені"), G_TRASH, tr);
    S.filling = FALSE;
}

/* ---- Window ---- */
static void on_toggle(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    gboolean v = !gtk_widget_get_visible(S.side);
    gtk_widget_set_visible(S.side, v);
    gtk_widget_set_visible(S.lt_traffic, !v);
    gtk_widget_set_visible(S.lt_toggle, !v);
}
static void end_search(void) {
    gtk_editable_set_text(GTK_EDITABLE(S.search), "");
    g_clear_pointer(&S.query, g_free);
    gtk_widget_set_visible(S.search, FALSE);
    gtk_widget_set_visible(S.tools, TRUE);
    fill_list();
}
static void on_search(GtkEditable *e, gpointer u G_GNUC_UNUSED) {
    if (!gtk_widget_get_visible(S.search)) return;
    g_free(S.query);
    S.query = g_strdup(gtk_editable_get_text(e));
    fill_list();
    S.loading = TRUE;
    find_links();
    S.loading = FALSE;
}
static void on_search_btn(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    if (gtk_widget_get_visible(S.search)) { end_search(); return; }
    gtk_widget_set_visible(S.tools, FALSE);
    gtk_widget_set_visible(S.search, TRUE);
    gtk_widget_grab_focus(S.search);
}
static gboolean win_key(GtkEventControllerKey *k G_GNUC_UNUSED, guint key, guint code G_GNUC_UNUSED, GdkModifierType st, gpointer u G_GNUC_UNUSED) {
    gboolean cmd = st & (GDK_CONTROL_MASK | GDK_SUPER_MASK), sh = st & GDK_SHIFT_MASK;
    key = gdk_keyval_to_lower(key);
    if (cmd && key == GDK_KEY_n) { if (sh) folder_sheet(NULL); else on_new(NULL, NULL); }
    else if (cmd && key == GDK_KEY_f) { if (!gtk_widget_get_visible(S.search)) on_search_btn(NULL, NULL); }
    else if (key == GDK_KEY_Escape && gtk_widget_get_visible(S.search)) end_search();
    else if (key == GDK_KEY_Escape && S.markup) on_markup(NULL, NULL);
    else if (cmd && sh && key == GDK_KEY_l && S.cur && !S.cur->deleted) on_checklist(NULL, NULL);
    else if (cmd && (key == GDK_KEY_w || key == GDK_KEY_q)) gtk_window_close(GTK_WINDOW(S.win));
    else return FALSE;
    return TRUE;
}
static gboolean on_close(GtkWindow *w G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    flush();
    if (drop_empty()) store_all();
    return FALSE;
}
static void look(GtkWidget *w, gpointer u G_GNUC_UNUSED) {
    GdkRGBA k;
    gtk_widget_get_color(S.view, &k);
    gboolean dark = k.red + k.green + k.blue > 1.5;
    static gboolean first = TRUE;
    if (dark) gtk_widget_add_css_class(w, "nt-dark");
    else gtk_widget_remove_css_class(w, "nt-dark");
    if (first) { S.color = dark ? (GdkRGBA){1, 1, 1, 1} : (GdkRGBA){0, 0, 0, 1}; gtk_widget_queue_draw(S.dot); }
    first = FALSE;
}
static GtkWidget *circle(MacGlyph g, const char *tip, GCallback cb) {
    GtkWidget *c = mac_capsule(mac_tool(g, tip, cb, NULL), NULL);
    gtk_widget_add_css_class(c, "nt-circle");
    return c;
}

static const char *CSS =
    "window.nt-win { font-size: 13px; }\n"
    ".nt-win .ma-capsule { min-height: 36px; padding: 0; background-color: white; box-shadow: 0 0 0 .5px alpha(black, .07), 0 1px 9px alpha(black, .08); }\n"
    ".nt-win.nt-dark .ma-capsule { background-color: mix(@window_bg_color, white, .1); box-shadow: inset 0 0 0 .5px alpha(white, .16), 0 1px 9px alpha(black, .16); }\n"
    ".nt-win .nt-side .ma-capsule { background-color: alpha(white, .72); } .nt-win.nt-dark .nt-side .ma-capsule { background-color: alpha(white, .1); }\n"
    "window.nt-win .nt-circle > button.ma-tool { min-width: 36px; min-height: 36px; margin: 0; padding: 0; }\n"
    "window.nt-win .nt-cap > button.ma-tool { min-width: 32px; min-height: 32px; margin: 2px; padding: 0; }\n"
    ".nt-win .nt-aa { font-size: 15px; font-weight: 500; }\n"
    ".nt-win .nt-side { background: none; min-width: 228px; }\n"
    ".nt-win .nt-stop { padding: 8px 8px 0 16px; min-height: 36px; }\n"
    ".nt-win .nt-side list { background: none; padding: 8px 10px; }\n"
    ".nt-win .nt-side row { min-height: 30px; padding: 0 11px 0 4px; margin: 0; border-radius: 8px; background: none; color: @window_fg_color; outline: none; box-shadow: none; }\n"
    ".nt-win .nt-side row:selected { background-color: alpha(@window_fg_color, .08); }\n"
    ".nt-win .nt-fn { margin-left: 6px; font-weight: 500; } .nt-win .nt-side row:selected .nt-fn { font-weight: 600; }\n"
    ".nt-win .nt-fc { color: alpha(@window_fg_color, .42); }\n"
    ".nt-win .nt-blue { background-color: #0a84ff; border-radius: 5px; color: white; }\n"
    ".nt-win .nt-acc { font-size: 11px; font-weight: 700; color: alpha(@window_fg_color, .5); padding: 14px 6px 4px; }\n"
    ".nt-win .nt-mid { background-color: white; min-width: 281px; }\n"
    ".nt-win .nt-ltop { padding: 8px 9px 0 20px; min-height: 36px; }\n"
    ".nt-win .nt-lt { font-size: 13px; font-weight: 700; } .nt-win .nt-ls { font-size: 11px; color: alpha(@window_fg_color, .55); }\n"
    ".nt-win .nt-mid list { background: none; padding-bottom: 12px; }\n"
    ".nt-win .nt-group { font-size: 14px; font-weight: 700; padding: 15px 17px 9px; margin-bottom: 10px; border-bottom: 1px solid alpha(@window_fg_color, .1); }\n"
    ".nt-win .nt-mid row { min-height: 55px; padding: 0 12px 0 0; margin: 0 12px 0 10px; border-radius: 9px; background: none; color: @window_fg_color; outline: none; box-shadow: none; }\n"
    ".nt-win .nt-mid row:selected { background-color: #fce07c; } .nt-win.nt-dark .nt-mid row:selected { background-color: #94771c; }\n"
    ".nt-win .nt-ct { font-weight: 700; } .nt-win .nt-cd { font-size: 12px; margin-right: 8px; } .nt-win .nt-ce { font-size: 12px; color: alpha(@window_fg_color, .55); }\n"
    ".nt-win .nt-edit { background-color: white; border-left: 1px solid alpha(@window_fg_color, .12); }\n"
    ".nt-win .nt-top { padding: 8px 7px 14px 8px; background-image: linear-gradient(to bottom, white 58%, alpha(white, 0)); }\n"
    ".nt-win.nt-dark .nt-mid, .nt-win.nt-dark .nt-edit, .nt-win.nt-dark .nt-low { background-color: @window_bg_color; } .nt-win.nt-dark .nt-top { background-image: linear-gradient(to bottom, @window_bg_color 58%, alpha(@window_bg_color, 0)); }\n"
    ".nt-win textview.nt-text, .nt-win textview.nt-text > text { background: none; font-size: 13px; color: alpha(@window_fg_color, .88); }\n"
    ".nt-win .nt-stamp { font-size: 11px; color: alpha(@window_fg_color, .45); }\n"
    ".nt-win .nt-none { font-size: 20px; font-weight: 600; color: alpha(@window_fg_color, .35); }\n"
    ".nt-win .nt-low { background-color: white; border-top: 1px solid alpha(@window_fg_color, .07); padding: 8px 0; }\n"
    ".nt-win .nt-marks { min-height: 34px; padding: 0 8px; }\n"
    "window.nt-win .nt-marks > button.ma-tool { min-width: 30px; min-height: 28px; margin: 3px; padding: 0; }\n"
    "window.nt-win .nt-marks > button.nt-on { background-color: @window_fg_color; color: @window_bg_color; }\n"
    ".nt-win .nt-marks > separator { margin: 0 6px; min-width: 1px; background-color: alpha(@window_fg_color, .12); }\n"
    "popover.nt-tools > contents { border-radius: 16px; padding: 4px; }\n"
    "popover.nt-tools button.ma-item { min-height: 30px; font-size: 14px; font-weight: 500; }\n"
    ".nt-widths { background-color: alpha(currentColor, .1); border-radius: 13px; padding: 7px 4px; margin-bottom: 3px; }\n"
    ".nt-widths button, .nt-biu button, .nt-colors button { min-width: 24px; min-height: 24px; padding: 0; border: none; border-radius: 6px; background: none; box-shadow: none; }\n"
    ".nt-widths button.on { background-color: @window_fg_color; color: @window_bg_color; }\n"
    ".nt-biu { padding: 2px 4px 6px; } .nt-biu button { min-height: 28px; font-size: 15px; font-weight: 400; margin: 0 2px; background-color: alpha(currentColor, .08); } .nt-biu button.on { background-color: alpha(#ffcc00, .55); }\n"
    ".nt-colors { padding: 6px; } .nt-colors button { margin: 2px; }\n"
    "popover.ma-menu button.nt-s1 { font-size: 22px; font-weight: 700; } popover.ma-menu button.nt-s2 { font-size: 17px; font-weight: 700; } popover.ma-menu button.nt-s3 { font-weight: 700; } popover.ma-menu button.nt-s5 { font-family: monospace; }\n"
    ".nt-win checkbutton.nt-check { padding: 0; margin: 0 7px -3px 0; min-height: 0; } .nt-win checkbutton.nt-check > check { min-width: 15px; min-height: 15px; padding: 0; margin: 0; border-radius: 99px; background-image: none; background-color: transparent; border: none; box-shadow: inset 0 0 0 1.3px alpha(@window_fg_color, .35); -gtk-icon-size: 12px; }\n"
    ".nt-win checkbutton.nt-check > check:checked { background-color: #f5b800; box-shadow: none; color: white; }\n"
    ".nt-win .nt-table { border-top: 1px solid alpha(@window_fg_color, .2); border-left: 1px solid alpha(@window_fg_color, .2); margin: 6px 0; }\n"
    ".nt-win .nt-cell { padding: 6px 8px; border-right: 1px solid alpha(@window_fg_color, .2); border-bottom: 1px solid alpha(@window_fg_color, .2); font-size: 13px; }\n"
    ".nt-win .nt-cell:focus-within, .nt-win .nt-cell:focus { box-shadow: inset 0 0 0 2px #f5b800; }\n"
    ".nt-win .nt-image { border-radius: 8px; margin: 6px 0; } .nt-win .nt-file { padding: 8px 14px 8px 10px; margin: 6px 0; border-radius: 10px; background-color: alpha(@window_fg_color, .07); }\n"
    ".nt-win .nt-sign, .nt-win .nt-name { padding: 18px; } .nt-win .nt-sign > *, .nt-win .nt-name > * { margin-top: 12px; } .nt-win .nt-pad { border-radius: 10px; background-color: alpha(@window_fg_color, .05); }\n"
    ".nt-win entry.nt-entry { min-width: 260px; }\n"
    ".nt-win .nt-graph { margin: 8px 0; border-radius: 12px; font-size: 11px; color: @window_fg_color; background-color: alpha(@window_fg_color, .035); box-shadow: inset 0 0 0 1px alpha(@window_fg_color, .12); }\n"
    ".nt-win .ma-capsule.nt-gpop { min-height: 30px; } .nt-win .nt-gpop > button { min-height: 24px; margin: 3px; padding: 0 11px; border: none; border-radius: 99px; background: none; box-shadow: none; font-weight: 500; font-size: 13px; color: @window_fg_color; } .nt-win .nt-gpop > button:hover { background-color: alpha(@window_fg_color, .08); }\n"
    "popover.nt-arrows > contents { min-width: 0; padding: 3px; }\n"
    ".nt-win .nt-step button.ma-tool { min-width: 26px; min-height: 24px; padding: 0; margin: 0 1px; }\n";

static GtkTextTag *mk_tag(int i, const char *prop, ...) {
    va_list ap;
    S.tag[i] = gtk_text_buffer_create_tag(S.buf, TAGS[i], NULL);
    va_start(ap, prop);
    g_object_set_valist(G_OBJECT(S.tag[i]), prop, ap);
    va_end(ap);
    return S.tag[i];
}
static void on_activate(GtkApplication *app, gpointer u G_GNUC_UNUSED) {
    if (S.win) { gtk_window_present(GTK_WINDOW(S.win)); return; }
    S.folder = g_strdup("");
    S.tool = T_MONO; S.width = WIDTHS[0];
    S.math = MR_SUGGEST;
    math_init();
    load_all();
    S.win = mac_window(app, main_dir(), 1000, 660, "nt-win");
    mac_css(CSS);
    gtk_widget_set_size_request(S.win, 860, 420);
    GtkWidget *box = mac_hbox(NULL), *top, *w, *t;

    /* Folders on the glass */
    S.side = mac_vbox("mac-du-sidebar");
    gtk_widget_add_css_class(S.side, "nt-side");
    top = mac_hbox("nt-stop");
    gtk_box_set_spacing(GTK_BOX(top), 8);
    gtk_box_append(GTK_BOX(top), mac_traffic());
    gtk_box_append(GTK_BOX(top), mac_spacer());
    gtk_box_append(GTK_BOX(top), circle(G_FOLDER_PLUS, MT("New Folder", "Новая папка", "Нова тека"), G_CALLBACK(on_new_folder)));
    gtk_box_append(GTK_BOX(top), circle(G_SIDEBAR, MT("Hide Folders", "Скрыть папки", "Сховати теки"), G_CALLBACK(on_toggle)));
    gtk_box_append(GTK_BOX(S.side), mac_drag(top));
    S.folders = gtk_list_box_new();
    gtk_list_box_set_header_func(GTK_LIST_BOX(S.folders), folder_header, NULL, NULL);
    g_signal_connect(S.folders, "row-selected", G_CALLBACK(on_folder), NULL);
    w = gtk_scrolled_window_new();
    gtk_scrolled_window_set_policy(GTK_SCROLLED_WINDOW(w), GTK_POLICY_NEVER, GTK_POLICY_AUTOMATIC);
    gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(w), S.folders);
    gtk_widget_set_vexpand(w, TRUE);
    gtk_box_append(GTK_BOX(S.side), w);
    gtk_box_append(GTK_BOX(box), S.side);

    /* Notes of the folder */
    GtkWidget *mid = mac_vbox("nt-mid");
    top = mac_hbox("nt-ltop");
    gtk_box_set_spacing(GTK_BOX(top), 8);
    gtk_box_append(GTK_BOX(top), S.lt_traffic = mac_traffic());
    gtk_box_append(GTK_BOX(top), S.lt_toggle = circle(G_SIDEBAR, MT("Show Folders", "Показать папки", "Показати теки"), G_CALLBACK(on_toggle)));
    gtk_widget_set_visible(S.lt_traffic, FALSE); gtk_widget_set_visible(S.lt_toggle, FALSE);
    w = mac_vbox(NULL);
    gtk_widget_set_valign(w, GTK_ALIGN_CENTER);
    gtk_widget_set_hexpand(w, TRUE);
    gtk_box_append(GTK_BOX(w), S.lt_title = mac_label("", "nt-lt", 0)); gtk_box_append(GTK_BOX(w), S.lt_sub = mac_label("", "nt-ls", 0));
    gtk_label_set_ellipsize(GTK_LABEL(S.lt_title), PANGO_ELLIPSIZE_END);
    gtk_box_append(GTK_BOX(top), w);
    gtk_box_append(GTK_BOX(top), circle(G_MORE, MT("View", "Вид", "Вигляд"), G_CALLBACK(on_list_more)));
    gtk_box_append(GTK_BOX(mid), mac_drag(top));
    S.list = gtk_list_box_new();
    gtk_list_box_set_header_func(GTK_LIST_BOX(S.list), list_header, NULL, NULL);
    g_signal_connect(S.list, "row-selected", G_CALLBACK(on_note_row), NULL);
    w = gtk_scrolled_window_new();
    gtk_scrolled_window_set_policy(GTK_SCROLLED_WINDOW(w), GTK_POLICY_NEVER, GTK_POLICY_AUTOMATIC);
    gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(w), S.list);
    gtk_widget_set_vexpand(w, TRUE);
    gtk_box_append(GTK_BOX(mid), w);
    gtk_widget_set_hexpand(mid, FALSE);
    gtk_box_append(GTK_BOX(box), mid);

    /* The note: the text runs under the buttons */
    GtkWidget *ed = gtk_overlay_new(), *col = mac_vbox(NULL), *page = gtk_overlay_new();
    gtk_widget_add_css_class(ed, "nt-edit");
    gtk_widget_set_hexpand(ed, TRUE);
    S.view = gtk_text_view_new();
    S.buf = gtk_text_view_get_buffer(GTK_TEXT_VIEW(S.view));
    gtk_widget_add_css_class(S.view, "nt-text");
    gtk_text_view_set_wrap_mode(GTK_TEXT_VIEW(S.view), GTK_WRAP_WORD_CHAR);
    gtk_text_view_set_left_margin(GTK_TEXT_VIEW(S.view), 23); gtk_text_view_set_right_margin(GTK_TEXT_VIEW(S.view), 22);
    gtk_text_view_set_top_margin(GTK_TEXT_VIEW(S.view), 84); gtk_text_view_set_bottom_margin(GTK_TEXT_VIEW(S.view), 40);
    gtk_text_view_set_pixels_below_lines(GTK_TEXT_VIEW(S.view), 1);
    PangoTabArray *tabs = pango_tab_array_new_with_positions(1, TRUE, PANGO_TAB_LEFT, 20);
    gtk_text_view_set_tabs(GTK_TEXT_VIEW(S.view), tabs);
    pango_tab_array_free(tabs);
    mk_tag(B_BOLD, "weight", 700, NULL); mk_tag(B_ITALIC, "style", PANGO_STYLE_ITALIC, NULL); mk_tag(B_UNDER, "underline", PANGO_UNDERLINE_SINGLE, NULL); mk_tag(B_STRIKE, "strikethrough", TRUE, NULL);
    mk_tag(P_TITLE, "weight", 700, "scale", 1.75, "pixels-below-lines", 5, NULL); mk_tag(P_HEAD, "weight", 700, "scale", 1.32, "pixels-above-lines", 6, "pixels-below-lines", 3, NULL);
    mk_tag(P_SUB, "weight", 700, "scale", 1.08, "pixels-above-lines", 3, NULL); mk_tag(P_MONO, "family", "monospace", "scale", .95, NULL); mk_tag(P_QUOTE, "left-margin", 40, "foreground", "#8e8e93", NULL);
    mk_tag(X_LINK, "foreground", "#8aa4dc", "underline", PANGO_UNDERLINE_SINGLE, NULL); mk_tag(X_DONE, "foreground", "#8e8e93", NULL); mk_tag(X_ANS, "foreground-rgba", &mac_accent, NULL); mac_accent_changed = math_accent; mk_tag(X_FIND, "background", "#ffd60a", "foreground", "black", NULL);
    gtk_widget_set_vexpand(S.view, TRUE);
    gtk_overlay_set_child(GTK_OVERLAY(page), S.view);
    S.stamp = mac_label("", "nt-stamp", .5);
    gtk_widget_set_valign(S.stamp, GTK_ALIGN_START);
    gtk_widget_set_margin_top(S.stamp, 58);
    gtk_widget_set_can_target(S.stamp, FALSE);
    gtk_overlay_add_overlay(GTK_OVERLAY(page), S.stamp);
    S.layer = gtk_drawing_area_new();
    gtk_widget_set_focusable(S.layer, TRUE);
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(S.layer), draw_layer, NULL, NULL);
    gtk_widget_set_has_tooltip(S.layer, TRUE);
    g_signal_connect(S.layer, "query-tooltip", G_CALLBACK(ink_tip), NULL);
    gtk_overlay_add_overlay(GTK_OVERLAY(page), S.layer);
    gtk_overlay_add_overlay(GTK_OVERLAY(page), graph_pop());
    GtkWidget *sc = gtk_scrolled_window_new();
    gtk_scrolled_window_set_policy(GTK_SCROLLED_WINDOW(sc), GTK_POLICY_NEVER, GTK_POLICY_AUTOMATIC);
    gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(sc), page);
    gtk_widget_set_vexpand(sc, TRUE);
    S.over = gtk_overlay_new();
    gtk_overlay_set_child(GTK_OVERLAY(S.over), sc);
    gtk_box_append(GTK_BOX(col), S.over);

    S.bar = mac_vbox("nt-low");
    t = mac_hbox("ma-capsule");
    gtk_widget_add_css_class(t, "nt-marks");
    gtk_widget_set_halign(t, GTK_ALIGN_CENTER);
    static GtkWidget *bb[6];
    const char *bn[] = {MT("Select", "Выделить", "Виділити"), MT("Choose a drawing tool", "Выбрать инструмент", "Вибрати інструмент"), MT("Color", "Цвет", "Колір"), MT("Shapes", "Фигуры", "Фігури"), MT("Text Box", "Текст", "Текст"), MT("Signature", "Подпись", "Підпис")};
    const MacGlyph bg[] = {G_LASSO, G_MONOLINE, G_CLOSE, G_SHAPES, G_TEXTBOX, G_SIGNATURE};
    for (int i = 0; i < 6; i++) {
        if (i == 3) gtk_box_append(GTK_BOX(t), gtk_separator_new(GTK_ORIENTATION_VERTICAL));
        bb[i] = mac_tool(bg[i], bn[i], G_CALLBACK(on_bar), GINT_TO_POINTER(i));
        gtk_box_append(GTK_BOX(t), bb[i]);
    }
    S.tool_btn = bb[1];
    w = mac_hbox(NULL);
    gtk_widget_set_halign(w, GTK_ALIGN_CENTER);
    gtk_widget_set_margin_start(w, 6); gtk_widget_set_margin_end(w, 4);
    gtk_box_append(GTK_BOX(w), S.tool_icon = mac_glyph(G_MONOLINE, 18)); gtk_box_append(GTK_BOX(w), mac_glyph(G_CHEVDOWN, 13));
    gtk_button_set_child(GTK_BUTTON(bb[1]), w);
    S.dot = gtk_drawing_area_new();
    gtk_widget_set_size_request(S.dot, 19, 19);
    gtk_widget_set_halign(S.dot, GTK_ALIGN_CENTER); gtk_widget_set_valign(S.dot, GTK_ALIGN_CENTER);
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(S.dot), draw_dot, NULL, NULL);
    gtk_button_set_child(GTK_BUTTON(bb[2]), S.dot);
    g_object_set_data(G_OBJECT(S.bar), "btn", bb);
    gtk_box_append(GTK_BOX(S.bar), t);
    gtk_box_append(GTK_BOX(col), S.bar);
    S.empty = mac_label(MT("No Note Selected", "Заметка не выбрана", "Нотатку не вибрано"), "nt-none", .5);
    gtk_widget_set_vexpand(S.empty, TRUE);
    gtk_box_append(GTK_BOX(col), S.empty);
    gtk_overlay_set_child(GTK_OVERLAY(ed), col);

    top = mac_hbox("nt-top");
    gtk_widget_set_valign(top, GTK_ALIGN_START);
    gtk_box_append(GTK_BOX(top), circle(G_COMPOSE, MT("New Note", "Новая заметка", "Нова нотатка"), G_CALLBACK(on_new)));
    S.tools = mac_hbox(NULL);
    gtk_widget_set_hexpand(S.tools, TRUE);
    S.aa = S.lock[0] = gtk_button_new_with_label("Aa");
    gtk_widget_add_css_class(S.aa, "ma-tool"); gtk_widget_add_css_class(S.aa, "nt-aa");
    gtk_widget_set_tooltip_text(S.aa, MT("Format", "Формат", "Формат"));
    g_signal_connect(S.aa, "clicked", G_CALLBACK(on_aa), NULL);
    S.lock[1] = mac_tool(G_CHECKLIST, MT("Checklist", "Список с отметками", "Список із позначками"), G_CALLBACK(on_checklist), NULL);
    S.lock[2] = mac_tool(G_TABLE, MT("Table", "Таблица", "Таблиця"), G_CALLBACK(on_table), NULL);
    S.lock[3] = mac_tool(G_CLIP, MT("Attach", "Прикрепить", "Прикріпити"), G_CALLBACK(on_attach), NULL);
    S.lock[4] = mac_tool(G_MARKUP, MT("Markup", "Разметка", "Розмітка"), G_CALLBACK(on_markup), NULL);
    S.lock[5] = mac_tool(G_SHARED, MT("Shared", "Общий доступ", "Спільний доступ"), G_CALLBACK(on_share), S.win);
    S.lock[6] = mac_tool(G_SHARE, MT("Share", "Поделиться", "Поділитися"), G_CALLBACK(on_share), NULL);
    S.lock[7] = mac_tool(G_MORE, MT("More", "Ещё", "Ще"), G_CALLBACK(on_note_more), NULL);
    GtkWidget *c1 = mac_capsule(S.lock[0], S.lock[1], S.lock[2], S.lock[3], S.lock[4], NULL), *c2 = mac_capsule(S.lock[5], S.lock[6], S.lock[7], NULL);
    gtk_widget_add_css_class(c1, "nt-cap"); gtk_widget_add_css_class(c2, "nt-cap");
    gtk_box_append(GTK_BOX(S.tools), mac_spacer()); gtk_box_append(GTK_BOX(S.tools), c1); gtk_box_append(GTK_BOX(S.tools), mac_spacer()); gtk_box_append(GTK_BOX(S.tools), c2);
    gtk_widget_set_margin_end(c2, 15);
    gtk_box_append(GTK_BOX(top), S.tools);
    S.search = gtk_entry_new();
    gtk_widget_add_css_class(S.search, "ma-search");
    gtk_entry_set_placeholder_text(GTK_ENTRY(S.search), MT("Search all notes", "Поиск по всем заметкам", "Пошук в усіх нотатках"));
    gtk_widget_set_hexpand(S.search, TRUE);
    gtk_widget_set_margin_start(S.search, 12); gtk_widget_set_margin_end(S.search, 12);
    gtk_widget_set_visible(S.search, FALSE);
    g_signal_connect(S.search, "changed", G_CALLBACK(on_search), NULL);
    gtk_box_append(GTK_BOX(top), S.search);
    gtk_box_append(GTK_BOX(top), circle(G_SEARCH, MT("Search", "Поиск", "Пошук"), G_CALLBACK(on_search_btn)));
    top = mac_drag(top);
    gtk_widget_set_valign(top, GTK_ALIGN_START);
    gtk_overlay_add_overlay(GTK_OVERLAY(ed), top);
    gtk_box_append(GTK_BOX(box), ed);
    mac_window_content(S.win, box);

    g_signal_connect_after(S.buf, "insert-text", G_CALLBACK(on_insert), NULL);
    g_signal_connect(S.buf, "changed", G_CALLBACK(on_changed), NULL);
    g_signal_connect(S.buf, "mark-set", G_CALLBACK(on_mark), NULL);
    g_signal_connect(S.buf, "end-user-action", G_CALLBACK(math_end), NULL);
    g_signal_connect(S.buf, "undo", G_CALLBACK(math_undo0), NULL); g_signal_connect(S.buf, "redo", G_CALLBACK(math_undo0), NULL);
    g_signal_connect_after(S.buf, "undo", G_CALLBACK(math_undo1), NULL); g_signal_connect_after(S.buf, "redo", G_CALLBACK(math_undo1), NULL);
    GtkEventController *k = gtk_event_controller_key_new();
    gtk_event_controller_set_propagation_phase(k, GTK_PHASE_CAPTURE);
    g_signal_connect(k, "key-pressed", G_CALLBACK(on_key), NULL);
    gtk_widget_add_controller(S.view, k);
    GtkGesture *g = gtk_gesture_click_new();
    gtk_event_controller_set_propagation_phase(GTK_EVENT_CONTROLLER(g), GTK_PHASE_CAPTURE);
    g_signal_connect(g, "released", G_CALLBACK(on_click_text), NULL);
    gtk_widget_add_controller(S.view, GTK_EVENT_CONTROLLER(g));
    GtkDropTarget *dt = gtk_drop_target_new(GDK_TYPE_FILE_LIST, GDK_ACTION_COPY);
    gtk_event_controller_set_propagation_phase(GTK_EVENT_CONTROLLER(dt), GTK_PHASE_CAPTURE);
    g_signal_connect(dt, "drop", G_CALLBACK(on_drop), NULL);
    gtk_widget_add_controller(S.view, GTK_EVENT_CONTROLLER(dt));
    g = gtk_gesture_drag_new();
    g_signal_connect(g, "drag-begin", G_CALLBACK(d_begin), NULL); g_signal_connect(g, "drag-update", G_CALLBACK(d_update), NULL); g_signal_connect(g, "drag-end", G_CALLBACK(d_end), NULL);
    gtk_widget_add_controller(S.layer, GTK_EVENT_CONTROLLER(g));
    k = gtk_event_controller_key_new();
    g_signal_connect(k, "key-pressed", G_CALLBACK(layer_key), NULL);
    gtk_widget_add_controller(S.layer, k);
    k = gtk_event_controller_key_new();
    g_signal_connect(k, "key-pressed", G_CALLBACK(win_key), NULL);
    gtk_widget_add_controller(S.win, k);
    g_signal_connect(S.win, "close-request", G_CALLBACK(on_close), NULL);
    g_signal_connect(S.win, "map", G_CALLBACK(look), NULL);
    g_signal_connect(S.win, "notify::is-active", G_CALLBACK(look), NULL);
    show_tool();
    update_state();
    fill_folders();
    fill_list();
    GtkListBoxRow *f = gtk_list_box_get_row_at_index(GTK_LIST_BOX(S.list), 0);
    if (f && !S.want_math) gtk_list_box_select_row(GTK_LIST_BOX(S.list), f);
    if (S.want_math) new_math();
    S.want_math = FALSE;
    gtk_window_present(GTK_WINDOW(S.win));
}

static void act_math(GSimpleAction *a G_GNUC_UNUSED, GVariant *v G_GNUC_UNUSED, gpointer app) {
    on_activate(app, NULL);
    new_math();
}

int main(int argc, char **argv) {
    if (argc > 1 && (!strcmp(argv[1], "--help") || !strcmp(argv[1], "-h"))) { puts("Usage: mac-notes [--math-note]"); return 0; }
    if (argc == 3 && !strcmp(argv[1], "--solve")) { /* the tests */
        GHashTable *v = math_vars();
        char **l = g_strsplit(argv[2], "\n", -1);
        for (int i = 0; l[i]; i++) {
            MathLine m = math_line(l[i], v);
            char *t = m.kind == MATH_ANSWER ? math_text(m.v, ".") : m.kind == MATH_CURVE ? g_strdup_printf("%s(%s): %s", m.name, m.var, m.expr) : g_strdup(m.bad ? "?" : "");
            puts(t);
            g_free(t);
            math_clear(&m);
        }
        g_strfreev(l); g_hash_table_unref(v);
        return 0;
    }
    AdwApplication *app = adw_application_new("org.macw1y.Notes", G_APPLICATION_DEFAULT_FLAGS);
    const GActionEntry act[] = {{.name = "math-note", .activate = act_math}};
    g_action_map_add_action_entries(G_ACTION_MAP(app), act, 1, app);
    g_signal_connect(app, "activate", G_CALLBACK(on_activate), NULL);
    if (argc > 1 && !strcmp(argv[1], "--math-note")) {
        argc = 1;
        if (!g_application_register(G_APPLICATION(app), NULL, NULL)) return 1;
        if (g_application_get_is_remote(G_APPLICATION(app))) { /* the open window makes the note */
            g_action_group_activate_action(G_ACTION_GROUP(app), "math-note", NULL);
            g_dbus_connection_flush_sync(g_application_get_dbus_connection(G_APPLICATION(app)), NULL, NULL);
            return 0;
        }
        S.want_math = TRUE;
    }
    int rc = g_application_run(G_APPLICATION(app), argc, argv);
    g_object_unref(app);
    return rc;
}
