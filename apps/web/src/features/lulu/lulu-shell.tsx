import type { ReactNode } from 'react'

import { BrainRow, CalendarClockRow, ChartBarRow, CpuRow, GiftRow, IdCardRow, ListVideo, MessageSquareQuoteRow, MoonRow, PawRow, PencilRow, PlugRow, Search } from '@/components/icons'
import { PlatformIcon } from '@/components/platform-icons'
import { cn } from '@/lib/utils'

import { ProactiveRow } from './proactive-row'
import { SectionShell, type SectionSpec } from './section-shell'
import { StyleTrail } from '@/features/style/trail'
import { LuluStatus } from './status'

// The brand marks fill their whole square; set a size smaller inside the row's icon box so they weigh the same as the line icons beside them.
const platform = (id: string) => ({ className }: { className?: string }) => (
  <span className={cn('grid place-items-center', className)}>
    <PlatformIcon id={id} className="size-5" />
  </span>
)

/**
 * Every page about the lulu, in one list. The pages marked `inShell` open
 * beside it on a wide screen; the rest have a layout of their own.
 */
export const LULU_SPEC: SectionSpec = {
  home: '/lulu',
  defaultPage: '/lulu/persona',
  title: '噜噜',
  lastKey: 'lulu:last',
  head: <LuluStatus />,
  groups: [
    {
      title: '形象',
      rows: [
        { label: '名字和性格', icon: PencilRow, to: '/lulu/persona', inShell: true },
        { label: '换形象', icon: PawRow, to: '/pets/starter' },
        { label: '我的噜噜和商店', icon: GiftRow, to: '/pets' },
        { label: '变身规则', icon: ListVideo, to: '/settings/display-rules', inShell: true },
      ],
    },
    {
      title: '记忆与关于我',
      rows: [
        { label: '关于我', icon: IdCardRow, to: '/settings/profile', inShell: true },
        { label: '说话风格', icon: MessageSquareQuoteRow, to: '/settings/style', inShell: true, trail: StyleTrail },
        { label: '记忆', icon: BrainRow, to: '/memory' },
      ],
    },
    {
      title: '能力与连接',
      rows: [
        { label: '微信', icon: platform('wechat'), to: '/settings/connect/wechat', inShell: true },
        { label: '飞书', icon: platform('feishu'), to: '/settings/connect/feishu', inShell: true },
        { label: '企业微信', icon: platform('wecom'), to: '/settings/connect/wecom', inShell: true },
        { label: '已装的技能和连接', icon: PlugRow, to: '/settings/connect', inShell: true },
        { label: '找更多', icon: Search, to: '/settings/connect/more', inShell: true },
      ],
    },
    {
      title: '主动与定时',
      rows: [
        { key: 'proactive', node: <ProactiveRow /> },
        { label: '安静时段和看什么', icon: MoonRow, to: '/lulu/proactive', inShell: true },
        { label: '定时', icon: CalendarClockRow, to: '/scheduled' },
      ],
    },
    {
      title: '模型与用量',
      rows: [
        { label: '模型', icon: CpuRow, to: '/settings/models', inShell: true },
        { label: '用量', icon: ChartBarRow, to: '/settings/quota', inShell: true },
      ],
    },
  ],
}

export function LuluShell({ title, active, children }: { title?: string; active?: string; children: ReactNode }) {
  return <SectionShell spec={LULU_SPEC} {...(title ? { title } : {})} {...(active ? { active } : {})}>{children}</SectionShell>
}

