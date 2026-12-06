import { describe, expect, it } from 'vitest'

import { filesListQuery } from '../src/lib/files'

describe('file listing query', () => {
  it('hides dot-directories by default', () => {
    expect(filesListQuery('', false)).toEqual({ path: '' })
    expect(filesListQuery('public', false)).toEqual({ path: 'public' })
  })

  it('shows agent scratch directories while step details are on', () => {
    expect(filesListQuery('', true)).toEqual({ path: '', hidden: '1' })
    expect(filesListQuery('.work', true)).toEqual({ path: '.work', hidden: '1' })
  })
})
