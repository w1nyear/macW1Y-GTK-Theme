/* SPDX-License-Identifier: GPL-3.0-or-later */
/* mac-activity-monitor — Activity Monitor of macOS Tahoe on top of /proc */
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/inet_diag.h>
#include <linux/netlink.h>
#include <linux/rtnetlink.h>
#include <linux/sock_diag.h>
#include <linux/tcp.h>
#include <gio/gdesktopappinfo.h>
#include <locale.h>
#include <pwd.h>
#include <signal.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>
#include "mac_app.h"

/* ---- One process ---- */
#define AM_TYPE_PROC (am_proc_get_type())
G_DECLARE_FINAL_TYPE(AmProc, am_proc, AM, PROC, GObject)
struct _AmProc {
    GObject parent;
    int pid, ppid, pgid, uid;
    char *name, *path, *user;
    GIcon *icon;
    const char *kind;
    char state;
    gboolean app, no_sleep, seen, sampled;
    guint64 start, ticks, wake_total, rss, virt, shared, rd, wr, rd0, wr0, gpu_ns, tx, rx, txp, rxp, faults;
    double cpu, gpu, wake, energy, energy_avg;
    int threads, fds;
    double shown[32]; /* what the order of the rows goes by: changes all at once */
    gint64 gpu_scan;
    GArray *gpu_fds;
};
enum { SIG_TICK, N_SIG };
static guint proc_sig[N_SIG];
G_DEFINE_FINAL_TYPE(AmProc, am_proc, G_TYPE_OBJECT)
static void am_proc_finalize(GObject *o) {
    AmProc *p = AM_PROC(o);
    g_free(p->name); g_free(p->path); g_free(p->user);
    g_clear_object(&p->icon);
    if (p->gpu_fds) g_array_unref(p->gpu_fds);
    G_OBJECT_CLASS(am_proc_parent_class)->finalize(o);
}
static void am_proc_class_init(AmProcClass *k) {
    G_OBJECT_CLASS(k)->finalize = am_proc_finalize;
    proc_sig[SIG_TICK] = g_signal_new("tick", AM_TYPE_PROC, G_SIGNAL_RUN_FIRST, 0, NULL, NULL, NULL, G_TYPE_NONE, 0);
}
static void am_proc_init(AmProc *p) { p->fds = -1; }

/* ---- State of the program ---- */
enum { TAB_CPU, TAB_MEM, TAB_ENERGY, TAB_DISK, TAB_NET, N_TABS };
enum { SHOW_ALL, SHOW_MINE, SHOW_SYSTEM, SHOW_ACTIVE, SHOW_APPS };
#define HIST 120
typedef struct { double a[HIST], b[HIST]; int n; } Hist;
typedef struct { guint64 user, sys, idle, total; } CpuStat;
typedef struct { guint64 rd, wr, rdn, wrn, rx, tx, rxp, txp; } IoStat;

static struct {
    GtkWidget *win, *sub, *view, *search, *quit, *info, *foot, *graph;
    GtkWidget *val[8];
    GListStore *store;
    GtkFilter *filter;
    GtkSingleSelection *sel;
    GHashTable *procs, *icons, *cols;
    int tab, show, period, ncpu, nthreads, nprocs;
    guint timer;
    char *query;
    CpuStat cpu;
    IoStat io, rate;
    double cpu_sys, cpu_user, gpu_all;
    Hist hist[N_TABS];
    gint64 last;
    long hz, page;
    gboolean to_top;
} S;

static char *slurp(const char *path, char *buf, size_t n) {
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) return NULL;
    ssize_t r = read(fd, buf, n - 1);
    close(fd);
    if (r < 0) return NULL;
    buf[r] = 0;
    return buf;
}

/* ---- Formats ---- */
static char *fmt_time(double s) {
    guint64 t = (guint64)s;
    const char *dec = localeconv()->decimal_point;
    int cc = (int)((s - (double)t) * 100);
    if (t >= 3600) return g_strdup_printf("%d:%02d:%02d%s%02d", (int)(t / 3600), (int)(t / 60 % 60), (int)(t % 60), dec, cc);
    if (t >= 60) return g_strdup_printf("%d:%02d%s%02d", (int)(t / 60), (int)(t % 60), dec, cc);
    return g_strdup_printf("%d%s%02d", (int)t, dec, cc);
}
static char *fmt_size(double b, double k) {
    const char *u[] = {MT("bytes", "байт", "байт"), MT("KB", "КБ", "КБ"), MT("MB", "МБ", "МБ"), MT("GB", "ГБ", "ГБ"), MT("TB", "ТБ", "ТБ")};
    int i = 0;
    while (b >= k && i < 4) { b /= k; i++; }
    return g_strdup_printf(i < 2 ? "%.0f %s" : i == 2 ? "%.1f %s" : "%.2f %s", b, u[i]);
}
static char *fmt_bytes(double b) { return fmt_size(b, 1000); }
static char *fmt_mem(double b) { return fmt_size(b, 1024); } /* memory is counted in powers of two */
static char *fmt_count(guint64 n) { return g_strdup_printf("%'" G_GUINT64_FORMAT, n); }

/* ---- Columns ---- */
typedef enum { C_NAME, C_CPU, C_TIME, C_THREADS, C_WAKE, C_KIND, C_GPU, C_GPUTIME, C_PID, C_USER, C_MEM, C_FDS, C_ENERGY, C_ENERGY_AVG,
    C_NAP, C_NOSLEEP, C_WR, C_RD, C_TX, C_RX, C_TXP, C_RXP, N_COLS } Col;
static const struct { const char *en, *ru, *uk; int width; gboolean left; } COLS[N_COLS] = {
    [C_NAME] = {"Process Name", "Имя процесса", "Назва процесу", 180, TRUE},
    [C_CPU] = {"% CPU", "% ЦП", "% ЦП", 88}, [C_TIME] = {"CPU Time", "Время ЦП", "Час ЦП", 88},
    [C_THREADS] = {"Threads", "Потоки", "Потоки", 74}, [C_WAKE] = {"Idle Wake-Ups", "Пробуждения", "Пробудження", 108},
    [C_KIND] = {"Kind", "Тип", "Тип", 74}, [C_GPU] = {"% GPU", "% ГП", "% ГП", 74}, [C_GPUTIME] = {"GPU Time", "Время ГП", "Час ГП", 88},
    [C_PID] = {"PID", "PID", "PID", 62}, [C_USER] = {"User", "Пользователь", "Користувач", 104, TRUE},
    [C_MEM] = {"Memory", "Память", "Памʼять", 100}, [C_FDS] = {"Ports", "Порты", "Порти", 74},
    [C_ENERGY] = {"Energy Impact", "Энергозатратность", "Енерговитрати", 138}, [C_ENERGY_AVG] = {"Average Impact", "Средняя", "Середня", 118},
    [C_NAP] = {"App Nap", "App Nap", "App Nap", 84}, [C_NOSLEEP] = {"Preventing Sleep", "Запрет сна", "Заборона сну", 128},
    [C_WR] = {"Bytes Written", "Записано", "Записано", 124}, [C_RD] = {"Bytes Read", "Прочитано", "Прочитано", 124},
    [C_TX] = {"Sent Bytes", "Отправлено", "Надіслано", 116}, [C_RX] = {"Rcvd Bytes", "Получено", "Отримано", 116},
    [C_TXP] = {"Sent Packets", "Отпр. пакетов", "Надісл. пакетів", 118}, [C_RXP] = {"Rcvd Packets", "Получ. пакетов", "Отрим. пакетів", 118},
};
static const Col TABS[N_TABS][12] = {
    {C_NAME, C_CPU, C_TIME, C_THREADS, C_WAKE, C_KIND, C_GPU, C_GPUTIME, C_PID, C_USER, N_COLS},
    {C_NAME, C_MEM, C_THREADS, C_FDS, C_PID, C_USER, N_COLS},
    {C_NAME, C_ENERGY, C_ENERGY_AVG, C_NAP, C_NOSLEEP, C_USER, N_COLS},
    {C_NAME, C_WR, C_RD, C_KIND, C_PID, C_USER, N_COLS},
    {C_NAME, C_TX, C_RX, C_TXP, C_RXP, C_PID, C_USER, N_COLS},
};
static double num(AmProc *p, Col c) {
    switch (c) {
    case C_CPU: return p->cpu; case C_TIME: return p->ticks; case C_THREADS: return p->threads; case C_WAKE: return p->wake;
    case C_GPU: return p->gpu; case C_GPUTIME: return p->gpu_ns; case C_PID: return p->pid; case C_MEM: return p->rss - p->shared;
    case C_FDS: return p->fds; case C_ENERGY: return p->energy; case C_ENERGY_AVG: return p->energy_avg; case C_NAP: return p->state == 'T';
    case C_NOSLEEP: return p->no_sleep; case C_WR: return p->wr; case C_RD: return p->rd; case C_TX: return p->tx; case C_RX: return p->rx;
    case C_TXP: return p->txp; case C_RXP: return p->rxp;
    default: return 0;
    }
}
static char *text(AmProc *p, Col c) {
    double v = num(p, c);
    switch (c) {
    case C_NAME: return g_strdup(p->name);
    case C_KIND: return g_strdup(p->kind);
    case C_USER: return g_strdup(p->user);
    case C_CPU: case C_GPU: case C_ENERGY: case C_ENERGY_AVG: return g_strdup_printf("%.1f", v);
    case C_TIME: return fmt_time((double)p->ticks / S.hz);
    case C_GPUTIME: return fmt_time(v / 1e9);
    case C_NAP: case C_NOSLEEP: return g_strdup(v ? MT("Yes", "Да", "Так") : MT("No", "Нет", "Ні"));
    case C_FDS: return v < 0 ? g_strdup("") : g_strdup_printf("%.0f", v);
    case C_MEM: return fmt_mem(v);
    case C_TX: case C_RX: return fmt_bytes(v);
    case C_WR: case C_RD: return p->rd == 0 && p->wr == 0 && p->uid != (int)getuid() ? g_strdup("") : fmt_bytes(v);
    case C_TXP: case C_RXP: return fmt_count((guint64)v);
    default: return g_strdup_printf("%.0f", v);
    }
}

