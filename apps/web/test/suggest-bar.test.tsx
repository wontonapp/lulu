// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SuggestionBar } from '../src/features/suggest/suggestion-bar'
import type { InputSuggestion } from '../src/features/suggest/types'

const item: InputSuggestion = { id: 'history:1', source: 'history', mode: 'replace', insertText: '整理成周报', chipLabel: '整理成周报', confidence: 1 }

afterEach(() => cleanup())

describe('the phone suggestion bar', () => {
  it('scrolls on a press and fills only on the click', () => {
    const pick = vi.fn()
    render(<SuggestionBar items={[item]} onPick={pick} />)
    const chip = screen.getByText('整理成周报')
    fireEvent.pointerDown(chip)
    expect(pick).not.toHaveBeenCalled()
    fireEvent.click(chip)
    expect(pick).toHaveBeenCalledOnce()
  })
})
