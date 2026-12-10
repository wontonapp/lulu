import { describe, expect, it } from 'vitest'

import { PageStreams } from '../src/pages/stream.js'

class FakeRes {
  chunks: string[] = []
  ended = false
  write = (chunk: string): boolean => {
    this.chunks.push(chunk)
    return true
  }
  end = (): void => {
    this.ended = true
  }
  on = (): void => undefined

  events(): Record<string, unknown>[] {
    return this.chunks
      .join('')
      .split('\n\n')
      .filter((block) => block.startsWith('event:'))
      .map((block) => JSON.parse(block.split('\ndata: ')[1] ?? '{}') as Record<string, unknown>)
  }
}

const readable = (path: string) => !path.startsWith('hidden/')
const store = new Map<string, unknown>([['votes/a', { n: 1 }], ['hidden/x', { n: 9 }]])
const query = (collection: string, spec: { limit?: number }) =>
  [...store.entries()]
    .filter(([path]) => path.startsWith(`${collection}/`) && readable(path))
    .map(([path, data]) => ({ id: path.slice(collection.length + 1), data }))
    .slice(0, spec.limit ?? 100)

describe('page streams', () => {
  it('sends a first snapshot and later changes', () => {
    const streams = new PageStreams()
    const res = new FakeRes()
    const id = streams.open('p1', 'u1', res as never, readable, (path) => ({ exists: store.has(path), data: store.get(path) }), query)
    expect(streams.subscribe(id, 's1', 'doc', 'votes/a', {})).toBe(true)
    expect(res.events().at(-1)).toMatchObject({ sub: 's1', kind: 'doc', exists: true })

    store.set('votes/a', { n: 2 })
    streams.changed('p1', 'votes/a')
    expect(res.events().at(-1)).toMatchObject({ sub: 's1', exists: true, data: { n: 2 } })
    streams.close(id)
    expect(res.ended).toBe(true)
  })

  it('matches query subs and leaves out hidden rows', () => {
    const streams = new PageStreams()
    const res = new FakeRes()
    const id = streams.open('p1', 'u1', res as never, readable, (path) => ({ exists: store.has(path) }), query)
    streams.subscribe(id, 'q1', 'query', 'votes', { orderBy: { field: 'n', dir: 'asc' } })
    store.set('hidden/y', { n: 0 })
    streams.changed('p1', 'hidden/y')
    expect(res.events().at(-1)).toMatchObject({ sub: 'q1', docs: [{ id: 'a', data: { n: 2 } }] })
  })

  it('ends streams of viewers a page no longer admits', () => {
    const streams = new PageStreams()
    const owner = new FakeRes()
    const other = new FakeRes()
    const admin = new FakeRes()
    const ownerId = streams.open('p1', 'owner-1', owner as never, readable, () => ({ exists: false }), query)
    streams.open('p1', 'other-1', other as never, readable, () => ({ exists: false }), query)
    streams.open('p1', 'admin-1', admin as never, readable, () => ({ exists: false }), query)
    streams.closeExcept('p1', (viewer) => viewer === 'owner-1' || viewer === 'admin-1')
    expect(other.ended).toBe(true)
    expect(owner.ended).toBe(false)
    expect(admin.ended).toBe(false)
    streams.close(ownerId)
  })

  it('does not push unreadable doc changes', () => {
    const streams = new PageStreams()
    const res = new FakeRes()
    const id = streams.open('p1', 'u1', res as never, readable, (path) => ({ exists: store.has(path) }), query)
    streams.subscribe(id, 's1', 'doc', 'hidden/x', {})
    const before = res.events().length
    store.set('hidden/x', { n: 10 })
    streams.changed('p1', 'hidden/x')
    expect(res.events()).toHaveLength(before)
    streams.close(id)
  })

  it('announces published versions', () => {
    const streams = new PageStreams()
    const res = new FakeRes()
    const id = streams.open('p1', 'u1', res as never, readable, () => ({ exists: false }), query)
    streams.artifact('p1', 4)
    expect(res.chunks.join('')).toContain('event: artifact')
    expect(res.events().at(-1)).toEqual({ version: 4 })
  })

  it('caps subscriptions per connection', () => {
    const streams = new PageStreams()
    const res = new FakeRes()
    const id = streams.open('p1', 'u1', res as never, readable, () => ({ exists: false }), query)
    for (let i = 0; i < 64; i += 1) streams.subscribe(id, `s${i}`, 'doc', 'votes/a', {})
    expect(() => streams.subscribe(id, 'over', 'doc', 'votes/a', {})).toThrow('too_many_subscriptions')
  })
})