/* ---- Reading the system ---- */
static void add_icon(const char *key, GIcon *icon) {
    static const char *generic[] = {"env", "sh", "bash", "python3", "python", "flatpak", "gjs", "java", "node", "sudo", "pkexec", "wine", "gapplication", "xdg-open", "dbus-launch", NULL};
    if (!key || !*key || g_strv_contains(generic, key) || g_hash_table_contains(S.icons, key)) return;
    g_hash_table_insert(S.icons, g_ascii_strdown(key, -1), g_object_ref(icon));
}
static void load_icons(void) {
    S.icons = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, g_object_unref);
    GList *all = g_app_info_get_all();
    for (GList *l = all; l; l = l->next) {
        GIcon *ic = g_app_info_get_icon(l->data);
        const char *ex = g_app_info_get_executable(l->data);
        if (!ic) continue;
        if (ex) {
            char *b = g_path_get_basename(ex);
            add_icon(b, ic);
            g_free(b);
        }
        if (G_IS_DESKTOP_APP_INFO(l->data)) add_icon(g_desktop_app_info_get_startup_wm_class(l->data), ic);
    }
    g_list_free_full(all, g_object_unref);
}

static void identify(AmProc *p, const char *comm) {
    char path[64], buf[4096];
    struct stat st;
    snprintf(path, sizeof path, "/proc/%d", p->pid);
    p->uid = stat(path, &st) ? -1 : (int)st.st_uid;
    struct passwd *pw = getpwuid(p->uid);
    p->user = pw ? g_strdup(pw->pw_name) : g_strdup_printf("%d", p->uid);
    snprintf(path, sizeof path, "/proc/%d/exe", p->pid);
    ssize_t n = readlink(path, buf, sizeof buf - 1);
    char *exe = NULL, *arg = NULL;
    p->kind = "64-bit";
    if (n > 0) {
        buf[n] = 0;
        p->path = g_strdup(buf);
        exe = g_path_get_basename(buf);
        char h[8] = "";
        if (slurp(path, h, sizeof h) && h[4] == 1) p->kind = "32-bit";
    }
    snprintf(path, sizeof path, "/proc/%d/cmdline", p->pid);
    if (slurp(path, buf, sizeof buf) && buf[0]) {
        if (!p->path) p->path = g_strdup(buf);
        /* Windows programs name themselves with a path of Windows */
        char *w = strrchr(buf, '\\');
        if (w && g_str_has_suffix(buf, ".exe")) { arg = g_strdup(w + 1); p->kind = "Windows"; }
        else {
            char *sp = strchr(buf, ' ');
            if (sp) *sp = 0;
            arg = g_path_get_basename(buf);
        }
    }
    /* The kernel keeps 15 letters: take the rest from the file, if it is the same name */
    const char *name = comm;
    size_t cl = strlen(comm);
    if (exe && !strncmp(exe, comm, cl)) name = exe;
    else if (arg && !strncmp(arg, comm, cl)) name = arg;
    p->name = g_strdup(name);
    const char *keys[] = {exe, arg, comm};
    for (int i = 0; i < 3 && !p->icon; i++) {
        char *k = keys[i] ? g_ascii_strdown(keys[i], -1) : NULL;
        GIcon *ic = k ? g_hash_table_lookup(S.icons, k) : NULL;
        if (ic) { p->icon = g_object_ref(ic); p->app = TRUE; }
        g_free(k);
    }
    g_free(exe); g_free(arg);
}

/* Time of the video card: the driver tells it for each open file of the card */
static void read_gpu(AmProc *p, double dt) {
    char path[80], buf[4096];
    gint64 now = g_get_monotonic_time();
    if (!p->gpu_fds) p->gpu_fds = g_array_new(FALSE, FALSE, sizeof(int));
    if (now - p->gpu_scan > 12 * G_USEC_PER_SEC) {
        p->gpu_scan = now + g_random_int_range(0, 4) * G_USEC_PER_SEC;
        g_array_set_size(p->gpu_fds, 0);
        snprintf(path, sizeof path, "/proc/%d/fd", p->pid);
        DIR *d = opendir(path);
        p->fds = d ? 0 : -1;
        for (struct dirent *e; d && (e = readdir(d));) {
            if (e->d_name[0] == '.') continue;
            p->fds++;
            char l[64];
            ssize_t n = readlinkat(dirfd(d), e->d_name, l, sizeof l - 1);
            if (n > 0 && (l[n] = 0, g_str_has_prefix(l, "/dev/dri/"))) {
                int fd = atoi(e->d_name);
                g_array_append_val(p->gpu_fds, fd);
            }
        }
        if (d) closedir(d);
    }
    guint64 total = 0, ids[64];
    guint nid = 0;
    for (guint i = 0; i < p->gpu_fds->len; i++) {
        snprintf(path, sizeof path, "/proc/%d/fdinfo/%d", p->pid, g_array_index(p->gpu_fds, int, i));
        if (!slurp(path, buf, sizeof buf)) continue;
        char *q = strstr(buf, "drm-client-id:");
        guint64 id = q ? g_ascii_strtoull(q + 14, NULL, 10) : 0;
        gboolean dup = !q;
        for (guint k = 0; k < nid; k++) dup |= ids[k] == id;
        if (dup || nid == G_N_ELEMENTS(ids)) continue;
        ids[nid++] = id;
        for (q = buf; (q = strstr(q, "drm-engine-")); q++) {
            if (g_str_has_prefix(q, "drm-engine-capacity")) continue;
            char *v = strchr(q, ':');
            if (v) total += g_ascii_strtoull(v + 1, NULL, 10);
        }
    }
    p->gpu = p->sampled && dt > 0 && total > p->gpu_ns ? MIN(100, (total - p->gpu_ns) / dt / 1e7) : 0;
    p->gpu_ns = MAX(total, p->gpu_ns);
}

typedef struct { guint64 tx, rx, txp, rxp; gboolean seen; } Sock;
static GHashTable *socks; /* inode -> Sock, the last counters */
static void read_net(void) {
    static int nl = -2;
    if (nl == -2) nl = socket(AF_NETLINK, SOCK_RAW | SOCK_CLOEXEC, NETLINK_SOCK_DIAG);
    if (nl < 0) return;
    if (!socks) socks = g_hash_table_new_full(g_int_hash, g_int_equal, g_free, g_free);
    GHashTable *delta = g_hash_table_new_full(g_int_hash, g_int_equal, g_free, g_free);
    GHashTableIter it;
    gpointer k, v;
    g_hash_table_iter_init(&it, socks);
    while (g_hash_table_iter_next(&it, NULL, &v)) ((Sock *)v)->seen = FALSE;
    static char buf[1 << 16];
    for (int fam = 0; fam < 2; fam++) {
        struct { struct nlmsghdr h; struct inet_diag_req_v2 r; } q = {
            .h = {.nlmsg_len = sizeof q, .nlmsg_type = SOCK_DIAG_BY_FAMILY, .nlmsg_flags = NLM_F_REQUEST | NLM_F_DUMP},
            .r = {.sdiag_family = fam ? AF_INET6 : AF_INET, .sdiag_protocol = IPPROTO_TCP, .idiag_ext = 1 << (INET_DIAG_INFO - 1), .idiag_states = ~(1u << 10)}};
        if (send(nl, &q, sizeof q, 0) < 0) continue;
        for (gboolean done = FALSE; !done;) {
            int n = recv(nl, buf, sizeof buf, 0);
            if (n <= 0) break;
            for (struct nlmsghdr *h = (void *)buf; NLMSG_OK(h, (unsigned)n); h = NLMSG_NEXT(h, n)) {
                if (h->nlmsg_type == NLMSG_DONE || h->nlmsg_type == NLMSG_ERROR) { done = TRUE; break; }
                struct inet_diag_msg *m = NLMSG_DATA(h);
                int left = h->nlmsg_len - NLMSG_LENGTH(sizeof *m);
                for (struct rtattr *a = (void *)(m + 1); RTA_OK(a, left); a = RTA_NEXT(a, left)) {
                    if (a->rta_type != INET_DIAG_INFO || !m->idiag_inode) continue;
                    struct tcp_info ti = {0};
                    memcpy(&ti, RTA_DATA(a), MIN(sizeof ti, (size_t)RTA_PAYLOAD(a)));
                    int ino = m->idiag_inode;
                    Sock *o = g_hash_table_lookup(socks, &ino), now = {ti.tcpi_bytes_acked, ti.tcpi_bytes_received, ti.tcpi_segs_out, ti.tcpi_segs_in, TRUE};
                    Sock *dl = g_new0(Sock, 1);
                    *dl = now;
                    if (o && now.tx >= o->tx && now.rx >= o->rx) *dl = (Sock){now.tx - o->tx, now.rx - o->rx, now.txp - o->txp, now.rxp - o->rxp, TRUE};
                    if (!o) { o = g_new(Sock, 1); g_hash_table_insert(socks, g_memdup2(&ino, sizeof ino), o); }
                    *o = now;
                    if (dl->tx || dl->rx) g_hash_table_insert(delta, g_memdup2(&ino, sizeof ino), dl);
                    else g_free(dl);
                }
            }
        }
    }
    g_hash_table_iter_init(&it, socks);
    while (g_hash_table_iter_next(&it, NULL, &v)) if (!((Sock *)v)->seen) g_hash_table_iter_remove(&it);
    /* Whose sockets these are is known for one's own programs */
    if (g_hash_table_size(delta)) {
        g_hash_table_iter_init(&it, S.procs);
        while (g_hash_table_iter_next(&it, &k, &v)) {
            AmProc *p = v;
            if (p->uid != (int)getuid() && getuid()) continue;
            char path[64];
            snprintf(path, sizeof path, "/proc/%d/fd", p->pid);
            DIR *d = opendir(path);
            for (struct dirent *e; d && (e = readdir(d));) {
                char l[64];
                ssize_t n = readlinkat(dirfd(d), e->d_name, l, sizeof l - 1);
                if (n <= 8 || strncmp(l, "socket:[", 8)) continue;
                l[n] = 0;
                int ino = atoi(l + 8);
                Sock *x = g_hash_table_lookup(delta, &ino);
                if (x) { p->tx += x->tx; p->rx += x->rx; p->txp += x->txp; p->rxp += x->rxp; g_hash_table_remove(delta, &ino); }
            }
            if (d) closedir(d);
        }
    }
    g_hash_table_unref(delta);
}

