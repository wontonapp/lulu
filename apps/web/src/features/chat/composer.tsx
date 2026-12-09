import { ComposerPrimitive } from '@assistant-ui/react'
import { useRef, useState, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from 'react'

import { Paperclip, X } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DirectCard } from '@/features/computer/direct-card'
import type { useInputSuggestions } from '@/features/suggest/composer/engine'
import { SuggestionBar } from '@/features/suggest/suggestion-bar'
import { cn } from '@/lib/utils'

import { FileTiles } from './attachment-tile'
import { hasInput } from './composer-actions'
import { AttachButton, COMPOSER_INPUT, ComposerActions, ComposerBar, GhostText } from './composer-bar'
import type { Dictation } from './use-dictation'
import { DictationButton, DictationRows } from './voice-input'

const MAX_ROWS = 8

export interface ComposerProps {
  mobile: boolean
  composerRef: RefObject<HTMLTextAreaElement | null>
  typed: string
  setTyped: (value: string) => void
  caret: number | null
  setCaret: (value: number | null) => void
  rememberDraft: (value: string) => void
  files: File[]
  setFiles: Dispatch<SetStateAction<File[]>>
  addFiles: (list: FileList | File[] | null) => void
  sending: boolean
  suggest: ReturnType<typeof useInputSuggestions>
  voice: Dictation
  working: boolean | undefined
  placeholder: string | undefined
  autoFocus: boolean | undefined
  onTyping: ((typing: boolean) => void) | undefined
  onStop: (() => Promise<void> | void) | undefined
  composerLeading: ReactNode
  composerPicks: { key: string; label: string; onRemove: () => void }[] | undefined
  slot: string | null | undefined
  slotFiles: File[]
  onSlotFiles: ((files: File[]) => void) | undefined
  sendProgress: { done: number; total: number; name: string } | null | undefined
  onSubmit: (text: string) => void
}

