export function data(label: string, body: string, limit = 20_000): string {
  const cut = body.length > limit ? `${body.slice(0, limit)}\n…（截断）` : body
  return `<<<DATA ${label}\n${cut}\nDATA>>>`
}

export function reviewPrompt(input: {
  card: { title: string; goal: string; acceptance: string; paths: string; type: string }
  projectCard: string
  description: string
  diff: string
  checks: string
  preview: string
  vision: boolean
}): string {
  return [
    '审这份提交。',
    data('项目卡', input.projectCard),
    data('卡片', `类型：${input.card.type}\n标题：${input.card.title}\n目标：${input.card.goal}\n验收：${input.card.acceptance}\n允许改：${input.card.paths}`),
    data('提交说明', input.description),
    data('检查结果', input.checks),
    data('改动', input.diff),
    data('预览', input.preview),
    input.vision ? '预览截图作为附件给出。' : '预览截图没有附上（模型没开看图），按预览文字判断。',
    '用 cobuild_merge / cobuild_reject / cobuild_to_vote 之一下结论。',
  ].join('\n\n')
}
