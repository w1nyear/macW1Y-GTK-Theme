/* SPDX-License-Identifier: GPL-3.0-or-later */
/* mac_mail_mime.h — reading and writing of internet messages (RFC 5322, 2045-2047, 2231) */
#ifndef MAC_MAIL_MIME_H
#define MAC_MAIL_MIME_H
#include <gio/gio.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>

typedef struct { char *name, *addr; } MmAddr;
typedef struct MmPart {
    char *type, *charset, *name, *cid, *disp, *enc; /* type: "text/html", all lower case */
    const char *body; /* into the message */
    gsize len;
    GPtrArray *kids;
    int idx;
} MmPart;
typedef struct { char *raw; gsize len; gsize head; MmPart *root; GPtrArray *all; } MmMsg;

static void mm_addr_free(gpointer p) { MmAddr *a = p; if (!a) return; g_free(a->name); g_free(a->addr); g_free(a); }
static void mm_part_free(gpointer p) {
    MmPart *m = p;
    if (!m) return;
    g_free(m->type); g_free(m->charset); g_free(m->name); g_free(m->cid); g_free(m->disp); g_free(m->enc);
    if (m->kids) g_ptr_array_unref(m->kids);
    g_free(m);
}
static void mm_free(MmMsg *m) {
    if (!m) return;
    g_ptr_array_unref(m->all);
    mm_part_free(m->root);
    g_free(m->raw); g_free(m);
}

/* Bytes in any charset -> valid UTF-8 */
static char *mm_utf8(const char *s, gssize n, const char *cs) {
    if (n < 0) n = (gssize)strlen(s);
    if (cs && *cs && g_ascii_strcasecmp(cs, "utf-8") && g_ascii_strcasecmp(cs, "us-ascii") && g_ascii_strcasecmp(cs, "utf8")) {
        const char *real = !g_ascii_strcasecmp(cs, "iso-8859-1") ? "windows-1252" : !g_ascii_strcasecmp(cs, "gb2312") ? "gb18030" : !g_ascii_strcasecmp(cs, "ks_c_5601-1987") ? "cp949" : cs;
        char *r = g_convert_with_fallback(s, n, "UTF-8", real, "\xef\xbf\xbd", NULL, NULL, NULL);
        if (r) return r;
    }
    if (g_utf8_validate(s, n, NULL)) return g_strndup(s, (gsize)n);
    char *r = !cs || !*cs || !g_ascii_strcasecmp(cs, "us-ascii") ? g_convert(s, n, "UTF-8", "windows-1251", NULL, NULL, NULL) : NULL;
    return r ? r : g_utf8_make_valid(s, n);
}
static int mm_hex(int c) { return g_ascii_isxdigit(c) ? g_ascii_xdigit_value((char)c) : -1; }
static GByteArray *mm_qp(const char *s, gsize n, gboolean word) {
    GByteArray *o = g_byte_array_sized_new((guint)n);
    for (gsize i = 0; i < n; i++) {
        guint8 c = (guint8)s[i];
        if (word && c == '_') c = ' ';
        else if (c == '=') {
            if (i + 2 < n && mm_hex(s[i + 1]) >= 0 && mm_hex(s[i + 2]) >= 0) { c = (guint8)(mm_hex(s[i + 1]) * 16 + mm_hex(s[i + 2])); i += 2; }
            else { /* soft line break, blanks before it allowed */
                gsize j = i + 1;
                while (j < n && (s[j] == ' ' || s[j] == '\t')) j++;
                if (j < n && s[j] == '\r') j++;
                if (j < n && s[j] == '\n') { i = j; continue; }
                if (j >= n) break;
            }
        }
        g_byte_array_append(o, &c, 1);
    }
    return o;
}
static GByteArray *mm_b64(const char *s, gsize n) {
    GByteArray *o = g_byte_array_new();
    int st = 0; guint sv = 0;
    g_byte_array_set_size(o, (guint)(n / 4 * 3 + 6));
    o->len = (guint)g_base64_decode_step(s, n, o->data, &st, &sv);
    return o;
}

