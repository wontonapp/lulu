import sources from '../../../deploy/preview-sources.json'
import { describe, expect, it } from 'vitest'

import { shareLink } from '../src/features/pages/data'

const parents = sources.parents.map((entry) => ({ origin: new URL(entry.parent).origin, public: entry.public === true }))

describe('share links', () => {
  it('uses whichever entry the share was made from', () => {
    const local = parents.find((entry) => !entry.public)!
    const remote = parents.find((entry) => entry.public)!
    expect(shareLink('abc', local.origin)).toBe(`${local.origin}/v/abc`)
    expect(shareLink('abc', remote.origin)).toBe(`${remote.origin}/v/abc`)
  })

  it('keeps the token, only the origin changes', () => {
    const [one, two] = parents
    expect(shareLink('token-1', one!.origin).split('/v/')[1]).toBe(shareLink('token-1', two!.origin).split('/v/')[1])
  })
})
