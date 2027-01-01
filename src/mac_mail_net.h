/* SPDX-License-Identifier: GPL-3.0-or-later */
/* mac_mail_net.h — IMAP and SMTP over GIO. Every account has a thread of its own; the window never waits */
#ifndef MAC_MAIL_NET_H
#define MAC_MAIL_NET_H
#include <gio/gio.h>
#include <gmodule.h>
#include <poll.h>
#include <sys/eventfd.h>
#include <unistd.h>
#include "mac_mail_store.h"

enum { SEC_NONE, SEC_TLS, SEC_STARTTLS };
typedef struct Tok { char kind; /* a atom, s string, l list, n NIL */ char *s; gsize n; GPtrArray *kids; } Tok;
typedef struct {
    GSocketConnection *con; GIOStream *io; GInputStream *in; GOutputStream *out;
    char *buf; gsize at, len, cap;
    int tag;
    char *box; /* selected */
    gboolean uidplus, move, special, idle, xoauth, sasl_ir, keywords;
    gint64 exists, synced; /* how many letters are in the open mailbox, how many there were in Inbox at its last check */
} Conn;
typedef enum { J_SYNC, J_BODY, J_SEARCH, J_OLDER, J_STOP } JobKind;
typedef struct { JobKind kind; gint64 id; char *text; } Job;
typedef struct Account {
    gint64 id;
    char *name, *email, *fullname, *user, *imap_host, *smtp_host, *kind, *goa;
    int imap_port, imap_sec, smtp_port, smtp_sec;
    gboolean enabled;
    GThread *thread;
    GMutex lock; GQueue jobs; int wake;
    gboolean stop, online, busy, auth_failed;
    char *error; /* for the main thread */
    char *pass;
    GCancellable *cancel;
    int refs;
} Account;

/* ---- Told to the window ---- */
typedef enum { E_LIST, E_BOXES, E_BODY, E_STATE, E_NEW, E_SENT, E_SEARCHED } EventKind;
typedef struct { EventKind kind; gint64 account, id; char *text; } Event;
static void (*mail_event)(const Event *e);
static gboolean event_idle(gpointer p) { Event *e = p; if (mail_event) mail_event(e); g_free(e->text); g_free(e); return G_SOURCE_REMOVE; }
static void tell(EventKind k, gint64 account, gint64 id, const char *text) {
    Event *e = g_new0(Event, 1);
    *e = (Event){k, account, id, g_strdup(text)};
    g_idle_add(event_idle, e);
}

/* ---- The line ---- */
static void tok_free(gpointer p) { Tok *t = p; if (!t) return; g_free(t->s); if (t->kids) g_ptr_array_unref(t->kids); g_free(t); }
static void conn_free(Conn *c) {
    if (!c) return;
    if (c->io) { g_io_stream_close(c->io, NULL, NULL); g_object_unref(c->io); }
    if (c->con) g_object_unref(c->con);
    g_free(c->buf); g_free(c->box); g_free(c);
}
static gboolean conn_use(Conn *c, GIOStream *io) {
    c->io = io;
    c->in = g_io_stream_get_input_stream(io);
    c->out = g_io_stream_get_output_stream(io);
    c->at = c->len = 0;
    return TRUE;
}
static gboolean conn_tls(Conn *c, const char *host, GCancellable *x, GError **e) {
    GSocketConnectable *id = g_network_address_new(host, 0);
    GIOStream *t = g_tls_client_connection_new(G_IO_STREAM(c->con), id, e);
    g_object_unref(id);
    if (!t) return FALSE;
    if (!g_tls_connection_handshake(G_TLS_CONNECTION(t), x, e)) { g_object_unref(t); return FALSE; }
    g_object_unref(c->io);
    return conn_use(c, t);
}
static Conn *conn_open(const char *host, int port, int sec, GCancellable *x, GError **e) {
    GSocketClient *k = g_socket_client_new();
    g_socket_client_set_timeout(k, 45);
    Conn *c = g_new0(Conn, 1);
    c->con = g_socket_client_connect_to_host(k, host, (guint16)port, x, e);
    g_object_unref(k);
    if (!c->con) { conn_free(c); return NULL; }
    GSocket *so = g_socket_connection_get_socket(c->con);
    g_socket_set_keepalive(so, TRUE);
    conn_use(c, g_object_ref(G_IO_STREAM(c->con)));
    if (sec == SEC_TLS && !conn_tls(c, host, x, e)) { conn_free(c); return NULL; }
    return c;
}
static gboolean conn_fill(Conn *c, GCancellable *x, GError **e) {
    if (c->at == c->len) c->at = c->len = 0;
    if (c->len + 32768 > c->cap) {
        if (c->at) { memmove(c->buf, c->buf + c->at, c->len - c->at); c->len -= c->at; c->at = 0; }
        if (c->len + 32768 > c->cap) c->buf = g_realloc(c->buf, c->cap = MAX(c->cap * 2, 131072));
    }
    gssize n = g_input_stream_read(c->in, c->buf + c->len, c->cap - c->len, x, e);
    if (n == 0) g_set_error(e, G_IO_ERROR, G_IO_ERROR_CONNECTION_CLOSED, "closed");
    if (n <= 0) return FALSE;
    c->len += (gsize)n;
    return TRUE;
}
static char *conn_line(Conn *c, GCancellable *x, GError **e) {
    gsize from = 0;
    for (;;) {
        char *nl = c->len > c->at + from ? memchr(c->buf + c->at + from, '\n', c->len - c->at - from) : NULL;
        if (nl) {
            gsize n = (gsize)(nl - (c->buf + c->at));
            char *r = g_strndup(c->buf + c->at, n && nl[-1] == '\r' ? n - 1 : n);
            c->at += n + 1;
            return r;
        }
        from = c->len - c->at;
        if (from > 16 * 1024 * 1024) { g_set_error(e, G_IO_ERROR, G_IO_ERROR_INVALID_DATA, "line too long"); return NULL; }
        if (!conn_fill(c, x, e)) return NULL;
    }
}
static gboolean conn_send(Conn *c, const char *d, gssize n, GCancellable *x, GError **e) {
    return g_output_stream_write_all(c->out, d, n < 0 ? strlen(d) : (gsize)n, NULL, x, e) && g_output_stream_flush(c->out, x, e);
}

/* ---- Answers of IMAP ---- */
#define PEEK(ch) G_STMT_START { while (c->at == c->len) if (!conn_fill(c, x, e)) goto fail; ch = c->buf[c->at]; } G_STMT_END
/* The rest of a line with everything in brackets and literals. The end of the line is taken too */
static GPtrArray *imap_toks(Conn *c, gboolean nested, int depth, GCancellable *x, GError **e) {
    GPtrArray *out = g_ptr_array_new_with_free_func(tok_free);
    char ch;
    if (depth > 60) { g_set_error(e, G_IO_ERROR, G_IO_ERROR_INVALID_DATA, "too deep"); goto fail; }
    for (;;) {
        PEEK(ch);
        if (ch == ' ' || ch == '\r') { c->at++; continue; }
        if (ch == '\n') { if (nested) { g_set_error(e, G_IO_ERROR, G_IO_ERROR_INVALID_DATA, "bad answer"); goto fail; } c->at++; return out; }
        if (ch == ')') { c->at++; if (nested) return out; continue; }
        Tok *t = g_new0(Tok, 1);
        g_ptr_array_add(out, t);
        if (ch == '(') {
            c->at++;
            t->kind = 'l';
            t->kids = imap_toks(c, TRUE, depth + 1, x, e);
            if (!t->kids) goto fail;
        } else if (ch == '"') {
            GString *s = g_string_new(NULL);
            c->at++;
            t->kind = 's';
            for (;;) {
                PEEK(ch);
                c->at++;
                if (ch == '"') break;
                if (ch == '\\') { PEEK(ch); c->at++; }
                g_string_append_c(s, ch);
            }
            t->n = s->len; t->s = g_string_free(s, FALSE);
        } else if (ch == '{') {
            char *l = conn_line(c, x, e);
            if (!l) goto fail;
            gsize n = (gsize)g_ascii_strtoull(l + 1, NULL, 10);
            g_free(l);
            if (n > 200u * 1024 * 1024) { g_set_error(e, G_IO_ERROR, G_IO_ERROR_INVALID_DATA, "literal too big"); goto fail; }
            t->kind = 's'; t->n = n; t->s = g_malloc(n + 1); t->s[n] = 0;
            gsize got = 0;
            while (got < n) {
                if (c->at == c->len && !conn_fill(c, x, e)) goto fail;
                gsize k = MIN(n - got, c->len - c->at);
                memcpy(t->s + got, c->buf + c->at, k);
                got += k; c->at += k;
            }
        } else {
            GString *s = g_string_new(NULL);
            int sq = 0;
            t->kind = 'a';
            for (;;) {
                while (c->at == c->len) if (!conn_fill(c, x, e)) { g_string_free(s, TRUE); goto fail; }
                ch = c->buf[c->at];
                if (ch == '\r' || ch == '\n' || (!sq && (ch == ' ' || ch == ')' || ch == '('))) break;
                if (ch == '[') sq++;
                if (ch == ']' && sq) sq--;
                g_string_append_c(s, ch);
                c->at++;
            }
            t->n = s->len; t->s = g_string_free(s, FALSE);
            if (!g_ascii_strcasecmp(t->s, "NIL")) t->kind = 'n';
        }
    }
fail:
    g_ptr_array_unref(out);
    return NULL;
}
#undef PEEK
static const char *tok_s(GPtrArray *l, guint i) { return l && i < l->len && ((Tok *)l->pdata[i])->s && ((Tok *)l->pdata[i])->kind != 'n' ? ((Tok *)l->pdata[i])->s : ""; }
static GPtrArray *tok_l(GPtrArray *l, guint i) { return l && i < l->len ? ((Tok *)l->pdata[i])->kids : NULL; }

