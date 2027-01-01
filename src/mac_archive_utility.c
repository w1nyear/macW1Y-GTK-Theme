/* SPDX-License-Identifier: GPL-3.0-or-later */
/* mac-archive-utility — Native C GTK4/Libadwaita + libarchive utility for macW1Y */

#include <adwaita.h>
#include <archive.h>
#include <archive_entry.h>
#include <fcntl.h>
#include <gio/gio.h>
#include <gtk/gtk.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
#include "mac_i18n.h"

static const char *APP_CSS =
    "window.mac-archive-win,\n"
    "window.mac-archive-win.background,\n"
    "window.mac-archive-win > box {\n"
    "    border-radius: 12px;\n"
    "    background-color: @window_bg_color;\n"
    "    background-image: none;\n"
    "}\n"
    "window.mac-archive-win headerbar {\n"
    "    min-height: 36px;\n"
    "    padding-left: 10px;\n"
    "    padding-right: 10px;\n"
    "    background-color: @headerbar_bg_color;\n"
    "    border-bottom: 1px solid alpha(currentColor, 0.10);\n"
    "}\n"
    ".mac-arch-title { font-weight: 700; font-size: 13px; }\n"
    ".mac-arch-heading { font-size: 13px; font-weight: 600; }\n"
    ".mac-arch-sub { font-size: 11.5px; opacity: 0.72; }\n"
    "progressbar.mac-arch-bar trough { min-height: 6px; border-radius: 3px; }\n"
    "progressbar.mac-arch-bar progress { min-height: 6px; border-radius: 3px; background-color: @accent_bg_color; }\n";

typedef struct {
    GtkWidget *window;
    GtkWidget *heading;
    GtkWidget *sub;
    GtkWidget *bar;
    gboolean compress_mode;
    gboolean headless;
    char **targets;
    int n_targets;
    volatile gint cancelled;
} ArchState;

typedef struct {
    ArchState *s;
    double frac;
    char *item;
} UiUpdate;

static char *strip_archive_suffix(const char *name) {
    static const char *exts[] = {
        ".tar.gz", ".tar.bz2", ".tar.xz", ".tar.zst",
        ".tgz", ".tbz2", ".txz", ".zip", ".7z", ".rar",
        ".tar", ".gz", ".bz2", ".xz", ".zst", NULL
    };
    char *low = g_ascii_strdown(name, -1);
    for (int i = 0; exts[i]; i++) {
        if (g_str_has_suffix(low, exts[i])) {
            gsize keep = strlen(name) - strlen(exts[i]);
            g_free(low);
            return keep > 0 ? g_strndup(name, keep) : g_strdup("Archive");
        }
    }
    g_free(low);
    const char *dot = strrchr(name, '.');
    if (dot && dot > name) return g_strndup(name, (gsize)(dot - name));
    return g_strdup(name);
}

static char *unique_path(const char *parent, const char *base_name, const char *suffix) {
    char *fname = g_strconcat(base_name, suffix ? suffix : "", NULL);
    char *cand = g_build_filename(parent, fname, NULL);
    g_free(fname);
    if (!g_file_test(cand, G_FILE_TEST_EXISTS)) return cand;
    g_free(cand);

    for (int idx = 2; idx < 10000; idx++) {
        char *nf = g_strdup_printf("%s %d%s", base_name, idx, suffix ? suffix : "");
        cand = g_build_filename(parent, nf, NULL);
        g_free(nf);
        if (!g_file_test(cand, G_FILE_TEST_EXISTS)) return cand;
        g_free(cand);
    }
    return g_build_filename(parent, base_name, NULL);
}

static gboolean is_safe_rel_path(const char *p) {
    if (!p || !*p || p[0] == '/') return FALSE;
    char **parts = g_strsplit(p, "/", -1);
    gboolean ok = TRUE;
    for (int i = 0; parts[i]; i++) {
        if (strcmp(parts[i], "..") == 0) {
            ok = FALSE;
            break;
        }
    }
    g_strfreev(parts);
    return ok;
}

