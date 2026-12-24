# Changelog

All notable changes to Fairy. Format loosely follows Keep a Changelog;
version numbers are milestone tags, not semver promises.

## [1.7.0] — Hands and body (OS-level agent) — 2026-12-24

### Added
- **Five OS hands**, each behind its own arm switch (all off by default, each
  journalled as `settings.os-gate` on every flip, and each checked *before*
  argument parsing or any backend call; a closed gate names the exact
  Status-tab toggle and is never bypassed):
  - `key_inject` (`allowKeyboardControl`) — `type` up to 2000 chars or `key`
    with a parsed combo (`ctrl+shift+t`, `alt+tab`, `enter`, `plus`…; canonical
    modifier order ctrl, alt, shift, meta).
  - `clipboard` (`allowClipboardControl`) — `read` (flagged sensitive, trimmed
    to fit the 6000-char tool-result budget as still-valid JSON) or `write` up
    to 12000 chars.
  - `window_control` (`allowWindowControl`) — `focus` / `minimize` /
    `maximize` / `restore`, choosing a window by `titleContains` and/or
    `process`; reports the matched title.
  - `fs_write_text` (`allowFileWrite`) — `write` / `append` UTF-8 text (≤50000
    chars) under the allowed roots; overwrite requires `overwrite:true`;
    missing parents require `createDirs:true`; credential-like paths,
    traversal, dangling symlinks and symlink escapes outside the roots are
    refused.
  - `screenshot` (`allowScreenCapture`) — captures the primary display via
    Electron `desktopCapturer` and saves a real PNG under
    `home/Fairy/screenshots/` (dir 0700, file 0600, exclusive create, PNG
    signature checked, 25 MB cap).
- `src/desktop/os/backend.ts`: native keyboard and window backends following
  the pointer's pattern — Windows PowerShell (SendInput / user32 via embedded
  base64, never raw interpolation), macOS osascript JXA (CGEvent) and System
  Events, Linux on-demand compiled X11 helpers (XTest keyboard, Xlib window);
  every route refuses honestly on Wayland / missing DISPLAY / missing
  Accessibility or Screen Recording permission.
- **Body**: launch at login (`launchAtLogin`, Status → "Start with system",
  also in the tray). Windows/macOS use Electron's login item and verify by
  reading `getLoginItemSettings()` back; Linux writes/removes the freedesktop
  entry `~/.config/autostart/fairy.desktop` (or `$XDG_CONFIG_HOME`) and reads
  it back; unreadable paths are reported as errors rather than "disabled".
  Startup reconciles the stored flag with the real OS state. Tray menu now has
  Open Fairy, a disabled hotkey hint, Floating orb, Start with system and
  Quit; double-click toggles the panel; tray changes broadcast
  `settings:changed` so the UI stays in sync.
- UI: five gate checkboxes under the pointer switch (ids `keyboard-control`,
  `clipboard-control`, `window-control`, `file-write`, `screen-capture`), a
  `launch-at-login` checkbox, HANDS list grown to 20 with `HAND_GATES`, new
  slash commands `/keys`, `/window`, `/write`, `/shot`, and a new `GATE.03`
  stage card ("Seven switches, Master.") when only the pointer is armed.
- Self-check now runs 16 checks: new `os.gates` (each v1.7 tool must refuse
  with all gates closed), `keyboard.backend`, `windows.backend`,
  `clipboard.backend`, `screenshot.backend`.
- Tests: 4 new suites (`os-control`, `autostart`, `os-backend`, `tools-os`)
  plus extended tools/chat-tools/commands/config/selftest suites — 43 files,
  562 tests passing; typecheck and build clean.

### Limitations (stated, not faked)
- Backends are verified through command builders, compiled Linux helpers and a
  fake process runner; they have not been executed on real Windows/macOS
  desktops or against a live X server from this workspace.
- Linux X11 keyboard typing is printable ASCII only; the Linux window helper
  does not implement maximize (honest error).

## [1.6.1] — "Demo model" label in chat — 2026-12-24

