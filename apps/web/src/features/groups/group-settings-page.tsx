import { useParams } from 'react-router'

import { PageHeader } from '@/components/page-header'
import { RailShell } from '@/features/agents/rail-shell'

import { useGroup } from './data'
import { GroupSettings } from './group-settings'

export function GroupSettingsPage() {
  const { groupId = '' } = useParams()
  const group = useGroup(groupId)
  return (
    <RailShell>
      <div className="mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col">
        <PageHeader title="群设置" />
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 pt-4 pb-8">
          {group.data?.group && <GroupSettings group={group.data.group} open inline onOpenChange={() => undefined} />}
        </div>
      </div>
    </RailShell>
  )
}
