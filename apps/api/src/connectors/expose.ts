import { createHash } from 'node:crypto'

import type { ConnectorTool, ToolDefinition, ToolParameter } from '@cellar/shared'

import type { ConnectorStore } from './store.js'

export function connectorTag(connectorId: string): string {
  return createHash('sha256').update(connectorId).digest('hex').slice(0, 8)
}

/** Stable JSON: object keys sorted, arrays kept in their order. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value === null || typeof value !== 'object') return value
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const item = (value as Record<string, unknown>)[key]
    out[key] = key === 'required' && Array.isArray(item) && item.every((one) => typeof one === 'string') ? [...item].sort() : canonical(item)
  }
  return out
}

/** A connector tool as the agent sees it: the shared definition plus its binding. */
export interface AgentToolDefinition extends ToolDefinition {
  connectorId: string
  remoteTool: string
}

/** `connector_<tag>_<slug>_<hash>`: wire-legal, deterministic, <= 64 chars. */
export function agentToolName(connectorId: string, tool: string): string {
  const slug = tool.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 30)
  const hash = createHash('sha256').update(`${connectorId}\0${tool}`).digest('hex').slice(0, 10)
  return `connector_${connectorTag(connectorId)}_${slug}_${hash}`
}

/**
 * Pure: a user's connectors become tool definitions. No secret is in here, so
 * the list is safe to put in a prompt and to log.
 */
export function exposeConnectorTools(store: ConnectorStore, userId: string): AgentToolDefinition[] {
  const out: AgentToolDefinition[] = []
  for (const connector of store.forUser(userId)) {
    for (const tool of [...parseTools(connector.tools)].sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))) {
      if (tool.agentHidden) continue
      out.push({
        name: agentToolName(connector.id, tool.name),
        description: `${connector.name}：${tool.description}`.slice(0, 1_024),
        category: 'env',
        mutating: tool.readOnlyHint !== true && tool.readOnly !== true,
        // MCP tools carry their own JSON Schema; `parameters` only drives the
        // hand-written prompt copy, the client receives the schema separately.
        parameters: [] as readonly ToolParameter[],
        ...(tool.inputSchema ? { inputSchema: canonical(tool.inputSchema) } : {}),
        connectorId: connector.id,
        remoteTool: tool.name,
      })
    }
  }
  return out
}

export function parseTools(value: unknown): ConnectorTool[] {
  return Array.isArray(value) ? (value as ConnectorTool[]) : []
}

/** Only the owner's own turns may fire connectors (guests/外人不算). */
export function ownerTurn(actingUserId: string | undefined, taskOwnerId: string): boolean {
  return actingUserId !== undefined && actingUserId === taskOwnerId
}

export interface ConnectorBinding {
  connectorId: string
  remoteTool: string
}

export function binding(name: string, store: ConnectorStore, userId: string): ConnectorBinding | undefined {
  for (const connector of store.forUser(userId)) {
    for (const tool of [...parseTools(connector.tools)].sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))) {
      if (tool.agentHidden) continue
      if (agentToolName(connector.id, tool.name) === name) return { connectorId: connector.id, remoteTool: tool.name }
    }
  }
  return undefined
}
