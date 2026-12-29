/* macW1Y Software Update UI & GitHub Release Markdown Renderer */

static const char *mac_upd_tr(const char *uk, const char *ru, const char *en)
{
    const char *loc = mac_get_locale();
    if (loc && g_str_has_prefix(loc, "ru")) return ru;
    if (loc && g_str_has_prefix(loc, "uk")) return uk;
    return en;
}

static void expand_clamps_recursive(GtkWidget *widget);

static GtkWidget *g_mac_update_page = NULL;
static GtkWidget *g_mac_update_sidebar_row = NULL;
static GtkWidget *g_mac_update_sidebar_badge = NULL;
static AdwNavigationSplitView *g_mac_update_split_view = NULL;

typedef enum {
    MAC_UPD_STATE_IDLE = 0,
    MAC_UPD_STATE_RUNNING,
    MAC_UPD_STATE_READY
} MacUpdateActionState;

typedef struct {
    GtkWidget *icon_box;
    GtkWidget *title_lbl;
    GtkWidget *sub_lbl;
    GtkWidget *prog_revealer;
    GtkWidget *prog_bar;
    GtkWidget *eta_lbl;
    GtkWidget *check_btn;
    GtkWidget *action_btn;
    GtkWidget *desc_revealer;
    GtkWidget *sep1;
    GtkWidget *scroll_win;
    GtkWidget *md_box;
    GtkWidget *sep2;
    GtkWidget *note_lbl;
    GtkWidget *installed_val_lbl;
    gboolean has_update;
    gboolean checking;
    MacUpdateActionState action_state;
    guint poll_id;
    char *latest_ver;
} MacUpdateWidgets;

static MacUpdateWidgets g_muw = {0};

static gboolean mac_update_read_status(char **out_installed, char **out_latest)
{
    gboolean has_upd = FALSE;
    const char *home = g_get_home_dir();
    char *p = g_build_filename(home, ".cache", "macw1y", "update-status.json", NULL);
    JsonParser *parser = json_parser_new();
    if (g_file_test(p, G_FILE_TEST_EXISTS) && json_parser_load_from_file(parser, p, NULL)) {
        JsonNode *root = json_parser_get_root(parser);
        if (root && JSON_NODE_HOLDS_OBJECT(root)) {
            JsonObject *obj = json_node_get_object(root);
            if (json_object_has_member(obj, "has_update"))
                has_upd = json_object_get_boolean_member(obj, "has_update");
            if (out_installed && json_object_has_member(obj, "installed"))
                *out_installed = g_strdup(json_object_get_string_member(obj, "installed"));
            if (out_latest && json_object_has_member(obj, "latest"))
                *out_latest = g_strdup(json_object_get_string_member(obj, "latest"));
        }
    }
    g_object_unref(parser);
    g_free(p);
    if (out_installed && !*out_installed) *out_installed = g_strdup("0.8.1");
    if (out_latest && !*out_latest) *out_latest = g_strdup("0.8.1");
    return has_upd;
}

static void mac_update_sync_sidebar_badge(void)
{
    if (!g_mac_update_sidebar_row || !GTK_IS_WIDGET(g_mac_update_sidebar_row)) return;
    char *inst = NULL, *lat = NULL;
    gboolean has_upd = mac_update_read_status(&inst, &lat);
    gtk_widget_set_visible(g_mac_update_sidebar_row, has_upd);
    if (g_mac_update_sidebar_badge && GTK_IS_LABEL(g_mac_update_sidebar_badge)) {
        gtk_label_set_text(GTK_LABEL(g_mac_update_sidebar_badge), lat ? lat : "");
    }
    g_free(inst);
    g_free(lat);
}

static void draw_mac_uptodate_check(GtkDrawingArea *area G_GNUC_UNUSED, cairo_t *cr, int w, int h, gpointer data G_GNUC_UNUSED)
{
    double r = 10.0;
    cairo_new_sub_path(cr);
    cairo_arc(cr, r, r, r, M_PI, 1.5 * M_PI);
    cairo_arc(cr, w - r, r, r, 1.5 * M_PI, 0);
    cairo_arc(cr, w - r, h - r, r, 0, 0.5 * M_PI);
    cairo_arc(cr, r, h - r, r, 0.5 * M_PI, M_PI);
    cairo_close_path(cr);
    cairo_set_source_rgb(cr, 0.16, 0.80, 0.25);
    cairo_fill(cr);

    double cx = w * 0.5, cy = h * 0.5, cr_r = MIN(w, h) * 0.30;
    cairo_set_source_rgb(cr, 1.0, 1.0, 1.0);
    cairo_set_line_width(cr, 2.0);
    cairo_arc(cr, cx, cy, cr_r, 0, 2 * M_PI);
    cairo_stroke(cr);

    cairo_set_line_cap(cr, CAIRO_LINE_CAP_ROUND);
    cairo_set_line_join(cr, CAIRO_LINE_JOIN_ROUND);
    cairo_set_line_width(cr, 2.2);
    cairo_move_to(cr, cx - cr_r * 0.42, cy + cr_r * 0.02);
    cairo_line_to(cr, cx - cr_r * 0.10, cy + cr_r * 0.36);
    cairo_line_to(cr, cx + cr_r * 0.46, cy - cr_r * 0.30);
    cairo_stroke(cr);
}

