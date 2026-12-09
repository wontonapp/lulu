import { expect, it } from 'vitest'

import { buildConnectorTools } from '../src/connectors/agent-tools.js'
import { exposeConnectorTools } from '../src/connectors/expose.js'
import type { ConnectorStore } from '../src/connectors/store.js'
import type { ConnectorService } from '../src/connectors/service.js'

const store = {
  forUser: () => [{
    id: 'c-1',
    name: 'Test',
    tools: ([
      { name: 'readHint', description: 'read only by hint', readOnlyHint: true },
      { name: 'markRead', description: 'user marked', readOnly: true },
      { name: 'sendStuff', description: 'writes but no hint' },
      { name: 'writeHint', description: 'explicit write', readOnlyHint: false },
    ]),
  }],
} as unknown as ConnectorStore

it('trusts hints and explicit marks, not the tool name', () => {
  const tools = exposeConnectorTools(store, 'u')
  expect(tools.map((tool) => [tool.name.replace(/^connector_[0-9a-f]{8}_/, '').replace(/_[0-9a-f]{10}$/, ''), tool.mutating])).toEqual([
    ['markRead', false],
    ['readHint', false],
    ['sendStuff', true],
    ['writeHint', true],
  ])
})

it('rechecks at execution time when a mutating tool slipped through', async () => {
  const hooks = { taskId: 't', userId: 'u', emit: async () => undefined, signal: new AbortController().signal, readOnly: false }
  const toolset = buildConnectorTools({} as ConnectorService, store, hooks)
  hooks.readOnly = true
  const write = toolset[Object.keys(toolset).find((name) => name.includes('_writeHint_'))!]!
  await expect(write.execute?.({}, { toolCallId: 'x' } as never)).rejects.toMatchObject({ category: 'connect_failed' })
})
