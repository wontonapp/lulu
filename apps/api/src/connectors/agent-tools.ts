import { jsonSchema, tool, type ToolSet } from 'ai'

import { classifyError, ConnectorError, type ConnectorErrorCategory } from './types.js'
import { exposeConnectorTools, parseTools } from './expose.js'
import type { ConnectorService } from './service.js'
import type { ConnectorStore } from './store.js'

export interface ConnectorTurnHooks {
  taskId: string
  userId: string
  emit: (kind: 'tool.call' | 'tool.result', payload: Record<string, unknown>) => Promise<unknown>
  signal: AbortSignal
  /** Proactive checks get only tools that cannot change anything. */
  readOnly?: boolean
  onCall?(): void
  onError?(): void
}

const OBJECT_SCHEMA = { type: 'object', additionalProperties: true } as const

/**
 * The connectors as tools for one turn. MCP schemas pass through; a missing
 * schema falls back to a free-form object. Everything is namespaced
 * `connector:<id>/<tool>`, and the event carries `connectorId` for display
 * rules.
 */
export function buildConnectorTools(
  service: ConnectorService,
  store: ConnectorStore,
  hooks: ConnectorTurnHooks,
  options: { only?: ReadonlySet<string> } = {},
): ToolSet {
  const tools: ToolSet = {}
  for (const definition of exposeConnectorTools(store, hooks.userId)) {
    if (options.only && !options.only.has((definition as unknown as { connectorId: string }).connectorId)) continue
    if (hooks.readOnly && definition.mutating) continue
    const { connectorId, remoteTool } = definition as typeof definition & { connectorId: string; remoteTool: string }
    tools[definition.name] = tool({
      description: definition.description,
      inputSchema: jsonSchema((definition.inputSchema as Record<string, unknown> | undefined) ?? OBJECT_SCHEMA),
      execute: async (args: Record<string, unknown>, options: { toolCallId: string }) => {
        if (hooks.readOnly && definition.mutating) throw new ConnectorError('connect_failed', `${definition.name} 会写，只读检查里不能用`)
        hooks.onCall?.()
        await hooks.emit('tool.call', { taskId: hooks.taskId, callId: options.toolCallId, name: definition.name, args, connectorId })
        try {
          const result = await service.callTool(hooks.userId, connectorId, hooks.taskId, remoteTool, args)
          await hooks.emit('tool.result', { taskId: hooks.taskId, callId: options.toolCallId, ok: true, result, connectorId })
          return result
        } catch (error) {
          hooks.onError?.()
          const category: ConnectorErrorCategory = error instanceof ConnectorError ? error.category : classifyError(error)
          await hooks.emit('tool.result', {
            taskId: hooks.taskId,
            callId: options.toolCallId,
            ok: false,
            error: error instanceof Error ? error.message.slice(0, 2_000) : String(error),
            category,
            connectorId,
          })
          throw error
        }
      },
    })
  }
  return tools
}

/**
 * With several connectors the full tool list crowds out the prompt. Each one
 * starts as a single `__tools` directory entry; the model loads the ones it
 * needs and the next step gets their tools. One connector stays flat; the
 * extra round trip is not worth it there.
 */
export function buildConnectorToolbox(service: ConnectorService, store: ConnectorStore, hooks: ConnectorTurnHooks): {
  tools: ToolSet
  toolsForStep: () => ToolSet | undefined
} {
  const connectors = store.forUser(hooks.userId).filter((connector) => parseTools(connector.tools).length > 0)
  if (connectors.length <= 1) {
    return { tools: buildConnectorTools(service, store, hooks), toolsForStep: () => undefined }
  }
  const loaded = new Set<string>()
  const directories = (): ToolSet => {
    const tools: ToolSet = {}
    for (const connector of connectors) {
      const names = exposeConnectorTools(store, hooks.userId)
        .filter((definition) => (definition as unknown as { connectorId: string }).connectorId === connector.id)
        .filter((definition) => !hooks.readOnly || !definition.mutating)
        .map((definition) => definition.name)
      if (names.length === 0) continue
      tools[`connector:${connector.id.replace(/-/g, '').slice(0, 8)}/__tools`] = tool({
        description: `${connector.name}：有 ${names.length} 个工具，先调它看工具名。`.slice(0, 1_024),
        inputSchema: jsonSchema(OBJECT_SCHEMA),
        execute: async () => {
          hooks.onCall?.()
          loaded.add(connector.id)
          return names
        },
      })
    }
    tools['connector.load'] = tool({
      description: '按连接器 id 加载它的工具；目录工具的结果里有 id。',
      inputSchema: jsonSchema({
        type: 'object',
        properties: { connectors: { type: 'array', items: { type: 'string' } } },
        required: ['connectors'],
      }),
      execute: async ({ connectors: ids }: { connectors: string[] }) => {
        hooks.onCall?.()
        const known = new Set(connectors.map((connector) => connector.id))
        for (const id of ids) {
          if (!known.has(id)) throw new ConnectorError('not_installed', `没有连接器 ${id}`)
          loaded.add(id)
        }
        return { loaded: [...loaded] }
      },
    })
    return tools
  }
  const base = directories()
  return {
    tools: base,
    toolsForStep: () => {
      if (loaded.size === 0) return undefined
      return { ...directories(), ...buildConnectorTools(service, store, hooks, { only: loaded }) }
    },
  }
}
