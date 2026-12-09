import { describe, expect, it } from 'vitest'

import { glossarySection, lockGlossary, parseGlossary, scanGlossary } from '../src/voice/glossary.js'

describe('the glossary matcher', () => {
  const empty = parseGlossary('')

  it('has no internal code name in the built-in words', () => {
    expect(empty.map((entry) => entry.word)).not.toContain('atelier')
  })

  it('leaves a two-syllable look-alike alone and offers it as a candidate', () => {
    const result = scanGlossary('陆陆续续把活干完', empty)
    expect(result.text).toBe('陆陆续续把活干完')
    expect(result.candidates).toContainEqual({ heard: '陆陆', word: '噜噜' })
  })

  it('offers a near sounding repeated word but not a whole different one', () => {
    expect(scanGlossary('奴奴先别上线', empty).candidates).toContainEqual({ heard: '奴奴', word: '噜噜' })
    expect(scanGlossary('努力一点', empty).candidates.some((row) => row.word === '噜噜')).toBe(false)
    expect(scanGlossary('例如这样', empty).candidates.some((row) => row.word === '噜噜')).toBe(false)
  })

  it('still replaces a spelling the person listed', () => {
    const entries = parseGlossary('噜噜 = 路路 露露')
    expect(scanGlossary('露露这个功能先别上线', entries).text).toBe('噜噜这个功能先别上线')
  })

  it('replaces a three-character exact homophone', () => {
    const entries = parseGlossary('张明远')
    expect(scanGlossary('让张明园跟进一下', entries).text).toBe('让张明远跟进一下')
  })

  it('never turns a normal character into an English word and keeps the text intact', () => {
    const entries = parseGlossary('ping\n噜噜')
    const result = scanGlossary('平一下再看，路路说可以', entries)
    expect(result.text).toBe('平一下再看，路路说可以')
    expect(result.candidates).toContainEqual({ heard: '路路', word: '噜噜' })
  })

  it('rewrites a Chinese alias of an English word', () => {
    const entries = parseGlossary('Kubernetes = 库伯内蒂斯')
    expect(scanGlossary('先部署库伯内蒂斯再说', entries).text).toBe('先部署Kubernetes再说')
  })

  it('matches a short English alias only as a whole word', () => {
    const entries = parseGlossary('DeepSeek = ds')
    expect(scanGlossary('upgrade fields with ds', entries).text).toBe('upgrade fields with DeepSeek')
    expect(lockGlossary('upgrade fields with ds', entries)).toBe('upgrade fields with DeepSeek')
  })

  it('locks a mixed word regardless of its trailing letter', () => {
    const entries = parseGlossary('Q3复盘')
    expect(lockGlossary('q3复盘要提前', entries)).toBe('Q3复盘要提前')
  })

  it('keeps a Chinese alias out of the middle of an English word', () => {
    const entries = parseGlossary('人工智能 = ai')
    expect(lockGlossary('wait for ai', entries)).toBe('wait for 人工智能')
  })

  it('keeps a one-character word out of pinyin matching', () => {
    const entries = parseGlossary('陆')
    expect(scanGlossary('走路路过', entries).text).toBe('走路路过')
  })

  it('locks explicit variants and three-character homophones after the model', () => {
    const entries = parseGlossary('噜噜 = 路路\n张明远')
    expect(lockGlossary('路路和张明园都到了', entries)).toBe('噜噜和张明远都到了')
  })

  it('does not lock a two-character homophone the model left alone', () => {
    const entries = parseGlossary('噜噜')
    expect(lockGlossary('陆陆续续', entries)).toBe('陆陆续续')
  })

  it('locks an English word on word boundaries and keeps its spelling', () => {
    const entries = parseGlossary('DeepSeek')
    expect(lockGlossary('deepseek 和 deepseek-api 都行，DeepSeeking 不动', entries)).toBe('DeepSeek 和 DeepSeek-api 都行，DeepSeeking 不动')
  })

  it('puts a personal word without aliases into the prompt data', () => {
    const entries = parseGlossary('张明远\nKubernetes')
    const section = glossarySection(entries, [])
    expect(section).toContain('张明远')
    expect(section).toContain('Kubernetes')
  })
})
