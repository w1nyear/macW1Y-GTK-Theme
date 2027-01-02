// SPDX-License-Identifier: GPL-3.0-or-later
// Stocks, news and podcasts.
import GLib from 'gi://GLib';
import {shared, poll, fetchJson, fetchText} from '../lib/source.js';
import {lang, tr} from '../lib/i18n.js';

const enc = encodeURIComponent;

// ---- stocks ----
// value: {symbol, name, price, change, pct, points, prev, from, to, open, currency}
export const quote = symbol => shared(`stock:${symbol}`, s => poll(300, async () => {
    try {
        const r = (await fetchJson(`https://query1.finance.yahoo.com/v8/finance/chart/${enc(symbol)}?range=1d&interval=5m`)).chart.result[0], m = r.meta;
        const prev = m.chartPreviousClose ?? m.previousClose, price = m.regularMarketPrice, t = m.currentTradingPeriod?.regular, now = Date.now() / 1000;
        const pts = (r.timestamp ?? []).map((x, i) => [x, r.indicators.quote[0].close?.[i]]).filter(p => p[1] !== null && p[1] !== undefined);
        const day = m.tradingPeriods?.[0]?.[0] ?? t;
        s.set({symbol: m.symbol, name: m.shortName ?? m.longName ?? m.symbol, price, prev, change: price - prev, pct: (price / prev - 1) * 100, points: pts, from: day?.start ?? pts[0]?.[0], to: day?.end ?? pts.at(-1)?.[0], open: !!t && now >= t.start && now < t.end, currency: m.currency, hi: m.regularMarketDayHigh, lo: m.regularMarketDayLow});
    } catch (e) { console.debug(`[widgets] stock ${symbol}: ${e}`); if (!s.value) s.set({symbol, failed: true}); }
}));
const EX = {'^DJI': ['Dow Jones', 44911, 0.6], '^GSPC': ['S&P 500', 6512, 0.4], '^IXIC': ['NASDAQ Composite', 21710, -0.3], AAPL: ['Apple Inc.', 237.9, 1.2], MSFT: ['Microsoft Corporation', 501, 0.3], GOOGL: ['Alphabet Inc.', 239, -0.9], AMZN: ['Amazon.com, Inc.', 231, 0.7], NVDA: ['NVIDIA Corporation', 177, -1.4], TSLA: ['Tesla, Inc.', 347, 2.1], NFLX: ['Netflix, Inc.', 1249, 0.5], META: ['Meta Platforms, Inc.', 755, -0.2], 'BTC-USD': ['Bitcoin USD', 111500, 1.8]};
export function exampleQuote(symbol) {
    const [name, price, pct] = EX[symbol] ?? [symbol, 100, 0.8], prev = price / (1 + pct / 100), n = 60;
    const seed = [...symbol].reduce((a, c) => a + c.charCodeAt(0), 0);
    return {symbol, name, price, prev, change: price - prev, pct, from: 0, to: n * 1.18, open: true, currency: 'USD',
        points: Array.from({length: n}, (_x, i) => [i, prev + (price - prev) * i / (n - 1) + prev * 0.004 * (Math.sin(i / 4 + seed) + 0.6 * Math.sin(i / 1.7 + seed * 2)) * Math.sin(Math.PI * i / (n - 1))])};
}

