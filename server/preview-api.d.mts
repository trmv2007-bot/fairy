// Types for the dev-only preview API (see preview-api.mjs).
export interface PreviewDeviceContext {
  os?: string | null;
  arch?: string | null;
  hostname?: string | null;
  cpuModel?: string | null;
  cores?: number | null;
  memoryMb?: number | null;
  gpu?: string | null;
  screen?: string | null;
  browser?: string | null;
  source?: string | null;
}

export interface PreviewLocationContext {
  city?: string | null;
  region?: string | null;
  country?: string | null;
  countryCode?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  source?: string | null;
}

export interface PreviewContext {
  now?: string | null;
  timezone?: string | null;
  locale?: string | null;
  device?: PreviewDeviceContext;
  location?: PreviewLocationContext;
}

export function buildSystemPrompt(context: PreviewContext | undefined): string;

export function needsLiveSearch(text: string): boolean;

export function executeWebTool(name: string, rawArgs: unknown): Promise<string>;

export function assertPublicUrl(raw: string): URL;

export function previewApiPlugin(): {
  name: string;
  apply: 'serve';
  configureServer(server: unknown): void;
};
