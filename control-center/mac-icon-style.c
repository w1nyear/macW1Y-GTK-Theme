// mac-icon-style: repaints app icons in Tahoe's dark, clear and tinted styles.
//
//   mac-icon-style STYLE MODE TINT TILE OUTDIR < list
//
// STYLE dark|clear|tinted|folder-clear|folder-tinted, MODE light|dark, TINT #rrggbb,
// TILE an icon whose outline is the standard tile, list "name<TAB>file" per line.
// An icon is split into its tile, whose colour is read along the edge, and the
// symbol, which is whatever differs from it. Pictures without a plain tile are
// turned into one or two tones as a whole.
#include <gdk-pixbuf/gdk-pixbuf.h>
#include <math.h>
#include <stdio.h>
#include <string.h>

#define N 512
#define OUT 256
#define NP (N * N)

typedef struct { float r, g, b, a; } Px;
typedef enum { DARK, CLEAR, TINTED, FOLDER_CLEAR, FOLDER_TINTED } Style;

static Style style;
static gboolean dark_mode;
static float tint[3];
static float *tile;          // the standard tile, 0..1
static int tx0, ty0, tx1, ty1;
static const char *outdir;

static float clampf(float v, float a, float b) { return v < a ? a : v > b ? b : v; }
static float smooth(float v, float a, float b) { v = clampf((v - a) / (b - a), 0, 1); return v * v * (3 - 2 * v); }
static float lum(float r, float g, float b) { return .3f * r + .59f * g + .11f * b; }
static float mixf(float a, float b, float t) { return a + (b - a) * t; }

static void blur(const float *in, float *out, int r) {
    float *t = g_new(float, NP);
    for (int pass = 0; pass < 2; pass++) {
        const float *src = pass ? out : in;
        for (int y = 0; y < N; y++) {
            float s = 0;
            for (int x = -r; x <= r; x++) s += src[y * N + CLAMP(x, 0, N - 1)];
            for (int x = 0; x < N; x++) {
                t[y * N + x] = s / (2 * r + 1);
                s += src[y * N + MIN(x + r + 1, N - 1)] - src[y * N + MAX(x - r, 0)];
            }
        }
        for (int x = 0; x < N; x++) {
            float s = 0;
            for (int y = -r; y <= r; y++) s += t[CLAMP(y, 0, N - 1) * N + x];
            for (int y = 0; y < N; y++) {
                out[y * N + x] = s / (2 * r + 1);
                s += t[MIN(y + r + 1, N - 1) * N + x] - t[MAX(y - r, 0) * N + x];
            }
        }
    }
    g_free(t);
}

static Px *load(const char *path) {
    GdkPixbuf *p = gdk_pixbuf_new_from_file_at_scale(path, N, N, TRUE, NULL);
    if (!p) return NULL;
    Px *o = g_new0(Px, NP);
    int w = gdk_pixbuf_get_width(p), h = gdk_pixbuf_get_height(p), ch = gdk_pixbuf_get_n_channels(p);
    int rs = gdk_pixbuf_get_rowstride(p), ox = (N - w) / 2, oy = (N - h) / 2;
    const guchar *d = gdk_pixbuf_read_pixels(p);
    for (int y = 0; y < MIN(h, N); y++)
        for (int x = 0; x < MIN(w, N); x++) {
            const guchar *q = d + y * rs + x * ch;
            o[(y + oy) * N + x + ox] = (Px){q[0] / 255.f, q[1] / 255.f, q[2] / 255.f, ch == 4 ? q[3] / 255.f : 1};
        }
    g_object_unref(p);
    return o;
}

static void save(const Px *o, const char *name) {
    GdkPixbuf *p = gdk_pixbuf_new(GDK_COLORSPACE_RGB, TRUE, 8, OUT, OUT);
    guchar *d = gdk_pixbuf_get_pixels(p);
    int rs = gdk_pixbuf_get_rowstride(p), k = N / OUT;
    for (int y = 0; y < OUT; y++)
        for (int x = 0; x < OUT; x++) {
            float r = 0, g = 0, b = 0, a = 0;
            for (int j = 0; j < k; j++)
                for (int i = 0; i < k; i++) {
                    const Px *q = &o[(y * k + j) * N + x * k + i];
                    r += q->r * q->a; g += q->g * q->a; b += q->b * q->a; a += q->a;
                }
            guchar *q = d + y * rs + x * 4;
            float n = a > 0 ? 255.f / a : 0;
            q[0] = clampf(r * n + .5f, 0, 255); q[1] = clampf(g * n + .5f, 0, 255);
            q[2] = clampf(b * n + .5f, 0, 255); q[3] = clampf(a / (k * k) * 255 + .5f, 0, 255);
        }
    char *file = g_strdup_printf("%s/%s.png", outdir, name), *tmp = g_strconcat(file, ".new", NULL);
    GError *e = NULL;
    if (gdk_pixbuf_save(p, tmp, "png", &e, "compression", "4", NULL)) rename(tmp, file);
    else { g_printerr("%s: %s\n", name, e->message); g_error_free(e); }
    g_free(file); g_free(tmp); g_object_unref(p);
}

