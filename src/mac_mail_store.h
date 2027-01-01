/* SPDX-License-Identifier: GPL-3.0-or-later */
/* mac_mail_store.h — messages, mailboxes and settings on the disk (SQLite, the messages themselves are files) */
#ifndef MAC_MAIL_STORE_H
#define MAC_MAIL_STORE_H
#include <glib/gstdio.h>
#include <json-glib/json-glib.h>
#include <sqlite3.h>
#include <stdarg.h>
#include "mac_mail_mime.h"

enum { MF_SEEN = 1, MF_ANSWERED = 2, MF_FLAGGED = 4, MF_DELETED = 8, MF_DRAFT = 16, MF_FORWARDED = 32, MF_JUNK = 64 };
enum { CAT_PRIMARY, CAT_TRANSACTIONS, CAT_UPDATES, CAT_PROMOTIONS };
static struct { sqlite3 *h; GRecMutex lock, setl; char *dir; JsonObject *set; } DB;

static char *mail_dir(void) { return g_build_filename(g_get_user_data_dir(), "mac-mail", NULL); }
/* i: gint64, s: text. The arguments follow the ? of the query */
static sqlite3_stmt *db_prep(const char *sql, const char *fmt, va_list ap) {
    sqlite3_stmt *st = NULL;
    if (sqlite3_prepare_v2(DB.h, sql, -1, &st, NULL) != SQLITE_OK) { g_warning("mail db: %s in %s", sqlite3_errmsg(DB.h), sql); return NULL; }
    for (int i = 1; fmt && *fmt; fmt++, i++) {
        if (*fmt == 'i') sqlite3_bind_int64(st, i, va_arg(ap, gint64));
        else { const char *s = va_arg(ap, const char *); sqlite3_bind_text(st, i, s ? s : "", -1, SQLITE_TRANSIENT); }
    }
    return st;
}
static sqlite3_stmt *db_q(const char *sql, const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    sqlite3_stmt *st = db_prep(sql, fmt, ap);
    va_end(ap);
    return st;
}
static gint64 db_run(const char *sql, const char *fmt, ...) { /* the id of the new row */
    va_list ap;
    va_start(ap, fmt);
    g_rec_mutex_lock(&DB.lock);
    sqlite3_stmt *st = db_prep(sql, fmt, ap);
    va_end(ap);
    if (st && sqlite3_step(st) == SQLITE_ERROR) g_warning("mail db: %s in %s", sqlite3_errmsg(DB.h), sql);
    sqlite3_finalize(st);
    gint64 id = sqlite3_last_insert_rowid(DB.h);
    g_rec_mutex_unlock(&DB.lock);
    return id;
}
static gint64 db_int(const char *sql, const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    sqlite3_stmt *st = db_prep(sql, fmt, ap);
    va_end(ap);
    gint64 r = st && sqlite3_step(st) == SQLITE_ROW ? sqlite3_column_int64(st, 0) : 0;
    sqlite3_finalize(st);
    return r;
}
static char *db_text(const char *sql, const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    sqlite3_stmt *st = db_prep(sql, fmt, ap);
    va_end(ap);
    char *r = st && sqlite3_step(st) == SQLITE_ROW ? g_strdup((const char *)sqlite3_column_text(st, 0)) : NULL;
    sqlite3_finalize(st);
    return r;
}
static const char *col(sqlite3_stmt *s, int i) { const char *t = (const char *)sqlite3_column_text(s, i); return t ? t : ""; }
static void db_begin(void) { g_rec_mutex_lock(&DB.lock); sqlite3_exec(DB.h, "SAVEPOINT m", NULL, NULL, NULL); }
static void db_end(void) { sqlite3_exec(DB.h, "RELEASE m", NULL, NULL, NULL); g_rec_mutex_unlock(&DB.lock); }

