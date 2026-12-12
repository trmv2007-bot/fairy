import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  parseIpWho,
  parseReverseGeo,
  timezoneFix,
  lookupNetworkLocation,
  resetLocationCache,
  timezoneFix as tzFix,
} from '../../src/system/location.js';
import { buildSystemPrompt } from '../../server/preview-api.mjs';

describe('location fixes', () => {
  beforeEach(() => {
    resetLocationCache();
  });

  it('parses a real ipwho.is payload into a network fix', () => {
    const fix = parseIpWho({
      success: true,
      city: 'Kolkata',
      region: 'West Bengal',
      country: 'India',
      country_code: 'IN',
      latitude: 22.5726,
      longitude: 88.3639,
      timezone: { id: 'Asia/Kolkata' },
    });
    expect(fix).not.toBeNull();
    expect(fix?.city).toBe('Kolkata');
    expect(fix?.source).toBe('network');
    expect(fix?.timezone).toBe('Asia/Kolkata');
    expect(fix?.latitude).toBeCloseTo(22.5726);
  });

  it('refuses a failed or placeless payload instead of guessing', () => {
    expect(parseIpWho({ success: false })).toBeNull();
    expect(parseIpWho({ success: true, city: '', country: '' })).toBeNull();
    expect(parseIpWho(null)).toBeNull();
    expect(parseIpWho('nonsense')).toBeNull();
  });

  it('rejects out-of-range coordinates', () => {
    const fix = parseIpWho({ success: true, city: 'X', latitude: 999, longitude: -999 });
    expect(fix?.latitude).toBeNull();
    expect(fix?.longitude).toBeNull();
  });

  it('falls back to the timezone place and labels the source', () => {
    const fix = timezoneFix('Asia/Kolkata');
    expect(fix.city).toBe('Kolkata');
    expect(fix.source).toBe('timezone');
    expect(fix.latitude).toBeNull();
  });

  it('maps legacy timezone aliases', () => {
    expect(tzFix('Asia/Calcutta').city).toBe('Kolkata');
    expect(tzFix('Asia/Saigon').city).toBe('Ho Chi Minh City');
  });

  it('reports no signal when there is no timezone at all', () => {
    const fix = timezoneFix(null);
    expect(fix.source).toBe('none');
    expect(fix.city).toBeNull();
  });

  it('parses a reverse-geocode payload from the preview route', () => {
    const fix = parseReverseGeo({
      ok: true,
      location: { city: 'Pune', region: 'Maharashtra', country: 'India', countryCode: 'IN', latitude: 18.52, longitude: 73.85, source: 'device' },
    });
    expect(fix?.city).toBe('Pune');
    expect(fix?.source).toBe('device');
    expect(parseReverseGeo({ ok: false })).toBeNull();
    expect(parseReverseGeo({ ok: true, location: { city: '' } })).toBeNull();
  });

  it('caches the network lookup and survives an unreachable endpoint', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      success: true, city: 'Kolkata', country: 'India', latitude: 22.5, longitude: 88.3, timezone: { id: 'Asia/Kolkata' },
    }), { status: 200, headers: { 'content-type': 'application/json' } }));

    const first = await lookupNetworkLocation({ fetch: fetchMock as unknown as typeof fetch });
    expect(first.source).toBe('network');
    const second = await lookupNetworkLocation({ fetch: fetchMock as unknown as typeof fetch });
    expect(second.city).toBe('Kolkata');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resetLocationCache();
    const failing = vi.fn(async () => { throw new Error('offline'); });
    const degraded = await lookupNetworkLocation({ fetch: failing as unknown as typeof fetch });
    expect(degraded.source).toBe('timezone');
  });
});

describe('preview system prompt', () => {
  it('states measured facts and labels the source', () => {
    const prompt = buildSystemPrompt({
      timezone: 'Asia/Kolkata',
      device: { os: 'Windows 11', arch: 'x64', hostname: 'study-rig', cores: 16, memoryMb: 8192, gpu: 'RTX 3060', source: 'browser' },
      location: { city: 'Kolkata', region: 'West Bengal', country: 'India', countryCode: 'IN', latitude: 22.5726, longitude: 88.3639, source: 'device' },
    });
    expect(prompt).toContain('Fairy');
    expect(prompt).toContain('Master');
    expect(prompt).toContain('Kolkata');
    expect(prompt).toContain('source: device');
    expect(prompt).toContain('Windows 11');
    expect(prompt).toContain('8192 MB');
    expect(prompt).toContain('browser-reported');
    expect(prompt).toContain('Never invent');
  });

  it('admits when nothing was measured', () => {
    const prompt = buildSystemPrompt(undefined);
    expect(prompt).toContain('No device context was supplied');
  });
});