typedef void (*ImapRow)(GPtrArray *toks, gpointer d);
/* Sends the command and reads to its end. toks of every "* " row go to cb. TRUE if the server said OK; *text = its words */
static gboolean imap_wait(Conn *c, const char *tag, ImapRow cb, gpointer d, char **text, GCancellable *x, GError **e) {
    for (;;) {
        while (c->len - c->at < 2) if (!conn_fill(c, x, e)) return FALSE;
        if (c->buf[c->at] == '*') {
            c->at++;
            GPtrArray *t = imap_toks(c, FALSE, 0, x, e);
            if (!t) return FALSE;
            if (!g_ascii_strcasecmp(tok_s(t, 1), "EXISTS")) c->exists = g_ascii_strtoll(tok_s(t, 0), NULL, 10);
            if (!g_ascii_strcasecmp(tok_s(t, 1), "EXPUNGE")) c->exists--;
            if (cb) cb(t, d);
            gboolean bye = !g_ascii_strcasecmp(tok_s(t, 0), "BYE");
            g_ptr_array_unref(t);
            if (bye && strcmp(tag, "bye")) { g_set_error(e, G_IO_ERROR, G_IO_ERROR_CONNECTION_CLOSED, "bye"); return FALSE; }
            continue;
        }
        char *l = conn_line(c, x, e);
        if (!l) return FALSE;
        if (*l == '+') { if (text) { g_free(*text); *text = g_strdup(l + 1); } g_free(l); if (!strcmp(tag, "+")) return TRUE; continue; }
        gsize n = strlen(tag);
        if (!strncmp(l, tag, n) && l[n] == ' ') {
            gboolean ok = !g_ascii_strncasecmp(l + n + 1, "OK", 2);
            if (text) { g_free(*text); *text = g_strdup(l + n + 1); }
            if (!ok) g_set_error(e, G_IO_ERROR, G_IO_ERROR_FAILED, "%s", l + n + 1);
            g_free(l);
            return ok;
        }
        if (!strcmp(tag, "+")) { g_set_error(e, G_IO_ERROR, G_IO_ERROR_FAILED, "%s", l); g_free(l); return FALSE; }
        g_free(l);
    }
}
static gboolean imap_cmd(Conn *c, ImapRow cb, gpointer d, char **text, GCancellable *x, GError **e, const char *fmt, ...) G_GNUC_PRINTF(7, 8);
static gboolean imap_cmd(Conn *c, ImapRow cb, gpointer d, char **text, GCancellable *x, GError **e, const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    char *b = g_strdup_vprintf(fmt, ap), tag[16];
    va_end(ap);
    g_snprintf(tag, sizeof tag, "m%d", ++c->tag);
    char *l = g_strdup_printf("%s %s\r\n", tag, b);
    gboolean ok = conn_send(c, l, -1, x, e) && imap_wait(c, tag, cb, d, text, x, e);
    if (g_getenv("MAC_MAIL_TRACE")) g_printerr("%.120s -> %d\n", g_str_has_prefix(b, "LOGIN") || g_str_has_prefix(b, "AUTH") ? "LOGIN" : b, ok);
    g_free(l); g_free(b);
    return ok;
}
static char *imap_quote(const char *s) {
    GString *o = g_string_new("\"");
    for (; *s; s++) { if (*s == '"' || *s == '\\') g_string_append_c(o, '\\'); if (*s != '\r' && *s != '\n') g_string_append_c(o, *s); }
    g_string_append_c(o, '"');
    return g_string_free(o, FALSE);
}
/* Names of mailboxes: modified UTF-7 */
static char *utf7_in(const char *s) {
    GString *o = g_string_new(NULL);
    while (*s) {
        if (*s != '&') { g_string_append_c(o, *s++); continue; }
        const char *e = strchr(++s, '-');
        if (!e) { g_string_append(o, s - 1); break; }
        if (e == s) { g_string_append_c(o, '&'); s = e + 1; continue; }
        GString *b = g_string_new_len(s, e - s);
        for (gsize i = 0; i < b->len; i++) if (b->str[i] == ',') b->str[i] = '/';
        while (b->len % 4) g_string_append_c(b, '=');
        gsize n;
        guchar *d = g_base64_decode(b->str, &n);
        char *u = g_convert((char *)d, (gssize)(n & ~1u), "UTF-8", "UTF-16BE", NULL, NULL, NULL);
        g_string_append(o, u ? u : "?");
        g_free(u); g_free(d); g_string_free(b, TRUE);
        s = e + 1;
    }
    return g_string_free(o, FALSE);
}
static char *utf7_out(const char *s) {
    GString *o = g_string_new(NULL);
    while (*s) {
        if ((guchar)*s < 127) { if (*s == '&') g_string_append(o, "&-"); else g_string_append_c(o, *s); s++; continue; }
        const char *b = s;
        while ((guchar)*s > 126) s++;
        gsize n;
        char *u = g_convert(b, s - b, "UTF-16BE", "UTF-8", NULL, &n, NULL);
        if (!u) continue;
        char *q = g_base64_encode((guchar *)u, n);
        for (char *p = q; *p; p++) { if (*p == '/') *p = ','; if (*p == '=') { *p = 0; break; } }
        g_string_append_printf(o, "&%s-", q);
        g_free(q); g_free(u);
    }
    return g_string_free(o, FALSE);
}

/* ---- Passwords: the system keyring. libsecret is loaded when it is needed ---- */
typedef struct { const char *name; int flags; struct { const char *name; int type; } attributes[32]; int r0; gpointer r1, r2, r3, r4, r5, r6, r7; } SecSchema;
static const SecSchema SEC = {"org.macw1y.Mail", 0, {{"account", 0}, {"what", 0}, {NULL, 0}}, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL};
static gpointer sec_fn(const char *n) {
    static GModule *m = NULL;
    static gsize once = 0;
    if (g_once_init_enter(&once)) { m = g_module_open("libsecret-1.so.0", G_MODULE_BIND_LAZY); g_once_init_leave(&once, 1); }
    gpointer f = NULL;
    if (m) g_module_symbol(m, n, &f);
    return f;
}
static gboolean secret_set(gint64 account, const char *pass, GError **e) {
    char id[24];
    g_snprintf(id, sizeof id, "%ld", (long)account);
    gboolean (*store)(const SecSchema *, const char *, const char *, const char *, GCancellable *, GError **, ...) = sec_fn("secret_password_store_sync");
    if (!store) { g_set_error(e, G_IO_ERROR, G_IO_ERROR_NOT_SUPPORTED, "libsecret"); return FALSE; }
    return store(&SEC, NULL, "macW1Y Mail", pass, NULL, e, "account", id, "what", "password", NULL);
}
static char *secret_get(gint64 account) {
    if (g_getenv("MAC_MAIL_PASSWORD")) return g_strdup(g_getenv("MAC_MAIL_PASSWORD")); /* tests */
    char id[24], *r = NULL;
    g_snprintf(id, sizeof id, "%ld", (long)account);
    char *(*look)(const SecSchema *, GCancellable *, GError **, ...) = sec_fn("secret_password_lookup_sync");
    void (*wipe)(char *) = sec_fn("secret_password_free");
    char *p = look ? look(&SEC, NULL, NULL, "account", id, "what", "password", NULL) : NULL;
    if (p) { r = g_strdup(p); if (wipe) wipe(p); }
    return r;
}
static void secret_forget(gint64 account) {
    char id[24];
    g_snprintf(id, sizeof id, "%ld", (long)account);
    gboolean (*clear)(const SecSchema *, GCancellable *, GError **, ...) = sec_fn("secret_password_clear_sync");
    if (clear) clear(&SEC, NULL, NULL, "account", id, "what", "password", NULL);
}
/* Accounts of System Settings (GNOME Online Accounts): Google and Microsoft sign in there, Mail asks for a token */
static char *goa_secret(const char *path, gboolean smtp, gboolean *token) {
    GDBusConnection *b = g_bus_get_sync(G_BUS_TYPE_SESSION, NULL, NULL);
    if (!b) return NULL;
    char *r = NULL;
    GVariant *v = g_dbus_connection_call_sync(b, "org.gnome.OnlineAccounts", path, "org.gnome.OnlineAccounts.OAuth2Based", "GetAccessToken", NULL, G_VARIANT_TYPE("(si)"), 0, 30000, NULL, NULL);
    *token = v != NULL;
    if (v) { g_variant_get(v, "(si)", &r, NULL); g_variant_unref(v); }
    else if ((v = g_dbus_connection_call_sync(b, "org.gnome.OnlineAccounts", path, "org.gnome.OnlineAccounts.PasswordBased", "GetPassword", g_variant_new("(s)", smtp ? "smtp-password" : "imap-password"), G_VARIANT_TYPE("(s)"), 0, 30000, NULL, NULL))) { g_variant_get(v, "(s)", &r); g_variant_unref(v); }
    g_object_unref(b);
    return r;
}
static char *account_secret(Account *a, gboolean smtp, gboolean *token) {
    *token = FALSE;
    if (a->goa && *a->goa) return goa_secret(a->goa, smtp, token);
    g_mutex_lock(&a->lock);
    if (!a->pass) a->pass = secret_get(a->id);
    char *r = g_strdup(a->pass);
    g_mutex_unlock(&a->lock);
    return r;
}