static gboolean ui_update_cb(gpointer data) {
    UiUpdate *u = (UiUpdate *)data;
    if (u->s && u->s->bar && GTK_IS_PROGRESS_BAR(u->s->bar)) {
        if (u->frac < 0.0) gtk_progress_bar_pulse(GTK_PROGRESS_BAR(u->s->bar));
        else gtk_progress_bar_set_fraction(GTK_PROGRESS_BAR(u->s->bar), CLAMP(u->frac, 0.0, 1.0));
    }
    if (u->s && u->s->sub && GTK_IS_LABEL(u->s->sub) && u->item) {
        gtk_label_set_text(GTK_LABEL(u->s->sub), u->item);
    }
    g_free(u->item);
    g_free(u);
    return G_SOURCE_REMOVE;
}

static void post_progress(ArchState *s, double frac, const char *item) {
    if (s->headless) return;
    UiUpdate *u = g_new0(UiUpdate, 1);
    u->s = s;
    u->frac = frac;
    u->item = g_strdup(item ? item : "");
    g_idle_add(ui_update_cb, u);
}

static gboolean close_cb(gpointer data) {
    ArchState *s = (ArchState *)data;
    if (s->window) gtk_window_close(GTK_WINDOW(s->window));
    return G_SOURCE_REMOVE;
}

typedef struct {
    ArchState *s;
    char *msg;
} ErrUpdate;

static gboolean err_cb(gpointer data) {
    ErrUpdate *e = (ErrUpdate *)data;
    if (e->s->heading) gtk_label_set_text(GTK_LABEL(e->s->heading), mac_tr("archive_failed", "Archive operation failed"));
    if (e->s->sub) gtk_label_set_text(GTK_LABEL(e->s->sub), e->msg ? e->msg : "");
    g_free(e->msg);
    g_free(e);
    return G_SOURCE_REMOVE;
}

