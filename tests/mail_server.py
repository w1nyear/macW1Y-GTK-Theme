#!/usr/bin/env python3
"""A small IMAP and SMTP server on 127.0.0.1 for the tests of Mail. Nothing leaves the computer.
mail_server.py IMAP_PORT SMTP_PORT [demo]   user: danny@test.local, password: secret"""
import base64, datetime, email.utils, re, socketserver, struct, sys, threading, time, zlib
from email.message import EmailMessage

LOCK = threading.RLock()
USER, PASS = 'danny@test.local', 'secret'

class Box:
    def __init__(self, role=''):
        self.role, self.msgs, self.next, self.validity = role, [], 1, int(time.time()) % 100000 + 1
    def add(self, raw, flags=(), when=None):
        raw = re.sub(rb'(?<!\r)\n', b'\r\n', raw)
        self.msgs.append({'uid': self.next, 'raw': raw, 'flags': set(flags), 'when': when or time.time()})
        self.next += 1
        return self.next - 1

BOXES = {'INBOX': Box(), 'Drafts': Box('\\Drafts'), 'Sent Messages': Box('\\Sent'), 'Junk': Box('\\Junk'), 'Deleted Messages': Box('\\Trash'), 'Archive': Box('\\Archive'), 'Family': Box(), 'Work': Box(), '&BCEEPwQ+BEAEQg-': Box()}
SENT, LOG = [], []

def deliver(frm, to, subject, text, days=0.0, box='INBOX', flags=('\\Seen',), html=None, files=(), **head):
    m = EmailMessage()
    m['From'], m['To'], m['Subject'] = frm, to, subject
    when = time.time() - days * 86400
    m['Date'] = email.utils.formatdate(when, localtime=True)
    m['Message-ID'] = head.pop('mid', None) or email.utils.make_msgid(domain='test.local')
    for k, v in head.items():
        m[k.replace('_', '-')] = v
    m.set_content(text)
    if html:
        m.add_alternative(html, subtype='html')
    for name, kind, data, cid in files:
        a, b = kind.split('/')
        if cid:
            m.get_payload()[-1].add_related(data, a, b, cid=f'<{cid}>', filename=name, disposition='inline')
        else:
            m.add_attachment(data, maintype=a, subtype=b, filename=name)
    with LOCK:
        BOXES[box].add(m.as_bytes(), flags, when)
    return m['Message-ID']

def png(w, h, f):
    rows = b''.join(b'\0' + b''.join(bytes(f(x / w, y / h)) for x in range(w)) for y in range(h))
    chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d))
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(rows)) + chunk(b'IEND', b'')

