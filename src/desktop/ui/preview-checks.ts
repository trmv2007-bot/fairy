// Preview checks for the testing zone.
//
// The dev preview has no Electron stores, so it checks what it actually has:
// the dev bridge's health, the live search and reader endpoints, the public-URL
// guard, and the browser-backed task queue. Injected so tests can drive it.
import { runSelfChecks, type SelfCheck, type SelfTestReport } from '../../system/selftest.js';

export interface PreviewCheckDeps {
  health: () => Promise<{ ok?: boolean; mode?: string; model?: string; multiStep?: boolean }>;
  search: (query: string) => Promise<{ ok?: boolean; result?: string; error?: string }>;
  browse: (url: string) => Promise<{
    ok?: boolean;
    error?: string;
    page?: { title?: string; text?: string };
  }>;
  tasks: {
    add(title: string, detail: string): Promise<{ ok: boolean; id?: number; error?: string }>;
    list(): Promise<{ ok: boolean; tasks: { id: number; title: string }[] }>;
    remove(id: number): Promise<{ ok: boolean }>;
  };
}

const PAGE_URL = 'https://en.wikipedia.org/wiki/Zenless_Zone_Zero';

export function previewChecks(deps: PreviewCheckDeps): SelfCheck[] {
  return [
    {
      id: 'link',
      label: 'Preview link',
      run: async () => {
        const health = await deps.health();
        if (health.ok !== true) throw new Error(`the bridge reported ${health.mode ?? 'not ok'}`);
        return `${health.mode ?? 'live'} · model ${health.model ?? 'unknown'}${health.multiStep === true ? ' · multi-step' : ''}`;
      },
    },
    {
      id: 'web.search',
      label: 'Web search',
      run: async () => {
        const res = await deps.search('Zenless Zone Zero');
        if (res.ok !== true) throw new Error(res.error ?? 'the search endpoint failed');
        const text = res.result ?? '';
        if (text.length < 60) throw new Error('the search index returned almost nothing');
        return `${text.length} chars from live news + encyclopedia indexes`;
      },
    },
    {
      id: 'web.page',
      label: 'Page read',
      run: async () => {
        const res = await deps.browse(PAGE_URL);
        if (res.ok !== true) throw new Error(res.error ?? 'the reader endpoint failed');
        const text = res.page?.text ?? '';
        if (text.length < 60) throw new Error('the page returned almost no readable text');
        return `read “${res.page?.title ?? 'page'}” (${text.length} chars)`;
      },
    },
    {
      id: 'web.guard',
      label: 'Public-URL guard',
      run: async () => {
        // A loopback address must be refused before any network call.
        const res = await deps.browse('http://127.0.0.1:9/');
        if (res.ok === true) throw new Error('a loopback address was accepted');
        const err = res.error ?? '';
        if (!/public internet|not on the public/i.test(err)) {
          throw new Error(`unexpected answer from the guard: ${err === '' ? 'no error given' : err}`);
        }
        return 'loopback refused by the guard';
      },
    },
    {
      id: 'storage.tasks',
      label: 'Task queue storage',
      run: async () => {
        const title = `fairy self-check probe ${Date.now()}`;
        const added = await deps.tasks.add(title, '');
        if (!added.ok || added.id === undefined) throw new Error(added.error ?? 'could not queue a probe task');
        try {
          const listed = await deps.tasks.list();
          if (!listed.ok || !listed.tasks.some(t => t.id === added.id)) {
            throw new Error('the probe task did not appear in the queue');
          }
        } finally {
          await deps.tasks.remove(added.id);
        }
        const after = await deps.tasks.list();
        if (after.ok && after.tasks.some(t => t.id === added.id)) {
          throw new Error('the probe task could not be removed');
        }
        return 'add → list → remove round-trip (browser storage)';
      },
    },
  ];
}

export async function runPreviewChecks(deps: PreviewCheckDeps): Promise<SelfTestReport> {
  return runSelfChecks(previewChecks(deps));
}
