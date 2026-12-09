import { describe, expect, it } from 'vitest'
import { TOOLS } from '@cellar/shared'

import { describeTool, runningSummary } from '../src/lib/tools'

describe('tool label fallback', () => {
  it('never shows an internal name for an unknown tool', () => {
    expect(describeTool('later.new_tool', {}).running).not.toContain('later.new_tool')
    expect(runningSummary('later.new_tool', {})).not.toContain('later.new_tool')
  })

  it('has a label for every registered tool', () => {
    for (const tool of TOOLS) {
      expect(describeTool(tool.name, {}).running).not.toBe(describeTool('nope.unknown', {}).running)
      expect(describeTool(tool.name, {}).done).not.toBe(describeTool('nope.unknown', {}).done)
    }
  })
})
