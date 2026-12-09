import type { Surface } from '@/features/chat/task-context'
import type { TaskView } from '@/lib/task-view'
import { describeTool } from '@/lib/tools'

export interface Followed {
  surface: Surface
  /** The file the agent last touched, for the files tab to open. */
  path: string | null
}

/**
 * What "Agent 的电脑" should show for this point of the task: where the latest
 * tool call happened, or the published site once the agent is done. Works on
 * replayed prefixes too, so scrubbing the timeline moves the tab.
 */
export function followedSurface(view: TaskView): Followed | null {
  let latest: { seq: number; surface: Surface } | null = null
  let file: { seq: number; path: string } | null = null
  for (const tool of Object.values(view.tools)) {
    const surface = describeTool(tool.name, tool.args).surface
    if (surface && (!latest || tool.seq > latest.seq)) latest = { seq: tool.seq, surface }
    // Listing a folder is not looking at a file; keep the file before it open.
    const path = surface === 'files' && tool.name !== 'file_list' ? tool.args.path : undefined
    if (typeof path === 'string' && path && (!file || tool.seq > file.seq)) file = { seq: tool.seq, path }
  }
  const finished = view.status === 'done' || view.status === 'failed' || view.status === 'cancelled'
  if (finished && view.preview) return { surface: 'preview', path: null }
  if (!latest) return null
  return { surface: latest.surface, path: latest.surface === 'files' ? (file?.path ?? null) : null }
}