static void bounds(const float *m, int *x0, int *y0, int *x1, int *y1) {
    *x0 = *y0 = N; *x1 = *y1 = -1;
    for (int y = 0; y < N; y++)
        for (int x = 0; x < N; x++)
            if (m[y * N + x] > .5f) {
                *x0 = MIN(*x0, x); *x1 = MAX(*x1, x); *y0 = MIN(*y0, y); *y1 = MAX(*y1, y);
            }
}

static void shape_of(const Px *p, float *m) {
    for (int i = 0; i < NP; i++) m[i] = smooth(p[i].a, .55f, .95f);   // drops the shadow
}

// "over" with straight alpha
static void over(Px *d, float r, float g, float b, float a) {
    if (a <= 0) return;
    float o = a + d->a * (1 - a);
    d->r = (r * a + d->r * d->a * (1 - a)) / o;
    d->g = (g * a + d->g * d->a * (1 - a)) / o;
    d->b = (b * a + d->b * d->a * (1 - a)) / o;
    d->a = o;
}

// Stretches a tile drawn at another size to the standard one
static void fit_tile(Px **p, const float *m) {
    int x0, y0, x1, y1;
    bounds(m, &x0, &y0, &x1, &y1);
    Px *o = g_new0(Px, NP);
    for (int y = ty0; y <= ty1; y++)
        for (int x = tx0; x <= tx1; x++) {
            float fx = x0 + (x - tx0) * (float) (x1 - x0) / (tx1 - tx0);
            float fy = y0 + (y - ty0) * (float) (y1 - y0) / (ty1 - ty0);
            int ix = MIN((int) fx, N - 2), iy = MIN((int) fy, N - 2);
            fx -= ix; fy -= iy;
            Px *q = &o[y * N + x];
            float wa = 0;
            for (int j = 0; j < 2; j++)
                for (int i = 0; i < 2; i++) {
                    const Px *s = &(*p)[(iy + j) * N + ix + i];
                    float w = (i ? fx : 1 - fx) * (j ? fy : 1 - fy) * s->a;
                    q->r += s->r * w; q->g += s->g * w; q->b += s->b * w; wa += w;
                }
            if (wa > 0) { q->r /= wa; q->g /= wa; q->b /= wa; }
            q->a = wa;
        }
    g_free(*p);
    *p = o;
}

typedef struct { float c0[3], c1[3]; } Back;    // colour = c0 + c1 * y

static void back_at(const Back *b, int y, float *c) {
    for (int k = 0; k < 3; k++) c[k] = clampf(b->c0[k] + b->c1[k] * (y / (float) N), 0, 1);
}

static float differ(const Px *p, const float *c, float *dl) {
    float l = lum(p->r, p->g, p->b), lc = lum(c[0], c[1], c[2]);
    float u = (p->r - l) - (c[0] - lc), v = (p->b - l) - (c[2] - lc);
    *dl = l - lc;
    return sqrtf(*dl * *dl + .8f * (u * u + v * v));
}

