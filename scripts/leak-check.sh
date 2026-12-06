#!/bin/bash
# Public-scrub gate. Exit 0 = clean, 1 = hits, 2 = the scan failed.
#
#   leak-check.sh tree [<dir|archive>] --words <file>
#   leak-check.sh diff    <rev-range> --words <file>
#   leak-check.sh commits <rev-range> --words <file>
#
# `tree` scans the working tree (default `.`) or an archive directly; hidden
# and untracked files are included, the local word list is skipped. The
# built-in rules are generic and may live in the repo: private key headers,
# token prefixes, long unprefixed mixed-case token bodies, IPv4/IPv6 outside
# the private/example ranges, Tailscale name suffixes, host home directories, e-mail
# addresses outside the reserved domains. The word list (one JS regex per
# line, case-insensitive) is not committed. Output is only `file:line` (or
# `commit:line`), never the matching text.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
exec node "$ROOT/scripts/leak-scan.mjs" "$@"
