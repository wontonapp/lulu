import type { PlanStep } from '@cellar/shared'
import { describe, expect, it } from 'vitest'

import { stoppedSteps } from '../src/lib/stopped'

const plan = (...statuses: PlanStep['status'][]): PlanStep[] =>
  statuses.map((status, index) => ({ id: `s${index}`, title: `第 ${index + 1} 步`, status }))

describe('stopped steps', () => {
  it('does not ask again after a normal completion, even with unticked steps', () => {
    expect(stoppedSteps('done', plan('done', 'pending', 'running'))).toBe(0)
  })

  it('keeps counting when the run used up its steps', () => {
    expect(stoppedSteps('failed', plan('done', 'pending', 'running'))).toBe(2)
  })

  it('keeps counting after a manual stop', () => {
    expect(stoppedSteps('cancelled', plan('done', 'pending'))).toBe(1)
  })

  it('shows nothing when the plan has no steps left', () => {
    expect(stoppedSteps('failed', plan('done', 'skipped'))).toBe(0)
  })
})
