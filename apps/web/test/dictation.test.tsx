// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRef, useState } from 'react'

import { appendHeard, sliceChunks, useDictation, type Dictation, type DictationTarget } from '../src/features/chat/use-dictation'
import { DictationButton, DictationRows } from '../src/features/chat/voice-input'
import { resetVoiceCapability, STREAM_IDLE_MS } from '../src/lib/voice'

class FakeWorkletNode {
  port = {
    onmessage: null as ((event: MessageEvent<Float32Array>) => void) | null,
  }
  timer: ReturnType<typeof setInterval>
  constructor() {
    const samples = new Float32Array(8_000)
    for (let index = 0; index < samples.length; index += 1) samples[index] = Math.sin(index / 8) * 0.2
    const emit = (): void => this.port.onmessage?.({ data: samples } as MessageEvent<Float32Array>)
    emit()
    this.timer = setInterval(emit, 60)
  }
  connect(): void {}
  disconnect(): void {
    clearInterval(this.timer)
  }
}

class FakeAnalyser {
  fftSize = 0
  disconnect(): void {}
  getByteTimeDomainData(): void {}
}

class FakeContext {
  state = 'running'
  sampleRate = 16_000
  destination = {}
  static addModule: () => Promise<void> = async () => undefined
  audioWorklet = { addModule: () => FakeContext.addModule() }
  resume = async (): Promise<void> => undefined
  close = async (): Promise<void> => undefined
  addEventListener(): void {}
  removeEventListener(): void {}
  createMediaStreamSource() {
    return { connect: () => undefined, disconnect: () => undefined }
  }
  createAnalyser() {
    return new FakeAnalyser()
  }
}

function stubMedia(rate = 16_000): void {
  vi.stubGlobal('AudioContext', class extends FakeContext { override sampleRate = rate })
  vi.stubGlobal('AudioWorkletNode', FakeWorkletNode)
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: async () => ({ getTracks: () => [], getAudioTracks: () => [] }) },
  })
}

interface Handle {
  voice: Dictation | null
  clear: () => void
  set: (value: string) => void
}

function Harness({ initial = '', idleMs, resetKey, noticeMs }: { initial?: string; idleMs?: number; resetKey?: string; noticeMs?: number }) {
  const [value, setValue] = useState(initial)
  const [selected, setSelected] = useState<{ start: number; end: number } | null>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const handle = useRef<Handle>({ voice: null, clear: () => setValue(''), set: setValue })
  const target: DictationTarget = {
    scene: () => 'main_chat',
    text: () => box.current?.value ?? value,
    element: () => box.current,
    selection: () => (document.activeElement === box.current ? selected : null),
    setText: setValue,
    replace: (start, end, text) => setValue((current) => `${current.slice(0, start)}${text}${current.slice(end)}`),
    select: (start, end) => {
      box.current?.focus()
      box.current?.setSelectionRange(start, end)
      setSelected({ start, end })
    },
    focus: () => box.current?.focus(),
  }
  const voice = useDictation(target, { ...(idleMs === undefined ? {} : { idleMs }), ...(resetKey === undefined ? {} : { resetKey }), ...(noticeMs === undefined ? {} : { noticeMs }) })
  handle.current.voice = voice
  return (
    <>
      <textarea
        ref={box}
        aria-label="box"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onSelect={(event) => setSelected({ start: event.currentTarget.selectionStart, end: event.currentTarget.selectionEnd })}
      />
      <div data-testid="value">{value}</div>
      <DictationButton voice={voice} />
      <DictationRows voice={voice} />
      <button type="button" onClick={() => setSelected(null)}>clear-selection</button>
      <button type="button" onClick={voice.discard}>send</button>
      <input aria-label="other" />
    </>
  )
}

function caretAt(box: HTMLTextAreaElement, at: number): void {
    box.focus()
    box.setSelectionRange(at, at)
    box.dispatchEvent(new Event('select', { bubbles: true }))
    document.dispatchEvent(new Event('selectionchange'))
  }

function select(box: HTMLElement, start: number, end: number): void {
  const node = box as HTMLTextAreaElement
  node.focus()
  node.setSelectionRange(start, end)
  node.dispatchEvent(new Event('select', { bubbles: true }))
  document.dispatchEvent(new Event('selectionchange'))
}

