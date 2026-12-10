export const RECORD: string
export type Verdict = { ok: true; version: number; fingerprint: string } | { ok: false; message: string }
export function statements(dir?: string): string[]
export function fingerprint(dir?: string): string
export function version(): number
export function compare(record: Record<string, string>, current: number, actual: string): Verdict
export type RecordVerdict = { ok: true } | { ok: false; message: string }
export function compareRecords(base: Record<string, string>, next: Record<string, string>): RecordVerdict
export function verify(): Verdict
