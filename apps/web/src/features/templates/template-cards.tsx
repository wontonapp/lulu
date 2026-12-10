import { ChartBar, Download, FileText, Globe, Languages, Mail, Megaphone, Paperclip, Presentation, RotateCw, Scale, Search, Table, type IconComponent } from '@/components/icons'
import { useMemo, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useMe } from '@/features/auth/session'
import type { Template } from '@/lib/types'

import { useTemplates } from './data'

const ICONS: Record<string, IconComponent> = {
  search: Search,
  megaphone: Megaphone,
  mail: Mail,
  languages: Languages,
  globe: Globe,
  table: Table,
  presentation: Presentation,
  download: Download,
  'file-text': FileText,
  scale: Scale,
  chart: ChartBar,
}

const COUNT = 3

function pick(pool: Template[], count: number, avoid: Set<string>): Template[] {
  const fresh = pool.filter((template) => !avoid.has(template.id))
  const source = fresh.length >= count ? fresh : pool
  const left = [...source]
  const out: Template[] = []
  while (out.length < count && left.length > 0) out.push(...left.splice(Math.floor(Math.random() * left.length), 1))
  return out
}

/** Three random cards; a saved template always takes one slot when present. */
export function chooseTemplates(all: Template[], userId: string | undefined, avoid: Set<string> = new Set()): Template[] {
  const own = all.filter((template) => !template.builtin && template.owner === userId)
  const builtin = all.filter((template) => template.builtin)
  const rest = all.filter((template) => !template.builtin && !own.includes(template))
  const used = new Set(avoid)
  const out: Template[] = []
  if (own.length > 0) {
    out.push(...pick(own, 1, used))
    used.add(out[0]!.id)
  }
  out.push(...pick([...builtin, ...rest], COUNT - out.length, used))
  return out
}

/**
 * Three random starting points. Users with saved templates always see one of
 * theirs; "换一批" avoids the cards already on screen when the pool allows.
 */
export function TemplateCards({ onPick }: { onPick: (template: Template) => void }) {
  const templates = useTemplates()
  const me = useMe()
  const [draw, setDraw] = useState(0)
  const cardsRef = useRef<string[]>([])

  const cards = useMemo(() => {
    const shown = new Set(cardsRef.current)
    return chooseTemplates(templates.data ?? [], me.data?.id, shown)
    // A new draw only advances `draw`; template list changes also re-pick.
  }, [draw, templates.data, me.data?.id])
  cardsRef.current = cards.map((template) => template.id)

  if (templates.isPending) {
    return (
      <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
        {Array.from({ length: COUNT }, (_, index) => (
          <Skeleton key={index} className="h-16 rounded-xl md:h-24" />
        ))}
      </div>
    )
  }
  if (templates.isError || cards.length === 0) return null

  return (
    <div>
      <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
        {cards.map((template) => {
          const Icon = ICONS[template.icon ?? ''] ?? FileText
          return (
            <button
              key={template.id}
              type="button"
              onClick={() => onPick(template)}
              className="group flex items-center gap-2.5 rounded-xl border bg-card p-2.5 text-left transition-colors hover:border-foreground/25 hover:bg-muted/40 md:flex-col md:items-start md:gap-1 md:p-3"
            >
              <Icon className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground" />
              <span className="min-w-0 flex-1 md:w-full md:flex-none">
                <span className="block truncate text-[13px] font-medium md:whitespace-normal">{template.title}</span>
                <span className="block truncate text-[11px] leading-snug text-muted-foreground md:line-clamp-2 md:whitespace-normal">{template.description}</span>
                {template.slot && (
                  <span className="mt-0.5 flex items-center gap-1 text-[11px] text-muted-foreground">
                    <Paperclip className="size-3 shrink-0" /> <span className="min-w-0 truncate">要传{template.slot}</span>
                  </span>
                )}
              </span>
            </button>
          )
        })}
      </div>
      <div className="mt-1 flex justify-end">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon" className="size-7 text-muted-foreground" aria-label="换一批" onClick={() => setDraw((value) => value + 1)}>
              <RotateCw className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>换一批</TooltipContent>
        </Tooltip>
      </div>
    </div>
  )
}
