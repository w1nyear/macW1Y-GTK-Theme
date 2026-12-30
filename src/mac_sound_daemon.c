/* SPDX-License-Identifier: GPL-3.0-or-later */
/* mac-sound-daemon — Ultra-lightweight event-driven C daemon for macW1Y system sounds */

#include <gio/gio.h>
#include <glib-unix.h>
#include <glib.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    GMainLoop *loop;
    GSettings *settings;
    GFileMonitor *trash_mon;
    GFileMonitor *ss_mon;
    GDBusConnection *sys_bus;
    guint upower_sub_id;
    GHashTable *last_played;
    gboolean trash_had_items;
    gboolean has_battery_state;
    gboolean on_battery;
} SoundDaemon;

static char *get_trash_files_dir(void) {
    const char *data_home = g_get_user_data_dir();
    return g_build_filename(data_home, "Trash", "files", NULL);
}

static gboolean is_trash_nonempty(void) {
    char *dir = get_trash_files_dir();
    GDir *gdir = g_dir_open(dir, 0, NULL);
    g_free(dir);
    if (!gdir) return FALSE;
    const char *name = g_dir_read_name(gdir);
    g_dir_close(gdir);
    return name != NULL;
}

static gboolean sound_enabled(SoundDaemon *d) {
    if (!d->settings) return TRUE;
    return g_settings_get_boolean(d->settings, "event-sounds");
}

static void play_event(SoundDaemon *d, const char *event_id, gint64 debounce_us) {
    if (!sound_enabled(d)) return;
    gint64 now = g_get_monotonic_time();
    gint64 *prev = (gint64 *)g_hash_table_lookup(d->last_played, event_id);
    if (prev && (now - *prev) < debounce_us) return;

    gint64 *ts = g_new(gint64, 1);
    *ts = now;
    g_hash_table_insert(d->last_played, g_strdup(event_id), ts);

    const char *helper = "/usr/local/bin/mac-sound-play";
    if (g_file_test(helper, G_FILE_TEST_IS_EXECUTABLE)) {
        char *cmd[] = { (char *)helper, (char *)event_id, NULL };
        g_spawn_async(NULL, cmd, NULL, G_SPAWN_STDOUT_TO_DEV_NULL | G_SPAWN_STDERR_TO_DEV_NULL, NULL, NULL, NULL, NULL);
        return;
    }
    if (g_find_program_in_path("canberra-gtk-play")) {
        char *cmd[] = { "canberra-gtk-play", "-i", (char *)event_id, NULL };
        g_spawn_async(NULL, cmd, NULL, G_SPAWN_SEARCH_PATH | G_SPAWN_STDOUT_TO_DEV_NULL | G_SPAWN_STDERR_TO_DEV_NULL, NULL, NULL, NULL, NULL);
    }
}

static void on_trash_changed(GFileMonitor *mon G_GNUC_UNUSED,
                             GFile *file G_GNUC_UNUSED,
                             GFile *other G_GNUC_UNUSED,
                             GFileMonitorEvent ev,
                             gpointer user_data) {
    SoundDaemon *d = (SoundDaemon *)user_data;
    if (ev == G_FILE_MONITOR_EVENT_CREATED || ev == G_FILE_MONITOR_EVENT_MOVED_IN) {
        d->trash_had_items = TRUE;
    } else if (ev == G_FILE_MONITOR_EVENT_DELETED || ev == G_FILE_MONITOR_EVENT_MOVED_OUT) {
        gboolean nonempty = is_trash_nonempty();
        if (d->trash_had_items && !nonempty) {
            play_event(d, "trash-empty", 800000);
        }
        d->trash_had_items = nonempty;
    }
}

static void on_screenshot_changed(GFileMonitor *mon G_GNUC_UNUSED,
                                  GFile *file,
                                  GFile *other G_GNUC_UNUSED,
                                  GFileMonitorEvent ev,
                                  gpointer user_data) {
    SoundDaemon *d = (SoundDaemon *)user_data;
    if (ev != G_FILE_MONITOR_EVENT_CREATED || !file) return;
    char *base = g_file_get_basename(file);
    if (!base) return;
    char *low = g_ascii_strdown(base, -1);
    g_free(base);
    if (g_str_has_suffix(low, ".png") || g_str_has_suffix(low, ".jpg") ||
        g_str_has_suffix(low, ".jpeg") || g_str_has_suffix(low, ".webp")) {
        play_event(d, "screen-capture", 1000000);
    }
    g_free(low);
}

