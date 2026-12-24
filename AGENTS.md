# AGENTS — Fairy

Working notes: decisions, traps, and what is verified.

## Docs pass — version 1.1.0 (2026-12)
- `package.json` and the lockfile now say 1.1.0 with MIT, matching the feature
  naming used in notes (v0.7 → v1.1). Milestone tags are not semver promises.
- README rewritten around the presence shell with a "what is actually real"
  table (real / dev-only / scaffolded). The screenshot gallery is explicitly
  labelled as the v0.6 shell; v0.7 shots are still uncaptured because CI has no
  display server. Do not claim otherwise.
- CHANGELOG covers 0.7.0–1.1.0. SECURITY.md documents the threat model and how
  to report privately; CONTRIBUTING.md documents the two-shell rule and the
  "never fake a capability" contract.
- README's slash-command and tool counts drift as features land (29 commands,
  15 tools as of v1.6); keep those numbers in sync when the lists change.

---

## v1.1 — internet hands in the packaged app (2026-12)
- `src/system/web.ts` is the canonical web layer: `assertPublicUrl` (blocks
  loopback/private/local/.onion), `htmlToText`, `parseNewsRss`,
  `parseWikiSearch`, `searchWeb`, `fetchPage`. `fetch` is injected, so it is
  fully unit-testable with a stub and needs no network in CI.
- `SystemDeps` gained `webSearch` / `webFetch`; `main.ts` wires them to
  `globalThis.fetch`. The registry now exposes TEN tools: the eight OS hands plus
  `web_search` and `web_fetch`, both risk `read`.
- The chat persona states Fairy is never limited to conversation and must search
  before asserting anything current, then cite publisher and date.
- Status matrix treats the web hands as live in BOTH shells; `/search` and
  `/page` are local in the preview (it owns `/api`) and become model directives
  in Electron, so the same command works everywhere.
- Known duplication: `server/preview-api.mjs` keeps its own JS copy of the
  search/extract logic because the Vite plugin cannot import TypeScript. Keep the
  two in sync; `src/system/web.ts` is authoritative.
- Verified for real: compiled `dist/system/web.js` searched live in 423 ms and
  fetched a page; preview chat answered a current-events question with citation.

---

## v1.0 — internet hands + persistent preview memory (2026-12)
- Live web access in the preview: `web_search` (Google News RSS + Wikipedia API)
  and `web_fetch` (public http(s) only, text extraction, 512 KB cap). Both live in
  `server/preview-api.mjs`; routes are `/api/search?q=`, `/api/fetch?url=`.
  `assertPublicUrl` blocks localhost/private ranges.
- The keyless upstream allows ~1 reply per 45 s, which makes a multi-step tool
  loop time out. So for keyless callers the handler runs ONE pre-flight
  `webSearch` and feeds the dated evidence into a single streamed call. With
  `FAIRY_PREVIEW_API_KEY` set, a real 4-round tool loop runs instead.
- Every answer that used search is cited; when sources are thin Fairy says so
  rather than filling gaps.
- `src/desktop/ui/preview-memory.ts`: transcript + arbitrary facts in
  localStorage. `/remember`, `/memory`, `/forget`; digest is sent with each turn
  so a reload continues the thread. Facts never leave the device except as the
  compact digest in a chat request.
- Harness now has 21 commands: `/search`, `/page`, `/remember`, `/memory`,
  `/forget` added. `HANDS` + `WEB_HANDS` drive the Status capability matrix.
- Git: repo initialised in the workspace with the `origin` remote already set;
  pushing needs the owner's GitHub credential (never stored here).

---

## v0.9 — command harness + hands (2026-12)
- `src/desktop/ui/commands.ts` is the single source of truth for the harness:
  `COMMANDS` (17 slash commands) and `HANDS` (the 8 real OS tools).
  Effects are explicit — `local` runs in the UI, `model` becomes a directive,
  `electron` needs the packaged app. The preview refuses `electron` commands and
  says so instead of pretending; it never fakes a tool result.
- Composer: typing `/` opens a palette (↑/↓ move, Tab completes, Enter runs,
  Esc dismisses). Result text appears in `.f-harness-note`, not the transcript.
- Suggestion chips now SEND immediately instead of only filling the composer.
- Status gained a "Computer use" matrix showing each hand's state (preview ·
  detached / broker offline / gate disarmed / read|act). Keep `HANDS` in sync
  with `SPECS` in `src/system/tools.ts` when adding a tool.
- The Electron system prompt states that operating the computer is Fairy's
  specialty: act first with a tool, report after.

