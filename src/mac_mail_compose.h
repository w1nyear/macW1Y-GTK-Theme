/* SPDX-License-Identifier: GPL-3.0-or-later */
/* mac_mail_compose.h — the window of a new letter */
#ifndef MAC_MAIL_COMPOSE_H
#define MAC_MAIL_COMPOSE_H
#include <gdk-pixbuf/gdk-pixbuf.h>
#include "mac_mail_ops.h"
#include "mac_mail_web.h"

typedef enum { C_NEW, C_REPLY, C_REPLYALL, C_FORWARD, C_REDIRECT, C_DRAFT, C_OUTBOX } CompKind;
struct Comp;
typedef struct { struct Comp *c; GtkWidget *row, *wrap, *entry, *pop, *list; GPtrArray *chips; } Field; /* chips: buttons with "addr" and "name" */
typedef struct Comp {
    GtkWidget *win, *web, *subject, *from, *sign, *fmt, *size, *imgsize, *sizerow, *prio, *send, *fb[12], *fontb, *sizeb, *replyb;
    Field to, cc, bcc, reply;
    GPtrArray *files; /* MmFile, NULL when taken away */
    CompKind kind;
    gint64 src, draft; /* the letter it answers, the draft it was */
    char *irt, *refs, *start;
    gboolean dirty, plain, remote, closing, ready, forced;
    guint autosave;
    int priority;
} Comp;
static GPtrArray *COMPS;
static GtkApplication *APP;
static GtkWidget *MAIN;
static void (*mail_changed)(void); /* the lists must be read again */
static void (*mail_sent)(gint64 outbox);

/* ---- Addresses ---- */
static void field_size(Comp *c);
static void chip_gone(Field *f, GtkWidget *b) { g_ptr_array_remove(f->chips, b); adw_wrap_box_remove(ADW_WRAP_BOX(f->wrap), b); f->c->dirty = TRUE; }
static void chip_remove(GtkWidget *w, gpointer b) { (void)w; chip_gone(g_object_get_data(G_OBJECT(b), "field"), b); }
static void chip_edit(GtkWidget *w, gpointer b) {
    Field *f = g_object_get_data(G_OBJECT(b), "field");
    (void)w;
    gtk_editable_set_text(GTK_EDITABLE(f->entry), g_object_get_data(G_OBJECT(b), "addr"));
    chip_gone(f, b);
    gtk_widget_grab_focus(f->entry);
    gtk_editable_set_position(GTK_EDITABLE(f->entry), -1);
}
static void chip_copy(GtkWidget *w, gpointer b) { (void)w; gdk_clipboard_set_text(gtk_widget_get_clipboard(b), g_object_get_data(G_OBJECT(b), "addr")); }
static void chip_vip(GtkWidget *w, gpointer b) {
    const char *a = g_object_get_data(G_OBJECT(b), "addr");
    (void)w;
    if (db_int("SELECT 1 FROM vips WHERE addr=?", "s", a)) db_run("DELETE FROM vips WHERE addr=?", "s", a);
    else db_run("INSERT OR REPLACE INTO vips VALUES(?,?)", "ss", a, (char *)g_object_get_data(G_OBJECT(b), "name"));
    if (mail_changed) mail_changed();
}
static void chip_menu(GtkWidget *b, gpointer u G_GNUC_UNUSED) {
    GtkWidget *m = mac_menu(b);
    const char *a = g_object_get_data(G_OBJECT(b), "addr");
    GtkWidget *t = mac_label(a, "ml-mhead", 0);
    gtk_box_append(GTK_BOX(gtk_popover_get_child(GTK_POPOVER(m))), t);
    mac_menu_sep(m);
    mac_menu_add(m, MT("Edit Address", "Изменить адрес", "Змінити адресу"), FALSE, G_CALLBACK(chip_edit), b);
    mac_menu_add(m, MT("Copy Address", "Скопировать адрес", "Скопіювати адресу"), FALSE, G_CALLBACK(chip_copy), b);
    mac_menu_add(m, db_int("SELECT 1 FROM vips WHERE addr=?", "s", a) ? MT("Remove from VIPs", "Убрать из VIP", "Прибрати з VIP") : MT("Add to VIPs", "Добавить в VIP", "Додати до VIP"), FALSE, G_CALLBACK(chip_vip), b);
    mac_menu_sep(m);
    mac_menu_add(m, MT("Remove", "Удалить", "Вилучити"), FALSE, G_CALLBACK(chip_remove), b);
    gtk_popover_popup(GTK_POPOVER(m));
}
static void field_add(Field *f, const char *name, const char *addr) {
    if (!*addr) return;
    for (guint i = 0; i < f->chips->len; i++) if (!g_ascii_strcasecmp(g_object_get_data(f->chips->pdata[i], "addr"), addr)) return;
    char *known = *name ? NULL : db_text("SELECT name FROM people WHERE addr=?", "s", addr);
    const char *n = *name ? name : known && *known ? known : addr;
    GtkWidget *b = gtk_button_new(), *h = mac_hbox(NULL), *l = mac_label(n, NULL, 0);
    gtk_label_set_ellipsize(GTK_LABEL(l), PANGO_ELLIPSIZE_END);
    gtk_label_set_max_width_chars(GTK_LABEL(l), 34);
    gtk_box_append(GTK_BOX(h), l);
    gtk_box_append(GTK_BOX(h), glyph(K_DOWN, 11));
    gtk_button_set_child(GTK_BUTTON(b), h);
    gtk_widget_add_css_class(b, "ml-chip");
    if (!mm_addr_ok(addr)) gtk_widget_add_css_class(b, "bad");
    gtk_widget_set_tooltip_text(b, addr);
    gtk_widget_set_valign(b, GTK_ALIGN_CENTER);
    g_object_set_data_full(G_OBJECT(b), "addr", g_strdup(addr), g_free);
    g_object_set_data_full(G_OBJECT(b), "name", g_strdup(n == addr ? "" : n), g_free);
    g_object_set_data(G_OBJECT(b), "field", f);
    g_signal_connect(b, "clicked", G_CALLBACK(chip_menu), NULL);
    adw_wrap_box_insert_child_after(ADW_WRAP_BOX(f->wrap), b, f->chips->len ? f->chips->pdata[f->chips->len - 1] : NULL);
    g_ptr_array_add(f->chips, b);
    f->c->dirty = TRUE;
    g_free(known);
}
static void field_list(Field *f, const char *list) { GPtrArray *l = mm_addrs(list); for (guint i = 0; i < l->len; i++) { MmAddr *a = l->pdata[i]; field_add(f, a->name, a->addr); } g_ptr_array_unref(l); }
static void field_take(Field *f) { /* what has been typed becomes an address */
    char *t = g_strstrip(g_strdup(gtk_editable_get_text(GTK_EDITABLE(f->entry))));
    if (*t) { for (char *p = t; *p; p++) if (*p == ';') *p = ','; field_list(f, t); gtk_editable_set_text(GTK_EDITABLE(f->entry), ""); }
    g_free(t);
}
static char *field_text(Field *f) { /* for the header */
    GString *o = g_string_new(NULL);
    for (guint i = 0; i < f->chips->len; i++) {
        char **q = g_strsplit(g_object_get_data(f->chips->pdata[i], "name"), "\"", -1), *n = g_strjoinv("'", q);
        g_string_append_printf(o, *n ? "%s\"%s\" <%s>" : "%s%s%s", i ? ", " : "", n, (char *)g_object_get_data(f->chips->pdata[i], "addr"));
        g_strfreev(q); g_free(n);
    }
    return g_string_free(o, FALSE);
}
static void sug_pick(GtkListBox *l, GtkListBoxRow *r, gpointer u) {
    Field *f = u;
    (void)l;
    char *a = g_strdup(g_object_get_data(G_OBJECT(r), "addr")), *n = g_strdup(g_object_get_data(G_OBJECT(r), "name"));
    gtk_popover_popdown(GTK_POPOVER(f->pop));
    gtk_editable_set_text(GTK_EDITABLE(f->entry), "");
    field_add(f, n, a);
    gtk_widget_grab_focus(f->entry);
    g_free(a); g_free(n);
}
static void field_changed(GtkEditable *e, gpointer u) {
    Field *f = u;
    const char *t = gtk_editable_get_text(e);
    gsize n = strlen(t);
    if (n && (t[n - 1] == ',' || t[n - 1] == ';')) { field_take(f); return; }
    if (n) f->c->dirty = TRUE;
    gtk_list_box_remove_all(GTK_LIST_BOX(f->list));
    int k = 0;
    if (n) {
        char *a = like("addr", t, 0), *b = like("name", t, 0), *q = g_strdup_printf("SELECT name, addr FROM people WHERE %s OR %s ORDER BY sent>0 DESC, used DESC LIMIT 8", a, b);
        sqlite3_stmt *s = db_q(q, NULL);
        while (s && sqlite3_step(s) == SQLITE_ROW) {
            GtkWidget *r = gtk_list_box_row_new(), *h = mac_hbox("ml-sug");
            gtk_box_set_spacing(GTK_BOX(h), 7);
            gtk_box_append(GTK_BOX(h), mac_label(*col(s, 0) ? col(s, 0) : col(s, 1), "b", 0));
            if (*col(s, 0)) gtk_box_append(GTK_BOX(h), mac_label(col(s, 1), "d", 0));
            gtk_list_box_row_set_child(GTK_LIST_BOX_ROW(r), h);
            g_object_set_data_full(G_OBJECT(r), "addr", g_strdup(col(s, 1)), g_free);
            g_object_set_data_full(G_OBJECT(r), "name", g_strdup(col(s, 0)), g_free);
            gtk_list_box_append(GTK_LIST_BOX(f->list), r);
            k++;
        }
        sqlite3_finalize(s);
        g_free(a); g_free(b); g_free(q);
    }
    if (k) { gtk_list_box_select_row(GTK_LIST_BOX(f->list), gtk_list_box_get_row_at_index(GTK_LIST_BOX(f->list), 0)); gtk_popover_popup(GTK_POPOVER(f->pop)); }
    else gtk_popover_popdown(GTK_POPOVER(f->pop));
}
static gboolean field_key(GtkEventControllerKey *k G_GNUC_UNUSED, guint key, guint code G_GNUC_UNUSED, GdkModifierType st G_GNUC_UNUSED, gpointer u) {
    Field *f = u;
    gboolean open = gtk_widget_get_visible(f->pop);
    GtkListBoxRow *r = gtk_list_box_get_selected_row(GTK_LIST_BOX(f->list));
    if (open && (key == GDK_KEY_Down || key == GDK_KEY_Up)) {
        GtkListBoxRow *n = gtk_list_box_get_row_at_index(GTK_LIST_BOX(f->list), (r ? gtk_list_box_row_get_index(r) : -1) + (key == GDK_KEY_Down ? 1 : -1));
        if (n) gtk_list_box_select_row(GTK_LIST_BOX(f->list), n);
        return TRUE;
    }
    if (open && key == GDK_KEY_Escape) { gtk_popover_popdown(GTK_POPOVER(f->pop)); return TRUE; }
    if (key == GDK_KEY_Return || key == GDK_KEY_KP_Enter || key == GDK_KEY_Tab) {
        if (open && r) { sug_pick(NULL, r, f); return TRUE; }
        gboolean had = *gtk_editable_get_text(GTK_EDITABLE(f->entry));
        field_take(f);
        return key != GDK_KEY_Tab && had;
    }
    if (key == GDK_KEY_BackSpace && !*gtk_editable_get_text(GTK_EDITABLE(f->entry)) && f->chips->len) { chip_gone(f, f->chips->pdata[f->chips->len - 1]); return TRUE; }
    return FALSE;
}
static void field_leave(GtkEventControllerFocus *k G_GNUC_UNUSED, gpointer u) { Field *f = u; if (!gtk_widget_get_visible(f->pop)) field_take(f); }
static GtkWidget *line(const char *name, GtkWidget *w) {
    GtkWidget *r = mac_hbox("ml-line"), *l = mac_label(name, "ml-name", 0);
    gtk_widget_set_valign(l, GTK_ALIGN_START);
    gtk_box_append(GTK_BOX(r), l);
    gtk_widget_set_hexpand(w, TRUE);
    gtk_box_append(GTK_BOX(r), w);
    return r;
}
static GtkWidget *field_new(Comp *c, Field *f, const char *name) {
    f->c = c;
    f->chips = g_ptr_array_new();
    f->wrap = adw_wrap_box_new();
    adw_wrap_box_set_child_spacing(ADW_WRAP_BOX(f->wrap), 4);
    adw_wrap_box_set_line_spacing(ADW_WRAP_BOX(f->wrap), 2);
    f->entry = gtk_text_new();
    gtk_widget_set_size_request(f->entry, 150, 20);
    gtk_widget_set_hexpand(f->entry, TRUE);
    gtk_accessible_update_property(GTK_ACCESSIBLE(f->entry), GTK_ACCESSIBLE_PROPERTY_LABEL, name, -1);
    adw_wrap_box_append(ADW_WRAP_BOX(f->wrap), f->entry);
    f->pop = gtk_popover_new();
    gtk_popover_set_autohide(GTK_POPOVER(f->pop), FALSE);
    gtk_popover_set_has_arrow(GTK_POPOVER(f->pop), FALSE);
    gtk_widget_add_css_class(f->pop, "ml-sugs");
    gtk_widget_set_halign(f->pop, GTK_ALIGN_START);
    f->list = gtk_list_box_new();
    gtk_widget_set_can_focus(f->list, FALSE);
    gtk_popover_set_child(GTK_POPOVER(f->pop), f->list);
    gtk_widget_set_parent(f->pop, f->wrap);
    g_signal_connect(f->list, "row-activated", G_CALLBACK(sug_pick), f);
    g_signal_connect(f->entry, "changed", G_CALLBACK(field_changed), f);
    GtkEventController *k = gtk_event_controller_key_new();
    gtk_event_controller_set_propagation_phase(k, GTK_PHASE_CAPTURE);
    g_signal_connect(k, "key-pressed", G_CALLBACK(field_key), f);
    gtk_widget_add_controller(f->entry, k);
    k = gtk_event_controller_focus_new();
    g_signal_connect(k, "leave", G_CALLBACK(field_leave), f);
    gtk_widget_add_controller(f->entry, k);
    return f->row = line(name, f->wrap);
}