def demo():
    me = 'Danny Rico <danny@test.local>'
    sky = png(568, 330, lambda x, y: (int(90 + 150 * y), int(150 + 60 * y), int(235 - 120 * y)) if y < .6 + .08 * ((x * 7) % 1) else (int(40 + 60 * x), int(90 + 40 * x), 50))
    deliver('Orkun Kucuksevim <orkun@test.local>', me, 'Hiking trail discovery', 'I found this new trail that our hikers’ group can try. Could we meet at the eastern end at 2:30 on Saturday, September 5th? I can bring snacks.', 7, files=[('trail.png', 'image/png', sky, None)])
    deliver('Nisha Kumar <nisha@test.local>', me, 'Sunday lunch', 'Hey Danny,\n\nDo you and Rigo want to come to lunch on Sunday to meet my dad? If you two join, there will be 6 of us total. Would be a fun group. Even if you can just drop by for a little while, everyone would ❤️ to see you.\n\n:) Nisha', 6)
    deliver('Rigo Rangel <rigo@test.local>', me + ', Anthony Wu <anthony@test.local>', 'Event Flyer', 'Hi Danny! Thanks again for offering to lead our quarterly Community Skill Swap event. Ever since we started the series, people have been asking for a coding presentation.', 5, flags=('\\Seen', '\\Flagged', '$MailFlagBit0'), files=[('flyer.pdf', 'application/pdf', b'%PDF-1.4\n' + b'0' * 48000, None)])
    a = deliver('Jenny Court <jenny@test.local>', me, 'Beach day', 'Beach Day 🏖 Chill vibes 🥎 Beach games 🍪 Delicious snacks 🌅 Excellent sunset viewing\n\nWho’s coming? P.S. Can you guess the photo location?', 4)
    b = deliver(me, 'Jenny Court <jenny@test.local>', 'Re: Beach day', 'Count me in!\n\n> Who’s coming?', 3.9, 'Sent Messages', In_Reply_To=a, References=a)
    deliver('Jenny Court <jenny@test.local>', me, 'Re: Beach day', 'Great, see you at ten.\n\n> Count me in!\n>\n>> Who’s coming?', 3.5, In_Reply_To=b, References=a + ' ' + b)
    deliver('Rozetka <noreply@shop.test.local>', me, 'Ваше замовлення № 81234 відправлено', 'Посилка вже в дорозі. Доставка завтра.', 2, List_Id='<shop>')
    deliver('Magic Shop <news@sale.test.local>', me, 'Знижки до 50 % лише сьогодні', 'Розпродаж!', 1.5, flags=(), html='<table width="600" style="background:#fff3e0"><tr><td><h1 style="color:#e65100">−50 %</h1><p>Лише сьогодні</p><img src="https://tracker.invalid/p.gif" width="1" height="1"><script>document.title="owned"</script><a href="https://example.com/sale">До магазину</a></td></tr></table>', List_Unsubscribe='<https://sale.test.local/u>, <mailto:u@sale.test.local>')
    deliver('Code Hub <notifications@hub.test.local>', me, 'New comment in macW1Y', 'Someone left a comment.', 1.2, flags=(), List_Id='<hub>')
    deliver('Magico Martinez <magico@test.local>', me, 'Today’s epic views', 'Hi again Danny,\n\nReporting back on another breathtaking day in the mountains. Wide open skies, a gentle breeze, and a feeling of adventure.', .16)
    deliver('Liz Dizon <liz@test.local>', me, 'Growing up too fast!', 'Hi Danny,\n\nAs you can see, K really got a kick out of the bubbles!', .1,
            html='<div style="font-family:Helvetica;font-size:12px"><p>Hi Danny,</p><p>As you can see, K really got a kick out of the bubbles!</p><p>Can you believe how tall she is? I give her another year or two before I’ll be the shortest one in the family, ha ha!</p><p>Thanks again!<br>:) liz</p><p><img src="cid:sky1" width="568"></p></div>', files=[('IMG_0148.png', 'image/png', sky, 'sky1')])
    deliver('Anthony Wu <anthony@test.local>', me, 'Welcome back!', 'Hi Danny,\n\nHope you had the best time with your family on your trip. Can’t wait to hear about it. While you were gone, we took the lead on the new project.', .05, flags=())
    for i in range(40):
        deliver(f'Friend {i} <friend{i}@test.local>', me, f'Letter number {i}', f'This is the text of letter {i}.\nIt has a needle{i} in it.', 20 + i)
    deliver('Family <mum@test.local>', me, 'Photos', 'From the last weekend', 9, 'Family')

def quote(s):
    return '"' + s.replace('\\', '\\\\').replace('"', '\\"') + '"'

