import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  freeTierNotice,
  retryHintFromDetail,
  searchCandidates,
  gatherEvidence,
} from '../../server/preview-api.mjs';

const NEWS_XML = '<rss><channel>' +
  '<item><title>ITER milestone</title><link>https://news.example.com/iter</link>' +
  '<pubDate>Mon, 12 Dec 2026 00:00:00 GMT</pubDate><source>Example News</source></item>' +
  '</channel></rss>';

const WIKI_SEARCH = JSON.stringify({
  query: { search: [{ title: 'ITER', snippet: 'A tokamak in France.' }] },
});

const ARTICLE = '<html><head><title>ITER milestone</title></head><body>' +
  '<p>ITER assembled its magnet.</p><a href="/related">Related</a></body></html>';

function stubFetch(): { calls: string[] } {
  const calls: string[] = [];
  const impl = async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('news.google.com')) {
      return new Response(NEWS_XML, { headers: { 'content-type': 'application/rss+xml' } });
    }
    if (url.includes('wikipedia.org/w/api.php')) {
      return new Response(WIKI_SEARCH, { headers: { 'content-type': 'application/json' } });
    }
    return new Response(ARTICLE, { headers: { 'content-type': 'text/html' } });
  };
  vi.stubGlobal('fetch', impl as unknown as typeof fetch);
  return { calls };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('searchCandidates (v1.4)', () => {
  it('returns structured candidates alongside the evidence text', async () => {
    stubFetch();
    const result = await searchCandidates('iter fusion');
    expect(result.candidates[0]).toMatchObject({ kind: 'news', title: 'ITER milestone' });
    expect(result.candidates.some(c => c.kind === 'wiki' && c.url.includes('en.wikipedia.org/wiki/ITER'))).toBe(true);
    expect(result.evidence).toContain('NEWS (Google News, live)');
  });
});

describe('gatherEvidence (v1.4 keyless multi-step)', () => {
  it('searches, then opens the news item and the encyclopedia page', async () => {
    stubFetch();
    const events: { name: string; status: string }[] = [];
    const result = await gatherEvidence('what is new with ITER', (e: { name: string; status: string }) => events.push(e));

    // Three hops: one search, two page opens.
    expect(events.filter(e => e.name === 'web_search' && e.status === 'start')).toHaveLength(1);
    expect(events.filter(e => e.name === 'web_open' && e.status === 'start')).toHaveLength(2);
    expect(events.every(e => e.status !== 'error')).toBe(true);
    expect(result.opened).toBe(2);
    expect(result.evidence).toContain('ITER assembled its magnet');
    // Evidence names its sources so the model can cite rather than recall.
    expect(result.evidence).toContain('Example News');
  });

  it('opens a URL Master pasted instead of searching for it', async () => {
    const { calls } = stubFetch();
    const result = await gatherEvidence('read https://example.com/story please');
    // The pasted page, then one link from it — no search to dilute the request.
    expect(calls[0]).toContain('https://example.com/story');
    expect(calls.some(c => c.includes('news.google.com'))).toBe(false);
    expect(result.opened).toBe(2);
    expect(result.evidence).toContain('OPENED FROM MASTER');
    expect(result.evidence).toContain('FOLLOWED');
  });

  it('still returns the search evidence when a page cannot be opened', async () => {
    vi.stubGlobal('fetch', (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('news.google.com')) {
        return new Response(NEWS_XML, { headers: { 'content-type': 'application/rss+xml' } });
      }
      if (url.includes('wikipedia.org/w/api.php')) {
        return new Response(WIKI_SEARCH, { headers: { 'content-type': 'application/json' } });
      }
      return new Response('blocked', { status: 403 });
    }) as unknown as typeof fetch);

    const result = await gatherEvidence('iter');
    expect(result.evidence).toContain('NEWS (Google News, live)');
    expect(result.evidence).toContain('READ FAILED');
    expect(result.opened).toBe(0);
  });
});

describe('free tier timing (v1.4)', () => {
  it('reads the upstream’s own retry hint', () => {
    expect(retryHintFromDetail('Free limit reached: 1 reply every 45 seconds per IP. Retry after 37s, or get unlimited')).toBe(37_000);
    expect(retryHintFromDetail('Retry after 5 seconds')).toBe(5_000);
    expect(retryHintFromDetail('no hint here')).toBe(0);
    // Never park a turn longer than the client will wait.
    expect(retryHintFromDetail('Retry after 600s')).toBe(55_000);
  });

  it('announces the wait in plain language', () => {
    expect(freeTierNotice(37_000)).toContain('waiting 37s');
    expect(freeTierNotice(45_000, 'Your previous request is still running')).toContain('finishing my previous reply');
  });
});
