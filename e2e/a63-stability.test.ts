import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { afterAll, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../apps/api/src/app.js'
import { loadConfig } from '../apps/api/src/config.js'
import { checkFrames } from '../apps/api/src/gen/frame-check.js'
import { MagpieMintAgent } from '../apps/api/src/mint/agent/model.js'
import { reportAll } from '../apps/api/src/mint/audit-levels.js'
import type { AgentPipeline } from '../apps/api/src/mint/agent/pipeline.js'
import type { JobRow } from '../apps/api/src/gen/scheduler.js'
import type { MintFile } from '../apps/api/src/mint/types.js'

const envPath = process.env.A63_ENV
const outPath = process.env.A63_OUT
const run = promisify(execFile)

/** The saved instance is gone after teardown: only run while its DB still exists. */
function savedEnv(): Record<string, string> | undefined {
  if (envPath === undefined) return undefined
  try {
    const env = JSON.parse(readFileSync(envPath, 'utf8')) as Record<string, string>
    const password = env.ATELIER_ADMIN_PASSWORD_FILE
    return env.DB_PATH !== undefined && existsSync(env.DB_PATH) && password !== undefined && existsSync(password) ? env : undefined
  } catch {
    return undefined
  }
}
const saved = savedEnv()

/** Re-audits every surviving image and clip from an instance three times. */
describe.skipIf(saved === undefined)('audit stability', () => {
  let built: BuiltApp | undefined
  afterAll(async () => {
    await built?.app.close()
  })

  it('records three verdicts per artifact', async () => {
    for (const [key, value] of Object.entries(saved!)) process.env[key] = value
    built = await buildApp({ config: loadConfig(), logger: false })
    await built.app.ready()
    const pipeline = built.mint.pipeline as unknown as AgentPipeline
    const agent = new MagpieMintAgent(built.config, built.usage)
    const bigSheet = async (video: string): Promise<Buffer> => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'a64-sheet-'))
      try {
        const frames = await built!.media.frames(video, 4)
        const picked = [frames[0]!, frames[Math.floor(frames.length / 2)]!, frames[frames.length - 1]!]
        const inputs: string[] = []
        for (const [index, frame] of picked.entries()) {
          const file = path.join(dir, `${index}.jpg`)
          await writeFile(file, frame)
          inputs.push('-i', file)
        }
        const scaled = picked.map((_one, index) => `[${index}:v]scale=640:-2,drawtext=fontfile=/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc:text='${index + 1}':fontcolor=yellow:fontsize=28:box=1:boxcolor=black@0.6:boxborderw=5[v${index}]`).join(';')
        const layout = picked.map((_one, index) => `${index * 640}_0`).join('|')
        const out = path.join(dir, 'sheet.jpg')
        await run('ffmpeg', ['-y', ...inputs, '-filter_complex', `${scaled};${picked.map((_one, index) => `[v${index}]`).join('')}xstack=inputs=${picked.length}:layout=${layout}:fill=black`, '-frames:v', '1', out], { timeout: 60_000 })
        return await readFile(out)
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }

    const rows = built.db.raw
      .prepare(
        `SELECT j.*, a.user_id AS owner FROM gen_jobs j JOIN mint_attempts a ON a.id = j.attempt_id
         WHERE j.kind = 'image' AND (j.file_id IS NOT NULL OR j.frame_thumb_file_id IS NOT NULL)
         UNION ALL
         SELECT j.*, a.user_id AS owner FROM gen_jobs j JOIN mint_attempts a ON a.id = j.attempt_id
         WHERE j.kind = 'video' AND j.file_id IS NOT NULL`,
      )
      .all() as unknown as (JobRow & { owner: string })[]
    const out: unknown[] = []
    for (const job of rows) {
      if (job.kind === 'image') {
        const fileId = job.file_id ?? job.frame_thumb_file_id
        if (fileId === null) continue
        const verdicts = []
        for (let round = 0; round < 3; round += 1) {
          const verdict = await pipeline.imageCheck(job, fileId)
          verdicts.push({ ok: verdict.ok, reports: (verdict.reports ?? []).map((one) => one.code) })
        }
        out.push({ kind: 'image', jobId: job.id, action: job.action_name, fileId, verdicts })
      } else {
        const owner = job.owner
        const file: MintFile = { name: `${job.action_index + 1}.mp4`, sha256: '', bytes: 0, fileId: job.file_id!, action: job.action_name, durationSec: job.duration_sec }
        const verdicts = []
        for (let round = 0; round < 3; round += 1) {
          built.db.raw.prepare('UPDATE gen_jobs SET audit_result = NULL WHERE id = ?').run(job.id)
          const verdict = await pipeline.checkOutput([file], { userId: owner }, job.attempt_id)
          verdicts.push({ ok: verdict.ok, reports: (verdict.reports ?? []).map((one) => one.code) })
        }
        // Frame gate on the same cut, against the portrait it animated from.
        const portrait = built.db.raw.prepare('SELECT file_id FROM gen_jobs WHERE attempt_id = ? AND action_index = 0').get(job.attempt_id) as { file_id: string | null } | undefined
        const clip = job.file_id === null ? undefined : built.media.file(job.file_id)
        const still = portrait?.file_id == null ? undefined : built.media.file(portrait.file_id)
        const frames = []
        if (clip && still) {
          for (let round = 0; round < 3; round += 1) {
            const verdict = await checkFrames(clip.path, still.path).then((one) => ({ ok: one.ok, body: one })).catch(() => ({ ok: false, body: null }))
            frames.push({ ok: verdict.ok, body: verdict.body })
          }
        }
        const big = clip ? await bigSheet(clip.path) : undefined
        const bigVerdicts = []
        if (big) {
          for (let round = 0; round < 3; round += 1) {
            const judged = await agent.judge({ sheet: big, action: job.action_name, shares: [], usage: { userId: owner } })
            bigVerdicts.push({ ok: judged.issues.length === 0, reports: reportAll(judged.issues, false).map((one) => one.code), votes: judged.votes })
          }
        }
        out.push({ kind: 'video', jobId: job.id, action: job.action_name, fileId: job.file_id, verdicts, frames, bigVerdicts })
      }
    }
    await writeFile(outPath!, JSON.stringify(out, null, 1))
    expect(out.length).toBeGreaterThan(0)
  }, 120 * 60_000)
})
