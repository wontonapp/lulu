import { openProfile } from './profiles.js'

/** Every tier-owned value, returned together so the switch happens in one step. */
export function flashValues(tier) {
  const opened = openProfile(tier)
  return { dimCol: opened.dimCol, dim: opened.dim, cap: opened.cap, capShade: opened.capShade, timeScale: tier === 5 ? 1 : 2.4 }
}