function sse(frames: { event: string; data: unknown }[], close = true): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(`event: ${frame.event}\ndata: ${JSON.stringify(frame.data)}\n\n`))
      if (close) controller.close()
    },
  })
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function answer(routes: { transcribe?: () => Response; edit?: () => Response; live?: () => Response | Promise<Response> }): void {
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/config')) return Promise.resolve(json({ voice: { enabled: true, maxSeconds: 120, live: { chunkMs: 40, overlapMs: 20 } } }))
    if (url.includes('/api/voice/edit')) return Promise.resolve(routes.edit?.() ?? json({ action: 'unchanged', text: '' }))
    if (url.includes('/api/voice/live')) return Promise.resolve(routes.live?.() ?? json({ text: '' }))
    if (url.includes('/api/voice/transcribe')) return Promise.resolve(routes.transcribe?.() ?? sse([]))
    return Promise.resolve(json({}))
  }))
}

beforeEach(() => {
  FakeContext.addModule = async () => undefined
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
  resetVoiceCapability()
  stubMedia()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function enabled(): Promise<HTMLTextAreaElement> {
  const box = screen.getByLabelText('box') as HTMLTextAreaElement
  await waitFor(() => expect(screen.getByLabelText('语音输入')).toBeTruthy())
  return box
}

async function record(): Promise<void> {
  fireEvent.click(screen.getByLabelText('语音输入'))
  await waitFor(() => expect(screen.getByLabelText('结束录音')).toBeTruthy(), { timeout: 3_000 })
  await new Promise((resolve) => setTimeout(resolve, 150))
  fireEvent.click(screen.getByLabelText('结束录音'))
}

describe('incremental slicing', () => {
  it('cuts across chunk boundaries', () => {
    const a = new Float32Array([1, 2, 3])
    const b = new Float32Array([4, 5, 6])
    expect([...sliceChunks([a, b], 2, 5)]).toEqual([3, 4, 5])
  })
})

describe('grey text merging', () => {
  it('drops a repeated tail across punctuation and long overlaps', () => {
    expect(appendHeard('明天下午开会。', '明天下午开会讨论')).toBe('明天下午开会讨论')
    expect(appendHeard('一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十', '九十一二三四五六七八九十结束')).toBe('一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十结束')
  })
})

describe('secure context', () => {
  it('reports an insecure address before asking for the microphone', async () => {
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true })
    const gum = vi.fn()
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: gum } })
    answer({})
    render(<Harness />)
    await enabled()
    fireEvent.click(screen.getByLabelText('语音输入'))
    await waitFor(() => expect(screen.getByText('insecure context')).toBeTruthy())
    expect(gum).not.toHaveBeenCalled()
  })

  it('still reports the insecure address when mediaDevices is missing', async () => {
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true })
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined })
    answer({})
    render(<Harness />)
    await enabled()
    fireEvent.click(screen.getByLabelText('语音输入'))
    await waitFor(() => expect(screen.getByText('insecure context')).toBeTruthy())
  })
})

describe('dictation selection state', () => {
  it('drops the cached edit when the box is emptied', async () => {
    answer({})
    render(<Harness initial="一二三四" />)
    const box = await enabled()
    select(box, 0, 2)
    await waitFor(() => expect(screen.getByLabelText('语音修改选中的 2 字')).toBeTruthy())
    fireEvent.change(box, { target: { value: '' } })
    fireEvent.click(screen.getByLabelText('语音修改选中的 2 字'))
    await waitFor(() => expect(screen.getByLabelText('结束录音')).toBeTruthy(), { timeout: 3_000 })
    expect(screen.queryByText(/改选中/)).toBeNull()
  })

  it('falls back to insert when the text no longer matches the cached snapshot', async () => {
    answer({})
    render(<Harness initial="一二三四" />)
    const box = await enabled()
    select(box, 0, 2)
    await waitFor(() => expect(screen.getByLabelText('语音修改选中的 2 字')).toBeTruthy())
    fireEvent.change(box, { target: { value: '完全不同的内容' } })
    fireEvent.click(screen.getByLabelText('语音修改选中的 2 字'))
    await waitFor(() => expect(screen.getByLabelText('结束录音')).toBeTruthy(), { timeout: 3_000 })
    expect(screen.queryByText(/改选中/)).toBeNull()
  })

  it('does not revive a stale selection after a blur and another selectionchange', async () => {
    answer({})
    render(<Harness initial="一二三四" />)
    const box = await enabled()
    select(box, 0, 3)
    await waitFor(() => expect(screen.getByLabelText('语音修改选中的 3 字')).toBeTruthy())
    box.blur()
    document.dispatchEvent(new Event('selectionchange'))
    await waitFor(() => expect(screen.getByLabelText('语音输入')).toBeTruthy())
    fireEvent.click(screen.getByLabelText('语音输入'))
    await waitFor(() => expect(screen.getByLabelText('结束录音')).toBeTruthy())
    expect(screen.queryByText(/改选中/)).toBeNull()
  })
})