// Looks along the edge of the tile for the one gradient most of it follows
static float find_back(const Px *p, Back *best) {
    GArray *s = g_array_new(FALSE, FALSE, sizeof(int));
    int size = tx1 - tx0, in = size * .045f, deep = size * .11f, corner = size * .2f;
    for (int y = ty0 + in; y <= ty1 - in; y += 3)
        for (int x = tx0 + in; x <= tx1 - in; x += 3) {
            int ex = MIN(x - tx0, tx1 - x), ey = MIN(y - ty0, ty1 - y);
            if (MIN(ex, ey) > deep || (ex < corner && ey < corner)) continue;
            int i = y * N + x;
            g_array_append_val(s, i);
        }
    GRand *rnd = g_rand_new_with_seed(7);
    int top = -1;
    #define AT(k) g_array_index(s, int, k)
    for (int t = 0; t < 400; t++) {
        int a = AT(g_rand_int_range(rnd, 0, s->len)), b = AT(g_rand_int_range(rnd, 0, s->len));
        float ya = (a / N) / (float) N, yb = (b / N) / (float) N;
        if (fabsf(ya - yb) < .15f) continue;
        Back c;
        const float *pa = &p[a].r, *pb = &p[b].r;
        for (int k = 0; k < 3; k++) { c.c1[k] = (pb[k] - pa[k]) / (yb - ya); c.c0[k] = pa[k] - c.c1[k] * ya; }
        gboolean real = TRUE;      // a gradient that leaves 0..1 inside the tile joins two flat areas
        for (int k = 0; k < 3; k++) {
            float hi = c.c0[k] + c.c1[k] * ty0 / N, lo = c.c0[k] + c.c1[k] * ty1 / N;
            real &= hi > -.05f && hi < 1.05f && lo > -.05f && lo < 1.05f;
        }
        if (!real) continue;
        int n = 0;
        for (guint i = 0; i < s->len; i += 2) {
            float col[3], dl;
            back_at(&c, AT(i) / N, col);
            n += differ(&p[AT(i)], col, &dl) < .055f;
        }
        if (n > top) { top = n; *best = c; }
    }
    // least squares over what agrees with it
    double sw = 0, sy = 0, syy = 0, sc[3] = {0}, syc[3] = {0};
    for (guint i = 0; i < s->len; i++) {
        float col[3], dl, y = (AT(i) / N) / (float) N;
        const float *q = &p[AT(i)].r;
        back_at(best, AT(i) / N, col);
        if (differ(&p[AT(i)], col, &dl) >= .055f) continue;
        sw++; sy += y; syy += y * y;
        for (int k = 0; k < 3; k++) { sc[k] += q[k]; syc[k] += q[k] * y; }
    }
    double det = sw * syy - sy * sy;
    if (det > 1e-6)
        for (int k = 0; k < 3; k++) {
            best->c1[k] = (sw * syc[k] - sy * sc[k]) / det;
            best->c0[k] = (sc[k] - best->c1[k] * sy) / sw;
        }
    float share = sw / MAX(s->len, 1);
    #undef AT
    g_rand_free(rnd);
    g_array_free(s, TRUE);
    return share;
}

static void paint_tile(Px *o, const float *m) {
    float *soft = g_new(float, NP);
    blur(m, soft, 4);
    int x0, y0, x1, y1;
    bounds(m, &x0, &y0, &x1, &y1);
    for (int y = 0; y < N; y++) {
        float t = clampf((y - y0) / (float) MAX(y1 - y0, 1), 0, 1);
        for (int x = 0; x < N; x++) {
            int i = y * N + x;
            if (m[i] <= 0) continue;
            float rim = clampf(m[i] * (1 - soft[i]) * 2.2f, 0, 1);
            float lit = .28f + .72f * powf(fabsf(2 * t - 1), 1.6f) * (t < .5f ? 1 : .75f);
            if (style == TINTED) {
                float k = dark_mode ? mixf(.70f, .42f, t) : mixf(1.f, .80f, t);
                over(&o[i], tint[0] * k, tint[1] * k, tint[2] * k, m[i]);
                over(&o[i], 1, 1, 1, rim * lit * .45f);
            } else if (style == DARK) {
                float k = mixf(.235f, .105f, t);
                over(&o[i], k, k, k + .006f, m[i]);
                over(&o[i], 1, 1, 1, rim * lit * .30f);
            } else {
                if (dark_mode) over(&o[i], .05f, .05f, .06f, m[i] * mixf(.30f, .40f, t));
                over(&o[i], 1, 1, 1, m[i] * (dark_mode ? mixf(.14f, .05f, t) : mixf(.34f, .20f, t)));
                over(&o[i], 1, 1, 1, rim * lit * .80f);
            }
        }
    }
    g_free(soft);
}

static void folder(Px *p, Px *o) {
    // keeps the folder's own shading around a new middle colour
    double s = 0, n = 0;
    for (int i = 0; i < NP; i++) if (p[i].a > .9f) { s += lum(p[i].r, p[i].g, p[i].b); n++; }
    float mid = n ? s / n : .6f;
    float base[3] = {.62f, .64f, .67f};
    if (style == FOLDER_TINTED) memcpy(base, tint, sizeof base);
    for (int i = 0; i < NP; i++) {
        float d = (lum(p[i].r, p[i].g, p[i].b) - mid) * 1.15f;
        float *q = &o[i].r;
        for (int k = 0; k < 3; k++)
            q[k] = d > 0 ? mixf(base[k], 1, clampf(d / (1 - mid), 0, 1)) : base[k] * (1 + clampf(d / mid, -1, 0));
        o[i].a = p[i].a * (style == FOLDER_CLEAR ? .86f : 1);
    }
}

