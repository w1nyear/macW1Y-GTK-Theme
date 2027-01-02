#!/usr/bin/env python3
"""Mail against a server of its own: src/mac_mail_net.h and src/mac_mail_store.h."""
import os, pathlib, sqlite3, subprocess, sys, tempfile, time, unittest
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import mail_server as srv

ROOT = pathlib.Path(__file__).resolve().parent.parent
PROG = r'''
#include "mac_mail_net.h"
static GMainLoop *loop; static Account *A;
static void ev(const Event *e) { static const char *N[] = {"LIST", "BOXES", "BODY", "STATE", "NEW", "SENT", "SEARCHED"}; printf("%s %ld %s\n", N[e->kind], (long)e->id, e->text ? e->text : ""); fflush(stdout); }
static gboolean in(GIOChannel *c, GIOCondition k, gpointer d) {
    char *l = NULL; (void)k; (void)d;
    if (g_io_channel_read_line(c, &l, NULL, NULL, NULL) != G_IO_STATUS_NORMAL) { g_main_loop_quit(loop); return FALSE; }
    g_strchomp(l);
    char **w = g_strsplit(l, "|", -1);
    if (!strcmp(w[0], "op")) { op_add(A->id, w[1], atol(w[2]), w[3], w[4]); job_push(A, J_STOP, 0, NULL, FALSE); }
    else if (!strcmp(w[0], "search")) job_push(A, J_SEARCH, 0, w[1], TRUE);
    else if (!strcmp(w[0], "send")) send_now(A, db_run("INSERT INTO outbox(account,file,rcpt,due) VALUES(?,?,?,0)", "iss", A->id, w[1], w[2]));
    else if (!strcmp(w[0], "sync")) job_push(A, J_SYNC, 0, NULL, FALSE);
    g_strfreev(w); g_free(l);
    return TRUE;
}
int main(int c, char **v) {
    (void)c;
    if (!db_open()) return 1;
    set_load();
    mail_event = ev;
    if (!db_int("SELECT count(*) FROM accounts", NULL)) db_run("INSERT INTO accounts(name,email,fullname,user,imap_host,imap_port,imap_sec,smtp_host,smtp_port,smtp_sec,kind,goa) VALUES('T','danny@test.local','Danny Rico','danny@test.local','127.0.0.1',?,0,'127.0.0.1',?,0,'imap','')", "ii", (gint64)atoi(v[1]), (gint64)atoi(v[2]));
    sqlite3_stmt *q = db_q("SELECT " ACCOUNT_COLS " FROM accounts", NULL);
    sqlite3_step(q); A = account_row(q); sqlite3_finalize(q);
    account_start(A);
    loop = g_main_loop_new(NULL, FALSE);
    g_io_add_watch(g_io_channel_unix_new(0), G_IO_IN | G_IO_HUP, in, NULL);
    g_main_loop_run(loop);
    return 0;
}
'''

