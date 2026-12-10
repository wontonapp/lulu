/**
 * A picture's own colours, 16 px wide, kept on the device after it loads. The
 * next cold open paints this smudge at once and the real picture fades in over
 * it, so nothing drawn stands in for a picture that exists. It is a cache of
 * what was already shown: losing it only costs the smudge.
 */
const STORE = 'lulu.image-blur.v1'
const SIDE = 16
const KEEP = 240

const loaded = new Set<string>()
let blurs: Map<string, string> | null = null

function read(): Map<string, string> {
  if (blurs) return blurs
  blurs = new Map()
  try {
    const raw = window.localStorage.getItem(STORE)
    if (raw) for (const [src, data] of JSON.parse(raw) as [string, string][]) blurs.set(src, data)
  } catch {
    // Private mode or a full store: this session simply starts without smudges.
  }
  return blurs
}

/**
 * Only plain same-site addresses are kept. A query may carry a signed token,
 * and `blob:` and `data:` addresses do not outlive the page.
 */
function keepable(src: string): boolean {
  return !/^(blob|data):/.test(src) && !src.includes('?')
}

/** This picture already painted in this session: show it without a fade. */
export function wasLoaded(src: string): boolean {
  return loaded.has(src)
}

export function blurFor(src: string): string | null {
  return read().get(src) ?? null
}

export function rememberImage(src: string, image: HTMLImageElement): void {
  // Once a session is enough to follow a picture that changed behind the same
  // address, and it moves the ones in use to the fresh end of the list.
  const first = !loaded.has(src)
  loaded.add(src)
  if (!first || !keepable(src) || image.naturalWidth === 0) return
  try {
    const canvas = document.createElement('canvas')
    canvas.width = SIDE
    canvas.height = SIDE
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    // Cover, like the frame does, so the smudge sits where the picture will.
    const side = Math.min(image.naturalWidth, image.naturalHeight)
    ctx.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, SIDE, SIDE)
    const all = read()
    all.delete(src)
    all.set(src, canvas.toDataURL('image/webp', 0.5))
    while (all.size > KEEP) all.delete(all.keys().next().value!)
    window.localStorage.setItem(STORE, JSON.stringify([...all]))
  } catch {
    // A cross-origin picture taints the canvas and a full store refuses the
    // write; either way the picture itself is already on screen.
  }
}

/** Another account must not see what this one looked at. */
export function forgetImages(): void {
  loaded.clear()
  blurs = null
  try {
    window.localStorage.removeItem(STORE)
  } catch {
    // Nothing was stored where storage is unavailable.
  }
}
