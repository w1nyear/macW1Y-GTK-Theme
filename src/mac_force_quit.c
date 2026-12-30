/* SPDX-License-Identifier: GPL-3.0-or-later */
/* mac-force-quit — Native C GTK4/Libadwaita Force Quit Applications window */

#include <adwaita.h>
#include <gio/gio.h>
#include <gtk/gtk.h>
#include <json-glib/json-glib.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
#include "mac_i18n.h"

static const char *APP_CSS =
    "window.mac-force-quit-win,\n"
    "window.mac-force-quit-win.background,\n"
    "window.mac-force-quit-win > box {\n"
    "    border-radius: 12px;\n"
    "    background-color: @window_bg_color;\n"
    "    background-image: none;\n"
    "}\n"
    "window.mac-force-quit-win headerbar {\n"
    "    min-height: 40px;\n"
    "    padding-left: 12px;\n"
    "    padding-right: 12px;\n"
    "    background-color: @headerbar_bg_color;\n"
    "    background-image: none;\n"
    "    border-bottom: 1px solid alpha(currentColor, 0.12);\n"
    "    border-top-left-radius: 12px;\n"
    "    border-top-right-radius: 12px;\n"
    "}\n"
    ".mac-fq-title { font-weight: 700; font-size: 13px; }\n"
    ".mac-fq-subtitle { font-size: 12.5px; opacity: 0.85; }\n"
    ".mac-fq-list-frame {\n"
    "    border: 1px solid alpha(currentColor, 0.18);\n"
    "    border-radius: 8px;\n"
    "    background-color: @view_bg_color;\n"
    "}\n"
    ".mac-fq-list { background-color: transparent; }\n"
    "window.mac-force-quit-win .mac-fq-list row {\n"
    "    padding: 6px 10px;\n"
    "    border-radius: 5px;\n"
    "    margin: 2px 4px;\n"
    "    background-color: transparent;\n"
    "}\n"
    "window.mac-force-quit-win .mac-fq-list row:selected,\n"
    "window.mac-force-quit-win .mac-fq-list row:selected:focus-visible {\n"
    "    background-color: @accent_bg_color;\n"
    "    background: @accent_bg_color;\n"
    "    color: @accent_fg_color;\n"
    "}\n"
    "window.mac-force-quit-win .mac-fq-list row:selected label { color: @accent_fg_color; }\n"
    ".mac-fq-row-name { font-size: 13px; font-weight: 500; }\n"
    ".mac-fq-row-hung { font-size: 11.5px; opacity: 0.78; }\n"
    ".mac-fq-hint { font-size: 11.5px; opacity: 0.72; }\n"
    "window.mac-force-quit-win button.mac-fq-btn {\n"
    "    background-color: @accent_bg_color;\n"
    "    background: @accent_bg_color;\n"
    "    color: @accent_fg_color;\n"
    "    font-weight: 600;\n"
    "    font-size: 13px;\n"
    "    padding: 6px 16px;\n"
    "    border-radius: 9999px;\n"
    "    border: none;\n"
    "    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.18);\n"
    "}\n"
    "window.mac-force-quit-win button.mac-fq-btn:hover { filter: brightness(1.08); }\n"
    "window.mac-force-quit-win button.mac-fq-btn:disabled {\n"
    "    background-color: alpha(currentColor, 0.14);\n"
    "    background: alpha(currentColor, 0.14);\n"
    "    color: alpha(currentColor, 0.42);\n"
    "    box-shadow: none;\n"
    "}\n";

typedef struct {
    char *app_id;
    char *name;
    char *icon_name;
    GArray *pids;
    gboolean not_responding;
} AppEntry;

typedef struct {
    GtkWidget *window;
    GtkWidget *listbox;
    GtkWidget *fq_btn;
    GPtrArray *apps;
    char *selected_id;
    GArray *selected_pids;
    guint timer_id;
} ForceQuitState;

static void app_entry_free(gpointer p) {
    AppEntry *e = (AppEntry *)p;
    if (!e) return;
    g_free(e->app_id);
    g_free(e->name);
    g_free(e->icon_name);
    if (e->pids) g_array_free(e->pids, TRUE);
    g_free(e);
}

