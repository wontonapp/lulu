import { expect, it } from 'vitest'

import { searchAuthority } from '../src/l0.ts'

it('keeps an explicit port and spells out the default one', () => {
  expect(searchAuthority('http://127.0.0.1:3023/search')).toBe('127.0.0.1:3023')
  expect(searchAuthority('http://127.0.0.1/search')).toBe('127.0.0.1:80')
  expect(searchAuthority('not a url')).toBe('')
})
