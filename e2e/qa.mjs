#!/usr/bin/env node
// QA harness: drives one real-user scenario against the deployed stack and
// records timing, steps, deliverables and failures as JSON.
// Usage: node e2e/qa.mjs <1..12> [--user demo-li|demo-wang|admin]
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { accounts, api, base, createTask, login, shots, sleep, summarize } from './lib.mjs'

const which = Number(process.argv[2])
const userFlag = process.argv.indexOf('--user')
const userKey = userFlag > 0 ? process.argv[userFlag + 1] : 'li'
const outDir = process.env.QA_OUT ?? path.join(os.homedir(), '.local', 'share', 'atelier', 'qa')
const fixtures = path.join(import.meta.dirname, 'fixtures')

const prompts = {
  1: `做一次真实调研并交付报告，共 4 步。
1) 用 web.search 分别搜「DeepSeek API 价格」「通义千问 API 价格」「豆包 大模型 API 价格」「kimi API 价格」，再用 web.fetch 打开官方定价页核实输入/输出每百万 token 价格和上下文长度；
2) 写 report.md：三家国内大模型的对比表（价格、上下文、定位），每家一句适用场景，结尾列参考链接，未核实的标「未核实」；
3) 用 python-docx 生成 report.docx（同样的内容）；
4) 把 report.md 转成排好版的 print.html（A4、标题、表格），用 /opt/sandbox/run-print.sh print.html report.pdf 导出 PDF；
5) 逐个 deliver report.md、report.docx、report.pdf，成功后才 task.finish。`,
  2: `分析上传的示例 Excel 销售数据并交付分析。数据在 uploads/示例-销售数据.xlsx（1000 行，列：地区、季度、销量、均价、销售额）。文件可能刚上传，没有就等 10 秒再 file.list。
1) 在 python.run 里 pip 装 pandas、openpyxl、matplotlib（缺才装），读文件；
2) 做透视表：地区 × 季度的销量与销售额；
3) 画 3 张图存 charts/：各地区销量柱状图、季度销量趋势、均价分布直方图；
4) 写 conclusions.md，给三条带具体数字的结论；
5) 逐个 deliver 三张图和 conclusions.md，成功后才 task.finish。
用 plan.update 列 5 步。`,
  3: `做一个三页小公司官网并发布预览。公司叫「云杉咖啡」，页面：首页、产品、联系（三个 HTML 文件 + 共享 style.css）。
要求：品牌绿白配色、现代排版、导航互通、手机竖屏好看。
1) 写 public/index.html、public/products.html、public/contact.html、public/style.css；
2) preview.publish 发布 index.html；
3) browser.open 预览地址，browser.text 读首页确认文案；browser.viewport 390 844，browser.query('body') 检查 horizontalOverflow 和 scrollWidth；有溢出就改 CSS 再重新检查；
4) 三页都 browser.open + browser.text 检查关键文案（标题、产品名、联系方式）；
5) deliver public 下四个文件（逐个），截图一张首页存 screens/home.png 并 deliver；成功后 task.finish。
必须在报告里写出每一步 DOM 检查的结论，不要用像素分析截图。`,
  4: `写一个 Python 抓取脚本并跑出 CSV。
1) 用 web.search 搜「Hacker News front page」找到入口，或直接 browser.open https://news.ycombinator.com/；
2) 写 scrape.py：用 requests + BeautifulSoup 抓取首页标题、链接、分数，存 hn.csv（UTF-8，带表头）；
3) 用 python.run 跑脚本，file.read 检查 CSV 前 10 行；
4) deliver scrape.py 和 hn.csv，成功后 task.finish。`,
  5: `用 python-pptx 做一份 9 页的幻灯片《家庭网络入门》，讲路由器摆位、Wi-Fi 频段、常见干扰、改密码，面向不懂技术的家人。
1) pip 装 python-pptx（缺才装）；
2) 写 build_ppt.py：深色简洁模板、每页一个标题和 2-3 条要点，第 1 页封面，最后 1 页总结；
3) 运行生成 家庭网络入门.pptx，用 python-pptx 读回页数和每页标题核对；
4) deliver 家庭网络入门.pptx 和 build_ppt.py，成功后 task.finish。`,
  6: `用浏览器真实走一遍：打开 https://www.bing.com 或 https://duckduckgo.com，搜「wonton 云吞」，browser.text 读结果，browser.query('a') 列出结果链接，点进第一个结果页，browser.text 读正文，截图存 screens/result.png。
最后写 notes.md 说明搜到哪条、结果页标题是什么，deliver notes.md 和截图，成功后才 task.finish。`,
  7: `做一个 2 分钟左右的数据处理。
1) 用 python.run 生成 data.csv：60000 行随机订单（编号、地区、金额），每 2000 行 print 一次进度并 sleep 2 秒；
2) 再写 analyze.py：按地区汇总金额和订单数，输出 summary.md；
3) deliver data.csv 和 summary.md，成功后才 task.finish。`,
  8: `做一个稍长的任务：用 shell.run 循环 30 次、每次 sleep 2 秒打印进度（依次写到 progress.log），完成后把 1-30 拼成一个文件，写 notes.md 并 deliver，最后 finish。`,
  9: `帮我做个东西，能在手机上用的。`,
  10: `用 python.run 生成 20000 行随机销售数据到 big.csv，再按地区和月份做透视，画两张图存 charts/，写 findings.md，逐个 deliver 后 finish。`,
  11: `做一个小交付：写 hello.md（三行自我介绍，公司叫云杉咖啡），deliver hello.md 后 finish。`,
  12: `上传了一份 PDF（uploads/示例-迁移方案.pdf，可能刚上传，没有就等 10 秒再 file.list）。读它并总结。
1) 用 python.run + pypdf 提取全文（缺才 pip 装），把原文存 original.txt；
2) 写 summary.md：背景、三个候选方案、建议、风险、时间表，各一段，注明是示例文档；
3) deliver summary.md，成功后 task.finish。`,
}

