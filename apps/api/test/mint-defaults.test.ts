import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { admin, balance, call, cleanup, errorCode, fakeAgent, FakeBackend, grant, guest, harness, makeAudioClip, makeClip, user, userIdOf } from './mint-helpers.js'
import { Defaults } from '../src/gen/defaults.js'
import { ensureBlindMachines } from '../src/mint/blind-seed.js'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGO8IyLCQApgIkn1qIZRDUNKAwBPPQEk9Gy6AQAAAABJRU5ErkJggg==',
  'base64',
)

afterEach(cleanup)

interface Role {
  id: string
  name: string
  pending?: boolean
  unlisted?: boolean
  edition?: number
  price?: number
  turnaround?: boolean
  voice?: string
  voiceName?: string
  audio?: boolean
  signature?: string
}

/** Material dirs with a roster; `unlisted` keeps the dir but drops the entry. */
async function dirWith(roles: Role[], potions: Role[] = []): Promise<{ characters: string; potions: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'atelier-defaults-'))
  const write = async (kind: 'characters' | 'potions', rows: Role[]): Promise<string> => {
    const dir = path.join(root, kind)
    await mkdir(dir, { recursive: true })
    for (const row of rows) {
      const folder = path.join(dir, row.id)
      await mkdir(folder, { recursive: true })
      await writeFile(path.join(folder, 'portrait.png'), PNG)
      if (row.turnaround) await writeFile(path.join(folder, 'turnaround.png'), PNG)
      const clip = kind === 'characters' ? 'idle' : 'shine'
      await writeFile(path.join(folder, `${clip}.mp4`), await readFile(row.audio ? await makeAudioClip(folder) : await makeClip(folder)))
      const signed = kind === 'characters' && row.signature !== undefined
      if (signed) await writeFile(path.join(folder, 'signature.mp4'), await readFile(row.audio ? await makeAudioClip(folder) : await makeClip(folder)))
      await writeFile(
        path.join(folder, 'manifest.json'),
        JSON.stringify({
          id: row.id,
          name: row.name,
          animal: 'cat',
          portrait: 'portrait.png',
          clips: { [clip]: `${clip}.mp4`, ...(signed ? { signature: 'signature.mp4' } : {}) },
          source: 'test',
          ...(row.pending ? { pending: true } : {}),
          ...(row.turnaround ? { turnaround: 'turnaround.png' } : {}),
          ...(row.voice === undefined ? {} : { voice: row.voice }),
          ...(row.voiceName === undefined ? {} : { voiceName: row.voiceName }),
          ...(row.signature === undefined ? {} : { signature: { name: row.signature, durationSec: 4, motion: 'nod off' } }),
          ...(kind === 'potions' ? { actions: [{ name: '发光', durationSec: 3, motion: 'glow' }] } : {}),
        }),
      )
    }
    await writeFile(
      path.join(dir, 'index.json'),
      JSON.stringify({
        [kind === 'characters' ? 'characters' : 'potions']: rows
          .filter((row) => !row.unlisted)
          .map((row, order) => ({
            id: row.id,
            name: row.name,
            order,
            ...(row.pending ? { pending: true } : {}),
            ...(row.edition === undefined ? {} : { edition: row.edition }),
            ...(row.price === undefined ? {} : { price: row.price }),
            ...(row.turnaround ? { turnaround: 'turnaround.png' } : {}),
          })),
      }),
    )
    return dir
  }
  return { characters: await write('characters', roles), potions: await write('potions', potions) }
}

async function setup(roles: Role[], potions: Role[] = [], options: { agent?: ReturnType<typeof fakeAgent>; backends?: FakeBackend[] } = {}) {
  const dirs = await dirWith(roles, potions)
  const built = await harness({
    defaultsDir: dirs.characters,
    potionsDir: dirs.potions,
    ...(options.agent ? { agent: options.agent } : {}),
    ...(options.backends ? { backends: options.backends } : {}),
  })
  await built.defaults.ensure()
  ensureBlindMachines(built.db)
  const adminCookie = await admin(built)
  const alice = await user(built, adminCookie, 'alice')
  return { built, adminCookie, alice, dirs }
}