static gboolean is_self_app(const char *app_id, const char *name, GArray *pids) {
    pid_t me = getpid();
    if (pids) {
        for (guint i = 0; i < pids->len; i++) {
            if ((pid_t)g_array_index(pids, int, i) == me) return TRUE;
        }
    }
    char *al = app_id ? g_ascii_strdown(app_id, -1) : g_strdup("");
    char *nl = name ? g_ascii_strdown(name, -1) : g_strdup("");
    gboolean match = (strstr(al, "forcequit") || strstr(al, "mac-force-quit") ||
                      strstr(nl, "forcequit") || strstr(nl, "mac-force-quit") ||
                      strstr(nl, "force quit applications"));
    g_free(al);
    g_free(nl);
    return match;
}

static gint cmp_app_entries(gconstpointer a, gconstpointer b) {
    const AppEntry *ea = *(const AppEntry *const *)a;
    const AppEntry *eb = *(const AppEntry *const *)b;
    return g_ascii_strcasecmp(ea->name ? ea->name : "", eb->name ? eb->name : "");
}

static GPtrArray *query_apps_dbus(void) {
    GDBusConnection *bus = g_bus_get_sync(G_BUS_TYPE_SESSION, NULL, NULL);
    if (!bus) return NULL;
    GVariant *res = g_dbus_connection_call_sync(
        bus, "org.macw1y.WindowManager", "/org/macw1y/WindowManager",
        "org.macw1y.WindowManager", "ListRunningApps",
        NULL, G_VARIANT_TYPE("(s)"), G_DBUS_CALL_FLAGS_NONE, 1000, NULL, NULL
    );
    g_object_unref(bus);
    if (!res) return NULL;

    const char *json_str = NULL;
    g_variant_get(res, "(&s)", &json_str);
    JsonParser *parser = json_parser_new();
    GPtrArray *out = NULL;
    if (json_str && json_parser_load_from_data(parser, json_str, -1, NULL)) {
        JsonNode *root = json_parser_get_root(parser);
        if (root && JSON_NODE_HOLDS_ARRAY(root)) {
            JsonArray *arr = json_node_get_array(root);
            out = g_ptr_array_new_with_free_func(app_entry_free);
            guint len = json_array_get_length(arr);
            for (guint i = 0; i < len; i++) {
                JsonObject *obj = json_array_get_object_element(arr, i);
                if (!obj) continue;
                const char *aid = json_object_has_member(obj, "app_id") ? json_object_get_string_member(obj, "app_id") : "";
                const char *nm = json_object_has_member(obj, "name") ? json_object_get_string_member(obj, "name") : aid;
                const char *ic = json_object_has_member(obj, "icon_name") ? json_object_get_string_member(obj, "icon_name") : "application-x-executable";
                gboolean hung = json_object_has_member(obj, "not_responding") ? json_object_get_boolean_member(obj, "not_responding") : FALSE;
                GArray *pids = g_array_new(FALSE, FALSE, sizeof(int));
                if (json_object_has_member(obj, "pids")) {
                    JsonArray *pa = json_object_get_array_member(obj, "pids");
                    if (pa) {
                        for (guint j = 0; j < json_array_get_length(pa); j++) {
                            int pid = (int)json_array_get_int_element(pa, j);
                            if (pid > 0) g_array_append_val(pids, pid);
                        }
                    }
                }
                if (is_self_app(aid, nm, pids)) {
                    g_array_free(pids, TRUE);
                    continue;
                }
                AppEntry *e = g_new0(AppEntry, 1);
                e->app_id = g_strdup(aid);
                e->name = g_strdup(nm);
                e->icon_name = g_strdup(ic);
                e->pids = pids;
                e->not_responding = hung;
                g_ptr_array_add(out, e);
            }
        }
    }
    g_object_unref(parser);
    g_variant_unref(res);
    return out;
}