/* lower() of SQLite knows only Latin letters */
static void sql_fold(sqlite3_context *c, int n G_GNUC_UNUSED, sqlite3_value **v) {
    const char *t = (const char *)sqlite3_value_text(v[0]);
    if (!t) { sqlite3_result_null(c); return; }
    sqlite3_result_text(c, g_utf8_casefold(t, -1), -1, g_free);
}
static gboolean db_open(void) {
    DB.dir = mail_dir();
    g_mkdir_with_parents(DB.dir, 0700);
    char *f = g_build_filename(DB.dir, "mail.db", NULL);
    int rc = sqlite3_open_v2(f, &DB.h, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX, NULL);
    g_chmod(f, 0600);
    g_free(f);
    if (rc != SQLITE_OK) return FALSE;
    sqlite3_busy_timeout(DB.h, 4000);
    sqlite3_create_function(DB.h, "fold", 1, SQLITE_UTF8 | SQLITE_DETERMINISTIC, NULL, sql_fold, NULL, NULL);
    char *err = NULL;
    sqlite3_exec(DB.h,
        "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA cache_size=-16000;"
        "CREATE TABLE IF NOT EXISTS accounts(id INTEGER PRIMARY KEY, name TEXT, email TEXT, fullname TEXT, user TEXT, imap_host TEXT, imap_port INT, imap_sec INT, smtp_host TEXT, smtp_port INT, smtp_sec INT, kind TEXT, goa TEXT, enabled INT DEFAULT 1, pos INT DEFAULT 0);"
        "CREATE TABLE IF NOT EXISTS boxes(id INTEGER PRIMARY KEY, account INT, path TEXT, name TEXT, role TEXT, delim TEXT, validity INT DEFAULT 0, sig TEXT DEFAULT '', low INT DEFAULT 0, sel INT DEFAULT 1, UNIQUE(account, path));"
        "CREATE TABLE IF NOT EXISTS msgs(id INTEGER PRIMARY KEY, account INT, box INT, uid INT, msgid TEXT, refs TEXT, thread INT, fname TEXT, faddr TEXT, tos TEXT, ccs TEXT, bcc TEXT, reply TEXT, subject TEXT, date INT, size INT, flags INT DEFAULT 0, color INT DEFAULT 0,"
        " preview TEXT DEFAULT '', att INT DEFAULT 0, cat INT DEFAULT 0, unsub TEXT DEFAULT '', body INT DEFAULT 0, remind INT DEFAULT 0, fresh INT DEFAULT 0, tint TEXT DEFAULT '');"
        "CREATE INDEX IF NOT EXISTS m_box ON msgs(box, date DESC); CREATE INDEX IF NOT EXISTS m_uid ON msgs(box, uid); CREATE INDEX IF NOT EXISTS m_thr ON msgs(thread); CREATE INDEX IF NOT EXISTS m_mid ON msgs(msgid);"
        "CREATE INDEX IF NOT EXISTS m_un ON msgs(box) WHERE NOT flags & 1; CREATE INDEX IF NOT EXISTS m_fl ON msgs(color) WHERE flags & 4;"
        "CREATE TABLE IF NOT EXISTS links(msgid TEXT PRIMARY KEY, thread INT) WITHOUT ROWID; CREATE INDEX IF NOT EXISTS l_thr ON links(thread);"
        "CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(who, subject, body, files, tokenize='unicode61 remove_diacritics 0');"
        "CREATE TABLE IF NOT EXISTS ops(id INTEGER PRIMARY KEY, account INT, path TEXT, uid INT, kind TEXT, arg TEXT, msg INT DEFAULT 0, msgid TEXT DEFAULT '');"
        "CREATE TABLE IF NOT EXISTS outbox(id INTEGER PRIMARY KEY, account INT, file TEXT, rcpt TEXT, due INT, state INT DEFAULT 0, err TEXT DEFAULT '', later INT DEFAULT 0, subject TEXT, tos TEXT, reply_id INT DEFAULT 0, fwd INT DEFAULT 0, draft INT DEFAULT 0);"
        "CREATE TABLE IF NOT EXISTS vips(addr TEXT PRIMARY KEY, name TEXT); CREATE TABLE IF NOT EXISTS blocked(addr TEXT PRIMARY KEY); CREATE TABLE IF NOT EXISTS junkers(addr TEXT PRIMARY KEY); CREATE TABLE IF NOT EXISTS catof(addr TEXT PRIMARY KEY, cat INT); CREATE TABLE IF NOT EXISTS muted(thread INTEGER PRIMARY KEY);"
        "CREATE TABLE IF NOT EXISTS people(addr TEXT PRIMARY KEY, name TEXT, used INT, sent INT DEFAULT 0);", NULL, NULL, &err);
    if (err) { g_warning("mail db: %s", err); sqlite3_free(err); return FALSE; }
    return TRUE;
}

