interface Timed {
  at?: string | null
  seq?: number | null
}

/** Oldest first; a just-sent round has no table timestamp yet. */
export function orderRounds<T extends Timed>(rounds: readonly T[]): T[] {
  return [...rounds].sort((a, b) => {
    if (a.at && b.at) {
      const byAt = a.at.localeCompare(b.at)
      if (byAt !== 0) return byAt
    } else if (a.at) return -1
    else if (b.at) return 1
    // No timestamp yet: the event seq still knows which one came later.
    const seqA = a.seq ?? Number.POSITIVE_INFINITY
    const seqB = b.seq ?? Number.POSITIVE_INFINITY
    if (seqA !== seqB) return seqA < seqB ? -1 : 1
    return 0
  })
}