static GPtrArray *query_apps_fallback(void) {
    GPtrArray *out = g_ptr_array_new_with_free_func(app_entry_free);
    GHashTable *by_exe = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, g_object_unref);
    GList *all = g_app_info_get_all();
    for (GList *l = all; l != NULL; l = l->next) {
        GAppInfo *ai = G_APP_INFO(l->data);
        if (!g_app_info_should_show(ai)) continue;
        const char *exe = g_app_info_get_executable(ai);
        if (!exe || !*exe) continue;
        char *base = g_path_get_basename(exe);
        char *low = g_ascii_strdown(base, -1);
        g_free(base);
        if (!g_hash_table_contains(by_exe, low)) {
            g_hash_table_insert(by_exe, g_strdup(low), g_object_ref(ai));
        }
        if (strlen(low) > 15) {
            char *trunc = g_strndup(low, 15);
            if (!g_hash_table_contains(by_exe, trunc)) {
                g_hash_table_insert(by_exe, trunc, g_object_ref(ai));
            } else {
                g_free(trunc);
            }
        }
        g_free(low);
    }
    g_list_free_full(all, g_object_unref);

    GHashTable *found = g_hash_table_new(g_str_hash, g_str_equal);
    uid_t my_uid = getuid();
    pid_t my_pid = getpid();
    GDir *proc = g_dir_open("/proc", 0, NULL);
    if (proc) {
        const char *dent;
        while ((dent = g_dir_read_name(proc)) != NULL) {
            char *endp = NULL;
            long pid = strtol(dent, &endp, 10);
            if (!endp || *endp != '\0' || pid <= 0 || (pid_t)pid == my_pid) continue;
            char *pdir = g_build_filename("/proc", dent, NULL);
            struct stat st;
            if (stat(pdir, &st) != 0 || st.st_uid != my_uid) {
                g_free(pdir);
                continue;
            }
            char *comm_path = g_build_filename(pdir, "comm", NULL);
            char *comm = NULL;
            g_file_get_contents(comm_path, &comm, NULL, NULL);
            g_free(comm_path);
            GAppInfo *matched = NULL;
            if (comm) {
                g_strstrip(comm);
                char *clow = g_ascii_strdown(comm, -1);
                matched = g_hash_table_lookup(by_exe, clow);
                g_free(clow);
                g_free(comm);
            }
            if (!matched) {
                char *cmd_path = g_build_filename(pdir, "cmdline", NULL);
                char *buf = NULL;
                gsize len = 0;
                if (g_file_get_contents(cmd_path, &buf, &len, NULL) && buf && len > 0) {
                    char *b0 = g_path_get_basename(buf);
                    char *l0 = g_ascii_strdown(b0, -1);
                    matched = g_hash_table_lookup(by_exe, l0);
                    g_free(b0);
                    g_free(l0);
                    g_free(buf);
                }
                g_free(cmd_path);
            }
            g_free(pdir);
            if (!matched) continue;
            const char *id = g_app_info_get_id(matched);
            const char *nm = g_app_info_get_display_name(matched);
            if (!id) continue;
            AppEntry *e = g_hash_table_lookup(found, id);
            if (!e) {
                GArray *pids = g_array_new(FALSE, FALSE, sizeof(int));
                int pval = (int)pid;
                g_array_append_val(pids, pval);
                if (is_self_app(id, nm, pids)) {
                    g_array_free(pids, TRUE);
                    continue;
                }
                e = g_new0(AppEntry, 1);
                e->app_id = g_strdup(id);
                e->name = g_strdup(nm ? nm : id);
                GIcon *ic = g_app_info_get_icon(matched);
                e->icon_name = ic ? g_icon_to_string(ic) : g_strdup("application-x-executable");
                e->pids = pids;
                g_hash_table_insert(found, e->app_id, e);
                g_ptr_array_add(out, e);
            } else {
                int pval = (int)pid;
                g_array_append_val(e->pids, pval);
            }
        }
        g_dir_close(proc);
    }
    g_hash_table_destroy(found);
    g_hash_table_destroy(by_exe);
    return out;
}

