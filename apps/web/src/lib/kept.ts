// Things held in memory for the life of a sign-in (where a reader was in a
// conversation, pictures already seen, a stream's events). Each holder
// registers how to drop its own, so the sign-out path does not have to import
// the features that hold them.
const drops = new Set<() => void>()
let epoch = 0

export function dropOnSignOut(drop: () => void): void {
  drops.add(drop)
}

/** Signing out must not hand one account's leftovers to the next. */
export function dropKept(): void {
  epoch += 1
  for (const drop of drops) drop()
}

/**
 * Which sign-in this is, counted in drops. Work that began under one and ends
 * under another (a picture still downloading, a page unmounting on sign-out)
 * compares the two and keeps nothing.
 */
export function keptEpoch(): number {
  return epoch
}
