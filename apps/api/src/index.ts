import { mkdirSync } from 'node:fs'

import { buildApp } from './app.js'
import { loadConfig } from './config.js'
import { localNetsAllowed } from './webhook.js'

const config = loadConfig()
for (const dir of [config.dataDir, config.storageRoot, config.artifactsDir]) mkdirSync(dir, { recursive: true, mode: 0o777 })

const { app, announceRestart, db, tasks, scheduler, notifier, exec, genScheduler, heartbeat, wechat, deliveryWorker, channels } = await buildApp({ config })
app.log.info({ reasoning: config.modelReasoning }, 'model reasoning')

const localNets = localNetsAllowed(config.webhookAllowedNets)
if (localNets.length > 0) {
  app.log.warn(
    { nets: localNets },
    '[webhook] WARNING: WEBHOOK_ALLOWED_NETS opens loopback/private targets; user webhooks can reach services on this box',
  )
}
const fetchNets = localNetsAllowed(config.fetchAllowedNets)
if (fetchNets.length > 0) {
  app.log.warn(
    { nets: fetchNets },
    '[fetch] WARNING: FETCH_ALLOWED_NETS lets web_fetch reach these networks and hand the body to the model',
  )
}

if (!config.execLocalFallback) {
  const deadline = Date.now() + 90_000
  let warned = false
  while ((await exec.probe()) !== 'sandboxd' && Date.now() < deadline) {
    if (!warned) app.log.warn('sandboxd is not up yet; holding queued work')
    warned = true
    const { promise, resolve } = Promise.withResolvers<void>()
    setTimeout(resolve, 3_000)
    await promise
  }
}

let interrupted = 0
for (let attempt = 0; attempt < 20; attempt += 1) {
  try {
    interrupted = tasks.recover((task) => {
      const run = db.scheduleRunForTask(task.id)
      const schedule = run ? db.schedule(run.schedule_id) : undefined
      if (schedule) tasks.onSettled(task.id, (settled) => notifier.notifyScheduledTask(settled, schedule.id, schedule.title))
    })
    break
  } catch (error) {
    if (attempt === 19) throw error
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

tasks.watchStaleAsks()

if (interrupted > 0) app.log.warn({ interrupted }, 'recovered tasks cut off by the previous shutdown')

let stopping = false
async function shutdown(signal: string): Promise<void> {
  if (stopping) {
    tasks.forceStopForShutdown()
    return
  }
  stopping = true
  scheduler.stop()
  heartbeat.stop()
  void wechat.stop().catch(() => undefined)
  tasks.beginDrain()
  const timeoutSec = Math.round(config.drainTimeoutMs / 1_000)
  app.log.info({ signal, timeoutSec }, 'draining; no new tasks will start')
  const deadline = Date.now() + config.drainTimeoutMs
  let nextLog = Date.now() + 30_000
  while (tasks.active > 0) {
    if (Date.now() >= deadline) break
    if (Date.now() >= nextLog) {
      app.log.info({ running: tasks.active }, `还在等 ${tasks.active} 个任务`)
      nextLog += 30_000
    }
    const { promise, resolve } = Promise.withResolvers<void>()
    setTimeout(resolve, 500)
    await promise
  }
  if (tasks.active > 0) {
    app.log.warn({ running: tasks.active }, 'drain timed out; forcing the remaining tasks to stop')
    tasks.forceStopForShutdown()
    const settle = Promise.withResolvers<void>()
    setTimeout(settle.resolve, 2_000)
    await settle.promise
  }
  const drain = Promise.withResolvers<void>()
  const drainTimer = setTimeout(drain.resolve, 15_000)
  await Promise.race([deliveryWorker.settle(), drain.promise])
  clearTimeout(drainTimer)
  app.log.info('drain complete; closing')
  await announceRestart()
  const closing = app.close()
  app.server.closeAllConnections()
  await closing
  process.exit(0)
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => void shutdown(signal))
}


try {
  await app.listen({ host: config.host, port: config.port })
  heartbeat.start()
  void wechat.start().catch((error) => app.log.warn({ error }, 'wechat start failed'))
  void channels.start().catch((error) => app.log.warn({ error }, 'channels start failed'))
  deliveryWorker.start()
  if (scheduler.hasRecentActivity() || scheduler.hasActiveSchedules()) scheduler.start()
  genScheduler.start()
  app.log.info({ port: config.port, model: config.modelName }, 'atelier api listening')
} catch (error) {
  app.log.error(error)
  process.exit(1)
}
