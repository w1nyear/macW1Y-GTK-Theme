/* SPDX-License-Identifier: GPL-3.0-or-later */
/* mac-time-machine — Native C GTK4/Libadwaita Time Machine UI & rsync backend */

#include <adwaita.h>
#include <cairo.h>
#include <gio/gio.h>
#include <gtk/gtk.h>
#include <json-glib/json-glib.h>
#include <math.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/statvfs.h>
#include <sys/wait.h>
#include <unistd.h>
#include "mac_i18n.h"

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

static const char *APP_CSS =
    "window.mac-tm-win,\n"
    "window.mac-tm-win.background,\n"
    "window.mac-tm-win > box {\n"
    "    border-radius: 14px;\n"
    "    background-color: @window_bg_color;\n"
    "    background-image: none;\n"
    "}\n"
    "window.mac-tm-win headerbar {\n"
    "    min-height: 44px;\n"
    "    background-color: @window_bg_color;\n"
    "    border-bottom: 1px solid alpha(currentColor, 0.10);\n"
    "}\n"
    ".mac-tm-sidebar {\n"
    "    background-color: alpha(currentColor, 0.045);\n"
    "    border-right: 1px solid alpha(currentColor, 0.10);\n"
    "    padding: 24px 18px;\n"
    "}\n"
    ".mac-tm-title { font-weight: 700; font-size: 14px; }\n"
    ".mac-tm-disk-name { font-weight: 700; font-size: 14px; }\n"
    ".mac-tm-muted { font-size: 12.5px; opacity: 0.72; }\n"
    ".mac-tm-search:focus-within { outline: 2px solid @accent_bg_color; }\n"
    "progressbar.mac-tm-bar trough { min-height: 7px; border-radius: 4px; }\n"
    "progressbar.mac-tm-bar progress { min-height: 7px; border-radius: 4px; background-color: @accent_bg_color; }\n"
    "button.mac-tm-btn {\n"
    "    border-radius: 7px;\n"
    "    padding: 5px 14px;\n"
    "    font-size: 12.5px;\n"
    "    font-weight: 500;\n"
    "    border: 1px solid alpha(currentColor, 0.16);\n"
    "}\n"
    "button.mac-tm-primary {\n"
    "    background-color: @accent_bg_color;\n"
    "    color: @accent_fg_color;\n"
    "    border-radius: 7px;\n"
    "    padding: 5px 14px;\n"
    "    font-size: 12.5px;\n"
    "    font-weight: 600;\n"
    "    border: none;\n"
    "}\n";

typedef struct {
    char *disk_path;
    gboolean auto_backup;
    gboolean show_menubar;
    char *last_backup;
    char **excludes;
    int n_excludes;
} TmConfig;

typedef struct {
    GtkWidget *window;
    GtkWidget *disk_name_lbl;
    GtkWidget *disk_avail_lbl;
    GtkWidget *progress;
    GtkWidget *cancel_btn;
    GtkWidget *status_lbl;
    GtkWidget *eta_lbl;
    GtkWidget *backup_now_btn;
    TmConfig cfg;
    volatile pid_t rsync_pid;
    volatile gint cancel_flag;
    volatile gint running;
} TmState;

static char *get_config_path(void) {
    return g_build_filename(g_get_user_config_dir(), "macw1y", "timemachine.json", NULL);
}

