/* SPDX-License-Identifier: GPL-3.0-or-later */
/* mac_ink.h — reads handwritten arithmetic: strokes in, text for mac_math.h out.
 * Shapes are compared as clouds of points, after the $P recogniser of Vatavu, Anthony and Wobbrock (2012);
 * dashes, dots, fractions, roots and powers are told by where they stand. */
#ifndef MAC_INK_H
#define MAC_INK_H
#include <glib.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

typedef struct { double x, y; } IP;
typedef struct { IP *p; int n; double x0, y0, x1, y1; gpointer who; } InkS;
#define INK_N 32

/* How people write each sign: x,y in tenths, strokes apart by | */
static const struct { const char *s, *d; } INK_FORM[] = {
    {"0", "3,0 1,1 0,3 0,5 0,7 1,9 3,10 5,9 6,7 6,5 6,3 5,1 3,0"}, {"0", "2,0 .6,1 0,3 0,7 .6,9 2,10 3.4,9 4,7 4,3 3.4,1 2,0"}, {"0", "5,0 2,.6 .3,3 0,6 1,9 4,10 7,8.6 8.3,6 8,2.6 5,0"},
    {"1", "0,0 0,10"}, {"1", "1.5,0 0,10"}, {"1", "0,3 1.6,1.6 3,0 3,5 3,10"}, {"1", "0,2 2,0 2,5 1.8,10"}, {"1", "0,3 3,0 3,10|0,10 6,10"},
    {"2", "0,2 1,.5 3,0 5,.7 5.7,2.5 5,4.5 3,7 0,10|0,10 3,10 6,10"}, {"2", "0,2 1,.5 3,0 5,1 5.5,3 4,6 1.5,9 .5,9.5 .5,8.5 1.8,8.5 4,10 6,9.5"}, {"2", "0,1 2.5,0 4.5,1.5 4,4.5 0,10|0,10 5.5,9.4"},
    {"3", "0,1 2,0 4.5,.5 5,2.5 4,4.3 2,5 4.5,5.5 6,7.3 5,9.3 2.5,10 0,9"}, {"3", "0,0 5.5,0|5.5,0 2.5,4|2.5,4 5,5 6,7.2 5,9.3 2.5,10 0,9"}, {"3", "0,.6 2.4,0 4,1.4 3.4,3.6 1.4,4.6|1.4,4.6 4,5.4 4.6,7.6 3,9.8 0,9.6"},
    {"4", "3.5,0 0,6.5|0,6.5 6.5,6.5|5,3 5,10"}, {"4", ".5,0 .3,5|.3,5 6,5|5,0 5,10"}, {"4", "5,10 5,0|5,0 0,6.5|0,6.5 7,6.5"}, {"4", "1,0 0,4.6 1,5.2 5,5|4.6,.4 4.2,10"},
    {"5", "1,0 .6,4.5|.6,4.5 3,3.8 5.3,5 5.8,7 4.8,9.2 2.5,10 0,9.2|1,0 5.5,0"}, {"5", "5,0 2,.5 1,2.5 2.5,4.5 5,6 5,8.5 3,10 0,9.5"}, {"5", ".6,.4 .3,4.2|.3,4.2 3,4.4 4.6,6.4 3.6,9 0,10|.6,.4 4.8,0"},
    {"6", "4.5,0 2,2 .4,5 0,7.5 1,9.6 3,10 5,9 5.5,7 4.3,5.4 2.3,5.4 .5,7"}, {"6", "2.6,0 1,3 0,7 .8,9.4 2.6,10 4.4,8.6 4.2,6.6 2.4,6 .4,7.4"},
    {"7", "0,0 6,0|6,0 2,10"}, {"7", "0,0 6,0|6,0 2,10|1.5,5 5.5,5"}, {"7", "0,1.5 0,0|0,0 5,0|5,0 3,4 2.2,10"},
    {"8", "5,1 3,0 1,1 .8,2.8 3,4.7 5.3,6.8 5,9.2 3,10 1,9.2 .7,6.9 3,4.7 5,2.8 5,1"}, {"8", "3,0 1,1 1,3.4 3,4.6 5,3.4 5,1 3,0|3,4.6 .4,6.4 .4,9 3,10 5.6,9 5.6,6.4 3,4.6"},
    {"9", "5.3,1.5 3.5,0 1,.7 .2,2.8 1.3,5 3.5,5 5.3,3 5.4,1|5.4,1 5.2,5 4.7,10"}, {"9", "5.3,1.5 3.5,0 1,.7 .2,2.8 1.3,5 3.5,5 5.3,3|5.3,1 5.4,5 4.5,8.5 2,10 .5,9.5"}, {"9", "4,2 2.4,0 .4,1 0,3.4 1.6,4.8 3.6,3.6 4,1.4|4,1.4 3,10"},
    {"+", "0,3 6,3|3,0 3,6"}, {"+", "0,3 6,2.7|3.2,-.6 2.8,6.4"}, {"x", "0,0 6,6|6,0 0,6"}, {"x", "0,0 4.4,6|4.4,0 0,6"}, {"x", "0,.4 1.6,.4 2.4,3 3.2,5.6 5,5.4|5,.4 3.4,.6 2.4,3 1.4,5.4 0,5.6"},
    {"y", "0,0 3,4.5|6,0 3,4.5 .5,10"}, {"y", "0,0 .3,3 2,4.3 4.5,3.2 5,0|5,0 5,6 4,9.5 1.5,10 0,8.5"},
    {"(", "2.5,0 .7,2 0,5 .7,8 2.5,10"}, {"(", "3.4,0 1,1.8 0,5 1,8.2 3.4,10"}, {")", "0,0 1.8,2 2.5,5 1.8,8 0,10"}, {")", "0,0 2.4,1.8 3.4,5 2.4,8.2 0,10"},
    {"/", "5,0 0,10"}, {"/", "7,0 0,10"}, {"π", "0,0 6,0|1.5,0 1.2,6|4.5,0 4.7,5.5 5.5,6"},
};
typedef struct { IP p[INK_N]; const char *s; } InkT;

