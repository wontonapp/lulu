# A18 load test

Measures how many agents this single machine runs at once, layer by layer:
the API loop, the model gateway, L1 gVisor containers, L2 Kata + Chromium VMs,
and disk. Scripts only; no Atelier code is changed.
The scripts read `deploy/local.env`; copy `deploy/local.env.example` and set the model gateway/model/key. Example defaults: gateway `http://127.0.0.1:3426/v1`, model `group/main`, assets under `./data/defaults/`:
API address, model gateway and key path come from there. Formal runs start
only after `done-A17.txt` exists in the task record: the accounts rework must
be deployed because it raises the per-user cap to 10 and moves accounts to
self-registration. `run.mjs --force` is for practice only.

## Stop lines (checked every second by `run.mjs` and `monitor.mjs`)

- host MemAvailable < 30 GiB
- load1 > 48
- root free < 150 GiB
- sandboxd unreachable

On a hit the round stops, running tasks are stopped, and the run exits 3 with
`stop.json`. The owner's services are read-only throughout; nothing outside
`demo-atelier-*` and `data/loadtest/` is touched.

## Commands

```bash
# whole ladder, one category at a time, then the mix
./scripts/loadtest/run.mjs --levels 5,10,20,30,40 --categories chat,python,browser,mix

# one task on one account, per-layer baseline (safe while idle)
./scripts/loadtest/single.mjs --kind python --user demo-li

# gateway alone (no app), from 1 to 40 direct calls
./scripts/loadtest/gateway.mjs --levels 1,5,10,20,30,40

# delete load-* tasks, homes and accounts
./scripts/loadtest/cleanup.mjs
```

All output goes to `data/loadtest/<timestamp>-*/`:

- `rounds.jsonl`, `round-*.json`: per level and per task, including first-token
  and total latency, final status, error categories and token usage.
- `monitor.jsonl`: 2 s host/API/sandbox samples. API memory and CPU come from
  the systemd cgroup, sandbox memory from `sandboxd /stats` (docker stats).
- `summary.md`: one row per level with p50/p90 and counts.
- `meta.json`: git commit, host, versions; `stop.json` when a stop line hit.

`single.mjs` writes `summary.json` with per-layer peaks and disk deltas, plus
`meta.json` so the numbers always carry the commit they were measured on.

## Account model

`run.mjs` needs `ceil(max level / --per-user)` accounts named `load-01…`.
Passwords are generated into `secrets/loadtest-accounts.json` (mode 600).
Creation uses `/api/auth/register`; the admin route stays as a fallback for
builds from before A17. Tasks are spread round-robin so each
account stays at or under the per-user cap. `demo-zhang` is not used; `demo-li`
is only used by `single.mjs`.

## Workloads

- `chat`: "你好…" — no tools, one model call, isolates the gateway and API.
- `python`: one L1 gVisor container, 10k-row CSV + matplotlib PNG.
- `browser`: one L2 Kata VM with Chromium, open a page, screenshot, summarise.
- `mix`: 40% chat, 30% python, 30% browser per batch of 10.

Categories are ordered and each level is completed (or times out) before the
next. At the end of a round, tasks left in `waiting_user` are stopped so their
paused sandboxes stop counting against the container cap. `--cooldown-s`
(default 60) then waits for live sandboxes to fall to two.

## Caveats

- Sandboxes are claimed on first tool use, so chat agents cost no sandbox; a
  chat level never proves the sandbox ceiling.
- `sandboxd` refuses new containers at 12 total, 16 CPU, 32 GiB, at the
  per-user quota, when host memory minus the 4 GiB reserve is short, or when
  load1 exceeds 32. Levels above those numbers measure the refusal path, not
  raw capacity.
- `journalctl --user -u demo-atelier-api` counts are heuristic: an inbound
  login 429 is counted the same as a gateway 429.
- The browser prompt opens the Atelier entry itself; keep the edge up.
