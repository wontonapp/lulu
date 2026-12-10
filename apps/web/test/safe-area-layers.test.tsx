// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import * as React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const seen = vi.hoisted(() => ({}) as Record<string, unknown>)

// Radix gets the padding as a prop; its own placement maths needs a real layout, which jsdom has none of.
vi.mock('radix-ui', async (original) => {
  const real = await original<typeof import('radix-ui')>()
  const watch = <T extends { Content: React.ElementType }>(name: string, primitive: T): T => {
    const Content = React.forwardRef<HTMLElement, { collisionPadding?: unknown; position?: unknown }>((props, ref) => {
      seen[name] = props.collisionPadding
      seen[`${name}Position`] = (props as { position?: unknown }).position
      return <primitive.Content ref={ref} {...props} />
    })
    return { ...primitive, Content }
  }
  return {
    ...real,
    Popover: watch('popover', real.Popover),
    DropdownMenu: watch('dropdown', real.DropdownMenu),
    Select: watch('select', real.Select),
  }
})

import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '../src/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '../src/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger } from '../src/components/ui/select'

const padding = vi.hoisted(() => ({ value: { top: 55, bottom: 42, left: 8, right: 8 } }))

// The inset measuring is the e2e's job (jsdom has no notch); here the layers must hand on whatever the helper says.
vi.mock('../src/lib/safe-area', () => ({ safeCollisionPadding: () => padding.value }))

beforeEach(() => {
  padding.value = { top: 55, bottom: 42, left: 8, right: 8 }
  for (const key of Object.keys(seen)) delete seen[key]
})
afterEach(cleanup)


describe('floating layers keep clear of the status bar and the home bar', () => {
  it('a popover is given the notch padding on both edges', () => {
    render(<Popover open><PopoverTrigger>开</PopoverTrigger><PopoverContent>内容</PopoverContent></Popover>)
    expect(seen.popover).toMatchObject({ top: 55, bottom: 42 })
  })

  it('a dropdown menu is given the notch padding on both edges', () => {
    render(<DropdownMenu open><DropdownMenuTrigger>开</DropdownMenuTrigger><DropdownMenuContent>内容</DropdownMenuContent></DropdownMenu>)
    expect(seen.dropdown).toMatchObject({ top: 55, bottom: 42 })
  })

  it('a select list is given the notch padding on both edges', () => {
    render(<Select open><SelectTrigger>开</SelectTrigger><SelectContent><SelectItem value="a">甲</SelectItem></SelectContent></Select>)
    expect(seen.select).toMatchObject({ top: 55, bottom: 42 })
  })

  it('a select list is positioned by popper, the only mode that honours collision padding', () => {
    render(<Select open><SelectTrigger>开</SelectTrigger><SelectContent><SelectItem value="a">甲</SelectItem></SelectContent></Select>)
    expect(seen.selectPosition).toBe('popper')
  })

  it('without a notch the padding is just the plain gap', () => {
    padding.value = { top: 8, bottom: 8, left: 8, right: 8 }
    render(<Popover open><PopoverTrigger>开</PopoverTrigger><PopoverContent>内容</PopoverContent></Popover>)
    expect(seen.popover).toEqual({ top: 8, bottom: 8, left: 8, right: 8 })
  })
})