/* Points at equal distances along the strokes, the longer side made 1, the middle in 0,0 */
static inline void ink_cloud(const InkS *s, int n, IP *o) {
    double len = 0, x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9, cx = 0, cy = 0;
    for (int i = 0; i < n; i++) for (int k = 1; k < s[i].n; k++) len += hypot(s[i].p[k].x - s[i].p[k - 1].x, s[i].p[k].y - s[i].p[k - 1].y);
    double step = MAX(len, 1e-6) / (INK_N - 1), want = 0, at = 0;
    int c = 0;
    for (int i = 0; i < n; i++) for (int k = 1; k < s[i].n; k++) {
        IP a = s[i].p[k - 1], b = s[i].p[k];
        double d = hypot(b.x - a.x, b.y - a.y);
        while (c < INK_N && d > 0 && want <= at + d + 1e-9) { double t = (want - at) / d; o[c++] = (IP){a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t}; want += step; }
        at += d;
    }
    IP last = n && s[n - 1].n ? s[n - 1].p[s[n - 1].n - 1] : (IP){0, 0};
    while (c < INK_N) o[c++] = last;
    for (int i = 0; i < INK_N; i++) { x0 = MIN(x0, o[i].x); x1 = MAX(x1, o[i].x); y0 = MIN(y0, o[i].y); y1 = MAX(y1, o[i].y); }
    double k = MAX(MAX(x1 - x0, y1 - y0), 1e-6);
    cx = (x0 + x1) / 2; cy = (y0 + y1) / 2;
    for (int i = 0; i < INK_N; i++) o[i] = (IP){(o[i].x - cx) / k, (o[i].y - cy) / k};
}
static inline double ink_match(const IP *a, const IP *b, int start, double best) {
    gboolean used[INK_N] = {FALSE};
    double sum = 0;
    for (int n = 0; n < INK_N; n++) {
        int i = (start + n) % INK_N, m = -1;
        double min = 1e9;
        for (int j = 0; j < INK_N; j++) {
            if (used[j]) continue;
            double dx = a[i].x - b[j].x, dy = a[i].y - b[j].y, d = dx * dx + dy * dy;
            if (d < min) { min = d; m = j; }
        }
        used[m] = TRUE;
        sum += sqrt(min) * (1 - (double)n / INK_N);
        if (sum >= best) return best;
    }
    return sum;
}
static inline IP ink_curve(IP a, IP b, IP c, IP d, double t) { /* Catmull-Rom */
#define Q(f) (.5 * (2 * b.f + (c.f - a.f) * t + (2 * a.f - 5 * b.f + 4 * c.f - d.f) * t * t + (3 * b.f - a.f - 3 * c.f + d.f) * t * t * t))
    return (IP){Q(x), Q(y)};
#undef Q
}
static inline InkS ink_stroke(IP *p, int n, gpointer who) {
    InkS s = {p, n, 1e9, 1e9, -1e9, -1e9, who};
    for (int i = 0; i < n; i++) { s.x0 = MIN(s.x0, p[i].x); s.x1 = MAX(s.x1, p[i].x); s.y0 = MIN(s.y0, p[i].y); s.y1 = MAX(s.y1, p[i].y); }
    return s;
}
/* The strokes of a form, smoothed; free every p */
static inline int ink_form(const char *d, InkS *out, int max) {
    char **st = g_strsplit(d, "|", -1);
    int n = 0;
    for (int i = 0; st[i] && n < max; i++) {
        char **w = g_strsplit(st[i], " ", -1);
        int k = g_strv_length(w), c = 0;
        IP *q = g_new(IP, k), *o = g_new(IP, k * 6);
        for (int j = 0; j < k; j++) { char *e; q[j].x = g_ascii_strtod(w[j], &e); q[j].y = g_ascii_strtod(e + 1, NULL); }
        for (int j = 0; j + 1 < k; j++) for (int t = 0; t < 6; t++) o[c++] = ink_curve(q[MAX(j - 1, 0)], q[j], q[j + 1], q[MIN(j + 2, k - 1)], t / 6.0);
        o[c - 1 + (k > 1)] = q[k - 1]; c += k > 1;
        if (c > k * 6) c = k * 6;
        out[n++] = ink_stroke(o, c, NULL);
        g_free(q);
        g_strfreev(w);
    }
    g_strfreev(st);
    return n;
}
static inline const char *ink_sign(const InkS *s, int n, double *score) {
    static InkT T[G_N_ELEMENTS(INK_FORM)];
    static gboolean ready;
    if (!ready) {
        for (guint i = 0; i < G_N_ELEMENTS(INK_FORM); i++) {
            InkS f[8];
            int k = ink_form(INK_FORM[i].d, f, 8);
            ink_cloud(f, k, T[i].p);
            T[i].s = INK_FORM[i].s;
            for (int j = 0; j < k; j++) g_free(f[j].p);
        }
        ready = TRUE;
    }
    IP c[INK_N];
    ink_cloud(s, n, c);
    double best = 1e9;
    const char *r = "?";
    for (guint i = 0; i < G_N_ELEMENTS(T); i++) for (int k = 0; k < INK_N; k += 5) {
        double d = MIN(ink_match(c, T[i].p, k, best), ink_match(T[i].p, c, k, best));
        if (d < best) { best = d; r = T[i].s; }
    }
    *score = best;
    return r;
}