static char *md_inline_to_pango(const char *src)
{
    GString *out = g_string_new("");
    const char *p = src;
    while (*p) {
        if (p[0] == '*' && p[1] == '*') {
            const char *end = strstr(p + 2, "**");
            if (end) {
                char *inner = g_markup_escape_text(p + 2, end - (p + 2));
                g_string_append_printf(out, "<b>%s</b>", inner);
                g_free(inner);
                p = end + 2;
                continue;
            }
        }
        if (p[0] == '*') {
            const char *end = strchr(p + 1, '*');
            if (end && end > p + 1) {
                char *inner = g_markup_escape_text(p + 1, end - (p + 1));
                g_string_append_printf(out, "<i>%s</i>", inner);
                g_free(inner);
                p = end + 1;
                continue;
            }
        }
        if (p[0] == '`') {
            const char *end = strchr(p + 1, '`');
            if (end && end > p + 1) {
                char *inner = g_markup_escape_text(p + 1, end - (p + 1));
                g_string_append_printf(out, "<tt>%s</tt>", inner);
                g_free(inner);
                p = end + 1;
                continue;
            }
        }
        if (p[0] == '[') {
            const char *mid = strstr(p + 1, "](");
            if (mid) {
                const char *end = strchr(mid + 2, ')');
                if (end) {
                    char *txt = g_markup_escape_text(p + 1, mid - (p + 1));
                    char *url = g_markup_escape_text(mid + 2, end - (mid + 2));
                    g_string_append_printf(out, "<a href=\"%s\">%s</a>", url, txt);
                    g_free(txt);
                    g_free(url);
                    p = end + 1;
                    continue;
                }
            }
        }
        const char *next = g_utf8_next_char(p);
        char *esc = g_markup_escape_text(p, next - p);
        g_string_append(out, esc);
        g_free(esc);
        p = next;
    }
    return g_string_free(out, FALSE);
}

static void mac_update_render_markdown_block(GtkBox *box, const char *md_text, JsonObject *images_obj)
{
    if (!md_text || !md_text[0]) return;
    char **lines = g_strsplit(md_text, "\n", -1);
    for (int i = 0; lines[i] != NULL; i++) {
        char *line = lines[i];
        g_strstrip(line);
        if (!line[0]) continue;

        if (g_str_has_prefix(line, "![")) {
            const char *mid = strstr(line, "](");
            const char *end = mid ? strchr(mid + 2, ')') : NULL;
            if (mid && end) {
                char *url = g_strndup(mid + 2, end - (mid + 2));
                const char *local_path = (images_obj && json_object_has_member(images_obj, url))
                                         ? json_object_get_string_member(images_obj, url)
                                         : NULL;
                if (local_path && g_file_test(local_path, G_FILE_TEST_EXISTS)) {
                    GdkPixbuf *pb = gdk_pixbuf_new_from_file(local_path, NULL);
                    if (pb) {
                        int pw = gdk_pixbuf_get_width(pb);
                        int ph = gdk_pixbuf_get_height(pb);
                        int max_dim = 300;
                        if (pw > max_dim || ph > max_dim) {
                            double sc = (double)max_dim / (double)MAX(pw, ph);
                            GdkPixbuf *scaled = gdk_pixbuf_scale_simple(pb, MAX(1, (int)(pw * sc)), MAX(1, (int)(ph * sc)), GDK_INTERP_BILINEAR);
                            g_object_unref(pb);
                            pb = scaled;
                        }
                        if (pb) {
                            GdkTexture *tex = gdk_texture_new_for_pixbuf(pb);
                            GtkWidget *pic = gtk_picture_new_for_paintable(GDK_PAINTABLE(tex));
                            gtk_widget_set_size_request(pic, gdk_pixbuf_get_width(pb), gdk_pixbuf_get_height(pb));
                            gtk_widget_set_halign(pic, GTK_ALIGN_START);
                            gtk_widget_set_margin_top(pic, 4);
                            gtk_widget_set_margin_bottom(pic, 4);
                            gtk_box_append(box, pic);
                            g_object_unref(tex);
                            g_object_unref(pb);
                        }
                    }
                }
                g_free(url);
                continue;
            }
        }

        const char *text_start = line;
        gboolean is_heading = FALSE;
        gboolean is_bullet = FALSE;
        if (g_str_has_prefix(line, "### ")) { text_start = line + 4; is_heading = TRUE; }
        else if (g_str_has_prefix(line, "## ")) { text_start = line + 3; is_heading = TRUE; }
        else if (g_str_has_prefix(line, "# ")) { text_start = line + 2; is_heading = TRUE; }
        else if (g_str_has_prefix(line, "- ") || g_str_has_prefix(line, "* ")) { text_start = line + 2; is_bullet = TRUE; }

        char *pango = md_inline_to_pango(text_start);
        char *final_markup = is_heading
                             ? g_strdup_printf("<b>%s</b>", pango)
                             : is_bullet
                             ? g_strdup_printf("•  %s", pango)
                             : g_strdup(pango);
        GtkWidget *lbl = gtk_label_new(NULL);
        gtk_label_set_markup(GTK_LABEL(lbl), final_markup);
        gtk_label_set_wrap(GTK_LABEL(lbl), TRUE);
        gtk_label_set_xalign(GTK_LABEL(lbl), 0.0);
        gtk_widget_set_halign(lbl, GTK_ALIGN_FILL);
        gtk_widget_add_css_class(lbl, is_heading ? "mac-update-md-h" : "mac-update-md-p");
        gtk_box_append(box, lbl);
        g_free(pango);
        g_free(final_markup);
    }
    g_strfreev(lines);
}

static void on_older_updates_clicked(GtkButton *btn, gpointer user_data)
{
    GtkWidget *older_box = GTK_WIDGET(user_data);
    gtk_widget_set_visible(older_box, TRUE);
    gtk_widget_set_visible(GTK_WIDGET(btn), FALSE);
}