/* =?utf-8?B?...?= -> text. Neighbour words of one charset are joined as bytes: a letter may be cut between them */
static char *mm_words(const char *s) {
    if (!s) return g_strdup("");
    if (!strstr(s, "=?")) return mm_utf8(s, -1, NULL);
    GString *out = g_string_new(NULL);
    GByteArray *acc = g_byte_array_new();
    char *cs = NULL;
    gboolean after = FALSE;
#define MM_FLUSH() G_STMT_START { if (acc->len) { char *t_ = mm_utf8((char *)acc->data, acc->len, cs); g_string_append(out, t_); g_free(t_); g_byte_array_set_size(acc, 0); } } G_STMT_END
    while (*s) {
        const char *q1, *q2, *e;
        if (s[0] == '=' && s[1] == '?' && (q1 = strchr(s + 2, '?')) && q1[1] && q1[2] == '?' && (e = strstr(q1 + 3, "?="))) {
            q2 = q1 + 3;
            char *c = g_strndup(s + 2, (gsize)(q1 - s - 2)), *lang = strchr(c, '*');
            if (lang) *lang = 0;
            if (!cs || g_ascii_strcasecmp(c, cs)) { MM_FLUSH(); g_free(cs); cs = g_strdup(c); }
            g_free(c);
            GByteArray *b = g_ascii_toupper(q1[1]) == 'B' ? mm_b64(q2, (gsize)(e - q2)) : mm_qp(q2, (gsize)(e - q2), TRUE);
            g_byte_array_append(acc, b->data, b->len);
            g_byte_array_unref(b);
            s = e + 2;
            after = TRUE;
            continue;
        }
        if (after && g_ascii_isspace(*s)) { /* blanks between two words do not count */
            const char *p = s;
            while (g_ascii_isspace(*p)) p++;
            if (p[0] == '=' && p[1] == '?') { s = p; continue; }
        }
        MM_FLUSH();
        after = FALSE;
        const char *n = s + 1;
        while (*n && *n != '=' && !g_ascii_isspace(*n)) n++;
        char *t = mm_utf8(s, n - s, NULL);
        g_string_append(out, t);
        g_free(t);
        s = n;
    }
    MM_FLUSH();
#undef MM_FLUSH
    g_byte_array_unref(acc); g_free(cs);
    return g_string_free(out, FALSE);
}

/* The raw value of a header, unfolded; NULL if there is none */
static char *mm_header(const char *h, gsize n, const char *name) {
    gsize l = strlen(name);
    const char *end = h + n;
    for (const char *p = h; p < end;) {
        const char *e = memchr(p, '\n', (gsize)(end - p));
        if (!e) e = end;
        if ((gsize)(e - p) > l && !g_ascii_strncasecmp(p, name, l) && p[l] == ':') {
            GString *v = g_string_new(NULL);
            p += l + 1;
            for (;;) {
                const char *x = e;
                if (x > p && x[-1] == '\r') x--;
                g_string_append_len(v, p, x - p);
                if (e >= end || e + 1 >= end || (e[1] != ' ' && e[1] != '\t')) break;
                p = e + 1;
                e = memchr(p, '\n', (gsize)(end - p));
                if (!e) e = end;
            }
            char *r = g_string_free(v, FALSE);
            for (char *c = r; *c; c++) if (*c == '\t') *c = ' ';
            return g_strstrip(r);
        }
        if (e == p || (e == p + 1 && *p == '\r')) break;
        p = e < end ? e + 1 : end;
    }
    return NULL;
}
static char *mm_text_header(const char *h, gsize n, const char *name) {
    char *v = mm_header(h, n, name), *r = mm_words(v);
    g_free(v);
    for (char *c = r; *c; c++) if ((guchar)*c < 32) *c = ' ';
    return r;
}

/* A parameter of Content-Type or Content-Disposition, RFC 2231 included */
static char *mm_param(const char *v, const char *name) {
    if (!v) return NULL;
    gsize nl = strlen(name);
    GString *join = NULL;
    char *plain = NULL, *cs = NULL;
    gboolean pct = FALSE;
    const char *p = strchr(v, ';');
    while (p && *p) {
        while (*p == ';' || g_ascii_isspace(*p)) p++;
        const char *k = p;
        while (*p && *p != '=' && *p != ';') p++;
        if (*p != '=') continue;
        gsize kl = (gsize)(p - k);
        while (kl && g_ascii_isspace(k[kl - 1])) kl--;
        p++;
        while (g_ascii_isspace(*p)) p++;
        GString *val = g_string_new(NULL);
        if (*p == '"') {
            for (p++; *p && *p != '"'; p++) { if (*p == '\\' && p[1]) p++; g_string_append_c(val, *p); }
            if (*p) p++;
            while (*p && *p != ';') p++;
        } else {
            while (*p && *p != ';') g_string_append_c(val, *p++);
            g_strchomp(val->str); val->len = strlen(val->str);
        }
        if (kl == nl && !g_ascii_strncasecmp(k, name, nl)) { g_free(plain); plain = g_strdup(val->str); }
        else if (kl > nl && !g_ascii_strncasecmp(k, name, nl) && k[nl] == '*') {
            const char *t = val->str;
            gboolean star = k[kl - 1] == '*' ;
            if (!join) {
                join = g_string_new(NULL);
                const char *a = star ? strchr(t, '\'') : NULL, *b = a ? strchr(a + 1, '\'') : NULL;
                if (b) { cs = g_strndup(t, (gsize)(a - t)); t = b + 1; }
            }
            if (star) pct = TRUE;
            g_string_append(join, t);
        }
        g_string_free(val, TRUE);
    }
    char *r = NULL;
    if (join) {
        GByteArray *b = g_byte_array_new();
        for (gsize i = 0; i < join->len; i++) {
            guint8 c = (guint8)join->str[i];
            if (pct && c == '%' && i + 2 < join->len && mm_hex(join->str[i + 1]) >= 0 && mm_hex(join->str[i + 2]) >= 0) { c = (guint8)(mm_hex(join->str[i + 1]) * 16 + mm_hex(join->str[i + 2])); i += 2; }
            g_byte_array_append(b, &c, 1);
        }
        r = mm_utf8((char *)b->data, b->len, cs);
        g_byte_array_unref(b);
        g_string_free(join, TRUE);
    } else if (plain) r = mm_words(plain);
    g_free(plain); g_free(cs);
    return r;
}

