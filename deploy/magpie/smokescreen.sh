#!/bin/sh
# Build the pinned egress proxy from source. The source hash and commit are
# fixed; the image is local-only and the binary is copied out for the units.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
commit=b464c02dc079a541730affa3912dc1252618478f
sha=0def5d5f2214522b5bdcbf7e6b11f329bedb5426b663d7b03f707442b5f83cff
image=zing-magpie-egress:1.0.1-$commit
bin=$here/bin/smokescreen

commit_of() { docker image inspect "$image" --format '{{index .Config.Labels "smokescreen.commit"}}' 2>/dev/null || true; }

if [ -x "$bin" ] && [ "$(commit_of)" = "$commit" ]; then exit 0; fi

proxy=${SMOKESCREEN_PROXY:-${https_proxy:-${HTTPS_PROXY:-}}}
case $proxy in http://127.0.0.1:*|https://127.0.0.1:*) proxy=http://${ATELIER_DOCKER_BRIDGE:-172.17.0.1}:${proxy##*:} ;; esac
DOCKER_BUILDKIT=0 docker build -q -t "$image" \
  --label "smokescreen.commit=$commit" \
  --build-arg "COMMIT=$commit" --build-arg "SHA256=$sha" \
  --build-arg "https_proxy=$proxy" --build-arg "http_proxy=$proxy" \
  -f "$here/Dockerfile" "$here" >/dev/null

mkdir -p "$here/bin"
stage=$(mktemp -d "$here/bin/.x.XXXXXX")
trap 'rm -rf "$stage"' EXIT
id=$(docker create "$image")
docker cp "$id:/usr/local/bin/smokescreen" "$stage/smokescreen"
docker rm "$id" >/dev/null
chmod 755 "$stage/smokescreen"
mv "$stage/smokescreen" "$bin"