static void draw_tm_emblem(GtkDrawingArea *area G_GNUC_UNUSED, cairo_t *cr, int w, int h, gpointer user_data G_GNUC_UNUSED) {
    double cx = w * 0.5, cy = h * 0.5;
    double r = MIN(w, h) * 0.45;
    cairo_arc(cr, cx, cy, r, 0, 2.0 * M_PI);
    cairo_set_source_rgb(cr, 0.05, 0.36, 0.39);
    cairo_fill_preserve(cr);
    cairo_set_source_rgba(cr, 1.0, 1.0, 1.0, 0.25);
    cairo_set_line_width(cr, 1.5);
    cairo_stroke(cr);

    cairo_set_source_rgb(cr, 0.94, 0.98, 0.98);
    cairo_set_line_width(cr, MAX(3.0, r * 0.13));
    cairo_set_line_cap(cr, CAIRO_LINE_CAP_ROUND);
    cairo_arc(cr, cx, cy, r * 0.62, -M_PI * 0.65, M_PI * 0.95);
    cairo_stroke(cr);

    double ax = cx + r * 0.62 * cos(M_PI * 0.95);
    double ay = cy + r * 0.62 * sin(M_PI * 0.95);
    cairo_move_to(cr, ax - r * 0.14, ay - r * 0.10);
    cairo_line_to(cr, ax + r * 0.02, ay + r * 0.14);
    cairo_line_to(cr, ax + r * 0.18, ay - r * 0.06);
    cairo_close_path(cr);
    cairo_fill(cr);

    cairo_set_line_width(cr, MAX(2.5, r * 0.11));
    cairo_move_to(cr, cx, cy);
    cairo_line_to(cr, cx, cy - r * 0.38);
    cairo_move_to(cr, cx, cy);
    cairo_line_to(cr, cx + r * 0.26, cy + r * 0.16);
    cairo_stroke(cr);
}

static void load_config(TmConfig *c) {
    c->disk_path = g_strdup("");
    c->auto_backup = FALSE;
    c->show_menubar = TRUE;
    c->last_backup = g_strdup("");
    c->n_excludes = 4;
    c->excludes = g_new0(char *, 5);
    c->excludes[0] = g_strdup(".cache");
    c->excludes[1] = g_strdup("node_modules");
    c->excludes[2] = g_strdup(".local/share/Trash");
    c->excludes[3] = g_strdup("Downloads");

    char *path = get_config_path();
    JsonParser *p = json_parser_new();
    if (json_parser_load_from_file(p, path, NULL)) {
        JsonNode *root = json_parser_get_root(p);
        if (root && JSON_NODE_HOLDS_OBJECT(root)) {
            JsonObject *obj = json_node_get_object(root);
            if (json_object_has_member(obj, "disk_path")) {
                g_free(c->disk_path);
                c->disk_path = g_strdup(json_object_get_string_member(obj, "disk_path"));
            }
            if (json_object_has_member(obj, "auto_backup"))
                c->auto_backup = json_object_get_boolean_member(obj, "auto_backup");
            if (json_object_has_member(obj, "show_menubar"))
                c->show_menubar = json_object_get_boolean_member(obj, "show_menubar");
            if (json_object_has_member(obj, "last_backup")) {
                g_free(c->last_backup);
                c->last_backup = g_strdup(json_object_get_string_member(obj, "last_backup"));
            }
            if (json_object_has_member(obj, "excludes")) {
                JsonArray *arr = json_object_get_array_member(obj, "excludes");
                if (arr) {
                    g_strfreev(c->excludes);
                    c->n_excludes = (int)json_array_get_length(arr);
                    c->excludes = g_new0(char *, c->n_excludes + 1);
                    for (int i = 0; i < c->n_excludes; i++) {
                        c->excludes[i] = g_strdup(json_array_get_string_element(arr, (guint)i));
                    }
                }
            }
        }
    }
    g_object_unref(p);
    g_free(path);
}

static void save_config(const TmConfig *c) {
    char *path = get_config_path();
    char *dir = g_path_get_dirname(path);
    g_mkdir_with_parents(dir, 0755);
    g_free(dir);

    JsonBuilder *b = json_builder_new();
    json_builder_begin_object(b);
    json_builder_set_member_name(b, "disk_path");
    json_builder_add_string_value(b, c->disk_path ? c->disk_path : "");
    json_builder_set_member_name(b, "auto_backup");
    json_builder_add_boolean_value(b, c->auto_backup);
    json_builder_set_member_name(b, "show_menubar");
    json_builder_add_boolean_value(b, c->show_menubar);
    json_builder_set_member_name(b, "last_backup");
    json_builder_add_string_value(b, c->last_backup ? c->last_backup : "");
    json_builder_set_member_name(b, "excludes");
    json_builder_begin_array(b);
    for (int i = 0; i < c->n_excludes; i++) {
        json_builder_add_string_value(b, c->excludes[i]);
    }
    json_builder_end_array(b);
    json_builder_end_object(b);

    JsonGenerator *gen = json_generator_new();
    json_generator_set_pretty(gen, TRUE);
    JsonNode *root = json_builder_get_root(b);
    json_generator_set_root(gen, root);
    json_generator_to_file(gen, path, NULL);
    json_node_free(root);
    g_object_unref(gen);
    g_object_unref(b);
    g_free(path);
}

