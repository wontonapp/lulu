import { describe, expect, it } from 'vitest'

import { pageRoutes } from '../src/routes'

describe('route table', () => {
  it('drops the component lab from production while leaving the pets layout to App', () => {
    const production = pageRoutes(false).map((route) => route.path)
    expect(production).toContain('/help')
    expect(production).not.toContain('/_lab')
    expect(production).not.toContain('/pets')
    expect(production.some((path) => path.startsWith('/pets/'))).toBe(false)
    expect(pageRoutes(true).map((route) => route.path)).toContain('/_lab')
  })
})

describe('every route resolves to a page', () => {
  it('has a loader for every path', async () => {
    const { LOADERS } = await import('../src/App')
    const { ROUTES } = await import('../src/routes')
    expect(ROUTES.filter((route) => !LOADERS[route.path]).map((route) => route.path)).toEqual([])
  })
})
