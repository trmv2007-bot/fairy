# Contributing

Thanks for looking. Fairy is a solo-built project with a strict contract: the
UI may look like a game terminal, but every claim it makes about your machine or
the world has to be true. Changes that fake a result, invent a spec, or present
a scaffold as working will be turned down.

## Setup

Node 24 and npm. On Windows, the native broker additionally needs .NET 8.

```sh
npm ci
npm run build
npm run dev            # Electron
npm run dev:ui         # browser-only UI, Vite on :5173
```

`npm ci` triggers `electron-builder install-app-deps`, which rebuilds
`better-sqlite3` against Electron. If install scripts are blocked in your
environment, that rebuild is the step to allow.

## The two shells

There is one renderer and two hosts:

- **Electron** (`src/desktop/`) has real IPC: ten tools, SQLite, the broker.
- **Browser preview** (`server/preview-api.mjs`) is a Vite plugin that serves
  `/api/health|chat|search|fetch|geo/reverse` during development only. It has no
  tool loop without `FAIRY_PREVIEW_API_KEY`, and it is not shipped in a build.

Rules that follow from that:

- Never call `window.fairy` without a fallback — the preview has no bridge.
- A capability that needs Electron must say so and refuse cleanly (see the
  `electron` effect in `src/desktop/ui/commands.ts`). Do not simulate success.
- `src/system/web.ts` is authoritative. `server/preview-api.mjs` keeps a
  JavaScript copy because the Vite plugin cannot import TypeScript — if you
  change parsing, guards or the evidence format, change both.

## Adding a capability

**A tool**: add a spec and executor in `src/system/tools.ts`, inject any
external effect through `SystemDeps` (never call the network or the OS from the
executor directly), wire it in `src/desktop/main.ts`, then add it to `HANDS` in
`src/desktop/ui/commands.ts` so Status tells the truth about it. Unit-test it
with a stub — CI has no network.

**A command**: add it to `COMMANDS` with an explicit `effect` (`local`, `model`
or `electron`) and a `prompt` when it becomes a model directive. If it is
`local`, handle it in `Console.tsx`; if it cannot work in a given shell, return
a reason instead of a fake success.

## Before you open a pull request

```sh
npm run typecheck
npm test              # unit + integration + security
npm run test:native   # if you touched native/
```

The e2e suite (`npm run test:e2e`) needs Electron under a display; on Linux CI
it runs report-only. Add tests for new parsing, guards and gating — those are
the parts that fail dangerously when untested.

Keep the diff focused, match the existing tone in comments, and update
`CHANGELOG.md` under the next version. If you change a design decision worth
remembering, add a short note to `AGENTS.md`.

## Style

- TypeScript is strict; prefer explicit types on exported functions.
- The renderer must stay sandbox-safe: no Node imports, no `dangerouslySetInnerHTML`
  with model output, no remote assets.
- Comments explain *why*, not *what*. Fairy's voice lives in the persona, not
  in code comments.
- Screenshots: do not present an older shell as current. Label them by version.
