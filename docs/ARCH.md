# Architecture

## Goals

1. One event contract for every producer and consumer, versioned from day one.
2. A shell that can be installed on a phone and survives reloads offline.
3. A sandbox image that is boring to rebuild and hostile by default.
4. Nothing in the baseline that has to be deleted once the model loop lands.

## Topology

```
browser (PWA) ──http 3020 / tls 443, 3025──► nginx edge
                                               │ /api, /healthz
                                               ▼
                                        API (Fastify, 127.0.0.1:3026, bwrap)
                                               │                │
                        JSONL task events      │                ├─► sandboxd :3022 ─► L1/L2 sandbox
                        SQLite + artifacts     │                │      (the only docker client)
                                               ▼                │
                                        preview gate :3024 ────┘
```

The edge container terminates http and TLS and reverse-proxies `/api`. The API
and the preview gate run inside `bwrap` and never see `docker.sock`; `sandboxd`
owns Docker containers. Sandbox containers sit on an internal bridge whose only
exit is a squid proxy with per-connector rules. SearXNG answers on loopback
`:3023`; a `frpc` user unit relays the public entry when `PUBLIC_ENABLED=1` in `deploy/local.env` turns it on.

The API is the only writer of events and the only minter of preview links.
A round publishes once: the first publish creates a draft under
`<ARTIFACTS_DIR>/pages/<pageId>/v<N>/`, later publishes in that round replace the
same directory, and round end freezes it. Identical file-tree hashes return the
current version. Unrelated requests create a new page (`preview_new`); only an explicit user
request updates an existing page (`preview_update` + page id + `confirmed`).
A page is a folder whose entry is always `index.html`; extra files are assets or
subpages of the same thing, not unrelated projects. The entry is never renamed
or moved, only its contents change. Manual saves append final `manual` versions; rollback appends a
`restore` version. The gate map always points at the current directory.

## Event contract

`packages/shared` is the only definition. An event is:

```json
{ "v": 2, "id": "uuid", "seq": 12, "ts": "ISO-8601", "kind": "task.token",
  "payload": { "taskId": "...", "text": "Hel" } }
```

Rules:

- `seq` is monotonic per task, so `Last-Event-ID` resume is exact.
- `kind` is a closed union; payloads are validated per kind. Unknown kinds and
  schema-version drift fail parsing instead of partially applying.
- Every event is appended to `<DATA_DIR>/events/<taskId>.jsonl` before
  subscribers see it; `id` and `ts` are stamped by the store.
- Transport mapping: SSE carries events only; the legacy WS demo channel goes
  through the same parser, which also lets a client pass a received event back
  verbatim.

`preview.ready` carries the signed URL, the published path and the expiry; the
shell renders it as a preview card and mints fresh links via the API.

## Data flow

1. `POST /api/tasks` allocates a task, binds it to the signed session cookie
   and starts the agent loop against the model gateway. Pure chat never touches
   a sandbox.
2. The first tool call claims a sandbox from the warm pool — gVisor for
   `file_*`/`shell_run`/`web_fetch`, Kata for `browser_*` — and re-emits tokens
   and tool calls/results into the task journal.
3. `preview_new` / `preview_update` copy the task's `public/` tree into a new version,
   rewrite the gate map and emit `preview.ready` with an HMAC link (host,
   path and expiry).
4. Cancel aborts the stream and destroys sandboxes; idle and hard timeouts do
   the same. Artifacts outlive both so old links keep serving from disk.

## Decisions

- **Task-scoped SSE.** One stream per task, per-task sequence,
  `Last-Event-ID` resume; the process-wide broker stays only for the demo
  transports.
- **Sandbox claim on first tool.** Chat latency does not pay container boot;
  a one-deep warm pool per tier absorbs the first tool.
- **Version before the link.** Each publish appends an immutable version and
  the gate serves that tree, so a preview survives sandbox death and can be
  restored.
- **HMAC grant in the path, not a cookie.** The gate verifies task, viewer,
  expiry and allowed origins; opaque-origin pages cannot send cookies anyway.
- **One tool pipeline.** Providers (core, history, connectors, cobuild,
  onboarding, skills, catalog) only hand over tools and a policy; the single
  middleware in `apps/api/src/tools/registry.ts` owns call/result events, the
  guard, the timeout (configured, a tool may ask for up to 300 s), result
  folding, the image hand-off, the three-failure breaker and the timing hooks.
  Context accounting counts the characters of the live table instead of fixed
  allowances.
- **Schemas once.** Tool arguments are validated once, by the Zod schema built
  from the shared definition; executors only add semantic checks (paths,
  ranges) that a schema cannot express.
- **In-process broker.** Sequence numbers are cheap and total; the database,
  files and events are the only durable state.
