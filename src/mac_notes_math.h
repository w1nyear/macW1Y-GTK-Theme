/* SPDX-License-Identifier: GPL-3.0-or-later */
/* mac_notes_math.h — part of mac_notes.c: answers, variables and graphs inside a note.
 * As in macOS a name works below the line that gives it a value, an answer is offered after «=» and Return puts it in. */
enum { MR_INSERT, MR_SUGGEST, MR_OFF };
static const GdkRGBA GCOL[] = {{1, .58, 0, 1}, {.04, .52, 1, 1}, {.2, .78, .35, 1}, {.75, .35, .95, 1}, {1, .27, .23, 1}, {.39, .82, 1, 1}};
/* The first curve has the accent of the system, the others the rest of the set without the colour closest to it */
static const GdkRGBA *curve_colour(gint64 i) {
    int near = 0;
    double best = 9;
    for (int k = 0; k < (int)G_N_ELEMENTS(GCOL); k++) {
        double r = GCOL[k].red - mac_accent.red, g = GCOL[k].green - mac_accent.green, b = GCOL[k].blue - mac_accent.blue, d = r * r + g * g + b * b;
        if (d < best) { best = d; near = k; }
    }
    i = (i < 0 ? 0 : i) % (gint64)G_N_ELEMENTS(GCOL);
    return i == 0 ? &mac_accent : &GCOL[i - 1 < near ? i - 1 : i];
}
typedef struct { int line; char *text; } Hint;                       /* an answer that is not in the text yet */
typedef struct { int line, ink; double x, y; char *expr, *name, *var; GHashTable *vars; } Curve; /* ink: which drawn one, -1 when typed */
typedef struct { InkRow r; char *ans; int curve; gboolean bad; } InkA;
static struct {
    GPtrArray *hints, *curves, *ink, *graphs; /* Hint, Curve, InkA, GtkWidget */
    GtkWidget *pop, *add;
    guint idle, place;
    gboolean undoing, need;
    int at;
} M;

static void hint_free(gpointer p) { Hint *h = p; g_free(h->text); g_free(h); }
static void curve_free(gpointer p) { Curve *c = p; g_free(c->expr); g_free(c->name); g_free(c->var); g_hash_table_unref(c->vars); g_free(c); }
static void inka_free(gpointer p) { InkA *a = p; g_free(a->r.text); g_free(a->ans); g_free(a); }
static const char *dec_sep(void) { const char *d = nl_langinfo(RADIXCHAR); return d && *d ? d : "."; }
static GHashTable *vars_copy(GHashTable *v) {
    GHashTable *o = math_vars();
    GHashTableIter i;
    gpointer k, d;
    g_hash_table_iter_init(&i, v);
    while (g_hash_table_iter_next(&i, &k, &d)) g_hash_table_insert(o, g_strdup(k), g_memdup2(d, sizeof(double)));
    return o;
}
static void add_curve(MathLine *m, GHashTable *vars, int line, int ink) {
    Curve *c = g_new0(Curve, 1);
    c->line = line; c->ink = ink;
    c->expr = g_strdup(m->expr); c->name = g_strdup(m->name); c->var = g_strdup(m->var);
    c->vars = vars_copy(vars);
    g_ptr_array_add(M.curves, c);
}