/* ---- Settings: settings.json ---- */
static void set_load(void) {
    char *f = g_build_filename(DB.dir, "settings.json", NULL);
    JsonParser *p = json_parser_new();
    if (json_parser_load_from_file(p, f, NULL) && JSON_NODE_HOLDS_OBJECT(json_parser_get_root(p))) DB.set = json_object_ref(json_node_get_object(json_parser_get_root(p)));
    else DB.set = json_object_new();
    g_object_unref(p); g_free(f);
}
static void set_save(void) {
    char *f = g_build_filename(DB.dir, "settings.json", NULL);
    JsonNode *n = json_node_new(JSON_NODE_OBJECT);
    json_node_set_object(n, DB.set);
    char *t = json_to_string(n, TRUE);
    g_file_set_contents_full(f, t, -1, G_FILE_SET_CONTENTS_CONSISTENT, 0600, NULL);
    g_free(t); json_node_free(n); g_free(f);
}
/* opt() is asked by the threads of the accounts too; everything else about the settings belongs to the window */
static gint64 opt(const char *k, gint64 def) { g_rec_mutex_lock(&DB.setl); gint64 r = json_object_get_int_member_with_default(DB.set, k, def); g_rec_mutex_unlock(&DB.setl); return r; }
static const char *opts(const char *k, const char *def) { return json_object_get_string_member_with_default(DB.set, k, def); }
static void opt_set(const char *k, gint64 v) { g_rec_mutex_lock(&DB.setl); json_object_set_int_member(DB.set, k, v); g_rec_mutex_unlock(&DB.setl); set_save(); }
static void opts_set(const char *k, const char *v) { g_rec_mutex_lock(&DB.setl); json_object_set_string_member(DB.set, k, v); g_rec_mutex_unlock(&DB.setl); set_save(); }
static JsonArray *opt_list(const char *k) {
    if (!json_object_has_member(DB.set, k) || !JSON_NODE_HOLDS_ARRAY(json_object_get_member(DB.set, k))) { g_rec_mutex_lock(&DB.setl); json_object_set_array_member(DB.set, k, json_array_new()); g_rec_mutex_unlock(&DB.setl); }
    return json_object_get_array_member(DB.set, k);
}

