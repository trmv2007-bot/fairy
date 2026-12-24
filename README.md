# Fairy

[![CI](https://github.com/trmv2007-bot/fairy/actions/workflows/ci.yml/badge.svg)](https://github.com/trmv2007-bot/fairy/actions/workflows/ci.yml)

A resident desktop intelligence for Windows — Electron + TypeScript + React +
SQLite, with a .NET 8 broker for privileged operations.

> Type-III intelligence, resident on your device. "Detected…", "Affirmative.",
> "Scheduled…" — canon persona, real hands.

Fairy is not a chat window with a theme bolted on. The shell is an H.D.D.
terminal: a full-window stage with a single projected presence, a slide-over
console, and a command harness that reaches the operating system, the live
internet and its own memory. Everything Fairy states about your machine is
measured, and everything it states about the world is retrieved and cited.

## What is actually real

This table is the honest boundary. Anything not listed as real is either
dev-only or not built yet — no feature below is described as working when it
isn't.

| Capability | State | Where |
|---|---|---|
| OS hands: system info, power, windows, screen readout, file search/read, network diagnostics, open path/URL, guarded command run | Real | `src/system/tools.ts` |
| Desktop cursor: real mouse move/click behind a second gate, marked by a visible click-through Fairy cursor | Real in Electron; native helpers unit-tested, see limits | `src/desktop/pointer/` |
| OS hands: keyboard typing/key combos, clipboard, window focus/minimize/maximize/restore, guarded text file writing, primary-display PNG screenshots — five separate gates, off by default | Real in Electron; native helpers unit-tested, see limits | `src/system/tools.ts`, `src/desktop/os/` |
| Body: tray presence (Open / hotkey hint / Floating orb / Start with system / Quit) and launch at login (Windows/macOS login item, Linux XDG autostart entry), verified by readback | Real in Electron | `src/desktop/autostart.ts`, `src/desktop/main.ts` |
| Internet hands: live search, page fetch, URL guard | Real | `src/system/web.ts` |
| Slash-command harness (33 commands) with capability matrix | Real | `src/desktop/ui/commands.ts` |
| Persistent transcript + facts (SQLite in Electron, localStorage in the preview) | Real | `src/storage/`, `src/desktop/ui/preview-memory.ts` |
| Device specs and location, with provenance rather than guesses | Real | `src/system/location.ts`, `src/desktop/ui/environment.ts` |
| Provider pool, key vault, failover, `doctor` | Real | `src/providers/`, `src/desktop/doctor.ts` |
| Native broker: policy approvals, path jail, egress provenance | Real (Windows) | `native/Fairy.Broker` |
| Browser preview chat (`/api/*`, keyless model) | Dev-only | `server/preview-api.mjs` |
| Job workers, observation loops, remaining connectors, skills runtime | Scaffolded | `fairyplan.md` |

## The presence shell (v0.7+)

The old 400 px sidebar was replaced by a full-window stage:

- **Stage + HoloCore** — the eye-sigil is the interface. It reacts to state
  (idle, listening, thinking, speaking, alert) instead of showing a dashboard.
- **Slide-over Console** — Chat, Status and Providers as one surface, opened
  from the dock, `Ctrl/Cmd+K`, or a click on the core.
- **Cut-corner H.D.D. design system** — `src/desktop/ui/theme.css` tokens, bundled offline
  fonts, no webfont requests at runtime.
- **Window** 1180×800, separate 224×224 orb window for desktop presence.

Screenshots in `docs/screenshots/` are from the **v0.6 shell** and are kept for
history. The v0.7 presence shell has not been photographed yet — CI has no
display server — so the gallery is behind the code. Capture it on a Windows
desktop with `npm run build && npm run dev` and drop the images into
`docs/screenshots/v07/`; do not read the v0.6 images as current UI.

## What Fairy can do

### Hands (twenty registered tools)

| Tool | Risk | What it returns |
|---|---|---|
| `system_info` | read | OS, CPU, memory, uptime, displays |
| `power_status` | read | battery presence, charge, charging state |
| `window_list` | read | visible windows (broker on Windows) |
| `fs_search` | read | filename search inside allowed roots |
| `fs_read_text` | read | capped text read inside allowed roots |
| `net_diagnostics` | read | DNS resolution and TCP reachability |
| `screen_info` | read | displays in screen DIPs, cursor position, pointer-backend availability |
| `shell_open` | write | open a path or URL in the OS handler |
| `command_run` | exec | one command, allow-list + explicit arm switch |
| `pointer` | act | move/click the real mouse, marked by a visible Fairy cursor |
| `key_inject` | act | type text (≤2000 chars) or press a key combo (ctrl+c, alt+tab, enter…) in the focused window |
| `clipboard` | act | read (capped, flagged sensitive) or replace clipboard text |
| `window_control` | act | focus/minimize/maximize/restore a window chosen by title substring and/or process |
| `fs_write_text` | act | write/append UTF-8 text (≤50000 chars) under home; overwrite needs `overwrite:true`; credential paths and symlink escapes refused |
| `screenshot` | act | capture the primary display to a real PNG under `home/Fairy/screenshots/`; pixels stay local |
| `web_search` | read | dated news + encyclopedia evidence block |
| `web_fetch` | read | one public page reduced to readable text |
| `reminder` | act | one-off reminders (set/list/cancel) |
| `research` | read | deep research brief from live web sources |
| `task` | act | durable task queue (add/list/requeue) |

`command_run` is gated twice: the config flag `allowCommandExecution` must be
armed, and the binary must be on the allow-list. `pointer` has its own separate
arm switch, `allowPointerControl` — arming command execution does not arm the
mouse. The five v1.7 OS hands have five further independent switches
(`allowKeyboardControl`, `allowClipboardControl`, `allowWindowControl`,
`allowFileWrite`, `allowScreenCapture`), all off by default and each journalled
(`settings.os-gate`) on every flip. Every executor checks its own gate first,
before parsing arguments or calling a backend, so a closed gate always refuses
and names the exact Status-tab toggle; unknown keys are rejected, never ignored.
`fs_write_text` stays inside the allowed roots after symlink resolution and
refuses credential-like paths. The web tools refuse loopback,
RFC1918, link-local, `.local`, `.internal` and `.onion` destinations before any
request is made, and cap every response.

### Slash commands

Type `/` in the composer for the palette (↑/↓ to move, Tab to complete, Esc to
close). Commands declare an explicit effect, so the UI never pretends:

- `local` — handled in the renderer (`/status`, `/theme`, `/help`, `/clear`)
- `model` — becomes a directive to the model (`/search`, `/page`, `/remember`)
- `electron` — needs the packaged app and is refused, with a reason, in the
  browser preview (`/doctor`, `/arm`, `/voice`, `/cursor`)

Suggestion chips send immediately instead of only filling the input.

### The visible cursor (v1.6)

`pointer` drives the real mouse, and Master sees it happen. A small
always-on-top, transparent, click-through overlay window (`?view=cursor`, 80×80)
glides from the current cursor position to the target, pulses a ring per
click, and hides about a second later. The order is strict: **gate → backend
probe → clamp to a real display → glide (overlay on screen) → inject → pulse →
hold**. If the overlay cannot be shown, nothing is injected.

Coordinates are screen DIPs with the origin at the primary display's top-left
(negative on displays left of or above it); the injector converts to physical
pixels where the platform needs it. Each platform has its own native helper:

| Platform | Route | Needs | Honest limit |
|---|---|---|---|
| Windows | `powershell.exe` + embedded C# P/Invoke (`SetCursorPos`, `SendInput`) via `-EncodedCommand` | built-in PowerShell 5+ | UIPI/UAC still block elevated windows and the secure desktop |
| macOS | `osascript -l JavaScript` posting `CGEventPost` after `CGPreflightPostEventAccess` | Accessibility (TCC) permission — arming asks once | a signed native helper is the reliable route for a shipped build |
| Linux (X11) | small C helper using `dlopen` + XTest, compiled on demand into app data (`cc`/`gcc`, `-ldl`) | a C compiler and `libX11`/`libXtst` runtime | Wayland refuses with a named reason; the RemoteDesktop portal is not implemented |
| anything else | none | — | reports `unsupported-<platform>` |

When the backend cannot inject, `screen_info` and the helper say why — Wayland
session, no `DISPLAY`, missing Accessibility permission, missing PowerShell —
and nothing is faked. The browser preview refuses to arm pointer control.

### Internet, with provenance

`searchWeb` queries Google News RSS and the Wikipedia API in parallel, tolerates
either index failing, and stamps the retrieval time on the evidence. `fetchPage`
strips scripts and markup and labels the source host. The persona instructs
Fairy to search before asserting anything current and to cite publisher and
date — or say the evidence does not answer the question.

### Ground truth, not vibes

Location resolves through a strict chain — `device` → `network` (ipwho.is,
30-minute cache) → `timezone` → `none` — and the UI shows which rung answered as
a `fix:` line. Browser-reported hardware is labelled approximate
(`memoryApproximate`, `uptimeIsSession`) rather than presented as exact.

## Architecture

```
src/desktop/          Electron main process
  main.ts               shell, IPC, tool wiring, windows
  chat.ts               persona, streaming, tool loop
  doctor.ts             provider probe (npm run doctor)
  preload.cts           typed contextBridge -> window.fairy
src/system/           electron-free, unit-testable
  tools.ts              20 tool specs, executors, gating
  os-control.ts         key-combo parsing, OS control types
  autostart.ts          launch at login: login item (win/mac) + XDG entry (linux), readback-verified
  pointer.ts            screen-DIP geometry, clamping, button validation
src/desktop/os/        keyboard + window backends: win32 (PowerShell/C#), darwin (JXA/System Events), linux (X11 C helpers)
src/desktop/pointer/  desktop cursor: native helpers, overlay motion, service
  backend.ts            win32 (PowerShell/C#), darwin (JXA), linux (XTest C helper)
  overlay.ts            glide / pulse / hold state machine (electron-free)
  service.ts            gate → probe → clamp → glide → inject → pulse → hold
  web.ts                search, fetch, HTML->text, URL guard
  location.ts           device > network > timezone > none
src/providers/        routing, key vault, failover
src/storage/          fairy.db journal + transcripts
src/desktop/ui/       sandboxed renderer
  Stage · HoloCore · Console · OrbDock · CursorDock
  commands.ts           the slash harness (29 commands)
  environment.ts        browser probes for specs/location
  theme.css             H.D.D. design tokens
src/native/           broker client (JSON lines over a pipe)
native/               .NET 8: Broker, Evaluator, Recovery, Tests
server/preview-api.mjs  dev-only Vite bridge (/api/*), not shipped
```

Security invariants: sandboxed renderer (no Node), strict CSP, navigation /
`window.open` / webview / permission lockdown, keys cross the bridge only as
opaque `cred_` handles, secret-shaped fields are stripped before every persist,
and the native evaluator fails closed. Web access is read-only and URL-guarded.

## Run (dev, Windows)

```powershell
npm install          # also rebuilds better-sqlite3 against Electron
npm run build
npm run dev
```

UI-only, in a browser (Vite + the dev bridge):

```sh
npm run dev:ui -- --port 3000 --host 0.0.0.0
```

The dev bridge exposes `/api/health`, `/api/chat`, `/api/search`, `/api/fetch`
and `/api/geo/reverse` **only** while Vite serves the app. While the free
keyless public model is the one answering, the chat header reads **DEMO MODEL**
and each Fairy turn is tagged `demo model`; a preview started with
`FAIRY_PREVIEW_API_KEY` or a custom upstream reads **LIVE MODEL**, and without
the dev bridge it reads **SCRIPTED DEMO**. The packaged app shows no such label. It is not present in
a packaged build. Without `FAIRY_PREVIEW_API_KEY` it uses a keyless upstream that
allows roughly one reply every 45 seconds and performs a single pre-flight
search instead of a multi-round tool loop; set the key to get the full loop.

Native broker (optional, Windows):

```powershell
dotnet run --project native/Fairy.Broker/Fairy.Broker.csproj
```

## Test

```powershell
npm run typecheck     # app + test configs
npm test              # typecheck + unit + integration + security
npm run test:native   # .NET 8 broker suite
npm run test:e2e      # Playwright + Electron (Linux CI: xvfb-run -a)
```

Current: 39 unit files, 4 integration files and 1 security file — 396 tests
passing, 2 skipped pending a Windows host. The e2e suite drives a local mock LLM, so no
network and no real key are needed. Native tests cover policy approvals,
path-jail escapes, egress provenance, recovery and the upgrade gate.

## Configuration

Copy `.env.example` to `.env` for optional first-run seeding. Providers are added
in the **Providers** panel; keys are encrypted by the OS and stored as opaque
handles. On machines without OS key storage (Linux without a keyring) keys are
session-only by design — there is no plaintext fallback.

Presets exist for Groq, OpenAI, OpenRouter and Ollama. Chat routes only to
providers marked **Included cost** (zero-additional-spend policy). Keyless
routes are accepted only on loopback/private hosts. The key pool fails over on
429/401/5xx before any text streams, with per-reason cooldowns.

## Packaging

```powershell
npm run dist:win     # NSIS installer
npm run dist:dir     # unpacked build for a quick check
```

`electron-builder.yml` ships the full `dist/` tree and unpacks native `.node`
modules so better-sqlite3 loads inside the asar. Tag a release
(`git tag vX.Y.Z && git push --tags`) and the Release workflow builds the
installer, DMG and AppImage on their native runners.

## Limits worth stating

- Windows-first. The TypeScript track runs anywhere Node 24 runs; the native
  broker is .NET 8 and DPAPI paths are Windows-specific.
- The desktop pointer's Windows and macOS helpers are verified through their
  command lines and a fake process runner, not yet on real Windows/macOS
  desktops; only the Linux X11 helper has been compiled and run for real (in a
  display-less container, where it correctly reports that it cannot open an X
  display). See CHANGELOG 1.6.0.
- The overlay window has not been photographed or visually verified — this
  workspace has no display server.
- The v1.7 OS hands are verified by unit tests against fake backends plus pure
  command builders; real key injection, clipboard, window control, screenshots
  and login-item autostart have not been run on a real desktop from this
  workspace (no display server, no Electron runtime). Linux X11 keyboard typing
  is printable ASCII only (it says so otherwise); the Linux window helper does
  not implement maximize and returns an honest error; Wayland or a missing
  DISPLAY is reported as unavailable. On macOS keyboard/window control need
  Accessibility and screenshots need Screen Recording. Code signing / notarised
  login items are untested. See CHANGELOG 1.7.0.
- The hosted preview uses a keyless third-party model. It is a demo of the
  shell, not the product's routing or tool loop.
- No code signing yet, so Windows SmartScreen will warn on the installer.
- Job workers, observation loops and the skills runtime are scaffolded, not
  running. `fairyplan.md` is the authoritative spec.

## Notes

- Full spec: `fairyplan.md`. Persona reference: `docs/persona.md` (verified
  canon, separated from fanon).
- `AGENTS.md` records the design decisions and known duplication (the preview
  bridge keeps a JS copy of the web layer; `src/system/web.ts` is authoritative).
