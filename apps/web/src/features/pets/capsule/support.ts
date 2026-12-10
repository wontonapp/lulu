let cached: boolean | null = null

/**
 * The ink pass draws into half-float targets, so WebGL2 alone is not enough.
 * Kept apart from the page so asking costs nothing and never loads three.
 */
export function resetCapsuleSupport(): void { cached = null }

export function canRenderCapsule(): boolean {
  if (cached !== null) return cached
  cached = false
  if (typeof WebGL2RenderingContext === 'undefined') return cached
  try {
    const gl = document.createElement('canvas').getContext('webgl2')
    if (gl) {
      cached = gl.getExtension('EXT_color_buffer_float') !== null || gl.getExtension('EXT_color_buffer_half_float') !== null
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    }
  } catch {
    cached = false
  }
  return cached
}
