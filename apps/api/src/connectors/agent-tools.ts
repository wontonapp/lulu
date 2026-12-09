import { jsonSchema, tool, type ToolSet } from 'ai'
import { findTool } from '@cellar/shared'

import { classifyError, ConnectorError, type ConnectorErrorCategory } from './types.js'
import { connectorTag, exposeConnectorTools, parseTools } from './expose.js'
import { collectNeedles, extractSecrets, redactJson, redactText } from './redact.js'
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
 * `connector_<tag>_<tool>_<hash>`, and the event carries `connectorId` for display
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
    if (tools[definition.name]) throw new ConnectorError('connect_failed', `工具别名冲突：${definition.name}`)
    tools[definition.name] = tool({
      description: definition.description,
      inputSchema: jsonSchema((definition.inputSchema as Record<string, unknown> | undefined) ?? OBJECT_SCHEMA),
      execute: async (args: Record<string, unknown>, options: { toolCallId: string }) => {
        if (hooks.readOnly && definition.mutating) throw new ConnectorError('connect_failed', `${definition.name} 会写，只读检查里不能用`)
        hooks.onCall?.()
        const secretValues = (): string[] => extractSecrets({ ...service.oauth.getOwned(connectorId, hooks.userId), values: store.secret(connectorId).values })
        const before = secretValues()
        const needles = collectNeedles(Object.values(store.secret(connectorId).values), before)
        await hooks.emit('tool.call', { taskId: hooks.taskId, callId: options.toolCallId, name: definition.name, args: redactJson(args, needles, 2_000), connectorId, mutating: definition.mutating })
        try {
          const result = await service.callTool(hooks.userId, connectorId, hooks.taskId, remoteTool, args)
          const current = collectNeedles(Object.values(store.secret(connectorId).values), before, secretValues())
          await hooks.emit('tool.result', { taskId: hooks.taskId, callId: options.toolCallId, ok: true, result: redactJson(result, current, 4_000), connectorId })
          return result
        } catch (error) {
          hooks.onError?.()
          const category: ConnectorErrorCategory = error instanceof ConnectorError ? error.category : classifyError(error)
          const current = collectNeedles(Object.values(store.secret(connectorId).values), before, secretValues())
          const safe = redactText(error instanceof Error ? error.message : String(error), current).slice(0, 500)
          await hooks.emit('tool.result', {
            taskId: hooks.taskId,
            callId: options.toolCallId,
            ok: false,
            error: safe,
            category,
            connectorId,
          })
          throw new ConnectorError(category, safe)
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
const ALIASES: Record<string, string> = {
  read: 'file_read',
  write: 'file_write',
  edit: 'file_edit',
  bash: 'shell_run',
  websearch: 'web_search',
  webfetch: 'web_fetch',
  grep: 'file_list',
}

function normalize(name: string): string {
  return name.toLowerCase().replace(/^mcp__/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

export interface ConnectorToolbox {
  readonly tools: ToolSet
  /** Full table right now (directory or flat). */
  current: () => ToolSet
  toolsForStep: () => ToolSet | undefined
  /** Rebuild after an install; `loaded` seeds the new connector in toolbox mode. */
  refresh: (connectorId?: string) => void
  addAllowed: (names: readonly string[]) => { loaded: string[]; missing: string[] }
}

export function buildConnectorToolbox(
  service: ConnectorService,
  store: ConnectorStore,
  hooks: ConnectorTurnHooks,
  options: { loaded?: readonly string[]; onLoaded?: (ids: readonly string[]) => void } = {},
): ConnectorToolbox {
  const usable = (): ReturnType<typeof store.forUser> => store.forUser(hooks.userId).filter((connector) => parseTools(connector.tools).length > 0)
  const loaded = new Set<string>(options.loaded ?? [])
  const saveLoaded = (): void => options.onLoaded?.([...loaded])
  let dirty = false

  const qualified = new Map<string, { connectorId: string; tool: string }[]>()
  const bare = new Map<string, { connectorId: string; tool: string }[]>()
  const push = (map: Map<string, { connectorId: string; tool: string }[]>, key: string, value: { connectorId: string; tool: string }): void => {
    const list = map.get(key) ?? []
    list.push(value)
    map.set(key, list)
  }
  const register = (connector: { id: string; name: string }): void => {
    for (const definition of exposeConnectorTools(store, hooks.userId)) {
      if ((definition as unknown as { connectorId: string }).connectorId !== connector.id) continue
      if (hooks.readOnly && definition.mutating) continue
      const tool = (definition as unknown as { remoteTool: string }).remoteTool
      const value = { connectorId: connector.id, tool }
      push(bare, normalize(tool), value)
      push(qualified, `${normalize(connector.name)}\0${normalize(tool)}`, value)
    }
  }
  for (const connector of usable()) register(connector)

  /** Resolves names; ambiguity and unknown stay visible, nothing is guessed. */
  const addAllowed = (names: readonly string[]): { loaded: string[]; missing: string[] } => {
    const missing: string[] = []
    const added: string[] = []
    for (const raw of names) {
      const clean = raw.replace(/^mcp__/, '')
      const alias = ALIASES[clean.toLowerCase()] ?? clean
      if (findTool(alias)) continue
      const separator = clean.includes(':') ? ':' : clean.includes('__') ? '__' : ''
      const cut = separator === '' ? -1 : clean.indexOf(separator)
      const found = cut > 0
        ? qualified.get(`${normalize(clean.slice(0, cut))}\0${normalize(clean.slice(cut + separator.length))}`) ?? []
        : bare.get(normalize(clean)) ?? []
      const ids = [...new Set(found.map((hit) => hit.connectorId))]
      if (ids.length === 0) {
        missing.push(`missing:${raw}`)
        continue
      }
      if (ids.length > 1) {
        missing.push(`ambiguous:${raw}`)
        continue
      }
      const id = ids[0] as string
      if (!loaded.has(id)) {
        loaded.add(id)
        dirty = true
      }
      added.push(id)
    }
    if (dirty) saveLoaded()
    return { loaded: [...new Set(added)], missing }
  }

  if (usable().length <= 1) {
    let current = buildConnectorTools(service, store, hooks)
    let dirty = false
    return {
      get tools() {
        return current
      },
      current: () => current,
      // A connector that just got installed lands on the next step even here.
      toolsForStep: () => {
        if (!dirty) return undefined
        dirty = false
        return current
      },
      refresh: () => {
        for (const connector of usable()) register(connector)
        current = buildConnectorTools(service, store, hooks)
        dirty = true
      },
      addAllowed,
    }
  }
  const directories = (): ToolSet => {
    const tools: ToolSet = {}
    for (const connector of usable()) {
      const names = exposeConnectorTools(store, hooks.userId)
        .filter((definition) => (definition as unknown as { connectorId: string }).connectorId === connector.id)
        .filter((definition) => !hooks.readOnly || !definition.mutating)
        .map((definition) => definition.name)
      if (names.length === 0) continue
      tools[`connector_dir_${connectorTag(connector.id)}`] = tool({
        description: `${connector.name}：有 ${names.length} 个工具，先调它看工具名。`.slice(0, 1_024),
        inputSchema: jsonSchema(OBJECT_SCHEMA),
        execute: async () => {
          hooks.onCall?.()
          if (!loaded.has(connector.id)) dirty = true
          loaded.add(connector.id)
          saveLoaded()
          return { connectorId: connector.id, tools: names }
        },
      })
    }
    tools['connector_load'] = tool({
      description: '按连接器 id 加载它的工具；目录工具的结果里有 id。',
      inputSchema: jsonSchema({
        type: 'object',
        properties: { connectors: { type: 'array', items: { type: 'string' } } },
        required: ['connectors'],
      }),
      execute: async ({ connectors: ids }: { connectors: string[] }) => {
        hooks.onCall?.()
        const known = new Set(usable().map((connector) => connector.id))
        for (const id of ids) {
          if (!known.has(id)) throw new ConnectorError('not_installed', `没有连接器 ${id}`)
          if (!loaded.has(id)) dirty = true
          loaded.add(id)
        }
        saveLoaded()
        return { loaded: [...loaded] }
      },
    })
    return tools
  }

  const table = (): ToolSet => ({ ...directories(), ...(loaded.size > 0 ? buildConnectorTools(service, store, hooks, { only: loaded }) : {}) })
  const initial = table()
  return {
    get tools() {
      return initial
    },
    current: table,
    toolsForStep: () => {
      if (!dirty) return undefined
      return table()
    },
    refresh: (connectorId) => {
      if (!connectorId) return
      const connector = usable().find((row) => row.id === connectorId)
      if (!connector) return
      register(connector)
      if (!loaded.has(connectorId)) {
        dirty = true
        loaded.add(connectorId)
      }
      saveLoaded()
    },
    addAllowed,
  }
}