const all = await accounts()
const session = await login(all[userKey])
const admin = await login(all.admin)
await mkdir(outDir, { recursive: true })

const startedAt = Date.now()
const events = []
const attachments = []
const state = { interjected: false, stopped: false, answered: 0, resumeFailed: false, continueStatus: 0 }
const deadline = Date.now() + (which === 7 || which === 8 ? 12 : 10) * 60_000

async function upload(file) {
  const data = new FormData()
  data.append('file', new Blob([await readFile(file)]), path.basename(file))
  const { body } = await api(session, '/api/uploads', { method: 'POST', body: data })
  return body.files[0].path
}

async function status(taskId) {
  const { body } = await api(session, `/api/tasks/${taskId}`, { allowFail: true })
  return body?.task?.status ?? body?.status ?? 'unknown'
}

async function waitStatus(taskId, want, ms = 30_000) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (await status(taskId) === want) return true
    await sleep(500)
  }
  return false
}

/** Polls history so a stop/continue reconnect cannot lose events. */
async function watch(who, taskId, onEvent) {
  let after = 0
  let lastStatus = ''
  while (Date.now() < deadline) {
    const { status: code, body } = await api(who, `/api/tasks/${taskId}/events/history?after=${after}`, { allowFail: true })
    if (code === 200) {
      for (const event of body.events) {
        after = Math.max(after, event.seq)
        events.push(event)
        if (event.kind === 'task.status') lastStatus = event.payload.status
        await onEvent?.(event)
      }
    }
    if (['done', 'failed'].includes(lastStatus)) return lastStatus
    if (state.resumeFailed) return lastStatus || 'cancelled'
    await sleep(1_000)
  }
  return lastStatus || 'timeout'
}

