import { describe, expect, it } from 'vitest'

import { notificationPath, type NotificationTarget } from '@cellar/shared'

import { matchesRoute, pageRoutes } from '../src/routes'

describe('route table', () => {
  it('drops the component lab from production while leaving the pets layout to App', () => {
    const production = pageRoutes(false).map((route) => route.path)
    expect(production).toContain('/help')
    expect(production).not.toContain('/_lab')
    expect(production).not.toContain('/pets')
    expect(production).not.toContain('/platform-icons')
    expect(production.some((path) => path.startsWith('/pets/'))).toBe(false)
    expect(pageRoutes(true).map((route) => route.path)).toContain('/_lab')
  })
})

describe('every route resolves to a page', () => {
  it('has a loader for every path', { timeout: 30_000 }, async () => {
    const { LOADERS } = await import('../src/App')
    const { ROUTES } = await import('../src/routes')
    expect(ROUTES.filter((route) => !LOADERS[route.path]).map((route) => route.path)).toEqual([])
  })
})


describe('notification targets point at real pages', () => {
  const TARGETS: NotificationTarget[] = [
    { type: 'main' },
    { type: 'side', taskId: 't1' },
    { type: 'task', taskId: 't1' },
    { type: 'dm', taskId: 'd1' },
    { type: 'group', groupId: 'g1' },
    { type: 'group_settings', groupId: 'g1' },
    { type: 'contacts' },
    { type: 'messages' },
    { type: 'schedule', scheduleId: 's1' },
    { type: 'quota' },
    { type: 'mint_order', orderId: 'o1' },
    { type: 'pet', petId: 'p1' },
    { type: 'potions' },
    { type: 'pets' },
    { type: 'machine', machineId: 'm1' },
    { type: 'transfers' },
    { type: 'bounties' },
  ]

  it.each(TARGETS.map((target) => [JSON.stringify(target), target] as const))('maps %s onto the route table', (_name, target) => {
    const path = notificationPath(target)!
    expect(matchesRoute(new URL(path, 'http://x').pathname)).toBe(true)
  })
})
