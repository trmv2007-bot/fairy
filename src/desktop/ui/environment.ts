// Browser-side environment probe (preview only).
//
// The packaged app measures hardware in the Electron main process. A browser
// page cannot: it gets a privacy-reduced subset. This module collects exactly
// that subset, never guesses, and marks every approximated figure so the UI can
// label it honestly. Location is the user's real location: timezone-derived by
// default, device coordinates after an explicit "pin" (or when permission is
// already granted), reverse-geocoded through the dev-only /api route.
import type { SystemSnapshot } from '../bridge.js';
import type { LocationFix } from '../../system/location.js';
import { parseReverseGeo, systemTimezone, timezoneFix } from '../../system/location.js';

interface UAData {
  platform?: string;
  getHighEntropyValues?(hints: string[]): Promise<{
    platformVersion?: string;
    architecture?: string;
    bitness?: string;
    model?: string;
  }>;
}

interface BatteryLike {
  level: number;
  charging: boolean;
}

interface ConnectionLike {
  effectiveType?: string;
  downlink?: number;
}

const uaData = (navigator as unknown as { userAgentData?: UAData }).userAgentData;

function chromeVersion(): string {
  return navigator.userAgent.match(/Chrome\/([\d.]+)/)?.[1] ?? '—';
}

function describePlatform(platformVersion?: string): string {
  const platform = uaData?.platform ?? '';
  const ua = navigator.userAgent;
  if (platform === 'Windows') {
    const major = Number.parseInt(platformVersion ?? '', 10);
    return Number.isFinite(major) && major >= 13 ? 'Windows 11' : 'Windows 10/11';
  }
  if (platform === 'macOS' || /Mac OS X/.test(ua)) {
    const version = platformVersion?.split('.')[0];
    return version ? `macOS ${version}` : 'macOS';
  }
  if (platform === 'Linux' || /Linux/.test(ua)) return /Android/.test(ua) ? 'Android' : 'Linux';
  if (platform === 'Android') return 'Android';
  if (/iPhone|iPad|iOS/.test(ua)) return 'iOS';
  return platform || navigator.platform || 'unknown';
}

function readGpu(): string | null {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl') as WebGLRenderingContext | null;
    if (!gl) return null;
    const ext = gl.getExtension('WEBGL_debug_renderer_info') as { UNMASKED_RENDERER_WEBGL: number } | null;
    if (!ext) return null;
    const renderer = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
    return typeof renderer === 'string' && renderer.trim() !== '' ? renderer.trim() : null;
  } catch {
    return null;
  }
}

async function readBattery(): Promise<SystemSnapshot['battery']> {
  const getBattery = (navigator as unknown as { getBattery?: () => Promise<BatteryLike> }).getBattery;
  if (typeof getBattery !== 'function') return null;
  try {
    const b = await getBattery.call(navigator);
    return { hasBattery: true, isCharging: b.charging, percent: Math.round(b.level * 100) };
  } catch {
    return null;
  }
}

let specCache: { at: number; value: SystemSnapshot } | null = null;

