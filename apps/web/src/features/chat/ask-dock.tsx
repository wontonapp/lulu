import { ChevronsDown, ChevronsUp, MessageCircleQuestion, Send } from '@/components/icons'
import type { RecommendCard, RecommendItem } from '@cellar/shared'
import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router'

import { Markdown } from '@/features/markdown'

import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { describeError } from '@/lib/errors'
import { useOverlayHistory } from '@/lib/overlay-history'

const KIND_LABEL: Record<RecommendItem['kind'], string> = {
  catalog: '内置',
  skill: '技能',
  mcp: 'MCP',
  plugin: '插件',
  email: '邮箱',
}

/** Only the server's own connect routes become internal links. */
function internal(url: string): string | null {
  if (!/^\/settings\/connect\/[\w%./-]*$/.test(url)) return null
  return /\/\.{1,2}(\/|$)/.test(url) ? null : url
}

function source(url: string): string | null {
  try {
    return new URL(url).protocol === 'https:' ? url : null
  } catch {
    return null
  }
}

function meta(item: RecommendItem): string {
  const parts = [KIND_LABEL[item.kind]]
  if (item.license) parts.push(item.license)
  if (item.needsToken === 'yes') parts.push('要令牌')
  else if (item.needsToken === 'unknown') parts.push('令牌不确定')
  if (item.writes === 'yes') parts.push('会改东西')
  else if (item.writes === 'unknown') parts.push('写操作不确定')
  return parts.join(' · ')
}

/**
 * A recommendation card body. Catalog text renders as plain text; only the
 * server's link fields become anchors. The install button asks the server to
 * approve the item, then the answer goes through the normal reply path.
 */
function Cards({ card, busy, covering, onInstall }: { card: RecommendCard; busy: boolean; covering: boolean; onInstall: (item: RecommendItem, proposalId: string) => Promise<void> }) {
  return (
    <div className="space-y-2">
      {card.items.map((item) => {
        const detail = internal(item.detailUrl)
        const origin = source(item.sourceUrl)
        return (
          <div key={`${item.source}:${item.ref}`} className="space-y-1.5 rounded-xl border p-3">
            <p className="text-sm font-medium break-words">{item.title}</p>
            {item.reason && <p className="text-sm break-words">{item.reason}</p>}
            {item.description && <p className="text-xs break-words text-muted-foreground">{item.description}</p>}
            <p className="text-xs text-muted-foreground">{meta(item)}</p>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              {detail && (
                <Link to={detail} replace={covering} className="underline underline-offset-2">
                  详情
                </Link>
              )}
              {origin && (
                <a href={origin} target="_blank" rel="noreferrer" className="underline underline-offset-2">
                  来源
                </a>
              )}
              {item.needsToken === 'yes' && internal(item.installUrl) && (
                <Link to={item.installUrl} replace={covering} className="underline underline-offset-2">
                  自己填令牌
                </Link>
              )}
            </div>
            <Button variant="outline" size="sm" className="w-full" disabled={busy} onClick={() => void onInstall(item, card.proposalId)}>
              装这个
            </Button>
          </div>
        )
      })}
    </div>
  )
}

/**
 * The live ask area above the composer. Options, free text and the answer all
 * land in the same place; the conversation keeps only a compact record.
 */
export function AskDock({
  questionId,
  question,
  options,
  recommend,
  mobile,
  onAnswer,
  onInstall,
}: {
  questionId: string
  question: string
  options?: string[]
  recommend?: RecommendCard
  mobile: boolean
  onAnswer: (text: string) => Promise<void>
  onInstall?: (item: RecommendItem, proposalId: string) => Promise<string>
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
  // shrinks it instead of leaving the task.
  const covering = mobile && !collapsed
  const sheet = useOverlayHistory(covering, () => setCollapsed(true))

  const reply = async (value: string): Promise<void> => {
    const answer = value.trim()
    if (!answer || busy) return
    setBusy(true)
    setError(null)
    try {
      await onAnswer(answer)
      setText('')
      if (sheet.onTop()) sheet.close()
    } catch (failure) {
      setError(failure)
    } finally {
      setBusy(false)
    }
  }

  const install = async (item: RecommendItem, proposalId: string): Promise<void> => {
    if (!onInstall || busy) return
    setBusy(true)
    setError(null)
    try {
      const answer = await onInstall(item, proposalId)
      await reply(answer)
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

  const collapse = sheet.close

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
              {recommend ? (
                <p className="whitespace-pre-wrap break-words">{question}</p>
              ) : (
                <Markdown mode="static" className="md">
                  {question}
                </Markdown>
              )}
            </div>
          </div>
          {recommend && recommend.items.length > 0 && (
            <div className="mt-4 pl-7.5">
              <Cards card={recommend} busy={busy} covering={covering} onInstall={install} />
            </div>
          )}
          {options && options.length > 0 && (
            <div className="mt-2 flex flex-col gap-2 pl-7.5">
              {options.map((option) => (
                <Button key={option} variant="outline" size="lg" className="h-auto min-h-12 justify-start py-3 text-left text-base whitespace-normal max-w-full" disabled={busy} onClick={() => void reply(option)}>
                  {option}
                </Button>
              ))}
            </div>
          )}
          {recommend && recommend.items.length > 0 && (
            <div className="mt-2 pl-7.5">
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => void reply('都不用')}>
                都不用
              </Button>
            </div>
          )}
          {errorCopy && <p className="mt-2 pl-7.5 text-xs text-destructive">{errorCopy.title}：{errorCopy.hint}</p>}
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
          {recommend ? (
            <p className="whitespace-pre-wrap break-words">{question}</p>
          ) : (
            <Markdown mode="static" className="md">
              {question}
            </Markdown>
          )}
        </div>
      </div>
      {recommend && recommend.items.length > 0 && (
        <div className="px-4 pb-2 pl-10">
          <Cards card={recommend} busy={busy} covering={covering} onInstall={install} />
        </div>
      )}
      {((options && options.length > 0) || errorCopy || (recommend && recommend.items.length > 0)) && (
        <div className="flex flex-wrap gap-2 px-4 pb-2 pl-10">
          {options?.map((option) => (
            <Button key={option} variant="outline" size="sm" className="h-auto min-h-8 py-1.5 text-left whitespace-normal max-w-full" disabled={busy} onClick={() => void reply(option)}>
              {option}
            </Button>
          ))}
          {recommend && recommend.items.length > 0 && (
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void reply('都不用')}>
              都不用
            </Button>
          )}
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
