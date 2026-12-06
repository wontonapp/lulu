import { describe, expect, it } from 'vitest'

import { prometheus } from '../src/metrics.ts'

const stats = {
  host: { memTotalBytes: 8, memAvailableBytes: 4, load1: 0.5, load5: 0.25, cpus: 2 },
  pool: {
    warm: { L0: 0, L1: 1, L2: 0 },
    queue: 2,
    limits: { maxSandboxes: 12, maxTotalCpu: 16, maxTotalMemoryMb: 32768 },
    used: { sandboxes: 1, cpu: 1, memoryMb: 1024 },
  },
  sandboxes: [
    {
      sandboxId: 'sbx-1',
      taskId: 't-1',
      userId: 'u"1',
      tier: 'L1' as const,
      state: 'ready',
      cpu: 1,
      memoryMb: 1024,
      cpuPercent: 12.5,
      memoryBytes: 4096,
      ageMs: 5_000,
      idleMs: 1_000,
      paused: false,
    },
  ],
}

describe('prometheus exposition', () => {
  it('renders host, pool and per-sandbox series with escaped labels', () => {
    const text = prometheus(stats, '9.9.9')
    expect(text).toContain('atelier_host_memory_available_bytes 4')
    expect(text).toContain('atelier_pool_warm{tier="L1"} 1')
    expect(text).toContain('atelier_pool_used_memory_mb 1024')
    expect(text).toContain('user="u\\"1"')
    expect(text).toContain('atelier_sandbox_cpu_percent{')
    expect(text).toContain('atelier_sandbox_age_seconds{')
    expect(text).toContain('atelier_daemon_info{version="9.9.9"} 1')
  })
})
