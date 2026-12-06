# zing-magpie

噜噜's own [Magpie](https://github.com/yetone/magpie) gateway. Every model
call goes through it: the platform model (one `platform/*` route to the
upstream gateway) and the models users bring. 噜噜 holds no vendor address,
protocol or model list of its own; adding a vendor is a Magpie preset.

- Image: official `ghcr.io/yetone/magpie`, tag pinned in `magpie.env`.
- Container `zing-magpie`, host network, listening on `127.0.0.1:3437` only.
- License: MIT (`LICENSE` upstream), a separate container, nothing linked in.

## First setup
`cp magpie.env.example magpie.env` and fill the upstream, model and key
paths. Then `./up.sh && ./setup.sh` as the deploy user. `setup.sh` makes the
admin key (`$HOME/.config/atelier/zing-magpie-admin.key`) and the core key
(`$HOME/.config/atelier/zing-magpie.key`), then adds the `platform` provider
with the key in `MODEL_KEY_FILE` read over stdin.
Both keys are 0600 and never printed. `setup.sh` is idempotent.

The API then runs with:

```
MODEL_BASE_URL=http://127.0.0.1:3437/v1
MODEL=platform/<upstream model>
MODEL_KEY_FILE=~/.config/atelier/zing-magpie.key
MODEL_ADMIN_KEY_FILE=~/.config/atelier/zing-magpie-admin.key
```

`MODEL_ADMIN_KEY_FILE` must be bind-mounted into the API's bwrap in
`scripts/up.sh` next to `MODEL_KEY_FILE`.

## Upgrade

Raise `MAGPIE_TAG` in `magpie.env`, then `./up.sh` again: it recreates the
container on the new tag and keeps the volume. Then `./setup.sh` (idempotent,
re-applies the admin level in case a key was lost). No 噜噜 code or restart.

## Contract

`./contract.sh <tag>` starts a throwaway `zing-magpie-r41tmp-*` container,
runs `apps/api/test/magpie-contract.test.ts` against it and removes it. Run
it for two tags, e.g. `./contract.sh 0.1.3900` and `./contract.sh 0.1.4758`;
the test passes unchanged. Ports: `MAGPIE_CONTRACT_PORT` (default 3477).

## Notes

- The admin API refuses anything that looks like a browser (`Origin`,
  `Sec-Fetch-*`): call it from scripts, not from a page.
- Host networking keeps 127.0.0.1 meaning this computer: a custom provider at
  a local port (`http://127.0.0.1:8190`) is reached as before, and the
  management key only needs `gateway-key admin … local`.
- Magpie needs outbound HTTPS for the vendors. A container without a proxy
  reaches only what the host reaches.
