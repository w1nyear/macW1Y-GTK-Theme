/* SPDX-License-Identifier: GPL-3.0-or-later */
/* macOS Tahoe look of System Settings: coloured sidebar tiles, floating glass
 * sidebar, grouped cards, and the "Desktop & Dock" page. Included by
 * libmac_settings.c. */

static gboolean tahoe_ru(void) { return g_strcmp0(mac_get_locale(), "ru") == 0; }
#include "mac_tahoe_uk.h"
static const char *tahoe_say(const char *ru, const char *en) {
    const char *l = mac_get_locale();
    if (!g_strcmp0(l, "ru")) return ru;
    return !g_strcmp0(l, "uk") ? tahoe_uk(ru, en) : en;
}
#define T_(ru, en) tahoe_say((ru), (en))

typedef struct { const char *id, *icon, *top, *bottom, *ru, *en; } TahoePanel;
static const TahoePanel TAHOE_PANELS[] = {
    /* the order of the sidebar */
    { "wifi", "network-wireless-symbolic", "#4aa3ff", "#0a72f5", "Wi-Fi", "Wi-Fi" },
    { "bluetooth", "bluetooth-active-symbolic", "#4aa3ff", "#0a72f5", "Bluetooth", "Bluetooth" },
    { "network", "tahoe-network-symbolic", "#4aa3ff", "#0a72f5", "Сеть", "Network" },
    { "wwan", "network-cellular-signal-excellent-symbolic", "#7fdc7f", "#4bbf55", "Сотовые данные", "Cellular" },
    { "power", "tahoe-energy-symbolic", "#7fdc7f", "#4bbf55", "Энергия", "Energy" },
    { "system", "tahoe-general-symbolic", "#b4b3b8", "#8d8c91", "Основные", "General" },
    { "universal-access", "tahoe-accessibility-symbolic", "#4aa3ff", "#0a72f5", "Универсальный доступ", "Accessibility" },
    { "appearance", "tahoe-appearance-symbolic", "#3a3a3a", "#0a0a0a", "Оформление", "Appearance" },
    { "menubar", "tahoe-menubar-symbolic", "#b4b3b8", "#8d8c91", "Строка меню", "Menu Bar" },
    { "dock", "tahoe-dock-symbolic", "#3a3a3a", "#0a0a0a", "Рабочий стол и Dock", "Desktop & Dock" },
    { "display", "tahoe-displays-symbolic", "#4aa3ff", "#0a72f5", "Дисплеи", "Displays" },
    { "search", "tahoe-spotlight-symbolic", "#4aa3ff", "#0a72f5", "Spotlight", "Spotlight" },
    { "wallpaper", "tahoe-wallpaper-symbolic", "#7fd6f5", "#35a9d8", "Обои", "Wallpaper" },
    { "notifications", "tahoe-notifications-symbolic", "#ff6b62", "#f5362b", "Уведомления", "Notifications" },
    { "sound", "tahoe-sound-symbolic", "#ff6b7b", "#f03a4e", "Звук", "Sound" },
    { "focus", "tahoe-focus-symbolic", "#8480f2", "#5650d8", "Фокусирование", "Focus" },
    { "wellbeing", "tahoe-screentime-symbolic", "#8480f2", "#5650d8", "Экранное время", "Screen Time" },
    { "lockscreen", "tahoe-lockscreen-symbolic", "#3a3a3a", "#0a0a0a", "Экран блокировки", "Lock Screen" },
    { "privacy", "tahoe-privacy-symbolic", "#4aa3ff", "#0a72f5", "Конфиденциальность и безопасность", "Privacy & Security" },
    { "password", "tahoe-password-symbolic", "#b4b3b8", "#8d8c91", "Пароль для входа", "Login Password" },
    { "users", "tahoe-users-symbolic", "#4aa3ff", "#0a72f5", "Пользователи и группы", "Users & Groups" },
    { "online-accounts", "tahoe-accounts-symbolic", "#4aa3ff", "#0a72f5", "Учётные записи интернета", "Internet Accounts" },
    { "keyboard", "tahoe-keyboard-symbolic", "#b4b3b8", "#8d8c91", "Клавиатура", "Keyboard" },
    { "pointer", "tahoe-mouse-symbolic", "#b4b3b8", "#8d8c91", "Мышь", "Mouse" },
    { "mouse", "tahoe-trackpad-symbolic", "#b4b3b8", "#8d8c91", "Трекпад", "Trackpad" },
    { "printers", "tahoe-printers-symbolic", "#b4b3b8", "#8d8c91", "Принтеры и сканеры", "Printers & Scanners" },
    { "wacom", "input-tablet-symbolic", "#b4b3b8", "#8d8c91", "Графический планшет", "Graphics Tablet" },
    { "background", "tahoe-appearance-symbolic", "#3a3a3a", "#0a0a0a", "Фон", "Background" },
    { "mac-styling", "tahoe-glass-symbolic", "#7fd6f5", "#35a9d8", "Liquid Glass", "Liquid Glass" },
    { "multitasking", "tahoe-dock-symbolic", "#8480f2", "#5650d8", "Mission Control", "Mission Control" },
    { "widgets", "view-grid-symbolic", "#7fd6f5", "#35a9d8", "Виджеты", "Widgets" },
    { "color", "tahoe-displays-symbolic", "#ffb04a", "#f5860a", "Цветовой профиль", "Color" },
    { "sharing", "preferences-system-sharing-symbolic", "#b4b3b8", "#8d8c91", "Общий доступ", "Sharing" },
    { "applications", "tahoe-login-symbolic", "#b4b3b8", "#8d8c91", "Приложения и расширения", "Apps & Extensions" },
    { "login", "tahoe-login-symbolic", "#b4b3b8", "#8d8c91", "Объекты входа и расширения", "Login Items & Extensions" },
    { "storage", "tahoe-storage-symbolic", "#b4b3b8", "#8d8c91", "Хранилище", "Storage" },
    { "clock", "tahoe-clock-symbolic", "#b4b3b8", "#8d8c91", "Часы", "Clock" },
};

static const TahoePanel *tahoe_panel(const char *id) {
    for (gsize i = 0; id && i < G_N_ELEMENTS(TAHOE_PANELS); i++)
        if (g_strcmp0(TAHOE_PANELS[i].id, id) == 0) return &TAHOE_PANELS[i];
    return NULL;
}

static const char *tahoe_panel_title(const char *id) {
    const TahoePanel *p = tahoe_panel(id);
    return p ? T_(p->ru, p->en) : NULL;
}

static double tahoe_panel_rank(const char *id) {
    const TahoePanel *p = tahoe_panel(id);
    return p ? (double)(p - TAHOE_PANELS) : 500.0;
}

static void tahoe_tuck_row(GtkWidget *row, const char *id);
static void tahoe_list_look(AdwComboRow *row, const char *const *colors);
/* Icon names differ between themes: keep the panel's own icon when missing. */
static void tahoe_style_row(GtkWidget *row, const char *id) {
    const TahoePanel *p = tahoe_panel(id);
    if (!p || g_object_get_data(G_OBJECT(row), "tahoe_styled")) return;
    g_object_set_data(G_OBJECT(row), "tahoe_styled", GINT_TO_POINTER(1));
    GtkIconTheme *theme = gtk_icon_theme_get_for_display(gdk_display_get_default());
    tahoe_tuck_row(row, id);
    gboolean image_done = FALSE, label_done = FALSE;
    GQueue q = G_QUEUE_INIT;
    g_queue_push_tail(&q, row);
    while (!g_queue_is_empty(&q)) {
        GtkWidget *w = g_queue_pop_head(&q);
        if (!image_done && GTK_IS_IMAGE(w)) {
            image_done = TRUE;
            if (gtk_icon_theme_has_icon(theme, p->icon))
                gtk_image_set_from_icon_name(GTK_IMAGE(w), p->icon);
            gtk_image_set_pixel_size(GTK_IMAGE(w), 13);
            gtk_widget_add_css_class(w, "tahoe-tile");
            char *cls = g_strdup_printf("tahoe-tile-%s", p->id);
            gtk_widget_add_css_class(w, cls);
            g_free(cls);
        } else if (!label_done && GTK_IS_LABEL(w)) {
            label_done = TRUE;
            gtk_label_set_text(GTK_LABEL(w), T_(p->ru, p->en));
            gtk_label_set_wrap(GTK_LABEL(w), FALSE);
            gtk_label_set_ellipsize(GTK_LABEL(w), PANGO_ELLIPSIZE_END);
            gtk_widget_set_tooltip_text(w, NULL);
        } else {
            for (GtkWidget *c = gtk_widget_get_first_child(w); c; c = gtk_widget_get_next_sibling(c))
                g_queue_push_tail(&q, c);
        }
    }
    g_queue_clear(&q);
}

