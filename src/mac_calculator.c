/* SPDX-License-Identifier: GPL-3.0-or-later */
/* mac-calculator — Calculator of macOS Tahoe: basic, scientific, programmer, unit conversion, RPN, history */
#define _GNU_SOURCE
#include "mac_app.h"
#include <errno.h>
#include <gdk/gdkkeysyms.h>
#include <gio/gdesktopappinfo.h>
#include <json-glib/json-glib.h>
#include <locale.h>
#include <stdint.h>

typedef long double Num;
enum { M_BASIC, M_SCI, M_PROG };
enum {
    T_NUM, T_PI, T_E, T_LP, T_RP, T_FN, T_FACT, T_PCT, T_NEG,
    T_POW, T_RPOW, T_ROOT, T_LOGY,
    T_ADD, T_SUB, T_MUL, T_DIV, T_MOD, T_AND, T_OR, T_XOR, T_NOR, T_SHL, T_SHR
};
enum { F_SIN, F_COS, F_TAN, F_ASIN, F_ACOS, F_ATAN, F_SINH, F_COSH, F_TANH, F_ASINH, F_ACOSH, F_ATANH, F_LN, F_LOG, F_LOG2, F_SQRT, F_CBRT };
static const char *FN[] = {
    "sin", "cos", "tan", "sin<sup>−1</sup>", "cos<sup>−1</sup>", "tan<sup>−1</sup>", "sinh", "cosh", "tanh",
    "sinh<sup>−1</sup>", "cosh<sup>−1</sup>", "tanh<sup>−1</sup>", "ln", "log<sub>10</sub>", "log<sub>2</sub>", "√", "<sup>3</sup>√"
};
#define ITALIC_E "<span face=\"STIX Two Text, Libertinus Serif, Noto Serif, serif\" style=\"italic\">e</span>"

typedef struct { int t, fn; gboolean shut; Num v; guint64 u; char s[72]; } Tok; /* shut: digits no longer join this number */
typedef struct { char *expr; Num v; gint64 at; } Past;

enum { /* keys that are not characters */
    K_BACK = 300, K_CLEAR, K_SIGN, K_EQ, K_2ND, K_SQ, K_CUBE, K_POW, K_RPOW, K_EXP, K_10X, K_2X, K_INV, K_ROOT, K_LOGY, K_FACT,
    K_EE, K_RAND, K_RAD, K_PI, K_EUL, K_MC, K_MPLUS, K_MMINUS, K_MR, K_AND, K_OR, K_XOR, K_NOR, K_NOT, K_NEG, K_SHL1, K_SHR1, K_SHL, K_SHR,
    K_ROL, K_ROR, K_MOD, K_FLIP8, K_FLIP16, K_FF, K_00, K_FN = 400
};

static struct {
    GtkApplication *app;
    GtkWidget *win, *screen, *keys, *side, *side_list, *side_btn, *mode_btn, *prog, *bits, *bits_btn, *conv, *cv[2], *cu[2], *clear;
    GtkWidget *base_b[3], *chr_b[2];
    int mode, base, last_sci;
    gboolean deg, rpn, second, show_bits, show_side, convert, unicode, done, bad;
    int ua, ub;
    GArray *toks;
    Num ans, mem;
    gboolean has_mem;
    GArray *stack; /* RPN */
    GPtrArray *past;
    char dec[8], sep[8];
    GHashTable *btn;
} S;

static void refresh(void);
static void build_keys(void);
static void apply_mode(void);

/* Index sizes come from the font in Pango, and SF gives almost nothing: ours are fixed */
static char *indexed(const char *m, double px) {
    GString *o = g_string_new(NULL);
    for (; *m; m++) {
        if (g_str_has_prefix(m, "<sup>") || g_str_has_prefix(m, "<sub>")) {
            g_string_append_printf(o, "<span size=\"64%%\" baseline_shift=\"%d\">", (int)(px * (m[3] == 'p' ? .36 : -.17) * PANGO_SCALE));
            m += 4;
        } else if (g_str_has_prefix(m, "</su")) { g_string_append(o, "</span>"); m += 5; }
        else g_string_append_c(o, *m);
    }
    return g_string_free(o, FALSE);
}

/* ---- Numbers as text ---- */
static char *pretty(const char *s) {
    GString *o = g_string_new(NULL);
    if (*s == '-') { g_string_append(o, "−"); s++; }
    size_t n = strspn(s, "0123456789");
    for (size_t i = 0; i < n; i++) {
        if (i && (n - i) % 3 == 0 && n > (S.sep[0] == ',' ? 3 : 4)) g_string_append(o, S.sep);
        g_string_append_c(o, s[i]);
    }
    for (s += n; *s; s++) {
        if (*s == '.') g_string_append(o, S.dec);
        else if (*s == '-') g_string_append(o, "−");
        else if (*s != '+') g_string_append_c(o, *s);
    }
    return g_string_free(o, FALSE);
}
static void plain(Num v, int digits, char *out, size_t len) {
    char t[64];
    if (v == 0) v = 0;
    snprintf(t, sizeof t, "%.*Lg", digits, v);
    char *e = strchr(t, 'e');
    if (!e) { g_strlcpy(out, t, len); return; }
    *e = 0;
    snprintf(out, len, "%sE%d", t, atoi(e + 1));
}
static void based(guint64 u, int base, char *out, size_t len) {
    if (base == 10) snprintf(out, len, "%" G_GINT64_FORMAT, (gint64)u);
    else snprintf(out, len, base == 16 ? "%" G_GINT64_MODIFIER "X" : "%" G_GINT64_MODIFIER "o", u);
}
static char *show(Num v) {
    char t[72];
    if (!isfinite(v)) return g_strdup(MT("Not a number", "Ошибка", "Помилка"));
    plain(v, S.mode == M_BASIC ? 12 : 15, t, sizeof t);
    return pretty(t);
}

/* ---- Tokens ---- */
#define TOK(i) g_array_index(S.toks, Tok, i)
#define LEN ((int)S.toks->len)
static Tok tok(int t) { Tok k = {0}; k.t = t; return k; }
static Tok num(Num v) { Tok k = tok(T_NUM); k.v = v; k.u = (guint64)(gint64)v; k.shut = TRUE; plain(v, 15, k.s, sizeof k.s); return k; }
static Tok unum(guint64 u) { Tok k = tok(T_NUM); k.u = u; k.shut = TRUE; based(u, S.base, k.s, sizeof k.s); return k; }
static Tok fun(int f) { Tok k = tok(T_FN); k.fn = f; return k; }
static void push(Tok k) { g_array_append_val(S.toks, k); }
static void put(int at, Tok k) { g_array_insert_val(S.toks, at, k); }
static gboolean opens(int t) { return t == T_LP || t == T_FN; }
static gboolean binary(int t) { return t >= T_POW; }
static gboolean ends(int i) { /* does an operand end here? */
    if (i < 0) return FALSE;
    int t = TOK(i).t;
    return t <= T_E || t == T_RP || t == T_FACT || t == T_PCT;
}
/* Where the operand that ends the expression starts */
static int operand(void) {
    int i = LEN - 1;
    if (!ends(i)) return LEN;
    while (i > 0 && (TOK(i).t == T_FACT || TOK(i).t == T_PCT)) i--;
    if (TOK(i).t == T_RP) {
        int d = 0;
        for (; i >= 0; i--) {
            if (TOK(i).t == T_RP) d++;
            else if (opens(TOK(i).t) && !--d) break;
        }
    }
    i = MAX(i, 0);
    while (i > 0 && TOK(i - 1).t == T_NEG) i--;
    return i;
}
static int depth(void) {
    int d = 0;
    for (int i = 0; i < LEN; i++) d += opens(TOK(i).t) ? 1 : TOK(i).t == T_RP ? -1 : 0;
    return d;
}

/* ---- Value of an expression ---- */
typedef struct { const Tok *k; int n, i; gboolean bad, pct; } Ev;
static Num ev_sum(Ev *e);
static Num trig(int f, Num x) {
    if (S.deg) {
        x = fmodl(x, 360);
        if (fmodl(x, 90) == 0) { /* exact at the quarters */
            int q = ((int)(x / 90) + 4) % 4;
            Num s = q == 1 ? 1 : q == 3 ? -1 : 0, c = q == 0 ? 1 : q == 2 ? -1 : 0;
            return f == F_SIN ? s : f == F_COS ? c : c == 0 ? NAN : s / c;
        }
        x = x * M_PIl / 180;
    }
    Num s = sinl(x), c = cosl(x);
    if (fabsl(s) < 1e-18L) s = 0;
    if (fabsl(c) < 1e-18L) c = 0;
    if (f == F_TAN) return c == 0 ? NAN : S.deg && fabsl(fabsl(s / c) - 1) < 1e-18L ? copysignl(1, s / c) : s / c;
    Num r = f == F_SIN ? s : c;
    return fabsl(fabsl(r) - .5L) < 1e-18L ? copysignl(.5L, r) : r;
}
static Num call(int f, Num x) {
    Num k = S.deg ? 180 / M_PIl : 1;
    switch (f) {
    case F_SIN: case F_COS: case F_TAN: return trig(f, x);
    case F_ASIN: return asinl(x) * k;
    case F_ACOS: return acosl(x) * k;
    case F_ATAN: return atanl(x) * k;
    case F_SINH: return sinhl(x);
    case F_COSH: return coshl(x);
    case F_TANH: return tanhl(x);
    case F_ASINH: return asinhl(x);
    case F_ACOSH: return acoshl(x);
    case F_ATANH: return atanhl(x);
    case F_LN: return logl(x);
    case F_LOG: return log10l(x);
    case F_LOG2: return log2l(x);
    case F_SQRT: return sqrtl(x);
    default: return cbrtl(x);
    }
}
static Num power(Num b, Num x) {
    return powl(b, x);
}
static Num root(Num x, Num y) {
    if (y == 0) return NAN;
    if (y == 2) return sqrtl(x);
    if (y == 3) return cbrtl(x);
    if (x < 0 && fmodl(fabsl(y), 2) == 1) return -powl(-x, 1 / y);
    Num r = powl(x, 1 / y), n = roundl(r);
    return powl(n, y) == x ? n : r;
}
static Num fact(Num x) {
    if (x < 0 && x == floorl(x)) return NAN;
    if (x == floorl(x) && x <= 1754) { Num r = 1; for (int i = 2; i <= (int)x; i++) r *= i; return r; }
    return tgammal(x + 1);
}
static Num ev_atom(Ev *e) {
    if (e->i >= e->n) { e->bad = TRUE; return 0; }
    const Tok *k = &e->k[e->i++];
    Num v;
    switch (k->t) {
    case T_NUM: return k->v;
    case T_PI: return M_PIl;
    case T_E: return M_El;
    case T_NEG: return -ev_atom(e);
    case T_LP: case T_FN:
        v = ev_sum(e);
        if (e->i < e->n && e->k[e->i].t == T_RP) e->i++;
        e->pct = FALSE;
        return k->t == T_FN ? call(k->fn, v) : v;
    default: e->bad = TRUE; return 0;
    }
}
static Num ev_pow(Ev *e) {
    Num v = ev_atom(e);
    e->pct = FALSE;
    for (; e->i < e->n && (e->k[e->i].t == T_FACT || e->k[e->i].t == T_PCT); e->i++) {
        if (e->k[e->i].t == T_FACT) v = fact(v);
        else { v /= 100; e->pct = TRUE; }
    }
    if (e->i < e->n && e->k[e->i].t >= T_POW && e->k[e->i].t <= T_LOGY) {
        int t = e->k[e->i++].t;
        Num y = ev_pow(e);
        e->pct = FALSE;
        v = t == T_POW ? power(v, y) : t == T_RPOW ? power(y, v) : t == T_ROOT ? root(v, y) : y == 10 ? log10l(v) : y == 2 ? log2l(v) : logl(v) / logl(y);
    }
    return v;
}
static Num ev_mul(Ev *e) {
    Num v = ev_pow(e);
    while (e->i < e->n && !e->bad) {
        int t = e->k[e->i].t;
        gboolean next = t <= T_LP || t == T_FN; /* 2π, 3(4+5) */
        if (t != T_MUL && t != T_DIV && !next) break;
        if (!next) e->i++;
        Num y = ev_pow(e);
        if (t == T_DIV) v = y == 0 ? NAN : v / y;
        else v *= y;
        e->pct = FALSE;
    }
    return v;
}
static Num ev_sum(Ev *e) {
    Num v = ev_mul(e);
    while (e->i < e->n && !e->bad && (e->k[e->i].t == T_ADD || e->k[e->i].t == T_SUB)) {
        int t = e->k[e->i++].t;
        Num y = ev_mul(e);
        if (e->pct) y *= v; /* 200 + 10% is 220 */
        e->pct = FALSE;
        Num r = t == T_ADD ? v + y : v - y;
        v = fabsl(r) < 1e-18L * MAX(fabsl(v), fabsl(y)) ? 0 : r;
    }
    return v;
}
static int level(int t) {
    switch (t) {
    case T_OR: case T_NOR: return 1;
    case T_XOR: return 2;
    case T_AND: return 3;
    case T_SHL: case T_SHR: return 4;
    case T_ADD: case T_SUB: return 5;
    case T_MUL: case T_DIV: case T_MOD: return 6;
    default: return 0;
    }
}
static guint64 ev_int(Ev *e, int min) {
    guint64 v = 0;
    if (e->i >= e->n) { e->bad = TRUE; return 0; }
    const Tok *k = &e->k[e->i++];
    if (k->t == T_NUM) v = k->u;
    else if (k->t == T_NEG) v = -ev_int(e, 9);
    else if (k->t == T_LP) { v = ev_int(e, 1); if (e->i < e->n && e->k[e->i].t == T_RP) e->i++; }
    else e->bad = TRUE;
    while (e->i < e->n && !e->bad) {
        int t = e->k[e->i].t, l = level(t);
        if (!l || l < min) break;
        e->i++;
        guint64 y = ev_int(e, l + 1);
        switch (t) {
        case T_ADD: v += y; break;
        case T_SUB: v -= y; break;
        case T_MUL: v *= y; break;
        case T_DIV: case T_MOD:
            if (!y) { e->bad = TRUE; break; }
            if (S.base != 10) v = t == T_DIV ? v / y : v % y;
            else if (y == G_MAXUINT64) v = t == T_DIV ? -v : 0;
            else v = t == T_DIV ? (guint64)((gint64)v / (gint64)y) : (guint64)((gint64)v % (gint64)y);
            break;
        case T_AND: v &= y; break;
        case T_OR: v |= y; break;
        case T_XOR: v ^= y; break;
        case T_NOR: v = ~(v | y); break;
        case T_SHL: v = y > 63 ? 0 : v << y; break;
        case T_SHR: v = y > 63 ? 0 : v >> y; break;
        }
    }
    return v;
}
static gboolean value(const Tok *k, int n, Num *v, guint64 *u) {
    while (n > 0 && (binary(k[n - 1].t) || opens(k[n - 1].t) || k[n - 1].t == T_NEG)) n--; /* what waits for an operand */
    Ev e = {k, n, 0, FALSE, FALSE};
    *v = 0; *u = 0;
    if (!n) return TRUE;
    if (S.mode == M_PROG) { *u = ev_int(&e, 1); *v = (gint64)*u; return !e.bad; }
    *v = ev_sum(&e);
    return !e.bad && e.i == n && isfinite(*v);
}
static gboolean current(Num *v, guint64 *u) {
    if (S.rpn && S.mode != M_PROG) {
        if (LEN) return value(&TOK(0), LEN, v, u);
        *v = S.stack->len ? g_array_index(S.stack, Num, S.stack->len - 1) : 0; *u = 0;
        return isfinite(*v);
    }
    if (S.done) { *v = S.ans; *u = (guint64)(gint64)S.ans; return !S.bad; }
    return value(LEN ? &TOK(0) : NULL, LEN, v, u);
}