---

## v0.8 — real location + real specs (2026-12)
- `src/system/location.ts` resolves a place with provenance: `device` (browser
  coordinates) > `network` (ipwho.is, 30 min cache) > `timezone` > `none`.
  Never guesses; the UI prints the `fix:` source.
- `SystemSnapshot` gained optional `source`, `gpu`, `screen`, `timezone`,
  `locale`, `memoryApproximate`, `uptimeIsSession`, `storage*`, `connection`,
  `location`. Browser values are marked approximate instead of invented.
- `src/desktop/ui/environment.ts` collects the browser-visible subset (OS hints,
  cores, deviceMemory, WebGL renderer, screen, battery, storage) and asks for the
  real device position only after an explicit "Use device position" click.
- Live preview chat: `server/preview-api.mjs` mounts `/api/chat` (streaming) and
  `/api/geo/reverse` in `vite dev` only — a Vite plugin, so no HTTP route exists
  in a build. Default upstream is keyless; override with
  `FAIRY_PREVIEW_LLM_URL` / `_MODEL` / `_API_KEY`, or disable with
  `FAIRY_PREVIEW_OFFLINE=1`. It grounds replies in the measured context and has
  no shell/file access. The page badge reads PREVIEW LINK vs SIMULATION.
- Stage ticker and telemetry are generated from the snapshot; the fictional
  RopeNet ticker text is gone.

---

## v0.7 — H.D.D. presence shell (2026-12)
- UI is now a full-window presence screen (`Stage.tsx`, `HoloCore.tsx`) plus a
  slide-over console (`Console.tsx`) with one rail (Chat / Status / Providers).
  The old 400px sidebar + orb badge is gone; the whole sigil is the control.
- Design system lives in `src/desktop/ui/theme.css`; display type is bundled in
  `src/desktop/ui/fonts/` (Chakra Petch, IBM Plex) so the app renders offline.
- `demo-bridge.ts` is a browser-only simulation installed by `renderer.tsx`
  when no Electron preload bridge exists, so the preview is usable. It never
  runs in Electron and is labelled SIMULATION in the UI.
- Contracts kept for e2e: dialog `aria-label="Fairy side panel"`, heading named
  Fairy, rail buttons aria-labelled Chat/Status/Providers, a single textarea,
  "Sign the agreement", "Close panel", tool activity `aria-label`.
- `vite.config.ts` sets `strictPort: true`: the preview proxy and health check
  always use the assigned port, so a busy port fails visibly instead of drifting
  to 3001+. Note this sandbox can inherit ownerless IPv6-only listeners from an
  earlier session; they block a `::` bind but not `0.0.0.0`, which is why the
  dev server is started with `--host 0.0.0.0`. `.freecode/portclear.py <ports>`
  frees a port by listening-socket ownership (never by process name).
- v1.3.2: a failed model call must still produce a message in the log. The
  keyless preview upstream serves one request per IP and returns 429 while the
  previous reply streams; `streamOnce` retries busy statuses four times, and
  `busyReply` streams an honest explanation as her answer when retries run out.
  Never end `/api/chat` with only `{error}` — an empty turn reads as being
  ignored. The preview bridge also stays on the live link after a drop instead
  of silently switching to simulation.
- v1.5.0: the testing zone is checks against real dependencies, never demo
  data. A subsystem that is unavailable returns `{ skip }` with the reason —
  never a pass. Probes (task, reminder, file) clean up after themselves, and the
  command-gate check calls `registry.execute('command_run', …, false)` rather
  than reading the setting, so it proves enforcement. The preview runs its own
  five checks over the dev bridge and labels them `scope: preview`.

---

## v1.6 — the visible cursor / desktop pointer control (2026-12)
- Native component story (told to Master before code): Windows is the easy one
  — PowerShell + embedded C# P/Invoke (`SetCursorPos`/`SendInput`) via
  `-EncodedCommand` UTF-16LE base64, no compiler, UIPI/UAC still block elevated
  windows. macOS needs Accessibility (TCC) for `CGEventPost`; `osascript -l
  JavaScript` is best-effort and a signed native helper is the reliable route.
  Linux is X11-only: a tiny C helper using `dlopen` + XTest is compiled on
  demand with `cc`/`gcc -ldl` (no dev headers) into app data; Wayland refuses
  with a named reason. The overlay window itself is Electron on all platforms.