describe('inserting into existing text', () => {
  it('keeps a pasted report and replaces only the spoken part at the end', async () => {
    const report = '错误：连接超时\n请重试'
    answer({ transcribe: () => sse([{ event: 'raw', data: { text: '说一下' } }, { event: 'done', data: { raw: '说一下', polished: '说好了', polishedOk: true } }]) })
    const original = globalThis.fetch
    const forms: FormData[] = []
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/voice/transcribe')) forms.push(init?.body as FormData)
      return original(input as RequestInfo, init)
    }))
    render(<Harness initial={report} />)
    const box = await enabled()
    caretAt(box, report.length)
    await new Promise((resolve) => setTimeout(resolve, 30))
    await record()
    await waitFor(() => expect(screen.getByTestId('value').textContent).toBe(`${report}说好了`))
    expect([...forms[0]!.keys()].sort()).toEqual(['file', 'scene'])
    for (const value of forms[0]!.values()) expect(String(value)).not.toContain('错误')
  })

  it('survives a whole batch of stream frames in one render', async () => {
    const deltas = Array.from({ length: 12 }, (_, index) => ({ event: 'delta', data: { text: `稿${index}` } }))
    answer({ transcribe: () => sse([{ event: 'raw', data: { text: '识别' } }, ...deltas, { event: 'done', data: { raw: '识别', polished: '终稿', polishedOk: true } }]) })
    render(<Harness initial="AB" />)
    const box = await enabled()
    caretAt(box, 2)
    await new Promise((resolve) => setTimeout(resolve, 30))
    await record()
    await waitFor(() => expect(screen.getByTestId('value').textContent).toBe('AB终稿'))
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('freezes when the person deletes the draft back to the original', async () => {
    let push: ((frame: string) => void) | null = null
    let close: (() => void) | null = null
    answer({
      transcribe: () => new Response(new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder()
          push = (frame) => controller.enqueue(encoder.encode(frame))
          close = () => controller.close()
          push('event: raw\ndata: {"text":"识别"}\n\n')
        },
      }), { status: 200 }),
    })
    render(<Harness initial="报错" />)
    const box = await enabled()
    caretAt(box, 2)
    await new Promise((resolve) => setTimeout(resolve, 30))
    await record()
    await waitFor(() => expect(screen.getByTestId('value').textContent).toBe('报错识别'))
    fireEvent.input(box, { target: { value: '报错' } })
    ;(push as ((frame: string) => void) | null)?.('event: done\ndata: {"raw":"识别","polished":"识别好了","polishedOk":true}\n\n')
    ;(close as (() => void) | null)?.()
    await waitFor(() => expect(screen.getByRole('status')).toBeTruthy())
    expect(screen.getByTestId('value').textContent).toBe('报错')
  })

  it('keeps the box when the person edits while the polish is still coming', async () => {
    let push: ((frame: string) => void) | null = null
    let close: (() => void) | null = null
    answer({
      transcribe: () => new Response(new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder()
          push = (frame) => controller.enqueue(encoder.encode(frame))
          close = () => controller.close()
          push('event: raw\ndata: {"text":"识别"}\n\n')
        },
      }), { status: 200 }),
    })
    render(<Harness initial="报错" />)
    const box = await enabled()
    caretAt(box, 2)
    await new Promise((resolve) => setTimeout(resolve, 30))
    await record()
    await waitFor(() => expect(screen.getByTestId('value').textContent).toBe('报错识别'))
    fireEvent.input(box, { target: { value: '报错我改了' } })
    ;(push as ((frame: string) => void) | null)?.('event: delta\ndata: {"text":"识别好了"}\n\n')
    ;(push as ((frame: string) => void) | null)?.('event: done\ndata: {"raw":"识别","polished":"识别好了","polishedOk":true}\n\n')
    ;(close as (() => void) | null)?.()
    await waitFor(() => expect(screen.getByRole('status')).toBeTruthy())
    expect(screen.getByTestId('value').textContent).toBe('报错我改了')
  })

  it('inserts at the very start', async () => {
    answer({ transcribe: () => sse([{ event: 'raw', data: { text: 'xx' } }, { event: 'done', data: { raw: 'xx', polished: 'yy', polishedOk: true } }]) })
    render(<Harness initial="AB" />)
    const box = await enabled()
    caretAt(box, 0)
    await new Promise((resolve) => setTimeout(resolve, 30))
    await record()
    await waitFor(() => expect(screen.getByTestId('value').textContent).toBe('yyAB'))
  })

  it('inserts in the middle without touching either side', async () => {
    answer({ transcribe: () => sse([{ event: 'raw', data: { text: 'xx' } }, { event: 'done', data: { raw: 'xx', polished: 'yy', polishedOk: true } }]) })
    render(<Harness initial="AB" />)
    const box = await enabled()
    caretAt(box, 1)
    await new Promise((resolve) => setTimeout(resolve, 30))
    await record()
    await waitFor(() => expect(screen.getByTestId('value').textContent).toBe('AyyB'))
  })
})

