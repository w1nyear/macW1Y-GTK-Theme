/* SPDX-License-Identifier: GPL-3.0-or-later */
/* mac-clock — Clock of macOS Tahoe: world clock, alarms, stopwatch, timers */
#include <json-glib/json-glib.h>
#include <locale.h>
#include <stdlib.h>
#include "mac_app.h"
#include "mac_clock_data.h"

typedef struct { int id, h, m, days, snooze; char *label; int sound; gboolean on, can_snooze; gint64 next; } Alarm;
typedef struct { int id; gint64 total, end, left; char *label; int sound; } Timer; /* ms; end == 0: paused with `left` */
typedef struct { int secs; char *label; int sound; } Recent;
typedef struct { char *key; GtkWidget *a, *b, *w; int id; } Live; /* labels that change with time */

enum { P_WORLD, P_ALARMS, P_STOP, P_TIMERS };
static struct {
    GtkApplication *app;
    GtkWidget *win, *stack, *seg, *add, *world, *map, *alarms, *recents, *right, *back, *tpages, *dial, *lap_btn, *go_btn, *sw_label, *laps;
    GtkWidget *f_time, *f_label, *t_big, *t_end, *t_ring, *ring_sheet;
    GPtrArray *all, *timers, *hist, *live; /* Alarm, Timer, Recent */
    GPtrArray *cities;                     /* English names */
    GArray *lap;
    gint64 sw_start, sw_before;            /* running since, time collected before */
    int page, sel, edit, analog, next_id, f_sound, ringing, ring_kind;
    guint due, tick;
    GSubprocess *play;
    gint64 ring_from;
    gboolean held, background;
} S;

static const struct { const char *en, *ru, *uk, *file; } SOUNDS[] = {
    {"Radial (Default)", "Радиус (по умолчанию)", "Радіус (типовий)", "phone-incoming-call"}, {"Chime", "Перезвон", "Передзвін", "message-new-email"},
    {"Bell", "Колокольчик", "Дзвіночок", "bell"}, {"Glass", "Стекло", "Скло", "complete"}, {"Signal", "Сигнал", "Сигнал", "dialog-information"}, {"Ready", "Готово", "Готово", "system-ready"},
};
#define STOP_PLAYING ((int)G_N_ELEMENTS(SOUNDS)) /* a timer can end the music instead of ringing */
static const char *sound_name(int i) { if (i == STOP_PLAYING) return MT("Stop Playing", "Остановить", "Зупинити"); i = CLAMP(i, 0, (int)G_N_ELEMENTS(SOUNDS) - 1); return MT(SOUNDS[i].en, SOUNDS[i].ru, SOUNDS[i].uk); }
static gint64 now_ms(void) { return g_get_real_time() / 1000; }

static void rebuild(void);
static void schedule(void);
static void save(void);

static void alarm_free(gpointer p) { g_free(((Alarm *)p)->label); g_free(p); }
static void timer_free(gpointer p) { g_free(((Timer *)p)->label); g_free(p); }
static void recent_free(gpointer p) { g_free(((Recent *)p)->label); g_free(p); }
static Alarm *alarm_by(int id) { for (guint i = 0; i < S.all->len; i++) if (((Alarm *)S.all->pdata[i])->id == id) return S.all->pdata[i]; return NULL; }
static Timer *timer_by(int id) { for (guint i = 0; i < S.timers->len; i++) if (((Timer *)S.timers->pdata[i])->id == id) return S.timers->pdata[i]; return NULL; }
static const City *city_by(const char *en) { for (guint i = 0; i < G_N_ELEMENTS(CITIES); i++) if (!strcmp(CITIES[i].en, en)) return &CITIES[i]; return NULL; }

/* ---- Saved state ---- */
static char *state_path(void) { return g_build_filename(g_get_user_config_dir(), "mac-clock", "state.json", NULL); }
static void autostart(gboolean on) {
    char *p = g_build_filename(g_get_user_config_dir(), "autostart", "org.macw1y.Clock.desktop", NULL);
    if (!on) remove(p);
    else if (!g_file_test(p, G_FILE_TEST_EXISTS)) {
        char *d = g_path_get_dirname(p), *exe = g_file_read_link("/proc/self/exe", NULL);
        char *t = g_strdup_printf("[Desktop Entry]\nType=Application\nName=Clock\nExec=\"%s\" --background\nIcon=org.gnome.clocks\nNoDisplay=true\nX-GNOME-Autostart-enabled=true\n", exe ? exe : "mac-clock");
        g_mkdir_with_parents(d, 0755);
        g_file_set_contents(p, t, -1, NULL);
        g_free(d); g_free(exe); g_free(t);
    }
    g_free(p);
}
static void save(void) {
    JsonBuilder *b = json_builder_new();
#define K(k) json_builder_set_member_name(b, k)
#define I(k, v) (K(k), json_builder_add_int_value(b, v))
#define T(k, v) (K(k), json_builder_add_string_value(b, v))
    gboolean any = FALSE;
    json_builder_begin_object(b);
    K("cities"); json_builder_begin_array(b);
    for (guint i = 0; i < S.cities->len; i++) json_builder_add_string_value(b, S.cities->pdata[i]);
    json_builder_end_array(b);
    K("alarms"); json_builder_begin_array(b);
    for (guint i = 0; i < S.all->len; i++) {
        Alarm *a = S.all->pdata[i];
        any |= a->on;
        json_builder_begin_object(b);
        I("h", a->h); I("m", a->m); I("days", a->days); T("label", a->label); I("sound", a->sound); I("on", a->on); I("can_snooze", a->can_snooze); I("snooze", a->snooze); I("next", a->next);
        json_builder_end_object(b);
    }
    json_builder_end_array(b);
    K("timers"); json_builder_begin_array(b);
    for (guint i = 0; i < S.timers->len; i++) {
        Timer *t = S.timers->pdata[i];
        json_builder_begin_object(b);
        I("total", t->total); I("end", t->end); I("left", t->left); T("label", t->label); I("sound", t->sound);
        json_builder_end_object(b);
    }
    json_builder_end_array(b);
    K("recents"); json_builder_begin_array(b);
    for (guint i = 0; i < S.hist->len; i++) {
        Recent *r = S.hist->pdata[i];
        json_builder_begin_object(b);
        I("secs", r->secs); T("label", r->label); I("sound", r->sound);
        json_builder_end_object(b);
    }
    json_builder_end_array(b);
    I("sw_start", S.sw_start); I("sw_before", S.sw_before); I("analog", S.analog);
    K("laps"); json_builder_begin_array(b);
    for (guint i = 0; i < S.lap->len; i++) json_builder_add_int_value(b, g_array_index(S.lap, gint64, i));
    json_builder_end_array(b);
    json_builder_end_object(b);
    JsonNode *n = json_builder_get_root(b);
    char *txt = json_to_string(n, TRUE), *p = state_path(), *d = g_path_get_dirname(p);
    g_mkdir_with_parents(d, 0700);
    GError *err = NULL;
    if (!g_file_set_contents(p, txt, -1, &err)) { g_warning("%s", err->message); g_error_free(err); }
    g_free(txt); g_free(p); g_free(d);
    json_node_unref(n);
    g_object_unref(b);
    autostart(any);
}
static gint64 ji(JsonObject *o, const char *k) { return json_object_get_int_member_with_default(o, k, 0); }
static JsonArray *ja(JsonObject *o, const char *k) { JsonNode *n = json_object_get_member(o, k); return n && JSON_NODE_HOLDS_ARRAY(n) ? json_node_get_array(n) : NULL; }
static void load(void) {
    S.all = g_ptr_array_new_with_free_func(alarm_free);
    S.timers = g_ptr_array_new_with_free_func(timer_free);
    S.hist = g_ptr_array_new_with_free_func(recent_free);
    S.cities = g_ptr_array_new_with_free_func(g_free);
    S.lap = g_array_new(FALSE, FALSE, sizeof(gint64));
    S.next_id = 1;
    char *p = state_path();
    JsonParser *ps = json_parser_new();
    JsonNode *root = json_parser_load_from_file(ps, p, NULL) ? json_parser_get_root(ps) : NULL;
    if (root && JSON_NODE_HOLDS_OBJECT(root)) {
        JsonObject *o = json_node_get_object(root);
        JsonArray *a;
#define EACH(name) if ((a = ja(o, name))) for (guint i = 0; i < json_array_get_length(a); i++)
        EACH("cities") { const char *c = json_array_get_string_element(a, i); if (c && city_by(c)) g_ptr_array_add(S.cities, g_strdup(c)); }
        EACH("alarms") {
            JsonObject *e = json_array_get_object_element(a, i);
            Alarm *x = g_new0(Alarm, 1);
            *x = (Alarm){S.next_id++, CLAMP(ji(e, "h"), 0, 23), CLAMP(ji(e, "m"), 0, 59), ji(e, "days"), MAX(1, ji(e, "snooze")), g_strdup(json_object_get_string_member_with_default(e, "label", "")), ji(e, "sound"), ji(e, "on"), ji(e, "can_snooze"), ji(e, "next")};
            g_ptr_array_add(S.all, x);
        }
        EACH("timers") {
            JsonObject *e = json_array_get_object_element(a, i);
            Timer *x = g_new0(Timer, 1);
            *x = (Timer){S.next_id++, MAX(1, ji(e, "total")), ji(e, "end"), ji(e, "left"), g_strdup(json_object_get_string_member_with_default(e, "label", "")), ji(e, "sound")};
            g_ptr_array_add(S.timers, x);
        }
        EACH("recents") {
            JsonObject *e = json_array_get_object_element(a, i);
            Recent *x = g_new0(Recent, 1);
            *x = (Recent){MAX(1, ji(e, "secs")), g_strdup(json_object_get_string_member_with_default(e, "label", "")), ji(e, "sound")};
            g_ptr_array_add(S.hist, x);
        }
        EACH("laps") { gint64 v = json_array_get_int_element(a, i); g_array_append_val(S.lap, v); }
        S.sw_start = ji(o, "sw_start"); S.sw_before = ji(o, "sw_before"); S.analog = ji(o, "analog") != 0;
    } else {
        /* The first start: the city of this computer */
        GTimeZone *z = g_time_zone_new_local();
        const char *id = g_time_zone_get_identifier(z);
        if (!strcmp(id, "Europe/Kiev")) id = "Europe/Kyiv";
        for (guint i = 0; i < G_N_ELEMENTS(CITIES); i++) if (!strcmp(CITIES[i].tz, id)) { g_ptr_array_add(S.cities, g_strdup(CITIES[i].en)); break; }
        g_time_zone_unref(z);
    }
    g_object_unref(ps);
    g_free(p);
}

/* ---- Time as text ---- */
static gboolean twelve(void) {
    static GSettings *s;
    if (!s) s = g_settings_new("org.gnome.desktop.interface");
    return g_settings_get_enum(s, "clock-format") == 1;
}
static char *hm(int h, int m) {
    return twelve() ? g_strdup_printf("%d:%02d %s", h % 12 ? h % 12 : 12, m, h < 12 ? "AM" : "PM") : g_strdup_printf("%02d:%02d", h, m);
}
static char *hms(gint64 s) {
    return s >= 3600 ? g_strdup_printf("%d:%02d:%02d", (int)(s / 3600), (int)(s / 60 % 60), (int)(s % 60)) : g_strdup_printf("%02d:%02d", (int)(s / 60), (int)(s % 60));
}
static char *words(int s) {
    GString *t = g_string_new(NULL);
    int h = s / 3600, m = s / 60 % 60;
    s %= 60;
    if (h) g_string_append_printf(t, "%d %s", h, MT(h == 1 ? "hr" : "hrs", "ч", "год"));
    if (m) g_string_append_printf(t, "%s%d %s", t->len ? ", " : "", m, MT("min", "мин", "хв"));
    if (s) g_string_append_printf(t, "%s%d %s", t->len ? ", " : "", s, MT(s == 1 ? "sec" : "secs", "с", "с"));
    return g_string_free(t, FALSE);
}
static char *watch(gint64 ms) {
    const char *d = localeconv()->decimal_point;
    int h = ms / 3600000;
    return h ? g_strdup_printf("%d:%02d:%02d%s%02d", h, (int)(ms / 60000 % 60), (int)(ms / 1000 % 60), d, (int)(ms / 10 % 100))
             : g_strdup_printf("%02d:%02d%s%02d", (int)(ms / 60000), (int)(ms / 1000 % 60), d, (int)(ms / 10 % 100));
}
static void set_text(GtkWidget *l, char *t) {
    if (l && strcmp(t, gtk_label_get_text(GTK_LABEL(l)))) gtk_label_set_text(GTK_LABEL(l), t);
    g_free(t);
}
static char *days_text(int d) {
    static const char *n[3][7] = {{"Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"}, {"Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"}, {"Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Нд"}};
    if (!d) return g_strdup(MT("Never", "Никогда", "Ніколи"));
    if (d == 127) return g_strdup(MT("Every Day", "Каждый день", "Щодня"));
    if (d == 31) return g_strdup(MT("Weekdays", "По будням", "По буднях"));
    if (d == 96) return g_strdup(MT("Weekends", "По выходным", "На вихідних"));
    GString *t = g_string_new(NULL);
    for (int i = 0; i < 7; i++) if (d >> i & 1) g_string_append_printf(t, "%s%s", t->len ? " " : "", MT(n[0][i], n[1][i], n[2][i]));
    return g_string_free(t, FALSE);
}