/* ---- Signing in ---- */
static void caps_row(GPtrArray *t, gpointer d) {
    Conn *c = d;
    gboolean ok = !g_ascii_strcasecmp(tok_s(t, 0), "OK") && g_ascii_strncasecmp(tok_s(t, 1), "[CAPABILITY", 11) == 0;
    if (g_ascii_strcasecmp(tok_s(t, 0), "CAPABILITY") && !ok) return;
    char **l = ok ? g_strsplit_set(tok_s(t, 1), " []", -1) : NULL;
    for (guint i = 1; ok ? l[i - 1] != NULL : i < t->len; i++) {
        const char *k = ok ? l[i - 1] : tok_s(t, i);
        if (!g_ascii_strcasecmp(k, "IDLE")) c->idle = TRUE;
        else if (!g_ascii_strcasecmp(k, "MOVE")) c->move = TRUE;
        else if (!g_ascii_strcasecmp(k, "UIDPLUS")) c->uidplus = TRUE;
        else if (!g_ascii_strcasecmp(k, "SPECIAL-USE")) c->special = TRUE;
        else if (!g_ascii_strcasecmp(k, "AUTH=XOAUTH2")) c->xoauth = TRUE;
        else if (!g_ascii_strcasecmp(k, "SASL-IR")) c->sasl_ir = TRUE;
    }
    g_strfreev(l);
}
static char *xoauth(const char *user, const char *token) {
    char *s = g_strdup_printf("user=%s\001auth=Bearer %s\001\001", user, token), *r = g_base64_encode((guchar *)s, strlen(s));
    g_free(s);
    return r;
}
/* *auth is set when it is the name or password that is wrong */
static Conn *imap_login(Account *a, gboolean *auth, GCancellable *x, GError **e) {
    *auth = FALSE;
    Conn *c = conn_open(a->imap_host, a->imap_port, a->imap_sec, x, e);
    if (!c) return NULL;
    char *l = conn_line(c, x, e);
    gboolean ok = l != NULL && !g_ascii_strncasecmp(l, "* OK", 4), token;
    if (l && !ok) g_set_error(e, G_IO_ERROR, G_IO_ERROR_FAILED, "%s", l);
    g_free(l);
    if (ok && a->imap_sec == SEC_STARTTLS) ok = imap_cmd(c, NULL, NULL, NULL, x, e, "STARTTLS") && conn_tls(c, a->imap_host, x, e);
    if (ok) ok = imap_cmd(c, caps_row, c, NULL, x, e, "CAPABILITY");
    if (ok) {
        char *p = account_secret(a, FALSE, &token);
        if (!p) { *auth = TRUE; ok = FALSE; g_set_error(e, G_IO_ERROR, G_IO_ERROR_PERMISSION_DENIED, "no password"); }
        else if (token) {
            char *b = xoauth(a->user, p);
            ok = imap_cmd(c, caps_row, c, NULL, x, e, "AUTHENTICATE XOAUTH2 %s", b);
            g_free(b);
        } else {
            char *u = imap_quote(a->user), *q = imap_quote(p);
            gboolean ascii = g_str_is_ascii(p);
            if (ascii) ok = imap_cmd(c, caps_row, c, NULL, x, e, "LOGIN %s %s", u, q);
            else { /* other letters may go only through SASL */
                GByteArray *s = g_byte_array_new();
                g_byte_array_append(s, (guchar *)"", 1); g_byte_array_append(s, (guchar *)a->user, (guint)strlen(a->user) + 1); g_byte_array_append(s, (guchar *)p, (guint)strlen(p));
                char *b = g_base64_encode(s->data, s->len), tag[16], *cmd;
                g_snprintf(tag, sizeof tag, "m%d", ++c->tag);
                cmd = g_strdup_printf("%s AUTHENTICATE PLAIN\r\n", tag);
                ok = conn_send(c, cmd, -1, x, e) && imap_wait(c, "+", NULL, NULL, NULL, x, e);
                g_free(cmd);
                cmd = g_strconcat(b, "\r\n", NULL);
                ok = ok && conn_send(c, cmd, -1, x, e) && imap_wait(c, tag, caps_row, c, NULL, x, e);
                g_free(cmd); g_free(b); g_byte_array_unref(s);
            }
            g_free(u); g_free(q);
        }
        if (!ok && p && e && *e && g_error_matches(*e, G_IO_ERROR, G_IO_ERROR_FAILED)) *auth = TRUE;
        g_free(p);
    }
    if (ok) ok = imap_cmd(c, caps_row, c, NULL, x, e, "CAPABILITY");
    if (!ok) { conn_free(c); return NULL; }
    return c;
}

/* ---- Mailboxes ---- */
typedef struct { Account *a; GHashTable *seen; } ListWork;
static const char *guess_role(const char *path, const char *leaf) {
    static const struct { const char *r, *n; } G[] = {{"sent", "sent"}, {"sent", "sent messages"}, {"sent", "sent items"}, {"sent", "sent mail"}, {"sent", "отправленные"}, {"sent", "надіслані"}, {"sent", "відправлені"}, {"drafts", "drafts"}, {"drafts", "черновики"}, {"drafts", "чернетки"},
        {"junk", "junk"}, {"junk", "spam"}, {"junk", "junk e-mail"}, {"junk", "bulk mail"}, {"junk", "спам"}, {"trash", "trash"}, {"trash", "deleted messages"}, {"trash", "deleted items"}, {"trash", "deleted"}, {"trash", "корзина"}, {"trash", "кошик"}, {"trash", "удаленные"}, {"trash", "видалені"},
        {"archive", "archive"}, {"archive", "архив"}, {"archive", "архів"}};
    if (!g_ascii_strcasecmp(path, "INBOX")) return "inbox";
    char *l = g_utf8_strdown(leaf, -1);
    const char *r = "";
    for (gsize i = 0; i < G_N_ELEMENTS(G); i++) if (!strcmp(l, G[i].n)) r = G[i].r;
    g_free(l);
    return r;
}
static void list_row(GPtrArray *t, gpointer d) {
    ListWork *w = d;
    if (g_ascii_strcasecmp(tok_s(t, 0), "LIST") || t->len < 4) return;
    GPtrArray *f = tok_l(t, 1);
    const char *role = NULL, *delim = tok_s(t, 2), *path = tok_s(t, 3);
    gboolean sel = TRUE;
    for (guint i = 0; f && i < f->len; i++) {
        const char *k = tok_s(f, i);
        if (!g_ascii_strcasecmp(k, "\\Noselect") || !g_ascii_strcasecmp(k, "\\NonExistent")) sel = FALSE;
        else if (!g_ascii_strcasecmp(k, "\\Sent")) role = "sent"; else if (!g_ascii_strcasecmp(k, "\\Drafts")) role = "drafts"; else if (!g_ascii_strcasecmp(k, "\\Junk")) role = "junk";
        else if (!g_ascii_strcasecmp(k, "\\Trash")) role = "trash"; else if (!g_ascii_strcasecmp(k, "\\Archive")) role = "archive"; else if (!g_ascii_strcasecmp(k, "\\All")) role = "all";
        else if (!g_ascii_strcasecmp(k, "\\Flagged") || !g_ascii_strcasecmp(k, "\\Important")) role = "virtual"; /* Gmail shows the same messages once more */
    }
    char *u = utf7_in(path);
    const char *leaf = *delim ? strrchr(u, *delim) : NULL;
    leaf = leaf ? leaf + 1 : u;
    char *lf = g_strdup(leaf);
    g_hash_table_add(w->seen, g_strdup(path));
    if (!role) { role = guess_role(path, lf); if (*role && strcmp(role, "inbox") && db_int("SELECT 1 FROM boxes WHERE account=? AND role=? AND path<>?", "iss", w->a->id, role, path)) role = ""; }
    else db_run("UPDATE boxes SET role='' WHERE account=? AND role=? AND path<>?", "iss", w->a->id, role, path); /* the server knows better */
    db_run("INSERT INTO boxes(account,path,name,role,delim,sel) VALUES(?,?,?,?,?,?) ON CONFLICT(account,path) DO UPDATE SET name=excluded.name, role=excluded.role, delim=excluded.delim, sel=excluded.sel", "issssi", w->a->id, path, lf, role, delim, (gint64)sel);
    g_free(lf); g_free(u);
}
static void box_drop(gint64 box) {
    GArray *ids = g_array_new(FALSE, FALSE, sizeof(gint64));
    sqlite3_stmt *q = db_q("SELECT id FROM msgs WHERE box=?", "i", box);
    while (sqlite3_step(q) == SQLITE_ROW) { gint64 v = sqlite3_column_int64(q, 0); g_array_append_val(ids, v); }
    sqlite3_finalize(q);
    db_begin();
    for (guint i = 0; i < ids->len; i++) msg_drop(g_array_index(ids, gint64, i));
    db_end();
    g_array_unref(ids);
}
static gboolean sync_list(Account *a, Conn *c, GError **e) {
    ListWork w = {a, g_hash_table_new_full(g_str_hash, g_str_equal, g_free, NULL)};
    db_begin();
    db_end();
    gboolean ok = imap_cmd(c, list_row, &w, NULL, a->cancel, e, c->special ? "LIST \"\" \"*\" RETURN (SPECIAL-USE)" : "LIST \"\" \"*\"");
    if (!ok && e && *e && g_error_matches(*e, G_IO_ERROR, G_IO_ERROR_FAILED)) { g_clear_error(e); ok = imap_cmd(c, list_row, &w, NULL, a->cancel, e, "LIST \"\" \"*\""); }
    if (ok) {
        GArray *gone = g_array_new(FALSE, FALSE, sizeof(gint64));
        sqlite3_stmt *q = db_q("SELECT id, path FROM boxes WHERE account=?", "i", a->id);
        while (sqlite3_step(q) == SQLITE_ROW) if (!g_hash_table_contains(w.seen, col(q, 1))) { gint64 v = sqlite3_column_int64(q, 0); g_array_append_val(gone, v); }
        sqlite3_finalize(q);
        for (guint i = 0; i < gone->len; i++) { box_drop(g_array_index(gone, gint64, i)); db_run("DELETE FROM boxes WHERE id=?", "i", g_array_index(gone, gint64, i)); }
        g_array_unref(gone);
        tell(E_BOXES, a->id, 0, NULL);
    }
    g_hash_table_unref(w.seen);
    return ok;
}
typedef struct { gint64 validity, next, total, unseen; } BoxState;
static void status_row(GPtrArray *t, gpointer d) {
    BoxState *s = d;
    GPtrArray *l = tok_l(t, 2);
    if (g_ascii_strcasecmp(tok_s(t, 0), "STATUS")) return;
    for (guint i = 0; l && i + 1 < l->len; i += 2) {
        gint64 v = g_ascii_strtoll(tok_s(l, i + 1), NULL, 10);
        const char *k = tok_s(l, i);
        if (!g_ascii_strcasecmp(k, "UIDVALIDITY")) s->validity = v; else if (!g_ascii_strcasecmp(k, "UIDNEXT")) s->next = v;
        else if (!g_ascii_strcasecmp(k, "MESSAGES")) s->total = v; else if (!g_ascii_strcasecmp(k, "UNSEEN")) s->unseen = v;
    }
}
static void select_row(GPtrArray *t, gpointer d) {
    BoxState *s = d;
    const char *k = tok_s(t, 1);
    if (g_ascii_strcasecmp(tok_s(t, 0), "OK")) return;
    if (!g_ascii_strncasecmp(k, "[UIDVALIDITY ", 13)) s->validity = g_ascii_strtoll(k + 13, NULL, 10);
    if (!g_ascii_strncasecmp(k, "[UIDNEXT ", 9)) s->next = g_ascii_strtoll(k + 9, NULL, 10);
}
static gboolean imap_select(Account *a, Conn *c, const char *path, BoxState *s, GError **e) {
    if (c->box && !strcmp(c->box, path) && !s) return TRUE;
    char *q = imap_quote(path);
    BoxState t = {0};
    g_clear_pointer(&c->box, g_free);
    c->exists = 0;
    gboolean ok = imap_cmd(c, select_row, s ? s : &t, NULL, a->cancel, e, "SELECT %s", q);
    if (ok) c->box = g_strdup(path);
    g_free(q);
    return ok;
}

