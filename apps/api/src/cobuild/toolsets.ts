/** Tool names an official role may call. A restricted task gets nothing else. */
export const COBUILD_TOOLSETS: Record<string, Record<string, true>> = {
  'cobuild-review': {
    'cobuild.diff': true,
    'cobuild.preview': true,
    'cobuild.merge': true,
    'cobuild.reject': true,
    'cobuild.to_vote': true,
    'task.finish': true,
  },
  'cobuild-lead': {
    'cobuild.open_check': true,
    'cobuild.board': true,
    'cobuild.card_accept': true,
    'cobuild.card_reject': true,
    'cobuild.card_merge': true,
    'cobuild.card_update': true,
    'cobuild.hall': true,
    'cobuild.vote_open': true,
    'cobuild.vote_close': true,
    'cobuild.report': true,
    'cobuild.rollback': true,
    'cobuild.close': true,
    'task.finish': true,
  },
  'cobuild-report': {
    'cobuild.report': true,
    'task.finish': true,
  },
}