/* ---- When things are due ---- */
static void alarm_next(Alarm *a) {
    GDateTime *n = g_date_time_new_now_local();
    for (int i = 0; i < 8; i++) {
        GDateTime *d = g_date_time_add_days(n, i);
        GDateTime *t = g_date_time_new_local(g_date_time_get_year(d), g_date_time_get_month(d), g_date_time_get_day_of_month(d), a->h, a->m, 0);
        gboolean ok = t && g_date_time_compare(t, n) > 0 && (!a->days || a->days >> (g_date_time_get_day_of_week(d) - 1) & 1);
        if (ok) a->next = g_date_time_to_unix(t) * 1000;
        if (t) g_date_time_unref(t);
        g_date_time_unref(d);
        if (ok) break;
    }
    g_date_time_unref(n);
}
static void update_hold(void) {
    gboolean want = S.timers->len || S.ringing;
    for (guint i = 0; i < S.all->len; i++) want |= ((Alarm *)S.all->pdata[i])->on;
    if (want && !S.held) g_application_hold(G_APPLICATION(S.app));
    if (!want && S.held) g_application_release(G_APPLICATION(S.app));
    S.held = want;
}

static void ring_stop(void);
static void play_done(GObject *o, GAsyncResult *r, gpointer u G_GNUC_UNUSED);
static void play_once(void) {
    const char *f = SOUNDS[CLAMP(S.ring_kind, 0, (int)G_N_ELEMENTS(SOUNDS) - 1)].file;
    const char *dirs[] = {g_get_user_data_dir(), "/usr/local/share", "/usr/share"};
    char *p = NULL;
    for (int i = 0; i < 3 && !p; i++) {
        char *q = g_strdup_printf("%s/sounds/macW1Y/stereo/%s.oga", dirs[i], f);
        if (g_file_test(q, G_FILE_TEST_EXISTS)) p = q;
        else g_free(q);
    }
    if (!p) p = g_strdup("/usr/share/sounds/freedesktop/stereo/alarm-clock-elapsed.oga");
    GSubprocess *sp = g_subprocess_new(G_SUBPROCESS_FLAGS_STDERR_SILENCE | G_SUBPROCESS_FLAGS_STDOUT_SILENCE, NULL, "pw-play", "--media-role=Alarm", p, NULL);
    g_free(p);
    if (!sp) return;
    S.play = sp;
    g_subprocess_wait_async(sp, NULL, play_done, NULL);
}
static gboolean play_again(gpointer u G_GNUC_UNUSED) {
    if (S.ringing && !S.play) play_once();
    return G_SOURCE_REMOVE;
}
static void play_done(GObject *o, GAsyncResult *r, gpointer u G_GNUC_UNUSED) {
    g_subprocess_wait_finish(G_SUBPROCESS(o), r, NULL);
    gboolean mine = S.play == G_SUBPROCESS(o);
    if (mine) S.play = NULL;
    g_object_unref(o);
    if (!mine || !S.ringing) return;
    if (now_ms() - S.ring_from > 15 * 60000) ring_stop();
    else g_timeout_add(700, play_again, NULL);
}
static void ring_stop(void) {
    if (!S.ringing) return;
    char id[24];
    snprintf(id, sizeof id, "ring%d", S.ringing);
    g_application_withdraw_notification(G_APPLICATION(S.app), id);
    S.ringing = 0;
    GSubprocess *p = S.play;
    S.play = NULL;
    if (p) g_subprocess_force_exit(p);
    if (S.ring_sheet) { GtkWidget *w = S.ring_sheet; S.ring_sheet = NULL; mac_sheet_close(w); }
    update_hold();
}
static void snooze(int id) {
    Alarm *a = alarm_by(id);
    ring_stop();
    if (!a) return;
    a->on = TRUE;
    a->next = now_ms() + a->snooze * 60000;
    save(); rebuild(); schedule();
}
static void on_act_stop(GSimpleAction *a G_GNUC_UNUSED, GVariant *p G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { ring_stop(); }
static void on_act_snooze(GSimpleAction *a G_GNUC_UNUSED, GVariant *p, gpointer u G_GNUC_UNUSED) { snooze(g_variant_get_int32(p)); }
static void ring_answer(int a, gpointer u) { S.ring_sheet = NULL; if (a == 1) snooze(GPOINTER_TO_INT(u)); else ring_stop(); }
static void ring(int id, const char *title, const char *body, int sound, gboolean can_snooze) {
    ring_stop();
    S.ringing = id; S.ring_kind = sound; S.ring_from = now_ms();
    GNotification *n = g_notification_new(title);
    GIcon *ic = g_themed_icon_new("org.gnome.clocks");
    g_notification_set_body(n, body);
    g_notification_set_icon(n, ic);
    g_object_unref(ic);
    g_notification_set_priority(n, G_NOTIFICATION_PRIORITY_URGENT);
    if (can_snooze) g_notification_add_button_with_target(n, MT("Snooze", "Отложить", "Відкласти"), "app.snooze", "i", id);
    g_notification_add_button(n, MT("Stop", "Остановить", "Зупинити"), "app.stop");
    g_notification_set_default_action(n, "app.stop");
    char nid[24];
    snprintf(nid, sizeof nid, "ring%d", id);
    g_application_send_notification(G_APPLICATION(S.app), nid, n);
    g_object_unref(n);
    if (S.win && gtk_window_is_active(GTK_WINDOW(S.win))) {
        const char *b2[] = {MT("Stop", "Остановить", "Зупинити"), can_snooze ? MT("Snooze", "Отложить", "Відкласти") : NULL, NULL};
        mac_alert(S.win, title, body, b2, ring_answer, GINT_TO_POINTER(id));
        S.ring_sheet = gtk_widget_get_last_child(g_object_get_data(G_OBJECT(S.win), "ma-overlay"));
    }
    play_once();
    update_hold();
}

static void stop_playing(void) {
    GDBusConnection *c = g_bus_get_sync(G_BUS_TYPE_SESSION, NULL, NULL);
    GVariant *v = c ? g_dbus_connection_call_sync(c, "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "ListNames", NULL, G_VARIANT_TYPE("(as)"), 0, 1000, NULL, NULL) : NULL;
    if (v) {
        GVariantIter *it;
        const char *n;
        g_variant_get(v, "(as)", &it);
        while (g_variant_iter_next(it, "&s", &n))
            if (g_str_has_prefix(n, "org.mpris.MediaPlayer2."))
                g_dbus_connection_call(c, n, "/org/mpris/MediaPlayer2", "org.mpris.MediaPlayer2.Player", "Pause", NULL, NULL, G_DBUS_CALL_FLAGS_NO_AUTO_START, 2000, NULL, NULL, NULL);
        g_variant_iter_free(it);
        g_variant_unref(v);
    }
    g_clear_object(&c);
}
static gboolean on_due(gpointer u G_GNUC_UNUSED) {
    S.due = 0;
    gint64 n = now_ms();
    gboolean changed = FALSE;
    for (guint i = 0; i < S.all->len; i++) {
        Alarm *a = S.all->pdata[i];
        if (!a->on || a->next > n) continue;
        gboolean late = n - a->next > 60 * 60000; /* the computer was off at that time */
        char *t = hm(a->h, a->m), *b = late ? g_strdup_printf(MT("Missed at %s", "Пропущен в %s", "Пропущено о %s"), t) : g_strdup(t);
        const char *title = *a->label ? a->label : MT("Alarm", "Будильник", "Будильник");
        if (a->days) alarm_next(a);
        else a->on = FALSE;
        if (late) {
            GNotification *no = g_notification_new(title);
            g_notification_set_body(no, b);
            g_application_send_notification(G_APPLICATION(S.app), NULL, no);
            g_object_unref(no);
        } else ring(a->id, title, b, a->sound, a->can_snooze);
        g_free(t); g_free(b);
        changed = TRUE;
    }
    for (guint i = 0; i < S.timers->len; i++) {
        Timer *t = S.timers->pdata[i];
        if (!t->end || t->end > n) continue;
        char *w = words(t->total / 1000);
        if (t->sound == STOP_PLAYING) stop_playing();
        else ring(t->id, *t->label ? t->label : MT("Timer", "Таймер", "Таймер"), w, t->sound, FALSE);
        g_free(w);
        if (S.sel == t->id) S.sel = 0;
        g_ptr_array_remove_index(S.timers, i--);
        changed = TRUE;
    }
    if (changed) { save(); rebuild(); }
    schedule();
    return G_SOURCE_REMOVE;
}
static void schedule(void) {
    gint64 n = now_ms(), at = G_MAXINT64;
    if (S.due) g_source_remove(S.due);
    S.due = 0;
    for (guint i = 0; i < S.all->len; i++) { Alarm *a = S.all->pdata[i]; if (a->on) at = MIN(at, a->next); }
    for (guint i = 0; i < S.timers->len; i++) { Timer *t = S.timers->pdata[i]; if (t->end) at = MIN(at, t->end); }
    /* Look at the clock at least twice a minute: sleep and a changed time are not counted by the timeout */
    if (at != G_MAXINT64) S.due = g_timeout_add(CLAMP(at - n, 0, 30000), on_due, NULL);
    update_hold();
}

/* ---- Common pieces ---- */
static void picker_set(GtkWidget *p, int i, const char *text) {
    g_object_set_data(G_OBJECT(p), "idx", GINT_TO_POINTER(i));
    gtk_label_set_text(GTK_LABEL(g_object_get_data(G_OBJECT(p), "label")), text);
}
static int picker_get(GtkWidget *p) { return GPOINTER_TO_INT(g_object_get_data(G_OBJECT(p), "idx")); }
static const int SNOOZE[] = {1, 3, 5, 9, 10, 15, 20, 30};
static char *picker_text(gboolean snz, int i) { return snz ? g_strdup_printf("%d %s", i, MT("min", "мин", "хв")) : g_strdup(sound_name(i)); }
static void picker_choose(GtkWidget *b, gpointer u) {
    int i = GPOINTER_TO_INT(g_object_get_data(G_OBJECT(b), "val"));
    gboolean snz = g_object_get_data(G_OBJECT(u), "snooze") != NULL;
    char *t = picker_text(snz, i);
    picker_set(u, i, t);
    g_free(t);
    void (*cb)(int) = g_object_get_data(G_OBJECT(u), "cb");
    if (cb) cb(i);
}
static void picker_open(GtkWidget *p, gpointer u G_GNUC_UNUSED) {
    GtkWidget *m = mac_menu(p);
    gboolean snz = g_object_get_data(G_OBJECT(p), "snooze") != NULL;
    for (int k = 0; k < (int)(snz ? G_N_ELEMENTS(SNOOZE) : G_N_ELEMENTS(SOUNDS) + (g_object_get_data(G_OBJECT(p), "cb") ? 1 : 0)); k++) {
        if (!snz && k == STOP_PLAYING) mac_menu_sep(m);
        int v = snz ? SNOOZE[k] : k;
        char *t = picker_text(snz, v);
        GtkWidget *b = mac_menu_add(m, t, picker_get(p) == v, G_CALLBACK(picker_choose), p);
        g_object_set_data(G_OBJECT(b), "val", GINT_TO_POINTER(v));
        g_free(t);
    }
    gtk_popover_popup(GTK_POPOVER(m));
}
static GtkWidget *picker(gboolean snz, int v, int width, void (*cb)(int)) {
    GtkWidget *p = gtk_button_new(), *b = mac_hbox(NULL);
    char *t = picker_text(snz, v);
    GtkWidget *l = mac_label(t, NULL, 0);
    g_free(t);
    gtk_widget_set_hexpand(l, TRUE);
    gtk_label_set_ellipsize(GTK_LABEL(l), PANGO_ELLIPSIZE_END);
    gtk_box_append(GTK_BOX(b), l);
    gtk_box_append(GTK_BOX(b), mac_glyph(G_UPDOWN, 14));
    gtk_button_set_child(GTK_BUTTON(p), b);
    gtk_widget_add_css_class(p, "ck-pick");
    gtk_widget_set_size_request(p, width, -1);
    gtk_widget_set_halign(p, GTK_ALIGN_START);
    g_object_set_data(G_OBJECT(p), "label", l);
    g_object_set_data(G_OBJECT(p), "idx", GINT_TO_POINTER(v));
    if (snz) g_object_set_data(G_OBJECT(p), "snooze", p);
    if (cb) g_object_set_data(G_OBJECT(p), "cb", cb);
    g_signal_connect(p, "clicked", G_CALLBACK(picker_open), NULL);
    return p;
}

/* Time typed into numbers: click one, then digits, arrows or the wheel */
typedef struct { int n, act, max[3], v[3], typed; GtkWidget *f[3]; void (*cb)(void); } TimeField;
static void tf_show(GtkWidget *w) {
    TimeField *t = g_object_get_data(G_OBJECT(w), "tf");
    for (int i = 0; i < t->n; i++) {
        char s[8];
        snprintf(s, sizeof s, "%02d", t->v[i]);
        gtk_label_set_text(GTK_LABEL(t->f[i]), s);
        if (i == t->act && gtk_widget_has_focus(w)) gtk_widget_add_css_class(t->f[i], "act");
        else gtk_widget_remove_css_class(t->f[i], "act");
    }
}
static void tf_step(GtkWidget *w, int d) {
    TimeField *t = g_object_get_data(G_OBJECT(w), "tf");
    t->typed = 0;
    t->v[t->act] = (t->v[t->act] + d + t->max[t->act] + 1) % (t->max[t->act] + 1);
    tf_show(w);
    if (t->cb) t->cb();
}
static gboolean tf_key(GtkEventControllerKey *k, guint key, guint code G_GNUC_UNUSED, GdkModifierType st, gpointer u) {
    GtkWidget *w = u;
    (void)k;
    TimeField *t = g_object_get_data(G_OBJECT(w), "tf");
    if (st & (GDK_CONTROL_MASK | GDK_ALT_MASK | GDK_SUPER_MASK)) return FALSE;
    int d = gdk_keyval_to_unicode(key) - '0';
    if (d >= 0 && d <= 9) {
        int nv = t->typed ? t->v[t->act] * 10 + d : d;
        t->v[t->act] = nv > t->max[t->act] ? d : nv;
        if (++t->typed == 2) { t->typed = 0; if (t->act < t->n - 1) t->act++; }
        tf_show(w);
        if (t->cb) t->cb();
        return TRUE;
    }
    switch (key) {
    case GDK_KEY_Up: case GDK_KEY_KP_Up: tf_step(w, 1); return TRUE;
    case GDK_KEY_Down: case GDK_KEY_KP_Down: tf_step(w, -1); return TRUE;
    case GDK_KEY_BackSpace: case GDK_KEY_Delete: t->v[t->act] = 0; t->typed = 0; tf_show(w); if (t->cb) t->cb(); return TRUE;
    case GDK_KEY_Left: case GDK_KEY_ISO_Left_Tab: if (!t->act) return key == GDK_KEY_Left; t->act--; break;
    case GDK_KEY_Right: case GDK_KEY_Tab: case GDK_KEY_colon: if (t->act == t->n - 1) return key != GDK_KEY_Tab; t->act++; break;
    default: return FALSE;
    }
    t->typed = 0;
    tf_show(w);
    return TRUE;
}
static void tf_click(GtkGestureClick *g, int n G_GNUC_UNUSED, double x, double y G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    GtkWidget *w = gtk_event_controller_get_widget(GTK_EVENT_CONTROLLER(g));
    TimeField *t = g_object_get_data(G_OBJECT(w), "tf");
    for (int i = 0; i < t->n; i++) {
        graphene_rect_t r;
        if (gtk_widget_compute_bounds(t->f[i], w, &r) && x >= r.origin.x - 6 && x <= r.origin.x + r.size.width + 6) t->act = i;
    }
    t->typed = 0;
    gtk_widget_grab_focus(w);
    tf_show(w);
}
static gboolean tf_scroll(GtkEventControllerScroll *s G_GNUC_UNUSED, double dx G_GNUC_UNUSED, double dy, gpointer w) {
    if (!gtk_widget_has_focus(w) || !dy) return FALSE;
    tf_step(w, dy < 0 ? 1 : -1);
    return TRUE;
}
static GtkWidget *time_field(int n, const int *v, const char *css, void (*cb)(void)) {
    GtkWidget *w = mac_hbox(css);
    TimeField *t = g_new0(TimeField, 1);
    t->n = n; t->cb = cb;
    gtk_widget_add_css_class(w, "ck-field");
    gtk_widget_set_overflow(w, GTK_OVERFLOW_HIDDEN);
    gtk_widget_set_focusable(w, TRUE);
    gtk_widget_set_halign(w, GTK_ALIGN_CENTER);
    for (int i = 0; i < n; i++) {
        t->v[i] = v[i];
        t->max[i] = i ? 59 : 23;
        if (i) gtk_box_append(GTK_BOX(w), mac_label(":", "ck-colon", .5));
        gtk_box_append(GTK_BOX(w), t->f[i] = mac_label("00", "ck-num", .5));
    }
    g_object_set_data_full(G_OBJECT(w), "tf", t, g_free);
    GtkEventController *k = gtk_event_controller_key_new(), *s = gtk_event_controller_scroll_new(GTK_EVENT_CONTROLLER_SCROLL_VERTICAL | GTK_EVENT_CONTROLLER_SCROLL_DISCRETE);
    GtkGesture *c = gtk_gesture_click_new();
    g_signal_connect(k, "key-pressed", G_CALLBACK(tf_key), w);
    g_signal_connect(c, "pressed", G_CALLBACK(tf_click), NULL);
    g_signal_connect(s, "scroll", G_CALLBACK(tf_scroll), w);
    g_signal_connect(w, "notify::has-focus", G_CALLBACK(tf_show), NULL);
    gtk_widget_add_controller(w, k); gtk_widget_add_controller(w, GTK_EVENT_CONTROLLER(c)); gtk_widget_add_controller(w, s);
    tf_show(w);
    return w;
}
static GtkWidget *corner_x(GCallback cb, int id) {
    GtkWidget *x = gtk_button_new();
    gtk_button_set_child(GTK_BUTTON(x), mac_glyph(G_CLOSE, 9));
    gtk_widget_add_css_class(x, "ck-x");
    gtk_widget_set_halign(x, GTK_ALIGN_START);
    gtk_widget_set_valign(x, GTK_ALIGN_START);
    gtk_widget_set_tooltip_text(x, MT("Delete", "Удалить", "Видалити"));
    g_signal_connect(x, "clicked", cb, GINT_TO_POINTER(id));
    return x;
}
static GtkWidget *round_btn(MacGlyph g, const char *css, const char *tip, GCallback cb, int id) {
    GtkWidget *b = gtk_button_new();
    gtk_button_set_child(GTK_BUTTON(b), mac_glyph(g, 20));
    gtk_widget_add_css_class(b, "ck-round");
    gtk_widget_add_css_class(b, css);
    gtk_widget_set_valign(b, GTK_ALIGN_CENTER);
    gtk_widget_set_tooltip_text(b, tip);
    g_signal_connect(b, "clicked", cb, GINT_TO_POINTER(id));
    return b;
}
static void clear(GtkWidget *b) { GtkWidget *w; while ((w = gtk_widget_get_first_child(b))) gtk_box_remove(GTK_BOX(b), w); }
static GtkWidget *flow(void) {
    GtkWidget *f = gtk_flow_box_new();
    gtk_flow_box_set_selection_mode(GTK_FLOW_BOX(f), GTK_SELECTION_NONE);
    gtk_flow_box_set_homogeneous(GTK_FLOW_BOX(f), TRUE);
    gtk_flow_box_set_min_children_per_line(GTK_FLOW_BOX(f), 5);
    gtk_flow_box_set_max_children_per_line(GTK_FLOW_BOX(f), 5);
    gtk_flow_box_set_column_spacing(GTK_FLOW_BOX(f), 14);
    gtk_flow_box_set_row_spacing(GTK_FLOW_BOX(f), 14);
    gtk_widget_set_valign(f, GTK_ALIGN_START);
    gtk_widget_add_css_class(f, "ck-flow");
    return f;
}
static GtkWidget *scroll(GtkWidget *c) {
    GtkWidget *s = gtk_scrolled_window_new();
    gtk_scrolled_window_set_policy(GTK_SCROLLED_WINDOW(s), GTK_POLICY_NEVER, GTK_POLICY_AUTOMATIC);
    gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(s), c);
    gtk_widget_set_vexpand(s, TRUE);
    return s;
}

/* ---- World clock ---- */
static GDateTime *city_now(const City *c) {
    GTimeZone *z = g_time_zone_new_identifier(c->tz);
    GDateTime *d = z ? g_date_time_new_now(z) : g_date_time_new_now_utc();
    if (z) g_time_zone_unref(z);
    return d;
}
static const char *city_name(const City *c) { return MT(c->en, c->ru, c->uk); }
#define LAT0 90.0
#define LAT1 -85.0
static void outline(cairo_t *c, const float *p, int n, double sx, double sy) {
    gboolean first = TRUE;
    for (int i = 0; i < n;) {
        if (p[i] == END) { cairo_close_path(c); first = TRUE; i++; continue; }
        double x = (p[i] + 180) * sx, y = (LAT0 - p[i + 1]) * sy;
        if (first) cairo_move_to(c, x, y);
        else cairo_line_to(c, x, y);
        first = FALSE;
        i += 2;
    }
}
static void draw_map(GtkDrawingArea *a, cairo_t *c, int w, int h, gpointer u G_GNUC_UNUSED) {
    GdkRGBA fg;
    gtk_widget_get_color(GTK_WIDGET(a), &fg);
    gboolean dark = fg.red > .5;
    double sx = w / 360.0, sy = h / (LAT0 - LAT1), sea = dark ? 0 : .93, land = dark ? .25 : .72, night = dark ? .11 : .56;
    cairo_set_source_rgb(c, sea, sea, sea);
    cairo_paint(c);
    /* The line between day and night */
    GDateTime *t = g_date_time_new_now_utc();
    double hr = g_date_time_get_hour(t) + g_date_time_get_minute(t) / 60.0;
    double dec = -23.44 * cos(2 * G_PI * (g_date_time_get_day_of_year(t) + 10) / 365.25) * G_PI / 180, sun = (12 - hr) * 15;
    g_date_time_unref(t);
    if (fabs(dec) < .002) dec = .002;
    double pole = dec > 0 ? h : 0; /* the pole that is in the dark */
    cairo_new_path(c);
    for (int x = 0; x <= w; x += 2) {
        double lat = atan(-cos((x / sx - 180 - sun) * G_PI / 180) / tan(dec)) * 180 / G_PI;
        cairo_line_to(c, x, CLAMP((LAT0 - lat) * sy, 0, h));
    }
    cairo_path_t *line = cairo_copy_path(c);
    /* Land by day, darker by night */
    cairo_set_line_join(c, CAIRO_LINE_JOIN_ROUND);
    cairo_set_fill_rule(c, CAIRO_FILL_RULE_WINDING);
    cairo_new_path(c);
    cairo_push_group(c);
    outline(c, LAND, G_N_ELEMENTS(LAND), sx, sy);
    cairo_set_source_rgb(c, land, land, land);
    cairo_fill(c);
    cairo_append_path(c, line);
    cairo_line_to(c, w, pole); cairo_line_to(c, 0, pole);
    cairo_close_path(c);
    cairo_set_operator(c, CAIRO_OPERATOR_ATOP);
    cairo_set_source_rgb(c, night, night, night);
    cairo_fill(c);
    cairo_set_operator(c, CAIRO_OPERATOR_DEST_OUT);
    outline(c, LAKE, G_N_ELEMENTS(LAKE), sx, sy);
    cairo_fill(c);
    cairo_pop_group_to_source(c);
    cairo_paint(c);
    /* Hours */
    cairo_set_line_width(c, 1);
    cairo_set_source_rgba(c, fg.red, fg.green, fg.blue, .13);
    for (int i = 1; i < 12; i++) { double x = round(w * i / 12.0) + .5; cairo_move_to(c, x, 0); cairo_line_to(c, x, h); }
    cairo_stroke(c);
    cairo_append_path(c, line);
    cairo_path_destroy(line);
    cairo_set_source_rgba(c, fg.red, fg.green, fg.blue, .55);
    cairo_stroke(c);
    /* Cities: a dot, the name and the time */
    double used[64][3];
    int n = 0;
    for (guint i = 0; i < S.cities->len; i++) {
        const City *k = city_by(S.cities->pdata[i]);
        double x = (k->lon + 180) * sx, y = (LAT0 - k->lat) * sy;
        cairo_new_sub_path(c);
        cairo_arc(c, x, y, 3.8, 0, 2 * G_PI);
        cairo_set_source_rgb(c, 1, .58, .2);
        cairo_fill(c);
        GDateTime *d = city_now(k);
        char *tm = hm(g_date_time_get_hour(d), g_date_time_get_minute(d));
        g_date_time_unref(d);
        PangoLayout *l = gtk_widget_create_pango_layout(GTK_WIDGET(a), NULL);
        char *mk = g_markup_printf_escaped("<span size='9600' weight='700'>%s</span>\n<span size='6900' weight='600'>%s</span>", city_name(k), tm);
        pango_layout_set_markup(l, mk, -1);
        pango_layout_set_line_spacing(l, .86);
        g_free(mk);
        int lw, lh;
        pango_layout_get_pixel_size(l, &lw, &lh);
        double lx = x + 7 + lw > w ? x - 7 - lw : x + 7, ly = CLAMP(y - lh * .28, 0, h - lh);
        gboolean clash = FALSE;
        for (int j = 0; j < n; j++) clash |= fabs(used[j][1] - ly) < lh && lx < used[j][0] + used[j][2] && used[j][0] < lx + lw;
        if (!clash) {
            cairo_set_source_rgba(c, fg.red, fg.green, fg.blue, .95);
            cairo_move_to(c, lx, ly);
            pango_cairo_show_layout(c, l);
            if (n < 64) { used[n][0] = lx; used[n][1] = ly; used[n++][2] = lw; }
        }
        g_object_unref(l); g_free(tm);
    }
}
static void draw_face(GtkDrawingArea *a, cairo_t *c, int w, int h, gpointer u) {
    GDateTime *t = city_now(u);
    double H = g_date_time_get_hour(t), M = g_date_time_get_minute(t), Sx = g_date_time_get_second(t), r = MIN(w, h) / 2.0;
    gboolean day = H >= 6 && H < 18;
    double bg = day ? 1 : 0, ink = day ? 0 : 1;
    g_date_time_unref(t);
    cairo_translate(c, w / 2.0, h / 2.0);
    cairo_set_source_rgb(c, bg, bg, bg);
    cairo_arc(c, 0, 0, r, 0, 2 * G_PI);
    cairo_fill(c);
    cairo_set_line_cap(c, CAIRO_LINE_CAP_ROUND);
    cairo_set_source_rgb(c, ink, ink, ink);
    PangoLayout *pl = gtk_widget_create_pango_layout(GTK_WIDGET(a), NULL);
    PangoFontDescription *fd = pango_font_description_copy(pango_context_get_font_description(pango_layout_get_context(pl)));
    pango_font_description_set_weight(fd, PANGO_WEIGHT_SEMIBOLD);
    pango_font_description_set_absolute_size(fd, r * .25 * PANGO_SCALE);
    pango_layout_set_font_description(pl, fd);
    pango_font_description_free(fd);
    for (int i = 1; i <= 12; i++) {
        char s[4];
        int lw, lh;
        snprintf(s, sizeof s, "%d", i);
        pango_layout_set_text(pl, s, -1);
        pango_layout_get_pixel_size(pl, &lw, &lh);
        double an = i * G_PI / 6;
        cairo_move_to(c, sin(an) * r * .8 - lw / 2.0, -cos(an) * r * .78 - lh / 2.0);
        pango_cairo_show_layout(c, pl);
    }
    g_object_unref(pl);
    struct { double an, len, wd; } hand[] = {{(H + M / 60) * G_PI / 6, .5, .055}, {(M + Sx / 60) * G_PI / 30, .86, .045}};
    for (int i = 0; i < 2; i++) {
        double s = sin(hand[i].an), k = -cos(hand[i].an);
        cairo_set_line_width(c, r * .03);
        mg_line(c, 0, 0, s * r * .16, k * r * .16); cairo_stroke(c);
        cairo_set_line_width(c, r * hand[i].wd);
        mg_line(c, s * r * .16, k * r * .16, s * r * hand[i].len, k * r * hand[i].len); cairo_stroke(c);
    }
    double an = Sx * G_PI / 30;
    cairo_set_source_rgb(c, 1, .58, 0);
    cairo_set_line_width(c, r * .025);
    mg_line(c, -sin(an) * r * .17, cos(an) * r * .17, sin(an) * r * .8, -cos(an) * r * .8); cairo_stroke(c);
    cairo_arc(c, 0, 0, r * .05, 0, 2 * G_PI);
    cairo_fill(c);
}
static char *offset_text(const City *c) {
    GDateTime *a = city_now(c), *l = g_date_time_new_now_local();
    int diff = (g_date_time_get_utc_offset(a) - g_date_time_get_utc_offset(l)) / 60000000;
    int dd = g_date_time_get_day_of_year(a) - g_date_time_get_day_of_year(l);
    if (abs(dd) > 1) dd = dd > 0 ? -1 : 1; /* over the New Year */
    const char *day = dd > 0 ? MT("Tomorrow", "Завтра", "Завтра") : dd < 0 ? MT("Yesterday", "Вчера", "Вчора") : MT("Today", "Сегодня", "Сьогодні");
    g_date_time_unref(a); g_date_time_unref(l);
    int m = abs(diff);
    return m % 60 ? g_strdup_printf("%s, %s%d:%02d %s", day, diff < 0 ? "−" : "+", m / 60, m % 60, MT("HRS", "ч", "год"))
                  : g_strdup_printf("%s, %s%d %s", day, diff < 0 ? "−" : "+", m / 60, MT(m == 60 ? "HR" : "HRS", "ч", "год"));
}
/* The sun of today over a city, by the NOAA approximation */
static char *sun_text(const City *c, gboolean rise) {
    GDateTime *d = city_now(c);
    double g = 2 * G_PI / 365 * (g_date_time_get_day_of_year(d) - 1), la = c->lat * G_PI / 180;
    double eq = 229.18 * (.000075 + .001868 * cos(g) - .032077 * sin(g) - .014615 * cos(2 * g) - .040849 * sin(2 * g));
    double de = .006918 - .399912 * cos(g) + .070257 * sin(g) - .006758 * cos(2 * g) + .000907 * sin(2 * g) - .002697 * cos(3 * g) + .00148 * sin(3 * g);
    double ch = cos(90.833 * G_PI / 180) / (cos(la) * cos(de)) - tan(la) * tan(de), off = g_date_time_get_utc_offset(d) / 60e6;
    g_date_time_unref(d);
    const char *k = rise ? MT("Sunrise", "Восход", "Схід") : MT("Sunset", "Закат", "Захід");
    if (fabs(ch) > 1) return g_strdup_printf("%s: —", k);
    double ha = acos(ch) * 180 / G_PI, m = 720 - 4 * (c->lon + (rise ? ha : -ha)) - eq + off;
    int mi = ((int)lround(m) % 1440 + 1440) % 1440;
    char *t = hm(mi / 60, mi % 60), *r = g_strdup_printf("%s: %s", k, t);
    g_free(t);
    return r;
}
static void city_del(GtkWidget *b, gpointer u G_GNUC_UNUSED) {
    guint i;
    if (g_ptr_array_find_with_equal_func(S.cities, g_object_get_data(G_OBJECT(b), "city"), g_str_equal, &i)) g_ptr_array_remove_index(S.cities, i);
    save(); rebuild();
}
static void live_add(const char *key, int id, GtkWidget *a, GtkWidget *b, GtkWidget *w) {
    Live *l = g_new0(Live, 1);
    *l = (Live){(char *)key, a, b, w, id};
    g_ptr_array_add(S.live, l);
}
/* Cards change places when one is dragged onto another */
static GdkContentProvider *city_drag(GtkDragSource *d, double x, double y, gpointer c) {
    GtkWidget *w = gtk_event_controller_get_widget(GTK_EVENT_CONTROLLER(d));
    GdkPaintable *p = gtk_widget_paintable_new(w);
    gtk_drag_source_set_icon(d, p, x, y);
    g_object_unref(p);
    return gdk_content_provider_new_typed(G_TYPE_STRING, ((const City *)c)->en);
}
static gboolean city_drop(GtkDropTarget *t G_GNUC_UNUSED, const GValue *v, double x G_GNUC_UNUSED, double y G_GNUC_UNUSED, gpointer c) {
    guint from, to;
    const char *en = g_value_get_string(v);
    if (!en || !g_ptr_array_find_with_equal_func(S.cities, en, g_str_equal, &from) || !g_ptr_array_find_with_equal_func(S.cities, ((const City *)c)->en, g_str_equal, &to) || from == to) return FALSE;
    char *k = g_ptr_array_steal_index(S.cities, from);
    g_ptr_array_insert(S.cities, to, k);
    save(); rebuild();
    return TRUE;
}
static void build_world(void) {
    clear(S.world);
    S.map = gtk_drawing_area_new();
    gtk_widget_set_vexpand(S.map, FALSE);
    gtk_widget_set_size_request(S.map, -1, 477);
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(S.map), draw_map, NULL, NULL);
    gtk_widget_add_css_class(S.map, "ck-map");
    gtk_box_append(GTK_BOX(S.world), S.map);
    GtkWidget *f = flow();
    for (guint i = 0; i < S.cities->len; i++) {
        const City *c = city_by(S.cities->pdata[i]);
        GtkWidget *ov = gtk_overlay_new(), *b = mac_vbox("ck-card"), *face = gtk_drawing_area_new(), *tm = mac_label("", "ck-city", .5), *of = mac_label("", "ck-small", .5);
        gtk_widget_set_size_request(b, 132, 224);
        gtk_widget_set_size_request(face, 115, 115);
        gtk_widget_set_halign(face, GTK_ALIGN_CENTER);
        gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(face), draw_face, (gpointer)c, NULL);
        gtk_box_append(GTK_BOX(b), face);
        char *up = sun_text(c, TRUE), *down = sun_text(c, FALSE);
        gtk_label_set_ellipsize(GTK_LABEL(tm), PANGO_ELLIPSIZE_END);
        gtk_box_append(GTK_BOX(b), tm); gtk_box_append(GTK_BOX(b), of);
        gtk_box_append(GTK_BOX(b), mac_label(up, "ck-small", .5)); gtk_box_append(GTK_BOX(b), mac_label(down, "ck-small", .5));
        g_free(up); g_free(down);
        GtkDragSource *ds = gtk_drag_source_new();
        g_signal_connect(ds, "prepare", G_CALLBACK(city_drag), (gpointer)c);
        gtk_widget_add_controller(b, GTK_EVENT_CONTROLLER(ds));
        GtkDropTarget *dt = gtk_drop_target_new(G_TYPE_STRING, GDK_ACTION_COPY);
        g_signal_connect(dt, "drop", G_CALLBACK(city_drop), (gpointer)c);
        gtk_widget_add_controller(b, GTK_EVENT_CONTROLLER(dt));
        gtk_overlay_set_child(GTK_OVERLAY(ov), b);
        GtkWidget *x = corner_x(G_CALLBACK(city_del), 0);
        g_object_set_data(G_OBJECT(x), "city", (gpointer)c->en);
        gtk_overlay_add_overlay(GTK_OVERLAY(ov), x);
        gtk_widget_add_css_class(ov, "ck-hover");
        gtk_flow_box_append(GTK_FLOW_BOX(f), ov);
        live_add(c->en, 0, tm, of, face);
    }
    gtk_box_append(GTK_BOX(S.world), scroll(f));
}
static void city_pick(GtkListBox *l G_GNUC_UNUSED, GtkListBoxRow *r, gpointer u G_GNUC_UNUSED) {
    const char *en = g_object_get_data(G_OBJECT(r), "city");
    if (!g_ptr_array_find_with_equal_func(S.cities, en, g_str_equal, NULL)) g_ptr_array_add(S.cities, g_strdup(en));
    mac_sheet_close(GTK_WIDGET(r));
    save(); rebuild();
}
static gboolean city_match(GtkListBoxRow *r, gpointer e) {
    const City *c = city_by(g_object_get_data(G_OBJECT(r), "city"));
    char *q = g_utf8_casefold(gtk_editable_get_text(GTK_EDITABLE(e)), -1), *n = g_strjoin(" ", c->en, c->ru, c->uk, NULL), *k = g_utf8_casefold(n, -1);
    gboolean ok = strstr(k, q) != NULL;
    g_free(q); g_free(n); g_free(k);
    return ok;
}
static int city_order(GtkListBoxRow *a, GtkListBoxRow *b, gpointer u G_GNUC_UNUSED) {
    return g_utf8_collate(city_name(city_by(g_object_get_data(G_OBJECT(a), "city"))), city_name(city_by(g_object_get_data(G_OBJECT(b), "city"))));
}
static void sheet_cancel(GtkWidget *b, gpointer u G_GNUC_UNUSED) { mac_sheet_close(b); }
static void city_first(GtkEntry *e, gpointer l) {
    GtkListBoxRow *r;
    (void)e;
    for (int i = 0; (r = gtk_list_box_get_row_at_index(l, i)); i++) if (gtk_widget_get_child_visible(GTK_WIDGET(r))) { city_pick(l, r, NULL); return; }
}
static void city_sheet(void) {
    GtkWidget *b = mac_vbox("ck-cities"), *e = gtk_entry_new(), *l = gtk_list_box_new(), *s;
    gtk_widget_add_css_class(e, "ma-search");
    gtk_entry_set_icon_from_icon_name(GTK_ENTRY(e), GTK_ENTRY_ICON_PRIMARY, "system-search-symbolic");
    gtk_entry_set_placeholder_text(GTK_ENTRY(e), MT("Search", "Поиск", "Пошук"));
    for (guint i = 0; i < G_N_ELEMENTS(CITIES); i++) {
        GtkWidget *r = gtk_list_box_row_new();
        gtk_list_box_row_set_child(GTK_LIST_BOX_ROW(r), mac_label(city_name(&CITIES[i]), NULL, 0));
        g_object_set_data(G_OBJECT(r), "city", (gpointer)CITIES[i].en);
        gtk_list_box_append(GTK_LIST_BOX(l), r);
    }
    gtk_list_box_set_sort_func(GTK_LIST_BOX(l), city_order, NULL, NULL);
    gtk_list_box_set_filter_func(GTK_LIST_BOX(l), city_match, e, NULL);
    g_signal_connect_swapped(e, "changed", G_CALLBACK(gtk_list_box_invalidate_filter), l);
    g_signal_connect(e, "activate", G_CALLBACK(city_first), l);
    g_signal_connect(l, "row-activated", G_CALLBACK(city_pick), NULL);
    gtk_box_append(GTK_BOX(b), mac_label(MT("Choose a City", "Выберите город", "Виберіть місто"), "ma-title", .5));
    gtk_box_append(GTK_BOX(b), e);
    gtk_box_append(GTK_BOX(b), s = scroll(l));
    gtk_widget_set_size_request(s, 320, 330);
    GtkWidget *c = mac_button(MT("Cancel", "Отменить", "Скасувати"), NULL, G_CALLBACK(sheet_cancel), NULL);
    gtk_widget_set_halign(c, GTK_ALIGN_END);
    gtk_box_append(GTK_BOX(b), c);
    mac_sheet(S.win, b, NULL);
    gtk_widget_grab_focus(e);
}