static void refresh_apps(ForceQuitState *s);

static gboolean ensure_sigkill_cb(gpointer data) {
    GArray *pids = (GArray *)data;
    for (guint i = 0; i < pids->len; i++) {
        int pid = g_array_index(pids, int, i);
        if (pid > 0 && kill(pid, 0) == 0) {
            kill(pid, SIGKILL);
        }
    }
    g_array_free(pids, TRUE);
    return G_SOURCE_REMOVE;
}

static gboolean refresh_delayed_cb(gpointer data) {
    ForceQuitState *s = (ForceQuitState *)data;
    if (s && s->window && gtk_widget_get_visible(s->window)) {
        refresh_apps(s);
    }
    return G_SOURCE_REMOVE;
}

static void kill_selected(ForceQuitState *s) {
    if (!s || !s->selected_pids || s->selected_pids->len == 0) return;
    GArray *copy = g_array_new(FALSE, FALSE, sizeof(int));
    for (guint i = 0; i < s->selected_pids->len; i++) {
        int pid = g_array_index(s->selected_pids, int, i);
        if (pid > 0) {
            kill(pid, SIGTERM);
            g_array_append_val(copy, pid);
        }
    }
    g_timeout_add(350, ensure_sigkill_cb, copy);
    g_clear_pointer(&s->selected_id, g_free);
    g_clear_pointer(&s->selected_pids, g_array_unref);
    g_timeout_add(450, refresh_delayed_cb, s);
}

static void on_row_selected(GtkListBox *lb G_GNUC_UNUSED, GtkListBoxRow *row, gpointer user_data) {
    ForceQuitState *s = (ForceQuitState *)user_data;
    g_clear_pointer(&s->selected_id, g_free);
    if (s->selected_pids) {
        g_array_free(s->selected_pids, TRUE);
        s->selected_pids = NULL;
    }
    if (row) {
        AppEntry *e = (AppEntry *)g_object_get_data(G_OBJECT(row), "mac_fq_entry");
        if (e) {
            s->selected_id = g_strdup(e->app_id);
            s->selected_pids = g_array_new(FALSE, FALSE, sizeof(int));
            for (guint i = 0; i < e->pids->len; i++) {
                int pid = g_array_index(e->pids, int, i);
                g_array_append_val(s->selected_pids, pid);
            }
            gtk_widget_set_sensitive(s->fq_btn, TRUE);
            return;
        }
    }
    gtk_widget_set_sensitive(s->fq_btn, FALSE);
}

static void on_row_activated(GtkListBox *lb G_GNUC_UNUSED, GtkListBoxRow *row, gpointer user_data) {
    ForceQuitState *s = (ForceQuitState *)user_data;
    on_row_selected(lb, row, s);
    kill_selected(s);
}

static void on_fq_clicked(GtkButton *btn G_GNUC_UNUSED, gpointer user_data) {
    kill_selected((ForceQuitState *)user_data);
}

static gboolean on_key_pressed(GtkEventControllerKey *ctrl G_GNUC_UNUSED, guint keyval, guint keycode G_GNUC_UNUSED, GdkModifierType state G_GNUC_UNUSED, gpointer user_data) {
    ForceQuitState *s = (ForceQuitState *)user_data;
    if (keyval == GDK_KEY_Escape) {
        gtk_window_close(GTK_WINDOW(s->window));
        return TRUE;
    }
    if ((keyval == GDK_KEY_Return || keyval == GDK_KEY_KP_Enter) && s->selected_pids) {
        kill_selected(s);
        return TRUE;
    }
    return FALSE;
}

