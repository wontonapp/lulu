#!/bin/bash
# Public-scrub gate. Exit 0 = clean, 1 = hits, 2 = the scan failed.
#
#   leak-check.sh tree [<dir|archive>] [--words <file>]
#   leak-check.sh diff    <rev-range> [--words <file>]
#   leak-check.sh commits <rev-range> [--words <file>]
#
# `tree` scans the working tree (default `.`) or an archive directly; hidden
# and untracked files are included, the local word list is skipped. Built-in
# rules block secrets/tokens, plaintext passwords, personal e-mail/phone/ID
# numbers and tracked files under `secrets/`; domains, hostnames and IPs pass.
# The optional word list (one JS regex per line, case-insensitive) is not
# committed. Output is only `file:line` (or `commit:line`), never the match.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
exec node "$ROOT/scripts/leak-scan.mjs" "$@"