static void read_totals(double dt) {
    static char buf[1 << 16];
    if (slurp("/proc/stat", buf, sizeof buf)) {
        guint64 v[8] = {0};
        sscanf(buf, "cpu %lu %lu %lu %lu %lu %lu %lu %lu", &v[0], &v[1], &v[2], &v[3], &v[4], &v[5], &v[6], &v[7]);
        CpuStat n = {v[0] + v[1], v[2] + v[5] + v[6] + v[7], v[3] + v[4], 0};
        n.total = n.user + n.sys + n.idle;
        double d = n.total - S.cpu.total;
        if (S.cpu.total && d > 0) {
            S.cpu_user = 100.0 * (n.user - S.cpu.user) / d;
            S.cpu_sys = 100.0 * (n.sys - S.cpu.sys) / d;
        }
        S.cpu = n;
    }
    IoStat n = {0};
    char *line, *save, p[128];
    if (slurp("/proc/diskstats", buf, sizeof buf))
        for (line = strtok_r(buf, "\n", &save); line; line = strtok_r(NULL, "\n", &save)) {
            char dev[40];
            guint64 r, rs, w, ws;
            if (sscanf(line, "%*u %*u %39s %lu %*u %lu %*u %lu %*u %lu", dev, &r, &rs, &w, &ws) != 5) continue;
            snprintf(p, sizeof p, "/sys/block/%s/device", dev);
            if (access(p, F_OK)) continue;
            n.rdn += r; n.rd += rs * 512; n.wrn += w; n.wr += ws * 512;
        }
    if (slurp("/proc/net/dev", buf, sizeof buf))
        for (line = strtok_r(buf, "\n", &save); line; line = strtok_r(NULL, "\n", &save)) {
            char dev[40];
            guint64 rx, rxp, tx, txp;
            char *c = strchr(line, ':');
            if (!c) continue;
            *c = ' ';
            if (sscanf(line, "%39s %lu %lu %*u %*u %*u %*u %*u %*u %lu %lu", dev, &rx, &rxp, &tx, &txp) != 5) continue;
            snprintf(p, sizeof p, "/sys/class/net/%s/device", dev);
            if (access(p, F_OK)) continue;
            n.rx += rx; n.rxp += rxp; n.tx += tx; n.txp += txp;
        }
#define RATE(f) S.rate.f = S.last && dt > 0 && n.f >= S.io.f ? (guint64)((n.f - S.io.f) / dt) : 0
    RATE(rd); RATE(wr); RATE(rdn); RATE(wrn); RATE(rx); RATE(tx); RATE(rxp); RATE(txp);
    S.io = n;
}

static void read_inhibitors(void) {
    static GDBusConnection *bus;
    GHashTableIter it;
    gpointer v;
    if (!bus) bus = g_bus_get_sync(G_BUS_TYPE_SYSTEM, NULL, NULL);
    if (!bus) return;
    GVariant *r = g_dbus_connection_call_sync(bus, "org.freedesktop.login1", "/org/freedesktop/login1", "org.freedesktop.login1.Manager",
                                              "ListInhibitors", NULL, G_VARIANT_TYPE("(a(ssssuu))"), 0, 300, NULL, NULL);
    g_hash_table_iter_init(&it, S.procs);
    while (g_hash_table_iter_next(&it, NULL, &v)) ((AmProc *)v)->no_sleep = FALSE;
    if (!r) return;
    GVariantIter *l;
    const char *what, *mode;
    guint32 pid;
    g_variant_get(r, "(a(ssssuu))", &l);
    while (g_variant_iter_loop(l, "(&s&s&s&suu)", &what, NULL, NULL, &mode, NULL, &pid)) {
        AmProc *p = g_hash_table_lookup(S.procs, GINT_TO_POINTER(pid));
        if (p && !strcmp(mode, "block") && (strstr(what, "sleep") || strstr(what, "idle"))) p->no_sleep = TRUE;
    }
    g_variant_iter_free(l);
    g_variant_unref(r);
}

static void read_procs(double dt) {
    char path[64], buf[4096];
    GHashTableIter it;
    gpointer v;
    double up = 0;
    if (slurp("/proc/uptime", buf, sizeof buf)) up = g_ascii_strtod(buf, NULL);
    g_hash_table_iter_init(&it, S.procs);
    while (g_hash_table_iter_next(&it, NULL, &v)) ((AmProc *)v)->seen = FALSE;
    GPtrArray *fresh = g_ptr_array_new_with_free_func(g_object_unref);
    DIR *d = opendir("/proc");
    S.nthreads = S.nprocs = 0;
    S.gpu_all = 0;
    for (struct dirent *e; d && (e = readdir(d));) {
        int pid = atoi(e->d_name);
        if (pid <= 0) continue;
        snprintf(path, sizeof path, "/proc/%d/stat", pid);
        if (!slurp(path, buf, sizeof buf)) continue;
        char *l = strchr(buf, '('), *r = strrchr(buf, ')'), st;
        if (!l || !r) continue;
        *r = 0;
        int ppid, pgid, thr;
        unsigned long minf, majf, ut, stt;
        unsigned long long start;
        if (sscanf(r + 2, "%c %d %d %*d %*d %*d %*u %lu %*u %lu %*u %lu %lu %*d %*d %*d %*d %d %*d %llu", &st, &ppid, &pgid, &minf, &majf, &ut, &stt, &thr, &start) != 9) continue;
        AmProc *p = g_hash_table_lookup(S.procs, GINT_TO_POINTER(pid));
        gboolean first = !p || p->start != start;
        if (first) {
            if (p) { /* the number was given to another process */
                guint pos;
                if (g_list_store_find(S.store, p, &pos)) g_list_store_remove(S.store, pos);
            }
            p = g_object_new(AM_TYPE_PROC, NULL);
            p->pid = pid;
            p->start = start;
            identify(p, l + 1);
            g_hash_table_insert(S.procs, GINT_TO_POINTER(pid), p);
            g_ptr_array_add(fresh, g_object_ref(p));
        }
        guint64 ticks = ut + stt;
        p->ppid = ppid; p->pgid = pgid; p->state = st; p->threads = thr; p->faults = minf + majf;
        p->cpu = !first && p->sampled && dt > 0 && ticks > p->ticks ? 100.0 * (ticks - p->ticks) / S.hz / dt : 0;
        p->ticks = ticks;
        snprintf(path, sizeof path, "/proc/%d/statm", pid);
        unsigned long vm = 0, rss = 0, sh = 0;
        if (slurp(path, buf, sizeof buf)) sscanf(buf, "%lu %lu %lu", &vm, &rss, &sh);
        p->virt = vm * S.page; p->rss = rss * S.page; p->shared = MIN(sh, rss) * S.page;
        gboolean kernel = ppid == 2 || pid == 2;
        if (!kernel) {
            snprintf(path, sizeof path, "/proc/%d/status", pid);
            char *q = slurp(path, buf, sizeof buf) ? strstr(buf, "voluntary_ctxt_switches:") : NULL;
            guint64 w = q ? g_ascii_strtoull(q + 24, NULL, 10) : 0;
            p->wake = p->sampled && dt > 0 && w > p->wake_total ? (w - p->wake_total) / dt : 0;
            p->wake_total = w;
            snprintf(path, sizeof path, "/proc/%d/io", pid);
            if (slurp(path, buf, sizeof buf)) {
                if ((q = strstr(buf, "\nread_bytes:"))) p->rd = g_ascii_strtoull(q + 12, NULL, 10);
                if ((q = strstr(buf, "\nwrite_bytes:"))) p->wr = g_ascii_strtoull(q + 13, NULL, 10);
            }
            read_gpu(p, dt);
        }
        /* Work of the processor and the video card, plus the price of each wake-up */
        p->energy = p->cpu + p->gpu * 1.5 + p->wake * 0.01;
        double age = up - (double)start / S.hz;
        p->energy_avg = age > 1 ? 100.0 * ticks / S.hz / age + p->gpu_ns / 1e7 * 1.5 / age : 0;
        p->seen = p->sampled = TRUE;
        S.nthreads += thr; S.nprocs++; S.gpu_all += p->gpu;
    }
    if (d) closedir(d);
    g_hash_table_iter_init(&it, S.procs);
    while (g_hash_table_iter_next(&it, NULL, &v)) {
        AmProc *p = v;
        guint pos;
        if (p->seen) continue;
        if (g_list_store_find(S.store, p, &pos)) g_list_store_remove(S.store, pos);
        g_hash_table_iter_remove(&it);
    }
    g_list_store_splice(S.store, g_list_model_get_n_items(G_LIST_MODEL(S.store)), 0, fresh->pdata, fresh->len);
    g_ptr_array_unref(fresh);
}

