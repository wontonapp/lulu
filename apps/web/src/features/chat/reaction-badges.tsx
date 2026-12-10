import type { MessageReactionView } from '@cellar/shared'
import { useMemo } from 'react'

import { PersonAvatar } from '@/features/groups/group-avatar'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'

interface Group {
  emoji: string
  agents: MessageReactionView['agent'][]
}

/** One chip per emoji; several lulus on the same emoji share a count. */
function groupReactions(reactions: readonly MessageReactionView[]): Group[] {
  const out = new Map<string, Group>()
  for (const reaction of reactions) {
    const group = out.get(reaction.emoji) ?? { emoji: reaction.emoji, agents: [] }
    group.agents.push(reaction.agent)
    out.set(reaction.emoji, group)
  }
  return [...out.values()]
}

function MiniAvatar({ image, name, userId }: { image: string | null; name: string; userId: string }) {
  return image ? <img src={image} alt={name} className="size-4 rounded-full object-cover" /> : <PersonAvatar name={name} userId={userId} max={1} className="size-4 text-[9px]" />
}

/** Small reactions under a person's line; tap one to see who left it. */
export function ReactionBadges({ reactions = [], align = 'end', className }: { reactions?: readonly MessageReactionView[]; align?: 'start' | 'end'; className?: string }) {
  const groups = useMemo(() => groupReactions(reactions), [reactions])
  if (groups.length === 0) return null
  return (
    <div className={cn('flex flex-wrap gap-1', align === 'end' && 'justify-end', className)}>
      {groups.map((group) => (
        <Popover key={group.emoji}>
          <PopoverTrigger asChild>
            <button
              type="button"
              data-testid="reaction"
              data-emoji={group.emoji}
              aria-label={`${group.emoji} ${group.agents.length} 个回应`}
              className="reaction-pop inline-flex h-6 items-center gap-1 rounded-full border bg-card px-2 text-[13px] leading-none shadow-xs transition-colors hover:bg-accent"
            >
              <span className="translate-y-px">{group.emoji}</span>
              {group.agents.length <= 2 ? (
                <span className="flex -space-x-1">
                  {group.agents.map((agent) => (
                    <MiniAvatar key={agent.userId} image={agent.image} name={agent.name} userId={agent.userId} />
                  ))}
                </span>
              ) : (
                <span className="text-[11px] text-muted-foreground tabular-nums">{group.agents.length}</span>
              )}
            </button>
          </PopoverTrigger>
          <PopoverContent align={align === 'end' ? 'end' : 'start'} className="w-auto max-w-56 p-2">
            <ul className="space-y-1">
              {group.agents.map((agent) => (
                <li key={agent.userId} className="flex items-center gap-2 text-xs">
                  <MiniAvatar image={agent.image} name={agent.name} userId={agent.userId} />
                  <span className="truncate">{agent.name}</span>
                </li>
              ))}
            </ul>
          </PopoverContent>
        </Popover>
      ))}
    </div>
  )
}
