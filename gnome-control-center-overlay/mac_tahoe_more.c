/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Storage, Login Items, Focus and Startup Disk, as in System Settings of macOS Tahoe.
 * Included by mac_tahoe_panes.c. */
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <mntent.h>
#include <gio/gdesktopappinfo.h>

static GtkWidget *tahoe_tone(const char *icon, const char *tone, int size) {
    GtkWidget *im = tahoe_tile("system", size);
    gtk_image_set_from_icon_name(GTK_IMAGE(im), icon);
    gtk_widget_remove_css_class(im, "tahoe-tile-system");
    char *c = g_strdup_printf("tahoe-tone-%s", tone);
    gtk_widget_add_css_class(im, c);
    g_free(c);
    return im;
}
static GtkWidget *tahoe_value_row(AdwPreferencesGroup *g, GtkWidget *prefix, const char *title, const char *sub, GtkWidget **value) {
    GtkWidget *row = adw_action_row_new();
    adw_preferences_row_set_use_markup(ADW_PREFERENCES_ROW(row), FALSE);
    adw_preferences_row_set_title(ADW_PREFERENCES_ROW(row), title);
    if (sub) adw_action_row_set_subtitle(ADW_ACTION_ROW(row), sub);
    adw_action_row_set_subtitle_lines(ADW_ACTION_ROW(row), 1);
    adw_action_row_set_title_lines(ADW_ACTION_ROW(row), 1);
    if (prefix) adw_action_row_add_prefix(ADW_ACTION_ROW(row), prefix);
    if (value) {
        *value = gtk_label_new("");
        gtk_widget_add_css_class(*value, "dim-label");
        gtk_widget_add_css_class(*value, "numeric");
        adw_action_row_add_suffix(ADW_ACTION_ROW(row), *value);
    }
    adw_preferences_group_add(g, row);
    return row;
}
static GtkWidget *tahoe_icon_button(const char *icon, const char *tip, GCallback cb, gpointer d) {
    GtkWidget *b = gtk_button_new_from_icon_name(icon);
    gtk_widget_add_css_class(b, "flat"); gtk_widget_add_css_class(b, "circular");
    gtk_widget_set_valign(b, GTK_ALIGN_CENTER);
    gtk_widget_set_tooltip_text(b, tip);
    g_signal_connect(b, "clicked", cb, d);
    return b;
}
static void tahoe_reveal(const char *path) {
    GDBusConnection *c = g_bus_get_sync(G_BUS_TYPE_SESSION, NULL, NULL);
    char *uri = g_filename_to_uri(path, NULL, NULL);
    const char *u[] = { uri, NULL };
    if (c && uri) g_dbus_connection_call(c, "org.freedesktop.FileManager1", "/org/freedesktop/FileManager1", "org.freedesktop.FileManager1", "ShowItems", g_variant_new("(^ass)", u, ""), NULL, G_DBUS_CALL_FLAGS_NONE, -1, NULL, NULL, NULL);
    g_clear_object(&c);
    g_free(uri);
}
static void tahoe_reveal_cb(GtkWidget *w G_GNUC_UNUSED, gpointer path) { tahoe_reveal(path); }
static void tahoe_launch_id(GtkWidget *w G_GNUC_UNUSED, gpointer id) {
    GDesktopAppInfo *a = g_desktop_app_info_new(id);
    if (!a) return;
    GAppLaunchContext *c = G_APP_LAUNCH_CONTEXT(gdk_display_get_app_launch_context(gdk_display_get_default()));
    g_app_launch_context_unsetenv(c, "LD_PRELOAD");
    g_app_info_launch(G_APP_INFO(a), NULL, c, NULL);
    g_object_unref(c); g_object_unref(a);
}
static gboolean tahoe_has_app(const char *id) { GDesktopAppInfo *a = g_desktop_app_info_new(id); if (!a) return FALSE; g_object_unref(a); return TRUE; }

/* ----------------------------------------------------------------- Storage */

enum { ST_APPS, ST_DOCS, ST_MUSIC, ST_PHOTOS, ST_MOVIES, ST_TRASH, ST_SYSTEM, ST_DATA, ST_N };
typedef struct { char *path; guint64 size; } StItem;
typedef struct { guint64 total, used, size[ST_N]; GPtrArray *items[ST_N]; } StScan;
static const struct { const char *icon, *tone, *color, *ru, *en; } ST[ST_N] = {
    { "application-x-executable-symbolic", "red", "#ff5147", "Приложения", "Applications" },
    { "folder-documents-symbolic", "orange", "#ff9f0a", "Документы", "Documents" },
    { "folder-music-symbolic", "red", "#ff375f", "Музыка", "Music" },
    { "folder-pictures-symbolic", "orange", "#ffd60a", "Фото", "Photos" },
    { "folder-videos-symbolic", "blue", "#64d2ff", "Фильмы", "Movies" },
    { "user-trash-symbolic", "gray", "#30d158", "Корзина", "Trash" },
    { "computer-symbolic", "gray", "#8e8e93", "macOS", "macOS" },
    { "emblem-system-symbolic", "gray", "#636366", "Системные данные", "System Data" },
};
static struct { GtkWidget *bar, *head, *legend, *row[ST_N], *value[ST_N], *spin; StScan *scan; gboolean busy; } TS;

