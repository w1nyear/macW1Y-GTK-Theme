/* SPDX-License-Identifier: GPL-3.0-or-later */
/* mac-mail — Mail of macOS Tahoe: mailboxes, conversations, categories, rules, smart mailboxes, VIP, reminders */
#include "mac_mail_compose.h"
#include <gio/gdesktopappinfo.h>

typedef struct { GtkWidget *web, *win, *empty; GArray *ids; GHashTable *allowed, *details; gboolean shown; double x, y; } Reader;
/* ---- One row of the list ---- */
typedef struct { GObject o; gint64 id, thread; int count, unread, child; guint sig; char *head; } MlRow; /* id<0: outbox; head: a title between rows */
typedef struct { GObjectClass c; } MlRowClass;
static GType ml_row_get_type(void);
G_DEFINE_TYPE(MlRow, ml_row, G_TYPE_OBJECT)
static void ml_row_finalize(GObject *o) { g_free(((MlRow *)o)->head); G_OBJECT_CLASS(ml_row_parent_class)->finalize(o); }
static void ml_row_class_init(MlRowClass *k) { G_OBJECT_CLASS(k)->finalize = ml_row_finalize; }
static void ml_row_init(MlRow *r G_GNUC_UNUSED) {}

static struct {
    GtkWidget *win, *box, *side, *boxes, *undo, *undol, *status, *title, *sub, *cats, *catb[5], *list, *ltraffic, *ltoggle, *filterb, *tools, *search, *searchb, *sbox, *sug, *sugl, *flagb, *flagi, *mid, *lscroll, *grp[5], *token;
    GListStore *rows;
    GtkMultiSelection *sel;
    Src *src;
    Reader rd;
    int cat, filter, limit;
    gboolean filter_on, quiet, own_search;
    char *query, *side_sig, *tok_sql;
    int next; /* the row to choose when the chosen ones have gone */
    guint t_refresh, t_reader, t_seen, t_plan, t_search, t_undo;
    gint64 sending;
    GHashTable *open; /* conversations that are spread out */
    GHashTable *errors;
    gint64 checked;
} S;
static void refresh(void);
static void reader_load(Reader *r);
static void run_action(const char *name);
static void prefs_open(const char *page);
static void account_sheet(void);

/* ---- Chosen letters ---- */
static gint64 ONE; /* the letter whose menu was opened on the page */
static Reader *own_window(void) { /* the letter in a window of its own that the person works with now */
    GtkWindow *w = gtk_application_get_active_window(GTK_APPLICATION(APP));
    return w && GTK_WIDGET(w) != S.win ? g_object_get_data(G_OBJECT(w), "reader") : NULL;
}
static Reader *reader_cur(void) { Reader *r = own_window(); return r ? r : &S.rd; }
static GArray *chosen_rows(void) {
    GArray *a = g_array_new(FALSE, FALSE, sizeof(guint));
    GtkBitset *b = gtk_selection_model_get_selection(GTK_SELECTION_MODEL(S.sel));
    for (guint i = 0; i < gtk_bitset_get_size(b); i++) { guint v = gtk_bitset_get_nth(b, i); g_array_append_val(a, v); }
    gtk_bitset_unref(b);
    return a;
}
static gboolean conv_on(void) { return opt("conv", 1) && S.src && S.src->kind != SRC_LATER; }
static void conv_ids(MlRow *r, GArray *out) { /* the letters behind a row */
    if (r->count > 1 && !r->child) {
        char *w = src_where(S.src), *q = g_strdup_printf("SELECT m.id FROM msgs m JOIN boxes b ON b.id=m.box WHERE m.thread=? AND %s", S.query ? "b.role NOT IN ('junk','trash','virtual')" : w);
        sqlite3_stmt *s = db_q(q, "i", r->thread);
        while (s && sqlite3_step(s) == SQLITE_ROW) { gint64 v = sqlite3_column_int64(s, 0); g_array_append_val(out, v); }
        sqlite3_finalize(s);
        g_free(w); g_free(q);
    }
    if (!out->len || r->count <= 1 || r->child) g_array_append_val(out, r->id);
}
static GArray *chosen(void) {
    GArray *o = g_array_new(FALSE, FALSE, sizeof(gint64));
    Reader *own = own_window();
    if (ONE) { g_array_append_val(o, ONE); return o; }
    if (own) { g_array_append_vals(o, own->ids->data, own->ids->len); return o; }
    GArray *a = chosen_rows();
    for (guint i = 0; i < a->len; i++) {
        MlRow *r = g_list_model_get_item(G_LIST_MODEL(S.rows), g_array_index(a, guint, i));
        if (r->id > 0) { GArray *t = g_array_new(FALSE, FALSE, sizeof(gint64)); conv_ids(r, t); g_array_append_vals(o, t->data, t->len); g_array_unref(t); }
        g_object_unref(r);
    }
    g_array_unref(a);
    return o;
}
static gint64 chosen_one(void) { /* the letter that is answered: the newest of the chosen conversation that is not mine */
    GArray *ids = reader_cur()->ids;
    if (ONE) return ONE;
    if (ids->len) {
        gint64 best = 0, when = -1;
        for (guint i = 0; i < ids->len; i++) {
            gint64 id = g_array_index(ids, gint64, i), d = db_int("SELECT date FROM msgs WHERE id=?", "i", id);
            char *a = db_text("SELECT faddr FROM msgs WHERE id=?", "i", id);
            if (ids->len > 1 && a && is_me(a)) d /= 2;
            if (d > when) { when = d; best = id; }
            g_free(a);
        }
        return best;
    }
    GArray *a = chosen();
    gint64 r = a->len ? g_array_index(a, gint64, 0) : 0;
    g_array_unref(a);
    return r;
}
static gint64 chosen_later(void) {
    if (own_window()) return 0;
    GArray *a = chosen_rows();
    gint64 v = 0;
    if (a->len == 1) { MlRow *r = g_list_model_get_item(G_LIST_MODEL(S.rows), g_array_index(a, guint, 0)); if (r->id < 0) v = -r->id; g_object_unref(r); }
    g_array_unref(a);
    return v;
}
static void remember_next(void) { GArray *a = chosen_rows(); S.next = a->len ? (int)g_array_index(a, guint, 0) : -1; g_array_unref(a); }

/* ---- Menus ---- */
static GtkWidget *menu_home(GtkWidget *w) { GtkRoot *t = gtk_widget_get_root(w); GtkWidget *b = t ? g_object_get_data(G_OBJECT(t), "home") : NULL; return b ? b : S.box; }
static GtkWidget *menu_at(GtkWidget *w, double x, double y) { /* the parent stays although rows come and go */
    graphene_point_t p, in = GRAPHENE_POINT_INIT((float)x, (float)y);
    GtkWidget *home = menu_home(w);
    if (!gtk_widget_compute_point(w, home, &in, &p)) p = GRAPHENE_POINT_INIT(100, 100);
    GtkWidget *m = mac_menu(home);
    GdkRectangle r = {(int)p.x, (int)p.y, 1, 1};
    gtk_popover_set_pointing_to(GTK_POPOVER(m), &r);
    gtk_popover_set_position(GTK_POPOVER(m), GTK_POS_BOTTOM);
    gtk_widget_set_halign(m, GTK_ALIGN_START);
    return m;
}
static GtkWidget *menu_under(GtkWidget *w) { return menu_at(w, 0, gtk_widget_get_height(w) + 2); }
static void menu_head(GtkWidget *m, const char *t) { gtk_box_append(GTK_BOX(gtk_popover_get_child(GTK_POPOVER(m))), mac_label(t, "ml-mhead", 0)); }
static void item_action(GtkWidget *b, gpointer name) { (void)b; run_action(name); }
static void menu_act(GtkWidget *m, const char *text, gboolean on, const char *name) { mac_menu_add(m, text, on, G_CALLBACK(item_action), (gpointer)name); }
static void menu_scroll(GtkWidget *m) { /* a long list of mailboxes */
    GtkWidget *b = gtk_popover_get_child(GTK_POPOVER(m)), *s = gtk_scrolled_window_new();
    g_object_ref(b);
    gtk_popover_set_child(GTK_POPOVER(m), NULL);
    gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(s), b);
    gtk_scrolled_window_set_policy(GTK_SCROLLED_WINDOW(s), GTK_POLICY_NEVER, GTK_POLICY_AUTOMATIC);
    gtk_scrolled_window_set_propagate_natural_height(GTK_SCROLLED_WINDOW(s), TRUE);
    gtk_scrolled_window_set_propagate_natural_width(GTK_SCROLLED_WINDOW(s), TRUE);
    gtk_scrolled_window_set_max_content_height(GTK_SCROLLED_WINDOW(s), 460);
    gtk_popover_set_child(GTK_POPOVER(m), s);
    g_object_unref(b);
}

/* ---- Sidebar ---- */
static Glyph role_glyph(const char *r) { return !strcmp(r, "inbox") ? K_TRAY : !strcmp(r, "drafts") ? K_DOC : !strcmp(r, "sent") ? K_PLANE : !strcmp(r, "junk") ? K_JUNK : !strcmp(r, "trash") ? K_TRASH : !strcmp(r, "archive") || !strcmp(r, "all") ? K_ARCHIVE : K_FOLDER; }
static const char *const FLAG_EN[] = {"Red", "Orange", "Yellow", "Green", "Blue", "Purple", "Gray"}, *const FLAG_RU[] = {"Красный", "Оранжевый", "Жёлтый", "Зелёный", "Синий", "Лиловый", "Серый"}, *const FLAG_UK[] = {"Червоний", "Помаранчевий", "Жовтий", "Зелений", "Синій", "Бузковий", "Сірий"};
static const char *flag_name(int i) { char k[16]; g_snprintf(k, sizeof k, "flag-%d", i); return opts(k, MT(FLAG_EN[i], FLAG_RU[i], FLAG_UK[i])); }
static char *src_title(const Src *s) {
    switch (s->kind) {
    case SRC_INBOX: return g_strdup(MT("All Inboxes", "Все входящие", "Усі вхідні"));
    case SRC_VIP: { char *n = *s->key ? db_text("SELECT CASE WHEN name<>'' THEN name ELSE addr END FROM vips WHERE addr=?", "s", s->key) : NULL; return n ? n : g_strdup(MT("VIPs", "VIP", "VIP")); }
    case SRC_FLAG: return g_strdup(s->id ? flag_name((int)s->id - 1) : MT("Flagged", "С флажками", "З прапорцями"));
    case SRC_REMIND: return g_strdup(MT("Remind Me", "Напомнить", "Нагадати"));
    case SRC_DRAFTS: return g_strdup(MT("All Drafts", "Все черновики", "Усі чернетки"));
    case SRC_SENT: return g_strdup(MT("All Sent", "Все отправленные", "Усі надіслані"));
    case SRC_JUNK: return g_strdup(MT("All Junk", "Весь спам", "Увесь спам"));
    case SRC_TRASH: return g_strdup(MT("All Trash", "Вся корзина", "Увесь смітник"));
    case SRC_ARCHIVE: return g_strdup(MT("All Archive", "Весь архив", "Увесь архів"));
    case SRC_LATER: return g_strdup(s->id ? MT("Send Later", "Отправить позже", "Надіслати пізніше") : MT("Outbox", "Исходящие", "Вихідні"));
    case SRC_ALL: return g_strdup(MT("All Mailboxes", "Все ящики", "Усі скриньки"));
    case SRC_SMART: { JsonArray *l = opt_list("smart"); return g_strdup(s->id < json_array_get_length(l) ? json_object_get_string_member_with_default(json_array_get_object_element(l, (guint)s->id), "name", "") : ""); }
    case SRC_BOX: {
        sqlite3_stmt *q = db_q("SELECT b.role, b.name, a.name FROM boxes b JOIN accounts a ON a.id=b.account WHERE b.id=?", "i", s->id);
        char *r = NULL;
        if (sqlite3_step(q) == SQLITE_ROW) r = g_strdup_printf("%s — %s", role_name(col(q, 0), col(q, 1)), col(q, 2));
        sqlite3_finalize(q);
        return r ? r : g_strdup("");
    }
    default: return g_strdup("");
    }
}
static void src_go(Src *s) { /* takes it */
    gboolean other = !src_same(S.src, s);
    src_free(S.src);
    S.src = s;
    if (!other) return;
    S.limit = 400;
    S.next = -1;
    if (s->kind != SRC_INBOX) S.cat = 0;
    g_hash_table_remove_all(S.open);
    gtk_selection_model_unselect_all(GTK_SELECTION_MODEL(S.sel));
    refresh();
    GtkAdjustment *a = gtk_scrolled_window_get_vadjustment(GTK_SCROLLED_WINDOW(S.lscroll));
    gtk_adjustment_set_value(a, 0);
}
static void on_side_row(GtkListBox *l G_GNUC_UNUSED, GtkListBoxRow *r, gpointer u G_GNUC_UNUSED) {
    Src *s = r ? g_object_get_data(G_OBJECT(r), "src") : NULL;
    if (S.quiet || !s) return;
    src_go(src_new(s->kind, s->id, s->key));
}
static void on_side_open(GtkGestureClick *g, int n G_GNUC_UNUSED, double x G_GNUC_UNUSED, double y G_GNUC_UNUSED, gpointer key) {
    gtk_gesture_set_state(GTK_GESTURE(g), GTK_EVENT_SEQUENCE_CLAIMED);
    opt_set(key, !opt(key, 0));
    refresh();
}
static gboolean side_drop(GtkDropTarget *t, const GValue *v, double x G_GNUC_UNUSED, double y G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    Src *s = g_object_get_data(G_OBJECT(gtk_event_controller_get_widget(GTK_EVENT_CONTROLLER(t))), "src");
    const char *d = g_value_get_string(v);
    if (!s || !d || !g_str_has_prefix(d, "macmail:")) return FALSE;
    char **l = g_strsplit(d + 8, ",", -1);
    GArray *a = g_array_new(FALSE, FALSE, sizeof(gint64));
    for (int i = 0; l[i]; i++) { gint64 id = g_ascii_strtoll(l[i], NULL, 10); if (id > 0) g_array_append_val(a, id); }
    remember_next();
    if (s->kind == SRC_FLAG) do_mark(a, MF_FLAGGED, TRUE, s->id ? (int)s->id - 1 : 0, MT("Flag", "Флажок", "Прапорець"));
    else { const char *role = s->kind == SRC_INBOX ? "inbox" : s->kind == SRC_JUNK ? "junk" : s->kind == SRC_TRASH ? "trash" : s->kind == SRC_ARCHIVE ? "archive" : NULL; if (role || s->kind == SRC_BOX) do_move(a, role, s->id, MT("Move", "Перемещение", "Переміщення")); }
    g_array_unref(a); g_strfreev(l);
    refresh();
    return TRUE;
}
static void side_menu(GtkGestureClick *g, int n, double x, double y, gpointer u);
static GtkWidget *side_row(Glyph g, const char *name, gint64 count, int indent, const char *openkey, Src *s, const char *css) {
    GtkWidget *r = gtk_list_box_row_new(), *b = mac_hbox(NULL), *a = NULL, *i = glyph(g, 17), *l = mac_label(name, "ml-bn", 0);
    if (openkey) {
        a = mac_glyph(opt(openkey, 0) ? G_CHEVDOWN : G_CHEVRIGHT, 11);
        GtkGesture *c = gtk_gesture_click_new();
        g_signal_connect(c, "pressed", G_CALLBACK(on_side_open), (gpointer)openkey);
        gtk_widget_add_controller(a, GTK_EVENT_CONTROLLER(c));
    } else { a = mac_hbox(NULL); gtk_widget_set_size_request(a, 11, 11); }
    gtk_widget_add_css_class(a, "ml-arrow");
    gtk_widget_set_margin_start(a, indent);
    gtk_box_append(GTK_BOX(b), a);
    gtk_widget_add_css_class(i, "ml-bi");
    gtk_widget_set_margin_start(i, 5); gtk_widget_set_margin_end(i, 8);
    if (css) { if (*css == '#') { char *k = g_strdup_printf("f%c", css[1]); gtk_widget_add_css_class(i, k); g_free(k); } else gtk_widget_add_css_class(i, css); }
    gtk_box_append(GTK_BOX(b), i);
    gtk_label_set_ellipsize(GTK_LABEL(l), PANGO_ELLIPSIZE_END);
    gtk_widget_set_hexpand(l, TRUE);
    gtk_box_append(GTK_BOX(b), l);
    if (count) { char *t = g_strdup_printf("%ld", (long)count); gtk_box_append(GTK_BOX(b), mac_label(t, "ml-bc", 1)); g_free(t); }
    gtk_list_box_row_set_child(GTK_LIST_BOX_ROW(r), b);
    g_object_set_data_full(G_OBJECT(r), "src", s, src_free);
    GtkDropTarget *d = gtk_drop_target_new(G_TYPE_STRING, GDK_ACTION_MOVE | GDK_ACTION_COPY);
    g_signal_connect(d, "drop", G_CALLBACK(side_drop), NULL);
    gtk_widget_add_controller(r, GTK_EVENT_CONTROLLER(d));
    GtkGesture *m = gtk_gesture_click_new();
    gtk_gesture_single_set_button(GTK_GESTURE_SINGLE(m), GDK_BUTTON_SECONDARY);
    g_signal_connect(m, "pressed", G_CALLBACK(side_menu), NULL);
    gtk_widget_add_controller(r, GTK_EVENT_CONTROLLER(m));
    gtk_list_box_append(GTK_LIST_BOX(S.boxes), r);
    if (src_same(s, S.src)) gtk_list_box_select_row(GTK_LIST_BOX(S.boxes), GTK_LIST_BOX_ROW(r));
    return r;
}
static void side_head(const char *t, const char *key, const char *err) {
    GtkWidget *r = gtk_list_box_row_new(), *b = mac_hbox(NULL), *l = mac_label(t, "ml-sec", 0);
    gtk_list_box_row_set_selectable(GTK_LIST_BOX_ROW(r), FALSE);
    gtk_list_box_row_set_activatable(GTK_LIST_BOX_ROW(r), FALSE);
    gtk_widget_add_css_class(r, "ml-hrow");
    gtk_label_set_ellipsize(GTK_LABEL(l), PANGO_ELLIPSIZE_END);
    gtk_box_append(GTK_BOX(b), l);
    if (err) { GtkWidget *w = glyph(K_WARN, 14); gtk_widget_add_css_class(w, "ml-warn"); gtk_widget_set_margin_start(w, 6); gtk_widget_set_tooltip_text(w, err); gtk_box_append(GTK_BOX(b), w); }
    if (key) {
        GtkWidget *a = mac_glyph(opt(key, 0) ? G_CHEVRIGHT : G_CHEVDOWN, 11);
        gtk_widget_add_css_class(a, "ml-fold");
        gtk_box_append(GTK_BOX(b), mac_spacer());
        gtk_box_append(GTK_BOX(b), a);
        GtkGesture *c = gtk_gesture_click_new();
        g_signal_connect(c, "pressed", G_CALLBACK(on_side_open), (gpointer)key);
        gtk_widget_add_controller(r, GTK_EVENT_CONTROLLER(c));
    }
    gtk_list_box_row_set_child(GTK_LIST_BOX_ROW(r), b);
    gtk_list_box_append(GTK_LIST_BOX(S.boxes), r);
}
#define UNREAD "SELECT count(*) FROM msgs INDEXED BY m_un WHERE NOT flags & 1 AND box"
static void each_account(const char *role, SrcKind k G_GNUC_UNUSED) {
    if (!ACC) return;
    for (guint i = 0; i < ACC->len; i++) {
        Account *a = ACC->pdata[i];
        gint64 b = box_role(a->id, role);
        if (b) side_row(role_glyph(role), a->name, strcmp(role, "drafts") ? strcmp(role, "sent") ? db_int(UNREAD "=?", "i", b) : 0 : db_int("SELECT count(*) FROM msgs WHERE box=?", "i", b), 14, NULL, src_new(SRC_BOX, b, NULL), NULL);
    }
}
static char *side_signature(void) { /* what the panel shows, in short: it is made anew only when this changes */
    GString *s = g_string_new(S.query ? "q" : "");
    sqlite3_stmt *q = db_q("SELECT b.id, b.name, b.role, b.sel, (SELECT count(*) FROM msgs INDEXED BY m_un WHERE NOT flags & 1 AND box=b.id), CASE WHEN b.role='drafts' THEN (SELECT count(*) FROM msgs WHERE box=b.id) ELSE 0 END FROM boxes b ORDER BY b.id", NULL);
    while (sqlite3_step(q) == SQLITE_ROW) g_string_append_printf(s, "%s,%s,%s,%s,%s,%s;", col(q, 0), col(q, 1), col(q, 2), col(q, 3), col(q, 4), col(q, 5));
    sqlite3_finalize(q);
    q = db_q("SELECT addr||name FROM vips", NULL);
    while (sqlite3_step(q) == SQLITE_ROW) g_string_append(s, col(q, 0));
    sqlite3_finalize(q);
    q = db_q("SELECT color, count(*) FROM msgs WHERE flags & 4 GROUP BY color", NULL);
    while (sqlite3_step(q) == SQLITE_ROW) g_string_append_printf(s, "|%s:%s", col(q, 0), col(q, 1));
    sqlite3_finalize(q);
    g_string_append_printf(s, "|%ld,%ld", (long)db_int("SELECT count(*) FROM msgs WHERE remind>0", NULL), (long)db_int("SELECT count(*)+1000*sum(later)+7*sum(state) FROM outbox", NULL));
    JsonArray *l = opt_list("smart");
    for (guint i = 0; i < json_array_get_length(l); i++) g_string_append_printf(s, "/%s", json_object_get_string_member_with_default(json_array_get_object_element(l, i), "name", ""));
    for (guint i = 0; ACC && i < ACC->len; i++) { Account *a = ACC->pdata[i]; char *e = g_hash_table_lookup(S.errors, GINT_TO_POINTER((int)a->id)), k[32]; g_snprintf(k, sizeof k, "fold-%ld", (long)a->id); g_string_append_printf(s, "\\%s%s%ld", a->name, e ? e : "", (long)opt(k, 0)); }
    static const char *const K[] = {"open-inbox", "open-vip", "open-flag", "open-drafts", "open-sent", "fold-fav", "fold-smart"};
    for (gsize i = 0; i < G_N_ELEMENTS(K); i++) g_string_append_c(s, opt(K[i], 0) ? '1' : '0');
    for (int i = 0; i < 7; i++) g_string_append(s, flag_name(i));
    if (S.src) g_string_append_printf(s, "#%d.%ld.%s", S.src->kind, (long)S.src->id, S.src->key);
    return g_string_free(s, FALSE);
}
static void fill_side(void) {
    char *sig = side_signature();
    if (!g_strcmp0(sig, S.side_sig)) { g_free(sig); return; }
    g_free(S.side_sig);
    S.side_sig = sig;
    S.quiet = TRUE;
    gtk_list_box_remove_all(GTK_LIST_BOX(S.boxes));
    if (S.query) {
        side_head(MT("Search", "Поиск", "Пошук"), NULL, NULL);
        GtkWidget *r = side_row(K_TRAYS, MT("All Mailboxes", "Все ящики", "Усі скриньки"), 0, 0, NULL, src_new(SRC_ALL, 0, NULL), NULL);
        (void)r;
    }
    side_head(MT("Favorites", "Избранное", "Обране"), "fold-fav", NULL);
    if (!opt("fold-fav", 0)) {
        side_row(K_TRAYS, MT("All Inboxes", "Все входящие", "Усі вхідні"), db_int(UNREAD " IN (SELECT id FROM boxes WHERE role='inbox')", NULL), 0, "open-inbox", src_new(SRC_INBOX, 0, NULL), NULL);
        if (opt("open-inbox", 0)) each_account("inbox", SRC_BOX);
        side_row(K_STAR, MT("VIPs", "VIP", "VIP"), 0, 0, "open-vip", src_new(SRC_VIP, 0, NULL), "star");
        if (opt("open-vip", 0)) {
            sqlite3_stmt *q = db_q("SELECT addr, name FROM vips ORDER BY name", NULL);
            while (sqlite3_step(q) == SQLITE_ROW) side_row(K_STAR, *col(q, 1) ? col(q, 1) : col(q, 0), 0, 14, NULL, src_new(SRC_VIP, 0, col(q, 0)), "star");
            sqlite3_finalize(q);
        }
        side_row(K_FLAG, MT("Flagged", "С флажками", "З прапорцями"), db_int("SELECT count(*) FROM msgs m JOIN boxes b ON b.id=m.box WHERE m.flags & 4 AND b.role NOT IN ('trash','virtual')", NULL), 0, "open-flag", src_new(SRC_FLAG, 0, NULL), NULL);
        if (opt("open-flag", 0)) for (int i = 0; i < 7; i++) { gint64 n = db_int("SELECT count(*) FROM msgs m JOIN boxes b ON b.id=m.box WHERE m.flags & 4 AND m.color=? AND b.role NOT IN ('trash','virtual')", "i", (gint64)i); char k[] = {'#', (char)('0' + i), 0}; if (n) side_row(K_FLAGF, flag_name(i), n, 14, NULL, src_new(SRC_FLAG, i + 1, NULL), k); }
        side_row(K_CLOCK, MT("Remind Me", "Напомнить", "Нагадати"), db_int("SELECT count(*) FROM msgs WHERE remind>0", NULL), 0, NULL, src_new(SRC_REMIND, 0, NULL), NULL);
        side_row(K_DOC, MT("All Drafts", "Все черновики", "Усі чернетки"), db_int("SELECT count(*) FROM msgs WHERE box IN (SELECT id FROM boxes WHERE role='drafts')", NULL), 0, "open-drafts", src_new(SRC_DRAFTS, 0, NULL), NULL);
        if (opt("open-drafts", 0)) each_account("drafts", SRC_BOX);
        side_row(K_PLANE, MT("All Sent", "Все отправленные", "Усі надіслані"), 0, 0, "open-sent", src_new(SRC_SENT, 0, NULL), NULL);
        if (opt("open-sent", 0)) each_account("sent", SRC_BOX);
        gint64 n = db_int("SELECT count(*) FROM outbox WHERE later=1 AND state=0", NULL), o = db_int("SELECT count(*) FROM outbox WHERE NOT (later=1 AND state=0)", NULL);
        if (n) side_row(K_LATER, MT("Send Later", "Отправить позже", "Надіслати пізніше"), n, 0, NULL, src_new(SRC_LATER, 1, NULL), NULL);
        if (o) side_row(K_UP, MT("Outbox", "Исходящие", "Вихідні"), o, 0, NULL, src_new(SRC_LATER, 0, NULL), NULL);
    }
    JsonArray *l = opt_list("smart");
    if (json_array_get_length(l)) {
        side_head(MT("Smart Mailboxes", "Смарт-ящики", "Розумні скриньки"), "fold-smart", NULL);
        if (!opt("fold-smart", 0)) for (guint i = 0; i < json_array_get_length(l); i++) side_row(K_GEAR, json_object_get_string_member_with_default(json_array_get_object_element(l, i), "name", ""), 0, 0, NULL, src_new(SRC_SMART, i, NULL), "gray");
    }
    for (guint i = 0; ACC && i < ACC->len; i++) {
        Account *a = ACC->pdata[i];
        char k[32];
        g_snprintf(k, sizeof k, "fold-%ld", (long)a->id);
        const char *key = g_intern_string(k);
        side_head(a->name, key, g_hash_table_lookup(S.errors, GINT_TO_POINTER((int)a->id)));
        if (opt(key, 0)) continue;
        /* own folders first, then the usual ones, as in Mail */
        sqlite3_stmt *q = db_q("SELECT id, name, role, path, delim, sel FROM boxes WHERE account=? AND role<>'virtual' ORDER BY role<>'', CASE role WHEN 'inbox' THEN 1 WHEN 'drafts' THEN 2 WHEN 'sent' THEN 3 WHEN 'junk' THEN 4 WHEN 'trash' THEN 5 WHEN 'archive' THEN 6 ELSE 7 END, path COLLATE NOCASE", "i", a->id);
        while (sqlite3_step(q) == SQLITE_ROW) {
            const char *path = col(q, 3), *role = col(q, 2), *d = col(q, 4);
            int depth = 0;
            if (!*role && *d) for (const char *p = path; (p = strchr(p, *d)); p++) depth++;
            if (depth && (!g_ascii_strncasecmp(path, "INBOX", 5) || !strncmp(path, "[Gmail]", 7))) depth--;
            if (!sqlite3_column_int(q, 5) && !strncmp(path, "[Gmail]", 7)) continue;
            gint64 id = sqlite3_column_int64(q, 0);
            side_row(role_glyph(role), role_name(role, col(q, 1)), !strcmp(role, "drafts") ? db_int("SELECT count(*) FROM msgs WHERE box=?", "i", id) : strcmp(role, "sent") && strcmp(role, "trash") ? db_int(UNREAD "=?", "i", id) : 0, MIN(depth, 5) * 14, NULL, src_new(SRC_BOX, id, NULL), NULL);
        }
        sqlite3_finalize(q);
    }
    S.quiet = FALSE;
}

