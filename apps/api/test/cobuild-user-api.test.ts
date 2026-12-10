import { execFile } from 'node:child_process'
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async () => ({ status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }),
}))

const run = promisify(execFile)
const fake = {
  sandboxHeaders: () => ({ 'x-sandbox-key': 'k' }),
  async destroy() {},
  async pause() {},
  async run(input: { taskId: string; userId: string; command: string; env?: Record<string, string>; timeoutMs?: number }) {
    const dir = built.tasks.deps.paths.task(input.userId, input.taskId)
    const command = input.command.replaceAll('/task', dir)
    try {
      const result = await run('bash', ['-lc', command], { cwd: dir, env: { ...process.env, ...input.env }, timeout: input.timeoutMs })
      return { exitCode: 0, stdout: result.stdout, stderr: result.stderr, mode: 'sandboxd', timedOut: false }
    } catch (error) {
      const failure = error as { code?: number; stdout?: string; stderr?: string; killed?: boolean }
      return { exitCode: failure.code ?? 1, stdout: failure.stdout ?? '', stderr: failure.stderr ?? '', mode: 'sandboxd', timedOut: failure.killed === true }
    }
  },
} as unknown as import('../src/exec.js').ExecClient
const apps: BuiltApp[] = []
const dirs: string[] = []
let built: BuiltApp
let alice: string
let bob: string
let buildId: string
let cardId: string
let card2: string
let contest: string
const contestBuild = 'b2'

async function register(name: string): Promise<{ cookie: string; id: string }> {
  const res = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: name, password: 'password-123' } })
  const cookie = String(res.headers['set-cookie']).split(';')[0]!
  cookiesByUser.set(res.json().user.id as string, cookie)
  return { cookie, id: res.json().user.id as string }
}

const cookiesByUser = new Map<string, string>()

beforeAll(async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cobuild-user-api-'))
  dirs.push(dir)
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  built = await buildApp({
    config: {
      dataDir: path.join(dir, 'data'),
      storageRoot: path.join(dir, 'storage'),
      artifactsDir: path.join(dir, 'artifacts'),
      dbPath: path.join(dir, 'test.db'),
      sessionSecret: 'test-session-secret',
      previewSecret: 'test-preview-secret',
      adminPasswordFile: passwordFile,
      modelApiKey: 'test',
      testDefaults: true,
      cobuildMaxClaimsPerUser: 3,
    },
    exec: fake,
    logger: false,
  })
  await built.app.ready()
  apps.push(built)
  alice = (await register('alice')).cookie
  bob = (await register('bob')).cookie
  buildId = 'b1'
  built.db.raw
    .prepare("INSERT INTO cobuilds (id, title, brief, mode, opens_at, status, created_at, updated_at) VALUES (?, '一起下棋', '', 'long', 0, 'live', 0, 0)")
    .run(buildId)
  const template = path.join(built.config.storageRoot, 'cobuild', buildId, 'template')
  const { mkdir } = await import('node:fs/promises')
  await mkdir(path.join(template, 'public'), { recursive: true })
  await writeFile(path.join(template, 'public/index.html'), '<html><body>棋盘</body></html>')
  await run('git', ['-C', template, 'init', '-q'])
  await run('git', ['-C', template, 'config', 'user.email', 'a@b'])
  await run('git', ['-C', template, 'config', 'user.name', 'a'])
  await run('git', ['-C', template, 'add', '-A'])
  await run('git', ['-C', template, 'commit', '-qm', 'base'])
  cardId = 'c1'
  card2 = 'c2'
  contest = 'cc'
  const aliceId = (await built.db.raw.prepare('SELECT id FROM users WHERE username = ?').get('alice') as { id: string }).id
  for (const id of [cardId, card2]) {
    built.db.raw
      .prepare("INSERT INTO cobuild_cards (id, build_id, proposer_id, type, title, goal, acceptance, paths, status, created_at) VALUES (?, ?, ?, 'feature', '加悔棋', '能撤回一步', '按钮能用', '[\"public/**\"]', 'open', 0)")
      .run(id, buildId, aliceId)
  }
  built.db.raw
    .prepare("INSERT INTO cobuilds (id, title, brief, mode, opens_at, status, created_at, updated_at) VALUES (?, '换配色', '', 'long', 0, 'live', 0, 0)")
    .run(contestBuild)
  await cp(template, path.join(built.config.storageRoot, 'cobuild', contestBuild, 'template'), { recursive: true })
  built.db.raw
    .prepare("INSERT INTO cobuild_cards (id, build_id, proposer_id, type, title, goal, acceptance, paths, status, created_at) VALUES (?, ?, ?, 'contest', '换配色', '两版选一', '好看', '[\"public/**\"]', 'open', 0)")
    .run(contest, contestBuild, aliceId)
})