class Imap(socketserver.StreamRequestHandler):
    def out(self, s):
        self.wfile.write((s if isinstance(s, bytes) else s.encode()) + b'\r\n')
        self.wfile.flush()

    def command(self):
        """A line with its literals put in place as quoted strings"""
        parts, line = [], self.rfile.readline()
        if not line:
            return None
        while True:
            line = line.rstrip(b'\r\n')
            m = re.search(rb'\{(\d+)\}$', line)
            if not m:
                return b''.join(parts) + line, self.lits
            parts.append(line[:m.start()] + b'\x00%d\x00' % len(self.lits))
            self.out('+ go on')
            self.lits.append(self.rfile.read(int(m[1])))
            line = self.rfile.readline()

    def uids(self, s, box):
        top = max([m['uid'] for m in box.msgs] or [0])
        r = set()
        for p in s.split(','):
            a, _, b = p.partition(':')
            a, b = (top if v == '*' else int(v) for v in (a, b or a))
            r |= set(range(min(a, b), max(a, b) + 1))
        return [m for m in box.msgs if m['uid'] in r]

    def fetch(self, m, what, box):
        o = [b'UID %d' % m['uid']]
        if 'FLAGS' in what:
            o.append(b'FLAGS (' + ' '.join(sorted(m['flags'])).encode() + b')')
        if 'INTERNALDATE' in what:
            o.append(b'INTERNALDATE "' + datetime.datetime.fromtimestamp(m['when'], datetime.timezone.utc).strftime('%d-%b-%Y %H:%M:%S +0000').encode() + b'"')
        if 'RFC822.SIZE' in what:
            o.append(b'RFC822.SIZE %d' % len(m['raw']))
        if 'HEADER.FIELDS' in what:
            names = [x.lower() for x in re.search(r'\((?:[^()]*)\)\]', what)[0].strip('()]').split()]
            head = m['raw'].split(b'\r\n\r\n')[0]
            keep = [x for x in re.split(rb'\r\n(?![ \t])', head) if x.split(b':')[0].decode().lower() in names]
            d = b'\r\n'.join(keep) + b'\r\n\r\n'
            o.append(b'BODY[HEADER.FIELDS (' + ' '.join(names).upper().encode() + b')] {%d}\r\n' % len(d) + d)
        elif 'BODY.PEEK[]' in what:
            o.append(b'BODY[] {%d}\r\n' % len(m['raw']) + m['raw'])
        self.out(b'* %d FETCH (' % (box.msgs.index(m) + 1) + b' '.join(o) + b')')

    def handle(self):
        self.lits, ok, box, known = [], False, None, 0
        self.out('* OK [CAPABILITY IMAP4rev1] test')
        while True:
            self.lits = []
            got = self.command()
            if not got:
                return
            line = got[0].decode('utf-8', 'replace')
            tag, _, rest = line.partition(' ')
            word = rest.split(' ')[0].upper()
            args = [self.lits[int(b)] .decode('utf-8', 'replace') if b else (q.replace('\\"', '"').replace('\\\\', '\\') if a else c) for a, q, b, c in re.findall(r'("((?:[^"\\]|\\.)*)"|\x00(\d+)\x00|([^ ]+))', rest)] if False else \
                   [(self.lits[int(x[2])].decode('utf-8', 'replace') if x[2] else x[3] if x[3] else re.sub(r'\\(.)', r'\1', x[1])) for x in re.findall(r'("((?:[^"\\]|\\.)*)"|\x00(\d+)\x00|([^ ]+))', rest)]
            LOG.append(rest if word != 'LOGIN' else word)
            with LOCK:
                if word == 'CAPABILITY':
                    self.out('* CAPABILITY IMAP4rev1 IDLE MOVE UIDPLUS SPECIAL-USE')
                elif word == 'LOGIN':
                    ok = args[1:3] == [USER, PASS]
                    if not ok:
                        self.out(f'{tag} NO [AUTHENTICATIONFAILED] wrong password')
                        continue
                elif not ok:
                    self.out(f'{tag} NO sign in first')
                    continue
                elif word == 'LIST':
                    for n, b in BOXES.items():
                        self.out(f'* LIST (\\HasNoChildren {b.role}) "/" {quote(n)}'.replace(' )', ')'))
                elif word == 'STATUS':
                    b = BOXES[args[1]]
                    self.out(f'* STATUS {quote(args[1])} (UIDVALIDITY {b.validity} UIDNEXT {b.next} MESSAGES {len(b.msgs)} UNSEEN {sum("\\Seen" not in m["flags"] for m in b.msgs)})')
                elif word == 'SELECT':
                    if args[1] not in BOXES:
                        self.out(f'{tag} NO no such mailbox')
                        continue
                    box = BOXES[args[1]]
                    known = len(box.msgs)
                    self.out(f'* {len(box.msgs)} EXISTS')
                    self.out(f'* OK [UIDVALIDITY {box.validity}] ok')
                    self.out(f'* OK [UIDNEXT {box.next}] ok')
                elif word == 'UID':
                    sub = args[1].upper()
                    if sub == 'FETCH':
                        for m in self.uids(args[2], box):
                            self.fetch(m, rest.upper(), box)
                    elif sub == 'SEARCH':
                        r = box.msgs if 'ALL' in args[2:] else [m for m in box.msgs if args[-1].lower().encode() in m['raw'].lower()]
                        self.out('* SEARCH ' + ' '.join(str(m['uid']) for m in r))
                    elif sub == 'STORE':
                        fl = set(re.search(r'\((.*)\)', rest)[1].split())
                        for m in self.uids(args[2], box):
                            m['flags'] = m['flags'] | fl if args[3][0] == '+' else m['flags'] - fl
                    elif sub in ('MOVE', 'COPY'):
                        for m in self.uids(args[2], box):
                            BOXES[args[3]].add(m['raw'], m['flags'], m['when'])
                            if sub == 'MOVE':
                                box.msgs.remove(m)
                    elif sub == 'EXPUNGE':
                        for m in self.uids(args[2], box):
                            if '\\Deleted' in m['flags']:
                                box.msgs.remove(m)
                elif word == 'APPEND':
                    fl = re.search(r'\(([^)]*)\)', rest)[1].split()
                    BOXES[args[1]].add(self.lits[-1], fl)
                elif word == 'CREATE':
                    BOXES[args[1]] = Box()
                elif word == 'DELETE':
                    BOXES.pop(args[1], None)
                elif word == 'RENAME':
                    BOXES[args[2]] = BOXES.pop(args[1])
            if box and word != 'IDLE' and len(box.msgs) != known:
                known = len(box.msgs)
                self.out(f'* {known} EXISTS')
            if word == 'IDLE':
                self.out('+ idling')
                self.connection.settimeout(.2)
                n = known
                while True:
                    try:
                        l = self.connection.recv(100)
                        if not l or b'DONE' in l.upper():
                            break
                    except TimeoutError:
                        pass
                    if len(box.msgs) != n:
                        n = len(box.msgs)
                        self.out(f'* {n} EXISTS')
                self.connection.settimeout(None)
                known = n
                if not l:
                    return
            self.out(f'{tag} OK done')

