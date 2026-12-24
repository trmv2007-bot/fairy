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

/** Which brain answers in the preview; `demoModel` is true only for the free keyless public upstream. */
export function previewBrain(env?: Record<string, string | undefined>): {
  url: string;
  model: string;
  key: string;
  demoModel: boolean;
};

export function executeWebTool(name: string, rawArgs: unknown): Promise<string>;

export function assertPublicUrl(raw: string): URL;

export function previewApiPlugin(): {
  name: string;
  apply: 'serve';
  configureServer(server: unknown): void;
};

export class UpstreamBusyError extends Error {
  constructor(status: number, detail?: string);
  status: number;
  detail: string;
  retryAfterMs?: number;
}

export function retryHintFromDetail(detail: string): number;
export function freeTierNotice(ms: number, detail?: string): string;
export function busyReply(err: unknown): string;

export interface SearchCandidate {
  title: string;
  url: string;
  source: string;
  date: string;
  kind: 'news' | 'wiki';
}

export function searchCandidates(query: string): Promise<{
  query: string;
  evidence: string;
  candidates: SearchCandidate[];
}>;

export function gatherEvidence(
  question: string,
  emit?: (event: { name: string; label?: string; status: string; summary?: string; durationMs?: number }) => void,
  budgetMs?: number,
): Promise<{ evidence: string; opened: number }>;

export function streamOnce(args: {
  url: string;
  model: string;
  systemPrompt: string;
  history: { role: string; content: string }[];
  onWait?: (ms: number, detail: string) => void;
}): Promise<string>;
