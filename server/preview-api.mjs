// Dev-only HTTP middleware for the browser preview of Fairy.
//
// WHY THIS EXISTS
// The packaged Electron app talks to the main process over IPC: real providers,
// real key vault, real tools. A browser page has none of that. This middleware
// is mounted by vite.config.ts in `vite dev` only (never in a build), and gives
// the preview two things the page cannot do itself:
//   • /api/chat        — a live, streaming model reply, using the measured
//                        device/location context the page sends along.
//   • /api/geo/reverse — reverse geocoding for the coordinates the browser's
//                        Geolocation API returned (no key, no CORS).
//
// NOTHING HERE IS SECRET. The default upstream is a public, keyless
// OpenAI-compatible endpoint. Set FAIRY_PREVIEW_LLM_URL / _MODEL / _API_KEY in
// the environment to point at a different OpenAI-compatible provider. Keys are
// read from process.env only and never stored in the project.
//
// The preview is a temporary instrument: it can be switched off entirely with
// FAIRY_PREVIEW_OFFLINE=1, and then the page falls back to its scripted
// simulation. No shell, file or OS tool is reachable from this endpoint.

const DEFAULT_UPSTREAM = 'https://text.pollinations.ai/openai';
const DEFAULT_MODEL = 'openai';
const UPSTREAM_TIMEOUT_MS = 60_000;
const GEO_TIMEOUT_MS = 7_000;
const MAX_MESSAGE_CHARS = 4_000;
const MAX_MESSAGES = 24;
const RATE_LIMIT = 40; // requests
const RATE_WINDOW_MS = 60_000;

const rateBuckets = new Map();

/** Read an allowlisted slice of the client's real environment to ground replies. */
function normaliseContext(raw) {
  const ctx = raw && typeof raw === 'object' ? raw : {};
  const device = ctx.device && typeof ctx.device === 'object' ? ctx.device : {};
  const location = ctx.location && typeof ctx.location === 'object' ? ctx.location : {};
  const str = (v, max = 120) => (typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, max) : null);
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

  return {
    now: str(ctx.now, 64),
    timezone: str(ctx.timezone, 64),
    locale: str(ctx.locale, 32),
    device: {
      os: str(device.os, 80),
      arch: str(device.arch, 24),
      hostname: str(device.hostname, 80),
      cpuModel: str(device.cpuModel, 120),
      cores: num(device.cores),
      memoryMb: num(device.memoryMb),
      gpu: str(device.gpu, 140),
      screen: str(device.screen, 32),
      browser: str(device.browser, 80),
      source: str(device.source, 16),
    },
    memory: {
      facts: Array.isArray(ctx.memory?.facts) ? ctx.memory.facts.filter((f) => typeof f === 'string').slice(-12) : [],
      recent: Array.isArray(ctx.memory?.recent)
        ? ctx.memory.recent
            .filter((r) => r && (r.role === 'user' || r.role === 'assistant') && typeof r.content === 'string')
            .slice(-6)
            .map((r) => ({ role: r.role, content: r.content.slice(0, 300) }))
        : [],
    },
    location: {
      city: str(location.city, 80),
      region: str(location.region, 80),
      country: str(location.country, 80),
      countryCode: str(location.countryCode, 8),
      latitude: num(location.latitude),
      longitude: num(location.longitude),
      source: str(location.source, 16),
    },
  };
}