describe('live drafts', () => {
  it('shows grey text while recording and replaces it with the final draft', async () => {
    answer({
      live: () => json({ text: '明天下' }),
      transcribe: () => sse([{ event: 'raw', data: { text: '明天下' } }, { event: 'done', data: { raw: '明天下', polished: '明天下。', polishedOk: true } }]),
    })
    render(<Harness />)
    await enabled()
    fireEvent.click(screen.getByLabelText('语音输入'))
    await waitFor(() => expect(screen.getByLabelText('结束录音')).toBeTruthy())
    await waitFor(() => expect(screen.getByText('明天下')).toBeTruthy())
    fireEvent.click(screen.getByLabelText('结束录音'))
    await waitFor(() => expect(screen.getByTestId('value').textContent).toBe('明天下。'))
    expect(screen.queryByText('明天下')).toBeNull()
  })

  it('marks the page as dictating only while the microphone runs', async () => {
    answer({
      live: () => json({ text: '明天下' }),
      transcribe: () => sse([{ event: 'raw', data: { text: '明天下' } }, { event: 'done', data: { raw: '明天下', polished: '明天下。', polishedOk: true } }]),
    })
    render(<Harness />)
    await enabled()
    fireEvent.click(screen.getByLabelText('语音输入'))
    expect(document.documentElement.dataset.dictating).toBe('starting')
    await waitFor(() => expect(document.documentElement.dataset.dictating).toBe('recording'))
    await waitFor(() => expect(screen.getByLabelText('结束录音')).toBeTruthy())
    await waitFor(() => expect(screen.getByText('明天下')).toBeTruthy())
    fireEvent.click(screen.getByLabelText('结束录音'))
    await waitFor(() => expect(document.documentElement.dataset.dictating).toBeUndefined())
    await waitFor(() => expect(screen.getByTestId('value').textContent).toBe('明天下。'))
  })

  it('releases the recording mark when the conversation resets', async () => {
    answer({ live: () => json({ text: '明天下' }) })
    const view = render(<Harness resetKey="a" />)
    await enabled()
    fireEvent.click(screen.getByLabelText('语音输入'))
    await waitFor(() => expect(document.documentElement.dataset.dictating).toBe('recording'))
    view.rerender(<Harness resetKey="b" />)
    await waitFor(() => expect(document.documentElement.dataset.dictating).toBeUndefined())
  })

  it('marks a stopped live stream and still runs the final pass', async () => {
    let calls = 0
    answer({
      live: () => (calls++ === 0 ? json({ text: '明' }) : json({ error: { code: 'asr_failed', message: 'down' } }, 502)),
      transcribe: () => sse([{ event: 'raw', data: { text: '明天下' } }, { event: 'done', data: { raw: '明天下', polished: '明天下。', polishedOk: true } }]),
    })
    render(<Harness />)
    await enabled()
    fireEvent.click(screen.getByLabelText('语音输入'))
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy(), { timeout: 3_000 })
    fireEvent.click(screen.getByLabelText('结束录音'))
    await waitFor(() => expect(screen.getByTestId('value').textContent).toBe('明天下。'))
  })
})

