import { expect, it } from 'vitest'

import { constraintsFor } from '../src/connectors/runtime-constraints.js'

it('adds the known pydantic pin for old markitdown builds only', () => {
  expect(constraintsFor('markitdown-mcp', '0.0.1a4')).toEqual(['pydantic<2.12'])
  expect(constraintsFor('markitdown-mcp', '0.0.1a5')).toEqual([])
  expect(constraintsFor('other', '1.0.0')).toEqual([])
})