static void refresh_disk_ui(TmState *s) {
    gboolean running = g_atomic_int_get(&s->running);
    if (s->cfg.disk_path && *s->cfg.disk_path && g_file_test(s->cfg.disk_path, G_FILE_TEST_IS_DIR)) {
        char *bn = g_path_get_basename(s->cfg.disk_path);
        gtk_label_set_text(GTK_LABEL(s->disk_name_lbl), (bn && *bn) ? bn : "BACKUP");
        g_free(bn);
        struct statvfs vfs;
        if (statvfs(s->cfg.disk_path, &vfs) == 0) {
            double free_gb = ((double)vfs.f_bavail * (double)vfs.f_frsize) / (1024.0 * 1024.0 * 1024.0);
            char *av = g_strdup_printf("%.1f GB %s", free_gb, mac_tr("tm_available", "available"));
            gtk_label_set_text(GTK_LABEL(s->disk_avail_lbl), av);
            g_free(av);
        }
        gtk_widget_set_sensitive(s->backup_now_btn, !running);
    } else {
        gtk_label_set_text(GTK_LABEL(s->disk_name_lbl), mac_tr("tm_no_disk", "No Backup Disk Selected"));
        gtk_label_set_text(GTK_LABEL(s->disk_avail_lbl), mac_tr("tm_choose_disk_hint", "Click Select Disk... to choose a backup destination"));
        gtk_widget_set_sensitive(s->backup_now_btn, FALSE);
    }
    if (!running) {
        if (s->cfg.last_backup && *s->cfg.last_backup) {
            char *st = g_strdup_printf("%s: %s", mac_tr("tm_last_backup", "Latest Backup"), s->cfg.last_backup);
            gtk_label_set_text(GTK_LABEL(s->status_lbl), st);
            g_free(st);
        } else {
            gtk_label_set_text(GTK_LABEL(s->status_lbl), mac_tr("tm_never_backed_up", "Waiting for first backup"));
        }
        gtk_label_set_text(GTK_LABEL(s->eta_lbl), "");
    }
}

typedef struct {
    TmState *s;
    double frac;
    char *pct_text;
} ProgMsg;

static gboolean prog_idle_cb(gpointer data) {
    ProgMsg *m = (ProgMsg *)data;
    gtk_progress_bar_set_fraction(GTK_PROGRESS_BAR(m->s->progress), CLAMP(m->frac, 0.0, 1.0));
    char *txt = g_strdup_printf("%s %s", m->pct_text, mac_tr("tm_done", "done"));
    gtk_label_set_text(GTK_LABEL(m->s->status_lbl), txt);
    g_free(txt);
    g_free(m->pct_text);
    g_free(m);
    return G_SOURCE_REMOVE;
}

static gboolean finish_idle_cb(gpointer data) {
    TmState *s = (TmState *)data;
    g_atomic_int_set(&s->running, 0);
    gtk_widget_set_sensitive(s->cancel_btn, FALSE);
    gtk_progress_bar_set_fraction(GTK_PROGRESS_BAR(s->progress), g_atomic_int_get(&s->cancel_flag) ? 0.0 : 1.0);
    refresh_disk_ui(s);
    return G_SOURCE_REMOVE;
}