static void tahoe_init_css(void) {
    static gboolean done = FALSE;
    if (done) return;
    done = TRUE;
    GString *s = g_string_new(NULL);
#define W "window.mac-settings-window "
#define SB W ".mac-settings-sidebar "
#define ROW SB "list.mac-settings-sidebar-list row"
    for (gsize i = 0; i < G_N_ELEMENTS(TAHOE_PANELS); i++) {
        const TahoePanel *p = &TAHOE_PANELS[i];
        g_string_append_printf(s,
            ROW ":not(.mac-settings-account-row) image.tahoe-tile-%s, "
            ROW ":selected:not(.mac-settings-account-row) image.tahoe-tile-%s, "
            W ".mac-settings-content image.tahoe-tile.tahoe-tile-%s "
            "{ background: linear-gradient(to bottom, %s, %s); }\n",
            p->id, p->id, p->id, p->top, p->bottom);
    }
    static const char *const tones[][3] = { { "blue", "#4aa3ff", "#0a72f5" }, { "gray", "#b4b3b8", "#8d8c91" }, { "black", "#3a3a3a", "#0a0a0a" },
        { "red", "#ff6b62", "#f5362b" }, { "green", "#7fdc7f", "#4bbf55" }, { "orange", "#ffb04a", "#f5860a" } };
    for (gsize i = 0; i < G_N_ELEMENTS(tones); i++)
        g_string_append_printf(s, W ".mac-settings-content image.tahoe-tile.tahoe-tone-%s, dialog.tahoe-sheet image.tahoe-tile.tahoe-tone-%s { color: white; background: linear-gradient(to bottom, %s, %s); }\n",
            tones[i][0], tones[i][0], tones[i][1], tones[i][2]);
    g_string_append(s,
        ROW ":not(.mac-settings-account-row) image.tahoe-tile, "
        ROW ":selected:not(.mac-settings-account-row) image.tahoe-tile {"
        "  color: #ffffff; -gtk-icon-size: 14px; min-width: 20px; min-height: 20px;"
        "  padding: 0; margin: 0 -2px 0 0; border-radius: 5px;"
        "  box-shadow: none; }\n"
        ROW " { min-height: 32px; padding: 0 6px; margin: 0 11px 0 10px; border-radius: 8px; }\n"
        ROW ".mac-sidebar-group-start { margin-top: 13px; }\n"
        ROW ".mac-settings-account-row { min-height: 46px; padding: 0 3px; margin: 6px 11px 0 10px; }\n"
        ROW ":selected, " ROW ":selected:hover { background-color: mix(@accent_bg_color, #000000, 0.14); border-radius: 8px; }\n"
        ROW ":selected label, " ROW ":selected { color: @accent_fg_color; font-weight: 400; }\n"
        SB "list.mac-settings-sidebar-list { padding: 0 0 8px 0; }\n"
        /* The sidebar reaches the window edges; the shell blurs and dims what is behind it.
         * GNOME Shell knows its width: getSidebarWidth() in eval-helper. */
        W "navigation-split-view > widget.sidebar-pane, "
        W "navigation-split-view > widget:first-child {"
        "  margin: 0; border-radius: 0; border: none; background: none; box-shadow: none; }\n"
        W "navigation-split-view .mac-settings-sidebar {"
        "  padding: 8px 0 8px 8px; border-radius: 0; border: none; background: none; }\n"
        "window.mac-settings-window.mac-theme-dark navigation-split-view .mac-settings-sidebar {"
        "  background: none; box-shadow: inset -1px 0 0 0 rgba(0,0,0,0.34); }\n"
        "window.mac-settings-window.mac-theme-light navigation-split-view .mac-settings-sidebar {"
        "  background: none; box-shadow: inset -1px 0 0 0 rgba(0,0,0,0.10); }\n"
        "window.mac-settings-window.mac-theme-dark, window.mac-settings-window.mac-theme-dark > dialog-host, "
        "window.mac-settings-window.mac-theme-dark navigation-split-view, "
        "window.mac-settings-window.mac-theme-light, window.mac-settings-window.mac-theme-light > dialog-host, "
        "window.mac-settings-window.mac-theme-light navigation-split-view {"
        "  background: none; background-color: transparent; }\n"
        SB "toolbarview, " SB "toolbarview > .top-bar, " SB "toolbarview > .top-bar headerbar, "
        SB "headerbar, " SB "scrolledwindow, " SB "scrolledwindow > viewport, " SB "searchbar, " SB "searchbar > revealer > box {"
        "  background: transparent; background-color: transparent; box-shadow: none; border: none; }\n"
        SB "searchbar > revealer > box { padding: 7px 7px 0 5px; margin: 0; }\n"
        SB "searchbar entry, " SB "searchbar text, " SB "entry.search {"
        "  border-radius: 9999px; min-height: 27px; padding-top: 0; padding-bottom: 0; font-size: 13px; }\n"
        /* window and content */
        "window.mac-settings-window.mac-theme-dark .mac-settings-content, "
        "window.mac-settings-window.mac-theme-dark .mac-settings-content toolbarview, "
        "window.mac-settings-window.mac-theme-dark navigation-split-view > widget:last-child, "
        "window.mac-settings-window.mac-theme-dark .content-pane, "
        "window.mac-settings-window.mac-theme-dark .mac-settings-content navigation-view, "
        "window.mac-settings-window.mac-theme-dark .mac-settings-content navigation-view-page, "
        "window.mac-settings-window.mac-theme-dark .mac-settings-content scrolledwindow, "
        "window.mac-settings-window.mac-theme-dark .mac-settings-content scrolledwindow > viewport, "
        "window.mac-settings-window.mac-theme-dark .mac-settings-content preferencespage, "
        "window.mac-settings-window.mac-theme-dark .mac-settings-content toolbarview > .top-bar, "
        "window.mac-settings-window.mac-theme-dark .mac-settings-content headerbar {"
        "  background: #24282b; background-color: #24282b; }\n"
        "window.mac-settings-window.mac-theme-light .mac-settings-content, "
        "window.mac-settings-window.mac-theme-light .mac-settings-content toolbarview, "
        "window.mac-settings-window.mac-theme-light navigation-split-view > widget:last-child, "
        "window.mac-settings-window.mac-theme-light .content-pane, "
        "window.mac-settings-window.mac-theme-light .mac-settings-content navigation-view, "
        "window.mac-settings-window.mac-theme-light .mac-settings-content navigation-view-page, "
        "window.mac-settings-window.mac-theme-light .mac-settings-content scrolledwindow, "
        "window.mac-settings-window.mac-theme-light .mac-settings-content scrolledwindow > viewport, "
        "window.mac-settings-window.mac-theme-light .mac-settings-content preferencespage, "
        "window.mac-settings-window.mac-theme-light .mac-settings-content toolbarview > .top-bar, "
        "window.mac-settings-window.mac-theme-light .mac-settings-content headerbar {"
        "  background: #ffffff; background-color: #ffffff; border-bottom: none; }\n"
        W ".mac-settings-content list.boxed-list, " W ".mac-settings-content .card {"
        "  border-radius: 10px; border: none; box-shadow: none; }\n"
        "window.mac-settings-window.mac-theme-dark .mac-settings-content list.boxed-list, "
        "window.mac-settings-window.mac-theme-dark .mac-settings-content .card { background-color: #2b2e31; }\n"
        "window.mac-settings-window.mac-theme-light .mac-settings-content list.boxed-list, "
        "window.mac-settings-window.mac-theme-light .mac-settings-content .card { background-color: #f7f7f7; }\n"
        W ".mac-settings-content list.boxed-list > row { background-color: transparent; }\n"
        W ".mac-settings-content row.combo label, " W ".mac-settings-content row .title { font-weight: 400; }\n"
        );
    /* metrics of the original, in points */
#define C W ".mac-settings-content "
    g_string_append(s,
        W ".mac-settings-content-headerbar { min-height: 52px; padding: 0 8px; margin: 0; }\n"
        W ".mac-settings-content-headerbar > windowhandle > box { min-height: 52px; padding: 0; margin: 0; }\n"
        W ".mac-nav-header-box { margin: 0; border-spacing: 0; }\n"
        W ".mac-nav-pill > button, " W ".mac-nav-pill .mac-nav-btn { min-width: 35px; min-height: 34px; padding: 0; margin: 0; }\n"
        W ".mac-nav-pill separator { margin: 9px 0; }\n"
        "window.mac-settings-window.mac-theme-light .mac-settings-content .mac-nav-pill, "
        "window.mac-settings-window.mac-theme-light .mac-nav-pill.mac-nav-pill.mac-nav-pill {"
        "  background: #ffffff; border-color: rgba(0,0,0,0.03); box-shadow: 0 2px 12px rgba(0,0,0,0.10); }\n"
        W ".mac-panel-title-label { font-size: 15px; font-weight: 700; margin: 0; }\n"
        W ".mac-settings-sidebar headerbar { min-height: 44px; padding: 0; margin: 0; }\n"
        W ".mac-settings-sidebar headerbar windowcontrols { margin: -8px 0 0 -4px; }\n"
        W ".mac-settings-sidebar headerbar > windowhandle > box { min-height: 44px; padding: 0; margin: 0; }\n"
        C "preferencespage > scrolledwindow > viewport > clamp > box { margin: 0; padding: 0 20px 20px 20px; border-spacing: 10px; }\n"
        C "preferencesgroup, " C "preferencesgroup:first-child { margin: 0; padding: 0; }\n"
        C "preferencesgroup > box { margin: 0; border-spacing: 8px; }\n"
        C "list.boxed-list, " C "preferencespage list, " C "preferencesgroup.separate-rows list, " C ".card { margin: 0; }\n"
        C "preferencesgroup.tahoe-titled { margin-top: 20px; }\n"
        C "preferencesgroup.tahoe-titled:first-child { margin-top: 3px; }\n"
        C "preferencesgroup > box > box.header { margin: 0 10px; padding: 0; min-height: 18px; }\n"
        C "preferencesgroup .heading { font-size: 13px; font-weight: 700; }\n"
        C "preferencesgroup > box > box.header label:not(.heading), " C "preferencesgroup .description { font-size: 11px; font-weight: 400; opacity: 0.6; }\n"
        C "list.boxed-list > row, " C "list.boxed-list > row.activatable { min-height: 37px; padding: 0; margin: 0 10px; border-radius: 0; box-shadow: none; border: none; border-image: none; }\n"
        C "list.boxed-list > row:not(:last-child) { border-bottom: 1px solid alpha(@window_fg_color, 0.06); }\n"
        C "list.boxed-list > row:hover, " C "list.boxed-list > row:hover + row { background-color: transparent; border-top: none; border-image: none; }\n"
        C "list.boxed-list > row:active { opacity: 0.8; }\n"
        C "list.boxed-list > row > box.header { min-height: 37px; margin: 0; padding: 0; border-spacing: 8px; }\n"
        C "list.boxed-list > row > box.header > .title { margin: 6px 0; padding: 0; border-spacing: 1px; }\n"
        C "list.boxed-list > row .title { font-size: 13px; font-weight: 400; margin: 0; padding: 0; }\n"
        C "list.boxed-list > row .subtitle { font-size: 11px; font-weight: 400; opacity: 0.6; }\n"
        C "list.boxed-list > row > box.header > .prefixes { margin: 0; border-spacing: 8px; }\n"
        C "list.boxed-list > row > box.header > .suffixes { margin: 0; border-spacing: 8px; }\n"
        C "list.boxed-list > row label, " C "list.boxed-list > row button label, " C "togglegroup label { font-size: 13px; font-weight: 400; }\n"
        C "list.boxed-list > row label.subtitle { font-size: 11px; }\n"
        C "list.boxed-list > row.tahoe-nav > box.header { min-height: 42px; border-spacing: 10px; }\n"
        C "list.boxed-list > row image.lowres-icon, " C "list.boxed-list > row image.icon-dropshadow, " C "list.boxed-list > row image.normal-icons {"
        "  -gtk-icon-size: 26px; min-width: 26px; min-height: 26px; }\n"
        /* switch: 36x16 with a wide knob */
        C "switch { min-width: 36px; min-height: 16px; padding: 0; border-radius: 9999px; border: none; background-color: alpha(@window_fg_color, 0.10); }\n"
        C "switch:checked { background-color: @accent_bg_color; }\n"
        C "switch > slider { min-width: 21px; min-height: 13px; margin: 1.5px -4.5px 1.5px 1.5px; padding: 0; border: none; border-radius: 9999px; background-color: #ffffff; transition: margin 400ms cubic-bezier(0.3,1.25,0.5,1), background-color 200ms ease; box-shadow: 0 1px 7px rgba(0,0,0,0.10); }\n"
        C "switch:checked > slider { margin: 1.5px 1.5px 1.5px -4.5px; }\n"
        C "switch > image { min-width: 0; min-height: 0; -gtk-icon-size: 0px; padding: 0; margin: 0; }\n"
        /* popup button: the value and a small capsule with two chevrons */
        C "row.combo image.dropdown-arrow, " C "row.combo .suffixes > image:last-child, " C "row.combo box.header > image:last-child {"
        "  -gtk-icon-source: -gtk-icontheme(\"pan-up-down-symbolic\"); -gtk-icon-size: 11px; min-width: 17px; min-height: 17px;"
        "  border-radius: 9999px; background-color: alpha(@window_fg_color, 0.09); opacity: 1; margin: 0 3px 0 0; padding: 0; }\n"
        C "list.boxed-list > row image.tahoe-popup { color: @window_fg_color; -gtk-icon-size: 13px; min-width: 17px; min-height: 17px; border-radius: 9999px;"
        "  background-color: alpha(@window_fg_color, 0.09); opacity: 1; margin: 0 3px 0 0; padding: 0; }\n"
        C "popover .tahoe-dot, " C ".tahoe-dot { min-width: 16px; min-height: 16px; border-radius: 9999px; }\n"
        C ".tahoe-dot.tahoe-swatch-automatic { background: linear-gradient(to right, #7a8ff0, #e58fa0); }\n"
        C ".tahoe-dot.tahoe-swatch-graphite { background-color: #8c8b8c; }\n"
        W "banner > revealer > widget, " W "adwbanner > revealer > widget { border-radius: 10px; margin: 0 20px 10px 20px; padding: 6px 12px; box-shadow: none; border: none; background-color: alpha(@window_fg_color, 0.06); }\n"
        C "preferencespage list:not(.boxed-list) { background: transparent; background-color: transparent; border: none; box-shadow: none; }\n"
        C "preferencespage row.button { background-color: alpha(@window_fg_color, 0.05); border: none; border-radius: 10px; margin: 0 0 10px 0; min-height: 37px; box-shadow: none; }\n"
        C "preferencespage row.button image { opacity: 0.4; -gtk-icon-size: 13px; }\n"
        C "image.tahoe-chevron, " C "row image.arrow, " C "row.tahoe-nav > box.header > .suffixes > image:last-child { color: @window_fg_color; -gtk-icon-size: 13px; opacity: 0.4; margin: 0; }\n"
        C "button.tahoe-push, dialog.tahoe-sheet button.tahoe-push, .tahoe-sheet button.tahoe-push {"
        "  min-height: 24px; padding: 0 12px; border-radius: 6px; font-size: 13px; font-weight: 400; border: none; box-shadow: none; }\n"
        C "button.tahoe-push { background-color: alpha(@window_fg_color, 0.09); color: @window_fg_color; }\n"
        C "button.tahoe-push:active { background-color: alpha(@window_fg_color, 0.17); }\n"
        /* the same rows on a sheet */
#define SH W "preferencespage.tahoe-sheet-page list.boxed-list > row"
        SH " .title, " SH " label { font-size: 13px; font-weight: 400; }\n"
        SH ":not(.property) label.subtitle, " SH ":not(.property) .subtitle { font-size: 11px; line-height: normal; opacity: 0.6; }\n"
        SH " > box.header { min-height: 40px; margin: 0; }\n"
        W "preferencespage.tahoe-sheet-page .body, " W "preferencespage.tahoe-sheet-page .description { font-size: 11px; font-weight: 400; }\n"
        W "preferencespage.tahoe-sheet-page image.tahoe-tile { border-radius: 6px; }\n"
        ".tahoe-sheet .tahoe-sheet-bar { margin: 4px 20px 16px 20px; }\n"
        C ".tahoe-scale-end { font-weight: 400; font-size: 10px; opacity: 0.75; }\n"
        C "scale { padding: 1px 0; min-height: 14px; }\n"
        C "scale > trough { min-height: 4px; border-radius: 2px; background-color: alpha(@window_fg_color, 0.12); }\n"
        C "scale > trough > highlight { min-height: 4px; border-radius: 2px; background-color: @accent_bg_color; }\n"
        C "scale > trough > slider { min-width: 20px; min-height: 14px; margin: -5px 0; border-radius: 9999px; background-color: #ffffff; box-shadow: 0 0.5px 2.5px rgba(0,0,0,0.3); }\n"
        C ".tahoe-dual { padding: 10px; }\n"
        C ".tahoe-dual .title { font-size: 13px; }\n"
        /* header cards */
        C "image.tahoe-tile { color: #ffffff; border-radius: 5px; box-shadow: none; padding: 0; margin: 0; }\n"
        C "image.tahoe-tile.tahoe-tile-s20 { -gtk-icon-size: 14px; }\n"
        C "image.tahoe-tile.tahoe-tile-s26 { -gtk-icon-size: 18px; border-radius: 6.5px; }\n"
        C "image.tahoe-tile.tahoe-tile-s52 { -gtk-icon-size: 44px; border-radius: 13px; }\n"
        C ".tahoe-header-card { padding: 9px 10px; }\n"
        C ".tahoe-card-title { font-size: 13px; font-weight: 400; }\n"
        C ".tahoe-card-text { font-size: 11px; font-weight: 400; opacity: 0.6; }\n"
        C ".tahoe-hero-card { padding: 24px 32px 18px 32px; }\n"
        C ".tahoe-hero-card .tahoe-card-text { font-size: 12px; line-height: 1.4; }\n"
        C ".tahoe-hero-title { font-size: 22px; font-weight: 700; margin-top: 8px; }\n"
        /* pictures to choose from */
        C "list.boxed-list > row.tahoe-top-row > box.header { min-height: 0; padding: 10px 0; }\n"
        C "list.boxed-list > row.tahoe-top-row > box.header > .title { margin: 0; }\n"
        C "row.tahoe-top-row > box.header > .title { margin-top: 0; }\n"
        C "button.tahoe-choice, " C "button.tahoe-choice:hover { background: none; background-color: transparent; border: none; box-shadow: none; padding: 0; min-width: 0; min-height: 0; border-radius: 9px; }\n"
        C ".tahoe-choice-frame { padding: 3px; border-radius: 9px; border: 2px solid transparent; }\n"
        C ".tahoe-choice.chosen .tahoe-choice-frame { border-color: @accent_bg_color; }\n"
        C "label.tahoe-choice-name, " C "row box box label.tahoe-choice-name.tahoe-choice-name, " C "row label.tahoe-choice-name, " C "button.tahoe-choice label.tahoe-choice-name { font-size: 11px; font-weight: 400; opacity: 0.65; }\n"
        C "button.tahoe-choice.chosen label.tahoe-choice-name { font-weight: 700; opacity: 1; }\n"
        C ".tahoe-accents button.tahoe-choice { margin: 0 0 0 6px; }\n"
        C ".tahoe-accents .tahoe-choice-frame { padding: 2px; border-radius: 9999px; }\n"
        C ".tahoe-styles button.tahoe-choice { margin: 0 3px; }\n"
        C ".tahoe-styles { margin-bottom: 14px; }\n"
        C "scale.tahoe-hue trough { min-height: 6px; border-radius: 3px; background: linear-gradient(to right, #f22, #ff2, #2f2, #2ff, #22f, #f2f, #f22); }\n"
        C "scale.tahoe-hue highlight { background: none; }\n"
        "window.mac-settings-window { font-size: 13px; letter-spacing: -0.08px; }\n"
        "window.mac-settings-window.background.csd:not(.maximized):not(.fullscreen):not(.tiled) {"
        "  border-radius: 22px; outline: none; border: none;"
        "  box-shadow: 0 3px 6px rgba(0,0,0,0.18), 0 10px 28px rgba(0,0,0,0.24), 0 18px 42px rgba(0,0,0,0.14); }\n"
        "window.mac-settings-window.background.csd:not(.maximized):not(.fullscreen):not(.tiled):backdrop {"
        "  box-shadow: 0 3px 6px rgba(0,0,0,0.10), 0 7px 24px rgba(0,0,0,0.12); }\n"
        "window.mac-settings-window.mac-theme-light.background.csd:not(.maximized):not(.fullscreen):not(.tiled), "
        "window.mac-settings-window.mac-theme-light.background.csd:not(.maximized):not(.fullscreen):not(.tiled):backdrop {"
        "  box-shadow: 0 3px 6px rgba(0,0,0,0.12), 0 10px 28px rgba(0,0,0,0.16), 0 18px 42px rgba(0,0,0,0.10); }\n"
        C ".tahoe-swatch { min-width: 22px; min-height: 22px; border-radius: 9999px; box-shadow: inset 0 0 0 0.5px rgba(0,0,0,0.18); }\n"
        C ".tahoe-swatch-multicolor { background: conic-gradient(#e5554f, #ef8c3b, #f6cf4b, #6cc067, #3aa3d8, #6a60d6, #c354a8, #e5554f); }\n"
        C ".tahoe-swatch-blue { background-color: #3579f7; }\n"
        C ".tahoe-swatch-purple { background-color: #9a54a3; }\n"
        C ".tahoe-swatch-pink { background-color: #e45c9c; }\n"
        C ".tahoe-swatch-red { background-color: #ec5f5d; }\n"
        C ".tahoe-swatch-orange { background-color: #e9893a; }\n"
        C ".tahoe-swatch-yellow { background-color: #f6c844; }\n"
        C ".tahoe-swatch-green { background-color: #78b956; }\n"
        C ".tahoe-swatch-slate { background-color: #8c8b8c; }\n"
        C ".tahoe-radios { padding: 10px 0; }\n"
        C ".tahoe-radios checkbutton { padding: 0; min-height: 16px; border-spacing: 6px; }\n"
        C "check, " C "radio { min-width: 16px; min-height: 16px; -gtk-icon-size: 12px; padding: 0; border: none; box-shadow: none; background-color: alpha(@window_fg_color, 0.12); }\n"
        C "check { border-radius: 4px; }\n"
        C "check:checked, " C "radio:checked { background-color: @accent_bg_color; color: #ffffff; }\n"
        /* wallpaper */
        C ".tahoe-wall-pic { border-radius: 6px; background-color: alpha(@window_fg_color, 0.08); }\n"
        C "button.tahoe-wall, " C "button.tahoe-wall:hover { background: none; background-color: transparent; border: none; box-shadow: none; padding: 0; min-width: 0; border-radius: 8px; }\n"
        C "button.tahoe-wall:hover .tahoe-wall-pic { filter: brightness(1.08); }\n"
        /* Clock Appearance */
        W "popover.tahoe-clock-pop.tahoe-clock-pop > contents { border-radius: 16px; padding: 10px; background-color: @popover_bg_color; border: 1px solid alpha(@window_fg_color, 0.14); box-shadow: 0 6px 22px rgba(0,0,0,0.28); }\n"
        C ".tahoe-clock-tip { color: @popover_bg_color; }\n"
        W "popover.tahoe-clock-pop list.tahoe-clock-card { margin: 0; border: none; box-shadow: none; border-radius: 9px; background-color: alpha(@window_fg_color, 0.05); }\n"
        W "popover.tahoe-clock-pop list.tahoe-clock-card > row { min-height: 36px; padding: 0; margin: 0 10px; border-radius: 0; background: none; box-shadow: none; border: none; }\n"
        W "popover.tahoe-clock-pop list.tahoe-clock-card > row:not(:last-child) { border-bottom: 1px solid alpha(@window_fg_color, 0.08); }\n"
        W "popover.tahoe-clock-pop list.tahoe-clock-card > row label { font-size: 13px; font-weight: 400; }\n"
        W "popover.tahoe-clock-pop list.tahoe-clock-card > row > box.header { min-height: 36px; margin: 0; padding: 0; }\n"
        W ".tahoe-clock-fonts { margin: 11px 0; }\n"
        W "button.tahoe-clock-font { padding: 0; min-width: 0; min-height: 0; border-radius: 5px; border: 2px solid transparent; background: none; box-shadow: none; }\n"
        W "button.tahoe-clock-font.chosen { border-color: @accent_bg_color; }\n"
        C ".tahoe-wall-add { border-radius: 6px; background-color: alpha(@window_fg_color, 0.07); padding: 6px 0; }\n"
        );
#undef C
#undef W
#undef SB
#undef ROW
    GtkCssProvider *prov = gtk_css_provider_new();
    gtk_css_provider_load_from_string(prov, s->str);
    g_string_free(s, TRUE);
    gtk_style_context_add_provider_for_display(gdk_display_get_default(),
        GTK_STYLE_PROVIDER(prov), GTK_STYLE_PROVIDER_PRIORITY_APPLICATION + 900);
    g_object_unref(prov);
}