/* "A" <a@b>, c@d (Name), group: x@y; */
static GPtrArray *mm_addrs(const char *v) {
    GPtrArray *out = g_ptr_array_new_with_free_func(mm_addr_free);
    if (!v) return out;
    GString *name = g_string_new(NULL), *addr = g_string_new(NULL), *note = g_string_new(NULL);
    gboolean angle = FALSE, was = FALSE;
    for (const char *p = v;; p++) {
        if (*p == '"') {
            for (p++; *p && *p != '"'; p++) { if (*p == '\\' && p[1]) p++; g_string_append_c(name, *p); }
            if (!*p) p--;
            continue;
        }
        if (*p == '(') {
            int d = 1;
            for (p++; *p && d; p++) { if (*p == '(') d++; else if (*p == ')' && !--d) break; g_string_append_c(note, *p); }
            if (!*p) p--;
            continue;
        }
        if (*p == '<') { angle = was = TRUE; g_string_truncate(addr, 0); continue; }
        if (*p == '>') { angle = FALSE; continue; }
        if (*p == ':' && !angle && !strchr(name->str, '@')) { g_string_truncate(name, 0); continue; }
        if (!*p || (!angle && (*p == ',' || *p == ';'))) {
            char *n = g_strstrip(g_strdup(name->str)), *a = g_strstrip(g_strdup(addr->str));
            if (!was) { g_free(a); a = n; n = g_strstrip(g_strdup(note->str)); }
            if (*a) {
                MmAddr *m = g_new0(MmAddr, 1);
                m->name = mm_words(n);
                m->addr = mm_utf8(a, -1, NULL);
                if (!strcmp(m->name, m->addr)) *m->name = 0;
                g_ptr_array_add(out, m);
            }
            g_free(n); g_free(a);
            g_string_truncate(name, 0); g_string_truncate(addr, 0); g_string_truncate(note, 0);
            was = angle = FALSE;
            if (!*p) break;
            continue;
        }
        g_string_append_c(angle ? addr : name, *p);
    }
    g_string_free(name, TRUE); g_string_free(addr, TRUE); g_string_free(note, TRUE);
    return out;
}
static gboolean mm_addr_ok(const char *a) {
    const char *at = a ? strrchr(a, '@') : NULL;
    return at && at > a && at[1] && !strpbrk(a, " \t\r\n<>,;\"") && at[1] != '.' && at[strlen(at) - 1] != '.';
}

static gint64 mm_date(const char *v) {
    static const char *M = "janfebmaraprmayjunjulaugsepoctnovdec";
    int d, y, h = 0, m = 0, off = 0;
    double s = 0;
    char mon[8] = "", zone[16] = "";
    if (!v) return 0;
    const char *p = strchr(v, ',');
    p = p ? p + 1 : v;
    while (*p && !g_ascii_isdigit(*p)) p++;
    int got = sscanf(p, "%2d%*[ -]%3s%*[ -]%d %d:%d:%lf %15s", &d, mon, &y, &h, &m, &s, zone);
    if (got < 5) return 0;
    if (got == 5) sscanf(p, "%*d%*[ -]%*3s%*[ -]%*d %*d:%*d %15s", zone);
    for (char *c = mon; *c; c++) *c = g_ascii_tolower(*c);
    const char *f = strlen(mon) == 3 ? strstr(M, mon) : NULL;
    if (!f || (f - M) % 3) return 0;
    if (y < 50) y += 2000; else if (y < 100) y += 1900;
    if (*zone == '+' || *zone == '-') { int z = atoi(zone + 1); off = (z / 100 * 60 + z % 100) * 60; if (*zone == '-') off = -off; }
    else if (!strncmp(zone, "EST", 3)) off = -5 * 3600; else if (!strncmp(zone, "PST", 3)) off = -8 * 3600;
    GDateTime *t = g_date_time_new_utc(y, (int)(f - M) / 3 + 1, d, h, m, CLAMP(s, 0, 59));
    if (!t) return 0;
    gint64 r = g_date_time_to_unix(t) - off;
    g_date_time_unref(t);
    return r;
}