/* ---- List ---- */
static const struct { const char *key, *en, *ru, *uk, *sql; } SORTS[] = {{"date", "Date", "Дата", "Дата", "k"}, {"from", "From", "Отправитель", "Відправник", "fold(CASE WHEN fname<>'' THEN fname ELSE faddr END)"}, {"subject", "Subject", "Тема", "Тема", "fold(subject)"}, {"size", "Size", "Размер", "Розмір", "size"},
    {"att", "Attachments", "Вложения", "Вкладення", "att"}, {"flag", "Flags", "Флажки", "Прапорці", "flags & 4"}, {"unread", "Unread", "Непрочитанные", "Непрочитані", "NOT flags & 1"}};
enum { FL_UNREAD = 1, FL_FLAGGED = 2, FL_TOME = 4, FL_CCME = 8, FL_ATT = 16, FL_VIP = 32, FL_TODAY = 64 };
static const struct { int f; const char *en, *ru, *uk; } FILTERS[] = {{FL_UNREAD, "Unread", "Непрочитанные", "Непрочитані"}, {FL_FLAGGED, "Flagged", "С флажками", "З прапорцями"}, {FL_TOME, "To: Me", "Кому: мне", "Кому: мені"}, {FL_CCME, "CC: Me", "Копия: мне", "Копія: мені"}, {FL_ATT, "Only Mail with Attachments", "Только с вложениями", "Лише з вкладеннями"}, {FL_VIP, "Only from VIPs", "Только от VIP", "Лише від VIP"}, {FL_TODAY, "Only Mail Sent Today", "Только за сегодня", "Лише за сьогодні"}};
static void filter_sql(GString *w) {
    int f = S.filter;
    GString *me = g_string_new(NULL), *cc = g_string_new(NULL);
    for (guint i = 0; ACC && i < ACC->len; i++) { char *a = like("m.tos", ((Account *)ACC->pdata[i])->email, 0), *b = like("m.ccs", ((Account *)ACC->pdata[i])->email, 0); g_string_append_printf(me, "%s%s", i ? " OR " : "", a); g_string_append_printf(cc, "%s%s", i ? " OR " : "", b); g_free(a); g_free(b); }
    if (f & FL_UNREAD) g_string_append(w, " AND NOT m.flags & 1");
    if (f & FL_FLAGGED) g_string_append(w, " AND m.flags & 4");
    if (f & FL_TOME && me->len) g_string_append_printf(w, " AND (%s)", me->str);
    if (f & FL_CCME && cc->len) g_string_append_printf(w, " AND (%s)", cc->str);
    if (f & FL_ATT) g_string_append(w, " AND m.att>0");
    if (f & FL_VIP) g_string_append(w, " AND m.faddr IN (SELECT addr FROM vips)");
    if (f & FL_TODAY) g_string_append(w, " AND m.date>CAST(strftime('%s','now','localtime','start of day','utc') AS INT)");
    g_string_free(me, TRUE); g_string_free(cc, TRUE);
}
static gboolean cats_on(void) { return S.src && S.src->kind == SRC_INBOX && !S.query && opt("cats", 1); }
static MlRow *row_new(gint64 id, gint64 thread, int count, int unread, guint sig) { MlRow *r = g_object_new(ml_row_get_type(), NULL); r->id = id; r->thread = thread; r->count = count; r->unread = unread; r->sig = sig; return r; }
static MlRow *row_head(const char *t) { MlRow *r = row_new(0, 0, 0, 0, g_str_hash(t)); r->head = g_strdup(t); return r; }
static void add_query(GPtrArray *out, const char *where, const char *order, gboolean conv, int limit) {
    char *q = g_strdup_printf("SELECT id, thread, %s, %s, flags, color, body, remind, k, att FROM (SELECT m.*, max(m.date, -m.remind) AS k FROM msgs m JOIN boxes b ON b.id=m.box WHERE %s) %s ORDER BY %s LIMIT %d",
        conv ? "count(*)" : "1", conv ? "sum(NOT flags & 1)" : "NOT flags & 1", where, conv ? "GROUP BY thread HAVING max(k)" : "", order, limit);
    sqlite3_stmt *s = db_q(q, NULL);
    while (s && sqlite3_step(s) == SQLITE_ROW) {
        guint h = 17;
        for (int i = 2; i < 10; i++) h = h * 31 + (guint)sqlite3_column_int64(s, i);
        MlRow *r = row_new(sqlite3_column_int64(s, 0), sqlite3_column_int64(s, 1), sqlite3_column_int(s, 2), sqlite3_column_int(s, 3), h);
        g_ptr_array_add(out, r);
        if (conv && r->count > 1 && g_hash_table_contains(S.open, GINT_TO_POINTER((int)r->thread))) { /* spread out: its letters under it */
            r->sig++;
            char *w = g_strdup_printf("SELECT m.id, m.flags, m.color, m.body FROM msgs m JOIN boxes b ON b.id=m.box WHERE m.thread=%ld AND %s ORDER BY m.date DESC", (long)r->thread, where);
            sqlite3_stmt *t = db_q(w, NULL);
            while (t && sqlite3_step(t) == SQLITE_ROW) { MlRow *c = row_new(sqlite3_column_int64(t, 0), r->thread, 1, !(sqlite3_column_int(t, 1) & 1), (guint)(sqlite3_column_int(t, 1) * 31 + sqlite3_column_int(t, 2) * 7 + sqlite3_column_int(t, 3) + 1000003)); c->child = 1; g_ptr_array_add(out, c); }
            sqlite3_finalize(t);
            g_free(w);
        }
    }
    sqlite3_finalize(s);
    g_free(q);
}
static void put_rows(GPtrArray *n) { /* only what differs is replaced, so nothing jumps */
    guint old = g_list_model_get_n_items(G_LIST_MODEL(S.rows)), a = 0, b = 0;
    GArray *keep = chosen_rows();
    GHashTable *ids = g_hash_table_new(g_int64_hash, g_int64_equal);
    GPtrArray *held = g_ptr_array_new_with_free_func(g_object_unref);
    for (guint i = 0; i < keep->len; i++) { MlRow *r = g_list_model_get_item(G_LIST_MODEL(S.rows), g_array_index(keep, guint, i)); g_ptr_array_add(held, r); g_hash_table_insert(ids, &r->id, r); }
#define SAME(i, j) ({ MlRow *x = g_list_model_get_item(G_LIST_MODEL(S.rows), i), *y = n->pdata[j]; gboolean e = x->id == y->id && x->sig == y->sig && x->child == y->child; g_object_unref(x); e; })
    while (a < old && a < n->len && SAME(a, a)) a++;
    while (b < old - a && b < n->len - a && SAME(old - 1 - b, n->len - 1 - b)) b++;
#undef SAME
    S.quiet = TRUE;
    if (old - a - b || n->len - a - b) g_list_store_splice(S.rows, a, old - a - b, n->pdata + a, n->len - a - b);
    guint left = 0;
    if (old - a - b || n->len - a - b)
        for (guint i = a; i < n->len - b; i++) { MlRow *r = n->pdata[i], *h = g_hash_table_lookup(ids, &r->id); if (h && h->child == r->child) gtk_selection_model_select_item(GTK_SELECTION_MODEL(S.sel), i, FALSE); }
    GtkBitset *bs = gtk_selection_model_get_selection(GTK_SELECTION_MODEL(S.sel));
    left = (guint)gtk_bitset_get_size(bs);
    gtk_bitset_unref(bs);
    S.quiet = FALSE;
    if (!left && keep->len) { /* the chosen ones have gone: the next one */
        int i = S.next >= 0 ? S.next : -1;
        if (i >= 0 && n->len) { i = MIN(i, (int)n->len - 1); gtk_selection_model_select_item(GTK_SELECTION_MODEL(S.sel), (guint)i, TRUE); }
        else g_signal_emit_by_name(S.sel, "selection-changed", 0, 1);
    }
    S.next = -1;
    g_hash_table_unref(ids); g_ptr_array_unref(held); g_array_unref(keep);
}
static void fill_list(void) {
    GPtrArray *n = g_ptr_array_new_with_free_func(g_object_unref);
    GString *w = g_string_new(NULL);
    char *base = S.src ? src_where(S.src) : g_strdup("0"), *sub = NULL;
    gint64 total = 0;
    gboolean conv = conv_on();
    int so = CLAMP((int)opt("sort", 0), 0, (int)G_N_ELEMENTS(SORTS) - 1);
    gboolean asc = opt("sort-up", 0);
    char *order = g_strdup_printf("%s %s, k DESC", SORTS[so].sql, asc ? "ASC" : so == 1 || so == 2 ? "ASC" : "DESC");
    if (so == 1 || so == 2) { g_free(order); order = g_strdup_printf("%s %s, k DESC", SORTS[so].sql, asc ? "DESC" : "ASC"); }
    if (S.src && S.src->kind == SRC_LATER && !S.query) {
        sqlite3_stmt *q = db_q(S.src->id ? "SELECT id, state, due FROM outbox WHERE later=1 AND state=0 ORDER BY due" : "SELECT id, state, due FROM outbox WHERE NOT (later=1 AND state=0) ORDER BY id DESC", NULL);
        while (sqlite3_step(q) == SQLITE_ROW) g_ptr_array_add(n, row_new(-sqlite3_column_int64(q, 0), 0, 1, 0, (guint)(sqlite3_column_int(q, 1) * 7 + sqlite3_column_int64(q, 2))));
        sqlite3_finalize(q);
        total = n->len;
    } else {
        g_string_append_printf(w, "%s", base);
        if (S.query) {
            char *f = fts_query(S.query, NULL), *e = sql_quote(f);
            if (*f) g_string_append_printf(w, " AND m.id IN (SELECT rowid FROM fts WHERE fts MATCH %s)", e);
            if (S.tok_sql) g_string_append_printf(w, " AND %s", S.tok_sql);
            if (*f && opt("top-hits", 1)) { /* the best matches first */
                char *t = g_strdup_printf("%s AND m.id IN (SELECT rowid FROM fts WHERE fts MATCH %s ORDER BY bm25(fts, 6, 8, 1, 4) LIMIT 2)", w->str, e);
                g_ptr_array_add(n, row_head(MT("Top Results", "Лучшие совпадения", "Найкращі збіги")));
                guint was = n->len;
                add_query(n, t, "k DESC", FALSE, 2);
                if (n->len == was) g_ptr_array_set_size(n, 0); else g_ptr_array_add(n, row_head(MT("All Results", "Все результаты", "Усі результати")));
                for (guint i = was; i < n->len; i++) ((MlRow *)n->pdata[i])->sig ^= 0x5a5a;
                g_free(t);
            }
            g_free(f); g_free(e);
        }
        if (cats_on() && S.cat >= 0) g_string_append_printf(w, " AND m.cat=%d", S.cat);
        if (S.filter_on) filter_sql(w);
        char *q = g_strdup_printf("SELECT count(*) FROM msgs m JOIN boxes b ON b.id=m.box WHERE %s", w->str);
        total = db_int(q, NULL);
        g_free(q);
        add_query(n, w->str, order, conv, S.limit);
    }
    put_rows(n);
    char *t = S.query ? g_strdup(MT("Searching", "Поиск", "Пошук")) : S.src ? src_title(S.src) : g_strdup("");
    gtk_label_set_text(GTK_LABEL(S.title), t);
    g_free(t);
    static const char *const CEN[] = {"Primary", "Transactions", "Updates", "Promotions"}, *const CRU[] = {"Основные", "Покупки", "Обновления", "Промоакции"}, *const CUK[] = {"Основні", "Покупки", "Оновлення", "Промоакції"};
    const char *cn = cats_on() ? S.cat < 0 ? MT("All Mail", "Все письма", "Усі листи") : MT(CEN[S.cat], CRU[S.cat], CUK[S.cat]) : NULL;
    if (S.filter_on) {
        GString *f = g_string_new(NULL);
        for (gsize i = 0; i < G_N_ELEMENTS(FILTERS); i++) if (S.filter & FILTERS[i].f) g_string_append_printf(f, "%s%s", f->len ? ", " : "", MT(FILTERS[i].en, FILTERS[i].ru, FILTERS[i].uk));
        sub = g_strdup_printf("%s%s%s: %s", cn ? cn : "", cn ? " · " : "", MT("Filter by", "Фильтр", "Фільтр"), f->str);
        g_string_free(f, TRUE);
    } else if (S.query) { char *b = src_title(S.src); sub = g_strdup_printf("%s, %ld %s", b, (long)total, mac_plural((guint)total, MT("result", "результат", "результат"), MT("results", "результата", "результати"), MT("results", "результатов", "результатів"))); g_free(b); }
    else sub = g_strdup_printf("%s%s%ld %s", cn ? cn : "", cn ? " · " : "", (long)total, mac_plural((guint)total, MT("message", "письмо", "лист"), MT("messages", "письма", "листи"), MT("messages", "писем", "листів")));
    gtk_label_set_text(GTK_LABEL(S.sub), sub);
    gtk_widget_set_visible(S.cats, cats_on());
    if (S.filter_on) gtk_widget_add_css_class(S.filterb, "ml-onb"); else gtk_widget_remove_css_class(S.filterb, "ml-onb");
    for (int i = 0; i < 5; i++) {
        gboolean on = S.cat == (i < 4 ? i : -1);
        if (on) gtk_widget_add_css_class(S.catb[i], "on"); else gtk_widget_remove_css_class(S.catb[i], "on");
        gtk_widget_set_visible(g_object_get_data(G_OBJECT(S.catb[i]), "label"), on);
        gtk_widget_set_hexpand(S.catb[i], on);
    }
    g_free(base); g_free(sub); g_free(order);
    g_string_free(w, TRUE);
    g_ptr_array_unref(n);
}
static void badge(void) { /* on the icon in Dock */
    static gint64 was = -1;
    int m = (int)opt("badge", 1);
    gint64 n = m == 0 ? 0 : m == 1 ? db_int(UNREAD " IN (SELECT id FROM boxes WHERE role='inbox')", NULL) : m == 2 ? db_int("SELECT count(*) FROM msgs m JOIN boxes b ON b.id=m.box WHERE b.role='inbox' AND NOT m.flags & 1 AND m.cat=0", NULL) : db_int("SELECT count(*) FROM msgs m JOIN boxes b ON b.id=m.box WHERE NOT m.flags & 1 AND b.role NOT IN ('junk','trash','virtual','all')", NULL);
    GDBusConnection *b = g_application_get_dbus_connection(G_APPLICATION(APP));
    if (n == was || !b) return;
    was = n;
    GVariantBuilder v;
    g_variant_builder_init(&v, G_VARIANT_TYPE("a{sv}"));
    g_variant_builder_add(&v, "{sv}", "count", g_variant_new_int64(n));
    g_variant_builder_add(&v, "{sv}", "count-visible", g_variant_new_boolean(n > 0));
    g_dbus_connection_emit_signal(b, NULL, "/org/macw1y/Mail", "com.canonical.Unity.LauncherEntry", "Update", g_variant_new("(sa{sv})", "application://org.macw1y.Mail.desktop", &v), NULL);
}
static void buttons_state(void) {
    GArray *a = chosen();
    gboolean on = a->len > 0;
    for (int i = 0; i < 5; i++) if (S.grp[i]) gtk_widget_set_sensitive(S.grp[i], on);
    int color = -1;
    gboolean junk = FALSE;
    if (on) {
        gint64 id = g_array_index(a, gint64, 0);
        if (db_int("SELECT flags & 4 FROM msgs WHERE id=?", "i", id)) color = (int)db_int("SELECT color FROM msgs WHERE id=?", "i", id);
        junk = in_role(id, "junk") || db_int("SELECT flags & 64 FROM msgs WHERE id=?", "i", id);
    }
    glyph_set(S.flagi, color >= 0 ? K_FLAGF : K_FLAG);
    for (int i = 0; i < 7; i++) { char k[] = {'f', (char)('0' + i), 0}; if (i == color) gtk_widget_add_css_class(S.flagi, k); else gtk_widget_remove_css_class(S.flagi, k); }
    GtkWidget *j = g_object_get_data(G_OBJECT(S.win), "junk");
    glyph_set(gtk_button_get_child(GTK_BUTTON(j)), junk ? K_NOTJUNK : K_JUNK);
    gtk_widget_set_tooltip_text(j, junk ? MT("Not Junk", "Не спам", "Не спам") : MT("Junk", "В спам", "У спам"));
    g_array_unref(a);
}
static void status_text(void) {
    char *t = NULL;
    gboolean busy = FALSE;
    for (guint i = 0; ACC && i < ACC->len; i++) if (((Account *)ACC->pdata[i])->busy) busy = TRUE;
    if (busy) t = g_strdup(MT("Checking for Mail…", "Проверка почты…", "Перевірка пошти…"));
    else if (g_hash_table_size(S.errors)) t = g_strdup(MT("Some accounts are offline", "Нет связи с сервером", "Немає зв’язку з сервером"));
    else if (S.checked) { gint64 m = (now_s() - S.checked) / 60; char *w = when_text(S.checked, 0); t = m < 1 ? g_strdup(MT("Updated Just Now", "Обновлено только что", "Оновлено щойно")) : g_strdup_printf(MT("Updated at %s", "Обновлено в %s", "Оновлено о %s"), w); g_free(w); }
    gtk_label_set_text(GTK_LABEL(S.status), t ? t : "");
    g_free(t);
}
static gboolean refresh_now(gpointer u G_GNUC_UNUSED) {
    S.t_refresh = 0;
    if (!S.win) return G_SOURCE_REMOVE;
    fill_side();
    fill_list();
    buttons_state();
    status_text();
    badge();
    return G_SOURCE_REMOVE;
}
static void refresh(void) { if (!S.t_refresh) S.t_refresh = g_timeout_add(30, refresh_now, NULL); }

