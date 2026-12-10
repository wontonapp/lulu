# zing-magpie

噜噜's own [Magpie](https://github.com/yetone/magpie) gateway. Every model
call goes through it: the platform model (one `platform/*` route to the
upstream gateway) and the models users bring. 噜噜 holds no vendor address,
protocol or model list of its own; adding a vendor is a Magpie preset.

- Image: official `ghcr.io/yetone/magpie`, tag pinned in `magpie.env`.
- Container `zing-magpie` on its own `--internal` bridge; a small loopback forwarder publishes the API on `127.0.0.1:3437` only.
- License: MIT (`LICENSE` upstream), a separate container, nothing linked in.

## First setup
`cp magpie.env.example magpie.env` and fill the upstream, model and key
paths. Then `./up.sh && ./setup.sh` as the deploy user. `setup.sh` makes the
admin key (`$HOME/.config/atelier/zing-magpie-admin.key`) and the core key
(`$HOME/.config/atelier/zing-magpie.key`), then adds the `platform` provider
with the key in `MODEL_KEY_FILE` and the image provider read over stdin.
Both keys are 0600 and never printed. `setup.sh` is idempotent.

The API then runs with:

```
MODEL_BASE_URL=http://127.0.0.1:3437/v1
MODEL=platform/<upstream model>
MODEL_KEY_FILE=~/.config/atelier/zing-magpie.key
MODEL_ADMIN_KEY_FILE=~/.config/atelier/zing-magpie-admin.key
MAGPIE_EGRESS_URL=http://172.17.0.1:3439
```

`MODEL_ADMIN_KEY_FILE` must be bind-mounted into the API's bwrap in
`scripts/up.sh` next to `MODEL_KEY_FILE`.

## Switch the API over

`./switch.sh` after filling `magpie.env`: starts the gateway, runs `setup.sh`,
rewrites `deploy/local.env` (`ATELIER_MODEL_*`) and deploys. The previous
`local.env` is kept beside it as `local.env.before-magpie`. Nothing secret is
printed. `SKIP_UP=1 ./switch.sh` only rewrites the config.

## Egress

The container has no default route (internal network). A loopback forwarder
publishes it on `127.0.0.1:3437`; all proxy-bound provider traffic goes through two
[smokescreen](https://github.com/stripe/smokescreen) (MIT) proxies: **3439**
for user BYOK, strict global-unicast only (every RFC1918, Docker bridge,
loopback, link-local, CGNAT, metadata, IPv6 ULA and mapped form refused);
**3440** for the platform upstream and the image node service, by exact
`IP:port` allow entries only. Redirects are new requests and are checked
again. Flags and ports live only in `egress-args.sh`; the tests read it.

The internal network has no direct DNS; every model request is resolved by
smokescreen on the host, on the far side of the proxy. `Dockerfile` builds smokescreen from upstream v1.0.1 (commit
`b464c02dc079a541730affa3912dc1252618478f`) in a multi-stage Go build; the
source tarball SHA-256 is checked before compiling, base images are pinned by
digest, and the binary is not committed. License: MIT. Vendored Go
dependencies ship their own permissive licenses in the source tree. Unit files
start both proxies and a small forwarder that copies the image node's host-loopback image
port to the bridge. Without the units `up.sh` starts the same processes
itself.

Magpie skips its proxy for a literal `127.0.0.1`, so user providers must be
public; the API rejects loopback/private addresses on save, and a redirect
that lands on `127.0.0.1` is not caught (contract test shows it reaches the
host). The container's default proxy is the strict 3439, and production
startup fails when `MAGPIE_EGRESS_URL` is missing. Point users at a public
address only. The admin "model
nets" list is still stored but no longer decides runtime egress.

## Upgrade

Raise `MAGPIE_TAG` in `magpie.env`, then `./up.sh` again: it recreates the
container on the new tag and keeps the volume. Then `./setup.sh` (idempotent,
re-applies the admin level in case a key was lost). No 噜噜 code or restart.

## Contract

`./contract.sh <tag>` starts a throwaway `zing-magpie-r41tmp-*` container and
two egress proxies, runs `apps/api/test/magpie-contract.test.ts` against it,
checks the address refusals, then removes everything. Run it for two tags,
e.g. `./contract.sh 0.1.3900` and `./contract.sh 0.1.4758`; the test passes
unchanged. Ports: `MAGPIE_CONTRACT_PORT` (default 3477), proxies 3449/3450.

## Notes

- The admin API refuses anything that looks like a browser (`Origin`,
  `Sec-Fetch-*`): call it from scripts, not from a page.
- Magpie needs outbound HTTPS for the vendors. A container without a proxy
  reaches only what the host reaches.
- `setup.sh` also adds the `image` provider to the bridge copy of the image node's H3 and
  lets the core key use `image/*`; the tunnel may be down, which is only a
  warning. `ZING_IMAGE_BACKENDS` asks the gateway for `172.17.0.1:18190` and
  probes the image node's own `18190/health`; the key is read from `apiKeyFile`.
