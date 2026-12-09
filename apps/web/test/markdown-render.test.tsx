// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'

import { Markdown } from '../src/features/markdown'

describe('markdown rendering', () => {
  it('links markdown site links but leaves code paths alone', async () => {
    render(
      <MemoryRouter>
        <Markdown>{'结果在 `[地图](/pages/code)` 里，也可以点 [地图](/pages/abc)。'}</Markdown>
      </MemoryRouter>,
    )
    await screen.findByRole('link', { name: '地图' }, { timeout: 6000 })
    expect(screen.getAllByRole('link')).toHaveLength(1)
    expect(screen.getByText('[地图](/pages/code)')).toBeTruthy()
  })
})