/* ---- Graphs ---- */
static JsonArray *geqs(GtkWidget *w) { return json_object_get_array_member(g_object_get_data(G_OBJECT(w), "obj"), "eqs"); }
static double jd(JsonObject *o, const char *k, double d) { return json_object_get_double_member_with_default(o, k, d); }
static gboolean js(JsonObject *o, const char *k, const char *v) {
    if (!g_strcmp0(json_object_get_string_member_with_default(o, k, NULL), v)) return FALSE;
    json_object_set_string_member(o, k, v);
    return TRUE;
}
typedef struct { GtkTextMark *mark; GHashTable *vars; } Src;
static void src_free(gpointer p) {
    Src *s = p;
    if (s->mark) { if (!gtk_text_mark_get_deleted(s->mark)) gtk_text_buffer_delete_mark(S.buf, s->mark); g_object_unref(s->mark); }
    if (s->vars) g_hash_table_unref(s->vars);
    g_free(s);
}
static int mark_line(GtkTextMark *m) { GtkTextIter i; gtk_text_buffer_get_iter_at_mark(S.buf, &i, m); return gtk_text_iter_get_line(&i); }
/* Every curve follows the line it came from */
static void graphs_sync(void) {
    for (guint g = 0; g < M.graphs->len; g++) {
        GtkWidget *w = M.graphs->pdata[g];
        JsonArray *a = geqs(w);
        GPtrArray *src = g_object_get_data(G_OBJECT(w), "src");
        gboolean ch = FALSE;
        while (src->len < json_array_get_length(a)) g_ptr_array_add(src, g_new0(Src, 1));
        for (guint i = 0; i < json_array_get_length(a); i++) {
            JsonObject *q = json_array_get_object_element(a, i);
            Src *s = src->pdata[i];
            int ink = json_object_get_int_member_with_default(q, "ink", -1);
            Curve *c = NULL;
            for (guint k = 0; k < M.curves->len && !c; k++) {
                Curve *t = M.curves->pdata[k];
                if (ink >= 0 ? t->ink == ink : t->ink < 0 && (s->mark ? t->line == mark_line(s->mark) : !strcmp(t->expr, json_object_get_string_member_with_default(q, "expr", "")) && !strcmp(t->name, json_object_get_string_member_with_default(q, "name", "")))) c = t;
            }
            if (!c) continue;
            if (ink < 0 && !s->mark) {
                GtkTextIter it;
                gtk_text_buffer_get_iter_at_line(S.buf, &it, c->line);
                s->mark = g_object_ref(gtk_text_buffer_create_mark(S.buf, NULL, &it, TRUE));
            }
            ch |= js(q, "expr", c->expr); ch |= js(q, "name", c->name); ch |= js(q, "var", c->var);
            if (s->vars) g_hash_table_unref(s->vars);
            s->vars = g_hash_table_ref(c->vars);
        }
        if (ch) changed();
        gtk_widget_queue_draw(w);
    }
}
static double g_step(double v) { double p = pow(10, floor(log10(v))), k = v / p; return p * (k < 1.5 ? 1 : k < 3.5 ? 2 : k < 7.5 ? 5 : 10); }
static void g_text(cairo_t *c, GtkWidget *w, const char *t, double x, double y, double ax) {
    PangoLayout *l = gtk_widget_create_pango_layout(w, t);
    int tw, th;
    pango_layout_get_pixel_size(l, &tw, &th);
    cairo_move_to(c, x - tw * ax, y);
    pango_cairo_show_layout(c, l);
    g_object_unref(l);
}
static gboolean g_at(GtkWidget *w, guint i, double x, double *y) {
    JsonObject *q = json_array_get_object_element(geqs(w), i);
    GPtrArray *src = g_object_get_data(G_OBJECT(w), "src");
    Src *s = i < src->len ? src->pdata[i] : NULL;
    static GHashTable *none;
    if (!none) none = math_vars();
    return math_at(json_object_get_string_member_with_default(q, "expr", ""), s && s->vars ? s->vars : none, json_object_get_string_member_with_default(q, "var", "x"), x, y) && isfinite(*y);
}
static void graph_draw(GtkDrawingArea *a, cairo_t *c, int w, int h, gpointer u) {
    JsonObject *o = u;
    GtkWidget *me = GTK_WIDGET(a);
    GdkRGBA k;
    gtk_widget_get_color(me, &k);
    double cx = jd(o, "cx", 0), cy = jd(o, "cy", 0), sx = jd(o, "sx", .05), sy = jd(o, "sy", .05), gx = g_step(sx * 62), gy = g_step(sy * 48);
#define PX(v) (w / 2.0 + ((v) - cx) / sx)
#define PY(v) (h / 2.0 - ((v) - cy) / sy)
    cairo_set_line_width(c, 1);
    for (int pass = 0; pass < 2; pass++) for (int half = pass ? 1 : 0; half < 2; half++) {
        double sgx = half ? gx : gx / 5, sgy = half ? gy : gy / 5;
        cairo_set_source_rgba(c, k.red, k.green, k.blue, pass ? .55 : half ? .16 : .06);
        if (!pass) {
            for (double v = ceil((cx - w / 2.0 * sx) / sgx) * sgx; PX(v) <= w; v += sgx) { cairo_move_to(c, round(PX(v)) + .5, 0); cairo_line_to(c, round(PX(v)) + .5, h); }
            for (double v = ceil((cy - h / 2.0 * sy) / sgy) * sgy; PY(v) >= 0; v += sgy) { cairo_move_to(c, 0, round(PY(v)) + .5); cairo_line_to(c, w, round(PY(v)) + .5); }
        } else {
            cairo_move_to(c, round(PX(0)) + .5, 0); cairo_line_to(c, round(PX(0)) + .5, h);
            cairo_move_to(c, 0, round(PY(0)) + .5); cairo_line_to(c, w, round(PY(0)) + .5);
        }
        cairo_stroke(c);
    }
    double ly = CLAMP(PY(0) + 3, 3, h - 17), lx = CLAMP(PX(0) - 5, 30, w - 6);
    for (double v = ceil((cx - w / 2.0 * sx) / gx) * gx; PX(v) < w - 8; v += gx) if (PX(v) > 12 && fabs(v) > gx / 2) { char *t = math_text(round(v / gx) * gx, dec_sep()); g_text(c, me, t, PX(v), ly, .5); g_free(t); }
    for (double v = ceil((cy - h / 2.0 * sy) / gy) * gy; PY(v) > 10; v += gy) if (PY(v) < h - 10 && fabs(v) > gy / 2) { char *t = math_text(round(v / gy) * gy, dec_sep()); g_text(c, me, t, lx, PY(v) - 7, 1); g_free(t); }
    JsonArray *q = geqs(me);
    double *hov = g_object_get_data(G_OBJECT(me), "hov"), best = 12, bx = 0, by = 0;
    int bi = -1, row = 0;
    cairo_set_line_join(c, CAIRO_LINE_JOIN_ROUND);
    for (guint i = 0; i < json_array_get_length(q); i++) {
        JsonObject *e = json_array_get_object_element(q, i);
        if (json_object_get_boolean_member_with_default(e, "hide", FALSE)) continue;
        gdk_cairo_set_source_rgba(c, curve_colour(json_object_get_int_member_with_default(e, "color", i)));
        cairo_set_line_width(c, 2.4);
        double last = NAN;
        for (double x = 0; x <= w; x += .5) {
            double y;
            if (!g_at(me, i, cx + (x - w / 2.0) * sx, &y)) { last = NAN; continue; }
            y = CLAMP(PY(y), -4.0 * h, 5.0 * h);
            if (isnan(last) || (fabs(y - last) > h && (y < 0 || y > h || last < 0 || last > h) && (y - h / 2.0) * (last - h / 2.0) < 0)) cairo_move_to(c, x, y);
            else cairo_line_to(c, x, y);
            last = y;
            if (hov && hov[0] >= 0 && fabs(x - hov[0]) < .26 && fabs(y - hov[1]) < best) { best = fabs(y - hov[1]); bi = i; bx = x; by = y; }
        }
        cairo_stroke(c);
        char *t = g_strdup_printf("%s = %s", json_object_get_string_member_with_default(e, "name", "y"), json_object_get_string_member_with_default(e, "expr", ""));
        g_text(c, me, t, 12, 10 + 17 * row++, 0);
        g_free(t);
    }
    if (bi >= 0) {
        char *X = math_text(round((cx + (bx - w / 2.0) * sx) / (gx / 100)) * (gx / 100), dec_sep()), *Y = math_text(round((cy - (by - h / 2.0) * sy) / (gy / 100)) * (gy / 100), dec_sep()), *t = g_strdup_printf("%s; %s", X, Y);
        cairo_arc(c, bx, by, 4.5, 0, 2 * G_PI);
        gdk_cairo_set_source_rgba(c, curve_colour(json_object_get_int_member_with_default(json_array_get_object_element(q, bi), "color", bi)));
        cairo_fill(c);
        cairo_set_source_rgba(c, k.red, k.green, k.blue, .95);
        g_text(c, me, t, CLAMP(bx, 50, w - 50), by > 34 ? by - 26 : by + 10, .5);
        g_free(X); g_free(Y); g_free(t);
    }
    cairo_set_source_rgba(c, k.red, k.green, k.blue, .35);
    cairo_set_line_width(c, 1.4);
    for (int i = 4; i <= 12; i += 4) { cairo_move_to(c, w - 3 - i, h - 4); cairo_line_to(c, w - 4, h - 3 - i); }
    cairo_stroke(c);
}
static void gset(GtkWidget *w, const char *k, double v) { json_object_set_double_member(g_object_get_data(G_OBJECT(w), "obj"), k, v); gtk_widget_queue_draw(w); changed(); }
static JsonObject *gobj(GtkWidget *w) { return g_object_get_data(G_OBJECT(w), "obj"); }
static void graph_begin(GtkGestureDrag *g, double x, double y, gpointer u) {
    double *s = g_object_get_data(u, "drag");
    JsonObject *o = gobj(u);
    s[0] = jd(o, "cx", 0); s[1] = jd(o, "cy", 0); s[2] = gtk_widget_get_width(u); s[3] = gtk_widget_get_height(u);
    s[4] = x > s[2] - 18 && y > s[3] - 18;
    gtk_gesture_set_state(GTK_GESTURE(g), GTK_EVENT_SEQUENCE_CLAIMED);
}
static void graph_move(GtkGestureDrag *g G_GNUC_UNUSED, double dx, double dy, gpointer u) {
    double *s = g_object_get_data(u, "drag");
    JsonObject *o = gobj(u);
    if (s[4]) {
        double w = CLAMP(s[2] + dx, 200, 900), h = CLAMP(s[3] + dy, 140, 700);
        gset(u, "w", w); gset(u, "h", h);
        gtk_widget_set_size_request(u, w, h);
    } else { gset(u, "cx", s[0] - dx * jd(o, "sx", .05)); gset(u, "cy", s[1] + dy * jd(o, "sy", .05)); }
}
static void graph_zoom(GtkWidget *w, double k, double x, double y) {
    JsonObject *o = gobj(w);
    double sx = jd(o, "sx", .05), sy = jd(o, "sy", .05), dx = x - gtk_widget_get_width(w) / 2.0, dy = y - gtk_widget_get_height(w) / 2.0;
    if (sx * k < 1e-7 || sx * k > 1e7) return;
    gset(w, "cx", jd(o, "cx", 0) + dx * sx * (1 - k)); gset(w, "cy", jd(o, "cy", 0) - dy * sy * (1 - k));
    gset(w, "sx", sx * k); gset(w, "sy", sy * k);
}
static gboolean graph_scroll(GtkEventControllerScroll *e, double dx G_GNUC_UNUSED, double dy, gpointer u) {
    double *h = g_object_get_data(u, "hov");
    if (!(gtk_event_controller_get_current_event_state(GTK_EVENT_CONTROLLER(e)) & (GDK_CONTROL_MASK | GDK_SUPER_MASK))) return FALSE; /* the note scrolls */
    graph_zoom(u, exp(dy * .12), h[0], h[1]);
    return TRUE;
}
static void graph_pinch(GtkGestureZoom *g, double k, gpointer u) {
    double *s = g_object_get_data(u, "drag"), x, y;
    if (gtk_gesture_get_bounding_box_center(GTK_GESTURE(g), &x, &y) && k > 0) { graph_zoom(u, s[5] / k, x, y); s[5] = k; }
}
static void graph_pinch0(GtkGesture *g G_GNUC_UNUSED, GdkEventSequence *q G_GNUC_UNUSED, gpointer u) { ((double *)g_object_get_data(u, "drag"))[5] = 1; }
static void graph_hover(GtkEventControllerMotion *m G_GNUC_UNUSED, double x, double y, gpointer u) {
    double *h = g_object_get_data(u, "hov");
    h[0] = x; h[1] = y;
    gtk_widget_set_cursor_from_name(u, x > gtk_widget_get_width(u) - 18 && y > gtk_widget_get_height(u) - 18 ? "nwse-resize" : "default");
    gtk_widget_queue_draw(u);
}
static void graph_leave(GtkEventControllerMotion *m G_GNUC_UNUSED, gpointer u) { ((double *)g_object_get_data(u, "hov"))[0] = -1; gtk_widget_queue_draw(u); }
static gboolean graph_iter(GtkWidget *w, GtkTextIter *it) {
    gtk_text_buffer_get_start_iter(S.buf, it);
    do {
        GtkTextChildAnchor *an = gtk_text_iter_get_child_anchor(it);
        if (an && g_object_get_data(G_OBJECT(an), "obj") == gobj(w)) return TRUE;
    } while (gtk_text_iter_forward_char(it));
    return FALSE;
}
static void graph_act(GtkWidget *b, gpointer u) {
    GtkWidget *w = g_object_get_data(G_OBJECT(b), "graph");
    JsonObject *o = gobj(w);
    GtkTextIter it, e;
    switch (GPOINTER_TO_INT(u)) {
    case 0: { /* the whole curve in sight */
        double lo = 1e300, hi = -1e300, y;
        int W = gtk_widget_get_width(w), H = gtk_widget_get_height(w);
        for (guint i = 0; i < json_array_get_length(geqs(w)); i++) for (int k = -50; k <= 50; k++) if (g_at(w, i, k / 5.0, &y)) { lo = MIN(lo, y); hi = MAX(hi, y); }
        if (hi < lo) break;
        if (hi - lo > 1e4) { lo = MAX(lo, -100); hi = MIN(MAX(hi, lo + 1), 100); }
        lo = MIN(lo, 0); hi = MAX(hi, 0);
        gset(w, "cx", 0); gset(w, "sx", 20.0 / W); gset(w, "cy", (lo + hi) / 2); gset(w, "sy", MAX(hi - lo, 1e-3) * 1.15 / H);
        break;
    }
    case 1: gset(w, "cx", 0); gset(w, "cy", 0); break;
    case 2: gset(w, "sy", jd(o, "sx", .05)); break;
    case 3: case 4:
        if (!graph_iter(w, &it)) break;
        e = it;
        gtk_text_iter_forward_char(&e);
        gtk_text_buffer_begin_user_action(S.buf);
        if (GPOINTER_TO_INT(u) == 4) gtk_text_buffer_delete(S.buf, &it, &e);
        else {
            JsonNode *n = json_node_new(JSON_NODE_OBJECT), *c;
            json_node_set_object(n, o);
            char *t = json_to_string(n, FALSE);
            c = json_from_string(t, NULL);
            gtk_text_buffer_insert(S.buf, &e, "\n", 1);
            insert_obj(&e, json_object_ref(json_node_get_object(c)));
            json_node_unref(n); json_node_unref(c); g_free(t);
        }
        gtk_text_buffer_end_user_action(S.buf);
        changed();
        break;
    default: {
        JsonObject *q = json_array_get_object_element(geqs(w), GPOINTER_TO_INT(u) - 10);
        json_object_set_boolean_member(q, "hide", !json_object_get_boolean_member_with_default(q, "hide", FALSE));
        gtk_widget_queue_draw(w);
        changed();
    }
    }
}
static void graph_menu(GtkGestureClick *g, int n G_GNUC_UNUSED, double x, double y, gpointer u) {
    GtkWidget *m = mac_menu(gtk_widget_get_parent(u)), *b;
    graphene_point_t p = GRAPHENE_POINT_INIT(x, y), q = p;
    if (!gtk_widget_compute_point(u, gtk_widget_get_parent(u), &p, &q)) q = p;
    const char *t[] = {MT("Recenter", "Показать целиком", "Показати цілком"), MT("Center Origin", "Начало координат в центр", "Початок координат у центр"), MT("Equalize Axes", "Уравнять оси", "Вирівняти осі"), MT("Duplicate", "Дублировать", "Дублювати"), MT("Delete Graph", "Удалить график", "Видалити графік")};
    JsonArray *a = geqs(u);
    for (guint i = 0; i < json_array_get_length(a); i++) {
        JsonObject *e = json_array_get_object_element(a, i);
        char *s = g_strdup_printf("%s = %s", json_object_get_string_member_with_default(e, "name", "y"), json_object_get_string_member_with_default(e, "expr", ""));
        b = mac_menu_add(m, s, !json_object_get_boolean_member_with_default(e, "hide", FALSE), G_CALLBACK(graph_act), GINT_TO_POINTER(10 + i));
        g_object_set_data(G_OBJECT(b), "graph", u);
        g_free(s);
    }
    mac_menu_sep(m);
    for (int i = 0; i < 5; i++) { b = mac_menu_add(m, t[i], FALSE, G_CALLBACK(graph_act), GINT_TO_POINTER(i)); g_object_set_data(G_OBJECT(b), "graph", u); }
    gtk_popover_set_pointing_to(GTK_POPOVER(m), &(GdkRectangle){q.x, q.y, 1, 1});
    gtk_popover_popup(GTK_POPOVER(m));
    gtk_gesture_set_state(GTK_GESTURE(g), GTK_EVENT_SEQUENCE_CLAIMED);
}
static void graph_gone(gpointer u G_GNUC_UNUSED, GObject *w) { g_ptr_array_remove(M.graphs, w); }
static GtkWidget *graph_widget(JsonObject *o) {
    GtkWidget *w = gtk_drawing_area_new();
    if (!arr(o, "eqs")) json_object_set_array_member(o, "eqs", json_array_new());
    gtk_widget_add_css_class(w, "nt-graph");
    gtk_widget_set_overflow(w, GTK_OVERFLOW_HIDDEN);
    gtk_widget_set_size_request(w, jd(o, "w", 420), jd(o, "h", 300));
    g_object_set_data_full(G_OBJECT(w), "obj", json_object_ref(o), (GDestroyNotify)json_object_unref);
    g_object_set_data_full(G_OBJECT(w), "drag", g_new0(double, 6), g_free);
    double *hv = g_new0(double, 2);
    hv[0] = -1;
    g_object_set_data_full(G_OBJECT(w), "hov", hv, g_free);
    g_object_set_data_full(G_OBJECT(w), "src", g_ptr_array_new_with_free_func(src_free), (GDestroyNotify)g_ptr_array_unref);
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(w), graph_draw, o, NULL);
    GtkGesture *g = gtk_gesture_drag_new();
    g_signal_connect(g, "drag-begin", G_CALLBACK(graph_begin), w); g_signal_connect(g, "drag-update", G_CALLBACK(graph_move), w);
    gtk_widget_add_controller(w, GTK_EVENT_CONTROLLER(g));
    g = gtk_gesture_zoom_new();
    g_signal_connect(g, "begin", G_CALLBACK(graph_pinch0), w); g_signal_connect(g, "scale-changed", G_CALLBACK(graph_pinch), w);
    gtk_widget_add_controller(w, GTK_EVENT_CONTROLLER(g));
    g = gtk_gesture_click_new();
    gtk_gesture_single_set_button(GTK_GESTURE_SINGLE(g), GDK_BUTTON_SECONDARY);
    g_signal_connect(g, "pressed", G_CALLBACK(graph_menu), w);
    gtk_widget_add_controller(w, GTK_EVENT_CONTROLLER(g));
    GtkEventController *k = gtk_event_controller_scroll_new(GTK_EVENT_CONTROLLER_SCROLL_VERTICAL);
    g_signal_connect(k, "scroll", G_CALLBACK(graph_scroll), w);
    gtk_widget_add_controller(w, k);
    k = gtk_event_controller_motion_new();
    g_signal_connect(k, "motion", G_CALLBACK(graph_hover), w); g_signal_connect(k, "leave", G_CALLBACK(graph_leave), w);
    gtk_widget_add_controller(w, k);
    g_ptr_array_add(M.graphs, w);
    g_object_weak_ref(G_OBJECT(w), graph_gone, NULL);
    return w;
}