/** The input capsule of a thread: attachments, dictation, the ghost suggestion, stop and send. */
export function Composer({
  mobile, composerRef, typed, setTyped, caret, setCaret, rememberDraft, files, setFiles, addFiles, sending, suggest, voice, working,
  placeholder, autoFocus, onTyping, onStop, composerLeading, composerPicks, slot, slotFiles, onSlotFiles, sendProgress, onSubmit,
}: ComposerProps) {
  const [atMax, setAtMax] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const slotInputRef = useRef<HTMLInputElement>(null)
  const syncCaret = (): void => {
    const node = composerRef.current
    if (!node) return
    setCaret(node.selectionStart === node.selectionEnd ? node.selectionStart : null)
  }
  const ghost = atMax ? null : suggest.ghost
  const sendable = hasInput(typed, files.length, slotFiles.length, composerPicks?.length ?? 0)

  return (
    <>
    {files.length > 0 && <DirectCard />}
    {mobile && <SuggestionBar items={suggest.chips} onPick={suggest.takeChip} />}
    <ComposerPrimitive.Root style={{ viewTransitionName: 'composer' }}>
      <ComposerBar
        rows={
          <>
            {slot && (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed px-3 py-2 text-muted-foreground">
                <Paperclip className="size-3.5" />
                <span>这个模板需要：{slot}</span>
                <input
                  ref={slotInputRef}
                  type="file"
                  hidden
                  onChange={(event) => {
                    const picked = Array.from(event.target.files ?? [])
                    if (picked.length) onSlotFiles?.(picked)
                    event.target.value = ''
                  }}
                />
                <Button variant="outline" size="sm" className="h-7" onClick={() => slotInputRef.current?.click()}>
                  选择文件
                </Button>
                {slotFiles.length > 0 && (
                  <div className="flex w-full min-w-0 flex-col">
                    <FileTiles files={slotFiles} onRemove={(index) => onSlotFiles?.(slotFiles.filter((_, i) => i !== index))} />
                  </div>
                )}
              </div>
            )}
            {!slot && <FileTiles files={files} onRemove={(index) => setFiles((prev) => prev.filter((_, i) => i !== index))} />}
            {sending && (
              <div className="flex items-center gap-2 text-muted-foreground">
                <Spinner className="size-3" />
                {sendProgress ? `正在传第 ${sendProgress.done + 1}/${sendProgress.total} 个：${sendProgress.name}` : '正在发送…'}
              </div>
            )}
            {composerPicks && composerPicks.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {composerPicks.map((pick) => (
                  <span key={pick.key} className="inline-flex max-w-full items-center gap-1 rounded-md border border-info/30 bg-info/8 py-0.5 pr-1 pl-2 text-[11px] text-info">
                    <span className="truncate">{pick.label}</span>
                    <button type="button" className="rounded p-0.5 hover:bg-background" onClick={pick.onRemove} aria-label={`移除 ${pick.label}`}>
                      <X className="size-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <DictationRows voice={voice} />
            {composerLeading && <div className="flex">{composerLeading}</div>}
          </>
        }
        start={
          <>
            <input ref={inputRef} type="file" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = '' }} />
            <Tooltip>
              <TooltipTrigger asChild>
                <AttachButton onClick={() => inputRef.current?.click()} />
              </TooltipTrigger>
              <TooltipContent>添加附件，也可以直接拖进来</TooltipContent>
            </Tooltip>
          </>
        }
        end={
          <>
            <DictationButton voice={voice} />
            <ComposerActions state={{ working: !!working, hasInput: sendable, sending }} track="chat.send" onSend={() => onSubmit(typed)} {...(onStop ? { onStop } : {})} />
          </>
        }
      >
        {ghost && <GhostText typed={typed} ghost={ghost} />}
        <ComposerPrimitive.Input
          ref={composerRef}
          autoFocus={autoFocus}
          placeholder={placeholder}
          submitMode="enter"
          onChange={(event) => {
            rememberDraft(event.target.value)
            setTyped(event.target.value)
            syncCaret()
            onTyping?.(event.target.value !== '')
          }}
          onSelect={syncCaret}
          onFocus={syncCaret}
          onKeyUp={syncCaret}
          onCompositionStart={suggest.compositionStart}
          onCompositionEnd={() => {
            suggest.compositionEnd()
            syncCaret()
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return
            if (suggest.blocked()) {
              if (event.key === 'Enter' && !event.shiftKey) event.preventDefault()
              return
            }
            // The runtime's own Enter ignores an empty box; an attachment, a pick or a template file alone is still a message.
            if (event.key === 'Enter' && !event.shiftKey && typed.trim() === '' && sendable) {
              event.preventDefault()
              onSubmit('')
              return
            }
            if (ghost && (event.key === 'Tab' || (event.key === 'ArrowRight' && caret === typed.length))) {
              event.preventDefault()
              suggest.accept()
              return
            }
            if (ghost && event.key === 'Escape') {
              event.preventDefault()
              suggest.dismiss()
              return
            }
            if (event.key === 'Backspace' || event.key === 'Delete') suggest.noteBackspace()
          }}
          onPaste={(event) => {
            // Pasted screenshots and files become attachments, like dropping them.
            const pasted = Array.from(event.clipboardData.files)
            if (pasted.length === 0) return
            event.preventDefault()
            addFiles(pasted)
          }}
          minRows={1}
          maxRows={MAX_ROWS}
          onHeightChange={(height, { rowHeight }) => setAtMax(height > rowHeight * MAX_ROWS)}
          className={cn(
            COMPOSER_INPUT,
            'overflow-x-hidden',
            atMax ? 'scrollbar-thin overflow-y-auto' : 'overflow-y-hidden',
            ghost && 'placeholder:text-transparent',
          )}
        />
      </ComposerBar>
    </ComposerPrimitive.Root>
    </>
  )
}
