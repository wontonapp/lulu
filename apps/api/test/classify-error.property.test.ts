import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { classifyError } from '../src/agent.js'
import { ExecUnavailable } from '../src/exec.js'
import { ModelError } from '../src/models/types.js'
import { ToolError } from '../src/tools.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100

describe('turn error classification', () => {
  it('explicit categories win', () => {
    expect(classifyError(new ToolError('quota_exceeded', 'x'))).toBe('quota_exceeded')
    expect(classifyError(new ModelError('key_invalid', 'x'))).toBe('key_invalid')
    expect(classifyError(new ExecUnavailable('no sandbox'))).toBe('sandbox_unavailable')
  })

  it('context and timeout words map to their own categories', () => {
    for (const message of ['context_length_exceeded', 'maximum context window', 'the prompt is too long']) {
      expect(classifyError(new Error(message))).toBe('context_overflow')
    }
    for (const message of ['timed out', 'operation timeout']) expect(classifyError(new Error(message))).toBe('tool_timeout')
  })

  it('is total and only returns known categories for arbitrary errors', () => {
    const known = [
      'model_unavailable', 'sandbox_unavailable', 'upstream_unavailable', 'upstream_timeout', 'key_invalid',
      'model_not_found', 'rate_limited', 'connect_failed', 'upstream_error', 'tool_failed', 'tool_timeout',
      'quota_exceeded', 'invalid_input', 'preview_not_published', 'target_unreachable', 'blocked_address',
      'step_limit', 'context_overflow',
    ]
    fc.assert(
      fc.property(fc.string({ maxLength: 80 }), fc.option(fc.integer({ min: 100, max: 599 }), { nil: undefined }), (message, status) => {
        const error = status === undefined ? new Error(message) : Object.assign(new Error(message), { status })
        expect(known).toContain(classifyError(error))
        expect(classifyError(error)).toBe(classifyError(error))
        expect(classifyError(message)).toContain('')
      }),
      { numRuns: RUNS },
    )
  })

  it('never throws on odd inputs', () => {
    for (const value of [null, undefined, 0, {}, [], Symbol('x'), () => undefined]) expect(typeof classifyError(value)).toBe('string')
  })
})
