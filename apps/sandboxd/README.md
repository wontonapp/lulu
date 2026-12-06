# sandboxd

Execution layer for Atelier. Loopback HTTP 3022; contract in
[`docs/sandbox-api.md`](../../docs/sandbox-api.md).

```bash
# once, from the repo root
openssl rand -hex 24 > .data/sandboxd.key && chmod 600 .data/sandboxd.key
nice -n 19 docker build -f sandbox/Dockerfile -t demo-atelier-sandbox:dev .
docker network create demo-atelier-sandbox 2>/dev/null || true

npm run dev:sandboxd    # tsx watch
# or
npx tsx apps/sandboxd/src/index.ts
```

Env (all optional): `STORAGE_ROOT` (default `.data/storage`),
`SANDBOXD_KEY_FILE`, `SANDBOX_IMAGE`, `MAX_SANDBOXES`, `MAX_TOTAL_CPU`,
`MAX_TOTAL_MEM_MB`, `MAX_USER_SANDBOXES`, `MAX_USER_CPU`, `MAX_USER_MEM_MB`,
`WARM_L1`, `WARM_L2`, `IDLE_PAUSE_MS`, `IDLE_DESTROY_MS`, `L0_NETWORK_ALLOW`,
`SEARXNG_URL`. Images build as uid 10001; storage dirs are 0777/0666.

Requires Docker runtimes `runsc` and `kata-runtime` (verified with
`GET /healthz`). No Docker socket inside containers; the daemon talks to the
socket itself.
