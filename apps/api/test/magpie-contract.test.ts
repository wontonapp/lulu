import { createServer, type Server } from 'node:http'
import { request } from 'undici'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { MagpieClient, MagpieError } from '../src/magpie.js'

/**
 * The gateway contract, run against a real Magpie container. Skipped unless
 * both are set; deploy/magpie/contract.sh sets them from a throwaway one:
 *   MAGPIE_TEST_URL=http://127.0.0.1:3477 MAGPIE_TEST_ADMIN_KEY=… npx vitest run test/magpie-contract.test.ts
 * The same test must pass on an old tag (0.1.3900) and the pinned one.
 */

const url = process.env.MAGPIE_TEST_URL
const adminKey = process.env.MAGPIE_TEST_ADMIN_KEY
const suite = url && adminKey ? describe : describe.skip
const run = `${Date.now().toString(36)}`

const servers: Server[] = []

/** The vendor behind a custom provider: models and one chat answer. */
async function vendor(): Promise<string> {
  const server = createServer((request, response) => {
    if (request.url === '/v1/models') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ data: [{ id: 'contract-model', context_length: 16_000, max_output_tokens: 1_000 }] }))
      return
    }
    if (request.url === '/v1/chat/completions') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ id: 'x', object: 'chat.completion', model: 'contract-model', choices: [{ index: 0, message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 } }))
      return
    }
    response.writeHead(404).end()
  })
  servers.push(server)
  const { promise, resolve } = Promise.withResolvers<void>()
  // The contract container shares the host's network, so its 127.0.0.1 is
  // this one.
  server.listen(0, '127.0.0.1', resolve)
  await promise
  const address = server.address() as { port: number }
  return `http://127.0.0.1:${address.port}`
}

async function chat(key: string, model: string): Promise<Response> {
  return fetch(`${url}/v1/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 8 }),
  })
}

suite('magpie contract', () => {
  const client = new MagpieClient(url ?? '', adminKey ?? '')
  const own = `contract-own-${run}`
  const other = `contract-other-${run}`
  let secret = ''

  beforeAll(async () => {
    const base = await vendor()
    await client.saveProvider({ id: own, name: own, chat: `${base}/v1`, key: 'vendor-key-own', models: ['contract-model'], isNew: true })
    await client.saveProvider({ id: other, name: other, chat: `${base}/v1`, key: 'vendor-key-other', models: ['contract-model'], isNew: true })
  })

  afterAll(async () => {
    const keys = await client.gatewayKeys().catch(() => [])
    for (const key of keys) {
      if (key.name === own || key.name === `plain-${run}`) await client.removeGatewayKey(key.id).catch(() => undefined)
    }
    await client.deleteProvider(own).catch(() => undefined)
    await client.deleteProvider(other).catch(() => undefined)
    for (const server of servers.splice(0)) {
      server.closeAllConnections()
      const { promise, resolve } = Promise.withResolvers<void>()
      server.close(() => resolve())
      await promise
    }
  })

  it('lists presets with ids and names', async () => {
    const presets = await client.presets()
    expect(presets.length).toBeGreaterThan(50)
    expect(presets.every((row) => row.id !== '' && row.name !== '')).toBe(true)
  })

  it('adds a preset from its key and says a bad key is bad', async () => {
    const id = `contract-preset-${run}`
    const provider = await client.saveProvider({ id, name: 'DeepSeek', preset: 'deepseek', key: 'sk-bad-contract', isNew: true })
    expect(provider?.preset).toBe('deepseek')
    const results = await client.testProvider(id)
    expect(results.length).toBeGreaterThan(0)
    expect(results.every((row) => !row.ok && row.status === 401)).toBe(true)
    await client.deleteProvider(id)
  })

  it('lists a custom provider model with its limits', async () => {
    const models = await client.providerModels(own)
    expect(models.find((row) => row.id === 'contract-model')).toMatchObject({ context: 16_000, output: 1_000 })
  })

  it('creates a key held to the platform and its own providers only', async () => {
    const key = await client.addGatewayKey(own)
    secret = key.secret
    await client.setKeyModels(key.id, ['platform/*', `${own}/*`])
    const listed = await fetch(`${url}/v1/models`, { headers: { authorization: `Bearer ${secret}` } })
    const body = (await listed.json()) as { data: { id: string }[] }
    expect(body.data.map((row) => row.id)).toEqual([`${own}/contract-model`])

    const answer = await chat(secret, `${own}/contract-model`)
    expect(answer.status).toBe(200)
    expect(((await answer.json()) as { choices: { message: { content: string } }[] }).choices[0]?.message.content).toBe('pong')
  })

  it("refuses another user's provider", async () => {
    const answer = await chat(secret, `${other}/contract-model`)
    expect(answer.status).toBe(403)
    const body = (await answer.json()) as { error?: { type?: string } }
    expect(body.error?.type).toBe('permission_error')
  })

  it('refuses a model of an unknown provider', async () => {
    const answer = await chat(secret, `missing-${run}/contract-model`)
    expect(answer.status).toBe(404)
  })

  it('rejects a non-admin key on the management API', async () => {
    const plain = await client.addGatewayKey(`plain-${run}`)
    const response = await request(`${url}/v1/magpie/admin/providers`, { headers: { authorization: `Bearer ${plain.secret}` } })
    expect(response.statusCode).toBe(403)
    const body = (await response.body.json()) as { error?: { code?: string } }
    expect(body.error?.code).toBe('gateway_key_not_admin')
  })

  it('needs a key at all', async () => {
    const response = await request(`${url}/v1/magpie/admin/providers`)
    expect(response.statusCode).toBe(401)
    expect(() => new MagpieError(401, 'x', 'x')).not.toThrow()
  })
})
