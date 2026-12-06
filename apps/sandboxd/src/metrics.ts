import type { StatsResponse } from '@atelier/sandbox'

const escape = (value: string): string => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')

/** Prometheus text exposition of the real numbers the daemon already holds. */
export function prometheus(stats: StatsResponse, version: string): string {
  const lines: string[] = []
  const add = (name: string, help: string, type: string, rows: string[]): void => {
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`, ...rows)
  }
  add('atelier_host_memory_total_bytes', 'Host memory total.', 'gauge', [`atelier_host_memory_total_bytes ${stats.host.memTotalBytes}`])
  add('atelier_host_memory_available_bytes', 'Host MemAvailable.', 'gauge', [
    `atelier_host_memory_available_bytes ${stats.host.memAvailableBytes}`,
  ])
  add('atelier_host_load1', 'Host 1-minute load average.', 'gauge', [`atelier_host_load1 ${stats.host.load1}`])
  add('atelier_host_cpus', 'Host CPU count.', 'gauge', [`atelier_host_cpus ${stats.host.cpus}`])
  add('atelier_pool_queue', 'Acquires waiting for capacity.', 'gauge', [`atelier_pool_queue ${stats.pool.queue}`])
  add('atelier_pool_warm', 'Idle warm containers by tier.', 'gauge', [
    `atelier_pool_warm{tier="L1"} ${stats.pool.warm.L1}`,
    `atelier_pool_warm{tier="L2"} ${stats.pool.warm.L2}`,
  ])
  add('atelier_pool_used_sandboxes', 'Containers this daemon runs.', 'gauge', [
    `atelier_pool_used_sandboxes ${stats.pool.used.sandboxes}`,
  ])
  add('atelier_pool_used_cpu', 'CPU cores reserved by running containers.', 'gauge', [
    `atelier_pool_used_cpu ${stats.pool.used.cpu}`,
  ])
  add('atelier_pool_used_memory_mb', 'Memory reserved by running containers.', 'gauge', [
    `atelier_pool_used_memory_mb ${stats.pool.used.memoryMb}`,
  ])
  add('atelier_sandbox_cpu_percent', 'Live CPU use per sandbox.', 'gauge', [])
  add('atelier_sandbox_memory_bytes', 'Live memory use per sandbox.', 'gauge', [])
  add('atelier_sandbox_age_seconds', 'Age per sandbox.', 'gauge', [])
  add('atelier_sandbox_idle_seconds', 'Idle time per sandbox.', 'gauge', [])
  add('atelier_sandbox_info', 'One series per sandbox.', 'gauge', [])
  for (const sandbox of stats.sandboxes) {
    const labels = `sandbox="${escape(sandbox.sandboxId)}",task="${escape(sandbox.taskId)}",user="${escape(sandbox.userId)}",tier="${sandbox.tier}",state="${sandbox.state}"`
    lines.push(
      `atelier_sandbox_cpu_percent{${labels}} ${sandbox.cpuPercent}`,
      `atelier_sandbox_memory_bytes{${labels}} ${sandbox.memoryBytes}`,
      `atelier_sandbox_age_seconds{${labels}} ${Math.floor(sandbox.ageMs / 1000)}`,
      `atelier_sandbox_idle_seconds{${labels}} ${Math.floor(sandbox.idleMs / 1000)}`,
      `atelier_sandbox_info{${labels},paused="${sandbox.paused}"} 1`,
    )
  }
  lines.push(`# HELP atelier_daemon_info Daemon build info.`, `# TYPE atelier_daemon_info gauge`, `atelier_daemon_info{version="${escape(version)}"} 1`)
  return `${lines.join('\n')}\n`
}
