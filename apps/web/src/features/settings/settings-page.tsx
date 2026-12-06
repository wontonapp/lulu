import { useNavigate } from 'react-router'
import { useEffect, useRef, type ReactNode } from 'react'
import { Bell, BrainTinted, ChartBar, ChevronRight, Cpu, IdCard, Monitor, Plug, Sliders, Smartphone } from '@/components/icons'

import { ArrowLeft } from '@/components/icons'
import { RailShell } from '@/features/agents/rail-shell'
import { useIsMobile } from '@/hooks/use-media'
import { cn } from '@/lib/utils'

import { AboutMe, Display, MyData, Notifications } from './settings-sections'
import { Wechat } from './wechat-panel'

const GROUPS: { label: string; icon: typeof Bell; to: string }[][] = [
  [
    { label: '关于我', icon: IdCard, to: '/settings/profile' },
    { label: '记忆', icon: BrainTinted, to: '/memory' },
    { label: '连接器', icon: Plug, to: '/settings/connectors' },
    { label: '模型', icon: Cpu, to: '/settings/models' },
    { label: '用量上限', icon: ChartBar, to: '/settings/quota' },
  ],
  [
    { label: '微信', icon: Smartphone, to: '/settings/wechat' },
    { label: '通知', icon: Bell, to: '/settings/notifications' },
    { label: '显示', icon: Monitor, to: '/settings/display' },
    { label: '数据', icon: Sliders, to: '/settings/data' },
  ],
]

const ROW = 'flex min-h-12 items-center gap-3 rounded-lg px-3 text-sm transition-colors hover:bg-muted'
const LAST = 'settings:last'

function SettingsList({ active }: { active?: string }) {
  const navigate = useNavigate()
  const rows = useRef(new Map<string, HTMLButtonElement>())
  useEffect(() => {
    const last = sessionStorage.getItem(LAST)
    if (last) rows.current.get(last)?.focus()
  }, [])
  return (
    <div className="space-y-4">
      {GROUPS.map((group, index) => (
        <div key={index} className={cn('space-y-0.5', index > 0 && 'border-t pt-4')}>
          {group.map(({ label, icon: Icon, to }) => (
            <button key={to} type="button" ref={(node) => { if (node) rows.current.set(to, node) }} onClick={() => { sessionStorage.setItem(LAST, to); navigate(to) }} className={cn(ROW, 'w-full text-left', active === to && 'bg-muted font-medium')}>
              <Icon className="size-6 shrink-0" /> {label}
              <ChevronRight className="ml-auto size-4 text-muted-foreground" />
            </button>
          ))}
        </div>
      ))}
    </div>
  )
}

export function SettingsShell({ title, active, children }: { title?: string; active?: string; children: ReactNode }) {
  const mobile = useIsMobile()
  const navigate = useNavigate()
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (title) heading.current?.focus()
  }, [title])
  return (
    <RailShell active="me">
      {mobile ? (
        <div className="mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col">
          <header className="flex items-center gap-2 px-4 pt-4 pb-3">
            <button type="button" onClick={() => navigate(-1)} aria-label="返回" className="grid size-8 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted">
              <ArrowLeft className="size-4" />
            </button>
            <h1 ref={heading} tabIndex={-1} className="text-lg font-medium outline-none">{title ?? '设置'}</h1>
          </header>
          <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 pb-8">{children}</div>
        </div>
      ) : (
        <div className="mx-auto flex h-full min-h-0 w-full max-w-3xl">
          <aside className="w-56 shrink-0 overflow-y-auto border-r px-3 py-4">
            <h1 ref={heading} tabIndex={-1} className="px-3 pb-3 text-lg font-medium outline-none">{title ?? '设置'}</h1>
            <SettingsList active={active} />
          </aside>
          <main className="scrollbar-thin min-w-0 flex-1 overflow-y-auto px-6 py-5">{children}</main>
        </div>
      )}
    </RailShell>
  )
}

export function SettingsPage() {
  return (
    <SettingsShell>
      <div className="md:hidden"><SettingsList /></div>
      <div className="hidden md:block"><AboutMe /></div>
    </SettingsShell>
  )
}

export function SettingsProfilePage() {
  return <SettingsShell title="关于我" active="/settings/profile"><AboutMe /></SettingsShell>
}

export function SettingsQuotaPage() {
  return <SettingsShell title="用量上限" active="/settings/quota"><SettingsQuota /></SettingsShell>
}

export function SettingsWechatPage() {
  return <SettingsShell title="微信" active="/settings/wechat"><Wechat /></SettingsShell>
}

export function SettingsNotificationsPage() {
  return <SettingsShell title="通知" active="/settings/notifications"><Notifications /></SettingsShell>
}

export function SettingsDisplayPage() {
  return <SettingsShell title="显示" active="/settings/display"><Display /></SettingsShell>
}

export function SettingsDataPage() {
  return <SettingsShell title="数据" active="/settings/data"><MyData /></SettingsShell>
}

export function SettingsConnectorsPage() {
  return <SettingsShell title="连接器" active="/settings/connectors"><Connectors /></SettingsShell>
}

export function SettingsModelsPage() {
  return <SettingsShell title="模型" active="/settings/models"><Models /></SettingsShell>
}

import { Connectors } from './connectors-panel'
import { Models } from './models-panel'
import { UsageLimits as SettingsQuota } from './usage-limits'
