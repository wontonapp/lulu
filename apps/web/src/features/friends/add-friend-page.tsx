import { PageHeader } from '@/components/page-header'
import { useNavigate, useParams } from 'react-router'

import { RailShell } from '@/features/agents/rail-shell'

import { CardDialog } from './card-dialog'
import { useCard } from './data'

/** Someone opened a card link: show the card and the add action. */
export function AddFriendPage() {
  const { userId = '' } = useParams()
  const navigate = useNavigate()
  const card = useCard(userId)
  return (
    <RailShell>
      <div className="flex h-full min-h-0 flex-col">
        <PageHeader title="通讯录" />
        <p className="grid min-h-0 flex-1 place-items-center text-sm text-muted-foreground">{card.isPending ? '打开名片中' : card.data ? '' : '这张名片打不开'}</p>
      </div>
      <CardDialog card={card.data?.card ?? null} status={card.data?.status ?? null} starred={card.data?.starred ?? false} trusted={card.data?.trusted ?? false} open={Boolean(card.data)} onOpenChange={(open) => { if (!open) navigate('/contacts') }} />
    </RailShell>
  )
}
