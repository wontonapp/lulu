/** Contract-stage placeholders; later tickets replace these executors. */
export async function pendingCobuildTool(): Promise<unknown> {
  return { pending: 'cobuild' }
}
