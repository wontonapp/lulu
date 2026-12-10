import type { EventLog } from '../../eventlog.js'
import type { FollowUpDeps } from './service.js'
import { FollowUpService } from './service.js'

/**
 * Glues the generator to the event log. Chat code never imports this: a round
 * ending, a new line, or someone typing all arrive here as events.
 */
export function startFollowUps(deps: FollowUpDeps): { service: FollowUpService; stop: () => void } {
  const service = new FollowUpService(deps)
  const unsubscribe = deps.log.subscribeAll((taskId, event) => {
    if (event.kind === 'round.finished') {
      if (event.payload.status === 'done' && event.payload.ok && !event.payload.category) {
        void service.handleTurnEnded(taskId, event.payload.roundId).catch((error: unknown) => {
          void deps.log.append(taskId, 'log', { level: 'warn', message: `后续问题处理失败：${error instanceof Error ? error.message : String(error)}` }).catch(() => undefined)
        })
      }
      return
    }
    if (event.kind === 'round.started' || event.kind === 'message.user') {
      service.cancel(taskId)
      service.typing(taskId, false)
    }
    if (event.kind === 'chat.typing') service.typing(taskId, event.payload.hasText, Date.parse(event.ts))
  })
  return {
    service,
    stop: () => {
      unsubscribe()
      service.stopAll()
    },
  }
}