describe('starter cats', () => {
  it('offers the three starter cats in order and picks one once', async () => {
    const { built, adminCookie, alice } = await setup([
      { id: 'cat', name: '灰猫' },
      { id: 'puppy', name: '小狗' },
      { id: 'cat-white', name: '白猫', pending: true },
      { id: 'calico', name: '三花猫' },
    ])
    const bob = await user(built, adminCookie, 'bob')
    const view = (await call(built, 'GET', '/api/mint/starter', alice)).json() as {
      available: boolean
      picked: string | null
      roles: { id: string; name: string; clips: unknown[] }[]
    }
    expect(view.available).toBe(true)
    expect(view.picked).toBeNull()
    expect(view.roles.map((role) => role.id)).toEqual(['calico', 'cat-white', 'cat'])
    expect(view.roles[1]!.clips.length).toBeGreaterThan(0)

    const guestCookie = await guest(built)
    expect(((await call(built, 'GET', '/api/mint/starter', guestCookie)).json() as { available: boolean }).available).toBe(true)
    expect((await call(built, 'POST', '/api/mint/starter/cat-white', guestCookie)).statusCode).toBe(201)
    expect(((await call(built, 'GET', '/api/mint/starter', guestCookie)).json() as { available: boolean }).available).toBe(false)

    const picked = await call(built, 'POST', '/api/mint/starter/calico', alice)
    expect(picked.statusCode, picked.body).toBe(201)
    expect(picked.json().pet).toMatchObject({ characterId: 'calico', via: 'default' })
    expect(errorCode(await call(built, 'POST', '/api/mint/starter/cat', alice))).toBe('starter_taken')
    expect(((await call(built, 'GET', '/api/mint/starter', alice)).json() as { available: boolean; picked: string }).available).toBe(false)
    expect(((await call(built, 'GET', '/api/mint/starter', alice)).json() as { picked: string }).picked).toBe('calico')
    const issued = built.db.raw.prepare('SELECT issued FROM item_definitions WHERE id = ?').get('calico') as { issued: number }
    expect(issued.issued).toBe(1)
    expect((await call(built, 'POST', '/api/mint/starter/cat', bob)).statusCode).toBe(201)
    expect(errorCode(await call(built, 'POST', '/api/mint/starter/nope', bob))).toBe('invalid_input')
    expect((await call(built, 'GET', '/api/mint/starter', bob)).json()).toMatchObject({ available: false })
  })

  it('drops old voice and audio markers on sync and keeps the version', async () => {
    const { built, alice, dirs } = await setup([{ id: 'cat', name: '灰猫', voice: 'two soft little mews.', voiceName: '软喵', audio: true, signature: '歪头' }])
    const item = (await call(built, 'GET', '/api/mint/items/cat', alice)).json().item as {
      version: number
      manifest: Record<string, unknown>
      clips: { name: string; audio?: boolean }[]
    }
    expect(item.manifest.voice).toBeUndefined()
    expect(item.manifest.voiceName).toBeUndefined()
    expect(item.clips.every((clip) => clip.audio === undefined)).toBe(true)
    const picked = (await call(built, 'POST', '/api/mint/starter/cat', alice)).json().pet as { id: string }
    const pet = (await call(built, 'GET', '/api/mint/pets', alice)).json().pets as { id: string; character: Record<string, unknown> }[]
    expect(pet.find((one) => one.id === picked.id)!.character.voiceName).toBeUndefined()

    const file = path.join(dirs.characters, 'cat', 'manifest.json')
    const manifest = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    await writeFile(file, JSON.stringify({ ...manifest, voice: 'one long low hum.', voiceName: '低哼' }))
    await new Defaults(built.db, built.media, { characters: dirs.characters, potions: dirs.potions }).ensure()
    const after = built.db.raw.prepare('SELECT manifest, version FROM item_definitions WHERE id = ?').get('cat') as { manifest: string; version: number }
    expect(JSON.parse(after.manifest).voice).toBeUndefined()
    expect(after.version).toBe(item.version)
  })

  it('repoints old transforms, reuse and job refs when a default clip changes', async () => {
    const { built, alice, dirs } = await setup([{ id: 'cat', name: '灰猫', audio: true, signature: '歪头' }])
    const item = (await call(built, 'GET', '/api/mint/items/cat', alice)).json().item as { clips: { name: string; fileId: string }[] }
    const oldId = item.clips.find((clip) => clip.name === 'idle.mp4')!.fileId
    const oldPoster = (built.db.raw.prepare("SELECT id FROM gen_files WHERE item_id = 'cat' AND name = 'idle.jpg'").get() as { id: string }).id
    const oldPath = (built.db.raw.prepare('SELECT path FROM gen_files WHERE id = ?').get(oldId) as { path: string }).path
    const previewPath = path.join(path.dirname(oldPath), 'preview.mp4')
    const smallPath = path.join(path.dirname(oldPath), 'small.webp')
    await writeFile(previewPath, await readFile(oldPath))
    await writeFile(smallPath, await readFile(oldPath))
    built.db.raw
      .prepare("INSERT INTO gen_files (id, path, name, mime, bytes, sha256, item_id, created_at) VALUES ('pre', ?, 'preview.mp4', 'video/mp4', 1, 'p', 'cat', 0), ('sm', ?, 'small.webp', 'image/webp', 1, 's', 'cat', 0)")
      .run(previewPath, smallPath)
    const petId = ((await call(built, 'POST', '/api/mint/starter/cat', alice)).json().pet as { id: string }).id
    const userId = await userIdOf(built, 'alice')
    const attemptId = randomUUID()
    const jobId = randomUUID()
    const clipJson = JSON.stringify([{ name: 'idle.mp4', fileId: oldId, url: `/api/mint/media/${oldId}` }])
    built.db.raw
      .prepare("INSERT INTO mint_attempts (id, order_id, user_id, ordinal, plan, planned, state, created_at) VALUES (?, NULL, ?, 1, '{}', 1, 'done', 0)")
      .run(attemptId, userId)
    built.db.raw
      .prepare("INSERT INTO gen_jobs (id, attempt_id, pet_id, action_index, run, action_name, motion, duration_sec, prompt, seed, portrait_file, kind, state, file_id, preview_file_id, small_file_id, cover_file_id, ref_file_id, created_at) VALUES (?, ?, '', 0, 1, '待机', 'The character rocks.', 3, 'p', '1', ?, 'video', 'done', ?, 'pre', 'sm', ?, ?, 0)")
      .run(jobId, attemptId, oldId, oldId, oldPoster, oldId)
    built.db.raw
      .prepare("INSERT INTO clip_reuse (id, character_id, transform_id, status, source, clips, created_at) VALUES ('r1', 'cat', 'cat', 'ready', 'showcase', ?, 0)")
      .run(clipJson)
    built.db.raw
      .prepare("INSERT INTO pet_transforms (id, pet_id, transform_id, potion_id, clips, public, reuse_id, created_at) VALUES ('pt1', ?, 'cat', NULL, ?, 0, 'r1', 0)")
      .run(petId, clipJson)

    await writeFile(path.join(dirs.characters, 'cat', 'idle.mp4'), await readFile(await makeClip(dirs.characters)))
    await new Defaults(built.db, built.media, { characters: dirs.characters, potions: dirs.potions }).ensure()

    const fresh = (await call(built, 'GET', '/api/mint/items/cat', alice)).json().item as { clips: { name: string; fileId: string }[] }
    const newId = fresh.clips.find((clip) => clip.name === 'idle.mp4')!.fileId
    expect(newId).not.toBe(oldId)
    const pet = (await call(built, 'GET', '/api/mint/pets', alice)).json().pets as { id: string; unlocked: { clips: { fileId: string; url: string }[] }[] }[]
    expect(pet.find((one) => one.id === petId)!.unlocked[0]!.clips[0]!.fileId).toBe(newId)
    expect(pet.find((one) => one.id === petId)!.unlocked[0]!.clips[0]!.url).toContain(newId)
    expect((await call(built, 'GET', `/api/mint/media/${newId}`, alice)).statusCode).toBe(200)
    expect((await call(built, 'GET', `/api/mint/media/${oldId}`, alice)).statusCode).toBe(404)

    const job = built.db.raw.prepare('SELECT file_id, preview_file_id, small_file_id, cover_file_id, ref_file_id, portrait_file FROM gen_jobs WHERE id = ?').get(jobId) as Record<string, string>
    expect(job.preview_file_id).toBe('pre')
    expect(job.small_file_id).toBe('sm')
    expect((await call(built, 'GET', '/api/mint/media/pre', alice)).statusCode).toBe(200)
    expect((await call(built, 'GET', '/api/mint/media/sm', alice)).statusCode).toBe(200)
    expect(job.file_id).toBe(newId)
    expect(job.ref_file_id).toBe(newId)
    expect(job.portrait_file).toBe(newId)
    expect(job.cover_file_id).not.toBe(oldPoster)
    expect((await call(built, 'GET', `/api/mint/media/${job.cover_file_id}`, alice)).statusCode).toBe(200)
    const reuse = built.db.raw.prepare("SELECT clips FROM clip_reuse WHERE id = 'r1'").get() as { clips: string }
    expect(reuse.clips).toContain(newId)
    expect(reuse.clips).not.toContain(oldId)
  })

  it('renames platform items and untouched pets when the defaults name changes', async () => {
    const { built, alice, dirs } = await setup([{ id: 'cat', name: '灰猫' }])
    const aliceId = await userIdOf(built, 'alice')
    const now = Date.now()
    built.db.raw
      .prepare("INSERT INTO pets (id, owner_id, character_id, name, via, source, status, created_at) VALUES ('keep', ?, 'cat', '灰猫', 'mint', 'cat', 'active', ?), ('mine', ?, 'cat', '咪咪', 'mint', 'cat', 'active', ?)")
      .run(aliceId, now, aliceId, now)

    const manifestFile = path.join(dirs.characters, 'cat', 'manifest.json')
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8')) as Record<string, unknown>
    await writeFile(manifestFile, JSON.stringify({ ...manifest, name: '小灰' }))
    const indexFile = path.join(dirs.characters, 'index.json')
    const index = JSON.parse(await readFile(indexFile, 'utf8')) as { characters: { id: string; name: string }[] }
    index.characters[0]!.name = '小灰'
    await writeFile(indexFile, JSON.stringify(index))

    await new Defaults(built.db, built.media, { characters: dirs.characters, potions: dirs.potions }).ensure()

    const item = (await call(built, 'GET', '/api/mint/items/cat', alice)).json().item as { manifest: { name: string } }
    expect(item.manifest.name).toBe('小灰')
    const rows = built.db.raw.prepare("SELECT id, name FROM pets WHERE character_id = 'cat' ORDER BY id").all() as { id: string; name: string }[]
    expect(rows).toEqual([{ id: 'keep', name: '小灰' }, { id: 'mine', name: '咪咪' }])
  })

  it('lets a user who already owns a starter cat keep playing without a second pick', async () => {
    const { built, adminCookie, alice } = await setup([{ id: 'cat', name: '灰猫' }, { id: 'calico', name: '三花猫' }])
    expect((await call(built, 'POST', '/api/mint/starter/cat', alice)).statusCode).toBe(201)
    const view = (await call(built, 'GET', '/api/mint/starter', alice)).json() as { available: boolean; picked: string }
    expect(view).toMatchObject({ available: false, picked: 'cat' })
    expect((await call(built, 'POST', '/api/mint/starter/calico', alice)).statusCode).toBe(409)
    void adminCookie
  })

  it('serves starter media while the cat is still pending', async () => {
    const { built, alice } = await setup([{ id: 'cat-white', name: '白猫', pending: true }])
    const role = ((await call(built, 'GET', '/api/mint/starter', alice)).json() as { roles: { portrait: string; clips: { url: string }[] }[] }).roles[0]!
    expect((await call(built, 'GET', role.portrait, alice)).statusCode).toBe(200)
    expect((await call(built, 'GET', role.clips[0]!.url, alice)).statusCode).toBe(200)
  })

  it('names the agent after the picked cat while the name is still the default', async () => {
    const { built, alice } = await setup([{ id: 'cat', name: '小灰' }])
    const before = (await call(built, 'GET', '/api/agent', alice)).json().agent as { name: string }
    expect(before.name).toBe('噜噜')
    expect((await call(built, 'POST', '/api/mint/starter/cat', alice)).statusCode).toBe(201)
    const after = (await call(built, 'GET', '/api/agent', alice)).json().agent as { name: string; activePetId: string }
    expect(after.name).toBe('小灰')
    expect(after.activePetId).toBeTruthy()
  })

  it('keeps a name the user chose before picking', async () => {
    const { built, alice } = await setup([{ id: 'cat', name: '小灰' }])
    const renamed = await built.app.inject({ method: 'PATCH', url: '/api/agent', headers: { cookie: alice }, payload: { name: '阿噜' } })
    expect(renamed.statusCode, renamed.body).toBe(200)
    expect((await call(built, 'POST', '/api/mint/starter/cat', alice)).statusCode).toBe(201)
    const after = (await call(built, 'GET', '/api/agent', alice)).json().agent as { name: string }
    expect(after.name).toBe('阿噜')
  })
})

