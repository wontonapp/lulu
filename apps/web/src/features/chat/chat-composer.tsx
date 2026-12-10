import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type Ref, type RefObject } from 'react'
import { toast } from 'sonner'

import { useMe } from '@/features/auth/session'
import { persister, useCacheOwner } from '@/lib/query-cache'
import type { MentionHandle } from '@/features/groups/mention-input'
import { useInputSuggestions } from '@/features/suggest/composer/engine'
import { SuggestionBar } from '@/features/suggest/suggestion-bar'
import { trackSuggestion } from '@/features/suggest/telemetry'
import type { SuggestContext, SuggestionProvider } from '@/features/suggest/types'
import { useIsMobile } from '@/hooks/use-media'
import { isTouch } from '@/features/shell/screen'
import type { Scene } from '@/lib/voice'
import { cn } from '@/lib/utils'

import { clipboardFiles, looksLikeFileNames } from './attach-files'
import { FileTiles } from './attachment-tile'
import { hasInput } from './composer-actions'
import { readDraft, writeDraft } from './draft-store'
import { AttachButton, COMPOSER_INPUT, ComposerActions, ComposerBar, GhostText } from './composer-bar'
import { useDictation } from './use-dictation'
import { useMentionDictation, useTextareaDictation } from './use-dictation-binding'
import { DictationButton, DictationRows } from './voice-input'

export interface ComposerPayload {
  text: string
  files: File[]
}

/** What the page's slots can show about the box right now. */
export interface ComposerSlotState {
  sending: boolean
  files: File[]
}

export interface ComposerHandle {
  /** For a page that takes drops on a wider area than the box. */
  addFiles: (list: FileList | File[]) => void
}

export interface ChatComposerProps {
  value: string
  onChange: (next: string) => void
  /** The line is already out of the box when this runs; a rejection is the page's to show. */
  onSubmit: (payload: ComposerPayload) => Promise<unknown> | void
  /** The page has something to send besides text and files (a picked selection); it makes the line sendable. */
  canSendExtra?: boolean
  /** Return false to keep the line in the box (a limit the page enforces). */
  beforeSubmit?: (payload: ComposerPayload) => boolean
  /** One draft per account and key; the same key is the same conversation. */
  draftKey: string
  scene: Scene
  sendTrack: 'chat.send' | 'dm.send' | 'group.send'
  placeholder: string
  /** The input's accessible name; the placeholder when absent. */
  label?: string
  maxLength?: number
  /** Running or queued; waiting for an answer is not work. */
  running?: boolean
  onStop?: () => Promise<void> | void
  onTyping?: (hasText: boolean) => void
  suggestions?: { providers: readonly SuggestionProvider[]; context: Omit<SuggestContext, 'text' | 'cursor' | 'isMobile'> }
  attachments?: {
    accept?: (file: File) => boolean
    /** What to say when nothing dropped or pasted was accepted. */
    rejectNote?: string
    /** Take files dropped anywhere on the page, not only on the box. */
    windowDrop?: boolean
    maxFiles?: number
    /** Paste takes any file, not only what `accept` lets in. */
    paste?: 'any'
  }
  /** Fills the box, focuses it and keeps it as the draft when `seq` changes. */
  fill?: { text: string; seq: number } | null
  /** Moves the cursor into the box each time the number changes. */
  focusToken?: number
  /** Sits right over the input (a question card). */
  above?: ReactNode | ((state: ComposerSlotState) => ReactNode)
  /** Rows inside the capsule, under the attachments and the dictation status. */
  rows?: ReactNode | ((state: ComposerSlotState) => ReactNode)
  /** Replaces the textarea; `onChange` and `onSubmit` are the shared ones. */
  renderInput?: (input: { placeholder: string; onChange: (next: string) => void; onSubmit: (text?: string) => boolean }) => ReactNode
  /** The input is a mention box: dictation and focus go through its handle. */
  mention?: RefObject<MentionHandle | null>
  className?: string
  /** On the capsule itself, for a view transition. */
  capsuleStyle?: CSSProperties
  handle?: Ref<ComposerHandle>
}

/**
 * The chat input of the main chat, private chats, groups, side chats and the task page: the text box,
 * Enter and input-method rules, dictation, suggestions, attachments, the
 * per-account draft and the typing signal. What differs per page comes in as
 * props and slots.
 */
