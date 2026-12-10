import { Mic, Stop } from '@/components/icons'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'

import { ComposerButton } from './composer-bar'
import type { Dictation } from './use-dictation'

/** Recording, hint and error rows for the composer; the mic stays in the bar. */
export function DictationRows({ voice }: { voice: Dictation }) {
  if (!voice.enabled) return null
  const live = voice.liveText !== '' || voice.liveError
    ? (
        <div className="text-muted-foreground">
          {voice.liveText}
          {voice.liveError && <span role="alert" className={voice.liveText === '' ? 'text-warning' : 'ml-1 text-warning'}>灰字停了，定稿照常</span>}
        </div>
      )
    : null
  if (voice.phase === 'recording') {
    return (
      <>
      {live}
      <div className="flex items-center gap-2 text-muted-foreground">
        {voice.mode === 'edit' ? (
          <span className="text-seal">改选中 {voice.selectionChars} 字</span>
        ) : (
          <>
            <span className="tabular-nums text-seal">{voice.seconds}</span>
            <span aria-hidden className="flex h-4 items-end gap-0.5 text-seal">
              {[0.45, 0.75, 1, 0.7, 0.5].map((weight, index) => (
                <span
                  key={index}
                  className="w-0.5 rounded-full bg-current transition-[height] duration-75"
                  style={{ height: `${4 + Math.max(voice.level, 0.22) * 12 * weight}px` }}
                />
              ))}
            </span>
          </>
        )}
        <span className="flex-1" />
        <button type="button" className="rounded text-muted-foreground hover:text-foreground" onClick={() => void voice.finish(true)}>
          取消
        </button>
      </div>
      </>
    )
  }
  if (voice.phase === 'transcribing') {
    return (
      <>
      {live}
      <div className="flex items-center gap-2 text-muted-foreground">
        <Spinner className="size-3" />
        {voice.mode === 'edit' ? '改写中…' : '识别中…'}
      </div>
      </>
    )
  }
  if (voice.phase === 'error' && voice.error?.kind === 'notice') {
    return <div role="status" className="text-muted-foreground">{voice.error.message}</div>
  }
  if (voice.phase === 'error' && !voice.error && voice.retryable) {
    return (
      <div className="flex items-center gap-2">
        <span>上次没传上去</span>
        <button type="button" className="rounded text-info hover:underline" onPointerDown={(event) => event.preventDefault()} onClick={voice.retry}>
          重试
        </button>
      </div>
    )
  }
  if (voice.phase === 'error' && voice.error) {
    return (
      <div role="alert">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>{voice.error.message}</span>
          <button type="button" className="rounded text-info hover:underline" onPointerDown={(event) => event.preventDefault()} onClick={() => (voice.retryable ? voice.retry() : voice.start())}>
            重试
          </button>
        </div>
        <details className="mt-1 text-muted-foreground">
          <summary className="cursor-pointer select-none">详情</summary>
          <p className="mt-1 break-all font-mono text-[10px]">{voice.error.detail}</p>
        </details>
      </div>
    )
  }
  if (voice.edited) {
    return (
      <div className="flex items-center gap-2 text-muted-foreground">
        <span>已修改</span>
        <button type="button" className="rounded hover:text-foreground" onClick={voice.undo}>
          撤销
        </button>
      </div>
    )
  }
  const selection = voice.selectionChars >= 2
    ? <span className="text-muted-foreground">语音修改选中的 {voice.selectionChars} 字</span>
    : null
  if (selection) {
    return <div className="flex flex-wrap items-center gap-3">{selection}</div>
  }
  return null
}

export function DictationButton({ voice }: { voice: Dictation }) {
  if (!voice.enabled) return null
  const start = (): void => {
    if (voice.phase === 'recording') void voice.finish(false)
    else if (voice.phase === 'idle' || voice.phase === 'error') voice.start()
  }
  const busy = voice.phase === 'starting' || voice.phase === 'transcribing'
  const editing = voice.selectionChars >= 2
  return (
    <ComposerButton
      className={cn(editing && voice.phase !== 'recording' && 'ring-1 ring-border')}
      onClick={start}
      onPointerDown={(event) => event.preventDefault()}
      disabled={busy}
      data-track="chat.voice"
      aria-label={voice.phase === 'recording' ? '结束录音' : editing ? `语音修改选中的 ${voice.selectionChars} 字` : '语音输入'}
    >
      {busy ? <Spinner className="size-6" /> : voice.phase === 'recording' ? <Stop /> : <Mic />}
    </ComposerButton>
  )
}