/* ---- The tree of parts ---- */
static MmPart *mm_part(MmMsg *msg, const char *p, gsize n, int depth, const char *deftype) {
    MmPart *m = g_new0(MmPart, 1);
    const char *end = p + n, *b = p;
    while (b < end) { /* the empty line */
        const char *e = memchr(b, '\n', (gsize)(end - b));
        if (!e) { b = end; break; }
        gboolean blank = e == b || (e == b + 1 && *b == '\r');
        b = e + 1;
        if (blank) break;
    }
    gsize hn = (gsize)(b - p);
    if (!depth) msg->head = hn;
    char *ct = mm_header(p, hn, "Content-Type"), *cd = mm_header(p, hn, "Content-Disposition"), *ce = mm_header(p, hn, "Content-Transfer-Encoding"), *id = mm_header(p, hn, "Content-ID");
    m->type = ct ? g_ascii_strdown(ct, (gssize)strcspn(ct, "; \t")) : g_strdup(deftype);
    if (!strchr(m->type, '/')) { g_free(m->type); m->type = g_strdup(deftype); }
    m->charset = mm_param(ct, "charset");
    m->name = mm_param(cd, "filename");
    if (!m->name) m->name = mm_param(ct, "name");
    m->disp = cd ? g_ascii_strdown(cd, (gssize)strcspn(cd, "; \t")) : NULL;
    m->enc = ce ? g_ascii_strdown(g_strstrip(ce), -1) : g_strdup("7bit");
    if (id) { char *x = g_strstrip(id); gsize l = strlen(x); m->cid = *x == '<' && l > 2 ? g_strndup(x + 1, l - 2) : g_strdup(x); }
    m->body = b; m->len = (gsize)(end - b);
    if (g_str_has_prefix(m->type, "multipart/") && depth < 24) {
        char *bd = mm_param(ct, "boundary");
        m->kids = g_ptr_array_new_with_free_func(mm_part_free);
        if (bd && *bd) {
            char *mark = g_strconcat("--", bd, NULL);
            gsize ml = strlen(mark);
            const char *from = NULL, *q = b;
            while (q < end) {
                const char *e = memchr(q, '\n', (gsize)(end - q));
                const char *next = e ? e + 1 : end;
                if ((gsize)(next - q) >= ml && !memcmp(q, mark, ml)) {
                    if (from) {
                        const char *x = q;
                        if (x > from && x[-1] == '\n') x--;
                        if (x > from && x[-1] == '\r') x--;
                        g_ptr_array_add(m->kids, mm_part(msg, from, (gsize)(x - from), depth + 1, !strcmp(m->type, "multipart/digest") ? "message/rfc822" : "text/plain"));
                    }
                    from = next;
                    if ((gsize)(next - q) >= ml + 2 && q[ml] == '-' && q[ml + 1] == '-') { from = NULL; break; }
                }
                q = next;
            }
            if (from && from < end) g_ptr_array_add(m->kids, mm_part(msg, from, (gsize)(end - from), depth + 1, "text/plain")); /* cut off */
            g_free(mark);
        }
        g_free(bd);
    } else {
        m->idx = (int)msg->all->len;
        g_ptr_array_add(msg->all, m);
    }
    g_free(ct); g_free(cd); g_free(ce); g_free(id);
    return m;
}
static MmMsg *mm_parse(const char *raw, gsize n) {
    MmMsg *m = g_new0(MmMsg, 1);
    m->raw = g_malloc(n + 1);
    memcpy(m->raw, raw, n);
    m->raw[n] = 0;
    m->len = n;
    m->all = g_ptr_array_new();
    m->root = mm_part(m, m->raw, n, 0, "text/plain");
    return m;
}
static GBytes *mm_data(const MmPart *p) {
    if (!strcmp(p->enc, "base64")) return g_byte_array_free_to_bytes(mm_b64(p->body, p->len));
    if (!strcmp(p->enc, "quoted-printable")) return g_byte_array_free_to_bytes(mm_qp(p->body, p->len, FALSE));
    return g_bytes_new(p->body, p->len);
}
static char *mm_part_text(const MmPart *p) {
    GBytes *b = mm_data(p);
    gsize n;
    const char *d = g_bytes_get_data(b, &n);
    char *cs = g_strdup(p->charset);
    if (!cs && d && !strcmp(p->type, "text/html")) { /* <meta charset> */
        char *top = g_ascii_strdown(d, (gssize)MIN(n, 2048)), *c = strstr(top, "charset=");
        if (c) { c += 8; while (*c == '"' || *c == '\'') c++; cs = g_strndup(c, strcspn(c, "\"' ;>/")); }
        g_free(top);
    }
    char *t = mm_utf8(d ? d : "", (gssize)n, cs), *w = t;
    for (char *c = t; *c; c++) if (*c != '\r') *w++ = *c;
    *w = 0;
    g_free(cs);
    g_bytes_unref(b);
    return t;
}
static gboolean mm_is_file(const MmPart *p) {
    if (p->disp && !strcmp(p->disp, "attachment")) return TRUE;
    if (g_str_has_prefix(p->type, "text/plain") || g_str_has_prefix(p->type, "text/html")) return p->name && *p->name && p->disp;
    if (!strcmp(p->type, "application/pgp-signature") || !strcmp(p->type, "message/delivery-status")) return FALSE;
    return TRUE;
}
/* What is shown: the best alternative of the text */
static void mm_bodies(const MmPart *p, GPtrArray *out) {
    if (!p->kids) { if (g_str_has_prefix(p->type, "text/") && !mm_is_file(p) && strcmp(p->type, "text/calendar")) g_ptr_array_add(out, (gpointer)p); return; }
    if (!strcmp(p->type, "multipart/alternative")) {
        GPtrArray *best = NULL;
        for (guint i = 0; i < p->kids->len; i++) {
            GPtrArray *t = g_ptr_array_new();
            mm_bodies(p->kids->pdata[i], t);
            gboolean html = FALSE, had = FALSE;
            for (guint k = 0; k < t->len; k++) html |= !strcmp(((MmPart *)t->pdata[k])->type, "text/html");
            for (guint k = 0; best && k < best->len; k++) had |= !strcmp(((MmPart *)best->pdata[k])->type, "text/html");
            if (t->len && (!best || html || !had)) { if (best) g_ptr_array_unref(best); best = t; }
            else g_ptr_array_unref(t);
        }
        for (guint k = 0; best && k < best->len; k++) g_ptr_array_add(out, best->pdata[k]);
        if (best) g_ptr_array_unref(best);
        return;
    }
    for (guint i = 0; i < p->kids->len; i++) mm_bodies(p->kids->pdata[i], out);
}

