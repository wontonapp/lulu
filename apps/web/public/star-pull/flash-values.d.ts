export interface FlashValues {
  dimCol: string
  dim: number
  cap: string
  capShade: string
  timeScale: number
}
export function flashValues(tier: 1 | 3 | 5): FlashValues