static void mac_update_set_button_mode(const char *mode, const char *label)
{
    if (!g_muw.action_btn || !GTK_IS_BUTTON(g_muw.action_btn)) return;
    if (g_strcmp0(mode, "cancel") == 0) {
        gtk_widget_remove_css_class(g_muw.action_btn, "mac-update-btn");
        gtk_widget_add_css_class(g_muw.action_btn, "mac-update-cancel-btn");
        gtk_widget_set_size_request(g_muw.action_btn, 24, 24);
        GtkWidget *x_ico = gtk_image_new_from_icon_name("window-close-symbolic");
        gtk_image_set_pixel_size(GTK_IMAGE(x_ico), 12);
        gtk_button_set_child(GTK_BUTTON(g_muw.action_btn), x_ico);
        gtk_widget_set_tooltip_text(g_muw.action_btn, mac_upd_tr("Скасувати", "Отмена", "Cancel"));
        gtk_widget_set_sensitive(g_muw.action_btn, TRUE);
    } else {
        gtk_widget_remove_css_class(g_muw.action_btn, "mac-update-cancel-btn");
        gtk_widget_add_css_class(g_muw.action_btn, "mac-update-btn");
        gtk_widget_set_size_request(g_muw.action_btn, -1, -1);
        gtk_button_set_label(GTK_BUTTON(g_muw.action_btn), label ? label : mac_upd_tr("Оновити зараз", "Обновить сейчас", "Update Now"));
        gtk_widget_set_tooltip_text(g_muw.action_btn, NULL);
    }
}

static void mac_update_set_check_button_mode(const char *label, gboolean sensitive)
{
    if (!g_muw.check_btn || !GTK_IS_BUTTON(g_muw.check_btn)) return;
    gtk_button_set_label(GTK_BUTTON(g_muw.check_btn), label ? label : mac_upd_tr("Перевірити оновлення", "Проверить обновления", "Check for Updates"));
    gtk_widget_set_sensitive(g_muw.check_btn, sensitive);
}

static void mac_update_stop_poll(void)
{
    if (g_muw.poll_id > 0) {
        g_source_remove(g_muw.poll_id);
        g_muw.poll_id = 0;
    }
}

static void mac_update_refresh_ui(void);

static void mac_update_restore_idle(void)
{
    mac_update_stop_poll();
    g_muw.action_state = MAC_UPD_STATE_IDLE;
    if (g_muw.prog_revealer)
        gtk_revealer_set_reveal_child(GTK_REVEALER(g_muw.prog_revealer), FALSE);
    if (g_muw.sub_lbl)
        gtk_widget_set_visible(g_muw.sub_lbl, TRUE);
    if (g_muw.desc_revealer && g_muw.has_update)
        gtk_revealer_set_reveal_child(GTK_REVEALER(g_muw.desc_revealer), TRUE);
    mac_update_refresh_ui();
}

static gboolean mac_update_poll_progress_cb(gpointer user_data G_GNUC_UNUSED)
{
    if (!g_mac_update_page || g_muw.action_state != MAC_UPD_STATE_RUNNING) {
        g_muw.poll_id = 0;
        return G_SOURCE_REMOVE;
    }

    const char *home = g_get_home_dir();
    char *p = g_build_filename(home, ".cache", "macw1y", "update-progress.json", NULL);
    JsonParser *parser = json_parser_new();
    if (g_file_test(p, G_FILE_TEST_EXISTS) && json_parser_load_from_file(parser, p, NULL)) {
        JsonNode *root = json_parser_get_root(parser);
        if (root && JSON_NODE_HOLDS_OBJECT(root)) {
            JsonObject *obj = json_node_get_object(root);
            const char *phase = json_object_has_member(obj, "phase") ? json_object_get_string_member(obj, "phase") : "";
            double prog = json_object_has_member(obj, "progress") ? json_object_get_double_member(obj, "progress") : 0.0;
            const char *title = json_object_has_member(obj, "title") ? json_object_get_string_member(obj, "title") : "";
            const char *eta = json_object_has_member(obj, "eta") ? json_object_get_string_member(obj, "eta") : "";

            if (g_strcmp0(phase, "cancelled") == 0) {
                g_object_unref(parser);
                g_free(p);
                mac_update_restore_idle();
                return G_SOURCE_REMOVE;
            }
            if (g_strcmp0(phase, "error") == 0) {
                if (title && title[0]) gtk_label_set_text(GTK_LABEL(g_muw.title_lbl), title);
                if (eta && eta[0]) gtk_label_set_text(GTK_LABEL(g_muw.eta_lbl), eta);
                gtk_progress_bar_set_fraction(GTK_PROGRESS_BAR(g_muw.prog_bar), 0.0);
                g_muw.action_state = MAC_UPD_STATE_IDLE;
                mac_update_set_button_mode("text", mac_upd_tr("Спробувати знову", "Попробовать снова", "Try Again"));
                gtk_widget_set_sensitive(g_muw.action_btn, TRUE);
                g_object_unref(parser);
                g_free(p);
                g_muw.poll_id = 0;
                return G_SOURCE_REMOVE;
            }
            if (title && title[0]) gtk_label_set_text(GTK_LABEL(g_muw.title_lbl), title);
            if (eta && eta[0]) gtk_label_set_text(GTK_LABEL(g_muw.eta_lbl), eta);
            gtk_progress_bar_set_fraction(GTK_PROGRESS_BAR(g_muw.prog_bar), CLAMP(prog, 0.0, 1.0));

            if (g_strcmp0(phase, "ready") == 0) {
                g_muw.action_state = MAC_UPD_STATE_READY;
                gtk_progress_bar_set_fraction(GTK_PROGRESS_BAR(g_muw.prog_bar), 1.0);
                mac_update_set_button_mode("text", mac_upd_tr("Перезапустити", "Перезапустить", "Restart Now"));
                gtk_widget_set_sensitive(g_muw.action_btn, TRUE);
                g_object_unref(parser);
                g_free(p);
                g_muw.poll_id = 0;
                return G_SOURCE_REMOVE;
            }
        }
    }
    g_object_unref(parser);
    g_free(p);
    return G_SOURCE_CONTINUE;
}