/* ---- The page where the text is written ---- */
static const char *EDIT_JS =
    "const say=t=>webkit.messageHandlers.m.postMessage(t),b=document.body;let saved=null;document.execCommand('styleWithCSS',false,true);"
    "function keep(){const s=getSelection();if(s.rangeCount&&b.contains(s.anchorNode))saved=s.getRangeAt(0).cloneRange()}function back(){b.focus();if(saved){const s=getSelection();s.removeAllRanges();s.addRange(saved)}}"
    "function state(){keep();let q=0,n=getSelection().anchorNode;for(let e=n;e&&e!==b;e=e.parentNode)if(e.nodeName=='BLOCKQUOTE')q++;const c=x=>document.queryCommandState(x)?1:0;let f='',z=0;if(n){const e=n.nodeType==1?n:n.parentElement;if(e){const y=getComputedStyle(e);f=y.fontFamily.split(',')[0].replace(/[\"']/g,'');z=Math.round(parseFloat(y.fontSize))}}"
    "say('state '+[c('bold'),c('italic'),c('underline'),c('strikeThrough'),c('justifyLeft'),c('justifyCenter'),c('justifyRight'),c('insertUnorderedList')||c('insertOrderedList'),z].join(' ')+' '+f)}"
    "document.addEventListener('selectionchange',state);b.addEventListener('input',()=>say('dirty'));function cmd(n,v){back();document.execCommand(n,false,v);state();say('dirty')}function ins(h){cmd('insertHTML',h)}"
    "function px(n){back();document.execCommand('styleWithCSS',false,false);document.execCommand('fontSize',false,'7');document.execCommand('styleWithCSS',false,true);b.querySelectorAll('font[size=\"7\"]').forEach(e=>{const s=document.createElement('span');s.style.fontSize=n+'px';while(e.firstChild)s.appendChild(e.firstChild);e.replaceWith(s)});b.querySelectorAll('span').forEach(e=>{if(/xxx-large|-webkit-xxx/.test(e.style.fontSize))e.style.fontSize=n+'px'});say('dirty')}"
    "function sig(h){let s=document.getElementById('macsig');if(!s){if(!h)return;s=document.createElement('div');s.id='macsig';const q=b.querySelector('blockquote,.fwd');let t=q;while(t&&t.parentNode!==b)t=t.parentNode;b.insertBefore(s,t)}s.innerHTML=h;if(!h)s.remove()}"
    "function quote(d){back();const s=getSelection();if(!s.rangeCount)return;if(d>0)document.execCommand('indent');else document.execCommand('outdent');b.querySelectorAll('blockquote:not([type])').forEach(q=>{q.setAttribute('type','cite');q.removeAttribute('style')});say('dirty')}"
    "function text(n,q){let o='';for(const c of n.childNodes){if(c.nodeType==3){o+=c.data.replace(/[\\s\\u00a0]+/g,' ');continue}if(c.nodeType!=1||c.nodeName=='STYLE')continue;const g=c.nodeName;if(g=='BR'){o+='\\n';continue}if(g=='IMG'){o+=c.alt||'';continue}if(g=='A'&&c.href&&!c.href.startsWith('mailto:')&&c.textContent.trim()!=c.href&&c.textContent.trim()){o+=text(c)+' <'+c.href+'>';continue}let t=text(c);if(g=='BLOCKQUOTE')t=t.replace(/^\\n+|\\n+$/g,'').split('\\n').map(l=>l.startsWith('>')?'>'+l:'> '+l).join('\\n')+'\\n';"
    "if(g=='LI')t='• '+t.trim();if(/^(DIV|P|LI|TR|TABLE|UL|OL|H\\d|BLOCKQUOTE|PRE)$/.test(g)){if(o&&!o.endsWith('\\n'))o+='\\n';o+=t;if(!o.endsWith('\\n'))o+='\\n';if(g=='P')o+='\\n'}else o+=t}return o}"
    "function get(){const c=b.cloneNode(true),f=[],i=[];c.querySelectorAll('.att').forEach(a=>{f.push(+a.dataset.f);a.remove()});c.querySelectorAll('img').forEach(m=>{const s=m.getAttribute('src')||'';if(s.startsWith('data:')||s.startsWith('macmail:')){const id='img'+(i.length+1)+'.'+Math.random().toString(36).slice(2);i.push({c:id,s:s,n:m.dataset.n||''});m.setAttribute('src','cid:'+id)}});c.querySelectorAll('script').forEach(e=>e.remove());c.querySelectorAll('*').forEach(e=>{for(const a of [...e.attributes])if(a.name.startsWith('on'))e.removeAttribute(a.name)});"
    "const st=c.style;return JSON.stringify({h:'<div style=\"font-family:'+getComputedStyle(b).fontFamily.replace(/\"/g,\"'\")+';font-size:'+getComputedStyle(b).fontSize+'\">'+c.innerHTML+'</div>',t:text(c).replace(/[ \\t]+\\n/g,'\\n').replace(/\\n{3,}/g,'\\n\\n').trim(),f:f,i:i})}"
    "b.addEventListener('click',e=>{const a=e.target.closest('.att');if(a)say('att '+a.dataset.f)});b.addEventListener('drop',e=>{if(e.dataTransfer.files.length){e.preventDefault();[...e.dataTransfer.files].forEach(f=>{if(f.type.startsWith('image/')){const r=new FileReader();r.onload=()=>ins('<img data-n=\"'+f.name.replace(/[\"<&]/g,'')+'\" src=\"'+r.result+'\">');r.readAsDataURL(f)}})}});"
    "b.addEventListener('paste',e=>{const m=[...e.clipboardData.items].find(x=>x.type.startsWith('image/'));if(m&&![...e.clipboardData.types].includes('text/html')){e.preventDefault();const r=new FileReader();r.onload=()=>ins('<img data-n=\"image.png\" src=\"'+r.result+'\">');r.readAsDataURL(m.getAsFile())}});"
    "if(document.body.dataset.focus){b.focus();const r=document.createRange();r.setStart(b,0);r.collapse(true);const s=getSelection();s.removeAllRanges();s.addRange(r)}say('ready');";
static char *edit_page(const char *body, gboolean remote, gboolean focus, gboolean dark, gboolean plain) {
    char *nonce = g_uuid_string_random(), *acc = hexa_of(&mac_accent);
    char *r = g_strdup_printf("<!DOCTYPE html><html><head><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src macmail: data:%s; style-src 'unsafe-inline'; script-src 'nonce-%s'\"><style>html{color-scheme:%s;height:100%%}"
        "body{margin:0;padding:14px 23px 40px;min-height:100%%;box-sizing:border-box;outline:none;font-family:%s;font-size:%dpx;line-height:1.24;color:%s;overflow-wrap:break-word;caret-color:%s}p{margin:0 0 1em}img{max-width:100%%;height:auto}a{color:%s}"
        "blockquote[type=cite]{margin:0 0 0 1px;padding-left:9px;border-left:2px solid #6a5ae0;color:%s}blockquote[type=cite] blockquote[type=cite]{border-color:#2f9e44;color:%s}#macsig{white-space:normal}"
        ".att{display:inline-flex;flex-direction:column;align-items:center;vertical-align:bottom;margin:6px 8px 6px 0;padding:9px 12px;border-radius:9px;background:%s;font:11px Inter,sans-serif;max-width:190px;cursor:default;-webkit-user-select:all}.att b{font-weight:500;max-width:170px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:4px}.att small{color:#8e8e93}</style></head><body contenteditable=\"%s\"%s>%s<script nonce=\"%s\">%s</script></body></html>",
        remote ? " https: http:" : "", nonce, dark ? "dark" : "light", plain ? "monospace" : opts("write-font", "Helvetica"), (int)opt("font-size", 13), dark ? "#e9e9ea" : "#111", acc, dark ? "#5aa9ff" : "#0068da", dark ? "#a79dff" : "#4f3fd0", dark ? "#7bd88f" : "#237a36", dark ? "rgba(255,255,255,.08)" : "rgba(0,0,0,.05)",
        plain ? "plaintext-only" : "true", focus ? " data-focus=\"1\"" : "", body, nonce, EDIT_JS);
    /* the script is not a part of the letter: it sits after the body */
    char *s = g_strrstr(r, "<script nonce"), *e = strstr(s, "</script>") + 9, *js = g_strndup(s, (gsize)(e - s));
    GString *o = g_string_new_len(r, s - r);
    g_string_append_printf(o, "</body>%s</html>", js);
    g_free(js); g_free(r); g_free(nonce); g_free(acc);
    return g_string_free(o, FALSE);
}
static char *mime_of(const char *name, const guchar *d, gsize n) { char *c = g_content_type_guess(name, d, MIN(n, 4096), NULL), *m = g_content_type_get_mime_type(c); g_free(c); return m ? m : g_strdup("application/octet-stream"); }
static MmFile *mm_file_new(const char *name, const char *type, const char *cid, GBytes *b) { MmFile *f = g_new0(MmFile, 1); *f = (MmFile){g_strdup(name), g_strdup(type), g_strdup(cid), b}; return f; }
static void comp_size(Comp *c) {
    gint64 n = 0;
    for (guint i = 0; i < c->files->len; i++) if (c->files->pdata[i]) n += (gint64)g_bytes_get_size(((MmFile *)c->files->pdata[i])->data) * 78 / 57;
    char *s = size_text(n), *t = g_strdup_printf("%s %s", MT("Message Size:", "Размер письма:", "Розмір листа:"), s);
    gtk_label_set_text(GTK_LABEL(c->size), t);
    gtk_widget_set_visible(c->sizerow, n > 0);
    g_free(s); g_free(t);
}
/* Into the text: a picture shows itself, any other file is a small card */
static char *file_html(Comp *c, MmFile *f, GBytes *b) {
    gsize n;
    const guchar *d = g_bytes_get_data(b, &n);
    char *nm = g_markup_escape_text(f->name, -1), *r;
    if (!c->plain && n < 12 * 1024 * 1024 && (!strcmp(f->type, "image/png") || !strcmp(f->type, "image/jpeg") || !strcmp(f->type, "image/gif") || !strcmp(f->type, "image/webp"))) {
        char *q = g_base64_encode(d, n);
        r = g_strdup_printf("<img data-n=\"%s\" src=\"data:%s;base64,%s\">", nm, f->type, q);
        g_free(q);
        mm_file_free(f);
    } else {
        char *sz = size_text((gint64)n), *ic = svg(K_DOC, 30);
        g_ptr_array_add(c->files, f);
        r = g_strdup_printf("<span class=\"att\" contenteditable=\"false\" data-f=\"%u\">%s<b>%s</b><small>%s</small></span>&nbsp;", c->files->len - 1, ic, nm, sz);
        g_free(sz); g_free(ic);
    }
    g_free(nm);
    return r;
}
static void comp_insert(Comp *c, const char *html) { char *j = js_str(html); web_js(c->web, "ins(%s)", j); g_free(j); }
static void comp_file(Comp *c, const char *path) {
    char *d = NULL;
    gsize n;
    GError *e = NULL;
    if (!g_file_get_contents(path, &d, &n, &e)) { const char *ok[] = {MT("OK", "ОК", "ОК"), NULL}; mac_alert(c->win, MT("The file could not be read.", "Не удалось прочитать файл.", "Не вдалося прочитати файл."), e->message, ok, NULL, NULL); g_error_free(e); return; }
    char *nm = g_path_get_basename(path), *t = mime_of(nm, (guchar *)d, n);
    GBytes *b = g_bytes_new_take(d, n);
    char *h = file_html(c, mm_file_new(nm, t, NULL, b), b);
    comp_insert(c, h);
    comp_size(c);
    c->dirty = TRUE;
    g_free(h); g_free(nm); g_free(t);
}
static void files_done(GObject *o, GAsyncResult *r, gpointer u) {
    Comp *c = u;
    GListModel *l = gtk_file_dialog_open_multiple_finish(GTK_FILE_DIALOG(o), r, NULL);
    if (l && g_ptr_array_find(COMPS, c, NULL)) for (guint i = 0; i < g_list_model_get_n_items(l); i++) { GFile *f = g_list_model_get_item(l, i); char *p = g_file_get_path(f); if (p) comp_file(c, p); g_free(p); g_object_unref(f); }
    if (l) g_object_unref(l);
}
static void attach_dialog(Comp *c, gboolean pictures) {
    GtkFileDialog *d = gtk_file_dialog_new();
    if (pictures) { GtkFileFilter *f = gtk_file_filter_new(); gtk_file_filter_add_mime_type(f, "image/*"); gtk_file_dialog_set_default_filter(d, f); g_object_unref(f); }
    gtk_file_dialog_open_multiple(d, GTK_WINDOW(c->win), NULL, files_done, c);
    g_object_unref(d);
}

