// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { RecommendCard } from '@cellar/shared'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AskDock } from '../src/features/chat/ask-dock'

const card: RecommendCard = {
  proposalId: 'p1',
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  items: [
    {
      source: 'skill-anthropic',
      ref: 'skills/pptx',
      kind: 'skill',
      title: 'pptx [假链接](https://evil.example)',
      subtitle: '',
      description: '<b>生成</b> PPT',
      license: 'MIT',
      needsToken: 'no',
      writes: 'yes',
      detailUrl: '/settings/connect/skill-anthropic/skills/pptx',
      installUrl: '/settings/connect/install/skill-anthropic/skills/pptx',
      sourceUrl: 'https://github.com/anthropics/skills',
      reason: '合你要做演示',
    },
    {
      source: 'com.example/weather',
      ref: 'weather',
      kind: 'mcp',
      title: 'weather',
      subtitle: '',
      description: '',
      license: '',
      needsToken: 'yes',
      writes: 'unknown',
      detailUrl: 'https://evil.example/detail',
      installUrl: '/settings/connect/install/mcp-official/weather',
      sourceUrl: 'http://plain.example',
      reason: '要看天气',
    },
  ],
}

afterEach(cleanup)

describe('recommendation card', () => {
  it('renders catalog text plainly and only trusts its own link shapes', () => {
    render(<MemoryRouter><AskDock questionId="q1" question="要装哪个？" recommend={card} mobile={false} onAnswer={async () => undefined} onInstall={async () => '装《pptx》'} /></MemoryRouter>)
    expect(screen.getByText('pptx [假链接](https://evil.example)')).toBeTruthy()
    expect(screen.getByText('<b>生成</b> PPT')).toBeTruthy()
    expect(screen.getByText(/要令牌/)).toBeTruthy()
    expect(screen.getByText(/写操作不确定/)).toBeTruthy()

    const links = screen.getAllByRole('link').map((link) => link.getAttribute('href'))
    expect(links).toContain('/settings/connect/skill-anthropic/skills/pptx')
    expect(links).toContain('https://github.com/anthropics/skills')
    // A non-connect detail URL is not turned into an internal link.
    expect(links).not.toContain('https://evil.example/detail')
    // http source is skipped. (The detail link above is the only evil one.)
    expect(links).not.toContain('http://plain.example')
  })

  it('renders the question literally and drops traversal detail links', () => {
    const traversal: RecommendCard = { ...card, items: [{ ...card.items[0]!, detailUrl: '/settings/connect/x/../y' }] }
    render(<MemoryRouter><AskDock questionId="q1" question="看到 [假](https://evil.example) 了吗？" recommend={traversal} mobile={false} onAnswer={async () => undefined} onInstall={async () => 'x'} /></MemoryRouter>)
    expect(screen.getByText('看到 [假](https://evil.example) 了吗？')).toBeTruthy()
    expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).not.toContain('/settings/connect/x/../y')
  })

  it('confirms through the server and sends the answer text', async () => {
    const onInstall = vi.fn(async () => '装《pptx》')
    const onAnswer = vi.fn(async () => undefined)
    render(<MemoryRouter><AskDock questionId="q1" question="要装哪个？" recommend={card} mobile={false} onAnswer={onAnswer} onInstall={onInstall} /></MemoryRouter>)
    fireEvent.click(screen.getAllByRole('button', { name: '装这个' })[0]!)
    await waitFor(() => expect(onAnswer).toHaveBeenCalledWith('装《pptx》'))
    expect(onInstall).toHaveBeenCalledWith(expect.objectContaining({ ref: 'skills/pptx' }), 'p1')
  })

  it('answers 都不用 without confirming', async () => {
    const onInstall = vi.fn(async () => 'x')
    const onAnswer = vi.fn(async () => undefined)
    render(<MemoryRouter><AskDock questionId="q1" question="要装哪个？" recommend={card} mobile={false} onAnswer={onAnswer} onInstall={onInstall} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: '都不用' }))
    await waitFor(() => expect(onAnswer).toHaveBeenCalledWith('都不用'))
    expect(onInstall).not.toHaveBeenCalled()
  })

  it('opens a detail link in this window, so back returns to the question', () => {
    function Where() {
      return <span data-testid="where">{useLocation().pathname}</span>
    }
    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<AskDock questionId="q1" question="要装哪个？" recommend={card} mobile={false} onAnswer={async () => undefined} />} />
          <Route path="/settings/connect/*" element={<span>详情页</span>} />
        </Routes>
        <Where />
      </MemoryRouter>,
    )
    fireEvent.click(document.querySelector<HTMLAnchorElement>('a[href="/settings/connect/skill-anthropic/skills/pptx"]')!)
    expect(screen.getByTestId('where').textContent).toBe('/settings/connect/skill-anthropic/skills/pptx')
  })

  it('keeps links to other sites in a new tab', () => {
    render(<MemoryRouter><AskDock questionId="q1" question="要装哪个？" recommend={card} mobile={false} onAnswer={async () => undefined} /></MemoryRouter>)
    expect(document.querySelector<HTMLAnchorElement>('a[href="https://github.com/anthropics/skills"]')!.target).toBe('_blank')
  })
})