static void on_upower_props(GDBusConnection *conn G_GNUC_UNUSED,
                            const char *sender G_GNUC_UNUSED,
                            const char *path G_GNUC_UNUSED,
                            const char *iface G_GNUC_UNUSED,
                            const char *signal G_GNUC_UNUSED,
                            GVariant *params,
                            gpointer user_data) {
    SoundDaemon *d = (SoundDaemon *)user_data;
    const char *iface_name = NULL;
    GVariantIter *changed = NULL;
    g_variant_get(params, "(&sa{sv}as)", &iface_name, &changed, NULL);
    if (g_strcmp0(iface_name, "org.freedesktop.UPower") == 0 && changed) {
        const char *key = NULL;
        GVariant *val = NULL;
        while (g_variant_iter_next(changed, "{&sv}", &key, &val)) {
            if (strcmp(key, "OnBattery") == 0 && g_variant_is_of_type(val, G_VARIANT_TYPE_BOOLEAN)) {
                gboolean new_val = g_variant_get_boolean(val);
                if (d->has_battery_state && new_val != d->on_battery) {
                    play_event(d, new_val ? "power-unplug" : "power-plug", 1000000);
                }
                d->on_battery = new_val;
                d->has_battery_state = TRUE;
            }
            g_variant_unref(val);
        }
    }
    if (changed) g_variant_iter_free(changed);
}

static gboolean on_sig_quit(gpointer user_data) {
    SoundDaemon *d = (SoundDaemon *)user_data;
    if (d->loop) g_main_loop_quit(d->loop);
    return G_SOURCE_REMOVE;
}

int main(void) {
    SoundDaemon d = { 0 };
    d.loop = g_main_loop_new(NULL, FALSE);
    d.last_played = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, g_free);

    GSettingsSchemaSource *src = g_settings_schema_source_get_default();
    GSettingsSchema *schema = src ? g_settings_schema_source_lookup(src, "org.gnome.desktop.sound", TRUE) : NULL;
    if (schema) {
        d.settings = g_settings_new("org.gnome.desktop.sound");
        g_settings_schema_unref(schema);
    }

    char *trash_dir = get_trash_files_dir();
    g_mkdir_with_parents(trash_dir, 0700);
    d.trash_had_items = is_trash_nonempty();
    GFile *tf = g_file_new_for_path(trash_dir);
    d.trash_mon = g_file_monitor_directory(tf, G_FILE_MONITOR_NONE, NULL, NULL);
    if (d.trash_mon) g_signal_connect(d.trash_mon, "changed", G_CALLBACK(on_trash_changed), &d);
    g_object_unref(tf);
    g_free(trash_dir);

    const char *pics = g_get_user_special_dir(G_USER_DIRECTORY_PICTURES);
    char *ss_dir = g_build_filename(pics ? pics : g_get_home_dir(), pics ? "Screenshots" : "Pictures/Screenshots", NULL);
    if (g_file_test(ss_dir, G_FILE_TEST_IS_DIR)) {
        GFile *sf = g_file_new_for_path(ss_dir);
        d.ss_mon = g_file_monitor_directory(sf, G_FILE_MONITOR_NONE, NULL, NULL);
        if (d.ss_mon) g_signal_connect(d.ss_mon, "changed", G_CALLBACK(on_screenshot_changed), &d);
        g_object_unref(sf);
    }
    g_free(ss_dir);

    d.sys_bus = g_bus_get_sync(G_BUS_TYPE_SYSTEM, NULL, NULL);
    if (d.sys_bus) {
        GVariant *res = g_dbus_connection_call_sync(
            d.sys_bus,
            "org.freedesktop.UPower",
            "/org/freedesktop/UPower",
            "org.freedesktop.DBus.Properties",
            "Get",
            g_variant_new("(ss)", "org.freedesktop.UPower", "OnBattery"),
            G_VARIANT_TYPE("(v)"),
            G_DBUS_CALL_FLAGS_NONE,
            1000,
            NULL,
            NULL
        );
        if (res) {
            GVariant *inner = NULL;
            g_variant_get(res, "(v)", &inner);
            if (inner && g_variant_is_of_type(inner, G_VARIANT_TYPE_BOOLEAN)) {
                d.on_battery = g_variant_get_boolean(inner);
                d.has_battery_state = TRUE;
            }
            if (inner) g_variant_unref(inner);
            g_variant_unref(res);
        }
        d.upower_sub_id = g_dbus_connection_signal_subscribe(
            d.sys_bus,
            "org.freedesktop.UPower",
            "org.freedesktop.DBus.Properties",
            "PropertiesChanged",
            "/org/freedesktop/UPower",
            NULL,
            G_DBUS_SIGNAL_FLAGS_NONE,
            on_upower_props,
            &d,
            NULL
        );
    }

    g_unix_signal_add(SIGTERM, on_sig_quit, &d);
    g_unix_signal_add(SIGINT, on_sig_quit, &d);

    g_main_loop_run(d.loop);

    if (d.sys_bus && d.upower_sub_id)
        g_dbus_connection_signal_unsubscribe(d.sys_bus, d.upower_sub_id);
    g_clear_object(&d.sys_bus);
    g_clear_object(&d.trash_mon);
    g_clear_object(&d.ss_mon);
    g_clear_object(&d.settings);
    g_hash_table_destroy(d.last_played);
    g_main_loop_unref(d.loop);
    return 0;
}
