# Security

## Trust boundaries

| Zone | Trust |
| --- | --- |
| Browser | untrusted input, untrusted rendering |
| API process | trusted code, trusted sequencing |
| Sandbox container | **untrusted**: runs model-influenced commands |
| Network between them | no TLS, but no host exposure |

The API is the only component allowed to decide sequence numbers and payload
shape. The sandbox may lie, so agentd events get re-validated before fan-out
once the real daemon exists.

## Controls in the baseline

- **Sandbox user**: uid/gid 10001, no sudo, home not writable in the image.
- **Preview server**: read-only GET/HEAD on `/workspace/public`, directory
  indexes resolved through `realpath`, so symlinks cannot leave the root.
- **Filesystem**: container `read_only`, writable paths are tmpfs (`/workspace`,
  `/tmp`) only.
- **Kernel surface**: `cap_drop: ALL`, `no-new-privileges`, custom seccomp
  profile (`sandbox/seccomp.json`, default `ERRNO`), `pids_limit` and memory/CPU
  caps.
- **Network**: `cellar` is an internal network; the sandbox takes no host port.
  Nothing egresses until an allow-listing proxy is added.
- **Input validation**: WS payloads and tool arguments are checked
  structurally; unknown arguments are rejected, not ignored.
- **Transport hygiene**: SSE is `no-transform` with keepalives, so proxies do
  not buffer or cut streams silently.
- **Web headers**: Caddy sets `X-Content-Type-Options`, `Referrer-Policy`,
  `X-Frame-Options: DENY`, a restrictive `Permissions-Policy`, and hides
  `Server`.
- **Service worker**: only static assets are precached; `/api/*` and `/healthz`
  stay network-first (`navigateFallbackDenylist`).

## Chat safety gate

Visitor DMs and groups run an entry check before the agent answers and an exit
check before the draft is sent.

- Entry verdicts are three levels: `pass`, `decline` (out of scope once) and
  `stop` (injection, impersonation, secret/prompt requests, repeated probing).
  A decline is generated as a short normal reply and does not pause the chat;
  another decline by the same sender within 30 minutes escalates to stop.
- An exit hit keeps the draft and asks the owner instead of sending it.
- A check that itself fails (timeout, connection, truncated/bad JSON) never
  lets the draft through. The message goes unanswered, the chat stays open, and
  the reader is told to resend; the category stays in collapsed details. A stop
  pauses the chat until the owner restores it from the safety card.
- Verdicts are plain JSON with `level`/`hit` as the first field. There is no
  regex fallback: only a complete JSON object is accepted. Failure logs carry
  category, model source, elapsed time, output tokens and finish reason only,
  never prompt text.

## Threat notes

- **Command injection** — the model writes command lines. The sandbox is the
  mitigation: caps, read-only root, no secrets mounted.
- **Resource exhaustion** — per-container limits plus the 64 KiB WS payload cap
  and `EVENT_HISTORY` ring bound memory in the API. A run kills its container on
  timeout (not implemented yet).
- **SSRF via `net.fetch`** — runs inside the sandbox with the sandbox's network;
  no allow-list yet, so link-local/metadata targets are reachable (they are not
  the host's metadata service under gVisor/Kata).
- **Event forgery** — task events are API-authored; the legacy WS `tool.call`
  still accepts any authenticated session.
- **Preview links** — HMAC grant in the path over task, viewer, expiry and any
  allowed origins, 1h TTL, no cookie; unsigned/expired/forged/wrong-task links
  and traversal outside the archived root are refused. Pages run in a sandbox
  CSP without `allow-same-origin`, so each page is an opaque origin.
- **Session cookies** — opaque UUIDs with an HMAC, `HttpOnly`, `SameSite=Lax`;
  a run is only readable by the session that created it.
- **PWA cache poisoning** — precache covers build output only; `sw.js` and the
  manifest are served `no-cache`.

## Secrets

- Nothing is baked into images; `deploy/.env` is git-ignored (template is
  committed).
- API env holds `API_KEY`, `SESSION_SECRET`, `PREVIEW_SECRET`, the OpenSandbox
  keys and the Ollama URL; none are mounted into a sandbox.
- Minted preview URLs carry only an HMAC and expiry, never a key.

## Dependencies

- Lockfile committed; `npm ci` in CI and Docker builds.
- TypeScript strict, `noUncheckedIndexedAccess` on.
- Playwright and the base image are pinned; Chromium is the only browser.
- No runtime dependency in `packages/shared` by design.

## Reporting

Open a private security advisory on the GitHub repo, or a PR with a failing test
that demonstrates the issue. No bounty program yet.

## Known gaps

No accounts, rate limiting, audit log, image scanning or base-image signature
verification. Session cookies are open to anyone who reaches the port. Tool
routing assumes the caller honours profiles; the API picks the sandbox server
per tool but does not verify the runtime the server claims.
