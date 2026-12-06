import { useState } from 'react'
import { Plug, Search } from '@/components/icons'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

import { useMarket, type MarketItem } from './connectors-data'

const SOURCE_LABELS: Record<string, string> = {
  'mcp-official': '官方 Registry',
  'mcp-github': 'GitHub',
  'skill-anthropic': 'Anthropic 技能',
  'plugin-claude': 'Claude 插件',
  'plugin-codex': 'Codex 插件',
}

const FILTERS = [
  { id: '', label: '全部' },
  { id: 'mcp-official', label: 'Registry' },
  { id: 'mcp-github', label: 'GitHub' },
  { id: 'skill-anthropic', label: '技能' },
  { id: 'plugin-claude', label: '插件' },
]

export function ConnectorMarket({ onPick }: { onPick: (item: MarketItem) => void }) {
  const [draft, setDraft] = useState('')
  const [query, setQuery] = useState('')
  const [source, setSource] = useState('')
  const result = useMarket(query, source)
  const items = result.data?.pages.flatMap((page) => page.items) ?? []

  return (
    <section className="space-y-2">
      <form
        className="flex gap-1.5"
        onSubmit={(event) => {
          event.preventDefault()
          setQuery(draft.trim())
        }}
      >
        <Input value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="搜 MCP、技能、插件" />
        <Button type="submit" variant="outline" size="icon" aria-label="搜索">
          <Search />
        </Button>
      </form>
      <div className="flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {FILTERS.map((filter) => (
          <Button
            key={filter.id}
            type="button"
            size="sm"
            variant={source === filter.id ? 'default' : 'outline'}
            className="h-7 shrink-0 text-xs"
            onClick={() => setSource(filter.id)}
          >
            {filter.label}
          </Button>
        ))}
      </div>
      {result.isPending && <p className="p-4 text-center text-xs text-muted-foreground">正在看…</p>}
      {result.isError && <p className="p-4 text-center text-xs text-destructive">目录没拉到，稍后再试。</p>}
      {result.data?.pages[0]?.syncing && <p className="text-xs text-muted-foreground">正在更新目录，先看已有的。</p>}
      {result.data && items.length === 0 && !result.data.pages[0]?.syncing && (
        <p className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">没找到。换个词，或换个来源。</p>
      )}
      <div className="space-y-1.5">
        {items.map((item) => (
          <button
            key={`${item.source}:${item.ref}`}
            type="button"
            className="flex w-full items-center gap-3 rounded-lg border p-3 text-left hover:bg-accent"
            onClick={() => onPick(item)}
          >
            <Plug className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{item.title}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {SOURCE_LABELS[item.source] ?? item.source}
                {item.publisher && item.publisher !== item.title ? ` · ${item.publisher}` : ''}
              </span>
            </span>
          </button>
        ))}
      </div>
      {result.hasNextPage && (
        <Button type="button" variant="outline" size="sm" className="w-full" disabled={result.isFetchingNextPage} onClick={() => void result.fetchNextPage()}>
          加载更多
        </Button>
      )}
    </section>
  )
}