/* ---- Where things stand ---- */
static inline gboolean ink_dash(const InkS *s, double h) { return s->x1 - s->x0 > h * .16 && s->y1 - s->y0 < (s->x1 - s->x0) * .36 && s->y1 - s->y0 < h * .4; }
static inline gboolean ink_dot(const InkS *s, double h) { return MAX(s->x1 - s->x0, s->y1 - s->y0) < MAX(h * .17, 3.5); }
static inline gboolean ink_line(const InkS *s) {
    IP a = s->p[0], b = s->p[s->n - 1];
    double d = hypot(b.x - a.x, b.y - a.y), off = 0;
    if (d < 1) return FALSE;
    for (int i = 0; i < s->n; i++) off = MAX(off, fabs((s->p[i].x - a.x) * (b.y - a.y) - (s->p[i].y - a.y) * (b.x - a.x)) / d);
    return off < d * .07;
}
static int ink_by_x(const void *a, const void *b) { double p = ((const InkS *)a)->x0, q = ((const InkS *)b)->x0; return (p > q) - (p < q); }
static inline double ink_common(double a0, double a1, double b0, double b1) { return MIN(a1, b1) - MAX(a0, b0); }

typedef struct { char *s; double x0, y0, x1, y1; } InkSym;
typedef struct { double eq_right, bad; } InkOut;

