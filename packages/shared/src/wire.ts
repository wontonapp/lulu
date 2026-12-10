export interface ConnectorTool {
  name: string
  title?: string
  description: string
  /** Skill only: installed directory and path base. */
  dir?: string
  base?: string
  /** MCP input schema, passed through to the model. */
  inputSchema?: unknown
  /** Standard MCP annotation; absence means unknown. */
  readOnlyHint?: boolean
  /** The user or a builtin marked it safe for unattended checks. */
  readOnly?: boolean
  /** Kept for the connector API but not offered to the agent (a core tool has it). */
  agentHidden?: boolean
  /** Skill only: extra trigger words and the tools its body expects. */
  keywords?: string[]
  allowedTools?: string[]
}

export interface PreviewView {
  previewId: string
  name: string
  runtime: string
  permission: string
  domains: string[]
  tools: ConnectorTool[]
  version: string | null
  license: string
  docsUrl: string
  oauth: boolean
  unsupported?: string[]
}

export interface VariantResult {
  name: string
  weight: number
  exposed: number
  converters: number
  rate: number
  rateCi95: [number, number]
  lift: number | null
  ci95: [number, number]
  pValue: number
  winProbability: number
  guardrails: { key: string; value: number; ratio: number }[]
}