/* ---- Expression as Pango markup ---- */
typedef struct { const Tok *k; int n, i; } Mk;
static void mk_list(Mk *m, GString *o);
static void mk_atom(Mk *m, GString *o) {
    if (m->i >= m->n) return;
    const Tok *k = &m->k[m->i++];
    char *p;
    switch (k->t) {
    case T_NUM: p = S.mode == M_PROG && S.base != 10 ? g_strdup(k->s) : pretty(k->s); g_string_append(o, p); g_free(p); break;
    case T_PI: g_string_append(o, "π"); break;
    case T_E: g_string_append(o, ITALIC_E); break;
    case T_NEG: {
        gboolean wrap = m->i > 1;
        for (int j = m->i; j < m->n && !wrap; j++) { int t = m->k[j].t; if (t == T_NEG || t <= T_E) continue; wrap = (t >= T_POW && t <= T_LOGY) || t == T_FACT; break; }
        g_string_append(o, wrap ? "(−" : "−");
        mk_atom(m, o);
        if (wrap) g_string_append(o, ")");
        break;
    }
    case T_LP: case T_FN:
        if (k->t == T_FN) g_string_append(o, FN[k->fn]);
        g_string_append(o, "(");
        mk_list(m, o);
        if (m->i < m->n) { m->i++; g_string_append(o, ")"); }
        else g_string_append(o, "<span alpha=\"35%\">)</span>"); /* closes by itself */
        break;
    default: m->i--; break;
    }
}
static void mk_power(Mk *m, GString *o) {
    GString *a = g_string_new(NULL);
    mk_atom(m, a);
    for (; m->i < m->n && (m->k[m->i].t == T_FACT || m->k[m->i].t == T_PCT); m->i++) g_string_append(a, m->k[m->i].t == T_FACT ? "!" : "%");
    int t = m->i < m->n ? m->k[m->i].t : -1;
    if (t >= T_POW && t <= T_LOGY) {
        GString *b = g_string_new(NULL);
        m->i++;
        mk_power(m, b);
        if (!b->len) g_string_append(b, "<span alpha=\"35%\">□</span>");
        if (t == T_POW) g_string_append_printf(o, "%s<sup>%s</sup>", a->str, b->str);
        else if (t == T_RPOW) g_string_append_printf(o, "%s<sup>%s</sup>", b->str, a->str);
        else if (t == T_ROOT) g_string_append_printf(o, "<sup>%s</sup>√%s", b->str, a->str);
        else g_string_append_printf(o, "log<sub>%s</sub>(%s)", b->str, a->str);
        g_string_free(b, TRUE);
    } else g_string_append(o, a->str);
    g_string_free(a, TRUE);
}
static void mk_list(Mk *m, GString *o) {
    while (m->i < m->n && m->k[m->i].t != T_RP) {
        const char *w = NULL;
        switch (m->k[m->i].t) {
        case T_ADD: w = "+"; break;
        case T_SUB: w = "−"; break;
        case T_MUL: w = "×"; break;
        case T_DIV: w = "÷"; break;
        case T_MOD: w = " mod "; break;
        case T_AND: w = " AND "; break;
        case T_OR: w = " OR "; break;
        case T_XOR: w = " XOR "; break;
        case T_NOR: w = " NOR "; break;
        case T_SHL: w = " &lt;&lt; "; break;
        case T_SHR: w = " >> "; break;
        }
        if (w) { g_string_append(o, w); m->i++; }
        else { int at = m->i; mk_power(m, o); if (m->i == at) m->i++; }
    }
}
static char *markup(void) {
    GString *o = g_string_new(NULL);
    Mk m = {LEN ? &TOK(0) : NULL, LEN, 0};
    while (m.i < m.n) { mk_list(&m, o); if (m.i < m.n) m.i++; }
    if (!o->len) g_string_append(o, "0");
    return g_string_free(o, FALSE);
}

/* ---- Units ---- */
typedef struct { int cat; const char *en, *ru, *uk, *sym; double k, off; } Unit;
static const char *CAT[][3] = {{"Length", "Длина", "Довжина"}, {"Weight", "Масса", "Маса"}, {"Temperature", "Температура", "Температура"}, {"Area", "Площадь", "Площа"},
    {"Volume", "Объем", "Обʼєм"}, {"Speed", "Скорость", "Швидкість"}, {"Time", "Время", "Час"}, {"Data", "Данные", "Дані"}, {"Energy", "Энергия", "Енергія"},
    {"Power", "Мощность", "Потужність"}, {"Pressure", "Давление", "Тиск"}, {"Force", "Сила", "Сила"}, {"Angle", "Угол", "Кут"}};
static const Unit UNIT[] = {
    {0, "Meters", "Метры", "Метри", "m", 1, 0}, {0, "Kilometers", "Километры", "Кілометри", "km", 1000, 0}, {0, "Centimeters", "Сантиметры", "Сантиметри", "cm", .01, 0},
    {0, "Millimeters", "Миллиметры", "Міліметри", "mm", .001, 0}, {0, "Inches", "Дюймы", "Дюйми", "in", .0254, 0}, {0, "Feet", "Футы", "Фути", "ft", .3048, 0},
    {0, "Yards", "Ярды", "Ярди", "yd", .9144, 0}, {0, "Miles", "Мили", "Милі", "mi", 1609.344, 0}, {0, "Nautical Miles", "Морские мили", "Морські милі", "nmi", 1852, 0},
    {1, "Kilograms", "Килограммы", "Кілограми", "kg", 1, 0}, {1, "Grams", "Граммы", "Грами", "g", .001, 0}, {1, "Milligrams", "Миллиграммы", "Міліграми", "mg", 1e-6, 0},
    {1, "Metric Tons", "Тонны", "Тонни", "t", 1000, 0}, {1, "Pounds", "Фунты", "Фунти", "lb", .45359237, 0}, {1, "Ounces", "Унции", "Унції", "oz", .028349523125, 0}, {1, "Stones", "Стоуны", "Стоуни", "st", 6.35029318, 0},
    {2, "Celsius", "Цельсий", "Цельсій", "°C", 1, 273.15}, {2, "Fahrenheit", "Фаренгейт", "Фаренгейт", "°F", 5. / 9, 459.67 * 5 / 9}, {2, "Kelvin", "Кельвин", "Кельвін", "K", 1, 0},
    {3, "Square Meters", "Кв. метры", "Кв. метри", "m²", 1, 0}, {3, "Square Kilometers", "Кв. километры", "Кв. кілометри", "km²", 1e6, 0}, {3, "Square Centimeters", "Кв. сантиметры", "Кв. сантиметри", "cm²", 1e-4, 0},
    {3, "Hectares", "Гектары", "Гектари", "ha", 1e4, 0}, {3, "Acres", "Акры", "Акри", "ac", 4046.8564224, 0}, {3, "Square Feet", "Кв. футы", "Кв. фути", "ft²", .09290304, 0}, {3, "Square Inches", "Кв. дюймы", "Кв. дюйми", "in²", .00064516, 0},
    {4, "Liters", "Литры", "Літри", "L", 1, 0}, {4, "Milliliters", "Миллилитры", "Мілілітри", "mL", .001, 0}, {4, "Cubic Meters", "Куб. метры", "Куб. метри", "m³", 1000, 0},
    {4, "Gallons (US)", "Галлоны (США)", "Галони (США)", "gal", 3.785411784, 0}, {4, "Pints (US)", "Пинты (США)", "Пінти (США)", "pt", .473176473, 0}, {4, "Cups (US)", "Чашки (США)", "Чашки (США)", "cup", .2365882365, 0},
    {4, "Fluid Ounces (US)", "Жидк. унции (США)", "Рід. унції (США)", "fl oz", .0295735295625, 0}, {4, "Tablespoons (US)", "Ст. ложки (США)", "Ст. ложки (США)", "tbsp", .01478676478125, 0}, {4, "Teaspoons (US)", "Ч. ложки (США)", "Ч. ложки (США)", "tsp", .00492892159375, 0},
    {5, "Kilometers per Hour", "Километры в час", "Кілометри на годину", "km/h", 1 / 3.6, 0}, {5, "Meters per Second", "Метры в секунду", "Метри на секунду", "m/s", 1, 0}, {5, "Miles per Hour", "Мили в час", "Милі на годину", "mph", .44704, 0}, {5, "Knots", "Узлы", "Вузли", "kn", 1852 / 3600., 0},
    {6, "Hours", "Часы", "Години", "h", 3600, 0}, {6, "Minutes", "Минуты", "Хвилини", "min", 60, 0}, {6, "Seconds", "Секунды", "Секунди", "s", 1, 0}, {6, "Milliseconds", "Миллисекунды", "Мілісекунди", "ms", .001, 0},
    {6, "Days", "Дни", "Дні", "d", 86400, 0}, {6, "Weeks", "Недели", "Тижні", "wk", 604800, 0}, {6, "Years", "Годы", "Роки", "yr", 31556952, 0},
    {7, "Megabytes", "Мегабайты", "Мегабайти", "MB", 8e6, 0}, {7, "Gigabytes", "Гигабайты", "Гігабайти", "GB", 8e9, 0}, {7, "Terabytes", "Терабайты", "Терабайти", "TB", 8e12, 0}, {7, "Kilobytes", "Килобайты", "Кілобайти", "KB", 8e3, 0},
    {7, "Bytes", "Байты", "Байти", "B", 8, 0}, {7, "Bits", "Биты", "Біти", "bit", 1, 0}, {7, "Megabits", "Мегабиты", "Мегабіти", "Mb", 1e6, 0}, {7, "Mebibytes", "Мебибайты", "Мебібайти", "MiB", 8388608, 0}, {7, "Gibibytes", "Гибибайты", "Гібібайти", "GiB", 8589934592., 0},
    {8, "Kilojoules", "Килоджоули", "Кілоджоулі", "kJ", 1000, 0}, {8, "Joules", "Джоули", "Джоулі", "J", 1, 0}, {8, "Kilocalories", "Килокалории", "Кілокалорії", "kcal", 4184, 0}, {8, "Calories", "Калории", "Калорії", "cal", 4.184, 0},
    {8, "Kilowatt-Hours", "Киловатт-часы", "Кіловат-години", "kWh", 3.6e6, 0}, {8, "British Thermal Units", "Британские тепл. ед.", "Британські тепл. од.", "BTU", 1055.05585262, 0}, {8, "Electronvolts", "Электронвольты", "Електронвольти", "eV", 1.602176634e-19, 0},
    {9, "Kilowatts", "Киловатты", "Кіловати", "kW", 1000, 0}, {9, "Watts", "Ватты", "Вати", "W", 1, 0}, {9, "Megawatts", "Мегаватты", "Мегавати", "MW", 1e6, 0}, {9, "Horsepower", "Лошадиные силы", "Кінські сили", "hp", 745.69987158227, 0},
    {10, "Bars", "Бары", "Бари", "bar", 1e5, 0}, {10, "Kilopascals", "Килопаскали", "Кілопаскалі", "kPa", 1000, 0}, {10, "Pascals", "Паскали", "Паскалі", "Pa", 1, 0}, {10, "Atmospheres", "Атмосферы", "Атмосфери", "atm", 101325, 0},
    {10, "Millimeters of Mercury", "Мм рт. ст.", "Мм рт. ст.", "mmHg", 133.322387415, 0}, {10, "Pounds per Square Inch", "Фунты на кв. дюйм", "Фунти на кв. дюйм", "psi", 6894.757293168, 0},
    {11, "Newtons", "Ньютоны", "Ньютони", "N", 1, 0}, {11, "Kilonewtons", "Килоньютоны", "Кілоньютони", "kN", 1000, 0}, {11, "Kilograms-Force", "Килограмм-силы", "Кілограм-сили", "kgf", 9.80665, 0}, {11, "Pounds-Force", "Фунт-силы", "Фунт-сили", "lbf", 4.4482216152605, 0},
    {12, "Degrees", "Градусы", "Градуси", "°", G_PI / 180, 0}, {12, "Radians", "Радианы", "Радіани", "rad", 1, 0}, {12, "Gradians", "Грады", "Гради", "grad", G_PI / 200, 0}, {12, "Arc Minutes", "Угл. минуты", "Кут. хвилини", "′", G_PI / 10800, 0}, {12, "Arc Seconds", "Угл. секунды", "Кут. секунди", "″", G_PI / 648000, 0},
};
static Num converted(Num v) {
    const Unit *a = &UNIT[S.ua], *b = &UNIT[S.ub];
    return (v * a->k + a->off - b->off) / b->k;
}

