import { PlatformIcon } from '@/components/platform-icons'
import { ErrorState } from '@/components/error-state'
import { LuluShell } from '@/features/lulu/lulu-shell'
import type { ChannelView } from '@/lib/types'

import { useChannels } from './channel-data'
import { ChannelPanel } from './channel-panel'

export function ChannelPage({ channel }: { channel: ChannelView['channel'] }) {
  const query = useChannels()
  const current = query.data?.channels.find((row) => row.channel === channel)
  const name = channel === 'feishu' ? '飞书里的噜噜' : '企业微信里的噜噜'
  return (
    <LuluShell title={name} active={`/settings/connect/${channel}`}>
      <div className="space-y-3">
        <PlatformIcon id={channel} className="size-8" />
        {query.isError && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
        {current && <ChannelPanel channel={current} />}
      </div>
    </LuluShell>
  )
}