### Added
- The browser preview's chat now says which brain is answering. A pill in the
  Transmission log header reads **DEMO MODEL · free public model** while the
  keyless public upstream replies, **LIVE MODEL · <name>** when the preview was
  started with a key or a custom upstream, and **SCRIPTED DEMO · no model** when
  no dev bridge is present. Every Fairy turn in the preview also carries a small
  `demo model` / `live model` / `scripted` tag in its meta line. The packaged
  Electron app shows none of these (its route is Master's own).
- `/api/health` now reports `demoModel` (via the new exported `previewBrain`),
  true only when the default keyless upstream is in use; the demo bridge stores
  it on `<html data-demo-model>` and the App badge now reads "DEMO MODEL · free,
  keyless public model — not your provider" in that state.
- `src/desktop/ui/brain.ts`: `readBrain`, `brainLabel`, `brainDetail`,
  `brainTag`, `useBrain` — one hook reading the demo bridge's attributes and
  `fairy:demo-mode` events.
- 11 new tests (`tests/unit/brain-label.test.tsx`): brain detection for
  default/keyed/custom/no-key upstreams, label mapping, static renders for all
  four states, live switching on the `fairy:demo-mode` event, and the empty
  states.

## [1.6.0] — The visible cursor (desktop pointer control) — 2026-12-24

### Added
- **OS-level pointer control** behind its own arm switch: `allowPointerControl`
  (off by default, independent of `allowCommandExecution`), toggled in Status →
  "Desktop pointer control" and journalled as `settings.pointer-control`.
  On macOS, arming asks for Accessibility (TCC) permission once.
- `screen_info` (read) — displays in screen DIPs (origin at the primary
  display's top-left, negative on monitors left/above), current cursor, and
  honest pointer-backend availability. The registry now exposes 15 tools.
- `pointer` (act, gated) — `move` and `click` (left/right/middle, 1–3 clicks).
  Coordinates are clamped to the nearest real display; unknown arguments are
  rejected, never ignored.
- **The visible Fairy cursor** (`?view=cursor`): an 80×80 transparent,
  frameless, non-focusable, click-through, always-on-top overlay window. It
  glides from the real cursor to the target, pulses a ring per click and hides
  ~1.1 s after the action. Ordering is strict: gate → backend probe → clamp →
  glide (overlay on screen) → inject → pulse → hold. **If the overlay cannot be
  shown, nothing is injected.**
- Native helpers per platform (`src/desktop/pointer/backend.ts`):
  - **Windows** — `powershell.exe` runs an embedded C# P/Invoke shim
    (`SetCursorPos` + `SendInput`), passed as `-EncodedCommand` UTF-16LE
    base64. No compiler to install; UIPI/UAC still block elevated windows.
  - **macOS** — `osascript -l JavaScript` posts `CGEventPost` events after
    `CGPreflightPostEventAccess`; coordinates ride in argv, never in the
    script text. Needs Accessibility; a signed helper is the reliable route
    for a shipped Mac build.
  - **Linux** — a small C helper using `dlopen` + XTest is compiled on demand
    (`cc`/`gcc`, `-ldl`, no dev headers) into the app data directory. Wayland
    and a missing `DISPLAY` are refused with a named reason; the
    RemoteDesktop portal is not implemented.
  - Anything else answers `unsupported-<platform>`, honestly.
- `/cursor move x y` · `/cursor click left 640 400` — gated Electron command;
  the browser preview refuses it as desktop-only.
- Stage gate `GATE.02`: command execution armed but the pointer gate not.
- Testing zone grows to 11 device checks (`pointer.gate` proves the closed gate
  refuses `pointer`; `pointer.backend` reports the read-only probe, never
  injects). Preview bridge refuses to arm pointer control.
- 50 new tests (two new files plus additions to the existing tool, chat,
  command, config and self-test suites): geometry/clamping, all three helper
  command lines with a fake process runner, a real compile-and-run of the X11
  helper source, overlay glide/pulse/hold/hide with fake timers, service
  ordering and queueing, and the CursorDock renderer.

### Honest limits
- Real injection was exercised only as far as this display-less Linux
  container allows: the X11 helper compiles against the system's
  `libX11`/`libXtst` and fails with `cannot open X display`. The Windows
  PowerShell shim and the macOS JXA script were verified through their argument
  builders and a fake runner, not on real Windows/macOS desktops.
- Wayland is refused by design, not worked around.

## [1.5.0] — Testing zone — 2026-12-15

### Added
- `src/system/selftest.ts`: pure check runner. Every check is timed, isolated by
  try/catch, and returns pass with a short detail, fail with the error, or
  skip with the reason. One failure never stops the rest.
- `src/runtime/device-checks.ts`: nine checks for the packaged app — file
  write/read/delete probe in the app data directory, task store round-trip,
  reminder store round-trip, tool registry declarations, the command gate
  (actually calls `command_run` with the toggle off and expects refusal), live
  web search, live page read, the public-URL guard, and the model route.
  Unavailable subsystems skip honestly; probes clean up after themselves.
- `tests:run` IPC + preload bridge + `SelfTestResult` wire type.
- `/api/tests` client-side preview checks (`src/desktop/ui/preview-checks.ts`):
  bridge health, live search, page read, loopback refusal, browser task queue
  round-trip — labelled `scope: preview`.
- `Tests` tab (rail code 04) with Run checks, summary counts, total time,
  per-check timing and detail; `/test` opens the tab and starts a run.
- 13 new tests (runner semantics, device checks incl. gate/guard failures and
  cleanup, preview checks, console render of the tab).

## [1.3.2] — Her reply is always visible — 2026-12-13

### Fixed
- The keyless preview upstream answers **429 `RATE_LIMITED`** when a second
  message arrives while the first reply is still streaming ("one request at a
  time per IP"). `handleChat` treated any non-OK response as fatal: it emitted
  `{error}`, ended the stream, and no assistant message was ever created — so
  the log looked as if Fairy had ignored Master.
- `streamOnce` now retries a busy upstream up to four times with short backoff
  (1.2 s, 3 s, 6 s), honouring `Retry-After` when present. 402/408/425/429/5xx
  raise `UpstreamBusyError`; genuine failures (400, bad model) still fail once.
- When retries run out, `busyReply` streams an honest reply *as her answer*,
  naming the limit and the wait, instead of leaving an empty turn. Errors that
  were never about the model say so and confirm nothing was sent.
- The preview bridge no longer downgrades to simulation after one dropped
  request; it stays on the live link, keeps any partial text, and appends her
  explanation so a failed send still produces a bubble.
- `tests/unit/preview-retry.test.ts` (retry, exhaustion, no-retry-on-400,
  wording) and `tests/unit/chat-log.test.tsx` (both turns render, failure note
  does not replace the log).

## [1.3.1] — Process strip — 2026-12-13

### Added
- `ProcessStrip` above the composer: phase, last three steps, elapsed clock and
  queued steers, so a long turn is never a frozen window.

### Fixed
- The preview's `steer` guard was inverted (accepted only after a turn ended);
  it is now gated on an active turn and surfaced as a steer step.

## [1.3.0] — Steering, tasks, research, browser — 2026-12-13

### Added
- `ChatService.steer()` — mid-turn correction injected at the next model
  boundary (max 5 queued, 1 000 chars), journaled as `chat.steer`.
- `TurnStep` feed over `chat:step`: route / think / tool / steer / answer /
  done / stopped, with elapsed time.
- `AgentAvatar` — 54 px presence sigil showing the phase, expandable into the
  step log.
- `TaskStore` + `TaskRunner` — durable SQLite FIFO queue, one task at a time,
  refuses to start during a turn, halts on first failure; `tasks:*` IPC and the
  Tasks tab. Preview uses the same shape backed by localStorage.
- `deepResearch` — three deterministic angles, dedupe by title, read up to two
  encyclopedic pages, labelled brief; exposed as the `research` tool.
- `browsePage` + reader-mode Browser tab with real links and a visible click
  cursor; `browse:open` IPC.
- `/tasks`, `/browse`, `/research`; tool count 13.

## [1.2.0] — Cancellation and reminders — 2026-12-12

### Added
- `ChatService.cancel()` with `AbortSignal` threaded through the gateway into
  `CloudProvider.post`; partial text is kept and journaled as `chat.cancelled`.
- `ReminderStore` + `ReminderService` (15 s unref'd tick, late-fires once) and
  the `reminder` tool, `/remind` and `/reminders`.

## [1.1.0] — Internet hands in the packaged app — 2026-12-12

### Added
- `src/system/web.ts`: the authoritative web layer. `assertPublicUrl` refuses
  loopback, RFC1918, link-local, `.local`, `.internal` and `.onion`
  destinations; `htmlToText` strips scripts and markup; `parseNewsRss` and
  `parseWikiSearch` read the two indexes; `searchWeb` runs both in parallel and
  survives either one failing; `fetchPage` returns a capped, labelled extract.
  `fetch` is injected, so the module is unit-tested with a stub and no network.
- `SystemDeps.webSearch` / `webFetch`; `main.ts` wires them to the global
  `fetch`. The tool registry now exposes **ten** tools — the eight OS hands plus
  `web_search` and `web_fetch`, both risk `read`.
- The persona states Fairy is never limited to conversation and must search
  before asserting anything current, then cite publisher and date.
- `/search` and `/page` work in both shells: local where the dev bridge owns
  `/api`, model directives in Electron.

### Fixed
- Status capability matrix marks the web hands live in both shells instead of
  only the preview.

### Tests
- 16 new cases covering the URL guard, extraction, feed parsing, partial index
  failure and HTTP errors. Suite: 29 files / 262 tests.

## [1.0.0] — Preview internet and memory — 2026-12-10

### Added
- Dev bridge `/api/search` and `/api/fetch`, sharing the same evidence format as
  the desktop layer.
- `preview-memory.ts`: localStorage transcript plus durable facts, with a
  compact digest attached to each request. `/remember`, `/memory`, `/forget`.
- Keyless callers get one pre-flight search fed into a single streamed reply,
  because the free upstream allows roughly one response every 45 seconds. A
  four-round tool loop runs when `FAIRY_PREVIEW_API_KEY` is set.

## [0.9.0] — Command harness — 2026-12-08

### Added
- `src/desktop/ui/commands.ts`: 21 slash commands, each declaring an explicit
  effect — `local`, `model` or `electron` — so the UI states what it can and
  cannot do instead of faking a result.
- Command palette with ↑/↓ navigation, Tab completion and Esc dismissal.
- Suggestion chips send the message immediately.
- Status tab capability matrix listing every hand with its live/gated state.

## [0.8.0] — Real ground truth — 2026-12-06

### Added
- `src/system/location.ts`: strict provenance chain `device` → `network`
  (ipwho.is, 30-minute cache) → `timezone` → `none`. The resolved source is
  displayed, never guessed.
- `src/desktop/ui/environment.ts`: browser probes for hardware, display and
  location, with approximate values labelled (`memoryApproximate`,
  `uptimeIsSession`).
- `SystemSnapshot` carries provenance fields; `/api/geo/reverse` names the place
  from coordinates.

## [0.7.0] — The presence shell — 2026-12-04

### Changed
- Replaced the 400 px sidebar with a full-window stage: `Stage.tsx` and
  `HoloCore.tsx` render the eye as the interface, reacting to idle, listening,
  thinking, speaking and alert states.
- Slide-over Console with Chat, Status and Providers on one surface.
- New cut-corner H.D.D. design system in `src/desktop/ui/theme.css`, offline
  bundled fonts, window 1180×800, separate 224×224 orb window.
- Boot ritual, agreement and readouts rebuilt against the new shell; the demo
  bridge lets the UI run in a plain browser for design work.

## [0.6.0] — The companion update — 2026-11-08

### Added
- **Persistent chat history**: new `ConversationStore` in the fairy.db SQLite
  file. Every turn (user, assistant, tool calls, tool results) is persisted as
  it enters history; the latest transcript resumes automatically at boot, both
  in the model's context and the UI. `Clear` archives — it never destroys. The
  Chat panel gains a History strip: full-text search (LIKE with escaped
  wildcards), reopen, delete (deleting the active transcript clears live
  memory too). Store failures degrade to log lines — chat never dies with the
  database.
- **`fairy-doctor`**: `npm run doctor` / `electron . --doctor` probes every
  registered provider with a free `GET {baseUrl}/models` and prints a
  canon-flavored verdict — 200 OK, 401/403 auth-rejected, 429 rate-limited
  (key VALID), timeout unreachable — plus config/key-storage/journal health.
  Exits 0 only when every keyed route is live. Keyless local endpoints are
  probed without an auth header. 12 unit tests; no key material is ever
  printed.
- **Ollama preset (keyless local routes)**: `http://localhost:11434/v1` with
  no API key. `CloudProvider`/gateway accept keyless configs; the sanitizer
  keeps `keyless` ONLY for loopback/RFC1918 hosts (public hosts silently lose
  the flag — no unauthenticated cloud routes). `saveProvider` registers new
  keyless providers without a vault handle.
- **Fairy's voice (opt-in TTS)**: `Voice` chip in Chat speaks replies through
  the renderer's OS speech engine. Deterministic canon voice pick,
  `forSpeech()` strips code blocks/URLs/markup and caps at a sentence
  boundary, speak replaces the queue instead of stacking. Persisted in
  localStorage, off by default, hidden when no engine exists.
- **Floating orb widget (opt-in)**: borderless transparent always-on-top
  window rendering the eye (`?view=orb`); it mirrors runtime state live,
  summons the panel on click, and can be dragged anywhere. Toggle in
  Status → Shell presence; journaled like every arm switch.
- **System tray + global hotkey**: tray icon (embedded 16 px eye data-URL —
  no packaging resources) with Open / Floating-orb / Quit; `Ctrl/Cmd+Shift+F`
  summons the panel. Tray present → closing parks to tray; tray unavailable
  (headless Linux) → quit behavior unchanged.
- **Light theme + accent picker**: 41 hardcoded accent `rgba()` calls became
  `--f-acc-rgb`/`--f-cyan-rgb`/`--f-shine-rgb` triplets. Four iris accents
  (Fairy Blue / Signal Cyan / Holo Violet / Neon Magenta), each with a darker
  light-theme variant; light theme owns surfaces and dials scanlines to 0.16.
  Persisted renderer-side, applied before first paint in both windows.
- **Packaging**: win NSIS + mac DMG + linux AppImage targets; tag-triggered
  Release workflow builds on native runners and attaches installers;
  `dist:dir` for fast unpacked sanity checks.

### Fixed
- **Packaged app could never boot** (found by smoke-testing the unpacked
  build): the electron-builder `files` list shipped only `dist/desktop` +
  `dist/ui`, so main-process ESM imports (`dist/storage`, `dist/providers`,
  …) failed with ERR_MODULE_NOT_FOUND inside the asar. Now `dist/**/*`
  ships whole. Verified: `linux-unpacked/fairy --doctor` boots, opens the DB,
  probes, exits 0.
- Light-theme readability: dark glass surfaces (buttons, chips, inputs, rows,
  wordmark gradient) became theme-aware vars.
- Doctor probe misclassified real fetch timeouts (Node `DOMException` is not
  an `Error` instance) — names are now read structurally.
- Same-millisecond transcript creation could tie on `updated_at` — ordering
  is now monotonic within the process.

### Security
- Keyless routes are host-restricted (loopback/private only); the doctor
  probes keyless endpoints without credentials and never prints key material.

## [Unreleased]

### Planned
- Anthropic's native Messages API (Claude is reachable today via the
  OpenRouter preset); dictation/ASR (Electron's Chromium lacks the Google
  speech backend — a cloud ASR endpoint or whisper.cpp would be needed).

## [0.5.0] — Shell remodel ("holo-glass") — 2026-11-06

### Added
- Holo-glass design system (`src/desktop/ui/theme.css`): gradient hairline
  borders with slow shimmer, staggered entrances, glass chat bubbles with a
  streaming caret, chip system, `prefers-reduced-motion` support.
- Command-bar-first panel: one persistent input up top; tabs became chips;
  clicking the active chip collapses the section into a pure command console.
- State-reactive iris: mandala rings rotate, pupil dilates per state, throb
  on alerts. `aria-label` orb contract preserved.
- Restyled CRT boot ritual with glitching wordmark and holo readout panels —
  same canon lines and timing.
- Provider preset chips (Groq / OpenAI / OpenRouter) — one-click endpoint +
  model fill; presets never touch credentials.

### Changed
- `index.html` links `theme.css` instead of inline styles.
- Chat logic lifted into the `useChat` controller; `Chat.tsx` is presentational.

### Fixed
- Header tagline no longer wraps to three lines; Status section scrolls
  internally instead of painting over the notice line; OS kernel string no
  longer clips horizontally.

## [0.4.x] — Key pool + Groq — 2026-11-05

### Added
- Key pool (v0.4): multiple API keys per/around providers, round-robin across
  all active keys, automatic failover on 429/401/5xx/network, cooldown classes
  (90 s rate-limit, 15 min auth-rejected, 20 s transient), live pool status in
  the Status HUD, failover + pool-edit journal events.
- Groq wiring: preset chip, `.env` seed re-vault on restart/key rotation,
  Groq quickstart in the README, launch + tour scripts (`scripts/`).

### Security
- Key replacement drops orphaned vault handles; pool payloads validated
  (strings, length caps, dedup, unknown-id filtering).

## [0.3.0] — Power-on ritual — 2026-11-04

### Added
- CRT boot sequence on every window load: scan readout → eye wakes → Fairy
  introduces herself and addresses Master; auto-dismisses.

## [0.2.0] — Fairy's hands — 2026-11-03

### Added
- OpenAI-compatible function calling end to end: tool declarations, streamed
  tool_calls parsing, bounded tool loop (final round forces a text answer).
- Device tools: `system_info`, `power_status`, `window_list`, `fs_search`,
  `fs_read_text`, `net_diagnostics`, `shell_open`, `command_run`
  (allowlisted, off until armed in Status; every flip journalled).
- Live Status HUD measured in the main process; tool activity chips in chat.

## [0.1.x] — Canon foundation — 2026-11-02

### Added
- Canon accuracy pass: pixel avatar, mandatory user agreement (compulsory,
  exactly one refusal permitted), H.D.D. naming, Fairy blue/navy palette.
- Zero-additional-spend gateway, secret vault (opaque `cred_` handles only),
  SQLite event journal, sandboxed renderer with typed contextBridge.
- .NET 8 broker: policy approvals, path-jail, egress provenance, upgrade gate
  (fail-closed), recovery; window enumeration on Windows.