static void refresh_apps(ForceQuitState *s) {
    char *keep_id = g_strdup(s->selected_id);
    GPtrArray *apps = query_apps_dbus();
    if (!apps) apps = query_apps_fallback();
    g_ptr_array_sort(apps, cmp_app_entries);

    GtkListBoxRow *row;
    while ((row = gtk_list_box_get_row_at_index(GTK_LIST_BOX(s->listbox), 0)) != NULL) {
        gtk_list_box_remove(GTK_LIST_BOX(s->listbox), GTK_WIDGET(row));
    }

    if (s->apps) g_ptr_array_free(s->apps, TRUE);
    s->apps = apps;

    GtkListBoxRow *reselect = NULL;
    for (guint i = 0; i < apps->len; i++) {
        AppEntry *e = (AppEntry *)g_ptr_array_index(apps, i);
        GtkWidget *r = gtk_list_box_row_new();
        g_object_set_data(G_OBJECT(r), "mac_fq_entry", e);

        GtkWidget *hb = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 10);
        GtkWidget *img = NULL;
        if (e->icon_name && *e->icon_name) {
            GIcon *gi = g_icon_new_for_string(e->icon_name, NULL);
            if (gi) {
                img = gtk_image_new_from_gicon(gi);
                g_object_unref(gi);
            }
        }
        if (!img) img = gtk_image_new_from_icon_name("application-x-executable");
        gtk_image_set_pixel_size(GTK_IMAGE(img), 24);
        gtk_box_append(GTK_BOX(hb), img);

        GtkWidget *lbl = gtk_label_new(e->name);
        gtk_label_set_xalign(GTK_LABEL(lbl), 0.0f);
        gtk_widget_set_hexpand(lbl, TRUE);
        gtk_widget_add_css_class(lbl, "mac-fq-row-name");
        gtk_box_append(GTK_BOX(hb), lbl);

        if (e->not_responding) {
            char *ht = g_strdup_printf("(%s)", mac_tr("force_quit_not_responding", "Not Responding"));
            GtkWidget *hung = gtk_label_new(ht);
            gtk_widget_add_css_class(hung, "mac-fq-row-hung");
            gtk_box_append(GTK_BOX(hb), hung);
            g_free(ht);
        }
        gtk_list_box_row_set_child(GTK_LIST_BOX_ROW(r), hb);
        gtk_list_box_append(GTK_LIST_BOX(s->listbox), r);

        if (keep_id && g_strcmp0(e->app_id, keep_id) == 0) {
            reselect = GTK_LIST_BOX_ROW(r);
        }
    }
    g_free(keep_id);

    if (!reselect) reselect = gtk_list_box_get_row_at_index(GTK_LIST_BOX(s->listbox), 0);
    if (reselect) {
        gtk_list_box_select_row(GTK_LIST_BOX(s->listbox), reselect);
    } else {
        gtk_widget_set_sensitive(s->fq_btn, FALSE);
    }
}