static void push(int tab, double a, double b) {
    Hist *h = &S.hist[tab];
    memmove(h->a, h->a + 1, sizeof h->a - sizeof *h->a);
    memmove(h->b, h->b + 1, sizeof h->b - sizeof *h->b);
    h->a[HIST - 1] = a;
    h->b[HIST - 1] = b;
    h->n = MIN(HIST, h->n + 1);
}
typedef struct { guint64 total, avail, cached, swap, app, wired, zram; double press; } Mem;
static Mem read_mem(void) {
    static char buf[8192];
    Mem m = {0};
    if (!slurp("/proc/meminfo", buf, sizeof buf)) return m;
#define MI(k) ({ char *q_ = strstr(buf, k ":"); q_ ? g_ascii_strtoull(q_ + sizeof(k), NULL, 10) * 1024 : 0; })
    m.total = MI("MemTotal"); m.avail = MI("MemAvailable");
    m.cached = MI("\nCached") + MI("Buffers") + MI("SReclaimable") - MI("Shmem");
    m.swap = MI("SwapTotal") - MI("SwapFree");
    m.app = MI("AnonPages") + MI("Shmem");
    m.wired = MI("SUnreclaim") + MI("KernelStack") + MI("PageTables") + MI("Unevictable");
    char z[256];
    if (slurp("/sys/block/zram0/mm_stat", z, sizeof z)) { unsigned long o, c, u; if (sscanf(z, "%lu %lu %lu", &o, &c, &u) == 3) m.zram = u; }
    m.press = m.total ? 100.0 * (m.total - m.avail) / m.total : 0;
    return m;
}

/* ---- Panel at the bottom ---- */
static void draw_graph(GtkDrawingArea *a G_GNUC_UNUSED, cairo_t *c, int w, int h, gpointer u G_GNUC_UNUSED) {
    Hist *hs = &S.hist[S.tab];
    static const double col[N_TABS][2][3] = {
        {{.93, .27, .31}, {.24, .72, .9}}, {{.3, .8, .35}, {.3, .8, .35}}, {{.24, .72, .9}, {.24, .72, .9}}, {{.24, .72, .9}, {.93, .27, .31}}, {{.24, .72, .9}, {.93, .27, .31}}};
    double top = S.tab == TAB_CPU || S.tab == TAB_MEM ? 100 : 1;
    gboolean stack = S.tab == TAB_CPU;
    for (int i = 0; i < HIST; i++) top = MAX(top, stack ? hs->a[i] + hs->b[i] : MAX(hs->a[i], hs->b[i]));
    double sx = (double)w / (HIST - 1);
    for (int s = 1; s >= 0; s--) {
        int from = HIST - hs->n;
        if (hs->n < 2) return;
        cairo_move_to(c, from * sx, h);
        for (int i = from; i < HIST; i++) {
            double v = s ? (stack ? hs->a[i] + hs->b[i] : hs->b[i]) : hs->a[i];
            cairo_line_to(c, i * sx, h - v / top * (h - 2));
        }
        cairo_line_to(c, w, h);
        cairo_close_path(c);
        const double *k = col[S.tab][s];
        static const double tight[3] = {.95, .77, .2};
        if (S.tab == TAB_MEM && S.hist[TAB_MEM].a[HIST - 1] > 85) k = tight;
        cairo_set_source_rgba(c, k[0], k[1], k[2], .45);
        cairo_fill_preserve(c);
        cairo_set_source_rgb(c, k[0], k[1], k[2]);
        cairo_set_line_width(c, 1);
        cairo_stroke(c);
    }
}
static GtkWidget *foot_cell(const char **rows, int n, int first, int width) {
    GtkWidget *b = mac_vbox("am-cell");
    gtk_widget_set_size_request(b, width, -1);
    for (int i = 0; i < n; i++) {
        GtkWidget *r = mac_hbox("am-kv"), *k = mac_label(rows[i], NULL, 0);
        gtk_widget_set_hexpand(k, TRUE);
        gtk_box_append(GTK_BOX(r), k);
        S.val[first + i] = mac_label("", NULL, 1);
        gtk_box_append(GTK_BOX(r), S.val[first + i]);
        gtk_box_append(GTK_BOX(b), r);
    }
    return b;
}
static void build_foot(void) {
    GtkWidget *w;
    while ((w = gtk_widget_get_first_child(S.foot))) gtk_box_remove(GTK_BOX(S.foot), w);
    memset(S.val, 0, sizeof S.val);
    const char *title[N_TABS] = {MT("CPU LOAD", "НАГРУЗКА ЦП", "НАВАНТАЖЕННЯ ЦП"), MT("MEMORY PRESSURE", "НАГРУЗКА НА ПАМЯТЬ", "НАВАНТАЖЕННЯ НА ПАМʼЯТЬ"),
        MT("ENERGY IMPACT", "ЭНЕРГОЗАТРАТНОСТЬ", "ЕНЕРГОВИТРАТИ"), MT("IO", "ВВОД-ВЫВОД", "ВВЕДЕННЯ-ВИВЕДЕННЯ"), MT("DATA", "ДАННЫЕ", "ДАНІ")};
    GtkWidget *g = mac_vbox("am-cell");
    gtk_widget_set_size_request(g, 184, -1);
    gtk_box_append(GTK_BOX(g), mac_label(title[S.tab], "am-graph-title", .5));
    S.graph = gtk_drawing_area_new();
    gtk_widget_set_size_request(S.graph, -1, 64);
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(S.graph), draw_graph, NULL, NULL);
    gtk_box_append(GTK_BOX(g), S.graph);
    const char *l[4] = {0}, *r[4] = {0};
    int nl = 0, nr = 0;
    switch (S.tab) {
    case TAB_CPU:
        l[nl++] = MT("System:", "Система:", "Система:"); l[nl++] = MT("User:", "Пользователь:", "Користувач:"); l[nl++] = MT("Idle:", "Свободно:", "Вільно:");
        r[nr++] = MT("Threads:", "Потоки:", "Потоки:"); r[nr++] = MT("Processes:", "Процессы:", "Процеси:"); break;
    case TAB_MEM:
        l[nl++] = MT("Physical Memory:", "Физическая память:", "Фізична памʼять:"); l[nl++] = MT("Memory Used:", "Используется:", "Використано:");
        l[nl++] = MT("Cached Files:", "Кэш файлов:", "Кеш файлів:"); l[nl++] = MT("Swap Used:", "Использ. подкачка:", "Файл підкачки:");
        r[nr++] = MT("App Memory:", "Память программ:", "Памʼять програм:"); r[nr++] = MT("Wired Memory:", "Зарезервировано:", "Зарезервовано:"); r[nr++] = MT("Compressed:", "Сжато:", "Стиснуто:"); break;
    case TAB_ENERGY:
        l[nl++] = MT("Processor:", "Процессор:", "Процесор:"); l[nl++] = MT("Graphics:", "Графика:", "Графіка:");
        r[nr++] = MT("Threads:", "Потоки:", "Потоки:"); r[nr++] = MT("Processes:", "Процессы:", "Процеси:"); break;
    case TAB_DISK:
        l[nl++] = MT("Reads in:", "Операций чтения:", "Операцій читання:"); l[nl++] = MT("Writes out:", "Операций записи:", "Операцій запису:");
        l[nl++] = MT("Reads in/sec:", "Чтений/с:", "Читань/с:"); l[nl++] = MT("Writes out/sec:", "Записей/с:", "Записів/с:");
        r[nr++] = MT("Data read:", "Прочитано:", "Прочитано:"); r[nr++] = MT("Data written:", "Записано:", "Записано:");
        r[nr++] = MT("Data read/sec:", "Чтение/с:", "Читання/с:"); r[nr++] = MT("Data written/sec:", "Запись/с:", "Запис/с:"); break;
    case TAB_NET:
        l[nl++] = MT("Packets in:", "Принято пакетов:", "Отримано пакетів:"); l[nl++] = MT("Packets out:", "Отправлено пакетов:", "Надіслано пакетів:");
        l[nl++] = MT("Packets in/sec:", "Принято/с:", "Отримано/с:"); l[nl++] = MT("Packets out/sec:", "Отправлено/с:", "Надіслано/с:");
        r[nr++] = MT("Data received:", "Получено:", "Отримано:"); r[nr++] = MT("Data sent:", "Отправлено:", "Надіслано:");
        r[nr++] = MT("Data received/sec:", "Получено/с:", "Отримано/с:"); r[nr++] = MT("Data sent/sec:", "Отправлено/с:", "Надіслано/с:"); break;
    }
    GtkWidget *a = foot_cell(l, nl, 0, 197), *b = foot_cell(r, nr, 4, 197);
    /* The memory graph stands first */
    gtk_box_append(GTK_BOX(S.foot), S.tab == TAB_MEM ? g : a);
    gtk_box_append(GTK_BOX(S.foot), S.tab == TAB_MEM ? a : g);
    gtk_box_append(GTK_BOX(S.foot), b);
    gtk_widget_add_css_class(gtk_widget_get_last_child(S.foot), "last");
    if (S.tab == TAB_CPU || S.tab == TAB_DISK || S.tab == TAB_NET) {
        gtk_widget_add_css_class(S.val[S.tab == TAB_CPU ? 0 : 1], "am-red");
        gtk_widget_add_css_class(S.val[S.tab == TAB_CPU ? 1 : 0], "am-blue");
        if (S.tab != TAB_CPU) { gtk_widget_add_css_class(S.val[2], "am-blue"); gtk_widget_add_css_class(S.val[3], "am-red"); }
    }
}
static void set_take(int i, char *t) {
    if (S.val[i]) gtk_label_set_text(GTK_LABEL(S.val[i]), t);
    g_free(t);
}
static void update_foot(void) {
    switch (S.tab) {
    case TAB_CPU:
        set_take(0, g_strdup_printf("%.2f%%", S.cpu_sys)); set_take(1, g_strdup_printf("%.2f%%", S.cpu_user));
        set_take(2, g_strdup_printf("%.2f%%", MAX(0, 100 - S.cpu_sys - S.cpu_user)));
        set_take(4, fmt_count(S.nthreads)); set_take(5, fmt_count(S.nprocs)); break;
    case TAB_MEM: {
        Mem m = read_mem();
        set_take(0, fmt_mem(m.total)); set_take(1, fmt_mem(m.total - m.avail)); set_take(2, fmt_mem(m.cached)); set_take(3, fmt_mem(m.swap));
        set_take(4, fmt_mem(m.app)); set_take(5, fmt_mem(m.wired)); set_take(6, fmt_mem(m.zram)); break;
    }
    case TAB_ENERGY:
        set_take(0, g_strdup_printf("%.1f%%", S.cpu_sys + S.cpu_user)); set_take(1, g_strdup_printf("%.1f%%", MIN(100, S.gpu_all)));
        set_take(4, fmt_count(S.nthreads)); set_take(5, fmt_count(S.nprocs)); break;
    case TAB_DISK:
        set_take(0, fmt_count(S.io.rdn)); set_take(1, fmt_count(S.io.wrn)); set_take(2, fmt_count(S.rate.rdn)); set_take(3, fmt_count(S.rate.wrn));
        set_take(4, fmt_bytes(S.io.rd)); set_take(5, fmt_bytes(S.io.wr)); set_take(6, fmt_bytes(S.rate.rd)); set_take(7, fmt_bytes(S.rate.wr)); break;
    case TAB_NET:
        set_take(0, fmt_count(S.io.rxp)); set_take(1, fmt_count(S.io.txp)); set_take(2, fmt_count(S.rate.rxp)); set_take(3, fmt_count(S.rate.txp));
        set_take(4, fmt_bytes(S.io.rx)); set_take(5, fmt_bytes(S.io.tx)); set_take(6, fmt_bytes(S.rate.rx)); set_take(7, fmt_bytes(S.rate.tx)); break;
    }
    if (S.graph) gtk_widget_queue_draw(S.graph);
}