/* ---- Alarms ---- */
typedef struct { int id; GtkWidget *time, *day[7], *label, *sound, *can, *snooze; } Edit;
static void alarm_save(GtkWidget *b, gpointer u) {
    Edit *e = u;
    TimeField *t = g_object_get_data(G_OBJECT(e->time), "tf");
    Alarm *a = alarm_by(e->id);
    if (!a) { a = g_new0(Alarm, 1); a->id = S.next_id++; g_ptr_array_add(S.all, a); }
    a->h = t->v[0]; a->m = t->v[1];
    a->days = 0;
    for (int i = 0; i < 7; i++) if (gtk_toggle_button_get_active(GTK_TOGGLE_BUTTON(e->day[i]))) a->days |= 1 << i;
    g_free(a->label);
    a->label = g_strdup(gtk_editable_get_text(GTK_EDITABLE(e->label)));
    a->sound = picker_get(e->sound); a->snooze = picker_get(e->snooze);
    a->can_snooze = gtk_check_button_get_active(GTK_CHECK_BUTTON(e->can));
    a->on = TRUE;
    alarm_next(a);
    mac_sheet_close(b);
    save(); rebuild(); schedule();
}
static void row(GtkWidget *g, int r, const char *k, GtkWidget *v) {
    if (k) { GtkWidget *l = mac_label(k, NULL, 1); gtk_widget_set_size_request(l, 158, -1); if (!r) { gtk_widget_set_valign(l, GTK_ALIGN_START); gtk_widget_set_margin_top(l, 5); } gtk_grid_attach(GTK_GRID(g), l, 0, r, 1, 1); }
    gtk_grid_attach(GTK_GRID(g), v, 1, r, 1, 1);
}
static void alarm_sheet_del(GtkWidget *b, gpointer u);
static void alarm_sheet(Alarm *a) {
    Edit *e = g_new0(Edit, 1);
    GDateTime *n = g_date_time_new_now_local();
    int v[2] = {a ? a->h : g_date_time_get_hour(n), a ? a->m : g_date_time_get_minute(n)};
    g_date_time_unref(n);
    e->id = a ? a->id : 0;
    GtkWidget *b = mac_vbox("ck-edit"), *g = gtk_grid_new(), *d = mac_hbox(NULL), *bt = mac_hbox(NULL);
    g_object_set_data_full(G_OBJECT(b), "edit", e, g_free);
    gtk_box_append(GTK_BOX(b), e->time = time_field(2, v, "ck-mid", NULL));
    gtk_grid_set_column_spacing(GTK_GRID(g), 9);
    gtk_grid_set_row_spacing(GTK_GRID(g), 5);
    static const char *dn[3][7] = {{"M", "T", "W", "T", "F", "S", "S"}, {"П", "В", "С", "Ч", "П", "С", "В"}, {"П", "В", "С", "Ч", "П", "С", "Н"}};
    gtk_box_set_spacing(GTK_BOX(d), 4);
    gtk_widget_set_margin_bottom(d, 30);
    for (int i = 0; i < 7; i++) {
        e->day[i] = gtk_toggle_button_new_with_label(MT(dn[0][i], dn[1][i], dn[2][i]));
        gtk_widget_add_css_class(e->day[i], "ck-day");
        gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(e->day[i]), a && a->days >> i & 1);
        gtk_box_append(GTK_BOX(d), e->day[i]);
    }
    e->label = gtk_entry_new();
    gtk_entry_set_placeholder_text(GTK_ENTRY(e->label), MT("Alarm", "Будильник", "Будильник"));
    if (a) gtk_editable_set_text(GTK_EDITABLE(e->label), a->label);
    gtk_widget_add_css_class(e->label, "ck-entry");
    gtk_widget_set_size_request(e->label, 188, -1);
    gtk_widget_set_halign(e->label, GTK_ALIGN_START);
    e->sound = picker(FALSE, a ? a->sound : 0, 188, NULL);
    e->can = gtk_check_button_new_with_label(MT("Snooze", "Повтор сигнала", "Повтор сигналу"));
    gtk_check_button_set_active(GTK_CHECK_BUTTON(e->can), a ? a->can_snooze : TRUE);
    e->snooze = picker(TRUE, a ? a->snooze : 9, 74, NULL);
    g_object_bind_property(e->can, "active", e->snooze, "sensitive", G_BINDING_SYNC_CREATE);
    row(g, 0, MT("Repeat:", "Повтор:", "Повтор:"), d);
    row(g, 1, MT("Label:", "Название:", "Назва:"), e->label);
    row(g, 2, MT("Sound:", "Звук:", "Звук:"), e->sound);
    row(g, 3, NULL, e->can);
    row(g, 4, MT("Snooze Duration:", "Отложить на:", "Відкласти на:"), e->snooze);
    gtk_box_append(GTK_BOX(b), g);
    gtk_box_set_spacing(GTK_BOX(bt), 10);
    if (a) gtk_box_append(GTK_BOX(bt), mac_button(MT("Delete", "Удалить", "Видалити"), NULL, G_CALLBACK(alarm_sheet_del), GINT_TO_POINTER(a->id)));
    gtk_box_append(GTK_BOX(bt), mac_spacer());
    gtk_box_append(GTK_BOX(bt), mac_button(MT("Cancel", "Отменить", "Скасувати"), NULL, G_CALLBACK(sheet_cancel), NULL));
    gtk_box_append(GTK_BOX(bt), mac_button(MT("Save", "Сохранить", "Зберегти"), "ma-default", G_CALLBACK(alarm_save), e));
    gtk_widget_set_margin_top(bt, 30);
    gtk_box_append(GTK_BOX(b), bt);
    mac_sheet(S.win, b, NULL);
    gtk_widget_grab_focus(e->time);
}
static void alarm_del(GtkWidget *b G_GNUC_UNUSED, gpointer u) {
    Alarm *a = alarm_by(GPOINTER_TO_INT(u));
    if (a) g_ptr_array_remove(S.all, a);
    save(); rebuild(); schedule();
}
static void alarm_sheet_del(GtkWidget *b, gpointer u) { mac_sheet_close(b); alarm_del(NULL, u); }
static gboolean alarm_switch(GtkSwitch *s G_GNUC_UNUSED, gboolean on, gpointer u) {
    Alarm *a = alarm_by(GPOINTER_TO_INT(u));
    if (a && a->on != on) {
        a->on = on;
        if (on) alarm_next(a);
        save(); schedule();
    }
    return FALSE;
}
static void alarm_open(GtkGestureClick *g G_GNUC_UNUSED, int n G_GNUC_UNUSED, double x G_GNUC_UNUSED, double y G_GNUC_UNUSED, gpointer u) { Alarm *a = alarm_by(GPOINTER_TO_INT(u)); if (a) alarm_sheet(a); }
static void build_alarms(void) {
    clear(S.alarms);
    if (!S.all->len) {
        GtkWidget *b = mac_vbox("ck-empty");
        gtk_widget_set_valign(b, GTK_ALIGN_CENTER);
        gtk_widget_set_vexpand(b, TRUE);
        gtk_box_append(GTK_BOX(b), mac_glyph(G_ALARM, 52));
        gtk_box_append(GTK_BOX(b), mac_label(MT("No Alarms", "Нет будильников", "Немає будильників"), "ck-empty-title", .5));
        gtk_box_append(GTK_BOX(S.alarms), b);
        return;
    }
    GtkWidget *f = flow();
    for (guint i = 0; i < S.all->len; i++) {
        Alarm *a = S.all->pdata[i];
        GtkWidget *ov = gtk_overlay_new(), *b = mac_vbox("ck-card"), *top = mac_vbox(NULL), *sw = gtk_switch_new();
        gtk_widget_add_css_class(b, "ck-alarm");
        gtk_widget_set_size_request(b, 132, 172);
        char *t = hm(a->h, a->m), *d = days_text(a->days), *r = g_strdup_printf(MT("Repeat: %s", "Повтор: %s", "Повтор: %s"), d), *sn = g_strdup(sound_name(a->sound));
        char *par = strstr(sn, " (");
        if (par) *par = 0;
        char *s = g_strdup_printf(MT("Sound: %s", "Звук: %s", "Звук: %s"), sn);
        GtkWidget *l[] = {mac_label(t, "ck-card-time", 0), mac_label(*a->label ? a->label : MT("Alarm", "Будильник", "Будильник"), "ck-card-label", 0), mac_label(r, "ck-small", 0), mac_label(s, "ck-small", 0)};
        for (int k = 0; k < 4; k++) { gtk_label_set_ellipsize(GTK_LABEL(l[k]), PANGO_ELLIPSIZE_END); gtk_box_append(GTK_BOX(top), l[k]); }
        g_free(t); g_free(d); g_free(r); g_free(s); g_free(sn);
        gtk_widget_set_vexpand(top, TRUE);
        GtkGesture *c = gtk_gesture_click_new();
        g_signal_connect(c, "released", G_CALLBACK(alarm_open), GINT_TO_POINTER(a->id));
        gtk_widget_add_controller(top, GTK_EVENT_CONTROLLER(c));
        gtk_switch_set_active(GTK_SWITCH(sw), a->on);
        gtk_widget_set_halign(sw, GTK_ALIGN_START);
        g_signal_connect(sw, "state-set", G_CALLBACK(alarm_switch), GINT_TO_POINTER(a->id));
        gtk_box_append(GTK_BOX(b), top); gtk_box_append(GTK_BOX(b), sw);
        gtk_overlay_set_child(GTK_OVERLAY(ov), b);
        gtk_overlay_add_overlay(GTK_OVERLAY(ov), corner_x(G_CALLBACK(alarm_del), a->id));
        gtk_widget_add_css_class(ov, "ck-hover");
        gtk_flow_box_append(GTK_FLOW_BOX(f), ov);
    }
    gtk_box_append(GTK_BOX(S.alarms), scroll(f));
}

