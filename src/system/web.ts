// Internet hands for the main process (v1.1).
//
// Same contract as the preview bridge, but real: search the live index and read
// public pages. Everything here is electron-free and takes `fetch` as a
// parameter, so the whole module is unit-testable with a stub and no network.
//
// Privacy note, stated plainly because the model needs to know it: a search
// query leaves this machine. Result text is returned as-is, with publisher and
// timestamp attached, so Fairy can cite instead of paraphrasing from memory.

const SEARCH_TIMEOUT_MS = 12_000;
const FETCH_TIMEOUT_MS = 12_000;
const MAX_BYTES = 512 * 1024;
const MAX_EXTRACT = 6_000;

export interface HttpResult {
  status: number;
  contentType: string;
  body: string;
  finalUrl: string;
}

/** Reject anything that is not a public http(s) destination. */
export function assertPublicUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('not a valid absolute URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('only http(s) URLs are fetchable');
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const blocked =
    host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
    host.endsWith('.internal') || host.endsWith('.onion') || host === '::1' || host === '0.0.0.0' ||
    /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^f[cd][0-9a-f]{2}:/i.test(host);
  if (blocked) throw new Error('destination is not on the public internet');
  return url;
}

/** HTML → readable text. Deliberately crude: no parser dependency, no scripts. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

export interface NewsItem {
  title: string;
  source: string;
  date: string;
  link: string;
}

export interface WikiItem {
  title: string;
  snippet: string;
  url: string;
}

/** Parse a Google News RSS feed. Tolerant of entity noise and missing fields. */
export function parseNewsRss(xml: string, limit = 8): NewsItem[] {
  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, limit);
  const pick = (block: string, tag: string): string => {
    const match = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`));
    return match?.[1] === undefined ? '' : htmlToText(match[1]);
  };
  return items
    .map((match) => {
      const block = match[1] ?? '';
      return {
        title: pick(block, 'title').slice(0, 200),
        source: pick(block, 'source').slice(0, 60),
        date: pick(block, 'pubDate').slice(0, 40),
        link: (/<link>([\s\S]*?)<\/link>/.exec(block)?.[1] ?? '').trim().slice(0, 500),
      };
    })
    .filter(item => item.title !== '');
}

/** Parse the Wikipedia search API payload. */
export function parseWikiSearch(payload: unknown, limit = 5): WikiItem[] {
  if (payload === null || typeof payload !== 'object') return [];
  const search = (payload as { query?: { search?: unknown } }).query?.search;
  if (!Array.isArray(search)) return [];
  return search.slice(0, limit).flatMap((row): WikiItem[] => {
    if (row === null || typeof row !== 'object') return [];
    const entry = row as { title?: unknown; snippet?: unknown };
    if (typeof entry.title !== 'string' || entry.title === '') return [];
    return [{
      title: entry.title.slice(0, 160),
      snippet: htmlToText(typeof entry.snippet === 'string' ? entry.snippet : '').slice(0, 240),
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(entry.title.replace(/ /g, '_'))}`,
    }];
  });
}

/** Format both indexes into the evidence block the model receives. */
export function formatSearchEvidence(
  query: string,
  news: NewsItem[],
  wiki: WikiItem[],
  at: Date,
  failures: string[] = [],
): string {
  const out = [`web_search("${query}") at ${at.toISOString()}`];
  out.push(news.length > 0
    ? `NEWS (Google News, live):\n${news.map(n => `- ${n.title} | ${n.source} | ${n.date} | ${n.link}`).join('\n')}`
    : 'NEWS: no items returned.');
  out.push(wiki.length > 0
    ? `ENCYCLOPEDIC (Wikipedia):\n${wiki.map(w => `- ${w.title} — ${w.snippet} | ${w.url}`).join('\n')}`
    : 'ENCYCLOPEDIC: no matches.');
  if (failures.length > 0) out.push(`UNAVAILABLE: ${failures.join('; ')}`);
  out.push('Cite the publisher and date above. If these do not answer the question, say so instead of filling gaps.');
  return out.join('\n\n');
}

async function readCapped(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return (await response.text()).slice(0, limit);
  const decoder = new TextDecoder();
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
    if (text.length >= limit) {
      await reader.cancel().catch(() => undefined);
      break;
    }
  }
  return text.slice(0, limit);
}

function withTimeout(ms: number): AbortSignal | undefined {
  return typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(ms) : undefined;
}

export interface StructuredSearch {
  query: string;
  news: NewsItem[];
  wiki: WikiItem[];
  failures: string[];
}

