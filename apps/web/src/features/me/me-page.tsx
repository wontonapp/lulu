import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { toast } from 'sonner'

import { ChevronRight, Pin, Search, TriangleAlert, X } from '@/components/icons'
import { StatusVeil } from '@/components/page-header'
import { RailShell } from '@/features/agents/rail-shell'
import { useLuluStatus } from '@/features/lulu/status'
import { CAPSULE, dock } from '@/features/shell/dock'
import { useKeyboard } from '@/features/shell/screen'
import { useHold } from '@/hooks/use-hold'
import { useIsMobile } from '@/hooks/use-media'
import { markPinHintSeen, pinHintSeen, togglePinned, usePinnedId } from '@/lib/pinned-card'
import { cn } from '@/lib/utils'

import { storageAlert, useAccount } from './account'
import { CardIcon, LULU_CARD_ID, useCards, type Card } from './cards'
import { LuluTile } from './lulu-tile'
import { TILE } from './tile'

/** Everything you can open, as cards; the top of the page carries no controls. */
export function MePage() {
  const account = useAccount()
  const navigate = useNavigate()
  const mobile = useIsMobile()
  const { cards, appsFailed, retryApps } = useCards()
  const pinned = usePinnedId()
  const [query, setQuery] = useState('')
  const keyboard = useKeyboard()
  const storageFull = account.usage.data && storageAlert(account.usage.data.bytes, account.quotaBytes)
  const word = query.trim().toLowerCase()
  // The lulu card shows the lulu's own name, so that name finds it too.
  const luluName = useLuluStatus().name.toLowerCase()
  const shown = useMemo(() => (word ? cards.filter((card) => card.label.toLowerCase().includes(word) || (card.id === LULU_CARD_ID && luluName.includes(word))) : cards), [cards, word, luluName])

  // Holding a card is not something the page can show without a label, so it
  // is said once, the first time the page opens on a phone.
  useEffect(() => {
    if (!mobile || pinHintSeen()) return
    markPinHintSeen()
    toast('长按卡片，可以放到底栏')
  }, [mobile])

  const pin = (card: Card): void => {
    markPinHintSeen()
    navigator.vibrate?.(10)
    const done = togglePinned(card.id)
    if (done === 'failed') toast.error('这个浏览器不让保存，底栏没有变')
    else toast(done === 'pinned' ? `「${card.label}」放到底栏了` : `「${card.label}」从底栏拿下来了`)
  }

  return (
    <RailShell>
      <div data-storage={account.usage.data ? 'ready' : 'loading'} className="mx-auto flex h-full min-h-0 w-full max-w-3xl flex-col bg-background">
        <div className="relative flex min-h-0 flex-1 flex-col">
          <StatusVeil />
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-page pt-[max(0.75rem,env(safe-area-inset-top))] pb-5 md:px-6 md:pt-6">
          {storageFull && (
            <button
              type="button"
              data-testid="storage-alert"
              className="mb-3 flex min-h-11 w-full items-center gap-2 rounded-[22px] border bg-card px-4 text-left text-sm"
              data-kubai-trigger
              onClick={() => navigate('/settings/quota')}
            >
              <TriangleAlert className="size-6 shrink-0" /> <span className="flex-1">存储快满了</span>
              <ChevronRight className="size-5 shrink-0 text-muted-foreground" />
            </button>
          )}
          <ul className="grid grid-cols-2 gap-3 md:grid-cols-3">
            {shown.map((card) => (
              <li key={card.id} className={cn(card.id === LULU_CARD_ID && 'col-span-full')}>
                {card.id === LULU_CARD_ID ? (
                  <LuluTile card={card} pinned={mobile && pinned === card.id} {...(mobile ? { onHold: () => pin(card) } : {})} />
                ) : (
                  <CardTile card={card} pinned={mobile && pinned === card.id} {...(mobile ? { onHold: () => pin(card) } : {})} />
                )}
              </li>
            ))}
          </ul>
          {word !== '' && shown.length === 0 && <p className="py-10 text-center text-sm text-muted-foreground">没有叫这个名字的</p>}
          {appsFailed && (
            <p className="flex items-center justify-center gap-2 pt-4 text-xs text-muted-foreground">
              应用没加载出来
              <button type="button" className="rounded text-info hover:underline" onClick={retryApps}>重试</button>
            </p>
          )}
        </div>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-4 bg-gradient-to-t from-background to-transparent" />
        </div>

        <div className={cn(dock({ keyboard }), 'md:px-6 md:pb-4')}>
          <form role="search" onSubmit={(event) => event.preventDefault()} className={cn(CAPSULE, 'flex items-center p-[5px]')}>
            <span aria-hidden className="grid size-(--control) shrink-0 place-items-center text-foreground/70">
              <Search className="size-5" />
            </span>
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label="搜索"
              placeholder="搜索"
              enterKeyHint="search"
              className="h-(--control) min-w-0 flex-1 appearance-none bg-transparent px-1 text-base outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
            />
            {query !== '' && (
              <button type="button" aria-label="清空" onClick={() => setQuery('')} className="grid size-(--control) shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground">
                <X className="size-4" />
              </button>
            )}
          </form>
        </div>
      </div>
    </RailShell>
  )
}

function CardTile({ card, pinned, onHold }: { card: Card; pinned: boolean; onHold?: () => void }) {
  const press = useHold(onHold)

  const body = (
    <>
      <span className="flex items-start gap-2">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[0.95rem] font-medium">{card.label}</span>
          {card.down && <span className="mt-0.5 block text-xs text-destructive">没起来</span>}
        </span>
        {pinned && <Pin aria-label="在底栏" className="size-4 shrink-0" />}
      </span>
      <CardIcon card={card} className="size-9" />
    </>
  )
  const shared = { className: cn(TILE, 'h-28'), draggable: false, 'data-kubai-trigger': true, 'data-pinned': pinned || undefined, ...press }
  return card.external ? <a href={card.to} {...shared}>{body}</a> : <Link to={card.to} {...shared}>{body}</Link>
}
