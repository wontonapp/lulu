import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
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
import type { ConnectorTool } from '@cellar/shared'
import type { ApiConfig } from '../src/config.js'
import { Paths } from '../src/paths.js'

const dirs: string[] = []

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

it('previews, installs and calls a stdio connector through the service', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'stdio-service-'))
  dirs.push(dir)
  const storageRoot = path.join(dir, 'storage')
  const home = path.join(storageRoot, 'users', 'u1', 'home')
  const config = {
    dataDir: path.join(dir, 'data'),
    storageRoot,
    connectorAllowPrivate: true,
    connectorProxy: '',
    sandboxHttpProxy: '',
    connectorOauthOrigin: '',
  } as unknown as ApiConfig
  const db = new DatabaseSync(':memory:')
  ensureConnectorsSchema(db)
  const store = new ConnectorStore(db, new ConnectorCrypto(parseKey(Buffer.alloc(32, 7).toString('base64'))))
  const specs: ConnectSpec[] = []
  const runtime = {
    tools: async (_userId: string, _id: string, _taskId: string, spec: ConnectSpec): Promise<ConnectorTool[]> => {
      specs.push(spec)
      return [{ name: 'ok', description: '普通工具' }]
    },
    host: () => '',
    call: async (_userId: string, _id: string, _taskId: string, spec: ConnectSpec): Promise<unknown> => {
      specs.push(spec)
      return { content: [{ type: 'text', text: 'ok' }] }
    },
    close: async () => undefined,
  }
  const exec = async (_taskId: string, _userId: string, command: string): Promise<{ exitCode: number; stdout: string; stderr: string }> => {
    const suffix = /mkdir -p "\/home\/([^"]+)"/.exec(command)?.[1] ?? (command.includes('/home/.tools') ? '.tools' : undefined)
    if (suffix && command.includes('@larksuiteoapi/lark-mcp')) {
      const pkg = path.join(home, suffix, 'node_modules', '@larksuiteoapi', 'lark-mcp')
      await mkdir(pkg, { recursive: true })
      await writeFile(path.join(pkg, 'package.json'), JSON.stringify({ bin: { 'lark-mcp': 'dist/cli.js' } }))
    }
    return { exitCode: 0, stdout: '', stderr: '' }
  }
  const service = new ConnectorService({
    config,
    paths: new Paths(config),
    store,
    runtime: runtime as never,
    egress: new ConnectorEgress(path.join(dir, 'acl'), async () => undefined),
    exec,
  })
  try {
    const preview = await service.preview('u1', { catalogId: 'feishu', fields: { app_id: 'cli_1', app_secret: 'secret-1' } })
    expect(preview.tools.map((tool) => tool.name)).toEqual(['ok'])
    const installed = await service.install('u1', preview.previewId, {})
    expect(installed.tools).toBe(1)
    const called = await service.callTool('u1', installed.id, 'task-1', 'ok', {}) as { content: { text: string }[] }
    expect(called.content[0]?.text).toBe('ok')
    expect(specs).toHaveLength(3)
    for (const spec of specs) {
      expect(spec.kind).toBe('mcp_stdio')
      expect(spec.domains).toContain('open.feishu.cn')
      expect(spec.ref).toContain('/home/.connectors/')
    }
  } finally {
    service.stop()
    db.close()
  }
})