/* ---- Stopwatch ---- */
static gint64 sw_now(void) { return S.sw_before + (S.sw_start ? now_ms() - S.sw_start : 0); }
static void lap_row(int r, const char *a, const char *b, const char *c, const char *css) {
    const char *t[] = {a, b, c};
    for (int i = 0; i < 3; i++) {
        GtkWidget *l = mac_label(t[i], css, i / 2.0);
        gtk_widget_set_size_request(l, 102, -1);
        gtk_grid_attach(GTK_GRID(S.laps), l, i, r, 1, 1);
    }
}
static void build_laps(void) {
    GtkWidget *w;
    while ((w = gtk_widget_get_first_child(S.laps))) gtk_grid_remove(GTK_GRID(S.laps), w);
    lap_row(0, MT("Lap No.", "Круг", "Коло"), MT("Split", "Отрезок", "Відрізок"), MT("Total", "Всего", "Усього"), "ck-lap-head");
    int best = -1, worst = -1;
    gint64 lo = G_MAXINT64, hi = -1;
    for (int k = 0; k < (int)S.lap->len && S.lap->len > 1; k++) {
        gint64 d = g_array_index(S.lap, gint64, k) - (k ? g_array_index(S.lap, gint64, k - 1) : 0);
        if (d < lo) { lo = d; best = k; }
        if (d > hi) { hi = d; worst = k; }
    }
    for (int i = 0; i < (int)S.lap->len; i++) {
        int k = S.lap->len - 1 - i;
        gint64 t = g_array_index(S.lap, gint64, k), p = k ? g_array_index(S.lap, gint64, k - 1) : 0;
        char *n = g_strdup_printf(MT("Lap %d", "Круг %d", "Коло %d"), k + 1), *a = watch(t - p), *b = watch(t);
        lap_row(i + 1, n, a, b, k == best ? "ck-lap-best" : k == worst ? "ck-lap-worst" : "ck-lap");
        g_free(n); g_free(a); g_free(b);
    }
}
static void draw_dial(GtkDrawingArea *a, cairo_t *c, int w, int h, gpointer u G_GNUC_UNUSED) {
    GdkRGBA k;
    gtk_widget_get_color(GTK_WIDGET(a), &k);
    double r = MIN(w, h) / 2.0 - 2, s = sw_now() / 1000.0;
    struct { double x, y, r; int marks, step, big; double v; } d[] = {{0, 0, r, 240, 5, 20, s / 60}, {0, -r * .4, r * .26, 60, 5, 10, s / 1800}};
    PangoLayout *l = gtk_widget_create_pango_layout(GTK_WIDGET(a), NULL);
    cairo_translate(c, w / 2.0, h / 2.0);
    for (int i = 0; i < 2; i++) {
        cairo_save(c);
        cairo_translate(c, d[i].x, d[i].y);
        for (int m = 0; m < d[i].marks; m++) {
            double an = m * 2 * G_PI / d[i].marks;
            gboolean big = m % d[i].big == 0, mid = m % (d[i].big / 5 * (i ? 5 : 1)) == 0;
            cairo_set_source_rgba(c, k.red, k.green, k.blue, big ? 1 : .4);
            cairo_set_line_width(c, i ? 1 : 1.6);
            double in = d[i].r * (big ? .92 : mid ? .93 : .96);
            mg_line(c, sin(an) * d[i].r, -cos(an) * d[i].r, sin(an) * in, -cos(an) * in); cairo_stroke(c);
        }
        PangoFontDescription *f = pango_font_description_copy(pango_context_get_font_description(pango_layout_get_context(l)));
        pango_font_description_set_absolute_size(f, d[i].r * (i ? .26 : .14) * PANGO_SCALE);
        pango_layout_set_font_description(l, f);
        pango_font_description_free(f);
        cairo_set_source_rgb(c, k.red, k.green, k.blue);
        for (int m = 1; m <= (i ? 6 : 12); m++) {
            char t[4];
            int lw, lh;
            double an = m * 2 * G_PI / (i ? 6 : 12);
            snprintf(t, sizeof t, "%d", m * 5);
            pango_layout_set_text(l, t, -1);
            pango_layout_get_pixel_size(l, &lw, &lh);
            cairo_move_to(c, sin(an) * d[i].r * (i ? .68 : .79) - lw / 2.0, -cos(an) * d[i].r * (i ? .68 : .79) - lh / 2.0);
            pango_cairo_show_layout(c, l);
        }
        cairo_restore(c);
    }
    char *t = watch(sw_now());
    pango_layout_set_text(l, t, -1);
    g_free(t);
    int lw, lh;
    pango_layout_get_pixel_size(l, &lw, &lh);
    cairo_move_to(c, -lw / 2.0, r * .36);
    pango_cairo_show_layout(c, l);
    g_object_unref(l);
    for (int i = 1; i >= 0; i--) {
        double an = d[i].v * 2 * G_PI, tail = i ? 0 : r * .2;
        cairo_set_source_rgb(c, 1, .58, 0);
        cairo_set_line_cap(c, CAIRO_LINE_CAP_BUTT);
        cairo_set_line_width(c, i ? 1.5 : 2);
        mg_line(c, d[i].x - sin(an) * tail, d[i].y + cos(an) * tail, d[i].x + sin(an) * d[i].r, d[i].y - cos(an) * d[i].r); cairo_stroke(c);
        cairo_arc(c, d[i].x, d[i].y, i ? 2 : 4, 0, 2 * G_PI);
        cairo_fill(c);
    }
}
static void set_analog(gboolean on) {
    S.analog = on;
    gtk_widget_set_visible(S.dial, on);
    gtk_widget_set_visible(S.sw_label, !on);
    save();
}
static void on_digital(GtkWidget *b G_GNUC_UNUSED, gpointer u) { set_analog(GPOINTER_TO_INT(u)); }
static void sw_menu(GtkGestureClick *g, int n G_GNUC_UNUSED, double x, double y, gpointer u G_GNUC_UNUSED) {
    GtkWidget *m = mac_menu(gtk_event_controller_get_widget(GTK_EVENT_CONTROLLER(g)));
    mac_menu_add(m, MT("View Digital Stopwatch", "Просмотреть цифровой секундомер", "Показати цифровий секундомір"), !S.analog, G_CALLBACK(on_digital), GINT_TO_POINTER(0));
    mac_menu_add(m, MT("View Analog Stopwatch", "Просмотреть аналоговый секундомер", "Показати аналоговий секундомір"), S.analog, G_CALLBACK(on_digital), GINT_TO_POINTER(1));
    gtk_popover_set_pointing_to(GTK_POPOVER(m), &(GdkRectangle){x, y, 1, 1});
    gtk_popover_popup(GTK_POPOVER(m));
}
static void sw_buttons(void) {
    gboolean run = S.sw_start != 0;
    gtk_button_set_label(GTK_BUTTON(S.lap_btn), run || !S.sw_before ? MT("Lap", "Круг", "Коло") : MT("Reset", "Сбросить", "Скинути"));
    gtk_widget_set_sensitive(S.lap_btn, run || S.sw_before);
    gtk_button_set_label(GTK_BUTTON(S.go_btn), run ? MT("Stop", "Стоп", "Стоп") : MT("Start", "Старт", "Старт"));
    gtk_widget_remove_css_class(S.go_btn, run ? "green" : "red");
    gtk_widget_add_css_class(S.go_btn, run ? "red" : "green");
    set_text(S.sw_label, watch(sw_now()));
    gtk_widget_queue_draw(S.dial);
}
static void sw_go(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    if (S.sw_start) { S.sw_before = sw_now(); S.sw_start = 0; }
    else S.sw_start = now_ms();
    save(); sw_buttons();
}
static void sw_lap(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    if (S.sw_start) { gint64 t = sw_now(); g_array_append_val(S.lap, t); }
    else { S.sw_before = 0; g_array_set_size(S.lap, 0); }
    save(); build_laps(); sw_buttons();
}