static char *extract_single_archive(ArchState *s, const char *src_path, GError **err) {
    char *parent = g_path_get_dirname(src_path);
    char *bname = g_path_get_basename(src_path);
    char *stem = strip_archive_suffix(bname);
    g_free(bname);

    /* First pass: inspect root entries to decide wrapper dir vs direct single root */
    struct archive *probe = archive_read_new();
    archive_read_support_filter_all(probe);
    archive_read_support_format_all(probe);
    if (archive_read_open_filename(probe, src_path, 65536) != ARCHIVE_OK) {
        g_set_error(err, G_IO_ERROR, G_IO_ERROR_FAILED, "%s", archive_error_string(probe) ? archive_error_string(probe) : "Open failed");
        archive_read_free(probe);
        g_free(stem);
        g_free(parent);
        return NULL;
    }

    GHashTable *roots = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, NULL);
    int total_entries = 0;
    struct archive_entry *entry = NULL;
    while (archive_read_next_header(probe, &entry) == ARCHIVE_OK) {
        const char *pn = archive_entry_pathname(entry);
        if (pn) {
            while (pn[0] == '.' && pn[1] == '/') pn += 2;
            if (*pn && !g_str_has_prefix(pn, "__MACOSX")) {
                const char *slash = strchr(pn, '/');
                char *rname = slash ? g_strndup(pn, (gsize)(slash - pn)) : g_strdup(pn);
                if (*rname) g_hash_table_add(roots, rname);
                else g_free(rname);
                total_entries++;
            }
        }
        archive_read_data_skip(probe);
    }
    archive_read_free(probe);

    char *dest_root = NULL;
    char *dest_dir = NULL;
    char *orig_root = NULL;
    char *rename_root = NULL;

    if (g_hash_table_size(roots) == 1) {
        GHashTableIter iter;
        gpointer key;
        g_hash_table_iter_init(&iter, roots);
        g_hash_table_iter_next(&iter, &key, NULL);
        orig_root = g_strdup((const char *)key);
        dest_root = unique_path(parent, orig_root, NULL);
        dest_dir = g_strdup(parent);
        char *dr_base = g_path_get_basename(dest_root);
        if (strcmp(dr_base, orig_root) != 0) rename_root = dr_base;
        else g_free(dr_base);
    } else {
        dest_root = unique_path(parent, stem, NULL);
        dest_dir = g_strdup(dest_root);
        g_mkdir_with_parents(dest_dir, 0755);
    }
    g_hash_table_destroy(roots);

    struct archive *a = archive_read_new();
    archive_read_support_filter_all(a);
    archive_read_support_format_all(a);
    struct archive *ext = archive_write_disk_new();
    archive_write_disk_set_options(ext, ARCHIVE_EXTRACT_TIME | ARCHIVE_EXTRACT_PERM | ARCHIVE_EXTRACT_FFLAGS);
    archive_write_disk_set_standard_lookup(ext);

    gboolean ok = TRUE;
    if (archive_read_open_filename(a, src_path, 65536) == ARCHIVE_OK) {
        int idx = 0;
        while (archive_read_next_header(a, &entry) == ARCHIVE_OK) {
            if (g_atomic_int_get(&s->cancelled)) {
                g_set_error_literal(err, G_IO_ERROR, G_IO_ERROR_CANCELLED, "Cancelled");
                ok = FALSE;
                break;
            }
            const char *pn = archive_entry_pathname(entry);
            if (!pn) continue;
            while (pn[0] == '.' && pn[1] == '/') pn += 2;
            if (!*pn || g_str_has_prefix(pn, "__MACOSX") || !is_safe_rel_path(pn)) {
                archive_read_data_skip(a);
                continue;
            }
            char *out_path = NULL;
            if (rename_root && orig_root && g_str_has_prefix(pn, orig_root)) {
                const char *rest = pn + strlen(orig_root);
                out_path = g_strdup_printf("%s/%s%s", dest_dir, rename_root, rest);
            } else {
                out_path = g_build_filename(dest_dir, pn, NULL);
            }
            archive_entry_set_pathname(entry, out_path);
            if (archive_write_header(ext, entry) == ARCHIVE_OK) {
                if (archive_entry_size(entry) > 0) {
                    const void *buff;
                    size_t size;
                    la_int64_t offset;
                    while (archive_read_data_block(a, &buff, &size, &offset) == ARCHIVE_OK) {
                        archive_write_data_block(ext, buff, size, offset);
                    }
                }
                archive_write_finish_entry(ext);
            }
            idx++;
            post_progress(s, total_entries > 0 ? (double)idx / (double)total_entries : -1.0, pn);
            g_free(out_path);
        }
    } else {
        g_set_error(err, G_IO_ERROR, G_IO_ERROR_FAILED, "%s", archive_error_string(a) ? archive_error_string(a) : "Read failed");
        ok = FALSE;
    }

    archive_read_free(a);
    archive_write_free(ext);
    g_free(rename_root);
    g_free(orig_root);
    g_free(dest_dir);
    g_free(stem);
    g_free(parent);
    if (!ok) {
        g_free(dest_root);
        return NULL;
    }
    return dest_root;
}

typedef struct {
    char *full_path;
    char *arc_name;
    char *link_target;
    gboolean is_symlink;
} CompressItem;