/* ---- A row on the screen ---- */
typedef struct { GtkWidget *box, *head, *dot, *arrow, *name, *count, *where, *date, *subj, *clip, *flag, *clock, *prev, *left, *right, *card; GtkListItem *item; double dx; } Cell;
static void mark_words(GtkWidget *l, const char *t) { /* what was looked for is yellow */
    gtk_label_set_text(GTK_LABEL(l), t);
    if (!S.query || !*S.query) { gtk_label_set_attributes(GTK_LABEL(l), NULL); return; }
    char *low = g_utf8_strdown(t, -1), *q = g_utf8_strdown(S.query, -1), **w = g_strsplit(q, " ", 8);
    PangoAttrList *a = pango_attr_list_new();
    if (strlen(low) == strlen(t)) for (int i = 0; w[i]; i++) if (*w[i]) for (char *p = low; (p = strstr(p, w[i])); p += strlen(w[i])) {
        if (p > low && g_unichar_isalnum(g_utf8_get_char(g_utf8_prev_char(p)))) continue;
        PangoAttribute *x = pango_attr_background_new(0xffff, 0xe8e8, 0x7070), *y = pango_attr_foreground_new(0, 0, 0);
        x->start_index = y->start_index = (guint)(p - low); x->end_index = y->end_index = (guint)(p - low + strlen(w[i]));
        pango_attr_list_insert(a, x); pango_attr_list_insert(a, y);
    }
    gtk_label_set_attributes(GTK_LABEL(l), a);
    pango_attr_list_unref(a); g_strfreev(w); g_free(low); g_free(q);
}
static void on_spread(GtkGestureClick *g, int n G_GNUC_UNUSED, double x G_GNUC_UNUSED, double y G_GNUC_UNUSED, gpointer u) {
    MlRow *r = gtk_list_item_get_item(((Cell *)u)->item);
    if (!r || r->count < 2 || r->child) return;
    gtk_gesture_set_state(GTK_GESTURE(g), GTK_EVENT_SEQUENCE_CLAIMED);
    gpointer k = GINT_TO_POINTER((int)r->thread);
    if (!g_hash_table_remove(S.open, k)) g_hash_table_add(S.open, k);
    refresh();
}
static void swipe_close(Cell *c) { c->dx = 0; gtk_revealer_set_reveal_child(GTK_REVEALER(c->left), FALSE); gtk_revealer_set_reveal_child(GTK_REVEALER(c->right), FALSE); }
static void swipe_do(GtkWidget *b, gpointer name) {
    Cell *c = g_object_get_data(G_OBJECT(gtk_widget_get_ancestor(b, GTK_TYPE_OVERLAY)), "cell");
    gtk_selection_model_select_item(GTK_SELECTION_MODEL(S.sel), gtk_list_item_get_position(c->item), TRUE);
    swipe_close(c);
    if (!strcmp(name, "remind")) { /* the choice of the hour, next to the row */
        GtkWidget *m = menu_under(b);
        menu_act(m, MT("Remind Me in 1 Hour", "Напомнить через 1 час", "Нагадати за 1 годину"), FALSE, "remind-hour");
        if (tonight() > now_s()) menu_act(m, MT("Remind Me Tonight", "Напомнить вечером", "Нагадати ввечері"), FALSE, "remind-tonight");
        menu_act(m, MT("Remind Me Tomorrow", "Напомнить завтра", "Нагадати завтра"), FALSE, "remind-tomorrow");
        menu_act(m, MT("Remind Me Later…", "Напомнить позже…", "Нагадати пізніше…"), FALSE, "remind-later");
        gtk_popover_popup(GTK_POPOVER(m));
    } else run_action(name);
}
static GtkWidget *swipe_button(Glyph g, const char *text, const char *css, const char *name) {
    GtkWidget *b = gtk_button_new(), *v = mac_vbox(NULL), *p = mac_vbox("ml-pill");
    gtk_widget_add_css_class(p, css);
    gtk_box_append(GTK_BOX(p), glyph(g, 17));
    gtk_widget_set_vexpand(gtk_widget_get_first_child(p), TRUE);
    gtk_box_append(GTK_BOX(v), p);
    gtk_box_append(GTK_BOX(v), mac_label(text, "ml-pt", .5));
    gtk_widget_set_valign(v, GTK_ALIGN_CENTER);
    gtk_button_set_child(GTK_BUTTON(b), v);
    gtk_widget_add_css_class(b, "ml-swipe");
    g_signal_connect(b, "clicked", G_CALLBACK(swipe_do), (gpointer)name);
    return b;
}
static gboolean on_swipe(GtkEventControllerScroll *k, double dx, double dy, gpointer u) { /* two fingers sideways, as on a trackpad of a Mac */
    Cell *c = u;
    MlRow *r = gtk_list_item_get_item(c->item);
    if (!r || r->id <= 0 || fabs(dx) <= fabs(dy) || gtk_event_controller_scroll_get_unit(k) != GDK_SCROLL_UNIT_SURFACE) return FALSE;
    c->dx = CLAMP(c->dx + dx, -200, 200);
    if (c->dx > 40) { gtk_revealer_set_reveal_child(GTK_REVEALER(c->right), TRUE); gtk_revealer_set_reveal_child(GTK_REVEALER(c->left), FALSE); }
    else if (c->dx < -40) { gtk_revealer_set_reveal_child(GTK_REVEALER(c->left), TRUE); gtk_revealer_set_reveal_child(GTK_REVEALER(c->right), FALSE); }
    else { gtk_revealer_set_reveal_child(GTK_REVEALER(c->left), FALSE); gtk_revealer_set_reveal_child(GTK_REVEALER(c->right), FALSE); }
    return TRUE;
}
static void row_menu(GtkGestureClick *g, int n, double x, double y, gpointer u);
static GdkContentProvider *drag_ids(GtkDragSource *d G_GNUC_UNUSED, double x G_GNUC_UNUSED, double y G_GNUC_UNUSED, gpointer u) {
    Cell *c = u;
    guint pos = gtk_list_item_get_position(c->item);
    if (!gtk_selection_model_is_selected(GTK_SELECTION_MODEL(S.sel), pos)) gtk_selection_model_select_item(GTK_SELECTION_MODEL(S.sel), pos, TRUE);
    GArray *a = chosen();
    GString *s = g_string_new("macmail:");
    for (guint i = 0; i < a->len; i++) g_string_append_printf(s, "%s%ld", i ? "," : "", (long)g_array_index(a, gint64, i));
    GdkContentProvider *p = a->len ? gdk_content_provider_new_typed(G_TYPE_STRING, s->str) : NULL;
    g_string_free(s, TRUE); g_array_unref(a);
    return p;
}
static void cell_setup(GtkListItemFactory *f G_GNUC_UNUSED, GtkListItem *it, gpointer u G_GNUC_UNUSED) {
    Cell *c = g_new0(Cell, 1);
    GtkWidget *ov = gtk_overlay_new(), *row = mac_hbox(NULL), *edge = mac_vbox("ml-edge"), *v = mac_vbox("ml-body"), *l1 = mac_hbox(NULL), *l2 = mac_hbox(NULL), *b = mac_hbox("ml-row"), *h;
    c->item = it;
    c->box = b;
    c->head = mac_label("", "ml-lhead", 0);
    c->dot = mac_vbox("ml-dot");
    gtk_widget_set_halign(c->dot, GTK_ALIGN_CENTER); gtk_widget_set_valign(c->dot, GTK_ALIGN_START);
    c->arrow = glyph(K_REPLY, 13);
    gtk_widget_add_css_class(c->arrow, "ml-gdim");
    gtk_box_append(GTK_BOX(edge), c->dot); gtk_box_append(GTK_BOX(edge), c->arrow);
    c->name = mac_label("", "ml-from", 0); c->count = mac_label("", "ml-count", .5); c->where = mac_label("", "ml-dim", 1); c->date = mac_label("", "ml-dim", 1);
    gtk_label_set_ellipsize(GTK_LABEL(c->name), PANGO_ELLIPSIZE_END); gtk_label_set_ellipsize(GTK_LABEL(c->where), PANGO_ELLIPSIZE_END);
    gtk_label_set_width_chars(GTK_LABEL(c->where), 6); gtk_label_set_max_width_chars(GTK_LABEL(c->where), 20);
    gtk_widget_set_valign(c->count, GTK_ALIGN_CENTER);
    gtk_box_append(GTK_BOX(l1), c->name); gtk_box_append(GTK_BOX(l1), mac_spacer()); gtk_box_append(GTK_BOX(l1), c->where); gtk_box_append(GTK_BOX(l1), c->date); gtk_box_append(GTK_BOX(l1), c->count);
    c->subj = mac_label("", "ml-subj", 0);
    gtk_label_set_ellipsize(GTK_LABEL(c->subj), PANGO_ELLIPSIZE_END);
    gtk_widget_set_hexpand(c->subj, TRUE);
    c->clock = glyph(K_CLOCK, 13); c->clip = glyph(K_CLIP, 13); c->flag = glyph(K_FLAGF, 13);
    gtk_widget_add_css_class(c->clip, "ml-gdim"); gtk_widget_add_css_class(c->clock, "ml-gdim");
    gtk_widget_set_margin_start(c->clip, 7); gtk_widget_set_margin_start(c->clock, 7); gtk_widget_set_margin_start(c->flag, 7);
    gtk_box_append(GTK_BOX(l2), c->subj); gtk_box_append(GTK_BOX(l2), c->clock); gtk_box_append(GTK_BOX(l2), c->clip); gtk_box_append(GTK_BOX(l2), c->flag);
    c->prev = mac_label("", "ml-prev", 0);
    gtk_label_set_wrap(GTK_LABEL(c->prev), TRUE); gtk_label_set_wrap_mode(GTK_LABEL(c->prev), PANGO_WRAP_WORD_CHAR);
    gtk_label_set_ellipsize(GTK_LABEL(c->prev), PANGO_ELLIPSIZE_END);
    gtk_label_set_yalign(GTK_LABEL(c->prev), 0);
    gtk_box_append(GTK_BOX(v), l1); gtk_box_append(GTK_BOX(v), l2); gtk_box_append(GTK_BOX(v), c->prev);
    gtk_widget_set_hexpand(v, TRUE);
    gtk_box_append(GTK_BOX(b), edge); gtk_box_append(GTK_BOX(b), v);
    gtk_widget_set_hexpand(b, TRUE);
    c->card = b;
    c->left = gtk_revealer_new(); c->right = gtk_revealer_new();
    gtk_revealer_set_transition_type(GTK_REVEALER(c->left), GTK_REVEALER_TRANSITION_TYPE_SLIDE_RIGHT); gtk_revealer_set_transition_type(GTK_REVEALER(c->right), GTK_REVEALER_TRANSITION_TYPE_SLIDE_LEFT);
    h = mac_hbox(NULL);
    gtk_box_append(GTK_BOX(h), swipe_button(K_LETTER, MT("Unread", "Не прочит.", "Не прочит."), "blue", "toggle-read")); gtk_box_append(GTK_BOX(h), swipe_button(K_CLOCK, MT("Remind Me", "Напомнить", "Нагадати"), "violet", "remind"));
    gtk_revealer_set_child(GTK_REVEALER(c->left), h);
    h = mac_hbox(NULL);
    gtk_box_append(GTK_BOX(h), swipe_button(K_FLAG, MT("Flag", "Флажок", "Прапорець"), "orange", "flag")); gtk_box_append(GTK_BOX(h), swipe_button(K_ARCHIVE, MT("Archive", "Архив", "Архів"), "violet", "archive")); gtk_box_append(GTK_BOX(h), swipe_button(K_TRASH, MT("Trash", "Удалить", "Видалити"), "red", "delete"));
    gtk_revealer_set_child(GTK_REVEALER(c->right), h);
    gtk_box_append(GTK_BOX(row), c->left); gtk_box_append(GTK_BOX(row), b); gtk_box_append(GTK_BOX(row), c->right);
    h = mac_vbox(NULL);
    gtk_box_append(GTK_BOX(h), c->head); gtk_box_append(GTK_BOX(h), row);
    gtk_overlay_set_child(GTK_OVERLAY(ov), h);
    g_object_set_data_full(G_OBJECT(ov), "cell", c, g_free);
    GtkGesture *g = gtk_gesture_click_new();
    gtk_gesture_single_set_button(GTK_GESTURE_SINGLE(g), GDK_BUTTON_SECONDARY);
    g_signal_connect(g, "pressed", G_CALLBACK(row_menu), c);
    gtk_widget_add_controller(ov, GTK_EVENT_CONTROLLER(g));
    g = gtk_gesture_click_new();
    g_signal_connect(g, "pressed", G_CALLBACK(on_spread), c);
    gtk_widget_add_controller(c->count, GTK_EVENT_CONTROLLER(g));
    GtkEventController *k = gtk_event_controller_scroll_new(GTK_EVENT_CONTROLLER_SCROLL_BOTH_AXES);
    g_signal_connect(k, "scroll", G_CALLBACK(on_swipe), c);
    gtk_widget_add_controller(ov, k);
    GtkDragSource *d = gtk_drag_source_new();
    gtk_drag_source_set_actions(d, GDK_ACTION_MOVE | GDK_ACTION_COPY);
    g_signal_connect(d, "prepare", G_CALLBACK(drag_ids), c);
    gtk_widget_add_controller(ov, GTK_EVENT_CONTROLLER(d));
    gtk_list_item_set_child(it, ov);
}
static void people_short(GString *o, const char *list) { GPtrArray *l = mm_addrs(list); for (guint i = 0; i < l->len; i++) { MmAddr *a = l->pdata[i]; g_string_append_printf(o, "%s%s", o->len ? ", " : "", *a->name ? a->name : a->addr); } g_ptr_array_unref(l); }
static void cell_bind(GtkListItemFactory *f G_GNUC_UNUSED, GtkListItem *it, gpointer u G_GNUC_UNUSED) {
    Cell *c = g_object_get_data(G_OBJECT(gtk_list_item_get_child(it)), "cell");
    MlRow *r = gtk_list_item_get_item(it);
    swipe_close(c);
    gtk_widget_set_visible(c->head, r->head != NULL);
    gtk_widget_set_visible(gtk_widget_get_parent(c->box), r->head == NULL);
    gtk_list_item_set_selectable(it, r->head == NULL);
    gtk_list_item_set_activatable(it, r->head == NULL);
    if (r->head) { gtk_label_set_text(GTK_LABEL(c->head), r->head); return; }
    int lines = CLAMP((int)opt("preview", 2), 0, 5);
    gtk_label_set_lines(GTK_LABEL(c->prev), MAX(lines, 1));
    gtk_widget_set_visible(c->prev, lines > 0);
    gtk_widget_set_size_request(c->prev, -1, lines * 14);
    if (r->child) gtk_widget_add_css_class(c->box, "ml-child"); else gtk_widget_remove_css_class(c->box, "ml-child");
    if (r->id < 0) { /* waits to be sent */
        sqlite3_stmt *q = db_q("SELECT tos, subject, due, state, err, later FROM outbox WHERE id=?", "i", -r->id);
        if (sqlite3_step(q) == SQLITE_ROW) {
            GString *p = g_string_new(NULL);
            people_short(p, col(q, 0));
            char *w = when_text(sqlite3_column_int64(q, 2), 1);
            gtk_label_set_text(GTK_LABEL(c->name), p->str);
            gtk_label_set_text(GTK_LABEL(c->subj), *col(q, 1) ? col(q, 1) : MT("No Subject", "Без темы", "Без теми"));
            gtk_label_set_text(GTK_LABEL(c->prev), sqlite3_column_int(q, 3) == 2 ? col(q, 4) : sqlite3_column_int(q, 3) == 1 ? MT("Sending…", "Отправляется…", "Надсилається…") : w);
            gtk_label_set_text(GTK_LABEL(c->date), ""); gtk_label_set_text(GTK_LABEL(c->where), "");
            g_string_free(p, TRUE); g_free(w);
        }
        sqlite3_finalize(q);
        gtk_widget_set_visible(c->dot, FALSE); gtk_widget_set_visible(c->arrow, FALSE); gtk_widget_set_visible(c->count, FALSE); gtk_widget_set_visible(c->clip, FALSE); gtk_widget_set_visible(c->flag, FALSE); gtk_widget_set_visible(c->clock, FALSE);
        return;
    }
    sqlite3_stmt *q = db_q("SELECT m.fname, m.faddr, m.tos, m.subject, m.date, m.flags, m.color, m.att, m.preview, m.remind, b.role, b.name, a.name, m.tint, m.body FROM msgs m JOIN boxes b ON b.id=m.box JOIN accounts a ON a.id=m.account WHERE m.id=?", "i", r->id);
    if (sqlite3_step(q) == SQLITE_ROW) {
        int flags = sqlite3_column_int(q, 5), color = CLAMP(sqlite3_column_int(q, 6), 0, 6);
        const char *role = col(q, 10), *tint = col(q, 13);
        gint64 rem = sqlite3_column_int64(q, 9);
        gboolean out = !strcmp(role, "sent") || !strcmp(role, "drafts");
        GString *n = g_string_new(NULL);
        if (r->count > 1 && !r->child && !out && !S.query) { /* everybody who wrote in the conversation */
            sqlite3_stmt *w = db_q("SELECT CASE WHEN fname<>'' THEN fname ELSE faddr END, max(date) d FROM msgs WHERE thread=? GROUP BY faddr ORDER BY d DESC LIMIT 5", "i", r->thread);
            int k = 0;
            while (sqlite3_step(w) == SQLITE_ROW) { char *s = g_strdup(col(w, 0)); (void)k; g_string_append_printf(n, "%s%s", n->len ? ", " : "", s); g_free(s); k++; }
            sqlite3_finalize(w);
        }
        if (!n->len) { if (out) people_short(n, col(q, 2)); else g_string_append(n, *col(q, 0) ? col(q, 0) : col(q, 1)); }
        mark_words(c->name, n->len ? n->str : MT("No Recipients", "Без получателя", "Без одержувача"));
        g_string_free(n, TRUE);
        char *d = when_text(rem > 0 ? rem : MAX(sqlite3_column_int64(q, 4), -rem), 0), *w = NULL;
        gtk_label_set_text(GTK_LABEL(c->date), d);
        if (rem < 0) w = g_strdup(!strcmp(role, "sent") ? MT("Follow Up", "Нет ответа", "Немає відповіді") : MT("Reminder", "Напоминание", "Нагадування"));
        else if (S.src->kind != SRC_BOX || S.query) w = g_strdup_printf("%s – %s", role_name(role, col(q, 11)), col(q, 12));
        gtk_label_set_text(GTK_LABEL(c->where), w ? w : "");
        gtk_widget_set_visible(c->where, w != NULL);
        mark_words(c->subj, *col(q, 3) ? col(q, 3) : MT("No Subject", "Без темы", "Без теми"));
        char *pv = g_strdup(col(q, 8));
        if (S.query && *S.query && !strstr(pv, S.query)) { /* the words around what was found */
            char *f = fts_query(S.query, "body"), *t = *f ? db_text("SELECT snippet(fts, 2, '', '', '…', 24) FROM fts WHERE fts MATCH ? AND rowid=?", "si", f, r->id) : NULL;
            if (t && *t) { g_free(pv); for (char *p = t; *p; p++) if (*p == '\n' || *p == '\r') *p = ' '; pv = t; t = NULL; }
            g_free(t); g_free(f);
        }
        mark_words(c->prev, *pv || sqlite3_column_int(q, 14) != 1 ? pv : MT("This message has no content.", "В этом письме нет текста.", "У цьому листі немає тексту."));
        gboolean unread = r->count > 1 && !r->child ? r->unread > 0 : !(flags & MF_SEEN);
        gtk_widget_set_visible(c->dot, unread);
        gtk_widget_set_visible(c->arrow, !unread && flags & (MF_ANSWERED | MF_FORWARDED));
        glyph_set(c->arrow, flags & MF_ANSWERED ? K_REPLY : K_FORWARD);
        char *cn = g_strdup_printf("%d", r->count);
        gtk_label_set_text(GTK_LABEL(c->count), cn);
        gtk_widget_set_visible(c->count, r->count > 1 && !r->child);
        gtk_widget_set_visible(c->clip, sqlite3_column_int(q, 7) > 0);
        gtk_widget_set_visible(c->flag, flags & MF_FLAGGED);
        gtk_widget_set_visible(c->clock, rem > 0);
        for (int i = 0; i < 7; i++) { char k[] = {'f', (char)('0' + i), 0}; if (i == color) gtk_widget_add_css_class(c->flag, k); else gtk_widget_remove_css_class(c->flag, k); }
        for (int i = 0; i < 7; i++) { char k[] = {'t', (char)('0' + i), 0}; if (*tint == '0' + i) gtk_widget_add_css_class(c->box, k); else gtk_widget_remove_css_class(c->box, k); }
        if (flags & MF_JUNK) gtk_widget_add_css_class(c->box, "ml-junk"); else gtk_widget_remove_css_class(c->box, "ml-junk");
        g_free(cn); g_free(d); g_free(w); g_free(pv);
    }
    sqlite3_finalize(q);
}

/* ---- Reading ---- */
static void reader_ids(Reader *r, MlRow *row) {
    g_array_set_size(r->ids, 0);
    if (row->id <= 0) return;
    if (!conv_on() || row->child || row->count < 1) { g_array_append_val(r->ids, row->id); return; }
    /* the whole conversation, my answers too */
    gboolean bin = in_role(row->id, "trash") || in_role(row->id, "junk");
    char *q = g_strdup_printf("SELECT id FROM (SELECT m.id, m.date, m.msgid, min(b.role='all') FROM msgs m JOIN boxes b ON b.id=m.box WHERE m.thread=? AND b.role NOT IN ('virtual'%s) GROUP BY CASE WHEN m.msgid='' THEN m.id ELSE m.msgid END) ORDER BY date %s", bin ? "" : ",'junk','trash'", opt("newest-top", 1) ? "DESC" : "ASC");
    sqlite3_stmt *s = db_q(opt("related", 1) || row->count > 1 ? q : "SELECT id FROM msgs WHERE thread=? AND 0", "i", row->thread);
    while (sqlite3_step(s) == SQLITE_ROW) { gint64 v = sqlite3_column_int64(s, 0); g_array_append_val(r->ids, v); }
    sqlite3_finalize(s);
    g_free(q);
    if (!r->ids->len) g_array_append_val(r->ids, row->id);
}
static void reader_empty(Reader *r, const char *text) {
    gtk_label_set_text(GTK_LABEL(r->empty), text);
    gtk_widget_set_visible(r->empty, TRUE);
    if (r->web) gtk_widget_set_visible(r->web, FALSE);
    r->shown = FALSE;
}
static void reader_said(gpointer m, gpointer v, gpointer u);
static void reader_motion(GtkEventControllerMotion *c G_GNUC_UNUSED, double x, double y, gpointer u) { Reader *r = u; r->x = x; r->y = y; }
static gboolean reader_key(GtkEventControllerKey *k G_GNUC_UNUSED, guint key, guint c G_GNUC_UNUSED, GdkModifierType st, gpointer u) { /* the text of a letter runs no scripts, so keys are caught here */
    Reader *r = u;
    if (st & (GDK_CONTROL_MASK | GDK_ALT_MASK | GDK_SHIFT_MASK)) return FALSE;
    if (key == GDK_KEY_Delete || key == GDK_KEY_BackSpace) { ONE = 0; run_action("delete"); return TRUE; }
    if ((key == GDK_KEY_Up || key == GDK_KEY_Down) && !r->win) { gtk_widget_grab_focus(S.list); return TRUE; }
    return FALSE;
}
static char *LINK; static Reader *LINKR;
static void link_do(GtkWidget *b G_GNUC_UNUSED, gpointer n) {
    int i = GPOINTER_TO_INT(n);
    if (i == 0) { if (g_str_has_prefix(LINK, "mailto:")) mail_mailto(LINK); else if (g_str_has_prefix(LINK, "http")) open_uri(LINK); }
    else if (i == 1) gdk_clipboard_set_text(gtk_widget_get_clipboard(S.win), g_str_has_prefix(LINK, "mailto:") ? LINK + 7 : LINK);
    else WK.edit(LINKR->web, "Copy");
}
static gboolean reader_menu(gpointer w, gpointer menu G_GNUC_UNUSED, gpointer hit, gpointer u) { /* not the menu of a browser */
    Reader *r = u;
    const char *l = WK.hit_link(hit);
    if (l || WK.hit_selected(hit)) {
        GtkWidget *k = menu_at(w, r->x, r->y);
        LINKR = r;
        if (l) {
            g_free(LINK); LINK = g_strdup(l);
            mac_menu_add(k, MT("Open Link", "Открыть ссылку", "Відкрити посилання"), FALSE, G_CALLBACK(link_do), GINT_TO_POINTER(0));
            mac_menu_add(k, MT("Copy Link", "Скопировать ссылку", "Скопіювати посилання"), FALSE, G_CALLBACK(link_do), GINT_TO_POINTER(1));
        }
        if (WK.hit_selected(hit)) mac_menu_add(k, MT("Copy", "Скопировать", "Скопіювати"), FALSE, G_CALLBACK(link_do), GINT_TO_POINTER(2));
        gtk_popover_popup(GTK_POPOVER(k));
    } else web_js(w, "{const e=document.elementFromPoint(%d,%d),h=e&&e.closest('.who'),l=e&&e.closest('.l');if(h)say('who '+h.dataset.a);else if(l)say('menu '+l.dataset.id)}", (int)r->x, (int)r->y);
    return TRUE;
}
static void reader_load(Reader *r) {
    if (!r->ids->len) return;
    if (!r->web) {
        r->web = web_view(G_CALLBACK(reader_said), r, TRUE);
        if (!r->web) { reader_empty(r, MT("WebKitGTK 6.0 is needed to read messages.", "Для чтения писем нужен пакет webkitgtk6.0.", "Для читання листів потрібен пакет webkitgtk6.0.")); return; }
        g_signal_connect(r->web, "context-menu", G_CALLBACK(reader_menu), r);
        GtkEventController *k = gtk_event_controller_key_new(), *mo = gtk_event_controller_motion_new();
        gtk_event_controller_set_propagation_phase(k, GTK_PHASE_CAPTURE); gtk_event_controller_set_propagation_phase(mo, GTK_PHASE_CAPTURE);
        g_signal_connect(k, "key-pressed", G_CALLBACK(reader_key), r); g_signal_connect(mo, "motion", G_CALLBACK(reader_motion), r);
        gtk_widget_add_controller(r->web, k); gtk_widget_add_controller(r->web, mo);
        gtk_widget_set_vexpand(r->web, TRUE);
        gtk_box_append(GTK_BOX(gtk_widget_get_parent(r->empty)), r->web);
    }
    for (guint i = 0; i < r->ids->len; i++) { /* not here yet: ask for it first of all */
        gint64 id = g_array_index(r->ids, gint64, i), a = db_int("SELECT account FROM msgs WHERE id=? AND body=0", "i", id);
        Account *ac = a ? account_of(a) : NULL;
        if (ac && ac->thread) job_push(ac, J_BODY, id, NULL, TRUE);
    }
    char *p = reader_page(r->ids, r->allowed, r->details, is_dark(r->win ? r->win : S.win));
    WK.load(r->web, p, "macmail://letter/");
    g_free(p);
    gtk_widget_set_visible(r->empty, FALSE);
    gtk_widget_set_visible(r->web, TRUE);
    r->shown = TRUE;
    if (S.query && *S.query && !r->win) WK.find(WK.finder(r->web), S.query, 1 | 16, 200); /* any case, from the top again */
}
static gboolean seen_now(gpointer u G_GNUC_UNUSED) {
    S.t_seen = 0;
    GArray *a = g_array_new(FALSE, FALSE, sizeof(gint64));
    for (guint i = 0; i < S.rd.ids->len; i++) { gint64 id = g_array_index(S.rd.ids, gint64, i); if (db_int("SELECT NOT flags & 1 FROM msgs WHERE id=?", "i", id)) g_array_append_val(a, id); }
    if (a->len) { do_mark(a, MF_SEEN, TRUE, -1, NULL); refresh(); }
    for (guint i = 0; i < a->len; i++) { char *k = g_strdup_printf("m%ld", (long)g_array_index(a, gint64, i)); g_application_withdraw_notification(G_APPLICATION(APP), k); g_free(k); }
    g_array_unref(a);
    return G_SOURCE_REMOVE;
}
static void later_page(gint64 id);
static gboolean reader_now(gpointer u G_GNUC_UNUSED) {
    S.t_reader = 0;
    GArray *a = chosen_rows();
    if (S.t_seen) { g_source_remove(S.t_seen); S.t_seen = 0; }
    if (a->len == 1) {
        MlRow *r = g_list_model_get_item(G_LIST_MODEL(S.rows), g_array_index(a, guint, 0));
        reader_ids(&S.rd, r);
        if (r->id < 0) later_page(-r->id);
        else {
            reader_load(&S.rd);
            int d = (int)opt("read-delay", 0);
            if (d >= 0) S.t_seen = g_timeout_add(d ? (guint)d * 1000 : 250, seen_now, NULL);
        }
        g_object_unref(r);
    } else {
        g_array_set_size(S.rd.ids, 0);
        char *t = a->len ? g_strdup_printf("%s: %u", MT("Messages Selected", "Выбрано писем", "Вибрано листів"), a->len) : g_strdup(MT("No Message Selected", "Письмо не выбрано", "Лист не вибрано"));
        reader_empty(&S.rd, t);
        g_free(t);
    }
    g_array_unref(a);
    buttons_state();
    return G_SOURCE_REMOVE;
}
static void on_chosen(GtkSelectionModel *m G_GNUC_UNUSED, guint p G_GNUC_UNUSED, guint n G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    ONE = 0;
    if (S.quiet) return;
    if (S.t_reader) g_source_remove(S.t_reader);
    S.t_reader = g_timeout_add(45, reader_now, NULL);
}
static void later_page(gint64 id) {
    char *t = db_text("SELECT CASE state WHEN 2 THEN err ELSE '' END FROM outbox WHERE id=?", "i", id), *w = when_text(db_int("SELECT due FROM outbox WHERE id=?", "i", id), 2);
    char *s = t && *t ? g_strdup_printf("%s\n%s", MT("The message was not sent.", "Письмо не отправлено.", "Лист не надіслано."), t) : g_strdup_printf("%s\n%s", MT("Will be sent", "Будет отправлено", "Буде надіслано"), w);
    reader_empty(&S.rd, s);
    g_free(t); g_free(w); g_free(s);
}

/* ---- What a person can do with letters ---- */
typedef struct { GArray *ids; void (*cb)(GArray *ids); } Sure;
static void sure_got(int a, gpointer d) { Sure *s = d; if (!a) s->cb(s->ids); g_array_unref(s->ids); g_free(s); refresh(); }
static void erase_all(GArray *ids) { db_begin(); for (guint i = 0; i < ids->len; i++) erase_one(g_array_index(ids, gint64, i)); db_end(); wake_all(); }
static void ask_erase(GArray *ids) { /* takes ids */
    const char *b[] = {MT("Delete", "Удалить", "Видалити"), MT("Cancel", "Отменить", "Скасувати"), NULL};
    char *t = g_strdup_printf(MT("Permanently delete %u message(s)?", "Удалить писем навсегда: %u?", "Видалити листів назавжди: %u?"), ids->len);
    Sure *s = g_new(Sure, 1);
    *s = (Sure){ids, erase_all};
    mac_alert(S.win, t, MT("You can’t undo this action.", "Это действие нельзя отменить.", "Цю дію не можна скасувати."), b, sure_got, s);
    g_free(t);
}
static void later_back(gint64 id, gboolean edit) { /* out of the queue */
    if (db_int("SELECT state FROM outbox WHERE id=?", "i", id) == 1) return;
    if (edit) comp_open(C_OUTBOX, id, NULL);
    else { char *f = db_text("SELECT file FROM outbox WHERE id=?", "i", id); if (f) g_unlink(f); g_free(f); db_run("DELETE FROM outbox WHERE id=?", "i", id); }
    refresh();
}
static void later_erase(int a, gpointer d) { if (!a) later_back(GPOINTER_TO_INT(d), FALSE); }
static void delete_ids(GArray *ids) { /* takes ids */
    gboolean bin = ids->len > 0;
    for (guint i = 0; i < ids->len; i++) if (!in_role(g_array_index(ids, gint64, i), "trash") && box_role(db_int("SELECT account FROM msgs WHERE id=?", "i", g_array_index(ids, gint64, i)), "trash")) bin = FALSE;
    remember_next();
    if (bin) { ask_erase(ids); return; }
    do_move(ids, "trash", 0, MT("Delete", "Удаление", "Видалення"));
    g_array_unref(ids);
    refresh();
}
static void act_delete(void) {
    gint64 l = chosen_later();
    if (l) { const char *b[] = {MT("Delete", "Удалить", "Видалити"), MT("Cancel", "Отменить", "Скасувати"), NULL}; mac_alert(S.win, MT("Delete this message?", "Удалить это письмо?", "Видалити цей лист?"), MT("It has not been sent. You can’t undo this action.", "Оно не отправлено. Это действие нельзя отменить.", "Його не надіслано. Цю дію не можна скасувати."), b, later_erase, GINT_TO_POINTER((int)l)); return; }
    delete_ids(chosen());
}
static void act_archive(void) { GArray *a = chosen(); remember_next(); do_move(a, "archive", 0, MT("Archive", "Архивирование", "Архівування")); g_array_unref(a); refresh(); }
static void junk_ids(GArray *a) {
    gboolean is = a->len && (in_role(g_array_index(a, gint64, 0), "junk") || db_int("SELECT flags & 64 FROM msgs WHERE id=?", "i", g_array_index(a, gint64, 0)));
    remember_next();
    for (guint i = 0; i < a->len; i++) junk_mark(g_array_index(a, gint64, i), !is);
    do_move(a, is ? "inbox" : "junk", 0, is ? MT("Not Junk", "«Не спам»", "«Не спам»") : MT("Junk", "«В спам»", "«У спам»"));
    refresh();
    if (S.rd.shown) reader_load(&S.rd);
}
static void act_junk(void) { GArray *a = chosen(); junk_ids(a); g_array_unref(a); }
static void act_read(void) {
    GArray *a = chosen();
    gboolean unread = FALSE;
    for (guint i = 0; i < a->len; i++) if (db_int("SELECT NOT flags & 1 FROM msgs WHERE id=?", "i", g_array_index(a, gint64, i))) unread = TRUE;
    if (S.t_seen) { g_source_remove(S.t_seen); S.t_seen = 0; }
    do_mark(a, MF_SEEN, unread, -1, unread ? MT("Mark as Read", "«Прочитано»", "«Прочитано»") : MT("Mark as Unread", "«Не прочитано»", "«Не прочитано»"));
    g_array_unref(a);
    refresh();
}
static void flag_color(int c) { GArray *a = chosen(); if (c < 0) do_mark(a, MF_FLAGGED, FALSE, -1, MT("Clear Flag", "Снятие флажка", "Зняття прапорця")); else { do_mark(a, MF_FLAGGED, TRUE, c, MT("Flag", "Флажок", "Прапорець")); opt_set("last-flag", c); } g_array_unref(a); refresh(); if (S.rd.shown) reader_load(&S.rd); }
static void act_flag(void) { GArray *a = chosen(); gboolean on = a->len && db_int("SELECT flags & 4 FROM msgs WHERE id=?", "i", g_array_index(a, gint64, 0)); g_array_unref(a); flag_color(on ? -1 : (int)opt("last-flag", 1)); }
static void on_flag_color(GtkWidget *b, gpointer i) { flag_color(GPOINTER_TO_INT(i)); mac_menu_close(b, NULL); }
static void flag_rows(GtkWidget *m, gboolean names) { /* seven coloured flags */
    GtkWidget *box = gtk_popover_get_child(GTK_POPOVER(m)), *r = mac_hbox("ml-flags");
    for (int i = 0; i < 7; i++) {
        GtkWidget *g = glyph(K_FLAGF, 16);
        char k[] = {'f', (char)('0' + i), 0};
        gtk_widget_add_css_class(g, k);
        if (names) {
            GtkWidget *b = mac_menu_add(m, flag_name(i), FALSE, G_CALLBACK(on_flag_color), GINT_TO_POINTER(i)), *h = gtk_button_get_child(GTK_BUTTON(b));
            gtk_box_insert_child_after(GTK_BOX(h), g, gtk_widget_get_first_child(h));
        } else { GtkWidget *b = gtk_button_new(); gtk_button_set_child(GTK_BUTTON(b), g); gtk_widget_set_tooltip_text(b, flag_name(i)); g_signal_connect(b, "clicked", G_CALLBACK(on_flag_color), GINT_TO_POINTER(i)); gtk_box_append(GTK_BOX(r), b); }
    }
    if (!names) gtk_box_append(GTK_BOX(box), r); else g_object_ref_sink(r), g_object_unref(r);
}
static void on_flag_menu(GtkWidget *w, gpointer u G_GNUC_UNUSED) {
    ONE = 0;
    GtkWidget *m = menu_under(w);
    flag_rows(m, TRUE);
    mac_menu_sep(m);
    menu_act(m, MT("Clear Flag", "Снять флажок", "Зняти прапорець"), FALSE, "clear-flag");
    gtk_popover_popup(GTK_POPOVER(m));
}
/* moving through a menu of mailboxes */
static gboolean MOVE_COPY;
static void on_box_pick(GtkWidget *b, gpointer u G_GNUC_UNUSED) {
    gint64 box = GPOINTER_TO_INT(g_object_get_data(G_OBJECT(b), "box"));
    GArray *a = chosen();
    if (MOVE_COPY) {
        for (guint i = 0; i < a->len; i++) {
            gint64 id = g_array_index(a, gint64, i), acc = db_int("SELECT account FROM msgs WHERE id=?", "i", id);
            char *from = db_text("SELECT b.path FROM msgs m JOIN boxes b ON b.id=m.box WHERE m.id=?", "i", id), *to = db_text("SELECT path FROM boxes WHERE id=? AND account=?", "ii", box, acc);
            if (from && to) op_msg(acc, from, id, "copy", to);
            g_free(from); g_free(to);
        }
        for (guint i = 0; i < ACC->len; i++) if (((Account *)ACC->pdata[i])->thread) job_push(ACC->pdata[i], J_SYNC, 0, NULL, FALSE);
    } else {
        remember_next();
        if (a->len) { char *f = db_text("SELECT faddr FROM msgs WHERE id=?", "i", g_array_index(a, gint64, 0)), *k = g_strdup_printf("to-%s", f); opt_set(k, box); g_free(f); g_free(k); }
        do_move(a, NULL, box, MT("Move", "Перемещение", "Переміщення"));
        opt_set("last-box", box);
        if (own_window() && !ONE) gtk_window_close(GTK_WINDOW(own_window()->win));
    }
    g_array_unref(a);
    refresh();
}
static void boxes_menu(GtkWidget *m, GCallback cb, gboolean all) {
    for (guint i = 0; ACC && i < ACC->len; i++) {
        Account *a = ACC->pdata[i];
        if (i) mac_menu_sep(m);
        menu_head(m, a->name);
        sqlite3_stmt *q = db_q("SELECT id, name, role FROM boxes WHERE account=? AND sel=1 AND role<>'virtual' ORDER BY role='', role<>'inbox', path", "i", a->id);
        while (sqlite3_step(q) == SQLITE_ROW) {
            if (!all && !strcmp(col(q, 2), "drafts")) continue;
            GtkWidget *b = mac_menu_add(m, role_name(col(q, 2), col(q, 1)), FALSE, cb, NULL), *h = gtk_button_get_child(GTK_BUTTON(b)), *g = glyph(role_glyph(col(q, 2)), 15);
            g_object_set_data(G_OBJECT(b), "box", GINT_TO_POINTER((int)sqlite3_column_int64(q, 0)));
            gtk_box_insert_child_after(GTK_BOX(h), g, gtk_widget_get_first_child(h));
        }
        sqlite3_finalize(q);
    }
    menu_scroll(m);
}
static void move_menu(GtkWidget *w, gboolean copy) { MOVE_COPY = copy; GtkWidget *m = menu_under(w); boxes_menu(m, G_CALLBACK(on_box_pick), FALSE); gtk_popover_popup(GTK_POPOVER(m)); }
static void on_move(GtkWidget *w, gpointer u G_GNUC_UNUSED) { ONE = 0; move_menu(w, FALSE); }
static GtkWidget *move_button(void) { Reader *r = own_window(); return r ? g_object_get_data(G_OBJECT(r->win), "move") : S.grp[2]; }
static void act_move(void) { move_menu(move_button(), FALSE); }
static void act_copy(void) { move_menu(move_button(), TRUE); }
static void act_move_again(void) { /* where letters of this person went the last time */
    GArray *a = chosen();
    if (a->len) {
        char *f = db_text("SELECT faddr FROM msgs WHERE id=?", "i", g_array_index(a, gint64, 0)), *k = g_strdup_printf("to-%s", f);
        gint64 box = opt(k, opt("last-box", 0));
        if (box && db_int("SELECT 1 FROM boxes WHERE id=?", "i", box)) { remember_next(); do_move(a, NULL, box, MT("Move", "Перемещение", "Переміщення")); refresh(); } else act_move();
        g_free(f); g_free(k);
    }
    g_array_unref(a);
}
static void remind_at(gint64 t) { GArray *a = chosen(); for (guint i = 0; i < a->len && i < 1; i++) db_run("UPDATE msgs SET remind=? WHERE id=?", "ii", t, g_array_index(a, gint64, i)); g_array_unref(a); refresh(); }
static void plan(void);
static void remind_set(gint64 t, gpointer u G_GNUC_UNUSED) { remind_at(t); plan(); }
static void act_remind_hour(void) { remind_set(now_s() + 3600, NULL); }
static void act_remind_tonight(void) { remind_set(tonight(), NULL); }
static void act_remind_tomorrow(void) { remind_set(tomorrow8(), NULL); }
static void act_remind_later(void) { when_sheet(S.win, MT("Remind Me", "Напомнить", "Нагадати"), MT("Schedule", "Напомнить", "Нагадати"), G_CALLBACK(remind_set), NULL); }
static void act_remind_clear(void) { remind_set(0, NULL); }
static void act_undo(void) { gint64 id = do_undo(); (void)id; refresh(); if (S.rd.shown) reader_load(&S.rd); }
static void act_check(void) { S.checked = 0; for (guint i = 0; ACC && i < ACC->len; i++) if (((Account *)ACC->pdata[i])->thread) job_push(ACC->pdata[i], J_SYNC, 0, NULL, FALSE); }

