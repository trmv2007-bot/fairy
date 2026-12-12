// Real-world location for the H.D.D. readouts.
//
// Priority of truth:
//   1. 'device'   — coordinates the user's own browser/OS returned (preview).
//   2. 'network'  — IP geolocation in the Electron main process (this machine).
//   3. 'timezone' — IANA timezone only; the city label is derived from it.
//   4. 'none'     — no signal at all. Never guessed.
//
// Nothing here invents a place. If the network lookup fails, the fix degrades to
// the timezone and says so, and the UI labels the source accordingly.

export type LocationSource = 'device' | 'network' | 'timezone' | 'none';

export interface LocationFix {
  city: string | null;
  region: string | null;
  country: string | null;
  countryCode: string | null;
  latitude: number | null;
  longitude: number | null;
  timezone: string | null;
  source: LocationSource;
  capturedAt: string;
}

export interface LocationDeps {
  fetch: typeof fetch;
  now?: () => number;
  /** Cache lifetime for network lookups. */
  ttlMs?: number;
  timeoutMs?: number;
}

const NETWORK_URL = 'https://ipwho.is/';
const DEFAULT_TTL_MS = 30 * 60_000;
const DEFAULT_TIMEOUT_MS = 6_000;

/** Legacy IANA aliases still returned by some runtimes. */
const TIMEZONE_ALIASES: Record<string, string> = {
  calcutta: 'Kolkata',
  saigon: 'Ho Chi Minh City',
  rangoon: 'Yangon',
  katmandu: 'Kathmandu',
  asmera: 'Asmara',
  barnaul: 'Barnaul',
};

export function systemTimezone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/** A place we can honestly claim from the timezone alone. */
export function timezoneFix(timezone: string | null = systemTimezone(), now: number = Date.now()): LocationFix {
  const cityPart = timezone?.split('/').pop() ?? null;
  const rawCity = cityPart ? cityPart.replace(/_/g, ' ') : null;
  const city = rawCity ? TIMEZONE_ALIASES[rawCity.toLowerCase()] ?? rawCity : null;
  return {
    city,
    region: null,
    country: null,
    countryCode: null,
    latitude: null,
    longitude: null,
    timezone,
    source: city ? 'timezone' : 'none',
    capturedAt: new Date(now).toISOString(),
  };
}

function asText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function asCoord(value: unknown, limit: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > limit) return null;
  return value;
}

/** ipwho.is payload → fix. Returns null when the payload has no usable place. */
export function parseIpWho(payload: unknown, now: number = Date.now()): LocationFix | null {
  if (payload === null || typeof payload !== 'object') return null;
  const data = payload as Record<string, unknown>;
  if (data.success === false) return null;

  const city = asText(data.city);
  const country = asText(data.country);
  if (city === null && country === null) return null;

  const tz = data.timezone;
  const timezone = tz !== null && typeof tz === 'object'
    ? asText((tz as Record<string, unknown>).id)
    : asText(tz);

  return {
    city,
    region: asText(data.region),
    country,
    countryCode: asText(data.country_code),
    latitude: asCoord(data.latitude, 90),
    longitude: asCoord(data.longitude, 180),
    timezone: timezone ?? systemTimezone(),
    source: 'network',
    capturedAt: new Date(now).toISOString(),
  };
}

/** `/api/geo/reverse` payload → fix (coordinates come from the user's device). */
export function parseReverseGeo(payload: unknown, now: number = Date.now()): LocationFix | null {
  if (payload === null || typeof payload !== 'object') return null;
  const body = payload as Record<string, unknown>;
  const loc = body.location;
  if (body.ok !== true || loc === null || typeof loc !== 'object') return null;
  const data = loc as Record<string, unknown>;
  const city = asText(data.city);
  if (city === null) return null;
  return {
    city,
    region: asText(data.region),
    country: asText(data.country),
    countryCode: asText(data.countryCode),
    latitude: asCoord(data.latitude, 90),
    longitude: asCoord(data.longitude, 180),
    timezone: systemTimezone(),
    source: 'device',
    capturedAt: new Date(now).toISOString(),
  };
}

let cache: { at: number; fix: LocationFix } | null = null;
let inflight: Promise<LocationFix> | null = null;

/** Network lookup with a 30-minute cache and a single in-flight request. */
export async function lookupNetworkLocation(deps: LocationDeps): Promise<LocationFix> {
  const now = deps.now?.() ?? Date.now();
  const ttl = deps.ttlMs ?? DEFAULT_TTL_MS;
  if (cache !== null && now - cache.at < ttl) return cache.fix;
  if (inflight !== null) return inflight;

  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const signal = typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined;

  inflight = (async (): Promise<LocationFix> => {
    try {
      const response = await deps.fetch(NETWORK_URL, {
        headers: { accept: 'application/json' },
        ...(signal ? { signal } : {}),
      });
      if (!response.ok) return timezoneFix();
      const payload: unknown = await response.json();
      const fix = parseIpWho(payload, deps.now?.() ?? Date.now());
      if (fix === null) return timezoneFix();
      cache = { at: deps.now?.() ?? Date.now(), fix };
      return fix;
    } catch {
      return timezoneFix();
    } finally {
      inflight = null;
    }
  })();

  return inflight;
}

/** Test hook: forget any cached network fix. */
export function resetLocationCache(): void {
  cache = null;
  inflight = null;
}