/* ---- Taking the letter out of the page ---- */
typedef void (*CompTake)(Comp *c, char *raw, char *preview, gpointer d); /* raw with Bcc for a draft */
typedef struct { Comp *c; CompTake cb; gpointer d; gboolean bcc; char *msgid; } Take;
static GBytes *image_fit(GBytes *b, const char *type, int max) {
    GInputStream *s = g_memory_input_stream_new_from_bytes(b);
    GdkPixbuf *p = gdk_pixbuf_new_from_stream(s, NULL, NULL), *q = NULL;
    char *out = NULL;
    gsize n = 0;
    g_object_unref(s);
    if (p && MAX(gdk_pixbuf_get_width(p), gdk_pixbuf_get_height(p)) > max) {
        GdkPixbuf *t = gdk_pixbuf_apply_embedded_orientation(p);
        double k = (double)max / MAX(gdk_pixbuf_get_width(t), gdk_pixbuf_get_height(t));
        q = gdk_pixbuf_scale_simple(t, MAX(1, (int)(gdk_pixbuf_get_width(t) * k)), MAX(1, (int)(gdk_pixbuf_get_height(t) * k)), GDK_INTERP_BILINEAR);
        g_object_unref(t);
        if (q) { if (!strcmp(type, "image/png")) gdk_pixbuf_save_to_buffer(q, &out, &n, "png", NULL, NULL); else gdk_pixbuf_save_to_buffer(q, &out, &n, "jpeg", NULL, "quality", "88", NULL); }
    }
    if (p) g_object_unref(p);
    if (q) g_object_unref(q);
    return out ? g_bytes_new_take(out, n) : g_bytes_ref(b);
}
static Account *comp_account(Comp *c) { guint i = gtk_drop_down_get_selected(GTK_DROP_DOWN(c->from)); return ACC && i < ACC->len ? ACC->pdata[i] : NULL; }
static void take_done(GObject *o, GAsyncResult *r, gpointer u) {
    Take *t = u;
    Comp *c = t->c;
    GError *e = NULL;
    gpointer v = WK.evaluate_finish(o, r, &e);
    char *j = v ? WK.text_of(v) : NULL;
    if (v) g_object_unref(v);
    Account *a = g_ptr_array_find(COMPS, c, NULL) ? comp_account(c) : NULL;
    JsonNode *n = j && a ? json_from_string(j, NULL) : NULL;
    if (n) {
        JsonObject *k = json_node_get_object(n);
        JsonArray *fl = json_object_get_array_member(k, "f"), *im = json_object_get_array_member(k, "i");
        GPtrArray *files = g_ptr_array_new_with_free_func(mm_file_free);
        static const int MAXES[] = {0, 1280, 640, 320};
        guint z = gtk_drop_down_get_selected(GTK_DROP_DOWN(c->imgsize));
        int max = z < 4 ? MAXES[z] : 0;
        for (guint i = 0; i < json_array_get_length(im); i++) {
            JsonObject *m = json_array_get_object_element(im, i);
            const char *src = json_object_get_string_member(m, "s"), *cid = json_object_get_string_member(m, "c"), *name = json_object_get_string_member(m, "n"), *b;
            GBytes *data = NULL;
            char *type = NULL;
            long id;
            int idx;
            if (g_str_has_prefix(src, "data:image/") && (b = strstr(src, ";base64,"))) {
                gsize len;
                guchar *d = g_base64_decode(b + 8, &len);
                type = g_strndup(src + 5, (gsize)(b - src - 5));
                data = g_bytes_new_take(d, len);
            } else if (sscanf(src, "macmail://part/%ld/%d", &id, &idx) == 2) {
                MmMsg *mm = msg_load(id);
                if (mm && idx >= 0 && idx < (int)mm->all->len) { MmPart *p = mm->all->pdata[idx]; data = mm_data(p); type = g_strdup(p->type); }
                mm_free(mm);
            }
            if (!data) { g_free(type); continue; }
            if (max) { GBytes *s = image_fit(data, type, max); g_bytes_unref(data); data = s; }
            char *nm = *name ? g_strdup(name) : g_strdup_printf("image%u.%s", i + 1, strchr(type, '/') ? strchr(type, '/') + 1 : "png");
            g_ptr_array_add(files, mm_file_new(nm, type, cid, data));
            g_free(nm); g_free(type);
        }
        for (guint i = 0; i < json_array_get_length(fl); i++) {
            gint64 x = json_array_get_int_element(fl, i);
            MmFile *f = x >= 0 && x < c->files->len ? c->files->pdata[x] : NULL;
            if (!f) continue;
            GBytes *d = max && g_str_has_prefix(f->type, "image/") ? image_fit(f->data, f->type, max) : g_bytes_ref(f->data);
            g_ptr_array_add(files, mm_file_new(f->name, f->type, NULL, d));
        }
        char *to = field_text(&c->to), *cc = field_text(&c->cc), *bcc = field_text(&c->bcc), *rt = field_text(&c->reply);
        const char *text = json_object_get_string_member(k, "t"), *html = c->plain ? NULL : json_object_get_string_member(k, "h");
        MmDraft d = {.from_name = a->fullname, .from = a->email, .to = to, .cc = cc, .bcc = bcc, .reply_to = rt, .subject = gtk_editable_get_text(GTK_EDITABLE(c->subject)), .text = text, .html = html, .in_reply_to = c->irt, .refs = c->refs, .msgid = t->msgid, .files = files, .priority = c->priority};
        char *raw = mm_build(&d, t->bcc), *pv = mm_preview(text);
        t->cb(c, raw, pv, t->d);
        g_free(to); g_free(cc); g_free(bcc); g_free(rt); g_free(raw); g_free(pv);
        g_ptr_array_unref(files);
        json_node_free(n);
    } else if (e) g_warning("mail: %s", e->message);
    g_clear_error(&e);
    g_free(j); g_free(t->msgid); g_free(t);
}
static void comp_take(Comp *c, gboolean bcc, const char *msgid, CompTake cb, gpointer d) {
    Take *t = g_new(Take, 1);
    *t = (Take){c, cb, d, bcc, g_strdup(msgid)};
    WK.evaluate(c->web, "get()", -1, NULL, NULL, NULL, take_done, t);
}
static void comp_destroy(Comp *c) {
    c->closing = TRUE;
    if (c->autosave) g_source_remove(c->autosave);
    c->autosave = 0;
    g_ptr_array_remove(COMPS, c);
    gtk_window_destroy(GTK_WINDOW(c->win));
    for (guint i = 0; i < c->files->len; i++) if (c->files->pdata[i]) mm_file_free(c->files->pdata[i]);
    g_ptr_array_unref(c->files);
    g_ptr_array_unref(c->to.chips); g_ptr_array_unref(c->cc.chips); g_ptr_array_unref(c->bcc.chips); g_ptr_array_unref(c->reply.chips);
    g_free(c->irt); g_free(c->refs); g_free(c->start);
    g_free(c);
    if (mail_changed) mail_changed();
}
static char *out_file(const char *raw) {
    char *dir = g_build_filename(DB.dir, "out", NULL), *u = g_uuid_string_random(), *f = g_strdup_printf("%s/%s", dir, u);
    g_mkdir_with_parents(dir, 0700);
    gboolean ok = g_file_set_contents_full(f, raw, -1, G_FILE_SET_CONTENTS_CONSISTENT, 0600, NULL);
    g_free(dir); g_free(u);
    if (!ok) g_clear_pointer(&f, g_free);
    return f;
}
/* d != NULL: the window closes and the draft goes to the server; otherwise it is a copy in case of trouble, only here */
static void draft_got(Comp *c, char *raw, char *preview G_GNUC_UNUSED, gpointer d) {
    Account *a = comp_account(c);
    gint64 box = box_need(a->id, "drafts"), old = c->draft;
    if (!box) return;
    if (old) { if (db_int("SELECT uid FROM msgs WHERE id=?", "i", old)) erase_one(old); else msg_drop(old); }
    gint64 id = msg_add(a->id, box, 0, raw, strlen(raw), now_s(), (gint64)strlen(raw), MF_SEEN | MF_DRAFT, 0, FALSE, FALSE);
    c->draft = id < 0 ? -id : id;
    msg_body(c->draft, raw, strlen(raw));
    c->dirty = FALSE;
    if (d) {
        char *f = out_file(raw), *p = box_path(box);
        if (f) op_add(a->id, p, 0, "append\\Seen \\Draft", f);
        wake(a->id);
        g_free(f); g_free(p);
        comp_destroy(c);
    } else if (mail_changed) mail_changed();
}
static void draft_save(Comp *c, gboolean close) { char *id = mm_new_id("draft@macw1y.local"); field_take(&c->to); field_take(&c->cc); field_take(&c->bcc); comp_take(c, TRUE, id, draft_got, GINT_TO_POINTER(close)); g_free(id); }
static gboolean autosave_tick(gpointer u) { Comp *c = u; if (c->dirty && c->ready && !c->closing && c->kind != C_REDIRECT) draft_save(c, FALSE); return G_SOURCE_CONTINUE; }