static void collect_files_rec(const char *path, const char *base_parent, GPtrArray *list) {
    struct stat st;
    if (lstat(path, &st) != 0) return;
    if (S_ISLNK(st.st_mode)) {
        char buf[PATH_MAX];
        ssize_t n = readlink(path, buf, sizeof(buf) - 1);
        if (n < 0) return;
        buf[n] = '\0';
        CompressItem *ci = g_new0(CompressItem, 1);
        ci->full_path = g_strdup(path);
        size_t plen = strlen(base_parent);
        const char *rel = (g_str_has_prefix(path, base_parent) && path[plen] == '/') ? (path + plen + 1) : path;
        ci->arc_name = g_strdup(rel);
        ci->link_target = g_strdup(buf);
        ci->is_symlink = TRUE;
        g_ptr_array_add(list, ci);
    } else if (S_ISDIR(st.st_mode)) {
        GDir *dir = g_dir_open(path, 0, NULL);
        if (!dir) return;
        const char *name;
        while ((name = g_dir_read_name(dir)) != NULL) {
            char *child = g_build_filename(path, name, NULL);
            collect_files_rec(child, base_parent, list);
            g_free(child);
        }
        g_dir_close(dir);
    } else if (S_ISREG(st.st_mode)) {
        CompressItem *ci = g_new0(CompressItem, 1);
        ci->full_path = g_strdup(path);
        size_t plen = strlen(base_parent);
        const char *rel = (g_str_has_prefix(path, base_parent) && path[plen] == '/') ? (path + plen + 1) : path;
        ci->arc_name = g_strdup(rel);
        g_ptr_array_add(list, ci);
    }
}

static void compress_item_free(gpointer p) {
    CompressItem *ci = (CompressItem *)p;
    if (!ci) return;
    g_free(ci->full_path);
    g_free(ci->arc_name);
    g_free(ci->link_target);
    g_free(ci);
}

static gboolean compress_targets(ArchState *s, GError **err) {
    if (s->n_targets <= 0) return FALSE;
    char *parent = g_path_get_dirname(s->targets[0]);
    char *bname = g_path_get_basename(s->targets[0]);
    char *stem = (s->n_targets == 1) ? strip_archive_suffix(bname) : g_strdup("Archive");
    g_free(bname);
    char *out_zip = unique_path(parent, stem, ".zip");
    g_free(stem);
    g_free(parent);

    GPtrArray *list = g_ptr_array_new_with_free_func(compress_item_free);
    for (int i = 0; i < s->n_targets; i++) {
        char *bp = g_path_get_dirname(s->targets[i]);
        collect_files_rec(s->targets[i], bp, list);
        g_free(bp);
    }

    struct archive *a = archive_write_new();
    archive_write_set_format_zip(a);
    if (archive_write_open_filename(a, out_zip) != ARCHIVE_OK) {
        g_set_error(err, G_IO_ERROR, G_IO_ERROR_FAILED, "%s", archive_error_string(a) ? archive_error_string(a) : "Create zip failed");
        archive_write_free(a);
        g_ptr_array_free(list, TRUE);
        g_free(out_zip);
        return FALSE;
    }

    guint total = MAX(1, list->len);
    char buf[65536];
    gboolean ok = TRUE;
    for (guint i = 0; i < list->len; i++) {
        if (g_atomic_int_get(&s->cancelled)) {
            g_set_error_literal(err, G_IO_ERROR, G_IO_ERROR_CANCELLED, "Cancelled");
            ok = FALSE;
            break;
        }
        CompressItem *ci = (CompressItem *)g_ptr_array_index(list, i);
        struct stat st;
        if (lstat(ci->full_path, &st) != 0) continue;
        struct archive_entry *entry = archive_entry_new();
        archive_entry_set_pathname(entry, ci->arc_name);
        if (ci->is_symlink && ci->link_target) {
            archive_entry_set_filetype(entry, AE_IFLNK);
            archive_entry_set_symlink(entry, ci->link_target);
            archive_entry_set_perm(entry, 0777);
            archive_write_header(a, entry);
        } else {
            archive_entry_set_size(entry, st.st_size);
            archive_entry_set_filetype(entry, AE_IFREG);
            archive_entry_set_perm(entry, st.st_mode & 0777);
            archive_write_header(a, entry);
            int fd = open(ci->full_path, O_RDONLY);
            if (fd >= 0) {
                ssize_t len;
                while ((len = read(fd, buf, sizeof(buf))) > 0) {
                    archive_write_data(a, buf, (size_t)len);
                }
                close(fd);
            }
        }
        archive_entry_free(entry);
        post_progress(s, (double)(i + 1) / (double)total, ci->arc_name);
    }

    archive_write_close(a);
    archive_write_free(a);
    if (!ok) unlink(out_zip);
    g_free(out_zip);
    g_ptr_array_free(list, TRUE);
    return ok;
}