/* ---- Timers ---- */
static void remember(int secs, const char *label, int sound) {
    for (guint i = 0; i < S.hist->len; i++) {
        Recent *r = S.hist->pdata[i];
        if (r->secs == secs && !strcmp(r->label, label)) g_ptr_array_remove_index(S.hist, i--);
    }
    Recent *r = g_new0(Recent, 1);
    *r = (Recent){secs, g_strdup(label), sound};
    g_ptr_array_insert(S.hist, 0, r);
    if (S.hist->len > 20) g_ptr_array_set_size(S.hist, 20);
}
static void timer_start(int secs, const char *label, int sound) {
    char *l = g_strdup(label);
    Timer *t = g_new0(Timer, 1);
    *t = (Timer){S.next_id++, secs * 1000LL, now_ms() + secs * 1000LL, 0, l, sound};
    remember(secs, l, sound);
    g_ptr_array_insert(S.timers, 0, t);
    S.sel = t->id;
    S.edit = FALSE;
    save(); rebuild(); schedule();
}
static void on_start(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    TimeField *t = g_object_get_data(G_OBJECT(S.f_time), "tf");
    int s = t->v[0] * 3600 + t->v[1] * 60 + t->v[2];
    if (s) timer_start(s, gtk_editable_get_text(GTK_EDITABLE(S.f_label)), S.f_sound);
}
static void on_recent(GtkWidget *b G_GNUC_UNUSED, gpointer u) {
    Recent *r = g_ptr_array_index(S.hist, GPOINTER_TO_INT(u));
    timer_start(r->secs, r->label, r->sound);
}
static void on_recent_del(GtkWidget *b G_GNUC_UNUSED, gpointer u) { g_ptr_array_remove_index(S.hist, GPOINTER_TO_INT(u)); save(); rebuild(); }
static void on_pause(GtkWidget *b G_GNUC_UNUSED, gpointer u) {
    Timer *t = timer_by(GPOINTER_TO_INT(u));
    if (!t) return;
    if (t->end) { t->left = MAX(1, t->end - now_ms()); t->end = 0; }
    else t->end = now_ms() + t->left;
    save(); rebuild(); schedule();
}
static void on_cancel(GtkWidget *b G_GNUC_UNUSED, gpointer u) {
    Timer *t = timer_by(GPOINTER_TO_INT(u));
    if (t) g_ptr_array_remove(S.timers, t);
    S.sel = 0;
    save(); rebuild(); schedule();
}
static void on_select(GtkGestureClick *g G_GNUC_UNUSED, int n G_GNUC_UNUSED, double x G_GNUC_UNUSED, double y G_GNUC_UNUSED, gpointer u) { S.sel = GPOINTER_TO_INT(u); S.edit = FALSE; rebuild(); }
static void on_back(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { S.sel = 0; S.edit = FALSE; rebuild(); }
static gint64 left_of(Timer *t) { return t->end ? MAX(0, t->end - now_ms()) : t->left; }
static void draw_ring(GtkDrawingArea *a, cairo_t *c, int w, int h, gpointer u) {
    Timer *t = timer_by(GPOINTER_TO_INT(u));
    GdkRGBA k;
    gtk_widget_get_color(GTK_WIDGET(a), &k);
    if (!t) return;
    double r = MIN(w, h) / 2.0 - 3, f = (double)left_of(t) / t->total;
    cairo_set_line_width(c, 5);
    cairo_set_line_cap(c, CAIRO_LINE_CAP_ROUND);
    cairo_set_source_rgba(c, k.red, k.green, k.blue, .16);
    mg_ring(c, w / 2.0, h / 2.0, r);
    cairo_stroke(c);
    cairo_set_source_rgb(c, k.red, k.green, k.blue);
    cairo_arc(c, w / 2.0, h / 2.0, r, -G_PI_2, -G_PI_2 + 2 * G_PI * f);
    cairo_stroke(c);
}
static GtkWidget *timer_row(char *big, char *small, GtkWidget *btn, const char *css, GtkWidget **label) {
    GtkWidget *b = mac_hbox(css), *t = mac_vbox(NULL), *l = mac_label(big, "ck-t-time", 0), *s = mac_label(small, "ck-t-sub", 0);
    gtk_label_set_ellipsize(GTK_LABEL(s), PANGO_ELLIPSIZE_END);
    gtk_widget_set_hexpand(t, TRUE);
    gtk_widget_set_valign(t, GTK_ALIGN_CENTER);
    gtk_box_append(GTK_BOX(t), l); gtk_box_append(GTK_BOX(t), s);
    gtk_box_append(GTK_BOX(b), t); gtk_box_append(GTK_BOX(b), btn);
    if (label) *label = l;
    g_free(big); g_free(small);
    return b;
}
static void set_f_sound(int i) { S.f_sound = i; }
static void f_changed(void) {
    TimeField *t = g_object_get_data(G_OBJECT(S.f_time), "tf");
    gtk_widget_set_sensitive(g_object_get_data(G_OBJECT(S.right), "start"), t->v[0] || t->v[1] || t->v[2]);
}
static void set_t_sound(int i) { Timer *t = timer_by(S.sel); if (t) { t->sound = i; save(); } }
static void t_label(GtkEditable *e, gpointer u) {
    Timer *t = timer_by(GPOINTER_TO_INT(u));
    if (t) { g_free(t->label); t->label = g_strdup(gtk_editable_get_text(e)); save(); }
}
static GtkWidget *label_entry(const char *text) {
    GtkWidget *e = gtk_entry_new();
    gtk_entry_set_placeholder_text(GTK_ENTRY(e), MT("Timer", "Таймер", "Таймер"));
    gtk_editable_set_text(GTK_EDITABLE(e), text);
    gtk_widget_add_css_class(e, "ck-entry");
    gtk_widget_set_size_request(e, 191, -1);
    gtk_widget_set_halign(e, GTK_ALIGN_CENTER);
    return e;
}
/* The way from one timer back to all of them */
static void show_back(void) {
    gboolean on = S.page == P_TIMERS && (S.timers->len || S.hist->len) && (S.edit || timer_by(S.sel));
    gtk_widget_set_opacity(S.back, on ? 1 : 0);
    gtk_widget_set_can_target(S.back, on);
    gtk_widget_set_sensitive(gtk_widget_get_first_child(S.back), on);
}
static void build_timers(void) {
    clear(S.recents);
    for (guint i = 0; i < S.timers->len; i++) {
        Timer *t = S.timers->pdata[i];
        GtkWidget *l, *b = round_btn(t->end ? G_PAUSE : G_PLAY, "run", t->end ? MT("Pause", "Пауза", "Пауза") : MT("Resume", "Продолжить", "Продовжити"), G_CALLBACK(on_pause), t->id);
        GtkWidget *r = timer_row(hms((left_of(t) + 999) / 1000), *t->label ? g_strdup(t->label) : words(t->total / 1000), b, "ck-trow", &l);
        gtk_widget_add_css_class(r, "running");
        if (t->id == S.sel) gtk_widget_add_css_class(r, "sel");
        GtkGesture *c = gtk_gesture_click_new();
        g_signal_connect(c, "released", G_CALLBACK(on_select), GINT_TO_POINTER(t->id));
        gtk_widget_add_controller(gtk_widget_get_first_child(r), GTK_EVENT_CONTROLLER(c));
        gtk_box_append(GTK_BOX(S.recents), r);
        live_add(NULL, t->id, l, NULL, NULL);
    }
    if (S.hist->len) gtk_box_append(GTK_BOX(S.recents), mac_label(MT("Recents", "Недавние", "Недавні"), "ck-head", 0));
    for (guint i = 0; i < S.hist->len; i++) {
        Recent *r = S.hist->pdata[i];
        GtkWidget *ov = gtk_overlay_new();
        gtk_overlay_set_child(GTK_OVERLAY(ov), timer_row(hms(r->secs), *r->label ? g_strdup(r->label) : words(r->secs), round_btn(G_PLAY, "start", MT("Start", "Старт", "Старт"), G_CALLBACK(on_recent), i), "ck-trow", NULL));
        gtk_overlay_add_overlay(GTK_OVERLAY(ov), corner_x(G_CALLBACK(on_recent_del), i));
        gtk_widget_add_css_class(ov, "ck-recent");
        gtk_box_append(GTK_BOX(S.recents), ov);
    }

    gboolean many = S.timers->len || S.hist->len;
    if (!many) S.edit = TRUE;
    gtk_stack_set_visible_child_name(GTK_STACK(S.tpages), S.edit || timer_by(S.sel) ? "one" : "list");
    Timer *t = timer_by(S.sel);
    GtkWidget *b1, *b2, *mid;
    /* The numbers being typed survive a rebuild */
    int keep[3] = {0, 0, 0};
    char *kl = g_strdup("");
    if (S.f_time) {
        TimeField *o = g_object_get_data(G_OBJECT(S.f_time), "tf");
        memcpy(keep, o->v, sizeof keep);
        g_free(kl);
        kl = g_strdup(gtk_editable_get_text(GTK_EDITABLE(S.f_label)));
    }
    S.f_time = S.f_label = S.t_big = S.t_end = S.t_ring = NULL;
    clear(S.right);
    GtkWidget *bt = mac_hbox("ck-bottom");
    if (t) {
        GtkWidget *ov = gtk_overlay_new(), *in = mac_vbox(NULL), *e = mac_hbox("ck-end"), *lab = label_entry(t->label), *snd = picker(FALSE, t->sound, 191, set_t_sound);
        S.t_ring = gtk_drawing_area_new();
        gtk_widget_set_size_request(S.t_ring, 306, 306);
        gtk_widget_add_css_class(S.t_ring, "ck-ring");
        gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(S.t_ring), draw_ring, GINT_TO_POINTER(t->id), NULL);
        gtk_overlay_set_child(GTK_OVERLAY(ov), S.t_ring);
        gtk_widget_set_valign(in, GTK_ALIGN_CENTER);
        gtk_widget_set_halign(in, GTK_ALIGN_CENTER);
        gtk_box_append(GTK_BOX(e), mac_glyph(G_BELL, 11));
        gtk_box_append(GTK_BOX(e), S.t_end = mac_label("", NULL, 0));
        gtk_widget_set_halign(e, GTK_ALIGN_CENTER);
        if (!t->end) gtk_widget_set_opacity(e, 0);
        gtk_box_append(GTK_BOX(in), e);
        gtk_box_append(GTK_BOX(in), S.t_big = mac_label("", t->total >= 3600000 ? "ck-run" : "ck-huge", .5));
        g_signal_connect(lab, "changed", G_CALLBACK(t_label), GINT_TO_POINTER(t->id));
        gtk_box_append(GTK_BOX(in), lab);
        gtk_widget_set_halign(snd, GTK_ALIGN_CENTER);
        gtk_box_append(GTK_BOX(in), snd);
        gtk_overlay_add_overlay(GTK_OVERLAY(ov), in);
        mid = ov;
        b1 = mac_button(MT("Cancel", "Отменить", "Скасувати"), "ck-pill", G_CALLBACK(on_cancel), GINT_TO_POINTER(t->id));
        b2 = mac_button(t->end ? MT("Pause", "Пауза", "Пауза") : MT("Resume", "Продолжить", "Продовжити"), "ck-pill", G_CALLBACK(on_pause), GINT_TO_POINTER(t->id));
        gtk_widget_add_css_class(b2, t->end ? "ma-default" : "green");
    } else {
        GtkWidget *names = mac_hbox("ck-units"), *snd;
        const char *u[] = {MT("hr", "ч", "год"), MT("min", "мин", "хв"), MT("sec", "с", "с")};
        gtk_box_set_homogeneous(GTK_BOX(names), TRUE);
        for (int i = 0; i < 3; i++) gtk_box_append(GTK_BOX(names), mac_label(u[i], NULL, .5));
        mid = mac_vbox(NULL);
        S.f_time = time_field(3, keep, "ck-big", f_changed);
        gtk_box_append(GTK_BOX(mid), names);
        gtk_box_append(GTK_BOX(mid), S.f_time);
        gtk_box_append(GTK_BOX(mid), S.f_label = label_entry(kl));
        gtk_widget_set_margin_top(S.f_label, 22);
        gtk_box_append(GTK_BOX(mid), snd = picker(FALSE, S.f_sound, 191, set_f_sound));
        gtk_widget_set_halign(snd, GTK_ALIGN_CENTER);
        b1 = mac_button(MT("Cancel", "Отменить", "Скасувати"), "ck-pill", NULL, NULL);
        gtk_widget_set_sensitive(b1, FALSE);
        b2 = mac_button(MT("Start", "Старт", "Старт"), "ck-pill", G_CALLBACK(on_start), NULL);
        gtk_widget_add_css_class(b2, "green");
        g_object_set_data(G_OBJECT(S.right), "start", b2);
        f_changed();
    }
    g_free(kl);
    gtk_widget_set_valign(mid, GTK_ALIGN_CENTER);
    gtk_widget_set_halign(mid, GTK_ALIGN_CENTER);
    gtk_widget_set_vexpand(mid, TRUE);
    gtk_box_append(GTK_BOX(S.right), mid);
    gtk_box_append(GTK_BOX(bt), b1); gtk_box_append(GTK_BOX(bt), b2);
    gtk_widget_set_halign(bt, GTK_ALIGN_CENTER);
    gtk_box_append(GTK_BOX(S.right), bt);
    if (t && S.page == P_TIMERS) gtk_widget_grab_focus(b2);
    show_back();
}