export function ChatComposer({
  value, onChange, onSubmit, canSendExtra = false, beforeSubmit, draftKey, scene, sendTrack, placeholder, label, maxLength, running = false, onStop, onTyping,
  suggestions, attachments, fill, focusToken, above, rows, renderInput, mention, className, capsuleStyle, handle,
}: ChatComposerProps) {
  const mobile = useIsMobile()
  const me = useMe()
  const [files, setFiles] = useState<File[]>([])
  const filesNow = useRef<File[]>([])
  const setAttached = useCallback((next: File[]): void => {
    filesNow.current = next
    setFiles(next)
  }, [])
  const [sending, setSending] = useState(false)
  const [caret, setCaret] = useState<number | null>(0)
  const [atMax, setAtMax] = useState(false)
  // A second Enter can land before the state has re-rendered.
  const sendingNow = useRef(false)
  const box = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const emptyMention = useRef<MentionHandle>(null)
  const cacheOwner = useCacheOwner()
  // Same sources as the pending sends: a cold start paints before /me answers.
  const owner = me.data?.id ?? cacheOwner ?? persister.snapshotOwner()
  const draftStorage = owner ? `atelier.draft.${owner}.${draftKey}` : null
  const maxFiles = attachments?.maxFiles
  const accept = attachments?.accept
  const pasteAny = attachments?.paste === 'any'

  const keep = (next: string): void => {
    if (draftStorage) writeDraft(draftStorage, next)
  }
  /** Every change that comes from the person: typing, dictation, a picked suggestion. */
  const put = (next: string, at?: number): void => {
    onChange(next)
    keep(next)
    onTyping?.(next !== '')
    if (at !== undefined) setCaret(at)
  }

  const textareaTarget = useTextareaDictation({ scene, box, setText: (next) => put(next, next.length) })
  const mentionTarget = useMentionDictation({ scene, mention: mention ?? emptyMention, setText: (next) => put(next) })
  const voice = useDictation(mention ? mentionTarget : textareaTarget, { resetKey: draftKey })

  const suggest = useInputSuggestions({
    providers: suggestions?.providers ?? [],
    base: suggestions?.context ?? { chatId: null, chatKind: 'main', projectId: null },
    text: value,
    cursor: caret,
    isMobile: mobile,
    enabled: (suggestions?.providers.length ?? 0) > 0,
    setText: (next) => put(next, next.length),
    focus: () => box.current?.focus(),
    onShown: (items) => {
      for (const item of items) if (item.source !== 'followup') trackSuggestion(item.source, 'shown', mobile ? 'mobile' : 'desktop')
    },
    onAccepted: (item) => trackSuggestion(item.source, 'accepted', mobile ? 'mobile' : 'desktop'),
  })

  // /dm/:id and /group/:id keep this component across chats; what was attached belongs to the one it was picked in.
  const shownKey = useRef(draftKey)
  useEffect(() => {
    if (shownKey.current === draftKey) return
    shownKey.current = draftKey
    setAttached([])
  }, [draftKey, setAttached])

  const restored = useRef<{ draftKey: string; owner: string | null } | null>(null)
  useEffect(() => {
    // Dev StrictMode runs effects twice; one restore per account and key.
    const last = restored.current
    if (last?.draftKey === draftKey && last.owner === owner) return
    restored.current = { draftKey, owner }
    if (!draftStorage) return
    // What was typed before the account was known is the account's draft now; it is not overwritten.
    if (last?.draftKey === draftKey && last.owner === null && value !== '') {
      writeDraft(draftStorage, value)
      return
    }
    const saved = readDraft(draftStorage)
    onChange(saved)
    setCaret(saved.length)
    // Only a new key or account restores; typing must not be overwritten.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey, owner])

  // A phone or a tablet keeps its keyboard down until the box is tapped; a touch laptop is driven by a mouse.
  useEffect(() => {
    if (mobile || isTouch()) return
    if (mention) mention.current?.focus()
    else box.current?.focus({ preventScroll: true })
  }, [draftKey, mobile, mention])

  useEffect(() => {
    if (!fill || fill.seq === 0) return
    put(fill.text, fill.text.length)
    if (mention) mention.current?.focus()
    else box.current?.focus()
    // Only a new fill overwrites the box.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fill?.seq])

  useEffect(() => {
    if (!focusToken) return
    if (mention) mention.current?.focus()
    else box.current?.focus()
  }, [focusToken, mention])

  // The ghost sits over a box that stops growing; once it scrolls the two no longer line up.
  useLayoutEffect(() => {
    const node = box.current
    if (node) setAtMax(node.scrollHeight > node.clientHeight + 1)
  }, [value])

  /** The picker takes any file; dropping is held to `accept`, and so is pasting unless `paste: 'any'`. */
  const addFiles = useCallback((list: FileList | File[] | null, from: 'pick' | 'drop' | 'paste', note?: string) => {
    if (!list) return
    const incoming = Array.from(list)
    const held = accept !== undefined && (from === 'drop' || (from === 'paste' && !pasteAny))
    const taken = held ? incoming.filter(accept) : incoming
    if (taken.length === 0) {
      if (incoming.length > 0 && note) toast(note)
      return
    }
    const next = [...filesNow.current, ...taken]
    const over = maxFiles !== undefined && next.length > maxFiles
    setAttached(over ? next.slice(0, maxFiles) : next)
    // Outside an updater, which development runs twice.
    if (over) toast(`一次最多 ${maxFiles} 个文件`)
  }, [accept, maxFiles, pasteAny, setAttached])

  const windowDrop = attachments?.windowDrop === true
  const rejectNote = attachments?.rejectNote
  useEffect(() => {
    if (!windowDrop) return
    const hasFiles = (event: DragEvent): boolean => event.dataTransfer?.types.includes('Files') === true
    const over = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      event.preventDefault()
      event.dataTransfer!.dropEffect = 'copy'
    }
    const enter = (event: DragEvent): void => {
      if (hasFiles(event)) event.preventDefault()
    }
    const drop = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      event.preventDefault()
      addFiles(event.dataTransfer!.files, 'drop', rejectNote)
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragover', over)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragover', over)
      window.removeEventListener('drop', drop)
    }
  }, [windowDrop, rejectNote, addFiles])

  useImperativeHandle(handle, () => ({ addFiles: (list) => addFiles(list, 'drop') }), [addFiles])

  const submit = (override?: string): boolean => {
    const text = (override ?? value).trim()
    const attached = filesNow.current
    if (sendingNow.current || !hasInput(text, attached.length, canSendExtra ? 1 : 0)) return false
    const payload = { text, files: attached }
    if (beforeSubmit && !beforeSubmit(payload)) return false
    sendingNow.current = true
    setSending(true)
    // The sentence lives in the bubble from now on; the box empties at once.
    setAttached([])
    onChange('')
    keep('')
    setCaret(0)
    onTyping?.(false)
    voice.discard()
    void (async () => {
      try {
        await onSubmit(payload)
      } catch {
        // The page's bubble marks the failure.
      } finally {
        sendingNow.current = false
        setSending(false)
      }
    })()
    return true
  }

  const syncCaret = (): void => {
    const node = box.current
    if (node) setCaret(node.selectionStart === node.selectionEnd ? node.selectionStart : null)
  }
  const ghost = atMax ? null : suggest.ghost

  const key = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    // Safari ends the composition before the Enter that confirms the word.
    if (suggest.blocked()) {
      if (event.key === 'Enter' && !event.shiftKey) event.preventDefault()
      return
    }
    if (ghost && (event.key === 'Tab' || (event.key === 'ArrowRight' && caret === value.length))) {
      event.preventDefault()
      suggest.accept()
      return
    }
    if (ghost && event.key === 'Escape') {
      event.preventDefault()
      suggest.dismiss()
      return
    }
    if (suggestions && (event.key === 'Backspace' || event.key === 'Delete')) suggest.noteBackspace()
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      submit()
    }
  }

  const state = { sending, files }
  return (
    <>
      {typeof above === 'function' ? above(state) : above}
      {mobile && suggestions && <SuggestionBar items={suggest.chips} onPick={suggest.takeChip} />}
      <ComposerBar
        {...(className ? { className } : {})}
        {...(capsuleStyle ? { style: capsuleStyle } : {})}
        rows={
          <>
            <FileTiles files={files} onRemove={(index) => setAttached(filesNow.current.filter((_, i) => i !== index))} />
            <DictationRows voice={voice} />
            {typeof rows === 'function' ? rows(state) : rows}
          </>
        }
        start={
          <>
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                addFiles(event.target.files, 'pick')
                event.target.value = ''
              }}
            />
            <AttachButton onClick={() => picker.current?.click()} />
          </>
        }
        end={
          <>
            <DictationButton voice={voice} />
            <ComposerActions state={{ working: running, hasInput: hasInput(value, files.length, canSendExtra ? 1 : 0), sending }} track={sendTrack} onSend={() => submit()} {...(onStop ? { onStop } : {})} />
          </>
        }
      >
        {renderInput ? (
          renderInput({ placeholder, onChange: (next) => put(next), onSubmit: submit })
        ) : (
          <>
            {ghost && <GhostText typed={value} ghost={ghost} />}
            <textarea
              ref={box}
              value={value}
              rows={1}
              aria-label={label ?? placeholder}
              placeholder={placeholder}
              {...(maxLength === undefined ? {} : { maxLength })}
              onChange={(event) => {
                put(event.target.value)
                syncCaret()
              }}
              onSelect={syncCaret}
              onKeyUp={syncCaret}
              onFocus={syncCaret}
              onCompositionStart={suggest.compositionStart}
              onCompositionEnd={() => {
                suggest.compositionEnd()
                syncCaret()
              }}
              onKeyDown={key}
              onPaste={(event) => {
                // Only a chat that takes files by paste reads the clipboard's files: the main chat (images) and side chats (any).
                if (!accept && !pasteAny) return
                const pasted = clipboardFiles(event.clipboardData, pasteAny ? () => true : accept!)
                if (pasted.length > 0) {
                  event.preventDefault()
                  addFiles(pasted, 'paste')
                  return
                }
                if (accept && !pasteAny && looksLikeFileNames(event.clipboardData)) toast('浏览器拿不到这个文件，请直接把图片拖进来')
              }}
              className={cn(COMPOSER_INPUT, 'field-sizing-content', ghost && 'placeholder:text-transparent')}
            />
          </>
        )}
      </ComposerBar>
    </>
  )
}
