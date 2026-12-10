// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { UserEvents } from '../src/features/events/live'
import { InstalledConnectPage } from '../src/features/connect/platform-page'
import { setCacheOwner } from '../src/lib/query-cache'

import { action, asked, connectorOf, styleMark, styleOf, stubPhone, stubStyleServer, type StyleWorld } from './style-world'

type Options = { onFrame?: (frame: { event?: string; data: string }) => unknown }
const streams = vi.hoisted(() => ({ last: null as Options | null }))
vi.mock('../src/lib/sse', () => ({
  streamSse: (options: Options) => {
    streams.last = options
    return new Promise(() => undefined)
  },
}))

let world: StyleWorld

function detailOf(id: string) {
  const skill = world.skills.find((one) => one.id === id)!
  return {
    key: `installed/${id}`, kind: 'skill', name: skill.name, summary: '', status: skill.enabled ? 'installed' : 'off',
    description: { original: '', zh: '一个说话的技能', translated: false }, tools: [], writes: 0, sourceUrl: '', version: '1',
    license: '', runtime: '', permission: '', notify: null,
    connector: { ...connectorOf(skill), catalogId: null },
  }
}

const row = (): HTMLButtonElement | null => document.querySelector<HTMLButtonElement>('[data-style-switch]')
const found = async (): Promise<HTMLButtonElement> => {
  await waitFor(() => expect(row()).toBeTruthy())
  return row()!
}

beforeEach(() => {
  setCacheOwner('u1', true)
  stubPhone()
  streams.last = null
  world = { style: null, skills: [{ id: 's1', name: '利落', enabled: true }], requests: [] }
  stubStyleServer(world, detailOf)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  setCacheOwner(null)
})

function mount(): void {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/settings/connect/installed/s1']}>
        <UserEvents>
          <Routes>
            <Route path="/settings/connect/installed/:id" element={<InstalledConnectPage />} />
          </Routes>
        </UserEvents>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('the "use as speech style" row on a skill page', () => {
  it('turning it on makes the skill the style', async () => {
    mount()
    const switcher = await found()
    await waitFor(() => expect(switcher.disabled).toBe(false))
    fireEvent.click(switcher)
    await waitFor(() => expect(asked(world, 'PUT', '/api/speech-style')).toEqual([expect.objectContaining({ body: { connectorId: 's1' } })]))
  })

  it('turning it off drops the style', async () => {
    world.style = styleOf('s1', '利落')
    mount()
    const switcher = await found()
    await waitFor(() => expect(switcher.getAttribute('aria-checked')).toBe('true'))
    fireEvent.click(switcher)
    await waitFor(() => expect(asked(world, 'DELETE', '/api/speech-style')).toHaveLength(1))
  })

  it('stays off when another skill is the style', async () => {
    world.style = styleOf('s9', '别的')
    mount()
    const switcher = await found()
    await waitFor(() => expect(asked(world, 'GET', '/api/speech-style').length).toBeGreaterThan(0))
    expect(switcher.getAttribute('aria-checked')).toBe('false')
  })

  it('cannot be switched on while the skill itself is off', async () => {
    world.skills[0]!.enabled = false
    mount()
    const switcher = await found()
    expect(switcher.disabled).toBe(true)
    fireEvent.click(switcher)
    expect(asked(world, 'PUT', '/api/speech-style')).toHaveLength(0)
  })

  it('follows the pushed "style" event: the switch comes on when the skill becomes the style', async () => {
    mount()
    const switcher = await found()
    await waitFor(() => expect(asked(world, 'GET', '/api/speech-style').length).toBeGreaterThan(0))
    expect(switcher.getAttribute('aria-checked')).toBe('false')
    world.style = styleOf('s1', '利落', 'extracting')
    await act(async () => streams.last!.onFrame!({ data: JSON.stringify({ kind: 'style', payload: {} }) }))
    await waitFor(() => expect(switcher.getAttribute('aria-checked')).toBe('true'))
    await waitFor(() => expect(styleMark('extracting')).toBeTruthy())
  })

  it('locks the retry and the switch while a retry is out', async () => {
    world.style = styleOf('s1', '利落', 'failed', { errorCategory: 'upstream_error' })
    mount()
    await waitFor(() => expect(action('retry')).toBeTruthy())
    let release = (): void => undefined
    world.gate = new Promise<void>((resolve) => { release = resolve })
    fireEvent.click(action('retry')!)
    await waitFor(() => expect(action('retry')!.disabled).toBe(true))
    expect((await found()).disabled).toBe(true)
    fireEvent.click(action('retry')!)
    release()
    await waitFor(() => expect(styleMark('extracting')).toBeTruthy())
    expect(asked(world, 'POST', '/api/speech-style/refresh')).toHaveLength(1)
  })
})
