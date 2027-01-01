/* SPDX-License-Identifier: GPL-3.0-or-later */
/* mac_math.h — the arithmetic of Math Notes: a line of text in, a value, a variable or a curve out */
#ifndef MAC_MATH_H
#define MAC_MATH_H
#include <glib.h>
#include <math.h>
#include <string.h>

enum { MATH_NONE, MATH_ANSWER, MATH_CURVE };
typedef struct { int kind; double v; char *expr, *name, *var; gboolean bad; } MathLine;
typedef struct { const char *p; GHashTable *vars; gboolean bad, pct, plain; int deep; char *unk; gboolean many; } MathP;

static inline double mth_sum(MathP *m);
static inline gunichar mth_peek(MathP *m) {
    while (*m->p && g_unichar_isspace(g_utf8_get_char(m->p))) m->p = g_utf8_next_char(m->p);
    return *m->p ? g_utf8_get_char(m->p) : 0;
}
static inline void mth_next(MathP *m) { m->p = g_utf8_next_char(m->p); }
static inline double *mth_var(MathP *m, const char *n) { return m->vars ? g_hash_table_lookup(m->vars, n) : NULL; }
static inline char *mth_word(const char *p, const char **end) {
    const char *q = p;
    while (*q && g_unichar_isalpha(g_utf8_get_char(q))) q = g_utf8_next_char(q);
    if (end) *end = q;
    return g_strndup(p, q - p);
}
static inline gboolean mth_digit(gunichar c) { return c >= '0' && c <= '9'; }
/* 3x4 is a product as long as nothing is called x */
static inline gboolean mth_times(MathP *m) {
    gunichar c = mth_peek(m);
    if (c != 'x' && c != 'X' && c != 0x445 && c != 0x425) return FALSE;
    const char *q;
    char *w = mth_word(m->p, &q);
    gboolean one = g_utf8_strlen(w, -1) == 1 && !mth_var(m, w);
    g_free(w);
    while (*q == ' ') q++;
    return one && (mth_digit(*q) || *q == '(');
}
static inline double mth_atom(MathP *m) {
    gunichar c = mth_peek(m);
    double v = 0;
    if (m->bad || ++m->deep > 200) { m->bad = TRUE; return 0; }
    if (mth_digit(c) || ((c == '.' || c == ',') && mth_digit(m->p[1]))) {
        char t[64];
        int n = 0, dot = 0;
        for (; n < 62; m->p++) {
            if (mth_digit(*m->p)) t[n++] = *m->p;
            else if (!dot && (*m->p == '.' || *m->p == ',') && mth_digit(m->p[1])) { t[n++] = '.'; dot = 1; }
            else if (*m->p == ' ' && !dot && n && mth_digit(m->p[1]) && mth_digit(m->p[2]) && mth_digit(m->p[3]) && !mth_digit(m->p[4])) continue; /* 12 500 */
            else break;
        }
        t[n] = 0;
        return g_ascii_strtod(t, NULL);
    }
    if (c == '(' || c == '[' || c == '{') {
        mth_next(m);
        v = mth_sum(m);
        c = mth_peek(m);
        if (c == ')' || c == ']' || c == '}') mth_next(m);
        else m->bad = TRUE;
        m->pct = m->plain = FALSE;
        return v;
    }
    if (c == '|') {
        mth_next(m);
        v = fabs(mth_sum(m));
        if (mth_peek(m) == '|') mth_next(m); else m->bad = TRUE;
        m->plain = FALSE;
        return v;
    }
    if (c == 0x221A) { mth_next(m); m->plain = FALSE; return sqrt(mth_atom(m)); }
    if (c == 0x3C0) { char k[8] = {0}; g_unichar_to_utf8(c, k); double *u = mth_var(m, k); mth_next(m); m->plain = FALSE; return u ? *u : G_PI; }
    if (!g_unichar_isalpha(c)) { m->bad = TRUE; return 0; }
    m->plain = FALSE;
    const char *end;
    char *w = mth_word(m->p, &end);
    double *u = mth_var(m, w);
    static const struct { const char *n; double (*f)(double); } F[] = {{"sin", sin}, {"cos", cos}, {"tan", tan}, {"tg", tan}, {"asin", asin}, {"arcsin", asin}, {"acos", acos}, {"arccos", acos},
        {"atan", atan}, {"arctan", atan}, {"arctg", atan}, {"sinh", sinh}, {"cosh", cosh}, {"tanh", tanh}, {"ln", log}, {"log", log10}, {"lg", log10}, {"sqrt", sqrt}, {"abs", fabs}, {"exp", exp}, {"round", round}, {"floor", floor}, {"ceil", ceil}};
    if (u) { m->p = end; v = *u; goto out; }
    for (guint i = 0; i < G_N_ELEMENTS(F); i++) if (!strcmp(w, F[i].n)) { m->p = end; v = F[i].f(mth_atom(m)); if (fabs(v) < 1e-15) v = 0; goto out; }
    if (!strcmp(w, "pi")) { m->p = end; v = G_PI; goto out; }
    if (!strcmp(w, "e")) { m->p = end; v = G_E; goto out; }
    { /* ab as a times b */
        v = 1;
        for (const char *q = w; *q; q = g_utf8_next_char(q)) {
            char k[8] = {0};
            g_unichar_to_utf8(g_utf8_get_char(q), k);
            u = mth_var(m, k);
            if (!u) { /* one unknown name makes a curve */
                if (!m->unk) m->unk = g_strdup(k);
                else if (strcmp(m->unk, k)) m->many = TRUE;
                continue;
            }
            v *= *u;
        }
        m->p = end;
    }
out:
    g_free(w);
    return v;
}
static inline double mth_neg(MathP *m);
static inline double mth_pow(MathP *m) {
    double v = mth_atom(m);
    m->pct = FALSE;
    for (;;) {
        gunichar c = mth_peek(m);
        static const gunichar sup[] = {0x2070, 0xB9, 0xB2, 0xB3, 0x2074, 0x2075, 0x2076, 0x2077, 0x2078, 0x2079};
        int k = -1, e = 0;
        for (int i = 0; i < 10; i++) if (c == sup[i]) k = i;
        if (k >= 0) {
            while (k >= 0) { e = e * 10 + k; mth_next(m); c = *m->p ? g_utf8_get_char(m->p) : 0; k = -1; for (int i = 0; i < 10; i++) if (c == sup[i]) k = i; }
            v = pow(v, e);
        } else if (c == '^') { mth_next(m); double y = mth_neg(m); v = pow(v, y); }
        else if (c == '*' && m->p[1] == '*') { m->p += 2; double y = mth_neg(m); v = pow(v, y); }
        else if (c == '!') { mth_next(m); v = v < 0 && v == floor(v) ? NAN : v == floor(v) ? round(tgamma(v + 1)) : tgamma(v + 1); }
        else if (c == '%') { mth_next(m); v /= 100; m->pct = TRUE; m->plain = FALSE; continue; }
        else if (c == 0xB0) { mth_next(m); v *= G_PI / 180; }
        else return v;
        m->plain = m->pct = FALSE;
    }
}
static inline double mth_neg(MathP *m) {
    gunichar c = mth_peek(m);
    if (c == '-' || c == 0x2212 || c == 0x2013) { mth_next(m); return -mth_neg(m); }
    if (c == '+') { mth_next(m); return mth_neg(m); }
    return mth_pow(m);
}
static inline double mth_mul(MathP *m) {
    double v = mth_neg(m);
    while (!m->bad) {
        gunichar c = mth_peek(m);
        int op = c == '*' || c == 0xD7 || c == 0xB7 || c == 0x22C5 ? 1 : c == '/' || c == 0xF7 || c == ':' || c == 0x2215 ? 2 : 0;
        if (!op && mth_times(m)) op = 1;
        if (op) mth_next(m);
        else if (c == '(' || c == 0x221A || c == 0x3C0 || g_unichar_isalpha(c)) op = 1; /* 2x, 3(4+5) */
        else break;
        double y = mth_neg(m);
        v = op == 1 ? v * y : y == 0 ? NAN : v / y;
        m->plain = m->pct = FALSE;
    }
    return v;
}
static inline double mth_sum(MathP *m) {
    double v = mth_mul(m);
    while (!m->bad) {
        gunichar c = mth_peek(m);
        gboolean minus = c == '-' || c == 0x2212 || c == 0x2013;
        if (c != '+' && !minus) break;
        mth_next(m);
        double y = mth_mul(m);
        if (m->pct) y *= v;
        double r = minus ? v - y : v + y;
        v = fabs(r) < 1e-15 * MAX(fabs(v), fabs(y)) ? 0 : r;
        m->plain = m->pct = FALSE;
    }
    return v;
}
/* FALSE: not an expression. `plain`: only a number, nothing to work out */
static inline gboolean math_eval(const char *s, GHashTable *vars, double *v, gboolean *plain) {
    MathP m = {s, vars, FALSE, FALSE, TRUE, 0, NULL, FALSE};
    if (!mth_peek(&m)) return FALSE;
    *v = mth_sum(&m);
    if (plain) *plain = m.plain;
    gboolean ok = !m.bad && !m.unk && !mth_peek(&m);
    g_free(m.unk);
    return ok;
}
/* The only name in s that has no value yet */
static inline char *math_unknown(const char *s, GHashTable *vars) {
    MathP m = {s, vars, FALSE, FALSE, TRUE, 0, NULL, FALSE};
    if (!mth_peek(&m)) return NULL;
    mth_sum(&m);
    if (m.bad || m.many || mth_peek(&m)) g_clear_pointer(&m.unk, g_free);
    return m.unk;
}
/* The same with one more name */
static inline gboolean math_at(const char *s, GHashTable *vars, const char *name, double x, double *y) {
    double *old = g_hash_table_lookup(vars, name), keep = old ? *old : 0;
    if (old) *old = x;
    else { double *n = g_new(double, 1); *n = x; g_hash_table_insert(vars, g_strdup(name), n); }
    gboolean ok = math_eval(s, vars, y, NULL);
    if (old) *old = keep;
    else g_hash_table_remove(vars, name);
    return ok;
}
static inline GHashTable *math_vars(void) { return g_hash_table_new_full(g_str_hash, g_str_equal, g_free, g_free); }

