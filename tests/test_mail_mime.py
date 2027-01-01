#!/usr/bin/env python3
"""Reading and writing of messages: src/mac_mail_mime.h against Python's email, and against damaged messages."""
import email, email.policy, os, pathlib, random, subprocess, tempfile, unittest
from email.message import EmailMessage

ROOT = pathlib.Path(__file__).resolve().parent.parent
PROG = r'''
#include "mac_mail_mime.h"
int main(int c, char **v) {
    char *r; gsize n;
    if (!g_file_get_contents(v[1], &r, &n, NULL)) return 2;
    MmMsg *m = mm_parse(r, n);
    char *s = mm_text_header(m->raw, m->head, "Subject"), *f = mm_header(m->raw, m->head, "From"), *d = mm_header(m->raw, m->head, "Date"), *to = mm_header(m->raw, m->head, "To");
    GPtrArray *a = mm_addrs(f), *t = mm_addrs(to);
    MmAddr *x = a->len ? a->pdata[0] : NULL;
    printf("%s|%s|%s|%ld|%u\n", s, x ? x->name : "", x ? x->addr : "", (long)mm_date(d), t->len);
    char *p = mm_plain(m), *q = mm_preview(p), *h = mm_text_html(p);
    printf("%s\n", q);
    for (guint i = 0; i < m->all->len; i++) {
        MmPart *k = m->all->pdata[i]; GBytes *b = mm_data(k);
        printf("%s|%s|%zu|%d\n", k->type, k->name ? k->name : "", g_bytes_get_size(b), mm_is_file(k));
        g_bytes_unref(b);
    }
    g_free(p); g_free(q); g_free(h); g_free(s); g_free(f); g_free(d); g_free(to); g_free(r);
    g_ptr_array_unref(a); g_ptr_array_unref(t); mm_free(m);
    if (c > 2) {
        GPtrArray *fs = g_ptr_array_new_with_free_func(mm_file_free);
        MmFile *F = g_new0(MmFile, 1), *G = g_new0(MmFile, 1);
        F->name = g_strdup("Звіт за рік.pdf"); F->type = g_strdup("application/pdf"); F->data = g_bytes_new("%PDF-1", 6); g_ptr_array_add(fs, F);
        G->name = g_strdup("a.png"); G->type = g_strdup("image/png"); G->cid = g_strdup("c1@x"); G->data = g_bytes_new("png", 3); g_ptr_array_add(fs, G);
        MmDraft D = {.from_name = "Андрій Ш.", .from = "a@b.ua", .to = "\"Петренко, Іван\" <i@p.ua>, z@z.z", .bcc = "hidden@x.y", .subject = "Довга тема листа\r\nBcc: evil@x.y, яку треба поділити на кілька закодованих слів", .text = "Привіт\nсвіт", .html = "<b>Привіт</b><img src=\"cid:c1@x\">", .files = fs, .refs = "1@a 2@b", .in_reply_to = "2@b"};
        char *e = mm_build(&D, FALSE);
        g_file_set_contents(v[2], e, -1, NULL);
        g_free(e); g_ptr_array_unref(fs);
    }
    return 0;
}
'''

class Mime(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.d = pathlib.Path(cls.tmp.name)
        (cls.d / 'p.c').write_text(PROG)
        flags = subprocess.check_output(['pkg-config', '--cflags', '--libs', 'gio-2.0'], text=True).split()
        subprocess.check_call(['gcc', '-w', '-g', '-O1', '-fsanitize=undefined', '-fsanitize-trap=all', '-fstack-protector-all', '-D_FORTIFY_SOURCE=3', '-I', str(ROOT / 'src'), str(cls.d / 'p.c'), '-o', str(cls.d / 'p')] + flags)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def run_on(self, data, *more):
        (self.d / 'm').write_bytes(data)
        return subprocess.run([self.d / 'p', self.d / 'm', *more], capture_output=True, text=True, errors='replace',
                              env=dict(os.environ, MALLOC_PERTURB_='165', G_SLICE='always-malloc'))

    def sample(self):
        m = EmailMessage()
        m['From'] = '"Кравець, Олена" <olena@ukr.net>'
        m['To'] = 'a@b.c, Б Б <d@e.f>'
        m['Subject'] = 'Рахунок № 15 за грудень — будь ласка, перевірте всі рядки уважно 👋'
        m['Date'] = 'Thu, 31 Dec 2026 10:05:00 +0200'
        m.set_content('Привіт!\n> цитата\nЯк справи?')
        m.add_alternative('<html><head><style>x{}</style></head><body><p>Привіт!</p>Як&nbsp;справи&#63;</body></html>', subtype='html')
        m.add_attachment(b'x' * 5000, maintype='application', subtype='pdf', filename='Рахунок грудень.pdf')
        return m.as_bytes()

    def test_read(self):
        r = self.run_on(self.sample())
        l = r.stdout.split('\n')
        self.assertEqual(r.stderr, '')
        self.assertEqual(l[0], 'Рахунок № 15 за грудень — будь ласка, перевірте всі рядки уважно 👋|Кравець, Олена|olena@ukr.net|1798704300|2')
        self.assertEqual(l[1], 'Привіт! Як справи?')
        self.assertEqual(l[4], 'application/pdf|Рахунок грудень.pdf|5000|1')

    def test_old_charsets(self):
        r = self.run_on(b'Subject: =?koi8-r?B?8NLJ18XU?=\r\nFrom: =?windows-1251?Q?=CF=F0=E8?=\r\n =?windows-1251?Q?=E2=E5=F2?= <x@y.ru>\r\nDate: 1 Jan 27 00:10 GMT\r\n'
                        b'Content-Type: text/plain; charset=windows-1251\r\nContent-Transfer-Encoding: 8bit\r\n\r\n' + 'Тест'.encode('cp1251'))
        self.assertEqual(r.stdout.split('\n')[:2], ['Привет|Привет|x@y.ru|1798762200|0', 'Тест'])

    def test_write(self):
        self.run_on(self.sample(), self.d / 'o')
        o = email.message_from_bytes((self.d / 'o').read_bytes(), policy=email.policy.default)
        self.assertEqual([p.get_filename() for p in o.walk() if p.get_filename()], ['a.png', 'Звіт за рік.pdf'])
        self.assertEqual(o['To'].addresses[0].display_name, 'Петренко, Іван')
        self.assertEqual(o['From'].addresses[0].display_name, 'Андрій Ш.')
        self.assertTrue(o['Subject'].startswith('Довга тема листа') and o['Subject'].endswith('закодованих слів'))
        self.assertIsNone(o['Bcc'])
        self.assertEqual(o.get_body(('plain',)).get_content().replace('\r', ''), 'Привіт\nсвіт')

    def test_damaged(self):
        random.seed(1)
        base = self.sample()
        for i in range(250):
            b = bytearray(base[:2500])
            for _ in range(random.randint(1, 40)):
                b[random.randrange(len(b))] = random.choice(b'"<>(=?;:\r\n\x00\xff-%*\'')
            r = self.run_on(bytes(b[:random.randint(1, len(b))]))
            self.assertEqual((r.returncode, r.stderr), (0, ''), i)

if __name__ == '__main__':
    unittest.main()