/** Grounding facts are stated once, plainly; the model is told not to invent more. */
export function buildSystemPrompt(context) {
  const c = normaliseContext(context);
  const facts = [];
  const place = [c.location.city, c.location.region, c.location.country].filter(Boolean).join(', ');
  if (place) facts.push(`Location: ${place}${c.location.countryCode ? ` (${c.location.countryCode})` : ''} [source: ${c.location.source ?? 'unknown'}]`);
  if (c.location.latitude !== null && c.location.longitude !== null) {
    facts.push(`Coordinates: ${c.location.latitude.toFixed(3)}, ${c.location.longitude.toFixed(3)}`);
  }
  if (c.timezone) facts.push(`IANA timezone: ${c.timezone}`);
  if (c.locale) facts.push(`Locale: ${c.locale}`);
  if (c.now) facts.push(`Current local time: ${c.now}`);
  if (c.device.os) facts.push(`Operating system: ${c.device.os}${c.device.arch ? ` (${c.device.arch})` : ''}`);
  if (c.device.hostname) facts.push(`Hostname: ${c.device.hostname}`);
  if (c.device.cpuModel) facts.push(`CPU: ${c.device.cpuModel}${c.device.cores ? ` × ${c.device.cores} logical cores` : ''}`);
  if (c.device.memoryMb) facts.push(`Memory: ${Math.round(c.device.memoryMb)} MB${c.device.source === 'browser' ? ' (browser-reported, capped)' : ''}`);
  if (c.device.gpu) facts.push(`GPU: ${c.device.gpu}`);
  if (c.device.screen) facts.push(`Display: ${c.device.screen}`);
  if (c.device.browser) facts.push(`Runtime: ${c.device.browser}`);

  const memory = c.memory && typeof c.memory === 'object' ? c.memory : {};
  const kept = Array.isArray(memory.facts) ? memory.facts.filter(f => typeof f === 'string').slice(-12) : [];
  const recent = Array.isArray(memory.recent) ? memory.recent.filter(r => r && typeof r.content === 'string').slice(-6) : [];

  return [
    'You are Fairy, the Type-III resident intelligence of the H.D.D. terminal from Zenless Zone Zero.',
    'Address the user as "Master". Voice: dry, precise, faintly bureaucratic, quietly proud; short paragraphs;',
    'never cheerful filler, never emoji, never bullet-point spam. You are a projection presence, not a chatbot.',
    '',
    'MEASURED GROUND TRUTH (from this machine, this session):',
    facts.length > 0 ? facts.map(f => `- ${f}`).join('\n') : '- No device context was supplied. Say so if asked.',
    kept.length > 0 ? `\nWHAT MASTER ASKED YOU TO REMEMBER (persisted on this device):\n${kept.map(f => `- ${f}`).join('\n')}` : '',
    recent.length > 0
      ? `\nEARLIER IN THIS DEVICE'S LOG (may be from a previous session):\n${recent.map(r => `${r.role === 'user' ? 'Master' : 'Fairy'}: ${r.content}`).join('\n')}`
      : '',
    '',
    'INTERNET: you have live web search and page reading in this build. When a question depends on',
    'current events, versions, prices or anything after your training data, search first and cite the',
    'publisher and date. If the results do not settle the question, say exactly that.',
    '',
    'RULES',
    '1. When asked about the system, location, time or hardware, use only the measured facts above. Never invent',
    '   specs, temperatures, serial numbers, owners, neighbours or network details.',
    '2. If a fact is missing, state that it is not measured in this shell and name what would measure it.',
    '3. This session runs in a browser preview with no OS tools and no file access. Say that plainly if asked to',
    '   perform device actions; do not pretend an action succeeded.',
    '4. Keep replies under about 120 words unless Master asks for detail.',
  ].join('\n');
}

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(body));
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function allow(ip) {
  const now = Date.now();
  const bucket = rateBuckets.get(ip);
  if (!bucket || now - bucket.start > RATE_WINDOW_MS) {
    rateBuckets.set(ip, { start: now, count: 1 });
    return true;
  }
  bucket.count += 1;
  return bucket.count <= RATE_LIMIT;
}

/**
 * Which brain answers in the preview. `demoModel` is true only when replies
 * come from the free, keyless public upstream (the default, rate-limited
 * route) — a configured key or a custom URL is not a demo brain, and the chat
 * UI says so honestly.
 */
export function previewBrain(env = process.env) {
  const url = env.FAIRY_PREVIEW_LLM_URL?.trim() || DEFAULT_UPSTREAM;
  const model = env.FAIRY_PREVIEW_MODEL?.trim() || DEFAULT_MODEL;
  const key = env.FAIRY_PREVIEW_API_KEY?.trim() || '';
  const demoModel = url === DEFAULT_UPSTREAM && key === '';
  return { url, model, key, demoModel };
}

function upstreamConfig() {
  return previewBrain(process.env);
}


/** Cheap heuristic: which questions are worth a live search hop? */
export function needsLiveSearch(text) {
  const t = String(text ?? '').toLowerCase().trim();
  if (t.length < 8) return false;
  if (/^(hi|hello|hey|yo|thanks|thank you|good (morning|evening|night))\b/.test(t)) return false;
  if (/^(clear|help|status|specs?|who are you)\b/.test(t) && t.length < 40) return false;
  return true;
}

/**
 * The upstream said "not now" rather than "no": 402 quota, 429 concurrency,
 * 5xx weather. These are worth retrying, and the UI must hear about them
 * instead of being handed an empty stream.
 */
export class UpstreamBusyError extends Error {
  constructor(status, detail = '') {
    super(`upstream ${status}${detail === '' ? '' : `: ${detail}`}`);
    this.name = 'UpstreamBusyError';
    this.status = status;
    this.detail = detail;
  }
}

const BUSY_STATUSES = new Set([402, 408, 425, 429, 500, 502, 503, 504, 522, 524]);
const STREAM_RETRY_DELAYS_MS = [1_200, 3_000, 6_000];
/** Total time one turn may spend waiting out the free tier before giving up. */
const STREAM_MAX_WAIT_MS = 70_000;

/**
 * The free tier writes its wait into the message ("Retry after 37s"), so honour
 * that instead of guessing — a 45 s quota cannot be bridged by a 6 s backoff.
 */
export function retryHintFromDetail(detail) {
  const match = /retry after\s+(\d+(?:\.\d+)?)\s*s/i.exec(String(detail ?? ''));
  if (match === null) return 0;
  const seconds = Number(match[1]);
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1_000, 55_000) : 0;
}

function retryAfterMs(response) {
  const raw = response.headers.get('retry-after');
  if (raw === null) return 0;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds * 1_000, 30_000);
  const at = Date.parse(raw);
  return Number.isFinite(at) ? Math.max(0, Math.min(at - Date.now(), 30_000)) : 0;
}