static inline MathLine math_line(const char *text, GHashTable *vars) {
    MathLine r = {MATH_NONE, 0, NULL, NULL, NULL, FALSE};
    char **cy = g_strsplit(text, "х", -1), *lat = g_strjoinv("x", cy); /* a Cyrillic х stands for x */
    g_strfreev(cy);
    char *s = g_strstrip(lat), *eq = strrchr(s, '=');
    gboolean plain, asks = eq && !eq[1];
    double v;
    if (!eq || strlen(s) > 400) goto out;
    if (asks) { *eq = 0; g_strchomp(s); eq = strrchr(s, '='); }
    char *right = eq ? eq + 1 : s, *left = eq ? s : NULL, *name = NULL;
    if (eq) {
        *eq = 0;
        g_strstrip(left);
        const char *end;
        /* «Price = 5»: the last word is the name */
        char *sp = strrchr(left, ' ');
        name = mth_word(sp ? sp + 1 : left, &end);
        if (!g_strcmp0(end, "(x)") || !g_strcmp0(end, "(х)")) { g_free(name); name = g_strdup("y"); }
        else if (*end || !*name) g_clear_pointer(&name, g_free);
        if (!name && !asks) goto out;
    }
    gboolean ok = math_eval(right, vars, &v, &plain);
    if (!ok && !eq) /* words before the sum */
        for (char *q = right; *q && !ok; q = g_utf8_next_char(q))
            if (*q == ' ' || *q == ':') ok = math_eval(q + 1, vars, &v, &plain);
    if (ok) {
        if (name && isfinite(v)) { double *n = g_new(double, 1); *n = v; g_hash_table_insert(vars, g_strdup(name), n); }
        if (asks && !plain) { r.kind = MATH_ANSWER; r.v = v; }
    } else if (name && !g_hash_table_contains(vars, name)) {
        char *u = math_unknown(right, vars);
        if (u && strcmp(u, name)) { r.kind = MATH_CURVE; r.expr = g_strdup(g_strstrip(right)); r.name = g_strdup(name); r.var = u; }
        else g_free(u);
    } else r.bad = asks && *right;
    g_free(name);
out:
    g_free(s);
    return r;
}
static inline void math_clear(MathLine *l) { g_free(l->expr); g_free(l->name); g_free(l->var); *l = (MathLine){0}; }
static inline char *math_text(double v, const char *dec) {
    if (!isfinite(v)) return g_strdup("—");
    char t[64], b[G_ASCII_DTOSTR_BUF_SIZE];
    if (v == 0) v = 0;
    g_ascii_formatd(b, sizeof b, fabs(v) >= 1e15 || (v != 0 && fabs(v) < 1e-6) ? "%.6g" : "%.12g", fabs(v) < 1e15 ? round(v * 1e10) / 1e10 == 0 ? v : round(v * 1e9) / 1e9 : v);
    g_strlcpy(t, b, sizeof t);
    GString *o = g_string_new(NULL);
    for (char *p = t; *p; p++) { if (*p == '.') g_string_append(o, dec); else if (*p == '-') g_string_append(o, "−"); else g_string_append_c(o, *p); }
    return g_string_free(o, FALSE);
}
#endif
