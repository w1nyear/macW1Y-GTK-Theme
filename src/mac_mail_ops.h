/* SPDX-License-Identifier: GPL-3.0-or-later */
/* mac_mail_ops.h — what is done with letters: lists, moving with undo, rules, junk, reminders */
#ifndef MAC_MAIL_OPS_H
#define MAC_MAIL_OPS_H
#include "mac_mail_net.h"
#include "mac_i18n.h"

static GPtrArray *ACC; /* Account */
static Account *account_of(gint64 id) { for (guint i = 0; ACC && i < ACC->len; i++) if (((Account *)ACC->pdata[i])->id == id) return ACC->pdata[i]; return NULL; }
static const char *my_name(void) { /* GLib says "Unknown" when the system has no full name */
    static char *n;
    const char *r = g_get_real_name();
    if (r && *r && strcmp(r, "Unknown")) return r;
    if (!n) n = db_text("SELECT fullname FROM accounts WHERE fullname<>'' LIMIT 1", NULL);
    return n ? n : "";
}
static gint64 now_s(void) { return g_get_real_time() / G_USEC_PER_SEC; }

/* ---- Lists ---- */
typedef enum { SRC_NONE, SRC_INBOX, SRC_VIP, SRC_FLAG, SRC_REMIND, SRC_DRAFTS, SRC_SENT, SRC_SMART, SRC_BOX, SRC_LATER, SRC_JUNK, SRC_TRASH, SRC_ARCHIVE, SRC_ALL } SrcKind;
typedef struct { SrcKind kind; gint64 id; char *key; } Src; /* id: mailbox, colour + 1, number of the smart mailbox; key: address of a VIP */
static Src *src_new(SrcKind k, gint64 id, const char *key) { Src *s = g_new(Src, 1); *s = (Src){k, id, g_strdup(key ? key : "")}; return s; }
static void src_free(gpointer p) { Src *s = p; if (s) g_free(s->key); g_free(s); }
static gboolean src_same(const Src *a, const Src *b) { return a && b && a->kind == b->kind && a->id == b->id && !strcmp(a->key, b->key); }

