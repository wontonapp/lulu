import { ChevronsDown, ChevronsUp, MessageCircleQuestion, Send } from '@/components/icons'
import { useEffect, useState, type FormEvent } from 'react'

import { Markdown } from '@/features/markdown'

import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { describeError } from '@/lib/errors'

/**
 * The live ask area above the composer. Options, free text and the answer all
 * land in the same place; the conversation keeps only a compact record.
 */
export function AskDock({
  questionId,
  question,
  options,
  mobile,
  onAnswer,
}: {
  questionId: string
  question: string
  options?: string[]
  mobile: boolean
  onAnswer: (text: string) => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [text, setText] = useState('')
  const [collapsed, setCollapsed] = useState(false)

  useEffect(() => {
    setCollapsed(false)
    setText('')
  }, [questionId])

  // On a phone the sheet owns one history entry, so the system back gesture
  // shrinks it instead of leaving the task. Every other way back is a `back` too.
  useEffect(() => {
    if (!mobile || collapsed) return
    window.history.pushState({ ...window.history.state, ask: questionId }, '')
    const shrink = (): void => setCollapsed(true)
    window.addEventListener('popstate', shrink)
    return () => window.removeEventListener('popstate', shrink)
  }, [mobile, collapsed, questionId])

  const reply = async (value: string): Promise<void> => {
    const answer = value.trim()
    if (!answer || busy) return
    setBusy(true)
    setError(null)
    try {
      await onAnswer(answer)
      setText('')
      if (window.history.state?.ask === questionId) window.history.back()
    } catch (failure) {
      setError(failure)
    } finally {
      setBusy(false)
    }
  }

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    void reply(text)
  }

  const collapse = (): void => {
    if (window.history.state?.ask === questionId) window.history.back()
    else setCollapsed(true)
  }

  const errorCopy = error === null ? null : describeError(error)

  if (mobile && collapsed) {
    return (
      <button
        type="button"
        className="mb-2 flex w-full items-center gap-2 rounded-xl border border-warn/50 bg-card px-3 py-2 text-left shadow-sm"
        onClick={() => setCollapsed(false)}
      >
        <MessageCircleQuestion className="size-4 shrink-0 text-warn" />
        <span className="min-w-0 flex-1 truncate text-sm">{question}</span>
        <ChevronsUp className="size-4 shrink-0 text-muted-foreground" />
      </button>
    )
  }

  if (mobile) {
    return (
      <div className="fixed inset-0 z-50 flex flex-col bg-background" role="dialog" aria-label="回答噜噜的问题">
        <div className="flex shrink-0 items-center gap-2 px-3 pt-[max(0.5rem,env(safe-area-inset-top))] pb-1">
          <Button variant="ghost" size="sm" className="gap-1 text-muted-foreground" onClick={collapse}>
            <ChevronsDown /> 缩小
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-2 pb-4">
          <div className="flex items-start gap-2.5">
            <MessageCircleQuestion className="mt-1 size-5 shrink-0 text-warn" />
            <div className="min-w-0 flex-1 text-lg leading-relaxed">
              <Markdown mode="static" className="md">
                {question}
              </Markdown>
            </div>
          </div>
          {options && options.length > 0 && (
            <div className="mt-4 flex flex-col gap-2 pl-7.5">
              {options.map((option) => (
                <Button
                  key={option}
                  variant="outline"
                  size="lg"
                  className="h-auto min-h-12 justify-start py-3 text-left text-base whitespace-normal"
                  disabled={busy}
                  onClick={() => void reply(option)}
                >
                  {option}
                </Button>
              ))}
            </div>
          )}
        </div>
        <form className="shrink-0 border-t px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]" onSubmit={submit}>
          <Textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="自由回答"
            className="min-h-16 bg-background"
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) submit(event)
            }}
          />
          {errorCopy && <p className="mt-1.5 text-xs text-destructive">{errorCopy.title}：{errorCopy.hint}</p>}
          <div className="mt-2 flex justify-end">
            <Button type="submit" disabled={busy || !text.trim()}>
              {busy ? <Spinner /> : <Send />} 回答
            </Button>
          </div>
        </form>
      </div>
    )
  }

  return (
    <div className="mb-2 rounded-xl border border-warn/50 bg-card" role="group" aria-label="回答噜噜的问题">
      <div className="flex items-start gap-2.5 px-4 pt-3.5 pb-3">
        <MessageCircleQuestion className="mt-0.5 size-4 shrink-0 text-warn" />
        <div className="min-w-0 flex-1 text-sm">
          <Markdown mode="static" className="md">
            {question}
          </Markdown>
        </div>
      </div>
      {((options && options.length > 0) || errorCopy) && (
        <div className="flex flex-wrap gap-2 px-4 pb-2 pl-10">
          {options?.map((option) => (
            <Button
              key={option}
              variant="outline"
              size="sm"
              className="h-auto min-h-8 py-1.5 text-left whitespace-normal"
              disabled={busy}
              onClick={() => void reply(option)}
            >
              {option}
            </Button>
          ))}
          {errorCopy && <p className="w-full text-xs text-destructive">{errorCopy.title}：{errorCopy.hint}</p>}
        </div>
      )}
      <form className="flex gap-2 px-4 pb-3 pl-10" onSubmit={submit}>
        <Textarea
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder={options && options.length > 0 ? '也可以自己写' : '写回答'}
          className="min-h-9 flex-1"
          rows={1}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) submit(event)
          }}
        />
        <Button type="submit" size="sm" disabled={busy || !text.trim()}>
          {busy ? <Spinner /> : <Send />} 回答
        </Button>
      </form>
    </div>
  )
}
