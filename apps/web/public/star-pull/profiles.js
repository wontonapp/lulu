/** Everything before the shell opens is identical for every tier. */
export const PRE_OPEN = Object.freeze({
  cap: '#68c3ff',
  capShade: '#488ed6',
  capBottom: '#fffdf8',
  capBottomShade: '#ddd3c6',
  dimCol: '#1b335c',
  dim: 0.14,
  timeScale: 2.4,
  trayWait: 300,
  forwardMs: 900,
  rotation: 1.5,
})

export function preOpenProfile() {
  return PRE_OPEN
}

const OPEN = {
  1: { cap: '#68c3ff', capShade: '#488ed6', dimCol: '#1b335c', dim: 0.14 },
  3: { cap: '#b07aff', capShade: '#7844cc', dimCol: '#291452', dim: 0.34 },
  5: { cap: 'holo', capShade: '#a3aed6', dimCol: '#160a36', dim: 0.8 },
}

export function openProfile(tier) {
  return OPEN[tier]
}
