import type { RefObject } from 'react'

import type { MentionHandle } from '@/features/groups/mention-input'
import type { Scene } from '@/lib/voice'

import type { DictationTarget } from './use-dictation'

/**
 * One microphone wiring per input kind. The hook keeps the selection cache;
 * these adapters only translate the box's own selection API to offsets.
 */
function moveCaret(box: HTMLTextAreaElement | null, at: number): void {
  requestAnimationFrame(() => {
    box?.focus()
    box?.setSelectionRange(at, at)
  })
}

export function useTextareaDictation(input: {
  scene: Scene
  box: RefObject<HTMLTextAreaElement | null>
  setText: (text: string) => void
}): DictationTarget {
  return {
    scene: () => input.scene,
    text: () => input.box.current?.value ?? '',
    element: () => input.box.current,
    selection: () => {
      const box = input.box.current
      if (!box || document.activeElement !== box) return null
      return { start: box.selectionStart, end: box.selectionEnd }
    },
    setText: input.setText,
    replace: (start, end, text) => {
      const current = input.box.current?.value ?? ''
      input.setText(`${current.slice(0, start)}${text}${current.slice(end)}`)
      moveCaret(input.box.current, start + text.length)
    },
    select: (start, end) => {
      requestAnimationFrame(() => {
        input.box.current?.focus()
        input.box.current?.setSelectionRange(start, end)
      })
    },
    focus: () => input.box.current?.focus(),
  }
}

export function useMentionDictation(input: {
  scene: Scene
  mention: RefObject<MentionHandle | null>
  setText: (text: string) => void
}): DictationTarget {
  return {
    scene: () => input.scene,
    text: () => input.mention.current?.text() ?? '',
    element: () => input.mention.current?.element() ?? null,
    selection: () => input.mention.current?.selection() ?? null,
    setText: input.setText,
    replace: (start, end, text) => input.mention.current?.replace(start, end, text),
    select: (start, end) => input.mention.current?.select(start, end),
    focus: () => input.mention.current?.focus(),
  }
}