/* ---- Messages ---- */
static int parse_flags(GPtrArray *f, int *color) {
    int r = 0, bits = 0;
    for (guint i = 0; f && i < f->len; i++) {
        const char *k = tok_s(f, i);
        if (!g_ascii_strcasecmp(k, "\\Seen")) r |= MF_SEEN; else if (!g_ascii_strcasecmp(k, "\\Answered")) r |= MF_ANSWERED; else if (!g_ascii_strcasecmp(k, "\\Flagged")) r |= MF_FLAGGED;
        else if (!g_ascii_strcasecmp(k, "\\Deleted")) r |= MF_DELETED; else if (!g_ascii_strcasecmp(k, "\\Draft")) r |= MF_DRAFT; else if (!g_ascii_strcasecmp(k, "$Forwarded") || !g_ascii_strcasecmp(k, "Forwarded")) r |= MF_FORWARDED;
        else if (!g_ascii_strncasecmp(k, "$MailFlagBit", 12) && k[12] >= '0' && k[12] <= '2') bits |= 1 << (k[12] - '0');
    }
    *color = bits; /* as Mail writes them: 0 red, 1 orange, 2 yellow, 3 green, 4 blue, 5 purple, 6 gray */
    return r;
}
typedef struct { Account *a; gint64 box; gboolean fresh; GArray *added; GHashTable *live; gint64 want; char *raw; gsize rawn; gboolean changed; } FetchWork;
static void fetch_row(GPtrArray *t, gpointer d) {
    FetchWork *w = d;
    GPtrArray *l = tok_l(t, 2);
    if (g_ascii_strcasecmp(tok_s(t, 1), "FETCH") || !l) return;
    gint64 uid = 0, size = 0, when = 0;
    int color = 0, flags = 0;
    gboolean att = FALSE, hasflags = FALSE;
    Tok *body = NULL;
    for (guint i = 0; i + 1 < l->len; i += 2) {
        const char *k = tok_s(l, i);
        if (!g_ascii_strcasecmp(k, "UID")) uid = g_ascii_strtoll(tok_s(l, i + 1), NULL, 10);
        else if (!g_ascii_strcasecmp(k, "FLAGS")) { flags = parse_flags(tok_l(l, i + 1), &color); hasflags = TRUE; }
        else if (!g_ascii_strcasecmp(k, "RFC822.SIZE")) size = g_ascii_strtoll(tok_s(l, i + 1), NULL, 10);
        else if (!g_ascii_strcasecmp(k, "INTERNALDATE")) when = mm_date(tok_s(l, i + 1));
        else if (!g_ascii_strncasecmp(k, "BODY[", 5)) body = l->pdata[i + 1];
    }
    if (!uid) return;
    if (w->want) { if (uid == w->want && body && body->s) { g_free(w->raw); w->raw = g_steal_pointer(&body->s); w->rawn = body->n; } return; }
    if (w->live) { /* only the marks */
        g_hash_table_add(w->live, GINT_TO_POINTER((int)uid));
        if (!hasflags) return;
        sqlite3_stmt *q = db_q("SELECT id, flags, color FROM msgs WHERE box=? AND uid=?", "ii", w->box, uid);
        gint64 id = 0; int of = 0, oc = 0;
        if (sqlite3_step(q) == SQLITE_ROW) { id = sqlite3_column_int64(q, 0); of = sqlite3_column_int(q, 1); oc = sqlite3_column_int(q, 2); }
        sqlite3_finalize(q);
        if (id && ((of & ~MF_JUNK) != flags || oc != color)) { db_run("UPDATE msgs SET flags=?, color=? WHERE id=?", "iii", (gint64)(flags | (of & MF_JUNK)), (gint64)color, id); w->changed = TRUE; }
        return;
    }
    if (!body || !body->s) return;
    gint64 id = msg_add(w->a->id, w->box, uid, body->s, body->n, when, size, flags, color, att, w->fresh && !(flags & MF_SEEN));
    w->changed = TRUE;
    if (id > 0 && w->added) g_array_append_val(w->added, id);
}
#define HEADS "UID FLAGS INTERNALDATE RFC822.SIZE BODY.PEEK[HEADER.FIELDS (FROM TO CC BCC REPLY-TO SUBJECT DATE MESSAGE-ID IN-REPLY-TO REFERENCES LIST-UNSUBSCRIBE LIST-ID X-SPAM-FLAG)]"
static void search_row(GPtrArray *t, gpointer d) {
    GArray *a = d;
    if (g_ascii_strcasecmp(tok_s(t, 0), "SEARCH")) return;
    for (guint i = 1; i < t->len; i++) { gint64 v = g_ascii_strtoll(tok_s(t, i), NULL, 10); if (v) g_array_append_val(a, v); }
}
static int cmp_desc(gconstpointer a, gconstpointer b) { gint64 x = *(const gint64 *)a, y = *(const gint64 *)b; return x < y ? 1 : x > y ? -1 : 0; }
static char *uid_set(GArray *u, guint from, guint n) {
    GString *s = g_string_new(NULL);
    for (guint i = from; i < u->len && i < from + n;) { /* ranges, the array goes down */
        gint64 hi = g_array_index(u, gint64, i), lo = hi;
        while (++i < u->len && i < from + n && g_array_index(u, gint64, i) == lo - 1) lo--;
        if (lo == hi) g_string_append_printf(s, "%s%ld", s->len ? "," : "", (long)hi); else g_string_append_printf(s, "%s%ld:%ld", s->len ? "," : "", (long)lo, (long)hi);
    }
    return g_string_free(s, FALSE);
}
static gboolean pump(Account *a, Conn *c, GError **e);

