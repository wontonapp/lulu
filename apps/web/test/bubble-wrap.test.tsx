// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Bubble } from '../src/features/chat/bubble'
import { Markdown } from '../src/features/markdown'

afterEach(cleanup)

const link = `https://example.com/${'a'.repeat(282)}`

describe('long runs in a bubble', () => {
  it('renders plain text and links through the shared bubble', async () => {
    const plain = render(<Bubble>{link}</Bubble>)
    expect(plain.container.querySelector('[data-bubble].bubble')).toBeTruthy()
    const markdown = render(<MemoryRouter><Bubble><Markdown mode="streaming">{`[链接](${link})`}</Markdown></Bubble></MemoryRouter>)
    expect(markdown.container.querySelector('[data-bubble].bubble')).toBeTruthy()
    expect((await screen.findByRole('link', {}, { timeout: 6000 })).getAttribute('href')).toBe(link)
  })

  it('keeps table and code block outside the inline wrapping rule', async () => {
    const { container } = render(
      <MemoryRouter><Bubble>
        <Markdown mode="streaming" className="md">{`| 列 | 值 |\n| --- | --- |\n| a | ${'b'.repeat(80)} |\n\n\`\`\`\n${'c'.repeat(80)}\n\`\`\``}</Markdown>
      </Bubble></MemoryRouter>,
    )
    expect(container.querySelector('[data-bubble].bubble')).toBeTruthy()
    await vi.waitFor(() => expect(container.querySelector('table')).toBeTruthy(), { timeout: 6000 })
    expect(container.querySelector('pre')).toBeTruthy()
  })
})
