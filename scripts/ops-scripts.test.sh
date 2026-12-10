#!/bin/bash
# down.sh must stop every unit and container up.sh creates; status.sh must
# fail loudly when a required piece is down and watch the GPU tunnel and disk.
set -uo pipefail
cd "$(dirname "$0")"
ROOT=$PWD
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin"
fail=0

cat >"$tmp/bin/systemctl" <<'STUB'
#!/bin/bash
echo "systemctl $*" >>"$LOG"
exit 0
STUB
cat >"$tmp/bin/docker" <<'STUB'
#!/bin/bash
echo "docker $*" >>"$LOG"
case "$*" in
  *ps*egress*) echo demo-atelier-egress ;;
  *ps*) echo demo-atelier-edge ;;
esac
exit 0
STUB
cat >"$tmp/bin/curl" <<'STUB'
#!/bin/bash
url=${*: -1}
case "$url" in
  *:3022/healthz) exit 7 ;;
  *17860*|*18190*) exit 7 ;;
  *) printf 200 ;;
esac
STUB
chmod +x "$tmp/bin/"*

export LOG="$tmp/log" PATH="$tmp/bin:$PATH"
: >"$LOG"
"$ROOT/down.sh" >/dev/null 2>&1
for want in 'disable --now demo-atelier-h3-tunnel' 'disable --now demo-atelier-frpc' 'disable --now demo-atelier-acme-renew.timer' 'restart=no demo-atelier-egress' 'rm -f demo-atelier-egress' 'rm -f demo-atelier-searxng' 'rm -f demo-atelier-gotenberg' 'rm -f demo-atelier-edge'; do
  if grep -q -- "$want" "$LOG"; then echo "ok   down: $want"; else echo "FAIL down misses: $want"; fail=1; fi
done
if grep -q 'demo-atelier-egress.*restart=no\|restart=no demo-atelier-egress' "$LOG"; then echo "ok   down disables egress restart"; else echo "FAIL down leaves egress restarting"; fail=1; fi

: >"$LOG"
out=$("$ROOT/status.sh" 2>&1)
code=$?
if [ "$code" = 1 ]; then echo "ok   status fails when sandboxd is down"; else echo "FAIL status exit $code with sandboxd down"; fail=1; fi
for want in 17860 18190 disk; do
  if printf '%s' "$out" | grep -qi -- "$want"; then echo "ok   status checks $want"; else echo "FAIL status misses $want"; fail=1; fi
done
if printf '%s' "$out" | grep -q 'falls back to host processes'; then echo "FAIL status still claims host fallback"; fail=1; else echo "ok   status does not claim host fallback"; fi

# frpc launcher: CA mount is optional; the env file always reaches the container.
mkdir -p "$tmp/deploy/frp"
: >"$tmp/frp.env"
cat >"$tmp/frpc.env" <<EOF
ATELIER_FRP_ENV=$tmp/frp.env
ATELIER_FRP_CA=$tmp/no-ca.pem
ATELIER_FRP_REMOTE_PORT=8888
ATELIER_FRP_PREVIEW_REMOTE_PORT=8889
ATELIER_DEPLOY=$tmp/deploy
EOF
: >"$LOG"
ATELIER_LOCAL_ENV=$tmp/frpc.env "$ROOT/frpc-run.sh" >/dev/null 2>&1
if grep -q -- "--env-file $tmp/frp.env" "$LOG" && ! grep -q -- 'frps-ca.pem' "$LOG"; then echo "ok   frpc runs without CA"; else echo "FAIL frpc without CA"; fail=1; fi
: >"$LOG"
printf x >"$tmp/no-ca.pem"
ATELIER_LOCAL_ENV=$tmp/frpc.env "$ROOT/frpc-run.sh" >/dev/null 2>&1
if grep -q -- "-e FRP_CA=1" "$LOG" && grep -q -- "frps-ca.pem" "$LOG"; then echo "ok   frpc trusts the CA when present"; else echo "FAIL frpc with CA"; fail=1; fi
printf 'FRP_CA=0\n' >"$tmp/frp.env"
: >"$LOG"
ATELIER_LOCAL_ENV=$tmp/frpc.env "$ROOT/frpc-run.sh" >/dev/null 2>&1
if grep -q -- "-e FRP_CA=0" "$LOG" && ! grep -q -- 'frps-ca.pem' "$LOG"; then echo "ok   FRP_CA=0 skips the CA"; else echo "FAIL FRP_CA=0"; fail=1; fi
printf 'FRP_CA=1\n' >"$tmp/frp.env"
printf 'ATELIER_FRP_ENV=%s\nATELIER_DEPLOY=%s\n' "$tmp/frp.env" "$tmp/deploy" >"$tmp/frpc-no-ca.env"
if ATELIER_LOCAL_ENV=$tmp/frpc-no-ca.env ATELIER_FRP_CA="$tmp/missing.pem" "$ROOT/frpc-run.sh" >/dev/null 2>&1; then echo "FAIL FRP_CA=1 without file"; fail=1; else echo "ok   FRP_CA=1 without file fails"; fi