class Net(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.d = pathlib.Path(cls.tmp.name)
        (cls.d / 'p.c').write_text(PROG)
        flags = subprocess.check_output(['pkg-config', '--cflags', '--libs', 'gio-2.0', 'gmodule-2.0', 'json-glib-1.0', 'sqlite3'], text=True).split()
        subprocess.check_call(['gcc', '-w', '-O1', '-D_FORTIFY_SOURCE=3', '-I', str(ROOT / 'src'), str(cls.d / 'p.c'), '-o', str(cls.d / 'p')] + flags)
        srv.demo()
        cls.s = srv.start()
        cls.ports = [str(x.server_address[1]) for x in cls.s]
        cls.run_()

    @classmethod
    def run_(cls, password='secret'):
        env = dict(os.environ, XDG_DATA_HOME=str(cls.d), MAC_MAIL_PASSWORD=password, MALLOC_PERTURB_='165')
        cls.out = open(cls.d / 'out', 'w+')
        cls.p = subprocess.Popen([cls.d / 'p', *cls.ports], stdin=subprocess.PIPE, stdout=cls.out, stderr=cls.out, env=env, text=True)

    @classmethod
    def tearDownClass(cls):
        cls.p.kill()
        cls.p.wait()
        for x in getattr(cls, 's', ()):
            try:
                x.shutdown()
            except Exception:
                pass
            try:
                x.server_close()
            except Exception:
                pass
        cls.out.close()
        cls.tmp.cleanup()

    def sql(self, q, *a):
        db = sqlite3.connect(self.d / 'mac-mail/mail.db', timeout=3)
        try:
            return db.execute(q, a).fetchall()
        finally:
            db.close()

    def wait(self, f, what='', secs=8):
        end = time.time() + secs
        while time.time() < end:
            try:
                r = f()
                if r:
                    return r
            except (sqlite3.Error, IndexError):
                pass
            time.sleep(.05)
        self.fail(f'{what}: timed out\n' + (self.d / 'out').read_text()[-1500:])

    def tell(self, s):
        self.p.stdin.write(s + '\n')
        self.p.stdin.flush()

    def test_1_all_arrives(self):
        n = sum(len(b.msgs) for b in srv.BOXES.values())
        self.wait(lambda: self.sql('SELECT count(*) FROM msgs WHERE body=1')[0][0] == n, 'letters')
        roles = dict(self.sql('SELECT path, role FROM boxes'))
        self.assertEqual((roles['Sent Messages'], roles['Deleted Messages'], roles['INBOX']), ('sent', 'trash', 'inbox'))
        self.assertEqual(self.sql("SELECT name FROM boxes WHERE path LIKE '&%'")[0][0], 'Спорт')

    def test_2_meaning(self):
        self.assertEqual(len(set(self.sql("SELECT thread FROM msgs WHERE subject LIKE '%Beach day'"))), 1)
        cat = dict(self.sql("SELECT faddr, cat FROM msgs"))
        self.assertEqual([cat[a] for a in ('liz@test.local', 'noreply@shop.test.local', 'notifications@hub.test.local', 'news@sale.test.local')], [0, 1, 2, 3])
        self.assertEqual(self.sql("SELECT color, att FROM msgs WHERE subject='Event Flyer'"), [(1, 1)])
        self.assertEqual(self.sql("SELECT count(*) FROM fts WHERE fts MATCH 'needle7'")[0][0], 1)

    def test_3_marks_and_moves(self):
        uid = self.sql("SELECT uid FROM msgs WHERE subject='Welcome back!'")[0][0]
        self.tell(f'op|INBOX|{uid}|+|\\Seen')
        self.wait(lambda: any(m['uid'] == uid and '\\Seen' in m['flags'] for m in srv.BOXES['INBOX'].msgs), 'mark')
        for i in (1, 2, 3):
            u = self.sql('SELECT uid FROM msgs WHERE subject=?', f'Letter number {i}')[0][0]
            self.tell(f'op|INBOX|{u}|move|Archive')
        self.wait(lambda: len(srv.BOXES['Archive'].msgs) == 3, 'move')
        self.tell('sync|')
        self.wait(lambda: self.sql("SELECT count(*) FROM msgs m JOIN boxes b ON b.id=m.box WHERE b.path='Archive'")[0][0] == 3, 'moved here')
        self.assertEqual(self.sql("SELECT count(*) FROM msgs WHERE subject LIKE 'Letter number _'")[0][0], 10)
        self.assertEqual(self.sql('SELECT count(*) FROM ops')[0][0], 0)

    def test_4_new_letter_at_once(self):
        t = time.time()
        srv.deliver('Rody <rody@test.local>', 'danny@test.local', 'Fresh one', 'Hello', flags=())
        self.wait(lambda: self.sql("SELECT 1 FROM msgs WHERE subject='Fresh one' AND body=1"), 'idle')
        self.assertLess(time.time() - t, 3)
        self.wait(lambda: 'NEW ' in (self.d / 'out').read_text(), 'news')

    def test_5_sending(self):
        f = self.d / 'l.eml'
        f.write_bytes(b'From: danny@test.local\r\nTo: x@test.local\r\nSubject: S\r\nMessage-ID: <s1@t>\r\n\r\n.dot\r\nend')
        self.tell(f'send|{f}|x@test.local')
        self.wait(lambda: srv.SENT, 'smtp')
        self.assertIn(b'\r\n.dot\r\nend', srv.SENT[-1][2])
        self.wait(lambda: any(b'<s1@t>' in m['raw'] for m in srv.BOXES['Sent Messages'].msgs), 'copy in Sent')
        f.write_text('To: refused@x.y\r\n\r\nx')
        self.tell(f'send|{f}|refused@x.y')
        self.wait(lambda: self.sql('SELECT err FROM outbox WHERE state=2')[0][0].startswith('550'), 'refusal')

    def test_6_deleted_elsewhere(self):
        with srv.LOCK:
            srv.BOXES['INBOX'].msgs = [m for m in srv.BOXES['INBOX'].msgs if b'Sunday lunch' not in m['raw']]
        self.wait(lambda: not self.sql("SELECT 1 FROM msgs WHERE subject='Sunday lunch'"), 'gone')

    def test_7_wrong_password(self):
        self.p.kill()
        self.p.wait()
        type(self).run_('no')
        self.wait(lambda: 'STATE 1 NO [AUTHENTICATIONFAILED]' in (self.d / 'out').read_text(), 'refusal')

if __name__ == '__main__':
    unittest.main()
