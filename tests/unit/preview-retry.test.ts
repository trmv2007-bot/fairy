import { describe, it, expect, vi, afterEach } from 'vitest';
import { busyReply, streamOnce, UpstreamBusyError } from '../../server/preview-api.mjs';

const args = {
  url: 'https://upstream.test/v1/chat',
  model: 'test-model',
  systemPrompt: 'be brief',
  history: [{ role: 'user', content: 'say visible' }],
};

/** A well-formed upstream SSE body carrying one delta then [DONE]. */
function sse(text: string): Response {
  const body = `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`;
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function busy429(): Response {
  return new Response(
    JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'Your previous request is still running.' } }),
    { status: 429, headers: { 'content-type': 'application/json' } },
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('preview upstream retry (v1.3.2)', () => {
  it('retries a 429 and returns the reply instead of ending the stream empty', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(busy429())
      .mockResolvedValueOnce(sse('visible'));
    vi.stubGlobal('fetch', fetchMock);

    const pending = streamOnce(args);
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(pending).resolves.toBe('visible');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('gives up after four attempts with a busy error rather than hanging', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => busy429());
    vi.stubGlobal('fetch', fetchMock);

    const pending = streamOnce(args);
    const settled = expect(pending).rejects.toBeInstanceOf(UpstreamBusyError);
    await vi.advanceTimersByTimeAsync(40_000);
    await settled;
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('does not retry a genuine rejection such as a bad request', async () => {
    const fetchMock = vi.fn(async () => new Response('{"error":"bad model"}', { status: 400 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(streamOnce(args)).rejects.toThrow(/upstream 400/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('busyReply (visible fallback, v1.3.2)', () => {
  it('explains the concurrency limit in Fairy’s voice', () => {
    const reply = busyReply(new UpstreamBusyError(429, 'RATE_LIMITED — Your previous request is still running.'));
    expect(reply).toContain('still finishing my previous reply');
    expect(reply).toContain('nothing was lost');
    expect(reply).toContain('45 seconds');
  });

  it('distinguishes a free-tier quota from other outages', () => {
    expect(busyReply(new UpstreamBusyError(402, 'FREE_LIMIT'))).toContain('one reply a minute');
    expect(busyReply(new Error('upstream 503'))).toContain('busy right now');
    expect(busyReply(new Error('socket hang up'))).toContain('Nothing was sent to a model');
  });
});
