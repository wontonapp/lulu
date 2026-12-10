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

rm -rf "$tmp/mail" && mkdir -p "$tmp/mail"
real_host=$(printf '%s.%s.%s' prod company com)
real_db=$(printf '%s-%s' prod db)
real_db_u=$(printf '%s_%s' prod db)
cn_host=$(printf '%s.%s' example com.cn)
attacker=$(printf '%s.%s' attacker net)
evil_host=$(printf '%s%s' evil example.com)
ip4=192.0.2.1
ip5=198.51.100.5
printf '%s@%s\n' a x.example.com >"$tmp/mail/sub.ts"
printf '%s@%s\n' a x.y.example.org >"$tmp/mail/sub-org.ts"
printf '%s@%s\n' a x.example.net >"$tmp/mail/sub-net.ts"
code=$(run tree "$tmp/mail" --words "$words")
[ "$code" = 0 ] && ok "example subdomain addresses pass" || no "example subdomains exit $code"
printf '%s@%s\n' a "$evil_host" >"$tmp/mail/evil.ts"
code=$(run tree "$tmp/mail" --words "$words")
[ "$code" = 1 ] && grep -qx 'evil.ts:1' "$tmp/out" && ok "non-example host address is reported" || no "evilexample host"
printf '%s@%s.%s\n' a example.com "$attacker" >"$tmp/mail/suffix.ts"
code=$(run tree "$tmp/mail" --words "$words")
[ "$code" = 1 ] && grep -qx 'suffix.ts:1' "$tmp/out" && ok "example.com suffix attack is reported" || no "example suffix"
printf '%s@%s\n' a "$cn_host" >"$tmp/mail/cn.ts"
code=$(run tree "$tmp/mail" --words "$words")
[ "$code" = 1 ] && grep -qx 'cn.ts:1' "$tmp/out" && ok "country-code suffix address is reported" || no "country-code suffix"

rm -rf "$tmp/urlpass" && mkdir -p "$tmp/urlpass"
printf '["https://%s:%s@%s"]\n' u pass app.example.com >"$tmp/urlpass/quoted.ts"
printf "(['https://%s:%s@%s'],)\n" u pass app.example.com >"$tmp/urlpass/parens.ts"
printf 'https://%s:%s@%s:8443/a?q=1\n' u pass APP.EXAMPLE.COM >"$tmp/urlpass/port.ts"
printf 'https://%s:%s@%s\n' u pass x.example.org >"$tmp/urlpass/org.ts"
printf 'https://%s:%s@%s\n' u pass x.example.net >"$tmp/urlpass/net.ts"
printf 'redis://:%s@%s:6379\n' pass localhost >"$tmp/urlpass/localhost.ts"
printf 'https://%s:%s@%s\n' u pass x.test >"$tmp/urlpass/test.ts"
printf 'https://%s:%s@%s\n' u pass x.invalid >"$tmp/urlpass/invalid.ts"
printf '%s:%s@%s\n' user pass example.com >"$tmp/urlpass/bare.ts"
printf '%s\n' 'MAILTO:alice@example.com' >"$tmp/urlpass/mailto-upper.ts"
printf '%s\n' '"lodash": "npm:lodash@4.17.21"' >"$tmp/urlpass/npm-alias.ts"
printf '%s\n' '"pkg": "patch:pkg@1.2.3"' >"$tmp/urlpass/patch-alias.ts"
printf '%s\n' 'uses:checkout@v4.1.0' >"$tmp/urlpass/action-version.ts"
printf '%s\n' 'box=1:boxcolor=black@0.4' >"$tmp/urlpass/ffmpeg.ts"
printf '%s\n' '12:30@room.b' >"$tmp/urlpass/time.ts"
printf '%s\n' 'email:alice@example.com' >"$tmp/urlpass/email-scheme.ts"
printf '%s\n' 'From:alice@example.com' >"$tmp/urlpass/from-scheme.ts"
printf '%s\n' 'author:1+bot@users.noreply.github.com' >"$tmp/urlpass/author-scheme.ts"
printf '%s\n' 'sip:alice@example.com' >"$tmp/urlpass/sip-scheme.ts"
printf '%s\n' 'xmpp:alice@example.com' >"$tmp/urlpass/xmpp-scheme.ts"
printf '%s\n' 'node:20-alpine@sha256:abc123' >"$tmp/urlpass/node-pin.ts"
code=$(run tree "$tmp/urlpass" --words "$words")
[ "$code" = 0 ] && ok "sample password boundaries pass" || no "sample password boundaries exit $code"
rm -rf "$tmp/urlpair" && mkdir -p "$tmp/urlpair"
printf '`https://%s:%s@%s/a?next=%s`\n' u pass app.example.com plain >"$tmp/urlpair/template.ts"
printf 'A=https://%s:%s@%s/a&B=%s\n' u pass app.example.com plain >"$tmp/urlpair/amp.ts"
printf '<url>https://%s:%s@%s/a</url><url>%s</url>\n' u pass app.example.com plain >"$tmp/urlpair/xml.ts"
printf 'https://%s:%s@%s/a|%s\n' u pass app.example.com plain >"$tmp/urlpair/pipe.ts"
code=$(run tree "$tmp/urlpair" --words "$words")
[ "$code" = 0 ] && ok "second plain value keeps sample URL clean" || no "paired clean exit $code"

