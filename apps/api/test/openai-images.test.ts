import { createServer, type Server, type ServerResponse } from 'node:http'

import { afterEach, describe, expect, it } from 'vitest'

import { OpenAIImagesBackend } from '../src/gen/openai-images.js'
import { BackendError, GpuBusyError, TransportError } from '../src/gen/types.js'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGO8IyLCQApgIkn1qIZRDUNKAwBPPQEk9Gy6AQAAAABJRU5ErkJggg==',
  'base64',
)

const servers: Server[] = []

afterEach(() => {
  for (const server of servers.splice(0)) server.close()
})

interface Captured {
  path: string
  contentType: string
  body: string
  auth: string
}

/** Records one request and answers with `reply`. */
async function serve(reply: (response: ServerResponse) => void): Promise<{ url: string; captured: Captured[] }> {
  const captured: Captured[] = []
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString('latin1')
    })
    request.on('end', () => {
      captured.push({ path: request.url ?? '', contentType: String(request.headers['content-type'] ?? ''), body, auth: String(request.headers.authorization ?? '') })
      reply(response)
    })
  })
  servers.push(server)
  const listening = Promise.withResolvers<void>()
  server.listen(0, '127.0.0.1', listening.resolve)
  await listening.promise
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no port')
  return { url: `http://127.0.0.1:${address.port}`, captured }
}

function config(url: string, model: string, extra: Record<string, string | number>) {
  return { id: 'img', type: 'openai-images' as const, baseUrl: url, model, extra, label: 'img', device: 'd', maxConcurrent: 1 }
}

function backend(url: string, model: string, extra: Record<string, string | number>): OpenAIImagesBackend {
  return new OpenAIImagesBackend({ ...config(url, model, extra), apiKey: 'secret' })
}

describe('OpenAI Images adapter', () => {
  it('drives two different backends with the same code, standard fields plus extra', async () => {
    const first = await serve((response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ data: [{ b64_json: PNG.toString('base64') }], seed: 7 }))
    })
    const second = await serve((response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ data: [{ b64_json: PNG.toString('base64') }] }))
    })
    const a = await backend(first.url, 'model-a', { steps: 6 }).edit([{ name: 'ref.png', mime: 'image/png', bytes: PNG }], 'Edit this image.', { seed: '11' })
    const b = await backend(second.url, 'model-b', { quality: 'high' }).generate('A plush head.')
    expect(a.bytes.equals(PNG)).toBe(true)
    expect(a.seed).toBe('7')
    expect(b.bytes.length).toBeGreaterThan(0)
    const edit = first.captured[0]!
    expect(edit.path).toBe('/v1/images/edits')
    expect(edit.contentType).toContain('multipart/form-data')
    for (const key of ['prompt', 'size', 'n', 'response_format', 'model', 'steps', 'seed', 'image[]']) expect(edit.body).toContain(`name="${key}"`)
    expect(edit.body).toContain('model-a')
    expect(edit.auth).toBe('Bearer secret')
    const gen = second.captured[0]!
    expect(gen.path).toBe('/v1/images/generations')
    expect(JSON.parse(gen.body)).toMatchObject({ prompt: 'A plush head.', model: 'model-b', quality: 'high', response_format: 'b64_json' })
  })

  it('maps busy codes to a retry hint, backend_unavailable to transport, rest to backend errors', async () => {
    let mode: 'busy' | 'down' | 'unknown' | 'bad' = 'busy'
    const srv = await serve((response) => {
      response.writeHead(mode === 'busy' || mode === 'down' || mode === 'unknown' ? 503 : 400, { 'content-type': 'application/json', ...(mode === 'busy' ? { 'retry-after': '60' } : {}) })
      const code = mode === 'busy' ? 'gpu_busy_video' : mode === 'down' ? 'backend_unavailable' : mode === 'unknown' ? 'weird_code' : 'missing_prompt'
      response.end(JSON.stringify({ error: { code, message: 'x' } }))
    })
    const back = backend(srv.url, 'm', {})
    const busy = await back.generate('x').catch((error: unknown) => error)
    expect(busy).toBeInstanceOf(GpuBusyError)
    expect((busy as GpuBusyError).retryAfterMs).toBe(60_000)
    mode = 'down'
    await expect(back.generate('x')).rejects.toBeInstanceOf(TransportError)
    mode = 'unknown'
    await expect(back.generate('x')).rejects.toBeInstanceOf(TransportError)
    mode = 'bad'
    await expect(back.generate('x')).rejects.toBeInstanceOf(BackendError)
    await expect(new OpenAIImagesBackend(config('http://127.0.0.1:9', 'm', {})).generate('x')).rejects.toBeInstanceOf(TransportError)
  })

  it('reports health from the service body', async () => {
    let comfy = 'up'
    const srv = await serve((response) => {
      response.writeHead(comfy === 'up' ? 200 : 503, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ comfyui: comfy }))
    })
    const back = backend(srv.url, 'm', {})
    expect(await back.health()).toBe(true)
    comfy = 'down'
    expect(await back.health()).toBe(false)
  })

  it('sends the configured size as-is and keeps the 1024 default', async () => {
    const srv = await serve((response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ data: [{ b64_json: PNG.toString('base64') }] }))
    })
    const source = { name: 'ref.png', mime: 'image/png', bytes: PNG }
    await new OpenAIImagesBackend({ ...config(srv.url, 'm', {}), size: '2048x2048' }).edit([source], 'x')
    expect(srv.captured[0]!.body).toContain('2048x2048')
    await new OpenAIImagesBackend(config(srv.url, 'm', {})).edit([source], 'x')
    expect(srv.captured[1]!.body).toContain('1024x1024')
  })
})
