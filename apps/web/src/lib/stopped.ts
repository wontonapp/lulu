import type { PlanStep } from '@cellar/shared'

/**
 * Steps left over when the run itself stopped. A normally completed turn may
 * have unticked steps the Agent already did, so `done` does not ask again;
 * only a failure, a stall or a manual stop keeps the carry-on strip.
 */
export function stoppedSteps(status: string | null, plan: readonly PlanStep[]): number {
  if (!status || !['failed', 'interrupted', 'cancelled'].includes(status)) return 0
  return plan.filter((step) => step.status === 'pending' || step.status === 'running').length
}
