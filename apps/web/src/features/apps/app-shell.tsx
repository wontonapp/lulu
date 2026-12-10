import { Sparkles } from '@/components/icons'
import { ErrorState } from '@/components/error-state'
import { PageHeader } from '@/components/page-header'
import { RailShell } from '@/features/agents/rail-shell'

/** Shell for an official app; the app register lands with the plugin route. */
export function AppShellPage() {
  return (
    <RailShell>
      <div className="flex h-full min-h-0 flex-col">
        <PageHeader title="应用" />
        <ErrorState copy={{ code: 'not_found', title: '这个应用没有安装', hint: '装成插件后会出现在这里。', detail: undefined }} />
        <Sparkles className="mx-auto size-8 text-muted-foreground" />
      </div>
    </RailShell>
  )
}
