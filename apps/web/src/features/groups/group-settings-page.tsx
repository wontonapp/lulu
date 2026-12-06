import { useNavigate, useParams } from 'react-router'

import { BackLink } from '@/components/back-link'
import { RailShell } from '@/features/agents/rail-shell'

import { useGroup } from './data'
import { GroupSettings } from './group-settings'

export function GroupSettingsPage() {
  const { groupId = '' } = useParams()
  const group = useGroup(groupId)
  const navigate = useNavigate()
  return (
    <RailShell active="me">
      <div className="mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col">
        <header className="flex items-center gap-2 px-4 pt-4 pb-3">
          <BackLink to={`/group/${groupId}`} />
          <h1 className="text-lg font-medium">群设置</h1>
        </header>
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 pb-8">
          {group.data?.group && <GroupSettings group={group.data.group} open inline onOpenChange={() => navigate(`/group/${groupId}`)} />}
        </div>
      </div>
    </RailShell>
  )
}