static void picture(const Px *p, const float *m, Px *o) {
    for (int i = 0; i < NP; i++) {
        if (m[i] <= 0) continue;
        float l = smooth(lum(p[i].r, p[i].g, p[i].b), -.15f, 1.02f);
        if (style == TINTED)
            over(&o[i], l < .6f ? tint[0] * l / .6f : mixf(tint[0], 1, (l - .6f) / .4f),
                 l < .6f ? tint[1] * l / .6f : mixf(tint[1], 1, (l - .6f) / .4f),
                 l < .6f ? tint[2] * l / .6f : mixf(tint[2], 1, (l - .6f) / .4f), m[i]);
        else
            over(&o[i], l, l, l, m[i] * .82f);
    }
}

static int cmpf(const void *a, const void *b) {
    float x = *(const float *) a, y = *(const float *) b;
    return (x > y) - (x < y);
}

static void job(gpointer data, gpointer u G_GNUC_UNUSED) {
    char **row = data;
    Px *p = load(row[1]);
    if (!p) { g_printerr("%s: cannot read %s\n", row[0], row[1]); g_strfreev(row); return; }
    Px *o = g_new0(Px, NP);
    if (style >= FOLDER_CLEAR) {
        folder(p, o);
        save(o, row[0]);
        g_free(p); g_free(o); g_strfreev(row);
        return;
    }
    float *m = g_new(float, NP), *g = g_new0(float, NP), *w = g_new0(float, NP), *t1 = g_new(float, NP);
    shape_of(p, m);

    double cover = 0, whole = 0, area = 0;
    for (int i = 0; i < NP; i++) { cover += MIN(m[i], tile[i]); whole += tile[i]; area += m[i]; }
    int x0, y0, x1, y1;
    bounds(m, &x0, &y0, &x1, &y1);
    float bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    gboolean odd = FALSE;
    const float *base = tile;
    gboolean big = bw > (tx1 - tx0) * 1.07f && bh > (ty1 - ty0) * 1.07f;
    if (cover / whole < .985 || big) {
        if (bw > 40 && area / (bw * bh) > .88f && fabsf(bw / bh - 1) < .06f) {
            fit_tile(&p, m);
            shape_of(p, m);
        } else odd = !big;
    }

    Back back;
    float share = odd ? 0 : find_back(p, &back);
    gboolean art = odd || share < .42f;
    if (art) {
        if (style == DARK) {
            save(p, row[0]);
        } else {
            picture(p, m, o);
            save(o, row[0]);
        }
        goto out;
    }

    // the symbol: how far each pixel is from the tile's colour, with its sign
    blur(tile, t1, 5);
    float light = 0, darker = 0;
    int cnt = 0;
    float *all = g_new(float, NP);
    for (int y = 0; y < N; y++) {
        float c[3];
        back_at(&back, y, c);
        for (int x = 0; x < N; x++) {
            int i = y * N + x;
            float dl, inside = smooth(t1[i], .93f, .995f);
            if (m[i] <= .02f) continue;
            float d = differ(&p[i], c, &dl);
            float k = smooth(d, .05f, .15f) * (tile[i] > .5f ? inside : m[i]);
            g[i] = k;
            w[i] = dl < 0 ? -d : d;
            if (k > .5f) { all[cnt++] = d; if (dl > 0) light += d; else darker += d; }
        }
    }
    if (!cnt) { cnt = 1; all[0] = 1; }
    qsort(all, cnt, sizeof(float), cmpf);
    float ref = MAX(all[(int) (cnt * .85f)], .12f);
    g_free(all);
    float sign = light >= darker * .8f ? 1 : -1;

    float mid[3];
    back_at(&back, N / 2, mid);
    float bl = lum(mid[0], mid[1], mid[2]);
    float sat = MAX(mid[0], MAX(mid[1], mid[2])) - MIN(mid[0], MIN(mid[1], mid[2]));

    if (style == DARK) {
        if (bl < .30f && sat < .35f) { save(p, row[0]); goto out; }
        paint_tile(o, base);
        for (int y = 0; y < N; y++) {
            float c[3];
            back_at(&back, y, c);
            float cl = lum(c[0], c[1], c[2]), up = cl < .55f ? (.55f - cl) / (1 - cl) : 0;
            for (int k = 0; k < 3; k++) c[k] = mixf(c[k], 1, up);
            for (int x = 0; x < N; x++) {
                int i = y * N + x;
                if (g[i] <= 0) continue;
                float s = MAX(p[i].r, MAX(p[i].g, p[i].b)) - MIN(p[i].r, MIN(p[i].g, p[i].b));
                float l = lum(p[i].r, p[i].g, p[i].b);
                Px q = p[i];
                if (sat > .25f && s < .22f && w[i] > 0) {       // a white symbol takes the tile's colour
                    q.r = c[0]; q.g = c[1]; q.b = c[2];
                    over(&o[i], q.r, q.g, q.b, g[i] * clampf(.25f + fabsf(w[i]) / ref, 0, 1));
                    continue;
                }
                if (s < .22f && l < .5f && sat <= .25f)          // black on white turns white on black
                    q.r = q.g = q.b = 1 - l * .9f;
                over(&o[i], q.r, q.g, q.b, g[i]);
            }
        }
        save(o, row[0]);
        goto out;
    }

    paint_tile(o, base);
    // a soft shadow lifts the symbol off the glass
    float *sh = g_new(float, NP);
    for (int i = 0; i < NP; i++) t1[i] = w[i] * sign > 0 ? g[i] : 0;
    blur(t1, sh, 7);
    for (int y = 8; y < N; y++)
        for (int x = 0; x < N; x++) {
            int i = y * N + x;
            over(&o[i], 0, 0, 0, sh[i - 7 * N] * tile[i] * (style == TINTED ? .22f : .20f));
        }
    g_free(sh);
    for (int y = 0; y < N; y++) {
        float v = 1 - .10f * clampf((y - ty0) / (float) (ty1 - ty0), 0, 1);
        for (int x = 0; x < N; x++) {
            int i = y * N + x;
            if (g[i] <= 0) continue;
            float k = powf(clampf(fabsf(w[i]) / ref, 0, 1), .75f);
            if (w[i] * sign > 0) {
                float c[3] = {v, v, v};
                if (style == TINTED) for (int n = 0; n < 3; n++) c[n] = mixf(v, tint[n], .10f);
                over(&o[i], c[0], c[1], c[2], g[i] * mixf(.30f, .97f, k));
            } else
                over(&o[i], sign < 0, sign < 0, sign < 0, g[i] * k * .50f);
        }
    }
    save(o, row[0]);
out:
    g_free(m); g_free(g); g_free(w); g_free(t1); g_free(p); g_free(o);
    g_strfreev(row);
}

