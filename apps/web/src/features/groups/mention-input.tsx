import { Paw } from '@/components/icons'
import { useEffect, useRef, useState } from 'react'

import { AgentAvatar } from '@/features/agents/avatar'
import { cn } from '@/lib/utils'

export interface MentionOption {
  /** `user:<id>` or `lulu:<id>`. */
  token: string
  /** What the chip reads: `阿木` or `阿木的小白`. */
  label: string
  image: string | null
  agent: boolean
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function serialize(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ''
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

function html(text: string, options: MentionOption[]): string {
  return text
    .split(/(@\[(?:user|lulu):[^\]]+\])/g)
    .map((part) => {
      const match = /^@\[((?:user|lulu):[^\]]+)\]$/.exec(part)
      if (!match) return escapeHtml(part).replace(/\n/g, '<br>')
      const token = match[1]!
      const found = options.find((option) => option.token === token)
      return `<span contenteditable="false" data-token="${escapeHtml(token)}" class="mx-0.5 inline-flex items-center rounded bg-muted px-1">${escapeHtml(`@${found?.label ?? token.split(':')[1]}`)}</span>`
    })
    .join('')
}

/**
 * One-line composer whose `@` picks become chips. Callers get the serialized
 * text, where a chip is `@[lulu:<id>]`; the caret never sits inside a chip.
 */
export function MentionInput({
  value,
  onChange,
  onSubmit,
  options,
  placeholder,
  disabled,
}: {
  value: string
  onChange: (text: string) => void
  onSubmit: () => void
  options: MentionOption[]
  placeholder: string
  disabled?: boolean
}) {
  const root = useRef<HTMLDivElement>(null)
  const last = useRef(value)
  const [query, setQuery] = useState<{ text: string; range: Range } | null>(null)
  const [empty, setEmpty] = useState(value === '')

  useEffect(() => {
    const node = root.current
    if (!node || value === last.current) return
    last.current = value
    node.innerHTML = html(value, options)
    setEmpty(value === '')
    const caret = document.createRange()
    caret.selectNodeContents(node)
    caret.collapse(false)
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(caret)
  }, [value, options])

  const emit = (): void => {
    const node = root.current
    if (!node) return
    const text = read(node)
    last.current = text
    setEmpty(text === '')
    onChange(text)
  }

  const scan = (): void => {
    const node = root.current
    const selection = window.getSelection()
    if (!node || !selection || selection.rangeCount === 0) return setQuery(null)
    const range = selection.getRangeAt(0)
    if (!range.collapsed || !node.contains(range.startContainer)) return setQuery(null)
    const before = range.cloneRange()
    before.selectNodeContents(node)
    before.setEnd(range.startContainer, range.startOffset)
    const typed = before.toString()
    // A full code is already a mention on its own; no menu for it.
    if (/@\[(?:user|lulu):[^\]]+\]$/.test(typed)) return setQuery(null)
    const match = /@([^\s@]*)$/.exec(typed)
    if (!match) return setQuery(null)
    const start = range.cloneRange()
    start.setStart(range.startContainer, range.startOffset - match[1]!.length - 1)
    setQuery({ text: match[1]!, range: start })
  }

  const placeChip = (range: Range, option: MentionOption): void => {
    range.deleteContents()
    const chip = document.createElement('span')
    chip.contentEditable = 'false'
    chip.dataset.token = option.token
    chip.className = 'mx-0.5 inline-flex items-center rounded bg-muted px-1'
    chip.textContent = `@${option.label}`
    range.insertNode(chip)
    const space = document.createTextNode(' ')
    chip.after(space)
    const caret = document.createRange()
    caret.setStartAfter(space)
    caret.collapse(true)
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(caret)
    setQuery(null)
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
  const shown = query ? options.filter((option) => !used.has(option.token) && `${option.label}${option.token}`.toLowerCase().includes(query.text.toLowerCase())).slice(0, 8) : []

  return (
    <div className="relative">
      {query && (
        <div className="absolute inset-x-2 bottom-full z-10 mb-1 max-h-56 overflow-y-auto rounded-lg border bg-popover p-1 shadow-md">
          {shown.length === 0 && <p className="px-2 py-2 text-xs text-muted-foreground">没有这个人</p>}
          {shown.map((option) => (
            <button
              key={option.token}
              type="button"
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-muted"
              onMouseDown={(event) => {
                event.preventDefault()
                insert(option)
              }}
            >
              <AgentAvatar src={option.image} name={option.label} className="size-6" />
              <span className={cn('min-w-0 flex-1 truncate', option.agent && 'flex items-center gap-1')}>
                {option.agent && <Paw className="size-3.5 shrink-0 text-icon-lulu" />}
                {option.label}
              </span>
            </button>
          ))}
        </div>
      )}
      <div
        ref={root}
        role="textbox"
        aria-multiline="true"
        aria-label={placeholder}
        contentEditable={!disabled}
        suppressContentEditableWarning
        onInput={() => {
          emit()
          tokenizeTyped()
          scan()
        }}
        onKeyUp={scan}
        onClick={scan}
        onBlur={() => setTimeout(() => setQuery(null), 120)}
        onPaste={(event) => {
          event.preventDefault()
          const text = event.clipboardData.getData('text/plain')
          document.execCommand('insertText', false, text)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') setQuery(null)
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            setQuery(null)
            onSubmit()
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
        className="max-h-28 min-h-9 overflow-y-auto px-2 py-1.5 text-sm leading-6 outline-none"
      />
      {empty && <p className="pointer-events-none absolute inset-x-2 top-1.5 text-sm text-muted-foreground">{placeholder}</p>}
    </div>
  )
}