/* ---- Window ---- */
static void refresh(gboolean second) {
    if (S.page == P_STOP && S.sw_start) { if (S.analog) gtk_widget_queue_draw(S.dial); else set_text(S.sw_label, watch(sw_now())); }
    if (S.page == P_TIMERS) {
        for (guint i = 0; i < S.live->len; i++) {
            Live *l = S.live->pdata[i];
            Timer *t = l->id ? timer_by(l->id) : NULL;
            if (t) set_text(l->a, hms((left_of(t) + 999) / 1000));
        }
        Timer *t = timer_by(S.sel);
        if (t && S.t_big) {
            set_text(S.t_big, hms((left_of(t) + 999) / 1000));
            GDateTime *d = g_date_time_new_from_unix_local((t->end ? t->end : now_ms()) / 1000);
            set_text(S.t_end, hm(g_date_time_get_hour(d), g_date_time_get_minute(d)));
            g_date_time_unref(d);
            gtk_widget_queue_draw(S.t_ring);
        }
    }
    if (S.page != P_WORLD || !second) return;
    gtk_widget_queue_draw(S.map);
    for (guint i = 0; i < S.live->len; i++) {
        Live *l = S.live->pdata[i];
        const City *c = l->key ? city_by(l->key) : NULL;
        if (!c) continue;
        GDateTime *d = city_now(c);
        char *tm = hm(g_date_time_get_hour(d), g_date_time_get_minute(d));
        set_text(l->a, g_strdup_printf("%s, %s", city_name(c), tm));
        g_free(tm);
        set_text(l->b, offset_text(c));
        g_date_time_unref(d);
        gtk_widget_queue_draw(l->w);
    }
}
/* The stopwatch moves with each frame, a timer ten times a second, the rest once a second */
static gboolean on_frame(GtkWidget *w G_GNUC_UNUSED, GdkFrameClock *f, gpointer u G_GNUC_UNUSED) {
    static gint64 last, sec;
    gint64 n = gdk_frame_clock_get_frame_time(f), s = now_ms() / 1000;
    if (S.page != P_STOP && n - last < 90000) return G_SOURCE_CONTINUE;
    last = n;
    refresh(s != sec);
    sec = s;
    return G_SOURCE_CONTINUE;
}
static gboolean on_slow(gpointer u G_GNUC_UNUSED) { refresh(TRUE); return G_SOURCE_CONTINUE; }
static void pace(void) {
    static guint frame;
    gboolean fast = S.win && ((S.page == P_STOP && S.sw_start) || (S.page == P_TIMERS && S.timers->len));
    if (fast && !frame) frame = gtk_widget_add_tick_callback(S.stack, on_frame, NULL, NULL);
    if (!fast && frame) { if (S.win) gtk_widget_remove_tick_callback(S.stack, frame); frame = 0; }
    gboolean slow = S.win && S.page == P_WORLD;
    if (slow && !S.tick) S.tick = g_timeout_add_seconds(1, on_slow, NULL);
    if (!slow && S.tick) { g_source_remove(S.tick); S.tick = 0; }
}
static gboolean rebuild_now(gpointer u G_GNUC_UNUSED) {
    if (!S.win) return G_SOURCE_REMOVE;
    g_ptr_array_set_size(S.live, 0);
    build_world(); build_alarms(); build_laps(); sw_buttons(); build_timers();
    pace();
    refresh(TRUE);
    return G_SOURCE_REMOVE;
}
/* Later: the button whose signal is being handled is itself rebuilt */
static void rebuild(void) { if (S.win) g_idle_add(rebuild_now, NULL); }
static void show_page(int p) {
    static const char *id[] = {"w", "a", "s", "t"};
    S.page = p;
    gtk_stack_set_visible_child_name(GTK_STACK(S.stack), id[p]);
    show_back();
    gtk_widget_set_sensitive(S.add, p != P_STOP);
    pace();
    refresh(TRUE);
    if (p == P_TIMERS && S.edit && S.f_time) gtk_widget_grab_focus(S.f_time);
}
static void on_page(GtkToggleButton *b, gpointer u G_GNUC_UNUSED) { if (gtk_toggle_button_get_active(b)) show_page(GPOINTER_TO_INT(g_object_get_data(G_OBJECT(b), "idx"))); }
static void timer_new(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    S.sel = 0;
    S.edit = TRUE;
    rebuild_now(NULL);
    gtk_widget_grab_focus(S.f_time);
}
static void timer_preset(GtkWidget *b G_GNUC_UNUSED, gpointer u) { timer_start(GPOINTER_TO_INT(u) * 60, "", S.f_sound); }
static void on_add(GtkWidget *b, gpointer u G_GNUC_UNUSED) {
    if (S.page == P_WORLD) city_sheet();
    if (S.page == P_ALARMS) alarm_sheet(NULL);
    if (S.page == P_TIMERS) {
        GtkWidget *m;
        static const int pre[] = {1, 3, 5, 10, 15, 30, 45, 60, 120};
        if (!b) { timer_new(NULL, NULL); return; }
        m = mac_menu(S.add);
        mac_menu_add(m, MT("Custom Timer", "Собственный таймер", "Власний таймер"), FALSE, G_CALLBACK(timer_new), NULL);
        mac_menu_sep(m);
        gtk_box_append(GTK_BOX(gtk_popover_get_child(GTK_POPOVER(m))), mac_label(MT("Presets", "Наборы настроек", "Набори параметрів"), "ck-menu-head", 0));
        for (guint i = 0; i < G_N_ELEMENTS(pre); i++) { char *w = words(pre[i] * 60); mac_menu_add(m, w, FALSE, G_CALLBACK(timer_preset), GINT_TO_POINTER(pre[i])); g_free(w); }
        gtk_popover_set_position(GTK_POPOVER(m), GTK_POS_BOTTOM);
        gtk_popover_popup(GTK_POPOVER(m));
    }
}
static gboolean on_key(GtkEventControllerKey *k G_GNUC_UNUSED, guint key, guint code G_GNUC_UNUSED, GdkModifierType st, gpointer u G_GNUC_UNUSED) {
    gboolean cmd = st & (GDK_CONTROL_MASK | GDK_SUPER_MASK);
    if (cmd && key >= GDK_KEY_1 && key <= GDK_KEY_4) {
        GtkWidget *t = gtk_widget_get_first_child(S.seg);
        for (guint i = GDK_KEY_1; i < key; i++) t = gtk_widget_get_next_sibling(t);
        gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(t), TRUE);
    } else if (cmd && key == GDK_KEY_n) on_add(NULL, NULL);
    else if (cmd && (key == GDK_KEY_w || key == GDK_KEY_q)) gtk_window_close(GTK_WINDOW(S.win));
    else if ((key == GDK_KEY_Return || key == GDK_KEY_KP_Enter) && S.page == P_TIMERS && S.f_time && gtk_widget_is_sensitive(g_object_get_data(G_OBJECT(S.right), "start"))) on_start(NULL, NULL);
    else return FALSE;
    return TRUE;
}
static void on_gone(GtkWidget *w G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    S.win = NULL;
    S.f_time = S.f_label = S.t_big = S.ring_sheet = NULL;
    pace();
}