static char *sql_quote(const char *s) { char *q = sqlite3_mprintf("%Q", s ? s : ""), *r = g_strdup(q); sqlite3_free(q); return r; }
static char *like(const char *column, const char *v, int how) { /* 0 contains, 1 begins, 2 ends, 3 is */
    char *f = g_utf8_casefold(v, -1);
    GString *e = g_string_new(NULL);
    for (char *p = f; *p; p++) { if (*p == '%' || *p == '_' || *p == '\\') g_string_append_c(e, '\\'); g_string_append_c(e, *p); }
    if (how == 0 || how == 2) g_string_prepend_c(e, '%');
    if (how == 0 || how == 1) g_string_append_c(e, '%');
    char *q = sql_quote(e->str), *r = g_strdup_printf("fold(%s) LIKE %s ESCAPE '\\'", column, q);
    g_free(q); g_free(f); g_string_free(e, TRUE);
    return r;
}
/* Conditions of smart mailboxes and rules: {"f": field, "op": 0..4, "v": value} -> SQL. op 4: does not contain */
static char *cond_one(JsonObject *c) {
    const char *f = json_object_get_string_member_with_default(c, "f", ""), *v = json_object_get_string_member_with_default(c, "v", "");
    int op = (int)json_object_get_int_member_with_default(c, "op", 0);
    char *r = NULL;
    if (!strcmp(f, "from")) { char *a = like("m.fname", v, op % 4), *b = like("m.faddr", v, op % 4); r = g_strdup_printf("(%s OR %s)", a, b); g_free(a); g_free(b); }
    else if (!strcmp(f, "to")) r = like("m.tos", v, op % 4);
    else if (!strcmp(f, "cc")) r = like("m.ccs", v, op % 4);
    else if (!strcmp(f, "any")) { char *a = like("m.tos", v, op % 4), *b = like("m.ccs", v, op % 4); r = g_strdup_printf("(%s OR %s)", a, b); g_free(a); g_free(b); }
    else if (!strcmp(f, "subject")) r = like("m.subject", v, op % 4);
    else if (!strcmp(f, "body")) { char *q = fts_query(v, "body"), *s = sql_quote(q); r = *q ? g_strdup_printf("m.id IN (SELECT rowid FROM fts WHERE fts MATCH %s)", s) : g_strdup("0"); g_free(q); g_free(s); }
    else if (!strcmp(f, "account")) r = g_strdup_printf("m.account=%ld", atol(v));
    else if (!strcmp(f, "box")) r = g_strdup_printf("m.box=%ld", atol(v));
    else if (!strcmp(f, "days")) r = g_strdup_printf("m.date>CAST(strftime('%%s','now','localtime','start of day','utc') AS INT)-%ld", MAX(0, atol(v) - 1) * 86400);
    else if (!strcmp(f, "older")) r = g_strdup_printf("m.date<CAST(strftime('%%s','now') AS INT)-%ld", atol(v) * 86400);
    else if (!strcmp(f, "unread")) r = g_strdup("NOT m.flags & 1");
    else if (!strcmp(f, "read")) r = g_strdup("m.flags & 1");
    else if (!strcmp(f, "flagged")) r = g_strdup("m.flags & 4");
    else if (!strcmp(f, "replied")) r = g_strdup("m.flags & 2");
    else if (!strcmp(f, "att")) r = g_strdup("m.att>0");
    else if (!strcmp(f, "vip")) r = g_strdup("m.faddr IN (SELECT addr FROM vips)");
    else if (!strcmp(f, "known")) r = g_strdup("m.faddr IN (SELECT addr FROM people WHERE sent>0)");
    else if (!strcmp(f, "unknown")) r = g_strdup("m.faddr NOT IN (SELECT addr FROM people WHERE sent>0)");
    else if (!strcmp(f, "junk")) r = g_strdup("m.flags & 64");
    else if (!strcmp(f, "every")) r = g_strdup("1");
    else r = g_strdup("0");
    if (op == 4) { char *n = g_strdup_printf("NOT (%s)", r); g_free(r); r = n; }
    return r;
}
static char *cond_sql(JsonObject *o) {
    JsonArray *l = json_object_has_member(o, "conds") ? json_object_get_array_member(o, "conds") : NULL;
    GString *s = g_string_new("(");
    const char *join = json_object_get_boolean_member_with_default(o, "all", TRUE) ? " AND " : " OR ";
    for (guint i = 0; l && i < json_array_get_length(l); i++) { char *c = cond_one(json_array_get_object_element(l, i)); g_string_append_printf(s, "%s%s", i ? join : "", c); g_free(c); }
    g_string_append(s, s->len > 1 ? ")" : "0)");
    return g_string_free(s, FALSE);
}
/* The part after WHERE; m is the letter, b its mailbox */
static char *src_where(const Src *s) {
    switch (s->kind) {
    case SRC_INBOX: return g_strdup("(b.role='inbox' OR (b.role='sent' AND m.remind<0))");
    case SRC_VIP: { char *q = sql_quote(s->key), *r = *s->key ? g_strdup_printf("m.faddr=%s AND b.role NOT IN ('junk','trash','virtual')", q) : g_strdup("m.faddr IN (SELECT addr FROM vips) AND b.role NOT IN ('junk','trash','virtual')"); g_free(q); return r; }
    case SRC_FLAG: return s->id ? g_strdup_printf("m.flags & 4 AND m.color=%ld AND b.role NOT IN ('trash','virtual')", (long)s->id - 1) : g_strdup("m.flags & 4 AND b.role NOT IN ('trash','virtual')");
    case SRC_REMIND: return g_strdup("m.remind>0");
    case SRC_DRAFTS: return g_strdup("b.role='drafts'");
    case SRC_SENT: return g_strdup("b.role='sent'");
    case SRC_JUNK: return g_strdup("b.role='junk'");
    case SRC_TRASH: return g_strdup("b.role='trash'");
    case SRC_ARCHIVE: return g_strdup("b.role='archive'");
    case SRC_BOX: return g_strdup_printf("m.box=%ld", (long)s->id);
    case SRC_ALL: return g_strdup("b.role NOT IN ('junk','trash','virtual')");
    case SRC_SMART: {
        JsonArray *l = opt_list("smart");
        if (s->id < 0 || s->id >= json_array_get_length(l)) return g_strdup("0");
        JsonObject *o = json_array_get_object_element(l, (guint)s->id);
        char *c = cond_sql(o), *r = g_strdup_printf("%s AND b.role NOT IN ('junk','virtual'%s%s)", c, json_object_get_boolean_member_with_default(o, "trash", FALSE) ? "" : ",'trash'", json_object_get_boolean_member_with_default(o, "sent", FALSE) ? "" : ",'sent'");
        g_free(c);
        return r;
    }
    default: return g_strdup("0");
    }
}
/* The mailbox of an account for a purpose. Archive and Junk are made when the server has none */
static gint64 box_role(gint64 account, const char *role) { return db_int("SELECT id FROM boxes WHERE account=? AND role=?", "is", account, role); }
static gint64 box_need(gint64 account, const char *role) {
    gint64 b = box_role(account, role);
    if (b) return b;
    if (!strcmp(role, "archive") && (b = box_role(account, "all"))) return b;
    const char *n = !strcmp(role, "archive") ? "Archive" : !strcmp(role, "junk") ? "Junk" : !strcmp(role, "drafts") ? "Drafts" : !strcmp(role, "sent") ? "Sent" : NULL;
    if (!n) return 0;
    op_add(account, n, 0, "create", n);
    db_run("INSERT OR IGNORE INTO boxes(account,path,name,role,delim) VALUES(?,?,?,?,'/')", "isss", account, n, n, role);
    return box_role(account, role);
}
static char *box_path(gint64 box) { return db_text("SELECT path FROM boxes WHERE id=?", "i", box); }