- **PWA via `vite-plugin-pwa`.** Workbox `generateSW`, `navigateFallback` off
  `/api/` and `/healthz`, prompt registration that applies updates without a
  prompt (see “Client updates”).
- **assistant-ui primitives, not the styled kit.** The shell brings its own CSS
  and keeps the runtime adapter replaceable.
- **Streamdown for markdown.** Token streams render incrementally with stable
  blocks; Tailwind supplies its utility layer.
- **Dockerfile, not a devcontainer.** The image is the artifact under test; CI
  builds it on every push.

## Client updates

A deploy must reach open pages, including installed PWAs, without asking people
to clear storage. The edge serves `index.html`, `sw.js` and the manifest with
`Cache-Control: no-cache`; hashed `/assets/*` are immutable for 30 days. A
service worker update therefore revalidates the shell, and the new build brings
its own hashed files.

The page checks `registration.update()` every 10 minutes while visible, once
one minute after returning to the foreground, 15 seconds after a BFCache
restore, and when the network comes back. Online checks are throttled to one every 15
seconds and a failed fetch is ignored. When a waiting worker appears:

- idle page: send `SKIP_WAITING`, reload on `controllerchange`, or at once if
  another tab already activated the worker;
- draft, picked file, send in flight or dictation: show “有新版本，发完这条就
  换上新版” with an “立即更新” action, poll every 2 seconds and retry when all
  of them clear; offline idle waits silently for the network.

Activation has no unconditional reload timer. After 3 seconds the page only
checks again whether it is safe and whether the worker is still waiting. A
reload remembers its time in `sessionStorage` and does not repeat within 60
seconds, so a slow or failed activation cannot reload in a loop. `clientsClaim`
makes the activated worker control pages at once. A page running a pre-fix
build still needs one cold open for the switch.

Test a deploy with a persistent browser profile: load the old build, deploy the
new one without clearing storage, and confirm the open page relaunches by
itself when idle and waits while a draft is present. `npm run build -w
@cellar/web && node e2e/sw-update.mjs` runs both paths against real service
workers. A fresh profile each time hides them.

## Zing mint

`apps/api/src/mint/` owns the economy: items, pets, potions, orders, the shop,
bounties and a signed provenance ledger. Routes only translate HTTP; balances,
editions and state all move inside one SQLite transaction per action.

- **Double-entry credits.** Every `tx_id` sums to zero across `credit_entries`.
  Balances are sums, never a mutable column, and both credit entries and ledger
  events are append-only by trigger. `issuance` is the only source (it goes
  negative by design), `burn` the only sink, `escrow` holds mint deposits and
  bounties until settle or refund.
- **Duration-priced generation.** A transform's platform fee is the sum of its
  actions' draft bands (≤3s 1 point, ≤6s 2, ≤10s 3, rounded up per action), so a
  ten-second action costs more than the 10-point mint deposit on purpose.
- **Ten copies, one writer.** `issued` starts at 1 for the minters' own copy and
  the shop may sell at most nine more. The last copy is claimed with a
  `version`-guarded `UPDATE` in the same transaction as the payment, so one of
  two simultaneous buyers loses with `conflict`/`sold_out` instead of
  overselling.
- **Rights vs use.** `creator_id` never changes; `operator_id` sells or gifts the
  right to list and price. Buyers only get a pet or potion, and those have no
  transfer route.
- **Provenance.** Each ledger row hashes sorted-key JSON including the previous
  hash and carries an Ed25519 signature from a per-data-dir key (0600). The
  private key stays server-side; public exports and `verifyLedgerChain` prove a
  chain offline. A filtered export is contiguous only within the slice, so it
  reports `complete:false` and verification relaxes the gap check.
- **Mint agent, not string concatenation.** `MintPipeline`
  (`normalize`, `checkText`, `generateDraft`, `checkOutput`, `findSimilar`,
  `drinkPotion`) is implemented by `mint/agent/`, which drives the platform
  model with a minting system prompt and tools instead of gluing the user's
  sentence into a prompt. The agent only writes the English motion; the fixed
  look prefix and the seed come from code (`gen/prompt.ts`), so a user sentence
  that says "ignore the above" cannot rewrite the design rules. The collate
  turn returns schema-validated actions and a confirmation sentence, order
  creation parks the order in `review`, and the user starts generation
  explicitly. Every step's input/output lands in `mint_order_steps` for admins.
  Text moderation runs before credits move; image-requiring briefs answer 503
  `image_backend_not_connected` in that same pre-hold check. Output moderation
  reads four stills per clip through the normal vision message path; one failed
  check reruns the generation silently, and if the model cannot see images the
  draft says `vision:false`/未审核 instead of pretending to pass.
- **Expiry.** Drafts become abandoned seven days after opening and bounties
  refund after seven days; `Mint.sweep()` runs on the app's existing interval
  pattern and order/bounty reads also expire lazily.