/* ---------------------------------------------------------------- Dock page */

#define TAHOE_STAGE "stage-manager@gnome-stage-manager"
#define TAHOE_WIDGETS "desktop-widgets@r3nhick"
#define TAHOE_LAMP "compiz-alike-magic-lamp-effect@hermes83.github.com"

static GSettings *tahoe_settings(const char *id) {
    static GHashTable *cache = NULL;
    if (!cache) cache = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, g_object_unref);
    GSettings *s = g_hash_table_lookup(cache, id);
    if (s) return s;
    GSettingsSchemaSource *src = g_settings_schema_source_get_default();
    GSettingsSchema *schema = NULL;
    {
        /* an extension's own folder first: a copy in the system may be older */
        const char *uuid = g_str_has_suffix(id, "dash2dock-motion") ? "dash2dock-motion@unmade.space"
            : g_str_has_suffix(id, "compiz-alike-magic-lamp-effect") ? TAHOE_LAMP
            : g_str_has_suffix(id, "extensions.kiwi") ? "kiwi@kemma"
            : g_str_has_suffix(id, "macw1y-tahoe") ? "macw1y-tahoe@local"
            : g_str_has_suffix(id, "wack-lockscreen-clock") ? "wack-lockscreen-clock@rinzler69-wastaken.github.com"
            : g_str_has_suffix(id, "macw1y-hot-corners") ? "macw1y-hot-corners@local"
            : g_str_has_suffix(id, "desktop-widgets-r3nhick") ? TAHOE_WIDGETS
            : g_str_has_suffix(id, "stage-manager") ? TAHOE_STAGE : NULL;
        if (uuid) {
            char *dir = g_build_filename(g_get_home_dir(), ".local/share/gnome-shell/extensions", uuid, "schemas", NULL);
            GSettingsSchemaSource *ext = g_settings_schema_source_new_from_directory(dir, src, FALSE, NULL);
            g_free(dir);
            if (ext) {
                schema = g_settings_schema_source_lookup(ext, id, FALSE);
                g_settings_schema_source_unref(ext);
            }
        }
    }
    if (!schema && src) schema = g_settings_schema_source_lookup(src, id, TRUE);
    if (!schema) return NULL;
    s = g_settings_new_full(schema, NULL, NULL);
    g_settings_schema_unref(schema);
    g_hash_table_insert(cache, g_strdup(id), s);
    return s;
}
static gboolean tahoe_has(GSettings *s, const char *key) {
    GSettingsSchema *schema = NULL;
    if (!s) return FALSE;
    g_object_get(s, "settings-schema", &schema, NULL);
    gboolean has = g_settings_schema_has_key(schema, key);
    g_settings_schema_unref(schema);
    return has;
}
static GSettings *tahoe_dock(void) { return tahoe_settings("org.gnome.shell.extensions.dash2dock-motion"); }

