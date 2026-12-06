import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'

import { MarkdownLink } from '../src/features/markdown-link'

function render(href: string): string {
  return renderToStaticMarkup(
    <MemoryRouter>
      <MarkdownLink href={href}>看一下</MarkdownLink>
    </MemoryRouter>,
  )
}

describe('answer links', () => {
  it('navigates site paths in the app', () => {
    const html = render('/pages/abc')
    expect(html).toContain('href="/pages/abc"')
    expect(html).not.toContain('target=')
  })

  it('lets the browser download API files instead of routing them', () => {
    const html = render('/api/deliverables/d1/download')
    expect(html).toContain('href="/api/deliverables/d1/download"')
    expect(html).toContain('download')
    expect(html).not.toContain('target=')
  })

  it('opens external links in a new tab', () => {
    const html = render('https://example.com/x')
    expect(html).toContain('href="https://example.com/x"')
    expect(html).toContain('target="_blank"')
  })
})
