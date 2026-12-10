export const PARTICIPANT_TOOLS: Record<string, true> = { 'cobuild_submit': true, 'cobuild_sync': true, 'cobuild_status': true }

/** Tool names an official role may call. A restricted task gets nothing else. */
export const COBUILD_TOOLSETS: Record<string, Record<string, true>> = {
  'cobuild-review': {
    'cobuild_diff': true,
    'cobuild_preview': true,
    'cobuild_merge': true,
    'cobuild_reject': true,
    'cobuild_to_vote': true,
    'task_finish': true,
  },
  'cobuild-lead': {
    'cobuild_open_check': true,
    'cobuild_board': true,
    'cobuild_card_accept': true,
    'cobuild_card_reject': true,
    'cobuild_card_merge': true,
    'cobuild_card_update': true,
    'cobuild_hall': true,
    'cobuild_vote_open': true,
    'cobuild_vote_close': true,
    'cobuild_report': true,
    'cobuild_next': true,
    'cobuild_rollback': true,
    'cobuild_close': true,
    'task_finish': true,
  },
  'cobuild-report': {
    'cobuild_report': true,
    'cobuild_next': true,
    'task_finish': true,
  },
}

/** Leave only tools the session's cobuild role and toolset allow. */
export function filterCobuildTools(names: string[], task: { cobuild_role: string | null; cobuild_claim_id: string | null; toolset: string | null }): string[] {
  return names.filter((name) => {
    if (!name.startsWith('cobuild_')) return true
    if (!task.cobuild_role && !(task.cobuild_claim_id && PARTICIPANT_TOOLS[name])) return false
    const allowed = task.toolset ? COBUILD_TOOLSETS[task.toolset] : undefined
    return !allowed || allowed[name] === true
  })
}
