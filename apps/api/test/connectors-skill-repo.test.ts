import { describe, expect, it } from 'vitest'

import { frontmatter, safePath, SkillRepoAdapter } from '../src/connectors/adapters/skill-repo.js'

function fetcher(files: Record<string, string>, tree: string[] = []): { json: <T>(url: string) => Promise<T>; text: (url: string) => Promise<string> } {
  return {
    json: async <T>(url: string) => {
      if (url.includes('/git/trees/')) return { tree: tree.map((path) => ({ path })) } as T
      if (url.endsWith('.json')) {
        return { plugins: [{ name: 'office', description: 'Office 文档', skills: ['./skills/pptx'] }] } as T
      }
      throw new Error(`unexpected ${url}`)
    },
    text: async (url: string) => files[url.split('/main/')[1] ?? ''] ?? '',
  }
}

describe('skill repo adapter', () => {
  it('reads name, description and license from each SKILL.md', async () => {
    const adapter = new SkillRepoAdapter(
      fetcher({ 'skills/pptx/SKILL.md': '---\nname: pptx\ndescription: 生成演示文稿\nlicense: MIT\n---\n正文' }),
      { id: 'skill-community', repo: 'example/skills', manifest: '.claude-plugin/marketplace.json', license: 'Apache-2.0' },
    )
    const page = await adapter.pull({}, new AbortController().signal)
    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({ title: 'pptx', description: '生成演示文稿', license: 'MIT', ref: 'skills/pptx/SKILL.md' })
    expect(adapter.resolve(page.items[0]!)).toMatchObject({ kind: 'skill', git: { url: 'https://github.com/example/skills', subpath: 'skills/pptx' } })
  })

  it('falls back to the listing text and repo license when a SKILL.md is unreadable', async () => {
    const adapter = new SkillRepoAdapter(fetcher({}), { id: 'skill-community', repo: 'example/skills', manifest: '.claude-plugin/marketplace.json', license: 'Apache-2.0' })
    const page = await adapter.pull({}, new AbortController().signal)
    expect(page.items[0]).toMatchObject({ title: 'pptx', description: 'Office 文档', license: 'Apache-2.0' })
  })

  it('uses the git tree when the repo has no marketplace file', async () => {
    const adapter = new SkillRepoAdapter(fetcher({}, ['skills/debugging/SKILL.md', 'docs/readme.md']), { id: 'skill-superpowers', repo: 'example/superpowers', license: 'MIT' })
    const page = await adapter.pull({}, new AbortController().signal)
    expect(page.items.map((entry) => entry.ref)).toEqual(['skills/debugging/SKILL.md'])
    const hits = await adapter.search('debug', new AbortController().signal)
    expect(hits[0]).toMatchObject({ title: 'debugging' })
  })
})

describe('frontmatter', () => {
  it('keeps the first block only and unquotes values', () => {
    expect(frontmatter('---\nname: "a b"\ndescription: x\n---\nname: later')).toEqual({ name: 'a b', description: 'x' })
    expect(frontmatter('no frontmatter')).toEqual({})
  })
})

describe('safePath', () => {
  it('keeps plain repo paths and rejects traversal or URL syntax', () => {
    expect(safePath('skills/pptx/SKILL.md')).toBe('skills/pptx/SKILL.md')
    expect(safePath('skills/x')).toBe('skills/x')
    expect(safePath('../other/skills/x/SKILL.md')).toBeNull()
    expect(safePath('skills/../x/SKILL.md')).toBeNull()
    expect(safePath('/abs/skills/x')).toBeNull()
    expect(safePath('skills/x/SKILL.md?raw=1')).toBeNull()
    expect(safePath('skills/x/SKILL.md#a')).toBeNull()
    expect(safePath('skills//x/SKILL.md')).toBeNull()
    expect(safePath('skills/.hidden/SKILL.md')).toBe('skills/.hidden/SKILL.md')
    expect(safePath('SKILL.md')).toBeNull()
  })
})

describe('manifest path filtering', () => {
  it('skips malicious manifest entries and keeps valid ones', async () => {
    const listing = { plugins: [{ name: 'x', description: 'd', skills: ['./skills/ok', '../../other/skills/evil', '/abs/skills/root', 'skills/ok'] }] }
    const http = {
      json: async <T>(url: string) => (url.endsWith('.json') ? (listing as T) : ({ tree: [] } as T)),
      text: async () => '---\nname: ok\ndescription: 好\n---',
    }
    const adapter = new SkillRepoAdapter(http, { id: 'skill-community', repo: 'example/skills', manifest: '.claude-plugin/marketplace.json', license: 'MIT' })
    const page = await adapter.pull({}, new AbortController().signal)
    expect(page.items.map((entry) => entry.ref)).toEqual(['skills/ok/SKILL.md'])
  })

  it('skips malicious tree paths', async () => {
    const adapter = new SkillRepoAdapter(
      fetcher({}, ['skills/ok/SKILL.md', '../../other/skills/evil/SKILL.md', 'skills/x/SKILL.md?raw=1']),
      { id: 'skill-superpowers', repo: 'example/superpowers', license: 'MIT' },
    )
    const page = await adapter.pull({}, new AbortController().signal)
    expect(page.items.map((entry) => entry.ref)).toEqual(['skills/ok/SKILL.md'])
  })
})