/* ---- Saved state ---- */
static char *state_path(void) { return g_build_filename(g_get_user_config_dir(), "mac-calculator", "state.json", NULL); }
static void past_free(gpointer p) { g_free(((Past *)p)->expr); g_free(p); }
static void save(void) {
    JsonBuilder *b = json_builder_new();
    json_builder_begin_object(b);
#define I(n, v) json_builder_set_member_name(b, n); json_builder_add_int_value(b, v)
    I("mode", S.mode); I("base", S.base); I("deg", S.deg); I("rpn", S.rpn); I("bits", S.show_bits); I("side", S.show_side); I("convert", S.convert);
    I("unicode", S.unicode); I("from", S.ua); I("to", S.ub);
    json_builder_set_member_name(b, "history");
    json_builder_begin_array(b);
    for (guint i = 0; i < S.past->len; i++) {
        Past *p = S.past->pdata[i];
        char v[64];
        snprintf(v, sizeof v, "%.21Lg", p->v);
        json_builder_begin_object(b);
        json_builder_set_member_name(b, "expr"); json_builder_add_string_value(b, p->expr);
        json_builder_set_member_name(b, "value"); json_builder_add_string_value(b, v);
        I("at", p->at);
        json_builder_end_object(b);
    }
    json_builder_end_array(b);
    json_builder_end_object(b);
#undef I
    JsonNode *root = json_builder_get_root(b);
    JsonGenerator *g = json_generator_new();
    json_generator_set_root(g, root);
    char *path = state_path(), *dir = g_path_get_dirname(path);
    g_mkdir_with_parents(dir, 0700);
    json_generator_to_file(g, path, NULL);
    g_free(dir); g_free(path);
    g_object_unref(g); json_node_unref(root); g_object_unref(b);
}
static void load(void) {
    char *path = state_path();
    JsonParser *p = json_parser_new();
    S.base = 16; S.deg = TRUE; S.show_bits = TRUE; S.unicode = TRUE; S.ua = 0; S.ub = 1;
    if (json_parser_load_from_file(p, path, NULL) && JSON_NODE_HOLDS_OBJECT(json_parser_get_root(p))) {
        JsonObject *o = json_node_get_object(json_parser_get_root(p));
#define I(n, d) json_object_get_int_member_with_default(o, n, d)
        S.mode = CLAMP(I("mode", 0), 0, 2);
        S.base = I("base", 16); if (S.base != 8 && S.base != 10) S.base = 16;
        S.deg = I("deg", 1); S.rpn = I("rpn", 0); S.show_bits = I("bits", 1); S.show_side = I("side", 0); S.convert = I("convert", 0); S.unicode = I("unicode", 1);
        int n = G_N_ELEMENTS(UNIT), a = I("from", 0), b = I("to", 1);
        if (a >= 0 && b >= 0 && a < n && b < n && UNIT[a].cat == UNIT[b].cat) { S.ua = a; S.ub = b; }
        JsonArray *h = json_object_has_member(o, "history") && JSON_NODE_HOLDS_ARRAY(json_object_get_member(o, "history")) ? json_object_get_array_member(o, "history") : NULL;
        for (guint i = 0; h && i < json_array_get_length(h); i++) {
            JsonNode *e = json_array_get_element(h, i);
            if (!JSON_NODE_HOLDS_OBJECT(e)) continue;
            JsonObject *k = json_node_get_object(e);
            const char *x = json_object_get_string_member_with_default(k, "expr", "");
            if (!pango_parse_markup(x, -1, 0, NULL, NULL, NULL, NULL)) continue;
            Past *q = g_new0(Past, 1);
            q->expr = g_strdup(x);
            q->v = strtold(json_object_get_string_member_with_default(k, "value", "0"), NULL);
            q->at = json_object_get_int_member_with_default(k, "at", 0);
            g_ptr_array_add(S.past, q);
        }
#undef I
    }
    g_object_unref(p);
    g_free(path);
}

