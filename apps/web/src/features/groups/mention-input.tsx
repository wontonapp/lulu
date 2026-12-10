import { Paw } from '@/components/icons'
import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from 'react'

import { AgentAvatar } from '@/features/agents/avatar'
import { COMPOSER_INPUT, COMPOSER_TEXT, ComposerAbove } from '@/features/chat/composer-bar'
import { cn } from '@/lib/utils'

import { PersonAvatar } from './group-avatar'

export interface MentionOption {
  /** `user:<id>` or `lulu:<id>`. */
  token: string
  /** What the chip reads: `阿木` or `阿木的小白`. */
  label: string
  image: string | null
  agent: boolean
  /** The viewer's own Lulu: the list opens with it highlighted. */
  mine?: boolean
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function serialize(node: Node): string {
  // Editing turns spaces into no-break ones where a plain one would collapse.
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? '').replace(/\u00a0/g, ' ')
  if (node.nodeName === 'BR') return '\n'
  const el = node as HTMLElement
  if (el.dataset?.token) return `@[${el.dataset.token}]`
  let out = ''
  for (const child of node.childNodes) out += serialize(child)
  if (/^(DIV|P)$/.test(node.nodeName) && out !== '' && !out.endsWith('\n')) out += '\n'
  return out
}

function read(el: HTMLElement): string {
  return serialize(el).replace(/\n$/, '')
}

function offsetOf(root: HTMLElement, node: Node, offset: number): number {
  const range = document.createRange()
  range.selectNodeContents(root)
  range.setEnd(node, offset)
  return serialize(range.cloneContents()).length
}

function pointAt(root: HTMLElement, target: number): { node: Node; offset: number } | null {
  let used = 0
  const visit = (node: Node): { node: Node; offset: number } | null => {
    if (node.nodeType === Node.TEXT_NODE) {
      const length = node.textContent?.length ?? 0
      if (used + length >= target) return { node, offset: target - used }
      used += length
      return null
    }
    const token = (node as HTMLElement).dataset?.token
    if (token) {
      const length = `@[${token}]`.length
      if (used + length >= target) return { node: node.parentNode ?? root, offset: [...(node.parentNode ?? root).childNodes].indexOf(node as ChildNode) + 1 }
      used += length
      return null
    }
    if (node.nodeName === 'BR') {
      if (used + 1 >= target) return { node: node.parentNode ?? root, offset: [...(node.parentNode ?? root).childNodes].indexOf(node as ChildNode) + 1 }
      used += 1
      return null
    }
    for (const child of node.childNodes) {
      const hit = visit(child)
      if (hit) return hit
    }
    return null
  }
  return visit(root)
}

/** A mention inside the box is one line that stops at the box's edge (the 0.25rem is its own side margins), whatever the name's length. */
const CHIP = 'mx-0.5 inline-block max-w-[calc(100%-0.25rem)] truncate rounded bg-muted px-1 align-bottom'

function html(text: string, options: MentionOption[]): string {
  return text
    .split(/(@\[(?:user|lulu):[^\]]+\])/g)
    .map((part) => {
      const match = /^@\[((?:user|lulu):[^\]]+)\]$/.exec(part)
      if (!match) return escapeHtml(part).replace(/\n/g, '<br>')
      const token = match[1]!
      const found = options.find((option) => option.token === token)
      return `<span contenteditable="false" data-token="${escapeHtml(token)}" class="${CHIP}">${escapeHtml(`@${found?.label ?? token.split(':')[1]}`)}</span>`
    })
    .join('')
}

export interface MentionHandle {
  element: () => HTMLElement | null
  text: () => string
  /** Selection in serialized offsets; null when the box is not focused. */
  selection: () => { start: number; end: number } | null
  replace: (start: number, end: number, text: string) => void
  select: (start: number, end: number) => void
  focus: () => void
}

/**
 * One-line composer whose `@` picks become chips. Callers get the serialized
 * text, where a chip is `@[lulu:<id>]`; the caret never sits inside a chip.
 */