// ---- news ----
const un = s => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, '').replace(/&#(x?)([0-9a-f]+);/gi, (_m, x, n) => String.fromCodePoint(parseInt(n, x ? 16 : 10)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim();
const tag = (x, n) => x.match(new RegExp(`<${n}(?:\\s[^>]*)?>([\\s\\S]*?)</${n}>`))?.[1] ?? '';
const attr = (x, n, a) => x.match(new RegExp(`<${n}\\s[^>]*?${a}="([^"]+)"`))?.[1]?.replace(/&amp;/g, '&') ?? null;
export function parseFeed(xml) {
    const head = xml.split(/<(?:item|entry)[\s>]/)[0];
    return {
        title: un(tag(head, 'title')), image: attr(head, 'itunes:image', 'href') ?? (un(tag(tag(head, 'image'), 'url')) || null),
        items: [...xml.matchAll(/<(item|entry)[\s>]([\s\S]*?)<\/\1>/g)].map(([, , x]) => {
            const pics = [...x.matchAll(/<media:(?:content|thumbnail)\s[^>]*?url="([^"]+)"/g)].map(m => m[1].replace(/&amp;/g, '&'));
            const enclosure = attr(x, 'enclosure', 'url');
            return {
                title: un(tag(x, 'title')), link: un(tag(x, 'link')) || attr(x, 'link', 'href') || enclosure, at: Date.parse(un(tag(x, 'pubDate') || tag(x, 'published') || tag(x, 'updated'))) || 0,
                source: un(tag(x, 'source')) || null, picture: pics[0] ?? (/image/.test(attr(x, 'enclosure', 'type') ?? '') ? enclosure : null) ?? attr(x, 'itunes:image', 'href'),
                text: un(tag(x, 'description')).slice(0, 300), sound: /audio/.test(attr(x, 'enclosure', 'type') ?? '') ? enclosure : null, length: un(tag(x, 'itunes:duration')),
            };
        }).filter(i => i.title),
    };
}
export const TOPICS = () => [['top', tr('Top Stories', 'Главное', 'Головне')], ['WORLD', tr('World', 'В мире', 'У світі')], ['BUSINESS', tr('Business', 'Бизнес', 'Бізнес')], ['TECHNOLOGY', tr('Technology', 'Технологии', 'Технології')],
    ['SCIENCE', tr('Science', 'Наука', 'Наука')], ['HEALTH', tr('Health', 'Здоровье', 'Здоров’я')], ['ENTERTAINMENT', tr('Entertainment', 'Развлечения', 'Розваги')], ['SPORTS', tr('Sports', 'Спорт', 'Спорт')]];
const BBC = {top: '', WORLD: 'world/', BUSINESS: 'business/', TECHNOLOGY: 'technology/', SCIENCE: 'science_and_environment/', HEALTH: 'health/', ENTERTAINMENT: 'entertainment_and_arts/'};
// value: {title, items: [{title, link, at, source, picture}]}
export function news(topic, own = '') {
    const l = lang();
    let url = own.trim(), by = null;
    if (url) { if (!/^https?:/.test(url)) url = `https://${url}`; }
    else if (l !== 'ru' && l !== 'uk' && topic in BBC) { url = `https://feeds.bbci.co.uk/news/${BBC[topic]}rss.xml`; by = 'BBC News'; }
    else if (topic === 'top') { url = `https://feeds.bbci.co.uk/${l === 'ru' ? 'russian' : 'ukrainian'}/rss.xml`; by = l === 'ru' ? 'Би-би-си' : 'BBC News Україна'; }
    else {
        const q = l === 'ru' ? 'hl=ru&gl=UA&ceid=UA:ru' : l === 'uk' ? 'hl=uk&gl=UA&ceid=UA:uk' : 'hl=en-US&gl=US&ceid=US:en';
        url = `https://news.google.com/rss/headlines/section/topic/${topic}?${q}`;
    }
    return shared(`news:${url}`, s => poll(1200, async () => {
        try {
            const f = parseFeed(await fetchText(url));
            for (const i of f.items) { // "Headline - Newspaper"
                i.source ??= by ?? f.title;
                if (i.title.endsWith(` - ${i.source}`)) i.title = i.title.slice(0, -i.source.length - 3);
            }
            s.set(f);
        } catch (e) { console.debug(`[widgets] news: ${e}`); if (!s.value) s.set({items: [], failed: true}); }
    }));
}
export const exampleNews = () => ({items: [
    [tr('The telescope that lets you look at the beginning of time', 'Телескоп, который позволяет увидеть начало времён', 'Телескоп, що дає побачити початок часів'), tr('SCIENCE TODAY', 'НАУКА СЕГОДНЯ', 'НАУКА СЬОГОДНІ'), ['#26365e', '#8a6bb8']],
    [tr('How a small town brought its river back to life', 'Как небольшой город вернул к жизни свою реку', 'Як мале місто повернуло до життя свою річку'), tr('THE DAILY', 'ДНЕВНИК', 'ЩОДЕННИК'), ['#2c6e63', '#9ac7a0']],
    [tr('Ten places to see the autumn colours this weekend', 'Десять мест, где в эти выходные стоит увидеть осень', 'Десять місць, де цими вихідними варто побачити осінь'), tr('TRAVEL', 'ПУТЕШЕСТВИЯ', 'МАНДРИ'), ['#b8562b', '#f0b355']],
    [tr('What long-distance runners eat before a race', 'Что едят марафонцы перед стартом', 'Що їдять марафонці перед стартом'), tr('SPORT WEEKLY', 'СПОРТ', 'СПОРТ'), ['#8a2f3d', '#e39a7a']],
    [tr('The quiet return of the paper notebook', 'Тихое возвращение бумажного блокнота', 'Тихе повернення паперового нотатника'), tr('CULTURE', 'КУЛЬТУРА', 'КУЛЬТУРА'), ['#55504a', '#c4b7a3']],
    [tr('New trains cut the journey to two hours', 'Новые поезда сократят путь до двух часов', 'Нові поїзди скоротять шлях до двох годин'), tr('CITY NEWS', 'ГОРОД', 'МІСТО'), ['#1f4f7a', '#7fb4d9']],
    [tr('An orchestra that plays only in forests', 'Оркестр, который играет только в лесу', 'Оркестр, що грає лише в лісі'), tr('MUSIC', 'МУЗЫКА', 'МУЗИКА'), ['#37502c', '#a9c07a']],
    [tr('Why cats choose the smallest box', 'Почему кошки выбирают самую тесную коробку', 'Чому коти обирають найтіснішу коробку'), tr('NATURE', 'ПРИРОДА', 'ПРИРОДА'), ['#6a4a78', '#d8a8c8']],
].map(([title, source, grad], i) => ({title, source, grad, at: Date.now() - (i + 1) * 5e6}))});

// ---- podcasts ----
const country = () => (GLib.get_language_names().find(x => x.includes('_')) ?? 'en_US').split('_')[1].slice(0, 2).toLowerCase();
const show = r => ({name: r.collectionName ?? r.name, by: r.artistName, art: (r.artworkUrl600 ?? r.artworkUrl100)?.replace('100x100', '300x300'), feed: r.feedUrl ?? null, link: r.collectionViewUrl ?? r.url, id: r.collectionId ?? r.id});
// the most popular shows: [{name, by, art, link, id}]
export const topShows = () => shared('podcasts:top', s => poll(21600, async () => {
    for (const c of [country(), 'us']) {
        try { s.set((await fetchJson(`https://rss.marketingtools.apple.com/api/v2/${c}/podcasts/top/10/podcasts.json`)).feed.results.map(show)); return; } catch (e) { console.debug(`[widgets] podcasts: ${e}`); }
    }
    if (!s.value) s.set([]);
}));
// the newest episodes of the named shows: [{title, at, length, sound, link, show}]
export const episodes = names => shared(`podcasts:${names}`, s => poll(3600, async () => {
    try {
        const all = await Promise.all(names.split(',').map(n => n.trim()).filter(Boolean).slice(0, 6).map(async n => {
            const url = /^https?:/.test(n);
            const p = url ? {feed: n} : (await fetchJson(`https://itunes.apple.com/search?term=${enc(n)}&media=podcast&limit=1&country=${country()}`)).results.map(show)[0];
            if (!p?.feed) return [];
            const f = parseFeed(await fetchText(p.feed));
            p.name ??= f.title; p.art ??= f.image;
            return f.items.slice(0, 12).map(i => ({...i, show: p}));
        }));
        s.set(all.flat().sort((a, b) => b.at - a.at));
    } catch (e) { console.debug(`[widgets] podcasts: ${e}`); if (!s.value) s.set([]); }
}));
