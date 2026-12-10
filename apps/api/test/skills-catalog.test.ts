import { DatabaseSync } from 'node:sqlite'

import { beforeEach, describe, expect, it } from 'vitest'

import { backfillSkillCatalog, ensureConnectorsSchema } from '../src/connectors/schema.js'
import { SkillCatalog } from '../src/skills/catalog.js'

let db: DatabaseSync

beforeEach(() => {
  db = new DatabaseSync(':memory:')
  ensureConnectorsSchema(db)
  db.prepare("INSERT INTO connectors (id, user_id, kind, source, name, ref, tools_json, status, enabled, created_at, updated_at) VALUES ('c1', 'u1', 'skill', 'skill_zip', 'x', '', '[]', 'active', 1, 1, 1)").run()
})

function tool(name: string, description: string, extra: object = {}): { name: string; description: string } & object {
  return { name, description, ...extra }
}

describe('skill catalog', () => {
  it('cleans lines and allocates collision suffixes as numbers', () => {
    const catalog = new SkillCatalog(db)
    const first = catalog.install('c1', 'u1', [tool('foo', '# 第一行\n说明\t文字')])
    expect(first).toEqual([{ id: 'foo', line: '第一行 说明 文字' }])
    for (let index = 2; index <= 10; index += 1) catalog.install('c1', 'u1', [tool('foo', `第 ${index} 次`)])
    expect(catalog.install('c1', 'u1', [tool('foo', '第十一次')])[0]?.id).toBe('foo-11')
  })

  it('does not treat a longer name as a suffix collision', () => {
    const catalog = new SkillCatalog(db)
    catalog.install('c1', 'u1', [tool('foo-bar', '别的技能')])
    expect(catalog.install('c1', 'u1', [tool('foo', '做甲事')])[0]?.id).toBe('foo')
  })

  it('soft deletes without reusing the id', () => {
    const catalog = new SkillCatalog(db)
    catalog.install('c1', 'u1', [tool('foo', '做甲事')])
    catalog.softDeleteConnector('u1', 'c1')
    expect(catalog.entries('u1')).toEqual([])
    expect(catalog.install('c1', 'u1', [tool('foo', '做乙事')])[0]?.id).toBe('foo-2')
  })

  it('only lists live rows of enabled, connected connectors', () => {
    const catalog = new SkillCatalog(db)
    catalog.install('c1', 'u1', [tool('foo', '删除表格重复行')])
    expect(catalog.entries('u1').map((row) => row.id)).toEqual(['foo'])
    db.prepare("UPDATE connectors SET enabled = 0 WHERE id = 'c1'").run()
    expect(catalog.entries('u1')).toEqual([])
    db.prepare("UPDATE connectors SET enabled = 1, status = 'disconnected' WHERE id = 'c1'").run()
    expect(catalog.entries('u1')).toEqual([])
  })

  it('keeps the id and keywords on update, retires removed tools and adds new ones', () => {
    const catalog = new SkillCatalog(db)
    catalog.install('c1', 'u1', [tool('foo', '甲', { keywords: ['a'] }), tool('old', '旧技能')])
    const kept = catalog.entries('u1').find((row) => row.id === 'foo')!
    catalog.refresh('c1', 'u1', [tool('foo', '乙', { keywords: ['b', 'c'] }), tool('new', '新技能')])
    const rows = catalog.entries('u1')
    expect(rows.map((row) => row.id).sort()).toEqual(['foo', 'new'])
    expect(rows.find((row) => row.id === 'foo')).toMatchObject({ id: kept.id, line: '乙', keywords: ['b', 'c'] })
    expect(rows.some((row) => row.id === 'old')).toBe(false)
  })

  it('keeps a translation while the original is unchanged', () => {
    const catalog = new SkillCatalog(db)
    catalog.install('c1', 'u1', [tool('foo', 'tidy the table')])
    catalog.setTranslation('u1', 'foo', '整理表格')
    catalog.refresh('c1', 'u1', [tool('foo', 'tidy the table', { keywords: ['a'] })])
    expect(catalog.entries('u1')[0]).toMatchObject({ id: 'foo', line: '整理表格', keywords: ['a'] })
    catalog.refresh('c1', 'u1', [tool('foo', 'clean the table')])
    expect(catalog.entries('u1')[0]).toMatchObject({ id: 'foo', line: 'clean the table' })
  })

  it('backfills once and gives duplicate names suffixes', () => {
    db.prepare("UPDATE connectors SET tools_json = ? WHERE id = 'c1'").run(JSON.stringify([tool('same', '甲')]))
    db.prepare("INSERT INTO connectors (id, user_id, kind, source, name, ref, tools_json, status, enabled, created_at, updated_at) VALUES ('c2', 'u1', 'skill', 'skill_zip', 'y', '', ?, 'active', 1, 2, 2)").run(JSON.stringify([tool('same', '乙')]))
    backfillSkillCatalog(db)
    backfillSkillCatalog(db)
    expect(new SkillCatalog(db).entries('u1').map((row) => row.id).sort()).toEqual(['same', 'same-2'])
  })
})
