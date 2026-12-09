// Unread tint: stable pastel per author. Eight buckets keep group members
// apart without turning the chat into a color wheel.

const BUCKETS = 8

/** Token suffix `1`..`8` for a group member; the same id always gets the same one. */
export function tintHue(id: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < id.length; index += 1) {
    hash ^= id.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  // FNV alone leaves sequential ids in the same bucket; murmur's finalizer
  // spreads the top bits back down.
  hash ^= hash >>> 16
  hash = Math.imul(hash, 0x85ebca6b)
  hash ^= hash >>> 13
  hash = Math.imul(hash, 0xc2b2ae35)
  hash ^= hash >>> 16
  return String(((hash >>> 0) % BUCKETS) + 1)
}

const FIZZ_EVERY = 6

/**
 * About one bubble in six carries the denser bubble sheet. Seeded by the
 * message seq so it survives re-renders; the key covers messages without one.
 */
export function tintFizz(seed: number | string): boolean {
  const text = String(seed)
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  hash ^= hash >>> 15
  return (hash >>> 0) % FIZZ_EVERY === 0
}

/** Attributes the tint module reads off a candidate bubble. */
export function tintProps(key: string, seq: number | undefined, hue: string): Record<string, string | number> {
  return { 'data-tint-key': key, ...(typeof seq === 'number' ? { 'data-tint-seq': seq } : {}), 'data-tint-hue': hue }
}