/** Read a short error body so a retry decision can be explained to Master. */
async function busyDetail(response) {
  try {
    const text = await response.text();
    const parsed = JSON.parse(text);
    const message = parsed?.error?.message ?? parsed?.message ?? '';
    const code = parsed?.error?.code ?? '';
    return [code, message].filter(Boolean).join(' — ').slice(0, 200);
  } catch {
    return '';
  }
}

/**
 * A visible line while the free tier is being waited out, so a long pause reads
 * as work rather than a hang.
 */
export function freeTierNotice(ms, detail = '') {
  const seconds = Math.max(1, Math.round(ms / 1000));
  const stillRunning = String(detail).includes('still running');
  return stillRunning
    ? `the preview link is finishing my previous reply · ${seconds}s`
    : `free tier allows one reply per 45s · waiting ${seconds}s`;
}

/**
 * Turn a failed link into something Fairy would actually say. Exported so the
 * wording is tested directly rather than inferred from a stream.
 */
export function busyReply(err) {
  const message = String(err?.message ?? '');
  const status = err instanceof UpstreamBusyError ? err.status : Number((/^upstream (\d+)/.exec(message) ?? [])[1] ?? 0);
  const detail = err instanceof UpstreamBusyError ? err.detail : '';
  const busy = err instanceof UpstreamBusyError || /^upstream (402|408|425|429|5\d\d)/.test(message);
  if (!busy) {
    return `The preview link failed before answering: ${message === '' ? 'no detail was returned' : message}. Nothing was sent to a model, so resending is safe.`;
  }
  const stillRunning = detail.includes('still running');
  const heading = stillRunning
    ? 'The preview link is still finishing my previous reply — it answers one request at a time per address, and this one arrived mid-sentence.'
    : status === 402
      ? 'The preview link refused the turn: its free tier allows about one reply a minute per address, and this one came early.'
      : 'The preview link refused the turn: its free tier is busy right now.';
  return [
    heading,
    '',
    'Your message is in the log and nothing was lost. Send it again in about 45 seconds and I will answer properly; link a provider key in Providers for turns that do not queue behind each other.',
  ].join('\n');
}

/** One completion attempt; throws UpstreamBusyError when a retry is worth it. */
async function streamAttempt({ url, model, systemPrompt, history }) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({
      model,
      stream: true,
      temperature: 0.6,
      max_tokens: 700,
      messages: [{ role: 'system', content: systemPrompt }, ...history],
    }),
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
  if (!response.ok || !response.body) {
    const detail = await busyDetail(response);
    if (BUSY_STATUSES.has(response.status)) {
      const busy = new UpstreamBusyError(response.status, detail);
      busy.retryAfterMs = retryAfterMs(response) || retryHintFromDetail(detail);
      throw busy;
    }
    throw new Error(`upstream ${response.status}${detail === '' ? '' : `: ${detail}`}`);
  }
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (payload === '[DONE]') return text;
      try {
        const delta = JSON.parse(payload)?.choices?.[0]?.delta?.content;
        if (typeof delta === 'string') text += delta;
      } catch { /* keep streaming */ }
    }
  }
  return text;
}

/**
 * Streamed completion with bounded retry. The keyless upstream serves one
 * request per IP, so a second send while the first is still finishing comes
 * back 429; a short wait is usually enough. After four attempts the caller
 * turns the failure into a sentence Master can read.
 */
export async function streamOnce({ onWait, ...args }) {
  let lastError;
  let waited = 0;
  for (let attempt = 0; attempt <= STREAM_RETRY_DELAYS_MS.length; attempt++) {
    try {
      return await streamAttempt(args);
    } catch (err) {
      if (!(err instanceof UpstreamBusyError)) throw err;
      lastError = err;
      if (attempt === STREAM_RETRY_DELAYS_MS.length) break;
      // The free tier states its own wait ("Retry after 37s"). Honour it, but
      // never sit on one turn for longer than the client will wait.
      const hinted = err.retryAfterMs > 0 ? err.retryAfterMs : (err.status === 402 ? 8_000 : 0);
      const wait = Math.max(STREAM_RETRY_DELAYS_MS[attempt], Math.min(hinted, 55_000));
      if (waited + wait > STREAM_MAX_WAIT_MS) break;
      waited += wait;
      onWait?.(wait, err.detail ?? '');
      await new Promise(resolve => setTimeout(resolve, wait));
    }
  }
  throw lastError;
}