/** Real, browser-reportable device facts. Cached for 5 s (poll interval is 10 s). */
export async function readBrowserSpecs(): Promise<SystemSnapshot> {
  const now = Date.now();
  if (specCache !== null && now - specCache.at < 5_000) return specCache.value;

  const deviceMemoryGb = (navigator as unknown as { deviceMemory?: number }).deviceMemory;
  const memoryMb = typeof deviceMemoryGb === 'number' && deviceMemoryGb > 0 ? deviceMemoryGb * 1024 : 0;
  const connection = (navigator as unknown as { connection?: ConnectionLike }).connection;
  const battery = await readBattery();

  let storageQuotaMb: number | undefined;
  let storageUsageMb: number | undefined;
  try {
    const estimate = await navigator.storage?.estimate?.();
    if (estimate?.quota !== undefined) storageQuotaMb = Math.round(estimate.quota / 1e6);
    if (estimate?.usage !== undefined) storageUsageMb = Math.round(estimate.usage / 1e6);
  } catch { /* storage estimate is optional */ }

  let arch = navigator.platform || 'web';
  let platformVersion: string | undefined;
  if (uaData?.getHighEntropyValues) {
    try {
      const high = await uaData.getHighEntropyValues(['architecture', 'bitness', 'platformVersion', 'model']);
      platformVersion = high.platformVersion;
      if (high.architecture) arch = `${high.architecture}${high.bitness ? ` ${high.bitness}-bit` : ''}`;
    } catch { /* high-entropy hints are optional */ }
  }

  const gpu = readGpu();
  const timezone = systemTimezone();
  const connectionText = connection?.effectiveType
    ? `${connection.effectiveType}${typeof connection.downlink === 'number' ? ` · ${connection.downlink} Mb/s` : ''}`
    : undefined;

  const snapshot: SystemSnapshot = {
    platform: 'browser',
    os: describePlatform(platformVersion),
    arch,
    hostname: window.location.hostname || 'localhost',
    user: 'Master',
    cpuModel: 'model not exposed by browser',
    cores: navigator.hardwareConcurrency || 0,
    memoryTotalMb: memoryMb,
    memoryFreeMb: memoryMb,
    memoryApproximate: true,
    uptimeHours: +(performance.now() / 3.6e6).toFixed(2),
    uptimeIsSession: true,
    battery,
    displays: [{ width: window.innerWidth, height: window.innerHeight }],
    screen: { width: window.screen.width, height: window.screen.height, dpr: window.devicePixelRatio },
    networkInterfaces: 0,
    runtime: { node: '—', electron: 'preview', chrome: chromeVersion() },
    generatedAt: new Date().toISOString(),
    source: 'browser',
    ...(timezone !== null ? { timezone } : {}),
    locale: navigator.language,
    ...(gpu !== null ? { gpu } : {}),
    ...(storageQuotaMb !== undefined ? { storageQuotaMb } : {}),
    ...(storageUsageMb !== undefined ? { storageUsageMb } : {}),
    ...(connectionText !== undefined ? { connection: connectionText } : {}),
  };

  specCache = { at: now, value: snapshot };
  return snapshot;
}

// ── Location ────────────────────────────────────────────────────────────────

const GEO_TIMEOUT_MS = 9_000;
const LOCATION_TTL_MS = 10 * 60_000;
let locationCache: { at: number; fix: LocationFix } | null = null;
let inflight: Promise<LocationFix> | null = null;

function devicePosition(timeoutMs: number): Promise<{ latitude: number; longitude: number } | null> {
  if (typeof navigator.geolocation?.getCurrentPosition !== 'function') return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: { latitude: number; longitude: number } | null): void => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    try {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          window.clearTimeout(timer);
          finish({ latitude: pos.coords.latitude, longitude: pos.coords.longitude });
        },
        () => {
          window.clearTimeout(timer);
          finish(null);
        },
        { enableHighAccuracy: false, timeout: timeoutMs, maximumAge: LOCATION_TTL_MS },
      );
    } catch {
      window.clearTimeout(timer);
      finish(null);
    }
  });
}

async function reverseGeocode(lat: number, lon: number): Promise<LocationFix | null> {
  try {
    const geoSignal = typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(8_000) : null;
    const res = await fetch(`/api/geo/reverse?lat=${lat}&lon=${lon}`, {
      ...(geoSignal !== null ? { signal: geoSignal } : {}),
    });
    if (!res.ok) return null;
    return parseReverseGeo(await res.json());
  } catch {
    return null;
  }
}

async function permissionGranted(): Promise<boolean> {
  try {
    const status = await navigator.permissions?.query({ name: 'geolocation' as PermissionName });
    return status?.state === 'granted';
  } catch {
    return false;
  }
}

/**
 * Resolve the user's real location. `force` is only set from an explicit click,
 * so the page never asks for geolocation permission unprompted.
 */
export async function resolveLocation(force = false): Promise<LocationFix> {
  if (!force && locationCache !== null && Date.now() - locationCache.at < LOCATION_TTL_MS) {
    return locationCache.fix;
  }
  if (inflight !== null) return inflight;

  inflight = (async (): Promise<LocationFix> => {
    const mayAsk = force || (await permissionGranted());
    if (!mayAsk) return timezoneFix();

    const coords = await devicePosition(GEO_TIMEOUT_MS);
    if (coords === null) return timezoneFix();

    const fix = await reverseGeocode(coords.latitude, coords.longitude);
    const resolved: LocationFix = fix ?? {
      ...timezoneFix(),
      latitude: coords.latitude,
      longitude: coords.longitude,
      source: 'device',
    };
    locationCache = { at: Date.now(), fix: resolved };
    return resolved;
  })();

  try {
    return await inflight;
  } finally {
    inflight = null;
  }
}

/** Cached fix for synchronous renderers; null until the first resolve. */
export function cachedLocation(): LocationFix | null {
  return locationCache?.fix ?? null;
}

/** Refresh after an explicit user gesture (the "pin" button). */
export async function refineLocation(): Promise<LocationFix> {
  const fix = await resolveLocation(true);
  return fix;
}