static const char *CSS =
    "window.ck-win { font-feature-settings: 'tnum'; font-size: 11.5px; }\n"
    ".ck-win .ck-add { min-width: 32px; min-height: 32px; margin: 0; }\n"
    ".ck-win .ck-map { margin: 0; }\n"
    ".ck-win .ck-flow { padding: 14px 14px 16px; }\n"
    ".ck-win flowboxchild { padding: 0; background: none; outline: none; }\n"
    ".ck-win .ck-card { border-radius: 13px; background-color: alpha(@window_fg_color, .09); padding: 19px 10px 14px; margin: 0; }\n"
    ".ck-win .ck-alarm { padding: 26px 16px 24px 23px; }\n"
    ".ck-win .ck-card-time { font-size: 39px; font-weight: 300; margin: -4px 0 0; }\n"
    ".ck-win .ck-card-label { font-size: 12.5px; font-weight: 500; }\n"
    ".ck-win .ck-small { font-size: 12.5px; color: alpha(@window_fg_color, .6); }\n"
    ".ck-win .ck-city { font-size: 12.5px; font-weight: 500; margin-top: 17px; }\n"
    ".ck-win button.ck-x { min-width: 15px; min-height: 15px; padding: 0; border: none; border-radius: 99px; box-shadow: 0 0 0 .5px alpha(@window_fg_color, .3); background-image: none;"
    " background-color: mix(@window_bg_color, @window_fg_color, .35); color: @window_bg_color; }\n"
    ".ck-win button.ck-x:hover { background-color: mix(@window_bg_color, @window_fg_color, .6); }\n"
    ".ck-win .ck-recent > button.ck-x { opacity: 0; margin: 6px 0 0 -2px; } .ck-win .ck-recent:hover > button.ck-x { opacity: 1; }\n"
    ".ck-win .ck-hover > button.ck-x { opacity: 0; margin: 9px 0 0 9px; } .ck-win .ck-hover:hover > button.ck-x, .ck-win .ck-hover > button.ck-x:focus-visible { opacity: 1; }\n"
    ".ck-win .ck-seg > button { min-width: 74px; padding: 0 9px; margin: 3px; font-size: 12.5px; box-shadow: -3.5px 0 0 -3px alpha(@window_fg_color, .16); }\n"
    ".ck-win .ck-seg > button:first-child, .ck-win .ck-seg > button:checked, .ck-win .ck-seg > button:checked + button { box-shadow: none; }\n"
    ".ck-win .ck-empty { color: alpha(@window_fg_color, .45); } .ck-win .ck-empty-title { font-size: 20px; font-weight: 700; margin-top: 12px; }\n"
    ".ck-win .ck-huge { font-size: 97px; font-weight: 200; margin: -4px 0 10px; }\n"
    ".ck-win .ck-run { font-size: 76px; font-weight: 200; margin: 4px 0; }\n"
    ".ck-win .ck-field { border-radius: 8px; outline: none; }\n"
    ".ck-win .ck-big { padding: 0; }\n"
    ".ck-win .ck-big label { font-size: 97px; font-weight: 200; margin: -18px 0; padding: 0 1px; }\n"
    ".ck-win .ck-mid label { font-size: 34px; font-weight: 300; padding: 0 3px; }\n"
    ".ck-win .ck-mid label.ck-colon { padding: 0; }\n"
    ".ck-win .ck-field label.act { background-color: alpha(@accent_bg_color, .85); color: @accent_fg_color; border-radius: 6px; }\n"
    ".ck-win .ck-units { padding: 0 0 18px; font-size: 12.5px; color: alpha(@window_fg_color, .6); }\n"
    ".ck-win .ck-end { color: alpha(@window_fg_color, .6); font-size: 13px; } .ck-win .ck-end > label { margin-left: 4px; }\n"
    ".ck-win .ck-ring { color: @accent_bg_color; }\n"
    ".ck-win .ck-lap-head { font-size: 11px; color: alpha(@window_fg_color, .35); padding: 0 0 8px; border-bottom: 1px solid alpha(@window_fg_color, .12); }\n"
    ".ck-win .ck-lap, .ck-win .ck-lap-best, .ck-win .ck-lap-worst { font-size: 12.5px; font-weight: 500; padding: 7px 0; border-bottom: 1px solid alpha(@window_fg_color, .12); } .ck-win .ck-lap-best { color: #30d158; } .ck-win .ck-lap-worst { color: #ff453a; }\n"
    ".ck-win .ck-bottom { padding: 14px 0 25px; }\n"
    "window.ck-win button.ck-pill { min-width: 116px; min-height: 24px; border-radius: 99px; margin: 0 9.5px; }\n"
    "window.ck-win button.ck-pill.green { background-color: #30d158; color: white; } window.ck-win button.ck-pill.red { background-color: #ff3b30; color: white; }\n"
    "window.ck-win button.ck-pill:disabled { background-color: alpha(@window_fg_color, .05); color: alpha(@window_fg_color, .3); }\n"
    ".ck-win .ck-head { font-size: 13px; font-weight: 700; padding: 18px 0 6px; border-bottom: 1px solid alpha(@window_fg_color, .1); } .ck-win .ck-list { padding: 6px 22px 20px; } .ck-menu-head { font-size: 11px; font-weight: 600; opacity: .55; padding: 3px 12px 3px 24px; }\n"
    ".ck-win .ck-trow { min-height: 62px; padding: 0; } .ck-win .ck-recent { border-bottom: 1px solid alpha(@window_fg_color, .1); }\n"
    ".ck-win .ck-trow.running { min-height: 78px; border-bottom: 1px solid alpha(@window_fg_color, .1); }\n"
    ".ck-win .ck-t-time { font-size: 40px; font-weight: 200; color: alpha(@window_fg_color, .7); margin: -4px 0 -3px; } .ck-win .running .ck-t-time { color: @window_fg_color; }\n"
    ".ck-win .ck-t-sub { font-size: 12.5px; color: alpha(@window_fg_color, .6); }\n"
    ".ck-win button.ck-round { min-width: 46px; min-height: 46px; padding: 0; border: none; border-radius: 99px; background-image: none; box-shadow: none; }\n"
    ".ck-win button.ck-round.start { background-color: alpha(#30d158, .2); color: #30d158; } .ck-win button.ck-round.start:hover { background-color: alpha(#30d158, .32); }\n"
    ".ck-win button.ck-round.run { background: none; color: @accent_bg_color; box-shadow: inset 0 0 0 2px @accent_bg_color; }\n"
    ".ck-win button.ck-pick { min-height: 23px; padding: 0 5px 0 11px; margin: 3px 0; border: none; border-radius: 6px; font-size: 12px; font-weight: 400; background-image: none; background-color: alpha(@window_fg_color, .1); box-shadow: none; }\n"
    ".ck-win entry.ck-entry { min-height: 22px; padding: 0 10px; border: none; border-radius: 5px; font-size: 12px; background-color: alpha(black, .16); outline: none; box-shadow: inset 0 0 0 .5px alpha(@window_fg_color, .1); }\n"
    ".ck-win entry.ck-entry:focus-within { box-shadow: 0 0 0 3px alpha(@accent_bg_color, .55); }\n"
    ".ck-win .ck-edit { padding: 26px 16px 16px; min-width: 404px; font-size: 12px; } .ck-win .ck-edit > grid { margin-top: 38px; }\n"
    ".ck-win button.ck-day { min-width: 23px; min-height: 23px; padding: 0; border: none; border-radius: 99px; font-size: 11px; font-weight: 600; background-image: none; background-color: alpha(@window_fg_color, .07); box-shadow: none; }\n"
    ".ck-win button.ck-day:checked { background-color: @accent_bg_color; color: @accent_fg_color; }\n"
    ".ck-win .ck-cities { padding: 16px; font-size: 13px; } .ck-win .ck-cities > * { margin-top: 10px; } .ck-win .ck-cities list { background: none; }\n"
    ".ck-win .ck-cities row { min-height: 26px; padding: 0 10px; border-radius: 6px; } .ck-win .ck-cities row:hover { background-color: @accent_bg_color; color: @accent_fg_color; }\n";

