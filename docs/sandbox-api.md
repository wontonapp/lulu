# sandboxd API (A2 → A1)

Loopback-only service on `127.0.0.1:3022`. Every request needs
`x-sandbox-key: <key>`; the key is in `.data/sandboxd.key` (read it at API
start). `/healthz` is open. Errors are `{error:{code,message}}`.

Tiers: `L0` in-process mirage terminal (builtins, jq/sed/awk, monty Python);
`L1` gVisor container (uv/pnpm/gcc/git, real Python); `L2` Kata VM with
Chromium. `auto` keeps builtins on L0 and escalates everything else to L1.
Every tier sees the task tree at `/task` (and `/workspace`), the user home at
`/home`, shared spaces read-only at `/shared/<name>`. Those paths are symlinks
into a per-container `/slot` directory, so a warm container can be handed out
without recreating it.

Package installs are paused after a P0 review: `uv`/`pnpm` are still thin
clients but always answer「装包功能暂停（安全修复中）」; baked image libraries keep
importing. The frozen design ran the real tools on the host against a read-only
shared cache and copy-on-write per-user environments (`STORAGE_ROOT/cache`,
outside the user quota). `uv pip install` goes to `/venv/lib/python3.11/site-packages` (already
on `PYTHONPATH`); `pnpm add` writes the task's `node_modules`. Common Python
libraries are baked into the image; Python playwright is not.

**A1 never mounts storage itself**: `POST /acquire` with `{taskId,userId}`
makes the daemon create the trees under `STORAGE_ROOT` and link them into the
task's sandbox. A claimed warm container is reused as-is; only its slot links
change. Write access into shared spaces (the per-space mounts of a fresh
container) is not available on a claimed warm container; the tree stays
readable at `/shared`.

## POST /acquire

```json
{"taskId":"t1","userId":"u1","tier":"auto","needs":{"cpu":2,"memoryMb":2048},"waitMs":20000}
```

`200 {"status":"ready","sandbox":{...}}` or `202 {"status":"queued","queue":{"queuePosition":1,"reason":"project memory cap","waitedMs":20000}}`.
Call once per task before the first tool; `auto` only builds the L0 terminal.
`waitMs` defaults to 20s. `sandbox` fields: `sandboxId, taskId, tier, state,
cpu, memoryMb, createdAt, rebuilt?, cdpUrl?, screenUrl?`.

A paused sandbox is unpaused before it is handed back.

## POST /exec

```json
{"taskId":"t1","userId":"u1","callId":"c-1","command":"uv pip install requests","cwd":"/task","timeoutMs":120000,"tier":"auto","stream":false}
```

Non-stream answer (`200`):

```json
{"callId":"c-1","exitCode":0,"stdout":"…","stderr":"","truncated":false,"timedOut":false,"tier":"L1"}
```

`stream:true` answers `text/event-stream`; each `data:` line is
`{"type":"start","tier"}` / `{"type":"chunk","stream":"stdout"|"stderr","chunk"}` /
`{"type":"end","exitCode","truncated","timedOut"}`. A terminal failure writes
`event: error` with `{code,message}`. Output is capped (1 MiB per stream,
`truncated:true`); `timeoutMs` defaults 60s, max 600s.

On `tier:"auto"` a task with a live container keeps running every later line
there, and loopback commands (`localhost`, `127.0.0.1`, `[::1]`, a bare port)
run on a container even before that. A task holds at most one container: when
the L2 browser tier starts it replaces the L1 shell container, and later L1
requests reuse the L2 one. The answer's `tier` is where the line really ran.

## POST /cancel `{"callId":"c-1"}`

Kills the line's process group (`TERM`, then `KILL`). A non-stream `/exec`
then answers `409 cancelled`; a stream gets `event: error` `cancelled`.

## POST /release `{"taskId","tier"?}`

Idle timer only: pause after 3 min, destroy after 15 min (storage survives).

While a CDP relay connection is open the sandbox is neither paused nor
destroyed; the idle clock restarts when the last one closes.

## POST /resize `{"taskId","cpu","memoryMb"}`

`{"applied":true,"sandbox":{...}}` or `{"applied":false,"reason":"…","recreate":true}`
when the runtime refuses live resize (then release + acquire at the new size).

## POST /destroy `{"taskId","tier"?}`

Immediate destroy.

## POST /touch/:taskId `{"tier"?}`

Cheap activity ping for callers that reach a container on their own: resets
the idle clock, unpauses when paused. `{"ok":true,"state"}`.

## GET

- `/sandbox/:taskId` — `{sandboxId,tier,state,cpu,memoryMb,createdAt,cdpUrl?,screenUrl?}`
- `/preview/:taskId` — `{upstream:"127.0.0.1:<port>"}` for the preview gate
- `/queue/:taskId` — `{queuePosition|null}`
- `/stats` — host memory/load, pool levels, per-sandbox CPU/memory/age
- `/metrics` — Prometheus text
- `/healthz` — open; `{status,docker,runtimes,mirage,sandboxes,queue}`

## GET WS `/browser/:taskId/screencast?quality=auto|high|smooth`

Binary JPEG frames from `Page.startScreencast`; JSON text messages carry
`{"type":"quality","value":"high"|"smooth","auto":bool}` on auto switching and
`{"type":"meta","url":…}` when the address changes. `auto` drops to `smooth`
when this socket backs up, skips frames above 2 MiB of backlog, returns to
`high` after it drains. Send `{"type":"quality","value":…}` to switch mode and
`{"type":"bandwidth","byps":<bytes/s>}` once a second (the client counts bytes it
actually received; two low reports drop a tier). `auto` stays compatible with a
single stream per viewer. No viewer, no encoding
(`Page.stopScreencast` on close).

## GET WS `/browser/:taskId/input`

Own CDP session, so input never queues behind video. JSON messages:
`{type:"mouse",event:"down"|"move"|"up",x,y}`, `{type:"wheel",x,y,deltaX,deltaY}`,
`{type:"touch",event:"start"|"move"|"end",x,y}`, `{type:"key",event:"down"|"up",key,code,keyCode,modifiers,text?}`,
`{type:"text",text}` (IME/composed text). Coordinates are viewport pixels.

## GET `/browser/:taskId/state`

`{url}` of the page target, for the address bar and takeover handover.

`cdpUrl` from `/sandbox/:taskId` is for Playwright `connectOverCDP`.

`cdpUrl` is a relay on this daemon, not the container port:
`/browser/:taskId/cdp/*` proxies Chromium's HTTP endpoints and its WebSocket
to `connectOverCDP`. It needs no key (Playwright sends none) and rewrites
`webSocketDebuggerUrl` back onto itself. An open relay socket counts as
activity.

## Instance namespace

Several daemons share one host (the live install and temporary test
instances). `SANDBOX_INSTANCE` names this one; it goes into container names
and the `demo-atelier.instance` label, and the startup sweep only removes
untracked containers carrying this instance's label. Containers without the
label predate the namespace and are swept by whichever instance starts first.
The default derives from `SANDBOX_NETWORK` (`demo-atelier-sandbox-<name>` →
`<name>`).

## Status codes

`401` key (relay excepted), `404` unknown task/sandbox, `409` cancelled, `429`
capacity (`capacity` is a queue signal, not a failure), `500` runtime fault.
