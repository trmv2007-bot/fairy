# Security

## Supported versions

Fairy is a desktop application distributed from this repository. Only the
latest tagged release is supported with security fixes.

| Version | Supported |
|---|---|
| 1.1.x | yes |
| 0.6.x and earlier | no |

## Reporting a vulnerability

Report privately through GitHub:
**Security → Advisories → Report a vulnerability** on
`trmv2007-bot/fairy`. If that is unavailable, open an issue that says only
"security report — requesting a private channel" and nothing about the flaw.

Please include the version, the platform, what an attacker gains, and the
smallest reproduction you have. Do not attach real API keys, transcripts or
personal file contents. Expect an acknowledgement within a few days; fixes are
shipped in a tagged release with credit unless you ask to stay anonymous.

## Threat model

Fairy runs with the privileges of the signed-in user. The design assumes the
model output is untrusted and the renderer is compromised-adjacent:

- **Renderer** is sandboxed with no Node integration, a strict CSP, and
  navigation / `window.open` / webview / permission lockdown. It reaches the
  main process only through the typed `contextBridge` surface.
- **Credentials** cross the bridge as opaque `cred_` handles. There is no
  plaintext fallback: without OS key storage, keys are session-only.
- **Secrets** are stripped from persisted records by shape before any write.
- **Tool execution** is gated. `command_run` needs both `allowCommandExecution`
  and an allow-listed binary; file reads are confined to configured roots.
- **Network egress** from the web tools is read-only and URL-guarded: loopback,
  RFC1918, link-local, `.local`, `.internal`, `.onion` and non-HTTP schemes are
  refused before a request is made. Responses are size-capped.
- **Native broker** operations fail closed; the upgrade evaluator rejects rather
  than guesses.

Known non-goals: protection from a local administrator, from malware already
running as the same user, or from a malicious model provider that receives data
you chose to send it. Search queries leave the machine by design.

## If a credential is exposed

Revoke first, then replace. Do not delete the message and hope.

1. Revoke the key at the provider (GitHub → Settings → Developer settings →
   Personal access tokens, or the provider's dashboard).
2. Issue a new key and store it through the app's Providers panel or your OS
   keychain — never in a tracked file, a shell history, or a chat message.
3. Check `git log -p` and the repository's secret-scanning alerts for the value
   before assuming it was contained.

`.env` is ignored by git. `.env.example` contains placeholders only.

## Dependency and build integrity

The lockfile is committed and CI installs with `npm ci`. Electron Builder
unpacks native modules so `better-sqlite3` loads from the asar, and the packaged
app is smoke-tested with `fairy --doctor`. Releases are built on GitHub runners
by `.github/workflows/release.yml`. Installers are not code-signed yet, so
Windows SmartScreen will warn and no signature can be verified — if that matters
for your threat model, build from source at the tagged commit instead of running
a downloaded binary.