/** The index calls behind searchWeb, unmixed, so callers can read the pages. */
export async function searchStructured(
  query: string,
  fetchImpl: typeof fetch,
): Promise<StructuredSearch> {
  const q = query.trim().slice(0, 200);
  if (q === '') throw new Error('query is required');
  const newsUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;
  const wikiUrl = 'https://en.wikipedia.org/w/api.php?action=query&list=search' +
    `&srsearch=${encodeURIComponent(q)}&format=json&srlimit=5`;
  const failures: string[] = [];
  const signal = withTimeout(SEARCH_TIMEOUT_MS);
  const [newsRes, wikiRes] = await Promise.allSettled([
    fetchImpl(newsUrl, { headers: { accept: 'application/rss+xml' }, ...(signal ? { signal } : {}) }),
    fetchImpl(wikiUrl, { headers: { accept: 'application/json' }, ...(signal ? { signal } : {}) }),
  ]);
  let news: NewsItem[] = [];
  if (newsRes.status === 'fulfilled' && newsRes.value.ok) {
    news = parseNewsRss(await readCapped(newsRes.value, MAX_BYTES));
  } else {
    failures.push('news feed');
  }
  let wiki: WikiItem[] = [];
  if (wikiRes.status === 'fulfilled' && wikiRes.value.ok) {
    wiki = parseWikiSearch(await wikiRes.value.json().catch(() => null));
  } else {
    failures.push('encyclopedia');
  }
  return { query: q, news, wiki, failures };
}

/** Live search across Google News and Wikipedia. Resolves to evidence text. */
export async function searchWeb(
  query: string,
  fetchImpl: typeof fetch,
  now: () => Date = () => new Date(),
): Promise<string> {
  const result = await searchStructured(query, fetchImpl);
  if (result.news.length === 0 && result.wiki.length === 0 && result.failures.length === 2) {
    throw new Error('the search index could not be reached');
  }
  return formatSearchEvidence(result.query, result.news, result.wiki, now(), result.failures);
}

/** Read one public page and return a labelled text extract. */
export async function fetchPage(
  rawUrl: string,
  fetchImpl: typeof fetch,
  now: () => Date = () => new Date(),
): Promise<string> {
  const url = assertPublicUrl(rawUrl.trim());
  const signal = withTimeout(FETCH_TIMEOUT_MS);
  const response = await fetchImpl(url.toString(), {
    redirect: 'follow',
    headers: {
      accept: 'text/html,application/xhtml+xml,text/plain;q=0.9',
      'user-agent': 'Fairy/1.1 (+read-only)',
    },
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${url.hostname}`);

  const contentType = response.headers.get('content-type') ?? '';
  const body = await readCapped(response, MAX_BYTES);
  const text = /html|xml/i.test(contentType) ? htmlToText(body) : body;
  const cleaned = text.replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_EXTRACT);
  if (cleaned === '') throw new Error('page returned no readable text');

  return `web_fetch(${url.toString()}) at ${now().toISOString()}\nsource: ${url.hostname} · ${contentType || 'unknown type'}\n\n${cleaned}`;
}

// ── Browsing (v1.3) ────────────────────────────────────────────────────────
// Fairy's browser is a reader, not a renderer: it fetches a page, extracts
// readable text and the links that exist, then navigates by following one. No
// scripts run, no pixels are trusted, and every hop is URL-guarded.

export interface BrowsedLink {
  text: string;
  href: string;
}

export interface BrowsedPage {
  url: string;
  title: string;
  text: string;
  links: BrowsedLink[];
  at: string;
}

export function extractTitle(html: string): string {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const og = /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(html);
  const raw = og?.[1] ?? match?.[1] ?? '';
  return htmlToText(raw).slice(0, 160);
}

/** Absolute http(s) links on the page, deduped by href, most visible first. */
export function parseLinks(html: string, base: string, limit = 24): BrowsedLink[] {
  let root: URL;
  try {
    root = new URL(base);
  } catch {
    return [];
  }
  const seen = new Set<string>();
  const out: BrowsedLink[] = [];
  for (const match of html.matchAll(/<a\s[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const rawHref = match[1] ?? '';
    const label = htmlToText(match[2] ?? '').replace(/\s+/g, ' ').trim();
    if (label.length < 2) continue;
    let url: URL;
    try {
      url = new URL(rawHref, root);
    } catch {
      continue;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
    const key = url.toString();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ text: label.slice(0, 120), href: key });
    if (out.length >= limit) break;
  }
  return out;
}

export async function browsePage(
  rawUrl: string,
  fetchImpl: typeof fetch,
  now: () => Date = () => new Date(),
): Promise<BrowsedPage> {
  const url = assertPublicUrl(rawUrl.trim());
  const signal = withTimeout(FETCH_TIMEOUT_MS);
  const response = await fetchImpl(url.toString(), {
    redirect: 'follow',
    headers: {
      accept: 'text/html,application/xhtml+xml,text/plain;q=0.9',
      'user-agent': 'Fairy/1.3 (+reader)',
    },
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${url.hostname}`);
  const contentType = response.headers.get('content-type') ?? '';
  const body = await readCapped(response, MAX_BYTES);
  const isHtml = /html|xml/i.test(contentType);
  const text = (isHtml ? htmlToText(body) : body).replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_EXTRACT);
  if (text === '') throw new Error('page returned no readable text');
  return {
    url: url.toString(),
    title: isHtml ? extractTitle(body) || url.hostname : url.hostname,
    text,
    links: isHtml ? parseLinks(body, url.toString()) : [],
    at: now().toISOString(),
  };
}