# Public switch: file value, env override, default, quotes, invalid values.
# shellcheck source=public-enabled.sh
. ./public-enabled.sh
cp ../deploy/local.env.example "$tmp/public.env"
sed -i 's/^PUBLIC_ENABLED=.*/PUBLIC_ENABLED=1/' "$tmp/public.env"
printf 'PUBLIC_ENABLED="1"\n' >"$tmp/public-quoted.env"
if [ "$(resolve_public_enabled 1 '')" = 1 ] && [ "$(resolve_public_enabled 0 1)" = 1 ] \
  && [ "$(resolve_public_enabled '' '')" = 0 ] && [ "$(resolve_public_enabled "$(read_public_enabled "$tmp/public-quoted.env")" '')" = 1 ]; then
  echo "ok   public switch default, file, env and quotes"
else
  echo "FAIL public switch precedence"
  fail=1
fi
if ! PUBLIC_ENABLED=0 ATELIER_LOCAL_ENV="$tmp/public.env" PREVIEW_ORIGINS_FILE=../deploy/preview-sources.json \
  "$ROOT/preview-sources.sh" frame-ancestors | grep -q 'https://zing.atelier.test:8888' \
  && ATELIER_LOCAL_ENV="$tmp/public.env" PREVIEW_ORIGINS_FILE=../deploy/preview-sources.json \
    "$ROOT/preview-sources.sh" frame-ancestors | grep -q 'https://zing.atelier.test:8888'; then
  echo "ok   preview consumers honor env override"
else
  echo "FAIL preview env override"
  fail=1
fi
if ATELIER_LOCAL_ENV="$tmp/public.env" PREVIEW_ORIGINS_FILE=../deploy/preview-sources.json \
  "$ROOT/preview-sources.sh" frame-ancestors | grep -q 'https://zing.atelier.test:8888'; then
  echo "ok   local.env turns public sources on"
else
  echo "FAIL local.env public sources"
  fail=1
fi
printf 'PUBLIC_ENABLED=2\n' >"$tmp/public-bad.env"
if ! PUBLIC_ENABLED=2 ATELIER_LOCAL_ENV="$tmp/public.env" PREVIEW_ORIGINS_FILE=../deploy/preview-sources.json "$ROOT/preview-sources.sh" frame-ancestors >/dev/null 2>&1 \
  && ! ATELIER_LOCAL_ENV="$tmp/public-bad.env" PREVIEW_ORIGINS_FILE=../deploy/preview-sources.json "$ROOT/preview-sources.sh" frame-ancestors >/dev/null 2>&1; then
  echo "ok   invalid public values fail"
else
  echo "FAIL invalid public value"
  fail=1
fi
if [ "$(ATELIER_LOCAL_ENV="$tmp/public.env" "$ROOT/instance.sh" public x)" = 0 ] \
  && [ "$(PUBLIC_ENABLED=1 ATELIER_LOCAL_ENV="$tmp/public.env" "$ROOT/instance.sh" public x)" = 1 ] \
  && [ "$(PUBLIC_ENABLED=0 ATELIER_LOCAL_ENV="$tmp/public.env" "$ROOT/instance.sh" public x)" = 0 ]; then
  echo "ok   instance defaults local and honors env override"
else
  echo "FAIL instance public switch"
  fail=1
fi
printf 'ATELIER_APP_HOST=a.test\nATELIER_APP_SHORT_HOST=a.test\nATELIER_PREVIEW_HOST=a.test\nPUBLIC_ENABLED=1\nATELIER_DNS_ENV=/nonexistent\nATELIER_PUBLIC_CERT=/tmp/cert.pem\nATELIER_PUBLIC_CERT_KEY=/tmp/key.pem\n' >"$tmp/env-renew-public"
if ATELIER_LOCAL_ENV="$tmp/env-renew-public" "$ROOT/tls-renew.sh" 2>/dev/null | grep -q '用静态公网证书' \
  && PUBLIC_ENABLED=0 ATELIER_LOCAL_ENV="$tmp/env-renew-public" "$ROOT/tls-renew.sh" 2>/dev/null | grep -q '公网开关是关的'; then
  echo "ok   renew reads local.env and honors env override"
else
  echo "FAIL renew public switch"
  fail=1
fi

# Ports default to 8888/8889 in both entry points; empty means default too.
ports() { ATELIER_APP_HOST=zing.atelier.test ATELIER_PREVIEW_HOST=page.atelier.test "$@" bash -c '. ./public-origins.sh; public_origins'; }
default_out=$(ports env -u ATELIER_FRP_REMOTE_PORT -u ATELIER_FRP_PREVIEW_REMOTE_PORT)
empty_out=$(ports env ATELIER_FRP_REMOTE_PORT= ATELIER_FRP_PREVIEW_REMOTE_PORT=)
if [ "$default_out" = "$empty_out" ] && printf '%s' "$default_out" | grep -qx 'APP_PUBLIC_ORIGIN=https://zing.atelier.test:8888' \
  && printf '%s' "$default_out" | grep -qx 'PREVIEW_PUBLIC_ORIGIN=https://page.atelier.test:8889'; then
  echo "ok   up ports default and empty agree on 8888/8889"
