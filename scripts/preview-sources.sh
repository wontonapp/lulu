#!/bin/bash
# Preview origins are declared once in the preview-sources list (rendered by
# up.sh from deploy/template): every app entry with the preview origin it
# frames. The same file feeds the main CSP frame-src, the gate's
# frame-ancestors and the API's host switch.
# Entries marked "public": true are dropped while PUBLIC_ENABLED=0, so the
# local-only page never names a public domain.
#
#   preview-sources.sh csp             full Content-Security-Policy value
#   preview-sources.sh frame-src       space list for the iframe sources
#   preview-sources.sh frame-ancestors space list of the app entries
#   preview-sources.sh preview <proto> <host>
#   preview-sources.sh funnel          preview origin of the funnel entry
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
FILE=${PREVIEW_ORIGINS_FILE:-$ROOT/deploy/preview-sources.json}
mode=${1:?用法：preview-sources.sh csp|frame-src|frame-ancestors|preview <proto> <host>}
. "$ROOT/scripts/public-enabled.sh"
PUBLIC=$(resolve_public_enabled "$(read_public_enabled "${ATELIER_LOCAL_ENV:-$ROOT/deploy/local.env}")" "${PUBLIC_ENABLED-}") || exit 1

node - "$FILE" "$mode" "${2:-}" "${3:-}" "${DIRECT_ENABLED:-1}" "${DIRECT_PREVIEW_HOST:-}" "${PUBLIC:-1}" <<'NODE'
const { readFileSync } = require('node:fs')
const [file, mode, argProto, argHost, directEnabled, directPreview, publicEnabled] = process.argv.slice(2)
const withPublic = publicEnabled !== '0'

const source = JSON.parse(readFileSync(file, 'utf8'))
const origin = (value, field) => {
  const url = new URL(value)
  if (url.pathname !== '/' || url.search || url.hash) throw new Error(`${field} 要写成裸来源：${value}`)
  return url
}
const parents = source.parents.filter((entry) => withPublic || entry.public !== true).map((entry) => {
  const parent = origin(entry.parent, 'parent')
  const preview = origin(entry.preview, 'preview')
  if (parent.protocol !== preview.protocol) throw new Error(`协议不一致：${entry.parent} -> ${entry.preview}`)
  return { parent, preview }
})
const patterns = (withPublic ? source.patterns ?? [] : []).map((entry) => {
  if (!/^\*\.[a-z0-9.-]+$/.test(entry.host)) throw new Error(`pattern 要以 *. 开头：${entry.host}`)
  return { suffix: entry.host.slice(1), preview: origin(entry.preview, 'pattern preview') }
})

const unique = (values) => [...new Set(values)]
const previews = unique([
  ...parents.map(({ preview }) => preview.origin),
  ...patterns.map(({ preview }) => preview.origin),
  ...(directEnabled === '0' || directPreview === '' || !withPublic ? [] : [`https://${directPreview}`]),
])
const ancestors = unique(parents.map(({ parent }) => parent.origin))

const fail = (message) => {
  throw new Error(message)
}

switch (mode) {
  case 'frame-src':
    process.stdout.write(`'self' ${previews.join(' ')}\n`)
    break
  case 'frame-ancestors':
    process.stdout.write(`${ancestors.join(' ')}\n`)
    break
  case 'path-hosts': {
    const hosts = [...parents.flatMap(({ parent }) => [parent.hostname]), ...previews.map((url) => new URL(url).hostname), '172.30.0.1']
    process.stdout.write(`${unique(hosts).join(',')}\n`)
    break
  }
  case 'csp':
    process.stdout.write(
      `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; object-src 'none'; `
      + `base-uri 'self'; frame-ancestors 'self'; form-action 'self'; `
      + `img-src 'self' blob: data:; media-src 'self' blob:; frame-src 'self' ${previews.join(' ')}\n`,
    )
    break
  case 'funnel': {
    const entries = source.parents.filter((entry) => entry.funnel === true)
    if (entries.length !== 1) fail(`funnel 条目要正好一条（现在 ${entries.length} 条）`)
    process.stdout.write(`${origin(entries[0].preview, 'funnel preview').origin}\n`)
    break
  }
  case 'preview': {
    const scheme = argProto === 'https' ? 'https:' : 'http:'
    const here = new URL(`${scheme}//${argHost.toLowerCase().replace(/\.(?=:|$)/, '')}`)
    const host = here.hostname
    const hit = parents.find(({ parent }) => parent.origin === here.origin)
    const pattern = patterns.find(({ suffix }) => host.endsWith(suffix) && host !== suffix.slice(1))
    const preview = hit?.preview.origin ?? pattern?.preview.origin
    if (!preview) fail(`没有这个入口：${here.origin}`)
    process.stdout.write(`${preview}\n`)
    break
  }
  default:
    fail(`未知模式：${mode}`)
}
NODE
