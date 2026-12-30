/* SPDX-License-Identifier: GPL-3.0-or-later */
/* mac-sound-play — Native C helper for async macW1Y system event sounds */

#include <gio/gio.h>
#include <glib.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static char *resolve_sound_file(const char *event_id, const char *theme) {
    const char *themes[3];
    int nt = 0;
    if (theme && *theme) themes[nt++] = theme;
    if (nt == 0 || strcmp(themes[0], "macW1Y") != 0) themes[nt++] = "macW1Y";
    if (strcmp(themes[0], "freedesktop") != 0 && (nt < 2 || strcmp(themes[1], "freedesktop") != 0))
        themes[nt++] = "freedesktop";

    char *user_sounds = g_build_filename(g_get_home_dir(), ".local", "share", "sounds", NULL);
    const char *bases[3] = { user_sounds, "/usr/local/share/sounds", "/usr/share/sounds" };
    const char *exts[3] = { ".ogg", ".oga", ".wav" };

    char *found = NULL;
    for (int ti = 0; ti < nt && !found; ti++) {
        for (int bi = 0; bi < 3 && !found; bi++) {
            for (int ei = 0; ei < 3 && !found; ei++) {
                char *fname = g_strconcat(event_id, exts[ei], NULL);
                char *cand = g_build_filename(bases[bi], themes[ti], "stereo", fname, NULL);
                g_free(fname);
                if (g_file_test(cand, G_FILE_TEST_IS_REGULAR)) {
                    found = cand;
                } else {
                    g_free(cand);
                }
            }
        }
    }
    g_free(user_sounds);
    return found;
}

static gboolean spawn_detached(char **argv) {
    return g_spawn_async(
        NULL, argv, NULL,
        G_SPAWN_SEARCH_PATH | G_SPAWN_STDOUT_TO_DEV_NULL | G_SPAWN_STDERR_TO_DEV_NULL,
        NULL, NULL, NULL, NULL
    );
}

int main(int argc, char **argv) {
    gboolean force = FALSE;
    const char *event_id = NULL;

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--force") == 0) {
            force = TRUE;
        } else if (strcmp(argv[i], "--help") == 0 || strcmp(argv[i], "-h") == 0) {
            printf("Usage: mac-sound-play [--force] <event-id>\n");
            return 0;
        } else if (!event_id) {
            event_id = argv[i];
        }
    }

    if (!event_id || !*event_id) {
        fprintf(stderr, "Usage: mac-sound-play [--force] <event-id>\n");
        return 1;
    }

    GSettingsSchemaSource *src = g_settings_schema_source_get_default();
    GSettingsSchema *schema = src ? g_settings_schema_source_lookup(src, "org.gnome.desktop.sound", TRUE) : NULL;
    char *theme = NULL;

    if (schema) {
        GSettings *settings = g_settings_new("org.gnome.desktop.sound");
        if (!force && !g_settings_get_boolean(settings, "event-sounds")) {
            g_object_unref(settings);
            g_settings_schema_unref(schema);
            return 0;
        }
        theme = g_settings_get_string(settings, "theme-name");
        g_object_unref(settings);
        g_settings_schema_unref(schema);
    }

    char *sound_path = resolve_sound_file(event_id, theme ? theme : "macW1Y");
    gboolean played = FALSE;

    if (g_find_program_in_path("canberra-gtk-play")) {
        if (sound_path) {
            char *cmd[] = { "canberra-gtk-play", "-f", sound_path, "-i", (char *)event_id, NULL };
            played = spawn_detached(cmd);
        } else {
            char *cmd[] = { "canberra-gtk-play", "-i", (char *)event_id, NULL };
            played = spawn_detached(cmd);
        }
    }
    if (!played && sound_path && g_find_program_in_path("pw-play")) {
        char *cmd[] = { "pw-play", sound_path, NULL };
        played = spawn_detached(cmd);
    }
    if (!played && sound_path && g_find_program_in_path("paplay")) {
        char *cmd[] = { "paplay", sound_path, NULL };
        played = spawn_detached(cmd);
    }

    g_free(sound_path);
    g_free(theme);
    return 0;
}
