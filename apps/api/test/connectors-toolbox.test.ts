import { DatabaseSync } from 'node:sqlite'

import { describe, expect, it } from 'vitest'

import { buildConnectorToolbox } from '../src/connectors/agent-tools.js'
import type { ConnectorService } from '../src/connectors/service.js'
import { ConnectorCrypto } from '../src/connectors/crypto.js'
import { agentToolName } from '../src/connectors/expose.js'
import { ensureConnectorsSchema } from '../src/connectors/schema.js'
import { ConnectorStore } from '../src/connectors/store.js'

function store(): ConnectorStore {
  const db = new DatabaseSync(':memory:')
  ensureConnectorsSchema(db)
  return new ConnectorStore(db, new ConnectorCrypto(Buffer.alloc(32)))
}

function add(target: ConnectorStore, name: string, tool: string): string {
  const row = target.create(
    { userId: 'u1', kind: 'mcp_remote', source: 'index', catalogId: null, name, ref: `https://github.com/x/${name}`, version: '1', contentHash: '1', domains: [], env: {}, headers: {}, tools: [{ name: tool, description: `${tool} 工具` }] },
    { values: {} },
  )
  return row.id
}

const hooks = { taskId: 't1', userId: 'u1', emit: async () => undefined, signal: new AbortController().signal }
const service = {} as unknown as ConnectorService

describe('connector toolbox refresh', () => {
  it('picks up the first install from an empty turn', () => {
    const data = store()
    const toolbox = buildConnectorToolbox(service, data, hooks)
    expect(Object.keys(toolbox.tools)).toEqual([])

    const first = add(data, 'one', 'alpha')
    toolbox.refresh(first)
    expect(Object.keys(toolbox.tools)).toEqual([agentToolName(first, 'alpha')])
  })

  it('ignores a skill connector refresh in directory mode', () => {
    const data = store()
    add(data, 'one', 'alpha')
    add(data, 'two', 'beta')
    const toolbox = buildConnectorToolbox({} as unknown as ConnectorService, data, hooks)
    const skill = data.create(
      { userId: 'u1', kind: 'skill', source: 'index', catalogId: null, name: 'four', ref: 'https://x/4', version: '1', contentHash: '1', domains: [], env: {}, headers: {}, tools: [{ name: 'four', description: 'x' }] },
      { values: {} },
    )
    toolbox.refresh(skill.id)
    expect(toolbox.toolsForStep()).toBeUndefined()
  })

  it('loads a new connector in toolbox mode without a directory round trip', () => {
    const data = store()
    add(data, 'one', 'alpha')
    add(data, 'two', 'beta')
    const toolbox = buildConnectorToolbox(service, data, hooks)
    expect(toolbox.toolsForStep()).toBeUndefined()

    const third = add(data, 'three', 'gamma')
    toolbox.refresh(third)
    expect(Object.keys(toolbox.toolsForStep() ?? {})).toContain(agentToolName(third, 'gamma'))
  })
})
