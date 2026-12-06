import type { ToolDefinition, ToolParameter } from '@cellar/shared'

import type { ConnectorStore } from './store.js'
import type { ConnectorTool } from './types.js'

/** `connector:<short id>/<tool>`, kept inside what OpenAI accepts. */
export function agentToolName(connectorId: string, tool: string): string {
  const short = connectorId.replace(/-/g, '').slice(0, 8)
  const clean = tool.replace(/[^A-Za-z0-9_-]/g, '_')
  return `connector:${short}/${clean}`.slice(0, 64)
}

/**
 * Pure: a user's connectors become tool definitions. No secret is in here, so
 * the list is safe to put in a prompt and to log.
 */
export function exposeConnectorTools(store: ConnectorStore, userId: string): ToolDefinition[] {
  const out: ToolDefinition[] = []
  for (const connector of store.forUser(userId)) {
    for (const tool of parseTools(connector.tools)) {
      out.push({
        name: agentToolName(connector.id, tool.name),
        description: `${connector.name}：${tool.description}`.slice(0, 1_024),
        category: 'env',
        mutating: tool.readOnlyHint !== true && tool.readOnly !== true,
        // MCP tools carry their own JSON Schema; `parameters` only drives the
        // hand-written prompt copy, the client receives the schema separately.
        parameters: [] as readonly ToolParameter[],
        ...(tool.inputSchema ? { inputSchema: tool.inputSchema } : {}),
        ...({ connectorId: connector.id, remoteTool: tool.name } as object),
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
    for (const tool of parseTools(connector.tools)) {
      if (agentToolName(connector.id, tool.name) === name) return { connectorId: connector.id, remoteTool: tool.name }
    }
  }
  return undefined
}