static void on_activate(GtkApplication *app, gpointer u G_GNUC_UNUSED) {
    if (S.background) { S.background = FALSE; return; }
    if (S.win) { gtk_window_present(GTK_WINDOW(S.win)); return; }
    static gboolean css;
    S.win = mac_window(app, MT("Clock", "Часы", "Годинник"), 980, 784, "ck-win");
    if (!css) mac_css(CSS);
    css = TRUE;
    gtk_widget_set_size_request(S.win, 800, 560);
    g_signal_connect(S.win, "destroy", G_CALLBACK(on_gone), NULL);
    GtkWidget *box = mac_vbox("ma-content"), *bar = gtk_center_box_new();
    gtk_widget_add_css_class(bar, "ma-bar");
    const char *tabs[] = {MT("World Clock", "Мировые часы", "Світовий час"), MT("Alarms", "Будильники", "Будильники"), MT("Stopwatch", "Секундомер", "Секундомір"), MT("Timers", "Таймеры", "Таймери")};
    S.seg = mac_segments(tabs, 4, S.page, G_CALLBACK(on_page), NULL);
    S.add = mac_tool(G_PLUS, MT("Add", "Добавить", "Додати"), G_CALLBACK(on_add), NULL);
    gtk_widget_add_css_class(S.add, "ck-add");
    GtkWidget *start = mac_hbox(NULL), *bk = mac_tool(G_CHEVLEFT, MT("Back", "Назад", "Назад"), G_CALLBACK(on_back), NULL);
    gtk_widget_add_css_class(bk, "ck-add");
    S.back = mac_capsule(bk, NULL);
    gtk_widget_set_margin_start(S.back, 12);
    gtk_box_append(GTK_BOX(start), mac_traffic()); gtk_box_append(GTK_BOX(start), S.back);
    gtk_center_box_set_start_widget(GTK_CENTER_BOX(bar), start);
    gtk_box_set_homogeneous(GTK_BOX(S.seg), TRUE);
    gtk_widget_add_css_class(S.seg, "ck-seg");
    gtk_center_box_set_center_widget(GTK_CENTER_BOX(bar), S.seg);
    gtk_center_box_set_end_widget(GTK_CENTER_BOX(bar), mac_capsule(S.add, NULL));
    gtk_box_append(GTK_BOX(box), mac_drag(bar));
    S.stack = gtk_stack_new();
    gtk_widget_set_vexpand(S.stack, TRUE);
    S.world = mac_vbox(NULL); S.alarms = mac_vbox(NULL);
    GtkWidget *sw = mac_vbox(NULL), *tm = mac_hbox(NULL), *bt = mac_hbox("ck-bottom"), *sc;
    gtk_box_append(GTK_BOX(sw), S.sw_label = mac_label("00:00,00", "ck-huge", .5));
    S.dial = gtk_drawing_area_new();
    gtk_widget_set_size_request(S.dial, 330, 330);
    gtk_widget_set_halign(S.dial, GTK_ALIGN_CENTER);
    gtk_widget_set_margin_top(S.dial, 14);
    gtk_widget_set_margin_bottom(S.dial, 18);
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(S.dial), draw_dial, NULL, NULL);
    gtk_box_append(GTK_BOX(sw), S.dial);
    gtk_widget_set_visible(S.dial, S.analog);
    gtk_widget_set_visible(S.sw_label, !S.analog);
    GtkGesture *rc = gtk_gesture_click_new();
    gtk_gesture_single_set_button(GTK_GESTURE_SINGLE(rc), GDK_BUTTON_SECONDARY);
    g_signal_connect(rc, "pressed", G_CALLBACK(sw_menu), NULL);
    gtk_widget_add_controller(sw, GTK_EVENT_CONTROLLER(rc));
    S.laps = gtk_grid_new();
    gtk_widget_set_halign(S.laps, GTK_ALIGN_CENTER);
    gtk_box_append(GTK_BOX(sw), scroll(S.laps));
    S.lap_btn = mac_button("", "ck-pill", G_CALLBACK(sw_lap), NULL);
    S.go_btn = mac_button("", "ck-pill", G_CALLBACK(sw_go), NULL);
    gtk_widget_set_halign(bt, GTK_ALIGN_CENTER);
    gtk_box_append(GTK_BOX(bt), S.lap_btn); gtk_box_append(GTK_BOX(bt), S.go_btn);
    gtk_box_append(GTK_BOX(sw), bt);
    S.recents = mac_vbox(NULL); S.right = mac_vbox(NULL);
    S.tpages = gtk_stack_new();
    gtk_widget_set_hexpand(S.tpages, TRUE);
    gtk_widget_add_css_class(S.recents, "ck-list");
    gtk_stack_add_named(GTK_STACK(S.tpages), sc = scroll(S.recents), "list");
    gtk_stack_add_named(GTK_STACK(S.tpages), S.right, "one");
    gtk_box_append(GTK_BOX(tm), S.tpages);
    gtk_stack_add_named(GTK_STACK(S.stack), S.world, "w"); gtk_stack_add_named(GTK_STACK(S.stack), S.alarms, "a");
    gtk_stack_add_named(GTK_STACK(S.stack), sw, "s"); gtk_stack_add_named(GTK_STACK(S.stack), tm, "t");
    gtk_box_append(GTK_BOX(box), S.stack);
    mac_window_content(S.win, box);
    GtkEventController *k = gtk_event_controller_key_new();
    g_signal_connect(k, "key-pressed", G_CALLBACK(on_key), NULL);
    gtk_widget_add_controller(S.win, k);
    S.sel = S.timers->len == 1 ? ((Timer *)S.timers->pdata[0])->id : 0;
    S.edit = !S.timers->len;
    rebuild_now(NULL);
    show_page(S.page);
    gtk_window_present(GTK_WINDOW(S.win));
}
static void on_startup(GtkApplication *app, gpointer u G_GNUC_UNUSED) {
    static const GActionEntry acts[] = {{"stop", on_act_stop, NULL, NULL, NULL, {0}}, {"snooze", on_act_snooze, "i", NULL, NULL, {0}}};
    S.app = app;
    S.live = g_ptr_array_new_with_free_func(g_free);
    S.page = P_WORLD;
    g_action_map_add_action_entries(G_ACTION_MAP(app), acts, G_N_ELEMENTS(acts), NULL);
    load();
    schedule();
}

int main(int argc, char **argv) {
    for (int i = 1; i < argc; i++) {
        if (!strcmp(argv[i], "--help") || !strcmp(argv[i], "-h")) { puts("Usage: mac-clock [--background]"); return 0; }
        if (!strcmp(argv[i], "--background")) S.background = TRUE;
    }
    AdwApplication *app = adw_application_new("org.macw1y.Clock", G_APPLICATION_DEFAULT_FLAGS);
    g_signal_connect(app, "startup", G_CALLBACK(on_startup), NULL);
    g_signal_connect(app, "activate", G_CALLBACK(on_activate), NULL);
    if (S.background && g_application_register(G_APPLICATION(app), NULL, NULL) && g_application_get_is_remote(G_APPLICATION(app))) { g_object_unref(app); return 0; }
    int rc = g_application_run(G_APPLICATION(app), 1, argv);
    g_object_unref(app);
    return rc;
}
