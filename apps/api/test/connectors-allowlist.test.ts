import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { afterEach, expect, it } from 'vitest'

import { ConnectorService } from '../src/connectors/service.js'
import { ConnectorEgress } from '../src/connectors/egress.js'
import { ensureConnectorsSchema } from '../src/connectors/schema.js'
import { ConnectorCrypto, parseKey } from '../src/connectors/crypto.js'
import { ConnectorStore } from '../src/connectors/store.js'
import type { ConnectSpec } from '../src/connectors/mcp.js'
import type { ApiConfig } from '../src/config.js'
import { Paths } from '../src/paths.js'

const dirs: string[] = []

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function harness(): Promise<{ service: ConnectorService; specs: ConnectSpec[]; close: () => void }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'allowlist-'))
  dirs.push(dir)
  const config = { dataDir: path.join(dir, 'data'), storageRoot: path.join(dir, 'storage'), connectorAllowPrivate: true, connectorProxy: '', connectorOauthOrigin: '' } as unknown as ApiConfig
  const db = new DatabaseSync(':memory:')
  ensureConnectorsSchema(db)
  const specs: ConnectSpec[] = []
  const service = new ConnectorService({
    config,
    paths: new Paths(config),
    store: new ConnectorStore(db, new ConnectorCrypto(parseKey(Buffer.alloc(32, 9).toString('base64')))),
    runtime: {
      tools: async (_u: string, _c: string, _t: string, spec: ConnectSpec) => {
        specs.push(spec)
        return []
      },
      host: () => '',
      close: async () => undefined,
    } as never,
    egress: new ConnectorEgress(path.join(dir, 'acl'), async () => undefined),
    exec: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
  })
  return { service, specs, close: () => { service.stop(); db.close() } }
}

it('passes the exact endpoint origin and no bare same-host entry to the runtime', async () => {
  const { service, specs, close } = await harness()
  try {
    await service.preview('u1', { url: 'http://127.0.0.1:4321/mcp' })
    expect(specs[0]?.domains).toContain('http://127.0.0.1:4321')
    expect(specs[0]?.domains).not.toContain('127.0.0.1')
  } finally {
    close()
  }
})

it('treats a trailing-dot endpoint host as the same host', async () => {
  const { service, specs, close } = await harness()
  try {
    await service.preview('u1', { url: 'https://Example.COM.:8443/mcp' })
    expect(specs[0]?.domains).toContain('https://example.com.:8443')
    expect(specs[0]?.domains).not.toContain('example.com.')
  } finally {
    close()
  }
})