/* ---- Sending ---- */
static char *rcpt_all(Comp *c) {
    GString *o = g_string_new(NULL);
    Field *f[] = {&c->to, &c->cc, &c->bcc};
    for (int k = 0; k < 3; k++) for (guint i = 0; i < f[k]->chips->len; i++) g_string_append_printf(o, "%s%s", o->len ? "\n" : "", (char *)g_object_get_data(f[k]->chips->pdata[i], "addr"));
    return g_string_free(o, FALSE);
}
static void draft_forget(Comp *c) { if (c->draft && in_role(c->draft, "drafts")) { gint64 a = db_int("SELECT account FROM msgs WHERE id=?", "i", c->draft); if (db_int("SELECT uid FROM msgs WHERE id=?", "i", c->draft)) erase_one(c->draft); else msg_drop(c->draft); wake(a); } c->draft = 0; }
static void outbox_put(Comp *c, const char *raw, gint64 due) {
    Account *a = comp_account(c);
    char *f = out_file(raw), *rc = rcpt_all(c), *to = field_text(&c->to);
    if (!f) { const char *ok[] = {MT("OK", "ОК", "ОК"), NULL}; mac_alert(c->win, MT("The message could not be saved.", "Не удалось сохранить письмо.", "Не вдалося зберегти лист."), DB.dir, ok, NULL, NULL); return; }
    gint64 undo = opt("undo-send", 10), id = db_run("INSERT INTO outbox(account,file,rcpt,due,later,subject,tos,reply_id,fwd) VALUES(?,?,?,?,?,?,?,?,?)", "issiissii", a->id, f, rc, due ? due : now_s() + undo, (gint64)(due != 0), gtk_editable_get_text(GTK_EDITABLE(c->subject)), to,
        c->kind == C_REPLY || c->kind == C_REPLYALL || c->kind == C_FORWARD ? c->src : (gint64)0, (gint64)(c->kind == C_FORWARD));
    draft_forget(c);
    g_free(f); g_free(rc); g_free(to);
    comp_destroy(c);
    if (mail_sent) mail_sent(id);
}
static void send_got(Comp *c, char *raw, char *pv G_GNUC_UNUSED, gpointer d) { gint64 *due = d; outbox_put(c, raw, *due); g_free(due); }
static void comp_send(Comp *c, gint64 due);
typedef struct { Comp *c; gint64 due; } Ask;
static void send_anyway(int a, gpointer d) { Ask *k = d; if (!a && g_ptr_array_find(COMPS, k->c, NULL)) { k->c->forced = TRUE; comp_send(k->c, k->due); } g_free(k); }
static void send_ask(Comp *c, gint64 due, const char *title, const char *text) {
    const char *b[] = {MT("Send Anyway", "Всё равно отправить", "Усе одно надіслати"), MT("Cancel", "Отменить", "Скасувати"), NULL};
    Ask *k = g_new(Ask, 1);
    *k = (Ask){c, due};
    mac_alert(c->win, title, text, b, send_anyway, k);
}
static void words_got(GObject *o, GAsyncResult *r, gpointer u) { /* did it promise a file? */
    Ask *k = u;
    gpointer v = WK.evaluate_finish(o, r, NULL);
    char *t = v ? WK.text_of(v) : NULL;
    if (v) g_object_unref(v);
    if (g_ptr_array_find(COMPS, k->c, NULL)) {
        if (t && *t == '1') send_ask(k->c, k->due, MT("You may have forgotten to attach a file.", "Похоже, Вы забыли прикрепить файл.", "Схоже, Ви забули прикріпити файл."), MT("The message mentions an attachment, but there is none.", "В письме упомянуто вложение, но его нет.", "У листі згадано вкладення, але його немає."));
        else { k->c->forced = TRUE; comp_send(k->c, k->due); }
    }
    g_free(t); g_free(k);
}
static void comp_send(Comp *c, gint64 due) {
    const char *ok[] = {MT("OK", "ОК", "ОК"), NULL};
    if (!c->ready) return;
    field_take(&c->to); field_take(&c->cc); field_take(&c->bcc); field_take(&c->reply);
    Account *a = comp_account(c);
    if (!a) { mac_alert(c->win, MT("There is no account to send from.", "Нет учётной записи для отправки.", "Немає облікового запису для надсилання."), "", ok, NULL, NULL); return; }
    if (!c->to.chips->len && !c->cc.chips->len && !c->bcc.chips->len) { mac_alert(c->win, MT("The message has no recipient.", "Не указан получатель.", "Не вказано одержувача."), MT("Enter an address in the To field.", "Введите адрес в поле «Кому».", "Введіть адресу в полі «Кому»."), ok, NULL, NULL); return; }
    Field *f[] = {&c->to, &c->cc, &c->bcc};
    for (int k = 0; k < 3; k++) for (guint i = 0; i < f[k]->chips->len; i++) {
        const char *ad = g_object_get_data(f[k]->chips->pdata[i], "addr");
        if (!mm_addr_ok(ad)) { char *t = g_strdup_printf(MT("“%s” does not look like an e-mail address.", "«%s» не похоже на адрес почты.", "«%s» не схоже на адресу пошти."), ad); mac_alert(c->win, MT("Check the address.", "Проверьте адрес.", "Перевірте адресу."), t, ok, NULL, NULL); g_free(t); return; }
    }
    if (c->kind == C_REDIRECT) {
        char *p = msg_file(c->src), *raw = NULL, *to = field_text(&c->to), *id = mm_new_id(a->email);
        if (g_file_get_contents(p, &raw, NULL, NULL)) {
            MmDraft d = {.from_name = a->fullname, .from = a->email, .to = to, .subject = "x", .text = "", .msgid = id};
            char *h = mm_build(&d, FALSE), **l = g_strsplit(h, "\r\n", -1);
            GString *o = g_string_new(NULL);
            gboolean on = FALSE;
            for (int i = 0; l[i] && *l[i]; i++) { /* who sends it on: Resent-… before the letter itself, which stays as it was */
                if (*l[i] != ' ') on = g_str_has_prefix(l[i], "From:") || g_str_has_prefix(l[i], "To:") || g_str_has_prefix(l[i], "Date:") || g_str_has_prefix(l[i], "Message-ID:");
                if (on) g_string_append_printf(o, "%s%s\r\n", *l[i] == ' ' ? "" : "Resent-", l[i]);
            }
            g_string_append(o, raw);
            outbox_put(c, o->str, due);
            g_strfreev(l); g_free(h); g_string_free(o, TRUE);
        }
        g_free(p); g_free(raw); g_free(to); g_free(id);
        return;
    }
    if (!c->forced && !*gtk_editable_get_text(GTK_EDITABLE(c->subject))) { send_ask(c, due, MT("This message has no subject.", "У письма нет темы.", "Лист не має теми."), MT("Do you want to send it anyway?", "Отправить его всё равно?", "Усе одно надіслати?")); return; }
    if (!c->forced) {
        Ask *k = g_new(Ask, 1);
        *k = (Ask){c, due};
        WK.evaluate(c->web, "(()=>{const q=document.body.cloneNode(true);if(q.querySelector('.att,img'))return '0';q.querySelectorAll('blockquote,#macsig,.fwd').forEach(e=>e.remove());return /attach(ed|ment)|enclosed|вложен|прикрепл|прикріпл|вкладен|долучен|приложил/i.test(q.innerText)?'1':'0'})()", -1, NULL, NULL, NULL, words_got, k);
        return;
    }
    gint64 *w = g_new(gint64, 1);
    *w = due;
    char *id = mm_new_id(a->email);
    comp_take(c, FALSE, id, send_got, w);
    g_free(id);
}
static void on_send(GtkWidget *w, gpointer u) { (void)w; comp_send(u, 0); }
static void later_ok(GtkWidget *b, gpointer u) {
    Comp *c = u;
    GtkWidget *cal = g_object_get_data(G_OBJECT(b), "cal"), *h = g_object_get_data(G_OBJECT(b), "h"), *m = g_object_get_data(G_OBJECT(b), "m");
    GDateTime *d = gtk_calendar_get_date(GTK_CALENDAR(cal)), *t = g_date_time_new_local(g_date_time_get_year(d), g_date_time_get_month(d), g_date_time_get_day_of_month(d), gtk_spin_button_get_value_as_int(GTK_SPIN_BUTTON(h)), gtk_spin_button_get_value_as_int(GTK_SPIN_BUTTON(m)), 0);
    gint64 due = g_date_time_to_unix(t);
    void (*cb)(gint64, gpointer) = g_object_get_data(G_OBJECT(b), "cb");
    g_date_time_unref(d); g_date_time_unref(t);
    if (due <= now_s()) { gtk_widget_add_css_class(h, "error"); return; }
    mac_sheet_close(b);
    if (cb) cb(due, c); else comp_send(c, due);
}
static void on_cancel(GtkWidget *b, gpointer u G_GNUC_UNUSED) { mac_sheet_close(b); }
static gboolean two_digits(GtkSpinButton *s, gpointer u G_GNUC_UNUSED) { char *t = g_strdup_printf("%02d", gtk_spin_button_get_value_as_int(s)); gtk_editable_set_text(GTK_EDITABLE(s), t); g_free(t); return TRUE; }
/* A day and an hour; cb(time, d), or sending of the letter d */
static void when_sheet(GtkWidget *win, const char *title, const char *button, GCallback cb, gpointer d) {
    GtkWidget *b = mac_vbox("ml-form"), *cal = gtk_calendar_new(), *r = mac_hbox(NULL), *h = gtk_spin_button_new_with_range(0, 23, 1), *m = gtk_spin_button_new_with_range(0, 59, 5), *ok = mac_button(button, "ma-default", G_CALLBACK(later_ok), d);
    gtk_box_append(GTK_BOX(b), mac_label(title, "ma-title", 0));
    gtk_box_append(GTK_BOX(b), cal);
    gtk_spin_button_set_value(GTK_SPIN_BUTTON(h), 9);
    GDateTime *t = g_date_time_new_from_unix_local(tomorrow8());
    gtk_calendar_set_date(GTK_CALENDAR(cal), t);
    g_date_time_unref(t);
    gtk_box_set_spacing(GTK_BOX(r), 8);
    GtkWidget *sp[] = {h, m};
    for (int i = 0; i < 2; i++) { gtk_spin_button_set_wrap(GTK_SPIN_BUTTON(sp[i]), TRUE); g_signal_connect(sp[i], "output", G_CALLBACK(two_digits), NULL); two_digits(GTK_SPIN_BUTTON(sp[i]), NULL); }
    gtk_box_append(GTK_BOX(r), mac_label(MT("Time:", "Время:", "Час:"), NULL, 0)); gtk_box_append(GTK_BOX(r), h); gtk_box_append(GTK_BOX(r), mac_label(":", NULL, .5)); gtk_box_append(GTK_BOX(r), m);
    gtk_box_append(GTK_BOX(b), r);
    r = mac_hbox(NULL);
    gtk_box_set_spacing(GTK_BOX(r), 8);
    gtk_box_append(GTK_BOX(r), mac_spacer()); gtk_box_append(GTK_BOX(r), mac_button(MT("Cancel", "Отменить", "Скасувати"), NULL, G_CALLBACK(on_cancel), NULL)); gtk_box_append(GTK_BOX(r), ok);
    g_object_set_data(G_OBJECT(ok), "cal", cal); g_object_set_data(G_OBJECT(ok), "h", h); g_object_set_data(G_OBJECT(ok), "m", m); g_object_set_data(G_OBJECT(ok), "cb", (gpointer)cb);
    gtk_box_append(GTK_BOX(b), r);
    mac_sheet(win, b, NULL);
}
static void later_night(GtkWidget *w, gpointer u) { (void)w; comp_send(u, tonight()); }
static void later_morning(GtkWidget *w, gpointer u) { (void)w; comp_send(u, tomorrow8()); }
static void later_date(GtkWidget *w, gpointer u) { (void)w; when_sheet(((Comp *)u)->win, MT("Send Later", "Отправить позже", "Надіслати пізніше"), MT("Schedule", "Запланировать", "Запланувати"), NULL, u); }
static void send_menu(GtkWidget *w, gpointer u) {
    GtkWidget *m = mac_menu(w);
    mac_menu_add(m, MT("Send Now", "Отправить сейчас", "Надіслати зараз"), FALSE, G_CALLBACK(on_send), u);
    if (tonight() > now_s()) mac_menu_add(m, MT("Send 9:00 PM Tonight", "Отправить сегодня в 21:00", "Надіслати сьогодні о 21:00"), FALSE, G_CALLBACK(later_night), u);
    mac_menu_add(m, MT("Send 8:00 AM Tomorrow", "Отправить завтра в 8:00", "Надіслати завтра о 8:00"), FALSE, G_CALLBACK(later_morning), u);
    mac_menu_add(m, MT("Send Later…", "Отправить позже…", "Надіслати пізніше…"), FALSE, G_CALLBACK(later_date), u);
    gtk_popover_popup(GTK_POPOVER(m));
}