static gboolean refresh(gpointer u G_GNUC_UNUSED) {
    gint64 now = g_get_monotonic_time();
    double dt = S.last ? (now - S.last) / 1e6 : 0;
    read_totals(dt);
    read_procs(dt);
    if (S.tab == TAB_NET) read_net();
    if (S.tab == TAB_ENERGY) read_inhibitors();
    if (S.last) {
        push(TAB_CPU, S.cpu_sys, S.cpu_user);
        push(TAB_MEM, read_mem().press, 0);
        push(TAB_ENERGY, S.cpu_sys + S.cpu_user + S.gpu_all, 0);
        push(TAB_DISK, S.rate.rd, S.rate.wr);
        push(TAB_NET, S.rate.rx, S.rate.tx);
    }
    S.last = now;
    GHashTableIter it;
    gpointer v;
    g_hash_table_iter_init(&it, S.procs);
    while (g_hash_table_iter_next(&it, NULL, &v)) {
        for (int c = 0; c < N_COLS; c++) AM_PROC(v)->shown[c] = num(v, c);
        g_signal_emit(v, proc_sig[SIG_TICK], 0);
    }
    /* A list left at its beginning stays there when the order changes */
    GtkAdjustment *adj = gtk_scrollable_get_vadjustment(GTK_SCROLLABLE(S.view));
    gboolean top = S.to_top || !adj || gtk_adjustment_get_value(adj) < 2;
    S.to_top = FALSE;
    gtk_sorter_changed(gtk_column_view_get_sorter(GTK_COLUMN_VIEW(S.view)), GTK_SORTER_CHANGE_DIFFERENT);
    if (S.show == SHOW_ACTIVE) gtk_filter_changed(S.filter, GTK_FILTER_CHANGE_DIFFERENT);
    if (top && g_list_model_get_n_items(G_LIST_MODEL(S.sel))) gtk_column_view_scroll_to(GTK_COLUMN_VIEW(S.view), 0, NULL, GTK_LIST_SCROLL_NONE, NULL);
    update_foot();
    return G_SOURCE_CONTINUE;
}
static gboolean first_look(gpointer u G_GNUC_UNUSED) { S.to_top = TRUE; refresh(NULL); return G_SOURCE_REMOVE; }
static gboolean start_timer(gpointer u G_GNUC_UNUSED) {
    if (S.timer) g_source_remove(S.timer);
    S.timer = g_timeout_add_seconds(S.period, refresh, NULL);
    refresh(NULL);
    return G_SOURCE_REMOVE;
}

/* ---- Table ---- */
static void cell_sync(AmProc *p, GtkListItem *li) {
    Col c = GPOINTER_TO_INT(g_object_get_data(G_OBJECT(li), "col"));
    GtkWidget *w = gtk_list_item_get_child(li);
    if (c == C_NAME) w = gtk_widget_get_last_child(w);
    char *t = text(p, c);
    if (strcmp(t, gtk_label_get_text(GTK_LABEL(w)))) gtk_label_set_text(GTK_LABEL(w), t);
    g_free(t);
}
static void cell_setup(GtkSignalListItemFactory *f G_GNUC_UNUSED, GtkListItem *li, gpointer u) {
    Col c = GPOINTER_TO_INT(u);
    g_object_set_data(G_OBJECT(li), "col", u);
    GtkWidget *l = mac_label("", NULL, COLS[c].left ? 0 : 1);
    if (c == C_NAME || c == C_USER) gtk_label_set_ellipsize(GTK_LABEL(l), PANGO_ELLIPSIZE_END);
    if (c == C_NAME) {
        GtkWidget *b = mac_hbox(NULL), *i = gtk_image_new();
        gtk_image_set_pixel_size(GTK_IMAGE(i), 16);
        gtk_box_set_spacing(GTK_BOX(b), 10);
        gtk_box_append(GTK_BOX(b), i);
        gtk_box_append(GTK_BOX(b), l);
        l = b;
    }
    gtk_list_item_set_child(li, l);
}
static void cell_bind(GtkSignalListItemFactory *f G_GNUC_UNUSED, GtkListItem *li, gpointer u) {
    AmProc *p = gtk_list_item_get_item(li);
    if (GPOINTER_TO_INT(u) == C_NAME) {
        GtkWidget *i = gtk_widget_get_first_child(gtk_list_item_get_child(li));
        if (p->icon) gtk_image_set_from_gicon(GTK_IMAGE(i), p->icon);
        else gtk_image_clear(GTK_IMAGE(i));
    }
    cell_sync(p, li);
    g_object_set_data(G_OBJECT(li), "tick", GSIZE_TO_POINTER(g_signal_connect(p, "tick", G_CALLBACK(cell_sync), li)));
}
static void cell_unbind(GtkSignalListItemFactory *f G_GNUC_UNUSED, GtkListItem *li, gpointer u G_GNUC_UNUSED) {
    gulong id = GPOINTER_TO_SIZE(g_object_get_data(G_OBJECT(li), "tick"));
    if (id) g_signal_handler_disconnect(gtk_list_item_get_item(li), id);
    g_object_set_data(G_OBJECT(li), "tick", NULL);
}
static int compare(gconstpointer a, gconstpointer b, gpointer u) {
    Col c = GPOINTER_TO_INT(u);
    AmProc *x = AM_PROC((gpointer)a), *y = AM_PROC((gpointer)b);
    int r = c == C_NAME ? g_utf8_collate(x->name, y->name) : c == C_USER ? g_strcmp0(x->user, y->user) : c == C_KIND ? g_strcmp0(x->kind, y->kind)
        : (x->shown[c] > y->shown[c]) - (x->shown[c] < y->shown[c]);
    return r ? r : (x->pid > y->pid) - (x->pid < y->pid);
}
static gboolean visible(gpointer o, gpointer u G_GNUC_UNUSED) {
    AmProc *p = o;
    int me = getuid();
    if ((S.show == SHOW_MINE && p->uid != me) || (S.show == SHOW_SYSTEM && p->uid == me) || (S.show == SHOW_ACTIVE && p->cpu <= 0) || (S.show == SHOW_APPS && !p->app))
        return FALSE;
    if (!S.query || !*S.query) return TRUE;
    char *n = g_utf8_casefold(p->name, -1), id[16];
    snprintf(id, sizeof id, "%d", p->pid);
    gboolean ok = strstr(n, S.query) || g_str_has_prefix(id, S.query);
    g_free(n);
    return ok;
}
static GtkColumnViewColumn *column(Col c) {
    GtkColumnViewColumn *k = g_hash_table_lookup(S.cols, GINT_TO_POINTER(c));
    if (k) return k;
    GtkListItemFactory *f = gtk_signal_list_item_factory_new();
    g_signal_connect(f, "setup", G_CALLBACK(cell_setup), GINT_TO_POINTER(c));
    g_signal_connect(f, "bind", G_CALLBACK(cell_bind), GINT_TO_POINTER(c));
    g_signal_connect(f, "unbind", G_CALLBACK(cell_unbind), GINT_TO_POINTER(c));
    k = gtk_column_view_column_new(MT(COLS[c].en, COLS[c].ru, COLS[c].uk), f);
    gtk_column_view_column_set_resizable(k, TRUE);
    gtk_column_view_column_set_fixed_width(k, COLS[c].width);
    gtk_column_view_column_set_expand(k, c == C_NAME);
    GtkSorter *s = GTK_SORTER(gtk_custom_sorter_new(compare, GINT_TO_POINTER(c), NULL));
    gtk_column_view_column_set_sorter(k, s);
    g_object_unref(s);
    g_hash_table_insert(S.cols, GINT_TO_POINTER(c), k);
    return k;
}
static void style_headers(void) {
    GtkWidget *h = gtk_widget_get_first_child(S.view);
    int i = 0;
    for (GtkWidget *t = h ? gtk_widget_get_first_child(h) : NULL; t; t = gtk_widget_get_next_sibling(t), i++) {
        if (TABS[S.tab][i] == N_COLS) break;
        gboolean left = COLS[TABS[S.tab][i]].left;
        GtkWidget *b = gtk_widget_get_first_child(t);
        if (b) gtk_widget_set_halign(b, left ? GTK_ALIGN_START : GTK_ALIGN_END);
    }
}
static void show_tab(int tab) {
    GListModel *cols = gtk_column_view_get_columns(GTK_COLUMN_VIEW(S.view));
    while (g_list_model_get_n_items(cols)) {
        GtkColumnViewColumn *c = g_list_model_get_item(cols, 0);
        gtk_column_view_remove_column(GTK_COLUMN_VIEW(S.view), c);
        g_object_unref(c);
    }
    S.tab = tab;
    for (int i = 0; TABS[tab][i] != N_COLS; i++) gtk_column_view_append_column(GTK_COLUMN_VIEW(S.view), column(TABS[tab][i]));
    style_headers();
    gtk_column_view_sort_by_column(GTK_COLUMN_VIEW(S.view), column(TABS[tab][1]), GTK_SORT_DESCENDING);
    build_foot();
    S.to_top = TRUE;
    start_timer(NULL);
}
static void on_tab(GtkToggleButton *b, gpointer u G_GNUC_UNUSED) {
    if (gtk_toggle_button_get_active(b)) show_tab(GPOINTER_TO_INT(g_object_get_data(G_OBJECT(b), "idx")));
}
static void on_search(GtkEditable *e, gpointer u G_GNUC_UNUSED) {
    g_free(S.query);
    S.query = g_utf8_casefold(gtk_editable_get_text(e), -1);
    gtk_filter_changed(S.filter, GTK_FILTER_CHANGE_DIFFERENT);
}