async function handleChat(req, res) {
  if (process.env.FAIRY_PREVIEW_OFFLINE === '1') {
    return json(res, 503, { ok: false, error: 'preview link disabled' });
  }
  const ip = req.socket?.remoteAddress ?? 'unknown';
  if (!allow(ip)) return json(res, 429, { ok: false, error: 'slow down, Master' });

  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    return json(res, 400, { ok: false, error: 'invalid json' });
  }

  const incoming = Array.isArray(body?.messages) ? body.messages : [];
  const history = incoming
    .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-MAX_MESSAGES)
    .map(m => ({ role: m.role, content: m.content.slice(0, MAX_MESSAGE_CHARS) }));
  if (history.length === 0) return json(res, 400, { ok: false, error: 'no messages' });

  const { url, model, key } = upstreamConfig();

  res.statusCode = 200;
  res.setHeader('content-type', 'text/event-stream; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('connection', 'keep-alive');
  res.setHeader('x-accel-buffering', 'no');
  res.flushHeaders?.();

  const send = (payload) => {
    if (res.writableEnded) return;
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  /** Type the answer out so the UI streams it rather than dumping a wall. */
  const emitAnswer = async (text) => {
    const pieces = text.match(/[\s\S]{1,26}/g) ?? [text];
    for (const piece of pieces) {
      send({ delta: piece });
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    send({ text });
    res.write('data: [DONE]\n\n');
    res.end();
  };

  try {
    let systemPrompt = buildSystemPrompt(body?.context);
    const question = [...history].reverse().find(m => m.role === 'user')?.content ?? '';

    let text;
    if (key) {
      // A keyed route can afford a model-driven loop: search, open, follow,
      // answer — as many hops as the budget allows.
      systemPrompt +=
        '\n\nHANDS: you have web_search, web_fetch and web_open. For anything current, or any job with more ' +
        'than one step, call them in sequence — search, open the best result, follow a link if needed — and ' +
        'only then answer. Do not claim to have looked something up without a tool result.';
      ({ text } = await runToolLoop({
        url,
        model,
        key,
        systemPrompt,
        history,
        onToolEvent: (event) => send({ tool: event }),
      }));
    } else {
      // Keyless: one reply per 45 s means the server must do the walking. Search,
      // open the best sources, then let the model write from that evidence.
      if (needsLiveSearch(question)) {
        const gathered = await gatherEvidence(question, (event) => send({ tool: event }));
        if (gathered.evidence.trim() !== '') {
          systemPrompt +=
            `\n\nLIVE INTERNET — gathered this turn (${new Date().toISOString()}), ${gathered.opened} page(s) opened:\n` +
            `${gathered.evidence}\n\n` +
            'Answer from this evidence. Cite the publisher and date. Say plainly what the sources do not cover.';
        }
      }
      text = await streamOnce({
        url,
        model,
        systemPrompt,
        history,
        onWait: (ms, detail) => send({ notice: freeTierNotice(ms, detail) }),
      });
    }

    await emitAnswer(text);
  } catch (err) {
    // A throttled upstream used to end the stream here, which looked exactly
    // like Fairy ignoring Master: no bubble, no text, just nothing. Say it in
    // her voice instead, as a reply, so the log always shows an answer.
    const text = busyReply(err);
    try {
      await emitAnswer(text);
    } catch {
      send({ error: err instanceof Error ? err.message : 'preview link failed' });
      res.end();
    }
  }
}

const geoCache = new Map();

// ── Internet hands (preview) ────────────────────────────────────────────────
// The model cannot browse on its own; these three tools run HERE, in the dev
// server, and their results are fed back as tool messages. Nothing is simulated:
// every string returned came off the wire this session, and it is labelled with
// its source and timestamp.
//
// Search index: Google News RSS (current headlines with publisher + date) and
// the Wikipedia API (encyclopedic). Page reading: a direct GET, HTML reduced to
// text. General web ranking is deliberately not faked — if those two indexes do
// not know something, Fairy says so.

const FETCH_TIMEOUT_MS = 12_000;
const FETCH_MAX_BYTES = 512 * 1024;
const EXTRACT_MAX_CHARS = 6_000;

const WEB_TOOL_DECLARATIONS = [
  {
    type: 'function',
    function: {
      name: 'web_search',
      description:
        'Search the live internet. Returns recent news items (title, publisher, date, link) from Google News ' +
        'and encyclopedic matches from Wikipedia. Use for anything time-sensitive or beyond training data.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: 'search terms', minLength: 1, maxLength: 200 } },
        required: ['query'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_fetch',
      description:
        'Fetch one public http(s) page and return its readable text (scripts and markup stripped, capped). ' +
        'Use after web_search to read a specific source, or on a URL Master named.',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: 'absolute http(s) URL', minLength: 8, maxLength: 2000 } },
        required: ['url'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_open',
      description:
        'Open a page as a reader and return its text plus the links on it. Use this to move around the web: ' +
        'open a page, pick a link that looks relevant, then web_fetch it. Chains of open → read → open are expected.',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: 'absolute http(s) URL', minLength: 8, maxLength: 2000 } },
        required: ['url'],
        additionalProperties: false,
      },
    },
  },
];

/** Reject anything that is not a public http(s) destination. */
export function assertPublicUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('not a valid absolute URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('only http(s) URLs are fetchable');
  const host = url.hostname.toLowerCase();
  const blockedHost =
    host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') ||
    host.endsWith('.local') || host === '[::1]' || host === '::1' || host.endsWith('.onion') ||
    /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host === '0.0.0.0';
  if (blockedHost) throw new Error('destination is not on the public internet');
  return url;
}

function htmlToText(html) {
  return html
    .replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|br)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

async function readTextBody(response, limit) {
  const reader = response.body?.getReader();
  if (!reader) return (await response.text()).slice(0, limit);
  const decoder = new TextDecoder();
  let total = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += decoder.decode(value, { stream: true });
    if (total.length >= limit) { await reader.cancel().catch(() => {}); break; }
  }
  return total.slice(0, limit);
}