static void mac_update_refresh_ui(void)
{
    if (!g_mac_update_page) return;
    const char *home = g_get_home_dir();
    char *p = g_build_filename(home, ".cache", "macw1y", "update-details.json", NULL);

    char *installed = NULL, *latest = NULL;
    gboolean has_upd = mac_update_read_status(&installed, &latest);
    char *icon_path = NULL;
    char *archive_size = NULL;
    char *latest_body = NULL;
    JsonArray *older_arr = NULL;
    JsonObject *images_obj = NULL;

    JsonParser *parser = json_parser_new();
    if (g_file_test(p, G_FILE_TEST_EXISTS) && json_parser_load_from_file(parser, p, NULL)) {
        JsonNode *root = json_parser_get_root(parser);
        if (root && JSON_NODE_HOLDS_OBJECT(root)) {
            JsonObject *obj = json_node_get_object(root);
            if (json_object_has_member(obj, "has_update"))
                has_upd = json_object_get_boolean_member(obj, "has_update");
            if (json_object_has_member(obj, "installed")) {
                g_free(installed);
                installed = g_strdup(json_object_get_string_member(obj, "installed"));
            }
            if (json_object_has_member(obj, "latest")) {
                g_free(latest);
                latest = g_strdup(json_object_get_string_member(obj, "latest"));
            }
            if (json_object_has_member(obj, "icon_path"))
                icon_path = g_strdup(json_object_get_string_member(obj, "icon_path"));
            if (json_object_has_member(obj, "archive_size"))
                archive_size = g_strdup(json_object_get_string_member(obj, "archive_size"));
            if (json_object_has_member(obj, "latest_body"))
                latest_body = g_strdup(json_object_get_string_member(obj, "latest_body"));
            if (json_object_has_member(obj, "older_releases"))
                older_arr = json_object_get_array_member(obj, "older_releases");
            if (json_object_has_member(obj, "images"))
                images_obj = json_object_get_object_member(obj, "images");
        }
    }

    g_muw.has_update = has_upd;
    g_free(g_muw.latest_ver);
    g_muw.latest_ver = g_strdup(latest);

    /* Do not clobber active download/ready UI */
    if (g_muw.action_state != MAC_UPD_STATE_IDLE) {
        char *inst_txt = g_strdup_printf("macW1Y %s", installed);
        gtk_label_set_text(GTK_LABEL(g_muw.installed_val_lbl), inst_txt);
        g_free(inst_txt);
        mac_update_sync_sidebar_badge();
        g_object_unref(parser);
        g_free(p);
        g_free(installed);
        g_free(latest);
        g_free(icon_path);
        g_free(archive_size);
        g_free(latest_body);
        return;
    }

    /* Clear icon_box */
    GtkWidget *child;
    while ((child = gtk_widget_get_first_child(g_muw.icon_box)) != NULL)
        gtk_box_remove(GTK_BOX(g_muw.icon_box), child);

    if (has_upd) {
        const char *ic = (icon_path && g_file_test(icon_path, G_FILE_TEST_EXISTS))
                         ? icon_path
                         : "/usr/share/mactheme/assets/golden_gate_circle.png";
        GtkWidget *img = g_file_test(ic, G_FILE_TEST_EXISTS)
                         ? gtk_image_new_from_file(ic)
                         : gtk_image_new_from_icon_name("software-update-available-symbolic");
        gtk_image_set_pixel_size(GTK_IMAGE(img), 40);
        gtk_box_append(GTK_BOX(g_muw.icon_box), img);

        char *t = g_strdup_printf("macW1Y %s", latest);
        gboolean has_size = (archive_size && archive_size[0] && g_strcmp0(archive_size, "—") != 0 && g_strcmp0(archive_size, "-") != 0);
        char *s = has_size
                  ? g_strdup_printf("%s — %s", latest, archive_size)
                  : g_strdup(latest);
        gtk_label_set_text(GTK_LABEL(g_muw.title_lbl), t);
        gtk_label_set_text(GTK_LABEL(g_muw.sub_lbl), s);
        gtk_widget_set_visible(g_muw.sub_lbl, TRUE);
        mac_update_set_check_button_mode(g_muw.checking ? mac_upd_tr("Перевірка...", "Проверка...", "Checking...") : mac_upd_tr("Перевірити оновлення", "Проверить обновления", "Check for Updates"), !g_muw.checking);
        mac_update_set_button_mode("text", mac_upd_tr("Оновити зараз", "Обновить сейчас", "Update Now"));
        gtk_widget_set_sensitive(g_muw.action_btn, !g_muw.checking);
        g_free(t);
        g_free(s);
    } else {
        GtkWidget *da = gtk_drawing_area_new();
        gtk_widget_set_size_request(da, 40, 40);
        gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(da), draw_mac_uptodate_check, NULL, NULL);
        gtk_box_append(GTK_BOX(g_muw.icon_box), da);

        char *s = g_strdup_printf("macW1Y %s", installed);
        gtk_label_set_text(GTK_LABEL(g_muw.title_lbl), mac_upd_tr("Ваш macW1Y оновлений", "Ваш macW1Y обновлён", "Your macW1Y is up to date"));
        gtk_label_set_text(GTK_LABEL(g_muw.sub_lbl), s);
        gtk_widget_set_visible(g_muw.sub_lbl, TRUE);
        mac_update_set_check_button_mode(g_muw.checking ? mac_upd_tr("Перевірка...", "Проверка...", "Checking...") : mac_upd_tr("Перевірити оновлення", "Проверить обновления", "Check for Updates"), !g_muw.checking);
        mac_update_set_button_mode("text", mac_upd_tr("Оновити зараз", "Обновить сейчас", "Update Now"));
        gtk_widget_set_sensitive(g_muw.action_btn, FALSE);
        g_free(s);
    }

    gtk_revealer_set_reveal_child(GTK_REVEALER(g_muw.desc_revealer), has_upd);
    gtk_revealer_set_reveal_child(GTK_REVEALER(g_muw.prog_revealer), FALSE);

    while ((child = gtk_widget_get_first_child(g_muw.md_box)) != NULL)
        gtk_box_remove(GTK_BOX(g_muw.md_box), child);

    if (has_upd) {
        if (latest_body && latest_body[0]) {
            mac_update_render_markdown_block(GTK_BOX(g_muw.md_box), latest_body, images_obj);
        } else {
            GtkWidget *empty_lbl = gtk_label_new(mac_upd_tr("Доступна нова версія macW1Y.", "Доступна новая версия macW1Y.", "A new version of macW1Y is available."));
            gtk_widget_set_halign(empty_lbl, GTK_ALIGN_START);
            gtk_widget_add_css_class(empty_lbl, "mac-update-md-p");
            gtk_box_append(GTK_BOX(g_muw.md_box), empty_lbl);
        }

        if (older_arr && json_array_get_length(older_arr) > 0) {
            GtkWidget *older_box = gtk_box_new(GTK_ORIENTATION_VERTICAL, 6);
            gtk_widget_set_visible(older_box, FALSE);
            gtk_widget_set_margin_top(older_box, 8);
            guint n_old = json_array_get_length(older_arr);
            for (guint i = 0; i < n_old; i++) {
                JsonObject *ro = json_array_get_object_element(older_arr, i);
                const char *tag = json_object_get_string_member(ro, "tag");
                const char *body = json_object_get_string_member(ro, "body");
                char *hdr = g_strdup_printf("<b>macW1Y %s</b>", tag ? tag : "");
                GtkWidget *hl = gtk_label_new(NULL);
                gtk_label_set_markup(GTK_LABEL(hl), hdr);
                gtk_widget_set_halign(hl, GTK_ALIGN_START);
                gtk_widget_set_margin_top(hl, 6);
                gtk_box_append(GTK_BOX(older_box), hl);
                g_free(hdr);
                if (body && body[0])
                    mac_update_render_markdown_block(GTK_BOX(older_box), body, images_obj);
            }

            GtkWidget *link_btn = gtk_button_new_with_label(mac_upd_tr("Старіші оновлення", "Предыдущие обновления", "Older Updates"));
            gtk_widget_add_css_class(link_btn, "flat");
            gtk_widget_add_css_class(link_btn, "mac-update-link-btn");
            gtk_widget_set_halign(link_btn, GTK_ALIGN_START);
            g_signal_connect(link_btn, "clicked", G_CALLBACK(on_older_updates_clicked), older_box);
            gtk_box_append(GTK_BOX(g_muw.md_box), link_btn);
            gtk_box_append(GTK_BOX(g_muw.md_box), older_box);
        }
    }

    char *inst_txt = g_strdup_printf("macW1Y %s", installed);
    gtk_label_set_text(GTK_LABEL(g_muw.installed_val_lbl), inst_txt);
    g_free(inst_txt);

    mac_update_sync_sidebar_badge();

    g_object_unref(parser);
    g_free(p);
    g_free(installed);
    g_free(latest);
    g_free(icon_path);
    g_free(archive_size);
    g_free(latest_body);
}