static void st_item_free(gpointer p) { StItem *i = p; g_free(i->path); g_free(i); }
static void st_scan_free(gpointer p) { StScan *s = p; for (int i = 0; i < ST_N; i++) g_ptr_array_unref(s->items[i]); g_free(s); }
static int st_by_size(gconstpointer a, gconstpointer b) { const StItem *x = *(StItem *const *)a, *y = *(StItem *const *)b; return (y->size > x->size) - (y->size < x->size); }
static void st_add(GPtrArray *a, const char *path, guint64 size) { StItem *i = g_new(StItem, 1); i->path = g_strdup(path); i->size = size; g_ptr_array_add(a, i); }
/* Space on the disk; a file with several names counts once. big: files over 50 MB go there */
static guint64 st_walk(const char *path, GHashTable *seen, GPtrArray *big, int deep) {
    struct stat st;
    if (deep > 60 || lstat(path, &st)) return 0;
    if (S_ISREG(st.st_mode) && st.st_nlink > 1) {
        gint64 k = (gint64)(st.st_ino ^ ((guint64)st.st_dev << 40));
        if (!g_hash_table_add(seen, g_memdup2(&k, sizeof k))) return 0;
    }
    guint64 size = (guint64)st.st_blocks * 512;
    if (S_ISREG(st.st_mode) && big && size > 50000000) st_add(big, path, size);
    if (!S_ISDIR(st.st_mode)) return size;
    GDir *d = g_dir_open(path, 0, NULL);
    const char *n;
    while (d && (n = g_dir_read_name(d))) {
        char *p = g_build_filename(path, n, NULL);
        size += st_walk(p, seen, big, deep + 1);
        g_free(p);
    }
    if (d) g_dir_close(d);
    return size;
}
static void st_children(StScan *s, int cat, const char *dir, GHashTable *seen) {
    GDir *d = g_dir_open(dir, 0, NULL);
    const char *n;
    while (d && (n = g_dir_read_name(d))) {
        char *p = g_build_filename(dir, n, NULL);
        guint64 z = st_walk(p, seen, NULL, 0);
        s->size[cat] += z;
        if (z > 1000000) st_add(s->items[cat], p, z);
        g_free(p);
    }
    if (d) g_dir_close(d);
}
static void st_thread(GTask *t, gpointer o G_GNUC_UNUSED, gpointer d G_GNUC_UNUSED, GCancellable *c G_GNUC_UNUSED) {
    StScan *s = g_new0(StScan, 1);
    for (int i = 0; i < ST_N; i++) s->items[i] = g_ptr_array_new_with_free_func(st_item_free);
    GHashTable *seen = g_hash_table_new_full(g_int64_hash, g_int64_equal, g_free, NULL);
    const char *home = g_get_home_dir();
    struct statvfs v;
    struct stat a, b;
    if (!statvfs("/", &v)) { s->total = (guint64)v.f_blocks * v.f_frsize; s->used = s->total - (guint64)v.f_bfree * v.f_frsize; }
    if (!stat("/", &a) && !stat(home, &b) && a.st_dev != b.st_dev && !statvfs(home, &v) && (guint64)v.f_blocks * v.f_frsize != s->total) { /* a disk of its own */
        s->total += (guint64)v.f_blocks * v.f_frsize; s->used += (guint64)(v.f_blocks - v.f_bfree) * v.f_frsize;
    }
    char *p;
#define IN_HOME(x) (p = g_build_filename(home, x, NULL))
    st_children(s, ST_APPS, "/opt", seen); st_children(s, ST_APPS, "/var/lib/flatpak/app", seen); st_children(s, ST_APPS, "/var/lib/flatpak/runtime", seen); st_children(s, ST_APPS, "/var/lib/snapd/snaps", seen);
    st_children(s, ST_APPS, IN_HOME(".local/share/flatpak/app"), seen); g_free(p);
    st_children(s, ST_APPS, IN_HOME(".local/share/Steam/steamapps/common"), seen); g_free(p);
    st_children(s, ST_APPS, IN_HOME(".var/app"), seen); g_free(p);
    const struct { int cat; GUserDirectory dir; } xdg[] = { { ST_MUSIC, G_USER_DIRECTORY_MUSIC }, { ST_PHOTOS, G_USER_DIRECTORY_PICTURES }, { ST_MOVIES, G_USER_DIRECTORY_VIDEOS } };
    for (guint i = 0; i < G_N_ELEMENTS(xdg); i++) {
        const char *x = g_get_user_special_dir(xdg[i].dir);
        if (x && strcmp(x, home)) st_children(s, xdg[i].cat, x, seen);
    }
    GDir *hd = g_dir_open(home, 0, NULL);
    const char *n;
    while (hd && (n = g_dir_read_name(hd))) { /* the rest of the home folder */
        if (*n == '.') continue;
        IN_HOME(n);
        gboolean own = FALSE;
        for (guint i = 0; i < G_N_ELEMENTS(xdg); i++) own |= !g_strcmp0(p, g_get_user_special_dir(xdg[i].dir));
        if (!own) s->size[ST_DOCS] += st_walk(p, seen, s->items[ST_DOCS], 0);
        g_free(p);
    }
    if (hd) g_dir_close(hd);
    st_children(s, ST_TRASH, IN_HOME(".local/share/Trash/files"), seen); g_free(p);
    st_children(s, ST_SYSTEM, "/usr", seen); s->size[ST_SYSTEM] += st_walk("/boot", seen, NULL, 0);
    guint64 sum = 0;
    for (int i = 0; i < ST_DATA; i++) sum += s->size[i];
    s->size[ST_DATA] = s->used > sum ? s->used - sum : 0;
    for (int i = 0; i < ST_N; i++) g_ptr_array_sort(s->items[i], st_by_size);
    g_hash_table_unref(seen);
    g_task_return_pointer(t, s, st_scan_free);
}
static void st_draw(GtkDrawingArea *a G_GNUC_UNUSED, cairo_t *cr, int w, int h, gpointer d G_GNUC_UNUSED) {
    tahoe_rounded(cr, 0, 0, w, h, 6);
    cairo_clip(cr);
    gboolean dark = tahoe_dark();
    cairo_set_source_rgba(cr, dark, dark, dark, .1);
    cairo_paint(cr);
    if (!TS.scan || !TS.scan->total) return;
    double x = 0;
    for (int i = 0; i < ST_N; i++) {
        double k = (double)TS.scan->size[i] / TS.scan->total * w;
        GdkRGBA c;
        if (k < .7) continue;
        gdk_rgba_parse(&c, ST[i].color);
        gdk_cairo_set_source_rgba(cr, &c);
        cairo_rectangle(cr, x, 0, MAX(k - 1, .7), h);
        cairo_fill(cr);
        x += k;
    }
}
static void st_refresh(void);
static void st_done(GObject *o G_GNUC_UNUSED, GAsyncResult *r, gpointer d G_GNUC_UNUSED) {
    StScan *s = g_task_propagate_pointer(G_TASK(r), NULL);
    TS.busy = FALSE;
    if (!s) return;
    if (TS.scan) st_scan_free(TS.scan);
    TS.scan = s;
    char *u = g_format_size(s->used), *t = g_format_size(s->total), *h = g_strdup_printf(T_("Занято %s из %s", "%s of %s used"), u, t);
    gtk_label_set_text(GTK_LABEL(TS.head), h);
    g_free(u); g_free(t); g_free(h);
    gtk_widget_set_visible(TS.spin, FALSE);
    for (GtkWidget *c; (c = gtk_widget_get_first_child(TS.legend));) gtk_box_remove(GTK_BOX(TS.legend), c);
    for (int i = 0; i < ST_N; i++) {
        u = g_format_size(s->size[i]);
        gtk_label_set_text(GTK_LABEL(TS.value[i]), u);
        g_free(u);
        if (s->size[i] < s->total / 80) continue;
        char *m = g_strdup_printf("<span color=\"%s\">●</span> %s", ST[i].color, T_(ST[i].ru, ST[i].en));
        GtkWidget *l = gtk_label_new(NULL);
        gtk_label_set_markup(GTK_LABEL(l), m);
        gtk_widget_add_css_class(l, "caption");
        gtk_box_append(GTK_BOX(TS.legend), l);
        g_free(m);
    }
    gtk_widget_queue_draw(TS.bar);
}
static void st_refresh(void) {
    if (TS.busy) return;
    TS.busy = TRUE;
    gtk_widget_set_visible(TS.spin, TRUE);
    GTask *t = g_task_new(NULL, NULL, st_done, NULL);
    g_task_run_in_thread(t, st_thread);
    g_object_unref(t);
}
static void st_trash(GtkWidget *b, gpointer path) {
    GFile *f = g_file_new_for_path(path);
    GError *e = NULL;
    if (g_file_trash(f, NULL, &e)) {
        GtkWidget *row = gtk_widget_get_ancestor(b, ADW_TYPE_ACTION_ROW);
        gtk_widget_set_sensitive(row, FALSE);
        adw_action_row_set_subtitle(ADW_ACTION_ROW(row), T_("Перемещено в Корзину", "Moved to Trash"));
        st_refresh();
    } else { gtk_widget_set_tooltip_text(b, e->message); gtk_widget_error_bell(b); g_error_free(e); }
    g_object_unref(f);
}
static void st_empty_thread(GTask *t, gpointer o G_GNUC_UNUSED, gpointer d G_GNUC_UNUSED, GCancellable *c G_GNUC_UNUSED) {
    GFile *r = g_file_new_for_uri("trash:///");
    GFileEnumerator *e = g_file_enumerate_children(r, "standard::name", G_FILE_QUERY_INFO_NOFOLLOW_SYMLINKS, NULL, NULL);
    GFileInfo *i;
    while (e && (i = g_file_enumerator_next_file(e, NULL, NULL))) {
        GFile *f = g_file_get_child(r, g_file_info_get_name(i));
        g_file_delete(f, NULL, NULL);
        g_object_unref(f); g_object_unref(i);
    }
    g_clear_object(&e);
    g_object_unref(r);
    g_task_return_boolean(t, TRUE);
}
static void st_emptied(GObject *o G_GNUC_UNUSED, GAsyncResult *r G_GNUC_UNUSED, gpointer d G_GNUC_UNUSED) { st_refresh(); }
static void st_empty_answer(AdwAlertDialog *d G_GNUC_UNUSED, const char *a, gpointer u G_GNUC_UNUSED) {
    if (g_strcmp0(a, "empty")) return;
    GTask *t = g_task_new(NULL, NULL, st_emptied, NULL);
    g_task_run_in_thread(t, st_empty_thread);
    g_object_unref(t);
}
static void st_empty(GtkWidget *b, gpointer u G_GNUC_UNUSED) {
    AdwDialog *d = adw_alert_dialog_new(T_("Очистить Корзину?", "Empty the Trash?"), T_("Объекты из Корзины будут удалены безвозвратно.", "The items in the Trash will be deleted permanently."));
    adw_alert_dialog_add_responses(ADW_ALERT_DIALOG(d), "cancel", T_("Отменить", "Cancel"), "empty", T_("Очистить Корзину", "Empty Trash"), NULL);
    adw_alert_dialog_set_response_appearance(ADW_ALERT_DIALOG(d), "empty", ADW_RESPONSE_DESTRUCTIVE);
    adw_alert_dialog_set_close_response(ADW_ALERT_DIALOG(d), "cancel");
    g_signal_connect(d, "response", G_CALLBACK(st_empty_answer), NULL);
    adw_dialog_present(d, b);
}
static void st_open(GtkWidget *w, gpointer cat) {
    int k = GPOINTER_TO_INT(cat);
    if (!TS.scan) return;
    const char *about[ST_N] = {
        T_("Приложения, установленные отдельно от системы, и их данные.", "Applications installed apart from the system, and their data."),
        T_("Большие файлы из папки пользователя: документы, загрузки и рабочий стол.", "Large files from your home folder: documents, downloads, and the desktop."),
        T_("Содержимое папки «Музыка».", "What the Music folder holds."), T_("Содержимое папки «Изображения».", "What the Pictures folder holds."), T_("Содержимое папки «Видео».", "What the Videos folder holds."),
        T_("Объекты в Корзине занимают место, пока Вы её не очистите.", "Items in the Trash take up space until you empty it."),
        T_("Файлы самой системы. Их нельзя удалить отсюда.", "Files of the system itself. They cannot be deleted here."),
        T_("Кэши, журналы, настройки приложений и другие служебные файлы.", "Caches, logs, application settings, and other service files.") };
    AdwPreferencesPage *page = ADW_PREFERENCES_PAGE(adw_preferences_page_new());
    AdwPreferencesGroup *g = tahoe_group(page, NULL);
    adw_preferences_group_set_description(g, about[k]);
    GPtrArray *a = TS.scan->items[k];
    if (k == ST_TRASH) {
        GtkWidget *b = tahoe_button(T_("Очистить Корзину…", "Empty Trash…"));
        gtk_widget_set_sensitive(b, a->len > 0);
        g_signal_connect(b, "clicked", G_CALLBACK(st_empty), NULL);
        adw_preferences_group_set_header_suffix(g, b);
    }
    if (a->len) g = tahoe_group(page, NULL);
    for (guint i = 0; i < a->len && i < 60; i++) {
        StItem *it = a->pdata[i];
        GtkWidget *v;
        char *n = g_path_get_basename(it->path), *dir = g_path_get_dirname(it->path), *z = g_format_size(it->size), *own = g_strdup(it->path), *nice = NULL;
        const char *home = g_get_home_dir();
        if (g_str_has_prefix(dir, home)) { nice = g_strconcat("~", dir + strlen(home), NULL); g_free(dir); dir = nice; }
        GtkWidget *row = tahoe_value_row(g, NULL, n, dir, &v);
        gtk_label_set_text(GTK_LABEL(v), z);
        g_object_set_data_full(G_OBJECT(row), "path", own, g_free);
        adw_action_row_add_suffix(ADW_ACTION_ROW(row), tahoe_icon_button("system-search-symbolic", T_("Показать в Finder", "Show in Finder"), G_CALLBACK(tahoe_reveal_cb), own));
        if (k >= ST_DOCS && k <= ST_MOVIES)
            adw_action_row_add_suffix(ADW_ACTION_ROW(row), tahoe_icon_button("user-trash-symbolic", T_("Переместить в Корзину", "Move to Trash"), G_CALLBACK(st_trash), own));
        g_free(n); g_free(dir); g_free(z);
    }
    tahoe_sheet(w, T_(ST[k].ru, ST[k].en), page, 560);
}
static void st_volumes(GtkWidget *w, gpointer d G_GNUC_UNUSED) {
    AdwPreferencesPage *page = ADW_PREFERENCES_PAGE(adw_preferences_page_new());
    AdwPreferencesGroup *g = tahoe_group(page, NULL);
    FILE *f = setmntent("/proc/self/mounts", "r");
    GHashTable *seen = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, NULL);
    for (struct mntent *m; f && (m = getmntent(f));) {
        const char *dev = m->mnt_fsname, *at = m->mnt_dir;
        struct statvfs v;
        if (!g_str_has_prefix(dev, "/dev/") || g_str_has_prefix(dev, "/dev/loop") || g_str_has_prefix(at, "/boot") || !g_hash_table_add(seen, g_strdup(dev)) || statvfs(at, &v) || !v.f_blocks) continue;
        guint64 total = (guint64)v.f_blocks * v.f_frsize, fre = (guint64)v.f_bavail * v.f_frsize;
        char *n = !strcmp(at, "/") ? g_strdup("Macintosh HD") : g_path_get_basename(at), *a = g_format_size(fre), *b = g_format_size(total), *t = g_strdup_printf(T_("Свободно %s из %s", "%s available of %s"), a, b), *p = g_strdup(at);
        GtkWidget *row = tahoe_value_row(g, tahoe_tone("drive-harddisk-symbolic", "gray", 26), n, t, NULL);
        g_object_set_data_full(G_OBJECT(row), "path", p, g_free);
        adw_action_row_add_suffix(ADW_ACTION_ROW(row), tahoe_icon_button("system-search-symbolic", T_("Показать в Finder", "Show in Finder"), G_CALLBACK(tahoe_reveal_cb), p));
        g_free(n); g_free(a); g_free(b); g_free(t);
    }
    if (f) endmntent(f);
    g_hash_table_unref(seen);
    tahoe_sheet(w, T_("Все тома", "All Volumes"), page, 460);
}
static GtkWidget *tahoe_build_storage(void) {
    AdwPreferencesPage *page = ADW_PREFERENCES_PAGE(adw_preferences_page_new());
    AdwPreferencesGroup *g = tahoe_group(page, NULL);
    GtkWidget *box = gtk_box_new(GTK_ORIENTATION_VERTICAL, 8), *top = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8), *t = tahoe_text("Macintosh HD", "tahoe-card-title");
    gtk_widget_add_css_class(box, "card"); gtk_widget_add_css_class(box, "tahoe-header-card");
    gtk_widget_set_hexpand(t, TRUE);
    TS.head = tahoe_text(T_("Подсчёт…", "Calculating…"), "tahoe-card-text");
    TS.spin = gtk_spinner_new();
    gtk_spinner_start(GTK_SPINNER(TS.spin));
    gtk_widget_set_size_request(TS.spin, 14, 14);
    gtk_box_append(GTK_BOX(top), t); gtk_box_append(GTK_BOX(top), TS.spin); gtk_box_append(GTK_BOX(top), TS.head);
    TS.bar = gtk_drawing_area_new();
    gtk_widget_set_size_request(TS.bar, -1, 22);
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(TS.bar), st_draw, NULL, NULL);
    TS.legend = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 12);
    gtk_box_append(GTK_BOX(box), top); gtk_box_append(GTK_BOX(box), TS.bar); gtk_box_append(GTK_BOX(box), TS.legend);
    adw_preferences_group_add(g, box);
    GtkWidget *bar = tahoe_button_bar(page), *all = tahoe_button(T_("Все тома…", "All Volumes…"));
    g_signal_connect(all, "clicked", G_CALLBACK(st_volumes), NULL);
    gtk_box_append(GTK_BOX(bar), all);

    GSettings *p = tahoe_settings("org.gnome.desktop.privacy");
    g = tahoe_group(page, T_("Рекомендации", "Recommendations"));
    tahoe_switch(g, T_("Автоматически очищать Корзину через 30 дней", "Empty Trash automatically after 30 days"), p, "remove-old-trash-files");
    tahoe_switch(g, T_("Автоматически удалять старые временные файлы", "Delete old temporary files automatically"), p, "remove-old-temp-files");
    g = tahoe_group(page, NULL);
    for (int i = 0; i < ST_N; i++) {
        TS.row[i] = tahoe_value_row(g, tahoe_tone(ST[i].icon, ST[i].tone, 20), T_(ST[i].ru, ST[i].en), NULL, &TS.value[i]);
        gtk_label_set_text(GTK_LABEL(TS.value[i]), "…");
        adw_action_row_add_suffix(ADW_ACTION_ROW(TS.row[i]), tahoe_icon_button("help-about-symbolic", T_("Подробнее", "Details"), G_CALLBACK(st_open), GINT_TO_POINTER(i)));
    }
    if (tahoe_has_app("org.gnome.baobab.desktop")) {
        bar = tahoe_button_bar(page);
        all = tahoe_button(T_("Анализ папок…", "Analyse Folders…"));
        g_signal_connect(all, "clicked", G_CALLBACK(tahoe_launch_id), "org.gnome.baobab.desktop");
        gtk_box_append(GTK_BOX(bar), all);
    }
    st_refresh();
    return tahoe_page_finish(page, "storage");
}