afterAll(async () => {
  for (const app of apps) await app.app.close().catch(() => undefined)
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const get = (url: string, cookie?: string): Promise<any> => built.app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} })
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const post = (url: string, cookie?: string, payload?: unknown): Promise<any> =>
  built.app.inject({ method: 'POST', url, headers: cookie ? { cookie } : {}, ...(payload === undefined ? {} : { payload }) } as never)

describe('public cobuild reads', () => {
  it('needs a session', async () => {
    expect((await get('/api/cobuild')).statusCode).toBe(401)
    expect((await get(`/api/cobuild/${buildId}`)).statusCode).toBe(401)
    expect((await post(`/api/cobuild/${buildId}/cards/${cardId}/claim`)).statusCode).toBe(401)
  })

  it('returns the board with the claimant once a card is taken', async () => {
    const claimed = await post(`/api/cobuild/${buildId}/cards/${cardId}/claim`, alice)
    expect(claimed.statusCode, claimed.body).toBe(201)
    const detail = await get(`/api/cobuild/${buildId}`, bob)
    expect(detail.statusCode).toBe(200)
    const card = (detail.json().cards as { id: string; status: string; claimant: string }[]).find((row) => row.id === cardId)!
    expect(card.status).toBe('claimed')
    expect(card.claimant).toBe('alice')
  })

  it('tells the claimant, and only them, which claim and side chat are theirs', async () => {
    const taken = await post(`/api/cobuild/${buildId}/cards/${cardId}/claim`, alice)
    expect(taken.statusCode).toBe(409)
    const mine = (await get(`/api/cobuild/${buildId}`, alice)).json().mine as { claimId: string; cardId: string; sideTaskId: string; deadlineAt: string }
    expect(mine.cardId).toBe(cardId)
    expect(mine.sideTaskId).not.toBe('')
    expect(Number.isNaN(Date.parse(mine.deadlineAt))).toBe(false)
    expect((await get(`/api/cobuild/${buildId}`, bob)).json().mine).toBeNull()
    expect((await post(`/api/cobuild/claims/${mine.claimId}/release`, bob)).statusCode).toBe(403)
  })

  it('keeps a closed build readable but not claimable', async () => {
    built.db.raw.prepare("UPDATE cobuilds SET status = 'closed' WHERE id = ?").run(buildId)
    expect((await get(`/api/cobuild/${buildId}`, bob)).statusCode).toBe(200)
    const claim = await post(`/api/cobuild/${buildId}/cards/${card2}/claim`, bob)
    expect(claim.statusCode, claim.body).toBe(409)
    expect(claim.json().error.code).toBe('ended')
    const propose = await post(`/api/cobuild/${buildId}/cards`, bob, { type: 'feature', title: 'x', goal: 'y', acceptance: 'z', paths: ['public/**'], size: 'S' })
    expect(propose.statusCode).toBe(409)
    expect(propose.json().error.code).toBe('ended')
  })

  it('answers a missing build separately from an ended one', async () => {
    const missing = await get('/api/cobuild/nope', bob)
    expect(missing.statusCode).toBe(404)
    expect(missing.json().error.code).toBe('not_found')
  })
})