static AdwPreferencesGroup *tahoe_group(AdwPreferencesPage *page, const char *title) {
    AdwPreferencesGroup *g = ADW_PREFERENCES_GROUP(adw_preferences_group_new());
    if (title) {
        adw_preferences_group_set_title(g, title);
        gtk_widget_add_css_class(GTK_WIDGET(g), "tahoe-titled");
    }
    adw_preferences_page_add(page, g);
    return g;
}

static void tahoe_switch(AdwPreferencesGroup *g, const char *title, GSettings *s, const char *key) {
    if (!s) return;
    GtkWidget *row = adw_switch_row_new();
    adw_preferences_row_set_title(ADW_PREFERENCES_ROW(row), title);
    g_settings_bind(s, key, row, "active", G_SETTINGS_BIND_DEFAULT);
    adw_preferences_group_add(g, row);
}

static GtkWidget *tahoe_scale(const char *title, const char *lo, const char *hi, double min, double max, double step, GtkWidget **row_out) {
    GtkWidget *row = adw_action_row_new();
    adw_preferences_row_set_title(ADW_PREFERENCES_ROW(row), title);
    GtkWidget *col = gtk_box_new(GTK_ORIENTATION_VERTICAL, 0);
    gtk_widget_set_valign(col, GTK_ALIGN_CENTER);
    gtk_widget_set_margin_top(col, 6);
    gtk_widget_set_margin_bottom(col, 6);
    GtkWidget *scale = gtk_scale_new_with_range(GTK_ORIENTATION_HORIZONTAL, min, max, step);
    gtk_scale_set_draw_value(GTK_SCALE(scale), FALSE);
    gtk_widget_set_size_request(scale, 260, -1);
    GtkWidget *ends = gtk_center_box_new();
    GtkWidget *a = gtk_label_new(lo), *b = gtk_label_new(hi);
    gtk_widget_add_css_class(a, "tahoe-scale-end");
    gtk_widget_add_css_class(b, "tahoe-scale-end");
    gtk_center_box_set_start_widget(GTK_CENTER_BOX(ends), a);
    gtk_center_box_set_end_widget(GTK_CENTER_BOX(ends), b);
    gtk_box_append(GTK_BOX(col), scale);
    gtk_box_append(GTK_BOX(col), ends);
    adw_action_row_add_suffix(ADW_ACTION_ROW(row), col);
    *row_out = row;
    return scale;
}