static gboolean timer_refresh_cb(gpointer user_data) {
    ForceQuitState *s = (ForceQuitState *)user_data;
    if (!s->window || !gtk_widget_get_visible(s->window)) {
        s->timer_id = 0;
        return G_SOURCE_REMOVE;
    }
    refresh_apps(s);
    return G_SOURCE_CONTINUE;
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

    ForceQuitState *s = g_new0(ForceQuitState, 1);
    s->window = adw_application_window_new(app);
    gtk_window_set_title(GTK_WINDOW(s->window), mac_tr("force_quit_title", "Force Quit Applications"));
    gtk_window_set_default_size(GTK_WINDOW(s->window), 390, 420);
    gtk_widget_set_size_request(s->window, 390, 420);
    gtk_widget_add_css_class(s->window, "mac-force-quit-win");

    GtkWidget *root = gtk_box_new(GTK_ORIENTATION_VERTICAL, 0);
    adw_application_window_set_content(ADW_APPLICATION_WINDOW(s->window), root);

    GtkWidget *header = gtk_header_bar_new();
    gtk_header_bar_set_show_title_buttons(GTK_HEADER_BAR(header), TRUE);
    gtk_header_bar_set_decoration_layout(GTK_HEADER_BAR(header), "close,minimize,maximize:");
    GtkWidget *title_lbl = gtk_label_new(mac_tr("force_quit_title", "Force Quit Applications"));
    gtk_widget_add_css_class(title_lbl, "mac-fq-title");
    gtk_header_bar_set_title_widget(GTK_HEADER_BAR(header), title_lbl);
    gtk_box_append(GTK_BOX(root), header);

    GtkWidget *body = gtk_box_new(GTK_ORIENTATION_VERTICAL, 12);
    gtk_widget_set_margin_start(body, 20);
    gtk_widget_set_margin_end(body, 20);
    gtk_widget_set_margin_top(body, 14);
    gtk_widget_set_margin_bottom(body, 18);
    gtk_widget_set_vexpand(body, TRUE);
    gtk_box_append(GTK_BOX(root), body);

    GtkWidget *desc = gtk_label_new(mac_tr("force_quit_desc", "If an app doesn't respond for a while, select its name and click Force Quit."));
    gtk_label_set_wrap(GTK_LABEL(desc), TRUE);
    gtk_label_set_xalign(GTK_LABEL(desc), 0.0f);
    gtk_widget_add_css_class(desc, "mac-fq-subtitle");
    gtk_box_append(GTK_BOX(body), desc);

    GtkWidget *frame = gtk_box_new(GTK_ORIENTATION_VERTICAL, 0);
    gtk_widget_add_css_class(frame, "mac-fq-list-frame");
    gtk_widget_set_vexpand(frame, TRUE);
    gtk_box_append(GTK_BOX(body), frame);

    GtkWidget *scroll = gtk_scrolled_window_new();
    gtk_scrolled_window_set_policy(GTK_SCROLLED_WINDOW(scroll), GTK_POLICY_NEVER, GTK_POLICY_AUTOMATIC);
    gtk_widget_set_vexpand(scroll, TRUE);
    gtk_box_append(GTK_BOX(frame), scroll);

    s->listbox = gtk_list_box_new();
    gtk_list_box_set_selection_mode(GTK_LIST_BOX(s->listbox), GTK_SELECTION_SINGLE);
    gtk_widget_add_css_class(s->listbox, "mac-fq-list");
    g_signal_connect(s->listbox, "row-selected", G_CALLBACK(on_row_selected), s);
    g_signal_connect(s->listbox, "row-activated", G_CALLBACK(on_row_activated), s);
    gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(scroll), s->listbox);

    GtkWidget *footer = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 12);
    gtk_widget_set_valign(footer, GTK_ALIGN_CENTER);
    gtk_box_append(GTK_BOX(body), footer);

    GtkWidget *hint = gtk_label_new(mac_tr("force_quit_hint", "You can open this window by pressing\nSuper-Alt-Escape."));
    gtk_label_set_wrap(GTK_LABEL(hint), TRUE);
    gtk_label_set_xalign(GTK_LABEL(hint), 0.0f);
    gtk_widget_set_hexpand(hint, TRUE);
    gtk_widget_add_css_class(hint, "mac-fq-hint");
    gtk_box_append(GTK_BOX(footer), hint);

    s->fq_btn = gtk_button_new_with_label(mac_tr("force_quit_button", "Force Quit"));
    gtk_widget_add_css_class(s->fq_btn, "mac-fq-btn");
    gtk_widget_set_sensitive(s->fq_btn, FALSE);
    gtk_widget_set_valign(s->fq_btn, GTK_ALIGN_END);
    g_signal_connect(s->fq_btn, "clicked", G_CALLBACK(on_fq_clicked), s);
    gtk_box_append(GTK_BOX(footer), s->fq_btn);

    GtkEventController *key = gtk_event_controller_key_new();
    g_signal_connect(key, "key-pressed", G_CALLBACK(on_key_pressed), s);
    gtk_widget_add_controller(s->window, key);

    refresh_apps(s);
    s->timer_id = g_timeout_add_seconds(2, timer_refresh_cb, s);
    gtk_window_present(GTK_WINDOW(s->window));
}

int main(int argc, char **argv) {
    AdwApplication *app = adw_application_new("org.macw1y.ForceQuit", G_APPLICATION_DEFAULT_FLAGS);
    g_signal_connect(app, "activate", G_CALLBACK(on_activate), NULL);
    int rc = g_application_run(G_APPLICATION(app), argc, argv);
    g_object_unref(app);
    return rc;
}
