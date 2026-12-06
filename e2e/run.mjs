#!/usr/bin/env node
// Runs one Manus-style scenario against a real stack and stores evidence.
// Usage: node e2e/run.mjs <1|2|3|4|5>
import { mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'

import { accounts, attach, base, createTask, follow, login, shots, sleep, summarize } from './lib.mjs'

const which = Number(process.argv[2])
if (!Number.isInteger(which) || which < 1 || which > 6) {
  console.error('usage: node e2e/run.mjs <1|2|3|4|5|6>')
  process.exit(2)
}

const prompts = {
  1: `做一次真实调研并交付报告。
1) 用 web.search 搜「家用 NAS 品牌 对比 2025」和「家用 NAS 市场 品牌」，至少两轮；
2) 用 web.fetch 打开 2-3 个结果核实，不要编造；
3) 写 report.md：主要品牌、定位、价格区间、优缺点对比表，结尾列参考链接；不确定的标「未核实」；
4) 必须调用 deliver 交付 report.md，成功后 task.finish。
用 plan.update 先列 4 步，做完一步打勾。`,
  2: `做一个番茄钟网页并发布预览。
要求：25 分钟倒计时、开始/暂停/重置、到点用 Web Audio 响铃、深色现代界面、手机竖屏好看、断网也能显示界面。
1) file.write 写 public/index.html（单文件内联 CSS/JS）；
2) preview.publish 发布 public/index.html；
3) 写 README.md 说明用法；
4) 必须调用 deliver 交付 README.md，成功后 task.finish。把预览链接写进 README。`,
  3: `做一个数据分析并交付图片和结论。数据在 uploads/sales-示例.csv（列：地区、季度、销量、均价），文件可能刚上传，没有就等 10 秒再 file.list 看看。
1) 在 L1 用 python.run 装 pandas、matplotlib（缺才装）；
2) 读 CSV，画两张图存到 charts/：各地区两季销量对比柱状图、均价走势折线图；
3) 写 conclusions.md，给三个带具体数字的结论；如做 index.html，图片用相对路径 charts/…；
4) 必须逐个调用 deliver 交付两张图和 conclusions.md；deliver 成功后才 task.finish。`,
  6: `做一个房贷计算网页并发布预览。
要求：商贷金额、年利率、年限三个输入，等额本息/等额本金切换，显示月供、总利息、还款明细前 12 期和一张月供构成图；深色现代界面，手机竖屏好看。
1) file.write 写 public/index.html（单文件内联 CSS/JS，图表用 canvas 手绘）；
2) preview.publish 发布 public/index.html；
3) 写 README.md 说明算法和用法；
4) 必须 deliver README.md，成功后 task.finish。把预览链接写进 README。`,
  4: `打开公开网页截图并总结。
1) browser.open https://example.com，browser.text 读正文，browser.screenshot 截一张；
2) browser.open https://www.iana.org/help/example-domains，同样读正文并截图；
3) 写 summary.md 总结两个页面的用途和差异；
4) 必须逐个 deliver summary.md 和截图，成功后 task.finish。`,
}

await mkdir(shots, { recursive: true })
const all = await accounts()
const demo = all.pick(process.env.E2E_USER ?? 'demo-li')
const admin = all.admin
const wang = all.wang
const report = { scenario: which, startedAt: new Date().toISOString() }

const adminSession = await login(admin)
const sessions = { li: await login(demo), wang: await login(wang) }

async function shotsFor(page, tag) {
  await page.screenshot({ path: path.join(shots, `${tag}.png`) }).catch(() => undefined)
}

const { chromium } = await import('playwright')
const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
const [cookieName, cookieValue] = sessions.li.cookie.split('=')
await context.addCookies([{ name: cookieName, value: cookieValue, url: base }])
const page = await context.newPage()
await page.goto(base, { waitUntil: 'domcontentloaded' }).catch(() => undefined)
await sleep(1_500)
await shotsFor(page, `s${which}-0-login`)

try {
  if (which === 5) {
    report.scenario = 'concurrent'
    const first = await createTask(sessions.li, '用 python.run 生成 5000 行随机销售数据写到 big.csv，再按地区汇总，写 summary.md 并 deliver。')
    const second = await createTask(sessions.wang, '用 shell.run 在 files/ 下生成 3000 个小文件，统计数量写 count.md 并 deliver。')
    report.tasks = [first.id, second.id]
    await sleep(5_000)
    const adminContext = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const [adminName, adminValue] = adminSession.cookie.split('=')
    await adminContext.addCookies([{ name: adminName, value: adminValue, url: base }])
    const page5 = await adminContext.newPage()
    await page5.goto(`${base}/admin`, { waitUntil: 'domcontentloaded' }).catch(() => undefined)
    await sleep(2_000)
    await page5.getByRole('tab', { name: '沙箱' }).click().catch(async () => {
      await page5.getByText('沙箱', { exact: true }).first().click().catch(() => undefined)
    })
    await sleep(2_500)
    await shotsFor(page5, 's5-1-admin-sandboxes')
    const sandboxKey = (await readFile(path.join(import.meta.dirname, '..', 'secrets', 'exec.key'), 'utf8')).trim()
    let stats = ''
    let row = null
    for (let attempt = 0; attempt < 30 && !row; attempt += 1) {
      stats = await (await fetch('http://127.0.0.1:3022/stats', { headers: { 'x-sandbox-key': sandboxKey } })).text().catch(() => '')
      row = JSON.parse(stats || '{}').sandboxes?.find?.((item) => item.taskId === first.id && Number(item.cpu) > 0)
      if (!row) await sleep(3_000)
    }
    report.sandboxStats = stats.slice(0, 2_000)
    if (row) {
      const size = { cpu: Number(row.cpu) + 1, memoryMb: Number(row.memoryMb) + 1024 }
      let viaUi = false
      let uiError = ''
      try {
        const line = page5.locator('tr', { hasText: '示例·李' }).filter({ hasText: 'L1' }).first()
        await line.getByRole('button', { name: '调整资源' }).click()
        const inputs = page5.locator('input')
        await inputs.nth(0).fill(String(size.cpu))
        await inputs.nth(1).fill(String(size.memoryMb))
        await page5.getByRole('button', { name: '应用' }).click()
        await sleep(10_000)
        viaUi = (await line.textContent())?.includes(`${size.cpu} 核`) ?? false
        report.resize = { via: 'admin-ui', uiShowsNewSize: viaUi }
      } catch (error) {
        uiError = String(error).slice(0, 200)
        report.resize = { via: 'admin-ui', error: uiError }
      }
      if (!viaUi) {
        const viaAdmin = await (await import('./lib.mjs')).api(adminSession, `/api/admin/sandboxes/${encodeURIComponent(row.sandboxId)}/resize`, {
          method: 'POST',
          body: JSON.stringify(size),
          allowFail: true,
        })
        report.resize = { via: 'admin-api', status: viaAdmin.status, body: viaAdmin.body, uiError }
        if (viaAdmin.status >= 400) {
          const response = await fetch('http://127.0.0.1:3022/resize', {
            method: 'POST',
            headers: { 'x-sandbox-key': sandboxKey, 'content-type': 'application/json' },
            body: JSON.stringify({ taskId: first.id, ...size }),
          })
          report.resize = { via: 'sandboxd', status: response.status, body: await response.text() }
        }
      }
      await sleep(2_000)
      await shotsFor(page5, 's5-1b-admin-after-resize')
    }
    const followBoth = await Promise.all([follow(sessions.li, first.id), follow(sessions.wang, second.id)])
    report.summaries = followBoth.map(summarize)
    const statuses = await Promise.all([sessions.li, sessions.wang].map(async (session, index) => {
      const { body } = await (await import('./lib.mjs')).api(session, `/api/tasks/${report.tasks[index]}`)
      return body.task?.status
    }))
    report.statuses = statuses
    report.ok = statuses.every((status) => status === 'done')
    if (!report.ok) report.error ??= `assertion failed: statuses=${statuses.join(',')}`
    await shotsFor(page5, 's5-2-admin-final')
    await page5.close()
    await adminContext.close()
  } else {
    const task = await createTask(sessions.li, prompts[which])
    report.taskId = task.id
    const page2 = await context.newPage()
    await page2.goto(`${base}/t/${task.id}`, { waitUntil: 'domcontentloaded' }).catch(() => undefined)

    if (which === 3) {
      report.attachment = await attach(sessions.li, task.id, path.join(import.meta.dirname, 'fixtures', 'sales-示例.csv'))
      await new Promise((resolve) => setTimeout(resolve, 2_000))
      await (await import('./lib.mjs')).api(sessions.li, `/api/tasks/${task.id}/messages`, {
        method: 'POST',
        body: JSON.stringify({ text: '文件已上传到 uploads/sales-示例.csv，请继续。' }),
      })
    }

    let shotsTaken = 0
    const events = await follow(sessions.li, task.id, {
      timeoutMs: 8 * 60_000,
      onEvent: async (event) => {
        const wants = event.kind === 'plan.updated' || event.kind === 'tool.call' || event.kind === 'task.status'
        if (wants && shotsTaken < 4) {
          shotsTaken += 1
          await shotsFor(page2, `s${which}-${shotsTaken}-${event.kind.replace('.', '-')}`)
        }
      },
    })
    await sleep(1_000)
    await shotsFor(page2, `s${which}-final`)
    report.summary = summarize(events)
    report.status = events.filter((event) => event.kind === 'task.status').at(-1)?.payload?.status ?? events.at(-1)?.kind
    report.ok = report.status === 'done' && report.summary.deliverables.length > 0
    if (!report.ok) report.error ??= `assertion failed: status=${report.status} deliverables=${report.summary.deliverables.length}`
    await import('node:fs/promises').then(({ writeFile }) =>
      writeFile(path.join(shots, `scenario-${which}-events.json`), JSON.stringify(events.map((event) => ({ kind: event.kind, payload: event.payload })), null, 1)),
    )
    await page2.close()
  }
} catch (error) {
  report.error = String(error?.stack ?? error)
} finally {
  report.finishedAt = new Date().toISOString()
  await browser.close()
  const { writeFile } = await import('node:fs/promises')
  await writeFile(path.join(shots, `scenario-${which}-result.json`), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
  if (report.error) process.exit(1)
}