static void on_fetch_details_done(GObject *src, GAsyncResult *res, gpointer data G_GNUC_UNUSED)
{
    GSubprocess *proc = G_SUBPROCESS(src);
    g_subprocess_wait_finish(proc, res, NULL);
    g_object_unref(proc);
    g_muw.checking = FALSE;
    mac_update_refresh_ui();
}

static void mac_update_trigger_check(gboolean force)
{
    if (g_muw.checking || g_muw.action_state != MAC_UPD_STATE_IDLE) return;
    g_muw.checking = TRUE;
    mac_update_refresh_ui();
    const char *argv[] = {"/usr/local/bin/mac-update-checker", force ? "--force-check" : "--fetch-details", NULL};
    GSubprocess *proc = g_subprocess_newv(argv, G_SUBPROCESS_FLAGS_NONE, NULL);
    if (proc) {
        g_subprocess_wait_async(proc, NULL, on_fetch_details_done, NULL);
    } else {
        g_muw.checking = FALSE;
        mac_update_refresh_ui();
    }
}

static void on_mac_update_check_clicked(GtkButton *btn G_GNUC_UNUSED, gpointer data G_GNUC_UNUSED)
{
    mac_update_trigger_check(TRUE);
}

static void on_mac_update_action_clicked(GtkButton *btn G_GNUC_UNUSED, gpointer data G_GNUC_UNUSED)
{
    if (g_muw.action_state == MAC_UPD_STATE_RUNNING) {
        const char *argv[] = {"/usr/local/bin/mac-update-checker", "--cancel", NULL};
        g_subprocess_newv(argv, G_SUBPROCESS_FLAGS_NONE, NULL);
        mac_update_restore_idle();
        return;
    }
    if (g_muw.action_state == MAC_UPD_STATE_READY) {
        const char *argv[] = {"/usr/local/bin/mac-update-checker", "--reboot-install", NULL};
        g_subprocess_newv(argv, G_SUBPROCESS_FLAGS_NONE, NULL);
        return;
    }
    if (g_muw.has_update) {
        g_muw.action_state = MAC_UPD_STATE_RUNNING;
        /* Collapse changelog smoothly, show progress bar + ETA, morph button to circular X */
        gtk_revealer_set_reveal_child(GTK_REVEALER(g_muw.desc_revealer), FALSE);
        gtk_widget_set_visible(g_muw.sub_lbl, FALSE);
        gtk_revealer_set_reveal_child(GTK_REVEALER(g_muw.prog_revealer), TRUE);
        char *t = g_strdup_printf(mac_upd_tr("Завантаження macW1Y %s...", "Загрузка macW1Y %s...", "Downloading macW1Y %s..."), g_muw.latest_ver ? g_muw.latest_ver : "");
        gtk_label_set_text(GTK_LABEL(g_muw.title_lbl), t);
        g_free(t);
        gtk_label_set_text(GTK_LABEL(g_muw.eta_lbl), mac_upd_tr("Підготовка до завантаження...", "Подготовка к загрузке...", "Preparing download..."));
        gtk_progress_bar_set_fraction(GTK_PROGRESS_BAR(g_muw.prog_bar), 0.02);
        mac_update_set_button_mode("cancel", NULL);

        const char *argv[] = {"/usr/local/bin/mac-update-checker", "--download-prepare", NULL};
        g_subprocess_newv(argv, G_SUBPROCESS_FLAGS_NONE, NULL);

        mac_update_stop_poll();
        g_muw.poll_id = g_timeout_add(100, mac_update_poll_progress_cb, NULL);
    }
}

