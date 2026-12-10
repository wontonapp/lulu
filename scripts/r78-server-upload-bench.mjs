#!/usr/bin/env node
// Server-side tus bench: no browser, paces chunks like a throttled link,
// optionally cuts and resumes. Used for the r78 server step; the browser step
// measures the real client later.
//
//   node scripts/r78-server-upload-bench.mjs --api http://127.0.0.1:4120 --task ID \
//     --user ui-a --pass '…' --file F --rate 200000 --rtt 150 [--cut-at 2097152 --cut-ms 10000]
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`)
  return at >= 0 ? process.argv[at + 1] : fallback
}
const API = arg('api')
const TASK = arg('task')
const USER = arg('user', 'ui-a')
const PASS = arg('pass', 'ui-a-pass-1202')
const FILE = arg('file')
const RATE = Number(arg('rate', '200000'))
const RTT = Number(arg('rtt', '150'))
const CHUNK = Number(arg('chunk', '262144'))
const CUT_AT = Number(arg('cut-at', '0'))
const CUT_MS = Number(arg('cut-ms', '10000'))
const NAME = arg('name', FILE ? path.basename(FILE) : 'file')
const TRANSFORM = arg('transform', 'none')
const OUT = arg('out')
if (!API || !TASK || !FILE) {
  console.error('缺参数：--api --task --file')
  process.exit(2)
}

const body = await readFile(FILE)
const sha256 = createHash('sha256').update(body).digest('hex')
const login = await fetch(`${API}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: USER, password: PASS }),
})
if (!login.ok) throw new Error(`login ${login.status}`)
const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]
const headers = { cookie, 'tus-resumable': '1.0.0' }
const metadata = [['filename', NAME], ['sha256', sha256], ['transform', TRANSFORM]]
  .map(([key, value]) => `${key} ${Buffer.from(value).toString('base64')}`)
  .join(',')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const pace = (bytes) => sleep(RTT + Math.round((bytes / RATE) * 1000))

let sent = 0
let requests = 0
const started = Date.now()

async function create(withBody) {
  const response = await fetch(`${API}/api/tasks/${TASK}/files/tus`, {
    method: 'POST',
    headers: {
      ...headers,
      'upload-length': String(body.length),
      'upload-metadata': metadata,
      ...(withBody ? { 'content-type': 'application/offset+octet-stream' } : {}),
    },
    ...(withBody ? { body } : {}),
  })
  requests += 1
  if (response.status !== 201) throw new Error(`create ${response.status} ${await response.text()}`)
  return { url: response.headers.get('location'), stored: response.headers.get('x-atelier-stored-path') }
}

async function patch(url, offset, size) {
  const slice = body.subarray(offset, offset + size)
  const response = await fetch(`${API}${url}`, {
    method: 'PATCH',
    headers: { ...headers, 'content-type': 'application/offset+octet-stream', 'upload-offset': String(offset) },
    body: slice,
  })
  requests += 1
  if (response.status !== 204) throw new Error(`patch ${response.status} ${await response.text()}`)
  const stored = response.headers.get('x-atelier-stored-path')
  sent += slice.length
  return stored
}

async function head(url) {
  const response = await fetch(`${API}${url}`, { method: 'HEAD', headers })
  requests += 1
  if (response.status !== 200) throw new Error(`head ${response.status}`)
  return Number(response.headers.get('upload-offset'))
}

const useSingle = body.length <= CHUNK * 2
let offset = 0
let stored = null
let cutDone = false
let url = null
if (useSingle) {
  await pace(body.length)
  const made = await create(true)
  stored = made.stored
  sent = body.length
  offset = body.length
} else {
  url = (await create(false)).url
  await sleep(RTT)
  while (offset < body.length) {
    if (CUT_AT > 0 && !cutDone && offset >= CUT_AT) {
      cutDone = true
      await sleep(CUT_MS)
      offset = await head(url)
    }
    const size = Math.min(CHUNK, body.length - offset)
    await pace(size)
    const storedPath = await patch(url, offset, size)
    offset += size
    if (storedPath) stored = storedPath
  }
}

const elapsed = Date.now() - started
const result = {
  file: path.basename(FILE),
  bytes: body.length,
  sha256,
  transform: TRANSFORM,
  rate: RATE,
  rtt: RTT,
  chunk: CHUNK,
  cut: CUT_AT > 0,
  sent,
  requests,
  elapsedMs: elapsed,
  stored: stored ? decodeURIComponent(stored) : null,
  mode: useSingle ? 'creation-with-upload' : 'chunked',
}
console.log(JSON.stringify(result, null, 2))
if (OUT) await writeFile(OUT, JSON.stringify(result, null, 2))