/* writing */
typedef struct { CompKind k; gint64 id; } Want;
static void selected_got(GObject *o, GAsyncResult *r, gpointer u) {
    Want *w = u;
    gpointer v = WK.evaluate_finish(o, r, NULL);
    char *t = v ? WK.text_of(v) : NULL;
    if (v) g_object_unref(v);
    comp_open(w->k, w->id, t);
    g_free(t); g_free(w);
}
static void answer(CompKind k, gint64 id) {
    if (!id) return;
    if (S.rd.shown && (k == C_REPLY || k == C_REPLYALL) && opt("quote-selected", 1)) {
        Want *w = g_new(Want, 1);
        *w = (Want){k, id};
        WK.evaluate(S.rd.web, "(()=>{for(const f of document.querySelectorAll('iframe')){const s=f.contentDocument&&f.contentDocument.getSelection().toString();if(s&&s.trim())return s}return ''})()", -1, NULL, NULL, NULL, selected_got, w);
    } else comp_open(k, id, NULL);
}
static void act_new(void) { comp_open(C_NEW, 0, NULL); }
static void act_reply(void) { answer(C_REPLY, chosen_one()); }
static void act_reply_all(void) { answer(C_REPLYALL, chosen_one()); }
static void act_forward(void) { answer(C_FORWARD, chosen_one()); }
static void act_redirect(void) { answer(C_REDIRECT, chosen_one()); }
static void act_forward_file(void) {
    GArray *a = chosen();
    Comp *c = comp_window(C_NEW);
    GString *o = g_string_new(NULL);
    for (guint i = 0; i < a->len; i++) {
        char *f = msg_file(g_array_index(a, gint64, i)), *d = NULL, *s = db_text("SELECT subject FROM msgs WHERE id=?", "i", g_array_index(a, gint64, i)), *n;
        gsize l;
        if (g_file_get_contents(f, &d, &l, NULL)) { n = g_strdup_printf("%s.eml", s && *s ? s : "letter"); GBytes *b = g_bytes_new_take(d, l); char *h = file_html(c, mm_file_new(g_strdelimit(n, "/\"", '_'), "application/octet-stream", NULL, b), b); g_string_append(o, h); g_free(h); g_free(n); }
        g_free(f); g_free(s);
    }
    comp_show(c, o->str, FALSE);
    g_string_free(o, TRUE); g_array_unref(a);
}
static void act_open(void);

/* people */
static void vip_toggle(const char *a, const char *n) {
    if (db_int("SELECT 1 FROM vips WHERE addr=?", "s", a)) db_run("DELETE FROM vips WHERE addr=?", "s", a);
    else db_run("INSERT INTO vips VALUES(?,?)", "ss", a, n ? n : "");
    refresh();
    if (S.rd.shown) reader_load(&S.rd);
}
static void act_vip(void) { gint64 id = chosen_one(); char *a = db_text("SELECT faddr FROM msgs WHERE id=?", "i", id), *n = db_text("SELECT fname FROM msgs WHERE id=?", "i", id); if (a && *a) vip_toggle(a, n); g_free(a); g_free(n); }
static void block_toggle(const char *a) { if (db_int("SELECT 1 FROM blocked WHERE addr=?", "s", a)) db_run("DELETE FROM blocked WHERE addr=?", "s", a); else db_run("INSERT INTO blocked VALUES(?)", "s", a); refresh(); }
static void act_block(void) { char *a = db_text("SELECT faddr FROM msgs WHERE id=?", "i", chosen_one()); if (a && *a) block_toggle(a); g_free(a); }
static void act_mute(void) { gint64 t = db_int("SELECT thread FROM msgs WHERE id=?", "i", chosen_one()); if (db_int("SELECT 1 FROM muted WHERE thread=?", "i", t)) db_run("DELETE FROM muted WHERE thread=?", "i", t); else if (t) db_run("INSERT INTO muted VALUES(?)", "i", t); }
static void on_catof(GtkWidget *w G_GNUC_UNUSED, gpointer i) {
    char *a = db_text("SELECT faddr FROM msgs WHERE id=?", "i", chosen_one());
    if (a && *a) { db_run("INSERT OR REPLACE INTO catof VALUES(?,?)", "si", a, (gint64)GPOINTER_TO_INT(i)); db_run("UPDATE msgs SET cat=? WHERE faddr=?", "is", (gint64)GPOINTER_TO_INT(i), a); }
    g_free(a);
    refresh();
}
static void act_rules(void) { GArray *a = chosen(); remember_next(); for (guint i = 0; i < a->len; i++) rules_apply(g_array_index(a, gint64, i)); g_array_unref(a); wake_all(); refresh(); }

/* files */
typedef struct { gint64 id; int idx; char *name; } Save;
static char *safe_name(const char *n) { char *r = g_strdup(n && *n ? n : "file"); for (char *p = r; *p; p++) if (*p == '/' || (guchar)*p < 32) *p = '_'; if (*r == '.') *r = '_'; return r; }
static void trouble(const char *title, const char *text) { const char *b[] = {MT("OK", "ОК", "ОК"), NULL}; mac_alert(S.win, title, text ? text : "", b, NULL, NULL); }
static gboolean part_write(gint64 id, int idx, const char *path) {
    MmMsg *m = msg_load(id);
    GError *e = NULL;
    if (m && idx < 0) g_file_set_contents(path, m->raw, (gssize)m->len, &e);
    else if (m && idx < (int)m->all->len) { GBytes *b = mm_data(m->all->pdata[idx]); gsize n; const char *d = g_bytes_get_data(b, &n); g_file_set_contents(path, d ? d : "", (gssize)n, &e); g_bytes_unref(b); }
    mm_free(m);
    if (e) { trouble(MT("The file could not be saved.", "Не удалось сохранить файл.", "Не вдалося зберегти файл."), e->message); g_error_free(e); return FALSE; }
    return TRUE;
}
static void save_done(GObject *o, GAsyncResult *r, gpointer u) {
    Save *s = u;
    GFile *f = gtk_file_dialog_save_finish(GTK_FILE_DIALOG(o), r, NULL);
    if (f) { char *p = g_file_get_path(f); if (p) part_write(s->id, s->idx, p); g_free(p); g_object_unref(f); }
    g_free(s->name); g_free(s);
}
static void save_as(gint64 id, int idx, const char *name) {
    GtkFileDialog *d = gtk_file_dialog_new();
    Save *s = g_new(Save, 1);
    *s = (Save){id, idx, safe_name(name)};
    gtk_file_dialog_set_initial_name(d, s->name);
    gtk_file_dialog_save(d, GTK_WINDOW(S.win), NULL, save_done, s);
    g_object_unref(d);
}
static void act_save(void) { gint64 id = chosen_one(); char *t = db_text("SELECT subject FROM msgs WHERE id=?", "i", id), *n = g_strdup_printf("%s.eml", t && *t ? t : "letter"); if (id) save_as(id, -1, n); g_free(t); g_free(n); }
static void folder_done(GObject *o, GAsyncResult *r, gpointer u) {
    GFile *f = gtk_file_dialog_select_folder_finish(GTK_FILE_DIALOG(o), r, NULL);
    gint64 id = GPOINTER_TO_INT(u);
    if (!f) return;
    char *dir = g_file_get_path(f);
    MmMsg *m = msg_load(id);
    for (guint i = 0; dir && m && i < m->all->len; i++) {
        MmPart *p = m->all->pdata[i];
        if (!mm_is_file(p)) continue;
        char *n = safe_name(p->name), *path = g_build_filename(dir, n, NULL);
        for (int k = 2; g_file_test(path, G_FILE_TEST_EXISTS); k++) { g_free(path); char *t = g_strdup_printf("%d-%s", k, n); path = g_build_filename(dir, t, NULL); g_free(t); }
        gboolean ok = part_write(id, p->idx, path);
        g_free(n); g_free(path);
        if (!ok) break;
    }
    mm_free(m); g_free(dir); g_object_unref(f);
}
static void save_files(gint64 id) { GtkFileDialog *d = gtk_file_dialog_new(); gtk_file_dialog_select_folder(d, GTK_WINDOW(S.win), NULL, folder_done, GINT_TO_POINTER((int)id)); g_object_unref(d); }
static void act_save_files(void) { gint64 id = chosen_one(); if (id) save_files(id); }
static void file_open(gint64 id, int idx) { /* with the program for its kind; programs are never started from a letter */
    MmMsg *m = msg_load(id);
    MmPart *p = m && idx >= 0 && idx < (int)m->all->len ? m->all->pdata[idx] : NULL;
    if (p) {
        char *dir = g_dir_make_tmp("mail-XXXXXX", NULL), *n = safe_name(p->name), *f = dir ? g_build_filename(dir, n, NULL) : NULL;
        if (f && part_write(id, idx, f)) {
            g_chmod(f, 0400);
            char *ct = g_content_type_guess(n, NULL, 0, NULL), *uri = g_filename_to_uri(f, NULL, NULL);
            GAppInfo *a = g_content_type_can_be_executable(ct) || g_content_type_is_a(ct, "application/x-desktop") ? NULL : g_app_info_get_default_for_type(ct, FALSE);
            GList l = {uri, NULL, NULL};
            if (!a || !g_app_info_launch_uris(a, &l, NULL, NULL)) save_as(id, idx, n);
            if (a) g_object_unref(a);
            g_free(ct); g_free(uri);
        }
        g_free(dir); g_free(n); g_free(f);
    }
    mm_free(m);
}
static void act_source(void) {
    gint64 id = chosen_one();
    char *f = msg_file(id), *d = NULL;
    if (g_file_get_contents(f, &d, NULL, NULL)) {
        GtkWidget *w = mac_window(APP, MT("Raw Source", "Исходный текст", "Вихідний текст"), 720, 560, "ml-win"), *b = mac_vbox("ml-comp"), *t = mac_hbox("ml-ctop"), *s = gtk_scrolled_window_new(), *v = gtk_text_view_new();
        char *u = mm_utf8(d, -1, "utf-8");
        gtk_box_append(GTK_BOX(t), mac_traffic());
        gtk_text_view_set_editable(GTK_TEXT_VIEW(v), FALSE); gtk_text_view_set_monospace(GTK_TEXT_VIEW(v), TRUE); gtk_text_view_set_wrap_mode(GTK_TEXT_VIEW(v), GTK_WRAP_CHAR);
        gtk_widget_add_css_class(v, "ml-src");
        gtk_text_buffer_set_text(gtk_text_view_get_buffer(GTK_TEXT_VIEW(v)), u, -1);
        gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(s), v);
        gtk_widget_set_vexpand(s, TRUE);
        gtk_box_append(GTK_BOX(b), mac_drag(t)); gtk_box_append(GTK_BOX(b), s);
        mac_window_content(w, b);
        gtk_window_present(GTK_WINDOW(w));
        g_free(u);
    }
    g_free(f); g_free(d);
}
static void act_print(void) { Reader *r = reader_cur(); if (r->shown) { gpointer p = WK.print_new(r->web); WK.print_run(p, GTK_WINDOW(r->win ? r->win : S.win)); g_object_unref(p); } }
static void act_zoom_in(void) { Reader *r = reader_cur(); opt_set("font-size", MIN(opt("font-size", 13) + 1, 30)); if (r->shown) reader_load(r); }
static void act_zoom_out(void) { Reader *r = reader_cur(); opt_set("font-size", MAX(opt("font-size", 13) - 1, 9)); if (r->shown) reader_load(r); }
static void act_details(void) { Reader *r = reader_cur(); for (guint i = 0; i < r->ids->len; i++) { gpointer k = GINT_TO_POINTER((int)g_array_index(r->ids, gint64, i)); if (!g_hash_table_remove(r->details, k)) g_hash_table_add(r->details, k); } if (r->shown) reader_load(r); }
static void act_remote(void) { Reader *r = reader_cur(); for (guint i = 0; i < r->ids->len; i++) g_hash_table_add(r->allowed, GINT_TO_POINTER((int)g_array_index(r->ids, gint64, i))); if (r->shown) reader_load(r); }
static void act_next(void) { Reader *r = reader_cur(); if (r->shown) web_js(r->web, "step(1)"); }
static void act_prev(void) { Reader *r = reader_cur(); if (r->shown) web_js(r->web, "step(-1)"); }

/* unsubscribing: the page of the list or a letter to it. The letter is shown first, it goes only when it is sent by hand */
static char *UNSUB;
static void unsub_got(int a, gpointer u G_GNUC_UNUSED) { if (!a && UNSUB) { if (g_str_has_prefix(UNSUB, "mailto:")) comp_mailto(UNSUB); else open_uri(UNSUB); } }
static void unsubscribe(gint64 id) {
    char *h = db_text("SELECT unsub FROM msgs WHERE id=?", "i", id), *web = NULL, *mail = NULL;
    for (char *p = h; p && (p = strchr(p, '<'));) { char *e = strchr(p, '>'); if (!e) break; char *u = g_strstrip(g_strndup(p + 1, (gsize)(e - p - 1))); if (g_str_has_prefix(u, "https://") && !web) web = u; else if (g_str_has_prefix(u, "mailto:") && !mail) mail = u; else g_free(u); p = e; }
    g_clear_pointer(&UNSUB, g_free);
    UNSUB = web ? g_strdup(web) : mail ? g_strdup(mail) : NULL;
    if (UNSUB) {
        const char *b[] = {MT("Unsubscribe", "Отписаться", "Відписатися"), MT("Cancel", "Отменить", "Скасувати"), NULL};
        char *host = web ? g_strndup(web + 8, strcspn(web + 8, "/?")) : g_strdup(mail + 7);
        char *t = g_strdup_printf(web ? MT("The page of the mailing list opens in the browser: %s", "Страница рассылки откроется в браузере: %s", "Сторінка розсилки відкриється у браузері: %s") : MT("A letter to %s will be prepared, you send it yourself.", "Будет подготовлено письмо на %s, отправите его Вы сами.", "Буде підготовлено лист на %s, надішлете його Ви самі."), host);
        mac_alert(S.win, MT("Unsubscribe from this mailing list?", "Отписаться от этой рассылки?", "Відписатися від цієї розсилки?"), t, b, unsub_got, NULL);
        g_free(host); g_free(t);
    }
    g_free(h); g_free(web); g_free(mail);
}

/* ---- What the page of the letter asks for ---- */
static char *WHO;
static void who_new(void) { char *u = g_uri_escape_string(WHO, "@", FALSE), *m = g_strconcat("mailto:", u, NULL); comp_mailto(m); g_free(u); g_free(m); }
static void who_do(GtkWidget *w G_GNUC_UNUSED, gpointer k) {
    int a = GPOINTER_TO_INT(k);
    char *n = db_text("SELECT name FROM people WHERE addr=?", "s", WHO);
    if (a == 0) gdk_clipboard_set_text(gtk_widget_get_clipboard(S.win), WHO);
    else if (a == 1) vip_toggle(WHO, n);
    else if (a == 2) block_toggle(WHO);
    else if (a == 3) who_new();
    else if (a == 4) { S.own_search = TRUE; gtk_editable_set_text(GTK_EDITABLE(S.search), WHO); }
    g_free(n);
}
static GtkWidget *ANCHOR; static double AX, AY;
static void letter_menu(GtkWidget *m, gint64 id, gint64 thread, gboolean unread, gboolean open);
static void reader_said(gpointer m G_GNUC_UNUSED, gpointer v, gpointer u) {
    Reader *r = u;
    char *t = WK.text_of(v), *sp = strchr(t, ' ');
    const char *arg = sp ? sp + 1 : "";
    gint64 id = g_ascii_strtoll(arg, NULL, 10);
    if (sp) *sp = 0;
    gboolean ours = FALSE;
    for (guint i = 0; i < r->ids->len; i++) if (g_array_index(r->ids, gint64, i) == id) ours = TRUE;
    if (!strcmp(t, "over")) gtk_widget_set_tooltip_text(r->web, *arg ? arg : NULL); /* where a link leads */
    else if (!strcmp(t, "vip")) { char *n = db_text("SELECT name FROM people WHERE addr=?", "s", arg); if (mm_addr_ok(arg)) vip_toggle(arg, n); g_free(n); }
    else if (!strcmp(t, "who") && mm_addr_ok(arg)) {
        g_free(WHO);
        WHO = g_strdup(arg);
        GtkWidget *k = menu_at(r->web, r->x, r->y);
        menu_head(k, WHO);
        mac_menu_sep(k);
        mac_menu_add(k, MT("Copy Address", "Скопировать адрес", "Скопіювати адресу"), FALSE, G_CALLBACK(who_do), GINT_TO_POINTER(0));
        mac_menu_add(k, db_int("SELECT 1 FROM vips WHERE addr=?", "s", WHO) ? MT("Remove from VIPs", "Убрать из VIP", "Прибрати з VIP") : MT("Add to VIPs", "Добавить в VIP", "Додати до VIP"), FALSE, G_CALLBACK(who_do), GINT_TO_POINTER(1));
        mac_menu_add(k, db_int("SELECT 1 FROM blocked WHERE addr=?", "s", WHO) ? MT("Unblock Contact", "Разблокировать", "Розблокувати") : MT("Block Contact", "Заблокировать", "Заблокувати"), FALSE, G_CALLBACK(who_do), GINT_TO_POINTER(2));
        mac_menu_add(k, MT("New Email", "Новое письмо", "Новий лист"), FALSE, G_CALLBACK(who_do), GINT_TO_POINTER(3));
        mac_menu_add(k, MT("Search for Messages", "Найти письма", "Знайти листи"), FALSE, G_CALLBACK(who_do), GINT_TO_POINTER(4));
        gtk_popover_popup(GTK_POPOVER(k));
    } else if (!strcmp(t, "menu") && ours) {
        ANCHOR = menu_home(r->web); AX = r->x; AY = r->y;
        graphene_point_t p, in = GRAPHENE_POINT_INIT((float)r->x, (float)r->y);
        if (gtk_widget_compute_point(r->web, ANCHOR, &in, &p)) { AX = p.x; AY = p.y; }
        GtkWidget *k = menu_at(r->web, r->x, r->y);
        letter_menu(k, id, db_int("SELECT thread FROM msgs WHERE id=?", "i", id), db_int("SELECT NOT flags & 1 FROM msgs WHERE id=?", "i", id), FALSE);
        ONE = id;
    } else if (!strcmp(t, "key")) {
        if (!strcmp(arg, "Delete") || !strcmp(arg, "Backspace")) { ONE = 0; run_action("delete"); }
        else if ((!strcmp(arg, "ArrowUp") || !strcmp(arg, "ArrowDown")) && !r->win) gtk_widget_grab_focus(S.list);
    } else if (ours) {
        gpointer k = GINT_TO_POINTER((int)id);
        if (!strcmp(t, "details")) { if (!g_hash_table_remove(r->details, k)) g_hash_table_add(r->details, k); reader_load(r); }
        else if (!strcmp(t, "remote")) { g_hash_table_add(r->allowed, k); reader_load(r); }
        else if (!strcmp(t, "reply")) comp_open(C_REPLY, id, NULL);
        else if (!strcmp(t, "all")) comp_open(C_REPLYALL, id, NULL);
        else if (!strcmp(t, "forward")) comp_open(C_FORWARD, id, NULL);
        else if (!strcmp(t, "edit")) comp_open(C_DRAFT, id, NULL);
        else if (!strcmp(t, "trash")) { GArray *a = g_array_new(FALSE, FALSE, sizeof(gint64)); g_array_append_val(a, id); delete_ids(a); on_chosen(NULL, 0, 0, NULL); }
        else if (!strcmp(t, "notjunk")) { GArray *a = g_array_new(FALSE, FALSE, sizeof(gint64)); g_array_append_val(a, id); junk_ids(a); g_array_unref(a); }
        else if (!strcmp(t, "files")) save_files(id);
        else if (!strcmp(t, "unsub")) unsubscribe(id);
        else if (!strcmp(t, "file")) { const char *q = strchr(arg, ' '); if (q) file_open(id, atoi(q + 1)); }
    }
    g_free(t);
}
/* A letter in a window of its own */
static void reader_gone(GtkWidget *w G_GNUC_UNUSED, gpointer u) { Reader *r = u; g_array_unref(r->ids); g_hash_table_unref(r->allowed); g_hash_table_unref(r->details); g_free(r); }
static GtkWidget *circle(GtkWidget *b) { GtkWidget *c = mac_capsule(b, NULL); gtk_widget_add_css_class(c, "ml-circle"); return c; }
static void on_click_action(GtkWidget *w G_GNUC_UNUSED, gpointer n) { ONE = 0; run_action(n); }
#define TOOL(g, tip, name) tool(g, tip, G_CALLBACK(on_click_action), (gpointer)name)
static GtkWidget *vline(void) { return gtk_separator_new(GTK_ORIENTATION_VERTICAL); }
static void letter_tools(GtkWidget *box, GtkWidget *grp[4], GtkWidget **junk, GtkWidget **flag) { /* the same buttons in both windows */
    grp[0] = mac_capsule(TOOL(K_REPLY, MT("Reply", "Ответить", "Відповісти"), "reply"), vline(), TOOL(K_REPLYALL, MT("Reply All", "Ответить всем", "Відповісти всім"), "reply-all"), vline(), TOOL(K_FORWARD, MT("Forward", "Переслать", "Переслати"), "forward"), NULL);
    *junk = TOOL(K_JUNK, MT("Junk", "В спам", "У спам"), "junk");
    grp[1] = mac_capsule(TOOL(K_ARCHIVE, MT("Archive", "В архив", "До архіву"), "archive"), vline(), TOOL(K_TRASH, MT("Delete", "Удалить", "Видалити"), "delete"), vline(), *junk, NULL);
    grp[2] = cap(tool_menu(K_FOLDER, MT("Move", "Переместить", "Перемістити"), G_CALLBACK(on_move), NULL), NULL, NULL, NULL);
    *flag = TOOL(K_FLAG, MT("Flag", "Флажок", "Прапорець"), "flag");
    grp[3] = mac_capsule(*flag, vline(), tool(K_DOWN, MT("Choose Flag", "Выбрать флажок", "Вибрати прапорець"), G_CALLBACK(on_flag_menu), NULL), NULL);
    for (int i = 0; i < 4; i++) { gtk_widget_add_css_class(grp[i], "ml-cap"); gtk_box_append(GTK_BOX(box), grp[i]); }
}
static void window_for(MlRow *row) {
    Reader *r = g_new0(Reader, 1);
    r->ids = g_array_new(FALSE, FALSE, sizeof(gint64));
    r->allowed = g_hash_table_new(NULL, NULL); r->details = g_hash_table_new(NULL, NULL);
    reader_ids(r, row);
    char *t = db_text("SELECT subject FROM msgs WHERE id=?", "i", row->id);
    r->win = mac_window(APP, t && *t ? t : MT("No Subject", "Без темы", "Без теми"), 760, 620, "ml-win");
    GtkWidget *ov = gtk_overlay_new(), *b = mac_vbox("ml-comp"), *top = mac_hbox("ml-top"), *h, *tr = mac_traffic(), *tools = mac_hbox("ml-tools"), *grp[4], *jb, *fb;
    g_object_set_data(G_OBJECT(r->win), "reader", r); g_object_set_data(G_OBJECT(r->win), "home", b);
    r->empty = mac_label("", "ml-none", .5);
    gtk_box_append(GTK_BOX(b), r->empty);
    gtk_overlay_set_child(GTK_OVERLAY(ov), b);
    gtk_widget_set_margin_start(tr, 8);
    gtk_box_append(GTK_BOX(top), tr); gtk_box_append(GTK_BOX(top), mac_spacer());
    letter_tools(tools, grp, &jb, &fb);
    g_object_set_data(G_OBJECT(r->win), "move", grp[2]);
    gtk_box_append(GTK_BOX(top), tools); gtk_box_append(GTK_BOX(top), mac_spacer());
    h = mac_drag(top);
    gtk_widget_set_valign(h, GTK_ALIGN_START);
    gtk_overlay_add_overlay(GTK_OVERLAY(ov), h);
    mac_window_content(r->win, ov);
    g_signal_connect(r->win, "map", G_CALLBACK(look_dark), NULL);
    g_signal_connect(r->win, "destroy", G_CALLBACK(reader_gone), r);
    gtk_window_present(GTK_WINDOW(r->win));
    reader_load(r);
    g_free(t);
}
static void open_row(guint pos) {
    MlRow *r = g_list_model_get_item(G_LIST_MODEL(S.rows), pos);
    if (!r) return;
    if (r->id < 0) later_back(-r->id, TRUE);
    else if (r->id > 0 && in_role(r->id, "drafts")) comp_open(C_DRAFT, r->id, NULL);
    else if (r->id > 0) window_for(r);
    g_object_unref(r);
}
static void on_activate_row(GtkListView *l G_GNUC_UNUSED, guint pos, gpointer u G_GNUC_UNUSED) { open_row(pos); }
static void act_open(void) { GArray *a = chosen_rows(); if (a->len) open_row(g_array_index(a, guint, 0)); g_array_unref(a); }