/* ---- HTML and text ---- */
static void mm_entity(GString *o, const char **pp) {
    static const struct { const char *n; const char *v; } E[] = {{"amp", "&"}, {"lt", "<"}, {"gt", ">"}, {"quot", "\""}, {"apos", "'"}, {"nbsp", " "}, {"mdash", "—"}, {"ndash", "–"}, {"hellip", "…"},
        {"laquo", "«"}, {"raquo", "»"}, {"copy", "©"}, {"reg", "®"}, {"trade", "™"}, {"rsquo", "’"}, {"lsquo", "‘"}, {"rdquo", "”"}, {"ldquo", "“"}, {"bull", "•"}, {"middot", "·"}, {"euro", "€"}, {"zwnj", ""}, {"zwj", ""}, {"shy", ""}};
    const char *p = *pp + 1, *e = p;
    while (*e && *e != ';' && e - p < 12) e++;
    if (*e != ';') { g_string_append_c(o, '&'); (*pp)++; return; }
    if (*p == '#') {
        gunichar c = (gunichar)(p[1] == 'x' || p[1] == 'X' ? strtoul(p + 2, NULL, 16) : strtoul(p + 1, NULL, 10));
        if (c == 0x200c || c == 0x34f || c == 0xad || c == 0xfeff || c == 0x200b || c == 0x200d) c = 0;
        if (c >= 32 && g_unichar_validate(c)) g_string_append_unichar(o, c == 0xa0 ? ' ' : c);
        *pp = e + 1;
        return;
    }
    for (gsize i = 0; i < G_N_ELEMENTS(E); i++)
        if (strlen(E[i].n) == (gsize)(e - p) && !strncmp(E[i].n, p, (gsize)(e - p))) { g_string_append(o, E[i].v); *pp = e + 1; return; }
    g_string_append_c(o, '&');
    (*pp)++;
}
static char *mm_html_text(const char *h) {
    GString *o = g_string_new(NULL);
    gboolean sp = TRUE;
    for (const char *p = h; *p;) {
        if (*p == '<') {
            if (!strncmp(p, "<!--", 4)) { const char *e = strstr(p + 4, "-->"); if (!e) break; p = e + 3; continue; }
            const char *t = p + 1;
            gboolean close = *t == '/';
            if (close) t++;
            char tag[12] = "";
            for (int i = 0; i < 11 && g_ascii_isalnum(t[i]); i++) tag[i] = g_ascii_tolower(t[i]), tag[i + 1] = 0;
            const char *e = strchr(p, '>');
            if (!e) break;
            p = e + 1;
            if (!close && (!strcmp(tag, "style") || !strcmp(tag, "script") || !strcmp(tag, "title") || !strcmp(tag, "head"))) {
                char stop[16];
                g_snprintf(stop, sizeof stop, "</%s", tag);
                const char *q = p;
                while (*q && g_ascii_strncasecmp(q, stop, strlen(stop))) q++;
                if (!*q) { if (strcmp(tag, "head")) break; continue; }
                p = strchr(q, '>') ? strchr(q, '>') + 1 : q + strlen(q);
                continue;
            }
            if (!strcmp(tag, "br") || !strcmp(tag, "p") || !strcmp(tag, "div") || !strcmp(tag, "tr") || !strcmp(tag, "li") || !strcmp(tag, "table") || (tag[0] == 'h' && g_ascii_isdigit(tag[1])) || !strcmp(tag, "blockquote")) {
                if ((!close || tag[0] == 'p' || tag[0] == 'h') && o->len && !g_str_has_suffix(o->str, "\n\n") && (!strcmp(tag, "br") || o->str[o->len - 1] != '\n')) g_string_append_c(o, '\n');
                sp = TRUE;
            } else if (!strcmp(tag, "td") && !sp) { g_string_append_c(o, ' '); sp = TRUE; }
            continue;
        }
        if (*p == '&') { gsize was = o->len; mm_entity(o, &p); if (o->len > was) sp = o->str[o->len - 1] == ' '; continue; }
        if (g_ascii_isspace(*p)) { if (!sp) g_string_append_c(o, ' '); sp = TRUE; p++; continue; }
        g_string_append_c(o, *p++);
        sp = FALSE;
    }
    return g_strstrip(g_string_free(o, FALSE));
}
/* Text -> HTML: links, quotation bars */
static char *mm_text_html(const char *t) {
    GString *o = g_string_new("<div class=\"plain\">");
    char **l = g_strsplit(t, "\n", -1);
    int depth = 0;
    static GRegex *url = NULL;
    if (!url) url = g_regex_new("(https?://[^\\s<>\"]+[^\\s<>\"'.,;:!?)\\]]|[\\w.+-]+@[\\w-]+\\.[\\w.-]*\\w)", G_REGEX_OPTIMIZE, 0, NULL);
    for (int i = 0; l[i]; i++) {
        const char *p = l[i];
        int d = 0;
        while (*p == '>') { d++; p++; if (*p == ' ' && p[1] == '>') p++; }
        if (d && *p == ' ') p++;
        while (depth < d) { g_string_append(o, "<blockquote type=\"cite\">"); depth++; }
        while (depth > d) { g_string_append(o, "</blockquote>"); depth--; }
        GMatchInfo *mi;
        const char *q = p;
        int at = 0;
        g_regex_match(url, p, 0, &mi);
        while (g_match_info_matches(mi)) {
            int a, b;
            g_match_info_fetch_pos(mi, 0, &a, &b);
            char *pre = g_markup_escape_text(q + at, a - at), *u = g_strndup(q + a, (gsize)(b - a)), *eu = g_markup_escape_text(u, -1);
            g_string_append_printf(o, "%s<a href=\"%s%s\">%s</a>", pre, g_str_has_prefix(u, "http") ? "" : "mailto:", eu, eu);
            g_free(pre); g_free(u); g_free(eu);
            at = b;
            g_match_info_next(mi, NULL);
        }
        g_match_info_free(mi);
        char *rest = g_markup_escape_text(q + at, -1);
        g_string_append_printf(o, "%s%s", rest, l[i + 1] ? "\n" : "");
        g_free(rest);
    }
    while (depth--> 0) g_string_append(o, "</blockquote>");
    g_strfreev(l);
    g_string_append(o, "</div>");
    return g_string_free(o, FALSE);
}
/* The text of the whole message, for the search and the two lines of the list */
static char *mm_plain(const MmMsg *m) {
    GPtrArray *b = g_ptr_array_new();
    GString *o = g_string_new(NULL);
    mm_bodies(m->root, b);
    for (guint i = 0; i < b->len; i++) {
        MmPart *p = b->pdata[i];
        char *t = mm_part_text(p);
        if (!strcmp(p->type, "text/html")) { char *x = mm_html_text(t); g_free(t); t = x; }
        g_string_append_printf(o, "%s%s", o->len ? "\n" : "", t);
        g_free(t);
    }
    g_ptr_array_unref(b);
    return g_string_free(o, FALSE);
}
static char *mm_preview(const char *text) {
    GString *o = g_string_new(NULL);
    gboolean sp = TRUE;
    char **l = g_strsplit(text, "\n", 60);
    for (int i = 0; l[i] && o->len < 400; i++) {
        if (l[i][0] == '>') continue;
        for (const char *p = l[i]; *p && o->len < 400; p = g_utf8_next_char(p)) {
            gunichar c = g_utf8_get_char(p);
            if (g_unichar_isspace(c) || c == 0xa0) { if (!sp) g_string_append_c(o, ' '); sp = TRUE; }
            else if (c >= 32 && c != 0x200c && c != 0x34f && c != 0x200b && c != 0xfeff && c != 0xad && c != 0x2007 && c != 0x200d) { g_string_append_unichar(o, c); sp = FALSE; }
        }
        if (!sp) { g_string_append_c(o, ' '); sp = TRUE; }
    }
    g_strfreev(l);
    return g_strchomp(g_string_free(o, FALSE));
}