static gpointer backup_thread(gpointer data) {
    TmState *s = (TmState *)data;
    char *tm_dir = g_build_filename(s->cfg.disk_path, "Backups.macW1Y", NULL);
    g_mkdir_with_parents(tm_dir, 0755);

    GDateTime *now = g_date_time_new_now_local();
    char *stamp = g_date_time_format(now, "%Y-%m-%d-%H%M%S");
    char *target = g_build_filename(tm_dir, stamp, NULL);
    char *latest = g_build_filename(tm_dir, "Latest", NULL);
    g_free(stamp);
    g_date_time_unref(now);

    GPtrArray *argv = g_ptr_array_new_with_free_func(g_free);
    g_ptr_array_add(argv, g_strdup("rsync"));
    g_ptr_array_add(argv, g_strdup("-a"));
    g_ptr_array_add(argv, g_strdup("--info=progress2"));
    for (int i = 0; i < s->cfg.n_excludes; i++) {
        g_ptr_array_add(argv, g_strdup("--exclude"));
        g_ptr_array_add(argv, g_strdup(s->cfg.excludes[i]));
    }
    if (g_file_test(latest, G_FILE_TEST_EXISTS)) {
        char *resolved = g_canonicalize_filename(latest, NULL);
        g_ptr_array_add(argv, g_strdup("--link-dest"));
        g_ptr_array_add(argv, resolved);
    }
    g_ptr_array_add(argv, g_strdup_printf("%s/", g_get_home_dir()));
    g_ptr_array_add(argv, g_strdup(target));
    g_ptr_array_add(argv, NULL);

    GPid pid = 0;
    int out_fd = -1;
    if (g_spawn_async_with_pipes(NULL, (char **)argv->pdata, NULL,
                                 G_SPAWN_SEARCH_PATH | G_SPAWN_DO_NOT_REAP_CHILD | G_SPAWN_STDERR_TO_DEV_NULL,
                                 NULL, NULL, &pid, NULL, &out_fd, NULL, NULL)) {
        s->rsync_pid = pid;
        FILE *fp = fdopen(out_fd, "r");
        if (fp) {
            char line[512];
            while (fgets(line, sizeof(line), fp)) {
                char *pct = strchr(line, '%');
                if (pct && pct > line) {
                    char *start = pct;
                    while (start > line && g_ascii_isdigit(*(start - 1))) start--;
                    if (start < pct) {
                        int val = atoi(start);
                        ProgMsg *m = g_new0(ProgMsg, 1);
                        m->s = s;
                        m->frac = (double)val / 100.0;
                        m->pct_text = g_strdup_printf("%d%%", val);
                        g_idle_add(prog_idle_cb, m);
                    }
                }
            }
            fclose(fp);
        }
        int status = 0;
        waitpid(pid, &status, 0);
        s->rsync_pid = 0;
        if (WIFEXITED(status) && WEXITSTATUS(status) == 0 && !g_atomic_int_get(&s->cancel_flag)) {
            unlink(latest);
            if (symlink(target, latest) != 0) {
                /* ignore if destination filesystem does not support symlinks */
            }
            GDateTime *done_dt = g_date_time_new_now_local();
            g_free(s->cfg.last_backup);
            s->cfg.last_backup = g_date_time_format(done_dt, "%Y-%m-%d %H:%M");
            g_date_time_unref(done_dt);
            save_config(&s->cfg);
        }
    }

    g_ptr_array_free(argv, TRUE);
    g_free(latest);
    g_free(target);
    g_free(tm_dir);
    g_idle_add(finish_idle_cb, s);
    return NULL;
}

static void on_auto_toggled(GtkCheckButton *chk, gpointer user_data) {
    TmState *s = (TmState *)user_data;
    s->cfg.auto_backup = gtk_check_button_get_active(chk);
    save_config(&s->cfg);
}

static void on_menubar_toggled(GtkCheckButton *chk, gpointer user_data) {
    TmState *s = (TmState *)user_data;
    s->cfg.show_menubar = gtk_check_button_get_active(chk);
    save_config(&s->cfg);
}

