/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Settings of Mail and the sheet that adds an account; a part of mac_mail.c */

/* ---- Adding an account ---- */
typedef struct { GtkWidget *win, *box, *name, *pass, *err, *next, *spin, *f[8]; char *email; Servers s; gboolean manual, busy; int gen;  gboolean first; } Add;
typedef struct { Account *a; char *err; gboolean auth; GtkWidget *box; int gen; } Try;
static void add_fill(Add *d, int step);
static void prefs_fill(void);
static void add_free(gpointer u) { Add *d = u; g_free(d->email); g_free(d->s.imap); g_free(d->s.smtp); g_free(d); }
static gint64 account_put(Account *a) {
    gint64 id = db_run("INSERT INTO accounts(name,email,fullname,user,imap_host,imap_port,imap_sec,smtp_host,smtp_port,smtp_sec,kind,goa,enabled,pos) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,1,(SELECT count(*) FROM accounts))", "sssssiisiiss",
        a->name, a->email, a->fullname, a->user, a->imap_host, (gint64)a->imap_port, (gint64)a->imap_sec, a->smtp_host, (gint64)a->smtp_port, (gint64)a->smtp_sec, a->kind, a->goa);
    return id;
}
static Account *account_new(const char *name, const char *email, const char *full, const char *user, const char *imap, int ip, int is, const char *smtp, int sp, int ss, const char *kind, const char *goa) {
    Account *a = g_new0(Account, 1);
    a->name = g_strdup(name); a->email = g_strdup(email); a->fullname = g_strdup(full); a->user = g_strdup(user); a->imap_host = g_strdup(imap); a->smtp_host = g_strdup(smtp); a->kind = g_strdup(kind); a->goa = g_strdup(goa);
    a->imap_port = ip; a->imap_sec = is; a->smtp_port = sp; a->smtp_sec = ss;
    a->enabled = TRUE;
    g_mutex_init(&a->lock);
    g_queue_init(&a->jobs);
    a->wake = eventfd(0, EFD_CLOEXEC | EFD_NONBLOCK);
    a->cancel = g_cancellable_new();
    a->refs = 1;
    return a;
}
static const char *kind_name(const char *k, const char *email) {
    static const struct { const char *k, *n; } K[] = {{"icloud", "iCloud"}, {"google", "Google"}, {"microsoft", "Outlook"}, {"yahoo", "Yahoo"}, {"aol", "AOL"}, {"ukrnet", "Ukr.net"}, {"iua", "I.UA"}, {"meta", "Meta.ua"}, {"fastmail", "Fastmail"}, {"zoho", "Zoho"}, {"gmx", "GMX"}, {"yandex", "Yandex"}, {"mailru", "Mail.ru"}};
    for (gsize i = 0; i < G_N_ELEMENTS(K); i++) if (!strcmp(K[i].k, k)) return K[i].n;
    const char *at = strrchr(email, '@');
    return at ? at + 1 : email;
}
/* Where a password for one program is made; the usual one is refused by these services */
static const char *app_password(const char *k) { return !strcmp(k, "icloud") ? "https://account.apple.com/account/manage" : !strcmp(k, "google") ? "https://myaccount.google.com/apppasswords" : !strcmp(k, "yahoo") ? "https://login.yahoo.com/account/security" : !strcmp(k, "aol") ? "https://login.aol.com/account/security" : NULL; }
static gboolean try_over(gpointer u) {
    Try *t = u;
    Add *d = g_object_get_data(G_OBJECT(t->box), "add");
    if (gtk_widget_get_root(t->box) && d->gen == t->gen) {
        d->busy = FALSE;
        gtk_widget_set_sensitive(d->next, TRUE);
        gtk_spinner_stop(GTK_SPINNER(d->spin));
        if (t->err) {
            gboolean known = strcmp(d->s.kind, "imap") != 0;
            if (!t->auth && !d->manual && !known) { d->manual = TRUE; add_fill(d, 2); }
            char *m = t->auth ? g_strdup(app_password(t->a->kind) ? MT("The name or the password was not accepted. This service needs an app-specific password.", "Имя или пароль не приняты. Этой службе нужен пароль приложения.", "Ім’я або пароль не прийнято. Цій службі потрібен пароль програми.") : MT("The name or the password was not accepted.", "Имя или пароль не приняты.", "Ім’я або пароль не прийнято."))
                : g_strdup_printf("%s\n%s", MT("Unable to connect to the server.", "Не удалось соединиться с сервером.", "Не вдалося з’єднатися з сервером."), t->err);
            if (t->auth && strcmp(t->err, "no password")) { char *x = g_strdup_printf("%s\n%s: %s", m, MT("The server says", "Ответ сервера", "Відповідь сервера"), t->err); g_free(m); m = x; }
            gtk_label_set_text(GTK_LABEL(d->err), m);
            gtk_widget_set_visible(d->err, TRUE);
            g_free(m);
        } else {
            gint64 id = account_put(t->a);
            GError *e = NULL;
            gboolean kept = *t->a->goa || g_getenv("MAC_MAIL_PASSWORD") || secret_set(id, t->a->pass, &e);
            GtkWidget *win = d->win;
            mac_sheet_close(t->box);
            accounts_load();
            if (!kept) { /* works until Mail is closed */
                Account *a = account_of(id);
                if (a) { g_mutex_lock(&a->lock); g_free(a->pass); a->pass = g_strdup(t->a->pass); g_mutex_unlock(&a->lock); }
                const char *b[] = {MT("OK", "ОК", "ОК"), NULL};
                mac_alert(win, MT("The password could not be kept", "Пароль не удалось сохранить", "Пароль не вдалося зберегти"), e ? e->message : "", b, NULL, NULL);
            }
            g_clear_error(&e);
            refresh();
            prefs_fill();
        }
    }
    g_object_unref(t->box);
    account_unref(t->a);
    g_free(t->err); g_free(t);
    return G_SOURCE_REMOVE;
}
static gpointer try_thread(gpointer u) { Try *t = u; t->err = account_try(t->a, &t->auth); g_idle_add(try_over, t); return NULL; }
static void add_try(Add *d, Account *a) {
    Try *t = g_new0(Try, 1);
    t->a = a;
    t->box = g_object_ref(d->box);
    t->gen = ++d->gen;
    d->busy = TRUE;
    gtk_widget_set_sensitive(d->next, FALSE);
    gtk_widget_set_visible(d->err, FALSE);
    gtk_spinner_start(GTK_SPINNER(d->spin));
    g_thread_unref(g_thread_new("mail-try", try_thread, t));
}
static char *no_spaces(const char *s) { /* Google shows an app password as four groups, a copy brings the spaces along */
    GString *o = g_string_new(NULL);
    for (; *s; s = g_utf8_next_char(s)) { gunichar c = g_utf8_get_char(s); if (!g_unichar_isspace(c) && !g_unichar_iszerowidth(c)) g_string_append_unichar(o, c); }
    return g_string_free(o, FALSE);
}
static void add_next(GtkWidget *w G_GNUC_UNUSED, gpointer u) {
    Add *d = u;
    if (d->busy) return;
    if (!d->pass) {
        char *e = g_strstrip(g_strdup(gtk_editable_get_text(GTK_EDITABLE(d->name))));
        gboolean ok = mm_addr_ok(e);
        gtk_label_set_text(GTK_LABEL(d->err), ok && db_int("SELECT 1 FROM accounts WHERE email=? COLLATE NOCASE", "s", e) ? MT("This account is already in Mail.", "Эта учётная запись уже добавлена.", "Цей обліковий запис уже додано.") : MT("Enter a valid email address.", "Введите правильный адрес почты.", "Введіть правильну адресу пошти."));
        if (ok && !db_int("SELECT 1 FROM accounts WHERE email=? COLLATE NOCASE", "s", e)) { g_free(d->email); d->email = g_strdup(e); g_free(d->s.imap); g_free(d->s.smtp); servers_known(e, &d->s); add_fill(d, !strcmp(d->s.kind, "microsoft") ? 3 : 2); }
        else gtk_widget_set_visible(d->err, TRUE);
        g_free(e);
        return;
    }
    const char *full = gtk_editable_get_text(GTK_EDITABLE(d->name)), *pass = gtk_editable_get_text(GTK_EDITABLE(d->pass)), *user = d->email;
    if (!*pass) { gtk_widget_grab_focus(d->pass); return; }
    if (d->manual) {
        g_free(d->s.imap); g_free(d->s.smtp);
        user = gtk_editable_get_text(GTK_EDITABLE(d->f[0]));
        d->s.imap = g_strstrip(g_strdup(gtk_editable_get_text(GTK_EDITABLE(d->f[1])))); d->s.iport = atoi(gtk_editable_get_text(GTK_EDITABLE(d->f[2]))); d->s.isec = (int)gtk_drop_down_get_selected(GTK_DROP_DOWN(d->f[3])) + 1;
        d->s.smtp = g_strstrip(g_strdup(gtk_editable_get_text(GTK_EDITABLE(d->f[4])))); d->s.sport = atoi(gtk_editable_get_text(GTK_EDITABLE(d->f[5]))); d->s.ssec = (int)gtk_drop_down_get_selected(GTK_DROP_DOWN(d->f[6])) + 1;
        if (!strcmp(d->s.imap, "127.0.0.1") || !strcmp(d->s.imap, "localhost")) d->s.isec = d->s.ssec = SEC_NONE; /* a server on this computer */
    }
    Account *a = account_new(kind_name(d->s.kind, d->email), d->email, full, *user ? user : d->email, d->s.imap, d->s.iport, d->s.isec, d->s.smtp, d->s.sport, d->s.ssec, d->s.kind, "");
    a->pass = app_password(d->s.kind) ? no_spaces(pass) : g_strdup(pass);
    add_try(d, a);
}
static void add_back(GtkWidget *w G_GNUC_UNUSED, gpointer u) { Add *d = u; d->gen++; d->busy = FALSE; d->manual = FALSE; add_fill(d, 1); }
static void add_manual(GtkWidget *w G_GNUC_UNUSED, gpointer u) { Add *d = u; if (d->busy) return; d->manual = TRUE; add_fill(d, 2); }
static void add_link(GtkWidget *w G_GNUC_UNUSED, gpointer uri) { open_uri(uri); }
static void add_system(GtkWidget *w G_GNUC_UNUSED, gpointer u) {
    GError *e = NULL;
    char *v[] = {"gnome-control-center", "online-accounts", NULL};
    add_fill(u, 1); /* the account made there is offered here as soon as this window is active again */
    if (!g_spawn_async(NULL, v, NULL, G_SPAWN_SEARCH_PATH, NULL, NULL, NULL, &e)) { trouble(MT("System Settings could not be opened.", "Не удалось открыть Системные настройки.", "Не вдалося відкрити Системні параметри."), e->message); g_error_free(e); }
}
/* accounts that are already in System Settings */
typedef struct { char *path, *email, *name, *full, *iu, *ih, *su, *sh; int is, ss; } Goa;
static void goa_free(gpointer u) { Goa *g = u; g_free(g->path); g_free(g->email); g_free(g->name); g_free(g->full); g_free(g->iu); g_free(g->ih); g_free(g->su); g_free(g->sh); g_free(g); }
static GPtrArray *goa_accounts(void) {
    GPtrArray *r = g_ptr_array_new_with_free_func(goa_free);
    GDBusConnection *b = g_bus_get_sync(G_BUS_TYPE_SESSION, NULL, NULL);
    GVariant *v = b ? g_dbus_connection_call_sync(b, "org.gnome.OnlineAccounts", "/org/gnome/OnlineAccounts", "org.freedesktop.DBus.ObjectManager", "GetManagedObjects", NULL, G_VARIANT_TYPE("(a{oa{sa{sv}}})"), 0, 1500, NULL, NULL) : NULL;
    if (v) {
        GVariantIter *it;
        const char *path;
        GVariant *ifs;
        g_variant_get(v, "(a{oa{sa{sv}}})", &it);
        while (g_variant_iter_next(it, "{&o@a{sa{sv}}}", &path, &ifs)) {
            GVariant *m = g_variant_lookup_value(ifs, "org.gnome.OnlineAccounts.Mail", G_VARIANT_TYPE_VARDICT), *a = g_variant_lookup_value(ifs, "org.gnome.OnlineAccounts.Account", G_VARIANT_TYPE_VARDICT);
            gboolean off = FALSE, imap = TRUE;
            if (a) g_variant_lookup(a, "MailDisabled", "b", &off);
            if (m) g_variant_lookup(m, "ImapSupported", "b", &imap);
            if (m && a && !off && imap) {
                Goa *g = g_new0(Goa, 1);
                gboolean s = FALSE, t = FALSE;
                g->path = g_strdup(path);
                g_variant_lookup(m, "EmailAddress", "s", &g->email); g_variant_lookup(m, "Name", "s", &g->full); g_variant_lookup(a, "ProviderName", "s", &g->name);
                g_variant_lookup(m, "ImapHost", "s", &g->ih); g_variant_lookup(m, "ImapUserName", "s", &g->iu); g_variant_lookup(m, "SmtpHost", "s", &g->sh); g_variant_lookup(m, "SmtpUserName", "s", &g->su);
                g_variant_lookup(m, "ImapUseSsl", "b", &s); g_variant_lookup(m, "ImapUseTls", "b", &t); g->is = s ? SEC_TLS : t ? SEC_STARTTLS : SEC_NONE;
                s = t = FALSE;
                g_variant_lookup(m, "SmtpUseSsl", "b", &s); g_variant_lookup(m, "SmtpUseTls", "b", &t); g->ss = s ? SEC_TLS : t ? SEC_STARTTLS : SEC_NONE;
                if (g->email && *g->email && g->ih && *g->ih && g->sh && !db_int("SELECT 1 FROM accounts WHERE email=? COLLATE NOCASE", "s", g->email)) g_ptr_array_add(r, g); else goa_free(g);
            }
            if (m) g_variant_unref(m);
            if (a) g_variant_unref(a);
            g_variant_unref(ifs);
        }
        g_variant_iter_free(it);
        g_variant_unref(v);
    }
    if (b) g_object_unref(b);
    return r;
}
static void add_goa(GtkWidget *w, gpointer u) {
    Add *d = u;
    Goa *g = g_object_get_data(G_OBJECT(w), "goa");
    if (d->busy) return;
    char **i = g_strsplit(g->ih, ":", 2), **s = g_strsplit(g->sh, ":", 2);
    add_try(d, account_new(g->name && *g->name ? g->name : g->email, g->email, g->full ? g->full : "", g->iu && *g->iu ? g->iu : g->email, i[0], i[1] ? atoi(i[1]) : g->is == SEC_TLS ? 993 : 143, g->is, s[0] ? s[0] : "", s[0] && s[1] ? atoi(s[1]) : g->ss == SEC_TLS ? 465 : 587, g->ss, "goa", g->path));
    g_strfreev(i); g_strfreev(s);
}
static GtkWidget *form_row(GtkWidget *box, const char *label, GtkWidget *w) {
    GtkWidget *r = mac_hbox(NULL), *l = mac_label(label, "ml-pl", 1);
    gtk_box_set_spacing(GTK_BOX(r), 10);
    gtk_box_append(GTK_BOX(r), l); gtk_box_append(GTK_BOX(r), w);
    gtk_box_append(GTK_BOX(box), r);
    return r;
}
static GtkWidget *entry(const char *text, int chars) { GtkWidget *e = gtk_entry_new(); gtk_editable_set_text(GTK_EDITABLE(e), text ? text : ""); gtk_editable_set_width_chars(GTK_EDITABLE(e), chars); gtk_editable_set_max_width_chars(GTK_EDITABLE(e), chars); gtk_widget_set_hexpand(e, chars > 10); gtk_widget_set_valign(e, GTK_ALIGN_CENTER); return e; }
static void add_fill(Add *d, int step) { /* 1 address, 2 password, 3 sign in through System Settings */
    char *keep = d->pass ? g_strdup(gtk_editable_get_text(GTK_EDITABLE(d->pass))) : NULL;
    for (GtkWidget *c; (c = gtk_widget_get_first_child(d->box));) gtk_box_remove(GTK_BOX(d->box), c);
    d->pass = NULL;
    d->first = step == 1;
    GtkWidget *w, *r;
    const char *pn = d->email ? kind_name(d->s.kind, d->email) : "";
    gtk_box_append(GTK_BOX(d->box), mac_label(step == 1 ? MT("Add Account", "Добавление учётной записи", "Додавання облікового запису") : pn, "ma-title", 0));
    d->err = mac_label("", "ml-err", 0);
    gtk_label_set_wrap(GTK_LABEL(d->err), TRUE); gtk_label_set_max_width_chars(GTK_LABEL(d->err), 48);
    gtk_widget_set_visible(d->err, FALSE);
    d->next = mac_button(step == 1 ? MT("Continue", "Продолжить", "Продовжити") : MT("Sign In", "Войти", "Увійти"), "ma-default", G_CALLBACK(add_next), d);
    if (step == 1) {
        gtk_box_append(GTK_BOX(d->box), mac_label(MT("Enter your email address", "Введите адрес электронной почты", "Введіть адресу електронної пошти"), NULL, 0));
        d->name = entry(d->email, 30);
        gtk_entry_set_placeholder_text(GTK_ENTRY(d->name), "name@example.com");
        gtk_box_append(GTK_BOX(d->box), d->name);
        r = mac_hbox(NULL);
        gtk_box_append(GTK_BOX(r), mac_spacer()); gtk_box_append(GTK_BOX(r), d->next);
        gtk_box_append(GTK_BOX(d->box), r);
        GPtrArray *g = goa_accounts();
        w = mac_label(g->len ? MT("Or choose an account of System Settings:", "Или выберите запись из Системных настроек:", "Або виберіть запис із Системних параметрів:") : MT("Sign in to your mail account provider. iCloud, Google, Outlook, Yahoo and other IMAP services work.", "Войдите в учётную запись своей почтовой службы. Подходят iCloud, Google, Outlook, Yahoo и другие службы с IMAP.", "Увійдіть в обліковий запис своєї поштової служби. Підходять iCloud, Google, Outlook, Yahoo та інші служби з IMAP."), "ml-hint", 0);
        gtk_label_set_wrap(GTK_LABEL(w), TRUE); gtk_label_set_max_width_chars(GTK_LABEL(w), 52);
        gtk_box_append(GTK_BOX(d->box), w);
        for (guint i = 0; i < g->len; i++) {
            Goa *x = g_ptr_array_index(g, i);
            char *t = g_strdup_printf("%s — %s", x->name ? x->name : "", x->email);
            w = mac_button(t, "ma-wide", G_CALLBACK(add_goa), d);
            g_object_set_data_full(G_OBJECT(w), "goa", x, goa_free);
            gtk_box_append(GTK_BOX(d->box), w);
            g_free(t);
        }
        g_ptr_array_set_free_func(g, NULL);
        g_ptr_array_unref(g);
    } else if (step == 3 || !strcmp(d->s.kind, "google")) {
        w = mac_label(step == 3 ? MT("Outlook lets programs in only through its own sign-in page. Sign in under System Settings → Online Accounts, then choose the account here.", "Outlook пускает программы только через свою страницу входа. Войдите в «Системные настройки» → «Сетевые учётные записи», затем выберите запись здесь.", "Outlook пускає програми лише через свою сторінку входу. Увійдіть у «Системні параметри» → «Мережеві облікові записи», потім виберіть запис тут.")
            : MT("Google: sign in under System Settings → Online Accounts, or enter an app password.", "Google: войдите в «Системные настройки» → «Сетевые учётные записи» или введите пароль приложения.", "Google: увійдіть у «Системні параметри» → «Мережеві облікові записи» або введіть пароль програми."), "ml-hint", 0);
        gtk_label_set_wrap(GTK_LABEL(w), TRUE); gtk_label_set_max_width_chars(GTK_LABEL(w), 52);
        gtk_box_append(GTK_BOX(d->box), w);
        gtk_box_append(GTK_BOX(d->box), mac_button(MT("Open System Settings", "Открыть Системные настройки", "Відкрити Системні параметри"), "ma-wide", G_CALLBACK(add_system), d));
    }
    if (step == 2) {
        const char *link = app_password(d->s.kind), *real = my_name();
        d->name = entry(real && strcmp(real, "Unknown") ? real : "", 26);
        form_row(d->box, MT("Name:", "Имя:", "Ім’я:"), d->name);
        form_row(d->box, MT("Email Address:", "Адрес почты:", "Адреса пошти:"), mac_label(d->email, NULL, 0));
        d->pass = gtk_password_entry_new();
        gtk_password_entry_set_show_peek_icon(GTK_PASSWORD_ENTRY(d->pass), TRUE);
        gtk_widget_set_hexpand(d->pass, TRUE);
        if (keep) gtk_editable_set_text(GTK_EDITABLE(d->pass), keep);
        form_row(d->box, link ? MT("App Password:", "Пароль приложения:", "Пароль програми:") : MT("Password:", "Пароль:", "Пароль:"), d->pass);
        g_signal_connect(d->pass, "activate", G_CALLBACK(add_next), d);
        if (link) {
            w = mac_label(!strcmp(d->s.kind, "icloud") ? MT("Apple does not accept the usual Apple Account password here. Make an app-specific password: Sign-In and Security → App-Specific Passwords.", "Обычный пароль учётной записи Apple здесь не подходит. Создайте пароль приложения: «Вход и безопасность» → «Пароли приложений».", "Звичайний пароль облікового запису Apple тут не підходить. Створіть пароль програми: «Вхід і безпека» → «Паролі програм».") : MT("The usual password does not work here, the service needs an app password.", "Обычный пароль здесь не подходит, служба требует пароль приложения.", "Звичайний пароль тут не підходить, служба вимагає пароль програми."), "ml-hint", 0);
            gtk_label_set_wrap(GTK_LABEL(w), TRUE); gtk_label_set_max_width_chars(GTK_LABEL(w), 52);
            gtk_box_append(GTK_BOX(d->box), w);
            r = gtk_button_new_with_label(MT("Create an App Password…", "Создать пароль приложения…", "Створити пароль програми…"));
            gtk_widget_add_css_class(r, "ml-link"); gtk_widget_set_halign(r, GTK_ALIGN_START);
            g_signal_connect(r, "clicked", G_CALLBACK(add_link), (gpointer)link);
            gtk_box_append(GTK_BOX(d->box), r);
        }
        if (d->manual) {
            const char *sec[] = {"SSL/TLS", "STARTTLS", NULL};
            char ip[8], sp[8];
            g_snprintf(ip, sizeof ip, "%d", d->s.iport); g_snprintf(sp, sizeof sp, "%d", d->s.sport);
            d->f[0] = entry(d->email, 26); d->f[1] = entry(d->s.imap, 18); d->f[2] = entry(ip, 5); d->f[3] = gtk_drop_down_new_from_strings(sec); d->f[4] = entry(d->s.smtp, 18); d->f[5] = entry(sp, 5); d->f[6] = gtk_drop_down_new_from_strings(sec);
            gtk_drop_down_set_selected(GTK_DROP_DOWN(d->f[3]), (guint)MAX(d->s.isec - 1, 0)); gtk_drop_down_set_selected(GTK_DROP_DOWN(d->f[6]), (guint)MAX(d->s.ssec - 1, 0));
            form_row(d->box, MT("User Name:", "Имя пользователя:", "Ім’я користувача:"), d->f[0]);
            r = form_row(d->box, MT("Incoming Mail Server:", "Сервер входящей почты:", "Сервер вхідної пошти:"), d->f[1]); gtk_box_append(GTK_BOX(r), d->f[2]); gtk_box_append(GTK_BOX(r), d->f[3]);
            r = form_row(d->box, MT("Outgoing Mail Server:", "Сервер исходящей почты:", "Сервер вихідної пошти:"), d->f[4]); gtk_box_append(GTK_BOX(r), d->f[5]); gtk_box_append(GTK_BOX(r), d->f[6]);
        } else {
            r = gtk_button_new_with_label(MT("Enter Servers Manually…", "Указать серверы вручную…", "Вказати сервери вручну…"));
            gtk_widget_add_css_class(r, "ml-link"); gtk_widget_set_halign(r, GTK_ALIGN_START);
            g_signal_connect(r, "clicked", G_CALLBACK(add_manual), d);
            gtk_box_append(GTK_BOX(d->box), r);
        }
    }
    gtk_box_append(GTK_BOX(d->box), d->err);
    w = mac_vbox(NULL);
    gtk_widget_set_vexpand(w, TRUE);
    gtk_box_append(GTK_BOX(d->box), w);
    r = mac_hbox(NULL);
    gtk_box_set_spacing(GTK_BOX(r), 8);
    gtk_box_append(GTK_BOX(r), d->spin = gtk_spinner_new());
    gtk_box_append(GTK_BOX(r), mac_spacer());
    gtk_box_append(GTK_BOX(r), mac_button(MT("Cancel", "Отменить", "Скасувати"), NULL, G_CALLBACK(on_cancel), NULL));
    if (step > 1) gtk_box_append(GTK_BOX(r), mac_button(MT("Back", "Назад", "Назад"), NULL, G_CALLBACK(add_back), d));
    if (step == 2) gtk_box_append(GTK_BOX(r), d->next);
    if (step == 3) g_object_ref_sink(d->next), g_object_unref(d->next), d->next = gtk_widget_get_last_child(r);
    gtk_box_append(GTK_BOX(d->box), r);
    if (step == 1) { g_signal_connect(d->name, "activate", G_CALLBACK(add_next), d); if (gtk_widget_get_root(d->box)) gtk_widget_grab_focus(d->name); }
    if (step == 2 && gtk_widget_get_root(d->box)) gtk_widget_grab_focus(d->pass);
    g_free(keep);
}
static void add_again(GObject *w, GParamSpec *p G_GNUC_UNUSED, gpointer box) {
    Add *d = g_object_get_data(G_OBJECT(box), "add");
    if (!d || d->busy || d->pass || !d->first || !gtk_window_is_active(GTK_WINDOW(w))) return;
    char *t = g_strdup(gtk_editable_get_text(GTK_EDITABLE(d->name)));
    add_fill(d, 1);
    gtk_editable_set_text(GTK_EDITABLE(d->name), t);
    g_free(t);
}
static void account_sheet_on(GtkWidget *win) {
    Add *d = g_new0(Add, 1);
    d->win = win;
    d->box = mac_vbox("ml-form");
    gtk_widget_add_css_class(d->box, "ml-add");
    g_object_set_data_full(G_OBJECT(d->box), "add", d, add_free);
    d->s.kind = "imap";
    add_fill(d, 1);
    g_signal_connect_object(win, "notify::is-active", G_CALLBACK(add_again), d->box, 0);
    mac_sheet(win, d->box, NULL);
    gtk_widget_grab_focus(d->name);
}