/* ---- Buttons ---- */
static void show_format(GtkWidget *w, gpointer u) { Comp *c = u; (void)w; gboolean on = !gtk_widget_get_visible(c->fmt); gtk_widget_set_visible(c->fmt, on && !c->plain); opt_set("format-bar", on); }
static void emoji_picked(GtkEmojiChooser *e, const char *t, gpointer u) { (void)e; Comp *c = u; char *j = js_str(t); web_js(c->web, "cmd('insertText',%s)", j); g_free(j); }
static void on_emoji(GtkWidget *w, gpointer u) { GtkWidget *e = gtk_emoji_chooser_new(); gtk_widget_set_parent(e, w); g_signal_connect(e, "emoji-picked", G_CALLBACK(emoji_picked), u); g_signal_connect(e, "closed", G_CALLBACK(gtk_widget_unparent), NULL); gtk_popover_popup(GTK_POPOVER(e)); }
static void on_photo(GtkWidget *w, gpointer u) { (void)w; attach_dialog(u, TRUE); }
static void on_attach(GtkWidget *w, gpointer u) { (void)w; attach_dialog(u, FALSE); }
static void row_toggle(GtkWidget *row, const char *key) { gboolean on = !gtk_widget_get_visible(row); gtk_widget_set_visible(row, on); if (key) opt_set(key, on); }
static void on_cc(GtkWidget *w, gpointer u) { (void)w; row_toggle(((Comp *)u)->cc.row, "show-cc"); }
static void on_bcc(GtkWidget *w, gpointer u) { (void)w; row_toggle(((Comp *)u)->bcc.row, "show-bcc"); }
static void on_replyto(GtkWidget *w, gpointer u) { (void)w; row_toggle(((Comp *)u)->reply.row, "show-replyto"); }
static void set_prio(Comp *c, int p) { c->priority = p; gtk_label_set_text(GTK_LABEL(c->prio), p > 0 ? "!!" : p < 0 ? MT("Low priority", "Низкая важность", "Низька важливість") : ""); gtk_widget_set_visible(c->prio, p != 0); c->dirty = TRUE; }
static void prio_high(GtkWidget *w, gpointer u) { (void)w; set_prio(u, 1); }
static void prio_norm(GtkWidget *w, gpointer u) { (void)w; set_prio(u, 0); }
static void prio_low(GtkWidget *w, gpointer u) { (void)w; set_prio(u, -1); }
static void on_fields(GtkWidget *w, gpointer u) {
    Comp *c = u;
    GtkWidget *m = mac_menu(w);
    mac_menu_add(m, MT("Cc Address Field", "Поле «Копия»", "Поле «Копія»"), gtk_widget_get_visible(c->cc.row), G_CALLBACK(on_cc), c);
    mac_menu_add(m, MT("Bcc Address Field", "Поле «Скрытая копия»", "Поле «Прихована копія»"), gtk_widget_get_visible(c->bcc.row), G_CALLBACK(on_bcc), c);
    mac_menu_add(m, MT("Reply-To Address Field", "Поле «Ответить»", "Поле «Відповісти»"), gtk_widget_get_visible(c->reply.row), G_CALLBACK(on_replyto), c);
    mac_menu_sep(m);
    mac_menu_add(m, MT("High Priority", "Высокая важность", "Висока важливість"), c->priority > 0, G_CALLBACK(prio_high), c);
    mac_menu_add(m, MT("Normal Priority", "Обычная важность", "Звичайна важливість"), !c->priority, G_CALLBACK(prio_norm), c);
    mac_menu_add(m, MT("Low Priority", "Низкая важность", "Низька важливість"), c->priority < 0, G_CALLBACK(prio_low), c);
    gtk_popover_popup(GTK_POPOVER(m));
}
static void letter_files(Comp *c, gint64 id, GString *o) {
    MmMsg *m = msg_load(id);
    gboolean html;
    char *in = m ? letter_inner(id, m, &html) : NULL;
    for (guint i = 0; m && i < m->all->len; i++) {
        MmPart *p = m->all->pdata[i];
        char *u = g_strdup_printf("macmail://part/%ld/%d", (long)id, p->idx);
        if (mm_is_file(p) && !(p->cid && strstr(in, u))) {
            GBytes *b = mm_data(p);
            char *h = file_html(c, mm_file_new(p->name && *p->name ? p->name : "file", p->type, NULL, b), b);
            g_string_append(o, h);
            g_free(h);
        }
        g_free(u);
    }
    g_free(in); mm_free(m);
}
static void on_original(GtkWidget *w, gpointer u) { Comp *c = u; (void)w; GString *o = g_string_new(NULL); if (c->src) letter_files(c, c->src, o); if (o->len) comp_insert(c, o->str); comp_size(c); g_string_free(o, TRUE); }
static void on_clip(GtkWidget *w, gpointer u) {
    Comp *c = u;
    GtkWidget *m = mac_menu(w);
    mac_menu_add(m, MT("Attach Files…", "Прикрепить файлы…", "Прикріпити файли…"), FALSE, G_CALLBACK(on_attach), c);
    mac_menu_add(m, MT("Insert Photo…", "Вставить фото…", "Вставити фото…"), FALSE, G_CALLBACK(on_photo), c);
    if (c->src && db_int("SELECT att FROM msgs WHERE id=?", "i", c->src)) { mac_menu_sep(m); mac_menu_add(m, MT("Include Original Attachments", "Включить вложения оригинала", "Додати вкладення оригіналу"), FALSE, G_CALLBACK(on_original), c); }
    gtk_popover_popup(GTK_POPOVER(m));
}
static void comp_open(CompKind k, gint64 id, const char *selected);
static void to_all(GtkWidget *w, gpointer u) { /* a reply becomes a reply to everybody, and back */
    Comp *c = u;
    (void)w;
    char *cc = db_text("SELECT tos||CASE WHEN ccs<>'' THEN ', '||ccs ELSE '' END FROM msgs WHERE id=?", "i", c->src);
    GPtrArray *l = mm_addrs(cc);
    for (guint i = 0; i < l->len; i++) {
        MmAddr *a = l->pdata[i];
        gboolean me = FALSE;
        for (guint j = 0; j < ACC->len; j++) if (!g_ascii_strcasecmp(((Account *)ACC->pdata[j])->email, a->addr)) me = TRUE;
        if (!me) field_add(&c->cc, a->name, a->addr);
    }
    if (c->cc.chips->len) gtk_widget_set_visible(c->cc.row, TRUE);
    c->kind = C_REPLYALL;
    gtk_widget_set_sensitive(c->replyb, FALSE);
    g_ptr_array_unref(l); g_free(cc);
}
/* the bar of the format */
static const struct { const char *cmd, *l, *en, *ru, *uk; int g; } FB[] = {{"bold", "B", "Bold", "Жирный", "Жирний", -1}, {"italic", "I", "Italic", "Курсив", "Курсив", -1}, {"underline", "U", "Underline", "Подчёркнутый", "Підкреслений", -1}, {"strikeThrough", "S", "Strikethrough", "Зачёркнутый", "Закреслений", -1},
    {"justifyLeft", NULL, "Align Left", "По левому краю", "Ліворуч", K_LEFT}, {"justifyCenter", NULL, "Center", "По центру", "По центру", K_CENTER}, {"justifyRight", NULL, "Align Right", "По правому краю", "Праворуч", K_RIGHT}, {"insertUnorderedList", NULL, "List", "Список", "Список", K_LIST}};