rm -rf "$tmp/urlfail" && mkdir -p "$tmp/urlfail"
printf 'https://%s:%s@%s\n' u pass "$real_host" >"$tmp/urlfail/real.ts"
printf 'https://%s:%s@%s\n' u pass1 app.example.com >"$tmp/urlfail/pass1.ts"
printf 'https://%s:%s@%s\n' u PASS app.example.com >"$tmp/urlfail/pass-upper.ts"
printf '["https://%s:%s@%s","%s"]\n' u pass "$ip4" app.example.com >"$tmp/urlfail/compact-ip.ts"
printf '["https://%s:%s@%s","%s"]\n' u pass "$real_db:5432" app.example.com >"$tmp/urlfail/compact-host.ts"
printf 'https://%s:%s@%s\\%s\n' u pass "$ip4" foo.example.com >"$tmp/urlfail/backslash.ts"
printf '["https://%s:%s@%s/a","redis://:%s@%s:6379"]\n' u pass app.example.com 'MyReal!Secret' "$ip5" >"$tmp/urlfail/adjoining.ts"
printf 'https://%s:%s@%s.%s\n' u pass localhost "$attacker" >"$tmp/urlfail/localhost-real.ts"
printf 'https://%s:%s@%s\n' u pass sub.localhost >"$tmp/urlfail/sub-localhost.ts"
printf 'https://%s:%s@%s\n' u pass '[::1]:8443' >"$tmp/urlfail/ipv6.ts"
printf 'https://%s:%s@%s/a?next=https://%s:%s@%s\n' u pass app.example.com admin 'MyReal!Secret' "$ip5:8080" >"$tmp/urlfail/query.ts"
printf '`https://%s:%s@%s/a?next=https://%s:%s@%s`\n' u pass app.example.com admin 'MyReal!Secret' "$ip5:8080" >"$tmp/urlfail/template.ts"
printf 'A=https://%s:%s@%s/a&B=redis://:%s@%s:6379\n' u pass app.example.com 'MyReal!Secret' "$ip5" >"$tmp/urlfail/amp.ts"
printf '<url>https://%s:%s@%s/a</url><url>redis://:%s@%s:6379</url>\n' u pass app.example.com 'MyReal!Secret' "$ip5" >"$tmp/urlfail/xml.ts"
printf 'https://%s:%s@%s/a|redis://:%s@%s:6379\n' u pass app.example.com 'MyReal!Secret' "$ip5" >"$tmp/urlfail/pipe.ts"
printf 'https://%s:%s@%s#redis://:%s@%s:6379\n' u pass app.example.com 'MyReal!Secret' "$ip5" >"$tmp/urlfail/hash.ts"
printf 'https://%s:%s@%s@%%s@bar\n' u RealSecret "$ip4:8080" >"$tmp/urlfail/at-host.ts"
printf 'https://%s:%s@%s@%s\n' user pass example.com "$attacker" >"$tmp/urlfail/nested-example.ts"
printf 'https://%s:%s@%s@%s\n' user pass app.example.com "$attacker" >"$tmp/urlfail/nested-sub.ts"
printf 'https://%s:%s@%s:%s@%s:6379\n' user pass app.example.com 8080 "$ip5" >"$tmp/urlfail/nested-port.ts"
printf 'https://%s:%s@%s@%s:6379\n' user pass localhost "$ip5" >"$tmp/urlfail/nested-localhost.ts"
printf 'redis://%s:%s@%s@%s:6379\n' user pass x.test "$ip5" >"$tmp/urlfail/nested-test.ts"
printf '%s:%s@%s@%s\n' user realpass example.com "$attacker" >"$tmp/urlfail/bare-nested.ts"
printf 'Connect to https://%s:%s@%s:8080.\n' admin 'MyReal!Secret' "$ip5" >"$tmp/urlfail/tail-period.ts"
printf '地址是 https://%s:%s@%s:8080。\n' admin 'MyReal!Secret' "$ip5" >"$tmp/urlfail/tail-cn.ts"
printf '**https://%s:%s@%s:8080**\n' admin 'MyReal!Secret' "$ip5" >"$tmp/urlfail/markdown.ts"
printf 'https://%s:%s@%s/a?x=https://%s:%s@%s&y=1\n' u pass app.example.com user RealSecret "$ip5" >"$tmp/urlfail/query-multi.ts"
printf 'A=https://%s:%s@%s/a&B=redis://:%s@%s:6379&C=1\n' u pass app.example.com 'MyReal!Secret' "$ip5" >"$tmp/urlfail/amp-multi.ts"
printf 'https://%s:%s@%s/a|redis://:%s@%s:6379|third\n' u pass app.example.com 'MyReal!Secret' "$ip5" >"$tmp/urlfail/pipe-multi.ts"
printf 'postgres://%s:%s@%s:5432/app\n' admin 'MyReal!Secret' "$real_db_u" >"$tmp/urlfail/underscore.ts"
printf 'redis://:%s@[::ffff:%s]:6379\n' 'MyReal!Secret' "$ip5" >"$tmp/urlfail/mapped.ts"
printf 'redis://:%s@[fe80::1%%%%25eth0]:6379\n' 'MyReal!Secret' >"$tmp/urlfail/zone.ts"
printf 'https://%s:%s@@%s\n' user RealSecret "$attacker" >"$tmp/urlfail/double-at-host.ts"
printf 'https://%s:%s@@%s:6379\n' user RealSecret "$ip5" >"$tmp/urlfail/double-at-ip.ts"
printf 'https://%s:%s@@%s\n' user pass "$attacker" >"$tmp/urlfail/double-at-pass.ts"
printf 'redis://:%s@@%s:6379\n' RealSecret "$ip5" >"$tmp/urlfail/double-at-redis.ts"
printf '%s:%s@@%s:6379\n' user realpass "$ip5" >"$tmp/urlfail/double-at-bare.ts"
printf '%s:%s@%s:5432\n' user realpass "$real_db" >"$tmp/urlfail/bare-single.ts"
printf ':%s@%s:6379\n' realpass "$ip4" >"$tmp/urlfail/bare-no-user.ts"
printf '%s:%s@%s:5432.\n' user realpass "$ip4" >"$tmp/urlfail/bare-tail.ts"
printf 'A=%s:%s@%s:5432&B=1\n' user realpass "$ip4" >"$tmp/urlfail/bare-amp.ts"
printf '%s:%s@[::ffff:%s]:6379\n' user realpass "$ip4" >"$tmp/urlfail/bare-mapped.ts"
printf '%s:%s@%s\n' user realpass "$ip4" >"$tmp/urlfail/bare-ip.ts"
printf '%s:%s@%s\n' user realpass "$real_host" >"$tmp/urlfail/bare.ts"
printf 'sip:alice:%s@%s:5060\n' RealSecret "$ip5" >"$tmp/urlfail/sip-ip.ts"
printf 'sips:alice:%s@%s:5061\n' RealSecret "$ip5" >"$tmp/urlfail/sips-ip.ts"
printf 'sip:alice:%s@%s:5060\n' RealSecret pbx.example.com >"$tmp/urlfail/sip-host.ts"
printf 'sip:alice:%s@@%s:5060\n' RealSecret "$ip5" >"$tmp/urlfail/sip-double-at.ts"
printf 'from:user:%s@%s:5432\n' realpass "$ip5" >"$tmp/urlfail/from-prefix.ts"
printf 'author:user:%s@%s:5432\n' realpass "$ip5" >"$tmp/urlfail/author-prefix.ts"
printf 'email:user:%s@%s:5432\n' realpass "$ip5" >"$tmp/urlfail/email-prefix.ts"
printf 'xmpp:alice:%s@%s:5222\n' RealSecret "$ip5" >"$tmp/urlfail/xmpp-prefix.ts"
printf 'acct:alice:%s@%s:5432\n' RealSecret "$ip5" >"$tmp/urlfail/acct-prefix.ts"
printf 'mailto:user:%s@%s:5432\n' realpass "$ip5" >"$tmp/urlfail/mailto-prefix.ts"
printf 'email:%s@%s:587\n' 'MyReal!Secret' "$ip5" >"$tmp/urlfail/email-user.ts"
printf 'acct:%s@%s:5432\n' 'MyReal!Secret' "$ip5" >"$tmp/urlfail/acct-user.ts"
printf 'from:%s@%s:587\n' 'MyReal!Secret' "$ip5" >"$tmp/urlfail/from-user.ts"
printf 'author:%s@%s:5432\n' 'MyReal!Secret' "$real_db" >"$tmp/urlfail/author-user.ts"
printf '123456:%s@%s:5432\n' 'MyReal!Secret' "$ip5" >"$tmp/urlfail/digits-ip.ts"
printf '10001:%s@%s:6379\n' SuperSecretPass "$real_db" >"$tmp/urlfail/digits-host.ts"
printf '0:%s@%s:6379\n' 'MyReal!Secret' localhost >"$tmp/urlfail/digits-localhost.ts"
printf '123456:%s@%s:5432\n' 'MyReal!Secret' db.example.com >"$tmp/urlfail/digits-domain.ts"
printf '123456:%s@@%s:5432\n' 'MyReal!Secret' "$ip5" >"$tmp/urlfail/digits-double-at.ts"
printf '%s:%s@[fe80::1%%25eth0]:6379\n' user realpass >"$tmp/urlfail/bare-zone.ts"
printf '%s:%s@%s:5432\n' user realpass "$real_db_u" >"$tmp/urlfail/bare-underscore.ts"
printf 'email:%s@%s:587: connection refused\n' 'MyReal!Secret' db.example.com >"$tmp/urlfail/prefix-port-colon.ts"
printf 'email:%s@%s:587: error\n' 'MyRealSecret!' "$real_host" >"$tmp/urlfail/prefix-port-bang.ts"
printf '%s:%s@%s:%s: error\n' 12 30 room.b 5432 >"$tmp/urlfail/time-port-colon.ts"
printf 'email:%s@%s\n' 'MyRealSecret!' "$real_host" >"$tmp/urlfail/prefix-bang.ts"
printf 'acct:%s@%s\n' 'MyReal!Secret' smtp.internal.local >"$tmp/urlfail/prefix-local.ts"
code=$(run tree "$tmp/urlfail" --words "$words")
if [ "$code" = 1 ]; then
  all=1
  for f in real.ts pass1.ts pass-upper.ts compact-ip.ts compact-host.ts backslash.ts adjoining.ts localhost-real.ts sub-localhost.ts ipv6.ts query.ts template.ts amp.ts xml.ts pipe.ts hash.ts at-host.ts nested-example.ts nested-sub.ts nested-port.ts nested-localhost.ts nested-test.ts bare-nested.ts bare.ts bare-ip.ts tail-period.ts tail-cn.ts markdown.ts query-multi.ts amp-multi.ts pipe-multi.ts underscore.ts mapped.ts zone.ts double-at-host.ts double-at-ip.ts double-at-pass.ts double-at-redis.ts double-at-bare.ts bare-single.ts bare-no-user.ts bare-tail.ts bare-amp.ts bare-mapped.ts sip-ip.ts sips-ip.ts sip-host.ts sip-double-at.ts from-prefix.ts author-prefix.ts email-prefix.ts xmpp-prefix.ts acct-prefix.ts mailto-prefix.ts email-user.ts acct-user.ts from-user.ts author-user.ts digits-ip.ts digits-host.ts digits-localhost.ts digits-domain.ts digits-double-at.ts bare-zone.ts bare-underscore.ts prefix-port-colon.ts prefix-port-bang.ts time-port-colon.ts prefix-bang.ts prefix-local.ts; do
    grep -qx "$f:1" "$tmp/out" || { no "sample password $(basename "$f" .ts)"; all=0; }
  done
  [ "$all" = 1 ] && ok "non-sample password boundaries are reported"
else no "non-sample password boundaries exit $code"
fi

mkdir -p "$tmp/mail/deploy"
printf 'X=1\n' >"$tmp/mail/deploy/local.env"
code=$(run tree "$tmp/mail" --words "$words")
[ "$code" = 1 ] && grep -qx 'deploy/local.env:1' "$tmp/out" && ok "deploy local env is reported" || no "deploy local env"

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
printf 'MIIEvAIB\n' >"$tmp/key-words.txt"
mkdir -p "$tmp/audited-root/apps/api/test/fixtures"
cp "$ROOT/apps/api/test/fixtures/chained-key.pem" "$tmp/audited-root/apps/api/test/fixtures/chained-key.pem"
code=$(run tree "$tmp/audited-root" --words "$tmp/key-words.txt")
[ "$code" = 1 ] && grep -qx 'apps/api/test/fixtures/chained-key.pem:2' "$tmp/out" && ! grep -qx 'apps/api/test/fixtures/chained-key.pem:1' "$tmp/out" && ok "audited key still honors private words" || no "audited key skips private words"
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
