#define _GNU_SOURCE
#include <gio/gio.h>
#include <dlfcn.h>
#include <unistd.h>

/*
 * libgiomacw1y.so — Lightweight GIO Module for macW1Y Global GTK4 UI Hooks.
 *
 * Loaded cleanly by libgio-2.0 in GIO/GTK applications without LD_PRELOAD,
 * completely avoiding ld.so preload errors on CLI tools, setuid binaries,
 * 32-bit games, or Snap sandboxes.
 *
 * Activates ONLY if libgtk-4 is already linked into the current process
 * (gtk_get_major_version() == 4) and never inside gnome-shell/mutter.
 */

static void try_activate_macw1y_gtk4(void) {
    /* Never activate inside GNOME Shell / Mutter compositor */
    if (dlsym(RTLD_DEFAULT, "meta_display_get_type") != NULL ||
        dlsym(RTLD_DEFAULT, "shell_global_get") != NULL) {
        return;
    }

    typedef guint (*GtkMajorFn)(void);
    GtkMajorFn fn_major = (GtkMajorFn)dlsym(RTLD_DEFAULT, "gtk_get_major_version");
    if (!fn_major || fn_major() != 4) {
        return;
    }

    /* If libmacpopover is already loaded (e.g. via app wrapper), just ensure init */
    typedef void (*MacPopoverInitFn)(void);
    MacPopoverInitFn existing_init = (MacPopoverInitFn)dlsym(RTLD_DEFAULT, "mac_popover_init");
    if (existing_init) {
        existing_init();
        return;
    }

    static const char *candidates[] = {
        "/usr/local/lib/libmacpopover.so",
        "/usr/lib/x86_64-linux-gnu/libmacpopover.so",
        "/usr/lib/aarch64-linux-gnu/libmacpopover.so",
        "/usr/lib64/libmacpopover.so",
        "/usr/lib/libmacpopover.so",
        NULL
    };

    for (int i = 0; candidates[i] != NULL; i++) {
        if (access(candidates[i], R_OK) == 0) {
            void *handle = dlopen(candidates[i], RTLD_NOW | RTLD_LOCAL);
            if (handle) {
                MacPopoverInitFn init_fn = (MacPopoverInitFn)dlsym(handle, "mac_popover_init");
                if (init_fn) {
                    init_fn();
                }
                return;
            }
        }
    }
}

void g_io_module_load(GIOModule *module) {
    g_type_module_use(G_TYPE_MODULE(module));
    try_activate_macw1y_gtk4();
}

void g_io_module_unload(GIOModule *module G_GNUC_UNUSED) {
}

char **g_io_module_query(void) {
    /*
     * Advertise gsettings-backend and gio-vfs so giomodule.cache lazy-loads this
     * module automatically whenever a GTK4/Libadwaita app initializes GtkSettings,
     * AdwStyleManager, or GApplication/GFile, without overriding dconf or gvfs.
     */
    char **eps = g_new0(char *, 3);
    eps[0] = g_strdup("gsettings-backend");
    eps[1] = g_strdup("gio-vfs");
    eps[2] = NULL;
    return eps;
}
