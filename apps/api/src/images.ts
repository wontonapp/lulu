/** Attachments that would be sent inline: pictures and (scanned) PDFs. */
const MEDIA = /\.(png|jpe?g|webp|gif|heic|pdf)$/i

export function mediaCount(row: { attachments: string }): number {
  try {
    const files = JSON.parse(row.attachments) as unknown
    return Array.isArray(files) ? files.filter((file) => typeof file === 'string' && MEDIA.test(file)).length : 0
  } catch {
    return 0
  }
}

/**
 * Cut seq that keeps at most eight inline media messages after it. Walks from
 * the newest message down, so the newest picture always stays inline; the cut
 * lands before the round of the first message that would overflow.
 */
export function degradeCut(rows: { id: string; seq: number; round_id: string | null; attachments: string; role: string }[], threshold: number): number {
  const inline = rows.filter((row) => row.role === 'user' && row.seq > threshold && mediaCount(row) > 0)
  if (inline.reduce((sum, row) => sum + mediaCount(row), 0) <= 8) return threshold
  let kept = 0
  for (let index = inline.length - 1; index >= 0; index -= 1) {
    const count = mediaCount(inline[index]!)
    if (kept + count <= 8) {
      kept += count
      continue
    }
    if (index === inline.length - 1) {
      // The newest message alone is over the cap: keep it, degrade every older one.
      const previous = inline[index - 1]
      if (!previous) return threshold
      const round = previous.round_id
      const last = round === null ? undefined : rows.filter((row) => row.round_id === round).at(-1)
      return last?.seq ?? previous.seq
    }
    const round = inline[index]!.round_id
    const last = round === null ? undefined : rows.filter((row) => row.round_id === round).at(-1)
    return last?.seq ?? inline[index]!.seq
  }
  return threshold
}
