/** One current safety or restart line over a conversation. */
export interface StatusNote {
  agentId: string
  kind: string
  text: string
  detail: string | null
  updatedAt: number
  expiresAt: number | null
}