static void on_fb(GtkWidget *b, gpointer u) { web_js(((Comp *)u)->web, "cmd('%s')", (char *)g_object_get_data(G_OBJECT(b), "cmd")); }
static void on_indent(GtkWidget *w, gpointer u) { (void)w; web_js(((Comp *)u)->web, "cmd('indent')"); }
static void on_outdent(GtkWidget *w, gpointer u) { (void)w; web_js(((Comp *)u)->web, "cmd('outdent')"); }
static void color_done(GObject *b, GParamSpec *p G_GNUC_UNUSED, gpointer u) { char *h = hexa_of(gtk_color_dialog_button_get_rgba(GTK_COLOR_DIALOG_BUTTON(b))); web_js(((Comp *)u)->web, "cmd('%s','%s')", (char *)g_object_get_data(b, "cmd"), h); g_free(h); }
static const char *const FONTS[] = {"Helvetica", "Arial", "Times New Roman", "Georgia", "Verdana", "Courier New", "Inter", NULL};
static const char *const SIZES[] = {"9", "10", "11", "12", "13", "14", "16", "18", "24", "36", "48", NULL};
static void font_done(GObject *d, GParamSpec *p G_GNUC_UNUSED, gpointer u) { if (!g_object_get_data(d, "quiet")) web_js(((Comp *)u)->web, "cmd('fontName','%s')", FONTS[gtk_drop_down_get_selected(GTK_DROP_DOWN(d))]); }
static void size_done(GObject *d, GParamSpec *p G_GNUC_UNUSED, gpointer u) { if (!g_object_get_data(d, "quiet")) web_js(((Comp *)u)->web, "px(%s)", SIZES[gtk_drop_down_get_selected(GTK_DROP_DOWN(d))]); }
static void quiet_select(GtkWidget *d, guint i) { g_object_set_data(G_OBJECT(d), "quiet", d); gtk_drop_down_set_selected(GTK_DROP_DOWN(d), i); g_object_set_data(G_OBJECT(d), "quiet", NULL); }
static GtkWidget *format_bar(Comp *c) {
    GtkWidget *b = mac_hbox("ml-fmt"), *g[3] = {mac_hbox("ml-grp"), mac_hbox("ml-grp"), mac_hbox("ml-grp")}, *t;
    c->fontb = gtk_drop_down_new_from_strings(FONTS);
    c->sizeb = gtk_drop_down_new_from_strings(SIZES);
    gtk_drop_down_set_selected(GTK_DROP_DOWN(c->sizeb), 4);
    g_signal_connect(c->fontb, "notify::selected", G_CALLBACK(font_done), c); g_signal_connect(c->sizeb, "notify::selected", G_CALLBACK(size_done), c);
    gtk_box_append(GTK_BOX(b), c->fontb); gtk_box_append(GTK_BOX(b), c->sizeb);
    const char *cn[] = {"foreColor", "backColor"}, *ct[] = {MT("Text Color", "Цвет текста", "Колір тексту"), MT("Text Background Color", "Цвет фона", "Колір тла")};
    const GdkRGBA cc[] = {{0, 0, 0, 1}, {1, .62, .2, 1}};
    for (int i = 0; i < 2; i++) {
        t = gtk_color_dialog_button_new(gtk_color_dialog_new());
        gtk_color_dialog_button_set_rgba(GTK_COLOR_DIALOG_BUTTON(t), &cc[i]);
        GtkWidget *sw = gtk_widget_get_first_child(t);
        if (sw && GTK_IS_BUTTON(sw)) sw = gtk_button_get_child(GTK_BUTTON(sw));
        if (sw) gtk_widget_set_size_request(sw, 18, 18); /* 48x32 of its own otherwise */
        gtk_widget_set_valign(t, GTK_ALIGN_CENTER);
        g_object_set_data(G_OBJECT(t), "cmd", (gpointer)cn[i]);
        gtk_widget_set_tooltip_text(t, ct[i]);
        g_signal_connect(t, "notify::rgba", G_CALLBACK(color_done), c);
        gtk_box_append(GTK_BOX(b), t);
    }
    for (int i = 0; i < 8; i++) {
        const char *tip = MT(FB[i].en, FB[i].ru, FB[i].uk);
        t = FB[i].l ? gtk_button_new_with_label(FB[i].l) : gtk_button_new();
        if (!FB[i].l) gtk_button_set_child(GTK_BUTTON(t), glyph((Glyph)FB[i].g, 16));
        if (i < 4) { static const char *K[] = {"fb", "fi", "fu", "fs"}; gtk_widget_add_css_class(t, K[i]); }
        gtk_widget_set_tooltip_text(t, tip);
        gtk_widget_set_focusable(t, FALSE);
        gtk_accessible_update_property(GTK_ACCESSIBLE(t), GTK_ACCESSIBLE_PROPERTY_LABEL, tip, -1);
        g_object_set_data(G_OBJECT(t), "cmd", (gpointer)FB[i].cmd);
        g_signal_connect(t, "clicked", G_CALLBACK(on_fb), c);
        gtk_box_append(GTK_BOX(g[i < 4 ? 0 : i < 7 ? 1 : 2]), c->fb[i] = t);
    }
    const struct { Glyph g; const char *t; GCallback f; } in[] = {{K_INDENT, MT("Increase Indent", "Увеличить отступ", "Збільшити відступ"), G_CALLBACK(on_indent)}, {K_OUTDENT, MT("Decrease Indent", "Уменьшить отступ", "Зменшити відступ"), G_CALLBACK(on_outdent)}};
    for (int i = 0; i < 2; i++) { t = gtk_button_new(); gtk_button_set_child(GTK_BUTTON(t), glyph(in[i].g, 16)); gtk_widget_set_tooltip_text(t, in[i].t); gtk_widget_set_focusable(t, FALSE); g_signal_connect(t, "clicked", in[i].f, c); gtk_box_append(GTK_BOX(g[2]), t); }
    for (int i = 0; i < 3; i++) gtk_box_append(GTK_BOX(b), g[i]);
    return b;
}
static void edit_said(gpointer m G_GNUC_UNUSED, gpointer v, gpointer u) {
    Comp *c = u;
    char *t = WK.text_of(v);
    if (!strcmp(t, "ready")) { c->ready = TRUE; c->dirty = FALSE; }
    else if (!strcmp(t, "dirty")) c->dirty = TRUE;
    else if (g_str_has_prefix(t, "state ")) {
        char **w = g_strsplit(t, " ", 11);
        guint n = g_strv_length(w);
        for (guint i = 0; i < 8 && i + 1 < n; i++) if (*w[i + 1] == '1') gtk_widget_add_css_class(c->fb[i], "on"); else gtk_widget_remove_css_class(c->fb[i], "on");
        if (n > 9) for (guint i = 0; SIZES[i]; i++) if (!strcmp(SIZES[i], w[9])) quiet_select(c->sizeb, i);
        if (n > 10) for (guint i = 0; FONTS[i]; i++) if (!g_ascii_strcasecmp(FONTS[i], w[10])) quiet_select(c->fontb, i);
        g_strfreev(w);
    }
    g_free(t);
}
/* Signatures: {"name", "text", "account" (0: any)} */
static char *sign_html(const char *text) { char *h = mm_text_html(text), *r = g_strdup_printf("%s", h); g_free(h); return r; }
static void sign_put(Comp *c) {
    guint i = gtk_drop_down_get_selected(GTK_DROP_DOWN(c->sign));
    GArray *map = g_object_get_data(G_OBJECT(c->sign), "map");
    int k = map && i < map->len ? g_array_index(map, int, i) : -1;
    char *h = k >= 0 ? sign_html(json_object_get_string_member_with_default(json_array_get_object_element(opt_list("signs"), (guint)k), "text", "")) : g_strdup(""), *j = js_str(h);
    web_js(c->web, "sig(%s)", j);
    g_free(h); g_free(j);
}
static void sign_changed(GObject *d, GParamSpec *p G_GNUC_UNUSED, gpointer u) { if (!g_object_get_data(d, "quiet")) sign_put(u); }
static int sign_fill(Comp *c) { /* those of the account; returns which one is on */
    Account *a = comp_account(c);
    GtkStringList *l = gtk_string_list_new(NULL);
    GArray *map = g_array_new(FALSE, FALSE, sizeof(int));
    int none = -1, pick = 0;
    char *key = g_strdup_printf("sign-%ld", a ? (long)a->id : 0L);
    const char *want = opts(key, "");
    gtk_string_list_append(l, MT("None", "Нет", "Немає"));
    g_array_append_val(map, none);
    JsonArray *s = opt_list("signs");
    for (int i = 0; i < (int)json_array_get_length(s); i++) {
        JsonObject *o = json_array_get_object_element(s, (guint)i);
        gint64 acc = json_object_get_int_member_with_default(o, "account", 0);
        if (acc && a && acc != a->id) continue;
        const char *n = json_object_get_string_member_with_default(o, "name", "");
        gtk_string_list_append(l, n);
        g_array_append_val(map, i);
        if (!strcmp(n, want)) pick = (int)map->len - 1;
    }
    if (!strcmp(want, "*") && map->len > 1) pick = g_random_int_range(1, (gint32)map->len); /* another one every time */
    g_object_set_data(G_OBJECT(c->sign), "quiet", c);
    g_object_set_data_full(G_OBJECT(c->sign), "map", map, (GDestroyNotify)g_array_unref);
    gtk_drop_down_set_model(GTK_DROP_DOWN(c->sign), G_LIST_MODEL(l));
    gtk_drop_down_set_selected(GTK_DROP_DOWN(c->sign), (guint)pick);
    g_object_set_data(G_OBJECT(c->sign), "quiet", NULL);
    g_object_unref(l); g_free(key);
    return g_array_index(map, int, pick);
}
static void from_changed(GObject *d G_GNUC_UNUSED, GParamSpec *p G_GNUC_UNUSED, gpointer u) { sign_fill(u); if (((Comp *)u)->ready) sign_put(u); }