static gpointer worker_thread(gpointer data) {
    ArchState *s = (ArchState *)data;
    GError *err = NULL;
    if (s->compress_mode) {
        compress_targets(s, &err);
    } else {
        for (int i = 0; i < s->n_targets; i++) {
            char *res = extract_single_archive(s, s->targets[i], &err);
            g_free(res);
            if (err) break;
        }
    }
    if (s->headless) {
        if (err) {
            fprintf(stderr, "%s\n", err->message);
            g_error_free(err);
        }
        return NULL;
    }
    if (!err || g_error_matches(err, G_IO_ERROR, G_IO_ERROR_CANCELLED)) {
        if (err) g_error_free(err);
        g_idle_add(close_cb, s);
    } else {
        ErrUpdate *eu = g_new0(ErrUpdate, 1);
        eu->s = s;
        eu->msg = g_strdup(err->message);
        g_error_free(err);
        g_idle_add(err_cb, eu);
    }
    return NULL;
}

static void on_cancel_clicked(GtkButton *btn G_GNUC_UNUSED, gpointer user_data) {
    ArchState *s = (ArchState *)user_data;
    g_atomic_int_set(&s->cancelled, 1);
}

static void on_activate(GtkApplication *app, gpointer user_data) {
    ArchState *s = (ArchState *)user_data;
    GtkCssProvider *prov = gtk_css_provider_new();
    gtk_css_provider_load_from_string(prov, APP_CSS);
    GdkDisplay *dpy = gdk_display_get_default();
    if (dpy) {
        gtk_style_context_add_provider_for_display(dpy, GTK_STYLE_PROVIDER(prov), GTK_STYLE_PROVIDER_PRIORITY_USER + 2);
    }
    g_object_unref(prov);

    s->window = adw_application_window_new(app);
    gtk_window_set_title(GTK_WINDOW(s->window), mac_tr("archive_utility_title", "Archive Utility"));
    gtk_window_set_default_size(GTK_WINDOW(s->window), 370, 142);
    gtk_window_set_resizable(GTK_WINDOW(s->window), FALSE);
    gtk_widget_add_css_class(s->window, "mac-archive-win");

    GtkWidget *root = gtk_box_new(GTK_ORIENTATION_VERTICAL, 0);
    adw_application_window_set_content(ADW_APPLICATION_WINDOW(s->window), root);

    GtkWidget *header = gtk_header_bar_new();
    gtk_header_bar_set_show_title_buttons(GTK_HEADER_BAR(header), TRUE);
    gtk_header_bar_set_decoration_layout(GTK_HEADER_BAR(header), "close,minimize,maximize:");
    GtkWidget *title_lbl = gtk_label_new(mac_tr("archive_utility_title", "Archive Utility"));
    gtk_widget_add_css_class(title_lbl, "mac-arch-title");
    gtk_header_bar_set_title_widget(GTK_HEADER_BAR(header), title_lbl);
    gtk_box_append(GTK_BOX(root), header);

    GtkWidget *content = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 14);
    gtk_widget_set_margin_start(content, 18);
    gtk_widget_set_margin_end(content, 18);
    gtk_widget_set_margin_top(content, 14);
    gtk_widget_set_margin_bottom(content, 16);
    gtk_box_append(GTK_BOX(root), content);

    GtkWidget *icon = gtk_image_new_from_icon_name("package-x-generic");
    gtk_image_set_pixel_size(GTK_IMAGE(icon), 44);
    gtk_widget_set_valign(icon, GTK_ALIGN_CENTER);
    gtk_box_append(GTK_BOX(content), icon);

    GtkWidget *vbox = gtk_box_new(GTK_ORIENTATION_VERTICAL, 6);
    gtk_widget_set_hexpand(vbox, TRUE);
    gtk_widget_set_valign(vbox, GTK_ALIGN_CENTER);
    gtk_box_append(GTK_BOX(content), vbox);

    char *first_name = (s->n_targets > 0) ? g_path_get_basename(s->targets[0]) : g_strdup("Archive");
    const char *act_w = s->compress_mode
        ? mac_tr("archive_compressing", "Compressing")
        : mac_tr("archive_expanding", "Expanding");
    char *htext = g_strdup_printf("%s \"%s\"...", act_w, first_name);
    g_free(first_name);
    s->heading = gtk_label_new(htext);
    g_free(htext);
    gtk_label_set_xalign(GTK_LABEL(s->heading), 0.0f);
    gtk_label_set_ellipsize(GTK_LABEL(s->heading), PANGO_ELLIPSIZE_END);
    gtk_widget_add_css_class(s->heading, "mac-arch-heading");
    gtk_box_append(GTK_BOX(vbox), s->heading);

    GtkWidget *brow = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
    gtk_box_append(GTK_BOX(vbox), brow);

    s->bar = gtk_progress_bar_new();
    gtk_widget_set_hexpand(s->bar, TRUE);
    gtk_widget_set_valign(s->bar, GTK_ALIGN_CENTER);
    gtk_widget_add_css_class(s->bar, "mac-arch-bar");
    gtk_box_append(GTK_BOX(brow), s->bar);

    GtkWidget *cancel_btn = gtk_button_new_from_icon_name("window-close-symbolic");
    gtk_widget_add_css_class(cancel_btn, "flat");
    gtk_widget_add_css_class(cancel_btn, "circular");
    g_signal_connect(cancel_btn, "clicked", G_CALLBACK(on_cancel_clicked), s);
    gtk_box_append(GTK_BOX(brow), cancel_btn);

    s->sub = gtk_label_new(mac_tr("archive_preparing", "Preparing..."));
    gtk_label_set_xalign(GTK_LABEL(s->sub), 0.0f);
    gtk_label_set_ellipsize(GTK_LABEL(s->sub), PANGO_ELLIPSIZE_END);
    gtk_widget_add_css_class(s->sub, "mac-arch-sub");
    gtk_box_append(GTK_BOX(vbox), s->sub);

    gtk_window_present(GTK_WINDOW(s->window));
    GThread *th = g_thread_new("mac-archive-worker", worker_thread, s);
    g_thread_unref(th);
}