describe('voting', () => {
  let voteId: string

  beforeAll(() => {
    built.db.raw.prepare("UPDATE cobuilds SET status = 'live' WHERE id = ?").run(buildId)
    voteId = (built.cobuild.openVote(buildId, {
      kind: 'next',
      options: [
        { id: 'a', label: '加悔棋', description: '先做悔棋' },
        { id: 'b', label: '加计时', description: '先做计时' },
      ],
    }) as { id: string }).id
  })

  it('shows counts and the caller ballot', async () => {
    const voted = await post(`/api/cobuild/votes/${voteId}/ballot`, alice, { optionId: 'a' })
    expect(voted.statusCode, voted.body).toBe(200)
    const vote = (await get(`/api/cobuild/votes/${voteId}`, alice)).json().vote as { counts: { optionId: string; n: number }[]; myOptionId: string | null }
    expect(vote.myOptionId).toBe('a')
    expect(vote.counts).toContainEqual({ optionId: 'a', n: 1 })
    expect(((await get(`/api/cobuild/votes/${voteId}`, bob)).json().vote as { myOptionId: string | null }).myOptionId).toBeNull()
  })

  it('rejects a second ballot and a bad option', async () => {
    const again = await post(`/api/cobuild/votes/${voteId}/ballot`, alice, { optionId: 'b' })
    expect(again.statusCode).toBe(409)
    expect(again.json().error.code).toBe('already_voted')
    const bad = await post(`/api/cobuild/votes/${voteId}/ballot`, bob, { optionId: 'zzz' })
    expect(bad.statusCode).toBe(400)
    expect(bad.json().error.code).toBe('invalid_input')
  })

  it('counts each voter once in the detail view', async () => {
    await post(`/api/cobuild/votes/${voteId}/ballot`, bob, { optionId: 'b' })
    const detail = await get(`/api/cobuild/${buildId}`, alice)
    const vote = (detail.json().votes as { id: string; counts: { optionId: string; n: number }[]; myOptionId: string | null }[]).find((row) => row.id === voteId)!
    expect(vote.myOptionId).toBe('a')
    expect(vote.counts.find((row) => row.optionId === 'b')?.n).toBe(1)
  })

  it('refuses a ballot once the build ended', async () => {
    built.db.raw.prepare("UPDATE cobuilds SET status = 'closed' WHERE id = ?").run(buildId)
    const res = await post(`/api/cobuild/votes/${voteId}/ballot`, alice, { optionId: 'a' })
    expect(res.statusCode).toBe(409)
    expect(res.json().error.code).toBe('ended')
    built.db.raw.prepare("UPDATE cobuilds SET status = 'live' WHERE id = ?").run(buildId)
  })

  it('answers a missing vote with 404', async () => {
    expect((await get('/api/cobuild/votes/nope', alice)).statusCode).toBe(404)
  })
})

describe('release permission', () => {
  it('only lets the claimant release', async () => {
    const claim = await post(`/api/cobuild/${buildId}/cards/${card2}/claim`, bob)
    expect(claim.statusCode, claim.body).toBe(201)
    const claimId = claim.json().claimId as string
    const other = await post(`/api/cobuild/claims/${claimId}/release`, alice)
    expect(other.statusCode).toBe(403)
    const own = await post(`/api/cobuild/claims/${claimId}/release`, bob)
    expect(own.statusCode).toBe(200)
  })
})


describe('errors that name the missing thing', () => {
  it('returns 404 for an unknown vote and an unknown card', async () => {
    const vote = await post('/api/cobuild/votes/nope/ballot', alice, { optionId: 'a' })
    expect(vote.statusCode).toBe(404)
    expect(vote.json().error.code).toBe('not_found')
    const card = await post(`/api/cobuild/${buildId}/cards/nope/claim`, alice)
    expect(card.statusCode).toBe(404)
    expect(card.json().error.code).toBe('not_found')
  })
})

