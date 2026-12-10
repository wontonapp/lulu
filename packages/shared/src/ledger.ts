/** Sorted-key JSON: the exact bytes the ledger hashes and signs. */
export function canonicalJson(event: Record<string, unknown>): string {
  const sorted: Record<string, unknown> = {}
  for (const key of Object.keys(event).sort()) sorted[key] = event[key]
  return JSON.stringify(sorted)
}
