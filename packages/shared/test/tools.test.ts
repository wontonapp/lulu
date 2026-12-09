import { describe, expect, it } from 'vitest'

import { TOOLS, findTool, validateToolArgs } from '../src/tools.js'

describe('tool catalogue', () => {
  it('lists unique names and flags mutating tools', () => {
    const names = TOOLS.map((tool) => tool.name)
    expect(new Set(names).size).toBe(names.length)
    expect(findTool('file_write')?.mutating).toBe(true)
    expect(findTool('file_read')?.mutating).toBe(false)
    expect(findTool('plan_update')?.parameters.map((parameter) => parameter.name))
      .toEqual(['steps', 'stepId', 'status', 'detail'])
    expect(findTool('preview_new')?.mutating).toBe(true)
    expect(findTool('preview_update')?.mutating).toBe(true)
  })

  it('accepts a valid call', () => {
    const tool = findTool('shell_run')
    expect(tool).toBeDefined()
    expect(validateToolArgs(tool!, { command: 'ls' })).toEqual({ ok: true, errors: [] })
  })

  it('reports missing, unknown and mistyped arguments', () => {
    const tool = findTool('web_fetch')!
    const result = validateToolArgs(tool, { url: 7, extra: true })
    expect(result.ok).toBe(false)
    expect(result.errors).toEqual([
      'unknown argument "extra"',
      'argument "url" must be a string',
    ])
    expect(validateToolArgs(tool, {})).toMatchObject({ ok: false })
  })

  it('enforces enum values', () => {
    const tool = findTool('plan_update')!
    expect(validateToolArgs(tool, { stepId: 's1', status: 'paused' })).toMatchObject({
      ok: false,
      errors: ['argument "status" must be one of: running, done, skipped'],
    })
  })

  it('accepts an array argument for the plan', () => {
    const tool = findTool('plan_update')!
    expect(validateToolArgs(tool, { steps: ['a', 'b'] })).toEqual({ ok: true, errors: [] })
  })
})
