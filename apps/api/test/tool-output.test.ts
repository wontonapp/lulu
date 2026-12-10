import { describe, expect, it } from 'vitest'

import { MAX_OUTPUT_BYTES, boundedText, capResult, foldOrInline, foldOutput } from '../src/tool-output.js'

const writes: { path: string; content: string }[] = []
const write = async (path: string, content: string): Promise<void> => {
  writes.push({ path, content })
}

const big = '字'.repeat(MAX_OUTPUT_BYTES)
const bytes = (value: unknown): number => Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value))

describe('big tool output', () => {
  it('keeps at most the prefix in the file and in the context, with a cut note at the end', async () => {
    writes.length = 0
    const result = await foldOutput(big, write, 'c1', 'shell_run')
    expect(result.value).toContain('.work/context/')
    expect(result.value).toMatch(/2 MB/)
    expect(Buffer.byteLength(result.value)).toBeLessThanOrEqual(MAX_OUTPUT_BYTES)
    const file = writes[0]!.content
    expect(Buffer.byteLength(file)).toBeLessThanOrEqual(MAX_OUTPUT_BYTES)
    expect(file.trimEnd().endsWith('后半段没有保存]')).toBe(true)
    expect(file).not.toContain('\uFFFD')
  })

  it('leaves a short result untouched and without the note', async () => {
    writes.length = 0
    const result = await foldOutput('hello', write, 'c2', 'file_read')
    expect(result.value).not.toMatch(/没有保存/)
    expect(writes[0]!.content).toContain('hello')
  })

  it('keeps real newlines for line-shaped objects', async () => {
    writes.length = 0
    const stdout = Array.from({ length: 2_000 }, (_, index) => `line ${index}`).join('\n')
    await foldOutput({ exitCode: 0, timedOut: false, stdout, stderr: '', executor: 'docker' }, write, 'c3', 'shell_run')
    expect(writes[0]!.content).toContain('line 0\nline 1\n')
    expect(writes[0]!.content).not.toContain('\\n')
  })

  it('cuts UTF-8 Chinese on a whole character at every byte offset', () => {
    for (const prefix of ['', 'a', 'ab']) {
      const value = Buffer.from(prefix + '中'.repeat(MAX_OUTPUT_BYTES), 'utf8')
      const out = boundedText(value)
      expect(out.truncated).toBe(true)
      expect(out.text).not.toContain('\uFFFD')
      expect(Buffer.byteLength(out.text)).toBeLessThanOrEqual(MAX_OUTPUT_BYTES)
    }
  })

  it('bounds structural JSON too, not only its picked fields', () => {
    const value = { message: 'ok', rows: Array.from({ length: 120_000 }, (_, index) => ({ index, text: 'x'.repeat(40) })) }
    const out = boundedText(value)
    expect(out.truncated).toBe(true)
    expect(Buffer.byteLength(out.text)).toBeLessThanOrEqual(MAX_OUTPUT_BYTES)
  })

  it.each([
    ['text with huge siblings', { text: 'ok', rows: Array.from({ length: 120_000 }, (_, index) => ({ index, text: 'x'.repeat(40) })) }],
    ['a long string', '行\n'.repeat(700_000)],
    ['a long byte array', new Uint8Array(MAX_OUTPUT_BYTES + 4_096).fill(0xff)],
    ['a string that looks truncated', `[已截断：原 9 字节]${'x'.repeat(MAX_OUTPUT_BYTES)}`],
  ])('caps %s to the ceiling', (_label, value) => {
    const capped = capResult(value)
    expect(bytes(capped)).toBeLessThanOrEqual(MAX_OUTPUT_BYTES)
    expect(String(typeof capped === 'string' ? capped : JSON.stringify(capped))).toContain('后半段没有保存')
  })

  it('explains a result JSON cannot serialize instead of throwing', () => {
    const cyclic: Record<string, unknown> = { ok: true }
    cyclic.self = cyclic
    expect(String(capResult({ ...cyclic, pad: 'x'.repeat(MAX_OUTPUT_BYTES) }))).toMatch(/无法转成文本/)
    expect(String(capResult({ big: 2n, pad: 'x'.repeat(MAX_OUTPUT_BYTES) }))).toMatch(/无法转成文本/)
  })

  it('keeps Date values through stringify', () => {
    const value = { at: new Date('2026-01-02T03:04:05.000Z'), rows: Array.from({ length: 120_000 }, (_, index) => index) }
    const capped = capResult(value)
    expect(JSON.stringify(capped)).toContain('2026-01-02T03:04:05.000Z')
    expect(bytes(capped)).toBeLessThanOrEqual(MAX_OUTPUT_BYTES)
  })

  it('wraps without splitting a surrogate pair', async () => {
    writes.length = 0
    const result = await foldOutput(`a${'😀'.repeat(4_000)}`, write, 'c5', 'shell_run')
    const content = writes[0]!.content
    expect(content.isWellFormed()).toBe(true)
    expect(Buffer.from(content, 'utf8').toString('utf8')).not.toContain('\uFFFD')
    expect(result.value.isWellFormed()).toBe(true)
  })

  it('keeps a small sibling array in the bounded text', () => {
    const rows = Array.from({ length: 150 }, (_, index) => ({ index, text: 'x'.repeat(40) }))
    const out = boundedText({ message: 'ok', rows })
    expect(out.text).toContain('"rows":[{"index":0')
    expect(out.text).toContain('"index":149')
  })

  it('falls back to bounded text when the shape cannot fit even at length 0', () => {
    const value = {
      text: 'a'.repeat(3_000_000),
      toJSON(this: { text?: string }): string {
        return 'text' in this ? 'z'.repeat(3_000_000) : 'ok'
      },
    }
    const capped = capResult(value)
    expect(bytes(capped)).toBeLessThanOrEqual(MAX_OUTPUT_BYTES)
    expect(String(typeof capped === 'string' ? capped : JSON.stringify(capped))).toContain('后半段没有保存')
  })

  it('notes a byte array that grew past the limit while decoding', () => {
    const value = new Uint8Array(1_000_000).fill(0xff)
    const out = boundedText(value)
    expect(out.truncated).toBe(true)
    expect(Buffer.byteLength(out.text)).toBeLessThanOrEqual(MAX_OUTPUT_BYTES)
    const capped = String(capResult(value))
    expect(capped).toContain('后半段没有保存')
    expect(Buffer.byteLength(capped)).toBeLessThanOrEqual(MAX_OUTPUT_BYTES)
  })

  it('still bounds the fallback when the disk write fails', async () => {
    const failing = async (): Promise<void> => {
      throw new Error('disk')
    }
    const result = await foldOrInline(big, failing, 'c4', 'shell_run')
    expect(Buffer.byteLength(result)).toBeLessThanOrEqual(MAX_OUTPUT_BYTES)
    expect(result).toContain('未能写入 .work/context')
  })
})