describe('live lifecycle', () => {
  it('sends every live segment with real PCM, even at 48 kHz', async () => {
    stubMedia(48_000)
    answer({ live: () => json({ text: '嗯' }) })
    const payloads: Buffer[] = []
    const original = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/voice/live')) {
        const file = (init?.body as FormData).get('file') as File
        const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(reader.result as ArrayBuffer)
          reader.onerror = () => reject(reader.error)
          reader.readAsArrayBuffer(file)
        })
        payloads.push(Buffer.from(bytes))
      }
      return original(input as RequestInfo, init)
    }))
    render(<Harness />)
    await enabled()
    fireEvent.click(screen.getByLabelText('语音输入'))
    await waitFor(() => expect(payloads.length).toBeGreaterThanOrEqual(3), { timeout: 3_000 })
    for (const wav of payloads) {
      expect(wav.subarray(0, 4).toString('latin1')).toBe('RIFF')
      const bytes = wav.readUInt32LE(40)
      expect(bytes).toBeGreaterThan(0)
      expect(bytes / 2).toBeGreaterThanOrEqual(16_000 * 0.5)
      expect(bytes / 2).toBeLessThanOrEqual(16_000 * 0.7)
    }
    fireEvent.click(screen.getByText('取消'))
  })

  it('marks a first-segment failure and stops asking for more', async () => {
    let calls = 0
    answer({
      live: () => { calls += 1; return json({ error: { code: 'asr_failed', message: 'down' } }, 502) },
      transcribe: () => sse([{ event: 'raw', data: { text: '明天下' } }, { event: 'done', data: { raw: '明天下', polished: '', polishedOk: false } }]),
    })
    render(<Harness />)
    await enabled()
    fireEvent.click(screen.getByLabelText('语音输入'))
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy(), { timeout: 3_000 })
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(calls).toBe(1)
    fireEvent.click(screen.getByLabelText('结束录音'))
  })

  it('aborts an in-flight segment on stop and ignores its late text', async () => {
    let seen: AbortSignal | null = null
    let settle: ((response: Response) => void) | null = null
    answer({
      live: () => new Promise<Response>((resolve) => {
        settle = resolve
      }),
    })
    const original = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/voice/live')) seen = init?.signal ?? null
      return original(input as RequestInfo, init)
    }))
    render(<Harness />)
    await enabled()
    fireEvent.click(screen.getByLabelText('语音输入'))
    await waitFor(() => expect(seen).not.toBeNull(), { timeout: 3_000 })
    fireEvent.click(screen.getByText('取消'))
    expect((seen as AbortSignal | null)?.aborted).toBe(true)
    ;(settle as ((response: Response) => void) | null)?.(json({ text: '晚到' }))
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(screen.queryByText('晚到')).toBeNull()
  })

  it('keeps polling after a busy segment', async () => {
    let calls = 0
    answer({ live: () => (calls++ === 0 ? json({ error: { code: 'voice_live_busy', message: 'busy' } }, 429) : json({ text: '继续' })) })
    render(<Harness />)
    await enabled()
    fireEvent.click(screen.getByLabelText('语音输入'))
    await waitFor(() => expect(screen.getByText('继续')).toBeTruthy(), { timeout: 3_000 })
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(screen.getByText('取消'))
  })

  it('drops a take that was still asking for the microphone on a switch', async () => {
    answer({})
    let grant: ((stream: unknown) => void) | null = null
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: () => new Promise((resolve) => { grant = resolve }) },
    })
    const view = render(<Harness resetKey="a" />)
    await enabled()
    fireEvent.click(screen.getByLabelText('语音输入'))
    view.rerender(<Harness resetKey="b" />)
    ;(grant as ((stream: unknown) => void) | null)?.({ getTracks: () => [], getAudioTracks: () => [] })
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(screen.getByLabelText('语音输入')).toBeTruthy()
    expect(screen.getByTestId('value').textContent).toBe('')
  })

  it('drops a take that was still loading the worklet on a switch', async () => {
    answer({})
    let added: (() => void) | null = null
    FakeContext.addModule = () => new Promise((resolve) => { added = resolve })
    const view = render(<Harness resetKey="a" />)
    await enabled()
    fireEvent.click(screen.getByLabelText('语音输入'))
    await waitFor(() => expect(added).not.toBeNull())
    view.rerender(<Harness resetKey="b" />)
    ;(added as (() => void) | null)?.()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(screen.getByLabelText('语音输入')).toBeTruthy()
  })

  it('clears the live draft when the conversation changes', async () => {
    answer({ live: () => json({ text: '会话一的灰字' }) })
    const view = render(<Harness resetKey="a" />)
    await enabled()
    fireEvent.click(screen.getByLabelText('语音输入'))
    await waitFor(() => expect(screen.getByText('会话一的灰字')).toBeTruthy(), { timeout: 3_000 })
    view.rerender(<Harness resetKey="b" />)
    await waitFor(() => expect(screen.getByLabelText('语音输入')).toBeTruthy())
    expect(screen.queryByText('会话一的灰字')).toBeNull()
  })
})