/* ---- Undo ---- */
typedef struct { gint64 id, box, uid, op; int flags, color; } Was;
typedef struct { char *name; gboolean marks; GArray *was; } Undo; /* marks: flags were changed, otherwise the place */
static GPtrArray *UNDO;
static void undo_free(gpointer p) { Undo *u = p; g_free(u->name); g_array_unref(u->was); g_free(u); }
static void undo_push(const char *name, gboolean marks, GArray *was) {
    if (!UNDO) UNDO = g_ptr_array_new_with_free_func(undo_free);
    Undo *u = g_new(Undo, 1);
    *u = (Undo){g_strdup(name), marks, was};
    g_ptr_array_add(UNDO, u);
    if (UNDO->len > 50) g_ptr_array_remove_index(UNDO, 0);
}
static void wake(gint64 account) { Account *a = account_of(account); if (a && a->thread) job_push(a, J_STOP, 0, NULL, FALSE); }
static void wake_all(void) { for (guint i = 0; ACC && i < ACC->len; i++) if (((Account *)ACC->pdata[i])->thread) job_push(ACC->pdata[i], J_STOP, 0, NULL, FALSE); }

/* ---- Marks ---- */
static const char *flag_word(int f) { return f == MF_SEEN ? "\\Seen" : f == MF_FLAGGED ? "\\Flagged" : f == MF_ANSWERED ? "\\Answered" : f == MF_FORWARDED ? "$Forwarded" : NULL; }
static void mark_one(gint64 id, int flag, gboolean on) {
    gint64 acc = db_int("SELECT account FROM msgs WHERE id=?", "i", id);
    char *path = db_text("SELECT b.path FROM msgs m JOIN boxes b ON b.id=m.box WHERE m.id=?", "i", id);
    db_run(on ? "UPDATE msgs SET flags=flags|? WHERE id=?" : "UPDATE msgs SET flags=flags&~? WHERE id=?", "ii", (gint64)flag, id);
    if (path && flag_word(flag)) op_msg(acc, path, id, on ? "+" : "-", flag_word(flag));
    g_free(path);
}
static void color_one(gint64 id, int color) { /* 0..6; the flag itself too */
    gint64 acc = db_int("SELECT account FROM msgs WHERE id=?", "i", id);
    char *path = db_text("SELECT b.path FROM msgs m JOIN boxes b ON b.id=m.box WHERE m.id=?", "i", id);
    GString *in = g_string_new("\\Flagged"), *off = g_string_new(NULL);
    for (int i = 0; i < 3; i++) g_string_append_printf(color >> i & 1 ? in : off, "%s$MailFlagBit%d", (color >> i & 1 ? in : off)->len ? " " : "", i);
    db_run("UPDATE msgs SET flags=flags|4, color=? WHERE id=?", "ii", (gint64)color, id);
    if (path) { if (off->len) op_msg(acc, path, id, "-", off->str); op_msg(acc, path, id, "+", in->str); }
    g_string_free(in, TRUE); g_string_free(off, TRUE); g_free(path);
}
static Was was_of(gint64 id) {
    Was w = {id, 0, 0, 0, 0, 0};
    sqlite3_stmt *q = db_q("SELECT box, uid, flags, color FROM msgs WHERE id=?", "i", id);
    if (sqlite3_step(q) == SQLITE_ROW) w = (Was){id, sqlite3_column_int64(q, 0), sqlite3_column_int64(q, 1), 0, sqlite3_column_int(q, 2), sqlite3_column_int(q, 3)};
    sqlite3_finalize(q);
    return w;
}
/* color -1: the mark itself */
static void do_mark(GArray *ids, int flag, gboolean on, int color, const char *name) {
    GArray *was = g_array_new(FALSE, FALSE, sizeof(Was));
    db_begin();
    for (guint i = 0; i < ids->len; i++) {
        Was w = was_of(g_array_index(ids, gint64, i));
        if (!w.box || (color < 0 && !(w.flags & flag) == !on)) continue;
        g_array_append_val(was, w);
        if (color >= 0) color_one(w.id, color); else mark_one(w.id, flag, on);
    }
    db_end();
    if (name && was->len) undo_push(name, TRUE, was); else g_array_unref(was);
    wake_all();
}

