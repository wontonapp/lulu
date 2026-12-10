import { describe, expect, it } from 'vitest'

import { TOOLS, findTool } from '../src/tools.js'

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

  it('declares its required arguments', () => {
    const command = findTool('shell_run')!.parameters.find((parameter) => parameter.name === 'command')
    expect(command?.required).toBe(true)
    const url = findTool('web_fetch')!.parameters.find((parameter) => parameter.name === 'url')
    expect(url?.required).toBe(true)
    expect(url?.type).toBe('string')
  })

  it('declares the plan status values', () => {
    const status = findTool('plan_update')!.parameters.find((parameter) => parameter.name === 'status')
    expect(status?.type).toBe('string')
    expect(status?.enum).toEqual(['running', 'done', 'skipped'])
    const steps = findTool('plan_update')!.parameters.find((parameter) => parameter.name === 'steps')
    expect(steps?.type).toBe('array')
    expect(steps?.required).toBe(false)
  })
})
