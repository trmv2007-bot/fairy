import { describe, it, expect } from 'vitest';
import { deepResearch, formatResearch, researchQueries } from '../../src/system/research.js';
import { browsePage, extractTitle, parseLinks } from '../../src/system/web.js';

const WIKI_PAGE = '<html><head><title>Fusion energy</title></head><body><p>Fusion is hard.</p>' +
  '<a href="/wiki/ITER">ITER</a><a href="https://example.org/step">STEP</a>' +
  '<a href="#local">skip</a><a href="javascript:void(0)">bad</a></body></html>';

describe('research', () => {
  it('builds three stable angles and refuses a blank question', () => {
    expect(researchQueries('fusion energy?')).toEqual([
      'fusion energy', 'fusion energy latest developments', 'fusion energy explained background',
    ]);
    expect(researchQueries('   ')).toEqual([]);
  });

  it('merges angles, dedupes titles, and reads a page', async () => {
    const xml = '<rss><channel><item><title>Fusion milestone</title><link>https://ex.com/a</link>' +
      '<pubDate>Mon, 01 Dec 2026 00:00:00 GMT</pubDate><source>ex.com</source></item></channel></rss>';
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('news.google.com')) return new Response(xml, { headers: { 'content-type': 'application/rss+xml' } });
      if (url.includes('wikipedia.org/w/api.php')) {
        return new Response(JSON.stringify({ query: { search: [
          { title: 'Fusion energy', snippet: 'plasma' },
          { title: 'ITER', snippet: 'tokamak' },
        ] } }), { headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('en.wikipedia.org/wiki')) return new Response(WIKI_PAGE, { headers: { 'content-type': 'text/html' } });
      return new Response('nope', { status: 404 });
    }) as unknown as typeof fetch;

    const brief = await deepResearch('fusion energy', fetchImpl);
    // The same news headline arrives from all three angles: keep it once.
    expect(brief.findings.filter(f => f.title === 'Fusion milestone')).toHaveLength(1);
    // Two encyclopedic candidates survive, and both are read (MAX_PAGES = 2).
    expect(brief.pages.length).toBe(2);
    expect(brief.pages[0]?.excerpt).toContain('Fusion is hard');

    const text = formatResearch(brief);
    expect(text).toContain('deep_research("fusion energy")');
    expect(text).toContain('READ PAGES');
    expect(text).toContain('Cite publisher and date');
  });

  it('fails loudly when no source answers', async () => {
    const fetchImpl = (async () => new Response('x', { status: 500 })) as unknown as typeof fetch;
    await expect(deepResearch('anything', fetchImpl)).rejects.toThrow(/no source answered/);
  });
});

describe('browser', () => {
  it('extracts the title and absolute http(s) links only', () => {
    expect(extractTitle(WIKI_PAGE)).toBe('Fusion energy');
    const links = parseLinks(WIKI_PAGE, 'https://en.wikipedia.org/wiki/Fusion');
    expect(links.map(l => l.href)).toEqual([
      'https://en.wikipedia.org/wiki/ITER',
      'https://example.org/step',
    ]);
  });

  it('browses a page into text plus links and guards private hosts', async () => {
    const fetchImpl = (async () => new Response(WIKI_PAGE, { headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch;
    const page = await browsePage('https://en.wikipedia.org/wiki/Fusion', fetchImpl);
    expect(page.title).toBe('Fusion energy');
    expect(page.text).toContain('Fusion is hard');
    expect(page.links.length).toBe(2);
    await expect(browsePage('http://127.0.0.1/', fetchImpl)).rejects.toThrow(/public internet/);
  });
});