/* ---- Writing ---- */
static void mm_put_words(GString *o, const char *t) { /* RFC 2047 where needed */
    gboolean ascii = !strstr(t, "=?");
    for (const char *p = t; *p; p++) if ((guchar)*p > 126 || (guchar)*p < 32) ascii = FALSE;
    if (ascii) { g_string_append(o, t); return; }
    for (gboolean first = TRUE; *t; first = FALSE) {
        const char *e = t;
        while (*e && g_utf8_next_char(e) - t <= 42) e = g_utf8_next_char(e);
        char *b = g_base64_encode((const guchar *)t, (gsize)(e - t));
        g_string_append_printf(o, "%s=?UTF-8?B?%s?=", first ? "" : "\r\n ", b);
        g_free(b);
        t = e;
    }
}
static char *mm_clean(const char *s) { /* nobody puts a line break into a header */
    char *r = g_strdup(s ? s : "");
    for (char *c = r; *c; c++) if ((guchar)*c < 32) *c = ' ';
    return g_strstrip(r);
}
static void mm_put_addr(GString *o, const char *name, const char *addr) {
    char *n = mm_clean(name), *a = mm_clean(addr);
    if (*n) {
        gboolean plain = TRUE, ascii = TRUE;
        for (const char *p = n; *p; p++) { if ((guchar)*p > 126) ascii = FALSE; if (!g_ascii_isalnum(*p) && *p != ' ' && *p != '-') plain = FALSE; }
        if (!ascii) mm_put_words(o, n);
        else if (plain) g_string_append(o, n);
        else { char **q = g_strsplit(n, "\"", -1), *j = g_strjoinv("'", q); g_string_append_printf(o, "\"%s\"", j); g_strfreev(q); g_free(j); }
        g_string_append_printf(o, " <%s>", a);
    } else g_string_append(o, a);
    g_free(n); g_free(a);
}
static void mm_put_list(GString *o, const char *head, const char *value) {
    GPtrArray *l = mm_addrs(value);
    if (l->len) {
        g_string_append_printf(o, "%s: ", head);
        for (guint i = 0; i < l->len; i++) { MmAddr *a = l->pdata[i]; if (i) g_string_append(o, ",\r\n "); mm_put_addr(o, a->name, a->addr); }
        g_string_append(o, "\r\n");
    }
    g_ptr_array_unref(l);
}
static void mm_put_b64(GString *o, const guchar *d, gsize n) {
    for (gsize i = 0; i < n; i += 57) { char *b = g_base64_encode(d + i, MIN(57, n - i)); g_string_append(o, b); g_string_append(o, "\r\n"); g_free(b); }
}
typedef struct { char *name, *type, *cid; GBytes *data; } MmFile;
static void mm_file_free(gpointer p) { MmFile *f = p; g_free(f->name); g_free(f->type); g_free(f->cid); g_bytes_unref(f->data); g_free(f); }
typedef struct { const char *from_name, *from, *to, *cc, *bcc, *reply_to, *subject, *text, *html, *in_reply_to, *refs, *msgid; GPtrArray *files; int priority; gint64 date; } MmDraft;
static void mm_put_file(GString *o, MmFile *f) {
    gsize n;
    const guchar *d = g_bytes_get_data(f->data, &n);
    char *nm = mm_clean(f->name), *pct = g_uri_escape_string(nm, NULL, FALSE);
    gboolean ascii = TRUE;
    for (char *c = nm; *c; c++) { if ((guchar)*c > 126) ascii = FALSE; if (*c == '"' || *c == '\\') *c = '_'; }
    g_string_append_printf(o, "Content-Type: %s", f->type && *f->type ? f->type : "application/octet-stream");
    if (ascii) g_string_append_printf(o, "; name=\"%s\"", nm);
    g_string_append_printf(o, "\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: %s;\r\n ", f->cid ? "inline" : "attachment");
    if (ascii) g_string_append_printf(o, "filename=\"%s\"\r\n", nm);
    else g_string_append_printf(o, "filename*=UTF-8''%s\r\n", pct);
    if (f->cid) g_string_append_printf(o, "Content-ID: <%s>\r\n", f->cid);
    g_string_append(o, "\r\n");
    mm_put_b64(o, d, n);
    g_free(nm); g_free(pct);
}
static char *mm_new_id(const char *from) {
    char *u = g_uuid_string_random();
    const char *at = from ? strrchr(from, '@') : NULL;
    char *r = g_strdup_printf("%s@%s", u, at ? at + 1 : "localhost");
    g_free(u);
    return r;
}
static char *mm_build(const MmDraft *m, gboolean with_bcc) {
    GString *o = g_string_new(NULL);
    GDateTime *t = g_date_time_new_from_unix_local(m->date ? m->date : g_get_real_time() / G_USEC_PER_SEC);
    static const char *D[] = {"Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"}, *M[] = {"Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"};
    int off = (int)(g_date_time_get_utc_offset(t) / G_USEC_PER_SEC / 60);
    g_string_append(o, "From: "); mm_put_addr(o, m->from_name, m->from); g_string_append(o, "\r\n");
    g_string_append_printf(o, "Date: %s, %d %s %d %02d:%02d:%02d %c%02d%02d\r\n", D[g_date_time_get_day_of_week(t) - 1], g_date_time_get_day_of_month(t), M[g_date_time_get_month(t) - 1], g_date_time_get_year(t),
        g_date_time_get_hour(t), g_date_time_get_minute(t), g_date_time_get_second(t), off < 0 ? '-' : '+', abs(off) / 60, abs(off) % 60);
    g_date_time_unref(t);
    gsize was = o->len;
    mm_put_list(o, "To", m->to); mm_put_list(o, "Cc", m->cc);
    if (o->len == was) g_string_append(o, "To: undisclosed-recipients:;\r\n");
    if (with_bcc) mm_put_list(o, "Bcc", m->bcc);
    mm_put_list(o, "Reply-To", m->reply_to);
    char *s = mm_clean(m->subject);
    g_string_append(o, "Subject: "); mm_put_words(o, s); g_string_append(o, "\r\n");
    g_free(s);
    char *id = m->msgid ? g_strdup(m->msgid) : mm_new_id(m->from);
    g_string_append_printf(o, "Message-ID: <%s>\r\n", id);
    g_free(id);
    if (m->in_reply_to && *m->in_reply_to) g_string_append_printf(o, "In-Reply-To: <%s>\r\n", m->in_reply_to);
    if (m->refs && *m->refs) { char **r = g_strsplit(m->refs, " ", -1); g_string_append(o, "References:"); for (int i = 0; r[i]; i++) if (*r[i]) g_string_append_printf(o, "\r\n <%s>", r[i]); g_string_append(o, "\r\n"); g_strfreev(r); }
    if (m->priority) g_string_append_printf(o, "X-Priority: %d\r\n", m->priority > 0 ? 1 : 5);
    g_string_append(o, "MIME-Version: 1.0\r\nX-Mailer: macW1Y Mail\r\n");
    char *u = g_uuid_string_random();
    gboolean mixed = FALSE, related = FALSE;
    for (guint i = 0; m->files && i < m->files->len; i++) { if (((MmFile *)m->files->pdata[i])->cid && m->html) related = TRUE; else mixed = TRUE; }
    if (mixed) g_string_append_printf(o, "Content-Type: multipart/mixed; boundary=\"mixed-%s\"\r\n\r\n--mixed-%s\r\n", u, u);
    if (related) g_string_append_printf(o, "Content-Type: multipart/related; boundary=\"rel-%s\"\r\n\r\n--rel-%s\r\n", u, u);
    if (m->html) g_string_append_printf(o, "Content-Type: multipart/alternative; boundary=\"alt-%s\"\r\n\r\n--alt-%s\r\n", u, u);
    g_string_append(o, "Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n");
    char **ln = g_strsplit(m->text ? m->text : "", "\n", -1), *crlf = g_strjoinv("\r\n", ln);
    mm_put_b64(o, (guchar *)crlf, strlen(crlf));
    g_strfreev(ln); g_free(crlf);
    if (m->html) {
        g_string_append_printf(o, "--alt-%s\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n", u);
        mm_put_b64(o, (const guchar *)m->html, strlen(m->html));
        g_string_append_printf(o, "--alt-%s--\r\n", u);
    }
    if (related) {
        for (guint i = 0; i < m->files->len; i++) { MmFile *f = m->files->pdata[i]; if (f->cid) { g_string_append_printf(o, "--rel-%s\r\n", u); mm_put_file(o, f); } }
        g_string_append_printf(o, "--rel-%s--\r\n", u);
    }
    if (mixed) {
        for (guint i = 0; i < m->files->len; i++) { MmFile *f = m->files->pdata[i]; if (!f->cid || !m->html) { g_string_append_printf(o, "--mixed-%s\r\n", u); mm_put_file(o, f); } }
        g_string_append_printf(o, "--mixed-%s--\r\n", u);
    }
    g_free(u);
    return g_string_free(o, FALSE);
}
#endif
