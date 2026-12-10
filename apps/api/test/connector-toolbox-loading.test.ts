import { describe, expect, it } from 'vitest'


describe('installing the first connector', () => {
  it('offers the new tool on the next step, legal and callable', async () => {
    const connectors: { id: string; name: string; tools: { name: string; description: string }[] }[] = []
    const store = { forUser: () => connectors, secret: () => ({ values: {} }) }
    const calls: string[] = []
    const service = { oauth: { getOwned: () => ({}) }, callTool: async (_u: string, _c: string, _t: string, tool: string) => { calls.push(tool); return { ok: true } } }
    const hooks = { taskId: 't1', userId: 'u1', emit: async () => undefined, signal: new AbortController().signal }
    const { buildConnectorToolbox } = await import('../src/connectors/agent-tools.js')
    const box = buildConnectorToolbox(service as never, store as never, hooks)
    expect(Object.keys(box.tools)).toEqual([])

    connectors.push({ id: 'c1', name: '邮件', tools: [{ name: 'mail.send', description: '发信' }] })
    box.refresh('c1')
    const step = box.toolsForStep()!
    const names = Object.keys(step)
    expect(names).toHaveLength(1)
    expect(names[0]).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
    await step[names[0]!]!.execute?.({}, { toolCallId: 'c1' } as never)
    expect(calls).toEqual(['mail.send'])
    expect(box.toolsForStep()).toBeUndefined()
  })
})
