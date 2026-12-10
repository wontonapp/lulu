import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { PLACEHOLDER, repeatOr, score, selectSkills, type SkillLine } from '../src/skills/select.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const skills = JSON.parse(await readFile(path.join(here, 'fixtures/skills-50.json'), 'utf8')) as SkillLine[]
const set = JSON.parse(await readFile(path.join(here, 'fixtures/skills-30.json'), 'utf8')) as {
  positive: { q: string; accept: string[] }[]
  negative: { q: string; pure: boolean }[]
}

describe('skill selection', () => {
  it('lists the expected skill for every positive sentence', () => {
    for (const { q, accept } of set.positive) {
      const picked = selectSkills(skills, q).ids
      expect(picked.some((id) => accept.includes(id)), `${q} → ${picked.join(',')}`).toBe(true)
    }
  })

  it('lists nothing for pure chat and at most one neighbour for other tools', () => {
    for (const { q, pure } of set.negative) {
      const picked = selectSkills(skills, q).ids
      if (pure) expect(picked, q).toEqual([])
      else expect(picked.length, q).toBeLessThanOrEqual(1)
    }
  })

  it('does not fire keywords from a single letter', () => {
    const entries = [{ id: 'agent', line: '设计 agent', keywords: ['agent', 'AI'] }]
    expect(selectSkills(entries, '选 A').ids).toEqual([])
    expect(selectSkills(entries, '选 B 方案').ids).toEqual([])
  })

  it('never exceeds three full lines, 116 chars each, 360 total', () => {
    for (const { q } of set.positive) {
      const section = selectSkills(skills, q)
      for (const line of section.text.split('\n').slice(1)) {
        expect(line.length, line).toBeLessThanOrEqual(116)
        expect(line.endsWith('…') && line.length < 116, `半行：${line}`).toBe(false)
      }
      expect(section.text.length).toBeLessThanOrEqual(360)
      expect(section.ids.length).toBeLessThanOrEqual(3)
    }
  })

  it('keeps 50 installed within 1.5x of 5 installed', () => {
    for (const { q, accept } of set.positive) {
      const want = skills.find((entry) => accept.includes(entry.id))!
      const five = [want, ...skills.filter((entry) => entry.id !== want.id).slice(0, 4)]
      const small = selectSkills(five, q).text.length
      const full = selectSkills(skills, q).text.length
      expect((838 + full) / (838 + Math.max(small, 1)), q).toBeLessThanOrEqual(1.5)
    }
  })

  it('fits three maximum-length lines', () => {
    const line = `${'x'.repeat(114)}重复`
    const entries = ['a', 'b', 'c'].map((id) => ({ id, line }))
    const section = selectSkills(entries, `${'x'.repeat(114)} 重复`)
    expect(section.ids).toEqual(['a', 'b', 'c'])
    expect(section.text.length).toBeLessThanOrEqual(360)
  })

  it('points at skill_list exactly when hits outnumber the listed lines', () => {
    for (const { q } of set.positive) {
      const section = selectSkills(skills, q)
      const hits = skills.filter((entry) => score(entry, q) >= 2).length
      expect(section.pointer, q).toBe(hits > section.ids.length)
      expect(section.text.includes('skill_list')).toBe(section.pointer)
    }
  })

  it('keeps a 3-line section for three short hits without a pointer', () => {
    const three = [
      { id: 'a', line: '删掉表格里的重复行' },
      { id: 'bb', line: '重复行标出来，保留表格' },
      { id: 'ccc', line: '把重复行去掉再导出表格' },
    ]
    const section = selectSkills(three, '表格重复')
    expect(section.ids).toEqual(['a', 'bb', 'ccc'])
    expect(section.pointer).toBe(false)
    expect(section.text.split('\n').length).toBe(4)
  })

  it('repeats only an identical previous section, never a placeholder', () => {
    const section = selectSkills([{ id: 'a', line: '整理表格' }], '整理表格')
    expect(repeatOr(section, section.text)).toBe(PLACEHOLDER)
    expect(repeatOr(section, PLACEHOLDER)).toBe(section.text)
    expect(repeatOr(section, null)).toBe(section.text)
    expect(repeatOr(section, '## 本轮技能')).toBe(section.text)
  })

  it('drops a line that does not fit whole instead of truncating it', () => {
    const long = 'x'.repeat(116)
    const entries = ['a', 'b', 'c', 'd'].map((id) => ({ id, line: `表格重复行 ${long}` }))
    const section = selectSkills(entries, '表格重复行')
    expect(section.ids).toEqual(['a', 'b'])
    expect(section.pointer).toBe(true)
  })
})
