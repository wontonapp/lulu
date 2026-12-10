import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { expect, it } from 'vitest'

import { tintHue } from '@/features/chat/read-water/tint'

const css = readFileSync(fileURLToPath(new URL('./water.css', import.meta.url)), 'utf8')

/** Every hue the code can hand to `data-read-tint`, plus the two fixed ones. */
const hues = new Set(['lulu', 'person'])
for (let index = 0; index < 500; index += 1) hues.add(tintHue(`user-${index}`))

const block = (selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`${escaped}[^{]*\\{`).exec(css)
  expect(match, `missing ${selector}`).not.toBeNull()
  const at = match!.index!
  return css.slice(at, css.indexOf('}', at))
}

const root = block(':root')
const dark = block('.dark')

it('every assignable hue has a rule and both palettes', () => {
  for (const hue of hues) {
    expect(css, `no rule for hue ${hue}`).toContain(`[data-read-tint='${hue}']`)
    expect(root, `no light wash for ${hue}`).toContain(`--read-tint-${hue}:`)
    expect(root, `no light rgb for ${hue}`).toContain(`--tint-rgb-${hue}:`)
    expect(dark, `no dark wash for ${hue}`).toContain(`--read-tint-${hue}:`)
    expect(dark, `no dark rgb for ${hue}`).toContain(`--tint-rgb-${hue}:`)
  }
})

it('a tint without a palette entry still has the neutral wash', () => {
  const base = block('[data-read-tint]')
  expect(base).toContain('--read-tint: var(--read-tint-person)')
  expect(base).toContain('--tint-rgb: var(--tint-rgb-person)')
})

it('never draws with an empty tint variable', () => {
  // A bare `var(--tint-rgb)` would hand `rgb()` nothing and fall back to black.
  expect(css).not.toMatch(/rgb\(var\(--tint-rgb\)\)/)
  expect(css).not.toMatch(/rgba\(var\(--tint-rgb\),/)
  // Every wash use carries its own fallback.
  expect(css).not.toMatch(/var\(--read-tint\)/)
})

it('styles.css leaves the water palette to water.css', () => {
  const shell = readFileSync(fileURLToPath(new URL('../../../styles.css', import.meta.url)), 'utf8')
  expect(shell).toContain("@import './features/chat/read-water/water.css';")
  // A second declaration in the shell outranks the import and silently wins.
  expect(shell).not.toMatch(/--(?:water|read-tint|tint-rgb)-/)
})