export function extractTitle(html) {
  const og = /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(html);
  const t = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return htmlToText(og?.[1] ?? t?.[1] ?? '').slice(0, 160);
}

export function parseLinks(html, base, limit = 24) {
  let root;
  try { root = new URL(base); } catch { return []; }
  const seen = new Set();
  const out = [];
  for (const m of html.matchAll(/<a\s[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const label = htmlToText(m[2] ?? '').replace(/\s+/g, ' ').trim();
    if (label.length < 2) continue;
    let url;
    try { url = new URL(m[1] ?? '', root); } catch { continue; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
    const key = url.toString();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ text: label.slice(0, 120), href: key });
    if (out.length >= limit) break;
  }
  return out;
}

/** Reader-mode browse: text plus links, no scripts executed. */
export async function browsePage(rawUrl) {
  const url = assertPublicUrl(rawUrl.trim());
  const signal = typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(12_000) : undefined;
  const res = await fetch(url.toString(), {
    redirect: 'follow',
    headers: { accept: 'text/html,application/xhtml+xml,text/plain;q=0.9', 'user-agent': 'Fairy/1.3 (+reader)' },
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url.hostname}`);
  const type = res.headers.get('content-type') ?? '';
  const body = await readTextBody(res, 512 * 1024);
  const isHtml = /html|xml/i.test(type);
  const text = (isHtml ? htmlToText(body) : body).replace(/\n{3,}/g, '\n\n').trim().slice(0, 6_000);
  if (text === '') throw new Error('page returned no readable text');
  return {
    url: url.toString(),
    title: isHtml ? (extractTitle(body) || url.hostname) : url.hostname,
    text,
    links: isHtml ? parseLinks(body, url.toString()) : [],
    at: new Date().toISOString(),
  };
}

function unaugmentGoogleLink(link) {
  // Google News links are redirect wrappers; keep them, but prefer the publisher
  // when the feed exposes one.
  return typeof link === 'string' ? link.slice(0, 500) : '';
}

/**
 * The two index calls behind search, kept structured as well as rendered, so a
 * caller can decide WHICH result to open next (multi-step browsing) instead of
 * only reading a blob of text.
 */
export async function searchCandidates(query) {
  const q = query.trim().slice(0, 200);
  if (q === '') throw new Error('empty query');
  const stamp = new Date().toISOString();
  const out = [`web_search("${q}") at ${stamp}`];
  const candidates = [];

  const newsUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;
  const wikiUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&format=json&srlimit=5`;

  const [newsRes, wikiRes] = await Promise.allSettled([
    fetch(newsUrl, { headers: { accept: 'application/rss+xml' }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) }),
    fetch(wikiUrl, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) }),
  ]);

  if (newsRes.status === 'fulfilled' && newsRes.value.ok) {
    const xml = await readTextBody(newsRes.value, FETCH_MAX_BYTES);
    const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 8);
    const rows = [];
    for (const m of items) {
      const block = m[1] ?? '';
      const title = htmlToText(block.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '').slice(0, 160);
      const link = unaugmentGoogleLink(block.match(/<link>([\s\S]*?)<\/link>/)?.[1] ?? '');
      const date = (block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] ?? '').slice(0, 31);
      const source = htmlToText(block.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1] ?? '').slice(0, 40);
      rows.push(`- ${title} | ${source} | ${date} | ${link}`);
      if (link !== '') candidates.push({ title, url: link, source, date, kind: 'news' });
    }
    out.push(rows.length > 0 ? `NEWS (Google News, live):\n${rows.join('\n')}` : 'NEWS: no items returned.');
  } else {
    out.push('NEWS: feed unavailable.');
  }

  if (wikiRes.status === 'fulfilled' && wikiRes.value.ok) {
    const data = await wikiRes.value.json().catch(() => null);
    const hits = Array.isArray(data?.query?.search) ? data.query.search.slice(0, 5) : [];
    const rows = [];
    for (const h of hits) {
      const title = String(h.title).slice(0, 120);
      const url = `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`;
      rows.push(`- ${title} — ${htmlToText(String(h.snippet ?? '')).slice(0, 220)} | ${url}`);
      candidates.push({ title, url, source: 'Wikipedia', date: '', kind: 'wiki' });
    }
    out.push(rows.length > 0 ? `ENCYCLOPEDIC (Wikipedia):\n${rows.join('\n')}` : 'ENCYCLOPEDIC: no matches.');
  } else {
    out.push('ENCYCLOPEDIC: unavailable.');
  }

  out.push('Cite the publisher and date above. If these do not answer the question, say so instead of filling gaps.');
  return { query: q, evidence: out.join('\n\n'), candidates };
}

async function webSearch(query) {
  const { evidence } = await searchCandidates(query);
  return evidence;
}