/* ------------------------------------------------------------- Login Items */

static GtkWidget *tahoe_login_group, *tahoe_login_page;
static GList *tahoe_login_rows;
static char *login_dir(void) { return g_build_filename(g_get_user_config_dir(), "autostart", NULL); }
static GKeyFile *login_load(const char *path) {
    GKeyFile *k = g_key_file_new();
    if (g_key_file_load_from_file(k, path, G_KEY_FILE_KEEP_COMMENTS | G_KEY_FILE_KEEP_TRANSLATIONS, NULL)) return k;
    g_key_file_unref(k);
    return NULL;
}
static gboolean login_key(GKeyFile *k, const char *key, gboolean def) { GError *e = NULL; gboolean v = g_key_file_get_boolean(k, "Desktop Entry", key, &e); if (e) { g_error_free(e); return def; } return v; }
static gboolean login_on(GKeyFile *k) { return !login_key(k, "Hidden", FALSE) && login_key(k, "X-GNOME-Autostart-enabled", TRUE); }
static void login_fill(void);
static void login_remove(GtkWidget *b, gpointer path) {
    GFile *f = g_file_new_for_path(path);
    if (g_file_trash(f, NULL, NULL)) { login_fill(); } else gtk_widget_error_bell(b);
    g_object_unref(f);
}
static void login_toggle(GObject *row, GParamSpec *p G_GNUC_UNUSED, gpointer d G_GNUC_UNUSED) {
    const char *path = g_object_get_data(row, "path");
    char *dir = login_dir(), *name = g_path_get_basename(path), *own = g_build_filename(dir, name, NULL);
    gboolean on = adw_switch_row_get_active(ADW_SWITCH_ROW(row));
    GKeyFile *k = login_load(g_file_test(own, G_FILE_TEST_EXISTS) ? own : path);
    if (k) {
        g_mkdir_with_parents(dir, 0755);
        if (on) g_key_file_remove_key(k, "Desktop Entry", "Hidden", NULL); /* an own copy that hides the system's one */
        else g_key_file_set_boolean(k, "Desktop Entry", "Hidden", TRUE);
        if (on || g_key_file_has_key(k, "Desktop Entry", "X-GNOME-Autostart-enabled", NULL)) g_key_file_set_boolean(k, "Desktop Entry", "X-GNOME-Autostart-enabled", on);
        g_key_file_save_to_file(k, own, NULL);
        g_key_file_unref(k);
    }
    g_free(dir); g_free(name); g_free(own);
}
static GtkWidget *login_icon(GKeyFile *k) {
    char *n = g_key_file_get_locale_string(k, "Desktop Entry", "Icon", NULL, NULL);
    GtkWidget *i = gtk_image_new_from_icon_name("application-x-executable");
    if (n && *n == '/') gtk_image_set_from_file(GTK_IMAGE(i), n);
    else if (n && gtk_icon_theme_has_icon(gtk_icon_theme_get_for_display(gdk_display_get_default()), n)) gtk_image_set_from_icon_name(GTK_IMAGE(i), n);
    gtk_image_set_pixel_size(GTK_IMAGE(i), 24);
    g_free(n);
    return i;
}
static void login_pick(GtkWidget *row, gpointer d) {
    GAppInfo *a = g_object_get_data(G_OBJECT(row), "app");
    const char *from = g_desktop_app_info_get_filename(G_DESKTOP_APP_INFO(a));
    char *dir = login_dir(), *own = g_build_filename(dir, g_app_info_get_id(a), NULL);
    GKeyFile *k = from ? login_load(from) : NULL;
    if (k) {
        g_mkdir_with_parents(dir, 0755);
        g_key_file_remove_key(k, "Desktop Entry", "DBusActivatable", NULL);
        g_key_file_remove_key(k, "Desktop Entry", "Hidden", NULL);
        g_key_file_set_boolean(k, "Desktop Entry", "X-GNOME-Autostart-enabled", TRUE);
        g_key_file_save_to_file(k, own, NULL);
        g_key_file_unref(k);
    }
    g_free(dir); g_free(own);
    adw_dialog_close(ADW_DIALOG(d));
    login_fill();
}
static int login_by_name(gconstpointer a, gconstpointer b) { return g_utf8_collate(g_app_info_get_display_name((GAppInfo *)a), g_app_info_get_display_name((GAppInfo *)b)); }
static void login_add(GtkWidget *b, gpointer u G_GNUC_UNUSED) {
    AdwPreferencesPage *page = ADW_PREFERENCES_PAGE(adw_preferences_page_new());
    AdwPreferencesGroup *g = tahoe_group(page, NULL);
    GtkWidget *d = tahoe_sheet(b, T_("Открывать при входе", "Open at Login"), page, 420);
    adw_dialog_set_content_height(ADW_DIALOG(d), 520);
    GList *all = g_list_sort(g_app_info_get_all(), login_by_name);
    for (GList *l = all; l; l = l->next) {
        if (!G_IS_DESKTOP_APP_INFO(l->data) || !g_app_info_should_show(l->data)) continue;
        GtkWidget *im = gtk_image_new();
        GIcon *ic = g_app_info_get_icon(l->data);
        if (ic) gtk_image_set_from_gicon(GTK_IMAGE(im), ic);
        gtk_image_set_pixel_size(GTK_IMAGE(im), 24);
        GtkWidget *row = tahoe_value_row(g, im, g_app_info_get_display_name(l->data), NULL, NULL);
        gtk_list_box_row_set_activatable(GTK_LIST_BOX_ROW(row), TRUE);
        g_object_set_data_full(G_OBJECT(row), "app", g_object_ref(l->data), g_object_unref);
        g_signal_connect(row, "activated", G_CALLBACK(login_pick), d);
    }
    g_list_free_full(all, g_object_unref);
}
static void login_fill(void) {
    AdwPreferencesGroup *g = ADW_PREFERENCES_GROUP(tahoe_login_group);
    for (GList *l = tahoe_login_rows; l; l = l->next) adw_preferences_group_remove(g, l->data);
    g_clear_pointer(&tahoe_login_rows, g_list_free);
    char *dir = login_dir();
    GDir *d = g_dir_open(dir, 0, NULL);
    const char *n;
    while (d && (n = g_dir_read_name(d))) {
        char *p = g_build_filename(dir, n, NULL), *sys = g_build_filename("/etc/xdg/autostart", n, NULL);
        GKeyFile *k = g_str_has_suffix(n, ".desktop") && !g_file_test(sys, G_FILE_TEST_EXISTS) ? login_load(p) : NULL;
        if (k && login_on(k)) {
            char *name = g_key_file_get_locale_string(k, "Desktop Entry", "Name", NULL, NULL), *own = g_strdup(p);
            GtkWidget *row = tahoe_value_row(g, login_icon(k), name ? name : n, NULL, NULL);
            g_object_set_data_full(G_OBJECT(row), "path", own, g_free);
            adw_action_row_add_suffix(ADW_ACTION_ROW(row), tahoe_icon_button("list-remove-symbolic", T_("Не открывать при входе", "Do not open at login"), G_CALLBACK(login_remove), own));
            tahoe_login_rows = g_list_prepend(tahoe_login_rows, row);
            g_free(name);
        }
        if (k) g_key_file_unref(k);
        g_free(p); g_free(sys);
    }
    if (d) g_dir_close(d);
    if (!tahoe_login_rows) {
        GtkWidget *row = tahoe_value_row(g, NULL, T_("Нет объектов", "No Items"), NULL, NULL);
        gtk_widget_set_sensitive(row, FALSE);
        tahoe_login_rows = g_list_prepend(NULL, row);
    }
    g_free(dir);
}
static GtkWidget *tahoe_build_login(void) {
    AdwPreferencesPage *page = ADW_PREFERENCES_PAGE(adw_preferences_page_new());
    AdwPreferencesGroup *g = tahoe_group(page, T_("Открывать при входе", "Open at Login"));
    adw_preferences_group_set_description(g, T_("Эти объекты откроются автоматически при входе в систему.", "These items will open automatically when you log in."));
    tahoe_login_group = GTK_WIDGET(g); tahoe_login_page = GTK_WIDGET(page);
    adw_preferences_group_set_header_suffix(g, tahoe_icon_button("list-add-symbolic", T_("Добавить", "Add"), G_CALLBACK(login_add), NULL));
    login_fill();
    g = tahoe_group(page, T_("Активность фоновых приложений", "App Background Activity"));
    adw_preferences_group_set_description(g, T_("Системные службы и приложения, которые запускаются при входе и работают в фоновом режиме.", "Services and applications that start at login and work in the background."));
    char *dir = login_dir();
    GDir *d = g_dir_open("/etc/xdg/autostart", 0, NULL);
    const char *n;
    int rows = 0;
    while (d && (n = g_dir_read_name(d))) {
        char *p = g_build_filename("/etc/xdg/autostart", n, NULL), *own = g_build_filename(dir, n, NULL);
        GKeyFile *k = g_str_has_suffix(n, ".desktop") ? login_load(p) : NULL, *o = g_file_test(own, G_FILE_TEST_EXISTS) ? login_load(own) : NULL;
        char **only = k ? g_key_file_get_string_list(k, "Desktop Entry", "OnlyShowIn", NULL, NULL) : NULL, **not = k ? g_key_file_get_string_list(k, "Desktop Entry", "NotShowIn", NULL, NULL) : NULL;
        /* what the session cannot live without is NoDisplay and stays out of here */
        if (k && !login_key(k, "NoDisplay", FALSE) && !login_key(k, "Hidden", FALSE) && (!only || g_strv_contains((const char *const *)only, "GNOME")) && !(not && g_strv_contains((const char *const *)not, "GNOME"))) {
            char *name = g_key_file_get_locale_string(k, "Desktop Entry", "Name", NULL, NULL), *say = g_key_file_get_locale_string(k, "Desktop Entry", "Comment", NULL, NULL);
            GtkWidget *row = adw_switch_row_new();
            adw_preferences_row_set_use_markup(ADW_PREFERENCES_ROW(row), FALSE);
            adw_preferences_row_set_title(ADW_PREFERENCES_ROW(row), name ? name : n);
            if (say) adw_action_row_set_subtitle(ADW_ACTION_ROW(row), say);
            adw_action_row_add_prefix(ADW_ACTION_ROW(row), login_icon(k));
            adw_switch_row_set_active(ADW_SWITCH_ROW(row), login_on(o ? o : k));
            g_object_set_data_full(G_OBJECT(row), "path", g_strdup(p), g_free);
            g_signal_connect(row, "notify::active", G_CALLBACK(login_toggle), NULL);
            adw_preferences_group_add(g, row);
            g_free(name); g_free(say);
            rows++;
        }
        g_strfreev(only); g_strfreev(not);
        if (k) g_key_file_unref(k);
        if (o) g_key_file_unref(o);
        g_free(p); g_free(own);
    }
    if (d) g_dir_close(d);
    gtk_widget_set_visible(GTK_WIDGET(g), rows > 0);
    g_free(dir);
    g = tahoe_group(page, T_("Расширения", "Extensions"));
    tahoe_nav_row(g, "applications", T_("Приложения и их разрешения", "Applications and their permissions"));
    return tahoe_page_finish(page, "login");
}

