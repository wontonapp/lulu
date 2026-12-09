#!/bin/bash
# leak-check: exit codes, built-in secret/PII rules, optional word list, tree /
# archive / diff / commits, audited test keys, tracked secrets.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
unset GIT_AUTHOR_EMAIL GIT_COMMITTER_EMAIL
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fail=0
ok() { echo "ok   $*"; }
no() { echo "FAIL $*"; fail=1; }

repo=$tmp/repo
words=$repo/words.txt
mkdir -p "$repo" "$repo/secrets" "$repo/sub"
cat >"$words" <<'EOF'
# custom operator word
customword
EOF
begin=$(printf '%s %s' '-----BEGIN RSA' 'PRIVATE KEY-----')
end=$(printf '%s %s' '-----END RSA' 'PRIVATE KEY-----')
token=$(printf '%s%s' 'ghp_' 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
url=$(printf 'https://%s:%s@%s' alice s3cret private-host.internal/path)
personal=$(printf '%s%s' 'real.person@' gmail.com)
phone=$(printf '%s%s' 139 12345678)
id=$(printf '%s%s' 310101 199001011234)
pass=$(printf '%s-%s-%s' Hunter22 Hunter22 XYZ)
frp=$(printf '%s%s' MyRealFrp Token123456)
tencent=$(printf '%s%s' AbCdEfGh1234567890IjKl MnOpQrStUv)
dbpass=$(printf '%s%s' SuperSecret Pass123456)
aws=$(printf '%s%s' 'wJalrXUtnFEMI/K7MDENG/bPxRfiCY' EXAMPLEKEY)
pg=$(printf '%s%s' MyProd Password2025)
camel=$(printf '%s' 'Hunter22-Hunter22-XYZ')
weak=$(printf '%s%s' admin 123456)
jsonpass=$(printf '%s-%s-%s' Hunter22 Hunter22 XYZ)
jsonkey=$(printf '%s%s' Abcdef1234567890Ghi jKlMn)
p1=$(printf '%s%s' MySecret 2025)
p2=$(printf '%s%s' 'P@ssw0rd!2025#' Secret)
p3=correcthorsebatterystaple
p4=$(printf '%s%s' a1b2c3d4e5f60718 293a4b5c6d7e8f90)
p5=$(printf '%s%s' Ab12Cd34 Ef56Gh78)
redis=$(printf '%s%s' :mysecretpo ssword)
tpass=$(printf '%s%s' RealProdPass 99)
printf '%s\nfakebody\n%s\n' "$begin" "$end" >"$repo/key.pem"
printf 'const token = %s\n' "$token" >"$repo/token.ts"
printf 'const url = %s\n' "$url" >"$repo/url.ts"
printf 'const mail = %s\n' "$personal" >"$repo/mail.ts"
printf 'const phone = %s\n' "$phone" >"$repo/phone.ts"
printf 'const id = %s\n' "$id" >"$repo/id.ts"
printf 'password = %s\n' "\"$pass\"" >"$repo/password.ts"
printf 'FRP_TOKEN=%s\nTENCENTCLOUD_SECRET_KEY=%s\nDB_PASSWORD=%s\nAWS_SECRET_ACCESS_KEY=%s\nPOSTGRES_PASSWORD=%s\n' "$frp" "$tencent" "$dbpass" "$aws" "$pg" >"$repo/env-prefix.env"
printf '{"password": "%s"}\n{"api_key": "%s"}\n' "$jsonpass" "$jsonkey" >"$repo/json-creds.json"
printf 'PASSWORD=%s\nPASSWORD=%s\nPASSWORD=%s\nPASSWORD=%s\nAPI_KEY=%s\nTOKEN=%s\n' "$p1" "$p2" "$p3" "$weak" "$p4" "$p5" >"$repo/short-secrets.env"
printf 'redis://%s@localhost:6379/0\nhttps://alice:%s@localhost:8080/items/${id}\nconst dbPassword = "%s"\n' "$redis" "$tpass" "$camel" >"$repo/url-template.ts"
printf '// customword\n' >"$repo/word.ts"
printf 'a\n' >"$repo/secrets/tracked.key"
mkdir -p "$repo/sub/secrets"
printf 'nested\n' >"$repo/sub/secrets/nested.p12"
# Relaxed things: real domains, hostnames, private/public IP and screenshots.
printf 'https://real.example.internal box.internal 10.1.2.3 8.8.8.8\n' >"$repo/addresses.ts"
printf 'mail %s\n' 'person@example.com' >"$repo/example-mail.ts"
printf 'hidden %s 10.9.9.9\n' "$personal" >"$repo/shot.png"

cd "$repo"
git init -q
git add .
git "-c" user.email="$personal" -c user.name='Fake Person' commit -qm 'base customword'
printf 'b\n' >"$repo/secrets/untracked.key"
cd "$tmp"
run() { "$ROOT/scripts/leak-check.sh" "$@" >"$tmp/out" 2>"$tmp/err"; echo $?; }

code=$(run tree "$repo" --words "$words")
[ "$code" = 1 ] && ok "tree hits exit 1" || no "tree exit $code"
for want in key.pem:1 token.ts:1 url.ts:1 mail.ts:1 phone.ts:1 id.ts:1 password.ts:1 env-prefix.env:1 env-prefix.env:2 env-prefix.env:3 env-prefix.env:4 env-prefix.env:5 json-creds.json:1 json-creds.json:2 short-secrets.env:1 short-secrets.env:2 short-secrets.env:3 short-secrets.env:4 short-secrets.env:5 short-secrets.env:6 url-template.ts:1 url-template.ts:2 url-template.ts:3 word.ts:1 secrets/tracked.key:1 sub/secrets/nested.p12:1; do
  grep -qx -- "$want" "$tmp/out" && ok "tree reports $want" || no "tree misses $want"
done
for miss in secrets/untracked.key:1 addresses.ts:1 example-mail.ts:1 shot.png:1; do
  grep -qx -- "$miss" "$tmp/out" && no "tree wrongly reports $miss" || ok "tree allows ${miss%%:*}"
done

code=$(run tree "$repo")
[ "$code" = 1 ] && ! grep -qx 'word.ts:1' "$tmp/out" && ok "word list is optional" || no "optional word list"
cd "$repo/sub"
code=$(run tree --words "$words")
[ "$code" = 1 ] && grep -qx 'secrets/tracked.key:1' "$tmp/out" && ! grep -qx 'secrets/untracked.key:1' "$tmp/out" && ok "tree from repo subdir keeps tracked-secret rule" || no "subdir secrets"
cd "$tmp"

tar -czf "$tmp/snapshot.tgz" -C "$repo" .
code=$(run tree "$tmp/snapshot.tgz" --words "$words")
[ "$code" = 1 ] && grep -qx 'token.ts:1' "$tmp/out" && ok "archive scanned" || no "archive scan"
grep -qx 'secrets/tracked.key:1' "$tmp/out" && ok "archive reports secrets path" || no "archive misses secrets path"
rm -rf "$tmp/plain-snapshot" && mkdir -p "$tmp/plain-snapshot/secrets"
printf 'x\n' >"$tmp/plain-snapshot/secrets/cert.p12"
code=$(run tree "$tmp/plain-snapshot" --words "$words")
[ "$code" = 1 ] && grep -qx 'secrets/cert.p12:1' "$tmp/out" && ok "non-git tree reports secrets path" || no "non-git secrets path"


rm -rf "$tmp/clean" && mkdir -p "$tmp/clean"
printf 'https://real.example.internal box.internal 10.1.2.3 8.8.4.4\n' >"$tmp/clean/a.ts"
code=$(run tree "$tmp/clean" --words "$words")
[ "$code" = 0 ] && ok "plain domains, hosts and IPs pass" || no "plain values exit $code"
printf 'X=1\n' >"$tmp/clean/local.env"
code=$(run tree "$tmp/clean" --words "$words")
[ "$code" = 1 ] && grep -qx 'local.env:1' "$tmp/out" && ok "local env is reported" || no "local env"

code=$(run tree "$tmp/missing" --words "$words")
[ "$code" = 2 ] && ok "missing target exits 2" || no "missing target exit $code"
printf 'okword\nbrokenword(\n' >"$tmp/bad-words.txt"
code=$(run tree "$repo" --words "$tmp/bad-words.txt")
[ "$code" = 2 ] && ok "bad regex exits 2" || no "bad regex exit $code"
grep -q '词表第 2 行无效' "$tmp/err" && ok "bad regex names the line" || no "bad regex line missing"
code=$(run tree "$repo" --words "$tmp/nope.txt")
[ "$code" = 2 ] && ok "missing word list exits 2" || no "missing word list exit $code"

mkdir -p "$tmp/git"
git -C "$tmp/git" init -q
git -C "$tmp/git" config user.name 'Fake Person'
git -C "$tmp/git" config user.email "$personal"
printf 'a\n' >"$tmp/git/a.ts"
git -C "$tmp/git" add .
git -C "$tmp/git" commit -qm base
printf x >>"$tmp/git/a.ts"
token2=$(printf '%s%s' 'ghp_' 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')
printf 'token %s\n' "$token2" >>"$tmp/git/a.ts"
git -C "$tmp/git" commit -qam 'use customword'
cd "$tmp/git"
code=$(run diff HEAD~1..HEAD --words "$words")
[ "$code" = 1 ] && grep -qx 'a.ts:2' "$tmp/out" && ok "diff reports added line" || no "diff result"
code=$(run commits HEAD~1..HEAD --words "$words")
[ "$code" = 1 ] && grep -qE '^[0-9a-f]{40}:1$' "$tmp/out" && ok "commit message scanned" || no "commit result"
grep -qE '^[0-9a-f]{40}:author-email$' "$tmp/out" && ok "commit author email scanned" || no "author email missing"
printf 'clean\n' >>"$tmp/git/a.ts"
git -C "$tmp/git" config user.email 1+test@users.noreply.github.com
git -C "$tmp/git" commit -qam 'clean message'
code=$(run commits HEAD~1..HEAD --words "$words")
[ "$code" = 0 ] && ok "clean range exits 0" || { no "clean range exit $code"; cat "$tmp/out"; }

mkdir -p secrets
printf '\000binary' >secrets/blob.p12
: >secrets/empty.key
printf 'renamed secret\n' >secrets/old.txt
git add secrets/blob.p12 secrets/empty.key secrets/old.txt
git "-c" user.email="$personal" commit -qm 'binary and empty secrets'
code=$(run diff HEAD~1..HEAD --words "$words")
[ "$code" = 1 ] && grep -qx 'secrets/blob.p12:1' "$tmp/out" && grep -qx 'secrets/empty.key:1' "$tmp/out" && ok "diff reports binary and empty secrets" || no "diff secrets paths"
git mv secrets/old.txt secrets/new.txt
git "-c" user.email="$personal" commit -qm 'rename secret'
code=$(run diff HEAD~1..HEAD --words "$words")
[ "$code" = 1 ] && grep -qx 'secrets/new.txt:1' "$tmp/out" && ok "diff reports renamed secret" || no "diff rename secret"

mkdir -p apps/api/test/fixtures
cp "$ROOT/apps/api/test/fixtures/chained-key.pem" apps/api/test/fixtures/chained-key.pem
git add apps/api/test/fixtures/chained-key.pem
git "-c" user.email="$personal" commit -qm 'add audited key'
for range in HEAD~1..HEAD HEAD~1.. HEAD~1...HEAD; do
  code=$(run diff "$range" --words "$words")
  [ "$code" = 0 ] && ok "audited key passes $range" || no "audited key flagged by $range"
done
printf '%s %s\n%s\n' '-----BEGIN RSA' 'PRIVATE KEY-----' zzz >apps/api/test/fixtures/chained-key.pem
code=$(run diff HEAD --words "$words")
[ "$code" = 1 ] && grep -q 'apps/api/test/fixtures/chained-key.pem' "$tmp/out" && ok "single-ref diff checks worktree key" || no "single-ref diff missed worktree key"
git "-c" user.email="$personal" commit -qam 'replace audited key'
cp "$ROOT/apps/api/test/fixtures/chained-key.pem" apps/api/test/fixtures/chained-key.pem
for range in HEAD~1..HEAD HEAD~1..; do
  code=$(run diff "$range" --words "$words")
  [ "$code" = 1 ] && grep -q 'apps/api/test/fixtures/chained-key.pem' "$tmp/out" && ok "open-right range uses HEAD for $range" || no "open-right range read worktree for $range"
done

[ "$fail" = 0 ] && echo PASS
exit "$fail"