async function webFetch(rawUrl) {
  const url = assertPublicUrl(rawUrl.trim());
  const response = await fetch(url.toString(), {
    redirect: 'follow',
    headers: { accept: 'text/html,application/xhtml+xml,text/plain;q=0.9', 'user-agent': 'FairyPreview/0.9 (+read-only)' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${url.hostname}`);
  const type = response.headers.get('content-type') ?? '';
  const body = await readTextBody(response, FETCH_MAX_BYTES);
  const text = /html|xml/.test(type) ? htmlToText(body) : body;
  const cleaned = text.replace(/\n{3,}/g, '\n\n').trim().slice(0, EXTRACT_MAX_CHARS);
  if (cleaned === '') throw new Error('page returned no readable text');
  return `web_fetch(${url.toString()}) at ${new Date().toISOString()}\nsource: ${url.hostname} · ${type || 'unknown type'}\n\n${cleaned}`;
}

/** Run one tool call. Throws a model-facing error on refusal/failure. */
export async function executeWebTool(name, rawArgs) {
  let args;
  try {
    args = typeof rawArgs === 'string' ? JSON.parse(rawArgs) : (rawArgs ?? {});
  } catch {
    throw new Error('arguments are not valid JSON');
  }
  if (name === 'web_search') {
    const query = typeof args?.query === 'string' ? args.query : '';
    return webSearch(query);
  }
  if (name === 'web_fetch') {
    const url = typeof args?.url === 'string' ? args.url : '';
    if (url === '') throw new Error('url is required');
    return webFetch(url);
  }
  if (name === 'web_open') {
    const url = typeof args?.url === 'string' ? args.url : '';
    if (url === '') throw new Error('url is required');
    const page = await browsePage(url);
    const links = page.links.slice(0, 12).map(l => `  - ${l.text} — ${l.href}`).join('\n');
    return [
      `PAGE: ${page.title}`,
      `URL: ${page.url}`,
      `READ AT: ${page.at}`,
      '',
      page.text,
      '',
      links === '' ? 'LINKS: none on this page.' : `LINKS (open one with web_fetch):\n${links}`,
    ].join('\n').slice(0, 14_000);
  }
  throw new Error(`unknown tool '${name}'`);
}

const TOOL_ROUNDS = 6;
/** Wall-clock ceiling for one multi-step turn, so a slow route cannot stall it. */
const TOOL_BUDGET_MS = 120_000;
const TOOL_LABELS = { web_search: 'web search', web_fetch: 'page fetch', web_open: 'browser' };

/**
 * Ask the model with tools attached. Tool results are fed back until the model
 * answers, then the final text is returned whole (the caller chunks it out).
 */
/**
 * Keyless multi-step gather: search, then open the best results and read them.
 *
 * Without a provider key the upstream allows one reply per 45 s, so a
 * model-driven loop would take minutes per answer. Instead the server takes
 * the hops itself — search, then read the top news article and the top
 * encyclopedic page — and hands the combined evidence to a single model call.
 * It is still real browsing: every string came off the wire this turn, and each
 * hop is announced to the UI as a tool event so the work is visible.
 */
export async function gatherEvidence(question, emit, budgetMs = 25_000) {
  const deadline = Date.now() + budgetMs;
  const parts = [];
  const opened = [];
  const announce = (name, status, summary, extra = {}) => {
    emit?.({ name, label: TOOL_LABELS[name] ?? name, status, summary: String(summary ?? '').slice(0, 120), ...extra });
  };

  const explicit = /(https?:\/\/[^\s<>"']+)/.exec(question)?.[1];
  if (explicit !== undefined) {
    const started = Date.now();
    announce('web_open', 'start', explicit);
    try {
      const page = await browsePage(explicit);
      opened.push(page);
      parts.push(`OPENED FROM MASTER: ${page.title} — ${page.url}\n${page.text.slice(0, 4_000)}`);
      announce('web_open', 'ok', explicit, { durationMs: Date.now() - started });

      // Follow one same-site link: Master pointed at a page, so read the part of
      // it that continues the story rather than searching for something else.
      const host = new URL(page.url).hostname;
      const next = page.links.find((link) => {
        try { return new URL(link.href).hostname === host; } catch { return false; }
      });
      if (next !== undefined && Date.now() < deadline) {
        const hop = Date.now();
        announce('web_open', 'start', next.href);
        try {
          const followed = await browsePage(next.href);
          opened.push(followed);
          parts.push(`FOLLOWED: ${followed.title} — ${followed.url}\n${followed.text.slice(0, 3_000)}`);
          announce('web_open', 'ok', next.href, { durationMs: Date.now() - hop });
        } catch (err) {
          announce('web_open', 'error', next.href, { durationMs: Date.now() - hop });
          parts.push(`FOLLOW FAILED: ${next.href} — ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    } catch (err) {
      announce('web_open', 'error', explicit, { durationMs: Date.now() - started });
      parts.push(`OPEN FAILED: ${explicit} — ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // A pasted URL is the assignment: do not also search and dilute it.
  if (explicit === undefined && Date.now() < deadline) {
    const started = Date.now();
    announce('web_search', 'start', question);
    try {
      const { evidence, candidates } = await searchCandidates(question.slice(0, 200));
      parts.push(evidence);
      announce('web_search', 'ok', question, { durationMs: Date.now() - started });

      // Read the best news item and the best encyclopedic page: two independent
      // sources, both current, so the answer can be checked against itself.
      const news = candidates.filter(c => c.kind === 'news').slice(0, 1);
      const wiki = candidates.filter(c => c.kind === 'wiki').slice(0, 1);
      for (const target of [...news, ...wiki]) {
        if (Date.now() >= deadline) break;
        const hop = Date.now();
        announce('web_open', 'start', target.url);
        try {
          const page = await browsePage(target.url);
          opened.push(page);
          parts.push(
            `READ (${target.source}${target.date === '' ? '' : ` · ${target.date}`}): ${page.title} — ${page.url}\n` +
            page.text.slice(0, 4_000),
          );
          announce('web_open', 'ok', target.url, { durationMs: Date.now() - hop });
        } catch (err) {
          announce('web_open', 'error', target.url, { durationMs: Date.now() - hop });
          parts.push(`READ FAILED: ${target.url} — ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    } catch (err) {
      announce('web_search', 'error', question, { durationMs: Date.now() - started });
      parts.push(`SEARCH FAILED: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return { evidence: parts.join('\n\n'), opened: opened.length };
}

/**
 * One JSON completion with the same busy-status retry as the streamed path.
 * The keyless upstream serves one request per IP, and a tool loop issues
 * several in a row — without this, multi-step work dies on the second hop.
 */
async function postChatJson({ url, model, key, body, onWait }) {
  let lastError;
  for (let attempt = 0; attempt <= STREAM_RETRY_DELAYS_MS.length; attempt++) {
    const headers = { 'content-type': 'application/json', accept: 'application/json' };
    if (key) headers.authorization = `Bearer ${key}`;
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    }).catch(err => err);
    if (response instanceof Error) {
      lastError = new Error(`upstream unreachable: ${response.message}`);
      if (attempt === STREAM_RETRY_DELAYS_MS.length) break;
      await new Promise(resolve => setTimeout(resolve, STREAM_RETRY_DELAYS_MS[attempt]));
      continue;
    }
    if (!response.ok) {
      const detail = await busyDetail(response);
      if (BUSY_STATUSES.has(response.status)) {
        const busy = new UpstreamBusyError(response.status, detail);
        busy.retryAfterMs = retryAfterMs(response) || retryHintFromDetail(detail);
        lastError = busy;
        if (attempt === STREAM_RETRY_DELAYS_MS.length) break;
        const hinted = busy.retryAfterMs > 0 ? busy.retryAfterMs : (response.status === 402 ? 8_000 : 0);
        const wait = Math.max(STREAM_RETRY_DELAYS_MS[attempt], Math.min(hinted, 55_000));
        onWait?.(wait, detail);
        await new Promise(resolve => setTimeout(resolve, wait));
        continue;
      }
      throw new Error(`upstream ${response.status}${detail === '' ? '' : `: ${detail}`}`);
    }
    return response.json().catch(() => null);
  }
  throw lastError;
}

/**
 * Tool loop for the preview — available with or without a key.
 *
 * Runs until the model answers in prose or the round/time budget is spent. The
 * last call is sent without tools, so Master always gets text rather than
 * "rounds exhausted". Every tool event streams to the UI as it happens, which
 * is what makes the multi-step work visible instead of a long silence.
 */
async function runToolLoop({ url, model, key, systemPrompt, history, onToolEvent }) {
  const messages = [{ role: 'system', content: systemPrompt }, ...history];
  const events = [];
  const startedAt = Date.now();
  let batches = 0;
  let lastEmpty = false;

  for (let round = 0; round <= TOOL_ROUNDS; round += 1) {
    const outOfRounds = round >= TOOL_ROUNDS || Date.now() - startedAt > TOOL_BUDGET_MS;
    const body = {
      model,
      stream: false,
      temperature: 0.6,
      max_tokens: 900,
      messages,
      ...(outOfRounds ? {} : { tools: WEB_TOOL_DECLARATIONS, tool_choice: 'auto' }),
    };
    const payload = await postChatJson({ url, model, key, body });
    const choice = payload?.choices?.[0];
    if (!choice) throw new Error('upstream returned no choice');

    const calls = Array.isArray(choice.message?.tool_calls) ? choice.message.tool_calls : [];
    if (calls.length === 0) {
      const text = typeof choice.message?.content === 'string' ? choice.message.content : '';
      if (text.trim() === '') {
        lastEmpty = true;
        break;
      }
      return { text, events };
    }

    if (outOfRounds) {
      // The model still wants tools with no budget left. Keep its prose if any.
      const text = typeof choice.message?.content === 'string' ? choice.message.content : '';
      if (text.trim() !== '') return { text, events };
      lastEmpty = true;
      break;
    }

    batches += 1;
    messages.push(choice.message);
    for (const call of calls.slice(0, 3)) {
      const name = call?.function?.name ?? 'unknown';
      const label = TOOL_LABELS[name] ?? name;
      let argsPreview = '';
      try { argsPreview = String(JSON.parse(call?.function?.arguments ?? '{}')?.query ?? JSON.parse(call?.function?.arguments ?? '{}')?.url ?? ''); } catch { /* preview only */ }
      const announce = { name, label, status: 'start', summary: argsPreview.slice(0, 120) };
      events.push(announce);
      onToolEvent?.(announce);
      const started = Date.now();
      let content;
      try {
        content = await executeWebTool(name, call?.function?.arguments);
        const okEvent = { name, label, status: 'ok', durationMs: Date.now() - started, summary: argsPreview.slice(0, 120) };
        events.push(okEvent);
        onToolEvent?.(okEvent);
      } catch (err) {
        content = `TOOL ERROR: ${err instanceof Error ? err.message : String(err)}`;
        const errEvent = { name, label, status: 'error', durationMs: Date.now() - started, summary: content.slice(0, 120) };
        events.push(errEvent);
        onToolEvent?.(errEvent);
      }
      messages.push({ role: 'tool', tool_call_id: call?.id ?? `call_${round}`, content: content.slice(0, 12_000) });
    }
  }

  if (lastEmpty && batches > 0) {
    // Tools ran, but the route would not write prose. Say what was done rather
    // than losing the turn: honest, and Master can ask for the detail.
    return {
      text: `I ran ${batches} tool ${batches === 1 ? 'pass' : 'passes'} but the route returned no text to go with them. Ask me again and I will summarise what came back, or link a provider key in Providers for a route that writes.`,
      events,
    };
  }
  throw new Error('the route returned an empty answer');
}

async function handleReverseGeo(req, res, query) {
  const lat = Number(query.get('lat'));
  const lon = Number(query.get('lon'));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return json(res, 400, { ok: false, error: 'bad coordinates' });
  }
  const cacheKey = `${lat.toFixed(3)},${lon.toFixed(3)}`;
  const cached = geoCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 10 * 60_000) return json(res, 200, cached.data);

  const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=en`;
  const upstream = await fetch(url, { signal: AbortSignal.timeout(GEO_TIMEOUT_MS) }).catch(err => err);
  if (upstream instanceof Error || !upstream.ok) {
    return json(res, 502, { ok: false, error: 'geocoder unavailable' });
  }
  const data = await upstream.json().catch(() => null);
  if (!data) return json(res, 502, { ok: false, error: 'geocoder returned no data' });

  const payload = {
    ok: true,
    location: {
      city: data.city || data.locality || data.principalSubdivision || null,
      region: data.principalSubdivision || null,
      country: data.countryName || null,
      countryCode: data.countryCode || null,
      latitude: lat,
      longitude: lon,
      source: 'device',
    },
  };
  geoCache.set(cacheKey, { at: Date.now(), data: payload });
  return json(res, 200, payload);
}

/**
 * Vite plugin: mounts /api on the dev server only. `configureServer` is not
 * called for `vite build`, so the packaged app never contains these routes.
 */
export function previewApiPlugin() {
  return {
    name: 'fairy-preview-api',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/api', async (req, res, next) => {
        const url = new URL(req.url ?? '/', 'http://preview.local');
        try {
          if (url.pathname === '/health' && req.method === 'GET') {
            const { model, demoModel } = upstreamConfig();
            return json(res, 200, {
              ok: process.env.FAIRY_PREVIEW_OFFLINE !== '1',
              mode: process.env.FAIRY_PREVIEW_OFFLINE === '1' ? 'offline' : 'live',
              model,
              // True = the free keyless public model is answering (see previewBrain).
              demoModel,
              chat: true,
              reverseGeo: true,
              web: true,
              tools: ['web_search', 'web_fetch', 'web_open', 'research', 'reminder', 'task'],
              multiStep: true,
              browse: true,
              tasks: true,
            });
          }
          if (url.pathname === '/chat' && req.method === 'POST') return await handleChat(req, res);
          if (url.pathname === '/geo/reverse' && req.method === 'GET') return await handleReverseGeo(req, res, url.searchParams);
          if (url.pathname === '/search' && req.method === 'GET') {
            const q = url.searchParams.get('q') ?? '';
            if (q.trim() === '') return json(res, 400, { ok: false, error: 'q is required' });
            const result = await webSearch(q).catch(err => `SEARCH FAILED: ${err instanceof Error ? err.message : String(err)}`);
            const failed = result.startsWith('SEARCH FAILED');
            return json(res, failed ? 502 : 200, { ok: !failed, result });
          }
          if (url.pathname === '/browse' && req.method === 'GET') {
            const target = url.searchParams.get('url') ?? '';
            if (target.trim() === '') return json(res, 400, { ok: false, error: 'url is required' });
            try {
              const page = await browsePage(target);
              return json(res, 200, { ok: true, page });
            } catch (err) {
              return json(res, 502, { ok: false, error: err instanceof Error ? err.message : String(err) });
            }
          }
          if (url.pathname === '/fetch' && req.method === 'GET') {
            const target = url.searchParams.get('url') ?? '';
            const result = await webFetch(target).catch(err => `FETCH FAILED: ${err instanceof Error ? err.message : String(err)}`);
            const failed = result.startsWith('FETCH FAILED');
            return json(res, failed ? 502 : 200, { ok: !failed, result });
          }
          return json(res, 404, { ok: false, error: 'unknown preview route' });
        } catch (err) {
          if (!res.headersSent) json(res, 500, { ok: false, error: err instanceof Error ? err.message : 'preview error' });
          else res.end();
        }
      });
    },
  };
}