else
  echo "FAIL up port defaults"
  fail=1
fi
secure_out=$(ports env ATELIER_FRP_REMOTE_PORT=443 ATELIER_FRP_PREVIEW_REMOTE_PORT=8443)
if printf '%s' "$secure_out" | grep -qx 'APP_PUBLIC_ORIGIN=https://zing.atelier.test'; then echo "ok   up 443 has no suffix"; else echo "FAIL up 443 suffix"; fail=1; fi

mkdir -p "$tmp/render"
cp ../deploy/local.env.example "$tmp/env-default"
sed -i '/^ATELIER_FRP_REMOTE_PORT=/d;/^ATELIER_FRP_PREVIEW_REMOTE_PORT=/d' "$tmp/env-default"
if ATELIER_LOCAL_ENV="$tmp/env-default" node ../scripts/render-deploy.mjs "$tmp/render" >/dev/null 2>&1 \
  && grep -q 'remotePort = 8888' "$tmp/render/frp/frpc.toml" \
  && grep -q 'remotePort = 8889' "$tmp/render/frp/frpc.toml" \
  && grep -q 'https://zing.atelier.test:8888"' "$tmp/render/edge/nginx.conf"; then
  echo "ok   absent ports render as 8888/8889"
else
  echo "FAIL default port render"
  fail=1
fi
cp "$tmp/env-default" "$tmp/env-empty"
printf 'ATELIER_FRP_REMOTE_PORT=\nATELIER_FRP_PREVIEW_REMOTE_PORT=\n' >>"$tmp/env-empty"
if ATELIER_LOCAL_ENV="$tmp/env-empty" node ../scripts/render-deploy.mjs "$tmp/render-empty" >/dev/null 2>&1 \
  && grep -q 'remotePort = 8888' "$tmp/render-empty/frp/frpc.toml"; then
  echo "ok   empty ports render as 8888/8889"
else
  echo "FAIL empty port render"
  fail=1
fi
cp ../deploy/local.env.example "$tmp/env-443"
sed -i 's/^ATELIER_APP_HOST=.*/ATELIER_APP_HOST=zing.atelier.test/; s/^ATELIER_APP_SHORT_HOST=.*/ATELIER_APP_SHORT_HOST=zing.atelier.test/; s/^ATELIER_PREVIEW_HOST=.*/ATELIER_PREVIEW_HOST=zing.atelier.test/; s/^ATELIER_FRP_REMOTE_PORT=.*/ATELIER_FRP_REMOTE_PORT=443/; s/^ATELIER_FRP_PREVIEW_REMOTE_PORT=.*/ATELIER_FRP_PREVIEW_REMOTE_PORT=8443/' "$tmp/env-443"
if ATELIER_LOCAL_ENV="$tmp/env-443" node ../scripts/render-deploy.mjs "$tmp/render-443" >/dev/null 2>&1 \
  && grep -q 'https://zing.atelier.test"' "$tmp/render-443/edge/nginx.conf" \
  && grep -q 'server_name preview.invalid;' "$tmp/render-443/edge/nginx.conf" \
  && ! grep -q 'server_name .*zing.atelier.test zing.atelier.test' "$tmp/render-443/edge/nginx.conf"; then
  echo "ok   443 has no suffix and same-host names do not conflict"
else
  echo "FAIL 443/same-host render"
  fail=1
fi

printf 'ATELIER_APP_HOST=a.test\nATELIER_APP_SHORT_HOST=a.test\nATELIER_PREVIEW_HOST=a.test\nPUBLIC_ENABLED=1\nATELIER_DNS_ENV=/nonexistent\nATELIER_PUBLIC_CERT_KEY=/tmp/key.pem\n' >"$tmp/env-half"
if ATELIER_LOCAL_ENV="$tmp/env-half" "$ROOT/tls-renew.sh" >/dev/null 2>&1; then echo "FAIL renew accepts half static pair"; fail=1; else echo "ok   renew rejects half static pair"; fi
if ATELIER_LOCAL_ENV="$tmp/env-half" "$ROOT/tls-issue.sh" >/dev/null 2>&1; then echo "FAIL issue accepts half static pair"; fail=1; else echo "ok   issue rejects half static pair"; fi

grep -q 'ExecStartPost=-/usr/bin/curl' ../scripts/up.sh && grep -q 'systemctl --user restart demo-atelier-frpc.service' ../scripts/up.sh \
  && echo "ok   up starts the tunnel after health and does not kill it on echo" || { echo "FAIL up frpc lifecycle"; fail=1; }

[ "$fail" = 0 ] && echo PASS
exit "$fail"