static void on_mac_update_page_map(GtkWidget *w G_GNUC_UNUSED, gpointer d G_GNUC_UNUSED)
{
    mac_update_trigger_check(FALSE);
}

static GtkWidget *get_mac_update_page(void)
{
    if (g_mac_update_page) return g_mac_update_page;

    GtkWidget *page = GTK_WIDGET(adw_navigation_page_new(gtk_box_new(GTK_ORIENTATION_VERTICAL, 0), mac_upd_tr("Оновлення macW1Y", "Обновление macW1Y", "macW1Y Update")));
    adw_navigation_page_set_tag(ADW_NAVIGATION_PAGE(page), "mac-update");
    g_object_ref(page);

    GtkWidget *tv = adw_toolbar_view_new();
    adw_toolbar_view_set_top_bar_style(ADW_TOOLBAR_VIEW(tv), ADW_TOOLBAR_FLAT);
    GtkWidget *hb = adw_header_bar_new();
    gtk_widget_add_css_class(hb, "flat");
    adw_toolbar_view_add_top_bar(ADW_TOOLBAR_VIEW(tv), hb);

    GtkWidget *pref_page = adw_preferences_page_new();
    gtk_widget_set_margin_start(pref_page, 0);
    gtk_widget_set_margin_end(pref_page, 0);
    GtkWidget *grp_main = adw_preferences_group_new();
    gtk_widget_set_margin_start(grp_main, 0);
    gtk_widget_set_margin_end(grp_main, 0);
    GtkWidget *card = gtk_box_new(GTK_ORIENTATION_VERTICAL, 0);
    gtk_widget_add_css_class(card, "mac-update-card");

    /* Top row */
    GtkWidget *top_row = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 12);
    gtk_widget_add_css_class(top_row, "mac-update-top-row");

    g_muw.icon_box = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
    gtk_widget_set_valign(g_muw.icon_box, GTK_ALIGN_CENTER);
    gtk_box_append(GTK_BOX(top_row), g_muw.icon_box);

    GtkWidget *txt_col = gtk_box_new(GTK_ORIENTATION_VERTICAL, 3);
    gtk_widget_set_hexpand(txt_col, TRUE);
    gtk_widget_set_valign(txt_col, GTK_ALIGN_CENTER);
    g_muw.title_lbl = gtk_label_new(mac_upd_tr("Перевірка оновлень...", "Проверка обновлений...", "Checking for updates..."));
    gtk_widget_set_halign(g_muw.title_lbl, GTK_ALIGN_START);
    gtk_widget_add_css_class(g_muw.title_lbl, "mac-update-title");
    g_muw.sub_lbl = gtk_label_new("");
    gtk_widget_set_halign(g_muw.sub_lbl, GTK_ALIGN_START);
    gtk_widget_add_css_class(g_muw.sub_lbl, "mac-update-sub");
    gtk_box_append(GTK_BOX(txt_col), g_muw.title_lbl);
    gtk_box_append(GTK_BOX(txt_col), g_muw.sub_lbl);

    /* Animated progress bar + ETA inside top row */
    g_muw.prog_revealer = gtk_revealer_new();
    gtk_revealer_set_transition_type(GTK_REVEALER(g_muw.prog_revealer), GTK_REVEALER_TRANSITION_TYPE_CROSSFADE);
    gtk_revealer_set_transition_duration(GTK_REVEALER(g_muw.prog_revealer), 220);
    gtk_revealer_set_reveal_child(GTK_REVEALER(g_muw.prog_revealer), FALSE);
    GtkWidget *prog_box = gtk_box_new(GTK_ORIENTATION_VERTICAL, 4);
    gtk_widget_set_hexpand(prog_box, TRUE);
    g_muw.prog_bar = gtk_progress_bar_new();
    gtk_widget_set_hexpand(g_muw.prog_bar, TRUE);
    gtk_widget_add_css_class(g_muw.prog_bar, "mac-update-progress");
    g_muw.eta_lbl = gtk_label_new("");
    gtk_widget_set_halign(g_muw.eta_lbl, GTK_ALIGN_START);
    gtk_widget_add_css_class(g_muw.eta_lbl, "mac-update-sub");
    gtk_box_append(GTK_BOX(prog_box), g_muw.prog_bar);
    gtk_box_append(GTK_BOX(prog_box), g_muw.eta_lbl);
    gtk_revealer_set_child(GTK_REVEALER(g_muw.prog_revealer), prog_box);
    gtk_box_append(GTK_BOX(txt_col), g_muw.prog_revealer);

    gtk_box_append(GTK_BOX(top_row), txt_col);

    GtkWidget *actions = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
    gtk_widget_set_valign(actions, GTK_ALIGN_CENTER);
    g_muw.check_btn = gtk_button_new_with_label(mac_upd_tr("Перевірити оновлення", "Проверить обновления", "Check for Updates"));
    gtk_widget_add_css_class(g_muw.check_btn, "mac-update-btn");
    gtk_widget_add_css_class(g_muw.check_btn, "mac-update-check-btn");
    gtk_widget_set_valign(g_muw.check_btn, GTK_ALIGN_CENTER);
    g_signal_connect(g_muw.check_btn, "clicked", G_CALLBACK(on_mac_update_check_clicked), NULL);
    gtk_box_append(GTK_BOX(actions), g_muw.check_btn);

    g_muw.action_btn = gtk_button_new_with_label(mac_upd_tr("Оновити зараз", "Обновить сейчас", "Update Now"));
    gtk_widget_set_valign(g_muw.action_btn, GTK_ALIGN_CENTER);
    gtk_widget_add_css_class(g_muw.action_btn, "mac-update-btn");
    g_signal_connect(g_muw.action_btn, "clicked", G_CALLBACK(on_mac_update_action_clicked), NULL);
    gtk_box_append(GTK_BOX(actions), g_muw.action_btn);
    gtk_box_append(GTK_BOX(top_row), actions);
    gtk_box_append(GTK_BOX(card), top_row);

    /* Collapsible changelog section (animates smoothly on "Оновити зараз") */
    g_muw.desc_revealer = gtk_revealer_new();
    gtk_revealer_set_transition_type(GTK_REVEALER(g_muw.desc_revealer), GTK_REVEALER_TRANSITION_TYPE_SLIDE_DOWN);
    gtk_revealer_set_transition_duration(GTK_REVEALER(g_muw.desc_revealer), 280);
    gtk_revealer_set_reveal_child(GTK_REVEALER(g_muw.desc_revealer), FALSE);
    GtkWidget *desc_box = gtk_box_new(GTK_ORIENTATION_VERTICAL, 0);

    g_muw.sep1 = gtk_separator_new(GTK_ORIENTATION_HORIZONTAL);
    gtk_box_append(GTK_BOX(desc_box), g_muw.sep1);

    g_muw.scroll_win = gtk_scrolled_window_new();
    gtk_scrolled_window_set_policy(GTK_SCROLLED_WINDOW(g_muw.scroll_win), GTK_POLICY_NEVER, GTK_POLICY_AUTOMATIC);
    gtk_scrolled_window_set_propagate_natural_height(GTK_SCROLLED_WINDOW(g_muw.scroll_win), FALSE);
    gtk_scrolled_window_set_min_content_height(GTK_SCROLLED_WINDOW(g_muw.scroll_win), 220);
    gtk_scrolled_window_set_max_content_height(GTK_SCROLLED_WINDOW(g_muw.scroll_win), 220);
    gtk_widget_set_size_request(g_muw.scroll_win, -1, 220);

    g_muw.md_box = gtk_box_new(GTK_ORIENTATION_VERTICAL, 6);
    gtk_widget_add_css_class(g_muw.md_box, "mac-update-md-box");
    gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(g_muw.scroll_win), g_muw.md_box);
    gtk_box_append(GTK_BOX(desc_box), g_muw.scroll_win);

    g_muw.sep2 = gtk_separator_new(GTK_ORIENTATION_HORIZONTAL);
    gtk_box_append(GTK_BOX(desc_box), g_muw.sep2);

    g_muw.note_lbl = gtk_label_new(mac_upd_tr("Після завантаження це оновлення триватиме кілька хвилин для встановлення.", "После загрузки установка этого обновления займёт несколько минут.", "After downloading, this update will take a few minutes to install."));
    gtk_widget_set_halign(g_muw.note_lbl, GTK_ALIGN_START);
    gtk_label_set_wrap(GTK_LABEL(g_muw.note_lbl), TRUE);
    gtk_widget_add_css_class(g_muw.note_lbl, "mac-update-sub");
    gtk_widget_add_css_class(g_muw.note_lbl, "mac-update-note");
    gtk_box_append(GTK_BOX(desc_box), g_muw.note_lbl);

    gtk_revealer_set_child(GTK_REVEALER(g_muw.desc_revealer), desc_box);
    gtk_box_append(GTK_BOX(card), g_muw.desc_revealer);

    adw_preferences_group_add(ADW_PREFERENCES_GROUP(grp_main), card);
    adw_preferences_page_add(ADW_PREFERENCES_PAGE(pref_page), ADW_PREFERENCES_GROUP(grp_main));

    /* Installed row card */
    GtkWidget *grp_inst = adw_preferences_group_new();
    gtk_widget_set_margin_start(grp_inst, 0);
    gtk_widget_set_margin_end(grp_inst, 0);
    GtkWidget *inst_row = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
    gtk_widget_add_css_class(inst_row, "mac-update-card");
    gtk_widget_add_css_class(inst_row, "mac-update-inst-card");
    GtkWidget *inst_k = gtk_label_new(mac_upd_tr("Встановлено", "Установлено", "Installed"));
    gtk_widget_set_halign(inst_k, GTK_ALIGN_START);
    gtk_widget_set_hexpand(inst_k, TRUE);
    gtk_widget_add_css_class(inst_k, "mac-update-title");
    g_muw.installed_val_lbl = gtk_label_new("macW1Y 0.8.1");
    gtk_widget_set_halign(g_muw.installed_val_lbl, GTK_ALIGN_END);
    gtk_widget_add_css_class(g_muw.installed_val_lbl, "mac-update-sub");
    gtk_box_append(GTK_BOX(inst_row), inst_k);
    gtk_box_append(GTK_BOX(inst_row), g_muw.installed_val_lbl);
    adw_preferences_group_add(ADW_PREFERENCES_GROUP(grp_inst), inst_row);
    adw_preferences_page_add(ADW_PREFERENCES_PAGE(pref_page), ADW_PREFERENCES_GROUP(grp_inst));

    /* License / GitHub Repo footer card */
    GtkWidget *grp_lic = adw_preferences_group_new();
    gtk_widget_set_margin_start(grp_lic, 0);
    gtk_widget_set_margin_end(grp_lic, 0);
    GtkWidget *lic_card = gtk_box_new(GTK_ORIENTATION_VERTICAL, 0);
    gtk_widget_add_css_class(lic_card, "mac-update-card");
    gtk_widget_add_css_class(lic_card, "mac-update-lic-card");
    GtkWidget *lic_lbl = gtk_label_new(NULL);
    gtk_label_set_markup(GTK_LABEL(lic_lbl),
        mac_upd_tr(
            "Система отримує оновлення безпосередньо з репозиторію GitHub. Це вільне програмне забезпечення під ліцензією GNU GPL-3.0. "
            "<a href=\"https://github.com/w1nyear/macW1Y-GTK-Theme/tree/main\">GitHub Repo</a>",
            "Система получает обновления напрямую из репозитория GitHub. Это свободное программное обеспечение под лицензией GNU GPL-3.0. "
            "<a href=\"https://github.com/w1nyear/macW1Y-GTK-Theme/tree/main\">GitHub Repo</a>",
            "Updates are fetched directly from the GitHub repository. Free software under the GNU GPL-3.0 license. "
            "<a href=\"https://github.com/w1nyear/macW1Y-GTK-Theme/tree/main\">GitHub Repo</a>"));
    gtk_label_set_wrap(GTK_LABEL(lic_lbl), TRUE);
    gtk_label_set_xalign(GTK_LABEL(lic_lbl), 0.0);
    gtk_widget_add_css_class(lic_lbl, "mac-update-footer");
    gtk_box_append(GTK_BOX(lic_card), lic_lbl);
    adw_preferences_group_add(ADW_PREFERENCES_GROUP(grp_lic), lic_card);
    adw_preferences_page_add(ADW_PREFERENCES_PAGE(pref_page), ADW_PREFERENCES_GROUP(grp_lic));

    expand_clamps_recursive(pref_page);

    adw_toolbar_view_set_content(ADW_TOOLBAR_VIEW(tv), pref_page);
    adw_navigation_page_set_child(ADW_NAVIGATION_PAGE(page), tv);

    g_mac_update_page = page;
    g_signal_connect(page, "map", G_CALLBACK(on_mac_update_page_map), NULL);
    mac_update_refresh_ui();
    return g_mac_update_page;
}

