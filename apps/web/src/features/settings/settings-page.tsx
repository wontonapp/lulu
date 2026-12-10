import { BellRow, MonitorRow, SlidersRow } from '@/components/icons'

import { WaterSetting } from '@/features/chat/read-water'
import { SectionList, SectionShell, type SectionSpec } from '@/features/lulu/section-shell'
import { useIsMobile } from '@/hooks/use-media'

import { InstallRow, LogoutBar } from './account-rows'
import { Display, MyData, Notifications } from './settings-sections'

const SETTINGS_SPEC: SectionSpec = {
  home: '/settings',
  defaultPage: '/settings/notifications',
  title: '设置',
  lastKey: 'settings:last',
  groups: [
    {
      title: '设备',
      rows: [
        { label: '通知', icon: BellRow, to: '/settings/notifications', inShell: true },
        { label: '外观', icon: MonitorRow, to: '/settings/display', inShell: true },
        { label: '数据', icon: SlidersRow, to: '/settings/data', inShell: true },
      ],
    },
  ],
  foot: (
    <>
      <InstallRow />
      <LogoutBar />
      <section className="space-y-1.5">
        <h2 className="px-1 text-xs text-muted-foreground">实验性功能</h2>
        <div className="divide-y overflow-hidden rounded-xl border bg-card">
          <WaterSetting />
        </div>
      </section>
    </>
  ),
}

function SettingsShell({ title, active, children }: { title?: string; active?: string; children: React.ReactNode }) {
  return <SectionShell spec={SETTINGS_SPEC} {...(title ? { title } : {})} {...(active ? { active } : {})}>{children}</SectionShell>
}

export function SettingsPage() {
  const mobile = useIsMobile()
  return <SettingsShell>{mobile ? <SectionList spec={SETTINGS_SPEC} /> : <Notifications />}</SettingsShell>
}

export function SettingsNotificationsPage() {
  return <SettingsShell title="通知" active="/settings/notifications"><Notifications /></SettingsShell>
}

export function SettingsDisplayPage() {
  return <SettingsShell title="外观" active="/settings/display"><Display /></SettingsShell>
}

export function SettingsDataPage() {
  return <SettingsShell title="数据" active="/settings/data"><MyData /></SettingsShell>
}