static void close_answer(int a, gpointer u) {
    Comp *c = u;
    if (!g_ptr_array_find(COMPS, c, NULL)) return;
    if (a == 0) draft_save(c, TRUE);
    else if (a == 1) { draft_forget(c); comp_destroy(c); }
}
static gboolean comp_close(GtkWindow *w G_GNUC_UNUSED, gpointer u) {
    Comp *c = u;
    if (c->closing) return FALSE;
    gboolean text = *gtk_editable_get_text(GTK_EDITABLE(c->subject)) || c->to.chips->len;
    if (c->kind == C_REDIRECT || !c->ready || (!c->dirty && !(c->draft && c->autosave && c->kind != C_DRAFT))) { comp_destroy(c); return TRUE; }
    const char *b[] = {MT("Save", "Сохранить", "Зберегти"), MT("Don’t Save", "Не сохранять", "Не зберігати"), MT("Cancel", "Отменить", "Скасувати"), NULL};
    (void)text;
    mac_alert(c->win, MT("Save this message as a draft?", "Сохранить это письмо как черновик?", "Зберегти цей лист як чернетку?"), MT("The message has not been sent and contains unsaved changes. You can save it and continue later.", "Письмо не отправлено, в нём есть несохранённые изменения. Черновик можно дописать позже.", "Лист не надіслано, у ньому є незбережені зміни. Чернетку можна дописати пізніше."), b, close_answer, c);
    return TRUE;
}
static gboolean comp_drop(GtkDropTarget *t G_GNUC_UNUSED, const GValue *v, double x G_GNUC_UNUSED, double y G_GNUC_UNUSED, gpointer u) {
    GSList *l = g_value_get_boxed(v);
    for (; l; l = l->next) { char *p = g_file_get_path(l->data); if (p) comp_file(u, p); g_free(p); }
    return TRUE;
}
static void plain_toggle(Comp *c);
static void paste_quote_got(GObject *o, GAsyncResult *r, gpointer u) {
    char *t = gdk_clipboard_read_text_finish(GDK_CLIPBOARD(o), r, NULL);
    if (t && g_ptr_array_find(COMPS, u, NULL)) { char *h = mm_text_html(t), *q = g_strdup_printf("<blockquote type=\"cite\">%s</blockquote><br>", h); comp_insert(u, q); g_free(h); g_free(q); }
    g_free(t);
}
static void link_ok(GtkWidget *b, gpointer u) {
    const char *t = gtk_editable_get_text(GTK_EDITABLE(g_object_get_data(G_OBJECT(b), "e")));
    char *l = *t ? strstr(t, "://") || g_str_has_prefix(t, "mailto:") ? g_strdup(t) : g_strdup_printf("https://%s", t) : NULL, *j = l ? js_str(l) : NULL, *m = l ? g_markup_escape_text(l, -1) : NULL, *h = m ? g_strdup_printf("<a href=\"%s\">%s</a>", m, m) : NULL, *k = h ? js_str(h) : NULL;
    mac_sheet_close(b);
    if (l) web_js(((Comp *)u)->web, "back();if(getSelection().isCollapsed)ins(%s);else cmd('createLink',%s)", k, j);
    g_free(l); g_free(j); g_free(m); g_free(h); g_free(k);
}
static void link_sheet(Comp *c) {
    GtkWidget *b = mac_vbox("ml-form"), *e = gtk_entry_new(), *r = mac_hbox(NULL), *ok = mac_button(MT("OK", "ОК", "ОК"), "ma-default", G_CALLBACK(link_ok), c);
    gtk_box_append(GTK_BOX(b), mac_label(MT("Enter the Internet address (URL) for this link.", "Введите интернет-адрес (URL) ссылки.", "Введіть інтернет-адресу (URL) посилання."), NULL, 0));
    gtk_widget_set_size_request(e, 340, -1);
    gtk_box_append(GTK_BOX(b), e);
    gtk_box_set_spacing(GTK_BOX(r), 8);
    gtk_box_append(GTK_BOX(r), mac_spacer()); gtk_box_append(GTK_BOX(r), mac_button(MT("Cancel", "Отменить", "Скасувати"), NULL, G_CALLBACK(on_cancel), NULL)); gtk_box_append(GTK_BOX(r), ok);
    g_object_set_data(G_OBJECT(ok), "e", e);
    g_signal_connect_swapped(e, "activate", G_CALLBACK(gtk_widget_activate), ok);
    gtk_box_append(GTK_BOX(b), r);
    mac_sheet(c->win, b, NULL);
    gtk_widget_grab_focus(e);
}
static gboolean comp_key(GtkEventControllerKey *k G_GNUC_UNUSED, guint key, guint code G_GNUC_UNUSED, GdkModifierType st, gpointer u) {
    Comp *c = u;
    gboolean ct = st & GDK_CONTROL_MASK, sh = st & GDK_SHIFT_MASK, al = st & GDK_ALT_MASK;
    key = gdk_keyval_to_lower(key);
    if (!ct) return FALSE;
    if (sh && !al && key == GDK_KEY_d) comp_send(c, 0);
    else if (sh && !al && key == GDK_KEY_a) attach_dialog(c, FALSE);
    else if (sh && !al && key == GDK_KEY_t) plain_toggle(c);
    else if (sh && !al && key == GDK_KEY_v) gdk_clipboard_read_text_async(gtk_widget_get_clipboard(c->win), NULL, paste_quote_got, c);
    else if (al && key == GDK_KEY_b) on_bcc(NULL, c);
    else if (al && key == GDK_KEY_r) on_replyto(NULL, c);
    else if (al && key == GDK_KEY_i) on_original(NULL, c);
    else if (!sh && !al && key == GDK_KEY_s) { if (c->kind != C_REDIRECT) draft_save(c, FALSE); }
    else if (!sh && !al && key == GDK_KEY_k) link_sheet(c);
    else if (!sh && !al && key == GDK_KEY_w) gtk_window_close(GTK_WINDOW(c->win));
    else if (!sh && !al && key == GDK_KEY_apostrophe) web_js(c->web, "quote(1)");
    else if (al && key == GDK_KEY_apostrophe) web_js(c->web, "quote(-1)");
    else return FALSE;
    return TRUE;
}
static gboolean is_dark(GtkWidget *w) { GdkRGBA k; gtk_widget_get_color(w, &k); return k.red + k.green + k.blue > 1.5; }
static void look_dark(GtkWidget *w, gpointer u G_GNUC_UNUSED) { if (is_dark(w)) gtk_widget_add_css_class(w, "ml-dark"); else gtk_widget_remove_css_class(w, "ml-dark"); }
static GtkWidget *cap(GtkWidget *a, GtkWidget *b, GtkWidget *c, GtkWidget *d) { GtkWidget *k = mac_capsule(a, b, c, d, NULL); gtk_widget_add_css_class(k, "ml-cap"); return k; }
static Comp *comp_window(CompKind kind) {
    Comp *c = g_new0(Comp, 1);
    GtkWidget *b = mac_vbox("ml-comp"), *top = mac_hbox("ml-ctop"), *ctr = gtk_center_box_new(), *mid = mac_hbox(NULL), *r, *s;
    if (!COMPS) COMPS = g_ptr_array_new();
    g_ptr_array_add(COMPS, c);
    c->kind = kind;
    c->files = g_ptr_array_new();
    c->win = mac_window(APP, MT("New Message", "Новое письмо", "Новий лист"), 760, 560, "ml-win");
    gtk_widget_set_size_request(c->win, 620, 380);
    gtk_box_set_spacing(GTK_BOX(mid), 7);
    GtkWidget *aa = gtk_button_new_with_label("Aa");
    gtk_widget_add_css_class(aa, "ma-tool"); gtk_widget_add_css_class(aa, "ml-aa");
    gtk_widget_set_tooltip_text(aa, MT("Show Format Bar", "Показать панель формата", "Показати панель формату"));
    g_signal_connect(aa, "clicked", G_CALLBACK(show_format), c);
    c->replyb = tool(K_REPLYALL, MT("Reply All", "Ответить всем", "Відповісти всім"), G_CALLBACK(to_all), c);
    gtk_box_append(GTK_BOX(mid), cap(c->replyb, aa, tool(K_SMILE, MT("Emoji & Symbols", "Эмодзи и символы", "Емодзі та символи"), G_CALLBACK(on_emoji), c), tool(K_PHOTO, MT("Insert Photo", "Вставить фото", "Вставити фото"), G_CALLBACK(on_photo), c)));
    gtk_box_append(GTK_BOX(mid), cap(tool_menu(K_FIELDS, MT("Header Fields", "Поля заголовка", "Поля заголовка"), G_CALLBACK(on_fields), c), NULL, NULL, NULL));
    gtk_box_append(GTK_BOX(mid), cap(tool_menu(K_CLIP, MT("Attach", "Прикрепить", "Прикріпити"), G_CALLBACK(on_clip), c), NULL, NULL, NULL));
    gtk_box_append(GTK_BOX(mid), cap(tool_menu(K_LATER, MT("Send Later", "Отправить позже", "Надіслати пізніше"), G_CALLBACK(send_menu), c), NULL, NULL, NULL));
    c->send = tool(K_UP, MT("Send", "Отправить", "Надіслати"), G_CALLBACK(on_send), c);
    gtk_widget_add_css_class(c->send, "ml-send");
    gtk_widget_set_valign(c->send, GTK_ALIGN_CENTER);
    gtk_center_box_set_start_widget(GTK_CENTER_BOX(ctr), mac_traffic());
    gtk_center_box_set_center_widget(GTK_CENTER_BOX(ctr), mid);
    gtk_center_box_set_end_widget(GTK_CENTER_BOX(ctr), c->send);
    gtk_widget_set_hexpand(ctr, TRUE);
    gtk_box_append(GTK_BOX(top), ctr);
    gtk_box_append(GTK_BOX(b), mac_drag(top));
    gtk_box_append(GTK_BOX(b), field_new(c, &c->to, MT("To:", "Кому:", "Кому:")));
    gtk_box_append(GTK_BOX(b), field_new(c, &c->cc, MT("Cc:", "Копия:", "Копія:")));
    gtk_box_append(GTK_BOX(b), field_new(c, &c->bcc, MT("Bcc:", "Скрытая:", "Прихована:")));
    gtk_box_append(GTK_BOX(b), field_new(c, &c->reply, MT("Reply-To:", "Ответить:", "Відповісти:")));
    c->subject = gtk_text_new();
    r = line(MT("Subject:", "Тема:", "Тема:"), c->subject);
    gtk_box_append(GTK_BOX(r), c->prio = mac_label("", "ml-prio", 1));
    gtk_widget_set_visible(c->prio, FALSE);
    gtk_box_append(GTK_BOX(b), r);
    GtkStringList *l = gtk_string_list_new(NULL);
    for (guint i = 0; ACC && i < ACC->len; i++) { Account *a = ACC->pdata[i]; char *t = ACC->len > 1 && *a->fullname ? g_strdup_printf("%s – %s", a->fullname, a->email) : g_strdup(a->email); gtk_string_list_append(l, t); g_free(t); }
    c->from = gtk_drop_down_new(G_LIST_MODEL(l), NULL);
    gtk_widget_add_css_class(c->from, "ml-from");
    gtk_widget_set_halign(c->from, GTK_ALIGN_START);
    if (!ACC || ACC->len < 2) gtk_widget_add_css_class(c->from, "one");
    r = line(MT("From:", "От:", "Від:"), c->from);
    gtk_widget_set_valign(gtk_widget_get_first_child(r), GTK_ALIGN_CENTER);
    gtk_box_append(GTK_BOX(r), mac_label(MT("Signature:", "Подпись:", "Підпис:"), "ml-name", 1));
    c->sign = gtk_drop_down_new_from_strings((const char *[]){"", NULL});
    gtk_widget_set_size_request(c->sign, 104, -1);
    gtk_box_append(GTK_BOX(r), c->sign);
    gtk_box_append(GTK_BOX(b), r);
    c->size = mac_label("", NULL, 0);
    c->sizerow = r = mac_hbox("ml-line");
    gtk_widget_add_css_class(c->size, "ml-name");
    gtk_widget_set_hexpand(c->size, TRUE);
    gtk_box_append(GTK_BOX(r), c->size);
    gtk_box_append(GTK_BOX(r), mac_label(MT("Image Size:", "Размер картинок:", "Розмір зображень:"), "ml-name", 1));
    c->imgsize = gtk_drop_down_new_from_strings((const char *[]){MT("Actual Size", "Исходный", "Початковий"), MT("Large", "Большой", "Великий"), MT("Medium", "Средний", "Середній"), MT("Small", "Маленький", "Малий"), NULL});
    gtk_box_append(GTK_BOX(r), c->imgsize);
    gtk_box_append(GTK_BOX(b), r);
    gtk_box_append(GTK_BOX(b), c->fmt = format_bar(c));
    c->web = web_view(G_CALLBACK(edit_said), c, TRUE);
    if (c->web) { gtk_widget_set_vexpand(c->web, TRUE); gtk_box_append(GTK_BOX(b), c->web); }
    else { s = mac_label(MT("WebKitGTK 6.0 is needed to write messages.", "Для писем нужен пакет webkitgtk6.0.", "Для листів потрібен пакет webkitgtk6.0."), "ml-none", .5); gtk_widget_set_vexpand(s, TRUE); gtk_box_append(GTK_BOX(b), s); }
    gtk_widget_set_visible(c->fmt, opt("format-bar", 0));
    gtk_widget_set_visible(c->cc.row, opt("show-cc", 1)); gtk_widget_set_visible(c->bcc.row, opt("show-bcc", 0)); gtk_widget_set_visible(c->reply.row, opt("show-replyto", 0));
    gtk_widget_set_visible(c->replyb, TRUE);
    gtk_widget_set_sensitive(c->replyb, kind == C_REPLY);
    comp_size(c);
    mac_window_content(c->win, b);
    g_signal_connect(c->from, "notify::selected", G_CALLBACK(from_changed), c);
    g_signal_connect(c->sign, "notify::selected", G_CALLBACK(sign_changed), c);
    g_signal_connect(c->win, "close-request", G_CALLBACK(comp_close), c);
    g_signal_connect(c->win, "map", G_CALLBACK(look_dark), NULL);
    GtkDropTarget *dt = gtk_drop_target_new(GDK_TYPE_FILE_LIST, GDK_ACTION_COPY);
    gtk_event_controller_set_propagation_phase(GTK_EVENT_CONTROLLER(dt), GTK_PHASE_CAPTURE);
    g_signal_connect(dt, "drop", G_CALLBACK(comp_drop), c);
    gtk_widget_add_controller(c->win, GTK_EVENT_CONTROLLER(dt));
    GtkEventController *k = gtk_event_controller_key_new();
    gtk_event_controller_set_propagation_phase(k, GTK_PHASE_CAPTURE);
    g_signal_connect(k, "key-pressed", G_CALLBACK(comp_key), c);
    gtk_widget_add_controller(c->win, k);
    c->autosave = g_timeout_add_seconds(30, autosave_tick, c);
    return c;
}
static void comp_from(Comp *c, gint64 account) { for (guint i = 0; ACC && i < ACC->len; i++) if (((Account *)ACC->pdata[i])->id == account) gtk_drop_down_set_selected(GTK_DROP_DOWN(c->from), i); }
static void comp_show(Comp *c, const char *body, gboolean focus) { /* body: HTML with the quotation */
    int k = sign_fill(c);
    GString *o = g_string_new(NULL);
    gboolean fresh = c->kind != C_DRAFT && c->kind != C_OUTBOX;
    char *sg = k >= 0 && fresh ? sign_html(json_object_get_string_member_with_default(json_array_get_object_element(opt_list("signs"), (guint)k), "text", "")) : NULL;
    gboolean above = opt("sign-above", 1);
    if (fresh) g_string_append(o, "<div><br></div>");
    if (sg && above) g_string_append_printf(o, "<div id=\"macsig\">%s</div>", sg);
    if (fresh && *body) g_string_append(o, "<div><br></div>");
    g_string_append(o, body);
    if (sg && !above) g_string_append_printf(o, "<div><br></div><div id=\"macsig\">%s</div>", sg);
    gtk_window_present(GTK_WINDOW(c->win));
    if (c->web) {
        char *p = edit_page(o->str, c->remote, focus, is_dark(MAIN ? MAIN : c->win), c->plain);
        WK.load(c->web, p, "macmail://compose/");
        g_free(p);
        gtk_widget_grab_focus(focus ? c->web : c->to.entry);
    }
    comp_size(c);
    g_free(sg);
    g_string_free(o, TRUE);
}
static void plain_got(GObject *o, GAsyncResult *r, gpointer u) {
    Comp *c = u;
    gpointer v = WK.evaluate_finish(o, r, NULL);
    char *t = v ? WK.text_of(v) : NULL;
    if (v) g_object_unref(v);
    if (t && g_ptr_array_find(COMPS, c, NULL)) {
        char *h = mm_text_html(t), *p;
        c->plain = !c->plain;
        p = edit_page(h, c->remote, TRUE, is_dark(c->win), c->plain);
        WK.load(c->web, p, "macmail://compose/");
        if (c->plain) gtk_widget_set_visible(c->fmt, FALSE);
        g_free(h); g_free(p);
    }
    g_free(t);
}
static void plain_toggle(Comp *c) { if (c->web && c->ready) WK.evaluate(c->web, "text(document.body)", -1, NULL, NULL, NULL, plain_got, c); }
static gboolean is_me(const char *addr) { for (guint j = 0; ACC && j < ACC->len; j++) if (!g_ascii_strcasecmp(((Account *)ACC->pdata[j])->email, addr)) return TRUE; return FALSE; }
/* The letter as a quotation */
static char *quoted(gint64 id, gboolean forward, const char *selected) {
    GString *o = g_string_new(NULL);
    sqlite3_stmt *q = db_q("SELECT fname, faddr, date, subject, tos, ccs FROM msgs WHERE id=?", "i", id);
    MmMsg *m = msg_load(id);
    gboolean html;
    char *in = selected && *selected ? mm_text_html(selected) : m ? letter_inner(id, m, &html) : g_strdup("");
    if (sqlite3_step(q) == SQLITE_ROW) {
        char *n = g_markup_escape_text(*col(q, 0) ? col(q, 0) : col(q, 1), -1), *a = g_markup_escape_text(col(q, 1), -1), *d = when_text(sqlite3_column_int64(q, 2), 2), *s = g_markup_escape_text(col(q, 3), -1), *t = g_markup_escape_text(col(q, 4), -1), *cc = g_markup_escape_text(col(q, 5), -1);
        if (forward) {
            g_string_append_printf(o, "<div class=\"fwd\">%s<br><br><blockquote type=\"cite\"><div><b>%s</b> %s &lt;%s&gt;<br><b>%s</b> %s<br><b>%s</b> %s<br><b>%s</b> %s", MT("Begin forwarded message:", "Начало пересылаемого письма:", "Початок пересланого листа:"), MT("From:", "От:", "Від:"), n, a, MT("Subject:", "Тема:", "Тема:"), s, MT("Date:", "Дата:", "Дата:"), d, MT("To:", "Кому:", "Кому:"), t);
            if (*cc) g_string_append_printf(o, "<br><b>%s</b> %s", MT("Cc:", "Копия:", "Копія:"), cc);
            g_string_append_printf(o, "</div><br>%s</blockquote></div>", in);
        } else {
            char *w = g_strdup_printf("%s &lt;%s&gt;", n, a);
            g_string_append(o, "<div>");
            g_string_append_printf(o, MT("On %s, %s wrote:", "%s %s пишет:", "%s %s пише:"), d, w);
            g_string_append_printf(o, "</div><br><blockquote type=\"cite\">%s</blockquote>", in);
            g_free(w);
        }
        g_free(n); g_free(a); g_free(d); g_free(s); g_free(t); g_free(cc);
    }
    sqlite3_finalize(q);
    g_free(in); mm_free(m);
    return g_string_free(o, FALSE);
}
static void subject_with(Comp *c, const char *s, const char *pre) {
    const char *t = s;
    if (!strcmp(pre, "Re: ")) while (!g_ascii_strncasecmp(t, "re:", 3)) { t += 3; while (*t == ' ') t++; }
    else if (!g_ascii_strncasecmp(t, "fwd:", 4)) { t += 4; while (*t == ' ') t++; }
    char *r = g_strconcat(pre, t, NULL);
    gtk_editable_set_text(GTK_EDITABLE(c->subject), r);
    g_free(r);
}
static void title_follow(GtkEditable *e, gpointer u) { const char *t = gtk_editable_get_text(e); gtk_window_set_title(GTK_WINDOW(u), *t ? t : MT("New Message", "Новое письмо", "Новий лист")); }
static void comp_open(CompKind kind, gint64 id, const char *selected) {
    Comp *c = comp_window(kind);
    char *body = NULL;
    g_signal_connect(c->subject, "changed", G_CALLBACK(title_follow), c->win);
    if (kind != C_OUTBOX && id) comp_from(c, db_int("SELECT account FROM msgs WHERE id=?", "i", id));
    else if (opt("default-account", 0)) comp_from(c, opt("default-account", 0));
    if (kind == C_REPLY || kind == C_REPLYALL || kind == C_FORWARD || kind == C_REDIRECT || kind == C_DRAFT) {
        sqlite3_stmt *q = db_q("SELECT fname, faddr, tos, ccs, bcc, reply, subject, msgid, refs FROM msgs WHERE id=?", "i", id);
        if (sqlite3_step(q) == SQLITE_ROW) {
            gboolean mine = is_me(col(q, 1));
            if (kind == C_REPLY || kind == C_REPLYALL) {
                if (mine) field_list(&c->to, col(q, 2));
                else if (*col(q, 5)) field_list(&c->to, col(q, 5));
                else field_add(&c->to, col(q, 0), col(q, 1));
                if (kind == C_REPLYALL) {
                    for (int k = mine ? 3 : 2; k < 4; k++) {
                        GPtrArray *l = mm_addrs(col(q, k));
                        for (guint i = 0; i < l->len; i++) { MmAddr *a = l->pdata[i]; if (!is_me(a->addr) && g_ascii_strcasecmp(a->addr, col(q, 1))) field_add(&c->cc, a->name, a->addr); }
                        g_ptr_array_unref(l);
                    }
                    if (c->cc.chips->len) gtk_widget_set_visible(c->cc.row, TRUE);
                }
                subject_with(c, col(q, 6), "Re: ");
                c->irt = g_strdup(col(q, 7));
                c->refs = g_strjoin(*col(q, 8) ? " " : "", col(q, 8), col(q, 7), NULL);
                if (opt("quote", 1)) body = quoted(id, FALSE, selected);
            } else if (kind == C_FORWARD) {
                subject_with(c, col(q, 6), "Fwd: ");
                body = quoted(id, TRUE, NULL);
            } else gtk_editable_set_text(GTK_EDITABLE(c->subject), col(q, 6));
            if (kind == C_DRAFT) {
                field_list(&c->to, col(q, 2)); field_list(&c->cc, col(q, 3)); field_list(&c->bcc, col(q, 4)); field_list(&c->reply, col(q, 5));
                if (*col(q, 8)) { c->refs = g_strdup(col(q, 8)); char *s = strrchr(c->refs, ' '); c->irt = g_strdup(s ? s + 1 : c->refs); }
                c->draft = id;
            } else c->src = id;
        }
        sqlite3_finalize(q);
    }
    if (kind == C_OUTBOX) { /* back from the outbox: what was sent or put off */
        char *f = db_text("SELECT file FROM outbox WHERE id=?", "i", id), *raw = NULL, *rc = db_text("SELECT rcpt FROM outbox WHERE id=?", "i", id);
        gsize n;
        comp_from(c, db_int("SELECT account FROM outbox WHERE id=?", "i", id));
        c->src = db_int("SELECT reply_id FROM outbox WHERE id=?", "i", id);
        if (f && g_file_get_contents(f, &raw, &n, NULL)) { /* it becomes a draft, so nothing can be lost */
            Account *a = comp_account(c);
            gint64 box = box_need(a->id, "drafts"), d = msg_add(a->id, box, 0, raw, n, now_s(), (gint64)n, MF_SEEN | MF_DRAFT, 0, FALSE, FALSE);
            c->draft = d = d < 0 ? -d : d;
            msg_body(d, raw, n);
            char *to = db_text("SELECT tos FROM msgs WHERE id=?", "i", d), *cc = db_text("SELECT ccs FROM msgs WHERE id=?", "i", d), *s = db_text("SELECT subject FROM msgs WHERE id=?", "i", d), *rt = db_text("SELECT reply FROM msgs WHERE id=?", "i", d), *rf = db_text("SELECT refs FROM msgs WHERE id=?", "i", d);
            field_list(&c->to, to); field_list(&c->cc, cc); field_list(&c->reply, rt);
            char **l = g_strsplit(rc, "\n", -1);
            for (int i = 0; l[i]; i++) { /* those who are only in the envelope were hidden */
                gboolean seen = FALSE;
                Field *fs[] = {&c->to, &c->cc};
                for (int k = 0; k < 2; k++) for (guint j = 0; j < fs[k]->chips->len; j++) if (!g_ascii_strcasecmp(g_object_get_data(fs[k]->chips->pdata[j], "addr"), l[i])) seen = TRUE;
                if (!seen) field_add(&c->bcc, "", l[i]);
            }
            gtk_editable_set_text(GTK_EDITABLE(c->subject), s);
            if (rf && *rf) { c->refs = g_strdup(rf); char *x = strrchr(rf, ' '); c->irt = g_strdup(x ? x + 1 : rf); }
            g_strfreev(l); g_free(to); g_free(cc); g_free(s); g_free(rt); g_free(rf);
            db_run("DELETE FROM outbox WHERE id=?", "i", id);
            g_unlink(f);
            id = d;
        }
        g_free(f); g_free(raw); g_free(rc);
    }
    if ((kind == C_DRAFT || kind == C_OUTBOX) && c->draft) {
        MmMsg *m = msg_load(c->draft);
        gboolean html = FALSE;
        GString *o = g_string_new(NULL);
        if (m) { char *in = letter_inner(c->draft, m, &html); g_string_append(o, in); g_free(in); }
        letter_files(c, c->draft, o);
        /* its pictures are taken into the page: the draft itself will be replaced */
        for (guint i = 0; m && i < m->all->len; i++) {
            MmPart *p = m->all->pdata[i];
            char *u = g_strdup_printf("macmail://part/%ld/%d\"", (long)c->draft, p->idx), *at = strstr(o->str, u);
            if (at) {
                GBytes *b = mm_data(p);
                gsize n;
                const guchar *d = g_bytes_get_data(b, &n);
                char *e = g_base64_encode(d, n), *s = g_strdup_printf("data:%s;base64,%s\"", p->type, e);
                g_string_replace(o, u, s, 0);
                g_free(e); g_free(s); g_bytes_unref(b);
            }
            g_free(u);
        }
        mm_free(m);
        body = g_string_free(o, FALSE);
    }
    if (c->bcc.chips->len) gtk_widget_set_visible(c->bcc.row, TRUE);
    if (c->reply.chips->len) gtk_widget_set_visible(c->reply.row, TRUE);
    if (c->cc.chips->len) gtk_widget_set_visible(c->cc.row, TRUE);
    if ((kind == C_NEW || kind == C_REPLY || kind == C_REPLYALL || kind == C_FORWARD) && opt("copy-me", 0) && comp_account(c)) field_add(opt("copy-me", 0) == 1 ? &c->cc : &c->bcc, "", comp_account(c)->email);
    c->plain = opt("plain", 0) && kind != C_DRAFT && kind != C_OUTBOX;
    if (kind == C_FORWARD && opt("forward-files", 1)) { GString *o = g_string_new(body); letter_files(c, id, o); g_free(body); body = g_string_free(o, FALSE); }
    if (kind == C_REDIRECT) {
        MmMsg *m = msg_load(id);
        gboolean html;
        body = m ? letter_inner(id, m, &html) : NULL;
        mm_free(m);
        gtk_widget_set_sensitive(c->subject, FALSE);
        gtk_widget_set_visible(c->fmt, FALSE);
        c->ready = TRUE;
    }
    comp_show(c, body ? body : "", kind == C_REPLY || kind == C_REPLYALL || kind == C_DRAFT || kind == C_OUTBOX);
    c->dirty = FALSE;
    g_free(body);
}
/* mailto:a@b?subject=…&cc=…&body=… Nothing is sent and no file is taken: a page may have written this */
static void comp_mailto(const char *uri) {
    Comp *c = comp_window(C_NEW);
    char *u = g_strdup(uri + (g_str_has_prefix(uri, "mailto:") ? 7 : 0)), *q = strchr(u, '?'), *body = NULL, *to;
    g_signal_connect(c->subject, "changed", G_CALLBACK(title_follow), c->win);
    if (opt("default-account", 0)) comp_from(c, opt("default-account", 0));
    if (q) *q++ = 0;
    if ((to = g_uri_unescape_string(u, NULL))) field_list(&c->to, to);
    g_free(to);
    char **l = g_strsplit(q ? q : "", "&", 50);
    for (int i = 0; l[i]; i++) {
        char *e = strchr(l[i], '='), *v = e ? g_uri_unescape_string(e + 1, NULL) : NULL;
        if (!v) continue;
        *e = 0;
        if (!g_ascii_strcasecmp(l[i], "subject")) gtk_editable_set_text(GTK_EDITABLE(c->subject), v);
        else if (!g_ascii_strcasecmp(l[i], "to")) field_list(&c->to, v);
        else if (!g_ascii_strcasecmp(l[i], "cc")) { field_list(&c->cc, v); gtk_widget_set_visible(c->cc.row, TRUE); }
        else if (!g_ascii_strcasecmp(l[i], "bcc")) { field_list(&c->bcc, v); gtk_widget_set_visible(c->bcc.row, TRUE); }
        else if (!g_ascii_strcasecmp(l[i], "body") && !body) body = mm_text_html(v);
        g_free(v);
    }
    comp_show(c, body ? body : "", c->to.chips->len > 0);
    g_strfreev(l); g_free(u); g_free(body);
}
#endif