/* ---- Menus of a row and of a mailbox ---- */
static gboolean sub_remind(gpointer u G_GNUC_UNUSED) {
    GtkWidget *m = menu_at(ANCHOR, AX, AY);
    gint64 id = chosen_one();
    menu_act(m, MT("Remind Me in 1 Hour", "Напомнить через 1 час", "Нагадати за 1 годину"), FALSE, "remind-hour");
    if (tonight() > now_s()) menu_act(m, MT("Remind Me Tonight", "Напомнить вечером", "Нагадати ввечері"), FALSE, "remind-tonight");
    menu_act(m, MT("Remind Me Tomorrow", "Напомнить завтра", "Нагадати завтра"), FALSE, "remind-tomorrow");
    menu_act(m, MT("Remind Me Later…", "Напомнить позже…", "Нагадати пізніше…"), FALSE, "remind-later");
    if (db_int("SELECT remind FROM msgs WHERE id=?", "i", id)) { mac_menu_sep(m); menu_act(m, MT("Clear Reminder", "Убрать напоминание", "Прибрати нагадування"), FALSE, "remind-clear"); }
    gtk_popover_popup(GTK_POPOVER(m));
    return G_SOURCE_REMOVE;
}
static gboolean sub_move(gpointer copy) { MOVE_COPY = GPOINTER_TO_INT(copy); GtkWidget *m = menu_at(ANCHOR, AX, AY); boxes_menu(m, G_CALLBACK(on_box_pick), FALSE); gtk_popover_popup(GTK_POPOVER(m)); return G_SOURCE_REMOVE; }
static gboolean sub_cat(gpointer u G_GNUC_UNUSED) {
    GtkWidget *m = menu_at(ANCHOR, AX, AY);
    int c = (int)db_int("SELECT cat FROM msgs WHERE id=?", "i", chosen_one());
    const char *n[] = {MT("Primary", "Основные", "Основні"), MT("Transactions", "Покупки", "Покупки"), MT("Updates", "Обновления", "Оновлення"), MT("Promotions", "Промоакции", "Промоакції")};
    for (int i = 0; i < 4; i++) mac_menu_add(m, n[i], i == c, G_CALLBACK(on_catof), GINT_TO_POINTER(i));
    gtk_popover_popup(GTK_POPOVER(m));
    return G_SOURCE_REMOVE;
}
static void sub_gone(GtkWidget *m, gpointer f) { /* one menu after the other: Wayland gives the grab to the topmost only */
    g_signal_handlers_disconnect_by_func(m, sub_gone, f);
    if (f == (gpointer)sub_cat || f == (gpointer)sub_remind) g_timeout_add(30, (GSourceFunc)f, NULL);
    else g_timeout_add(30, sub_move, GINT_TO_POINTER(f == (gpointer)1));
}
static void open_sub(GtkWidget *w, gpointer f) { GtkWidget *m = gtk_widget_get_ancestor(w, GTK_TYPE_POPOVER); if (m) g_signal_connect_after(m, "unmap", G_CALLBACK(sub_gone), f); }
static void letter_menu(GtkWidget *m, gint64 id, gint64 thread, gboolean unread, gboolean open) {
    int f = (int)db_int("SELECT flags FROM msgs WHERE id=?", "i", id);
    char *a = db_text("SELECT faddr FROM msgs WHERE id=?", "i", id);
    gboolean junk = f & MF_JUNK || in_role(id, "junk");
    if (open) { menu_act(m, MT("Open Message", "Открыть", "Відкрити"), FALSE, "open-message"); mac_menu_sep(m); }
    menu_act(m, MT("Reply", "Ответить", "Відповісти"), FALSE, "reply"); menu_act(m, MT("Reply All", "Ответить всем", "Відповісти всім"), FALSE, "reply-all"); menu_act(m, MT("Forward", "Переслать", "Переслати"), FALSE, "forward");
    menu_act(m, MT("Forward as Attachment", "Переслать как вложение", "Переслати як вкладення"), FALSE, "forward-as-attachment"); menu_act(m, MT("Redirect", "Перенаправить", "Переспрямувати"), FALSE, "redirect");
    mac_menu_sep(m);
    menu_act(m, f & MF_SEEN && !unread ? MT("Mark as Unread", "Отметить как непрочитанное", "Позначити як непрочитане") : MT("Mark as Read", "Отметить как прочитанное", "Позначити як прочитане"), FALSE, "toggle-read");
    menu_act(m, junk ? MT("Mark as Not Junk", "Это не спам", "Це не спам") : MT("Move to Junk", "В спам", "У спам"), FALSE, "junk");
    menu_act(m, db_int("SELECT 1 FROM muted WHERE thread=?", "i", thread) ? MT("Unmute", "Включить уведомления", "Увімкнути сповіщення") : MT("Mute", "Без уведомлений", "Без сповіщень"), FALSE, "mute");
    menu_act(m, db_int("SELECT 1 FROM vips WHERE addr=?", "s", a) ? MT("Remove from VIPs", "Убрать из VIP", "Прибрати з VIP") : MT("Add to VIPs", "Добавить в VIP", "Додати до VIP"), FALSE, "vip");
    menu_act(m, db_int("SELECT 1 FROM blocked WHERE addr=?", "s", a) ? MT("Unblock Contact", "Разблокировать", "Розблокувати") : MT("Block Contact", "Заблокировать", "Заблокувати"), FALSE, "block-sender");
    flag_rows(m, FALSE);
    if (f & MF_FLAGGED) menu_act(m, MT("Clear Flag", "Снять флажок", "Зняти прапорець"), FALSE, "clear-flag");
    mac_menu_sep(m);
    mac_menu_add(m, MT("Remind Me…", "Напомнить…", "Нагадати…"), FALSE, G_CALLBACK(open_sub), sub_remind);
    mac_menu_add(m, MT("Categorize Sender…", "Категория отправителя…", "Категорія відправника…"), FALSE, G_CALLBACK(open_sub), sub_cat);
    mac_menu_add(m, MT("Move to…", "Переместить в…", "Перемістити до…"), FALSE, G_CALLBACK(open_sub), NULL);
    mac_menu_add(m, MT("Copy to…", "Скопировать в…", "Скопіювати до…"), FALSE, G_CALLBACK(open_sub), GINT_TO_POINTER(1));
    menu_act(m, MT("Archive", "В архив", "До архіву"), FALSE, "archive");
    menu_act(m, MT("Delete", "Удалить", "Видалити"), FALSE, "delete");
    mac_menu_sep(m);
    menu_act(m, MT("Apply Rules", "Применить правила", "Застосувати правила"), FALSE, "apply-rules");
    menu_act(m, MT("Save As…", "Сохранить как…", "Зберегти як…"), FALSE, "save-message");
    menu_act(m, MT("Raw Source", "Исходный текст", "Вихідний текст"), FALSE, "raw-source");
    g_free(a);
    gtk_popover_popup(GTK_POPOVER(m));
}
static void row_menu(GtkGestureClick *g, int n G_GNUC_UNUSED, double x, double y, gpointer u) {
    Cell *c = u;
    MlRow *r = gtk_list_item_get_item(c->item);
    guint pos = gtk_list_item_get_position(c->item);
    if (!r || r->head) return;
    ONE = 0;
    gtk_gesture_set_state(GTK_GESTURE(g), GTK_EVENT_SEQUENCE_CLAIMED);
    if (!gtk_selection_model_is_selected(GTK_SELECTION_MODEL(S.sel), pos)) gtk_selection_model_select_item(GTK_SELECTION_MODEL(S.sel), pos, TRUE);
    GtkWidget *w = gtk_event_controller_get_widget(GTK_EVENT_CONTROLLER(g)), *m = menu_at(w, x, y);
    graphene_point_t p, in = GRAPHENE_POINT_INIT((float)x, (float)y);
    ANCHOR = S.box; AX = x; AY = y;
    if (gtk_widget_compute_point(w, S.box, &in, &p)) { AX = p.x; AY = p.y; }
    if (r->id < 0) {
        menu_act(m, MT("Edit", "Править", "Редагувати"), FALSE, "open-message");
        menu_act(m, MT("Send Now", "Отправить сейчас", "Надіслати зараз"), FALSE, "send-queued");
        mac_menu_sep(m);
        menu_act(m, MT("Delete", "Удалить", "Видалити"), FALSE, "delete");
        gtk_popover_popup(GTK_POPOVER(m));
        return;
    }
    letter_menu(m, r->id, r->thread, r->unread, TRUE);
}
static void act_send_queued(void) { gint64 l = chosen_later(); if (l && db_int("SELECT state FROM outbox WHERE id=?", "i", l) != 1) { db_run("UPDATE outbox SET state=0, due=0, later=0 WHERE id=?", "i", l); plan(); refresh(); } }

/* mailboxes themselves */
static Src *AT; /* the mailbox of the open menu */
static void name_ok(GtkWidget *b, gpointer u G_GNUC_UNUSED) {
    char *t = g_strstrip(g_strdup(gtk_editable_get_text(GTK_EDITABLE(g_object_get_data(G_OBJECT(b), "e")))));
    void (*cb)(const char *, gint64) = g_object_get_data(G_OBJECT(b), "cb");
    gint64 id = GPOINTER_TO_INT(g_object_get_data(G_OBJECT(b), "id"));
    mac_sheet_close(b);
    if (*t) cb(t, id);
    g_free(t);
}
static void name_sheet(const char *title, const char *was, gpointer cb, gint64 id) {
    GtkWidget *b = mac_vbox("ml-form"), *e = gtk_entry_new(), *r = mac_hbox(NULL), *ok = mac_button(MT("OK", "ОК", "ОК"), "ma-default", G_CALLBACK(name_ok), NULL);
    gtk_box_append(GTK_BOX(b), mac_label(title, "ma-title", 0));
    gtk_editable_set_text(GTK_EDITABLE(e), was);
    gtk_widget_set_size_request(e, 320, -1);
    gtk_box_append(GTK_BOX(b), e);
    gtk_box_set_spacing(GTK_BOX(r), 8);
    gtk_box_append(GTK_BOX(r), mac_spacer()); gtk_box_append(GTK_BOX(r), mac_button(MT("Cancel", "Отменить", "Скасувати"), NULL, G_CALLBACK(on_cancel), NULL)); gtk_box_append(GTK_BOX(r), ok);
    g_object_set_data(G_OBJECT(ok), "e", e); g_object_set_data(G_OBJECT(ok), "cb", cb); g_object_set_data(G_OBJECT(ok), "id", GINT_TO_POINTER((int)id));
    g_signal_connect_swapped(e, "activate", G_CALLBACK(gtk_widget_activate), ok);
    gtk_box_append(GTK_BOX(b), r);
    mac_sheet(S.win, b, NULL);
    gtk_widget_grab_focus(e);
}
static void box_make(const char *name, gint64 parent) { /* parent<0: at the top of the account -parent */
    gint64 acc = parent < 0 ? -parent : db_int("SELECT account FROM boxes WHERE id=?", "i", parent);
    char *u = utf7_out(name), *d = db_text("SELECT delim FROM boxes WHERE account=? AND delim<>'' LIMIT 1", "i", acc), *p = parent > 0 ? box_path(parent) : NULL, *path = p && d ? g_strconcat(p, d, u, NULL) : g_strdup(u);
    op_add(acc, path, 0, "create", path);
    db_run("INSERT OR IGNORE INTO boxes(account,path,name,role,delim) VALUES(?,?,?,'',?)", "isss", acc, path, name, d ? d : "/");
    wake(acc);
    refresh();
    g_free(u); g_free(d); g_free(p); g_free(path);
}
static void box_rename(const char *name, gint64 id) {
    char *p = box_path(id), *d = db_text("SELECT delim FROM boxes WHERE id=?", "i", id), *cut = p && d && *d ? strrchr(p, *d) : NULL, *u = utf7_out(name), *n = cut ? g_strdup_printf("%.*s%s", (int)(cut - p + 1), p, u) : g_strdup(u);
    gint64 acc = db_int("SELECT account FROM boxes WHERE id=?", "i", id);
    op_add(acc, p, 0, "rename", n);
    db_run("UPDATE boxes SET name=?, path=? WHERE id=?", "ssi", name, n, id);
    wake(acc);
    refresh();
    g_free(p); g_free(d); g_free(u); g_free(n);
}
static void box_kill(int a, gpointer u) {
    gint64 id = GPOINTER_TO_INT(u), acc = db_int("SELECT account FROM boxes WHERE id=?", "i", id);
    if (a) return;
    char *p = box_path(id);
    op_add(acc, "INBOX", 0, "delete", p);
    box_drop(id);
    db_run("DELETE FROM boxes WHERE id=?", "i", id);
    if (S.src && S.src->kind == SRC_BOX && S.src->id == id) src_go(src_new(SRC_INBOX, 0, NULL));
    wake(acc);
    refresh();
    g_free(p);
}
static void smart_name(const char *n, gint64 i) { json_object_set_string_member(json_array_get_object_element(opt_list("smart"), (guint)i), "name", n); set_save(); refresh(); }
static void smart_sheet(int i);
static void vip_name(const char *n, gint64 i G_GNUC_UNUSED) { if (AT) db_run("UPDATE vips SET name=? WHERE addr=?", "ss", n, AT->key); refresh(); }
static void flag_rename(const char *n, gint64 i) { char k[16]; g_snprintf(k, sizeof k, "flag-%d", (int)i); opts_set(k, n); refresh(); }
static GArray *ids_of(const Src *s) {
    GArray *a = g_array_new(FALSE, FALSE, sizeof(gint64));
    char *w = src_where(s), *q = g_strdup_printf("SELECT m.id FROM msgs m JOIN boxes b ON b.id=m.box WHERE %s", w);
    sqlite3_stmt *t = db_q(q, NULL);
    while (t && sqlite3_step(t) == SQLITE_ROW) { gint64 v = sqlite3_column_int64(t, 0); g_array_append_val(a, v); }
    sqlite3_finalize(t);
    g_free(w); g_free(q);
    return a;
}
static void export_done(GObject *o, GAsyncResult *r, gpointer u) { GFile *f = gtk_file_dialog_save_finish(GTK_FILE_DIALOG(o), r, NULL); if (!f) return; char *p = g_file_get_path(f); if (p && mbox_write(GPOINTER_TO_INT(u), p) < 0) trouble(MT("The mailbox could not be exported.", "Не удалось экспортировать ящик.", "Не вдалося експортувати скриньку."), p); g_free(p); g_object_unref(f); }
static void import_done(GObject *o, GAsyncResult *r, gpointer u) {
    GFile *f = gtk_file_dialog_open_finish(GTK_FILE_DIALOG(o), r, NULL);
    if (!f) return;
    char *p = g_file_get_path(f);
    int n = p ? mail_import(GPOINTER_TO_INT(u), p) : -1;
    char *t = g_strdup_printf("%s: %d", MT("Messages imported", "Импортировано писем", "Імпортовано листів"), MAX(n, 0));
    trouble(t, "");
    g_free(t); g_free(p); g_object_unref(f);
    refresh();
}
static void side_do(GtkWidget *w G_GNUC_UNUSED, gpointer k) {
    int a = GPOINTER_TO_INT(k);
    if (!AT) return;
    if (a == 0) name_sheet(MT("New Mailbox", "Новый ящик", "Нова скринька"), "", box_make, AT->kind == SRC_BOX ? db_int("SELECT CASE WHEN role='' THEN id ELSE -account END FROM boxes WHERE id=?", "i", AT->id) : ACC && ACC->len ? -((Account *)ACC->pdata[0])->id : 0);
    else if (a == 1) { char *n = AT->kind == SRC_FLAG ? g_strdup(flag_name((int)AT->id - 1)) : AT->kind == SRC_BOX ? db_text("SELECT name FROM boxes WHERE id=?", "i", AT->id) : src_title(AT); name_sheet(MT("Rename", "Переименовать", "Перейменувати"), n, AT->kind == SRC_BOX ? (gpointer)box_rename : AT->kind == SRC_SMART ? (gpointer)smart_name : AT->kind == SRC_VIP ? (gpointer)vip_name : (gpointer)flag_rename, AT->kind == SRC_FLAG ? AT->id - 1 : AT->id); g_free(n); }
    else if (a == 2) {
        if (AT->kind == SRC_SMART) { json_array_remove_element(opt_list("smart"), (guint)AT->id); set_save(); src_go(src_new(SRC_INBOX, 0, NULL)); refresh(); }
        else if (AT->kind == SRC_VIP) vip_toggle(AT->key, NULL);
        else { const char *b[] = {MT("Delete", "Удалить", "Видалити"), MT("Cancel", "Отменить", "Скасувати"), NULL}; char *n = src_title(AT), *t = g_strdup_printf(MT("Delete the mailbox “%s”?", "Удалить ящик «%s»?", "Видалити скриньку «%s»?"), n); mac_alert(S.win, t, MT("All messages in it will be deleted too, also on the server. You can’t undo this action.", "Все письма в нём тоже будут удалены, в том числе на сервере. Это действие нельзя отменить.", "Усі листи в ній теж буде видалено, зокрема на сервері. Цю дію не можна скасувати."), b, box_kill, GINT_TO_POINTER((int)AT->id)); g_free(n); g_free(t); }
    } else if (a == 3) { GArray *l = ids_of(AT); do_mark(l, MF_SEEN, TRUE, -1, MT("Mark as Read", "«Прочитано»", "«Прочитано»")); g_array_unref(l); refresh(); }
    else if (a == 4) { GArray *l = ids_of(AT); if (l->len) ask_erase(l); else g_array_unref(l); }
    else if (a == 5) smart_sheet((int)AT->id);
    else if (a == 6) { GtkFileDialog *d = gtk_file_dialog_new(); char *n = src_title(AT), *f = g_strconcat(n, ".mbox", NULL), *s = safe_name(f); gtk_file_dialog_set_initial_name(d, s); gtk_file_dialog_save(d, GTK_WINDOW(S.win), NULL, export_done, GINT_TO_POINTER((int)AT->id)); g_object_unref(d); g_free(n); g_free(f); g_free(s); }
    else if (a == 7) { GtkFileDialog *d = gtk_file_dialog_new(); gtk_file_dialog_open(d, GTK_WINDOW(S.win), NULL, import_done, GINT_TO_POINTER((int)AT->id)); g_object_unref(d); }
    else if (a == 8) { /* what is here is thrown away and comes anew */
        db_run("DELETE FROM msgs WHERE box=? AND uid>0", "i", AT->id); db_run("UPDATE boxes SET sig='', validity=0, low=0 WHERE id=?", "i", AT->id); act_check(); refresh();
    } else if (a == 9) smart_sheet(-1);
}
static void side_menu(GtkGestureClick *g, int n G_GNUC_UNUSED, double x, double y, gpointer u G_GNUC_UNUSED) {
    GtkWidget *w = gtk_event_controller_get_widget(GTK_EVENT_CONTROLLER(g));
    Src *s = g_object_get_data(G_OBJECT(w), "src");
    char *role = s->kind == SRC_BOX ? db_text("SELECT role FROM boxes WHERE id=?", "i", s->id) : g_strdup("-");
    src_free(AT);
    AT = src_new(s->kind, s->id, s->key);
    GtkWidget *m = menu_at(w, x, y);
#define IT(k, t) mac_menu_add(m, t, FALSE, G_CALLBACK(side_do), GINT_TO_POINTER(k))
    IT(0, MT("New Mailbox…", "Новый ящик…", "Нова скринька…")); IT(9, MT("New Smart Mailbox…", "Новый смарт-ящик…", "Нова розумна скринька…"));
    menu_act(m, MT("Add Account…", "Добавить учётную запись…", "Додати обліковий запис…"), FALSE, "add-account");
    mac_menu_sep(m);
    if (s->kind == SRC_SMART) IT(5, MT("Edit Smart Mailbox…", "Изменить смарт-ящик…", "Змінити розумну скриньку…"));
    if (s->kind == SRC_SMART || (s->kind == SRC_BOX && !*role) || (s->kind == SRC_VIP && *s->key) || (s->kind == SRC_FLAG && s->id)) IT(1, MT("Rename…", "Переименовать…", "Перейменувати…"));
    if (s->kind == SRC_SMART || (s->kind == SRC_BOX && !*role)) IT(2, MT("Delete Mailbox…", "Удалить ящик…", "Видалити скриньку…"));
    if (s->kind == SRC_VIP && *s->key) IT(2, MT("Remove from VIPs", "Убрать из VIP", "Прибрати з VIP"));
    if (s->kind != SRC_LATER) IT(3, MT("Mark All Messages as Read", "Отметить всё как прочитанное", "Позначити все як прочитане"));
    if (!strcmp(role, "trash") || s->kind == SRC_TRASH) IT(4, MT("Erase Deleted Items…", "Стереть удалённые…", "Стерти видалені…"));
    if (!strcmp(role, "junk") || s->kind == SRC_JUNK) IT(4, MT("Erase Junk Mail…", "Стереть спам…", "Стерти спам…"));
    if (s->kind == SRC_BOX) { mac_menu_sep(m); IT(6, MT("Export Mailbox…", "Экспортировать ящик…", "Експортувати скриньку…")); IT(7, MT("Import Messages…", "Импортировать письма…", "Імпортувати листи…")); IT(8, MT("Rebuild", "Перестроить", "Перебудувати")); }
#undef IT
    g_free(role);
    gtk_popover_popup(GTK_POPOVER(m));
}
static void act_erase_junk(void) { Src j = {SRC_JUNK, 0, (char *)""}; GArray *l = ids_of(&j); if (l->len) ask_erase(l); else g_array_unref(l); }
static void act_erase_trash(void) { Src j = {SRC_TRASH, 0, (char *)""}; GArray *l = ids_of(&j); if (l->len) ask_erase(l); else g_array_unref(l); }

/* ---- Conditions of smart mailboxes and rules ---- */
static const struct { const char *f, *en, *ru, *uk; int v; } CF[] = { /* v: 1 text with an operator, 2 text, 0 nothing, 3 number, 4 account, 5 mailbox */
    {"from", "From", "От", "Від", 1}, {"any", "Any Recipient", "Любой получатель", "Будь-який одержувач", 1}, {"to", "To", "Кому", "Кому", 1}, {"cc", "Cc", "Копия", "Копія", 1}, {"subject", "Subject", "Тема", "Тема", 1}, {"body", "Message content", "Текст письма", "Текст листа", 2}, {"days", "Received in the last (days)", "Получено за последние (дней)", "Отримано за останні (днів)", 3}, {"older", "Older than (days)", "Старше (дней)", "Старіше ніж (днів)", 3},
    {"unread", "Message is unread", "Письмо не прочитано", "Лист не прочитано", 0}, {"flagged", "Message is flagged", "Письмо с флажком", "Лист із прапорцем", 0}, {"replied", "Message was replied to", "На письмо отвечено", "На лист відповіли", 0}, {"att", "Contains attachments", "Содержит вложения", "Містить вкладення", 0}, {"vip", "Sender is VIP", "Отправитель — VIP", "Відправник — VIP", 0}, {"known", "Sender is in my previous recipients", "Отправителю я уже писал(а)", "Відправнику я вже писав(-ла)", 0}, {"unknown", "Sender is not in my previous recipients", "Отправителю я не писал(а)", "Відправнику я не писав(-ла)", 0},
    {"junk", "Message is junk", "Письмо — спам", "Лист — спам", 0}, {"account", "Account", "Учётная запись", "Обліковий запис", 4}, {"box", "Message is in mailbox", "Письмо в ящике", "Лист у скриньці", 5}, {"every", "Every Message", "Каждое письмо", "Кожен лист", 0}};
static const struct { const char *a, *en, *ru, *uk; int v; } RA[] = { /* v: 0 nothing, 5 mailbox, 6 colour, 7 category */
    {"move", "Move Message", "Переместить письмо", "Перемістити лист", 5}, {"copy", "Copy Message", "Скопировать письмо", "Скопіювати лист", 5}, {"tint", "Set Color", "Выделить цветом", "Виділити кольором", 6}, {"flag", "Mark as Flagged", "Поставить флажок", "Поставити прапорець", 6}, {"read", "Mark as Read", "Отметить прочитанным", "Позначити прочитаним", 0},
    {"cat", "Set Category", "Назначить категорию", "Призначити категорію", 7}, {"archive", "Archive", "В архив", "До архіву", 0}, {"junk", "Move to Junk", "В спам", "У спам", 0}, {"trash", "Delete Message", "Удалить письмо", "Видалити лист", 0}, {"quiet", "Do Not Notify", "Не уведомлять", "Не сповіщати", 0}};