/* ---- History ---- */
static void build_side(void);
static void remember(char *expr, Num v) {
    Past *p = g_new0(Past, 1);
    p->expr = expr; p->v = v; p->at = g_get_real_time() / G_USEC_PER_SEC;
    g_ptr_array_add(S.past, p);
    if (S.past->len > 200) g_ptr_array_remove_index(S.past, 0);
    build_side();
    save();
}
static void clear_all(void) { g_array_set_size(S.toks, 0); S.done = S.bad = FALSE; }
static void past_use(GtkWidget *b G_GNUC_UNUSED, gpointer u) {
    Num v = ((Past *)u)->v;
    if (S.done) clear_all();
    if (LEN && ends(LEN - 1)) g_array_set_size(S.toks, operand());
    if (S.mode == M_PROG) push(unum((guint64)(gint64)v)); else push(num(v));
    refresh();
}
static void past_clear(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { g_ptr_array_set_size(S.past, 0); build_side(); save(); }
static void build_side(void) {
    if (!S.win) return;
    for (GtkWidget *w; (w = gtk_widget_get_first_child(S.side_list));) gtk_box_remove(GTK_BOX(S.side_list), w);
    if (!S.past->len) {
        GtkWidget *l = mac_label(MT("No History", "Нет истории", "Немає історії"), "ca-none", .5);
        gtk_widget_set_vexpand(l, TRUE);
        gtk_box_append(GTK_BOX(S.side_list), l);
    }
    GDateTime *now = g_date_time_new_now_local();
    int last = -1;
    for (int i = (int)S.past->len - 1; i >= 0; i--) {
        Past *p = S.past->pdata[i];
        GDateTime *at = g_date_time_new_from_unix_local(p->at);
        if (!at) continue;
        int days = 0, y, m, d;
        g_date_time_get_ymd(at, &y, &m, &d);
        GDateTime *a = g_date_time_new_local(y, m, d, 12, 0, 0);
        g_date_time_get_ymd(now, &y, &m, &d);
        GDateTime *n = g_date_time_new_local(y, m, d, 12, 0, 0);
        days = (int)round(g_date_time_difference(n, a) / (double)G_TIME_SPAN_DAY);
        int grp = days <= 0 ? 0 : days == 1 ? 1 : days <= 7 ? 2 : 3;
        if (grp != last) {
            const char *t[] = {MT("Today", "Сегодня", "Сьогодні"), MT("Yesterday", "Вчера", "Учора"), MT("Previous 7 Days", "Предыдущие 7 дней", "Попередні 7 днів"), MT("Earlier", "Ранее", "Раніше")};
            gtk_box_append(GTK_BOX(S.side_list), mac_label(t[grp], "ca-day", 0));
            last = grp;
        }
        g_date_time_unref(a); g_date_time_unref(n); g_date_time_unref(at);
        GtkWidget *b = gtk_button_new(), *v = mac_vbox(NULL), *e = mac_label("", "ca-pexpr", 0);
        char *mk = indexed(p->expr, 12);
        gtk_label_set_markup(GTK_LABEL(e), mk);
        g_free(mk);
        gtk_label_set_ellipsize(GTK_LABEL(e), PANGO_ELLIPSIZE_END);
        char *s = show(p->v);
        GtkWidget *r = mac_label(s, "ca-pres", 0);
        gtk_label_set_ellipsize(GTK_LABEL(r), PANGO_ELLIPSIZE_END);
        g_free(s);
        gtk_box_append(GTK_BOX(v), e); gtk_box_append(GTK_BOX(v), r);
        gtk_button_set_child(GTK_BUTTON(b), v);
        gtk_widget_add_css_class(b, "ca-past");
        g_signal_connect(b, "clicked", G_CALLBACK(past_use), p);
        gtk_box_append(GTK_BOX(S.side_list), b);
    }
    g_date_time_unref(now);
}

/* ---- What the keys do ---- */
static void start_from_answer(void) { /* the result becomes the first number of the next expression */
    if (!S.done) return;
    Num v = S.ans; guint64 u = (guint64)(gint64)v;
    gboolean bad = S.bad;
    clear_all();
    if (!bad) push(S.mode == M_PROG ? unum(u) : num(v));
}
static void digit(char c) {
    if (S.done) clear_all();
    if (S.mode == M_PROG) {
        int d = g_ascii_xdigit_value(c);
        if (d < 0 || d >= S.base) return;
        if (!LEN || TOK(LEN - 1).t != T_NUM || TOK(LEN - 1).shut) {
            if (LEN && ends(LEN - 1)) { if (TOK(LEN - 1).t != T_NUM) return; g_array_set_size(S.toks, LEN - 1); }
            Tok k = unum(0); k.shut = FALSE; push(k);
        }
        Tok *k = &TOK(LEN - 1);
        guint64 lim = S.base == 10 ? G_MAXINT64 : G_MAXUINT64;
        if (k->u > (lim - d) / S.base) return;
        k->u = k->u * S.base + d;
        k->v = (gint64)k->u;
        based(k->u, S.base, k->s, sizeof k->s);
        return;
    }
    if (!LEN || TOK(LEN - 1).t != T_NUM || TOK(LEN - 1).shut) {
        if (LEN && TOK(LEN - 1).t == T_NUM && TOK(LEN - 1).shut) push(tok(T_MUL));
        Tok k = tok(T_NUM); strcpy(k.s, "0"); push(k);
    }
    Tok *k = &TOK(LEN - 1);
    char *e = strchr(k->s, 'E');
    size_t n = strlen(k->s);
    if (c == '.' && (e || strchr(k->s, '.'))) return;
    if (e ? strlen(e) > 4 : n > 24) return;
    if (c != '.' && !strcmp(k->s, "0")) k->s[0] = c;
    else { k->s[n] = c; k->s[n + 1] = 0; }
    k->v = strtold(k->s, NULL);
}
static void oper(int t) {
    start_from_answer();
    if (!LEN) push(S.mode == M_PROG ? unum(0) : num(0));
    int l = TOK(LEN - 1).t;
    if (l == T_NEG) return;
    if (opens(l)) { if (t == T_SUB) push(tok(T_NEG)); return; }
    if (binary(l)) {
        if (t == T_SUB && ((l >= T_POW && l <= T_LOGY) || l == T_MUL || l == T_DIV) && S.mode != M_PROG) { push(tok(T_NEG)); return; }
        g_array_set_size(S.toks, LEN - 1);
    }
    push(tok(t));
}
static void wrap(int f) { /* sin of the number just typed, or of what comes next */
    start_from_answer();
    int at = operand();
    if (at < LEN) {
        if (TOK(at).t == T_LP && TOK(LEN - 1).t == T_RP) { TOK(at) = fun(f); return; }
        put(at, fun(f)); push(tok(T_RP));
    } else push(fun(f));
}
static void constant(int t) { if (S.done) clear_all(); push(tok(t)); }
static void raise_to(int t, Num y) { start_from_answer(); if (!ends(LEN - 1)) return; push(tok(t)); push(num(y)); }
static void base_to(Tok b) { /* eˣ */
    start_from_answer();
    int at = operand();
    if (at < LEN && LEN - at == 1) { Tok x = TOK(at); g_array_set_size(S.toks, at); push(b); push(tok(T_POW)); push(x); }
    else if (at < LEN) { put(at, b); put(at + 1, tok(T_POW)); put(at + 2, tok(T_LP)); push(tok(T_RP)); }
    else { push(b); push(tok(T_POW)); }
}
static guint64 rev(guint64 v, int unit) { /* swaps the halves of every pair of 8 or 16 bits */
    return unit == 8 ? ((v & 0x00FF00FF00FF00FFull) << 8) | ((v >> 8) & 0x00FF00FF00FF00FFull) : ((v & 0x0000FFFF0000FFFFull) << 16) | ((v >> 16) & 0x0000FFFF0000FFFFull);
}
static void change(int id) { /* programmer keys that act on the number at once */
    start_from_answer();
    if (!LEN) push(unum(0));
    int at = operand();
    if (at >= LEN) return;
    Num v; guint64 u;
    if (!value(&TOK(at), LEN - at, &v, &u)) return;
    switch (id) {
    case K_NOT: u = ~u; break;
    case K_NEG: u = -u; break;
    case K_SHL1: u <<= 1; break;
    case K_SHR1: u >>= 1; break;
    case K_ROL: u = u << 1 | u >> 63; break;
    case K_ROR: u = u >> 1 | u << 63; break;
    case K_FLIP8: u = rev(u, 8); break;
    case K_FLIP16: u = rev(u, 16); break;
    }
    g_array_set_size(S.toks, at);
    push(unum(u));
}
static void equals(void) {
    if (S.done) { /* again: repeats the last step */
        int d = 0, at = -1;
        for (int i = 0; i < LEN; i++) { int t = TOK(i).t; if (opens(t)) d++; else if (t == T_RP) d--; else if (!d && t >= T_ADD) at = i; }
        if (S.bad || at < 0) return;
        GArray *tail = g_array_new(FALSE, FALSE, sizeof(Tok));
        g_array_append_vals(tail, &TOK(at), LEN - at);
        start_from_answer();
        g_array_append_vals(S.toks, tail->data, tail->len);
        g_array_free(tail, TRUE);
    }
    while (LEN && (binary(TOK(LEN - 1).t) || opens(TOK(LEN - 1).t) || TOK(LEN - 1).t == T_NEG)) g_array_set_size(S.toks, LEN - 1);
    if (!LEN) return;
    for (int d = depth(); d > 0; d--) push(tok(T_RP));
    Num v; guint64 u;
    gboolean ok = value(&TOK(0), LEN, &v, &u);
    if (ok && LEN == 1 && TOK(0).t == T_NUM) { TOK(0).shut = TRUE; return; }
    S.done = TRUE; S.bad = !ok; S.ans = v;
    if (S.mode == M_PROG) S.ans = (gint64)u;
    if (ok && S.mode != M_PROG) remember(markup(), v);
}
static void back(void) {
    if (S.done) { S.done = S.bad = FALSE; return; }
    if (!LEN) return;
    Tok *k = &TOK(LEN - 1);
    if (k->t == T_NUM && S.mode == M_PROG) {
        k->shut = FALSE;
        if (S.base == 10 && (gint64)k->u < 0) k->u = 0;
        k->u /= S.base; k->v = (gint64)k->u;
        if (k->u) { based(k->u, S.base, k->s, sizeof k->s); return; }
    } else if (k->t == T_NUM && strlen(k->s) > 1 && !(k->s[0] == '-' && !k->s[2])) {
        k->s[strlen(k->s) - 1] = 0;
        k->shut = FALSE;
        size_t n = strlen(k->s);
        if (k->s[n - 1] == '-' && n > 1) k->s[--n] = 0;
        k->v = strtold(k->s, NULL);
        return;
    }
    g_array_set_size(S.toks, LEN - 1);
}
static void sign(void) {
    start_from_answer();
    if (LEN && TOK(LEN - 1).t == T_NUM && !TOK(LEN - 1).shut) {
        Tok *k = &TOK(LEN - 1);
        char *e = strchr(k->s, 'E');
        if (e) {
            char t[72];
            snprintf(t, sizeof t, "%.*sE%s%s", (int)(e - k->s), k->s, e[1] == '-' ? "" : "-", e[1] == '-' ? e + 2 : e + 1);
            g_strlcpy(k->s, t, sizeof k->s);
            k->v = strtold(k->s, NULL);
            return;
        }
    }
    int at = operand();
    if (at >= LEN) { if (LEN && TOK(LEN - 1).t == T_NEG) g_array_set_size(S.toks, LEN - 1); else push(tok(T_NEG)); return; }
    if (TOK(at).t == T_NEG) g_array_remove_index(S.toks, at);
    else if (TOK(at).t == T_NUM && TOK(at).s[0] == '-') { Tok *k = &TOK(at); memmove(k->s, k->s + 1, strlen(k->s)); k->v = -k->v; }
    else put(at, tok(T_NEG));
}

/* Reverse Polish notation: the number being typed is in the tokens, the rest is on the stack */
static void rpn_take(void) {
    if (!LEN) return;
    Num v; guint64 u;
    value(&TOK(0), LEN, &v, &u);
    g_array_append_val(S.stack, v);
    g_array_set_size(S.toks, 0);
}
static Num rpn_pop(void) {
    if (!S.stack->len) return 0;
    Num v = g_array_index(S.stack, Num, S.stack->len - 1);
    g_array_set_size(S.stack, S.stack->len - 1);
    return v;
}
static void rpn_two(int t) {
    rpn_take();
    if (S.stack->len < 2) return;
    Num y = rpn_pop(), x = rpn_pop(), v; guint64 u;
    Tok k[3] = {num(x), tok(t), num(y)};
    if (!value(k, 3, &v, &u)) v = NAN;
    g_array_append_val(S.stack, v);
}
static void rpn_one(Tok a, Tok b, gboolean before) {
    rpn_take();
    if (!S.stack->len) return;
    Num v; guint64 u;
    Tok x = num(rpn_pop()), k[3] = {before ? a : x, before ? (a.t == T_FN ? x : b) : a, before ? (a.t == T_FN ? tok(T_RP) : x) : b};
    if (!value(k, !before && b.t == T_RP ? 2 : 3, &v, &u)) v = NAN;
    g_array_append_val(S.stack, v);
}
static gboolean rpn_key(int id) {
    Tok none = tok(T_RP);
    if (id >= K_FN) { rpn_one(fun(id - K_FN), none, TRUE); return TRUE; }
    switch (id) {
    case '+': rpn_two(T_ADD); break;
    case '-': rpn_two(T_SUB); break;
    case '*': rpn_two(T_MUL); break;
    case '/': rpn_two(T_DIV); break;
    case K_POW: rpn_two(T_POW); break;
    case K_RPOW: rpn_two(T_RPOW); break;
    case K_ROOT: rpn_two(T_ROOT); break;
    case K_LOGY: rpn_two(T_LOGY); break;
    case K_SQ: rpn_one(tok(T_POW), num(2), FALSE); break;
    case K_CUBE: rpn_one(tok(T_POW), num(3), FALSE); break;
    case K_FACT: rpn_one(tok(T_FACT), none, FALSE); break;
    case '%': rpn_one(tok(T_PCT), none, FALSE); break;
    case K_INV: rpn_one(num(1), tok(T_DIV), TRUE); break;
    case K_EXP: rpn_one(tok(T_E), tok(T_POW), TRUE); break;
    case K_10X: rpn_one(num(10), tok(T_POW), TRUE); break;
    case K_2X: rpn_one(num(2), tok(T_POW), TRUE); break;
    case K_EQ:
        if (LEN) rpn_take();
        else if (S.stack->len) { Num v = g_array_index(S.stack, Num, S.stack->len - 1); g_array_append_val(S.stack, v); }
        break;
    case '(': rpn_take(); if (S.stack->len > 1) { Num y = rpn_pop(), x = rpn_pop(); g_array_append_val(S.stack, y); g_array_append_val(S.stack, x); } break; /* swap */
    case ')': if (LEN) g_array_set_size(S.toks, 0); else rpn_pop(); break; /* drop */
    case K_SIGN: if (LEN) return FALSE; if (S.stack->len) { Num v = -rpn_pop(); g_array_append_val(S.stack, v); } break;
    case K_BACK: if (LEN) return FALSE; rpn_pop(); break;
    case K_CLEAR: if (LEN) g_array_set_size(S.toks, 0); else g_array_set_size(S.stack, 0); break;
    case K_PI: case K_EUL: rpn_take(); push(tok(id == K_PI ? T_PI : T_E)); rpn_take(); break;
    case K_MR: case K_RAND: rpn_take(); return FALSE;
    default: return FALSE;
    }
    return TRUE;
}

static void press(int id) {
    Num v; guint64 u;
    if (S.rpn && S.mode != M_PROG && rpn_key(id)) { refresh(); return; }
    if (id < 128 && (g_ascii_isxdigit(id) || id == '.')) digit((char)id);
    else if (id >= K_FN) wrap(id - K_FN);
    else switch (id) {
    case '+': oper(T_ADD); break;
    case '-': if (!LEN && !S.done && S.mode != M_PROG) push(tok(T_NEG)); else oper(T_SUB); break;
    case '*': oper(T_MUL); break;
    case '/': oper(T_DIV); break;
    case K_MOD: oper(T_MOD); break;
    case K_AND: oper(T_AND); break;
    case K_OR: oper(T_OR); break;
    case K_XOR: oper(T_XOR); break;
    case K_NOR: oper(T_NOR); break;
    case K_SHL: oper(T_SHL); break;
    case K_SHR: oper(T_SHR); break;
    case K_POW: case K_RPOW: case K_ROOT: case K_LOGY:
        start_from_answer();
        if (ends(LEN - 1)) push(tok(id == K_POW ? T_POW : id == K_RPOW ? T_RPOW : id == K_ROOT ? T_ROOT : T_LOGY));
        break;
    case '%': case K_FACT: start_from_answer(); if (ends(LEN - 1)) push(tok(id == '%' ? T_PCT : T_FACT)); break;
    case '(': if (S.done) clear_all(); if (S.mode == M_PROG && ends(LEN - 1)) break; push(tok(T_LP)); break;
    case ')': if (!S.done && depth() > 0 && ends(LEN - 1)) push(tok(T_RP)); break;
    case K_SQ: raise_to(T_POW, 2); break;
    case K_CUBE: raise_to(T_POW, 3); break;
    case K_EXP: base_to(tok(T_E)); break;
    case K_10X: base_to(num(10)); break;
    case K_2X: base_to(num(2)); break;
    case K_INV: {
        start_from_answer();
        int at = operand();
        if (at >= LEN) { push(num(1)); push(tok(T_DIV)); }
        else if (at == 0) { put(0, num(1)); put(1, tok(T_DIV)); }
        else { put(at, tok(T_LP)); put(at + 1, num(1)); put(at + 2, tok(T_DIV)); push(tok(T_RP)); }
        break;
    }
    case K_EE:
        start_from_answer();
        if (!LEN || TOK(LEN - 1).t != T_NUM) break;
        if (!strchr(TOK(LEN - 1).s, 'E')) { g_strlcat(TOK(LEN - 1).s, "E", sizeof TOK(0).s); TOK(LEN - 1).shut = FALSE; }
        break;
    case K_PI: constant(T_PI); break;
    case K_EUL: constant(T_E); break;
    case K_RAND: if (S.done) clear_all(); if (LEN && TOK(LEN - 1).t == T_NUM) g_array_set_size(S.toks, LEN - 1); push(num(roundl(g_random_double() * 1e12) / 1e12L)); break;
    case K_RAD: S.deg = !S.deg; save(); build_keys(); break;
    case K_2ND: S.second = !S.second; build_keys(); break;
    case K_SIGN: sign(); break;
    case K_BACK: back(); break;
    case K_CLEAR: clear_all(); break;
    case K_EQ: equals(); break;
    case K_MC: S.has_mem = FALSE; S.mem = 0; break;
    case K_MPLUS: case K_MMINUS: if (current(&v, &u)) { S.mem += id == K_MPLUS ? v : -v; S.has_mem = TRUE; } break;
    case K_MR: if (S.done) clear_all(); if (LEN && ends(LEN - 1)) g_array_set_size(S.toks, operand()); push(num(S.mem)); break;
    case K_FF: digit('F'); digit('F'); break;
    case K_00: digit('0'); digit('0'); break;
    default: change(id); break;
    }
    refresh();
}

/* ---- Keys ---- */
static void key_clicked(GtkWidget *b G_GNUC_UNUSED, gpointer u) { press(GPOINTER_TO_INT(u)); }
static void root_draw(GtkDrawingArea *a, cairo_t *c, int w, int h, gpointer u) {
    GdkRGBA k;
    gtk_widget_get_color(GTK_WIDGET(a), &k);
    gdk_cairo_set_source_rgba(c, &k);
    PangoLayout *l = gtk_widget_create_pango_layout(GTK_WIDGET(a), NULL);
    const char *n = u;
    char *m = g_strdup_printf("<span size=\"9pt\">x</span>");
    int tw, th;
    cairo_translate(c, w / 2.0, h / 2.0);
    cairo_set_line_width(c, 1.15);
    cairo_move_to(c, -6, 1); cairo_line_to(c, -3.8, -.2); cairo_line_to(c, -1.2, 6.4); cairo_line_to(c, 2, -7.4); cairo_line_to(c, 11.5, -7.4); cairo_stroke(c);
    pango_layout_set_markup(l, m, -1);
    pango_layout_get_pixel_size(l, &tw, &th);
    cairo_move_to(c, 6.6 - tw / 2.0, -th / 2.0 + .6);
    pango_cairo_show_layout(c, l);
    g_free(m);
    m = g_strdup_printf("<span size=\"6.2pt\">%s</span>", n);
    pango_layout_set_markup(l, m, -1);
    pango_layout_get_pixel_size(l, &tw, &th);
    cairo_move_to(c, -6.6 - tw / 2.0, -th / 2.0 - 4.2);
    pango_cairo_show_layout(c, l);
    g_free(m);
    g_object_unref(l);
}
enum { C_NUM, C_FN, C_TOP, C_OP };
static GtkWidget *key(int id, const char *text, int cls, int col, int row) {
    static const char *css[] = {"num", "fn", "top", "op"};
    GtkWidget *b = gtk_button_new(), *c;
    int w = S.mode == M_BASIC ? 48 : S.mode == M_SCI ? 60 : 61;
    if (id == K_BACK) c = mac_glyph(G_BACKSPACE, 23);
    else if (id == K_SIGN) c = mac_glyph(G_PLUSMINUS, 22);
    else if (*text == '\1') { c = gtk_drawing_area_new(); gtk_widget_set_size_request(c, 34, 24); gtk_widget_set_halign(c, GTK_ALIGN_CENTER); gtk_widget_set_valign(c, GTK_ALIGN_CENTER); gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(c), root_draw, (gpointer)(text + 1), NULL); }
    else { char *m = indexed(text, 14.5); c = gtk_label_new(NULL); gtk_label_set_markup(GTK_LABEL(c), m); g_free(m); }
    gtk_button_set_child(GTK_BUTTON(b), c);
    gtk_widget_set_size_request(b, w, 48);
    gtk_widget_add_css_class(b, "ca-key");
    gtk_widget_add_css_class(b, css[cls]);
    gtk_widget_set_focusable(b, FALSE);
    g_signal_connect(b, "clicked", G_CALLBACK(key_clicked), GINT_TO_POINTER(id));
    gtk_grid_attach(GTK_GRID(S.keys), b, col, row, 1, 1);
    g_hash_table_insert(S.btn, GINT_TO_POINTER(id), b);
    if (id == K_CLEAR) S.clear = c;
    return b;
}
static void build_keys(void) {
    for (GtkWidget *w; (w = gtk_widget_get_first_child(S.keys));) gtk_grid_remove(GTK_GRID(S.keys), w);
    g_hash_table_remove_all(S.btn);
    static const char *D[] = {"0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "A", "B", "C", "D", "E", "F"};
    static const struct { int id; const char *t; } P[6][3] = {
        {{K_BACK, ""}, {'(', "("}, {')', ")"}}, {{K_AND, "AND"}, {K_OR, "OR"}, {K_XOR, "XOR"}}, {{K_NOR, "NOR"}, {K_SHL1, "&lt;&lt;"}, {K_SHR1, "&gt;&gt;"}},
        {{K_NOT, "NOT"}, {K_SHL, "X&lt;&lt;Y"}, {K_SHR, "X&gt;&gt;Y"}}, {{K_NEG, "NEG"}, {K_ROL, "RoL"}, {K_ROR, "RoR"}}, {{K_MOD, "mod"}, {K_FLIP8, "flip<sub>8</sub>"}, {K_FLIP16, "flip<sub>16</sub>"}}};
    static const int PD[5][3] = {{13, 14, 15}, {10, 11, 12}, {7, 8, 9}, {4, 5, 6}, {1, 2, 3}};
    static const struct { int id; const char *t; } O[] = {{'/', "÷"}, {'*', "×"}, {'-', "−"}, {'+', "+"}, {K_EQ, "="}};
    gboolean rpn = S.rpn && S.mode != M_PROG;
    if (S.mode == M_PROG) {
        for (int r = 0; r < 6; r++) for (int c = 0; c < 3; c++) key(P[r][c].id, P[r][c].t, C_FN, c, r);
        for (int r = 0; r < 5; r++) for (int c = 0; c < 3; c++) gtk_widget_set_sensitive(key(D[PD[r][c]][0], D[PD[r][c]], C_NUM, 3 + c, r), PD[r][c] < S.base);
        gtk_widget_set_sensitive(key(K_FF, "FF", C_NUM, 3, 5), S.base == 16);
        key('0', "0", C_NUM, 4, 5); key(K_00, "00", C_NUM, 5, 5);
        key(K_CLEAR, "AC", C_TOP, 6, 0);
        for (int i = 0; i < 5; i++) key(O[i].id, O[i].t, C_OP, 6, i + 1);
        return;
    }
    int x = 0;
    if (S.mode == M_SCI) {
#define F(f) (K_FN + (f))
        const struct { int id; const char *t; int id2; const char *t2; } K[5][6] = {
            {{'(', rpn ? "swap" : "(", 0, 0}, {')', rpn ? "drop" : ")", 0, 0}, {K_MC, "mc", 0, 0}, {K_MPLUS, "m+", 0, 0}, {K_MMINUS, "m−", 0, 0}, {K_MR, "mr", 0, 0}},
            {{K_2ND, "2<sup>nd</sup>", 0, 0}, {K_SQ, "x<sup>2</sup>", 0, 0}, {K_CUBE, "x<sup>3</sup>", 0, 0}, {K_POW, "x<sup>y</sup>", 0, 0}, {K_EXP, ITALIC_E "<sup>x</sup>", K_RPOW, "y<sup>x</sup>"}, {K_10X, "10<sup>x</sup>", K_2X, "2<sup>x</sup>"}},
            {{K_INV, "<sup>1</sup>⁄<sub>x</sub>", 0, 0}, {F(F_SQRT), "\0012", 0, 0}, {F(F_CBRT), "\0013", 0, 0}, {K_ROOT, "\001y", 0, 0}, {F(F_LN), "ln", K_LOGY, "log<sub>y</sub>"}, {F(F_LOG), "log<sub>10</sub>", F(F_LOG2), "log<sub>2</sub>"}},
            {{K_FACT, "x!", 0, 0}, {F(F_SIN), "sin", F(F_ASIN), "sin<sup>−1</sup>"}, {F(F_COS), "cos", F(F_ACOS), "cos<sup>−1</sup>"}, {F(F_TAN), "tan", F(F_ATAN), "tan<sup>−1</sup>"}, {K_EUL, ITALIC_E, 0, 0}, {K_EE, "EE", 0, 0}},
            {{K_RAND, "Rand", 0, 0}, {F(F_SINH), "sinh", F(F_ASINH), "sinh<sup>−1</sup>"}, {F(F_COSH), "cosh", F(F_ACOSH), "cosh<sup>−1</sup>"}, {F(F_TANH), "tanh", F(F_ATANH), "tanh<sup>−1</sup>"}, {K_PI, "π", 0, 0}, {K_RAD, S.deg ? "Rad" : "Deg", 0, 0}}};
        for (int r = 0; r < 5; r++) for (int c = 0; c < 6; c++) {
            gboolean two = S.second && K[r][c].id2;
            GtkWidget *b = key(two ? K[r][c].id2 : K[r][c].id, two ? K[r][c].t2 : K[r][c].t, C_FN, c, r);
            if (K[r][c].id == K_2ND && S.second) gtk_widget_add_css_class(b, "on");
        }
        x = 6;
    }
    key(K_BACK, "", C_TOP, x, 0); key(K_CLEAR, "AC", C_TOP, x + 1, 0); key('%', "%", C_TOP, x + 2, 0);
    for (int i = 1; i < 10; i++) key('0' + i, D[i], C_NUM, x + (i - 1) % 3, 3 - (i - 1) / 3);
    key(K_SIGN, "", C_NUM, x, 4); key('0', "0", C_NUM, x + 1, 4); key('.', S.dec, C_NUM, x + 2, 4);
    for (int i = 0; i < 5; i++) key(O[i].id, i == 4 && rpn ? "↵" : O[i].t, C_OP, x + 3, i);
}

/* ---- Display ---- */
static void line(GtkWidget *w, cairo_t *c, const char *m, double size, double min, double right, double y, double width, double alpha) {
    GdkRGBA k;
    gtk_widget_get_color(w, &k);
    PangoLayout *l = gtk_widget_create_pango_layout(w, NULL);
    PangoFontDescription *d = pango_font_description_copy(pango_context_get_font_description(gtk_widget_get_pango_context(w)));
    pango_font_description_set_weight(d, PANGO_WEIGHT_NORMAL);
    int tw, th;
    for (;; size = MAX(min, size * .95)) {
        pango_font_description_set_absolute_size(d, size * PANGO_SCALE);
        pango_layout_set_font_description(l, d);
        char *t = indexed(m, size);
        pango_layout_set_markup(l, t, -1);
        g_free(t);
        pango_layout_get_pixel_size(l, &tw, &th);
        if (tw <= width || size <= min) break;
    }
    cairo_save(c);
    cairo_rectangle(c, right - width, y - 40, width + 2, 80);
    cairo_clip(c);
    int base = pango_layout_get_baseline(l) / PANGO_SCALE;
    cairo_push_group(c);
    cairo_set_source_rgba(c, k.red, k.green, k.blue, k.alpha);
    cairo_move_to(c, right - tw, y + size * .36 - base);
    pango_cairo_show_layout(c, l);
    cairo_pop_group_to_source(c);
    if (tw > width) { /* fades away at the left */
        cairo_pattern_t *f = cairo_pattern_create_linear(right - width, 0, right - width + 28, 0);
        cairo_pattern_add_color_stop_rgba(f, 0, 0, 0, 0, 0);
        cairo_pattern_add_color_stop_rgba(f, 1, 0, 0, 0, alpha);
        cairo_mask(c, f);
        cairo_pattern_destroy(f);
    } else cairo_paint_with_alpha(c, alpha);
    cairo_restore(c);
    pango_font_description_free(d);
    g_object_unref(l);
}
static char *glyph_of(guint64 u) {
    if (!u || u > 0x10FFFF || !g_unichar_validate((gunichar)u)) return NULL;
    if (!S.unicode && u > 0x7F) return NULL;
    static const char *low[] = {"NUL", "SOH", "STX", "ETX", "EOT", "ENQ", "ACK", "BEL", "BS", "TAB", "LF", "VT", "FF", "CR", "SO", "SI", "DLE", "DC1", "DC2", "DC3", "DC4", "NAK", "SYN", "ETB", "CAN", "EM", "SUB", "ESC", "FS", "GS", "RS", "US", "␣"};
    if (u <= 32) return g_strdup(low[u]);
    if (u == 127) return g_strdup("DEL");
    if (!g_unichar_isprint((gunichar)u)) return NULL;
    char b[8] = {0};
    g_unichar_to_utf8((gunichar)u, b);
    return g_markup_escape_text(b, -1);
}
static void draw_screen(GtkDrawingArea *a, cairo_t *c, int w, int h G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    GtkWidget *W = GTK_WIDGET(a);
    double right = w - (S.mode == M_BASIC ? 11 : 13), width = w - 24, top = 20.5, y = 55.5;
    Num v = 0; guint64 n = 0;
    char *m;
    if (S.rpn && S.mode != M_PROG) {
        int k = (int)S.stack->len, i = k - 1;
        if (LEN) m = markup();
        else m = i >= 0 ? show(g_array_index(S.stack, Num, i--)) : g_strdup("0");
        line(W, c, m, 32, 15, right, y, width, 1);
        g_free(m);
        for (int r = 0; r < 2 && i >= 0; r++, i--) {
            m = show(g_array_index(S.stack, Num, i));
            line(W, c, m, r ? 13 : 19, 11, right, r ? 3.5 : 24, width, r ? .35 : .55);
            g_free(m);
        }
        return;
    }
    m = markup();
    if (S.mode == M_PROG) {
        gboolean ok = current(&v, &n);
        char *g = ok ? glyph_of(n) : NULL;
        double left = 0;
        if (g) {
            PangoLayout *l = gtk_widget_create_pango_layout(W, NULL);
            char *t = g_strdup_printf("<span size=\"%s\">%s</span>", g_utf8_strlen(g, -1) > 1 && *g != '&' ? "7.5pt" : "11pt", g);
            int tw, th;
            GdkRGBA k;
            gtk_widget_get_color(W, &k);
            pango_layout_set_markup(l, t, -1);
            pango_layout_get_pixel_size(l, &tw, &th);
            cairo_set_source_rgba(c, k.red, k.green, k.blue, .18);
            mg_round(c, 11, y - 7, MAX(18, tw + 6), 18, 3.5);
            cairo_fill(c);
            cairo_set_source_rgba(c, k.red, k.green, k.blue, .9);
            cairo_move_to(c, 11 + (MAX(18, tw + 6) - tw) / 2.0, y + 2 - th / 2.0);
            pango_cairo_show_layout(c, l);
            left = MAX(18, tw + 6) + 6;
            g_free(t);
            g_object_unref(l);
        }
        char t[72], *r;
        based(n, S.base, t, sizeof t);
        char *nice = S.base == 10 ? pretty(t) : g_strdup(t);
        if (S.done) line(W, c, m, 19, 12, right, top, width, .55);
        if (S.done && S.bad) r = g_strdup(MT("Not a number", "Ошибка", "Помилка"));
        else r = g_strdup_printf("%s<span weight=\"bold\"><sub>%d</sub></span>", S.done ? nice : m, S.base);
        line(W, c, r, 33, 14, right, y, width - left, 1);
        g_free(nice); g_free(r); g_free(g);
    } else if (S.done) {
        char *r = S.bad ? g_strdup(MT("Not a number", "Ошибка", "Помилка")) : show(S.ans);
        line(W, c, m, 21, 12, right, top, width, .55);
        line(W, c, r, 32, 14, right, y, width, 1);
        g_free(r);
    } else line(W, c, m, S.mode == M_SCI ? 34 : 32, 15, right, y, width, 1);
    if (S.mode == M_SCI) line(W, c, S.deg ? "Deg" : "Rad", 11, 11, 13 + 24, 60, 24, .5);
    if (S.has_mem && S.mode != M_PROG) line(W, c, "M", 11, 11, S.mode == M_SCI ? 58 : 24, S.mode == M_SCI ? 60 : 26, 16, .5);
    g_free(m);
}
static void draw_bits(GtkDrawingArea *a, cairo_t *c, int w, int h G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    Num v; guint64 n = 0;
    GdkRGBA k;
    gtk_widget_get_color(GTK_WIDGET(a), &k);
    current(&v, &n);
    PangoLayout *l = gtk_widget_create_pango_layout(GTK_WIDGET(a), NULL);
    double cell = 34, step = (w - 24 - cell) / 7.0;
    for (int i = 0; i < 16; i++) {
        double x = 12 + i % 8 * step, y = i / 8 * 33;
        for (int b = 0; b < 4; b++) {
            int bit = 63 - i * 4 - b;
            gboolean on = n >> bit & 1;
            char *t = g_strdup_printf("<span size=\"9.6pt\">%d</span>", on);
            pango_layout_set_markup(l, t, -1);
            cairo_set_source_rgba(c, k.red, k.green, k.blue, on ? .95 : .5);
            cairo_move_to(c, x + b * 8.6, y);
            pango_cairo_show_layout(c, l);
            g_free(t);
        }
        static const int mark[] = {63, -1, -1, -1, 47, -1, -1, 32, 31, -1, -1, -1, 15, -1, -1, 0};
        if (mark[i] < 0) continue;
        char *t = g_strdup_printf("<span size=\"7.2pt\">%d</span>", mark[i]);
        int tw;
        pango_layout_set_markup(l, t, -1);
        pango_layout_get_pixel_size(l, &tw, NULL);
        cairo_set_source_rgba(c, k.red, k.green, k.blue, .85);
        cairo_move_to(c, i % 8 == 7 ? x + cell - tw : x, y + 14.5);
        pango_cairo_show_layout(c, l);
        g_free(t);
    }
    g_object_unref(l);
}
static void bit_click(GtkGestureClick *g, int n G_GNUC_UNUSED, double x, double y, gpointer u G_GNUC_UNUSED) {
    int w = gtk_widget_get_width(gtk_event_controller_get_widget(GTK_EVENT_CONTROLLER(g)));
    double cell = 34, step = (w - 24 - cell) / 7.0;
    int i = (int)((x - 12) / step), b = (int)((x - 12 - i * step) / 8.6), r = y >= 33;
    if (x < 12 || i > 7 || b > 3) return;
    Num v; guint64 q;
    if (!current(&v, &q)) return;
    q ^= 1ull << (63 - (r * 8 + i) * 4 - b);
    if (S.done) clear_all();
    g_array_set_size(S.toks, operand());
    push(unum(q));
    refresh();
}

/* ---- Conversion ---- */
static void unit_pick(GtkWidget *b, gpointer u) {
    int i = GPOINTER_TO_INT(g_object_get_data(G_OBJECT(b), "idx"));
    if (!u) {
        if (UNIT[i].cat != UNIT[S.ua].cat) { S.ub = i ? i + 1 : 1; for (guint k = 0; k < G_N_ELEMENTS(UNIT); k++) if (UNIT[k].cat == UNIT[i].cat && (int)k != i) { S.ub = k; break; } }
        else if (i == S.ub) S.ub = S.ua;
        S.ua = i;
    } else { if (i == S.ua) S.ua = S.ub; S.ub = i; }
    save();
    refresh();
}
static void unit_menu(GtkWidget *b, gpointer u) {
    GtkWidget *m = mac_menu(b), *box = gtk_popover_get_child(GTK_POPOVER(m)), *sc = gtk_scrolled_window_new();
    int cat = -1, now = u ? S.ub : S.ua;
    for (guint i = 0; i < G_N_ELEMENTS(UNIT); i++) {
        const Unit *k = &UNIT[i];
        if (u && k->cat != UNIT[S.ua].cat) continue;
        if (k->cat != cat) { cat = k->cat; gtk_box_append(GTK_BOX(box), mac_label(MT(CAT[cat][0], CAT[cat][1], CAT[cat][2]), "ca-head", 0)); }
        GtkWidget *r = mac_menu_add(m, MT(k->en, k->ru, k->uk), (int)i == now, G_CALLBACK(unit_pick), u);
        g_object_set_data(G_OBJECT(r), "idx", GINT_TO_POINTER(i));
    }
    g_object_ref(box);
    gtk_popover_set_child(GTK_POPOVER(m), NULL);
    gtk_scrolled_window_set_policy(GTK_SCROLLED_WINDOW(sc), GTK_POLICY_NEVER, GTK_POLICY_AUTOMATIC);
    gtk_scrolled_window_set_propagate_natural_height(GTK_SCROLLED_WINDOW(sc), TRUE);
    gtk_scrolled_window_set_max_content_height(GTK_SCROLLED_WINDOW(sc), 320);
    gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(sc), box);
    g_object_unref(box);
    gtk_popover_set_child(GTK_POPOVER(m), sc);
    gtk_popover_set_position(GTK_POPOVER(m), GTK_POS_BOTTOM);
    gtk_popover_popup(GTK_POPOVER(m));
}
static void unit_swap(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { int t = S.ua; S.ua = S.ub; S.ub = t; save(); refresh(); }
static void draw_conv(GtkDrawingArea *a, cairo_t *c, int w, int h, gpointer u) {
    Num v; guint64 n;
    gboolean ok = current(&v, &n);
    char *m = !u ? (S.done || (S.rpn && !LEN) ? show(v) : markup()) : ok ? show(converted(v)) : g_strdup("—");
    line(GTK_WIDGET(a), c, m, 24, 11, w - 2, h / 2.0, w - 4, u ? 1 : .6);
    g_free(m);
}

static void refresh(void) {
    if (!S.win) return;
    gboolean conv = S.convert && S.mode != M_PROG;
    gtk_widget_set_visible(S.conv, conv);
    gtk_widget_set_visible(S.screen, !conv);
    if (conv) for (int i = 0; i < 2; i++) {
        const Unit *k = &UNIT[i ? S.ub : S.ua];
        gtk_label_set_text(GTK_LABEL(g_object_get_data(G_OBJECT(S.cu[i]), "l")), S.mode == M_BASIC ? k->sym : MT(k->en, k->ru, k->uk));
        gtk_widget_queue_draw(S.cv[i]);
    }
    gtk_widget_queue_draw(S.screen);
    gtk_widget_queue_draw(S.bits);
    gboolean rpn = S.rpn && S.mode != M_PROG;
    if (S.clear) gtk_label_set_text(GTK_LABEL(S.clear), LEN && !S.done && !(rpn && !LEN) ? "C" : "AC");
    GtkWidget *mr = g_hash_table_lookup(S.btn, GINT_TO_POINTER(K_MR)), *mc = g_hash_table_lookup(S.btn, GINT_TO_POINTER(K_MC));
    if (mr) { gtk_widget_set_sensitive(mr, S.has_mem); gtk_widget_set_sensitive(mc, S.has_mem); }
    /* what a screen reader says */
    Num v; guint64 u;
    char *s = current(&v, &u) ? show(v) : g_strdup("");
    gtk_accessible_update_property(GTK_ACCESSIBLE(S.screen), GTK_ACCESSIBLE_PROPERTY_LABEL, s, -1);
    g_free(s);
}

/* ---- Window ---- */
static void side_toggle(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { S.show_side = !S.show_side; apply_mode(); save(); }
static void set_mode(int m) {
    if (m == S.mode) return;
    Num v; guint64 u;
    gboolean ok = current(&v, &u), some = LEN || S.done;
    if ((m == M_PROG) != (S.mode == M_PROG)) {
        clear_all();
        S.mode = m;
        if (ok && some && v != 0) push(m == M_PROG ? unum(fabsl(v) < 9.2e18L ? (guint64)(gint64)v : 0) : num(v));
    }
    S.mode = m;
    S.second = FALSE;
    apply_mode();
    save();
}
static void mode_pick(GtkWidget *b G_GNUC_UNUSED, gpointer u) { set_mode(GPOINTER_TO_INT(u)); }
static void conv_pick(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { S.convert = !S.convert; save(); refresh(); }
static void rpn_pick(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    Num v; guint64 n;
    gboolean ok = current(&v, &n), some = LEN || S.done;
    S.rpn = !S.rpn;
    clear_all();
    g_array_set_size(S.stack, 0);
    if (ok && some) { if (S.rpn) g_array_append_val(S.stack, v); else push(num(v)); }
    build_keys(); save(); refresh();
}
static void notes_pick(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    GDesktopAppInfo *a = g_desktop_app_info_new("org.macw1y.Notes.desktop");
    if (!a) return;
    gboolean math = g_strv_contains(g_desktop_app_info_list_actions(a), "math-note");
    if (math) g_desktop_app_info_launch_action(a, "math-note", NULL);
    else g_app_info_launch(G_APP_INFO(a), NULL, NULL, NULL);
    g_object_unref(a);
}
static GtkWidget *mode_row(GtkWidget *m, GtkWidget *icon, const char *text, gboolean on, GCallback cb, gpointer d) {
    GtkWidget *b = mac_menu_add(m, text, on, cb, d), *row = gtk_button_get_child(GTK_BUTTON(b));
    if (!icon) icon = mac_hbox(NULL);
    gtk_widget_set_size_request(icon, 22, 18);
    gtk_box_insert_child_after(GTK_BOX(row), icon, gtk_widget_get_first_child(row));
    return b;
}
static void mode_menu(GtkWidget *b, gpointer u G_GNUC_UNUSED) {
    GtkWidget *m = mac_menu(b), *fx = gtk_label_new(NULL);
    gtk_label_set_markup(GTK_LABEL(fx), "<span size=\"8.5pt\" style=\"italic\" face=\"STIX Two Text, Noto Serif, serif\">f(x)</span>");
    gtk_widget_add_css_class(m, "ca-modes");
    mode_row(m, mac_glyph(G_OPS, 17), MT("Basic", "Обычный", "Звичайний"), S.mode == M_BASIC, G_CALLBACK(mode_pick), GINT_TO_POINTER(M_BASIC));
    mode_row(m, fx, MT("Scientific", "Инженерный", "Інженерний"), S.mode == M_SCI, G_CALLBACK(mode_pick), GINT_TO_POINTER(M_SCI));
    mode_row(m, mac_glyph(G_CHIP, 17), MT("Programmer", "Для программистов", "Для програмістів"), S.mode == M_PROG, G_CALLBACK(mode_pick), GINT_TO_POINTER(M_PROG));
    mac_menu_sep(m);
    mode_row(m, mac_glyph(G_MATHNOTE, 17), MT("Math Notes…", "Математические заметки…", "Математичні нотатки…"), FALSE, G_CALLBACK(notes_pick), NULL);
    mac_menu_sep(m);
    gtk_widget_set_sensitive(mode_row(m, NULL, MT("Convert", "Конвертировать", "Конвертувати"), S.convert, G_CALLBACK(conv_pick), NULL), S.mode != M_PROG);
    gtk_widget_set_sensitive(mode_row(m, NULL, MT("RPN Mode", "Режим RPN", "Режим RPN"), S.rpn, G_CALLBACK(rpn_pick), NULL), S.mode != M_PROG);
    gtk_popover_set_position(GTK_POPOVER(m), GTK_POS_BOTTOM);
    gtk_popover_popup(GTK_POPOVER(m));
}
static void base_pick(GtkToggleButton *b, gpointer u) {
    if (!gtk_toggle_button_get_active(b) || S.base == GPOINTER_TO_INT(u)) return;
    S.base = GPOINTER_TO_INT(u);
    for (int i = 0; i < LEN; i++) if (TOK(i).t == T_NUM) based(TOK(i).u, S.base, TOK(i).s, sizeof TOK(i).s);
    save(); build_keys(); refresh();
}
static void chr_pick(GtkToggleButton *b, gpointer u) { if (gtk_toggle_button_get_active(b)) { S.unicode = GPOINTER_TO_INT(u); save(); refresh(); } }
static void bits_toggle(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { S.show_bits = !S.show_bits; apply_mode(); save(); }
static void apply_mode(void) {
    gboolean prog = S.mode == M_PROG;
    gtk_widget_set_visible(S.prog, prog);
    gtk_widget_set_visible(S.bits, prog && S.show_bits);
    gtk_button_set_label(GTK_BUTTON(S.bits_btn), S.show_bits ? MT("Hide Binary", "Скрыть двоичный", "Сховати двійковий") : MT("Show Binary", "Показать двоичный", "Показати двійковий"));
    gtk_widget_set_visible(S.side_btn, !prog);
    gtk_widget_set_visible(S.side, S.show_side && !prog);
    build_keys();
    refresh();
}
static GtkWidget *segment(const char **names, const int *vals, int n, int now, GCallback cb) {
    GtkWidget *b = mac_hbox("ca-seg"), *first = NULL;
    for (int i = 0; i < n; i++) {
        GtkWidget *t = gtk_toggle_button_new_with_label(names[i]);
        if (first) gtk_toggle_button_set_group(GTK_TOGGLE_BUTTON(t), GTK_TOGGLE_BUTTON(first));
        else first = t;
        gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(t), vals[i] == now);
        gtk_widget_set_focusable(t, FALSE);
        g_signal_connect(t, "toggled", cb, GINT_TO_POINTER(vals[i]));
        gtk_box_append(GTK_BOX(b), t);
    }
    return b;
}

static void copy(void) {
    char t[72];
    Num v; guint64 u;
    if (!current(&v, &u)) return;
    if (S.mode == M_PROG) based(u, S.base, t, sizeof t);
    else {
        plain(v, 15, t, sizeof t);
        char *d = strchr(t, '.');
        if (d && S.dec[0] == ',') *d = ',';
    }
    gdk_clipboard_set_text(gtk_widget_get_clipboard(S.win), t);
}
static void paste_text(const char *t) {
    gboolean first = TRUE;
    for (const char *p = t; *p; p = g_utf8_next_char(p)) {
        gunichar c = g_utf8_get_char(p);
        int id = 0;
        if (c < 128 && (g_ascii_isdigit(c) || (S.mode == M_PROG && g_ascii_isxdigit(c)))) id = g_ascii_toupper((char)c);
        else if (S.mode != M_PROG && (c == '.' || c == ',') && (c == (guchar)S.dec[0] || (c == '.' && S.sep[0] != '.'))) id = '.';
        else if (c == '+' || c == '*' || c == '/' || c == '(' || c == ')' || c == '-') id = (int)c;
        else if (c == 0xD7) id = '*';
        else if (c == 0xF7) id = '/';
        else if (c == 0x2212) id = '-';
        if (!id) continue;
        if (first && LEN && !S.done && ends(LEN - 1) && id != '+' && id != '-' && id != '*' && id != '/') g_array_set_size(S.toks, operand());
        first = FALSE;
        press(id);
    }
}
static void pasted(GObject *o, GAsyncResult *r, gpointer u G_GNUC_UNUSED) {
    char *t = gdk_clipboard_read_text_finish(GDK_CLIPBOARD(o), r, NULL);
    if (t && S.win && strlen(t) < 400) paste_text(t);
    g_free(t);
}
static gboolean flash_off(gpointer b) { gtk_widget_remove_css_class(b, "down"); return G_SOURCE_REMOVE; }
static gboolean on_key(GtkEventControllerKey *c G_GNUC_UNUSED, guint key, guint code G_GNUC_UNUSED, GdkModifierType st, gpointer d G_GNUC_UNUSED) {
    if (st & (GDK_CONTROL_MASK | GDK_SUPER_MASK)) {
        guint low = gdk_keyval_to_lower(key);
        if (st & GDK_ALT_MASK) {
            if (low == GDK_KEY_m || low == GDK_KEY_Cyrillic_softsign) notes_pick(NULL, NULL);
            else if ((low == GDK_KEY_c || low == GDK_KEY_Cyrillic_es) && S.mode != M_PROG) conv_pick(NULL, NULL);
            else return FALSE;
            return TRUE;
        }
        switch (low) {
        case GDK_KEY_1: case GDK_KEY_2: case GDK_KEY_3: set_mode((int)key - GDK_KEY_1); return TRUE;
        case GDK_KEY_c: case GDK_KEY_Cyrillic_es: copy(); return TRUE;
        case GDK_KEY_v: case GDK_KEY_Cyrillic_em: gdk_clipboard_read_text_async(gtk_widget_get_clipboard(S.win), NULL, pasted, NULL); return TRUE;
        case GDK_KEY_w: case GDK_KEY_q: gtk_window_close(GTK_WINDOW(S.win)); return TRUE;
        }
        return FALSE;
    }
    gunichar ch = gdk_keyval_to_unicode(key);
    int id = 0;
    gboolean prog = S.mode == M_PROG, sci = S.mode == M_SCI;
    switch (key) {
    case GDK_KEY_Return: case GDK_KEY_KP_Enter: case GDK_KEY_equal: case GDK_KEY_KP_Equal: id = K_EQ; break;
    case GDK_KEY_Escape: case GDK_KEY_Clear: case GDK_KEY_Delete: id = K_CLEAR; break;
    case GDK_KEY_BackSpace: id = K_BACK; break;
    case GDK_KEY_KP_Decimal: case GDK_KEY_KP_Separator: id = prog ? 0 : '.'; break;
    default:
        if (ch >= '0' && ch <= '9') id = (int)ch;
        else if (prog && ch < 128 && g_ascii_isxdigit(ch)) id = g_ascii_toupper((char)ch);
        else if (ch == '+' || ch == '-' || ch == '*' || ch == '/') id = (int)ch;
        else if (ch == 'x' || ch == 0x445) id = '*';
        else if (ch == ':') id = '/';
        else if ((ch == '.' || ch == ',') && !prog) id = '.';
        else if (ch == '%' && !prog) id = '%';
        else if (ch == '%') id = K_MOD;
        else if ((ch == '(' || ch == ')') && S.mode != M_BASIC) id = (int)ch;
        else if (prog && ch == '&') id = K_AND;
        else if (prog && ch == '|') id = K_OR;
        else if (prog && ch == '^') id = K_XOR;
        else if (prog && ch == '~') id = K_NOT;
        else if (prog && ch == '<') id = K_SHL;
        else if (prog && ch == '>') id = K_SHR;
        else if (sci && ch == '^') id = K_POW;
        else if (sci && ch == '!') id = K_FACT;
        else if (sci && ch == 'p') id = K_PI;
        else if (sci && ch == 'e') id = K_FN + F_LN; /* as in macOS */
        else if (sci && ch == 'E') id = K_EE;
        else if (sci && ch == 's') id = K_FN + F_SIN;
        else if (sci && ch == 't') id = K_FN + F_TAN;
        else if (sci && ch == 'l') id = K_FN + F_LN;
        else if (sci && ch == 'r') id = K_FN + F_SQRT;
    }
    if (st & GDK_ALT_MASK) id = key == GDK_KEY_minus && !prog ? K_SIGN : key == GDK_KEY_Escape ? K_CLEAR : sci && (key == GDK_KEY_v || key == GDK_KEY_Cyrillic_em) ? K_FN + F_SQRT : 0;
    else if (!id && !prog && (ch == 'c' || ch == 0x441)) id = K_CLEAR;
    if (!id) return FALSE;
    GtkWidget *b = g_hash_table_lookup(S.btn, GINT_TO_POINTER(id));
    if (b && !gtk_widget_is_sensitive(b)) return TRUE;
    if (b) { gtk_widget_add_css_class(b, "down"); g_timeout_add_full(G_PRIORITY_DEFAULT, 110, flash_off, g_object_ref(b), g_object_unref); }
    press(id);
    return TRUE;
}
static void on_gone(GtkWidget *w G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { save(); S.win = NULL; S.clear = NULL; }

static const char *CSS =
    "window.ca-win { font-feature-settings: 'tnum'; }\n"
    "window.ca-win .ma-capsule { min-height: 36px; min-width: 36px; padding: 0; }\n"
    "window.ca-win button.ma-tool { min-width: 32px; min-height: 32px; margin: 2px; padding: 0; }\n"
    ".ca-win .ca-dim { min-width: 14px; min-height: 14px; border-radius: 99px; background-color: alpha(@window_fg_color, .2); }\n"
    ".ca-win grid.ca-keys { padding: 0 10px 10px; } .ca-win grid.ca-keys.wide { padding: 0 11px 10px; }\n"
    "window.ca-win button.ca-key { min-width: 0; min-height: 0; padding: 0; margin: 0; border: none; border-radius: 24px; outline: none; background-image: none; color: @window_fg_color;"
    " font-size: 21px; font-weight: 400; transition: background-color 180ms ease-out; box-shadow: inset 0 0 0 .75px alpha(@window_fg_color, .12); }\n"
    "window.ca-win button.ca-key.num { background-color: alpha(@window_fg_color, .19); }\n"
    "window.ca-win button.ca-key.fn { background-color: alpha(@window_fg_color, .06); font-size: 14.5px; }\n"
    "window.ca-win button.ca-key.top { background-color: alpha(@window_fg_color, .38); font-size: 20px; }\n"
    "window.ca-win button.ca-key.op { background-color: @accent_bg_color; color: @accent_fg_color; font-size: 27px; box-shadow: inset 0 0 0 .75px alpha(white, .18); }\n"
    "window.ca-win button.ca-key:disabled { opacity: .55; color: alpha(@window_fg_color, .5); }\n"
    "window.ca-win button.ca-key.num:active, window.ca-win button.ca-key.num.down { background-color: alpha(@window_fg_color, .36); transition: none; }\n"
    "window.ca-win button.ca-key.fn:active, window.ca-win button.ca-key.fn.down { background-color: alpha(@window_fg_color, .22); transition: none; }\n"
    "window.ca-win button.ca-key.fn.on { background-color: alpha(@window_fg_color, .8); color: @window_bg_color; }\n"
    "window.ca-win button.ca-key.top:active, window.ca-win button.ca-key.top.down { background-color: alpha(@window_fg_color, .56); transition: none; }\n"
    "window.ca-win button.ca-key.op:active, window.ca-win button.ca-key.op.down { background-color: mix(@accent_bg_color, white, .32); transition: none; }\n"
    ".ca-win .ca-prog { margin: 0 11px; padding-top: 5px; border-top: 1px solid alpha(@window_fg_color, .16); }\n"
    ".ca-win .ca-seg { background-color: alpha(@window_fg_color, .13); border-radius: 6px; }\n"
    "window.ca-win .ca-seg > button, window.ca-win button.ca-small { min-height: 23px; min-width: 0; padding: 0 11px; border: none; border-radius: 6px; background: none; box-shadow: none; outline: none; font-size: 13px; font-weight: 400; color: @window_fg_color; }\n"
    "window.ca-win button.ca-small { background-color: alpha(@window_fg_color, .13); }\n"
    "window.ca-win .ca-seg > button:checked { background-color: @accent_bg_color; color: @accent_fg_color; }\n"
    ".ca-win .ca-side { min-width: 200px; margin: 7px 0 7px 7px; padding-top: 47px; border-radius: 18px; background-color: alpha(@window_fg_color, .05); box-shadow: inset 0 0 0 .5px alpha(@window_fg_color, .1); }\n"
    ".ca-win .ca-day { font-size: 11px; font-weight: 700; color: alpha(@window_fg_color, .5); padding: 10px 14px 4px; }\n"
    ".ca-win .ca-none { color: alpha(@window_fg_color, .45); font-size: 13px; }\n"
    "window.ca-win button.ca-past { min-height: 0; padding: 5px 9px; margin: 0 5px; border: none; border-radius: 8px; background: none; box-shadow: none; font-weight: 400; }\n"
    "window.ca-win button.ca-past:hover { background-color: alpha(@window_fg_color, .08); }\n"
    ".ca-win .ca-pexpr { font-size: 12px; color: alpha(@window_fg_color, .55); } .ca-win .ca-pres { font-size: 16px; }\n"
    ".ca-win .ca-conv { padding: 0 10px 6px; }\n"
    "window.ca-win button.ca-unit { outline: none; min-height: 22px; padding: 0 3px 0 7px; border: none; border-radius: 6px; background-image: none; background-color: alpha(@window_fg_color, .1); box-shadow: none; font-size: 12px; font-weight: 400; }\n"
    ".ca-head { font-size: 11px; font-weight: 600; opacity: .55; padding: 5px 12px 3px 24px; }\n"
    "popover.ca-modes button.ma-item { min-height: 25px; }\n";

static GtkWidget *unit_btn(gpointer u) {
    GtkWidget *b = gtk_button_new(), *h = mac_hbox(NULL), *l = mac_label("", NULL, 0);
    gtk_box_append(GTK_BOX(h), l); gtk_box_append(GTK_BOX(h), mac_glyph(G_UPDOWN, 15));
    gtk_button_set_child(GTK_BUTTON(b), h);
    gtk_widget_add_css_class(b, "ca-unit");
    gtk_widget_set_valign(b, GTK_ALIGN_CENTER);
    gtk_widget_set_focusable(b, FALSE);
    g_object_set_data(G_OBJECT(b), "l", l);
    g_signal_connect(b, "clicked", G_CALLBACK(unit_menu), u);
    return b;
}
static void on_activate(GtkApplication *app, gpointer u G_GNUC_UNUSED) {
    if (S.win) { gtk_window_present(GTK_WINDOW(S.win)); return; }
    static gboolean css;
    S.win = mac_window(app, MT("Calculator", "Калькулятор", "Калькулятор"), -1, -1, "ca-win");
    if (!css) mac_css(CSS);
    css = TRUE;
    gtk_widget_set_size_request(S.win, 200, 200); /* Adwaita asks for 360 */
    gtk_window_set_resizable(GTK_WINDOW(S.win), FALSE);
    g_signal_connect(S.win, "destroy", G_CALLBACK(on_gone), NULL);
    GtkWidget *over = gtk_overlay_new(), *row = mac_hbox("ma-content"), *box = mac_vbox(NULL), *top = mac_hbox(NULL), *sc;
    /* history */
    S.side = mac_vbox("ca-side");
    S.side_list = mac_vbox(NULL);
    sc = gtk_scrolled_window_new();
    gtk_scrolled_window_set_policy(GTK_SCROLLED_WINDOW(sc), GTK_POLICY_NEVER, GTK_POLICY_AUTOMATIC);
    gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(sc), S.side_list);
    gtk_widget_set_vexpand(sc, TRUE);
    gtk_box_append(GTK_BOX(S.side), sc);
    GtkWidget *wipe = mac_tool(G_TRASH, MT("Clear History", "Очистить историю", "Очистити історію"), G_CALLBACK(past_clear), NULL);
    gtk_widget_set_halign(wipe, GTK_ALIGN_END);
    gtk_box_append(GTK_BOX(S.side), wipe);
    gtk_box_append(GTK_BOX(row), S.side);
    /* display */
    gtk_widget_set_size_request(top, -1, 52);
    gtk_box_append(GTK_BOX(box), mac_drag(top));
    S.screen = gtk_drawing_area_new();
    gtk_widget_set_size_request(S.screen, -1, 80);
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(S.screen), draw_screen, NULL, NULL);
    gtk_box_append(GTK_BOX(box), S.screen);
    /* conversion */
    S.conv = mac_hbox("ca-conv");
    gtk_widget_set_size_request(S.conv, -1, 80);
    GtkWidget *sw = mac_tool(G_SWAP, MT("Swap", "Поменять местами", "Поміняти місцями"), G_CALLBACK(unit_swap), NULL), *g = gtk_grid_new();
    gtk_widget_set_focusable(sw, FALSE);
    gtk_widget_set_valign(sw, GTK_ALIGN_CENTER);
    gtk_box_append(GTK_BOX(S.conv), sw);
    gtk_grid_set_column_spacing(GTK_GRID(g), 5);
    for (int i = 0; i < 2; i++) {
        S.cv[i] = gtk_drawing_area_new();
        gtk_widget_set_hexpand(S.cv[i], TRUE); gtk_widget_set_vexpand(S.cv[i], TRUE);
        gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(S.cv[i]), draw_conv, GINT_TO_POINTER(i), NULL);
        S.cu[i] = unit_btn(GINT_TO_POINTER(i));
        gtk_grid_attach(GTK_GRID(g), S.cv[i], 0, i, 1, 1); gtk_grid_attach(GTK_GRID(g), S.cu[i], 1, i, 1, 1);
    }
    gtk_box_append(GTK_BOX(S.conv), g);
    gtk_box_append(GTK_BOX(box), S.conv);
    /* programmer's row and bits */
    const char *cn[] = {"ASCII", "Unicode"}, *bn[] = {"8", "10", "16"};
    const int cv[] = {0, 1}, bv[] = {8, 10, 16};
    S.prog = gtk_center_box_new();
    gtk_widget_add_css_class(S.prog, "ca-prog");
    gtk_center_box_set_start_widget(GTK_CENTER_BOX(S.prog), segment(cn, cv, 2, S.unicode, G_CALLBACK(chr_pick)));
    S.bits_btn = gtk_button_new_with_label("");
    gtk_widget_add_css_class(S.bits_btn, "ca-small");
    gtk_widget_set_focusable(S.bits_btn, FALSE);
    g_signal_connect(S.bits_btn, "clicked", G_CALLBACK(bits_toggle), NULL);
    gtk_center_box_set_center_widget(GTK_CENTER_BOX(S.prog), S.bits_btn);
    gtk_center_box_set_end_widget(GTK_CENTER_BOX(S.prog), segment(bn, bv, 3, S.base, G_CALLBACK(base_pick)));
    gtk_widget_set_margin_bottom(S.prog, 12);
    gtk_box_append(GTK_BOX(box), S.prog);
    S.bits = gtk_drawing_area_new();
    gtk_widget_set_size_request(S.bits, -1, 80);
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(S.bits), draw_bits, NULL, NULL);
    GtkGesture *bc = gtk_gesture_click_new();
    g_signal_connect(bc, "pressed", G_CALLBACK(bit_click), NULL);
    gtk_widget_add_controller(S.bits, GTK_EVENT_CONTROLLER(bc));
    gtk_box_append(GTK_BOX(box), S.bits);
    S.keys = gtk_grid_new();
    gtk_grid_set_row_spacing(GTK_GRID(S.keys), 6);
    gtk_grid_set_column_spacing(GTK_GRID(S.keys), 6);
    gtk_widget_add_css_class(S.keys, "ca-keys");
    gtk_box_append(GTK_BOX(box), S.keys);
    gtk_box_append(GTK_BOX(row), box);
    /* the lights stay in the corner, whatever is under them */
    GtkWidget *l = mac_hbox(NULL), *dim = mac_hbox("ca-dim"), *side = mac_tool(G_SIDEBAR, MT("History", "История", "Історія"), G_CALLBACK(side_toggle), NULL);
    GtkWidget *mode = mac_tool(G_CALC, MT("Mode", "Режим", "Режим"), G_CALLBACK(mode_menu), NULL);
    gtk_widget_set_focusable(side, FALSE); gtk_widget_set_focusable(mode, FALSE);
    gtk_widget_set_valign(dim, GTK_ALIGN_CENTER);
    gtk_widget_set_margin_start(dim, 7);
    gtk_box_append(GTK_BOX(l), mac_traffic()); gtk_box_append(GTK_BOX(l), dim);
    S.side_btn = mac_capsule(side, NULL);
    gtk_widget_set_margin_start(S.side_btn, 26);
    gtk_box_append(GTK_BOX(l), S.side_btn);
    gtk_widget_set_halign(l, GTK_ALIGN_START); gtk_widget_set_valign(l, GTK_ALIGN_START);
    gtk_widget_set_margin_top(l, 8); gtk_widget_set_margin_start(l, 10);
    S.mode_btn = mac_capsule(mode, NULL);
    gtk_widget_set_halign(S.mode_btn, GTK_ALIGN_END); gtk_widget_set_valign(S.mode_btn, GTK_ALIGN_START);
    gtk_widget_set_margin_top(S.mode_btn, 8); gtk_widget_set_margin_end(S.mode_btn, 8);
    gtk_overlay_set_child(GTK_OVERLAY(over), row);
    gtk_overlay_add_overlay(GTK_OVERLAY(over), l);
    gtk_overlay_add_overlay(GTK_OVERLAY(over), S.mode_btn);
    mac_window_content(S.win, over);
    GtkEventController *k = gtk_event_controller_key_new();
    gtk_event_controller_set_propagation_phase(k, GTK_PHASE_CAPTURE);
    g_signal_connect(k, "key-pressed", G_CALLBACK(on_key), NULL);
    gtk_widget_add_controller(S.win, k);
    build_side();
    apply_mode();
    gtk_window_present(GTK_WINDOW(S.win));
}
static void prepare(void) {
    struct lconv *lc = localeconv();
    g_strlcpy(S.dec, lc->decimal_point && *lc->decimal_point ? lc->decimal_point : ".", sizeof S.dec);
    g_strlcpy(S.sep, lc->thousands_sep && *lc->thousands_sep ? lc->thousands_sep : S.dec[0] == ',' ? "\u202f" : ",", sizeof S.sep);
    setlocale(LC_NUMERIC, "C"); /* the arithmetic reads and writes a dot */
    S.toks = g_array_new(FALSE, TRUE, sizeof(Tok));
    S.stack = g_array_new(FALSE, TRUE, sizeof(Num));
    S.past = g_ptr_array_new_with_free_func(past_free);
    S.btn = g_hash_table_new(NULL, NULL);
}
static void on_startup(GtkApplication *app, gpointer u G_GNUC_UNUSED) { S.app = app; prepare(); load(); }