static void open_mac_update_page_in_split_view(AdwNavigationSplitView *split_view)
{
    if (!split_view) split_view = g_mac_update_split_view;
    if (!split_view) return;
    GtkWidget *page = get_mac_update_page();
    if (!page) return;
    adw_navigation_split_view_set_content(split_view, ADW_NAVIGATION_PAGE(page));
    adw_navigation_split_view_set_show_content(split_view, TRUE);
    update_window_active_panel_id(split_view, "mac-update");
    schedule_update_panel_headerbar(split_view);
}

static gboolean open_mac_update_page_idle_cb(gpointer data)
{
    open_mac_update_page_in_split_view(ADW_NAVIGATION_SPLIT_VIEW(data));
    return G_SOURCE_REMOVE;
}

static GtkWidget *find_widget_by_buildable_id(GtkWidget *w, const char *target_id)
{
    if (!w || !target_id) return NULL;
    if (GTK_IS_BUILDABLE(w)) {
        const char *bid = gtk_buildable_get_buildable_id(GTK_BUILDABLE(w));
        if (bid && g_strcmp0(bid, target_id) == 0) return w;
    }
    for (GtkWidget *c = gtk_widget_get_first_child(w); c != NULL; c = gtk_widget_get_next_sibling(c)) {
        GtkWidget *found = find_widget_by_buildable_id(c, target_id);
        if (found) return found;
    }
    return NULL;
}

static void on_system_mac_update_row_activated(AdwActionRow *row G_GNUC_UNUSED, gpointer user_data)
{
    open_mac_update_page_in_split_view(ADW_NAVIGATION_SPLIT_VIEW(user_data));
}