typedef struct { GtkWidget *conds, *acts, *name, *all, *trash, *sent, *stop, *ok; int idx; gboolean rule; } Edit;
static void val_fill(GtkWidget *row, int kind, const char *v) { /* the field for the value of this kind */
    GtkWidget *old = g_object_get_data(G_OBJECT(row), "val"), *w = NULL;
    if (old) gtk_box_remove(GTK_BOX(row), old);
    if (kind == 1 || kind == 2 || kind == 3) { w = gtk_entry_new(); gtk_editable_set_text(GTK_EDITABLE(w), v); gtk_editable_set_width_chars(GTK_EDITABLE(w), kind == 3 ? 5 : 16); gtk_widget_set_valign(w, GTK_ALIGN_CENTER); if (kind != 3) gtk_widget_set_hexpand(w, TRUE); }
    else if (kind >= 4) {
        GtkStringList *l = gtk_string_list_new(NULL);
        GPtrArray *vals = g_ptr_array_new_with_free_func(g_free);
        guint pick = 0;
        if (kind == 4) for (guint i = 0; ACC && i < ACC->len; i++) { gtk_string_list_append(l, ((Account *)ACC->pdata[i])->name); g_ptr_array_add(vals, g_strdup_printf("%ld", (long)((Account *)ACC->pdata[i])->id)); }
        if (kind == 5) { sqlite3_stmt *q = db_q("SELECT b.id, b.name, b.role, a.name FROM boxes b JOIN accounts a ON a.id=b.account WHERE b.sel=1 AND b.role<>'virtual' ORDER BY a.id, b.role='', b.path", NULL); while (sqlite3_step(q) == SQLITE_ROW) { char *t = g_strdup_printf("%s — %s", role_name(col(q, 2), col(q, 1)), col(q, 3)); gtk_string_list_append(l, t); g_ptr_array_add(vals, g_strdup(col(q, 0))); g_free(t); } sqlite3_finalize(q); }
        if (kind == 6) for (int i = 0; i < 7; i++) { gtk_string_list_append(l, flag_name(i)); g_ptr_array_add(vals, g_strdup_printf("%d", i)); }
        if (kind == 7) { const char *n[] = {MT("Primary", "Основные", "Основні"), MT("Transactions", "Покупки", "Покупки"), MT("Updates", "Обновления", "Оновлення"), MT("Promotions", "Промоакции", "Промоакції")}; for (int i = 0; i < 4; i++) { gtk_string_list_append(l, n[i]); g_ptr_array_add(vals, g_strdup_printf("%d", i)); } }
        for (guint i = 0; i < vals->len; i++) if (!strcmp(vals->pdata[i], v)) pick = i;
        w = gtk_drop_down_new(G_LIST_MODEL(l), NULL);
        gtk_drop_down_set_selected(GTK_DROP_DOWN(w), pick);
        g_object_set_data_full(G_OBJECT(w), "vals", vals, (GDestroyNotify)g_ptr_array_unref);
    } else { w = mac_hbox(NULL); gtk_widget_set_hexpand(w, TRUE); }
    g_object_set_data(G_OBJECT(row), "val", w);
    gtk_box_insert_child_after(GTK_BOX(row), w, g_object_get_data(G_OBJECT(row), "after"));
}
static char *val_get(GtkWidget *row) {
    GtkWidget *w = g_object_get_data(G_OBJECT(row), "val");
    if (GTK_IS_ENTRY(w)) return g_strstrip(g_strdup(gtk_editable_get_text(GTK_EDITABLE(w))));
    if (GTK_IS_DROP_DOWN(w)) { GPtrArray *v = g_object_get_data(G_OBJECT(w), "vals"); guint i = gtk_drop_down_get_selected(GTK_DROP_DOWN(w)); return g_strdup(i < v->len ? v->pdata[i] : ""); }
    return g_strdup("");
}
static void field_kind(GObject *d, GParamSpec *p G_GNUC_UNUSED, gpointer row) { guint i = gtk_drop_down_get_selected(GTK_DROP_DOWN(d)); gtk_widget_set_visible(g_object_get_data(row, "op"), CF[i].v == 1); val_fill(row, CF[i].v, CF[i].v == 3 ? "7" : ""); }
static void act_kind(GObject *d, GParamSpec *p G_GNUC_UNUSED, gpointer row) { val_fill(row, RA[gtk_drop_down_get_selected(GTK_DROP_DOWN(d))].v, ""); }
static void line_minus(GtkWidget *b, gpointer row) { GtkWidget *box = gtk_widget_get_parent(row); (void)b; if (gtk_widget_get_first_child(box) != gtk_widget_get_last_child(box)) gtk_box_remove(GTK_BOX(box), row); }
static GtkWidget *cond_line(const char *f, int op, const char *v);
static GtkWidget *act_line(const char *a, const char *v);
static void line_plus(GtkWidget *b, gpointer row) { (void)b; gtk_box_insert_child_after(GTK_BOX(gtk_widget_get_parent(row)), g_object_get_data(row, "op") ? cond_line("from", 0, "") : act_line("move", ""), row); }
static void line_ends(GtkWidget *r) {
    GtkWidget *m = mac_button("−", "ml-pm", G_CALLBACK(line_minus), r), *p = mac_button("+", "ml-pm", G_CALLBACK(line_plus), r);
    gtk_widget_set_valign(m, GTK_ALIGN_CENTER); gtk_widget_set_valign(p, GTK_ALIGN_CENTER);
    gtk_box_append(GTK_BOX(r), m); gtk_box_append(GTK_BOX(r), p);
}
static GtkWidget *cond_line(const char *f, int op, const char *v) {
    GtkWidget *r = mac_hbox("ml-cond"), *d, *o;
    const char *n[G_N_ELEMENTS(CF) + 1] = {0};
    guint pick = 0;
    for (gsize i = 0; i < G_N_ELEMENTS(CF); i++) { n[i] = MT(CF[i].en, CF[i].ru, CF[i].uk); if (!strcmp(CF[i].f, f)) pick = (guint)i; }
    d = gtk_drop_down_new_from_strings(n);
    gtk_drop_down_set_selected(GTK_DROP_DOWN(d), pick);
    o = gtk_drop_down_new_from_strings((const char *[]){MT("contains", "содержит", "містить"), MT("begins with", "начинается с", "починається з"), MT("ends with", "заканчивается на", "закінчується на"), MT("is equal to", "равно", "дорівнює"), MT("does not contain", "не содержит", "не містить"), NULL});
    gtk_drop_down_set_selected(GTK_DROP_DOWN(o), (guint)op);
    gtk_box_append(GTK_BOX(r), d); gtk_box_append(GTK_BOX(r), o);
    g_object_set_data(G_OBJECT(r), "field", d); g_object_set_data(G_OBJECT(r), "op", o); g_object_set_data(G_OBJECT(r), "after", o);
    gtk_widget_set_visible(o, CF[pick].v == 1);
    val_fill(r, CF[pick].v, v);
    g_signal_connect(d, "notify::selected", G_CALLBACK(field_kind), r);
    line_ends(r);
    return r;
}
static GtkWidget *act_line(const char *a, const char *v) {
    GtkWidget *r = mac_hbox("ml-cond"), *d;
    const char *n[G_N_ELEMENTS(RA) + 1] = {0};
    guint pick = 0;
    for (gsize i = 0; i < G_N_ELEMENTS(RA); i++) { n[i] = MT(RA[i].en, RA[i].ru, RA[i].uk); if (!strcmp(RA[i].a, a)) pick = (guint)i; }
    d = gtk_drop_down_new_from_strings(n);
    gtk_drop_down_set_selected(GTK_DROP_DOWN(d), pick);
    gtk_box_append(GTK_BOX(r), d);
    g_object_set_data(G_OBJECT(r), "field", d); g_object_set_data(G_OBJECT(r), "after", d);
    val_fill(r, RA[pick].v, v);
    g_signal_connect(d, "notify::selected", G_CALLBACK(act_kind), r);
    line_ends(r);
    return r;
}
static void (*rules_shown)(void);
static void edit_ok(GtkWidget *b, gpointer u) {
    Edit *e = u;
    JsonObject *o = json_object_new();
    JsonArray *c = json_array_new(), *a = json_array_new();
    char *n = g_strstrip(g_strdup(gtk_editable_get_text(GTK_EDITABLE(e->name))));
    json_object_set_string_member(o, "name", *n ? n : MT("Untitled", "Без названия", "Без назви"));
    json_object_set_boolean_member(o, "all", gtk_drop_down_get_selected(GTK_DROP_DOWN(e->all)) == 0);
    for (GtkWidget *r = gtk_widget_get_first_child(e->conds); r; r = gtk_widget_get_next_sibling(r)) {
        JsonObject *k = json_object_new();
        char *v = val_get(r);
        json_object_set_string_member(k, "f", CF[gtk_drop_down_get_selected(GTK_DROP_DOWN(g_object_get_data(G_OBJECT(r), "field")))].f);
        json_object_set_int_member(k, "op", gtk_drop_down_get_selected(GTK_DROP_DOWN(g_object_get_data(G_OBJECT(r), "op"))));
        json_object_set_string_member(k, "v", v);
        json_array_add_object_element(c, k);
        g_free(v);
    }
    json_object_set_array_member(o, "conds", c);
    if (e->rule) {
        for (GtkWidget *r = gtk_widget_get_first_child(e->acts); r; r = gtk_widget_get_next_sibling(r)) { JsonObject *k = json_object_new(); char *v = val_get(r); json_object_set_string_member(k, "a", RA[gtk_drop_down_get_selected(GTK_DROP_DOWN(g_object_get_data(G_OBJECT(r), "field")))].a); json_object_set_string_member(k, "v", v); json_array_add_object_element(a, k); g_free(v); }
        json_object_set_array_member(o, "acts", a);
        json_object_set_boolean_member(o, "on", TRUE);
        json_object_set_boolean_member(o, "stop", gtk_check_button_get_active(GTK_CHECK_BUTTON(e->stop)));
    } else { json_array_unref(a); json_object_set_boolean_member(o, "trash", gtk_check_button_get_active(GTK_CHECK_BUTTON(e->trash))); json_object_set_boolean_member(o, "sent", gtk_check_button_get_active(GTK_CHECK_BUTTON(e->sent))); }
    JsonArray *l = opt_list(e->rule ? "rules" : "smart"), *nl = json_array_new();
    for (guint i = 0; i < json_array_get_length(l); i++) if ((int)i == e->idx) json_array_add_object_element(nl, json_object_ref(o)); else json_array_add_object_element(nl, json_object_ref(json_array_get_object_element(l, i)));
    if (e->idx < 0) json_array_add_object_element(nl, json_object_ref(o));
    guint at = e->idx < 0 ? json_array_get_length(nl) - 1 : (guint)e->idx;
    gboolean rule = e->rule;
    g_rec_mutex_lock(&DB.setl);
    json_object_set_array_member(DB.set, rule ? "rules" : "smart", nl);
    g_rec_mutex_unlock(&DB.setl);
    set_save();
    json_object_unref(o);
    g_free(n);
    mac_sheet_close(b);
    if (rule) { rules_build(); if (rules_shown) rules_shown(); }
    else { src_free(S.src); S.src = NULL; src_go(src_new(SRC_SMART, at, NULL)); }
}
static void edit_sheet(GtkWidget *win, gboolean rule, int idx) {
    Edit *e = g_new0(Edit, 1);
    GtkWidget *b = mac_vbox("ml-form"), *r = mac_hbox("ml-cond"), *s;
    JsonArray *l = opt_list(rule ? "rules" : "smart");
    JsonObject *o = idx >= 0 ? json_array_get_object_element(l, (guint)idx) : NULL;
    e->rule = rule; e->idx = idx;
    gtk_widget_set_size_request(b, 560, -1);
    gtk_box_append(GTK_BOX(r), mac_label(rule ? MT("Description:", "Описание:", "Опис:") : MT("Smart Mailbox Name:", "Имя смарт-ящика:", "Назва розумної скриньки:"), NULL, 0));
    e->name = gtk_entry_new();
    gtk_widget_set_hexpand(e->name, TRUE);
    gtk_editable_set_text(GTK_EDITABLE(e->name), o ? json_object_get_string_member_with_default(o, "name", "") : rule ? MT("New Rule", "Новое правило", "Нове правило") : MT("Smart Mailbox", "Смарт-ящик", "Розумна скринька"));
    gtk_box_append(GTK_BOX(r), e->name);
    gtk_box_append(GTK_BOX(b), r);
    r = mac_hbox("ml-cond");
    gtk_box_append(GTK_BOX(r), mac_label(rule ? MT("If", "Если выполнено", "Якщо виконано") : MT("Contains messages that match", "Содержит письма, для которых верны", "Містить листи, для яких справджуються"), NULL, 0));
    e->all = gtk_drop_down_new_from_strings((const char *[]){MT("all", "все", "усі"), MT("any", "любое", "будь-яка"), NULL});
    gtk_drop_down_set_selected(GTK_DROP_DOWN(e->all), o && !json_object_get_boolean_member_with_default(o, "all", TRUE));
    gtk_box_append(GTK_BOX(r), e->all);
    gtk_box_append(GTK_BOX(r), mac_label(MT("of the following conditions:", "из условий:", "з умов:"), NULL, 0));
    gtk_box_append(GTK_BOX(b), r);
    e->conds = mac_vbox("ml-conds");
    JsonArray *c = o && json_object_has_member(o, "conds") ? json_object_get_array_member(o, "conds") : NULL;
    for (guint i = 0; c && i < json_array_get_length(c); i++) { JsonObject *k = json_array_get_object_element(c, i); gtk_box_append(GTK_BOX(e->conds), cond_line(json_object_get_string_member_with_default(k, "f", "from"), (int)json_object_get_int_member_with_default(k, "op", 0), json_object_get_string_member_with_default(k, "v", ""))); }
    if (!c || !json_array_get_length(c)) gtk_box_append(GTK_BOX(e->conds), cond_line("from", 0, ""));
    gtk_box_append(GTK_BOX(b), e->conds);
    if (rule) {
        gtk_box_append(GTK_BOX(b), mac_label(MT("Perform the following actions:", "Выполнить действия:", "Виконати дії:"), NULL, 0));
        e->acts = mac_vbox("ml-conds");
        c = o && json_object_has_member(o, "acts") ? json_object_get_array_member(o, "acts") : NULL;
        for (guint i = 0; c && i < json_array_get_length(c); i++) { JsonObject *k = json_array_get_object_element(c, i); gtk_box_append(GTK_BOX(e->acts), act_line(json_object_get_string_member_with_default(k, "a", "move"), json_object_get_string_member_with_default(k, "v", ""))); }
        if (!c || !json_array_get_length(c)) gtk_box_append(GTK_BOX(e->acts), act_line("move", ""));
        gtk_box_append(GTK_BOX(b), e->acts);
        e->stop = gtk_check_button_new_with_label(MT("Stop evaluating rules", "Не проверять остальные правила", "Не перевіряти решту правил"));
        gtk_check_button_set_active(GTK_CHECK_BUTTON(e->stop), o && json_object_get_boolean_member_with_default(o, "stop", FALSE));
        gtk_box_append(GTK_BOX(b), e->stop);
    } else {
        e->trash = gtk_check_button_new_with_label(MT("Include messages from Trash", "Включать письма из корзины", "Включати листи зі смітника"));
        e->sent = gtk_check_button_new_with_label(MT("Include messages from Sent", "Включать отправленные", "Включати надіслані"));
        gtk_check_button_set_active(GTK_CHECK_BUTTON(e->trash), o && json_object_get_boolean_member_with_default(o, "trash", FALSE)); gtk_check_button_set_active(GTK_CHECK_BUTTON(e->sent), o && json_object_get_boolean_member_with_default(o, "sent", FALSE));
        gtk_box_append(GTK_BOX(b), e->trash); gtk_box_append(GTK_BOX(b), e->sent);
    }
    r = mac_hbox(NULL);
    gtk_box_set_spacing(GTK_BOX(r), 8);
    s = mac_button(MT("OK", "ОК", "ОК"), "ma-default", G_CALLBACK(edit_ok), e);
    gtk_box_append(GTK_BOX(r), mac_spacer()); gtk_box_append(GTK_BOX(r), mac_button(MT("Cancel", "Отменить", "Скасувати"), NULL, G_CALLBACK(on_cancel), NULL)); gtk_box_append(GTK_BOX(r), s);
    gtk_box_append(GTK_BOX(b), r);
    g_object_set_data_full(G_OBJECT(b), "edit", e, g_free);
    mac_sheet(win, b, NULL);
    gtk_widget_grab_focus(e->name);
}
static void smart_sheet(int i) { edit_sheet(S.win, FALSE, i); }
static void act_smart(void) { smart_sheet(-1); }
static void act_box_new(void) { if (ACC && ACC->len) name_sheet(MT("New Mailbox", "Новый ящик", "Нова скринька"), "", box_make, -((Account *)ACC->pdata[0])->id); }