/* ---- Answers ---- */
static gboolean ans_range(int line, GtkTextIter *a, GtkTextIter *b) {
    gtk_text_buffer_get_iter_at_line(S.buf, a, line);
    if (!gtk_text_iter_starts_tag(a, S.tag[X_ANS]) && (!gtk_text_iter_forward_to_tag_toggle(a, S.tag[X_ANS]) || gtk_text_iter_get_line(a) != line)) return FALSE;
    *b = *a;
    gtk_text_iter_forward_to_tag_toggle(b, S.tag[X_ANS]);
    return TRUE;
}
static char *math_part(const GtkTextIter *a, const GtkTextIter *b) {
    char *t = gtk_text_buffer_get_slice(S.buf, a, b, TRUE), **p = g_strsplit(t, "\xEF\xBF\xBC", -1), *r = g_strjoinv(" ", p);
    g_strfreev(p); g_free(t);
    return r;
}
static void ink_run(GHashTable *vars) {
    g_ptr_array_set_size(M.ink, 0);
    GArray *a = g_array_new(FALSE, FALSE, sizeof(InkS));
    for (guint i = 0; i < S.cur->strokes->len && a->len < 400; i++) {
        Stroke *s = S.cur->strokes->pdata[i];
        if (s->tool >= T_ERASER || !s->pts->len) continue;
        IP *p = g_new(IP, s->pts->len);
        for (guint k = 0; k < s->pts->len; k++) { Pt q = g_array_index(s->pts, Pt, k); p[k] = (IP){q.x, q.y}; }
        InkS q = ink_stroke(p, s->pts->len, s);
        g_array_append_val(a, q);
    }
    GArray *rows = ink_rows((InkS *)a->data, a->len);
    int nth = 0;
    for (guint i = 0; i < rows->len; i++) {
        InkA *o = g_new0(InkA, 1);
        o->r = g_array_index(rows, InkRow, i);
        o->curve = -1;
        MathLine m = o->r.bad < 6 ? math_line(o->r.text, vars) : (MathLine){0};
        if (m.kind == MATH_ANSWER) o->ans = math_text(m.v, dec_sep());
        else if (m.kind == MATH_CURVE) {
            o->curve = nth;
            add_curve(&m, vars, -1, nth++);
            Curve *c = M.curves->pdata[M.curves->len - 1];
            c->x = o->r.x1 + 16; c->y = o->r.y1;
        }
        o->bad = m.bad;
        math_clear(&m);
        g_ptr_array_add(M.ink, o);
    }
    for (guint i = 0; i < a->len; i++) g_free(g_array_index(a, InkS, i).p);
    g_array_free(a, TRUE); g_array_free(rows, TRUE);
}
static gboolean pop_place(gpointer u);
static void math_place(void) { if (!M.place) M.place = g_idle_add(pop_place, NULL); }
static void math_run(gboolean edit) {
    M.need = FALSE;
    if (M.idle) { g_source_remove(M.idle); M.idle = 0; }
    g_ptr_array_set_size(M.hints, 0); g_ptr_array_set_size(M.curves, 0); g_ptr_array_set_size(M.ink, 0);
    if (!S.cur || S.math == MR_OFF) { math_place(); gtk_widget_queue_draw(S.layer); return; }
    if (S.cur->deleted) edit = FALSE;
    GHashTable *vars = math_vars();
    gboolean was = S.loading;
    S.loading = TRUE; /* what is written here has its own look */
    for (int i = 0; i < gtk_text_buffer_get_line_count(S.buf); i++) {
        GtkTextIter a, e, x, y;
        gtk_text_buffer_get_iter_at_line(S.buf, &a, i);
        line_bounds(&a, &a, &e);
        gboolean has = ans_range(i, &x, &y);
        char *t = math_part(&a, has ? &x : &e);
        MathLine m = strchr(t, '=') && !strstr(t, "://") ? math_line(t, vars) : (MathLine){0};
        char *v = m.kind == MATH_ANSWER ? math_text(m.v, dec_sep()) : NULL;
        if (has && edit) {
            char *old = gtk_text_buffer_get_slice(S.buf, &x, &y, TRUE);
            if (g_strcmp0(old, v)) {
                gtk_text_buffer_delete(S.buf, &x, &y);
                if (v) gtk_text_buffer_insert_with_tags(S.buf, &x, v, -1, S.tag[X_ANS], NULL);
                changed();
            }
            g_free(old);
        } else if (v && !has) {
            if (S.math == MR_INSERT && edit) gtk_text_buffer_insert_with_tags(S.buf, &e, v, -1, S.tag[X_ANS], NULL);
            else { Hint *h = g_new(Hint, 1); h->line = i; h->text = g_strdup(v); g_ptr_array_add(M.hints, h); }
        }
        if (m.kind == MATH_CURVE) add_curve(&m, vars, i, -1);
        g_free(v); g_free(t);
        math_clear(&m);
    }
    S.loading = was;
    ink_run(vars);
    g_hash_table_unref(vars);
    graphs_sync();
    math_place();
    gtk_widget_queue_draw(S.layer);
}
static gboolean math_idle(gpointer u G_GNUC_UNUSED) { M.idle = 0; if (!S.loading) math_run(TRUE); return G_SOURCE_REMOVE; }
static void math_soon(void) { M.need = TRUE; if (!M.idle && !M.undoing) M.idle = g_idle_add_full(G_PRIORITY_HIGH_IDLE, math_idle, NULL, NULL); }
static void math_end(GtkTextBuffer *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { if (M.need && !M.undoing && !S.loading) math_run(TRUE); }
static void math_undo0(GtkTextBuffer *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { M.undoing = TRUE; }
static void math_undo1(GtkTextBuffer *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { M.undoing = FALSE; math_run(FALSE); }
static Hint *hint_at(int line) { for (guint i = 0; i < M.hints->len; i++) if (((Hint *)M.hints->pdata[i])->line == line) return M.hints->pdata[i]; return NULL; }
/* Return after «=» puts the answer in; Backspace right after it takes it out */
static gboolean math_key(guint key) {
    GtkTextIter it, a, b;
    if (gtk_text_buffer_get_has_selection(S.buf)) return FALSE;
    gtk_text_buffer_get_iter_at_mark(S.buf, &it, gtk_text_buffer_get_insert(S.buf));
    int line = gtk_text_iter_get_line(&it);
    if (key == GDK_KEY_BackSpace) {
        if (!ans_range(line, &a, &b) || gtk_text_iter_compare(&it, &a) <= 0 || gtk_text_iter_compare(&it, &b) > 0) return FALSE;
        if (S.math == MR_INSERT) gtk_text_iter_backward_char(&a);
        gtk_text_buffer_begin_user_action(S.buf);
        gtk_text_buffer_delete(S.buf, &a, &b);
        gtk_text_buffer_end_user_action(S.buf);
        return TRUE;
    }
    Hint *h = hint_at(line);
    if (!h || !gtk_text_iter_ends_line(&it)) return FALSE;
    char *t = g_strdup(h->text);
    gtk_text_buffer_begin_user_action(S.buf);
    S.loading = TRUE;
    gtk_text_buffer_insert_with_tags(S.buf, &it, t, -1, S.tag[X_ANS], NULL);
    S.loading = FALSE;
    M.need = TRUE;
    gtk_text_buffer_end_user_action(S.buf);
    changed();
    g_free(t);
    return TRUE;
}
static void line_end_at(int line, GdkRectangle *r) {
    GtkTextIter a, e;
    gtk_text_buffer_get_iter_at_line(S.buf, &a, line);
    line_bounds(&a, &a, &e);
    gtk_text_view_get_iter_location(GTK_TEXT_VIEW(S.view), &e, r);
    gtk_text_view_buffer_to_window_coords(GTK_TEXT_VIEW(S.view), GTK_TEXT_WINDOW_WIDGET, r->x, r->y, &r->x, &r->y);
}
static double ink_write(cairo_t *c, const char *t, double x, double y, double h) { /* the answer in the hand of the shapes above */
    for (const char *p = t; *p; p = g_utf8_next_char(p)) {
        char k[8] = {0};
        g_unichar_to_utf8(g_utf8_get_char(p), k);
        const char *d = !strcmp(k, "−") || !strcmp(k, "—") || !strcmp(k, "-") ? "0,5 5,4.8" : !strcmp(k, ".") || !strcmp(k, ",") ? ".4,9.3 .2,10.6" : !strcmp(k, "e") ? "0,7 4,6.6 2.4,4.6 .2,7 2,9.8 4.4,9" : NULL;
        for (guint i = 0; !d && i < G_N_ELEMENTS(INK_FORM); i++) if (!strcmp(INK_FORM[i].s, k)) d = INK_FORM[i].d;
        if (!d) continue;
        InkS f[8];
        int n = ink_form(d, f, 8);
        double w = 0;
        for (int i = 0; i < n; i++) {
            for (int j = 0; j < f[i].n; j++) { if (j) cairo_line_to(c, x + f[i].p[j].x * h / 10, y + f[i].p[j].y * h / 10); else cairo_move_to(c, x + f[i].p[j].x * h / 10, y + f[i].p[j].y * h / 10); }
            w = MAX(w, f[i].x1);
            g_free(f[i].p);
        }
        x += (w + 2.4) * h / 10;
    }
    cairo_stroke(c);
    return x;
}
static void math_draw(cairo_t *c) {
    for (guint i = 0; i < M.hints->len; i++) {
        Hint *h = M.hints->pdata[i];
        GdkRectangle r;
        GtkTextIter it;
        int th;
        line_end_at(h->line, &r);
        PangoLayout *l = gtk_widget_create_pango_layout(S.view, h->text);
        gtk_text_buffer_get_iter_at_line(S.buf, &it, h->line);
        int p = line_para(&it);
        PangoAttrList *al = pango_attr_list_new();
        if (p) pango_attr_list_insert(al, pango_attr_scale_new(p == P_TITLE ? 1.75 : p == P_HEAD ? 1.32 : p == P_SUB ? 1.08 : 1));
        if (p && p <= P_SUB) pango_attr_list_insert(al, pango_attr_weight_new(PANGO_WEIGHT_BOLD));
        pango_layout_set_attributes(l, al);
        pango_attr_list_unref(al);
        pango_layout_get_pixel_size(l, NULL, &th);
        cairo_set_source_rgba(c, mac_accent.red, mac_accent.green, mac_accent.blue, .62);
        cairo_move_to(c, r.x + 1, r.y + (r.height - th) / 2.0);
        pango_cairo_show_layout(c, l);
        g_object_unref(l);
    }
    for (guint i = 0; i < M.ink->len; i++) {
        InkA *a = M.ink->pdata[i];
        if (a->ans) {
            Stroke *s = a->r.who;
            cairo_set_line_cap(c, CAIRO_LINE_CAP_ROUND); cairo_set_line_join(c, CAIRO_LINE_JOIN_ROUND);
            cairo_set_line_width(c, MAX(2, s->w));
            gdk_cairo_set_source_rgba(c, &mac_accent);
            ink_write(c, a->ans, a->r.eq + a->r.h * .36, a->r.y1 - a->r.h, a->r.h);
        } else if (a->bad) {
            const double dots[] = {0, 5};
            cairo_save(c);
            cairo_set_line_cap(c, CAIRO_LINE_CAP_ROUND);
            cairo_set_dash(c, dots, 2, 0);
            cairo_set_line_width(c, 2.4);
            cairo_set_source_rgba(c, 1, .27, .23, .9);
            cairo_move_to(c, a->r.x0, a->r.y1 + 7); cairo_line_to(c, a->r.x1, a->r.y1 + 7);
            cairo_stroke(c);
            cairo_restore(c);
        }
    }
}
/* What was read from the handwriting */
static gboolean ink_tip(GtkWidget *w G_GNUC_UNUSED, int x, int y, gboolean kb G_GNUC_UNUSED, GtkTooltip *t, gpointer u G_GNUC_UNUSED) {
    for (guint i = 0; i < M.ink->len; i++) {
        InkA *a = M.ink->pdata[i];
        if (x < a->r.x0 - 6 || x > a->r.x1 + 6 || y < a->r.y0 - 6 || y > a->r.y1 + 6) continue;
        char *s = g_strdup_printf(MT("Read as: %s%s", "Прочитано: %s%s", "Прочитано: %s%s"), a->r.text, a->ans ? a->ans : "");
        gtk_tooltip_set_text(t, s);
        g_free(s);
        return TRUE;
    }
    return FALSE;
}

/* ---- «Insert Graph» under the line ---- */
static gboolean curve_used(Curve *c) {
    for (guint g = 0; g < M.graphs->len; g++) {
        GPtrArray *src = g_object_get_data(M.graphs->pdata[g], "src");
        JsonArray *a = geqs(M.graphs->pdata[g]);
        for (guint i = 0; i < json_array_get_length(a) && i < src->len; i++) {
            Src *s = src->pdata[i];
            int ink = json_object_get_int_member_with_default(json_array_get_object_element(a, i), "ink", -1);
            if (c->ink >= 0 ? ink == c->ink : s->mark && mark_line(s->mark) == c->line) return TRUE;
        }
    }
    return FALSE;
}
static gboolean pop_place(gpointer u G_GNUC_UNUSED) {
    M.place = 0;
    M.at = -1;
    gboolean ed = S.cur && !S.cur->deleted;
    GtkTextIter it;
    gtk_text_buffer_get_iter_at_mark(S.buf, &it, gtk_text_buffer_get_insert(S.buf));
    int line = gtk_text_iter_get_line(&it);
    for (guint i = 0; ed && i < M.curves->len; i++) {
        Curve *c = M.curves->pdata[i];
        if ((c->ink >= 0 ? S.markup : !S.markup && c->line == line) && !curve_used(c)) M.at = i;
    }
    if (M.at >= 0) {
        Curve *c = M.curves->pdata[M.at];
        GdkRectangle r = {c->x, (int)c->y - 44, 1, 1};
        if (c->ink < 0) { line_end_at(c->line, &r); r.x = MAX(23, r.x - 60); }
        gtk_widget_set_margin_start(M.pop, CLAMP(r.x, 12, MAX(12, gtk_widget_get_width(S.view) - 330)));
        gtk_widget_set_margin_top(M.pop, r.y + r.height + 6);
        gtk_widget_set_visible(M.add, M.graphs->len > 0);
    }
    gtk_widget_set_visible(M.pop, M.at >= 0);
    return G_SOURCE_REMOVE;
}
static void graph_put(GtkWidget *b G_GNUC_UNUSED, gpointer add) {
    if (M.at < 0 || M.at >= (int)M.curves->len) return;
    Curve *c = M.curves->pdata[M.at];
    JsonObject *q = json_object_new(), *o;
    json_object_set_string_member(q, "expr", c->expr); json_object_set_string_member(q, "name", c->name); json_object_set_string_member(q, "var", c->var);
    if (c->ink >= 0) json_object_set_int_member(q, "ink", c->ink);
    if (add && M.graphs->len) {
        JsonArray *a = geqs(M.graphs->pdata[M.graphs->len - 1]);
        json_object_set_int_member(q, "color", json_array_get_length(a));
        json_array_add_object_element(a, q);
    } else {
        GtkTextIter it;
        o = json_object_new();
        json_object_set_string_member(o, "type", "graph");
        json_object_set_int_member(q, "color", 0);
        JsonArray *a = json_array_new();
        json_array_add_object_element(a, q);
        json_object_set_array_member(o, "eqs", a);
        gtk_text_buffer_begin_user_action(S.buf);
        if (c->ink >= 0) { /* below what is drawn */
            gtk_text_buffer_get_end_iter(S.buf, &it);
            GdkRectangle r;
            gtk_text_view_get_iter_location(GTK_TEXT_VIEW(S.view), &it, &r);
            for (int k = MAX(1, (c->y + 12 - 84 - r.y) / MAX(r.height, 14)); k > 0; k--) gtk_text_buffer_insert(S.buf, &it, "\n", 1);
        } else {
            gtk_text_buffer_get_iter_at_line(S.buf, &it, c->line);
            if (!gtk_text_iter_ends_line(&it)) gtk_text_iter_forward_to_line_end(&it);
            gtk_text_buffer_insert(S.buf, &it, "\n", 1);
        }
        insert_obj(&it, o);
        if (gtk_text_iter_is_end(&it)) gtk_text_buffer_insert(S.buf, &it, "\n", 1); else gtk_text_iter_forward_char(&it);
        gtk_text_buffer_place_cursor(S.buf, &it);
        gtk_text_buffer_end_user_action(S.buf);
    }
    math_run(TRUE);
    changed();
    if (!S.markup) gtk_widget_grab_focus(S.view);
}
static GtkWidget *graph_pop(void) {
    M.pop = mac_hbox("ma-capsule");
    gtk_widget_add_css_class(M.pop, "nt-gpop");
    GtkWidget *a = gtk_button_new_with_label(MT("Insert Graph", "Вставить график", "Вставити графік"));
    M.add = gtk_button_new_with_label(MT("Add to Existing Graph", "Добавить на график", "Додати на графік"));
    g_signal_connect(a, "clicked", G_CALLBACK(graph_put), NULL); g_signal_connect(M.add, "clicked", G_CALLBACK(graph_put), GINT_TO_POINTER(1));
    gtk_widget_set_focusable(a, FALSE); gtk_widget_set_focusable(M.add, FALSE);
    gtk_box_append(GTK_BOX(M.pop), a); gtk_box_append(GTK_BOX(M.pop), M.add);
    gtk_widget_set_halign(M.pop, GTK_ALIGN_START); gtk_widget_set_valign(M.pop, GTK_ALIGN_START);
    gtk_widget_set_visible(M.pop, FALSE);
    return M.pop;
}

/* ---- The arrows by a number that was double-clicked ---- */
static void step_num(GtkWidget *b, gpointer u) {
    GtkTextMark **k = g_object_get_data(G_OBJECT(gtk_widget_get_ancestor(b, GTK_TYPE_POPOVER)), "marks");
    GtkTextIter a, e;
    gtk_text_buffer_get_iter_at_mark(S.buf, &a, k[0]); gtk_text_buffer_get_iter_at_mark(S.buf, &e, k[1]);
    char *t = gtk_text_buffer_get_text(S.buf, &a, &e, FALSE), *d = strpbrk(t, ".,"), sep[2] = {d ? *d : '.', 0}, o[G_ASCII_DTOSTR_BUF_SIZE], f[16];
    int n = d ? strlen(d + 1) : 0;
    if (d) *d = '.';
    double v = g_ascii_strtod(t, NULL) + GPOINTER_TO_INT(u) * pow(10, -n);
    g_snprintf(f, sizeof f, "%%.%df", MIN(n, 12));
    g_ascii_formatd(o, sizeof o, f, MAX(v, 0));
    char *p = strchr(o, '.');
    if (p) *p = *sep;
    gtk_text_buffer_begin_user_action(S.buf);
    gtk_text_buffer_delete(S.buf, &a, &e);
    gtk_text_buffer_insert(S.buf, &a, o, -1);
    gtk_text_buffer_end_user_action(S.buf);
    g_free(t);
}
static void marks_free(gpointer p) { GtkTextMark **k = p; for (int i = 0; i < 2; i++) { if (!gtk_text_mark_get_deleted(k[i])) gtk_text_buffer_delete_mark(S.buf, k[i]); g_object_unref(k[i]); } g_free(k); }
static gboolean num_char(const GtkTextIter *i) { gunichar c = gtk_text_iter_get_char(i); return g_unichar_isdigit(c) || c == '.' || c == ','; }
static gboolean math_number(void) {
    GtkTextIter a, e, x, y, p;
    if (S.math == MR_OFF || !S.cur || S.cur->deleted || !gtk_text_buffer_get_selection_bounds(S.buf, &a, &e) || !g_unichar_isdigit(gtk_text_iter_get_char(&a)) || gtk_text_iter_has_tag(&a, S.tag[X_ANS])) return FALSE;
    line_bounds(&a, &x, &y);
    char *t = gtk_text_buffer_get_text(S.buf, &x, &y, FALSE);
    gboolean ok = strchr(t, '=') != NULL;
    g_free(t);
    if (!ok) return FALSE;
    for (p = a; gtk_text_iter_backward_char(&p) && num_char(&p);) a = p;
    for (e = a; num_char(&e) && !gtk_text_iter_has_tag(&e, S.tag[X_ANS]);) if (!gtk_text_iter_forward_char(&e)) break;
    gtk_text_buffer_select_range(S.buf, &a, &e);
    GtkTextMark **k = g_new(GtkTextMark *, 2);
    k[0] = g_object_ref(gtk_text_buffer_create_mark(S.buf, NULL, &a, TRUE)); k[1] = g_object_ref(gtk_text_buffer_create_mark(S.buf, NULL, &e, FALSE));
    GtkWidget *w = gtk_popover_new(), *b = mac_hbox("nt-step"), *l = mac_tool(G_CHEVLEFT, MT("Less", "Меньше", "Менше"), G_CALLBACK(step_num), GINT_TO_POINTER(-1)), *r = mac_tool(G_CHEVRIGHT, MT("More", "Больше", "Більше"), G_CALLBACK(step_num), GINT_TO_POINTER(1));
    gtk_widget_set_halign(b, GTK_ALIGN_CENTER);
    gtk_widget_add_css_class(w, "nt-arrows");
    gtk_box_append(GTK_BOX(b), l); gtk_box_append(GTK_BOX(b), r);
    gtk_popover_set_child(GTK_POPOVER(w), b);
    gtk_popover_set_position(GTK_POPOVER(w), GTK_POS_TOP);
    g_object_set_data_full(G_OBJECT(w), "marks", k, marks_free);
    GdkRectangle ra, re;
    gtk_text_view_get_iter_location(GTK_TEXT_VIEW(S.view), &a, &ra); gtk_text_view_get_iter_location(GTK_TEXT_VIEW(S.view), &e, &re);
    ra.width = MAX(1, re.x - ra.x);
    gtk_text_view_buffer_to_window_coords(GTK_TEXT_VIEW(S.view), GTK_TEXT_WINDOW_WIDGET, ra.x, ra.y, &ra.x, &ra.y);
    gtk_popover_set_pointing_to(GTK_POPOVER(w), &ra);
    gtk_widget_set_parent(w, S.view);
    g_signal_connect(w, "closed", G_CALLBACK(gtk_widget_unparent), NULL);
    gtk_popover_popup(GTK_POPOVER(w));
    return TRUE;
}
static void set_results(GtkWidget *b G_GNUC_UNUSED, gpointer u) { S.math = GPOINTER_TO_INT(u); math_run(TRUE); store_all(); }
static void math_init(void) {
    M.hints = g_ptr_array_new_with_free_func(hint_free); M.curves = g_ptr_array_new_with_free_func(curve_free);
    M.ink = g_ptr_array_new_with_free_func(inka_free); M.graphs = g_ptr_array_new();
    M.at = -1;
}
/* Another accent in System Settings: the answers and the graphs of the open note take it at once */
static void redraw_all(GtkWidget *w) {
    gtk_widget_queue_draw(w);
    for (GtkWidget *c = gtk_widget_get_first_child(w); c; c = gtk_widget_get_next_sibling(c)) redraw_all(c);
}
static void math_accent(void) {
    if (S.tag[X_ANS]) g_object_set(S.tag[X_ANS], "foreground-rgba", &mac_accent, NULL);
    if (S.win) redraw_all(S.win);
}