/* ---- Settings ---- */
static struct { GtkWidget *win, *stack, *title, *tab[9], *accs, *accd, *signs, *signname, *signtext, *rules, *blocked; const char *page; gboolean quiet; int sign; gint64 acc; } P;
static void account_sheet(void) { /* over the window in use; an open sheet stays the only one */
    GtkWidget *w = P.win && gtk_widget_get_visible(P.win) && gtk_window_is_active(GTK_WINDOW(P.win)) ? P.win : S.win;
    gtk_window_present(GTK_WINDOW(w));
    if (gtk_widget_get_sensitive(gtk_overlay_get_child(GTK_OVERLAY(g_object_get_data(G_OBJECT(w), "ma-overlay"))))) account_sheet_on(w);
}
static void reading_new(void) { refresh(); if (S.rd.shown) reader_load(&S.rd); }
static void check_set(GObject *w, GParamSpec *p G_GNUC_UNUSED, gpointer key) {
    if (P.quiet) return;
    opt_set(key, gtk_check_button_get_active(GTK_CHECK_BUTTON(w)));
    reading_new();
}
static GtkWidget *check_row(GtkWidget *page, const char *label, const char *text, const char *key, gboolean def) {
    GtkWidget *c = gtk_check_button_new_with_label(text);
    gtk_check_button_set_active(GTK_CHECK_BUTTON(c), opt(key, def) != 0);
    g_signal_connect(c, "notify::active", G_CALLBACK(check_set), (gpointer)key);
    form_row(page, label, c);
    return c;
}
static void drop_set(GObject *w, GParamSpec *p G_GNUC_UNUSED, gpointer key) {
    const int *v = g_object_get_data(w, "vals");
    if (P.quiet) return;
    guint i = gtk_drop_down_get_selected(GTK_DROP_DOWN(w));
    opt_set(key, v ? v[i] : (gint64)i);
    if (!strcmp(key, "check")) wake_all();
    reading_new();
}
static void drop_row(GtkWidget *page, const char *label, const char *key, gint64 def, const char *const *names, const int *vals) { /* vals stays in memory */
    GtkWidget *d = gtk_drop_down_new_from_strings(names);
    gint64 now = opt(key, def);
    for (guint i = 0; names[i]; i++) if ((vals ? vals[i] : (int)i) == now) gtk_drop_down_set_selected(GTK_DROP_DOWN(d), i);
    g_object_set_data(G_OBJECT(d), "vals", (gpointer)vals);
    g_signal_connect(d, "notify::selected", G_CALLBACK(drop_set), (gpointer)key);
    form_row(page, label, d);
}
static GtkWidget *hint(GtkWidget *page, const char *t) { GtkWidget *l = mac_label(t, "ml-hint", 0); gtk_label_set_wrap(GTK_LABEL(l), TRUE); gtk_label_set_max_width_chars(GTK_LABEL(l), 80); gtk_box_append(GTK_BOX(page), l); return l; }
static GtkWidget *table(GtkWidget **list, int w, int h, GCallback cb) {
    GtkWidget *s = gtk_scrolled_window_new();
    *list = gtk_list_box_new();
    gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(s), *list);
    gtk_scrolled_window_set_policy(GTK_SCROLLED_WINDOW(s), GTK_POLICY_NEVER, GTK_POLICY_AUTOMATIC);
    gtk_widget_set_size_request(s, w, h);
    gtk_widget_add_css_class(s, "ml-table");
    gtk_widget_set_overflow(s, GTK_OVERFLOW_HIDDEN);
    if (cb) g_signal_connect(*list, "row-selected", cb, NULL);
    return s;
}
static void table_add(GtkWidget *list, const char *a, const char *b, gpointer id, GtkWidget *before) {
    GtkWidget *r = gtk_list_box_row_new(), *h = mac_hbox(NULL), *v = mac_vbox(NULL), *l = mac_label(a, NULL, 0);
    if (before) gtk_box_append(GTK_BOX(h), before);
    gtk_label_set_ellipsize(GTK_LABEL(l), PANGO_ELLIPSIZE_END);
    gtk_widget_set_valign(v, GTK_ALIGN_CENTER);
    gtk_box_append(GTK_BOX(v), l);
    if (b && *b) { l = mac_label(b, NULL, 0); gtk_widget_set_opacity(l, .6); gtk_label_set_ellipsize(GTK_LABEL(l), PANGO_ELLIPSIZE_END); gtk_box_append(GTK_BOX(v), l); }
    gtk_widget_set_hexpand(v, TRUE);
    gtk_box_append(GTK_BOX(h), v);
    gtk_list_box_row_set_child(GTK_LIST_BOX_ROW(r), h);
    g_object_set_data(G_OBJECT(r), "id", id);
    gtk_list_box_append(GTK_LIST_BOX(list), r);
}
static int table_id(GtkWidget *list) { GtkListBoxRow *r = gtk_list_box_get_selected_row(GTK_LIST_BOX(list)); return r ? GPOINTER_TO_INT(g_object_get_data(G_OBJECT(r), "id")) : -1; }
static GtkWidget *pm(GCallback plus, GCallback minus) {
    GtkWidget *b = mac_hbox(NULL);
    gtk_box_set_spacing(GTK_BOX(b), 6);
    gtk_box_append(GTK_BOX(b), mac_button("+", "ml-pm", plus, NULL)); gtk_box_append(GTK_BOX(b), mac_button("−", "ml-pm", minus, NULL));
    return b;
}
/* accounts */
static void acc_save(GtkWidget *b G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    GtkWidget **f = g_object_get_data(G_OBJECT(P.accd), "f");
    if (!f || !P.acc) return;
    const char *pass = f[7] ? gtk_editable_get_text(GTK_EDITABLE(f[7])) : "";
#define E(i) gtk_editable_get_text(GTK_EDITABLE(f[i]))
    db_run("UPDATE accounts SET name=?, fullname=?, enabled=? WHERE id=?", "ssii", E(0), E(1), (gint64)gtk_check_button_get_active(GTK_CHECK_BUTTON(f[2])), P.acc);
    if (f[3]) db_run("UPDATE accounts SET imap_host=?, imap_port=?, smtp_host=?, smtp_port=? WHERE id=?", "sisii", E(3), (gint64)atoi(E(4)), E(5), (gint64)atoi(E(6)), P.acc);
#undef E
    if (*pass) { GError *e = NULL; if (!secret_set(P.acc, pass, &e)) { const char *k[] = {MT("OK", "ОК", "ОК"), NULL}; mac_alert(P.win, MT("The password could not be kept", "Пароль не удалось сохранить", "Пароль не вдалося зберегти"), e ? e->message : "", k, NULL, NULL); } g_clear_error(&e); }
    g_hash_table_remove(S.errors, GINT_TO_POINTER((int)P.acc));
    accounts_load();
    refresh();
    prefs_fill();
}
static void acc_shown(GtkListBox *l G_GNUC_UNUSED, GtkListBoxRow *r, gpointer u G_GNUC_UNUSED) {
    if (P.quiet) return;
    for (GtkWidget *c; (c = gtk_widget_get_first_child(P.accd));) gtk_box_remove(GTK_BOX(P.accd), c);
    P.acc = r ? GPOINTER_TO_INT(g_object_get_data(G_OBJECT(r), "id")) : 0;
    GtkWidget **f = g_new0(GtkWidget *, 8);
    g_object_set_data_full(G_OBJECT(P.accd), "f", f, g_free);
    if (!P.acc) { hint(P.accd, MT("Add an account with +", "Добавьте учётную запись кнопкой +", "Додайте обліковий запис кнопкою +")); return; }
    sqlite3_stmt *q = db_q("SELECT " ACCOUNT_COLS " FROM accounts WHERE id=?", "i", P.acc);
    if (sqlite3_step(q) == SQLITE_ROW) {
        f[2] = gtk_check_button_new_with_label(MT("Enable this account", "Включить эту учётную запись", "Увімкнути цей обліковий запис"));
        gtk_check_button_set_active(GTK_CHECK_BUTTON(f[2]), sqlite3_column_int(q, 13));
        gtk_box_append(GTK_BOX(P.accd), f[2]);
        form_row(P.accd, MT("Description:", "Описание:", "Опис:"), f[0] = entry(col(q, 1), 20));
        form_row(P.accd, MT("Email Address:", "Адрес почты:", "Адреса пошти:"), mac_label(col(q, 2), NULL, 0));
        form_row(P.accd, MT("Full Name:", "Полное имя:", "Повне ім’я:"), f[1] = entry(col(q, 3), 20));
        if (!*col(q, 12)) {
            GtkWidget *h;
            h = form_row(P.accd, MT("Incoming Mail Server:", "Сервер входящей почты:", "Сервер вхідної пошти:"), f[3] = entry(col(q, 5), 14)); gtk_box_append(GTK_BOX(h), f[4] = entry(col(q, 6), 4));
            h = form_row(P.accd, MT("Outgoing Mail Server:", "Сервер исходящей почты:", "Сервер вихідної пошти:"), f[5] = entry(col(q, 8), 14)); gtk_box_append(GTK_BOX(h), f[6] = entry(col(q, 9), 4));
            f[7] = gtk_password_entry_new();
            g_object_set(f[7], "placeholder-text", MT("Unchanged", "Без изменений", "Без змін"), NULL);
            gtk_widget_set_hexpand(f[7], TRUE);
            form_row(P.accd, MT("New Password:", "Новый пароль:", "Новий пароль:"), f[7]);
        } else hint(P.accd, MT("This account belongs to System Settings → Online Accounts.", "Эта запись взята из «Системные настройки» → «Сетевые учётные записи».", "Цей запис узято з «Системні параметри» → «Мережеві облікові записи»."));
        char *e = g_hash_table_lookup(S.errors, GINT_TO_POINTER((int)P.acc));
        if (e) { GtkWidget *l = mac_label(e, "ml-err", 0); gtk_label_set_wrap(GTK_LABEL(l), TRUE); gtk_label_set_max_width_chars(GTK_LABEL(l), 46); gtk_box_append(GTK_BOX(P.accd), l); }
        GtkWidget *h = mac_hbox(NULL);
        gtk_box_append(GTK_BOX(h), mac_spacer()); gtk_box_append(GTK_BOX(h), mac_button(MT("Save", "Сохранить", "Зберегти"), "ma-default", G_CALLBACK(acc_save), NULL));
        gtk_box_append(GTK_BOX(P.accd), h);
    }
    sqlite3_finalize(q);
}
static void acc_add(GtkWidget *w G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { account_sheet_on(P.win); }
static void acc_kill(int a, gpointer u) {
    gint64 id = GPOINTER_TO_INT(u);
    if (a) return;
    for (guint i = 0; i < ACC->len; i++) if (((Account *)ACC->pdata[i])->id == id) { account_stop(ACC->pdata[i]); g_ptr_array_remove_index(ACC, i); break; }
    GArray *b = g_array_new(FALSE, FALSE, sizeof(gint64));
    sqlite3_stmt *q = db_q("SELECT id FROM boxes WHERE account=?", "i", id);
    while (sqlite3_step(q) == SQLITE_ROW) { gint64 v = sqlite3_column_int64(q, 0); g_array_append_val(b, v); }
    sqlite3_finalize(q);
    for (guint i = 0; i < b->len; i++) box_drop(g_array_index(b, gint64, i));
    g_array_unref(b);
    db_run("DELETE FROM boxes WHERE account=?", "i", id); db_run("DELETE FROM ops WHERE account=?", "i", id); db_run("DELETE FROM outbox WHERE account=?", "i", id); db_run("DELETE FROM accounts WHERE id=?", "i", id);
    secret_forget(id);
    g_hash_table_remove(S.errors, GINT_TO_POINTER((int)id));
    src_go(src_new(SRC_INBOX, 0, NULL));
    refresh();
    prefs_fill();
}
static void acc_remove(GtkWidget *w G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    if (!P.acc) return;
    const char *b[] = {MT("Remove", "Удалить", "Вилучити"), MT("Cancel", "Отменить", "Скасувати"), NULL};
    char *e = db_text("SELECT email FROM accounts WHERE id=?", "i", P.acc), *t = g_strdup_printf(MT("Remove the account “%s”?", "Удалить учётную запись «%s»?", "Вилучити обліковий запис «%s»?"), e);
    mac_alert(P.win, t, MT("Its messages are removed from this computer and stay on the server. Unsent messages are lost.", "Письма исчезнут с этого компьютера, но останутся на сервере. Неотправленные письма пропадут.", "Листи зникнуть із цього комп’ютера, але залишаться на сервері. Ненадіслані листи буде втрачено."), b, acc_kill, GINT_TO_POINTER((int)P.acc));
    g_free(e); g_free(t);
}
/* signatures */
static JsonObject *sign_at(int i) { JsonArray *l = opt_list("signs"); return i >= 0 && i < (int)json_array_get_length(l) ? json_array_get_object_element(l, (guint)i) : NULL; }
static void sign_typed(gpointer w G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    JsonObject *o = sign_at(P.sign);
    if (P.quiet || !o) return;
    GtkTextBuffer *b = gtk_text_view_get_buffer(GTK_TEXT_VIEW(P.signtext));
    GtkTextIter s, e;
    gtk_text_buffer_get_bounds(b, &s, &e);
    char *t = gtk_text_buffer_get_text(b, &s, &e, FALSE);
    json_object_set_string_member(o, "text", t); json_object_set_string_member(o, "name", gtk_editable_get_text(GTK_EDITABLE(P.signname)));
    set_save();
    g_free(t);
    GtkListBoxRow *r = gtk_list_box_get_selected_row(GTK_LIST_BOX(P.signs));
    if (r) gtk_label_set_text(GTK_LABEL(gtk_widget_get_first_child(gtk_widget_get_first_child(gtk_list_box_row_get_child(r)))), gtk_editable_get_text(GTK_EDITABLE(P.signname)));
}
static void sign_shown(GtkListBox *l G_GNUC_UNUSED, GtkListBoxRow *r, gpointer u G_GNUC_UNUSED) {
    if (P.quiet) return;
    P.sign = r ? GPOINTER_TO_INT(g_object_get_data(G_OBJECT(r), "id")) : -1;
    JsonObject *o = sign_at(P.sign);
    P.quiet = TRUE;
    gtk_editable_set_text(GTK_EDITABLE(P.signname), o ? json_object_get_string_member_with_default(o, "name", "") : "");
    gtk_text_buffer_set_text(gtk_text_view_get_buffer(GTK_TEXT_VIEW(P.signtext)), o ? json_object_get_string_member_with_default(o, "text", "") : "", -1);
    gtk_widget_set_sensitive(P.signname, o != NULL); gtk_widget_set_sensitive(P.signtext, o != NULL);
    P.quiet = FALSE;
}
static void sign_add(GtkWidget *w G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    JsonArray *l = opt_list("signs");
    JsonObject *o = json_object_new();
    char *n = g_strdup_printf("%s %u", MT("Signature", "Подпись", "Підпис"), json_array_get_length(l) + 1);
    json_object_set_string_member(o, "name", n);
    json_object_set_string_member(o, "text", my_name());
    json_array_add_object_element(l, o);
    set_save();
    g_free(n);
    P.sign = (int)json_array_get_length(l) - 1;
    prefs_fill();
}
static void sign_remove(GtkWidget *w G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { if (!sign_at(P.sign)) return; json_array_remove_element(opt_list("signs"), (guint)P.sign); set_save(); P.sign = MAX(P.sign - 1, 0); prefs_fill(); }
static void sign_chosen(GObject *d, GParamSpec *p G_GNUC_UNUSED, gpointer key) {
    if (P.quiet) return;
    GtkStringObject *o = gtk_drop_down_get_selected_item(GTK_DROP_DOWN(d));
    guint i = gtk_drop_down_get_selected(GTK_DROP_DOWN(d));
    opts_set(key, i == 0 ? "" : i == 1 ? "*" : gtk_string_object_get_string(o));
}
/* rules */
static void rule_on(GObject *c, GParamSpec *p G_GNUC_UNUSED, gpointer i) { json_object_set_boolean_member(json_array_get_object_element(opt_list("rules"), (guint)GPOINTER_TO_INT(i)), "on", gtk_check_button_get_active(GTK_CHECK_BUTTON(c))); set_save(); rules_build(); }
static void rule_do(GtkWidget *w G_GNUC_UNUSED, gpointer k) { /* 0 add, 1 edit, 2 duplicate, 3 remove, 4 up, 5 down */
    int a = GPOINTER_TO_INT(k), i = table_id(P.rules);
    JsonArray *l = opt_list("rules");
    int n = (int)json_array_get_length(l);
    if (a == 0) { edit_sheet(P.win, TRUE, -1); return; }
    if (i < 0 || i >= n) return;
    if (a == 1) { edit_sheet(P.win, TRUE, i); return; }
    if (a == 2) { JsonNode *c = json_node_copy(json_array_get_element(l, (guint)i)); char *t = json_to_string(c, FALSE); json_array_add_element(l, json_from_string(t, NULL)); json_node_free(c); g_free(t); }
    if (a == 3) json_array_remove_element(l, (guint)i);
    if ((a == 4 && i > 0) || (a == 5 && i < n - 1)) {
        int j = a == 4 ? i - 1 : i + 1;
        JsonArray *m = json_array_new();
        for (int x = 0; x < n; x++) json_array_add_object_element(m, json_object_ref(json_array_get_object_element(l, (guint)(x == i ? j : x == j ? i : x))));
        g_rec_mutex_lock(&DB.setl);
        json_object_set_array_member(DB.set, "rules", m);
        g_rec_mutex_unlock(&DB.setl);
        i = j;
    }
    set_save();
    rules_build();
    prefs_fill();
    GtkListBoxRow *r = gtk_list_box_get_row_at_index(GTK_LIST_BOX(P.rules), i);
    if (r) gtk_list_box_select_row(GTK_LIST_BOX(P.rules), r);
}
/* people whose letters are not wanted */
static void block_off(GtkWidget *w G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { GtkListBoxRow *r = gtk_list_box_get_selected_row(GTK_LIST_BOX(P.blocked)); if (r) { db_run("DELETE FROM blocked WHERE rowid=?", "i", (gint64)GPOINTER_TO_INT(g_object_get_data(G_OBJECT(r), "id"))); prefs_fill(); refresh(); } }
static void block_new(const char *t, gint64 i G_GNUC_UNUSED) { if (mm_addr_ok(t)) { char *l = g_ascii_strdown(t, -1); db_run("INSERT OR IGNORE INTO blocked VALUES(?)", "s", l); g_free(l); prefs_fill(); refresh(); } }
static void block_on(GtkWidget *w G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    GtkWidget *was = S.win;
    S.win = P.win; /* the sheet belongs to this window */
    name_sheet(MT("Block an Email Address", "Заблокировать адрес", "Заблокувати адресу"), "", block_new, 0);
    S.win = was;
}
static void junk_reset(GtkWidget *w G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { db_run("DELETE FROM junkers", NULL); }
static void make_default(GtkWidget *b, gpointer u G_GNUC_UNUSED) {
    GDesktopAppInfo *i = g_desktop_app_info_new("org.macw1y.Mail.desktop");
    GError *e = NULL;
    if (i && g_app_info_set_as_default_for_type(G_APP_INFO(i), "x-scheme-handler/mailto", &e)) gtk_button_set_label(GTK_BUTTON(b), MT("Mail is the default", "Почта — основная программа", "Пошта — основна програма"));
    g_clear_error(&e);
    if (i) g_object_unref(i);
}
static void font_set(GObject *b, GParamSpec *p G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) {
    if (P.quiet) return;
    const PangoFontDescription *f = gtk_font_dialog_button_get_font_desc(GTK_FONT_DIALOG_BUTTON(b));
    const char *n = f ? pango_font_description_get_family(f) : NULL;
    if (!n || strpbrk(n, "\"';{}<>")) return;
    opts_set("write-font", n);
    int z = pango_font_description_get_size(f) / PANGO_SCALE;
    if (z > 6) opt_set("font-size", CLAMP(z, 9, 30));
    reading_new();
}
static const char *PAGES[] = {"general", "accounts", "junk", "fonts", "viewing", "composing", "signatures", "rules", "privacy"};
static void tab_go(const char *id) {
    static const char *const EN[] = {"General", "Accounts", "Junk Mail", "Fonts & Colors", "Viewing", "Composing", "Signatures", "Rules", "Privacy"}, *const RU[] = {"Основные", "Учётные записи", "Спам", "Шрифты", "Просмотр", "Создание", "Подписи", "Правила", "Конфиденциальность"}, *const UK[] = {"Загальні", "Облікові записи", "Спам", "Шрифти", "Перегляд", "Створення", "Підписи", "Правила", "Приватність"};
    gtk_stack_set_visible_child_name(GTK_STACK(P.stack), id);
    for (int i = 0; i < 9; i++) {
        if (!strcmp(PAGES[i], id)) { gtk_widget_add_css_class(P.tab[i], "on"); P.page = PAGES[i]; gtk_label_set_text(GTK_LABEL(P.title), MT(EN[i], RU[i], UK[i])); }
        else gtk_widget_remove_css_class(P.tab[i], "on");
    }
}
static void on_tab(GtkWidget *b G_GNUC_UNUSED, gpointer id) { tab_go(id); }
static GtkWidget *page_new(const char *id) { GtkWidget *p = mac_vbox("ml-page"); gtk_stack_add_named(GTK_STACK(P.stack), p, id); return p; }
static void prefs_fill(void) { /* lists of accounts, signatures, rules */
    if (!P.win) return;
    if (P.sign < 0) P.sign = 0;
    P.quiet = TRUE;
    gint64 acc = P.acc;
    gtk_list_box_remove_all(GTK_LIST_BOX(P.accs));
    sqlite3_stmt *q = db_q("SELECT id, name, email FROM accounts ORDER BY pos, id", NULL);
    while (sqlite3_step(q) == SQLITE_ROW) { GtkWidget *g = glyph(K_AT, 22); gtk_widget_set_margin_end(g, 8); table_add(P.accs, col(q, 1), col(q, 2), GINT_TO_POINTER((int)sqlite3_column_int64(q, 0)), g); }
    sqlite3_finalize(q);
    gtk_list_box_remove_all(GTK_LIST_BOX(P.signs));
    JsonArray *l = opt_list("signs");
    for (guint i = 0; i < json_array_get_length(l); i++) table_add(P.signs, json_object_get_string_member_with_default(json_array_get_object_element(l, i), "name", ""), NULL, GINT_TO_POINTER((int)i), NULL);
    gtk_list_box_remove_all(GTK_LIST_BOX(P.rules));
    l = opt_list("rules");
    for (guint i = 0; i < json_array_get_length(l); i++) {
        JsonObject *o = json_array_get_object_element(l, i);
        GtkWidget *c = gtk_check_button_new();
        gtk_check_button_set_active(GTK_CHECK_BUTTON(c), json_object_get_boolean_member_with_default(o, "on", TRUE));
        g_signal_connect(c, "notify::active", G_CALLBACK(rule_on), GINT_TO_POINTER((int)i));
        table_add(P.rules, json_object_get_string_member_with_default(o, "name", ""), NULL, GINT_TO_POINTER((int)i), c);
    }
    gtk_list_box_remove_all(GTK_LIST_BOX(P.blocked));
    q = db_q("SELECT rowid, addr FROM blocked ORDER BY addr", NULL);
    while (sqlite3_step(q) == SQLITE_ROW) table_add(P.blocked, col(q, 1), NULL, GINT_TO_POINTER((int)sqlite3_column_int64(q, 0)), NULL);
    sqlite3_finalize(q);
    /* which signature belongs to which account */
    GtkWidget *who = g_object_get_data(G_OBJECT(P.signs), "who");
    for (GtkWidget *c; (c = gtk_widget_get_first_child(who));) gtk_box_remove(GTK_BOX(who), c);
    l = opt_list("signs");
    for (guint i = 0; ACC && i < ACC->len; i++) {
        Account *a = ACC->pdata[i];
        char k[32], *t = g_strdup_printf("%s:", a->name);
        g_snprintf(k, sizeof k, "sign-%ld", (long)a->id);
        const char *key = g_intern_string(k), *now = opts(key, "");
        GtkStringList *m = gtk_string_list_new((const char *[]){MT("None", "Нет", "Немає"), MT("At Random", "Случайная", "Випадковий"), NULL});
        guint pick = !strcmp(now, "*") ? 1 : 0;
        for (guint j = 0; j < json_array_get_length(l); j++) { const char *n = json_object_get_string_member_with_default(json_array_get_object_element(l, j), "name", ""); gtk_string_list_append(m, n); if (*now && !strcmp(n, now)) pick = j + 2; }
        GtkWidget *d = gtk_drop_down_new(G_LIST_MODEL(m), NULL);
        gtk_drop_down_set_selected(GTK_DROP_DOWN(d), pick);
        g_signal_connect(d, "notify::selected", G_CALLBACK(sign_chosen), (gpointer)key);
        form_row(who, t, d);
        g_free(t);
    }
    P.quiet = FALSE;
    GtkListBoxRow *r = NULL;
    for (int i = 0; (r = gtk_list_box_get_row_at_index(GTK_LIST_BOX(P.accs), i)); i++) if (GPOINTER_TO_INT(g_object_get_data(G_OBJECT(r), "id")) == (int)acc) break;
    if (!r) r = gtk_list_box_get_row_at_index(GTK_LIST_BOX(P.accs), 0);
    gtk_list_box_select_row(GTK_LIST_BOX(P.accs), r);
    if (!r) acc_shown(NULL, NULL, NULL);
    r = gtk_list_box_get_row_at_index(GTK_LIST_BOX(P.signs), MAX(P.sign, 0));
    gtk_list_box_select_row(GTK_LIST_BOX(P.signs), r);
    if (!r) sign_shown(NULL, NULL, NULL);
}
static void prefs_gone(GtkWidget *w G_GNUC_UNUSED, gpointer u G_GNUC_UNUSED) { P.win = NULL; rules_shown = NULL; }
static void prefs_open(const char *page) {
    if (P.win) { gtk_window_present(GTK_WINDOW(P.win)); if (page) tab_go(page); return; }
    static const char *const EN[] = {"General", "Accounts", "Junk Mail", "Fonts", "Viewing", "Composing", "Signatures", "Rules", "Privacy"}, *const RU[] = {"Основные", "Уч. записи", "Спам", "Шрифты", "Просмотр", "Создание", "Подписи", "Правила", "Приватность"}, *const UK[] = {"Загальні", "Обл. записи", "Спам", "Шрифти", "Перегляд", "Створення", "Підписи", "Правила", "Приватність"};
    static const Glyph G[] = {K_GEAR, K_AT, K_JUNK, K_FONT, K_GLASSES, K_COMPOSE, K_SIGN, K_RULES, K_HAND};
    GtkWidget *b = mac_vbox("ml-comp"), *top = mac_hbox("ml-ctop"), *tabs = mac_hbox("ml-tabs"), *p, *h, *v, *s;
    P.win = mac_window(APP, MT("Mail Settings", "Настройки Почты", "Параметри Пошти"), 760, 560, "ml-win");
    P.sign = 0;
    g_signal_connect(P.win, "map", G_CALLBACK(look_dark), NULL);
    g_signal_connect(P.win, "destroy", G_CALLBACK(prefs_gone), NULL);
    gtk_box_append(GTK_BOX(top), mac_traffic());
    P.title = mac_label("", "ma-title", .5);
    gtk_widget_set_hexpand(P.title, TRUE);
    gtk_box_append(GTK_BOX(top), P.title);
    gtk_box_append(GTK_BOX(b), mac_drag(top));
    gtk_widget_set_halign(tabs, GTK_ALIGN_FILL);
    gtk_box_append(GTK_BOX(tabs), mac_spacer());
    for (int i = 0; i < 9; i++) {
        P.tab[i] = gtk_button_new();
        v = mac_vbox(NULL);
        h = glyph(G[i], 24);
        gtk_widget_set_halign(h, GTK_ALIGN_CENTER);
        gtk_box_append(GTK_BOX(v), h); gtk_box_append(GTK_BOX(v), mac_label(MT(EN[i], RU[i], UK[i]), NULL, .5));
        gtk_button_set_child(GTK_BUTTON(P.tab[i]), v);
        g_signal_connect(P.tab[i], "clicked", G_CALLBACK(on_tab), (gpointer)PAGES[i]);
        gtk_box_append(GTK_BOX(tabs), P.tab[i]);
    }
    gtk_box_append(GTK_BOX(tabs), mac_spacer());
    gtk_box_append(GTK_BOX(b), tabs);
    P.stack = gtk_stack_new();
    s = gtk_scrolled_window_new();
    gtk_scrolled_window_set_policy(GTK_SCROLLED_WINDOW(s), GTK_POLICY_NEVER, GTK_POLICY_AUTOMATIC);
    gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(s), P.stack);
    gtk_widget_set_vexpand(s, TRUE);
    gtk_box_append(GTK_BOX(b), s);

    p = page_new("general");
    GAppInfo *def = g_app_info_get_default_for_uri_scheme("mailto");
    gboolean ours = def && !g_strcmp0(g_app_info_get_id(def), "org.macw1y.Mail.desktop");
    form_row(p, MT("Default email reader:", "Почтовая программа:", "Поштова програма:"), mac_button(ours ? MT("Mail is the default", "Почта — основная программа", "Пошта — основна програма") : MT("Use Mail", "Использовать Почту", "Використовувати Пошту"), NULL, G_CALLBACK(make_default), NULL));
    if (def) g_object_unref(def);
    static const int mins[] = {1, 5, 15, 30, 60};
    drop_row(p, MT("Check for new messages:", "Проверять почту:", "Перевіряти пошту:"), "check", 5, (const char *[]){MT("Every minute", "Каждую минуту", "Щохвилини"), MT("Every 5 minutes", "Каждые 5 минут", "Кожні 5 хвилин"), MT("Every 15 minutes", "Каждые 15 минут", "Кожні 15 хвилин"), MT("Every 30 minutes", "Каждые 30 минут", "Кожні 30 хвилин"), MT("Every hour", "Каждый час", "Щогодини"), NULL}, mins);
    drop_row(p, MT("New message notifications:", "Уведомления о письмах:", "Сповіщення про листи:"), "notify", 1, (const char *[]){MT("None", "Нет", "Немає"), MT("Inbox Only", "Только входящие", "Лише вхідні"), MT("VIPs", "Только VIP", "Лише VIP"), MT("People I wrote to", "От тех, кому я писал(а)", "Від тих, кому я писав(-ла)"), MT("Primary", "Только «Основные»", "Лише «Основні»"), NULL}, NULL);
    drop_row(p, MT("Dock unread count:", "Счётчик в Dock:", "Лічильник у Dock:"), "badge", 1, (const char *[]){MT("None", "Нет", "Немає"), MT("Inbox Only", "Все входящие", "Усі вхідні"), MT("Primary", "Только «Основные»", "Лише «Основні»"), MT("All Mailboxes", "Все ящики", "Усі скриньки"), NULL}, NULL);
    check_row(p, "", MT("Keep checking mail after the window is closed", "Проверять почту после закрытия окна", "Перевіряти пошту після закриття вікна"), "background", TRUE);
    check_row(p, "", MT("Show follow-up suggestions", "Напоминать, если нет ответа", "Нагадувати, якщо немає відповіді"), "follow-up", TRUE);
    check_row(p, MT("When searching:", "При поиске:", "Під час пошуку:"), MT("Search in all mailboxes", "Искать во всех ящиках", "Шукати в усіх скриньках"), "search-all", TRUE);
    check_row(p, "", MT("Show top results first", "Сначала лучшие совпадения", "Спочатку найкращі збіги"), "top-hits", TRUE);

    p = page_new("accounts");
    h = mac_hbox(NULL);
    gtk_box_set_spacing(GTK_BOX(h), 18);
    v = mac_vbox(NULL);
    gtk_box_append(GTK_BOX(v), table(&P.accs, 210, 330, G_CALLBACK(acc_shown)));
    gtk_box_append(GTK_BOX(v), pm(G_CALLBACK(acc_add), G_CALLBACK(acc_remove)));
    gtk_box_append(GTK_BOX(h), v);
    P.accd = mac_vbox(NULL);
    gtk_box_set_spacing(GTK_BOX(P.accd), 9);
    gtk_widget_set_hexpand(P.accd, TRUE);
    gtk_widget_add_css_class(P.accd, "ml-accd");
    gtk_box_append(GTK_BOX(h), P.accd);
    gtk_box_append(GTK_BOX(p), h);

    p = page_new("junk");
    drop_row(p, MT("When junk mail arrives:", "Когда приходит спам:", "Коли надходить спам:"), "junk", 1, (const char *[]){MT("Do nothing", "Ничего не делать", "Нічого не робити"), MT("Mark as junk, leave in Inbox", "Отметить и оставить во входящих", "Позначити й залишити у вхідних"), MT("Move to the Junk mailbox", "Переместить в «Спам»", "Перемістити до «Спаму»"), NULL}, NULL);
    hint(p, MT("Mail learns from the messages you mark as junk. Senders that you wrote to and VIPs are never marked.", "Почта запоминает, что Вы отмечаете как спам. Тех, кому Вы писали, и VIP она не отмечает.", "Пошта запам’ятовує, що Ви позначаєте як спам. Тих, кому Ви писали, і VIP вона не позначає."));
    form_row(p, MT("Learned senders:", "Запомненные отправители:", "Запам’ятовані відправники:"), mac_button(MT("Reset", "Сбросить", "Скинути"), NULL, G_CALLBACK(junk_reset), NULL));
    drop_row(p, MT("Blocked senders:", "Заблокированные:", "Заблоковані:"), "blocked-trash", 0, (const char *[]){MT("Mark as blocked, leave in Inbox", "Отметить и оставить во входящих", "Позначити й залишити у вхідних"), MT("Move to Trash", "Переместить в корзину", "Перемістити до смітника"), NULL}, NULL);
    gtk_box_append(GTK_BOX(p), table(&P.blocked, -1, 150, NULL));
    gtk_box_append(GTK_BOX(p), pm(G_CALLBACK(block_on), G_CALLBACK(block_off)));

    p = page_new("fonts");
    char *fd = g_strdup_printf("%s %ld", opts("write-font", "Helvetica"), (long)opt("font-size", 13));
    PangoFontDescription *f = pango_font_description_from_string(fd);
    GtkWidget *fb = gtk_font_dialog_button_new(gtk_font_dialog_new());
    PangoFont *real = pango_context_load_font(gtk_widget_get_pango_context(P.win), f); /* the name of the font that stands in for it */
    if (real) { PangoFontDescription *r = pango_font_describe(real); pango_font_description_set_family(f, pango_font_description_get_family(r)); pango_font_description_free(r); g_object_unref(real); }
    gtk_font_dialog_button_set_font_desc(GTK_FONT_DIALOG_BUTTON(fb), f);
    g_signal_connect(fb, "notify::font-desc", G_CALLBACK(font_set), NULL);
    form_row(p, MT("Message font:", "Шрифт письма:", "Шрифт листа:"), fb);
    pango_font_description_free(f); g_free(fd);
    hint(p, MT("The size is also used for the letters you read. Ctrl + and Ctrl − change it at any time.", "Размер действует и при чтении писем. Быстро изменить его можно через Ctrl + и Ctrl −.", "Розмір діє і під час читання листів. Швидко змінити його можна через Ctrl + і Ctrl −."));

    p = page_new("viewing");
    drop_row(p, MT("List preview:", "Строк в списке:", "Рядків у списку:"), "preview", 2, (const char *[]){MT("None", "Нет", "Немає"), MT("1 Line", "1 строка", "1 рядок"), MT("2 Lines", "2 строки", "2 рядки"), MT("3 Lines", "3 строки", "3 рядки"), MT("4 Lines", "4 строки", "4 рядки"), MT("5 Lines", "5 строк", "5 рядків"), NULL}, NULL);
    static const int secs[] = {0, 1, 3, 5, -1};
    drop_row(p, MT("Mark messages as read:", "Отмечать прочитанным:", "Позначати прочитаним:"), "read-delay", 0, (const char *[]){MT("Immediately", "Сразу", "Одразу"), MT("After 1 second", "Через 1 секунду", "За 1 секунду"), MT("After 3 seconds", "Через 3 секунды", "За 3 секунди"), MT("After 5 seconds", "Через 5 секунд", "За 5 секунд"), MT("Manually", "Вручную", "Вручну"), NULL}, secs);
    check_row(p, "", MT("Show message categories", "Показывать категории", "Показувати категорії"), "cats", TRUE);
    check_row(p, MT("View conversations:", "Переписки:", "Розмови:"), MT("Organize by conversation", "Объединять письма в переписки", "Групувати листи за розмовами"), "conv", TRUE);
    check_row(p, "", MT("Include related messages", "Показывать связанные письма", "Показувати пов’язані листи"), "related", TRUE);
    check_row(p, "", MT("Show most recent message at the top", "Новые письма сверху", "Нові листи згори"), "newest-top", TRUE);
    check_row(p, MT("Muted conversations:", "Без уведомлений:", "Без сповіщень:"), MT("Archive new messages at once", "Сразу убирать новые письма в архив", "Одразу прибирати нові листи до архіву"), "mute-archive", FALSE);

    p = page_new("composing");
    drop_row(p, MT("Message format:", "Формат писем:", "Формат листів:"), "plain", 0, (const char *[]){MT("Rich Text", "Форматированный текст", "Форматований текст"), MT("Plain Text", "Простой текст", "Простий текст"), NULL}, NULL);
    drop_row(p, MT("Automatically send copy to:", "Всегда слать копию себе:", "Завжди надсилати копію собі:"), "copy-me", 0, (const char *[]){MT("None", "Нет", "Немає"), MT("CC: Me", "Копия", "Копія"), MT("BCC: Me", "Скрытая копия", "Прихована копія"), NULL}, NULL);
    static const int undo[] = {0, 10, 20, 30};
    drop_row(p, MT("Undo send delay:", "Отмена отправки:", "Скасування надсилання:"), "undo-send", 10, (const char *[]){MT("Off", "Выкл.", "Вимк."), MT("10 seconds", "10 секунд", "10 секунд"), MT("20 seconds", "20 секунд", "20 секунд"), MT("30 seconds", "30 секунд", "30 секунд"), NULL}, undo);
    {
        GtkStringList *m = gtk_string_list_new((const char *[]){MT("Account of the selected mailbox", "Запись выбранного ящика", "Запис вибраної скриньки"), NULL});
        int *vals = g_new0(int, (ACC ? ACC->len : 0) + 1);
        guint pick = 0;
        for (guint i = 0; ACC && i < ACC->len; i++) { Account *a = ACC->pdata[i]; gtk_string_list_append(m, a->email); vals[i + 1] = (int)a->id; if (a->id == opt("default-account", 0)) pick = i + 1; }
        GtkWidget *d = gtk_drop_down_new(G_LIST_MODEL(m), NULL);
        gtk_drop_down_set_selected(GTK_DROP_DOWN(d), pick);
        g_object_set_data_full(G_OBJECT(d), "vals", vals, g_free);
        g_signal_connect(d, "notify::selected", G_CALLBACK(drop_set), "default-account");
        form_row(p, MT("Send new messages from:", "Отправлять новые письма с:", "Надсилати нові листи з:"), d);
    }
    check_row(p, MT("Responding to messages:", "Ответы:", "Відповіді:"), MT("Quote the text of the original message", "Цитировать исходное письмо", "Цитувати вихідний лист"), "quote", TRUE);
    check_row(p, "", MT("Quote only the selected text, if any", "Цитировать только выделенный текст, если он есть", "Цитувати лише виділений текст, якщо він є"), "quote-selected", TRUE);
    check_row(p, "", MT("Place signature above quoted text", "Подпись над цитатой", "Підпис над цитатою"), "sign-above", TRUE);
    check_row(p, "", MT("Include attachments when forwarding", "Пересылать вместе с вложениями", "Пересилати разом із вкладеннями"), "forward-files", TRUE);

    p = page_new("signatures");
    h = mac_hbox(NULL);
    gtk_box_set_spacing(GTK_BOX(h), 14);
    v = mac_vbox(NULL);
    gtk_box_append(GTK_BOX(v), table(&P.signs, 200, 200, G_CALLBACK(sign_shown)));
    gtk_box_append(GTK_BOX(v), pm(G_CALLBACK(sign_add), G_CALLBACK(sign_remove)));
    gtk_box_append(GTK_BOX(h), v);
    v = mac_vbox(NULL);
    gtk_box_set_spacing(GTK_BOX(v), 8);
    gtk_box_append(GTK_BOX(v), P.signname = entry("", 24));
    P.signtext = gtk_text_view_new();
    gtk_text_view_set_wrap_mode(GTK_TEXT_VIEW(P.signtext), GTK_WRAP_WORD_CHAR);
    gtk_text_view_set_left_margin(GTK_TEXT_VIEW(P.signtext), 9); gtk_text_view_set_top_margin(GTK_TEXT_VIEW(P.signtext), 7);
    s = gtk_scrolled_window_new();
    gtk_widget_add_css_class(s, "ml-table");
    gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(s), P.signtext);
    gtk_widget_set_vexpand(s, TRUE);
    gtk_box_append(GTK_BOX(v), s);
    gtk_widget_set_hexpand(v, TRUE);
    gtk_box_append(GTK_BOX(h), v);
    gtk_box_append(GTK_BOX(p), h);
    g_signal_connect(P.signname, "changed", G_CALLBACK(sign_typed), NULL);
    g_signal_connect(gtk_text_view_get_buffer(GTK_TEXT_VIEW(P.signtext)), "changed", G_CALLBACK(sign_typed), NULL);
    gtk_box_append(GTK_BOX(p), mac_label(MT("Choose Signature:", "Подпись для записи:", "Підпис для запису:"), "ma-title", 0));
    v = mac_vbox(NULL);
    gtk_box_append(GTK_BOX(p), v);
    g_object_set_data(G_OBJECT(P.signs), "who", v);

    p = page_new("rules");
    h = mac_hbox(NULL);
    gtk_box_set_spacing(GTK_BOX(h), 14);
    gtk_box_append(GTK_BOX(h), table(&P.rules, 420, 300, NULL));
    gtk_widget_set_hexpand(gtk_widget_get_first_child(h), TRUE);
    v = mac_vbox(NULL);
    gtk_box_set_spacing(GTK_BOX(v), 7);
    const char *rb[] = {MT("Add Rule", "Добавить", "Додати"), MT("Edit", "Изменить", "Змінити"), MT("Duplicate", "Дублировать", "Дублювати"), MT("Remove", "Удалить", "Вилучити"), MT("Move Up", "Выше", "Вище"), MT("Move Down", "Ниже", "Нижче")};
    for (int i = 0; i < 6; i++) gtk_box_append(GTK_BOX(v), mac_button(rb[i], "ma-wide", G_CALLBACK(rule_do), GINT_TO_POINTER(i)));
    gtk_box_append(GTK_BOX(h), v);
    gtk_box_append(GTK_BOX(p), h);
    hint(p, MT("Rules are applied to new messages from top to bottom. Apply them to chosen messages with Ctrl Alt L.", "Правила действуют на новые письма сверху вниз. К выбранным письмам их применяет Ctrl Alt L.", "Правила діють на нові листи згори донизу. До вибраних листів їх застосовує Ctrl Alt L."));

    p = page_new("privacy");
    check_row(p, MT("Mail Activity:", "Защита:", "Захист:"), MT("Block all remote content", "Не загружать картинки с серверов", "Не завантажувати зображення із серверів"), "block-remote", TRUE);
    hint(p, MT("Senders use pictures from their servers to learn when and where you open a message. They are not loaded until you press Load Content in the message.", "По картинкам со своих серверов отправители узнают, когда и откуда Вы открыли письмо. Они не загружаются, пока Вы не нажмёте «Загрузить» в письме.", "За зображеннями зі своїх серверів відправники дізнаються, коли й звідки Ви відкрили лист. Вони не завантажуються, доки Ви не натиснете «Завантажити» в листі."));

    mac_window_content(P.win, b);
    rules_shown = prefs_fill;
    prefs_fill();
    tab_go(page ? page : "general");
    gtk_window_present(GTK_WINDOW(P.win));
}