describe('hints and faults', () => {
  async function unchangedEdit(noticeMs = 3_000): Promise<void> {
    answer({ edit: () => json({ action: 'unchanged', text: '' }) })
    render(<Harness initial="周四下午四点" noticeMs={noticeMs} />)
    const box = await enabled()
    select(box, 0, 3)
    await waitFor(() => expect(screen.getByLabelText('语音修改选中的 3 字')).toBeTruthy())
    fireEvent.click(screen.getByLabelText('语音修改选中的 3 字'))
    await waitFor(() => expect(screen.getByLabelText('结束录音')).toBeTruthy())
    await new Promise((resolve) => setTimeout(resolve, 150))
    fireEvent.click(screen.getByLabelText('结束录音'))
    await waitFor(() => expect(screen.getByRole('status')).toBeTruthy())
  }

  it('lets a hint go by itself after about three seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      await unchangedEdit()
      expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
      expect(screen.queryByText('详情')).toBeNull()
      await act(async () => { await vi.advanceTimersByTimeAsync(3_100) })
      expect(screen.queryByRole('status')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('clears a hint as soon as the person types', async () => {
    await unchangedEdit()
    fireEvent.input(screen.getByLabelText('box'), { target: { value: '周四下午五点' } })
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
  })

  it('clears a fault on typing but keeps the take for retry', async () => {
    let calls = 0
    answer({
      transcribe: () => (calls++ === 0
        ? sse([{ event: 'error', data: { code: 'asr_timeout', message: 'slow' } }])
        : sse([{ event: 'raw', data: { text: '重试成功' } }, { event: 'done', data: { raw: '重试成功', polished: '', polishedOk: false } }])),
    })
    render(<Harness />)
    await enabled()
    await record()
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    fireEvent.input(screen.getByLabelText('box'), { target: { value: '打到一半' } })
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    fireEvent.click(screen.getByText('重试'))
    await waitFor(() => expect(screen.getByTestId('value').textContent).toBe('打到一半重试成功'))
  })

  it('ignores typing in another control', async () => {
    answer({ transcribe: () => sse([{ event: 'error', data: { code: 'asr_timeout', message: 'slow' } }]) })
    render(<Harness />)
    await enabled()
    await record()
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    fireEvent.input(screen.getByLabelText('other'), { target: { value: 'x' } })
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
  })

  it('does not show a ghost retry after a fault starts the next take', async () => {
    answer({})
    render(<Harness />)
    await enabled()
    await record()
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: () => Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' })) },
    })
    fireEvent.click(screen.getByLabelText('语音输入'))
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    fireEvent.input(screen.getByLabelText('box'), { target: { value: '打字' } })
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
  })

  it('does not duplicate a raw draft when retrying after a broken stream', async () => {
    let calls = 0
    answer({
      transcribe: () => (calls++ === 0
        ? sse([{ event: 'raw', data: { text: '识别' } }, { event: 'error', data: { code: 'asr_failed', message: 'cut' } }])
        : sse([{ event: 'raw', data: { text: '识别' } }, { event: 'done', data: { raw: '识别', polished: '识别好了', polishedOk: true } }])),
    })
    render(<Harness initial="报错" />)
    const box = await enabled()
    caretAt(box, 2)
    await new Promise((resolve) => setTimeout(resolve, 30))
    await record()
    await waitFor(() => expect(screen.getByTestId('value').textContent).toBe('报错识别'))
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(screen.getByTestId('value').textContent).toBe('报错识别好了'))
  })

  it('retries at the moved caret when no raw arrived', async () => {
    let calls = 0
    answer({
      transcribe: () => (calls++ === 0
        ? sse([{ event: 'error', data: { code: 'asr_timeout', message: 'slow' } }])
        : sse([{ event: 'raw', data: { text: 'xx' } }, { event: 'done', data: { raw: 'xx', polished: 'yy', polishedOk: true } }])),
    })
    render(<Harness initial="AB" />)
    const box = await enabled()
    caretAt(box, 2)
    await new Promise((resolve) => setTimeout(resolve, 30))
    await record()
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    caretAt(box, 1)
    await new Promise((resolve) => setTimeout(resolve, 30))
    const retry = screen.getAllByRole('button', { name: '重试' })[0]!
    expect(fireEvent.pointerDown(retry)).toBe(false)
    fireEvent.click(retry)
    await waitFor(() => expect(screen.getByTestId('value').textContent).toBe('AyyB'))
  })

  it('clears the undo row when the person sends after an edit', async () => {
    answer({ edit: () => json({ action: 'replace', text: '周四下午三点' }) })
    render(<Harness initial="周四下午四点" />)
    const box = await enabled()
    select(box, 0, 3)
    await waitFor(() => expect(screen.getByLabelText('语音修改选中的 3 字')).toBeTruthy())
    fireEvent.click(screen.getByLabelText('语音修改选中的 3 字'))
    await waitFor(() => expect(screen.getByLabelText('结束录音')).toBeTruthy())
    await new Promise((resolve) => setTimeout(resolve, 150))
    fireEvent.click(screen.getByLabelText('结束录音'))
    await waitFor(() => expect(screen.getByText('撤销')).toBeTruthy())
    fireEvent.click(screen.getByText('send'))
    await waitFor(() => expect(screen.queryByText('撤销')).toBeNull())
  })

  it('drops the kept take once the person sends', async () => {
    answer({ transcribe: () => sse([{ event: 'error', data: { code: 'asr_timeout', message: 'slow' } }]) })
    render(<Harness />)
    await enabled()
    await record()
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    expect(fireEvent.pointerDown(screen.getAllByRole('button', { name: '重试' })[0]!)).toBe(false)
    fireEvent.input(screen.getByLabelText('box'), { target: { value: '手打' } })
    fireEvent.click(screen.getByText('send'))
    await waitFor(() => expect(screen.queryByRole('button', { name: '重试' })).toBeNull())
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('keeps a permission fault until the next action', async () => {
    answer({})
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: () => Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' })) },
    })
    render(<Harness noticeMs={20} />)
    await enabled()
    fireEvent.click(screen.getByLabelText('语音输入'))
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(screen.getByRole('alert')).toBeTruthy()
    expect((screen.getByText('详情').closest('details') as HTMLDetailsElement).open).toBe(false)
  })
})