describe('official catalog', () => {
  it('lists non-starter roles at their roster edition and price, starters never', async () => {
    const { built, alice } = await setup([
      { id: 'cat', name: '灰猫' },
      { id: 'puppy', name: '小狗' },
      { id: 'bear', name: '小熊', edition: 100, price: 42 },
      { id: 'ghost', name: '幽灵', pending: true },
    ])
    // Official items are no longer listed directly; they sit in the blind machines.
    const shop = (await call(built, 'GET', '/api/mint/shop', alice)).json().items as { id: string }[]
    expect(shop).toEqual([])
    const entry = built.db.raw.prepare("SELECT tier FROM blind_entries WHERE item_id = 'bear'").get() as { tier: string }
    expect(entry).toMatchObject({ tier: 'common' })
    const bear = (await call(built, 'GET', '/api/mint/items/bear', alice)).json().item as { editionSize: number; price: number; listed: boolean }
    expect(bear).toMatchObject({ editionSize: null, price: 42, listed: true })
    const cat = (await call(built, 'GET', '/api/mint/items/cat', alice)).json().item as { listed: boolean; editionSize: number | null; price: number | null }
    expect(cat).toMatchObject({ listed: false, editionSize: null, price: null })
  })

  it('refuses the direct buy of an official role and keeps its edition alone', async () => {
    const { built, adminCookie, alice } = await setup([{ id: 'puppy', name: '小狗', edition: 10, price: 1 }])
    const aliceId = await userIdOf(built, 'alice')
    await grant(built, adminCookie, aliceId, 20)
    const response = await call(built, 'POST', '/api/mint/items/puppy/buy', alice)
    expect(errorCode(response)).toBe('gacha_only')
    expect(await balance(built, aliceId)).toBe(20)
    const row = built.db.raw.prepare('SELECT issued, edition_size FROM item_definitions WHERE id = ?').get('puppy') as { issued: number; edition_size: number | null }
    expect(row).toEqual({ issued: 0, edition_size: null })
  })

  it('retires a role the roster dropped and keeps the adopted pet whole', async () => {
    const { built, alice } = await setup([{ id: 'cat', name: '灰猫' }, { id: 'cat-black', name: '黑猫', unlisted: true }])
    // The dir stays on disk, only the roster entry is gone.
    const house = ((await call(built, 'GET', '/api/mint/starter', alice)).json() as { roles: { id: string }[] }).roles
    expect(house.map((role) => role.id)).toEqual(['cat'])
    const row = built.db.raw.prepare("SELECT status, listed FROM item_definitions WHERE id = 'cat-black'").get() as { status: string; listed: number }
    expect(row).toMatchObject({ status: 'retired', listed: 0 })
    const shop = (await call(built, 'GET', '/api/mint/shop', alice)).json().items as { id: string }[]
    expect(shop.map((item) => item.id)).not.toContain('cat-black')

    const aliceId = await userIdOf(built, 'alice')
    built.db.raw.prepare("INSERT INTO pets (id, owner_id, character_id, name, via, status, created_at) VALUES ('p1', ?, 'cat-black', '黑猫', 'default', 'active', ?)").run(aliceId, Date.now())
    const pets = (await call(built, 'GET', '/api/mint/pets', alice)).json().pets as { id: string; clips: unknown[] }[]
    expect(pets[0]!.clips.length).toBeGreaterThan(0)
  })

  it('replaces a changed clip, drops a removed one and bumps the version', async () => {
    const { built, alice, dirs } = await setup([{ id: 'cat', name: '灰猫' }, { id: 'cat-white', name: '白猫' }])
    await call(built, 'GET', '/api/mint/starter', alice)
    const before = built.db.raw.prepare("SELECT clips, version FROM item_definitions WHERE id = 'cat'").get() as { clips: string; version: number }
    const beforeId = (JSON.parse(before.clips) as { states: Record<string, { fileId: string }> }[])[0]!.states.idle!.fileId
    const blink = await readFile(await makeClip(path.join(dirs.characters, 'cat')))
    await writeFile(path.join(dirs.characters, 'cat', 'blink.mp4'), blink)
    const next = Buffer.concat([await readFile(await makeClip(path.join(dirs.characters, 'cat'))), Buffer.from('x')])
    await writeFile(path.join(dirs.characters, 'cat', 'idle.mp4'), next)
    const manifest = JSON.parse(await readFile(path.join(dirs.characters, 'cat', 'manifest.json'), 'utf8')) as Record<string, unknown>
    await writeFile(path.join(dirs.characters, 'cat', 'manifest.json'), JSON.stringify({ ...manifest, clips: { idle: 'idle.mp4' } }))

    await new Defaults(built.db, built.media, { characters: dirs.characters, potions: dirs.potions }).ensure()
    const after = built.db.raw.prepare("SELECT clips, version FROM item_definitions WHERE id = 'cat'").get() as { clips: string; version: number }
    const states = (JSON.parse(after.clips) as { states: Record<string, { fileId: string }> }[])[0]!.states
    expect(Object.keys(states)).toEqual(['idle'])
    expect(states.idle!.fileId).not.toBe(beforeId)
    const file = built.db.raw.prepare('SELECT sha256 FROM gen_files WHERE id = ?').get(states.idle!.fileId) as { sha256: string }
    expect(file.sha256).toBe(createHash('sha256').update(next).digest('hex'))
    expect(after.version).toBe(before.version + 1)
    expect(built.db.raw.prepare("SELECT COUNT(*) AS n FROM gen_files WHERE item_id = 'cat' AND name = 'blink.mp4'").get()).toEqual({ n: 0 })
  })

  it('registers official potions with one action and sells them', async () => {
    const { built, adminCookie, alice } = await setup([{ id: 'cat', name: '灰猫' }], [{ id: 'potion-glow', name: '发光药水', price: 5, edition: 100 }])
    const aliceId = await userIdOf(built, 'alice')
    await grant(built, adminCookie, aliceId, 10)
    const item = (await call(built, 'GET', '/api/mint/items/potion-glow', alice)).json().item as { kind: string; platformFee: number }
    expect(item).toMatchObject({ kind: 'transform', platformFee: 1 })
    const bought = await call(built, 'POST', '/api/mint/machines/potions/open', alice)
    expect(bought.statusCode, bought.body).toBe(200)
    const potions = (await call(built, 'GET', '/api/mint/potions', alice)).json().potions as { transform: { clips: unknown[]; name: string } }[]
    expect(potions[0]!.transform.name).toBe('发光药水')
    expect(potions[0]!.transform.clips.length).toBe(1)
  })

  it('reuses the pre-made clip on another official head without a job', async () => {
    const clip = await makeClip(await mkdtemp(path.join(os.tmpdir(), 'atelier-clip-')))
    const { built, adminCookie, alice } = await setup(
      [{ id: 'cat', name: '灰猫' }, { id: 'puppy', name: '小狗' }],
      [{ id: 'potion-glow', name: '发光药水', price: 5, edition: 100 }],
      { agent: fakeAgent(), backends: [new FakeBackend('b0', clip)] },
    )
    const aliceId = await userIdOf(built, 'alice')
    await grant(built, adminCookie, aliceId, 10)
    const bought = await call(built, 'POST', '/api/mint/machines/potions/open', alice)
    expect(bought.statusCode, bought.body).toBe(200)
    const potionId = (bought.json().potion as { id: string }).id
    const petId = randomUUID()
    built.db.raw
      .prepare("INSERT INTO pets (id, owner_id, character_id, name, via, paid_by, status, created_at) VALUES (?, ?, 'puppy', '旺财', 'default', ?, 'active', ?)")
      .run(petId, aliceId, aliceId, Date.now())
    expect(built.db.raw.prepare("SELECT character_id FROM clip_reuse WHERE source = 'showcase'").get()).toEqual({ character_id: 'cat' })

    const response = await call(built, 'POST', `/api/mint/potions/${potionId}/drink`, alice, { petId })
    expect(response.statusCode, response.body).toBe(202)
    expect(built.db.raw.prepare('SELECT status FROM potions WHERE id = ?').get(potionId)).toEqual({ status: 'used' })
    const pets = (await call(built, 'GET', '/api/mint/pets', alice)).json().pets as { id: string; unlocked: unknown[] }[]
    expect(pets.find((pet) => pet.id === petId)!.unlocked).toHaveLength(1)
    expect(built.db.raw.prepare('SELECT COUNT(*) AS n FROM gen_jobs').get()).toEqual({ n: 0 })
  })

  it('skips a potion material whose action is missing or split', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'atelier-bad-potion-'))
    const dir = path.join(root, 'potions')
    await mkdir(path.join(dir, 'two'), { recursive: true })
    await writeFile(path.join(dir, 'two', 'portrait.png'), PNG)
    await writeFile(path.join(dir, 'two', 'a.mp4'), Buffer.from('x'))
    await writeFile(path.join(dir, 'two', 'b.mp4'), Buffer.from('y'))
    await writeFile(
      path.join(dir, 'two', 'manifest.json'),
      JSON.stringify({ id: 'two', name: '双动作', portrait: 'portrait.png', clips: { a: 'a.mp4', b: 'b.mp4' }, actions: [{ name: 'a', durationSec: 3 }, { name: 'b', durationSec: 4 }] }),
    )
    await writeFile(path.join(dir, 'index.json'), JSON.stringify({ potions: [{ id: 'two', name: '双动作', order: 0 }] }))
    const built = await harness({ potionsDir: dir })
    const adminCookie = await admin(built)
    const cookie = await user(built, adminCookie, 'alice')
    expect((await call(built, 'GET', '/api/mint/shop', cookie)).json().items).toEqual([])
    expect(built.db.raw.prepare("SELECT 1 FROM item_definitions WHERE id = 'two'").get()).toBeUndefined()
  })
  it('registers a declared turnaround and skips characters without one', async () => {
    const { built, alice } = await setup([{ id: 'withturn', name: '有角度', turnaround: true }, { id: 'plain', name: '没有角度' }])
    await call(built, 'GET', '/api/mint/defaults', alice)
    const withTurn = (await call(built, 'GET', '/api/mint/items/withturn', alice)).json().item as { turnaround: string | null }
    const plain = (await call(built, 'GET', '/api/mint/items/plain', alice)).json().item as { turnaround?: string | null }
    expect(withTurn.turnaround).toContain('/api/mint/media/')
    expect(plain.turnaround).toBeUndefined()
  })


  it('labels the signature clip with the name from its material', async () => {
    const { built, alice } = await setup([{ id: 'cat', name: '灰猫', signature: '犯困' }])
    await call(built, 'GET', '/api/mint/defaults', alice)
    const item = (await call(built, 'GET', '/api/mint/items/cat', alice)).json().item as { clips: { name: string; label?: string }[] }
    expect(item.clips.find((clip) => clip.name === 'signature.mp4')?.label).toBe('犯困')
  })
})
