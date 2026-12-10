import { describe, expect, it } from 'vitest'

import { SYSTEM } from '../src/agent.js'

describe('agent system prompt', () => {
  it('keeps follow-up replies in plain user language', () => {
    expect(SYSTEM).toContain('追问、改稿轮跟第一轮一样')
    expect(SYSTEM).toContain('不提 check-pptx、pdfinfo')
    expect(SYSTEM).toContain('回答控制在 1–3 句')
  })

  it('requires a finish summary once and forbids repeating it', () => {
    expect(SYSTEM).toContain('纯聊天和查事实不用 task_finish')
    expect(SYSTEM).toContain('不要换一种说法再把总结重复一遍')
  })

  it('routes chat, fact questions and real work differently', () => {
    expect(SYSTEM).toContain('“你好”→直接打招呼')
    expect(SYSTEM).toContain('“今天上海天气”→搜一下、带 [n] 来源')
    expect(SYSTEM).toContain('“帮我做一个周报网页”→计划 + 沙箱')
    expect(SYSTEM).toContain('每个用户只有一个噜噜')
    expect(SYSTEM).toContain('不说 AI 助手、Agent 或助手')
    expect(SYSTEM).toContain('public/.artifact.json')
    expect(SYSTEM).toContain("claude.use('db')")
    expect(SYSTEM).toContain('说“你好”也列五步计划、开沙箱')
  })
  it('puts process files in the hidden work directory', () => {
    expect(SYSTEM).toContain('过程文件放 .work/')
    expect(SYSTEM).toContain('根目录只留最终交付物')
    expect(SYSTEM).toContain('默认藏起点目录')
  })

  it('marks self-invented numbers as assumptions', () => {
    expect(SYSTEM).toContain('标“假设”')
    expect(SYSTEM).toContain('原表有的数不算假设')
  })

  it('leaves numbers the source does not have blank instead of inventing them', () => {
    expect(SYSTEM).toContain('单据上没写')
    expect(SYSTEM).toContain('金额 ÷ 数量')
  })

  it('always includes unit price and subtotal columns and never prorates', () => {
    expect(SYSTEM).toContain('必须有“单价”“小计”两栏')
    expect(SYSTEM).toContain('不估、不均摊、不按比例折算')
    expect(SYSTEM).toContain('标“仅供参考”也不算')
  })

  it('puts the copied total in the subtotal cell of the total row', () => {
    expect(SYSTEM).toContain('合计金额放进合计行的“小计”格')
    expect(SYSTEM).toContain('该行单价格仍写“单据上没写”')
  })

  it('does not try passwords on encrypted files', () => {
    expect(SYSTEM).toContain('加了密码的文件也不要试密码')
    expect(SYSTEM).toContain('发不带密码的版本或拍照')
  })

  it('keeps raw preview links out of replies', () => {
    expect(SYSTEM).toContain('回复里不贴预览地址')
    expect(SYSTEM).toContain('结果在上面的卡片里')
  })

  it('defaults table requests to xlsx', () => {
    expect(SYSTEM).toContain('默认用 openpyxl 交 xlsx')
  })

  it('says where folded tool output lives and how to page it', () => {
    expect(SYSTEM).toContain('.work/context/')
    expect(SYSTEM).toContain('file_read')
    expect(SYSTEM).toContain('2 MB')
  })

  it('warns that earlier images are only a record', () => {
    expect(SYSTEM).toContain('不会重附')
    expect(SYSTEM).toContain('让主人重发')
    expect(SYSTEM).toContain('重新拍')
  })

  it('installs extra packages through uv and pnpm, not user pip', () => {
    expect(SYSTEM).toContain('uv pip install')
    expect(SYSTEM).toContain('pnpm add')
    expect(SYSTEM).toContain('不要用 pip install --user')
    expect(SYSTEM).toContain('不要装 playwright')
  })
})