int main(int argc, char **argv) {
    ArchState s = { 0 };
    GPtrArray *list = g_ptr_array_new();
    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--compress") == 0) {
            s.compress_mode = TRUE;
        } else if (strcmp(argv[i], "--headless") == 0) {
            s.headless = TRUE;
        } else if (strcmp(argv[i], "--help") == 0 || strcmp(argv[i], "-h") == 0) {
            printf("Usage: mac-archive-utility [--compress] [--headless] <path>...\n");
            g_ptr_array_free(list, TRUE);
            return 0;
        } else {
            g_ptr_array_add(list, argv[i]);
        }
    }
    if (list->len == 0) {
        fprintf(stderr, "Usage: mac-archive-utility [--compress] [--headless] <path>...\n");
        g_ptr_array_free(list, TRUE);
        return 1;
    }
    s.n_targets = (int)list->len;
    s.targets = g_new0(char *, s.n_targets);
    for (int i = 0; i < s.n_targets; i++) {
        s.targets[i] = g_canonicalize_filename((const char *)g_ptr_array_index(list, i), NULL);
    }
    g_ptr_array_free(list, TRUE);

    int rc = 0;
    if (s.headless) {
        worker_thread(&s);
    } else {
        AdwApplication *app = adw_application_new("org.macw1y.ArchiveUtility", G_APPLICATION_NON_UNIQUE);
        g_signal_connect(app, "activate", G_CALLBACK(on_activate), &s);
        rc = g_application_run(G_APPLICATION(app), 0, NULL);
        g_object_unref(app);
    }
    for (int i = 0; i < s.n_targets; i++) g_free(s.targets[i]);
    g_free(s.targets);
    return rc;
}