static void tahoe_switch_inverted(AdwPreferencesGroup *g, const char *title, GSettings *s, const char *key) {
    if (!s) return;
    GtkWidget *row = adw_switch_row_new();
    adw_preferences_row_set_title(ADW_PREFERENCES_ROW(row), title);
    g_settings_bind(s, key, row, "active", G_SETTINGS_BIND_INVERT_BOOLEAN);
    adw_preferences_group_add(g, row);
}

typedef struct { GSettings *s; const char *key; const char *const *values; guint n; gboolean busy; } TahoeCombo;

static void tahoe_combo_from_settings(GSettings *s, const char *key, gpointer data) {
    AdwComboRow *row = ADW_COMBO_ROW(data);
    TahoeCombo *c = g_object_get_data(G_OBJECT(row), "tahoe");
    char *v = g_settings_get_string(s, key);
    guint sel = GTK_INVALID_LIST_POSITION;
    for (guint i = 0; i < c->n; i++) if (g_strcmp0(v, c->values[i]) == 0) sel = i;
    g_free(v);
    c->busy = TRUE;
    adw_combo_row_set_selected(row, sel);
    c->busy = FALSE;
}
static void tahoe_combo_changed(GObject *o, GParamSpec *ps G_GNUC_UNUSED, gpointer d G_GNUC_UNUSED) {
    TahoeCombo *c = g_object_get_data(o, "tahoe");
    guint i = adw_combo_row_get_selected(ADW_COMBO_ROW(o));
    if (!c->busy && i < c->n) g_settings_set_string(c->s, c->key, c->values[i]);
}
static GtkWidget *tahoe_combo(AdwPreferencesGroup *g, const char *title, GSettings *s, const char *key,
                        const char *const *values, const char *const *names) {
    if (!s) return NULL;
    GtkWidget *row = adw_combo_row_new();
    adw_preferences_row_set_title(ADW_PREFERENCES_ROW(row), title);
    GtkStringList *l = gtk_string_list_new(names);
    tahoe_list_look(ADW_COMBO_ROW(row), NULL);
    TahoeCombo *c = g_new0(TahoeCombo, 1);
    c->s = s; c->key = key; c->values = values; c->n = g_strv_length((char **)values);
    c->busy = TRUE;
    g_object_set_data_full(G_OBJECT(row), "tahoe", c, g_free);
    adw_combo_row_set_model(ADW_COMBO_ROW(row), G_LIST_MODEL(l));
    g_object_unref(l);
    g_signal_connect(row, "notify::selected", G_CALLBACK(tahoe_combo_changed), NULL);
    char *sig = g_strconcat("changed::", key, NULL);
    g_signal_connect_object(s, sig, G_CALLBACK(tahoe_combo_from_settings), row, 0);
    g_free(sig);
    tahoe_combo_from_settings(s, key, row);
    adw_preferences_group_add(g, row);
    return row;
}

