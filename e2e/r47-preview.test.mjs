import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'

const dir = await mkdtemp(path.join(os.tmpdir(), 'r47-preview-test-'))
const dist = path.join(dir, 'dist')
const api = http.createServer((request, response) => {
  if (request.url === '/api/break') {
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.write('data: 1\n\n')
    setTimeout(() => response.socket?.destroy(), 20)
    return
  }
  response.end('api')
})
await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve))
const apiUrl = `http://127.0.0.1:${api.address().port}`
await mkdir(dist)
await writeFile(path.join(dist, 'index.html'), '<h1>ok</h1>')
const port = await new Promise((resolve) => {
  const probe = http.createServer().listen(0, '127.0.0.1', () => {
    const value = probe.address().port
    probe.close(() => resolve(value))
  })
})

let child
let base
before(async () => {
  child = spawn(process.execPath, ['e2e/r47-preview.mjs', '--dist', dist, '--api', apiUrl, '--port', String(port)], { stdio: ['ignore', 'pipe', 'pipe'] })
  const line = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('preview did not start')), 5_000)
    child.stdout.on('data', (chunk) => {
      const match = /preview (\d+) ->/.exec(String(chunk))
      if (match) { clearTimeout(timer); resolve(match[1]) }
    })
    child.once('error', reject)
  })
  base = `http://127.0.0.1:${line}`
})

after(async () => {
  child?.kill()
  await new Promise((resolve) => api.close(resolve))
  await rm(dir, { recursive: true, force: true })
})

test('an upstream disconnect ends that response but keeps the preview alive', async () => {
  await fetch(`${base}/api/break`).then((response) => response.text()).catch(() => undefined)
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(child.exitCode, null)
  const response = await fetch(`${base}/`)
  assert.equal(response.status, 200)
  assert.match(await response.text(), /ok/)
})
