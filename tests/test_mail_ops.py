#!/usr/bin/env python3
"""What Mail does with letters without a server: src/mac_mail_ops.h."""
import os, pathlib, subprocess, tempfile, unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
PROG = r'''
#include "mac_mail_ops.h"
static int bad;
#define OK(x) do { if (!(x)) { printf("line %d: %s\n", __LINE__, #x); bad++; } } while (0)
static gint64 I, T, J, R, W;
static gint64 box(const char *p, const char *role) { return db_run("INSERT INTO boxes(account,path,name,role,delim) VALUES(1,?,?,?,'/')", "sss", p, p, role); }
static gint64 letter(int n, const char *from, const char *subject, const char *more) {
    char *raw = g_strdup_printf("From: %s\r\nTo: Me <me@x.y>\r\nSubject: %s\r\nMessage-ID: <%d@t>\r\nDate: Fri, 01 Jan 2027 10:00:0%d +0000\r\n%s\r\nFrom the text %d\r\n", from, subject, n, n % 10, more, n);
    char *e = strstr(raw, "\r\n\r\n");
    gint64 id = msg_add(1, I, n, raw, (gsize)(e - raw + 4), 1798797600 + n, (gint64)strlen(raw), 0, 0, FALSE, TRUE);
    msg_body(id, raw, strlen(raw));
    g_free(raw);
    return id;
}
static GArray *one(gint64 id) { GArray *a = g_array_new(FALSE, FALSE, sizeof id); g_array_append_val(a, id); return a; }
static gint64 boxof(gint64 id) { return db_int("SELECT box FROM msgs WHERE id=?", "i", id); }
static gint64 flags(gint64 id) { return db_int("SELECT flags FROM msgs WHERE id=?", "i", id); }
static void rules(const char *j) { JsonNode *n = json_from_string(j, NULL); json_object_set_member(DB.set, "rules", n); rules_build(); }
static int found(SrcKind k, gint64 id, const char *key) { Src *s = src_new(k, id, key); char *w = src_where(s), *q = g_strdup_printf("SELECT count(*) FROM msgs m JOIN boxes b ON b.id=m.box WHERE %s", w); int n = (int)db_int(q, NULL); g_free(w); g_free(q); src_free(s); return n; }
int main(int c, char **v) {
    (void)c;
    if (!db_open()) return 1;
    set_load();
    ACC = g_ptr_array_new();
    db_run("INSERT INTO accounts(name,email,user,imap_host,imap_port,imap_sec,smtp_host,smtp_port,smtp_sec,kind,goa) VALUES('T','me@x.y','me','',0,0,'',0,0,'imap','')", NULL);
    I = box("INBOX", "inbox"); T = box("Trash", "trash"); J = box("Junk", "junk"); R = box("Archive", "archive"); W = box("Work", "");
    gint64 a = letter(1, "Ann <ann@x.y>", "Hello", ""), b = letter(2, "=?utf-8?b?0J7Qu9C10LPRgdCw0L3QtNGA?= <o@x.y>", "=?utf-8?b?0J/QoNCY0JLQldCi?=", ""), d = letter(3, "Shop <shop@x.y>", "Sale 100%_off", "");
    /* moving and its undo; what the server has to be told */
    GArray *l = one(a);
    do_move(l, "trash", 0, "Delete");
    gint64 n = db_int("SELECT id FROM msgs WHERE msgid LIKE '1@t%'", NULL);
    OK(boxof(n) == T); OK(db_int("SELECT count(*) FROM ops", NULL) == 1);
    OK(do_undo() > 0);
    n = db_int("SELECT id FROM msgs WHERE msgid LIKE '1@t%'", NULL);
    OK(boxof(n) == I); a = n;
    l = one(b);
    do_mark(l, MF_FLAGGED, TRUE, 3, "Flag");
    OK(flags(b) & MF_FLAGGED); OK(db_int("SELECT color FROM msgs WHERE id=?", "i", b) == 3); OK(found(SRC_FLAG, 4, NULL) == 1); OK(found(SRC_FLAG, 1, NULL) == 0);
    do_undo(); OK(!(flags(b) & MF_FLAGGED));
    /* conditions: any case, Cyrillic too, and signs of SQL are only signs */
    rules("[{\"name\":\"r\",\"on\":true,\"all\":true,\"conds\":[{\"f\":\"subject\",\"op\":0,\"v\":\"\xd0\xbf\xd1\x80\xd0\xb8\xd0\xb2\"},{\"f\":\"from\",\"op\":0,\"v\":\"\xd0\x9e\xd0\x9b\xd0\x95\xd0\x93\"}],\"acts\":[{\"a\":\"flag\",\"v\":\"2\"},{\"a\":\"read\",\"v\":\"\"}]}]");
    rules_apply(b); rules_apply(d);
    OK(flags(b) == (MF_FLAGGED | MF_SEEN)); OK(!(flags(d) & MF_SEEN));
    rules("[{\"name\":\"r\",\"on\":true,\"all\":true,\"conds\":[{\"f\":\"subject\",\"op\":0,\"v\":\"100%_o\"}],\"acts\":[{\"a\":\"move\",\"v\":\"5\"}],\"stop\":true},{\"name\":\"q\",\"on\":true,\"all\":true,\"conds\":[{\"f\":\"every\",\"op\":0,\"v\":\"\"}],\"acts\":[{\"a\":\"read\",\"v\":\"\"}]}]");
    rules_apply(d);
    d = db_int("SELECT id FROM msgs WHERE msgid LIKE '3@t%'", NULL);
    OK(boxof(d) == W); OK(!(flags(d) & MF_SEEN));
    rules_apply(a);
    a = db_int("SELECT id FROM msgs WHERE msgid LIKE '1@t%'", NULL);
    OK(boxof(a) == I); OK(flags(a) & MF_SEEN);
    rules("[{\"name\":\"x\",\"on\":true,\"all\":false,\"conds\":[{\"f\":\"from\",\"op\":0,\"v\":\"') OR 1=1 --\"}],\"acts\":[{\"a\":\"trash\",\"v\":\"\"}]}]");
    rules_apply(a); OK(boxof(a) == I);
    rules("[]");
    /* reminders */
    db_run("UPDATE msgs SET remind=? WHERE id=?", "ii", now_s() + 500, a);
    GArray *due = g_array_new(FALSE, FALSE, sizeof(gint64));
    OK(!reminders_due(due)); OK(found(SRC_REMIND, 0, NULL) == 1);
    db_run("UPDATE msgs SET remind=? WHERE id=?", "ii", now_s() - 5, a);
    OK(reminders_due(due)); OK(due->len == 1); g_array_set_size(due, 0); OK(!reminders_due(due)); OK(tomorrow8() > now_s());
    /* a mailbox in a file and back: the line "From " in the text stays */
    int had = (int)db_int("SELECT count(*) FROM msgs WHERE box=?", "i", I);
    OK(mbox_write(I, v[1]) == had);
    OK(mail_import(R, v[1]) == had);
    OK(db_int("SELECT count(*) FROM msgs WHERE box=?", "i", R) == had);
    gint64 r = db_int("SELECT id FROM msgs WHERE box=? AND msgid LIKE '1@t%'", "i", R);
    MmMsg *m = msg_load(r);
    OK(m && strstr(m->raw, "\nFrom the text 1"));
    OK(m && !strstr(m->raw, ">From the text"));
    mm_free(m);
    /* junk, for good */
    l = one(a); junk_mark(a, TRUE); do_move(l, "junk", 0, "Junk");
    OK(found(SRC_JUNK, 0, NULL) == 1); OK(db_int("SELECT 1 FROM junkers WHERE addr='ann@x.y'", NULL));
    a = db_int("SELECT id FROM msgs WHERE box=?", "i", J);
    char *f = msg_file(a); OK(g_file_test(f, G_FILE_TEST_EXISTS));
    erase_one(a); OK(!g_file_test(f, G_FILE_TEST_EXISTS)); OK(!db_int("SELECT 1 FROM msgs WHERE id=?", "i", a));
    printf("bad %d\n", bad);
    return bad != 0;
}
'''

class Ops(unittest.TestCase):
    def test_all(self):
        with tempfile.TemporaryDirectory() as t:
            d = pathlib.Path(t)
            (d / 'p.c').write_text(PROG)
            flags = subprocess.check_output(['pkg-config', '--cflags', '--libs', 'gio-2.0', 'gmodule-2.0', 'json-glib-1.0', 'sqlite3'], text=True).split()
            subprocess.check_call(['gcc', '-w', '-O1', '-D_FORTIFY_SOURCE=3', '-I', str(ROOT / 'src'), str(d / 'p.c'), '-o', str(d / 'p')] + flags + ['-lm'])
            r = subprocess.run([str(d / 'p'), str(d / 'x.mbox')], env={**os.environ, 'XDG_DATA_HOME': t, 'G_DEBUG': 'fatal-criticals'}, capture_output=True, text=True, timeout=30)
            self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

if __name__ == '__main__':
    unittest.main()
