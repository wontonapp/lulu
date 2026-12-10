const SAFE = '#8fa3b8'

/**
 * Orange is reserved for "working right now". A machine's theme colour is data
 * and may land there, so anything in the orange band is shown in a calm blue-grey.
 */
export function displayTone(color: string): string {
  const hex = /^#?([0-9a-f]{6})$/i.exec(color.trim())?.[1]
  if (!hex) return SAFE
  const [r, g, b] = [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255) as [number, number, number]
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const spread = max - min
  if (spread === 0) return color
  const light = (max + min) / 2
  const saturation = spread / (1 - Math.abs(2 * light - 1))
  const hue = 60 * (max === r ? ((g - b) / spread + 6) % 6 : max === g ? (b - r) / spread + 2 : (r - g) / spread + 4)
  return hue >= 15 && hue <= 45 && saturation > 0.25 ? SAFE : color
}