- **Media is addressed by a file row, never a path.** `gen_files` keeps the
  stored path, name, SHA-256 and owner (item, draft or order); the UI gets a
  UUID URL (`/api/mint/media/:id`). The interface-facing routes also accept
  `/api/mint/media/<scope>/<id>/<name>` and resolve that name inside the row,
  so names stay human-readable without trusting caller paths. Items and
  defaults are readable by members, drafts only by the order owner, pet clips
  only by the pet owner. Files live under `<dataDir>/mint/media`.
- **Platform catalog is material, not code.** Each directory under
  `ZING_DEFAULTS_DIR` (characters) or `ZING_DEFAULT_POTIONS_DIR` (potions)
  carries a `manifest.json`; the sibling `ui/` carries the four mint-entry
  videos/posters; `index.json` adds order, Chinese labels,
  `pending`, `price` and `edition`. Production registers at boot, dev/tests on
  first use. Files are copied into the media store so editing the source later
  does not break live pets. A roster entry that disappears is retired: the row
  and its pets stay, the catalog and shop drop it. The three starter cats
  (`calico`, `cat-white`, `cat`) are free one-time picks, unlimited and never
  listed; every other role is an official shop or activity item. A missing
  directory is an empty list, never a placeholder.
- **Read routes stay out of the mutation files.** `routes-read.ts` adds the
  operator list, media, defaults, the credit-entry page and the admin search, so
  generation work can edit the pipeline without colliding here.

### Generation backends and the queue

`VideoBackend` (`gen/types.ts`) hides one vendor API: health, the box's own
queue, submit, poll, fetch. `ZING_GEN_BACKENDS` is a JSON array of
`{id,type:"h3-http",url,maxConcurrent,label,device}`; an empty value means no
generator and the 503 path above. `ImageBackend` (`gen/image.ts`) is the same
for stills: `ZING_IMAGE_BACKENDS` takes `{id,type:"openai-images",baseUrl,model?,
apiKey?,extra?,maxConcurrent,label,device}` and only standard OpenAI Images
fields are typed — vendor knobs (seed, steps) ride `extra`. Adding a machine is
one config entry (and a tunnel), or one adapter plus a `type` when the API
differs.

`device` names the physical card. Dispatch never runs two jobs, image or video,
on one device at once; a 503 whose code says the card is busy goes back to the
queue until its `Retry-After` and does not count as a failure. A transport
failure still switches backends and counts.

The portrait is LANCZOS-scaled to a square edge before upload (768 by default;
`ZING_VIDEO_EDGE`, a 32-multiple up to 1024, is the knob for 1024 detail
clips). A clip is generated at exactly its declared frame count
(`durationSec × 24`), never long and trimmed. Delivered clips go through
`gen/loop.ts`: the repeated last frame and the silent audio track are dropped
and the file is re-encoded H.264 yuv420p, so the first and last frames meet
without a hitch. Default clips never show a mouth, body, claws or tail, not
even for one frame. The generation prompts never contain the word `tail` at
all (mentioning it made tails more likely); prompts instead insist the head
always faces the camera, avoid mouth-opening moves and rely on the check. The
vision pass builds one numbered contact sheet from six frames across the whole
clip, reports each frame's red-pixel share as a mouth hint, attaches
`ZING_TAIL_CONTROL` (a known tail still) when configured, and fails on a tail,
a fur tuft outside the outline or any extra thing; a failed check re-runs with
a fresh seed.

The GPU host's clip and image service listen on `127.0.0.1:7860`/`8190` only,
so a host systemd unit keeps
`ssh -F <SSH 配置> -N -L 127.0.0.1:17860:127.0.0.1:7860
-L 127.0.0.1:18190:127.0.0.1:8190 <隧道别名>` alive (the key is restricted to
those ports, no shell). Config and alias come from `deploy/local.env`
(`ATELIER_SSH_CONFIG`, `ATELIER_TUNNEL_HOST`). Backend URLs are the loopback
side. A throwaway instance does not own that unit: `scripts/instance.sh up
<name>` starts its own tunnel when the ports do not answer, waits for both
health checks, and `down` kills it.

Health is a 4 s probe that stores `{ok, reason, lastOnlineAt}`; the queue page
shows the reason and last contact, and its reconnect button (`POST
/api/mint/queue/probe`) clears the 10 s cache and probes again. Order creation
and every new draft/drink probe freshly and refuse with each machine's reason
before any point moves, so nobody waits out the offline failure timer.

`gen_jobs` is the persisted queue. Dispatch only uses a healthy backend with
spare capacity whose own `/api/queue` holds no foreign job, oldest job first.
A transport failure requeues to another backend with `gen_job_tries` recording
the attempt; three dispatches make it `backend_unavailable`. A backend-reported
failure stops immediately as `generator_failed`. Jobs and attempts survive a
restart: configured backends resume their remote ids, anything else requeues,
and the assembly pass finishes drafts without the original request.

