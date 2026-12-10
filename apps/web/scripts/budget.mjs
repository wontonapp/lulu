// First-screen JS budget: entry plus every modulepreloaded chunk, gzipped.
// Runs after a build (check skips cleanly when dist is absent).
import { readFileSync, existsSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const html = path.join(root, 'dist/index.html')
// Design budget for the first screen.
const LIMIT = 260 * 1024

if (!existsSync(html)) {
  console.log('budget: no dist/index.html, skipped')
  process.exit(0)
}
const source = readFileSync(html, 'utf8')
const files = new Set()
const referenced = new Set()
for (const match of source.matchAll(/(?:src|href)="\/(assets\/[^"]+\.(?:js|css))"/g)) {
  referenced.add(match[1])
  if (match[1].endsWith('.js')) files.add(match[1])
}
// Offline cold start: every script/preload the shell asks for must be in the
// service worker's precache list. A missing block fails after the next deploy.
const sw = readFileSync(path.join(root, 'dist/sw.js'), 'utf8')
const missing = [...referenced].filter((file) => !sw.includes(file))
if (missing.length > 0) {
  console.error(`budget: ${missing.length} first-screen file(s) missing from sw precache: ${missing.join(', ')}`)
  process.exit(1)
}
if (files.size === 0) {
  console.error('budget: index.html references no entry JS')
  process.exit(1)
}
let total = 0
for (const file of files) total += gzipSync(readFileSync(path.join(root, 'dist', file))).length
const kb = (total / 1024).toFixed(1)
if (total > LIMIT) {
  console.error(`budget: first-screen JS ${kb} KB gzip over ${LIMIT / 1024} KB (${files.size} files)`)
  process.exit(1)
}
console.log(`budget: first-screen JS ${kb} KB gzip across ${files.size} files (limit ${LIMIT / 1024} KB)`)
