import type { Db } from './db.js'

interface Builtin {
  id: string
  title: string
  description: string
  prompt: string
  slot?: string
  icon: string
}

/** Cards on the empty task page. Fixed ids keep re-seeding idempotent. */
export const BUILTIN_TEMPLATES: Builtin[] = [
  {
    id: 'builtin-notice',
    title: '写通知',
    description: '写一份全员通知，直接发群里或打印',
    prompt: '写一份全员通知，主题是「在这里填主题」。时间、地点、参加人、要做的事写清楚，语气正式但不生硬，最后导出能直接打印的 Word 文档。',
    icon: 'megaphone',
  },
  {
    id: 'builtin-email',
    title: '写邮件',
    description: '写一封内外沟通邮件，语气得体可直接发',
    prompt: '写一封给「在这里填收件人」的邮件，主题是「在这里填主题」。交代清楚背景、要对方做什么、什么时候前回复，语气得体不生硬，最后给出可复制的正文。',
    icon: 'mail',
  },
  {
    id: 'builtin-research',
    title: '调研报告',
    description: '围绕一个主题检索资料，交带来源的报告',
    prompt: '调研「在这里填主题」的现状：检索可信来源，梳理背景、主流做法、价格/规格对比、风险，最后交付一份带参考链接的 Markdown 报告。',
    icon: 'search',
  },
  {
    id: 'builtin-data-charts',
    title: '数据分析出图',
    description: '上传表格，做透视、画图、写结论',
    prompt: '分析我上传的数据表：先看字段和量级，做必要的清洗，按最关键的维度做透视并画 2–3 张图，最后写一份带数字的结论。',
    slot: '数据表（Excel / CSV）',
    icon: 'chart',
  },
  {
    id: 'builtin-webpage',
    title: '做一个网页',
    description: '生成一个能打开的页面并发布预览',
    prompt: '做一个「在这里填页面主题」的单页网页：先定结构和配色，再写 HTML/CSS，桌面和手机都要好看，发布预览并自检。',
    icon: 'globe',
  },
  {
    id: 'builtin-page-ledger',
    title: '做一个记账小页',
    description: '自己记收支，存在网页里，还能问模型',
    prompt: '做一个简单的记账网页：可以记一笔收入或支出（金额、说明、日期），列表能删，合计即时更新，数据存进网页的 db，下次打开还在；再放一个“分析一下”按钮，把最近记录交给模型给出省钱的建议。用 claude.use("db") 存记录、claude.use("sample") 做分析，能力写进 public/.artifact.json，手机也要好看，发布预览并自检。',
    icon: 'file-text',
  },
  {
    id: 'builtin-excel',
    title: '整理 Excel',
    description: '上传乱表，规范字段、去重、出汇总',
    prompt: '整理我上传的 Excel：识别表头和脏数据，统一格式、去重、补上必要的计算列，另存一份干净的 xlsx 和一个字段说明。',
    slot: '要整理的 Excel',
    icon: 'table',
  },
  {
    id: 'builtin-translate',
    title: '翻译文件',
    description: '上传文件，翻成中文并保持原有格式',
    prompt: '把我上传的文件翻成中文：标题层级、表格、编号和段落结构保持原样，专有名词附英文原文，最后交一份可编辑的 Word 文档。',
    slot: '要翻译的文件（Word / PDF / 文本）',
    icon: 'languages',
  },
  {
    id: 'builtin-ppt',
    title: '写 PPT',
    description: '按主题生成大纲和可用的 pptx',
    prompt: '做一份关于「在这里填主题」的 PPT：先给 8–10 页大纲，再生成 pptx，每页标题和要点齐全，配一张封面图。',
    icon: 'presentation',
  },
  {
    id: 'builtin-scrape',
    title: '网页抓取成表格',
    description: '抓公开列表页，存成 CSV',
    prompt: '抓取「在这里填网址」上的列表信息（标题、链接、日期等可见字段），存成带表头的 CSV，并写抓取脚本和说明。',
    icon: 'download',
  },
  {
    id: 'builtin-pdf',
    title: '读 PDF 总结',
    description: '上传 PDF，提炼要点和风险',
    prompt: '读我上传的 PDF，按背景、核心观点、关键数字、风险、建议五节写一份中文总结，引用页码。',
    slot: 'PDF 文件',
    icon: 'file-text',
  },
  {
    id: 'builtin-compete',
    title: '竞品对比',
    description: '对比几家产品，交对比表和结论',
    prompt: '对比「在这里填 A、B、C」三家竞品：检索公开资料，做功能/价格/口碑对比表，指出差异和各自适合的人群，最后给结论。',
    icon: 'scale',
  },
  {
    id: 'builtin-vector-db',
    title: '开源方案对比',
    description: '挑几个候选，查资料做对比表',
    prompt: '调研国内常用的「在这里填一类开源软件」，比如向量数据库：查文档和公开评测，按部署难度、功能、性能、许可证做对比表，指出各自适合的场景。',
    icon: 'scale',
  },
  {
    id: 'builtin-loan',
    title: '算贷款和利息',
    description: '给金额、年限和利率，算月供、画曲线',
    prompt: '按贷款「在这里填金额」、期限「在这里填年数」、年利率「在这里填利率」算等额本息：算出每月还款，画本金和利息占比随时间变化的图，最后给一页说明。',
    icon: 'chart',
  },
  {
    id: 'builtin-news',
    title: '新闻摘要',
    description: '找最近几条新闻，各一句摘要带来源',
    prompt: '找三条最近关于「在这里填主题」的国内新闻，每条一句摘要并附来源链接，最后指出共同点和分歧。',
    icon: 'search',
  },
  {
    id: 'builtin-reconcile',
    title: '两份表对账',
    description: '上传两份表，按关键列合并核对',
    prompt: '用 Python 把我上传的两份表按「在这里填订单号或账号」合并对账，列出只在一侧出现和金额对不上的行，输出 xlsx。',
    slot: '两份要对账的 Excel / CSV',
    icon: 'table',
  },
]

export function ensureBuiltinTemplates(db: Db): void {
  for (const builtin of BUILTIN_TEMPLATES) {
    if (db.template(builtin.id)) continue
    db.createTemplate({
      id: builtin.id,
      ownerId: null,
      title: builtin.title,
      description: builtin.description,
      prompt: builtin.prompt,
      ...(builtin.slot ? { slot: builtin.slot } : {}),
      icon: builtin.icon,
      builtin: true,
      isPublic: true,
    })
  }
}