/* ------------------------------------------------------------ Startup Disk */

typedef struct { GtkWidget *check, *spin; char *num; } BootPick;
static void boot_done(GObject *o, GAsyncResult *r, gpointer row) {
    gboolean ok = g_subprocess_wait_check_finish(G_SUBPROCESS(o), r, NULL);
    adw_action_row_set_subtitle(ADW_ACTION_ROW(row), ok ? T_("Mac запустится с него при следующем включении", "Mac will start from it the next time") : T_("Не изменено", "Not changed"));
    g_object_unref(row);
}
static void boot_pick(GtkWidget *b, gpointer num) {
    GtkWidget *row = gtk_widget_get_ancestor(b, ADW_TYPE_ACTION_ROW);
    GSubprocess *p = g_subprocess_new(G_SUBPROCESS_FLAGS_STDOUT_SILENCE | G_SUBPROCESS_FLAGS_STDERR_SILENCE, NULL, "pkexec", "/usr/sbin/efibootmgr", "-n", num, NULL);
    if (p) g_subprocess_wait_check_async(p, NULL, boot_done, g_object_ref(row));
    g_clear_object(&p);
}
/* The model of the disk behind «HD(1,GPT,<partition>,…)» */
static char *boot_disk(const char *line) {
    const char *g = strstr(line, "GPT,");
    if (!g) return NULL;
    char *id = g_strndup(g + 4, strcspn(g + 4, ",")), *link = g_build_filename("/dev/disk/by-partuuid", id, NULL), *dev = realpath(link, NULL), *model = NULL;
    if (dev) {
        char *n = g_path_get_basename(dev), *blk = g_strdup_printf("/sys/class/block/%s", n), *real = realpath(blk, NULL), *up = real ? g_path_get_dirname(real) : NULL, *f = up ? g_build_filename(up, "device/model", NULL) : NULL;
        if (f && g_file_get_contents(f, &model, NULL, NULL)) g_strstrip(model);
        g_free(n); g_free(blk); free(real); g_free(up); g_free(f);
    }
    g_free(id); g_free(link); free(dev);
    return model;
}
static char *boot_list(void) {
    char *out = NULL;
    const char *argv[] = { "efibootmgr", NULL };
    if (!g_file_test("/sys/firmware/efi", G_FILE_TEST_IS_DIR)) return NULL;
    if (!g_spawn_sync(NULL, (char **)argv, NULL, G_SPAWN_SEARCH_PATH | G_SPAWN_STDERR_TO_DEV_NULL, NULL, NULL, &out, NULL, NULL, NULL)) return NULL;
    return out;
}
static void tahoe_startup_disk(GtkWidget *w, gpointer d G_GNUC_UNUSED) {
    char *out = boot_list();
    if (!out) return;
    AdwPreferencesPage *page = ADW_PREFERENCES_PAGE(adw_preferences_page_new());
    AdwPreferencesGroup *g = tahoe_group(page, NULL);
    adw_preferences_group_set_description(g, T_("Выберите систему, с которой компьютер запустится в следующий раз. Потребуется пароль администратора.", "Select the system your computer starts from the next time. An administrator password is needed."));
    char **l = g_strsplit(out, "\n", -1), cur[8] = "", next[8] = "";
    for (int i = 0; l[i]; i++) { if (g_str_has_prefix(l[i], "BootCurrent: ")) g_strlcpy(cur, l[i] + 13, 5); if (g_str_has_prefix(l[i], "BootNext: ")) g_strlcpy(next, l[i] + 10, 5); }
    for (int i = 0; l[i]; i++) {
        if (!g_str_has_prefix(l[i], "Boot") || strlen(l[i]) < 11 || l[i][8] != '*' || !strstr(l[i], "\tHD(")) continue; /* systems on disks, not the firmware's own entries */
        char *num = g_strndup(l[i] + 4, 4), *name = g_strndup(l[i] + 10, strcspn(l[i] + 10, "\t"));
        gboolean now = !strcmp(num, cur), nx = !strcmp(num, next);
        GtkWidget *row = tahoe_value_row(g, tahoe_tone("drive-harddisk-symbolic", "gray", 26), name, NULL, NULL);
        const char *state = nx ? T_("Mac запустится с него при следующем включении", "Mac will start from it the next time") : now ? T_("Текущая система", "The current system") : NULL;
        char *model = boot_disk(l[i]), *sub = g_strjoin(model && state ? " · " : "", model ? model : "", state ? state : "", NULL);
        adw_action_row_set_subtitle(ADW_ACTION_ROW(row), sub);
        g_free(model); g_free(sub);
        GtkWidget *b = tahoe_button(T_("Выбрать", "Select"));
        g_object_set_data_full(G_OBJECT(row), "num", num, g_free);
        g_signal_connect(b, "clicked", G_CALLBACK(boot_pick), num);
        adw_action_row_add_suffix(ADW_ACTION_ROW(row), b);
        g_free(name);
    }
    g_strfreev(l); g_free(out);
    tahoe_sheet(w, T_("Загрузочный диск", "Startup Disk"), page, 500);
}
static void tahoe_act_row(AdwPreferencesGroup *g, GtkWidget *tile, const char *title, GCallback cb, gpointer d) {
    GtkWidget *row = tahoe_value_row(g, tile, title, NULL, NULL), *go = gtk_image_new_from_icon_name("go-next-symbolic");
    gtk_widget_add_css_class(go, "tahoe-chevron");
    adw_action_row_add_suffix(ADW_ACTION_ROW(row), go);
    gtk_list_box_row_set_activatable(GTK_LIST_BOX_ROW(row), TRUE);
    gtk_widget_add_css_class(row, "tahoe-nav");
    g_signal_connect(row, "activated", cb, d);
}
static void tahoe_general_extra(AdwPreferencesGroup *g) {
    struct { const char *icon, *tone, *title; GCallback cb; gpointer d; gboolean on; } a[] = {
        { "tahoe-password-symbolic", "gray", T_("Автозаполнение и пароли", "AutoFill & Passwords"), G_CALLBACK(tahoe_launch_id), "org.gnome.seahorse.Application.desktop", tahoe_has_app("org.gnome.seahorse.Application.desktop") },
        { "drive-harddisk-symbolic", "gray", T_("Загрузочный диск", "Startup Disk"), G_CALLBACK(tahoe_startup_disk), NULL, g_file_test("/sys/firmware/efi", G_FILE_TEST_IS_DIR) && g_file_test("/usr/sbin/efibootmgr", G_FILE_TEST_IS_EXECUTABLE) },
        { "document-open-recent-symbolic", "green", "Time Machine", G_CALLBACK(tahoe_launch_id), "org.macw1y.TimeMachine.desktop", tahoe_has_app("org.macw1y.TimeMachine.desktop") } };
    for (guint i = 0; i < G_N_ELEMENTS(a); i++) {
        if (!a[i].on) continue;
        tahoe_act_row(g, tahoe_tone(a[i].icon, a[i].tone, 20), a[i].title, a[i].cb, a[i].d);
    }
}

