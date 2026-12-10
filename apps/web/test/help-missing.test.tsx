// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { HelpPage } from '../src/features/help/help-page'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

// The production file server answers any path it has no file for with the
// app's own index.html and a 200, so a missing help page does not come back as a 404.
const APP_SHELL = '<!doctype html><html lang="zh-CN"><head><title>噜噜</title></head><body><div id="root"></div></body></html>'

function open(path: string, response: Response) {
  vi.stubGlobal('fetch', vi.fn(async () => response))
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/help/:page" element={<HelpPage />} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('a help page that does not exist', () => {
  it('says so instead of showing the app shell the server fell back to', async () => {
    const view = open('/help/nothing-here', new Response(APP_SHELL, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }))
    await waitFor(() => expect(view.container.querySelector('[data-error-state]')).not.toBeNull())
    expect(view.container.textContent).not.toContain('<!doctype')
  })

  it('still shows a page that does exist', async () => {
    const view = open('/help/lulu', new Response('# 噜噜页\n\n正文', { status: 200, headers: { 'content-type': 'text/markdown; charset=utf-8' } }))
    await waitFor(() => expect(view.container.querySelector('h1, h2')).not.toBeNull())
    expect(view.container.querySelector('[data-error-state]')).toBeNull()
  })
})