static void tahoe_set_dock_size(int size) {
    GSettings *s = tahoe_dock();
    size = CLAMP(size, 24, 96);
    if (s && g_settings_get_int(s, "dash-max-icon-size") != size) g_settings_set_int(s, "dash-max-icon-size", size);
}
static void tahoe_size_changed(GtkRange *r, gpointer d G_GNUC_UNUSED) {
    int v = (int)round(gtk_range_get_value(r));
    tahoe_set_dock_size(v);
    if (state.dock_icon_size == v) return;
    state.dock_icon_size = v;
    schedule_json_save();
}
static void tahoe_size_from_settings(GSettings *s, const char *key, gpointer scale) {
    int v = g_settings_get_int(s, key);
    if ((int)round(gtk_range_get_value(GTK_RANGE(scale))) != v) gtk_range_set_value(GTK_RANGE(scale), v);
}

/* A key of the effect itself: switching the extension off makes the shell
 * reload every other extension, which can hang it. */
static GSettings *tahoe_lamp(void) { return tahoe_settings("org.gnome.shell.extensions.com.github.hermes83.compiz-alike-magic-lamp-effect"); }
static gboolean tahoe_genie_on(void) {
    GSettings *s = tahoe_lamp();
    return s && g_settings_get_boolean(s, "genie");
}
static void tahoe_genie_changed(GObject *o, GParamSpec *ps G_GNUC_UNUSED, gpointer d G_GNUC_UNUSED) {
    GSettings *s = tahoe_lamp();
    gboolean want = adw_combo_row_get_selected(ADW_COMBO_ROW(o)) == 0;
    if (s && want != g_settings_get_boolean(s, "genie")) g_settings_set_boolean(s, "genie", want);
}

static void tahoe_autohide_changed(GObject *o, GParamSpec *ps G_GNUC_UNUSED, gpointer d G_GNUC_UNUSED) {
    GSettings *s = tahoe_dock();
    gboolean hide = adw_switch_row_get_active(ADW_SWITCH_ROW(o));
    if (g_settings_get_boolean(s, "dock-fixed") == !hide) return;
    g_settings_set_boolean(s, "intellihide", FALSE);
    g_settings_set_boolean(s, "autohide", hide);
    g_settings_set_boolean(s, "dock-fixed", !hide);
}

/* Stage Manager is an extension of its own. It goes to the end of the list:
 * the shell reloads every extension listed after one that is switched off. */
static gboolean tahoe_extension_on(GSettings *shell, const char *uuid) {
    char **on = g_settings_get_strv(shell, "enabled-extensions");
    char **off = g_settings_get_strv(shell, "disabled-extensions");
    gboolean r = g_strv_contains((const char *const *)on, uuid) && !g_strv_contains((const char *const *)off, uuid);
    g_strfreev(on);
    g_strfreev(off);
    return r;
}
static gboolean tahoe_stage_on(GSettings *shell) { return tahoe_extension_on(shell, TAHOE_STAGE); }
static void tahoe_strv_set(GSettings *s, const char *key, const char *item, gboolean want) {
    char **old = g_settings_get_strv(s, key);
    if (g_strv_contains((const char *const *)old, item) != want) {
        GStrvBuilder *b = g_strv_builder_new();
        for (char **p = old; *p; p++) if (!g_str_equal(*p, item)) g_strv_builder_add(b, *p);
        if (want) g_strv_builder_add(b, item);
        char **now = g_strv_builder_end(b);
        g_settings_set_strv(s, key, (const char *const *)now);
        g_strfreev(now);
        g_strv_builder_unref(b);
    }
    g_strfreev(old);
}
static void tahoe_stage_changed(GObject *o, GParamSpec *ps G_GNUC_UNUSED, gpointer shell) {
    gboolean want = adw_switch_row_get_active(ADW_SWITCH_ROW(o));
    if (want == tahoe_stage_on(shell)) return;
    tahoe_strv_set(shell, "disabled-extensions", TAHOE_STAGE, FALSE);
    tahoe_strv_set(shell, "enabled-extensions", TAHOE_STAGE, want);
}
static void tahoe_stage_from_settings(GSettings *shell, const char *key G_GNUC_UNUSED, gpointer row) {
    gboolean on = tahoe_stage_on(shell);
    if (adw_switch_row_get_active(ADW_SWITCH_ROW(row)) != on) adw_switch_row_set_active(ADW_SWITCH_ROW(row), on);
}

/* ------------------------------------------------------------------- widgets */

static GtkWidget *tahoe_page_finish(AdwPreferencesPage *page, const char *id);
static GtkWidget *tahoe_button_bar(AdwPreferencesPage *page);
static GtkWidget *tahoe_button(const char *text);

/* NULL when the widgets are not installed; a schema left by the widgets of 0.11 has other keys. */
static GSettings *tahoe_widgets(void) {
    char *own = g_build_filename(g_get_home_dir(), ".local/share/gnome-shell/extensions", TAHOE_WIDGETS, "extension.js", NULL);
    gboolean here = g_file_test(own, G_FILE_TEST_EXISTS) || g_file_test("/usr/share/gnome-shell/extensions/" TAHOE_WIDGETS "/extension.js", G_FILE_TEST_EXISTS);
    g_free(own);
    GSettings *s = here ? tahoe_settings("org.gnome.shell.extensions.desktop-widgets-r3nhick") : NULL;
    GSettingsSchema *schema = NULL;
    if (s) g_object_get(s, "settings-schema", &schema, NULL);
    gboolean ours = schema && g_settings_schema_has_key(schema, "widget-style");
    if (schema) g_settings_schema_unref(schema);
    return ours ? s : NULL;
}
static gboolean tahoe_widgets_on(void) {
    GSettings *shell = tahoe_settings("org.gnome.shell");
    return shell && tahoe_extension_on(shell, TAHOE_WIDGETS);
}
static void tahoe_widgets_set(gboolean want) {
    GSettings *shell = tahoe_settings("org.gnome.shell");
    if (!shell || want == tahoe_widgets_on()) return;
    tahoe_strv_set(shell, "disabled-extensions", TAHOE_WIDGETS, FALSE);
    tahoe_strv_set(shell, "enabled-extensions", TAHOE_WIDGETS, want);
}
static void tahoe_widgets_changed(GObject *o, GParamSpec *ps G_GNUC_UNUSED, gpointer d G_GNUC_UNUSED) {
    tahoe_widgets_set(adw_switch_row_get_active(ADW_SWITCH_ROW(o)));
}
static void tahoe_widgets_from_settings(GSettings *shell G_GNUC_UNUSED, const char *key G_GNUC_UNUSED, gpointer row) {
    gboolean on = tahoe_widgets_on();
    if (adw_switch_row_get_active(ADW_SWITCH_ROW(row)) != on) adw_switch_row_set_active(ADW_SWITCH_ROW(row), on);
}
static gboolean tahoe_widgets_gallery_late(gpointer d G_GNUC_UNUSED) {
    GSettings *s = tahoe_widgets();
    if (s) { g_settings_set_boolean(s, "edit-mode", FALSE); g_settings_set_boolean(s, "edit-mode", TRUE); g_settings_sync(); }
    return G_SOURCE_REMOVE;
}
/* The gallery belongs to the extension, which needs a moment to start. */
static void tahoe_widgets_gallery(gboolean open) {
    GSettings *s = tahoe_widgets();
    if (!s) return;
    if (!open) { if (g_settings_get_boolean(s, "edit-mode")) g_settings_set_boolean(s, "edit-mode", FALSE); return; }
    gboolean was = tahoe_widgets_on();
    tahoe_widgets_set(TRUE);
    g_timeout_add(was ? 0 : 900, tahoe_widgets_gallery_late, NULL);
}
static void tahoe_widgets_edit(GtkWidget *b G_GNUC_UNUSED, gpointer d G_GNUC_UNUSED) { tahoe_widgets_gallery(TRUE); }

