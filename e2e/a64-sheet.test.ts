import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { buildApp } from '../apps/api/src/app.js'
import { loadConfig } from '../apps/api/src/config.js'
import { MagpieMintAgent } from '../apps/api/src/mint/agent/model.js'
import { reportAll } from '../apps/api/src/mint/audit-levels.js'

const run = promisify(execFile)
const envPath = process.env.A64_ENV
describe.skipIf(!envPath)('sheet sizes', () => {
  it('compares current and big sheets', async () => {
    const saved = JSON.parse(readFileSync(envPath!, 'utf8')) as Record<string, string>
    for (const [k, v] of Object.entries(saved)) process.env[k] = v
    const built = await buildApp({ config: loadConfig(), logger: false })
    await built.app.ready()
    const agent = new MagpieMintAgent(built.config, built.usage)
    const jobs = built.db.raw.prepare("SELECT j.*, a.user_id owner FROM gen_jobs j JOIN mint_attempts a ON a.id=j.attempt_id WHERE j.kind='video' AND j.file_id IS NOT NULL ORDER BY j.created_at").all() as unknown as { id: string; file_id: string; action_name: string; owner: string; attempt_id: string }[]
    const sheetOf = async (clip: string, big: boolean): Promise<Buffer> => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'a64-sheet-'))
      try {
        const picks = big ? [0.04, 0.5, 0.96] : [0.04, 0.2, 0.38, 0.56, 0.74, 0.95]
        const cell = big ? 640 : 320
        const inputs: string[] = []
        for (const [index, part] of picks.entries()) {
          const dest = path.join(dir, `${index}.jpg`)
          await run('ffmpeg', ['-v', 'error', '-y', '-ss', String(part), '-i', clip, '-frames:v', '1', '-vf', `scale=${cell}:${cell}:force_original_aspect_ratio=decrease,pad=${cell}:${cell}:(ow-iw)/2:(oh-ih)/2:black,drawtext=fontfile=/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc:text='${index + 1}':fontcolor=yellow:fontsize=${big ? 28 : 22}:box=1:boxcolor=black@0.6:boxborderw=5`, dest])
          inputs.push('-i', dest)
        }
        const columns = big ? 3 : 3
        const graph = picks.map((_one, index) => `[${index}:v]drawtext=fontfile=/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc:text='${index + 1}':fontcolor=yellow:fontsize=${big ? 28 : 22}:box=1:boxcolor=black@0.6:boxborderw=5[v${index}]`).join(';')
        const layout = picks.map((_one, index) => `${(index % columns) * cell}_${Math.floor(index / columns) * cell}`).join('|')
        const out = path.join(dir, 'sheet.jpg')
        await run('ffmpeg', ['-v', 'error', '-y', ...inputs, '-filter_complex', `${graph};${picks.map((_one, index) => `[v${index}]`).join('')}xstack=inputs=${picks.length}:layout=${layout}:fill=black`, '-frames:v', '1', out])
        return await readFile(out)
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }
    const out: unknown[] = []
    for (const job of jobs) {
      const file = built.media.file(job.file_id)
      if (!file) continue
      for (const big of [false, true]) {
        const results = []
        for (let round = 0; round < 3; round += 1) {
          const judged = await agent.judge({ sheet: await sheetOf(file.path, big), action: job.action_name, shares: [], votes: 1, usage: { userId: job.owner } })
          results.push({ ok: judged.issues.length === 0, codes: reportAll(judged.issues, false).map((one) => one.code) })
        }
        out.push({ big, job: job.id, results })
      }
    }
    const outFile = process.env.A64_OUT ?? path.join(os.tmpdir(), 'a64', 'sheets.json')
    await mkdir(path.dirname(outFile), { recursive: true })
    await writeFile(outFile, JSON.stringify(out, null, 1))
    expect(out.length).toBeGreaterThan(0)
  }, 60 * 60_000)
})