/* ---- Actions ---- */
static AmProc *selected(void) { return gtk_single_selection_get_selected_item(S.sel); }
static void on_selected(GObject *o G_GNUC_UNUSED, GParamSpec *ps G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    gtk_widget_set_sensitive(S.quit, selected() != NULL);
    gtk_widget_set_sensitive(S.info, selected() != NULL);
}
typedef struct { int pid; guint64 start; } Victim;
static void on_quit_answer(int a, gpointer u) {
    Victim *v = u;
    AmProc *p = g_hash_table_lookup(S.procs, GINT_TO_POINTER(v->pid));
    /* The number could go to another process while the question was open */
    if (a < 2 && p && p->start == v->start && kill(v->pid, a ? SIGKILL : SIGTERM) && errno == EPERM) {
        char pid[16];
        snprintf(pid, sizeof pid, "%d", v->pid);
        char *argv[] = {"pkexec", "kill", a ? "-KILL" : "-TERM", pid, NULL};
        g_spawn_async(NULL, argv, NULL, G_SPAWN_SEARCH_PATH, NULL, NULL, NULL, NULL);
    }
    g_free(v);
    g_timeout_add(400, start_timer, NULL);
}
static void ask_quit(GtkWidget *win, AmProc *p) {
    char *t = g_strdup_printf(MT("Do you really want to quit “%s”?", "Действительно завершить «%s»?", "Дійсно завершити «%s»?"), p->name);
    const char *b[] = {MT("Quit", "Завершить", "Завершити"), MT("Force Quit", "Завершить принудительно", "Завершити примусово"), MT("Cancel", "Отменить", "Скасувати"), NULL};
    Victim *v = g_new(Victim, 1);
    *v = (Victim){p->pid, p->start};
    mac_alert(win, MT("Are you sure you want to quit this process?", "Вы уверены, что хотите завершить этот процесс?", "Справді завершити цей процес?"), t, b, on_quit_answer, v);
    g_free(t);
}
static void on_quit(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { if (selected()) ask_quit(S.win, selected()); }

static void open_info(AmProc *p);
static GtkWidget *text_view(const char *t) {
    GtkWidget *sc = gtk_scrolled_window_new(), *v = gtk_text_view_new();
    gtk_text_view_set_editable(GTK_TEXT_VIEW(v), FALSE);
    gtk_text_view_set_monospace(GTK_TEXT_VIEW(v), TRUE);
    gtk_text_buffer_set_text(gtk_text_view_get_buffer(GTK_TEXT_VIEW(v)), t, -1);
    gtk_widget_add_css_class(v, "am-text");
    gtk_widget_set_vexpand(sc, TRUE);
    gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(sc), v);
    return sc;
}
static GtkWidget *panel(const char *title, int w, int h, GtkWidget **body) {
    GtkWidget *win = mac_window(GTK_APPLICATION(g_application_get_default()), title, w, h, NULL), *box = mac_vbox("ma-content"), *bar = mac_hbox("ma-bar");
    gtk_box_set_spacing(GTK_BOX(bar), 12);
    gtk_box_append(GTK_BOX(bar), mac_traffic());
    gtk_box_append(GTK_BOX(bar), mac_label(title, "ma-title", 0));
    gtk_box_append(GTK_BOX(box), mac_drag(bar));
    *body = mac_vbox("am-info");
    gtk_widget_set_vexpand(*body, TRUE);
    gtk_box_append(GTK_BOX(box), *body);
    mac_window_content(win, box);
    return win;
}
/* What the threads are doing, looked at 25 times in half a second */
typedef struct { int pid, n; char *name; GHashTable *seen; } Sample;
static gboolean sample_step(gpointer u) {
    Sample *s = u;
    char path[400], buf[512];
    snprintf(path, sizeof path, "/proc/%d/task", s->pid);
    DIR *d = opendir(path);
    for (struct dirent *e; d && (e = readdir(d));) {
        if (e->d_name[0] == '.') continue;
        snprintf(path, sizeof path, "/proc/%d/task/%s/stat", s->pid, e->d_name);
        char *l, *r;
        if (!slurp(path, buf, sizeof buf) || !(l = strchr(buf, '(')) || !(r = strrchr(buf, ')'))) continue;
        *r = 0;
        const char *st = r[2] == 'R' ? MT("running", "работает", "працює") : r[2] == 'D' ? MT("waiting for the disk", "ждёт диск", "чекає на диск")
            : r[2] == 'T' ? MT("stopped", "остановлен", "зупинено") : MT("sleeping", "спит", "спить");
        char *k = g_strdup_printf("%-8s %-18s %s", e->d_name, l + 1, st);
        g_hash_table_insert(s->seen, k, GINT_TO_POINTER(GPOINTER_TO_INT(g_hash_table_lookup(s->seen, k)) + 1));
    }
    if (d) closedir(d);
    if (++s->n < 25) return G_SOURCE_CONTINUE;
    GString *t = g_string_new(NULL);
    GList *keys = g_list_sort(g_hash_table_get_keys(s->seen), (GCompareFunc)strcmp);
    for (GList *l = keys; l; l = l->next) g_string_append_printf(t, "%3d  %s\n", GPOINTER_TO_INT(g_hash_table_lookup(s->seen, l->data)), (char *)l->data);
    g_list_free(keys);
    char *title = g_strdup_printf(MT("Sample of %s", "Образец «%s»", "Зразок «%s»"), s->name);
    GtkWidget *body, *w = panel(title, 520, 420, &body);
    gtk_box_append(GTK_BOX(body), text_view(t->str));
    gtk_window_present(GTK_WINDOW(w));
    g_free(title); g_string_free(t, TRUE);
    g_hash_table_unref(s->seen); g_free(s->name); g_free(s);
    return G_SOURCE_REMOVE;
}
static void take_sample(AmProc *p) {
    Sample *s = g_new0(Sample, 1);
    s->pid = p->pid; s->name = g_strdup(p->name);
    s->seen = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, NULL);
    g_timeout_add(20, sample_step, s);
}
static void on_sample(GtkWidget *b G_GNUC_UNUSED, gpointer u) { take_sample(u); }
static void on_sample_selected(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { if (selected()) take_sample(selected()); }

static char *open_files(int pid) {
    GString *t = g_string_new(NULL);
    char path[64], l[1024];
    snprintf(path, sizeof path, "/proc/%d/fd", pid);
    DIR *d = opendir(path);
    if (!d) return g_string_free(g_string_append(t, MT("Not available for a process of another user", "Недоступно для процесса другого пользователя", "Недоступно для процесу іншого користувача")), FALSE);
    for (struct dirent *e; (e = readdir(d));) {
        ssize_t n = readlinkat(dirfd(d), e->d_name, l, sizeof l - 1);
        if (n > 0) { l[n] = 0; char *u = g_utf8_make_valid(l, -1); g_string_append_printf(t, "%s\n", u); g_free(u); }
    }
    closedir(d);
    return g_string_free(t, FALSE);
}
typedef struct { AmProc *p; GtkWidget *cpu, *kv[2][6]; } Info;
static void info_tick(AmProc *p, Info *i) {
    char *t = g_strdup_printf("%.2f", p->cpu);
    gtk_label_set_text(GTK_LABEL(i->cpu), t);
    g_free(t);
    char *m[2][6] = {{fmt_mem(p->rss), fmt_mem(p->virt), fmt_mem(p->shared), fmt_mem(p->rss - p->shared)},
        {fmt_time((double)p->ticks / S.hz), fmt_count(p->threads), fmt_count(p->wake_total), fmt_count(p->faults), fmt_bytes(p->rd), fmt_bytes(p->wr)}};
    for (int a = 0; a < 2; a++) for (int b = 0; b < 6; b++) {
        if (i->kv[a][b]) gtk_label_set_text(GTK_LABEL(i->kv[a][b]), m[a][b]);
        g_free(m[a][b]);
    }
}
static void info_gone(GtkWidget *w G_GNUC_UNUSED, Info *i) {
    g_signal_handlers_disconnect_by_data(i->p, i);
    g_object_unref(i->p);
    g_free(i);
}
static void info_page(GtkToggleButton *b, GtkStack *st) {
    char id[4];
    snprintf(id, sizeof id, "%d", GPOINTER_TO_INT(g_object_get_data(G_OBJECT(b), "idx")));
    if (gtk_toggle_button_get_active(b)) gtk_stack_set_visible_child_name(st, id);
}
static void info_parent(GtkWidget *b, gpointer u G_GNUC_UNUSED) {
    AmProc *p = g_hash_table_lookup(S.procs, g_object_get_data(G_OBJECT(b), "pid"));
    if (p) open_info(p);
}
static void info_quit(GtkWidget *b, gpointer u) { ask_quit(gtk_widget_get_ancestor(b, GTK_TYPE_WINDOW), u); }
static void info_reveal(GtkWidget *b G_GNUC_UNUSED, gpointer u) {
    AmProc *p = u;
    GFile *f = g_file_new_for_path(p->path ? p->path : "/");
    GtkFileLauncher *l = gtk_file_launcher_new(f);
    gtk_file_launcher_open_containing_folder(l, NULL, NULL, NULL, NULL);
    g_object_unref(l); g_object_unref(f);
}
static void grid_row(GtkWidget *g, int row, const char *k, GtkWidget *v) {
    gtk_grid_attach(GTK_GRID(g), mac_label(k, NULL, 0), 0, row, 1, 1);
    gtk_widget_set_halign(v, GTK_ALIGN_START);
    gtk_grid_attach(GTK_GRID(g), v, 1, row, 1, 1);
}
static void open_info(AmProc *p) {
    char *title = g_strdup_printf("%s (%d)", p->name, p->pid);
    GtkWidget *b, *w = panel(title, 520, 400, &b), *g = gtk_grid_new();
    Info *i = g_new0(Info, 1);
    i->p = g_object_ref(p);
    gtk_grid_set_column_spacing(GTK_GRID(g), 8);
    gtk_grid_set_row_spacing(GTK_GRID(g), 5);
    GtkWidget *path = mac_hbox(NULL), *pl = mac_label(p->path ? p->path : "—", NULL, 0), *go = mac_tool(G_ARROWCIRCLE, MT("Show in Finder", "Показать в Finder", "Показати у Finder"), G_CALLBACK(info_reveal), p);
    gtk_label_set_ellipsize(GTK_LABEL(pl), PANGO_ELLIPSIZE_MIDDLE);
    gtk_label_set_max_width_chars(GTK_LABEL(pl), 46);
    gtk_box_append(GTK_BOX(path), pl);
    if (p->path) gtk_box_append(GTK_BOX(path), go);
    grid_row(g, 0, MT("Executable Path:", "Путь к файлу:", "Шлях до файлу:"), path);
    AmProc *pp = g_hash_table_lookup(S.procs, GINT_TO_POINTER(p->ppid)), *pg = g_hash_table_lookup(S.procs, GINT_TO_POINTER(p->pgid));
    char *t = g_strdup_printf("%s (%d)", pp ? pp->name : "—", p->ppid);
    GtkWidget *pb = gtk_button_new_with_label(t);
    gtk_widget_add_css_class(pb, "am-link");
    g_object_set_data(G_OBJECT(pb), "pid", GINT_TO_POINTER(p->ppid));
    g_signal_connect(pb, "clicked", G_CALLBACK(info_parent), NULL);
    grid_row(g, 1, MT("Parent Process:", "Родительский процесс:", "Батьківський процес:"), pb);
    g_free(t);
    t = g_strdup_printf("%s (%d)", pg ? pg->name : "—", p->pgid);
    grid_row(g, 2, MT("Process Group:", "Группа процессов:", "Група процесів:"), mac_label(t, NULL, 0));
    g_free(t);
    t = g_strdup_printf("%s (%d)", p->user, p->uid);
    grid_row(g, 3, MT("User:", "Пользователь:", "Користувач:"), mac_label(t, NULL, 0));
    g_free(t);
    i->cpu = mac_label("", NULL, 0);
    grid_row(g, 4, MT("% CPU:", "% ЦП:", "% ЦП:"), i->cpu);
    gtk_box_append(GTK_BOX(b), g);
    const char *tabs[] = {MT("Memory", "Память", "Памʼять"), MT("Statistics", "Статистика", "Статистика"), MT("Open Files and Ports", "Открытые файлы и порты", "Відкриті файли й порти")};
    GtkWidget *st = gtk_stack_new(), *seg = mac_segments(tabs, 3, 0, G_CALLBACK(info_page), st);
    gtk_widget_set_halign(seg, GTK_ALIGN_CENTER);
    gtk_widget_set_vexpand(st, TRUE);
    gtk_widget_add_css_class(st, "am-frame");
    const char *keys[2][6] = {{MT("Real Memory Size:", "Реальная память:", "Реальна памʼять:"), MT("Virtual Memory Size:", "Виртуальная память:", "Віртуальна памʼять:"),
        MT("Shared Memory Size:", "Общая память:", "Спільна памʼять:"), MT("Private Memory Size:", "Собственная память:", "Власна памʼять:")},
        {MT("CPU Time:", "Время ЦП:", "Час ЦП:"), MT("Threads:", "Потоки:", "Потоки:"), MT("Context Switches:", "Переключения контекста:", "Перемикання контексту:"),
        MT("Faults:", "Ошибки страниц:", "Помилки сторінок:"), MT("Bytes Read:", "Прочитано:", "Прочитано:"), MT("Bytes Written:", "Записано:", "Записано:")}};
    for (int a = 0; a < 2; a++) {
        GtkWidget *kg = gtk_grid_new();
        char id[4];
        snprintf(id, sizeof id, "%d", a);
        gtk_grid_set_column_spacing(GTK_GRID(kg), 10);
        gtk_grid_set_row_spacing(GTK_GRID(kg), 6);
        for (int k = 0; k < 6 && keys[a][k]; k++) grid_row(kg, k, keys[a][k], i->kv[a][k] = mac_label("", NULL, 0));
        gtk_stack_add_named(GTK_STACK(st), kg, id);
    }
    char *files = open_files(p->pid);
    gtk_stack_add_named(GTK_STACK(st), text_view(files), "2");
    g_free(files);
    gtk_box_append(GTK_BOX(b), seg);
    gtk_box_append(GTK_BOX(b), st);
    GtkWidget *row = mac_hbox(NULL);
    gtk_box_set_spacing(GTK_BOX(row), 10);
    gtk_box_append(GTK_BOX(row), mac_button(MT("Sample", "Образец", "Зразок"), NULL, G_CALLBACK(on_sample), p));
    gtk_box_append(GTK_BOX(row), mac_button(MT("Quit", "Завершить", "Завершити"), NULL, G_CALLBACK(info_quit), p));
    gtk_box_append(GTK_BOX(b), row);
    info_tick(p, i);
    g_signal_connect(p, "tick", G_CALLBACK(info_tick), i);
    g_signal_connect(w, "destroy", G_CALLBACK(info_gone), i);
    gtk_window_present(GTK_WINDOW(w));
    g_free(title);
}
static void on_info(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { if (selected()) open_info(selected()); }
static void on_activate_row(GtkColumnView *v G_GNUC_UNUSED, guint pos G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { on_info(NULL, NULL); }

static const char *show_name(int s) {
    switch (s) {
    case SHOW_MINE: return MT("My Processes", "Мои процессы", "Мої процеси");
    case SHOW_SYSTEM: return MT("System Processes", "Системные процессы", "Системні процеси");
    case SHOW_ACTIVE: return MT("Active Processes", "Активные процессы", "Активні процеси");
    case SHOW_APPS: return MT("Applications", "Программы", "Програми");
    default: return MT("All Processes", "Все процессы", "Усі процеси");
    }
}
static void on_show(GtkWidget *b G_GNUC_UNUSED, gpointer u) {
    S.show = GPOINTER_TO_INT(u);
    gtk_label_set_text(GTK_LABEL(S.sub), show_name(S.show));
    gtk_filter_changed(S.filter, GTK_FILTER_CHANGE_DIFFERENT);
}
static void on_period(GtkWidget *b G_GNUC_UNUSED, gpointer u) { S.period = GPOINTER_TO_INT(u); start_timer(NULL); }
static void on_more(GtkWidget *b, gpointer u G_GNUC_UNUSED) {
    GtkWidget *m = mac_menu(b);
    gtk_widget_set_sensitive(mac_menu_add(m, MT("Sample Process", "Взять образец процесса", "Взяти зразок процесу"), FALSE, G_CALLBACK(on_sample_selected), NULL), selected() != NULL);
    mac_menu_sep(m);
    for (int i = SHOW_ALL; i <= SHOW_APPS; i++) mac_menu_add(m, show_name(i), S.show == i, G_CALLBACK(on_show), GINT_TO_POINTER(i));
    mac_menu_sep(m);
    const int sec[] = {1, 2, 5};
    for (int i = 0; i < 3; i++) {
        char *t = g_strdup_printf(MT("Update every %d sec", "Обновлять каждые %d с", "Оновлювати кожні %d с"), sec[i]);
        mac_menu_add(m, t, S.period == sec[i], G_CALLBACK(on_period), GINT_TO_POINTER(sec[i]));
        g_free(t);
    }
    gtk_popover_popup(GTK_POPOVER(m));
}
static gboolean on_key(GtkEventControllerKey *k G_GNUC_UNUSED, guint key, guint code G_GNUC_UNUSED, GdkModifierType st, gpointer u G_GNUC_UNUSED) {
    gboolean cmd = st & (GDK_CONTROL_MASK | GDK_SUPER_MASK);
    if (cmd && key == GDK_KEY_f) gtk_widget_grab_focus(S.search);
    else if (cmd && key == GDK_KEY_i) on_info(NULL, NULL);
    else if (cmd && key == GDK_KEY_q) gtk_window_close(GTK_WINDOW(S.win));
    else if (cmd && key == GDK_KEY_w) gtk_window_close(GTK_WINDOW(S.win));
    else return FALSE;
    return TRUE;
}

static const char *CSS =
    "window.am-win .am-table, window.am-win .am-table > listview { background: none; font-size: 12px; font-feature-settings: 'tnum'; }\n"
    "window.am-win .am-table > header { background: none; border: none; box-shadow: inset 0 -1px alpha(@window_fg_color, .09); }\n"
    "window.am-win .am-table > header > button { background: none; border: none; box-shadow: none; border-radius: 0; min-height: 26px; padding: 0 10px; font-size: 11.5px; font-weight: 500; color: alpha(@window_fg_color, .8);"
    " background-image: linear-gradient(alpha(@window_fg_color, .13), alpha(@window_fg_color, .13)); background-size: 1px 12px; background-position: right center; background-repeat: no-repeat; }\n"
    "window.am-win .am-table > header > button:last-child { background-image: none; }\n"
    "window.am-win .am-table > listview > row { min-height: 24px; margin: 0; padding: 0; border: none; border-radius: 0; background: none; color: @window_fg_color; outline: none; box-shadow: none; }\n"
    "window.am-win .am-table > listview > row:nth-child(even) { background-color: alpha(@window_fg_color, .035); }\n"
    "window.am-win .am-table > listview > row > cell { padding: 0 11px; border: none; }\n"
    "window.am-win .am-table > listview > row > cell:first-child { padding-left: 28px; }\n"
    "window.am-win .am-table > header > button:first-child { padding-left: 28px; }\n"
    "window.am-win .am-table > listview > row:selected { background-color: @accent_bg_color; color: @accent_fg_color; }\n"
    "window.am-win:backdrop .am-table > listview > row:selected { background-color: alpha(@window_fg_color, .16); color: @window_fg_color; }\n"
    "window.am-win .am-foot { border-top: 1px solid alpha(@window_fg_color, .28); padding: 12px; }\n"
    "window.am-win .am-box { border: 1px solid alpha(@window_fg_color, .32); border-radius: 5px; font-size: 11.5px; font-feature-settings: 'tnum'; }\n"
    "window.am-win .am-cell { border-right: 1px solid alpha(@window_fg_color, .32); min-height: 84px; }\n"
    "window.am-win .am-cell.last { border-right: none; }\n"
    "window.am-win .am-kv { margin: 0 9px; padding: 0 2px; min-height: 20px; border-bottom: 1px solid alpha(@window_fg_color, .28); }\n"
    "window.am-win .am-kv:last-child { border-bottom-color: transparent; }\n"
    "window.am-win .am-graph-title { font-size: 9.5px; font-weight: 700; color: alpha(@window_fg_color, .6); padding: 4px 0 3px; margin: 0 11px; border-bottom: 1px solid alpha(@window_fg_color, .28); }\n"
    "window.am-win .am-red { color: #f0454f; } window.am-win .am-blue { color: #3cb8e6; }\n"
    "window.ma-win .am-info { padding: 8px 20px 18px; font-size: 12px; } window.ma-win .am-info > * { margin-top: 10px; }\n"
    "window.ma-win .am-frame { border-radius: 10px; background-color: alpha(@window_fg_color, .05); padding: 12px 14px; }\n"
    "window.ma-win .am-text, window.ma-win .am-text > text { background: none; font-size: 11px; }\n"
    "window.ma-win button.am-link { background: none; border: none; box-shadow: none; padding: 0; min-height: 0; font-size: 12px; font-weight: 400; color: #3f8cff; text-decoration: underline; }\n";

static void on_activate(GtkApplication *app, gpointer u G_GNUC_UNUSED) {
    if (S.win) { gtk_window_present(GTK_WINDOW(S.win)); return; }
    S.hz = sysconf(_SC_CLK_TCK); S.page = sysconf(_SC_PAGESIZE); S.ncpu = sysconf(_SC_NPROCESSORS_ONLN);
    S.period = 5; S.show = SHOW_MINE;
    S.procs = g_hash_table_new_full(NULL, NULL, NULL, g_object_unref);
    S.cols = g_hash_table_new(NULL, NULL);
    load_icons();
    const char *title = MT("Activity Monitor", "Мониторинг системы", "Монітор активності");
    S.win = mac_window(app, title, 1000, 640, "am-win");
    mac_css(CSS);
    GtkWidget *box = mac_vbox("ma-content"), *bar = mac_hbox("ma-bar"), *names = mac_vbox(NULL);
    gtk_box_set_spacing(GTK_BOX(bar), 10);
    gtk_box_append(GTK_BOX(bar), mac_traffic());
    gtk_widget_set_valign(names, GTK_ALIGN_CENTER);
    gtk_widget_set_margin_start(names, 14);
    GtkWidget *tl = mac_label(title, "ma-title", 0);
    gtk_label_set_ellipsize(GTK_LABEL(tl), PANGO_ELLIPSIZE_END);
    gtk_box_append(GTK_BOX(names), tl);
    S.sub = mac_label(show_name(S.show), "ma-sub", 0);
    gtk_box_append(GTK_BOX(names), S.sub);
    gtk_widget_set_hexpand(names, TRUE);
    gtk_box_append(GTK_BOX(bar), names);
    S.quit = mac_tool(G_XCIRCLE, MT("Quit a process", "Завершить процесс", "Завершити процес"), G_CALLBACK(on_quit), NULL);
    S.info = mac_tool(G_INFO, MT("Inspect a process", "Сведения о процессе", "Відомості про процес"), G_CALLBACK(on_info), NULL);
    gtk_box_append(GTK_BOX(bar), mac_capsule(S.quit, S.info, NULL));
    GtkWidget *more = mac_tool(G_MORE, MT("More", "Ещё", "Ще"), G_CALLBACK(on_more), NULL), *mb = mac_hbox(NULL);
    gtk_box_append(GTK_BOX(mb), mac_glyph(G_MORE, 20));
    gtk_box_append(GTK_BOX(mb), mac_glyph(G_CHEVDOWN, 14));
    gtk_button_set_child(GTK_BUTTON(more), mb);
    gtk_box_append(GTK_BOX(bar), mac_capsule(more, NULL));
    const char *tabs[N_TABS] = {MT("CPU", "ЦП", "ЦП"), MT("Memory", "Память", "Памʼять"), MT("Energy", "Энергия", "Енергія"), MT("Disk", "Диск", "Диск"), MT("Network", "Сеть", "Мережа")};
    gtk_box_append(GTK_BOX(bar), mac_segments(tabs, N_TABS, 0, G_CALLBACK(on_tab), NULL));
    S.search = gtk_entry_new();
    gtk_widget_add_css_class(S.search, "ma-search");
    gtk_widget_set_valign(S.search, GTK_ALIGN_CENTER);
    gtk_editable_set_width_chars(GTK_EDITABLE(S.search), 14);
    gtk_editable_set_max_width_chars(GTK_EDITABLE(S.search), 14);
    gtk_entry_set_icon_from_icon_name(GTK_ENTRY(S.search), GTK_ENTRY_ICON_PRIMARY, "system-search-symbolic");
    gtk_entry_set_placeholder_text(GTK_ENTRY(S.search), MT("Search", "Поиск", "Пошук"));
    g_signal_connect(S.search, "changed", G_CALLBACK(on_search), NULL);
    gtk_box_append(GTK_BOX(bar), S.search);
    gtk_box_append(GTK_BOX(box), mac_drag(bar));

    S.store = g_list_store_new(AM_TYPE_PROC);
    S.filter = GTK_FILTER(gtk_custom_filter_new(visible, NULL, NULL));
    GtkFilterListModel *fm = gtk_filter_list_model_new(G_LIST_MODEL(g_object_ref(S.store)), g_object_ref(S.filter));
    S.view = gtk_column_view_new(NULL);
    GtkSortListModel *sm = gtk_sort_list_model_new(G_LIST_MODEL(fm), g_object_ref(gtk_column_view_get_sorter(GTK_COLUMN_VIEW(S.view))));
    S.sel = gtk_single_selection_new(G_LIST_MODEL(sm));
    gtk_single_selection_set_autoselect(S.sel, FALSE);
    gtk_single_selection_set_can_unselect(S.sel, TRUE);
    gtk_single_selection_set_selected(S.sel, GTK_INVALID_LIST_POSITION);
    gtk_column_view_set_model(GTK_COLUMN_VIEW(S.view), GTK_SELECTION_MODEL(S.sel));
    g_signal_connect(S.sel, "notify::selected-item", G_CALLBACK(on_selected), NULL);
    g_signal_connect(S.view, "activate", G_CALLBACK(on_activate_row), NULL);
    gtk_widget_add_css_class(S.view, "am-table");
    GtkWidget *sc = gtk_scrolled_window_new();
    gtk_widget_set_vexpand(sc, TRUE);
    gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(sc), S.view);
    gtk_box_append(GTK_BOX(box), sc);

    GtkWidget *foot = mac_hbox("am-foot");
    S.foot = mac_hbox("am-box");
    gtk_widget_set_halign(S.foot, GTK_ALIGN_CENTER);
    gtk_widget_set_hexpand(S.foot, TRUE);
    gtk_widget_set_overflow(S.foot, GTK_OVERFLOW_HIDDEN);
    gtk_widget_set_vexpand(foot, FALSE);
    gtk_box_append(GTK_BOX(foot), S.foot);
    gtk_box_append(GTK_BOX(box), foot);
    mac_window_content(S.win, box);
    GtkEventController *k = gtk_event_controller_key_new();
    g_signal_connect(k, "key-pressed", G_CALLBACK(on_key), NULL);
    gtk_widget_add_controller(S.win, k);
    const char *t = g_getenv("MAC_ACTIVITY_TAB"); /* for tests and links from other programs */
    int tab = t ? CLAMP(atoi(t), 0, N_TABS - 1) : 0;
    on_selected(NULL, NULL, NULL);
    show_tab(tab);
    /* Loads are differences: take the second look at once, not after a whole period */
    g_timeout_add(900, first_look, NULL);
    gtk_window_present(GTK_WINDOW(S.win));
}

int main(int argc, char **argv) {
    if (argc > 1 && (!strcmp(argv[1], "--help") || !strcmp(argv[1], "-h"))) {
        puts("Usage: mac-activity-monitor");
        return 0;
    }
    AdwApplication *app = adw_application_new("org.macw1y.ActivityMonitor", G_APPLICATION_DEFAULT_FLAGS);
    g_signal_connect(app, "activate", G_CALLBACK(on_activate), NULL);
    int rc = g_application_run(G_APPLICATION(app), argc, argv);
    g_object_unref(app);
    return rc;
}
