import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { afterAll, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../apps/api/src/app.js'
import { loadConfig } from '../apps/api/src/config.js'
import { MagpieMintAgent } from '../apps/api/src/mint/agent/model.js'

const envPath = process.env.A64_ENV
const outPath = process.env.A64_OUT
const run = promisify(execFile)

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

/** One full re-vote of every version's final verdict; compares with the stored one. */
describe.skipIf(saved === undefined)('vote recheck', () => {
  let built: BuiltApp | undefined
  afterAll(async () => {
    await built?.app.close()
  })

  it('re-votes every final verdict once', async () => {
    for (const [key, value] of Object.entries(saved!)) process.env[key] = value
    built = await buildApp({ config: loadConfig(), logger: false })
    await built.app.ready()
    const agent = new MagpieMintAgent(built.config, built.usage)
    const drafts = built.db.raw
      .prepare(
        `SELECT d.id, d.check_result, d.order_id, a.id AS attempt_id, a.user_id, a.error_category
         FROM mint_drafts d
         JOIN mint_orders o ON o.id = d.order_id
         JOIN mint_attempts a ON a.id = d.attempt_id
         WHERE o.kind = 'character'
         ORDER BY o.created_at, d.created_at`,
      )
      .all() as unknown as { id: string; check_result: string; order_id: string; attempt_id: string; user_id: string; error_category: string | null }[]
    const sheet = async (clip: string): Promise<Buffer> => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'a64-revote-'))
      try {
        const inputs: string[] = []
        for (const [index, part] of [0.04, 0.2, 0.38, 0.56, 0.74, 0.95].entries()) {
          const dest = path.join(dir, `${index}.jpg`)
          await run('ffmpeg', ['-v', 'error', '-y', '-ss', String(part), '-i', clip, '-frames:v', '1', '-vf', 'scale=320:-2', dest])
          inputs.push('-i', dest)
        }
        const graph = [0, 1, 2, 3, 4, 5].map((index) => `[${index}:v]drawtext=fontfile=/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc:text='${index + 1}':fontcolor=yellow:fontsize=22:box=1:boxcolor=black@0.6:boxborderw=4[v${index}]`).join(';')
        const layout = [0, 1, 2, 3, 4, 5].map((index) => `${(index % 3) * 320}_${Math.floor(index / 3) * 100}`).join('|')
        const out = path.join(dir, 'sheet.jpg')
        await run('ffmpeg', ['-v', 'error', '-y', ...inputs, '-filter_complex', `${graph};${[0, 1, 2, 3, 4, 5].map((index) => `[v${index}]`).join('')}xstack=inputs=6:layout=${layout}:fill=black`, '-frames:v', '1', out])
        return await readFile(out)
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }
    const out: unknown[] = []
    for (const draft of drafts) {
      const check = JSON.parse(draft.check_result || '{}') as { ok?: boolean }
      const original = check.ok === true
      const jobs = built.db.raw.prepare('SELECT kind, action_index, state, file_id, frame_thumb_file_id FROM gen_jobs WHERE attempt_id = ? ORDER BY action_index').all(draft.attempt_id) as unknown as {
        kind: string
        action_index: number
        state: string
        file_id: string | null
        frame_thumb_file_id: string | null
      }[]
      const image = [...jobs].reverse().find((job) => job.kind === 'image' && (job.file_id || job.frame_thumb_file_id))
      const video = [...jobs].reverse().find((job) => job.kind === 'video' && (job.file_id || job.frame_thumb_file_id))
      const blockedImage = draft.error_category === 'image_audit'
      const source = original ? (video ?? image) : blockedImage ? image : (video ?? image)
      const id = source?.file_id ?? source?.frame_thumb_file_id
      if (!id) {
        out.push({ draft: draft.id, original, revote: null, votes: null })
        continue
      }
      const row = built.db.raw.prepare('SELECT path FROM gen_files WHERE id = ?').get(id) as { path: string } | undefined
      if (!row) {
        out.push({ draft: draft.id, original, revote: null, votes: null })
        continue
      }
      const action = jobs.find((job) => job.file_id === id)?.action_index ?? 0
      let issues: string[]
      let votes: number
      if (row.path.endsWith('.mp4')) {
        const judged = await agent.judge({ sheet: await sheet(row.path), action: String(action), shares: [], usage: { userId: draft.user_id } })
        issues = judged.issues
        votes = judged.votes.length
      } else {
        const judged = await agent.judgeImage({ image: await readFile(row.path), mime: 'image/webp', usage: { userId: draft.user_id } })
        issues = judged.issues
        votes = judged.votes.length
      }
      out.push({ draft: draft.id, order: draft.order_id, original, revote: issues.length === 0, votes })
    }
    await writeFile(outPath!, JSON.stringify(out, null, 1))
    expect(out.length).toBeGreaterThan(0)
  }, 30 * 60_000)
})
