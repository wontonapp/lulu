export const PRE_OPEN: Readonly<Record<string, string | number>>
export function preOpenProfile(): Readonly<Record<string, string | number>>
export function openProfile(tier: 1 | 3 | 5): { cap: string; capShade: string; dimCol: string; dim: number }