/* mac-calculator --keys MODE "2 + 3 =" prints the display: the tests use it */
static int run_keys(const char *mode, const char *keys) {
    static const struct { const char *n; int id; } W[] = {{"back", K_BACK}, {"clear", K_CLEAR}, {"sign", K_SIGN}, {"=", K_EQ}, {"sq", K_SQ}, {"cube", K_CUBE}, {"pow", K_POW}, {"rpow", K_RPOW}, {"exp", K_EXP}, {"10x", K_10X}, {"2x", K_2X},
        {"inv", K_INV}, {"root", K_ROOT}, {"logy", K_LOGY}, {"fact", K_FACT}, {"ee", K_EE}, {"pi", K_PI}, {"e", K_EUL}, {"m+", K_MPLUS}, {"m-", K_MMINUS}, {"mr", K_MR}, {"mc", K_MC}, {"and", K_AND}, {"or", K_OR}, {"xor", K_XOR}, {"nor", K_NOR},
        {"not", K_NOT}, {"neg", K_NEG}, {"<<", K_SHL1}, {">>", K_SHR1}, {"shl", K_SHL}, {"shr", K_SHR}, {"rol", K_ROL}, {"ror", K_ROR}, {"mod", K_MOD}, {"flip8", K_FLIP8}, {"flip16", K_FLIP16}, {"rad", K_RAD},
        {"sin", K_FN + F_SIN}, {"cos", K_FN + F_COS}, {"tan", K_FN + F_TAN}, {"asin", K_FN + F_ASIN}, {"ln", K_FN + F_LN}, {"log", K_FN + F_LOG}, {"log2", K_FN + F_LOG2}, {"sqrt", K_FN + F_SQRT}, {"cbrt", K_FN + F_CBRT}, {"sinh", K_FN + F_SINH}};
    setlocale(LC_ALL, "C");
    prepare();
    S.deg = TRUE; S.base = 10;
    S.mode = g_str_has_prefix(mode, "prog") ? M_PROG : g_str_has_prefix(mode, "sci") ? M_SCI : M_BASIC;
    if (S.mode == M_PROG && mode[4]) S.base = atoi(mode + 4);
    S.rpn = g_str_has_suffix(mode, "rpn");
    char **w = g_strsplit(keys, " ", -1);
    for (int i = 0; w[i]; i++) {
        int id = 0;
        for (guint k = 0; k < G_N_ELEMENTS(W); k++) if (!strcmp(w[i], W[k].n)) id = W[k].id;
        if (id == K_RAD) S.deg = !S.deg;
        else if (id) press(id);
        else for (const char *c = w[i]; *c; c++) press(*c);
    }
    g_strfreev(w);
    Num v; guint64 u;
    char t[72], *m = markup(), *r;
    gboolean ok = current(&v, &u);
    if (S.mode == M_PROG) { based(u, S.base, t, sizeof t); r = g_strdup(ok ? t : "error"); }
    else r = ok ? show(v) : g_strdup("error");
    printf("%s\t%s\n", m, r);
    g_free(m); g_free(r);
    return 0;
}
int main(int argc, char **argv) {
    if (argc == 4 && !strcmp(argv[1], "--keys")) return run_keys(argv[2], argv[3]);
    if (argc > 1 && (!strcmp(argv[1], "--help") || !strcmp(argv[1], "-h"))) { puts("Usage: mac-calculator"); return 0; }
    AdwApplication *app = adw_application_new("org.macw1y.Calculator", G_APPLICATION_DEFAULT_FLAGS);
    g_signal_connect(app, "startup", G_CALLBACK(on_startup), NULL);
    g_signal_connect(app, "activate", G_CALLBACK(on_activate), NULL);
    int rc = g_application_run(G_APPLICATION(app), argc, argv);
    g_object_unref(app);
    return rc;
}