class Smtp(socketserver.StreamRequestHandler):
    def out(self, s):
        self.wfile.write(s.encode() + b'\r\n')

    def handle(self):
        self.out('220 test')
        frm, to, ok = '', [], False
        while l := self.rfile.readline():
            l = l.decode('utf-8', 'replace').strip()
            w = l.upper()
            if w.startswith('EHLO'):
                self.out('250-test\r\n250 AUTH PLAIN LOGIN')
            elif w.startswith('AUTH PLAIN'):
                ok = base64.b64decode(l.split()[2]).decode().split('\0')[1:] == [USER, PASS]
                self.out('235 ok' if ok else '535 wrong password')
            elif w.startswith('MAIL'):
                frm, to = l, []
                self.out('250 ok' if ok else '530 sign in')
            elif w.startswith('RCPT'):
                if 'refused' in l:
                    self.out('550 no such user')
                    continue
                to.append(re.search('<(.*)>', l)[1])
                self.out('250 ok')
            elif w == 'DATA':
                self.out('354 go on')
                d = []
                while (x := self.rfile.readline()) != b'.\r\n':
                    d.append(x[1:] if x.startswith(b'.') else x)
                raw = b''.join(d)
                with LOCK:
                    SENT.append((frm, to, raw))
                    if USER in to:
                        BOXES['INBOX'].add(raw)
                self.out('250 taken')
            elif w == 'QUIT':
                self.out('221 bye')
                return
            else:
                self.out('250 ok')

class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = daemon_threads = True

def start(iport=0, sport=0):
    s = [Server(('127.0.0.1', iport), Imap), Server(('127.0.0.1', sport), Smtp)]
    for x in s:
        threading.Thread(target=x.serve_forever, daemon=True).start()
    return s

if __name__ == '__main__':
    if 'demo' in sys.argv:
        demo()
    start(int(sys.argv[1]), int(sys.argv[2]))
    while True:
        time.sleep(60)
