#!/bin/bash
# leak-check: three exit codes, tree/archive/diff/commits, case and tab handling,
# lock-file masking, audited key exemption, reserved values, local-file hits,
# scan failures and silent bad-regex reporting.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
unset GIT_AUTHOR_EMAIL GIT_COMMITTER_EMAIL
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fail=0
ok() { echo "ok   $*"; }
no() { echo "FAIL $*"; fail=1; }

repo=$tmp/repo
words=$repo/leak-words.txt
mailhit=$(printf 'ops@corp.%s' example.net)
mkdir -p "$repo/apps/api/test/fixtures" "$repo/.hidden-dir"
cat >"$words" <<'EOF'
# the word list itself is not special, it just holds fake words
fake-host-01\.invalid
fakehost
\bfake1k\b
EOF
printf 'const host = \x27https://xyz.fake-host-01.invalid\x27\nconst p = \x27%s/%s/app\x27\n' '/home' 'alice' >"$repo/hits.ts"
printf '// FAKEHOST uppercase on a hidden file\n' >"$repo/.hidden-dir/.hidden"
printf '\t\tsome fakehost tabbed\n' >"$repo/tabbed.ts"
printf 'const z = \x27node%s%s\x27\n' . ts.net >"$repo/tsnet.ts"
printf 'const ip = \x27%s.%s.%s.%s\x27\n' 47 1 2 3 >"$repo/ip.ts"
printf 'const mail = \x27ops@corp.%s\x27\n' example >"$repo/mail.ts"
printf "const token = '%s%s%s%s'\n" Ab AbCdEfGhIjKlMnOpQrStUvWxYz012345 0123456789 XyZ >"$repo/token.ts"
cat >"$repo/clean.ts" <<'EOF'
// lulu@atelier.local x@example.test /home/agent/work http://127.0.0.1 http://192.168.1.1
// http://192.0.2.10 http://198.51.100.4 http://203.0.113.9 http://[2001:db8::1] http://1.1.1.1
// i@izs.me
EOF
cp "$ROOT/apps/api/test/fixtures/chained-key.pem" "$repo/apps/api/test/fixtures/chained-key.pem"
cat >"$repo/package-lock.json" <<EOF
{
  "node_modules/x": {
    "resolved": "https://registry.npmjs.org/fakehost/-/fakehost-1.0.0.tgz",
    "integrity": "sha512-fake1kAAAA",
    "deprecated": "Contact $mailhit"
  }
}
EOF
cd "$repo"
run() { "$ROOT/scripts/leak-check.sh" "$@" >"$tmp/out" 2>"$tmp/err"; echo $?; }

code=$(run tree "$repo" --words "$words")
[ "$code" = 1 ] && ok "tree hits exit 1" || no "tree exit $code"
for want in hits.ts:1 hits.ts:2 .hidden-dir/.hidden:1 tabbed.ts:1 tsnet.ts:1 ip.ts:1 mail.ts:1 token.ts:1 package-lock.json:5 leak-words.txt:1; do
  grep -qx -- "$want" "$tmp/out" && ok "tree reports $want" || no "tree misses $want"
done
grep -q 'apps/api/test/fixtures/chained-key.pem' "$tmp/out" && no "audited key reported" || ok "audited key exempt"
grep -q 'package-lock.json:3' "$tmp/out" && no "resolved field scanned" || ok "resolved field masked"
grep -q 'package-lock.json:4' "$tmp/out" && no "integrity field scanned" || ok "integrity field masked"

printf 'x' >>"$repo/apps/api/test/fixtures/chained-key.pem"
code=$(run tree "$repo" --words "$words")
[ "$code" = 1 ] && grep -q 'chained-key.pem' "$tmp/out" && ok "modified key reported" || no "modified key not reported"

tar -czf "$tmp/snapshot.tgz" -C "$repo" .
code=$(run tree "$tmp/snapshot.tgz" --words "$words")
[ "$code" = 1 ] && grep -qx 'hits.ts:1' "$tmp/out" && ok "archive scanned" || no "archive scan"

rm -rf "$tmp/clean" && mkdir -p "$tmp/clean"
printf '// x@example.test /home/agent/work 127.0.0.1\n' >"$tmp/clean/a.ts"
code=$(run tree "$tmp/clean" --words "$words")
[ "$code" = 0 ] && ok "clean dir exits 0" || no "clean dir exit $code"
printf 'X=1\n' >"$tmp/clean/local.env"
code=$(run tree "$tmp/clean" --words "$words")
[ "$code" = 1 ] && grep -qx 'local.env:1' "$tmp/out" && ok "local env is a hit" || no "local env"

code=$(run tree "$tmp/missing" --words "$words")
[ "$code" = 2 ] && ok "missing target exits 2" || no "missing target exit $code"
printf 'okword\nbrokenword(\n' >"$tmp/bad-words.txt"
code=$(run tree "$repo" --words "$tmp/bad-words.txt")
[ "$code" = 2 ] && ok "bad regex exits 2" || no "bad regex exit $code"
grep -q '词表第 2 行无效' "$tmp/err" && ok "bad regex names the line" || no "bad regex line missing"
grep -q 'brokenword' "$tmp/err" && no "bad regex echoes the word" || ok "bad regex stays quiet"
code=$(run tree --words "$tmp/nope.txt")
[ "$code" = 2 ] && ok "missing word list exits 2" || no "missing word list exit $code"

mkdir -p "$tmp/git"
git -C "$tmp/git" init -q
git -C "$tmp/git" config user.name 'Fake Person'
git -C "$tmp/git" config user.email author@example.test
printf 'a\n' >"$tmp/git/a.ts"
git -C "$tmp/git" add .
git -C "$tmp/git" commit -qm base
printf 'x\n' >"$tmp/git/a.ts"
echo 'const a = "fakehost"' >>"$tmp/git/a.ts"
git -C "$tmp/git" -c user.email="$mailhit" commit -qam 'use fakehost'
cd "$tmp/git"
code=$(run diff HEAD~1..HEAD --words "$words")
[ "$code" = 1 ] && grep -qx 'a.ts:2' "$tmp/out" && ok "diff reports added line" || no "diff result"
code=$(run commits HEAD~1..HEAD --words "$words")
[ "$code" = 1 ] && grep -qE '^[0-9a-f]{40}:1$' "$tmp/out" && ok "commit message scanned" || no "commit result"
grep -qE '^[0-9a-f]{40}:author-email$' "$tmp/out" && ok "commit author email scanned" || no "author email missing"

git -C "$tmp/git" commit -q --allow-empty -m 'clean message'
code=$(run commits HEAD~1..HEAD --words "$words")
[ "$code" = 0 ] && ok "clean range exits 0" || { no "clean range exit $code"; cat "$tmp/out"; }

[ "$fail" = 0 ] && echo PASS
exit "$fail"