/* ---- Messages ---- */
static char *msg_file(gint64 id) { char *d = g_strdup_printf("%s/msgs/%ld", DB.dir, (long)(id / 1000)), *f = g_strdup_printf("%s/%ld.eml", d, (long)id); g_free(d); return f; }
static MmMsg *msg_load(gint64 id) {
    char *f = msg_file(id), *d = NULL;
    gsize n;
    MmMsg *m = g_file_get_contents(f, &d, &n, NULL) ? mm_parse(d, n) : NULL;
    g_free(d); g_free(f);
    return m;
}
static void msg_drop(gint64 id) {
    char *f = msg_file(id);
    g_unlink(f);
    g_free(f);
    db_run("DELETE FROM fts WHERE rowid=?", "i", id);
    db_run("DELETE FROM msgs WHERE id=?", "i", id);
}
static gboolean has_word(const char *hay, const char *const *w) { for (; *w; w++) if (strstr(hay, *w)) return TRUE; return FALSE; }
/* The four categories of Mail. Apple sorts on the device by secret rules; these are plain ones */
static int msg_category(const char *addr, const char *subject, const char *text, gboolean list, gboolean known) {
    static const char *const MONEY[] = {"receipt", "invoice", "your order", "order confirm", "order #", "payment", "shipped", "delivery", "delivered", "booking", "reservation", "ticket", "itinerary", "statement", "refund",
        "чек", "рахун", "замовлен", "оплат", "доставк", "посилк", "відправлен", "бронюван", "квит", "накладн", "повернення кошт", "счет", "счёт", "заказ", "посылк", "бронирован", "билет", "возврат средств", "перевод", NULL};
    static const char *const SALE[] = {"% off", "sale", "discount", "deal", "coupon", "promo", "offer", "save up", "free shipping", "limited time", "black friday", "знижк", "розпродаж", "акці", "промокод", "вигідн", "пропозиц", "кешбек", "скидк", "распродаж", "акция", "акции", "выгодн", "предложени", "кэшбек", "кэшбэк", "подарок", "подарунок", NULL};
    static const char *const ROBOT[] = {"noreply", "no-reply", "no_reply", "donotreply", "notification", "notify", "mailer", "news", "info@", "updates", "digest", "alert", "support@", "marketing", "robot", NULL};
    char *s = g_utf8_strdown(subject, -1), *a = g_ascii_strdown(addr, -1), *cut = g_utf8_substring(text, 0, MIN(600, g_utf8_strlen(text, -1))), *t = g_utf8_strdown(cut, -1);
    gboolean robot = has_word(a, ROBOT);
    int c = CAT_PRIMARY;
    if ((list || robot) && !known) c = has_word(s, SALE) ? CAT_PROMOTIONS : has_word(s, MONEY) ? CAT_TRANSACTIONS : list && has_word(t, SALE) ? CAT_PROMOTIONS : CAT_UPDATES;
    g_free(s); g_free(a); g_free(t); g_free(cut);
    return c;
}
static char *one_id(const char *v) { /* the first <...> */
    const char *a = v ? strchr(v, '<') : NULL, *b = a ? strchr(a, '>') : NULL;
    return b ? g_strndup(a + 1, (gsize)(b - a - 1)) : g_strdup("");
}
static char *all_ids(const char *a, const char *b) {
    GString *o = g_string_new(NULL);
    for (int k = 0; k < 2; k++)
        for (const char *p = k ? b : a; p && (p = strchr(p, '<'));) {
            const char *e = strchr(p, '>');
            if (!e) break;
            char *id = g_strndup(p + 1, (gsize)(e - p - 1));
            if (*id && !strpbrk(id, " <") && !strstr(o->str, id)) g_string_append_printf(o, "%s%s", o->len ? " " : "", id);
            g_free(id);
            p = e;
        }
    return g_string_free(o, FALSE);
}
/* Joins the message with its conversation; other conversations that it ties together become one */
static gint64 msg_thread(const char *msgid, const char *refs, gint64 self) {
    char *all = g_strjoin(" ", msgid, refs, NULL), **l = g_strsplit(all, " ", 40);
    gint64 thr = 0;
    for (int i = 0; l[i]; i++) {
        if (!*l[i]) continue;
        gint64 t = db_int("SELECT thread FROM links WHERE msgid=?", "s", l[i]);
        if (t && !thr) thr = t;
        else if (t && t != thr) { db_run("UPDATE msgs SET thread=? WHERE thread=?", "ii", thr, t); db_run("UPDATE links SET thread=? WHERE thread=?", "ii", thr, t); }
    }
    if (!thr) thr = self;
    for (int i = 0; l[i]; i++) if (*l[i]) db_run("INSERT OR REPLACE INTO links VALUES(?,?)", "si", l[i], thr);
    g_strfreev(l); g_free(all);
    return thr;
}
static void person_seen(const char *addr, const char *name, gint64 when, gboolean sent) {
    if (!mm_addr_ok(addr)) return;
    char *a = g_ascii_strdown(addr, -1);
    db_run("INSERT INTO people VALUES(?,?,?,?) ON CONFLICT(addr) DO UPDATE SET name=CASE WHEN excluded.name<>'' THEN excluded.name ELSE name END, used=max(used,excluded.used), sent=sent+excluded.sent", "ssii", a, name ? name : "", when, (gint64)sent);
    g_free(a);
}
/* A message by its header. An own copy that waits for its number on the server gets it */
static gint64 msg_add(gint64 account, gint64 box, gint64 uid, const char *h, gsize n, gint64 when, gint64 size, int flags, int color, gboolean att, gboolean fresh) {
    char *mid = mm_header(h, n, "Message-ID"), *id = one_id(mid);
    db_begin();
    gint64 row = uid ? db_int("SELECT id FROM msgs WHERE box=? AND uid=?", "ii", box, uid) : 0;
    if (!row && uid && *id) row = db_int("SELECT id FROM msgs WHERE box=? AND uid=0 AND msgid=?", "is", box, id);
    if (row) {
        db_run("UPDATE msgs SET uid=?, flags=?, color=? WHERE id=?", "iiii", uid, (gint64)flags, (gint64)color, row);
        db_end();
        g_free(mid); g_free(id);
        return -row;
    }
    char *irt = mm_header(h, n, "In-Reply-To"), *rf = mm_header(h, n, "References"), *refs = all_ids(rf, irt), *from = mm_header(h, n, "From"), *to = mm_header(h, n, "To"), *cc = mm_header(h, n, "Cc"), *bcc = mm_header(h, n, "Bcc"),
        *rt = mm_header(h, n, "Reply-To"), *subj = mm_text_header(h, n, "Subject"), *dt = mm_header(h, n, "Date"), *un = mm_header(h, n, "List-Unsubscribe"), *li = mm_header(h, n, "List-Id"), *spam = mm_header(h, n, "X-Spam-Flag"), *w;
    GPtrArray *fa = mm_addrs(from);
    MmAddr *f = fa->len ? fa->pdata[0] : NULL;
    const char *addr = f ? f->addr : "", *name = f ? f->name : "";
    char *low = g_ascii_strdown(addr, -1);
    gint64 date = mm_date(dt);
    if (!date) date = when;
    if (when && date > when + 86400) date = when; /* a clock from the future does not stay on top */
    if (spam && !g_ascii_strncasecmp(spam, "yes", 3)) flags |= MF_JUNK;
    gboolean known = db_int("SELECT sent FROM people WHERE addr=?", "s", low) > 0 || db_int("SELECT 1 FROM vips WHERE addr=?", "s", low);
    int cat = msg_category(addr, subj, "", un != NULL || li != NULL, known);
#define W(x) (w = mm_words(x), x ? g_free(x) : (void)0, x = w)
    W(to); W(cc); W(bcc); W(rt);
#undef W
    row = db_run("INSERT INTO msgs(account,box,uid,msgid,refs,fname,faddr,tos,ccs,bcc,reply,subject,date,size,flags,color,att,cat,unsub,fresh) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", "iiisssssssssiiiiiisi",
        account, box, uid, id, refs, name, low, to, cc, bcc, rt, subj, date, size, (gint64)flags, (gint64)color, (gint64)att, (gint64)cat, un ? un : li ? "list" : "", (gint64)fresh);
    db_run("UPDATE msgs SET thread=? WHERE id=?", "ii", msg_thread(id, refs, row), row);
    char *who = g_strjoin(" ", name, low, to, cc, NULL);
    db_run("INSERT INTO fts(rowid,who,subject,body,files) VALUES(?,?,?,'','')", "iss", row, who, subj);
    if (!un && !li) person_seen(low, name, date, FALSE);
    db_end();
    g_ptr_array_unref(fa);
    g_free(mid); g_free(id); g_free(irt); g_free(rf); g_free(refs); g_free(from); g_free(to); g_free(cc); g_free(bcc); g_free(rt); g_free(subj); g_free(dt); g_free(un); g_free(li); g_free(spam); g_free(low); g_free(who);
    return row;
}
static void msg_body(gint64 id, const char *raw, gsize n) {
    char *f = msg_file(id), *d = g_path_get_dirname(f);
    g_mkdir_with_parents(d, 0700);
    if (!g_file_set_contents_full(f, raw, (gssize)n, G_FILE_SET_CONTENTS_CONSISTENT, 0600, NULL)) { g_free(f); g_free(d); return; }
    MmMsg *m = mm_parse(raw, n);
    char *t = mm_plain(m), *p = mm_preview(t);
    GString *files = g_string_new(NULL);
    int att = 0;
    for (guint i = 0; i < m->all->len; i++) {
        MmPart *k = m->all->pdata[i];
        if (!mm_is_file(k) || (k->cid && k->disp && !strcmp(k->disp, "inline") && !k->name)) continue;
        att++;
        if (k->name) g_string_append_printf(files, "%s ", k->name);
    }
    if (strlen(t) > 200000) *g_utf8_find_prev_char(t, t + 200000) = 0;
    db_begin();
    db_run("UPDATE msgs SET body=1, preview=?, att=? WHERE id=?", "sii", p, (gint64)att, id);
    db_run("UPDATE fts SET body=?, files=? WHERE rowid=?", "ssi", t, files->str, id);
    sqlite3_stmt *q = db_q("SELECT faddr, subject, unsub, cat FROM msgs WHERE id=?", "i", id);
    int cat = -1;
    if (sqlite3_step(q) == SQLITE_ROW && sqlite3_column_int(q, 3) == CAT_UPDATES) cat = msg_category(col(q, 0), col(q, 1), t, *col(q, 2) != 0, FALSE);
    sqlite3_finalize(q);
    if (cat >= 0) db_run("UPDATE msgs SET cat=? WHERE id=?", "ii", (gint64)cat, id);
    db_end();
    g_string_free(files, TRUE);
    g_free(t); g_free(p); g_free(f); g_free(d);
    mm_free(m);
}

/* What was typed into the search field -> a query of FTS5: every word, from its beginning */
static char *fts_query(const char *t, const char *column) {
    GString *o = g_string_new(NULL);
    char *low = g_utf8_strdown(t, -1);
    for (const char *p = low; *p;) {
        while (*p && !g_unichar_isalnum(g_utf8_get_char(p))) p = g_utf8_next_char(p);
        const char *b = p;
        while (*p && g_unichar_isalnum(g_utf8_get_char(p))) p = g_utf8_next_char(p);
        if (p > b) g_string_append_printf(o, "%s%s%s\"%.*s\"*", o->len ? " AND " : "", column ? column : "", column ? ":" : "", (int)(p - b), b);
    }
    g_free(low);
    return g_string_free(o, FALSE);
}
#endif