describe('contest cards', () => {
  it('lets up to five people claim one card and rejects the sixth', async () => {
    const cookies = [alice, bob]
    for (const name of ['carol', 'dave', 'erin', 'frank']) cookies.push((await register(name)).cookie)
    for (let index = 0; index < 5; index += 1) {
      const res = await post(`/api/cobuild/${contestBuild}/cards/${contest}/claim`, cookies[index])
      expect(res.statusCode, res.body).toBe(201)
    }
    const sixth = await post(`/api/cobuild/${contestBuild}/cards/${contest}/claim`, cookies[5])
    expect(sixth.statusCode).toBe(409)
    expect(sixth.json().error.code).toBe('contest_full')
  })

  it('refuses a contest card that is not open', async () => {
    for (const status of ['proposed', 'done']) {
      built.db.raw.prepare('UPDATE cobuild_cards SET status = ? WHERE id = ?').run(status, contest)
      const res = await post(`/api/cobuild/${contestBuild}/cards/${contest}/claim`, (await register(`state-${status}`)).cookie)
      expect(res.statusCode).toBe(409)
      expect(res.json().error.code).toBe('conflict')
    }
    built.db.raw.prepare("UPDATE cobuild_cards SET status = 'open' WHERE id = ?").run(contest)
  })

  it('keeps the other claimers when one releases a contest card', async () => {
    const rows = built.db.raw.prepare('SELECT id, user_id FROM cobuild_claims WHERE card_id = ? AND released_at IS NULL').all(contest) as { id: string; user_id: string }[]
    expect(rows.length).toBe(5)
    const leaver = await register('ivan')
    const claim = await post(`/api/cobuild/${contestBuild}/cards/${contest}/claim`, leaver.cookie)
    expect(claim.statusCode).toBe(409)
    const first = rows[0]!
    const release = await post(`/api/cobuild/claims/${first.id}/release`, cookiesFor(first.user_id))
    expect(release.statusCode, release.body).toBe(200)
    expect((built.db.raw.prepare('SELECT COUNT(*) AS n FROM cobuild_claims WHERE card_id = ? AND released_at IS NULL').get(contest) as { n: number }).n).toBe(4)
    const sixth = await post(`/api/cobuild/${contestBuild}/cards/${contest}/claim`, leaver.cookie)
    expect(sixth.statusCode, sixth.body).toBe(201)
  })
})

function cookiesFor(userId: string): string {
  return cookiesByUser.get(userId)!
}

