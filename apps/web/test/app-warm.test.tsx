// @vitest-environment jsdom
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { findLinkTo } from './find'

/** Each page module reports when its code is first evaluated, i.e. when it was downloaded. */
let loaded: string[] = []
const page = (name: string, exportName: string, title: string) => () => {
  loaded.push(name)
  return { [exportName]: () => <h1>{title}</h1> }
}

/** Idle time is handed out by the test, so "before idle" and "after idle" are both observable without waiting. */
let idle: (() => void)[] = []
const runIdle = (): void => {
  const due = idle
  idle = []
  due.forEach((run) => run())
}

type Env = typeof import('./app-env')
let env: Env

beforeEach(async () => {
  loaded = []
  idle = []
  vi.resetModules()
  vi.doMock('../src/features/agents/agent-page', page('main', 'AgentPage', '主对话页'))
  vi.doMock('../src/features/notifications/messages-page', page('messages', 'MessagesPage', '消息页'))
  vi.doMock('../src/features/me/me-page', page('me', 'MePage', '我的页'))
  vi.doMock('../src/features/pets/pets-layout', page('pets', 'PetsLayout', '宠物页'))
  vi.doMock('../src/features/pets/my-pets-page', page('my-pets', 'MyPetsPage', '我的宠物页'))
  env = await import('./app-env')
  env.stubSignedInPhone()
  vi.stubGlobal('requestIdleCallback', (run: () => void) => idle.push(run))
  vi.stubGlobal('cancelIdleCallback', () => undefined)
})
afterEach(() => env.resetAppEnv())

it('opened on the main chat: fetches only messages once idle, and my page still opens', async () => {
  env.renderAppAt('/')
  await screen.findByRole('heading', { name: '主对话页' })
  expect(loaded).not.toContain('messages')

  runIdle()
  await waitFor(() => expect(loaded).toContain('messages'))
  expect(loaded).not.toContain('me')
  expect(loaded).not.toContain('pets')
  expect(loaded).not.toContain('my-pets')

  fireEvent.click(await findLinkTo('/me'))
  await screen.findByRole('heading', { name: '我的页' })
})

it('opened on messages: the main chat is ready for the way back, pets and my page are not', async () => {
  env.renderAppAt('/messages')
  await screen.findByRole('heading', { name: '消息页' })
  expect(loaded).not.toContain('main')

  runIdle()
  await waitFor(() => expect(loaded).toContain('main'))
  expect(loaded).not.toContain('me')
  expect(loaded).not.toContain('pets')
  expect(loaded).not.toContain('my-pets')
})
