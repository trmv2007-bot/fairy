// Preview memory (browser only).
//
// The packaged app keeps transcripts in SQLite; a browser page has no database,
// so this module keeps the same shape in localStorage. It is deliberately small:
// a rolling transcript and a list of facts Master asked Fairy to keep. Nothing
// leaves the page except the compact digest sent with a chat request.
const MEMORY_KEY = 'fairy.preview.memory.v1';
const TRANSCRIPT_KEY = 'fairy.preview.transcript.v1';
const MAX_FACTS = 40;
const MAX_TRANSCRIPT = 60;

export interface MemoryFact {
  at: number;
  text: string;
}

export interface PreviewMemory {
  facts: MemoryFact[];
}

export interface StoredTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return fallback;
    const parsed: unknown = JSON.parse(raw);
    return parsed === null || typeof parsed !== 'object' ? fallback : (parsed as T);
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private mode or a full quota: memory degrades to session-only.
  }
}

export function loadMemory(): PreviewMemory {
  const stored = readJson<PreviewMemory>(MEMORY_KEY, { facts: [] });
  return { facts: Array.isArray(stored.facts) ? stored.facts.filter(f => typeof f?.text === 'string') : [] };
}

export function addFact(text: string): PreviewMemory {
  const trimmed = text.trim().slice(0, 400);
  if (trimmed === '') return loadMemory();
  const memory = loadMemory();
  const next: PreviewMemory = { facts: [...memory.facts, { at: Date.now(), text: trimmed }].slice(-MAX_FACTS) };
  writeJson(MEMORY_KEY, next);
  return next;
}

export function forgetFacts(): void {
  writeJson(MEMORY_KEY, { facts: [] });
}

export function loadTranscript(): StoredTurn[] {
  const stored = readJson<{ turns?: unknown }>(TRANSCRIPT_KEY, {});
  if (!Array.isArray(stored.turns)) return [];
  return stored.turns.filter((t): t is StoredTurn =>
    t !== null && typeof t === 'object'
    && (t as StoredTurn).role !== undefined
    && typeof (t as StoredTurn).content === 'string'
    && typeof (t as StoredTurn).id === 'string',
  );
}

export function saveTranscript(turns: StoredTurn[]): void {
  writeJson(TRANSCRIPT_KEY, { turns: turns.slice(-MAX_TRANSCRIPT) });
}

export function clearTranscript(): void {
  writeJson(TRANSCRIPT_KEY, { turns: [] });
}

/** Compact digest attached to a chat request: facts, then the last few turns. */
export function memoryDigest(): { facts: string[]; recent: { role: string; content: string }[] } {
  const memory = loadMemory();
  const recent = loadTranscript().slice(-6).map(t => ({ role: t.role, content: t.content.slice(0, 300) }));
  return { facts: memory.facts.slice(-12).map(f => f.text), recent };
}
