import { describe, expect, it } from 'vitest'

import { cleanPolished, streamClean } from '../src/voice/polish.js'

const options = { scene: 'main_chat' as const, entries: [], allowList: false }

describe('internal tags with a random suffix', () => {
  it('strips a whole transcript wrapper while streaming', () => {
    expect(streamClean('<transcript_a1b2c3d4>明天下午见</transcript_a1b2c3d4>')).toBe('明天下午见')
  })

  it('accepts the cleaned text inside a transcript wrapper', () => {
    expect(cleanPolished('<transcript_a1b2c3d4>明天下午见</transcript_a1b2c3d4>', '明天下午见', options)).toBe('明天下午见')
  })

  it('refuses a leaked glossary wrapper', () => {
    expect(cleanPolished('<glossary_deadbeef>{"词表":[]}</glossary_deadbeef>明天下午见', '明天下午见', options)).toBeNull()
  })

  it('keeps the thinking body out until the closing tag arrives', () => {
    expect(streamClean('<thinking>思考中')).toBe('')
    expect(streamClean('<thinking>思考中</thinking>明天下午见')).toBe('明天下午见')
  })
})

describe('opening words', () => {
  it('accepts a sentence the speaker really opened with 好的', () => {
    expect(cleanPolished('好的，明天下午三点见', '嗯，好的，明天下午三点见', options)).not.toBeNull()
  })

  it('refuses a polite opener the speaker never said', () => {
    expect(cleanPolished('好的：明天下午三点见。', '明天下午三点见', options)).toBeNull()
  })
})

describe('digit-heavy sentences', () => {
  it('accepts spoken digits rewritten as Arabic numbers', () => {
    expect(cleanPolished('2026年1月15日下午3:30', '二零二六年一月十五号下午三点半', options)).not.toBeNull()
  })
})