/* ---- Searching ---- */
static void search_end(void) {
    g_clear_pointer(&S.query, g_free);
    g_clear_pointer(&S.tok_sql, g_free);
    gtk_widget_set_visible(S.token, FALSE);
    gtk_popover_popdown(GTK_POPOVER(S.sug));
    if (gtk_widget_get_visible(S.searchb) || g_object_get_data(G_OBJECT(S.searchb), "narrow")) { gtk_widget_set_visible(S.tools, TRUE); gtk_widget_set_visible(S.sbox, !g_object_get_data(G_OBJECT(S.searchb), "narrow")); gtk_widget_set_visible(S.searchb, g_object_get_data(G_OBJECT(S.searchb), "narrow") != NULL); }
    if (S.src && S.src->kind == SRC_ALL) { Src *was = g_object_steal_data(G_OBJECT(S.search), "was"); src_go(was ? was : src_new(SRC_INBOX, 0, NULL)); }
    else refresh();
}
static gboolean search_server(gpointer u G_GNUC_UNUSED) { S.t_search = 0; if (S.query && g_utf8_strlen(S.query, -1) > 2) for (guint i = 0; ACC && i < ACC->len; i++) if (((Account *)ACC->pdata[i])->thread) job_push(ACC->pdata[i], J_SEARCH, 0, S.query, TRUE); return G_SOURCE_REMOVE; }
static void sug_add(Glyph g, const char *a, const char *b, char *sql, const char *text) { /* sql: a condition; text: what becomes of the field */
    GtkWidget *r = gtk_list_box_row_new(), *h = mac_hbox("ml-sug");
    gtk_box_set_spacing(GTK_BOX(h), 6);
    gtk_box_append(GTK_BOX(h), glyph(g, 14));
    if (*a) gtk_box_append(GTK_BOX(h), mac_label(a, "d", 0));
    GtkWidget *l = mac_label(b, "b", 0);
    gtk_label_set_ellipsize(GTK_LABEL(l), PANGO_ELLIPSIZE_END); gtk_label_set_max_width_chars(GTK_LABEL(l), 34);
    gtk_box_append(GTK_BOX(h), l);
    gtk_list_box_row_set_child(GTK_LIST_BOX_ROW(r), h);
    char *lab = g_strconcat(a, *a ? " " : "", b, NULL);
    g_object_set_data_full(G_OBJECT(r), "sql", sql, g_free); g_object_set_data_full(G_OBJECT(r), "text", g_strdup(text), g_free); g_object_set_data_full(G_OBJECT(r), "label", lab, g_free);
    gtk_list_box_append(GTK_LIST_BOX(S.sugl), r);
}
static void suggest(const char *t) {
    gtk_list_box_remove_all(GTK_LIST_BOX(S.sugl));
    char *q = like("name", t, 0), *w = like("addr", t, 0), *s = g_strdup_printf("SELECT name, addr FROM people WHERE %s OR %s ORDER BY used DESC LIMIT 3", q, w);
    sug_add(K_LETTER, MT("Subject contains:", "В теме:", "У темі:"), t, like("m.subject", t, 0), "");
    sqlite3_stmt *st = db_q(s, NULL);
    while (st && sqlite3_step(st) == SQLITE_ROW) { char *a = sql_quote(col(st, 1)); sug_add(K_PERSON, MT("From:", "От:", "Від:"), *col(st, 0) ? col(st, 0) : col(st, 1), g_strdup_printf("m.faddr=%s", a), ""); g_free(a); }
    sqlite3_finalize(st);
    g_free(s);
    char *f = fts_query(t, "subject");
    if (*f && (st = db_q("SELECT DISTINCT subject FROM fts WHERE fts MATCH ? ORDER BY rowid DESC LIMIT 3", "s", f))) { while (sqlite3_step(st) == SQLITE_ROW) sug_add(K_LETTER, "", col(st, 0), NULL, col(st, 0)); sqlite3_finalize(st); }
    static const struct { const char *en, *ru, *uk, *sql; Glyph g; } W[] = {{"Messages with attachments", "Письма с вложениями", "Листи з вкладеннями", "m.att>0", K_CLIP}, {"Unread messages", "Непрочитанные письма", "Непрочитані листи", "NOT m.flags & 1", K_LETTER}, {"Flagged messages", "Письма с флажком", "Листи з прапорцем", "m.flags & 4", K_FLAG},
        {"Today", "Сегодня", "Сьогодні", "m.date>CAST(strftime('%s','now','localtime','start of day','utc') AS INT)", K_CLOCK}, {"Yesterday", "Вчера", "Учора", "m.date BETWEEN CAST(strftime('%s','now','localtime','start of day','-1 day','utc') AS INT) AND CAST(strftime('%s','now','localtime','start of day','utc') AS INT)", K_CLOCK}, {"Last week", "За неделю", "За тиждень", "m.date>CAST(strftime('%s','now','-7 days') AS INT)", K_CLOCK}};
    char *low = g_utf8_strdown(t, -1);
    for (gsize i = 0; i < G_N_ELEMENTS(W); i++) { const char *n = MT(W[i].en, W[i].ru, W[i].uk); char *l = g_utf8_strdown(n, -1); if (strstr(l, low)) sug_add(W[i].g, "", n, g_strdup(W[i].sql), ""); g_free(l); }
    g_free(low); g_free(f); g_free(q); g_free(w);
    gtk_popover_popup(GTK_POPOVER(S.sug));
}
static void on_search(GtkEditable *e, gpointer u G_GNUC_UNUSED) {
    const char *t = gtk_editable_get_text(e);
    if (!*t && !S.tok_sql) { if (S.query) search_end(); return; }
    if (!S.query && S.src) { if (S.src->kind != SRC_ALL) { g_object_set_data_full(G_OBJECT(S.search), "was", src_new(S.src->kind, S.src->id, S.src->key), src_free); } }
    gboolean first = !S.query;
    g_free(S.query);
    S.query = g_strdup(t);
    if (first && opt("search-all", 1)) { src_free(S.src); S.src = src_new(SRC_ALL, 0, NULL); S.limit = 400; }
    if (*t && !S.own_search) suggest(t); else gtk_popover_popdown(GTK_POPOVER(S.sug));
    S.own_search = FALSE;
    if (S.t_search) g_source_remove(S.t_search);
    S.t_search = g_timeout_add(900, search_server, NULL);
    refresh();
}
static void on_sug(GtkListBox *l G_GNUC_UNUSED, GtkListBoxRow *r, gpointer u G_GNUC_UNUSED) {
    const char *sql = g_object_get_data(G_OBJECT(r), "sql"), *text = g_object_get_data(G_OBJECT(r), "text");
    char *t = g_strdup(text);
    S.own_search = TRUE;
    if (sql) {
        g_free(S.tok_sql);
        S.tok_sql = g_strdup(sql);
        gtk_button_set_label(GTK_BUTTON(S.token), g_object_get_data(G_OBJECT(r), "label"));
        gtk_widget_set_visible(S.token, TRUE);
    }
    gtk_popover_popdown(GTK_POPOVER(S.sug));
    gtk_editable_set_text(GTK_EDITABLE(S.search), t);
    if (sql) on_search(GTK_EDITABLE(S.search), NULL);
    gtk_widget_grab_focus(S.search);
    g_free(t);
}
static void token_off(GtkWidget *b, gpointer u G_GNUC_UNUSED) { gtk_widget_set_visible(b, FALSE); g_clear_pointer(&S.tok_sql, g_free); if (*gtk_editable_get_text(GTK_EDITABLE(S.search))) refresh(); else search_end(); }
static gboolean search_key(GtkEventControllerKey *k G_GNUC_UNUSED, guint key, guint code G_GNUC_UNUSED, GdkModifierType st G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    if (key == GDK_KEY_Escape) {
        if (gtk_widget_get_visible(S.sug)) { gtk_popover_popdown(GTK_POPOVER(S.sug)); return TRUE; }
        gboolean had = S.query != NULL;
        g_clear_pointer(&S.tok_sql, g_free);
        gtk_editable_set_text(GTK_EDITABLE(S.search), "");
        if (!had || S.query) search_end();
        gtk_widget_grab_focus(S.list);
        return TRUE;
    }
    if (key == GDK_KEY_BackSpace && S.tok_sql && !*gtk_editable_get_text(GTK_EDITABLE(S.search))) { token_off(S.token, NULL); return TRUE; }
    GtkListBoxRow *r = gtk_list_box_get_selected_row(GTK_LIST_BOX(S.sugl));
    if (gtk_widget_get_visible(S.sug) && (key == GDK_KEY_Down || key == GDK_KEY_Up)) { GtkListBoxRow *n = gtk_list_box_get_row_at_index(GTK_LIST_BOX(S.sugl), (r ? gtk_list_box_row_get_index(r) : -1) + (key == GDK_KEY_Down ? 1 : -1)); if (n) gtk_list_box_select_row(GTK_LIST_BOX(S.sugl), n); return TRUE; }
    if (key == GDK_KEY_Return && gtk_widget_get_visible(S.sug)) { if (r) on_sug(NULL, r, NULL); else gtk_popover_popdown(GTK_POPOVER(S.sug)); return TRUE; }
    return FALSE;
}
static void act_search(void) {
    if (!gtk_widget_get_visible(S.sbox)) { gtk_widget_set_visible(S.tools, FALSE); gtk_widget_set_visible(S.searchb, FALSE); gtk_widget_set_visible(S.sbox, TRUE); }
    gtk_widget_grab_focus(S.search);
}
static void on_narrow(AdwBreakpoint *b G_GNUC_UNUSED, gpointer on) { g_object_set_data(G_OBJECT(S.searchb), "narrow", on); if (S.query) return; gtk_widget_set_visible(S.sbox, on == NULL); gtk_widget_set_visible(S.searchb, on != NULL); gtk_widget_set_visible(S.tools, TRUE); }
/* words inside the letter */
static void find_words(GtkEditable *e, gpointer u G_GNUC_UNUSED) { if (S.rd.shown) { gpointer f = WK.finder(S.rd.web); const char *t = gtk_editable_get_text(e); if (*t) WK.find(f, t, 1 | 16, 200); else WK.find_end(f); } }
static GtkWidget *FIND, *FINDE;
static void find_next(GtkWidget *w G_GNUC_UNUSED, gpointer back) { if (S.rd.shown) { if (back) WK.find_prev(WK.finder(S.rd.web)); else WK.find_next(WK.finder(S.rd.web)); } }
static void find_close(GtkWidget *w G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { gtk_widget_set_visible(FIND, FALSE); if (S.rd.shown) WK.find_end(WK.finder(S.rd.web)); }
static gboolean find_key(GtkEventControllerKey *k G_GNUC_UNUSED, guint key, guint c G_GNUC_UNUSED, GdkModifierType s, gpointer u G_GNUC_UNUSED) { if (key == GDK_KEY_Escape) find_close(NULL, NULL); else if (key == GDK_KEY_Return) find_next(NULL, s & GDK_SHIFT_MASK ? FIND : NULL); else return FALSE; return TRUE; }
static void act_find(void) { gtk_widget_set_visible(FIND, TRUE); gtk_widget_grab_focus(FINDE); }

/* ---- View ---- */
static void act_sidebar(void) { gboolean on = !gtk_widget_get_visible(S.side); gtk_widget_set_visible(S.side, on); gtk_widget_set_visible(S.ltraffic, !on); gtk_widget_set_visible(S.ltoggle, !on); opt_set("sidebar", on); }
static void on_toggle(GtkWidget *w G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { act_sidebar(); }
static void act_filter(void) { S.filter_on = !S.filter_on; if (!S.filter) S.filter = FL_UNREAD; refresh(); }
static void on_filter(GtkWidget *w G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { act_filter(); }
static void filter_bit(GtkWidget *w G_GNUC_UNUSED, gpointer f) { S.filter ^= GPOINTER_TO_INT(f); S.filter_on = S.filter != 0; refresh(); }
static void filter_menu(GtkGestureClick *g, int n G_GNUC_UNUSED, double x G_GNUC_UNUSED, double y G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    GtkWidget *m = menu_under(gtk_event_controller_get_widget(GTK_EVENT_CONTROLLER(g)));
    menu_head(m, MT("Include:", "Показывать:", "Показувати:"));
    for (gsize i = 0; i < G_N_ELEMENTS(FILTERS); i++) mac_menu_add(m, MT(FILTERS[i].en, FILTERS[i].ru, FILTERS[i].uk), S.filter & FILTERS[i].f, G_CALLBACK(filter_bit), GINT_TO_POINTER(FILTERS[i].f));
    gtk_popover_popup(GTK_POPOVER(m));
}
static void on_cat(GtkWidget *w G_GNUC_UNUSED, gpointer i) { S.cat = GPOINTER_TO_INT(i); S.limit = 400; gtk_selection_model_unselect_all(GTK_SELECTION_MODEL(S.sel)); refresh(); }
static void on_sort(GtkWidget *w G_GNUC_UNUSED, gpointer i) { opt_set("sort", GPOINTER_TO_INT(i)); refresh(); }
static void opt_flip(GtkWidget *w G_GNUC_UNUSED, gpointer k) { opt_set(k, !opt(k, !strcmp(k, "conv") || !strcmp(k, "cats") || !strcmp(k, "newest-top"))); if (S.src && S.src->kind == SRC_INBOX) S.cat = opt("cats", 1) ? S.cat : 0; refresh(); on_chosen(NULL, 0, 0, NULL); }
static void act_conv_open(void) { for (guint i = 0; i < g_list_model_get_n_items(G_LIST_MODEL(S.rows)); i++) { MlRow *r = g_list_model_get_item(G_LIST_MODEL(S.rows), i); if (r->count > 1) g_hash_table_add(S.open, GINT_TO_POINTER((int)r->thread)); g_object_unref(r); } refresh(); }
static void act_conv_close(void) { g_hash_table_remove_all(S.open); refresh(); }
static void on_more(GtkWidget *w, gpointer u G_GNUC_UNUSED) {
    GtkWidget *m = menu_under(w);
    menu_head(m, MT("Sort By", "Сортировать", "Упорядкувати"));
    for (gsize i = 0; i < G_N_ELEMENTS(SORTS); i++) mac_menu_add(m, MT(SORTS[i].en, SORTS[i].ru, SORTS[i].uk), opt("sort", 0) == (gint64)i, G_CALLBACK(on_sort), GINT_TO_POINTER((int)i));
    mac_menu_add(m, MT("Reverse Order", "В обратном порядке", "У зворотному порядку"), opt("sort-up", 0), G_CALLBACK(opt_flip), "sort-up");
    mac_menu_sep(m);
    mac_menu_add(m, MT("Show Categories", "Показывать категории", "Показувати категорії"), opt("cats", 1), G_CALLBACK(opt_flip), "cats");
    mac_menu_add(m, MT("Organize by Conversation", "Объединять в переписки", "Групувати за розмовами"), opt("conv", 1), G_CALLBACK(opt_flip), "conv");
    menu_act(m, MT("Expand All Conversations", "Развернуть переписки", "Розгорнути розмови"), FALSE, "expand-conversations");
    menu_act(m, MT("Collapse All Conversations", "Свернуть переписки", "Згорнути розмови"), FALSE, "collapse-conversations");
    mac_menu_sep(m);
    menu_act(m, MT("Get New Mail", "Проверить почту", "Перевірити пошту"), FALSE, "get-mail");
    menu_act(m, MT("New Mailbox…", "Новый ящик…", "Нова скринька…"), FALSE, "new-mailbox");
    menu_act(m, MT("New Smart Mailbox…", "Новый смарт-ящик…", "Нова розумна скринька…"), FALSE, "new-smart-mailbox");
    menu_act(m, MT("Add Account…", "Добавить учётную запись…", "Додати обліковий запис…"), FALSE, "add-account");
    menu_act(m, MT("Settings…", "Настройки…", "Параметри…"), FALSE, "preferences");
    gtk_popover_popup(GTK_POPOVER(m));
}
static void on_edge(GtkScrolledWindow *w G_GNUC_UNUSED, GtkPositionType p, gpointer u G_GNUC_UNUSED) {
    if (p != GTK_POS_BOTTOM || !S.src) return;
    if ((int)g_list_model_get_n_items(G_LIST_MODEL(S.rows)) >= S.limit) { S.limit += 400; refresh(); return; }
    char *w2 = src_where(S.src), *q = g_strdup_printf("SELECT id, account FROM boxes b WHERE low>1 AND (%s)", S.src->kind == SRC_BOX ? "1" : S.src->kind == SRC_INBOX ? "role='inbox'" : S.src->kind == SRC_SENT ? "role='sent'" : "0");
    sqlite3_stmt *s = db_q(q, NULL); /* older ones from the server */
    while (s && sqlite3_step(s) == SQLITE_ROW) { gint64 b = sqlite3_column_int64(s, 0); Account *a = account_of(sqlite3_column_int64(s, 1)); if (a && a->thread && (S.src->kind != SRC_BOX || S.src->id == b)) job_push(a, J_OLDER, b, NULL, FALSE); }
    sqlite3_finalize(s);
    g_free(w2); g_free(q);
}

/* ---- Time: letters put off, reminders ---- */
static gboolean undo_hide(gpointer u G_GNUC_UNUSED) { S.t_undo = 0; gtk_widget_set_visible(S.undo, FALSE); return G_SOURCE_REMOVE; }
static gboolean plan_now(gpointer u G_GNUC_UNUSED) {
    S.t_plan = 0;
    GArray *due = g_array_new(FALSE, FALSE, sizeof(gint64)), *acc = g_array_new(FALSE, FALSE, sizeof(gint64)), *rem = g_array_new(FALSE, FALSE, sizeof(gint64));
    sqlite3_stmt *q = db_q("SELECT id, account FROM outbox WHERE state=0 AND due<=?", "i", now_s());
    while (sqlite3_step(q) == SQLITE_ROW) { gint64 a = sqlite3_column_int64(q, 0), b = sqlite3_column_int64(q, 1); g_array_append_val(due, a); g_array_append_val(acc, b); }
    sqlite3_finalize(q);
    for (guint i = 0; i < due->len; i++) {
        Account *a = account_of(g_array_index(acc, gint64, i));
        if (a) send_now(a, g_array_index(due, gint64, i));
        else db_run("UPDATE outbox SET state=2, err=? WHERE id=?", "si", MT("The account has been removed", "Учётная запись удалена", "Обліковий запис вилучено"), g_array_index(due, gint64, i));
    }
    if (reminders_due(rem)) for (guint i = 0; i < rem->len; i++) {
        gint64 id = g_array_index(rem, gint64, i);
        char *t = db_text("SELECT CASE WHEN fname<>'' THEN fname ELSE faddr END FROM msgs WHERE id=?", "i", id), *s = db_text("SELECT subject FROM msgs WHERE id=?", "i", id), *k = g_strdup_printf("m%ld", (long)id);
        GNotification *n = g_notification_new(MT("Reminder", "Напоминание", "Нагадування"));
        char *b = g_strdup_printf("%s\n%s", t, s);
        g_notification_set_body(n, b);
        g_notification_set_default_action_and_target(n, "app.show-message", "x", id);
        g_application_send_notification(G_APPLICATION(APP), k, n);
        g_object_unref(n); g_free(t); g_free(s); g_free(k); g_free(b);
    }
    if (due->len || rem->len) refresh();
    g_array_unref(due); g_array_unref(acc); g_array_unref(rem);
    plan();
    return G_SOURCE_REMOVE;
}
static void plan(void) {
    gint64 a = db_int("SELECT min(due) FROM outbox WHERE state=0", NULL), b = db_int("SELECT min(remind) FROM msgs WHERE remind>0", NULL), n = now_s();
    gboolean wa = db_int("SELECT count(*) FROM outbox WHERE state=0", NULL) > 0;
    gint64 t = wa ? a : 0;
    if (b && (!wa || b < t)) t = b;
    if (S.t_plan) g_source_remove(S.t_plan);
    S.t_plan = 0;
    if (wa || b) S.t_plan = g_timeout_add_seconds((guint)CLAMP(t - n, 0, 600), plan_now, NULL); /* not longer than ten minutes: the computer may sleep */
}
static void act_undo_send(void) {
    gint64 id = S.sending;
    if (!id || db_int("SELECT state FROM outbox WHERE id=?", "i", id) != 0 || !db_int("SELECT 1 FROM outbox WHERE id=?", "i", id)) return;
    S.sending = 0;
    gtk_widget_set_visible(S.undo, FALSE);
    comp_open(C_OUTBOX, id, NULL);
    plan();
}
static void on_undo_send(GtkWidget *w G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { act_undo_send(); }
static void sent_put(gint64 id) { /* in the queue: for some seconds it can be taken back */
    gboolean later = db_int("SELECT later FROM outbox WHERE id=?", "i", id);
    gint64 wait = db_int("SELECT due FROM outbox WHERE id=?", "i", id) - now_s();
    S.sending = id;
    if (S.t_undo) { g_source_remove(S.t_undo); S.t_undo = 0; }
    gtk_widget_set_visible(S.undo, !later && wait > 0);
    if (!later && wait > 0) S.t_undo = g_timeout_add_seconds((guint)wait, undo_hide, NULL);
    plan();
    refresh();
}
static gboolean daily(gpointer u G_GNUC_UNUSED) { follow_up(); refresh(); return G_SOURCE_CONTINUE; }

/* ---- News from the threads ---- */
static void notify_new(gint64 id) {
    int who = (int)opt("notify", 1); /* 0 nobody, 1 Inbox, 2 VIP, 3 people I wrote to, 4 Primary */
    sqlite3_stmt *q = db_q("SELECT m.fname, m.faddr, m.subject, m.preview, m.fresh, m.cat, b.role FROM msgs m JOIN boxes b ON b.id=m.box WHERE m.id=?", "i", id);
    if (sqlite3_step(q) == SQLITE_ROW && sqlite3_column_int(q, 4)) {
        gboolean ok = who == 1 || (who == 2 && db_int("SELECT 1 FROM vips WHERE addr=?", "s", col(q, 1))) || (who == 3 && addr_known(col(q, 1))) || (who == 4 && sqlite3_column_int(q, 5) == 0);
        if (ok && strcmp(col(q, 6), "junk") && strcmp(col(q, 6), "trash")) {
            GNotification *n = g_notification_new(*col(q, 0) ? col(q, 0) : col(q, 1));
            char *b = g_strdup_printf("%s\n%s", col(q, 2), col(q, 3)), *k = g_strdup_printf("m%ld", (long)id);
            g_notification_set_body(n, b);
            g_notification_set_category(n, "email.arrived");
            g_notification_set_default_action_and_target(n, "app.show-message", "x", id);
            g_notification_add_button_with_target(n, MT("Reply", "Ответить", "Відповісти"), "app.reply-to", "x", id);
            g_notification_add_button_with_target(n, MT("Mark as Read", "Прочитано", "Прочитано"), "app.read-one", "x", id);
            g_notification_add_button_with_target(n, MT("Trash", "Удалить", "Видалити"), "app.trash-one", "x", id);
            g_application_send_notification(G_APPLICATION(APP), k, n);
            g_object_unref(n); g_free(b); g_free(k);
        }
    }
    sqlite3_finalize(q);
    db_run("UPDATE msgs SET fresh=0 WHERE id=?", "i", id);
}
static void on_event(const Event *e) {
    Account *a = account_of(e->account);
    gpointer k = GINT_TO_POINTER((int)e->account);
    if (!a) return;
    if (e->kind == E_STATE) {
        if (e->text && strcmp(e->text, "…")) g_hash_table_replace(S.errors, k, g_strdup(e->id ? MT("The server refused the name or the password", "Сервер не принял имя или пароль", "Сервер не прийняв ім’я або пароль") : e->text));
        else if (a->online) { g_hash_table_remove(S.errors, k); if (!e->text && !a->busy) S.checked = now_s(); }
        refresh();
    } else if (e->kind == E_BODY) {
        for (guint i = 0; i < S.rd.ids->len; i++) if (g_array_index(S.rd.ids, gint64, i) == e->id && S.rd.shown) { reader_load(&S.rd); break; }
        refresh();
    } else if (e->kind == E_NEW) { notify_new(e->id); refresh(); }
    else if (e->kind == E_SENT) {
        if (e->text && S.win) { gtk_widget_set_visible(S.win, TRUE); trouble(MT("The message was not sent.", "Письмо не отправлено.", "Лист не надіслано."), e->text); }
        refresh();
    } else refresh();
}

/* ---- Accounts ---- */
static void accounts_load(void) {
    if (!ACC) ACC = g_ptr_array_new();
    for (guint i = 0; i < ACC->len; i++) account_stop(ACC->pdata[i]);
    g_ptr_array_set_size(ACC, 0);
    sqlite3_stmt *q = db_q("SELECT " ACCOUNT_COLS " FROM accounts WHERE enabled=1 ORDER BY pos, id", NULL);
    while (sqlite3_step(q) == SQLITE_ROW) g_ptr_array_add(ACC, account_row(q));
    sqlite3_finalize(q);
    for (guint i = 0; i < ACC->len; i++) account_start(ACC->pdata[i]);
}
#include "mac_mail_prefs.h"

/* ---- Actions: names are shown in the menus of the top panel ---- */
static void act_prefs(void) { prefs_open(NULL); }
static void act_add_account(void) { account_sheet(); }
static void act_clear_flag(void) { flag_color(-1); }
static void act_quit(void) {
    for (guint i = 0; COMPS && i < COMPS->len; i++) { gtk_window_present(GTK_WINDOW(((Comp *)COMPS->pdata[i])->win)); }
    if (COMPS && COMPS->len) { gtk_window_close(GTK_WINDOW(((Comp *)COMPS->pdata[0])->win)); if (COMPS->len) return; }
    if (db_int("SELECT count(*) FROM outbox WHERE state=1", NULL)) return; /* a letter is on its way */
    for (guint i = 0; ACC && i < ACC->len; i++) account_stop(ACC->pdata[i]);
    if (ACC) g_ptr_array_set_size(ACC, 0);
    g_application_quit(G_APPLICATION(APP));
}
static void act_viewer(void) { gtk_window_present(GTK_WINDOW(S.win)); }
static void act_remind(void) { ANCHOR = S.box; AX = 300; AY = 80; sub_remind(NULL); }
static void act_activity(void) {
    GString *s = g_string_new(NULL);
    for (guint i = 0; ACC && i < ACC->len; i++) { Account *a = ACC->pdata[i]; char *e = g_hash_table_lookup(S.errors, GINT_TO_POINTER((int)a->id)); g_string_append_printf(s, "%s: %s\n", a->name, e ? e : a->busy ? MT("checking…", "проверяется…", "перевіряється…") : a->online ? MT("connected", "на связи", "на зв’язку") : MT("offline", "нет связи", "немає зв’язку")); }
    g_string_append_printf(s, "%s: %ld", MT("Waiting for the server", "Ждут отправки на сервер", "Чекають на сервер"), (long)db_int("SELECT count(*) FROM ops", NULL));
    trouble(MT("Activity", "Активность", "Активність"), s->str);
    g_string_free(s, TRUE);
}
static void act_close_window(void) { GtkWindow *w = gtk_application_get_active_window(GTK_APPLICATION(APP)); if (w) gtk_window_close(w); }
static const struct { const char *name, *accel; void (*f)(void); } ACTS[] = {
    {"new-message", "<Control>n", act_new}, {"get-mail", "<Control><Shift>n", act_check}, {"reply", "<Control>r", act_reply}, {"reply-all", "<Control><Shift>r", act_reply_all}, {"forward", "<Control><Shift>f", act_forward}, {"redirect", "<Control><Shift>e", act_redirect}, {"forward-as-attachment", NULL, act_forward_file},
    {"open-message", "<Control>o", act_open}, {"toggle-read", "<Control><Shift>u", act_read}, {"junk", "<Control><Shift>j", act_junk}, {"flag", "<Control><Shift>l", act_flag}, {"clear-flag", NULL, act_clear_flag}, {"archive", "<Control><Alt>a", act_archive}, {"delete", NULL, act_delete}, {"undo", "<Control>z", act_undo}, {"undo-send", "<Control><Alt>z", act_undo_send}, {"mute", NULL, act_mute}, {"vip", NULL, act_vip}, {"block-sender", NULL, act_block},
    {"move-to", NULL, act_move}, {"copy-to", NULL, act_copy}, {"move-again", "<Control><Alt>m", act_move_again}, {"apply-rules", "<Control><Alt>l", act_rules}, {"remind-me", NULL, act_remind}, {"remind-hour", NULL, act_remind_hour}, {"remind-tonight", NULL, act_remind_tonight}, {"remind-tomorrow", NULL, act_remind_tomorrow}, {"remind-later", NULL, act_remind_later}, {"remind-clear", NULL, act_remind_clear},
    {"send-queued", NULL, act_send_queued}, {"save-message", "<Control><Shift>s", act_save}, {"save-attachments", NULL, act_save_files}, {"raw-source", "<Control><Alt>u", act_source}, {"print", "<Control>p", act_print}, {"zoom-in", "<Control>plus", act_zoom_in}, {"zoom-out", "<Control>minus", act_zoom_out}, {"message-details", "<Control><Shift>h", act_details}, {"load-remote-content", NULL, act_remote}, {"next-in-conversation", "<Alt>Down", act_next}, {"previous-in-conversation", "<Alt>Up", act_prev},
    {"find", "<Control>f", act_find}, {"search-mailboxes", "<Control><Alt>f", act_search}, {"filter", "<Control>l", act_filter}, {"toggle-sidebar", "<Control><Alt>s", act_sidebar}, {"expand-conversations", NULL, act_conv_open}, {"collapse-conversations", NULL, act_conv_close}, {"new-mailbox", NULL, act_box_new}, {"new-smart-mailbox", NULL, act_smart}, {"erase-junk", "<Control><Alt>j", act_erase_junk}, {"erase-deleted", "<Control><Shift>BackSpace", act_erase_trash},
    {"message-viewer", "<Control>0", act_viewer}, {"activity", "<Control><Alt>0", act_activity}, {"add-account", NULL, act_add_account}, {"preferences", "<Control>comma", act_prefs}, {"close-window", "<Control>w", act_close_window}, {"quit", "<Control>q", act_quit}};
static void run_action(const char *name) {
    Reader *r = own_window();
    for (gsize i = 0; i < G_N_ELEMENTS(ACTS); i++) if (!strcmp(ACTS[i].name, name)) ACTS[i].f();
    if (r && !ONE && (!strcmp(name, "delete") || !strcmp(name, "archive") || !strcmp(name, "junk"))) gtk_window_close(GTK_WINDOW(r->win));
}
static void on_action(GSimpleAction *a, GVariant *v G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { ONE = 0; run_action(g_action_get_name(G_ACTION(a))); }
static void show_window(void);
static void on_action_id(GSimpleAction *a, GVariant *v, gpointer u G_GNUC_UNUSED) { /* pressed in a notification */
    gint64 id = g_variant_get_int64(v);
    const char *n = g_action_get_name(G_ACTION(a));
    if (!db_int("SELECT 1 FROM msgs WHERE id=?", "i", id)) return;
    GArray *l = g_array_new(FALSE, FALSE, sizeof(gint64));
    g_array_append_val(l, id);
    if (!strcmp(n, "trash-one")) do_move(l, "trash", 0, MT("Delete", "Удаление", "Видалення"));
    else if (!strcmp(n, "read-one")) do_mark(l, MF_SEEN, TRUE, -1, NULL);
    else if (!strcmp(n, "reply-to")) { show_window(); comp_open(C_REPLY, id, NULL); }
    else {
        show_window();
        if (S.query) { gtk_editable_set_text(GTK_EDITABLE(S.search), ""); }
        src_go(src_new(SRC_INBOX, 0, NULL));
        S.cat = opt("cats", 1) ? (int)db_int("SELECT cat FROM msgs WHERE id=?", "i", id) : 0;
        S.filter_on = FALSE;
        refresh_now(NULL);
        gint64 t = db_int("SELECT thread FROM msgs WHERE id=?", "i", id);
        for (guint i = 0; i < g_list_model_get_n_items(G_LIST_MODEL(S.rows)); i++) { MlRow *r = g_list_model_get_item(G_LIST_MODEL(S.rows), i); gboolean hit = r->id == id || (r->thread == t && r->id > 0); g_object_unref(r); if (hit) { gtk_list_view_scroll_to(GTK_LIST_VIEW(S.list), i, GTK_LIST_SCROLL_SELECT | GTK_LIST_SCROLL_FOCUS, NULL); break; } }
    }
    g_array_unref(l);
    refresh();
}
static gboolean list_key(GtkEventControllerKey *k G_GNUC_UNUSED, guint key, guint c G_GNUC_UNUSED, GdkModifierType st, gpointer u G_GNUC_UNUSED) {
    if (st & (GDK_CONTROL_MASK | GDK_ALT_MASK)) { if (key == GDK_KEY_BackSpace && !(st & GDK_ALT_MASK) && !(st & GDK_SHIFT_MASK)) { act_delete(); return TRUE; } return FALSE; }
    if (key == GDK_KEY_Delete || key == GDK_KEY_BackSpace) { act_delete(); return TRUE; }
    if (key == GDK_KEY_space && S.rd.shown) { web_js(S.rd.web, "scrollBy({top:innerHeight*.85*%d,behavior:'smooth'})", st & GDK_SHIFT_MASK ? -1 : 1); return TRUE; }
    if (key == GDK_KEY_Right || key == GDK_KEY_Left) {
        GArray *a = chosen_rows();
        gboolean did = FALSE;
        if (a->len == 1) { MlRow *r = g_list_model_get_item(G_LIST_MODEL(S.rows), g_array_index(a, guint, 0)); gpointer t = GINT_TO_POINTER((int)r->thread); if (r->count > 1 || r->child) { if (key == GDK_KEY_Right) g_hash_table_add(S.open, t); else g_hash_table_remove(S.open, t); did = TRUE; refresh(); } g_object_unref(r); }
        g_array_unref(a);
        return did;
    }
    return FALSE;
}

/* ---- Window ---- */
static const char *CSS =
    "window.ml-win { font-size: 13px; }\n"
    ".ml-win .ma-capsule { min-height: 36px; padding: 0; background-color: white; box-shadow: 0 0 0 .5px alpha(black, .07), 0 1px 9px alpha(black, .08); }\n"
    ".ml-win.ml-dark .ma-capsule { background-color: mix(@window_bg_color, white, .1); box-shadow: inset 0 0 0 .5px alpha(white, .16), 0 1px 9px alpha(black, .16); }\n"
    ".ml-win .ml-side .ma-capsule { background-color: alpha(white, .72); } .ml-win.ml-dark .ml-side .ma-capsule { background-color: alpha(white, .1); }\n"
    "window.ml-win .ml-circle > button.ma-tool { min-width: 36px; min-height: 36px; margin: 0; padding: 0; }\n"
    "window.ml-win .ml-cap > button.ma-tool { min-width: 32px; min-height: 32px; margin: 2px; padding: 0; } window.ml-win .ml-cap > button.ml-wide { min-width: 44px; }\n"
    ".ml-win .ml-cap > separator { min-width: 1px; margin: 10px 0; background-color: alpha(@window_fg_color, .13); }\n"
    ".ml-win .ml-aa { font-size: 15px; font-weight: 500; }\n"
    ".ml-win .ml-side { background: none; min-width: 196px; }\n"
    ".ml-win .ml-stop { padding: 8px 8px 0 16px; min-height: 36px; }\n"
    ".ml-win .ml-side list { background: none; padding: 2px 10px 10px; }\n"
    ".ml-win .ml-side row { min-height: 31px; padding: 0 10px 0 8px; margin: 0; border-radius: 8px; background: none; color: @window_fg_color; outline: none; box-shadow: none; }\n"
    ".ml-win .ml-side row.ml-hrow { min-height: 24px; margin-top: 10px; padding: 0 8px; } .ml-win .ml-side row.ml-hrow:first-child { margin-top: 2px; }\n"
    ".ml-win .ml-side row:selected { background-color: alpha(@window_fg_color, .08); } .ml-win .ml-side row:selected .ml-bn { font-weight: 600; } .ml-win .ml-side row:drop(active) { background-color: alpha(@accent_bg_color, .3); }\n"
    ".ml-win .ml-sec { font-size: 11px; font-weight: 700; color: alpha(@window_fg_color, .5); } .ml-win .ml-fold { color: alpha(@window_fg_color, .45); opacity: 0; } .ml-win row.ml-hrow:hover .ml-fold { opacity: 1; } .ml-win .ml-warn { color: #ff9f0a; }\n"
    ".ml-win .ml-arrow { color: alpha(@window_fg_color, .45); } .ml-win .ml-bi { color: @accent_bg_color; } .ml-win .ml-bi.star { color: #f5b800; } .ml-win .ml-bi.gray { color: alpha(@window_fg_color, .55); }\n"
    ".ml-win .ml-bn { font-weight: 500; } .ml-win .ml-bc { font-size: 12px; color: alpha(@window_fg_color, .5); margin-left: 6px; }\n"
    ".ml-win .f0, .ml-flags .f0, .ma-item .f0 { color: #ff3b30; } .ml-win .f1, .ml-flags .f1, .ma-item .f1 { color: #ff9500; } .ml-win .f2, .ml-flags .f2, .ma-item .f2 { color: #ffcc00; } .ml-win .f3, .ml-flags .f3, .ma-item .f3 { color: #34c759; } .ml-win .f4, .ml-flags .f4, .ma-item .f4 { color: #0a84ff; } .ml-win .f5, .ml-flags .f5, .ma-item .f5 { color: #af52de; } .ml-win .f6, .ml-flags .f6, .ma-item .f6 { color: #8e8e93; }\n"
    ".ml-flags { padding: 3px 14px; } .ml-flags button { min-width: 22px; min-height: 24px; padding: 0 2px; border: none; background: none; box-shadow: none; border-radius: 6px; } .ml-flags button:hover { background-color: alpha(currentColor, .12); }\n"
    ".ml-win .ml-side undershoot, .ml-win .ml-side overshoot { background: none; box-shadow: none; }\n"
    ".ml-win .ml-stat { font-size: 11px; color: alpha(@window_fg_color, .5); padding: 6px 14px 10px; } .ml-win button.ml-undo { margin: 4px 12px; min-height: 28px; border: none; border-radius: 99px; font-size: 13px; font-weight: 600; background: @accent_bg_color; color: @accent_fg_color; box-shadow: none; }\n"
    ".ml-win .ml-mid { background-color: white; }\n"
    ".ml-win .ml-ltop { padding: 8px 9px 0 20px; min-height: 36px; }\n"
    ".ml-win .ml-lt { font-size: 13px; font-weight: 700; } .ml-win .ml-ls { font-size: 11px; color: alpha(@window_fg_color, .55); }\n"
    ".ml-win .ml-cats { padding: 12px 10px 4px 20px; } .ml-win .ml-cats button { min-height: 29px; min-width: 48px; padding: 0 2px; margin-right: 6px; border: none; border-radius: 99px; background: alpha(@window_fg_color, .07); color: alpha(@window_fg_color, .6); box-shadow: none; font-size: 13px; font-weight: 600; outline: none; }\n"
    ".ml-win .ml-cats button.on { background-color: mix(@accent_bg_color, white, .22); color: white; } .ml-win.ml-dark .ml-cats button.on { background-color: @accent_bg_color; } .ml-win .ml-cats button label { margin-left: 7px; }\n"
    "window.ml-win .ml-cap > button.ml-onb { background-color: @accent_bg_color; color: @accent_fg_color; }\n"
    ".ml-win listview { background: none; padding: 6px 0 14px; } .ml-win listview > row { padding: 0; margin: 0 10px; border-radius: 9px; background: none; color: @window_fg_color; outline: none; box-shadow: none; transition: none; }\n"
    ".ml-win listview > row:selected { background-color: alpha(@window_fg_color, .1); } .ml-win:not(:backdrop) listview:focus-within > row:selected, .ml-win:not(:backdrop) listview > row:selected { background-color: @accent_bg_color; color: @accent_fg_color; }\n"
    ".ml-win .ml-edge { min-width: 27px; padding-top: 11px; } .ml-win .ml-dot { min-width: 9px; min-height: 9px; border-radius: 99px; background-color: @accent_bg_color; margin-top: 1px; } .ml-win:not(:backdrop) row:selected .ml-dot { background-color: @accent_fg_color; }\n"
    ".ml-win .ml-body { padding: 8px 10px 8px 0; border-bottom: 1px solid alpha(@window_fg_color, .11); } .ml-win row:selected .ml-body { border-color: transparent; }\n"
    ".ml-win .ml-row.ml-child .ml-edge { min-width: 42px; }\n"
    ".ml-win .ml-row .ml-from { font-size: 13px; font-weight: 700; } .ml-win .ml-row .ml-subj { font-size: 12px; margin: 1px 0 1px; } .ml-win .ml-row .ml-prev { font-size: 12px; line-height: 14px; color: alpha(currentColor, .55); } .ml-win .ml-row .ml-dim { font-size: 11.5px; color: alpha(currentColor, .55); margin-left: 8px; }\n"
    ".ml-win .ml-row .ml-gdim { color: alpha(currentColor, .55); }\n"
    ".ml-win:not(:backdrop) row:selected .ml-prev, .ml-win:not(:backdrop) row:selected .ml-dim, .ml-win:not(:backdrop) row:selected .ml-gdim { color: alpha(@accent_fg_color, .85); }\n"
    ".ml-win .ml-count { font-size: 11px; font-weight: 600; padding: 0 6px; margin-left: 7px; border-radius: 99px; background-color: alpha(currentColor, .13); }\n"
    ".ml-win .ml-row.ml-junk .ml-from, .ml-win .ml-row.ml-junk .ml-subj { color: #a2845e; }\n"
    ".ml-win .ml-row.t0 { background-color: alpha(#ff3b30, .16); border-radius: 9px; } .ml-win .ml-row.t1 { background-color: alpha(#ff9500, .16); border-radius: 9px; } .ml-win .ml-row.t2 { background-color: alpha(#ffcc00, .2); border-radius: 9px; } .ml-win .ml-row.t3 { background-color: alpha(#34c759, .16); border-radius: 9px; } .ml-win .ml-row.t4 { background-color: alpha(#0a84ff, .16); border-radius: 9px; } .ml-win .ml-row.t5 { background-color: alpha(#af52de, .16); border-radius: 9px; } .ml-win .ml-row.t6 { background-color: alpha(#8e8e93, .2); border-radius: 9px; }\n"
    ".ml-win .ml-lhead { font-size: 11px; font-weight: 700; color: alpha(@window_fg_color, .5); padding: 12px 27px 6px; }\n"
    ".ml-win button.ml-swipe { padding: 0 4px; border: none; background: none; box-shadow: none; min-width: 58px; } .ml-win .ml-pill { min-width: 54px; min-height: 30px; border-radius: 99px; color: white; } .ml-win .ml-pill.blue { background-color: #0a84ff; } .ml-win .ml-pill.violet { background-color: #5e5ce6; } .ml-win .ml-pill.orange { background-color: #ff9500; } .ml-win .ml-pill.red { background-color: #ff3b30; } .ml-win .ml-pt { font-size: 10px; margin-top: 3px; color: alpha(@window_fg_color, .6); }\n"
    ".ml-win .ml-read { background-color: white; } .ml-win paned > separator { min-width: 1px; background-color: mix(@window_bg_color, @window_fg_color, .12); background-image: none; }\n"
    ".ml-win .ml-top { padding: 8px 8px 14px; background-image: linear-gradient(to bottom, white 58%, alpha(white, 0)); } .ml-win .ml-tools > .ma-capsule, .ml-win .ml-top > .ma-capsule { margin-right: 8px; }\n"
    ".ml-win.ml-dark .ml-mid, .ml-win.ml-dark .ml-read, .ml-win .ml-comp, .ml-win.ml-dark .ml-comp { background-color: @window_bg_color; } .ml-win:not(.ml-dark) .ml-comp { background-color: white; } .ml-win.ml-dark .ml-top { background-image: linear-gradient(to bottom, @window_bg_color 58%, alpha(@window_bg_color, 0)); }\n"
    ".ml-win .ml-none { font-size: 20px; font-weight: 600; color: alpha(@window_fg_color, .35); }\n"
    ".ml-win .ml-sbox { min-height: 36px; padding: 0 11px; } .ml-win .ml-sbox text { font-size: 13px; margin-left: 7px; } .ml-win button.ml-token, .ml-win button.ml-chip { min-height: 19px; padding: 0 5px; margin: 0 0 0 6px; border: none; border-radius: 5px; background: alpha(@accent_bg_color, .28); color: @window_fg_color; box-shadow: none; font-size: 12px; font-weight: 400; }\n"
    "popover.ml-sugs > contents { padding: 5px; border-radius: 12px; min-width: 250px; } popover.ml-sugs list { background: none; } popover.ml-sugs row { min-height: 24px; padding: 0 8px; border-radius: 6px; } popover.ml-sugs row:hover { background-color: alpha(currentColor, .08); } popover.ml-sugs row:selected { background-color: @accent_bg_color; color: @accent_fg_color; } .ml-sug .d { opacity: .6; font-size: 12px; } .ml-sug .b { font-size: 13px; }\n"
    ".ml-mhead { font-size: 11px; font-weight: 700; opacity: .55; padding: 4px 14px 3px; }\n"
    ".ml-win .ml-find { margin: 58px 14px 0; padding: 4px 6px 4px 12px; min-height: 30px; }\n"
    /* a new letter */
    ".ml-win .ml-ctop { padding: 8px 8px 7px 16px; min-height: 36px; } .ml-win button.ma-tool.ml-send { min-width: 36px; min-height: 36px; margin: 0; padding: 0; background-color: @accent_bg_color; color: @accent_fg_color; }\n"
    ".ml-win .ml-comp > .ml-line { min-height: 38px; margin-left: 24px; padding-right: 24px; border-top: 1px solid alpha(@window_fg_color, .11); } .ml-win .ml-line > * { margin-top: 9px; margin-bottom: 9px; } .ml-win .ml-name { color: alpha(@window_fg_color, .5); margin-right: 8px; } .ml-win .ml-prio { color: #ff3b30; font-weight: 700; }\n"
    ".ml-win button.ml-chip { min-height: 20px; margin: 0; font-size: 13px; } .ml-win button.ml-chip:hover, .ml-win button.ml-chip:focus { background: @accent_bg_color; color: @accent_fg_color; } .ml-win button.ml-chip.bad { background: alpha(#ff3b30, .3); }\n"
    ".ml-win dropdown { margin-top: 7px; margin-bottom: 7px; } .ml-win dropdown > button { min-height: 22px; padding: 0 8px 0 10px; border: none; border-radius: 7px; background: alpha(@window_fg_color, .08); box-shadow: none; font-size: 13px; font-weight: 400; } .ml-win dropdown.ml-from > button { background: none; padding: 0 4px 0 0; } .ml-win dropdown.ml-from.one > button arrow { opacity: 0; }\n"
    ".ml-win .ml-fmt { padding: 4px 24px; border-top: 1px solid alpha(@window_fg_color, .11); } .ml-win .ml-fmt > * { margin-right: 7px; } .ml-win .ml-grp { background: alpha(@window_fg_color, .08); border-radius: 7px; margin-top: 7px; margin-bottom: 7px; } .ml-win .ml-grp > button { min-width: 26px; min-height: 22px; padding: 0; border: none; border-radius: 6px; background: none; box-shadow: none; font-size: 13px; font-weight: 400; } .ml-win .ml-grp > button:hover { background: alpha(@window_fg_color, .08); } .ml-win .ml-grp > button.on { background: @accent_bg_color; color: @accent_fg_color; } .ml-win .ml-grp > button.fb { font-weight: 800; } .ml-win .ml-grp > button.fi { font-style: italic; font-family: serif; } .ml-win .ml-grp > button.fu { text-decoration: underline; } .ml-win .ml-grp > button.fs { text-decoration: line-through; }\n"
    ".ml-win .ml-fmt colorbutton > button.color { min-width: 22px; min-height: 22px; padding: 0; margin: 0; border: none; border-radius: 6px; box-shadow: none; } .ml-win .ml-fmt colorswatch { border-radius: 5px; min-width: 18px; min-height: 18px; margin: 2px; } .ml-win .ml-fmt colordialogbutton > button, .ml-win .ml-fmt colordialogbutton { min-width: 22px; min-height: 22px; padding: 0; border-radius: 6px; } .ml-win .ml-fmt colordialogbutton { margin-top: 7px; margin-bottom: 7px; } .ml-win .ml-fmt colordialogbutton colorswatch { min-width: 18px; min-height: 18px; }\n"
    ".ml-win .ml-form { padding: 20px; } .ml-win .ml-form > * { margin-bottom: 12px; } .ml-win .ml-form > *:last-child { margin-bottom: 0; } .ml-win .ml-form entry { min-height: 26px; border-radius: 7px; } .ml-win .ml-conds { padding: 6px; border-radius: 9px; background: alpha(@window_fg_color, .05); } .ml-win .ml-cond > * { margin-right: 7px; } .ml-win .ml-conds .ml-cond { min-height: 34px; } .ml-win button.ma-btn.ml-pm { padding: 0; min-width: 22px; min-height: 22px; border-radius: 99px; }\n"
    ".ml-win textview.ml-src { font-size: 12px; padding: 0 16px; background: none; }\n"
    /* settings */
    ".ml-win .ml-tabs { padding: 6px 14px 8px; border-bottom: 1px solid alpha(@window_fg_color, .12); } .ml-win .ml-tabs button { padding: 5px 9px; border: none; border-radius: 9px; background: none; box-shadow: none; color: alpha(@window_fg_color, .6); font-size: 11px; font-weight: 400; outline: none; } .ml-win .ml-tabs button.on { background: alpha(@window_fg_color, .07); color: @accent_color; } .ml-win .ml-tabs button label { margin-top: 3px; }\n"
    ".ml-win .ml-page { padding: 18px 26px 24px; } .ml-win .ml-page > * { margin-bottom: 9px; } .ml-win .ml-page dropdown { margin-top: 0; margin-bottom: 0; } .ml-win .ml-pl { min-width: 210px; } .ml-win .ml-hint { font-size: 11px; color: alpha(@window_fg_color, .55); } .ml-win .ml-table { border-radius: 9px; background: alpha(@window_fg_color, .04); box-shadow: inset 0 0 0 1px alpha(@window_fg_color, .1); } .ml-win .ml-table list { background: none; padding: 5px; } .ml-win .ml-table row { min-height: 28px; padding: 3px 9px; border-radius: 7px; } .ml-win .ml-table row:selected { background-color: @accent_bg_color; color: @accent_fg_color; }\n"
    ".ml-win .ml-add { min-width: 380px; min-height: 250px; } .ml-win .ml-err { color: #ff3b30; font-size: 12px; } .ml-win button.ml-link { padding: 0; min-height: 0; border: none; background: none; box-shadow: none; color: @accent_color; font-size: 12px; font-weight: 400; }\n";

static gboolean on_close(GtkWindow *w, gpointer u G_GNUC_UNUSED) {
    int ww, hh;
    gtk_window_get_default_size(w, &ww, &hh);
    if (ww > 300 && hh > 200) { opt_set("w", ww); opt_set("h", hh); }
    if (opt("background", 1) && ACC && ACC->len) { gtk_widget_set_visible(GTK_WIDGET(w), FALSE); return TRUE; } /* mail keeps coming */
    act_quit();
    return TRUE;
}
static void accent_new(void) { if (S.rd.shown) reader_load(&S.rd); }
static void dark_new(GObject *o G_GNUC_UNUSED, GParamSpec *p G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { if (S.win) look_dark(S.win, NULL); accent_new(); }
static void split_moved(GObject *p, GParamSpec *s G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { int w = gtk_paned_get_position(GTK_PANED(p)); g_rec_mutex_lock(&DB.setl); json_object_set_int_member(DB.set, "list-w", w); g_rec_mutex_unlock(&DB.setl); }
static void build(void) {
    S.open = g_hash_table_new(NULL, NULL);
    S.errors = g_hash_table_new_full(NULL, NULL, NULL, g_free);
    S.rd.ids = g_array_new(FALSE, FALSE, sizeof(gint64));
    S.rd.allowed = g_hash_table_new(NULL, NULL); S.rd.details = g_hash_table_new(NULL, NULL);
    S.limit = 400; S.next = -1;
    S.filter = FL_UNREAD;
    S.win = MAIN = mac_window(APP, MT("Mail", "Почта", "Пошта"), (int)opt("w", 1180), (int)opt("h", 720), "ml-win");
    mac_css(CSS);
    mac_accent_changed = accent_new;
    gtk_widget_set_size_request(S.win, 900, 440);
    GtkWidget *top, *w, *split = gtk_paned_new(GTK_ORIENTATION_HORIZONTAL);
    S.box = mac_hbox(NULL);

    S.side = mac_vbox("mac-du-sidebar");
    gtk_widget_add_css_class(S.side, "ml-side");
    top = mac_hbox("ml-stop");
    gtk_box_append(GTK_BOX(top), mac_traffic()); gtk_box_append(GTK_BOX(top), mac_spacer());
    w = mac_tool(G_SIDEBAR, MT("Hide Sidebar", "Скрыть боковую панель", "Сховати бічну панель"), G_CALLBACK(on_toggle), NULL);
    gtk_box_append(GTK_BOX(top), circle(w));
    gtk_box_append(GTK_BOX(S.side), mac_drag(top));
    S.boxes = gtk_list_box_new();
    g_signal_connect(S.boxes, "row-selected", G_CALLBACK(on_side_row), NULL);
    w = gtk_scrolled_window_new();
    gtk_scrolled_window_set_policy(GTK_SCROLLED_WINDOW(w), GTK_POLICY_NEVER, GTK_POLICY_AUTOMATIC);
    gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(w), S.boxes);
    gtk_widget_set_vexpand(w, TRUE);
    gtk_box_append(GTK_BOX(S.side), w);
    S.undo = gtk_button_new_with_label(MT("Undo Send", "Отменить отправку", "Скасувати надсилання"));
    gtk_widget_add_css_class(S.undo, "ml-undo");
    gtk_widget_set_visible(S.undo, FALSE);
    g_signal_connect(S.undo, "clicked", G_CALLBACK(on_undo_send), NULL);
    gtk_box_append(GTK_BOX(S.side), S.undo);
    S.status = mac_label("", "ml-stat", 0);
    gtk_label_set_ellipsize(GTK_LABEL(S.status), PANGO_ELLIPSIZE_END);
    gtk_box_append(GTK_BOX(S.side), S.status);
    gtk_box_append(GTK_BOX(S.box), S.side);

    /* the list */
    S.mid = mac_vbox("ml-mid");
    top = mac_hbox("ml-ltop");
    gtk_box_set_spacing(GTK_BOX(top), 10);
    gtk_box_append(GTK_BOX(top), S.ltraffic = mac_traffic());
    gtk_box_append(GTK_BOX(top), S.ltoggle = circle(mac_tool(G_SIDEBAR, MT("Show Sidebar", "Показать боковую панель", "Показати бічну панель"), G_CALLBACK(on_toggle), NULL)));
    w = mac_vbox(NULL);
    gtk_widget_set_valign(w, GTK_ALIGN_CENTER); gtk_widget_set_hexpand(w, TRUE);
    gtk_box_append(GTK_BOX(w), S.title = mac_label("", "ml-lt", 0)); gtk_box_append(GTK_BOX(w), S.sub = mac_label("", "ml-ls", 0));
    gtk_label_set_ellipsize(GTK_LABEL(S.title), PANGO_ELLIPSIZE_END); gtk_label_set_ellipsize(GTK_LABEL(S.sub), PANGO_ELLIPSIZE_END);
    gtk_box_append(GTK_BOX(top), w);
    S.filterb = tool(K_FILTER, MT("Filter (hold for choices: right click)", "Фильтр (выбор — правой кнопкой)", "Фільтр (вибір — правою кнопкою)"), G_CALLBACK(on_filter), NULL);
    GtkGesture *g = gtk_gesture_click_new();
    gtk_gesture_single_set_button(GTK_GESTURE_SINGLE(g), GDK_BUTTON_SECONDARY);
    g_signal_connect(g, "pressed", G_CALLBACK(filter_menu), NULL);
    gtk_widget_add_controller(S.filterb, GTK_EVENT_CONTROLLER(g));
    gtk_box_append(GTK_BOX(top), cap(S.filterb, mac_tool(G_MORE, MT("More", "Ещё", "Ще"), G_CALLBACK(on_more), NULL), NULL, NULL));
    gtk_box_append(GTK_BOX(S.mid), mac_drag(top));
    S.cats = mac_hbox("ml-cats");
    const Glyph cg[] = {K_PERSON, K_CART, K_CHAT, K_HORN, K_TRAYS};
    const char *cn[] = {MT("Primary", "Основные", "Основні"), MT("Transactions", "Покупки", "Покупки"), MT("Updates", "Обновления", "Оновлення"), MT("Promotions", "Промоакции", "Промоакції"), MT("All Mail", "Все письма", "Усі листи")};
    for (int i = 0; i < 5; i++) {
        GtkWidget *b = gtk_button_new(), *h = mac_hbox(NULL), *l = mac_label(cn[i], NULL, 0);
        gtk_widget_set_halign(h, GTK_ALIGN_CENTER);
        gtk_box_append(GTK_BOX(h), glyph(cg[i], 16)); gtk_box_append(GTK_BOX(h), l);
        gtk_button_set_child(GTK_BUTTON(b), h);
        gtk_widget_set_tooltip_text(b, cn[i]);
        g_object_set_data(G_OBJECT(b), "label", l);
        g_signal_connect(b, "clicked", G_CALLBACK(on_cat), GINT_TO_POINTER(i < 4 ? i : -1));
        gtk_box_append(GTK_BOX(S.cats), S.catb[i] = b);
    }
    gtk_box_append(GTK_BOX(S.mid), S.cats);
    S.rows = g_list_store_new(ml_row_get_type());
    S.sel = gtk_multi_selection_new(G_LIST_MODEL(g_object_ref(S.rows)));
    GtkListItemFactory *f = gtk_signal_list_item_factory_new();
    g_signal_connect(f, "setup", G_CALLBACK(cell_setup), NULL); g_signal_connect(f, "bind", G_CALLBACK(cell_bind), NULL);
    S.list = gtk_list_view_new(GTK_SELECTION_MODEL(S.sel), f);
    g_signal_connect(S.sel, "selection-changed", G_CALLBACK(on_chosen), NULL);
    g_signal_connect(S.list, "activate", G_CALLBACK(on_activate_row), NULL);
    GtkEventController *k = gtk_event_controller_key_new();
    gtk_event_controller_set_propagation_phase(k, GTK_PHASE_CAPTURE);
    g_signal_connect(k, "key-pressed", G_CALLBACK(list_key), NULL);
    gtk_widget_add_controller(S.list, k);
    S.lscroll = gtk_scrolled_window_new();
    gtk_scrolled_window_set_policy(GTK_SCROLLED_WINDOW(S.lscroll), GTK_POLICY_NEVER, GTK_POLICY_AUTOMATIC);
    gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(S.lscroll), S.list);
    g_signal_connect(S.lscroll, "edge-reached", G_CALLBACK(on_edge), NULL);
    gtk_widget_set_vexpand(S.lscroll, TRUE);
    gtk_box_append(GTK_BOX(S.mid), S.lscroll);
    gtk_widget_set_size_request(S.mid, 270, -1);
    gtk_paned_set_start_child(GTK_PANED(split), S.mid);
    gtk_paned_set_resize_start_child(GTK_PANED(split), FALSE); gtk_paned_set_shrink_start_child(GTK_PANED(split), FALSE); gtk_paned_set_shrink_end_child(GTK_PANED(split), FALSE);
    gtk_paned_set_position(GTK_PANED(split), (int)opt("list-w", 389));
    g_signal_connect(split, "notify::position", G_CALLBACK(split_moved), NULL);

    /* the letter */
    GtkWidget *bin = adw_breakpoint_bin_new(), *read = gtk_overlay_new(), *col = mac_vbox(NULL);
    gtk_widget_set_size_request(bin, 440, 300);
    gtk_widget_add_css_class(read, "ml-read");
    S.rd.empty = mac_label("", "ml-none", .5);
    gtk_label_set_justify(GTK_LABEL(S.rd.empty), GTK_JUSTIFY_CENTER);
    gtk_label_set_wrap(GTK_LABEL(S.rd.empty), TRUE);
    gtk_widget_set_vexpand(S.rd.empty, TRUE);
    gtk_box_append(GTK_BOX(col), S.rd.empty);
    gtk_overlay_set_child(GTK_OVERLAY(read), col);
    top = mac_hbox("ml-top");
    gtk_box_append(GTK_BOX(top), circle(TOOL(K_COMPOSE, MT("New Message", "Новое письмо", "Новий лист"), "new-message")));
    S.tools = mac_hbox("ml-tools");
    GtkWidget *j;
    letter_tools(S.tools, S.grp, &j, &S.flagb);
    g_object_set_data(G_OBJECT(S.win), "junk", j);
    S.flagi = gtk_button_get_child(GTK_BUTTON(S.flagb));
    gtk_box_append(GTK_BOX(top), S.tools);
    S.sbox = mac_hbox("ma-capsule");
    gtk_widget_add_css_class(S.sbox, "ml-sbox");
    gtk_widget_set_hexpand(S.sbox, TRUE);
    gtk_box_append(GTK_BOX(S.sbox), mac_glyph(G_SEARCH, 17));
    S.token = gtk_button_new_with_label("");
    gtk_widget_add_css_class(S.token, "ml-token");
    gtk_widget_set_valign(S.token, GTK_ALIGN_CENTER);
    gtk_widget_set_visible(S.token, FALSE);
    g_signal_connect(S.token, "clicked", G_CALLBACK(token_off), NULL);
    gtk_box_append(GTK_BOX(S.sbox), S.token);
    S.search = gtk_text_new();
    gtk_text_set_placeholder_text(GTK_TEXT(S.search), MT("Search", "Поиск", "Пошук"));
    gtk_widget_set_hexpand(S.search, TRUE);
    gtk_box_append(GTK_BOX(S.sbox), S.search);
    g_signal_connect(S.search, "changed", G_CALLBACK(on_search), NULL);
    k = gtk_event_controller_key_new();
    gtk_event_controller_set_propagation_phase(k, GTK_PHASE_CAPTURE);
    g_signal_connect(k, "key-pressed", G_CALLBACK(search_key), NULL);
    gtk_widget_add_controller(S.search, k);
    S.sug = gtk_popover_new();
    gtk_popover_set_autohide(GTK_POPOVER(S.sug), FALSE); gtk_popover_set_has_arrow(GTK_POPOVER(S.sug), FALSE);
    gtk_widget_add_css_class(S.sug, "ml-sugs");
    S.sugl = gtk_list_box_new();
    gtk_widget_set_can_focus(S.sugl, FALSE);
    gtk_popover_set_child(GTK_POPOVER(S.sug), S.sugl);
    gtk_widget_set_parent(S.sug, S.sbox);
    gtk_widget_set_halign(S.sug, GTK_ALIGN_START);
    g_signal_connect(S.sugl, "row-activated", G_CALLBACK(on_sug), NULL);
    k = gtk_event_controller_focus_new();
    g_signal_connect_swapped(k, "leave", G_CALLBACK(gtk_popover_popdown), S.sug);
    gtk_widget_add_controller(S.search, k);
    gtk_box_append(GTK_BOX(top), S.sbox);
    GtkWidget *gap = mac_spacer();
    gtk_box_append(GTK_BOX(top), gap);
    g_object_bind_property(S.sbox, "visible", gap, "visible", G_BINDING_SYNC_CREATE | G_BINDING_INVERT_BOOLEAN);
    S.searchb = circle(tool(K_ALL, MT("Search", "Поиск", "Пошук"), G_CALLBACK(on_click_action), "search-mailboxes"));
    gtk_button_set_child(GTK_BUTTON(gtk_widget_get_first_child(S.searchb)), mac_glyph(G_SEARCH, 20));
    gtk_widget_set_visible(S.searchb, FALSE);
    gtk_box_append(GTK_BOX(top), S.searchb);
    top = mac_drag(top);
    gtk_widget_set_valign(top, GTK_ALIGN_START);
    gtk_overlay_add_overlay(GTK_OVERLAY(read), top);
    FIND = mac_hbox("ma-capsule");
    gtk_widget_add_css_class(FIND, "ml-find");
    gtk_widget_set_halign(FIND, GTK_ALIGN_END); gtk_widget_set_valign(FIND, GTK_ALIGN_START);
    FINDE = gtk_text_new();
    gtk_text_set_placeholder_text(GTK_TEXT(FINDE), MT("Find in message", "Найти в письме", "Знайти в листі"));
    gtk_widget_set_size_request(FINDE, 170, -1);
    g_signal_connect(FINDE, "changed", G_CALLBACK(find_words), NULL);
    k = gtk_event_controller_key_new();
    gtk_event_controller_set_propagation_phase(k, GTK_PHASE_CAPTURE);
    g_signal_connect(k, "key-pressed", G_CALLBACK(find_key), NULL);
    gtk_widget_add_controller(FINDE, k);
    gtk_box_append(GTK_BOX(FIND), FINDE); gtk_box_append(GTK_BOX(FIND), tool(K_DOWN, MT("Next", "Далее", "Далі"), G_CALLBACK(find_next), NULL)); gtk_box_append(GTK_BOX(FIND), mac_tool(G_CLOSE, MT("Done", "Готово", "Готово"), G_CALLBACK(find_close), NULL));
    gtk_widget_set_visible(FIND, FALSE);
    gtk_overlay_add_overlay(GTK_OVERLAY(read), FIND);
    adw_breakpoint_bin_set_child(ADW_BREAKPOINT_BIN(bin), read);
    AdwBreakpoint *bp = adw_breakpoint_new(adw_breakpoint_condition_parse("max-width: 600px"));
    g_signal_connect(bp, "apply", G_CALLBACK(on_narrow), GINT_TO_POINTER(1)); g_signal_connect(bp, "unapply", G_CALLBACK(on_narrow), NULL);
    adw_breakpoint_bin_add_breakpoint(ADW_BREAKPOINT_BIN(bin), bp);
    gtk_paned_set_end_child(GTK_PANED(split), bin);
    gtk_widget_set_hexpand(split, TRUE);
    gtk_box_append(GTK_BOX(S.box), split);
    mac_window_content(S.win, S.box);
    gboolean side = opt("sidebar", 1);
    gtk_widget_set_visible(S.side, side); gtk_widget_set_visible(S.ltraffic, !side); gtk_widget_set_visible(S.ltoggle, !side);
    g_signal_connect(S.win, "map", G_CALLBACK(look_dark), NULL);
    g_signal_connect(S.win, "close-request", G_CALLBACK(on_close), NULL);
    g_signal_connect(adw_style_manager_get_default(), "notify::dark", G_CALLBACK(dark_new), NULL);
    reader_empty(&S.rd, MT("No Message Selected", "Письмо не выбрано", "Лист не вибрано"));
    S.src = src_new(SRC_INBOX, 0, NULL);
}
static void show_window(void) { gtk_widget_set_visible(S.win, TRUE); gtk_window_present(GTK_WINDOW(S.win)); if (!gtk_window_get_focus(GTK_WINDOW(S.win))) gtk_widget_grab_focus(S.list); }
static void on_activate(GtkApplication *app G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    if (S.win) { show_window(); return; }
    if (!db_open()) { g_printerr("mac-mail: %s\n", DB.dir); exit(1); }
    set_load();
    if (!json_object_has_member(DB.set, "smart")) { /* Today is there from the beginning */
        JsonNode *n = json_from_string("{\"name\":\"\",\"all\":true,\"conds\":[{\"f\":\"days\",\"op\":0,\"v\":\"1\"}]}", NULL);
        JsonObject *o = json_node_dup_object(n);
        json_object_set_string_member(o, "name", MT("Today", "Сегодня", "Сьогодні"));
        json_array_add_object_element(opt_list("smart"), o);
        json_node_free(n);
        set_save();
    }
    db_run("UPDATE outbox SET state=2, err=? WHERE state=1", "s", MT("Mail was closed while the message was being sent. Check Sent before you send it again.", "Программа закрылась во время отправки. Проверьте «Отправленные», прежде чем отправлять снова.", "Програма закрилася під час надсилання. Перевірте «Надіслані», перш ніж надсилати знову."));
    rules_build();
    mail_event = on_event; mail_arrived = on_arrived; mail_changed = refresh; mail_sent = sent_put; mail_mailto = comp_mailto;
    build();
    accounts_load();
    follow_up();
    g_timeout_add_seconds(6 * 3600, daily, NULL);
    refresh_now(NULL);
    show_window();
    plan();
    if (!ACC->len) account_sheet();
}
static void on_open(GApplication *app, GFile **f, int n, const char *hint G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    on_activate(GTK_APPLICATION(app), NULL);
    for (int i = 0; i < n; i++) {
        char *uri = g_file_get_uri(f[i]);
        if (g_str_has_prefix(uri, "mailto:")) { char *t = g_strdelimit(g_strdup(uri), "/", ' '); g_free(t); comp_mailto(g_str_has_prefix(uri, "mailto:///") ? uri + 10 : uri); }
        else { char *p = g_file_get_path(f[i]); if (p) { Comp *c = comp_window(C_NEW); comp_show(c, "", FALSE); g_object_set_data_full(G_OBJECT(c->win), "file", p, g_free); } }
        g_free(uri);
    }
}
int main(int argc, char **argv) {
    if (argc > 1 && (!strcmp(argv[1], "--help") || !strcmp(argv[1], "-h"))) { puts("Usage: mac-mail [mailto:address?subject=...]"); return 0; }
    APP = GTK_APPLICATION(adw_application_new("org.macw1y.Mail", G_APPLICATION_HANDLES_OPEN));
    for (gsize i = 0; i < G_N_ELEMENTS(ACTS); i++) {
        GSimpleAction *a = g_simple_action_new(ACTS[i].name, NULL);
        g_signal_connect(a, "activate", G_CALLBACK(on_action), NULL);
        g_action_map_add_action(G_ACTION_MAP(APP), G_ACTION(a));
        if (ACTS[i].accel) { char *n = g_strconcat("app.", ACTS[i].name, NULL); gtk_application_set_accels_for_action(APP, n, (const char *[]){ACTS[i].accel, NULL}); g_free(n); }
        g_object_unref(a);
    }
    const char *const ids[] = {"show-message", "reply-to", "read-one", "trash-one"};
    for (gsize i = 0; i < G_N_ELEMENTS(ids); i++) { GSimpleAction *a = g_simple_action_new(ids[i], G_VARIANT_TYPE_INT64); g_signal_connect(a, "activate", G_CALLBACK(on_action_id), NULL); g_action_map_add_action(G_ACTION_MAP(APP), G_ACTION(a)); g_object_unref(a); }
    g_signal_connect(APP, "activate", G_CALLBACK(on_activate), NULL);
    g_signal_connect(APP, "open", G_CALLBACK(on_open), NULL);
    int r = g_application_run(G_APPLICATION(APP), argc, argv);
    g_object_unref(APP);
    return r;
}