const hooks = {
  async 7(task, event) {
    const elapsed = Date.now() - startedAt
    if (state.interjected || elapsed < 25_000 || event.kind !== 'terminal.output') return
    state.interjected = true
    const { status: code } = await api(session, `/api/tasks/${task.id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ text: '需求改一下：data.csv 保留，但 summary.md 要按季度汇总做对比，不要只按地区。' }),
      allowFail: true,
    })
    state.interjectStatus = code
  },
  async 8(task, event) {
    const elapsed = Date.now() - startedAt
    if (state.stopped || elapsed < 20_000 || event.kind !== 'terminal.output') return
    state.stopped = true
    await api(session, `/api/tasks/${task.id}/stop`, { method: 'POST', allowFail: true })
    const cancelled = await waitStatus(task.id, 'cancelled')
    state.stopReachedCancelled = cancelled
    await sleep(1_500)
    const { status: code, body } = await api(session, `/api/tasks/${task.id}/continue`, { method: 'POST', allowFail: true })
    state.continueStatus = code
    state.continueBody = body
    if (code !== 202) state.resumeFailed = true
  },
  async 9(task, event) {
    const answers = [
      '做一个小团队周报网页：本周完成、下周计划、风险三块，深色简洁，手机能看。',
      '要离线可用、深色界面，先做手机版。',
      '其余你按常识定，做完交付就行。',
    ]
    if (state.answered >= answers.length || event.kind !== 'ask.user') return
    const text = answers[state.answered]
    state.answered += 1
    await sleep(2_000)
    await api(session, `/api/tasks/${task.id}/messages`, { method: 'POST', body: JSON.stringify({ text }), allowFail: true })
  },
}

let task
let watchStatus = 'not-started'
let resize = null
let adminOverview = null
let share = null

try {
  if (which === 2) attachments.push(await upload(path.join(fixtures, '示例-销售数据.xlsx')))
  if (which === 12) attachments.push(await upload(path.join(fixtures, '示例-迁移方案.pdf')))

  if (which === 10) {
    const other = await login(all.wang)
    const first = await createTask(session, prompts[10])
    const second = await createTask(other, '用 shell.run 在 files/ 下生成 4000 个小文件，统计数量写 count.md 并 deliver，最后 finish。plan.update 列 3 步。')
    task = first
    await sleep(20_000)
    const overview = await api(admin, '/api/admin/overview')
    adminOverview = overview.body
    const sandboxes = await api(admin, '/api/admin/sandboxes')
    const row = sandboxes.body.sandboxes?.find((item) => item.taskId === first.id && item.tier !== 'L0')
    if (row) {
      const result = await api(admin, `/api/admin/sandboxes/${encodeURIComponent(row.sandboxId)}/resize`, {
        method: 'POST',
        body: JSON.stringify({ cpu: Number(row.cpu) + 1, memoryMb: Number(row.memoryMb) + 1024 }),
        allowFail: true,
      })
      resize = { sandboxId: row.sandboxId, before: { cpu: row.cpu, memoryMb: row.memoryMb }, status: result.status, body: result.body }
      await sleep(3_000)
      const after = await api(admin, '/api/admin/sandboxes')
      resize.after = after.body.sandboxes?.find((item) => item.sandboxId === row.sandboxId)
    } else {
      resize = { error: 'no sandbox row for task' }
    }
    const [one, two] = await Promise.all([
      watch(session, first.id, (event) => hooks[10]?.(first, event)),
      watch(other, second.id, undefined),
    ])
    watchStatus = `first=${one} second=${two}`
  } else {
    task = await createTask(session, prompts[which], attachments.length ? attachments : undefined)
    watchStatus = await watch(session, task.id, hooks[which] ? (event) => hooks[which](task, event) : undefined)
  }

  if (which === 11 && task) {
    const shared = await api(session, `/api/tasks/${task.id}/share`, { method: 'POST' })
    share = { token: shared.body.token, url: shared.body.url }
    const other = await login(all.wang)
    const seen = await api(other, `/api/shared/${share.token}`, { allowFail: true })
    const write = await api(other, `/api/tasks/${task.id}/messages`, { method: 'POST', body: JSON.stringify({ text: '同事改一下' }), allowFail: true })
    const deliverableId = seen.body?.deliverables?.[0]?.id
    const download = deliverableId
      ? await api(other, `/api/deliverables/id/${deliverableId}/download`, { allowFail: true, headers: {} })
      : null
    share.seenStatus = seen.status
    share.seenKeys = seen.body ? Object.keys(seen.body) : []
    share.messages = seen.body?.messages?.length
    share.deliverables = seen.body?.deliverables?.length
    share.writeStatus = write.status
    share.downloadStatus = download?.status
  }
} catch (error) {
  state.error = String(error)
}

const { chromium } = await import('playwright')
const browser = await chromium.launch()
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const [name, value] = session.cookie.split('=')
  await context.addCookies([{ name, value, url: base }])
  const page = await context.newPage()
  const route = which === 10 ? '/admin' : which === 11 && share ? `/share/${share.token}` : `/t/${task?.id}`
  await page.goto(`${base}${route}`, { waitUntil: 'domcontentloaded' }).catch(() => undefined)
  await sleep(2_500)
  await page.screenshot({ path: path.join(shots, `qa-${which}.png`) }).catch(() => undefined)
} finally {
  await browser.close()
}

const tools = events.filter((event) => event.kind === 'tool.call').map((event) => event.payload.name)
const deliverables = events.filter((event) => event.kind === 'deliverable.created').map((event) => ({ id: event.payload.deliverableId, name: event.payload.name, size: event.payload.size }))
const downloads = []
for (const item of deliverables) {
  const result = await api(session, `/api/deliverables/id/${item.id}/download`, { allowFail: true })
  downloads.push({ name: item.name, status: result.status, bytes: typeof result.body === 'string' ? Buffer.byteLength(result.body) : JSON.stringify(result.body ?? '').length })
}
const failures = events.filter((event) => event.kind === 'tool.result' && event.payload.ok === false).map((event) => ({ error: event.payload.error?.slice(0, 300), category: event.payload.category }))
const summary = summarize(events)
const report = {
  scenario: which,
  user: userKey,
  taskId: task?.id,
  watchStatus,
  durationMs: Date.now() - startedAt,
  steps: tools.length,
  tools,
  plan: events.filter((event) => event.kind === 'plan.updated').at(-1)?.payload?.steps?.map((step) => `${step.status}:${step.title}`),
  deliverables,
  downloads,
  failures,
  failed: summary.error,
  state,
  resize,
  adminOverview: adminOverview && { host: adminOverview.host, pool: adminOverview.pool, disk: adminOverview.disk, sandboxes: adminOverview.sandboxes?.length },
  share,
  lastKinds: summary.kinds,
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
await writeFile(path.join(outDir, `${which}-${stamp}.json`), JSON.stringify(report, null, 2))
await writeFile(path.join(outDir, `${which}-${stamp}.events.json`), JSON.stringify(events))
console.log(JSON.stringify({ scenario: which, watchStatus, steps: tools.length, deliverables: deliverables.map((item) => item.name), failures: failures.length, share, resize: resize?.status, error: state.error }))
process.exit(0)