export const MentionInput = function MentionInput({
  value,
  onChange,
  onSubmit,
  options,
  placeholder,
  disabled,
  handle,
}: {
  value: string
  onChange: (text: string) => void
  onSubmit: (value: string) => boolean | void
  options: MentionOption[]
  placeholder: string
  disabled?: boolean
  handle?: Ref<MentionHandle>
}) {
  const root = useRef<HTMLDivElement>(null)
  const last = useRef<string | null>(null)
  const composing = useRef(false)
  const composedAt = useRef(0)
  const [query, setQuery] = useState<{ text: string; range: Range } | null>(null)
  const [empty, setEmpty] = useState(value === '')
  const [cursor, setCursor] = useState<string | null>(null)
  const queryText = useRef<string | null>(null)
  const listId = useId()
  const pendingSelect = useRef<{ start: number; end: number } | null>(null)

  useImperativeHandle(handle, () => ({
    element: () => root.current,
    text: () => value,
    selection: () => {
      const node = root.current
      const selection = window.getSelection()
      if (!node || !selection || selection.rangeCount === 0) return null
      const range = selection.getRangeAt(0)
      if (!node.contains(range.commonAncestorContainer)) return null
      return { start: offsetOf(node, range.startContainer, range.startOffset), end: offsetOf(node, range.endContainer, range.endOffset) }
    },
    replace: (start, end, text) => {
      onChange(`${value.slice(0, start)}${text}${value.slice(end)}`)
    },
    select: (start, end) => {
      pendingSelect.current = { start, end }
    },
    focus: () => root.current?.focus({ preventScroll: true }),
  }), [value, onChange])

  useEffect(() => {
    const node = root.current
    if (!node || value === last.current) return
    last.current = value
    node.innerHTML = html(value, options)
    setEmpty(value === '')
    const pending = pendingSelect.current
    // A caret placed inside an editable box focuses it, and on a phone that
    // opens the keyboard: a box nobody is typing in is left alone.
    if (!pending && document.activeElement !== node) return
    pendingSelect.current = null
    // Focusing a box the selection is not in moves the caret, so it comes first.
    if (pending) node.focus()
    const caret = document.createRange()
    caret.selectNodeContents(node)
    caret.collapse(false)
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(caret)
    const from = pending && pointAt(node, pending.start)
    const to = pending && pointAt(node, pending.end)
    if (from && to) {
      const range = document.createRange()
      range.setStart(from.node, from.offset)
      range.setEnd(to.node, to.offset)
      window.getSelection()?.removeAllRanges()
      window.getSelection()?.addRange(range)
    }
  }, [value, options])

  const emit = (): void => {
    const node = root.current
    if (!node) return
    const text = read(node)
    last.current = text
    setEmpty(text === '')
    onChange(text)
  }

  const close = (): void => {
    queryText.current = null
    setCursor(null)
    setQuery(null)
  }

  const scan = (): void => {
    const node = root.current
    const selection = window.getSelection()
    if (!node || !selection || selection.rangeCount === 0) return close()
    const range = selection.getRangeAt(0)
    if (!range.collapsed || !node.contains(range.startContainer)) return close()
    const before = range.cloneRange()
    before.selectNodeContents(node)
    before.setEnd(range.startContainer, range.startOffset)
    const typed = before.toString()
    // A full code is already a mention on its own; no menu for it.
    if (/@\[(?:user|lulu):[^\]]+\]$/.test(typed)) return close()
    const match = /@([^\s@]*)$/.exec(typed)
    if (!match) return close()
    // A new filter text restarts the highlight; key-ups and clicks keep it.
    if (queryText.current !== match[1]) setCursor(null)
    queryText.current = match[1]!
    const start = range.cloneRange()
    start.setStart(range.startContainer, Math.max(0, range.startOffset - match[1]!.length - 1))
    setQuery({ text: match[1]!, range: start })
  }

  const placeChip = (range: Range, option: MentionOption): void => {
    range.deleteContents()
    const chip = document.createElement('span')
    chip.contentEditable = 'false'
    chip.dataset.token = option.token
    chip.className = CHIP
    chip.textContent = `@${option.label}`
    range.insertNode(chip)
    // A plain space at the end collapses, and Chrome drops it on the next
    // keystroke, gluing the typing onto the chip and reopening the list.
    const space = document.createTextNode('\u00a0')
    chip.after(space)
    const caret = document.createRange()
    caret.setStartAfter(space)
    caret.collapse(true)
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(caret)
    close()
    emit()
  }

  const insert = (option: MentionOption): void => {
    if (query) placeChip(query.range, option)
  }

  /** Turns a code typed or pasted as plain text into a chip. */
  const tokenizeTyped = (): void => {
    const node = root.current
    const selection = window.getSelection()
    if (!node || !selection || selection.rangeCount === 0) return
    const range = selection.getRangeAt(0)
    if (!range.collapsed || !node.contains(range.startContainer)) return
    const before = range.cloneRange()
    before.selectNodeContents(node)
    before.setEnd(range.startContainer, range.startOffset)
    const typed = /@\[((?:user|lulu):[^\]]+)\]$/.exec(before.toString())
    if (!typed) return
    const option = options.find((entry) => entry.token === typed[1])
    if (!option) return
    const at = range.cloneRange()
    at.setStart(range.startContainer, range.startOffset - typed[0].length)
    at.setEnd(range.startContainer, range.startOffset)
    placeChip(at, option)
  }

  const used = new Set([...read(root.current ?? document.body).matchAll(/@\[([^\]]+)\]/g)].map((match) => match[1]))
  const shown = query ? options.filter((option) => !used.has(option.token) && `${option.label}${option.token}`.toLowerCase().includes(query.text.toLowerCase())) : []
  const mineAt = shown.findIndex((option) => option.mine)
  const pickedAt = shown.findIndex((option) => option.token === cursor)
  const active = pickedAt >= 0 ? pickedAt : Math.max(mineAt, 0)
  const optionId = (index: number): string => `${listId}-${index}`

  const activeToken = shown[active]?.token
  useEffect(() => {
    if (activeToken !== undefined) document.getElementById(optionId(active))?.scrollIntoView?.({ block: 'nearest' })
  }, [active, activeToken])

  return (
    <div className="relative">
      {query && (
        <ComposerAbove>
        <div id={listId} role="listbox" className="mb-1 max-h-56 overflow-y-auto rounded-lg border bg-popover p-1 shadow-md">
          {shown.length === 0 && <p className="px-2 py-2 text-xs text-muted-foreground">没找到相关成员或噜噜</p>}
          {shown.map((option, index) => (
            <div
              key={option.token}
              id={optionId(index)}
              role="option"
              aria-selected={index === active}
              className={cn('flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-sm', index === active && 'bg-muted')}
              onMouseEnter={() => setCursor(option.token)}
              onMouseDown={(event) => {
                event.preventDefault()
                insert(option)
              }}
            >
              {option.agent ? <AgentAvatar src={option.image} name={option.label} className="size-6" /> : <PersonAvatar name={option.label} userId={option.token.slice('user:'.length)} className="size-6" />}
              <span className="flex min-w-0 flex-1 items-center gap-1">
                {option.agent && <Paw className="size-3.5 shrink-0 text-icon-lulu" />}
                <span className="min-w-0 truncate">{option.label}</span>
              </span>
            </div>
          ))}
        </div>
        </ComposerAbove>
      )}
      <div
        ref={root}
        role="textbox"
        aria-multiline="true"
        aria-label={placeholder}
        aria-controls={query && shown.length > 0 ? listId : undefined}
        aria-activedescendant={query && shown.length > 0 ? optionId(active) : undefined}
        contentEditable={!disabled}
        suppressContentEditableWarning
        onInput={() => {
          emit()
          tokenizeTyped()
          scan()
        }}
        // Escape has just closed the list; its key-up must not reopen it.
        onKeyUp={(event) => {
          if (event.key !== 'Escape') scan()
        }}
        onClick={scan}
        onBlur={() => setTimeout(close, 120)}
        onCompositionStart={() => {
          composing.current = true
        }}
        onCompositionEnd={() => {
          composing.current = false
          composedAt.current = Date.now()
          emit()
          setTimeout(scan, 0)
        }}
        onPaste={(event) => {
          event.preventDefault()
          const text = event.clipboardData.getData('text/plain')
          document.execCommand('insertText', false, text)
        }}
        onKeyDown={(event) => {
          const typing = composing.current || event.nativeEvent.isComposing || event.keyCode === 229
          if (!typing && event.key === 'Escape') close()
          // Safari fires compositionend before the Enter that commits the word:
          // that Enter must not pick, send or add a newline.
          if (!typing && event.key === 'Enter' && !event.shiftKey && Date.now() - composedAt.current < 60) {
            event.preventDefault()
            return
          }
          if (!typing && query && shown.length > 0) {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              const step = event.key === 'ArrowDown' ? 1 : -1
              setCursor(shown[(active + step + shown.length) % shown.length]!.token)
              return
            }
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              insert(shown[active]!)
              return
            }
          }
          if (event.key === 'Enter' && !event.shiftKey) {
            if (typing) return
            event.preventDefault()
            close()
            const current = root.current
            if (onSubmit(current ? read(current) : value) && current) {
              current.innerHTML = ''
              last.current = ''
              setEmpty(true)
            }
            return
          }
          if (event.key !== 'Backspace' || !root.current) return
          const selection = window.getSelection()
          if (!selection || selection.rangeCount === 0 || !selection.getRangeAt(0).collapsed) return
          const range = selection.getRangeAt(0)
          if (range.startOffset !== 0) return
          const previous = (range.startContainer.nodeType === Node.TEXT_NODE ? range.startContainer.previousSibling : range.startContainer.childNodes[range.startOffset - 1]) as HTMLElement | null
          if (!previous?.dataset?.token) return
          event.preventDefault()
          previous.remove()
          emit()
        }}
        className={cn(COMPOSER_INPUT, 'overflow-y-auto')}
      />
      {empty && <p className={cn(COMPOSER_TEXT, 'pointer-events-none absolute inset-0 truncate text-muted-foreground')}>{placeholder}</p>}
    </div>
  )
}