/* ---- Done here at once, on the server when there is a connection ---- */
static void op_add(gint64 account, const char *path, gint64 uid, const char *kind, const char *arg) { db_run("INSERT INTO ops(account,path,uid,kind,arg) VALUES(?,?,?,?,?)", "isiss", account, path, uid, kind, arg); }
/* The same for a letter that is here. One that has just been moved has no number yet: it is found by its Message-ID */
static gint64 op_msg(gint64 account, const char *path, gint64 id, const char *kind, const char *arg) {
    return db_run("INSERT INTO ops(account,path,uid,kind,arg,msg,msgid) SELECT ?,?,uid,?,?,id,msgid FROM msgs WHERE id=?", "isssi", account, path, kind, arg, id);
}
static gboolean do_append(Account *a, Conn *c, const char *path, const char *flags, const char *file, GError **e) {
    char *d = NULL, tag[16], *q = imap_quote(path);
    gsize n;
    if (!g_file_get_contents(file, &d, &n, NULL)) { g_free(q); return TRUE; }
    g_snprintf(tag, sizeof tag, "m%d", ++c->tag);
    char *l = g_strdup_printf("%s APPEND %s (%s) {%zu}\r\n", tag, q, flags, n);
    gboolean ok = conn_send(c, l, -1, a->cancel, e) && imap_wait(c, "+", NULL, NULL, NULL, a->cancel, e) && conn_send(c, d, (gssize)n, a->cancel, e) && conn_send(c, "\r\n", 2, a->cancel, e) && imap_wait(c, tag, NULL, NULL, NULL, a->cancel, e);
    g_free(l); g_free(d); g_free(q);
    return ok;
}
static gboolean flush_ops(Account *a, Conn *c, GError **e) {
    for (;;) {
        sqlite3_stmt *q = db_q("SELECT id, path, uid, kind, arg, msgid FROM ops WHERE account=? ORDER BY id LIMIT 1", "i", a->id);
        if (sqlite3_step(q) != SQLITE_ROW) { sqlite3_finalize(q); return TRUE; }
        gint64 id = sqlite3_column_int64(q, 0), uid = sqlite3_column_int64(q, 2);
        char *path = g_strdup(col(q, 1)), *kind = g_strdup(col(q, 3)), *arg = g_strdup(col(q, 4)), *mid = g_strdup(col(q, 5)), *qa = imap_quote(arg);
        sqlite3_finalize(q);
        GError *err = NULL;
        gboolean ok, single = !uid && *mid;
        if (single) {
            GArray *u = g_array_new(FALSE, FALSE, sizeof(gint64));
            char *qm = imap_quote(mid);
            ok = imap_select(a, c, path, NULL, &err) && imap_cmd(c, search_row, u, NULL, a->cancel, &err, "UID SEARCH HEADER MESSAGE-ID %s", qm);
            g_array_sort(u, cmp_desc);
            if (ok && u->len) uid = g_array_index(u, gint64, 0);
            g_array_unref(u); g_free(qm);
            if (!ok && !g_error_matches(err, G_IO_ERROR, G_IO_ERROR_FAILED)) { g_propagate_error(e, err); g_free(path); g_free(kind); g_free(arg); g_free(mid); g_free(qa); return FALSE; }
            g_clear_error(&err);
        }
        if (!uid && (*kind == '+' || *kind == '-' || !strcmp(kind, "move") || !strcmp(kind, "erase") || !strcmp(kind, "copy"))) { /* it is not there any more */
            db_run("DELETE FROM ops WHERE id=?", "i", id);
            g_free(path); g_free(kind); g_free(arg); g_free(mid); g_free(qa);
            continue;
        }
        GString *u = g_string_new(NULL);
        g_string_append_printf(u, "%ld", (long)uid);
        if (*kind == '+' || *kind == '-' || !strcmp(kind, "move")) { /* neighbours of the same kind go in one command */
            GString *ids = g_string_new(NULL);
            q = db_q("SELECT id, uid, path, kind, arg FROM ops WHERE account=? AND id>? ORDER BY id LIMIT 400", "ii", a->id, id);
            while (!single && sqlite3_step(q) == SQLITE_ROW && !strcmp(col(q, 2), path) && !strcmp(col(q, 3), kind) && !strcmp(col(q, 4), arg) && sqlite3_column_int64(q, 1)) { g_string_append_printf(u, ",%s", col(q, 1)); g_string_append_printf(ids, ",%s", col(q, 0)); }
            sqlite3_finalize(q);
            g_string_prepend(ids, " ");
            g_string_append_printf(ids, "%s%ld", ids->len > 1 ? "," : "", (long)id);
            ids->str[0] = ' '; if (ids->str[1] == ',') ids->str[1] = ' ';
            if (!strcmp(kind, "move")) {
                ok = imap_select(a, c, path, NULL, &err);
                if (ok && c->move) ok = imap_cmd(c, NULL, NULL, NULL, a->cancel, &err, "UID MOVE %s %s", u->str, qa);
                else if (ok) ok = imap_cmd(c, NULL, NULL, NULL, a->cancel, &err, "UID COPY %s %s", u->str, qa) && imap_cmd(c, NULL, NULL, NULL, a->cancel, &err, "UID STORE %s +FLAGS.SILENT (\\Deleted)", u->str)
                    && (c->uidplus ? imap_cmd(c, NULL, NULL, NULL, a->cancel, &err, "UID EXPUNGE %s", u->str) : TRUE);
            } else ok = imap_select(a, c, path, NULL, &err) && imap_cmd(c, NULL, NULL, NULL, a->cancel, &err, "UID STORE %s %cFLAGS.SILENT (%s)", u->str, *kind, arg);
            if (ok || g_error_matches(err, G_IO_ERROR, G_IO_ERROR_FAILED)) { char *s = g_strdup_printf("DELETE FROM ops WHERE id IN (%s)", ids->str + 1); db_run(s, NULL); g_free(s); }
            g_string_free(ids, TRUE);
        } else {
            if (!strcmp(kind, "erase")) ok = imap_select(a, c, path, NULL, &err) && imap_cmd(c, NULL, NULL, NULL, a->cancel, &err, "UID STORE %s +FLAGS.SILENT (\\Deleted)", u->str) && imap_cmd(c, NULL, NULL, NULL, a->cancel, &err, c->uidplus ? "UID EXPUNGE %s" : "EXPUNGE%.0s", u->str);
            else if (!strcmp(kind, "copy")) ok = imap_select(a, c, path, NULL, &err) && imap_cmd(c, NULL, NULL, NULL, a->cancel, &err, "UID COPY %s %s", u->str, qa);
            else if (!strcmp(kind, "create")) ok = imap_cmd(c, NULL, NULL, NULL, a->cancel, &err, "CREATE %s", qa) && sync_list(a, c, &err);
            else if (!strcmp(kind, "delete")) { g_clear_pointer(&c->box, g_free); ok = imap_cmd(c, NULL, NULL, NULL, a->cancel, &err, "SELECT \"INBOX\"") && imap_cmd(c, NULL, NULL, NULL, a->cancel, &err, "DELETE %s", qa) && sync_list(a, c, &err); }
            else if (!strcmp(kind, "rename")) { char *qp = imap_quote(path); ok = imap_cmd(c, NULL, NULL, NULL, a->cancel, &err, "RENAME %s %s", qp, qa) && sync_list(a, c, &err); g_free(qp); }
            else if (g_str_has_prefix(kind, "append")) { ok = do_append(a, c, path, kind + 6, arg, &err); if (ok || g_error_matches(err, G_IO_ERROR, G_IO_ERROR_FAILED)) { if (strstr(arg, "/out/")) g_unlink(arg); } }
            else ok = TRUE;
            if (ok || g_error_matches(err, G_IO_ERROR, G_IO_ERROR_FAILED)) db_run("DELETE FROM ops WHERE id=?", "i", id);
        }
        g_string_free(u, TRUE); g_free(path); g_free(kind); g_free(arg); g_free(mid); g_free(qa);
        if (!ok && err && !g_error_matches(err, G_IO_ERROR, G_IO_ERROR_FAILED)) { g_propagate_error(e, err); return FALSE; }
        if (err) { g_message("mail: the server refused: %s", err->message); g_error_free(err); }
    }
}
static void (*mail_arrived)(gint64 id); /* rules, in the thread of the account */
static gboolean fetch_body(Account *a, Conn *c, gint64 id, GError **e) {
    sqlite3_stmt *q = db_q("SELECT m.uid, m.box, b.path, m.body FROM msgs m JOIN boxes b ON b.id=m.box WHERE m.id=?", "i", id);
    gint64 uid = 0, box = 0;
    char *path = NULL;
    if (sqlite3_step(q) == SQLITE_ROW && !sqlite3_column_int(q, 3)) { uid = sqlite3_column_int64(q, 0); box = sqlite3_column_int64(q, 1); path = g_strdup(col(q, 2)); }
    sqlite3_finalize(q);
    if (!uid) { g_free(path); return TRUE; }
    FetchWork w = {.a = a, .box = box, .want = uid};
    gboolean ok = imap_select(a, c, path, NULL, e) && imap_cmd(c, fetch_row, &w, NULL, a->cancel, e, "UID FETCH %ld (UID BODY.PEEK[])", (long)uid);
    if (w.raw) { msg_body(id, w.raw, w.rawn); tell(E_BODY, a->id, id, NULL); }
    else if (ok) db_run("UPDATE msgs SET body=2 WHERE id=?", "i", id); /* it is gone */
    g_free(w.raw); g_free(path);
    return ok;
}
#define FIRST_LOAD 1000
static gboolean sync_box(Account *a, Conn *c, gint64 box, int more, GError **e) {
    sqlite3_stmt *q = db_q("SELECT path, validity, role, low, sig FROM boxes WHERE id=? AND sel=1", "i", box);
    if (sqlite3_step(q) != SQLITE_ROW) { sqlite3_finalize(q); return TRUE; }
    char *path = g_strdup(col(q, 0)), *role = g_strdup(col(q, 2));
    gint64 validity = sqlite3_column_int64(q, 1), low = sqlite3_column_int64(q, 3);
    sqlite3_finalize(q);
    BoxState s = {0};
    gboolean ok = imap_select(a, c, path, &s, e);
    if (!ok) { g_free(path); g_free(role); if (e && *e && g_error_matches(*e, G_IO_ERROR, G_IO_ERROR_FAILED)) { g_clear_error(e); return TRUE; } return FALSE; }
    if (validity && s.validity && validity != s.validity) { box_drop(box); low = 0; validity = 0; }
    db_run("UPDATE boxes SET validity=? WHERE id=?", "ii", s.validity, box);
    gboolean first = !validity;
    gint64 top = db_int("SELECT max(uid) FROM msgs WHERE box=?", "i", box);
    GArray *all = g_array_new(FALSE, FALSE, sizeof(gint64));
    FetchWork w = {.a = a, .box = box, .live = g_hash_table_new(NULL, NULL)};
    /* marks of what is here, and what has gone */
    gint64 from = db_int("SELECT min(uid) FROM msgs WHERE box=? AND uid>0", "i", box);
    if (c->exists) ok = imap_cmd(c, search_row, all, NULL, a->cancel, e, "UID SEARCH ALL");
    g_array_sort(all, cmp_desc);
    if (ok && from && c->exists) { db_begin(); db_end(); ok = imap_cmd(c, fetch_row, &w, NULL, a->cancel, e, "UID FETCH %ld:* (UID FLAGS)", (long)from); }
    if (ok) {
        for (guint i = 0; i < all->len; i++) g_hash_table_add(w.live, GINT_TO_POINTER((int)g_array_index(all, gint64, i)));
        GArray *gone = g_array_new(FALSE, FALSE, sizeof(gint64));
        q = db_q("SELECT id, uid FROM msgs WHERE box=? AND uid>0", "i", box);
        while (sqlite3_step(q) == SQLITE_ROW) if (!g_hash_table_contains(w.live, GINT_TO_POINTER((int)sqlite3_column_int64(q, 1)))) { gint64 v = sqlite3_column_int64(q, 0); g_array_append_val(gone, v); }
        sqlite3_finalize(q);
        db_begin();
        for (guint i = 0; i < gone->len; i++) msg_drop(g_array_index(gone, gint64, i));
        db_end();
        w.changed |= gone->len > 0;
        g_array_unref(gone);
    }
    g_clear_pointer(&w.live, g_hash_table_unref);
    /* the new ones, from the newest; then older ones up to the limit */
    GArray *todo = g_array_new(FALSE, FALSE, sizeof(gint64)), *added = g_array_new(FALSE, FALSE, sizeof(gint64));
    int older = more ? more : first ? FIRST_LOAD : 0;
    gint64 bottom = low ? low : from ? from : G_MAXINT64;
    for (guint i = 0; i < all->len; i++) {
        gint64 u = g_array_index(all, gint64, i);
        if (u > top && !first) g_array_append_val(todo, u);
        else if (older > 0 && (u < bottom || first)) { g_array_append_val(todo, u); older--; }
    }
    w.added = added;
    w.fresh = !first && !strcmp(role, "inbox");
    for (guint i = 0; ok && i < todo->len; i += 100) {
        char *set = uid_set(todo, i, 100);
        if (i || !more) ok = imap_select(a, c, path, NULL, e);
        if (more || first) w.fresh = FALSE;
        ok = ok && imap_cmd(c, fetch_row, &w, NULL, a->cancel, e, "UID FETCH %s (" HEADS ")", set);
        g_free(set);
        if (ok && todo->len > 100) { gint64 l = g_array_index(todo, gint64, MIN(i + 99, todo->len - 1)); if (!low || l < low) db_run("UPDATE boxes SET low=? WHERE id=?", "ii", l, box); }
        tell(E_LIST, a->id, box, NULL);
        ok = ok && pump(a, c, e);
        if (a->stop) break;
    }
    gboolean fresh = !first && !more && !strcmp(role, "inbox");
    for (guint i = 0; ok && fresh && i < added->len && !a->stop; i++) { /* new letters come whole, so that rules and the notification see them */
        gint64 id = g_array_index(added, gint64, i);
        ok = fetch_body(a, c, id, e);
        if (ok && mail_arrived) mail_arrived(id);
        if (ok && db_int("SELECT fresh FROM msgs WHERE id=?", "i", id)) tell(E_NEW, a->id, id, NULL);
    }
    if (ok) { char *sig = g_strdup_printf("%ld/%ld/%ld/%ld", (long)s.validity, (long)s.next, (long)c->exists, (long)db_int("SELECT count(*) FROM msgs WHERE box=? AND NOT flags & 1", "i", box)); db_run("UPDATE boxes SET sig=? WHERE id=?", "si", sig, box); g_free(sig); }
    if (ok && !strcmp(role, "inbox")) c->synced = all->len;
    if (w.changed) tell(E_LIST, a->id, box, NULL);
    g_array_unref(todo); g_array_unref(added); g_array_unref(all);
    g_free(path); g_free(role);
    return ok;
}
static gboolean sync_all(Account *a, Conn *c, gboolean full, GError **e) {
    if (!flush_ops(a, c, e) || !sync_list(a, c, e)) return FALSE;
    GArray *ids = g_array_new(FALSE, FALSE, sizeof(gint64));
    sqlite3_stmt *q = db_q("SELECT id FROM boxes WHERE account=? AND sel=1 AND role<>'virtual' ORDER BY role<>'inbox', role<>'sent', role<>'drafts', role='', role='all'", "i", a->id);
    while (sqlite3_step(q) == SQLITE_ROW) { gint64 v = sqlite3_column_int64(q, 0); g_array_append_val(ids, v); }
    sqlite3_finalize(q);
    gboolean ok = TRUE;
    for (guint i = 0; ok && i < ids->len && !a->stop; i++) {
        gint64 box = g_array_index(ids, gint64, i);
        if (i && !full) { /* nothing new there: do not even open it */
            char *path = db_text("SELECT path FROM boxes WHERE id=?", "i", box), *sig = db_text("SELECT sig FROM boxes WHERE id=?", "i", box), *p = imap_quote(path ? path : "");
            BoxState s = {0};
            GError *er = NULL;
            ok = imap_cmd(c, status_row, &s, NULL, a->cancel, &er, "STATUS %s (UIDVALIDITY UIDNEXT MESSAGES UNSEEN)", p);
            char *now = g_strdup_printf("%ld/%ld/%ld/%ld", (long)s.validity, (long)s.next, (long)s.total, (long)s.unseen);
            gboolean same = ok && !g_strcmp0(now, sig);
            if (!ok && g_error_matches(er, G_IO_ERROR, G_IO_ERROR_FAILED)) { g_clear_error(&er); ok = TRUE; }
            if (er) g_propagate_error(e, er);
            g_free(now); g_free(path); g_free(sig); g_free(p);
            if (same || !ok) continue;
        }
        ok = sync_box(a, c, box, 0, e) && pump(a, c, e);
    }
    g_array_unref(ids);
    return ok;
}
/* Letters themselves, the newest first, while there is nothing better to do */
static gboolean prefetch(Account *a, Conn *c, GError **e) {
    int keep = (int)opt("prefetch", 1500);
    while (!a->stop) {
        gint64 id = db_int("SELECT id FROM (SELECT m.id, m.body, m.size, m.uid FROM msgs m JOIN boxes b ON b.id=m.box WHERE m.account=? AND b.role NOT IN ('junk','trash') ORDER BY m.date DESC LIMIT ?) WHERE body=0 AND uid>0 AND size<6000000 LIMIT 1", "ii", a->id, (gint64)keep);
        if (!id) return TRUE;
        if (!fetch_body(a, c, id, e) || !pump(a, c, e)) return FALSE;
    }
    return TRUE;
}
static void job_free(gpointer p) { Job *j = p; g_free(j->text); g_free(j); }
static void job_push(Account *a, JobKind k, gint64 id, const char *text, gboolean first) {
    Job *j = g_new0(Job, 1);
    *j = (Job){k, id, g_strdup(text)};
    g_mutex_lock(&a->lock);
    if (first) g_queue_push_head(&a->jobs, j); else g_queue_push_tail(&a->jobs, j);
    g_mutex_unlock(&a->lock);
    guint64 one = 1;
    if (write(a->wake, &one, sizeof one) < 0) { /* the counter is full: it wakes anyway */ }
}
static Job *job_take(Account *a, gboolean quick) {
    g_mutex_lock(&a->lock);
    Job *j = NULL;
    for (GList *l = a->jobs.head; l; l = l->next) if (!quick || ((Job *)l->data)->kind != J_SYNC) { j = l->data; g_queue_delete_link(&a->jobs, l); break; }
    g_mutex_unlock(&a->lock);
    return j;
}
static gboolean run_job(Account *a, Conn *c, Job *j, GError **e) {
    if (j->kind == J_BODY) {
        if (!fetch_body(a, c, j->id, e)) return FALSE;
        tell(E_BODY, a->id, j->id, NULL);
        return TRUE;
    }
    if (j->kind == J_OLDER) return sync_box(a, c, j->id, 500, e);
    if (j->kind == J_SEARCH) { /* what is not here yet */
        GArray *ids = g_array_new(FALSE, FALSE, sizeof(gint64)), *boxes = g_array_new(FALSE, FALSE, sizeof(gint64));
        sqlite3_stmt *q = db_q("SELECT id FROM boxes WHERE account=? AND sel=1 AND role NOT IN ('virtual','junk','trash') AND low>0", "i", a->id);
        while (sqlite3_step(q) == SQLITE_ROW) { gint64 v = sqlite3_column_int64(q, 0); if (!j->id || j->id == v) g_array_append_val(boxes, v); }
        sqlite3_finalize(q);
        gboolean ok = TRUE;
        for (guint i = 0; ok && i < boxes->len; i++) {
            gint64 box = g_array_index(boxes, gint64, i);
            char *path = db_text("SELECT path FROM boxes WHERE id=?", "i", box), *lit = g_strdup_printf("m%d", c->tag + 1), *cmd;
            g_array_set_size(ids, 0);
            ok = imap_select(a, c, path ? path : "", NULL, e);
            g_free(lit); lit = g_strdup_printf("m%d", ++c->tag);
            cmd = g_strdup_printf("%s UID SEARCH CHARSET UTF-8 TEXT {%zu}\r\n", lit, strlen(j->text));
            GError *er = NULL;
            ok = ok && conn_send(c, cmd, -1, a->cancel, &er) && imap_wait(c, "+", NULL, NULL, NULL, a->cancel, &er) && conn_send(c, j->text, -1, a->cancel, &er) && conn_send(c, "\r\n", 2, a->cancel, &er) && imap_wait(c, lit, search_row, ids, NULL, a->cancel, &er);
            if (!ok && g_error_matches(er, G_IO_ERROR, G_IO_ERROR_FAILED)) { g_clear_error(&er); ok = TRUE; }
            if (er) g_propagate_error(e, er);
            GArray *miss = g_array_new(FALSE, FALSE, sizeof(gint64));
            g_array_sort(ids, cmp_desc);
            for (guint k = 0; k < ids->len && miss->len < 200; k++) { gint64 u = g_array_index(ids, gint64, k); if (!db_int("SELECT 1 FROM msgs WHERE box=? AND uid=?", "ii", box, u)) g_array_append_val(miss, u); }
            if (ok && miss->len) {
                FetchWork w = {.a = a, .box = box, .added = g_array_new(FALSE, FALSE, sizeof(gint64))};
                char *set = uid_set(miss, 0, miss->len);
                ok = imap_cmd(c, fetch_row, &w, NULL, a->cancel, e, "UID FETCH %s (" HEADS ")", set);
                for (guint k = 0; ok && k < w.added->len; k++) ok = fetch_body(a, c, g_array_index(w.added, gint64, k), e);
                g_free(set); g_array_unref(w.added);
            }
            g_array_unref(miss); g_free(path); g_free(lit); g_free(cmd);
        }
        g_array_unref(ids); g_array_unref(boxes);
        tell(E_SEARCHED, a->id, 0, j->text);
        return ok;
    }
    return TRUE;
}
/* What the person waits for goes before the rest of the work */
static gboolean pump(Account *a, Conn *c, GError **e) {
    Job *j;
    if (!flush_ops(a, c, e)) return FALSE;
    while (!a->stop && (j = job_take(a, TRUE))) {
        gboolean ok = run_job(a, c, j, e);
        job_free(j);
        if (!ok) return FALSE;
    }
    return TRUE;
}
static void account_state(Account *a, gboolean online, const char *err, gboolean auth) {
    a->online = online; a->auth_failed = auth;
    tell(E_STATE, a->id, auth, err);
}
static void account_unref(Account *a) {
    if (!g_atomic_int_dec_and_test(&a->refs)) return;
    if (a->pass) memset(a->pass, 0, strlen(a->pass));
    g_free(a->name); g_free(a->email); g_free(a->fullname); g_free(a->user); g_free(a->imap_host); g_free(a->smtp_host); g_free(a->kind); g_free(a->goa); g_free(a->pass); g_free(a->error);
    g_queue_clear_full(&a->jobs, job_free);
    g_object_unref(a->cancel);
    close(a->wake);
    g_free(a);
}
/* Waits for mail or for work. FALSE: the connection has been lost */
static gboolean rest(Account *a, Conn *c, GError **e) {
    gint64 left = g_get_monotonic_time() + (c && c->idle ? 25 : MAX(1, opt("check", 5))) * 60 * G_USEC_PER_SEC;
    char tag[16];
    gboolean idle = c && c->idle, news = FALSE, ok = TRUE;
    if (idle) {
        char *l;
        if (!imap_select(a, c, "INBOX", NULL, e) || !imap_cmd(c, NULL, NULL, NULL, a->cancel, e, "NOOP")) return FALSE;
        if (c->exists != c->synced) { c->synced = c->exists; job_push(a, J_SYNC, 0, NULL, FALSE); return TRUE; } /* came while other mailboxes were read */
        g_snprintf(tag, sizeof tag, "m%d", ++c->tag);
        l = g_strdup_printf("%s IDLE\r\n", tag);
        ok = conn_send(c, l, -1, a->cancel, e) && imap_wait(c, "+", NULL, NULL, NULL, a->cancel, e);
        g_free(l);
        if (!ok) return FALSE;
    }
    int fd = c ? g_socket_get_fd(g_socket_connection_get_socket(c->con)) : -1;
    while (!a->stop) {
        if (idle) while (c->at < c->len || g_pollable_input_stream_is_readable(G_POLLABLE_INPUT_STREAM(c->in))) {
            char *l = conn_line(c, a->cancel, e);
            if (!l) return FALSE;
            if (strstr(l, "EXISTS") || strstr(l, "EXPUNGE") || strstr(l, "FETCH")) news = TRUE;
            g_free(l);
        }
        g_mutex_lock(&a->lock);
        gboolean work = !g_queue_is_empty(&a->jobs);
        g_mutex_unlock(&a->lock);
        if (news || work || db_int("SELECT 1 FROM ops WHERE account=?", "i", a->id)) break;
        gint64 ms = (left - g_get_monotonic_time()) / 1000;
        if (ms <= 0) { news = TRUE; break; }
        struct pollfd p[2] = {{a->wake, POLLIN, 0}, {fd, POLLIN, 0}};
        poll(p, idle ? 2 : 1, (int)MIN(ms, G_MAXINT));
        if (p[0].revents) { guint64 v; if (read(a->wake, &v, sizeof v) < 0) break; }
        if (idle && (p[1].revents & (POLLHUP | POLLERR)) && !(p[1].revents & POLLIN)) { g_set_error(e, G_IO_ERROR, G_IO_ERROR_CONNECTION_CLOSED, "closed"); return FALSE; }
    }
    if (idle) ok = conn_send(c, "DONE\r\n", 6, a->cancel, e) && imap_wait(c, tag, NULL, NULL, NULL, a->cancel, e);
    if (news && ok) job_push(a, J_SYNC, 0, NULL, FALSE);
    return ok;
}
static gpointer account_thread(gpointer p) {
    Account *a = p;
    int wait = 5;
    gboolean known = FALSE;
    while (!a->stop) {
        GError *e = NULL;
        gboolean auth;
        a->busy = TRUE;
        tell(E_STATE, a->id, 0, "…");
        Conn *c = imap_login(a, &auth, a->cancel, &e);
        gboolean ok = c != NULL;
        if (ok) {
            wait = 5;
            account_state(a, TRUE, NULL, FALSE);
            ok = sync_all(a, c, !known, &e);
            known |= ok;
            while (ok && !a->stop) {
                ok = pump(a, c, &e) && prefetch(a, c, &e);
                a->busy = FALSE;
                tell(E_STATE, a->id, 0, NULL);
                if (ok) ok = rest(a, c, &e);
                a->busy = TRUE;
                Job *j;
                gboolean sync = FALSE;
                while (ok && !a->stop && (j = job_take(a, FALSE))) { if (j->kind == J_SYNC) sync = TRUE; else ok = run_job(a, c, j, &e); job_free(j); }
                if (ok) ok = flush_ops(a, c, &e);
                if (ok && sync) { tell(E_STATE, a->id, 0, "…"); ok = sync_all(a, c, FALSE, &e); }
            }
        }
        conn_free(c);
        a->busy = FALSE;
        if (a->stop) { g_clear_error(&e); break; }
        if (e) { account_state(a, FALSE, e->message, auth); g_clear_error(&e); }
        gint64 until = g_get_monotonic_time() + (auth ? 3600 : wait) * G_USEC_PER_SEC;
        wait = MIN(wait * 2, 300);
        while (!a->stop) { /* the network came back, or a new password */
            gint64 ms = (until - g_get_monotonic_time()) / 1000;
            struct pollfd q = {a->wake, POLLIN, 0};
            if (ms <= 0) break;
            if (poll(&q, 1, (int)ms) > 0) { guint64 v; if (read(a->wake, &v, sizeof v) < 0) break; if (!auth || a->pass) { g_usleep(300000); break; } }
        }
    }
    account_unref(a);
    return NULL;
}
static Account *account_row(sqlite3_stmt *q) {
    Account *a = g_new0(Account, 1);
#define T(i) g_strdup(col(q, i))
    a->id = sqlite3_column_int64(q, 0); a->name = T(1); a->email = T(2); a->fullname = T(3); a->user = T(4); a->imap_host = T(5); a->imap_port = sqlite3_column_int(q, 6); a->imap_sec = sqlite3_column_int(q, 7);
    a->smtp_host = T(8); a->smtp_port = sqlite3_column_int(q, 9); a->smtp_sec = sqlite3_column_int(q, 10); a->kind = T(11); a->goa = T(12); a->enabled = sqlite3_column_int(q, 13);
#undef T
    g_mutex_init(&a->lock);
    g_queue_init(&a->jobs);
    a->wake = eventfd(0, EFD_CLOEXEC | EFD_NONBLOCK);
    a->cancel = g_cancellable_new();
    a->refs = 1;
    return a;
}
#define ACCOUNT_COLS "id,name,email,fullname,user,imap_host,imap_port,imap_sec,smtp_host,smtp_port,smtp_sec,kind,goa,enabled"
static void account_start(Account *a) {
    if (a->thread || !a->enabled) return;
    a->refs++;
    a->thread = g_thread_new("mail", account_thread, a);
    g_thread_unref(a->thread);
}
static void account_stop(Account *a) { a->stop = TRUE; g_cancellable_cancel(a->cancel); job_push(a, J_STOP, 0, NULL, TRUE); account_unref(a); }

