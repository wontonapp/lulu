import { Link } from 'react-router'

import {
  AppWindow,
  ArrowLeftRight,
  BellRing,
  BookOpen,
  BrainTinted,
  CalendarClock,
  Cat,
  ChevronRight,
  Coins,
  Flask,
  Folders,
  Gift,
  Globe,
  Hammer,
  MessageCircle,
  Mic,
  MessageSquarePlus,
  Paw,
  Plug,
  Rocket,
  Sparkles,
  Tag,
  UserPlus,
  UserRound,
  Users,
  type IconComponent,
} from '@/components/icons'

import { HelpInline } from './help-article'

const ENTRY_ICONS: Record<string, IconComponent> = {
  '/help/lulu': Paw,
  '/help/starter': Cat,
  '/help/shop': Tag,
  '/help/blind': Gift,
  '/help/potions': Flask,
  '/help/appearance': Sparkles,
  '/help/mint': Hammer,
  '/help/transfers': ArrowLeftRight,
  '/help/points': Coins,
  '/help/side': MessageSquarePlus,
  '/help/pages': Globe,
  '/help/scheduled': CalendarClock,
  '/help/heartbeat': BellRing,
  '/help/voice': Mic,
  '/help/skills': Rocket,
  '/help/apps': AppWindow,
  '/help/friends': UserPlus,
  '/help/groups': Users,
  '/help/projects': Folders,
  '/help/cobuild': Paw,
  '/help/account': UserRound,
  '/help/memory': BrainTinted,
  '/help/connectors': Plug,
  '/help/wechat': MessageCircle,
}

interface IndexEntry {
  title: string
  to: string
}

interface IndexGroup {
  title: string
  entries: IndexEntry[]
}

interface ParsedIndex {
  title: string
  intro: string[]
  groups: IndexGroup[]
  footer: string[]
}

const ENTRY_RE = /^[-*]\s+\[([^\]]+)\]\(([^)\s]+)\)/

function parseIndex(markdown: string): ParsedIndex {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  let title = ''
  const intro: string[] = []
  const groups: IndexGroup[] = []
  const footer: string[] = []
  let active: IndexGroup | null = null

  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (!title && line.startsWith('# ')) {
      title = line.slice(2).trim()
      continue
    }
    if (line.startsWith('## ')) {
      active = { title: line.slice(3).trim(), entries: [] }
      groups.push(active)
      continue
    }
    const entry = ENTRY_RE.exec(line)
    if (entry && active) {
      active.entries.push({ title: (entry[1] ?? '').trim(), to: (entry[2] ?? '').trim() })
      continue
    }
    if (active) footer.push(line)
    else intro.push(line)
  }

  return { title, intro, groups, footer }
}

/** Help home view: grouped two-column card grid (single column on phones) with icons. */
export function HelpIndex({ markdown }: { markdown: string }) {
  const doc = parseIndex(markdown)

  return (
    <div className="pb-6">
      {doc.title && (
        <h1 className="text-xl font-semibold tracking-tight text-foreground">{doc.title}</h1>
      )}
      {doc.intro.length > 0 && (
        <div className="mt-2 space-y-1.5">
          {doc.intro.map((line, idx) => (
            <p key={idx} className="text-[15px] leading-7 text-muted-foreground">
              <HelpInline text={line} />
            </p>
          ))}
        </div>
      )}

      <div className="mt-7 space-y-7">
        {doc.groups.map((group) => (
          <section key={group.title}>
            <h2 className="mb-3 text-sm font-semibold text-muted-foreground">{group.title}</h2>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {group.entries.map((entry) => {
                const Icon = ENTRY_ICONS[entry.to] ?? BookOpen
                return (
                  <Link
                    key={entry.to}
                    to={entry.to}
                    data-kubai-trigger
                    className="flex items-center gap-3 rounded-xl border bg-card px-3.5 py-3 text-sm transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                  >
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted/70">
                      <Icon className="size-5" />
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                      {entry.title}
                    </span>
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground/70" />
                  </Link>
                )
              })}
            </div>
          </section>
        ))}
      </div>

      {doc.footer.length > 0 && (
        <div className="mt-9 border-t pt-5 text-sm leading-6 text-muted-foreground">
          {doc.footer.map((line, idx) => (
            <p key={idx}>
              <HelpInline text={line} />
            </p>
          ))}
        </div>
      )}
    </div>
  )
}