/* "Widgets" of Desktop & Dock; also the whole Widgets page. */
static void tahoe_widgets_group(AdwPreferencesPage *page) {
    GSettings *s = tahoe_widgets(), *shell = tahoe_settings("org.gnome.shell");
    if (!s || !shell) return;
    AdwPreferencesGroup *g = tahoe_group(page, T_("Виджеты", "Widgets"));
    GtkWidget *row = adw_switch_row_new(), *on = row;
    adw_preferences_row_set_title(ADW_PREFERENCES_ROW(row), T_("Виджеты", "Widgets"));
    adw_switch_row_set_active(ADW_SWITCH_ROW(row), tahoe_widgets_on());
    g_signal_connect(row, "notify::active", G_CALLBACK(tahoe_widgets_changed), NULL);
    g_signal_connect_object(shell, "changed::enabled-extensions", G_CALLBACK(tahoe_widgets_from_settings), row, 0);
    g_signal_connect_object(shell, "changed::disabled-extensions", G_CALLBACK(tahoe_widgets_from_settings), row, 0);
    adw_preferences_group_add(g, row);

    AdwPreferencesGroup *more = tahoe_group(page, NULL);
    g_object_bind_property(on, "active", more, "sensitive", G_BINDING_SYNC_CREATE);
    tahoe_switch(more, T_("Показывать виджеты на рабочем столе", "Show widgets on desktop"), s, "show-on-desktop");
    tahoe_switch(more, T_("Показывать виджеты в Stage Manager", "Show widgets in Stage Manager"), s, "show-in-stage-manager");
    static const char *const dim[] = { "auto", "always", "never", NULL };
    const char *dimn[] = { T_("Автоматически", "Automatically"), T_("Всегда", "Always"), T_("Никогда", "Never"), NULL };
    tahoe_combo(more, T_("Приглушать виджеты на рабочем столе", "Dim widgets on desktop"), s, "dim-widgets", dim, dimn);
    static const char *const look[] = { "auto", "full", "dark", "clear", "tinted", NULL };
    const char *lookn[] = { T_("Автоматически", "Automatic"), T_("Полноцветный", "Full-color"), T_("Тёмный", "Dark"),
        T_("Прозрачный", "Clear"), T_("Тонированный", "Tinted"), NULL };
    tahoe_combo(more, T_("Стиль виджетов", "Widget style"), s, "widget-style", look, lookn);

    GtkWidget *edit = tahoe_button(T_("Править виджеты…", "Edit Widgets…"));
    g_signal_connect(edit, "clicked", G_CALLBACK(tahoe_widgets_edit), NULL);
    gtk_box_append(GTK_BOX(tahoe_button_bar(page)), edit);
}
static GtkWidget *get_widgets_page(void) {
    static GtkWidget *nav = NULL;
    if (nav) return nav;
    AdwPreferencesPage *page = ADW_PREFERENCES_PAGE(adw_preferences_page_new());
    tahoe_widgets_group(page);
    if (!tahoe_widgets()) {
        AdwPreferencesGroup *g = tahoe_group(page, NULL);
        GtkWidget *row = adw_action_row_new();
        adw_preferences_row_set_title(ADW_PREFERENCES_ROW(row), T_("Виджеты не установлены", "Widgets are not installed"));
        adw_preferences_group_add(g, row);
    }
    return nav = tahoe_page_finish(page, "widgets");
}

static void tahoe_browser_changed(GObject *o, GParamSpec *ps G_GNUC_UNUSED, gpointer d G_GNUC_UNUSED) {
    GPtrArray *apps = g_object_get_data(o, "tahoe-apps");
    guint i = adw_combo_row_get_selected(ADW_COMBO_ROW(o));
    if (i >= apps->len) return;
    static const char *const types[] = { "x-scheme-handler/http", "x-scheme-handler/https", "text/html" };
    for (guint t = 0; t < G_N_ELEMENTS(types); t++) {
        GError *e = NULL;
        if (!g_app_info_set_as_default_for_type(g_ptr_array_index(apps, i), types[t], &e)) {
            g_warning("default browser: %s", e->message);
            g_clear_error(&e);
        }
    }
}
static void tahoe_browser_row(AdwPreferencesGroup *g) {
    GPtrArray *apps = g_ptr_array_new_with_free_func(g_object_unref);
    GtkStringList *names = gtk_string_list_new(NULL);
    GAppInfo *cur = g_app_info_get_default_for_type("x-scheme-handler/https", FALSE);
    guint sel = GTK_INVALID_LIST_POSITION;
    GList *all = g_app_info_get_recommended_for_type("x-scheme-handler/https");
    for (GList *l = all; l; l = l->next) {
        GAppInfo *a = l->data;
        if (!g_app_info_should_show(a)) continue;
        if (cur && g_app_info_equal(a, cur)) sel = apps->len;
        g_ptr_array_add(apps, g_object_ref(a));
        gtk_string_list_append(names, g_app_info_get_display_name(a));
    }
    g_list_free_full(all, g_object_unref);
    g_clear_object(&cur);
    GtkWidget *row = adw_combo_row_new();
    adw_preferences_row_set_title(ADW_PREFERENCES_ROW(row), T_("Веб-браузер по умолчанию", "Default web browser"));
    adw_combo_row_set_model(ADW_COMBO_ROW(row), G_LIST_MODEL(names));
    g_object_unref(names);
    adw_combo_row_set_selected(ADW_COMBO_ROW(row), sel);
    g_object_set_data_full(G_OBJECT(row), "tahoe-apps", apps, (GDestroyNotify)g_ptr_array_unref);
    g_signal_connect(row, "notify::selected", G_CALLBACK(tahoe_browser_changed), NULL);
    adw_preferences_group_add(g, row);
}