/* ---- Sending ---- */
static int smtp_answer(Conn *c, char **text, GCancellable *x, GError **e) {
    GString *all = g_string_new(NULL);
    int code = 0;
    for (;;) {
        char *l = conn_line(c, x, e);
        if (!l) { g_string_free(all, TRUE); return 0; }
        code = atoi(l);
        gboolean last = strlen(l) < 4 || l[3] != '-';
        g_string_append_printf(all, "%s%s", all->len ? "\n" : "", strlen(l) > 4 ? l + 4 : "");
        g_free(l);
        if (last) break;
    }
    if (text) { g_free(*text); *text = g_string_free(all, FALSE); }
    else {
        g_string_free(all, TRUE);
    }
    return code;
}
static gboolean smtp_cmd(Conn *c, const char *line, int want, char **text, GCancellable *x, GError **e) {
    char *l = g_strconcat(line, "\r\n", NULL), *t = NULL;
    int r = conn_send(c, l, -1, x, e) ? smtp_answer(c, &t, x, e) : 0;
    memset(l, 0, strlen(l));
    g_free(l);
    gboolean ok = r / 100 == want;
    if (r && !ok) g_set_error(e, G_IO_ERROR, r == 535 || r == 534 || r == 530 ? G_IO_ERROR_PERMISSION_DENIED : G_IO_ERROR_FAILED, "%d %s", r, t ? t : "");
    if (text) { g_free(*text); *text = t; } else g_free(t);
    return ok;
}
static Conn *smtp_login(Account *a, GCancellable *x, GError **e) {
    Conn *c = conn_open(a->smtp_host, a->smtp_port, a->smtp_sec, x, e);
    if (!c) return NULL;
    char *cap = NULL;
    const char *host = strrchr(a->email, '@');
    char *hello = g_strdup_printf("EHLO %s", host && host[1] ? "[127.0.0.1]" : "localhost");
    int r = smtp_answer(c, NULL, x, e);
    gboolean ok = r / 100 == 2, token = FALSE;
    if (r && !ok) g_set_error(e, G_IO_ERROR, G_IO_ERROR_FAILED, "%d", r);
    ok = ok && smtp_cmd(c, hello, 2, &cap, x, e);
    if (ok && a->smtp_sec == SEC_STARTTLS) ok = smtp_cmd(c, "STARTTLS", 2, NULL, x, e) && conn_tls(c, a->smtp_host, x, e) && smtp_cmd(c, hello, 2, &cap, x, e);
    if (ok && cap && strstr(cap, "AUTH")) {
        char *p = account_secret(a, TRUE, &token);
        if (!p) { ok = FALSE; g_set_error(e, G_IO_ERROR, G_IO_ERROR_PERMISSION_DENIED, "no password"); }
        else if (token) { char *b = xoauth(a->user, p), *l = g_strdup_printf("AUTH XOAUTH2 %s", b); ok = smtp_cmd(c, l, 2, NULL, x, e); g_free(b); g_free(l); }
        else if (strstr(cap, "PLAIN")) {
            GByteArray *s = g_byte_array_new();
            g_byte_array_append(s, (guchar *)"", 1); g_byte_array_append(s, (guchar *)a->user, (guint)strlen(a->user) + 1); g_byte_array_append(s, (guchar *)p, (guint)strlen(p));
            char *b = g_base64_encode(s->data, s->len), *l = g_strdup_printf("AUTH PLAIN %s", b);
            ok = smtp_cmd(c, l, 2, NULL, x, e);
            g_free(b); g_free(l); g_byte_array_unref(s);
        } else {
            char *u = g_base64_encode((guchar *)a->user, strlen(a->user)), *w = g_base64_encode((guchar *)p, strlen(p));
            ok = smtp_cmd(c, "AUTH LOGIN", 3, NULL, x, e) && smtp_cmd(c, u, 3, NULL, x, e) && smtp_cmd(c, w, 2, NULL, x, e);
            g_free(u); g_free(w);
        }
        g_free(p);
    }
    g_free(cap); g_free(hello);
    if (!ok) { conn_free(c); return NULL; }
    return c;
}
static gboolean smtp_send(Account *a, const char *rcpt, const char *raw, GError **e) {
    Conn *c = smtp_login(a, NULL, e);
    if (!c) return FALSE;
    char *l = g_strdup_printf("MAIL FROM:<%s>", a->email), **r = g_strsplit(rcpt, "\n", -1);
    gboolean ok = smtp_cmd(c, l, 2, NULL, NULL, e);
    g_free(l);
    for (int i = 0; ok && r[i]; i++) if (mm_addr_ok(r[i])) { l = g_strdup_printf("RCPT TO:<%s>", r[i]); ok = smtp_cmd(c, l, 2, NULL, NULL, e); g_free(l); }
    g_strfreev(r);
    ok = ok && smtp_cmd(c, "DATA", 3, NULL, NULL, e);
    if (ok) { /* a dot at the beginning of a line is doubled */
        GString *o = g_string_sized_new(strlen(raw) + 1024);
        for (const char *p = raw; *p;) { const char *n = strchr(p, '\n'); n = n ? n + 1 : p + strlen(p); if (*p == '.') g_string_append_c(o, '.'); g_string_append_len(o, p, n - p); p = n; }
        if (!g_str_has_suffix(o->str, "\r\n")) g_string_append(o, "\r\n");
        g_string_append(o, ".");
        ok = smtp_cmd(c, o->str, 2, NULL, NULL, e);
        g_string_free(o, TRUE);
    }
    if (ok) smtp_cmd(c, "QUIT", 2, NULL, NULL, NULL);
    conn_free(c);
    return ok;
}
typedef struct { Account *a; gint64 id; } SendWork;
static gpointer send_thread(gpointer p) {
    SendWork *w = p;
    Account *a = w->a;
    sqlite3_stmt *q = db_q("SELECT file, rcpt, reply_id, fwd, draft FROM outbox WHERE id=?", "i", w->id);
    char *file = NULL, *rcpt = NULL, *raw = NULL;
    gint64 reply = 0, fwd = 0;
    if (sqlite3_step(q) == SQLITE_ROW) { file = g_strdup(col(q, 0)); rcpt = g_strdup(col(q, 1)); reply = sqlite3_column_int64(q, 2); fwd = sqlite3_column_int(q, 3); }
    sqlite3_finalize(q);
    GError *e = NULL;
    if (file && g_file_get_contents(file, &raw, NULL, &e) && smtp_send(a, rcpt, raw, &e)) {
        char *sent = db_text("SELECT path FROM boxes WHERE account=? AND role='sent'", "i", a->id);
        char **r = g_strsplit(rcpt, "\n", -1);
        for (int i = 0; r[i]; i++) person_seen(r[i], NULL, g_get_real_time() / G_USEC_PER_SEC, TRUE);
        g_strfreev(r);
        if (sent && !strstr(a->smtp_host, "gmail") && !strstr(a->smtp_host, "office365") && !strstr(a->smtp_host, "outlook")) op_add(a->id, sent, 0, "append\\Seen", file); else g_unlink(file);
        g_free(sent);
        db_run("DELETE FROM outbox WHERE id=?", "i", w->id);
        if (reply) {
            char *path = db_text("SELECT b.path FROM msgs m JOIN boxes b ON b.id=m.box WHERE m.id=?", "i", reply);
            db_run("UPDATE msgs SET flags=flags|? WHERE id=?", "ii", (gint64)(fwd ? MF_FORWARDED : MF_ANSWERED), reply);
            if (path) op_msg(db_int("SELECT account FROM msgs WHERE id=?", "i", reply), path, reply, "+", fwd ? "$Forwarded" : "\\Answered");
            g_free(path);
        }
        tell(E_SENT, a->id, w->id, NULL);
        job_push(a, J_SYNC, 0, NULL, FALSE);
    } else {
        db_run("UPDATE outbox SET state=2, err=? WHERE id=?", "si", e ? e->message : "?", w->id);
        tell(E_SENT, a->id, w->id, e ? e->message : "?");
    }
    g_clear_error(&e);
    g_free(file); g_free(rcpt); g_free(raw);
    account_unref(a);
    g_free(w);
    return NULL;
}
static void send_now(Account *a, gint64 id) {
    db_run("UPDATE outbox SET state=1 WHERE id=?", "i", id);
    SendWork *w = g_new(SendWork, 1);
    g_atomic_int_inc(&a->refs);
    *w = (SendWork){a, id};
    g_thread_unref(g_thread_new("mail-send", send_thread, w));
}

