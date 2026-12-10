import { ChevronRight, Search } from '@/components/icons'
import { PlatformIcon, platformIdOf } from '@/components/platform-icons'
import { Link } from 'react-router'

import { ErrorState } from '@/components/error-state'
import { Badge } from '@/components/ui/badge'
import { LuluShell } from '@/features/lulu/lulu-shell'

import { useConnectHome, type ConnectRow } from './data'
import { Wechat } from './wechat-panel'

const STATUS: Record<ConnectRow['status'], string> = {
  linked: '已连接',
  installed: '已连接',
  off: '已关闭',
  error: '出错了',
  available: '',
}

/** Every outside service in one list: the phone, office apps, mail, drives, own MCPs. */
export function ConnectPage() {
  const home = useConnectHome()
  if (home.isError) return <ErrorState error={home.error} onRetry={() => void home.refetch()} />

  // WeChat, Feishu and WeCom have their own rows on the lulu page.
  const rest = (home.data?.platforms ?? []).filter((row) => row.key !== 'wechat')
  return (
    <LuluShell title="连接" active="/settings/connect">
      <div className="space-y-5">
        <section className="divide-y overflow-hidden rounded-xl border bg-card">
          {rest.map((row) => {
            return (
              <Link key={row.key} to={`/settings/connect/${row.key}`} className="flex min-h-12 items-center gap-3 px-4 py-2.5 hover:bg-muted">
                <PlatformIcon id={platformIdOf(row.key)} className="size-6 shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{row.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{row.summary}</span>
                </span>
                {row.status !== 'available' && <Status status={row.status} />}
                <ChevronRight className="size-5 shrink-0 text-muted-foreground" />
              </Link>
            )
          })}
        </section>

        <Link to="/settings/connect/more" className="flex min-h-12 items-center gap-3 rounded-xl border bg-card px-4 py-2.5 hover:bg-muted">
          <Search className="size-6 shrink-0" />
          <span className="flex-1 text-sm">找更多 MCP、技能和插件</span>
          <ChevronRight className="size-5 shrink-0 text-muted-foreground" />
        </Link>
      </div>
    </LuluShell>
  )
}

export function ConnectWechatPage() {
  return (
    <LuluShell title="微信" active="/settings/connect/wechat">
      <Wechat />
    </LuluShell>
  )
}
function Status({ status }: { status: ConnectRow['status'] }) {
  const label = STATUS[status]
  if (label === '') return null
  return <Badge variant={status === 'error' ? 'destructive' : status === 'off' ? 'outline' : 'secondary'} className="shrink-0">{label}</Badge>
}

