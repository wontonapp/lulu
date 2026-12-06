export class Metrics {
  tasksCreated = 0
  tasksSucceeded = 0
  tasksFailed = 0
  tasksCancelled = 0
  activeTasks = 0
  toolCalls = 0
  toolErrors = 0
  previews = 0
  /** Foreground replies by intent: answered, steer, stop, new_work. */
  fastReplies: Record<string, number> = { answered: 0, steer: 0, stop: 0, new_work: 0 }
  fastFailures = 0
  fastTokens = 0

  snapshot(): Record<string, number> {
    return {
      tasksCreated: this.tasksCreated,
      tasksSucceeded: this.tasksSucceeded,
      tasksFailed: this.tasksFailed,
      tasksCancelled: this.tasksCancelled,
      activeTasks: this.activeTasks,
      toolCalls: this.toolCalls,
      toolErrors: this.toolErrors,
      previews: this.previews,
      fastAnswered: this.fastReplies.answered ?? 0,
      fastSteer: this.fastReplies.steer ?? 0,
      fastStop: this.fastReplies.stop ?? 0,
      fastNewWork: this.fastReplies.new_work ?? 0,
      fastFailures: this.fastFailures,
      fastTokens: this.fastTokens,
    }
  }
}
