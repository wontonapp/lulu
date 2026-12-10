// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DictationButton } from '../src/features/chat/voice-input'
import { useDictation } from '../src/features/chat/use-dictation'
import { resetVoiceCapability } from '../src/lib/voice'

function Probe() {
  const voice = useDictation({
    scene: () => 'main_chat',
    text: () => '',
    element: () => null,
    selection: () => null,
    setText: () => undefined,
    replace: () => undefined,
    select: () => undefined,
    focus: () => undefined,
  })
  return <DictationButton voice={voice} />
}

function answer(enabled: boolean): void {
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(JSON.stringify({ voice: { enabled, maxSeconds: 120 } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  }))))
}

beforeEach(() => {
  resetVoiceCapability()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('the microphone entry', () => {
  it('stays hidden when the server has no voice key', async () => {
    answer(false)
    render(<Probe />)
    await waitFor(() => expect(fetch).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByLabelText('语音输入')).toBeNull())
  })

  it('appears once the capability is on', async () => {
    answer(true)
    render(<Probe />)
    await waitFor(() => expect(screen.getByLabelText('语音输入')).toBeTruthy())
  })
})
