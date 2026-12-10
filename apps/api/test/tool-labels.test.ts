import { describe, expect, it } from 'vitest'
import { TOOLS, toolText } from '@cellar/shared'

import { classify } from '../src/agent-steps/service.js'
import { executorNames } from '../src/tools.js'
import { HISTORY_TOOL_NAMES } from '../src/history/tools.js'

const unknown = toolText('not.a.tool')

describe('tool labels', () => {
  it('gives every registered tool its own Chinese wording', () => {
    const names = [...TOOLS.map((tool) => tool.name), ...executorNames(), ...HISTORY_TOOL_NAMES, 'connector_load', 'connector_dir_one']
    for (const name of names) {
      const text = toolText(name)
      expect(text.running, name).not.toBe(unknown.running)
      expect(text.done, name).not.toBe(unknown.done)
      expect(text.running, name).not.toBe('')
      expect(text.done, name).not.toBe('')
      expect(text.running, name).not.toMatch(/[a-z]+[._][a-z]/i)
      expect(text.done, name).not.toMatch(/[a-z]+[._][a-z]/i)
    }
  })

  it('falls back to generic wording without the internal name', () => {
    expect(classify('new.unknown_tool').title).toBe(unknown.running)
    expect(classify('new.unknown_tool').title).not.toContain('new.unknown_tool')
    expect(toolText('toString').running).toBe(unknown.running)
  })
})
