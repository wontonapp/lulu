import { ArrowLeft } from '@/components/icons'
import { Link, useNavigate, useParams } from 'react-router'

import { RailShell } from '@/features/agents/rail-shell'

import { CardDialog } from './card-dialog'
import { useCard } from './data'

/** Someone opened a card link: show the card and the add action. */
export function AddFriendPage() {
  const { userId = '' } = useParams()
  const navigate = useNavigate()
  const card = useCard(userId)
  return (
    <RailShell active="chat">
      <div className="flex h-full min-h-0 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
          <Link to="/contacts" className="grid size-8 place-items-center rounded text-muted-foreground hover:bg-muted md:hidden" aria-label="回通讯录">
            <ArrowLeft className="size-4" />
          </Link>
          <h1 className="text-sm font-medium">通讯录</h1>
        </header>
        <p className="grid min-h-0 flex-1 place-items-center text-sm text-muted-foreground">{card.isPending ? '打开名片中' : card.data ? '' : '这张名片打不开'}</p>
      </div>
      <CardDialog card={card.data?.card ?? null} status={card.data?.status ?? null} starred={card.data?.starred ?? false} open={Boolean(card.data)} onOpenChange={(open) => { if (!open) navigate('/contacts') }} />
    </RailShell>
  )
}
