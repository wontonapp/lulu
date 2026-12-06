import { loadConfig } from './config.js'
import { DockerBox } from './docker.js'
import { Pool } from './pool.js'
import { buildServer } from './server.js'

// Both the host shell (L0) and the containers write the same trees; a 022
// umask would make either side's new directories unwritable for the other.
process.umask(0)

const config = loadConfig()
const docker = new DockerBox(config)
const pool = new Pool(config, docker)

if (!(await docker.ping())) {
  console.error('sandboxd: docker socket unreachable')
  process.exit(1)
}
const runtimes = await docker.runtimes()
for (const [name, present] of Object.entries(runtimes)) {
  if (!present) console.warn(`sandboxd: runtime ${name} is not registered`)
}
const app = buildServer({ config, docker, pool, mirage: true })
await app.listen({ host: config.host, port: config.port })
app.log.info({ port: config.port, image: config.image }, 'sandboxd ready')

// Docker's info/list calls are slow on a busy host; never hold the port for them.
void (async () => {
  await docker.ensureNetwork()
  if (config.sweep) await pool.sweep()
  await pool.warmUp()
})().catch((error: unknown) => app.log.warn({ error }, 'sandboxd background init failed'))

const shutdown = async (signal: string): Promise<void> => {
  app.log.info({ signal }, 'sandboxd shutting down')
  await Promise.race([
    Promise.allSettled([app.close(), pool.shutdown()]),
    new Promise((resolve) => setTimeout(resolve, 10_000)),
  ])
  process.exit(0)
}
process.on('SIGTERM', () => void shutdown('SIGTERM'))
process.on('SIGINT', () => void shutdown('SIGINT'))

process.on('unhandledRejection', (reason) => {
  app.log.error({ reason }, 'unhandled rejection')
})