/* ---- Moving ---- */
/* Into another mailbox; the server hears about it later. Returns the number of the work for the server */
static gint64 move_one(gint64 id, gint64 box) {
    Was w = was_of(id);
    gint64 acc = db_int("SELECT account FROM msgs WHERE id=?", "i", id), to = db_int("SELECT account FROM boxes WHERE id=?", "i", box), op = 0;
    if (!w.box || w.box == box || !to) return 0;
    char *from = box_path(w.box), *path = box_path(box);
    if (acc == to) {
        char *mid = db_text("SELECT msgid FROM msgs WHERE id=?", "i", id);
        op = op_msg(acc, from, id, "move", path);
        if (mid && *mid) db_run("UPDATE msgs SET box=?, uid=0, remind=0 WHERE id=?", "ii", box, id);
        else msg_drop(id); /* no name to know it by: it comes back from the server */
        g_free(mid);
    } else if (db_int("SELECT body FROM msgs WHERE id=?", "i", id) == 1) { /* to another account: a copy there, the original into the trash here */
        char *f = msg_file(id), *k = g_strdup_printf("append%s", w.flags & MF_SEEN ? "\\Seen" : ""), *dir = g_build_filename(DB.dir, "out", NULL), *u = g_uuid_string_random(), *o = g_strdup_printf("%s/%s", dir, u), *d = NULL;
        gsize n;
        g_mkdir_with_parents(dir, 0700);
        if (g_file_get_contents(f, &d, &n, NULL) && g_file_set_contents(o, d, (gssize)n, NULL)) {
            op_add(to, path, 0, k, o);
            gint64 trash = box_role(acc, "trash");
            char *tp = trash ? box_path(trash) : NULL;
            op_msg(acc, from, id, tp ? "move" : "erase", tp ? tp : "");
            db_run("UPDATE msgs SET box=?, account=?, uid=0, remind=0 WHERE id=?", "iii", box, to, id);
            g_free(tp);
        }
        g_free(f); g_free(k); g_free(dir); g_free(u); g_free(o); g_free(d);
    }
    g_free(from); g_free(path);
    return op;
}
static void erase_one(gint64 id) {
    gint64 acc = db_int("SELECT account FROM msgs WHERE id=?", "i", id);
    char *path = db_text("SELECT b.path FROM msgs m JOIN boxes b ON b.id=m.box WHERE m.id=?", "i", id);
    if (path) op_msg(acc, path, id, "erase", "");
    msg_drop(id);
    g_free(path);
}
static gboolean in_role(gint64 id, const char *role) { return db_int("SELECT 1 FROM msgs m JOIN boxes b ON b.id=m.box WHERE m.id=? AND b.role=?", "is", id, role); }
/* role or box. Letters of every account go to its own mailbox of that role */
static void do_move(GArray *ids, const char *role, gint64 box, const char *name) {
    GArray *was = g_array_new(FALSE, FALSE, sizeof(Was));
    db_begin();
    for (guint i = 0; i < ids->len; i++) {
        Was w = was_of(g_array_index(ids, gint64, i));
        gint64 to = role ? box_need(db_int("SELECT account FROM msgs WHERE id=?", "i", w.id), role) : box;
        if (!w.box || !to || w.box == to) continue;
        w.op = move_one(w.id, to);
        if (w.op) g_array_append_val(was, w);
    }
    db_end();
    if (was->len) undo_push(name, FALSE, was); else g_array_unref(was);
    wake_all();
}
/* The last deed back. NULL when there is none, otherwise the first letter */
static gint64 do_undo(void) {
    if (!UNDO || !UNDO->len) return 0;
    Undo *u = g_ptr_array_steal_index(UNDO, UNDO->len - 1);
    gint64 first = 0;
    db_begin();
    for (guint i = 0; i < u->was->len; i++) {
        Was w = g_array_index(u->was, Was, i);
        if (!db_int("SELECT 1 FROM msgs WHERE id=?", "i", w.id)) continue;
        if (!first) first = w.id;
        if (u->marks) {
            Was n = was_of(w.id);
            if ((n.flags ^ w.flags) & MF_SEEN) mark_one(w.id, MF_SEEN, w.flags & MF_SEEN);
            if (w.flags & MF_FLAGGED) color_one(w.id, w.color); else if (n.flags & MF_FLAGGED) mark_one(w.id, MF_FLAGGED, FALSE);
        } else if (db_int("SELECT 1 FROM ops WHERE id=? AND msg=?", "ii", w.op, w.id)) { /* the server has not heard of it */
            db_run("DELETE FROM ops WHERE id=?", "i", w.op);
            db_run("UPDATE msgs SET box=?, uid=? WHERE id=?", "iii", w.box, w.uid, w.id);
        } else move_one(w.id, w.box);
    }
    db_end();
    undo_free(u);
    wake_all();
    return first;
}
static void junk_mark(gint64 id, gboolean junk) {
    char *a = db_text("SELECT faddr FROM msgs WHERE id=?", "i", id);
    db_run(junk ? "UPDATE msgs SET flags=flags|64 WHERE id=?" : "UPDATE msgs SET flags=flags&~64 WHERE id=?", "i", id);
    if (a && *a) db_run(junk ? "INSERT OR IGNORE INTO junkers VALUES(?)" : "DELETE FROM junkers WHERE addr=?", "s", a);
    g_free(a);
}
static gint64 tonight(void) {
    GDateTime *n = g_date_time_new_now_local(), *t = g_date_time_new_local(g_date_time_get_year(n), g_date_time_get_month(n), g_date_time_get_day_of_month(n), 21, 0, 0);
    gint64 r = g_date_time_to_unix(t);
    g_date_time_unref(n); g_date_time_unref(t);
    return r;
}
static gint64 tomorrow8(void) {
    GDateTime *n = g_date_time_new_now_local(), *d = g_date_time_add_days(n, 1), *t = g_date_time_new_local(g_date_time_get_year(d), g_date_time_get_month(d), g_date_time_get_day_of_month(d), 8, 0, 0);
    gint64 r = g_date_time_to_unix(t);
    g_date_time_unref(n); g_date_time_unref(d); g_date_time_unref(t);
    return r;
}
/* A reminder that is due puts the letter on top of Inbox (remind<0: when it came back). TRUE if something changed */
static gboolean reminders_due(GArray *out) {
    sqlite3_stmt *q = db_q("SELECT id FROM msgs WHERE remind>0 AND remind<=?", "i", now_s());
    while (sqlite3_step(q) == SQLITE_ROW) { gint64 v = sqlite3_column_int64(q, 0); g_array_append_val(out, v); }
    sqlite3_finalize(q);
    for (guint i = 0; i < out->len; i++) db_run("UPDATE msgs SET remind=-remind WHERE id=?", "i", g_array_index(out, gint64, i));
    return out->len > 0;
}
/* A question of mine that nobody has answered for three days */
static void follow_up(void) {
    if (!opt("follow-up", 1)) return;
    db_run("UPDATE msgs SET remind=-CAST(strftime('%s','now') AS INT) WHERE remind=0 AND date<CAST(strftime('%s','now') AS INT)-259200 AND date>CAST(strftime('%s','now') AS INT)-864000"
           " AND box IN (SELECT id FROM boxes WHERE role='sent') AND id IN (SELECT rowid FROM fts WHERE body LIKE '%?%') AND fresh=0"
           " AND NOT EXISTS (SELECT 1 FROM msgs o WHERE o.thread=msgs.thread AND o.date>msgs.date)", NULL);
}

