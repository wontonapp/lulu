import { createServer, type Server } from 'node:http'
import { mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { OpenAIImagesBackend } from '../src/gen/openai-images.js'
import { BackendError, TransportError } from '../src/gen/types.js'

const servers: Server[] = []

async function backendFor(status: number): Promise<OpenAIImagesBackend> {
  const server = createServer((_request, response) => {
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: { code: 'x', message: 'upstream says no' } }))
  })
  servers.push(server)
  const { promise, resolve } = Promise.withResolvers<void>()
  server.listen(0, '127.0.0.1', resolve)
  await promise
  const port = (server.address() as { port: number }).port
  return new OpenAIImagesBackend({ id: 'img', type: 'openai-images', baseUrl: `http://127.0.0.1:${port}/v1`, label: 'img', device: 'gpu', maxConcurrent: 1 })
}

it('fails at once when apiKeyFile is set but unreadable', () => {
  expect(() => new OpenAIImagesBackend({ id: 'img', type: 'openai-images', baseUrl: 'http://127.0.0.1:1', apiKeyFile: '/nonexistent/key', label: 'img', device: 'gpu', maxConcurrent: 1 })).toThrow(/apiKeyFile/)
})

it('reads the gateway key from a file, not the environment', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'img-key-'))
  const file = path.join(dir, 'k')
  await writeFile(file, 'file-key\n')
  let auth = ''
  const server = createServer((request, response) => {
    auth = String(request.headers.authorization ?? '')
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ data: [{ b64_json: Buffer.from('x').toString('base64') }] }))
  })
  servers.push(server)
  const { promise, resolve } = Promise.withResolvers<void>()
  server.listen(0, '127.0.0.1', resolve)
  await promise
  const port = (server.address() as { port: number }).port
  const backend = new OpenAIImagesBackend({ id: 'img', type: 'openai-images', baseUrl: `http://127.0.0.1:${port}`, apiKeyFile: file, label: 'img', device: 'gpu', maxConcurrent: 1 })
  await backend.generate('x')
  expect(auth).toBe('Bearer file-key')
})

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    const { promise, resolve } = Promise.withResolvers<void>()
    server.close(() => resolve())
    await promise
  }
})

describe('image backend refusals', () => {
  it.each([502, 504])('treats %i from the gateway as transport', async (status) => {
    await expect((await backendFor(status)).generate('x')).rejects.toBeInstanceOf(TransportError)
  })

  it.each([401, 403])('calls %i a gateway auth problem', async (status) => {
    await expect((await backendFor(status)).generate('x')).rejects.toBeInstanceOf(BackendError)
  })
})
