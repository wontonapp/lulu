// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

import { copyText } from '../src/lib/clipboard'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  delete (document as { execCommand?: unknown }).execCommand
})

function dialog(): HTMLButtonElement {
  const box = document.createElement('div')
  box.setAttribute('role', 'dialog')
  const button = document.createElement('button')
  box.append(button)
  document.body.append(box)
  button.focus()
  return button
}

describe('copy fallback', () => {
  it('puts the textarea in the dialog and selects all before copying', async () => {
    vi.stubGlobal('isSecureContext', false)
    const focused = dialog()
    let seen: { inside: boolean; all: boolean } | undefined
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: () => {
        const area = focused.closest('[role="dialog"]')!.querySelector('textarea')!
        seen = { inside: area !== null, all: area.selectionStart === 0 && area.selectionEnd === area.value.length }
        return true
      },
    })
    await copyText('hello')
    expect(seen).toEqual({ inside: true, all: true })
    expect(document.querySelector('textarea')).toBeNull()
  })

  it('rejects when execCommand refuses', async () => {
    vi.stubGlobal('isSecureContext', false)
    dialog()
    Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false })
    await expect(copyText('hello')).rejects.toThrow('copy rejected')
  })
})
