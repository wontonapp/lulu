import type { Db } from '../db.js'

/**
 * What a participant lulu sees: only this build's project card (already in the
 * project section), this card, and recent notes. No other chats or submissions.
 */
export function participantContext(db: Db, taskId: string): string | null {
  const claim = db.raw
    .prepare('SELECT * FROM cobuild_claims WHERE side_task_id = ? AND released_at IS NULL')
    .get(taskId) as { card_id: string; build_id: string; deadline_at: number } | undefined
  if (!claim) return null
  const card = db.raw.prepare('SELECT * FROM cobuild_cards WHERE id = ?').get(claim.card_id) as
    | { title: string; goal: string; acceptance: string; paths: string; type: string }
    | undefined
  if (!card) return null
  const notes = db.raw
    .prepare('SELECT text FROM cobuild_card_notes WHERE card_id = ? ORDER BY created_at DESC LIMIT 10')
    .all(claim.card_id) as unknown as { text: string }[]
  notes.reverse()
  return [
    '## 正在做的共建卡片',
    `标题：${card.title}`,
    `类型：${card.type}`,
    `目标：${card.goal}`,
    `验收：${card.acceptance}`,
    `允许改：${(JSON.parse(card.paths) as string[]).join('、')}`,
    `截止：${new Date(claim.deadline_at).toISOString()}`,
    '/task 就是仓库；只改允许的路径，测试、项目卡、包清单默认不能动。',
    '做完用 cobuild_submit 交；检查失败按提示改，别重复同一个失败调用。',
    ...(notes.length > 0 ? [`卡上留言：\n${notes.map((row) => `- ${row.text}`).join('\n')}`] : []),
  ].join('\n')
}

/** Extra role rules; the project card arrives through the project section. */
export function officialContext(role: string): string {
  if (role === 'review') return '你正在审一份提交。只调用审查工具，不要改文件。'
  if (role === 'report') return '你正在写战报。只调用 cobuild_report，写完 task_finish。'
  if (role === 'open') return '你正在开题。先 open_check，再 card_update 和发布，成功后 task_finish。'
  return '你是总指挥。维护卡、项目卡和大厅；拿不准的改动交投票。'
}
