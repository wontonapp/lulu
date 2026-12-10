/**
 * The body of a chat message. The client id makes a retry after a lost answer
 * land once; `typing` is the composer state the burst window reads.
 */
export function chatBody(text: string, clientId: string, typing: boolean | undefined, attachments: string[]): Record<string, unknown> {
  return {
    text,
    ...(attachments.length ? { attachments } : {}),
    clientId,
    ...(typing === undefined ? {} : { typing }),
  }
}
