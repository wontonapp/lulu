// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { Sheet, SheetContent, SheetTitle } from '../src/components/ui/sheet'
import { ThemeProvider, useTheme } from '../src/lib/theme'

const source = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8')
const indexDoc = new DOMParser().parseFromString(source, 'text/html')
const meta = (name: string): string | null => indexDoc.querySelector(`meta[name="${name}"]`)?.getAttribute('content') ?? null
const boot = indexDoc.querySelector('head script:not([src])')?.textContent ?? ''

function mockScheme(dark: boolean): void {
  window.matchMedia = ((query: string) => ({ matches: dark && query.includes('dark'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia
}

describe('iPhone 状态栏', () => {
  it('主屏 App 的状态栏是透明的，页面内容能铺到它后面', () => {
    expect(meta('apple-mobile-web-app-status-bar-style')).toBe('black-translucent')
    expect(meta('viewport')).toContain('viewport-fit=cover')
  })

  describe('浏览器顶部颜色跟着深浅色走', () => {
    const color = (): string | null => document.querySelector('meta[name="theme-color"]')?.getAttribute('content') ?? null
    let set: (choice: 'light' | 'dark' | 'system') => void = () => undefined

    function Probe() {
      set = useTheme().setTheme
      return null
    }

    beforeEach(() => {
      localStorage.clear()
      document.head.innerHTML = `<meta name="theme-color" content="${meta('theme-color')}">`
      mockScheme(false)
    })
    afterEach(() => {
      document.head.innerHTML = ''
      document.documentElement.className = ''
    })

    it('换到深色再换回浅色，theme-color 也换过去再换回来', () => {
      render(
        <ThemeProvider>
          <Probe />
        </ThemeProvider>,
      )
      const light = color()
      act(() => set('dark'))
      const dark = color()
      expect(dark).not.toBe(light)
      act(() => set('light'))
      expect(color()).toBe(light)
    })

    it('跟随系统时，系统切到深色 theme-color 跟着变深，切回来再变回', () => {
      const listeners = new Set<() => void>()
      let dark = false
      window.matchMedia = ((query: string) => ({
        get matches() {
          return dark && query.includes('dark')
        },
        media: query,
        addEventListener: (_: string, fn: () => void) => listeners.add(fn),
        removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
        addListener: () => undefined,
        removeListener: () => undefined,
        onchange: null,
        dispatchEvent: () => false,
      })) as unknown as typeof window.matchMedia
      render(
        <ThemeProvider>
          <Probe />
        </ThemeProvider>,
      )
      const light = color()
      act(() => {
        dark = true
        listeners.forEach((fn) => fn())
      })
      expect(color()).not.toBe(light)
      act(() => {
        dark = false
        listeners.forEach((fn) => fn())
      })
      expect(color()).toBe(light)
    })

    describe('冷启动、页面脚本还没跑起来时', () => {
      const start = (): void => void new Function(boot)()

      it('系统是深色又没选过主题，顶部颜色一开始就是深色', () => {
        mockScheme(true)
        start()
        expect(document.documentElement.classList.contains('dark')).toBe(true)
        expect(color()).not.toBe(meta('theme-color'))
      })

      it('自己选了浅色，系统再深也保持浅色', () => {
        mockScheme(true)
        localStorage.setItem('atelier-theme', 'light')
        start()
        expect(document.documentElement.classList.contains('dark')).toBe(false)
        expect(color()).toBe(meta('theme-color'))
      })
    })
  })
})

describe('全屏滑出的面板', () => {
  it('关闭按钮和内容都让开状态栏，从右侧滑出时不被压住', () => {
    render(
      <Sheet open>
        <SheetContent side="right">
          <SheetTitle>我的噜噜</SheetTitle>
        </SheetContent>
      </Sheet>,
    )
    const close = screen.getByRole('button', { name: '关闭' })
    const panel = close.closest('[data-slot="sheet-content"]') as HTMLElement
    // jsdom has no layout: the offset is only visible as the safe-area token that both carry.
    expect(panel.className).toContain('safe-area-inset-top')
    expect(close.className).toContain('safe-area-inset-top')
  })

  it('从底部升起的面板顶在屏幕中间，关闭按钮不加状态栏的偏移', () => {
    render(
      <Sheet open>
        <SheetContent side="bottom">
          <SheetTitle>选一个</SheetTitle>
        </SheetContent>
      </Sheet>,
    )
    expect(screen.getByRole('button', { name: '关闭' }).className).not.toContain('safe-area-inset-top')
  })
})