- Coordinates are screen DIPs everywhere (overlay, model, geometry); only
  `toBackendPoint` in `main.ts` converts via `screen.dipToScreenPoint` on
  win32/linux. `POINTER_OVERLAY_SIZE`/`POINTER_HOTSPOT` (26,26) in `main.ts`
  must match `.f-cursor-pulse` left/top and `ARROW_PATH` in `CursorDock.tsx`.
- `pointer` is gated by `allowPointerControl` (default off, separate from
  `allowCommandExecution`), risk `act`, and rejects unknown argument keys
  outright (learned from a failing test: extras like `shell` were silently
  ignored before). `screen_info` is `read`. Registry: 15 tools, `HANDS`: 15.
- Ordering contract in `PointerService.run`: probe → clamp → glide (overlay
  shown) → `toBackendPoint` → inject → pulse → hold. Overlay failure means no
  injection. Pulse failure after a landed click is cosmetic, not a failure.
- `settings:setPointerControl` on macOS calls
  `systemPreferences.isTrustedAccessibilityClient(true)` on arming; journalled
  as `settings.pointer-control`. Preview bridge refuses arming (`ok:false`) and
  `pointer.onEffect` is a no-op; `/cursor` is an `electron` command.
- Device checks: 11. `pointer.gate` fails if `pointer` executes with the gate
  closed (actually calls the tool); `pointer.backend` reports the read-only
  probe (pass/skip), never injects.
- Verified here: pointer/overlay/service/backend unit suites (36 tests), real
  compile + run of `LINUX_POINTER_SOURCE` with system `cc` against real
  `libX11.so.6`/`libXtst.so.6` — fails with `cannot open X display (is DISPLAY
  set?)` in this container. NOT verified: real injection on any desktop, the
  PowerShell shim and the JXA script on real Windows/macOS, and the overlay's
  pixels (no display server in this workspace). Say so; never claim otherwise.
- README now says 29 commands and 15 tools; keep in sync.

---

## v1.6.1 — "demo model" label in chat (2026-12)
- `server/preview-api.mjs` exports `previewBrain(env)`: `demoModel` is true only
  when the default keyless public upstream is used (no `FAIRY_PREVIEW_API_KEY`,
  default URL). `/api/health` returns `demoModel`; keep `preview-api.d.mts` in
  sync (it is hand-written).
- `src/desktop/ui/brain.ts` is the single source of the label: `useBrain()` reads
  `<html data-demo-mode / data-demo-model / data-demo-model-name>` (written by
  `demo-bridge.ts` `setMode`) and listens for `fairy:demo-mode`. Kinds: `demo`
  (DEMO MODEL · free public model), `live` (LIVE MODEL · name), `scripted`
  (SCRIPTED DEMO · no model), `app` (Electron: no label at all).
- Chat shows the pill in `.f-log-head` and a `.f-msg-brain` tag on each Fairy
  turn (never on Master's). App's bottom badge says DEMO MODEL too in demo mode.
- Traps: `Chat` calls `scrollIntoView` in an effect — jsdom needs a stub in
  tests that mount with createRoot. The Vite dev root is `src/desktop/ui`, so
  modules are served at `/Chat.tsx`, not `/src/desktop/ui/Chat.tsx` (the latter
  returns index.html with 200 — don't mistake that for the transform).

## v1.7 OS hands and body (2026-12-24)
- New tools: `key_inject`, `clipboard`, `window_control`, `fs_write_text`,
  `screenshot` (registry now 20). `ToolExecContext` has seven gates; each
  executor checks its own gate first, rejects unknown args, then validates.
- Gates: `allowKeyboardControl`, `allowClipboardControl`, `allowWindowControl`,
  `allowFileWrite`, `allowScreenCapture` (plus `launchAtLogin`) live in
  `FairyConfig`/`PersistedConfigWire`; one journalled IPC
  `settings:setOsGate` `{gate, enabled}` flips them. Tray changes broadcast
  `settings:changed` (`window.fairy.settings.onChanged`).
- Backends live in `src/desktop/os/backend.ts` (keyboard + window, same
  pattern as the pointer); autostart in `src/desktop/autostart.ts` (Electron
  login item on win32/darwin, XDG entry on linux, always read back). Never
  claim success without the readback.
- Tool-result JSON is capped at 6000 chars: any tool that returns user text
  (see `clipboard` read) must trim the text so the serialized envelope stays
  valid JSON, not rely on the cap.
- Electron 40's `clipboard.readText()/writeText()` return promises — await
  them.
- `readAutostart` distinguishes ENOENT (clean off) from EACCES/ENOTDIR/non-file
  (honest ok:false); keep that when touching autostart.
