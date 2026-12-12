import { describe, it, expect, vi } from 'vitest';
import {
  assertPublicUrl,
  fetchPage,
  formatSearchEvidence,
  htmlToText,
  parseNewsRss,
  parseWikiSearch,
  searchWeb,
} from '../../src/system/web.js';

const NEWS_XML = `<?xml version="1.0"?><rss><channel>
<item><title>Version 3.4 launches</title><link>https://example.com/a</link>
<pubDate>Tue, 24 Nov 2026 08:00:00 GMT</pubDate><source url="https://hoyoverse.com">hoyoverse.com</source></item>
<item><title>Second &amp; final</title><link>https://example.com/b</link>
<pubDate>Wed, 25 Nov 2026 08:00:00 GMT</pubDate><source>Example</source></item>
</channel></rss>`;

const WIKI_JSON = {
  query: {
    search: [
      { title: 'Zenless Zone Zero', snippet: '<span class="x">Zenless</span> is a game' },
      { title: '', snippet: 'ignored' },
    ],
  },
};

describe('url guard', () => {
  it('accepts public http(s) destinations', () => {
    expect(assertPublicUrl('https://example.com/a').hostname).toBe('example.com');
    expect(assertPublicUrl('http://news.ycombinator.com').protocol).toBe('http:');
  });

  it('refuses loopback, private ranges, local names and odd schemes', () => {
    for (const bad of [
      'http://127.0.0.1/', 'http://10.1.2.3/', 'http://192.168.0.1/', 'http://169.254.1.1/',
      'http://172.20.0.1/', 'http://localhost:3000/', 'http://printer.local/',
      'http://foo.internal/', 'file:///etc/passwd', 'ftp://example.com/', 'not-a-url',
    ]) {
      expect(() => assertPublicUrl(bad)).toThrow();
    }
  });

  it('allows a public IPv6 literal and IPv4-looking hostname prefix', () => {
    expect(assertPublicUrl('https://[2606:4700:4700::1111]/').hostname).toContain('2606:4700');
    expect(assertPublicUrl('https://127example.com/').hostname).toBe('127example.com');
  });
});

describe('htmlToText', () => {
  it('strips scripts, styles and markup but keeps structure', () => {
    const html = '<html><head><style>p{color:red}</style></head><body>' +
      '<h1>Title</h1><p>One &amp; two</p><script>alert(1)</script><ul><li>a</li><li>b</li></ul></body></html>';
    const text = htmlToText(html);
    expect(text).toContain('Title');
    expect(text).toContain('One & two');
    expect(text).not.toContain('alert');
    expect(text).not.toContain('color:red');
    expect(text).not.toContain('<');
  });
});

describe('feed parsing', () => {
  it('reads titles, sources, dates and links', () => {
    const items = parseNewsRss(NEWS_XML);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ title: 'Version 3.4 launches', source: 'hoyoverse.com' });
    expect(items[0]?.date).toContain('2026');
    expect(items[1]?.title).toBe('Second & final');
  });

  it('survives empty or malformed feeds', () => {
    expect(parseNewsRss('')).toEqual([]);
    expect(parseNewsRss('<rss><channel></channel></rss>')).toEqual([]);
  });

  it('parses wiki search, dropping empty titles', () => {
    const items = parseWikiSearch(WIKI_JSON);
    expect(items).toHaveLength(1);
    expect(items[0]?.title).toBe('Zenless Zone Zero');
    expect(items[0]?.url).toContain('Zenless_Zone_Zero');
    expect(parseWikiSearch(null)).toEqual([]);
    expect(parseWikiSearch({ query: {} })).toEqual([]);
  });

  it('formats evidence with provenance and an explicit gap notice', () => {
    const text = formatSearchEvidence('zzz', parseNewsRss(NEWS_XML), parseWikiSearch(WIKI_JSON), new Date('2026-12-12T00:00:00Z'), ['encyclopedia']);
    expect(text).toContain('web_search("zzz")');
    expect(text).toContain('NEWS (Google News, live)');
    expect(text).toContain('ENCYCLOPEDIC');
    expect(text).toContain('UNAVAILABLE: encyclopedia');
    expect(text).toContain('say so instead of filling gaps');
  });

  it('states plainly when an index returned nothing', () => {
    const text = formatSearchEvidence('x', [], [], new Date());
    expect(text).toContain('NEWS: no items returned.');
    expect(text).toContain('ENCYCLOPEDIC: no matches.');
  });
});

describe('searchWeb / fetchPage', () => {
  const fetchStub = (routes: Record<string, { body: string; type: string }>) => {
    return vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      const hit = Object.entries(routes).find(([k]) => url.includes(k));
      if (!hit) return new Response('nope', { status: 404 });
      return new Response(hit[1].body, { status: 200, headers: { 'content-type': hit[1].type } });
    }) as unknown as typeof fetch;
  };

  it('combines both indexes into one evidence block', async () => {
    const f = fetchStub({
      'news.google.com': { body: NEWS_XML, type: 'application/rss+xml' },
      'en.wikipedia.org': { body: JSON.stringify(WIKI_JSON), type: 'application/json' },
    });
    const text = await searchWeb('zzz', f);
    expect(text).toContain('Version 3.4 launches');
    expect(text).toContain('Zenless Zone Zero');
  });

  it('still answers when one index fails', async () => {
    const f = fetchStub({ 'news.google.com': { body: NEWS_XML, type: 'application/rss+xml' } });
    const text = await searchWeb('zzz', f);
    expect(text).toContain('Version 3.4 launches');
    expect(text).toContain('ENCYCLOPEDIC: no matches.');
  });

  it('throws only when every index is unreachable', async () => {
    const f = fetchStub({});
    await expect(searchWeb('zzz', f)).rejects.toThrow(/could not be reached/);
  });

  it('rejects a blank query without calling the network', async () => {
    const f = vi.fn() as unknown as typeof fetch;
    await expect(searchWeb('   ', f)).rejects.toThrow(/query is required/);
    expect(vi.mocked(f)).not.toHaveBeenCalled();
  });

  it('fetches a page, strips markup, labels the source', async () => {
    const f = fetchStub({ 'example.com': { body: '<html><body><p>Hello page</p><script>x()</script></body></html>', type: 'text/html' } });
    const text = await fetchPage('https://example.com', f);
    expect(text).toContain('source: example.com');
    expect(text).toContain('Hello page');
    expect(text).not.toContain('x()');
  });

  it('refuses private targets before any request', async () => {
    const f = vi.fn() as unknown as typeof fetch;
    await expect(fetchPage('http://127.0.0.1/admin', f)).rejects.toThrow(/public internet/);
    expect(vi.mocked(f)).not.toHaveBeenCalled();
  });

  it('surfaces an HTTP failure as an error', async () => {
    const f = fetchStub({});
    await expect(fetchPage('https://example.com', f)).rejects.toThrow(/HTTP 404/);
  });
});