static void on_disk_chosen(GObject *src, GAsyncResult *res, gpointer user_data) {
    TmState *s = (TmState *)user_data;
    GFile *gf = gtk_file_dialog_select_folder_finish(GTK_FILE_DIALOG(src), res, NULL);
    if (gf) {
        char *path = g_file_get_path(gf);
        if (path) {
            g_free(s->cfg.disk_path);
            s->cfg.disk_path = path;
            save_config(&s->cfg);
            refresh_disk_ui(s);
        }
        g_object_unref(gf);
    }
}

static void on_select_disk(GtkButton *b G_GNUC_UNUSED, gpointer user_data) {
    TmState *s = (TmState *)user_data;
    GtkFileDialog *dlg = gtk_file_dialog_new();
    gtk_file_dialog_set_title(dlg, mac_tr("tm_select_disk_title", "Select Backup Destination Folder"));
    gtk_file_dialog_select_folder(dlg, GTK_WINDOW(s->window), NULL, on_disk_chosen, s);
    g_object_unref(dlg);
}

static void on_options_clicked(GtkButton *b G_GNUC_UNUSED, gpointer user_data) {
    TmState *s = (TmState *)user_data;
    GString *body = g_string_new(mac_tr("tm_excludes_body", "Currently excluded folders:\n"));
    for (int i = 0; i < s->cfg.n_excludes; i++) {
        g_string_append_printf(body, "\xe2\x80\xa2 %s\n", s->cfg.excludes[i]);
    }
    AdwDialog *dlg = adw_alert_dialog_new(mac_tr("tm_options_title", "Time Machine Exclusions"), body->str);
    adw_alert_dialog_add_response(ADW_ALERT_DIALOG(dlg), "close", mac_tr("close", "Close"));
    adw_dialog_present(dlg, s->window);
    g_string_free(body, TRUE);
}

static void on_cancel_backup(GtkButton *b G_GNUC_UNUSED, gpointer user_data) {
    TmState *s = (TmState *)user_data;
    g_atomic_int_set(&s->cancel_flag, 1);
    if (s->rsync_pid > 0) kill(s->rsync_pid, SIGTERM);
}

static void on_backup_now(GtkButton *b G_GNUC_UNUSED, gpointer user_data) {
    TmState *s = (TmState *)user_data;
    if (g_atomic_int_get(&s->running)) return;
    if (!s->cfg.disk_path || !g_file_test(s->cfg.disk_path, G_FILE_TEST_IS_DIR)) return;
    g_atomic_int_set(&s->cancel_flag, 0);
    g_atomic_int_set(&s->running, 1);
    gtk_widget_set_sensitive(s->cancel_btn, TRUE);
    gtk_widget_set_sensitive(s->backup_now_btn, FALSE);
    gtk_label_set_text(GTK_LABEL(s->status_lbl), mac_tr("tm_preparing", "Preparing backup..."));
    GThread *th = g_thread_new("mac-tm-rsync", backup_thread, s);
    g_thread_unref(th);
}

static void on_grid_clicked(GtkButton *b G_GNUC_UNUSED, gpointer user_data G_GNUC_UNUSED) {
    char *cmd[] = { "gnome-control-center", NULL };
    g_spawn_async(NULL, cmd, NULL, G_SPAWN_SEARCH_PATH | G_SPAWN_STDOUT_TO_DEV_NULL | G_SPAWN_STDERR_TO_DEV_NULL, NULL, NULL, NULL, NULL);
}