describe('stream failures', () => {
  it('waits longer than the server ASR timeout before calling the stream dead', () => {
    expect(STREAM_IDLE_MS).toBeGreaterThan(20_000)
  })

  it('falls back to the raw transcript when the stream ends early', async () => {
    answer({ transcribe: () => sse([{ event: 'raw', data: { text: '识别原文' } }, { event: 'delta', data: { text: '半截润色' } }]) })
    render(<Harness />)
    await enabled()
    await record()
    await waitFor(() => expect(screen.getByTestId('value').textContent).toBe('识别原文'))
    expect(screen.getByText('没识别成功，再试一次。')).toBeTruthy()
  })

  it('keeps the old draft when the transcript is empty', async () => {
    answer({ transcribe: () => sse([{ event: 'raw', data: { text: '' } }, { event: 'done', data: { raw: '', polished: '', polishedOk: false } }]) })
    render(<Harness initial="原来的草稿" />)
    await enabled()
    await record()
    await waitFor(() => expect(screen.getByText('这段没听清，再说一次。')).toBeTruthy())
    expect(screen.getByTestId('value').textContent).toBe('原来的草稿')
  })

  it('turns an idle stream into a retryable timeout', async () => {
    answer({ transcribe: () => new Response(new ReadableStream({ start() {} }), { status: 200 }) })
    render(<Harness idleMs={20} />)
    await enabled()
    await record()
    await waitFor(() => expect(screen.getByText('识别太久没回来，再试一次。')).toBeTruthy())
    expect(screen.getByText('重试')).toBeTruthy()
  })
})

