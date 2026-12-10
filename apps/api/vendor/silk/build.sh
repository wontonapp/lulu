#!/bin/sh
# Rebuild decoder from the bundled source. Needs gcc/g++ and make.
set -eu
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
tar xzf silk-src.tar.gz -C "$work"
make -C "$work/silk" -j"$(nproc)" >/dev/null
make -C "$work/silk" decoder >/dev/null
cp "$work/silk/decoder" ./decoder
chmod +x ./decoder