/* ---- Rules: compiled in the window, used by the threads of the accounts ---- */
typedef struct { char *name, *where; JsonArray *acts; gboolean stop; } Rule;
static GPtrArray *RULES;
static GMutex rules_lock;
static void rule_free(gpointer p) { Rule *r = p; g_free(r->name); g_free(r->where); json_array_unref(r->acts); g_free(r); }
static GPtrArray *rules_compile(void) {
    GPtrArray *n = g_ptr_array_new_with_free_func(rule_free);
    JsonArray *l = opt_list("rules");
    for (guint i = 0; i < json_array_get_length(l); i++) {
        JsonObject *o = json_array_get_object_element(l, i);
        if (!json_object_get_boolean_member_with_default(o, "on", TRUE) || !json_object_has_member(o, "acts")) continue;
        Rule *r = g_new0(Rule, 1);
        JsonNode *k = json_node_copy(json_object_get_member(o, "acts")); /* a copy: the window may change the original */
        char *t = json_to_string(k, FALSE);
        json_node_free(k);
        k = json_from_string(t, NULL);
        g_free(t);
        *r = (Rule){g_strdup(json_object_get_string_member_with_default(o, "name", "")), cond_sql(o), json_array_ref(json_node_get_array(k)), json_object_get_boolean_member_with_default(o, "stop", FALSE)};
        json_node_free(k);
        g_ptr_array_add(n, r);
    }
    return n;
}
static void rules_build(void) {
    GPtrArray *n = rules_compile(), *old;
    g_mutex_lock(&rules_lock);
    old = RULES; RULES = n;
    g_mutex_unlock(&rules_lock);
    if (old) g_ptr_array_unref(old);
}
static void rules_apply(gint64 id) {
    g_mutex_lock(&rules_lock);
    for (guint i = 0; RULES && i < RULES->len; i++) {
        Rule *r = RULES->pdata[i];
        char *q = g_strdup_printf("SELECT 1 FROM msgs m JOIN boxes b ON b.id=m.box WHERE m.id=%ld AND %s", (long)id, r->where);
        gboolean hit = db_int(q, NULL) == 1, gone = FALSE;
        g_free(q);
        if (!hit) continue;
        for (guint k = 0; k < json_array_get_length(r->acts) && !gone; k++) {
            JsonObject *a = json_array_get_object_element(r->acts, k);
            const char *w = json_object_get_string_member_with_default(a, "a", ""), *v = json_object_get_string_member_with_default(a, "v", "");
            gint64 acc = db_int("SELECT account FROM msgs WHERE id=?", "i", id);
            if (!strcmp(w, "move")) { if (db_int("SELECT 1 FROM boxes WHERE id=?", "i", (gint64)atol(v))) move_one(id, atol(v)); }
            else if (!strcmp(w, "copy")) { char *from = db_text("SELECT b.path FROM msgs m JOIN boxes b ON b.id=m.box WHERE m.id=?", "i", id), *to = db_text("SELECT path FROM boxes WHERE id=? AND account=?", "ii", (gint64)atol(v), acc); if (from && to) op_msg(acc, from, id, "copy", to); g_free(from); g_free(to); }
            else if (!strcmp(w, "read")) mark_one(id, MF_SEEN, TRUE);
            else if (!strcmp(w, "flag")) color_one(id, CLAMP(atoi(v), 0, 6));
            else if (!strcmp(w, "tint")) db_run("UPDATE msgs SET tint=? WHERE id=?", "si", v, id);
            else if (!strcmp(w, "trash") || !strcmp(w, "junk") || !strcmp(w, "archive")) { gint64 b = box_need(acc, w); if (b) move_one(id, b); }
            else if (!strcmp(w, "quiet")) db_run("UPDATE msgs SET fresh=0 WHERE id=?", "i", id);
            else if (!strcmp(w, "cat")) db_run("UPDATE msgs SET cat=? WHERE id=?", "ii", (gint64)atol(v), id);
            gone = !db_int("SELECT 1 FROM msgs WHERE id=?", "i", id);
        }
        if (r->stop || gone) break;
    }
    g_mutex_unlock(&rules_lock);
}
/* Every new letter of Inbox, in the thread of its account */
static void on_arrived(gint64 id) {
    char *a = db_text("SELECT faddr FROM msgs WHERE id=?", "i", id);
    gint64 acc = db_int("SELECT account FROM msgs WHERE id=?", "i", id);
    gint64 b;
    if (!a) return;
    if (db_int("SELECT 1 FROM blocked WHERE addr=?", "s", a)) {
        db_run("UPDATE msgs SET fresh=0 WHERE id=?", "i", id);
        if (opt("blocked-trash", 0) && (b = box_role(acc, "trash"))) { move_one(id, b); g_free(a); return; }
    }
    gboolean junk = db_int("SELECT flags & 64 FROM msgs WHERE id=?", "i", id) || (db_int("SELECT 1 FROM junkers WHERE addr=?", "s", a) && !db_int("SELECT 1 FROM vips WHERE addr=?", "s", a));
    if (junk && opt("junk", 1)) {
        db_run("UPDATE msgs SET flags=flags|64, fresh=0 WHERE id=?", "i", id);
        if (opt("junk", 1) == 2 && (b = box_need(acc, "junk"))) { move_one(id, b); g_free(a); return; }
    } else if (junk) db_run("UPDATE msgs SET flags=flags&~64 WHERE id=?", "i", id);
    gint64 cat = db_int("SELECT 1+cat FROM catof WHERE addr=?", "s", a);
    if (cat) db_run("UPDATE msgs SET cat=? WHERE id=?", "ii", cat - 1, id);
    if (db_int("SELECT 1 FROM muted WHERE thread=(SELECT thread FROM msgs WHERE id=?)", "i", id)) { /* a muted conversation comes silently */
        db_run("UPDATE msgs SET fresh=0 WHERE id=?", "i", id);
        if (opt("mute-archive", 0) && (b = box_need(acc, "archive"))) { mark_one(id, MF_SEEN, TRUE); move_one(id, b); g_free(a); return; }
    }
    rules_apply(id);
    g_free(a);
}