describe('spoken edit failures', () => {
  it('says the model failed instead of "nothing to change"', async () => {
    answer({ edit: () => json({ error: { code: 'edit_failed', message: '模型出错' } }, 502) })
    render(<Harness initial="周四下午四点" />)
    const box = await enabled()
    select(box, 0, 3)
    await waitFor(() => expect(screen.getByLabelText('语音修改选中的 3 字')).toBeTruthy())
    fireEvent.click(screen.getByLabelText('语音修改选中的 3 字'))
    await waitFor(() => expect(screen.getByLabelText('结束录音')).toBeTruthy(), { timeout: 3_000 })
    await new Promise((resolve) => setTimeout(resolve, 150))
    fireEvent.click(screen.getByLabelText('结束录音'))
    await waitFor(() => expect(screen.getByText(/没改成/)).toBeTruthy())
    expect(screen.getByText('重试')).toBeTruthy()
  })

  it('does not resend a clip the server says is malformed', async () => {
    answer({ transcribe: () => sse([{ event: 'error', data: { code: 'audio_too_long', message: '太长' } }]) })
    render(<Harness />)
    await enabled()
    await record()
    await waitFor(() => expect(screen.getByText('这段录音没听清，重录一次。')).toBeTruthy())
    fireEvent.click(screen.getByText('重试'))
    await waitFor(() => expect(screen.getByLabelText('结束录音')).toBeTruthy(), { timeout: 3_000 })
  })
})

describe('undo', () => {
  it('keeps later typing when the changed text still matches', async () => {
    answer({ edit: () => json({ action: 'replace', text: '周四下午三点' }) })
    const original = globalThis.fetch
    const forms: FormData[] = []
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/voice/edit')) forms.push(init?.body as FormData)
      return original(input as RequestInfo, init)
    }))
    render(<Harness initial="周四下午四点" />)
    const box = await enabled()
    select(box, 0, 3)
    await waitFor(() => expect(screen.getByLabelText('语音修改选中的 3 字')).toBeTruthy())
    fireEvent.click(screen.getByLabelText('语音修改选中的 3 字'))
    await waitFor(() => expect(screen.getByLabelText('结束录音')).toBeTruthy(), { timeout: 3_000 })
    await new Promise((resolve) => setTimeout(resolve, 150))
    fireEvent.click(screen.getByLabelText('结束录音'))
    await waitFor(() => expect(screen.getByTestId('value').textContent).toBe('周四下午三点午四点'))
    expect([...forms[0]!.keys()].sort()).toEqual(['file', 'scene', 'selected'])
    fireEvent.click(screen.getByText('撤销'))
    expect(screen.getByTestId('value').textContent).toBe('周四下午四点')
  })

  it('refuses to undo over a later manual edit', async () => {
    answer({ edit: () => json({ action: 'replace', text: '周四下午三点' }) })
    render(<Harness initial="周四下午四点" />)
    const box = await enabled()
    select(box, 0, 3)
    await waitFor(() => expect(screen.getByLabelText('语音修改选中的 3 字')).toBeTruthy())
    fireEvent.click(screen.getByLabelText('语音修改选中的 3 字'))
    await waitFor(() => expect(screen.getByLabelText('结束录音')).toBeTruthy(), { timeout: 3_000 })
    await new Promise((resolve) => setTimeout(resolve, 150))
    fireEvent.click(screen.getByLabelText('结束录音'))
    await waitFor(() => expect(screen.getByText('撤销')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('box'), { target: { value: '手动改过的草稿' } })
    fireEvent.click(screen.getByText('撤销'))
    expect(screen.getByTestId('value').textContent).toBe('手动改过的草稿')
  })
})
