export function resultCopy(isNew: boolean): { isNew: boolean; line: string }
export function againState(canPay: boolean, price: number): { disabled: boolean; label: string }
export function starFlicker(rng: () => number, length?: number): number[]
export function ownedBefore(owned: number, isNew: boolean): number
export function starPress(rng?: () => number): number
export function createFlicker(paint: (n: number) => void, options?: { rng?: () => number; minMs?: number; maxMs?: number; now?: () => number; onSettle?: () => void }): { settle(): Promise<void>; stop(): void }
