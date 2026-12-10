import { describe, expect, it } from 'vitest'

import { activityStep, groupSteps } from '../src/features/agents/status-steps'

const search = (id: string, site?: string) => activityStep({ id, kind: 'search', title: site ? `在查 ${site}` : '在查', target: site ? { kind: 'domain', value: site } : null })
const read = (id: string, name: string) => activityStep({ id, kind: 'file-read', title: `在看 ${name}`, target: { kind: 'file', name, path: name } })
const plan = (id: string) => activityStep({ id, kind: 'plan', title: '在更新计划', target: null })

describe('folding the status steps', () => {
  it('turns a run of the same sort into one line with a count', () => {
    const groups = groupSteps([plan('a'), search('b'), search('c'), search('d'), search('e')])
    expect(groups.map((group) => group.count)).toEqual([1, 4])
  })

  it('keeps what each step named, and nothing when none did', () => {
    const [named] = groupSteps([search('a', 'a.example'), search('b'), search('c', 'b.example')])
    expect(named!.count).toBe(3)
    expect(named!.details.map((detail) => detail.text)).toEqual(['a.example', 'b.example'])

    const [bare] = groupSteps([search('a'), search('b')])
    expect(bare!.details).toEqual([])
  })

  it('counts the same name in a row instead of repeating it', () => {
    const [group] = groupSteps([search('a', 'a.example'), search('b', 'a.example'), search('c', 'b.example')])
    expect(group!.details).toEqual([
      { text: 'a.example', count: 2 },
      { text: 'b.example', count: 1 },
    ])
  })

  it('does not fold across a different step', () => {
    const groups = groupSteps([search('a'), search('b'), read('c', 'notes.md'), search('d')])
    expect(groups.map((group) => group.count)).toEqual([2, 1, 1])
  })

  it('leaves a lone step in its own words and gives a run the shared ones', () => {
    const alone = groupSteps([read('a', 'notes.md')])[0]!
    const run = groupSteps([read('a', 'notes.md'), read('b', 'plan.md')])[0]!
    expect(alone.text).toBe(read('a', 'notes.md').text)
    expect(run.text).not.toBe(alone.text)
    expect(run.details.map((detail) => detail.text)).toEqual(['notes.md', 'plan.md'])
  })
})