static inline void ink_read(InkS *s, int n, double h, GString *out, InkOut *res) {
    qsort(s, n, sizeof *s, ink_by_x);
    gboolean *used = g_new0(gboolean, n);
    GArray *sym = g_array_new(FALSE, FALSE, sizeof(InkSym));
    /* fractions and roots take what is over, under or inside them */
    for (int pass = 0; pass < 2; pass++) for (int i = 0; i < n; i++) {
        if (used[i]) continue;
        GArray *up = g_array_new(FALSE, FALSE, sizeof(InkS)), *dn = g_array_new(FALSE, FALSE, sizeof(InkS));
        gboolean big_up = FALSE, big_dn = FALSE, root = FALSE;
        if (!pass && ink_dash(&s[i], h) && s[i].x1 - s[i].x0 > h * .5) {
            for (int j = 0; j < n; j++) {
                double mx = (s[j].x0 + s[j].x1) / 2;
                if (j == i || used[j] || mx < s[i].x0 - h * .1 || mx > s[i].x1 + h * .1) continue;
                gboolean flat = ink_dash(&s[j], h) || ink_dot(&s[j], h);
                if (s[j].y1 <= s[i].y0 + h * .12) { g_array_append_val(up, s[j]); big_up |= !flat; }
                else if (s[j].y0 >= s[i].y1 - h * .12) { g_array_append_val(dn, s[j]); big_dn |= !flat; }
            }
        } else if (pass && s[i].x1 - s[i].x0 > h * .6 && s[i].n > 5) {
            /* √: falls, climbs to the top, then goes level to the right */
            int low = 0;
            for (int k = 0; k < s[i].n; k++) if (s[i].p[k].y > s[i].p[low].y) low = k;
            IP a = s[i].p[0], b = s[i].p[low], c = s[i].p[s[i].n - 1];
            double tall = s[i].y1 - s[i].y0;
            int corner = low;
            for (int k = low; k < s[i].n; k++) if (s[i].p[k].y < s[i].y0 + tall * .15) { corner = k; break; }
            root = b.x > a.x && c.x > b.x && corner > low && c.y < s[i].y0 + tall * .3 && c.x - s[i].p[corner].x > tall * .35 && low < s[i].n * .5 && s[i].p[corner].x - b.x < tall * .8 && a.y > s[i].y0 + tall * .25;
            for (int j = 0; root && j < n; j++) if (j != i && !used[j] && (s[j].x0 + s[j].x1) / 2 > b.x && (s[j].x0 + s[j].x1) / 2 < s[i].x1 + h * .08 && s[j].y0 > s[i].y0 - h * .12) g_array_append_val(up, s[j]);
        }
        if ((big_up && big_dn) || (root && up->len)) {
            InkSym y = {NULL, s[i].x0, s[i].y0, s[i].x1, s[i].y1};
            GString *t = g_string_new(root ? "√(" : "((");
            for (int side = 0; side < (root ? 1 : 2); side++) {
                GArray *g = side ? dn : up;
                double y0 = 1e9, y1 = -1e9;
                for (guint j = 0; j < g->len; j++) {
                    InkS *q = &g_array_index(g, InkS, j);
                    y0 = MIN(y0, q->y0); y1 = MAX(y1, q->y1);
                    for (int k = 0; k < n; k++) if (s[k].p == q->p) used[k] = TRUE;
                }
                y.y0 = MIN(y.y0, y0); y.y1 = MAX(y.y1, y1);
                ink_read((InkS *)g->data, g->len, y1 - y0, t, res);
                g_string_append(t, side ? "))" : root ? ")" : ")/(");
            }
            used[i] = TRUE;
            y.s = g_string_free(t, FALSE);
            g_array_append_val(sym, y);
        }
        g_array_free(up, TRUE); g_array_free(dn, TRUE);
    }
    /* the rest falls into signs by what stands over what */
    for (int i = 0; i < n; i++) {
        if (used[i]) continue;
        InkS grp[8];
        int g = 0;
        InkSym y = {NULL, s[i].x0, s[i].y0, s[i].x1, s[i].y1};
        grp[g++] = s[i];
        used[i] = TRUE;
        for (gboolean more = TRUE; more && g < 8;) {
            more = FALSE;
            for (int j = 0; j < n && g < 8; j++) {
                if (used[j]) continue;
                double w = MIN(y.x1 - y.x0, s[j].x1 - s[j].x0), in = ink_common(y.x0, y.x1, s[j].x0, s[j].x1);
                gboolean dj = ink_dot(&s[j], h), small = dj || ink_dash(&s[j], h), dots = TRUE;
                for (int k = 0; k < g; k++) { small &= ink_dot(&grp[k], h) || ink_dash(&grp[k], h); dots &= ink_dot(&grp[k], h); }
                if (dj && dots) { if (fabs(s[j].x0 + s[j].x1 - y.x0 - y.x1) > h * .3) continue; } /* : */
                else if (in < w * .38 - .01 || (w > 3 && in < 1.5)) continue;
                if (!small && ((dj && s[j].y0 > y.y1 - h * .2) || (dots && y.y0 > s[j].y1 - h * .2))) continue; /* a decimal point under a sign */
                grp[g++] = s[j];
                used[j] = more = TRUE;
                y.x0 = MIN(y.x0, s[j].x0); y.x1 = MAX(y.x1, s[j].x1); y.y0 = MIN(y.y0, s[j].y0); y.y1 = MAX(y.y1, s[j].y1);
            }
        }
        int dash = 0, dot = 0;
        for (int k = 0; k < g; k++) { if (ink_dot(&grp[k], h)) dot++; else if (ink_dash(&grp[k], h)) dash++; }
        const char *t;
        double d = 0;
        if (g == 2 && dash == 2 && fabs((grp[0].y0 + grp[0].y1) - (grp[1].y0 + grp[1].y1)) / 2 > h * .06) { t = "="; res->eq_right = MAX(res->eq_right, y.x1); }
        else if (g == 3 && dash == 1 && dot == 2) t = "/";
        else if (g == 1 && dot) t = ".";
        else if (g == 2 && dot == 2) t = ":";
        else if (g == 1 && dash) t = "-";
        else if (g == 1 && ink_line(&grp[0])) t = (grp[0].p[0].x > grp[0].p[grp[0].n - 1].x) == (grp[0].p[0].y < grp[0].p[grp[0].n - 1].y) && y.x1 - y.x0 > (y.y1 - y.y0) * .3 ? "/" : "1";
        else t = ink_sign(grp, g, &d);
        res->bad = MAX(res->bad, d);
        y.s = g_strdup(t);
        g_array_append_val(sym, y);
    }
    for (guint i = 1; i < sym->len; i++) for (guint j = i; j && g_array_index(sym, InkSym, j).x0 < g_array_index(sym, InkSym, j - 1).x0; j--) {
        InkSym t = g_array_index(sym, InkSym, j); g_array_index(sym, InkSym, j) = g_array_index(sym, InkSym, j - 1); g_array_index(sym, InkSym, j - 1) = t;
    }
    /* powers stand higher and smaller */
    InkSym *base = NULL;
    gboolean sup = FALSE;
    for (guint i = 0; i < sym->len; i++) {
        InkSym *y = &g_array_index(sym, InkSym, i);
        gboolean solid = !strchr("+-/=.:", *y->s);
        if (sup && (solid ? y->y1 > base->y0 + (base->y1 - base->y0) * .72 : (y->y0 + y->y1) / 2 > base->y0 + (base->y1 - base->y0) * .42)) { g_string_append(out, ")"); sup = FALSE; }
        if (!sup && base && solid && *y->s != '(' && *y->s != ')' && y->y1 < base->y0 + (base->y1 - base->y0) * .52 && y->y1 - y->y0 < (base->y1 - base->y0) * .85) { g_string_append(out, "^("); sup = TRUE; }
        g_string_append(out, y->s);
        if (!sup) base = solid && *y->s != '(' ? y : NULL;
    }
    if (sup) g_string_append(out, ")");
    for (guint i = 0; i < sym->len; i++) g_free(g_array_index(sym, InkSym, i).s);
    g_array_free(sym, TRUE);
    g_free(used);
}