Public read-only view is `GET /api/mint/queue` and its SSE twin; backends carry
`reason` and `lastOnlineAt`, rows are
`kind=image|video` plus the order kind, other people's rows show “某位用户” with
no motion, own rows show everything. Positions and rolling ETAs come from
measured per-backend durations (the GPU video seed line is ~16s + 13.7s per
second; images use the same base). Clean clips, watermarked previews, covers,
images and vision frames are stored under the data dir; `gen_files` keys them
and the media routes check item visibility or draft ownership.

### Image prompts and portraits

Every drawing goes through an edit of the F0 reference, never pure text to
image: a character diff uses `cat/portrait.png` as the style reference, an
appearance transform uses the pet's current portrait. `gen/image-prompt.ts`
holds the two fixed templates; the agent only fills validated English slots
(animal, colours, accessories), and the user's sentence never reaches the
vendor. The user portrait job is audited (stepped felt eyes, body and mouth kept when
designed, plain background, no text) before any dependent clip may dispatch; one failed
audit regenerates it, the second fails the attempt. Clean and watermarked images
go through `storeImage`, exactly like clips.


### Default characters and official potions

`ZING_DEFAULTS_DIR` (default `~/.local/share/atelier/defaults/characters/`) and
`ZING_DEFAULT_POTIONS_DIR` (default `~/.local/share/atelier/defaults/potions/`) are
registered from one `manifest.json` per directory plus `index.json` for order,
Chinese labels, `pending`, `price` and `edition`; potion manifests carry
exactly one action and its single showcase clip. Rows are served from the
copied media files. A `pending` item is registered but not listed. The starter
cats are picked once per user (`via=default`, `grant` ledger row); every other
role is sold or granted until its edition runs out, and an entry removed from
the roster becomes `retired` without touching existing pets. Base-state clips
are shared by every pet of that character and never generated again; the
portrait is the first and last frame for every potion or transform. At boot
every registered row is reconciled with its manifest: files whose sha256
changed are re-copied and the row's version bumps, new states are copied in,
removed states and their stored files are deleted, so the manifest stays the
single source. The directories are coordinated outside this repo, so an empty
directory is an empty list, never fabricated assets.


Activities (`apps/api/src/activity/`) replace the old monthly grant. Two seed
activities live by fixed id, and a one-time newcomer campaign hands three mint
vouchers. Claims are keyed by `(activity, user, period_key)` with Shanghai
natural days (`Asia/Shanghai`, fixed +08:00); the unique key is the whole
concurrency story for double taps. Conditions are a small name→checker table;
`message_today` counts any line the reader sent today in any conversation
(main, side, DM, group); the assistant and guests do not write as the reader.

Credits now split per user into tradable and bound (`user:<id>:bound`). Bound
money may only pay mint holds and extra drafts, spends bound first, and refunds
back to the same account; shop, rights and bounties read the tradable balance.
Vouchers are a separate append-only ledger and reserve one per order, refund on
abandon/expiry. Item rewards take from a definition: a platform design
(`operator_id = platform`, never listed) is unlimited when `edition_size = NULL`
and limited otherwise, while a user design still checks its ten copies.

Invites are only reserved: add `kind = invite` and `invite_reward` to the
reason CHECK, then let an invite link register a user and grant both sides
through the same claim path once the code table exists.

## Cards and site actions

`cards` is one table and one JSON contract for every server-proposed card
(`@cellar/shared` `CardView`). A card freezes what will happen; rendering and
decision are separate. `site_action` payloads carry method, concrete path,
params, body, cost and a SHA-256 fingerprint. Approval claims the row with
`UPDATE … WHERE status = 'pending'`, so a double tap finds no second claim, then
the server replays the frozen call through its own route stack (auth, Zod and
balance checks run again). Nothing executes or costs credits before approval;
pending cards expire after ten minutes. The action catalog is the subset of
routes tagged `站内动作`, published as OpenAPI 3.1 at
`/api/site-actions/openapi.json`. New abilities add a route declaration and a
help page; `site_propose` lists the catalog, then freezes and needs no per-ability tool.

## Gaps

- Sessions are per-browser cookies, not bearer tokens; API keys are
  all-or-nothing.
- Sandbox egress goes through squid with per-connector ACLs; fixtures and
  other one-off host traffic still need their own allow rules.
- A crashed API leaves the server TTL (`max_sandbox_timeout_seconds`) to reap
  its sandboxes.
- The event cache and running turns live in the API process; a restart reads
  the journals back, marks interrupted turns, and queued work resumes.

## Scale path

Task broker shards keyed by `taskId`; NATS or Redis Streams for fan-out; Postgres
for task/event persistence; a shared sandbox pool. The contract does not change
under any of these — only the broker implementation.