/* ---- Servers of an address ---- */
typedef struct { char *imap, *smtp; int iport, isec, sport, ssec; const char *kind; } Servers;
static gboolean servers_known(const char *email, Servers *s) {
    static const struct { const char *d, *kind, *i; int ip, is; const char *s; int sp, ss; } K[] = {
        {"icloud.com me.com mac.com", "icloud", "imap.mail.me.com", 993, SEC_TLS, "smtp.mail.me.com", 587, SEC_STARTTLS}, {"gmail.com googlemail.com", "google", "imap.gmail.com", 993, SEC_TLS, "smtp.gmail.com", 465, SEC_TLS},
        {"outlook.com hotmail.com live.com msn.com", "microsoft", "outlook.office365.com", 993, SEC_TLS, "smtp-mail.outlook.com", 587, SEC_STARTTLS}, {"yahoo.com ymail.com", "yahoo", "imap.mail.yahoo.com", 993, SEC_TLS, "smtp.mail.yahoo.com", 465, SEC_TLS},
        {"aol.com", "aol", "imap.aol.com", 993, SEC_TLS, "smtp.aol.com", 465, SEC_TLS}, {"ukr.net", "ukrnet", "imap.ukr.net", 993, SEC_TLS, "smtp.ukr.net", 465, SEC_TLS}, {"i.ua ua.fm email.ua", "iua", "imap.i.ua", 993, SEC_TLS, "smtp.i.ua", 465, SEC_TLS},
        {"meta.ua", "meta", "imap.meta.ua", 993, SEC_TLS, "smtp.meta.ua", 465, SEC_TLS}, {"fastmail.com fastmail.fm", "fastmail", "imap.fastmail.com", 993, SEC_TLS, "smtp.fastmail.com", 465, SEC_TLS}, {"zoho.com", "zoho", "imap.zoho.com", 993, SEC_TLS, "smtp.zoho.com", 465, SEC_TLS},
        {"gmx.net gmx.de gmx.com", "gmx", "imap.gmx.net", 993, SEC_TLS, "mail.gmx.net", 465, SEC_TLS}, {"yandex.ru yandex.com ya.ru", "yandex", "imap.yandex.com", 993, SEC_TLS, "smtp.yandex.com", 465, SEC_TLS}, {"mail.ru bk.ru inbox.ru list.ru", "mailru", "imap.mail.ru", 993, SEC_TLS, "smtp.mail.ru", 465, SEC_TLS}};
    const char *at = strrchr(email, '@');
    char *d = at ? g_ascii_strdown(at + 1, -1) : g_strdup("");
    gboolean ok = FALSE;
    for (gsize i = 0; i < G_N_ELEMENTS(K) && !ok; i++) {
        char **l = g_strsplit(K[i].d, " ", -1);
        if (*d && g_strv_contains((const char *const *)l, d)) { *s = (Servers){g_strdup(K[i].i), g_strdup(K[i].s), K[i].ip, K[i].is, K[i].sp, K[i].ss, K[i].kind}; ok = TRUE; }
        g_strfreev(l);
    }
    if (!ok) *s = (Servers){g_strdup_printf("imap.%s", d), g_strdup_printf("smtp.%s", d), 993, SEC_TLS, 465, SEC_TLS, "imap"};
    g_free(d);
    return ok;
}
/* Tries to sign in to both servers; in a thread. NULL when all is well */
static char *account_try(Account *a, gboolean *auth) {
    GError *e = NULL;
    char *r = NULL;
    Conn *c = imap_login(a, auth, a->cancel, &e);
    if (c) { conn_free(c); c = smtp_login(a, a->cancel, &e); *auth = e && g_error_matches(e, G_IO_ERROR, G_IO_ERROR_PERMISSION_DENIED); }
    if (c) conn_free(c); else r = g_strdup(e ? e->message : "?");
    g_clear_error(&e);
    return r;
}
#endif