typedef struct { char *text; double x0, y0, x1, y1, h, eq; double bad; gpointer who; } InkRow;
/* Rows of handwriting that hold an «=», from the top */
static inline GArray *ink_rows(InkS *s, int n) {
    GArray *rows = g_array_new(FALSE, FALSE, sizeof(InkRow));
    int *id = g_new(int, n);
    for (int i = 0; i < n; i++) id[i] = i;
    double tall = 0;
    for (int i = 0; i < n; i++) tall = MAX(tall, s[i].y1 - s[i].y0);
    /* neighbours: at one height and not far, or right over one another */
    for (gboolean again = TRUE; again;) {
        again = FALSE;
        for (int i = 0; i < n; i++) for (int j = i + 1; j < n; j++) {
            if (id[i] == id[j]) continue;
            double hi = s[i].y1 - s[i].y0, hj = s[j].y1 - s[j].y0, big = MAX(MAX(hi, hj), 14);
            double gapx = -ink_common(s[i].x0, s[i].x1, s[j].x0, s[j].x1), gapy = -ink_common(s[i].y0, s[i].y1, s[j].y0, s[j].y1);
            double wide = MAX(s[i].x1 - s[i].x0, s[j].x1 - s[j].x0);
            gboolean flat = hi < big * .4 && hj < big * .4, near = gapx < MAX(big * 1.6, 30) && gapy < (flat ? MAX(wide * .9, 10) : -MIN(MIN(hi, hj), big) * .2 + 1);
            if (!near && gapx < 0 && gapy < big * .35 && (hi < wide * .3 || hj < wide * .3)) near = TRUE; /* over and under a bar */
            if (!near) continue;
            int a = MIN(id[i], id[j]), b = MAX(id[i], id[j]);
            for (int k = 0; k < n; k++) if (id[k] == b) id[k] = a;
            again = TRUE;
        }
    }
    for (int r = 0; r < n; r++) {
        GArray *g = g_array_new(FALSE, FALSE, sizeof(InkS));
        InkRow w = {NULL, 1e9, 1e9, -1e9, -1e9, 0, 0, 0, NULL};
        for (int i = 0; i < n; i++) if (id[i] == r) {
            g_array_append_val(g, s[i]);
            w.x0 = MIN(w.x0, s[i].x0); w.x1 = MAX(w.x1, s[i].x1); w.y0 = MIN(w.y0, s[i].y0); w.y1 = MAX(w.y1, s[i].y1);
            w.h = MAX(w.h, s[i].y1 - s[i].y0);
        }
        if (g->len >= 3) {
            GString *t = g_string_new(NULL);
            InkOut o = {-1e9, 0};
            InkS last = g_array_index(g, InkS, 0);
            for (guint i = 1; i < g->len; i++) if (g_array_index(g, InkS, i).x1 > last.x1) last = g_array_index(g, InkS, i);
            w.who = last.who;
            ink_read((InkS *)g->data, g->len, w.h, t, &o);
            w.text = g_string_free(t, FALSE);
            w.eq = o.eq_right; w.bad = o.bad;
            if (strchr(w.text, '=')) g_array_append_val(rows, w);
            else g_free(w.text);
        }
        g_array_free(g, TRUE);
    }
    for (guint i = 1; i < rows->len; i++) for (guint j = i; j && g_array_index(rows, InkRow, j).y0 < g_array_index(rows, InkRow, j - 1).y0; j--) {
        InkRow t = g_array_index(rows, InkRow, j); g_array_index(rows, InkRow, j) = g_array_index(rows, InkRow, j - 1); g_array_index(rows, InkRow, j - 1) = t;
    }
    g_free(id);
    return rows;
}
#endif
