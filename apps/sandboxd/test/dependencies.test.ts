import { expect, it } from 'vitest'

import { sandboxRuntime } from './harness.ts'

// The Docker-driven files return early when the probe fails. In CI the probe
// must succeed or those files pass without running; locally Docker may be absent.
it.runIf(process.env.CI === 'true' || process.env.SANDBOX_REQUIRED === '1')(
  'docker, both runtimes and the sandbox image are present',
  async () => {
    expect(await sandboxRuntime()).toBe(true)
  },
  120_000,
)
