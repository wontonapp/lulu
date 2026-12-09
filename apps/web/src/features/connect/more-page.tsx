import { useState } from 'react'
import { Link } from 'react-router'

import { ChevronRight, Search } from '@/components/icons'
import { PlatformIcon, platformIdOfName } from '@/components/platform-icons'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { LuluShell } from '@/features/lulu/lulu-shell'

import { useMarketPage } from './data'

const SOURCE_LABELS: Record<string, string> = {
  'mcp-official': '官方 Registry',
  'mcp-github': 'GitHub',
  'skill-anthropic': 'Anthropic 技能',
  'skill-community': '社区技能',
  'skill-superpowers': 'Superpowers',
  'plugin-claude': 'Claude 插件',
  'plugin-codex': 'Codex 插件',
}

const FILTERS = [
  { id: '', label: '全部' },
  { id: 'mcp-official', label: 'Registry' },
  { id: 'mcp-github', label: 'GitHub' },
  { id: 'skill-anthropic', label: '技能' },
  { id: 'skill-community', label: '社区技能' },
  { id: 'skill-superpowers', label: 'Superpowers' },
  { id: 'plugin-claude', label: '插件' },
]

export function ConnectMorePage() {
  const [draft, setDraft] = useState('')
  const [query, setQuery] = useState('')
  const [source, setSource] = useState('')
  const result = useMarketPage(query, source)
  const items = result.data?.pages.flatMap((page) => page.items) ?? []

  return (
    <LuluShell title="找更多" active="/settings/connect/more">
      <div className="space-y-3">
        <form className="flex gap-1.5" onSubmit={(event) => { event.preventDefault(); setQuery(draft.trim()) }}>
          <Input value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="搜 MCP、技能、插件" />
          <Button type="submit" variant="outline" size="icon" aria-label="搜索"><Search /></Button>
        </form>
        <div className="flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {FILTERS.map((filter) => (
            <Button key={filter.id} type="button" size="sm" variant={source === filter.id ? 'default' : 'outline'} className="h-7 shrink-0 text-xs" onClick={() => setSource(filter.id)}>
              {filter.label}
            </Button>
          ))}
        </div>
        {result.isPending && <p className="p-4 text-center text-sm text-muted-foreground">正在找…</p>}
        {result.isError && <p className="p-4 text-center text-sm text-destructive">目录没拉到，稍后再试。</p>}
        {result.data?.pages[0]?.syncing && <p className="text-xs text-muted-foreground">正在更新目录，先看已有的。</p>}
        {result.data && items.length === 0 && !result.data.pages[0]?.syncing && (
          <p className="rounded-xl border border-dashed p-5 text-center text-sm text-muted-foreground">没找到。换个词，或换个来源。</p>
        )}
        <section className="divide-y overflow-hidden rounded-xl border">
          {items.map((item) => (
            <Link key={`${item.source}:${item.ref}`} to={`/settings/connect/${item.source}/${item.ref}`} className="flex items-start gap-3 px-4 py-3 hover:bg-muted">
              <PlatformIcon id={platformIdOfName(item.title)} className="mt-0.5 size-5 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{item.title}</span>
                <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">{item.summary || item.subtitle}</span>
                <span className="mt-1 block text-[11px] text-muted-foreground">{SOURCE_LABELS[item.source] ?? item.source}{item.publisher && item.publisher !== item.title ? ` · ${item.publisher}` : ''}</span>
              </span>
              <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            </Link>
          ))}
        </section>
        {result.hasNextPage && (
          <Button type="button" variant="outline" size="sm" className="w-full" disabled={result.isFetchingNextPage} onClick={() => void result.fetchNextPage()}>加载更多</Button>
        )}
        <div className="border-t pt-3">
          <Link to="/settings/connect/add" className="text-sm underline">粘贴地址或上传技能压缩包</Link>
        </div>
      </div>
    </LuluShell>
  )
}