static void tahoe_dock_more(GtkWidget *b, gpointer s);
static GtkWidget *tahoe_half_scale(const char *title, const char *lo, const char *hi, double min, double max, double step, GtkWidget **box_out) {
    GtkWidget *box = gtk_box_new(GTK_ORIENTATION_VERTICAL, 0), *t = gtk_label_new(title);
    gtk_label_set_xalign(GTK_LABEL(t), 0);
    gtk_widget_add_css_class(t, "tahoe-card-title");
    gtk_box_append(GTK_BOX(box), t);
    GtkWidget *scale = gtk_scale_new_with_range(GTK_ORIENTATION_HORIZONTAL, min, max, step);
    gtk_scale_set_draw_value(GTK_SCALE(scale), FALSE);
    gtk_box_append(GTK_BOX(box), scale);
    GtkWidget *ends = gtk_center_box_new(), *a = gtk_label_new(lo), *b = gtk_label_new(hi);
    gtk_widget_add_css_class(a, "tahoe-scale-end");
    gtk_widget_add_css_class(b, "tahoe-scale-end");
    gtk_center_box_set_start_widget(GTK_CENTER_BOX(ends), a);
    gtk_center_box_set_end_widget(GTK_CENTER_BOX(ends), b);
    gtk_box_append(GTK_BOX(box), ends);
    *box_out = box;
    return scale;
}
static GtkWidget *get_tahoe_dock_page(void) {
    static GtkWidget *nav = NULL;
    if (nav) return nav;
    load_config(); /* otherwise saving writes factory glass values */
    GSettings *s = tahoe_dock();
    GSettings *wm = tahoe_settings("org.gnome.desktop.wm.preferences");
    GSettings *mt = tahoe_settings("org.gnome.mutter");
    AdwPreferencesPage *page = ADW_PREFERENCES_PAGE(adw_preferences_page_new());
    gtk_widget_add_css_class(GTK_WIDGET(page), "tahoe-dock-page");

    AdwPreferencesGroup *g = tahoe_group(page, "Dock");
    GtkWidget *row;
    if (s) {
        GtkWidget *a, *b, *pair = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 28);
        GtkWidget *sc = tahoe_half_scale(T_("Размер", "Size"), T_("Маленький", "Small"), T_("Большой", "Large"), 24, 96, 1, &a);
        gtk_range_set_value(GTK_RANGE(sc), g_settings_get_int(s, "dash-max-icon-size"));
        g_signal_connect(sc, "value-changed", G_CALLBACK(tahoe_size_changed), NULL);
        g_signal_connect_object(s, "changed::dash-max-icon-size", G_CALLBACK(tahoe_size_from_settings), sc, 0);
        sc = tahoe_half_scale(T_("Увеличение", "Magnification"), T_("Выкл.", "Off"), T_("Большое", "Large"), 1.0, 3.0, 0.05, &b);
        g_settings_bind(s, "magnify-max-scale", gtk_range_get_adjustment(GTK_RANGE(sc)), "value", G_SETTINGS_BIND_DEFAULT);
        gtk_box_append(GTK_BOX(pair), a);
        gtk_box_append(GTK_BOX(pair), b);
        gtk_widget_add_css_class(pair, "card");
        gtk_widget_add_css_class(pair, "tahoe-dual");
        gtk_box_set_homogeneous(GTK_BOX(pair), TRUE);
        adw_preferences_group_add(g, pair);
        g = tahoe_group(page, NULL);
        static const char *const pos[] = { "LEFT", "BOTTOM", "RIGHT", NULL };
        const char *posn[] = { T_("Слева", "Left"), T_("Снизу", "Bottom"), T_("Справа", "Right"), NULL };
        tahoe_combo(g, T_("Размещение Dock на экране", "Dock position on screen"), s, "dock-position", pos, posn);
    }
    row = adw_combo_row_new();
    adw_preferences_row_set_title(ADW_PREFERENCES_ROW(row), T_("Анимация сворачивания окон", "Minimized window animation"));
    const char *eff[] = { T_("Джинн", "Genie Effect"), T_("Простое уменьшение", "Scale Effect"), NULL };
    GtkStringList *l = gtk_string_list_new(eff);
    adw_combo_row_set_model(ADW_COMBO_ROW(row), G_LIST_MODEL(l));
    g_object_unref(l);
    tahoe_list_look(ADW_COMBO_ROW(row), NULL);
    adw_combo_row_set_selected(ADW_COMBO_ROW(row), tahoe_genie_on() ? 0 : 1);
    g_signal_connect(row, "notify::selected", G_CALLBACK(tahoe_genie_changed), NULL);
    adw_preferences_group_add(g, row);

    static const char *const dbl[] = { "toggle-maximize", "minimize", "none", NULL };
    const char *dbln[] = { T_("Масштабировать", "Zoom"), T_("Убрать в Dock", "Minimize"), T_("Ничего не делать", "Do Nothing"), NULL };
    tahoe_combo(g, T_("Действие при двойном клике на строке заголовка", "Window title bar double-click action"), wm, "action-double-click-titlebar", dbl, dbln);
    tahoe_switch_inverted(g, T_("Убирать окна в Dock в значок приложения", "Minimize windows into application icon"),
        tahoe_settings("org.gnome.shell.extensions.kiwi"), "minimize-to-dock");
    if (s) {
        g = tahoe_group(page, NULL);
        row = adw_switch_row_new();
        adw_preferences_row_set_title(ADW_PREFERENCES_ROW(row), T_("Автоматически скрывать или показывать Dock", "Automatically hide and show the Dock"));
        adw_switch_row_set_active(ADW_SWITCH_ROW(row), !g_settings_get_boolean(s, "dock-fixed"));
        g_signal_connect(row, "notify::active", G_CALLBACK(tahoe_autohide_changed), NULL);
        adw_preferences_group_add(g, row);
        tahoe_switch(g, T_("Анимировать открывающиеся приложения", "Animate opening applications"), s, "animate-launch");
        tahoe_switch(g, T_("Показывать индикаторы открытых приложений", "Show indicators for open applications"), s, "show-running-indicators");
        tahoe_switch(g, T_("Показывать предлагаемые и недавние приложения в Dock", "Show suggested and recent apps in Dock"), s, "show-recent-apps");
    }

    GSettings *shell = tahoe_settings("org.gnome.shell"), *stage = tahoe_settings("org.gnome.shell.extensions.stage-manager");
    if (shell && stage) {
        g = tahoe_group(page, "Stage Manager");
        row = adw_switch_row_new();
        adw_preferences_row_set_title(ADW_PREFERENCES_ROW(row), "Stage Manager");
        adw_switch_row_set_active(ADW_SWITCH_ROW(row), tahoe_stage_on(shell));
        g_signal_connect(row, "notify::active", G_CALLBACK(tahoe_stage_changed), shell);
        g_signal_connect_object(shell, "changed::enabled-extensions", G_CALLBACK(tahoe_stage_from_settings), row, 0);
        adw_preferences_group_add(g, row);
        tahoe_switch_inverted(g, T_("Показывать недавние приложения в Stage Manager", "Show recent apps in Stage Manager"), stage, "sidebar-auto-hide");
    }

    tahoe_widgets_group(page);

    g = tahoe_group(page, NULL);
    tahoe_browser_row(g);

    g = tahoe_group(page, T_("Окна", "Windows"));
    tahoe_switch(g, T_("Перетягивать окна к краям экрана для размещения плиткой", "Drag windows to screen edges to tile"), mt, "edge-tiling");
    tahoe_switch(g, T_("Открывать новые окна в центре экрана", "Open new windows in the centre"), mt, "center-new-windows");

    g = tahoe_group(page, "Mission Control");
    tahoe_switch(g, T_("Создавать рабочие столы автоматически", "Add Spaces automatically"), mt, "dynamic-workspaces");
    tahoe_switch(g, T_("Рабочие столы только на основном мониторе", "Spaces on the main display only"), mt, "workspaces-only-on-primary");

    GSettings *hc = tahoe_settings("org.gnome.shell.extensions.macw1y-hot-corners");
    if (hc) {
        static const char *const act[] = { "none", "mission-control", "desktop", "notification-center", "apps", "lock", NULL };
        const char *actn[] = { "–", "Mission Control", T_("Рабочий стол", "Desktop"), T_("Центр уведомлений", "Notification Center"),
            T_("Приложения", "Apps"), T_("Заблокировать экран", "Lock Screen"), NULL };
        g = tahoe_group(page, T_("Активные углы", "Hot Corners"));
        tahoe_combo(g, T_("Верхний левый", "Top left"), hc, "top-left", act, actn);
        tahoe_combo(g, T_("Верхний правый", "Top right"), hc, "top-right", act, actn);
        tahoe_combo(g, T_("Нижний левый", "Bottom left"), hc, "bottom-left", act, actn);
        tahoe_combo(g, T_("Нижний правый", "Bottom right"), hc, "bottom-right", act, actn);
    }

    if (s) {
        GtkWidget *more = tahoe_button(T_("Дополнительно…", "Advanced…"));
        g_signal_connect(more, "clicked", G_CALLBACK(tahoe_dock_more), s);
        gtk_box_append(GTK_BOX(tahoe_button_bar(page)), more);
    }
    nav = tahoe_page_finish(page, "dock");
    return nav;
}

#include "mac_tahoe_panes.c"