/* ------------------------------------------------------------------- Focus */

static const struct { const char *id, *icon, *tone, *ru, *en; } FOCI[] = {
    { "dnd", "weather-clear-night-symbolic", "blue", "Не беспокоить", "Do Not Disturb" },
    { "personal", "avatar-default-symbolic", "blue", "Личное", "Personal" },
    { "work", "briefcase-symbolic", "blue", "Работа", "Work" },
    { "sleep", "night-light-symbolic", "black", "Сон", "Sleep" },
    { "games", "applications-games-symbolic", "green", "Игры", "Gaming" },
};
typedef struct { gboolean on; char *from, *to; int days; } FocusPlan;
static FocusPlan focus_get(GSettings *s, const char *id) {
    FocusPlan p = { FALSE, g_strdup(!strcmp(id, "sleep") ? "23:00" : "09:00"), g_strdup(!strcmp(id, "sleep") ? "07:00" : "18:00"), !strcmp(id, "work") ? 1 : 0 };
    GVariant *v = g_settings_get_value(s, "focus-schedule");
    GVariantIter i;
    const char *k, *a, *b;
    gboolean on;
    int days;
    g_variant_iter_init(&i, v);
    while (g_variant_iter_next(&i, "{&s(b&s&si)}", &k, &on, &a, &b, &days)) if (!strcmp(k, id)) { g_free(p.from); g_free(p.to); p = (FocusPlan){ on, g_strdup(a), g_strdup(b), days }; }
    g_variant_unref(v);
    return p;
}
static void focus_put(GSettings *s, const char *id, FocusPlan *p) {
    GVariant *v = g_settings_get_value(s, "focus-schedule");
    GVariantBuilder b;
    GVariantIter i;
    const char *k;
    GVariant *e;
    g_variant_builder_init(&b, G_VARIANT_TYPE("a{s(bssi)}"));
    g_variant_iter_init(&i, v);
    while (g_variant_iter_next(&i, "{&s@(bssi)}", &k, &e)) { if (strcmp(k, id)) g_variant_builder_add(&b, "{s@(bssi)}", k, e); g_variant_unref(e); }
    g_variant_builder_add(&b, "{s(bssi)}", id, p->on, p->from, p->to, p->days);
    g_settings_set_value(s, "focus-schedule", g_variant_builder_end(&b));
    g_variant_unref(v);
}
static void focus_edit(GObject *o, GParamSpec *ps G_GNUC_UNUSED, gpointer what) {
    const char *id = g_object_get_data(o, "focus");
    GSettings *s = tahoe_settings(TAHOE_SHELL);
    FocusPlan p = focus_get(s, id);
    int n = ADW_IS_COMBO_ROW(o) ? (int)adw_combo_row_get_selected(ADW_COMBO_ROW(o)) : 0;
    char *t = g_strdup_printf("%02d:%02d", n / 2, n % 2 * 30);
    switch (GPOINTER_TO_INT(what)) {
    case 0: g_settings_set_string(s, "focus-active", adw_switch_row_get_active(ADW_SWITCH_ROW(o)) ? id : ""); break;
    case 1: p.on = adw_expander_row_get_enable_expansion(ADW_EXPANDER_ROW(o)); break;
    case 2: g_free(p.from); p.from = g_strdup(t); break;
    case 3: g_free(p.to); p.to = g_strdup(t); break;
    case 4: p.days = n; break;
    }
    if (GPOINTER_TO_INT(what)) focus_put(s, id, &p);
    g_free(t); g_free(p.from); g_free(p.to);
}
static int focus_slot(const char *t) { int h = 0, m = 0; sscanf(t, "%d:%d", &h, &m); return CLAMP(h * 2 + m / 30, 0, 47); }
static void focus_sheet(GtkWidget *w, gpointer n) {
    int f = GPOINTER_TO_INT(n);
    GSettings *s = tahoe_settings(TAHOE_SHELL);
    FocusPlan p = focus_get(s, FOCI[f].id);
    AdwPreferencesPage *page = ADW_PREFERENCES_PAGE(adw_preferences_page_new());
    AdwPreferencesGroup *g = tahoe_group(page, NULL);
    adw_preferences_group_set_description(g, T_("Пока режим включён, баннеры уведомлений не появляются. Уведомления остаются в Центре уведомлений.", "While this Focus is on, notification banners stay away. Notifications are kept in Notification Center."));
    GtkWidget *row = adw_switch_row_new();
    char *act = g_settings_get_string(s, "focus-active");
    adw_preferences_row_set_title(ADW_PREFERENCES_ROW(row), T_(FOCI[f].ru, FOCI[f].en));
    adw_action_row_add_prefix(ADW_ACTION_ROW(row), tahoe_tone(FOCI[f].icon, FOCI[f].tone, 26));
    adw_switch_row_set_active(ADW_SWITCH_ROW(row), !strcmp(act, FOCI[f].id));
    g_free(act);
    g_object_set_data(G_OBJECT(row), "focus", (gpointer)FOCI[f].id);
    g_signal_connect(row, "notify::active", G_CALLBACK(focus_edit), GINT_TO_POINTER(0));
    adw_preferences_group_add(g, row);
    g = tahoe_group(page, T_("Расписание", "Set a Schedule"));
    GtkWidget *ex = adw_expander_row_new();
    adw_preferences_row_set_title(ADW_PREFERENCES_ROW(ex), T_("Включать автоматически", "Turn on automatically"));
    adw_expander_row_set_show_enable_switch(ADW_EXPANDER_ROW(ex), TRUE);
    adw_expander_row_set_enable_expansion(ADW_EXPANDER_ROW(ex), p.on);
    adw_expander_row_set_expanded(ADW_EXPANDER_ROW(ex), p.on);
    g_object_set_data(G_OBJECT(ex), "focus", (gpointer)FOCI[f].id);
    const char *names[] = { T_("С", "From"), T_("До", "To"), T_("Дни", "Days") }, *days[] = { T_("Каждый день", "Every day"), T_("По будням", "Weekdays"), T_("По выходным", "Weekends"), NULL };
    GtkStringList *times = gtk_string_list_new(NULL);
    for (int i = 0; i < 48; i++) { char t[8]; g_snprintf(t, sizeof t, "%02d:%02d", i / 2, i % 2 * 30); gtk_string_list_append(times, t); }
    for (int i = 0; i < 3; i++) {
        GtkWidget *c = adw_combo_row_new();
        adw_preferences_row_set_title(ADW_PREFERENCES_ROW(c), names[i]);
        tahoe_list_look(ADW_COMBO_ROW(c), NULL);
        adw_combo_row_set_model(ADW_COMBO_ROW(c), i < 2 ? G_LIST_MODEL(times) : G_LIST_MODEL(gtk_string_list_new(days)));
        adw_combo_row_set_selected(ADW_COMBO_ROW(c), i == 0 ? focus_slot(p.from) : i == 1 ? focus_slot(p.to) : CLAMP(p.days, 0, 2));
        g_object_set_data(G_OBJECT(c), "focus", (gpointer)FOCI[f].id);
        g_signal_connect(c, "notify::selected", G_CALLBACK(focus_edit), GINT_TO_POINTER(2 + i));
        adw_expander_row_add_row(ADW_EXPANDER_ROW(ex), c);
    }
    g_object_unref(times);
    g_signal_connect(ex, "notify::enable-expansion", G_CALLBACK(focus_edit), GINT_TO_POINTER(1));
    adw_preferences_group_add(g, ex);
    g_free(p.from); g_free(p.to);
    tahoe_sheet(w, T_(FOCI[f].ru, FOCI[f].en), page, 440);
}
static void focus_state(GSettings *s, const char *key G_GNUC_UNUSED, gpointer box) {
    GtkWidget **v = g_object_get_data(G_OBJECT(box), "values");
    char *act = g_settings_get_string(s, "focus-active");
    for (guint i = 0; i < G_N_ELEMENTS(FOCI); i++) {
        FocusPlan p = focus_get(s, FOCI[i].id);
        char *t = !strcmp(act, FOCI[i].id) ? g_strdup(T_("Включено", "On")) : p.on ? g_strdup_printf("%s–%s", p.from, p.to) : g_strdup("");
        gtk_label_set_text(GTK_LABEL(v[i]), t);
        g_free(t); g_free(p.from); g_free(p.to);
    }
    g_free(act);
}
/* FALSE: the shell extension is an older one and knows no modes */
static gboolean tahoe_focus_modes(AdwPreferencesPage *page) {
    GSettings *s = tahoe_settings(TAHOE_SHELL);
    GSettingsSchema *sc = NULL;
    if (!s) return FALSE;
    g_object_get(s, "settings-schema", &sc, NULL);
    gboolean ok = sc && g_settings_schema_has_key(sc, "focus-schedule");
    if (sc) g_settings_schema_unref(sc);
    if (!ok) return FALSE;
    AdwPreferencesGroup *g = tahoe_group(page, NULL);
    GtkWidget **v = g_new0(GtkWidget *, G_N_ELEMENTS(FOCI));
    for (guint i = 0; i < G_N_ELEMENTS(FOCI); i++) {
        GtkWidget *row = tahoe_value_row(g, tahoe_tone(FOCI[i].icon, FOCI[i].tone, 26), T_(FOCI[i].ru, FOCI[i].en), NULL, &v[i]), *go = gtk_image_new_from_icon_name("go-next-symbolic");
        gtk_widget_add_css_class(go, "tahoe-chevron");
        adw_action_row_add_suffix(ADW_ACTION_ROW(row), go);
        gtk_list_box_row_set_activatable(GTK_LIST_BOX_ROW(row), TRUE);
        g_signal_connect(row, "activated", G_CALLBACK(focus_sheet), GINT_TO_POINTER(i));
    }
    g_object_set_data_full(G_OBJECT(g), "values", v, g_free);
    g_signal_connect_object(s, "changed::focus-active", G_CALLBACK(focus_state), g, 0);
    g_signal_connect_object(s, "changed::focus-schedule", G_CALLBACK(focus_state), g, 0);
    focus_state(s, NULL, g);
    return TRUE;
}