/* ---- Files of other programs ---- */
static int mbox_write(gint64 box, const char *file) {
    FILE *f = fopen(file, "wb");
    int n = 0;
    if (!f) return -1;
    sqlite3_stmt *q = db_q("SELECT id, faddr, date FROM msgs WHERE box=? AND body=1 ORDER BY date", "i", box);
    while (sqlite3_step(q) == SQLITE_ROW) {
        char *p = msg_file(sqlite3_column_int64(q, 0)), *d = NULL;
        gsize l;
        if (g_file_get_contents(p, &d, &l, NULL)) {
            time_t t = (time_t)sqlite3_column_int64(q, 2);
            struct tm tm;
            char w[64];
            static const char *D[] = {"Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"}, *M[] = {"Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"};
            gmtime_r(&t, &tm);
            g_snprintf(w, sizeof w, "%s %s %2d %02d:%02d:%02d %d", D[tm.tm_wday], M[tm.tm_mon], tm.tm_mday, tm.tm_hour, tm.tm_min, tm.tm_sec, tm.tm_year + 1900);
            fprintf(f, "From %s %s\n", *col(q, 1) ? col(q, 1) : "MAILER-DAEMON", w);
            for (char *b = d, *e = d + l; b < e;) {
                char *nl = memchr(b, '\n', (gsize)(e - b)), *end = nl ? nl : e, *k = b;
                while (k < end && *k == '>') k++;
                if (end - k >= 5 && !strncmp(k, "From ", 5)) fputc('>', f);
                fwrite(b, 1, (gsize)(end - b) - (end > b && end[-1] == '\r'), f);
                fputc('\n', f);
                b = nl ? nl + 1 : e;
            }
            fputc('\n', f);
            n++;
        }
        g_free(p); g_free(d);
    }
    sqlite3_finalize(q);
    if (fclose(f)) return -1;
    return n;
}
/* Letters of an .mbox or .eml go into the mailbox: here at once, to the server later */
static void import_one(gint64 box, GString *m) {
    gint64 acc = db_int("SELECT account FROM boxes WHERE id=?", "i", box);
    char *mid = mm_header(m->str, m->len, "Message-ID");
    if (!mid) { char *id = mm_new_id("import@local"), *h = g_strdup_printf("Message-ID: %s%s%s\r\n", *id == '<' ? "" : "<", id, *id == '<' ? "" : ">"); g_string_prepend(m, h); g_free(id); g_free(h); }
    g_free(mid);
    gint64 id = msg_add(acc, box, 0, m->str, m->len, now_s(), (gint64)m->len, MF_SEEN, 0, FALSE, FALSE);
    if (id <= 0) return;
    msg_body(id, m->str, m->len);
    char *dir = g_build_filename(DB.dir, "out", NULL), *u = g_uuid_string_random(), *o = g_strdup_printf("%s/%s", dir, u), *path = box_path(box);
    g_mkdir_with_parents(dir, 0700);
    if (g_file_set_contents(o, m->str, (gssize)m->len, NULL)) op_add(acc, path, 0, "append\\Seen", o);
    g_free(dir); g_free(u); g_free(o); g_free(path);
}
static int mail_import(gint64 box, const char *file) {
    char *d = NULL;
    gsize l;
    int n = 0;
    if (!g_file_get_contents(file, &d, &l, NULL)) return -1;
    gboolean mbox = l > 5 && !strncmp(d, "From ", 5), blank = TRUE;
    GString *m = g_string_new(NULL);
    db_begin();
    for (char *b = d, *e = d + l; b < e;) {
        char *nl = memchr(b, '\n', (gsize)(e - b)), *end = nl ? nl : e, *k = b;
        gsize w = (gsize)(end - b);
        if (w && b[w - 1] == '\r') w--;
        if (mbox && blank && w > 5 && !strncmp(b, "From ", 5)) { if (m->len) { import_one(box, m); n++; } g_string_truncate(m, 0); }
        else {
            while (mbox && k < end && *k == '>') k++;
            if (mbox && k > b && end - k >= 5 && !strncmp(k, "From ", 5)) { b++; w--; }
            g_string_append_len(m, b, (gssize)w);
            g_string_append(m, "\r\n");
        }
        blank = w == 0;
        b = nl ? nl + 1 : e;
    }
    if (m->len > 4) { import_one(box, m); n++; }
    db_end();
    g_string_free(m, TRUE);
    g_free(d);
    wake(db_int("SELECT account FROM boxes WHERE id=?", "i", box));
    return n;
}
#endif