describe('vote fields and deadlines', () => {
  it('uses ISO closesAt and parses result in both views', async () => {
    built.db.raw.prepare("UPDATE cobuild_votes SET status = 'closed' WHERE build_id = ? AND status = 'open'").run(buildId)
    const vote = built.cobuild.openVote(buildId, {
      kind: 'next',
      options: [
        { id: 'a', label: '甲', description: '选甲' },
        { id: 'b', label: '乙', description: '选乙' },
      ],
    }) as { id: string }
    const one = (await get(`/api/cobuild/votes/${vote.id}`, alice)).json().vote as { closesAt: string; result: unknown }
    expect(one.closesAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    await built.cobuild.closeVote(vote.id)
    const detailVote = ((await get(`/api/cobuild/${buildId}`, alice)).json().votes as { id: string; result: { winner: string } }[]).find((row) => row.id === vote.id)!
    expect(detailVote.result.winner).toBeTruthy()
    expect((await get('/api/cobuild/nope/votes', alice)).statusCode).toBe(404)
  })

  it('refuses a ballot after closes_at even before the sweep', async () => {
    built.db.raw.prepare("UPDATE cobuild_votes SET status = 'closed' WHERE build_id = ? AND status = 'open'").run(buildId)
    const vote = built.cobuild.openVote(buildId, {
      kind: 'next',
      options: [
        { id: 'a', label: '甲', description: '选甲' },
        { id: 'b', label: '乙', description: '选乙' },
      ],
    }) as { id: string }
    built.db.raw.prepare('UPDATE cobuild_votes SET closes_at = ? WHERE id = ?').run(Date.now() - 1, vote.id)
    const res = await post(`/api/cobuild/votes/${vote.id}/ballot`, bob, { optionId: 'a' })
    expect(res.statusCode).toBe(409)
    expect(res.json().error.code).toBe('conflict')
  })
})

describe('next step permission', () => {
  it('rejects a plain user posting the official lead task', async () => {
    built.db.raw
      .prepare("INSERT INTO tasks (id, user_id, title, prompt, status, created_at, updated_at, cobuild_role) VALUES ('lead-task', ?, 't', 'p', 'queued', 0, 0, 'lead')")
      .run(userIdOf('alice'))
    built.db.raw.prepare("UPDATE cobuilds SET lead_task_id = 'lead-task' WHERE id = ?").run(buildId)
    const outsider = await post(`/api/cobuild/${buildId}/next`, bob, { taskId: 'lead-task', next: 'x' })
    expect(outsider.statusCode).toBe(403)
    const res = await post(`/api/cobuild/${buildId}/next`, alice, { taskId: 'lead-task', next: '下一步' })
    expect(res.statusCode, res.body).toBe(200)
  })
})

describe('contract shape', () => {
  it('answers a submit with status checking and a no-change submit with 409', async () => {
    const claim = built.db.raw.prepare('SELECT side_task_id AS task FROM cobuild_claims WHERE user_id = ? AND released_at IS NULL').get(userIdOf('alice')) as { task: string }
    expect((await post('/api/cobuild/submissions', alice, { sideTaskId: claim.task, description: '空' })).statusCode).toBe(409)
    const dir = built.tasks.deps.paths.task(userIdOf('alice'), claim.task)
    await (await import('node:fs/promises')).writeFile(path.join(dir, 'public/x.txt'), 'x')
    const res = await post('/api/cobuild/submissions', alice, { sideTaskId: claim.task, description: '加文件' })
    expect(res.statusCode, res.body).toBe(202)
    expect((res.json() as { status: string }).status).toBe('checking')
  })

  it('rejects an unknown card size', async () => {
    const res = await post(`/api/cobuild/${buildId}/cards`, bob, { type: 'feature', title: 'x', goal: 'y', acceptance: 'z', paths: ['public/**'], size: 'L' })
    expect(res.statusCode).toBe(400)
  })

  it('returns hall_next in the lobby and detail', async () => {
    const res = await post(`/api/cobuild/${buildId}/next`, alice, { taskId: 'lead-task', next: '先做悔棋' })
    expect(res.statusCode, res.body).toBe(200)
    const lobby = (await get('/api/cobuild', bob)).json().builds as { id: string; next: string }[]
    expect(lobby.find((row) => row.id === buildId)?.next).toBe('先做悔棋')
    const detail = (await get(`/api/cobuild/${buildId}`, bob)).json().build as { next: string }
    expect(detail.next).toBe('先做悔棋')
  })

  it('refuses writes on a closed build and unknown notes', async () => {
    built.db.raw.prepare("UPDATE cobuilds SET status = 'closed' WHERE id = ?").run(buildId)
    try {
      expect((await post(`/api/cobuild/${buildId}/cards/${cardId}/like`, bob)).statusCode).toBe(409)
      expect((await post(`/api/cobuild/${buildId}/cards/${cardId}/notes`, bob, { text: 'x' })).statusCode).toBe(409)
    } finally {
      built.db.raw.prepare("UPDATE cobuilds SET status = 'live' WHERE id = ?").run(buildId)
    }
    expect((await get('/api/cobuild/cards/nope/notes', bob)).statusCode).toBe(404)
  })

  it('releases a second time with 409 and unknown with 404', async () => {
    const claimed = await post(`/api/cobuild/${buildId}/cards/${card2}/claim`, bob)
    expect(claimed.statusCode, claimed.body).toBe(201)
    const claim = { id: claimed.json().claimId as string }
    expect((await post(`/api/cobuild/claims/${claim.id}/release`, bob)).statusCode).toBe(200)
    expect((await post(`/api/cobuild/claims/${claim.id}/release`, bob)).statusCode).toBe(409)
    expect((await post('/api/cobuild/claims/nope/release', bob)).statusCode).toBe(404)
  })

  it('maps reports to body and ISO createdAt', async () => {
    built.db.raw.prepare("INSERT INTO cobuild_reports (id, build_id, kind, body_md, created_at) VALUES ('r1', ?, 'battle', '打完了', ?)").run(buildId, Date.now())
    const reports = (await get(`/api/cobuild/${buildId}`, bob)).json().reports as { body: string; createdAt: string; body_md?: string }[]
    const report = reports.find((row) => (row as { id?: string }).id === 'r1')!
    expect(report.body).toBe('打完了')
    expect(report.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(report.body_md).toBeUndefined()
  })

  it('hides a draft build from plain users', async () => {
    built.db.raw.prepare("UPDATE cobuilds SET status = 'draft' WHERE id = ?").run(buildId)
    try {
      expect((await get(`/api/cobuild/${buildId}`, bob)).statusCode).toBe(404)
    } finally {
      built.db.raw.prepare("UPDATE cobuilds SET status = 'live' WHERE id = ?").run(buildId)
    }
  })
})

function userIdOf(name: string): string {
  return (built.db.raw.prepare('SELECT id FROM users WHERE username = ?').get(name) as { id: string }).id
}

describe('races and permission edges', () => {
  it('lets one of two racing claimers win a card', async () => {
    const grace = (await register('grace')).cookie
    const heidi = (await register('heidi')).cookie
    const card = 'race'
    built.db.raw
      .prepare("INSERT INTO cobuild_cards (id, build_id, proposer_id, type, title, goal, acceptance, paths, status, created_at) VALUES (?, ?, ?, 'feature', '抢', 'x', 'y', '[\"public/**\"]', 'open', 0)")
      .run(card, buildId, userIdOf('grace'))
    const results = await Promise.all([
      post(`/api/cobuild/${buildId}/cards/${card}/claim`, grace),
      post(`/api/cobuild/${buildId}/cards/${card}/claim`, heidi),
    ])
    expect(results.map((res) => res.statusCode).sort()).toEqual([201, 409])
  })

  it('lets one of two racing ballots count', async () => {
    built.db.raw.prepare("UPDATE cobuild_votes SET status = 'closed' WHERE build_id = ? AND status = 'open'").run(buildId)
    const vote = built.cobuild.openVote(buildId, {
      kind: 'next',
      options: [
        { id: 'a', label: '甲', description: '选甲' },
        { id: 'b', label: '乙', description: '选乙' },
      ],
    }) as { id: string }
    const results = await Promise.all([
      post(`/api/cobuild/votes/${vote.id}/ballot`, alice, { optionId: 'a' }),
      post(`/api/cobuild/votes/${vote.id}/ballot`, alice, { optionId: 'b' }),
    ])
    expect(results.map((res) => res.statusCode).sort()).toEqual([200, 409])
    expect(results.map((res) => res.json().error?.code).filter(Boolean)).toEqual(['already_voted'])
    expect((built.db.raw.prepare('SELECT COUNT(*) AS n FROM cobuild_ballots WHERE vote_id = ? AND user_id = ?').get(vote.id, userIdOf('alice')) as { n: number }).n).toBe(1)
  })

  it('refuses a ballot on a closed vote and an admin route for plain users', async () => {
    built.db.raw.prepare("UPDATE cobuild_votes SET status = 'closed' WHERE build_id = ? AND status = 'open'").run(buildId)
    const vote = built.cobuild.openVote(buildId, {
      kind: 'next',
      options: [
        { id: 'a', label: '甲', description: '选甲' },
        { id: 'b', label: '乙', description: '选乙' },
      ],
    }) as { id: string }
    built.db.raw.prepare("UPDATE cobuild_votes SET status = 'closed' WHERE id = ?").run(vote.id)
    const closed = await post(`/api/cobuild/votes/${vote.id}/ballot`, bob, { optionId: 'a' })
    expect(closed.statusCode).toBe(409)
    expect(closed.json().error.code).toBe('conflict')
    expect((await post(`/api/admin/cobuild/${buildId}/open-check`, bob)).statusCode).toBe(403)
  })
})