int main(int argc, char **argv) {
    const char *names[] = {"dark", "clear", "tinted", "folder-clear", "folder-tinted"};
    int s = -1;
    for (int i = 0; argc == 6 && i < 5; i++) if (!strcmp(argv[1], names[i])) s = i;
    unsigned c[3];
    if (s < 0 || sscanf(argv[3], "#%2x%2x%2x", c, c + 1, c + 2) != 3) {
        g_printerr("mac-icon-style dark|clear|tinted|folder-clear|folder-tinted light|dark #rrggbb TILE OUTDIR < list\n");
        return 2;
    }
    style = s;
    dark_mode = !strcmp(argv[2], "dark");
    for (int i = 0; i < 3; i++) tint[i] = c[i] / 255.f;
    outdir = argv[5];
    g_mkdir_with_parents(outdir, 0755);
    Px *t = load(argv[4]);
    if (!t) { g_printerr("cannot read %s\n", argv[4]); return 1; }
    tile = g_new(float, NP);
    shape_of(t, tile);
    bounds(tile, &tx0, &ty0, &tx1, &ty1);
    g_free(t);
    GThreadPool *pool = g_thread_pool_new(job, NULL, MIN(4, g_get_num_processors()), TRUE, NULL);
    char line[4096];
    while (fgets(line, sizeof line, stdin)) {
        g_strchomp(line);
        char **row = g_strsplit(line, "\t", 2);
        if (row[0] && row[1] && !strchr(row[0], '/')) g_thread_pool_push(pool, row, NULL);
        else g_strfreev(row);
    }
    g_thread_pool_free(pool, FALSE, TRUE);
    return 0;
}
