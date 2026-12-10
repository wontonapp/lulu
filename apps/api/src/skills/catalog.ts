import type { DatabaseSync } from 'node:sqlite'

import { cleanLine } from './text.js'

export interface SkillToolLike {
  name: string
  description: string
  keywords?: readonly string[]
}

export interface SkillCatalogRow {
  id: string
  connectorId: string
  toolName: string
  line: string
  original: string
  keywords: string[]
  translated_at: number | null
}

export interface NewSkill {
  id: string
  line: string
}

/** Ids are never reused: a deleted `foo-2` stays reserved for that user. */
export class SkillCatalog {
  readonly #db: DatabaseSync

  constructor(db: DatabaseSync) {
    this.#db = db
  }

  #allocate(userId: string, base: string): string {
    const rows = this.#db
      .prepare('SELECT skill_id FROM skill_catalog WHERE user_id = ? AND (skill_id = ? OR skill_id LIKE ?)')
      .all(userId, base, `${base}-%`) as unknown as { skill_id: string }[]
    const used = rows.some((row) => row.skill_id === base)
    let highest = 0
    for (const { skill_id } of rows) {
      const suffix = skill_id.slice(base.length + 1)
      if (!/^[1-9]\d*$/.test(suffix)) continue
      const value = Number(suffix)
      if (value > highest) highest = value
    }
    if (highest > 0) return `${base}-${highest + 1}`
    return used ? `${base}-2` : base
  }

  #insert(userId: string, connectorId: string, tool: SkillToolLike): NewSkill {
    const line = cleanLine(tool.description, tool.name)
    const id = this.#allocate(userId, tool.name)
    this.#db
      .prepare(
        'INSERT INTO skill_catalog (user_id, skill_id, connector_id, tool_name, keywords, line, original, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(userId, id, connectorId, tool.name, JSON.stringify(tool.keywords ?? []), line, tool.description, Date.now())
    return { id, line }
  }

  install(connectorId: string, userId: string, tools: readonly SkillToolLike[]): NewSkill[] {
    return tools.map((tool) => this.#insert(userId, connectorId, tool))
  }

  /** Keeps ids stable; removed tools are retired, new ones get fresh ids. */
  refresh(connectorId: string, userId: string, tools: readonly SkillToolLike[]): void {
    const current = this.#db
      .prepare('SELECT skill_id, tool_name, original FROM skill_catalog WHERE connector_id = ? AND user_id = ? AND deleted_at IS NULL')
      .all(connectorId, userId) as unknown as { skill_id: string; tool_name: string; original: string }[]
    const seen = new Set<string>()
    for (const tool of tools) {
      seen.add(tool.name)
      const row = current.find((entry) => entry.tool_name === tool.name)
      if (!row) {
        this.#insert(userId, connectorId, tool)
        continue
      }
      const line = cleanLine(tool.description, tool.name)
      const changed = row.original !== tool.description
      this.#db
        .prepare(
          'UPDATE skill_catalog SET keywords = ?, line = CASE WHEN ? OR translated_at IS NULL THEN ? ELSE line END, original = ?, translated_at = CASE WHEN ? THEN NULL ELSE translated_at END WHERE user_id = ? AND skill_id = ?',
        )
        .run(JSON.stringify(tool.keywords ?? []), changed ? 1 : 0, line, tool.description, changed ? 1 : 0, userId, row.skill_id)
    }
    for (const row of current) {
      if (seen.has(row.tool_name)) continue
      this.#db.prepare('UPDATE skill_catalog SET deleted_at = ? WHERE user_id = ? AND skill_id = ?').run(Date.now(), userId, row.skill_id)
    }
  }

  softDeleteConnector(userId: string, connectorId: string): void {
    this.#db.prepare('UPDATE skill_catalog SET deleted_at = ? WHERE user_id = ? AND connector_id = ? AND deleted_at IS NULL').run(Date.now(), userId, connectorId)
  }

  /** Writes a translation only while the row is still live and untranslated. */
  setTranslation(userId: string, id: string, line: string): void {
    this.#db
      .prepare('UPDATE skill_catalog SET line = ?, translated_at = ? WHERE user_id = ? AND skill_id = ? AND deleted_at IS NULL AND translated_at IS NULL')
      .run(cleanLine(line, id), Date.now(), userId, id)
  }

  #live(userId: string): string {
    return `FROM skill_catalog s JOIN connectors c ON c.id = s.connector_id
      WHERE s.user_id = ? AND c.user_id = s.user_id AND c.kind = 'skill' AND c.enabled = 1 AND c.status != 'disconnected' AND s.deleted_at IS NULL`
  }

  entries(userId: string): SkillCatalogRow[] {
    const rows = this.#db
      .prepare(`SELECT s.skill_id, s.connector_id, s.tool_name, s.line, s.original, s.keywords, s.translated_at ${this.#live(userId)} ORDER BY s.skill_id`)
      .all(userId) as unknown as Record<string, string>[]
    return rows.map((row) => ({
      id: row.skill_id as string,
      connectorId: row.connector_id as string,
      toolName: row.tool_name as string,
      line: row.line as string,
      original: row.original as string,
      keywords: JSON.parse(row.keywords as string) as string[],
      translated_at: row.translated_at ? Number(row.translated_at) : null,
    }))
  }

  byId(userId: string, id: string): SkillCatalogRow | undefined {
    const row = this.#db
      .prepare(`SELECT s.skill_id, s.connector_id, s.tool_name, s.line, s.original, s.keywords, s.translated_at ${this.#live(userId)} AND s.skill_id = ?`)
      .get(userId, id) as unknown as Record<string, string> | undefined
    if (!row) return undefined
    return {
      id: row.skill_id as string,
      connectorId: row.connector_id as string,
      toolName: row.tool_name as string,
      line: row.line as string,
      original: row.original as string,
      keywords: JSON.parse(row.keywords as string) as string[],
      translated_at: row.translated_at ? Number(row.translated_at) : null,
    }
  }
}
