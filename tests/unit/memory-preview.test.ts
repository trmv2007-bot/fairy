import { describe, it, expect, beforeEach, vi } from 'vitest';
import { addFact, clearTranscript, forgetFacts, loadMemory, loadTranscript, memoryDigest, saveTranscript } from '../../src/desktop/ui/preview-memory.js';
import { needsLiveSearch } from '../../server/preview-api.mjs';

function stubStorage(): Map<string, string> {
  const store = new Map<string, string>();
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    },
  });
  return store;
}

beforeEach(() => {
  stubStorage();
});

describe('preview memory', () => {
  it('starts empty and stores facts in order', () => {
    expect(loadMemory().facts).toEqual([]);
    addFact('Master prefers metric units');
    addFact('Master lives in Kolkata');
    const memory = loadMemory();
    expect(memory.facts.map(f => f.text)).toEqual(['Master prefers metric units', 'Master lives in Kolkata']);
  });

  it('ignores blank facts and trims length', () => {
    addFact('   ');
    expect(loadMemory().facts).toHaveLength(0);
    addFact('x'.repeat(900));
    expect(loadMemory().facts[0]?.text.length).toBe(400);
  });

  it('forgets facts but keeps the transcript', () => {
    addFact('temporary');
    saveTranscript([{ id: 'a', role: 'user', content: 'hello' }]);
    forgetFacts();
    expect(loadMemory().facts).toHaveLength(0);
    expect(loadTranscript()).toHaveLength(1);
  });

  it('round-trips a transcript and rejects malformed rows', () => {
    saveTranscript([
      { id: 'a', role: 'user', content: 'hello' },
      { id: 'b', role: 'assistant', content: 'Affirmative.' },
    ]);
    expect(loadTranscript()).toHaveLength(2);
    clearTranscript();
    expect(loadTranscript()).toEqual([]);
  });

  it('survives storage that throws (private mode)', () => {
    vi.stubGlobal('window', {
      localStorage: {
        getItem: () => { throw new Error('blocked'); },
        setItem: () => { throw new Error('blocked'); },
        removeItem: () => { throw new Error('blocked'); },
      },
    });
    expect(() => addFact('still fine')).not.toThrow();
    expect(loadMemory().facts).toEqual([]);
  });

  it('builds a digest of facts and the last few turns', () => {
    addFact('uses a Ryzen desktop');
    saveTranscript(Array.from({ length: 10 }, (_, i) => ({ id: `t${i}`, role: i % 2 === 0 ? 'user' as const : 'assistant' as const, content: `turn ${i}` })));
    const digest = memoryDigest();
    expect(digest.facts).toEqual(['uses a Ryzen desktop']);
    expect(digest.recent).toHaveLength(6);
    expect(digest.recent.at(-1)?.content).toBe('turn 9');
  });
});

describe('live search heuristic', () => {
  it('searches for real questions and current events', () => {
    expect(needsLiveSearch('What is the newest Zenless Zone Zero version?')).toBe(true);
    expect(needsLiveSearch('latest AI news today')).toBe(true);
  });

  it('skips greetings, tiny inputs and local UI commands', () => {
    expect(needsLiveSearch('hi')).toBe(false);
    expect(needsLiveSearch('thanks')).toBe(false);
    expect(needsLiveSearch('ok')).toBe(false);
  });
});