static void on_activate(GtkApplication *app, gpointer user_data G_GNUC_UNUSED) {
    GtkWindow *existing = gtk_application_get_active_window(app);
    if (existing) {
        gtk_window_present(existing);
        return;
    }

    GtkCssProvider *prov = gtk_css_provider_new();
    gtk_css_provider_load_from_string(prov, APP_CSS);
    GdkDisplay *dpy = gdk_display_get_default();
    if (dpy) {
        gtk_style_context_add_provider_for_display(dpy, GTK_STYLE_PROVIDER(prov), GTK_STYLE_PROVIDER_PRIORITY_USER + 2);
    }
    g_object_unref(prov);

    TmState *s = g_new0(TmState, 1);
    load_config(&s->cfg);

    s->window = adw_application_window_new(app);
    gtk_window_set_title(GTK_WINDOW(s->window), mac_tr("tm_title", "Time Machine"));
    gtk_window_set_default_size(GTK_WINDOW(s->window), 720, 470);
    gtk_widget_set_size_request(s->window, 720, 470);
    gtk_widget_add_css_class(s->window, "mac-tm-win");

    GtkWidget *root = gtk_box_new(GTK_ORIENTATION_VERTICAL, 0);
    adw_application_window_set_content(ADW_APPLICATION_WINDOW(s->window), root);

    GtkWidget *header = gtk_header_bar_new();
    gtk_header_bar_set_show_title_buttons(GTK_HEADER_BAR(header), TRUE);
    gtk_header_bar_set_decoration_layout(GTK_HEADER_BAR(header), "close,minimize,maximize:");

    GtkWidget *nav = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 2);
    GtkWidget *back_b = gtk_button_new_from_icon_name("go-previous-symbolic");
    gtk_widget_add_css_class(back_b, "flat");
    gtk_widget_add_css_class(back_b, "circular");
    gtk_widget_set_sensitive(back_b, FALSE);
    GtkWidget *fwd_b = gtk_button_new_from_icon_name("go-next-symbolic");
    gtk_widget_add_css_class(fwd_b, "flat");
    gtk_widget_add_css_class(fwd_b, "circular");
    gtk_widget_set_sensitive(fwd_b, FALSE);
    GtkWidget *grid_b = gtk_button_new_from_icon_name("view-grid-symbolic");
    gtk_widget_add_css_class(grid_b, "flat");
    gtk_widget_add_css_class(grid_b, "circular");
    g_signal_connect(grid_b, "clicked", G_CALLBACK(on_grid_clicked), NULL);
    gtk_box_append(GTK_BOX(nav), back_b);
    gtk_box_append(GTK_BOX(nav), fwd_b);
    gtk_box_append(GTK_BOX(nav), grid_b);
    gtk_header_bar_pack_start(GTK_HEADER_BAR(header), nav);

    GtkWidget *tl = gtk_label_new(mac_tr("tm_title", "Time Machine"));
    gtk_widget_add_css_class(tl, "mac-tm-title");
    gtk_header_bar_set_title_widget(GTK_HEADER_BAR(header), tl);

    GtkWidget *search = gtk_search_entry_new();
    gtk_widget_add_css_class(search, "mac-tm-search");
    gtk_widget_set_size_request(search, 180, -1);
    gtk_header_bar_pack_end(GTK_HEADER_BAR(header), search);
    gtk_box_append(GTK_BOX(root), header);

    GtkWidget *cols = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
    gtk_widget_set_vexpand(cols, TRUE);
    gtk_box_append(GTK_BOX(root), cols);

    GtkWidget *sidebar = gtk_box_new(GTK_ORIENTATION_VERTICAL, 14);
    gtk_widget_add_css_class(sidebar, "mac-tm-sidebar");
    gtk_widget_set_size_request(sidebar, 215, -1);
    gtk_box_append(GTK_BOX(cols), sidebar);

    GtkWidget *emblem = gtk_drawing_area_new();
    gtk_drawing_area_set_content_width(GTK_DRAWING_AREA(emblem), 120);
    gtk_drawing_area_set_content_height(GTK_DRAWING_AREA(emblem), 120);
    gtk_widget_set_halign(emblem, GTK_ALIGN_CENTER);
    gtk_widget_set_margin_top(emblem, 18);
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(emblem), draw_tm_emblem, NULL, NULL);
    gtk_box_append(GTK_BOX(sidebar), emblem);

    GtkWidget *sname = gtk_label_new(mac_tr("tm_title", "Time Machine"));
    gtk_widget_add_css_class(sname, "mac-tm-title");
    gtk_widget_set_halign(sname, GTK_ALIGN_CENTER);
    gtk_box_append(GTK_BOX(sidebar), sname);

    GtkWidget *auto_chk = gtk_check_button_new_with_label(mac_tr("tm_auto_backup", "Back Up Automatically"));
    gtk_check_button_set_active(GTK_CHECK_BUTTON(auto_chk), s->cfg.auto_backup);
    gtk_widget_set_halign(auto_chk, GTK_ALIGN_CENTER);
    g_signal_connect(auto_chk, "toggled", G_CALLBACK(on_auto_toggled), s);
    gtk_box_append(GTK_BOX(sidebar), auto_chk);

    GtkWidget *right = gtk_box_new(GTK_ORIENTATION_VERTICAL, 16);
    gtk_widget_set_hexpand(right, TRUE);
    gtk_widget_set_margin_start(right, 28);
    gtk_widget_set_margin_end(right, 26);
    gtk_widget_set_margin_top(right, 26);
    gtk_widget_set_margin_bottom(right, 20);
    gtk_box_append(GTK_BOX(cols), right);

    GtkWidget *drow = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 20);
    gtk_box_append(GTK_BOX(right), drow);

    GtkWidget *dleft = gtk_box_new(GTK_ORIENTATION_VERTICAL, 10);
    gtk_widget_set_valign(dleft, GTK_ALIGN_START);
    gtk_box_append(GTK_BOX(drow), dleft);

    GtkWidget *dico = gtk_image_new_from_icon_name("drive-harddisk");
    gtk_image_set_pixel_size(GTK_IMAGE(dico), 64);
    gtk_box_append(GTK_BOX(dleft), dico);

    GtkWidget *sel_btn = gtk_button_new_with_label(mac_tr("tm_select_disk", "Select Disk..."));
    gtk_widget_add_css_class(sel_btn, "mac-tm-btn");
    g_signal_connect(sel_btn, "clicked", G_CALLBACK(on_select_disk), s);
    gtk_box_append(GTK_BOX(dleft), sel_btn);

    GtkWidget *dinfo = gtk_box_new(GTK_ORIENTATION_VERTICAL, 5);
    gtk_widget_set_hexpand(dinfo, TRUE);
    gtk_box_append(GTK_BOX(drow), dinfo);

    s->disk_name_lbl = gtk_label_new("");
    gtk_label_set_xalign(GTK_LABEL(s->disk_name_lbl), 0.0f);
    gtk_widget_add_css_class(s->disk_name_lbl, "mac-tm-disk-name");
    gtk_box_append(GTK_BOX(dinfo), s->disk_name_lbl);

    s->disk_avail_lbl = gtk_label_new("");
    gtk_label_set_xalign(GTK_LABEL(s->disk_avail_lbl), 0.0f);
    gtk_widget_add_css_class(s->disk_avail_lbl, "mac-tm-muted");
    gtk_box_append(GTK_BOX(dinfo), s->disk_avail_lbl);

    GtkWidget *bbox = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
    gtk_widget_set_margin_top(bbox, 4);
    gtk_box_append(GTK_BOX(dinfo), bbox);

    s->progress = gtk_progress_bar_new();
    gtk_widget_set_hexpand(s->progress, TRUE);
    gtk_widget_set_valign(s->progress, GTK_ALIGN_CENTER);
    gtk_widget_add_css_class(s->progress, "mac-tm-bar");
    gtk_box_append(GTK_BOX(bbox), s->progress);

    s->cancel_btn = gtk_button_new_from_icon_name("window-close-symbolic");
    gtk_widget_add_css_class(s->cancel_btn, "flat");
    gtk_widget_add_css_class(s->cancel_btn, "circular");
    gtk_widget_set_sensitive(s->cancel_btn, FALSE);
    g_signal_connect(s->cancel_btn, "clicked", G_CALLBACK(on_cancel_backup), s);
    gtk_box_append(GTK_BOX(bbox), s->cancel_btn);

    s->status_lbl = gtk_label_new("");
    gtk_label_set_xalign(GTK_LABEL(s->status_lbl), 0.0f);
    gtk_widget_add_css_class(s->status_lbl, "mac-tm-muted");
    gtk_box_append(GTK_BOX(dinfo), s->status_lbl);

    s->eta_lbl = gtk_label_new("");
    gtk_label_set_xalign(GTK_LABEL(s->eta_lbl), 0.0f);
    gtk_widget_add_css_class(s->eta_lbl, "mac-tm-muted");
    gtk_box_append(GTK_BOX(dinfo), s->eta_lbl);

    gtk_box_append(GTK_BOX(right), gtk_separator_new(GTK_ORIENTATION_HORIZONTAL));

    GtkWidget *policy = gtk_label_new(mac_tr(
        "tm_keeps_policy",
        "Time Machine keeps:\n"
        "\xe2\x80\xa2 Local snapshots as space permits\n"
        "\xe2\x80\xa2 Hourly backups for the past 24 hours\n"
        "\xe2\x80\xa2 Daily backups for the past month\n"
        "\xe2\x80\xa2 Weekly backups for all previous months\n\n"
        "The oldest backups are deleted when your disk becomes full."
    ));
    gtk_label_set_wrap(GTK_LABEL(policy), TRUE);
    gtk_label_set_xalign(GTK_LABEL(policy), 0.0f);
    gtk_widget_set_vexpand(policy, TRUE);
    gtk_widget_set_valign(policy, GTK_ALIGN_START);
    gtk_widget_add_css_class(policy, "mac-tm-muted");
    gtk_box_append(GTK_BOX(right), policy);

    GtkWidget *footer = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 10);
    gtk_box_append(GTK_BOX(right), footer);

    GtkWidget *mb_chk = gtk_check_button_new_with_label(mac_tr("tm_show_menubar", "Show Time Machine in menu bar"));
    gtk_check_button_set_active(GTK_CHECK_BUTTON(mb_chk), s->cfg.show_menubar);
    gtk_widget_set_hexpand(mb_chk, TRUE);
    g_signal_connect(mb_chk, "toggled", G_CALLBACK(on_menubar_toggled), s);
    gtk_box_append(GTK_BOX(footer), mb_chk);

    s->backup_now_btn = gtk_button_new_with_label(mac_tr("tm_backup_now", "Back Up Now"));
    gtk_widget_add_css_class(s->backup_now_btn, "mac-tm-primary");
    g_signal_connect(s->backup_now_btn, "clicked", G_CALLBACK(on_backup_now), s);
    gtk_box_append(GTK_BOX(footer), s->backup_now_btn);

    GtkWidget *opt_b = gtk_button_new_with_label(mac_tr("tm_options", "Options..."));
    gtk_widget_add_css_class(opt_b, "mac-tm-btn");
    g_signal_connect(opt_b, "clicked", G_CALLBACK(on_options_clicked), s);
    gtk_box_append(GTK_BOX(footer), opt_b);

    GtkWidget *help_b = gtk_button_new_with_label("?");
    gtk_widget_add_css_class(help_b, "mac-tm-btn");
    gtk_widget_add_css_class(help_b, "circular");
    gtk_box_append(GTK_BOX(footer), help_b);

    refresh_disk_ui(s);
    gtk_window_present(GTK_WINDOW(s->window));
}

int main(int argc, char **argv) {
    if (argc > 1 && (strcmp(argv[1], "--help") == 0 || strcmp(argv[1], "-h") == 0)) {
        printf("Usage: mac-time-machine\n");
        return 0;
    }
    AdwApplication *app = adw_application_new("org.macw1y.TimeMachine", G_APPLICATION_DEFAULT_FLAGS);
    g_signal_connect(app, "activate", G_CALLBACK(on_activate), NULL);
    int rc = g_application_run(G_APPLICATION(app), 0, NULL);
    g_object_unref(app);
    return rc;
}
