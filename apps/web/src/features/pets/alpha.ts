/**
 * Transparent clips ship as WebM (Chromium/Android) and HEVC .mov (Safari,
 * iOS). Safari is the only engine here whose HEVC decoder keeps alpha; probing
 * the codec keeps other AppleWebKit shells on WebM when they cannot.
 */
export interface AlphaSources {
  webm: string
  hevc?: string
}

let preferred: 'webm' | 'hevc' | undefined

function apple(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent
  if (/iPad|iPhone|iPod/.test(ua)) return true
  if (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) return true
  return /Safari\//.test(ua) && !/Chrome|Chromium|Edg|OPR|Android/.test(ua)
}

export function alphaFormat(): 'webm' | 'hevc' {
  preferred ??= (() => {
    if (!apple() || typeof document === 'undefined') return 'webm'
    const probe = document.createElement('video')
    return probe.canPlayType('video/mp4; codecs="hvc1"') === '' ? 'webm' : 'hevc'
  })()
  return preferred
}

/**
 * The transparent rendition this browser can actually use, or null when the
 * clip has none or Safari is still missing the HEVC file. Null means the
 * caller must fall back to the opaque clip and its plate.
 */
export function alphaUrl(clip: { alpha?: AlphaSources | null }): string | null {
  if (!clip.alpha?.webm) return null
  if (alphaFormat() !== 'hevc') return clip.alpha.webm
  return clip.alpha.hevc ?? null
}
