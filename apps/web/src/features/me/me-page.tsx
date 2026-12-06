import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { toast } from 'sonner'

import { BookOpen, CalendarClock, Download, Folders, Gift, Globe, ListTodo, LogOut, Paw, Settings, Shield, TriangleAlert, Users, type IconComponent } from '@/components/icons'
import { RoleBadge } from '@/components/role-badge'
import { AgentAvatar } from '@/features/agents/avatar'
import { useAgent, useAgentTasks } from '@/features/agents/data'
import { RailShell } from '@/features/agents/rail-shell'

import { installed, installHint, promptInstall, useInstallPrompt } from '@/lib/install'
import { storageAlert, useAccount } from './account'

const ROW = 'flex min-h-12 items-center gap-3 px-3 py-2 text-sm hover:bg-muted'

const MINE: { label: string; icon: IconComponent; to: string }[] = [
  { label: '我的网页', icon: Globe, to: '/pages' },
  { label: '项目', icon: Folders, to: '/projects' },
  { label: '任务', icon: ListTodo, to: '/tasks' },
  { label: '定时任务', icon: CalendarClock, to: '/scheduled' },
]

const LULU: { label: string; icon: IconComponent; to: string }[] = [
  { label: '我的噜噜', icon: Paw, to: '/pets' },
  { label: '活动', icon: Gift, to: '/pets/activities' },
]

/** Account page: the current lulu, everything you made and can reach, and signing out. */
export function MePage() {
  const tasks = useAgentTasks().data ?? []
  const account = useAccount(tasks)
  const agent = useAgent()
  const user = account.user
  const navigate = useNavigate()
  const canPrompt = useInstallPrompt()
  const hint = installHint()
  const showInstall = typeof window !== 'undefined' && window.isSecureContext && !installed() && (canPrompt || hint !== null)
  const luluName = agent.data?.name || agent.data?.pet?.name || ''
  const who = account.name && account.name !== user?.username ? `${account.name} · ${user?.username}` : (user?.username ?? '')
  const storageFull = account.usage.data && storageAlert(account.usage.data.bytes, account.quotaBytes)

  return (
    <>
    <RailShell active="me">
      <div data-storage={account.usage.data ? 'ready' : 'loading'} className="mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col">
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto pb-6">
          {storageFull && (
            <div className="px-4 pt-4">
              <button
                type="button"
                data-testid="storage-alert"
                className="flex min-h-10 w-full items-center gap-2 rounded-lg border bg-muted/40 px-3 text-left text-sm"
                data-kubai-trigger
                onClick={() => navigate('/settings/quota')}
              >
                <TriangleAlert className="size-6 shrink-0" /> 存储快满了
              </button>
            </div>
          )}

          <Link to="/settings/lulu" className="flex items-center gap-3 px-4 pt-6 pb-5" data-kubai-trigger>
            <AgentAvatar src={agent.data?.pet?.portraitSmall ?? agent.data?.pet?.portrait} name={luluName || '噜噜'} className="size-14" />
            <div className="min-w-0">
              <h1 className="truncate text-lg font-medium">{luluName || '…'}</h1>
              <div className="flex items-center gap-1.5">
                <p className="truncate text-xs text-muted-foreground">{who}</p>
                <RoleBadge role={user?.role} />
              </div>
            </div>
          </Link>

          <section className="mx-4 divide-y overflow-hidden rounded-xl border bg-card">
            {MINE.map(({ label, icon: Icon, to }) => (
              <Link key={to} to={to} className={ROW} data-kubai-trigger>
                <Icon className="size-6 shrink-0" /> {label}
                {to === '/tasks' && account.running > 0 && (
                  <span data-testid="me-task-count" className="ml-auto min-w-4 rounded-full bg-unread px-1.5 text-center text-[10px] leading-4 text-white">
                    {account.running}
                  </span>
                )}
              </Link>
            ))}
          </section>

          <section className="mx-4 mt-4 divide-y overflow-hidden rounded-xl border bg-card">
            {LULU.map(({ label, icon: Icon, to }) => (
              <Link key={to} to={to} className={ROW} data-kubai-trigger>
                <Icon className="size-6 shrink-0" /> {label}
              </Link>
            ))}
          </section>

          <section className="mx-4 mt-4 divide-y overflow-hidden rounded-xl border bg-card">
            <Link to="/settings" className={ROW} data-kubai-trigger>
              <Settings className="size-6 shrink-0" /> 设置
            </Link>
            {showInstall && (
              <button type="button" className={`${ROW} w-full text-left`} data-kubai-trigger onClick={() => void (canPrompt ? promptInstall() : toast(hint === 'mac' ? '在 Safari 的菜单栏里选“添加到程序坞”。' : '在 Safari 的分享里选“添加到主屏幕”。'))}>
                <Download className="size-6 shrink-0" /> 安装到桌面
              </button>
            )}
            <Link to="/help" className={ROW} data-kubai-trigger>
              <BookOpen className="size-6 shrink-0" /> 帮助
            </Link>
            {user?.role === 'admin' && (
              <>
                <Link to="/admin" className={ROW} data-kubai-trigger>
                  <Shield className="size-6 shrink-0" /> 管理后台
                </Link>
                <Link to="/admin/pets" className={ROW} data-kubai-trigger>
                  <Paw className="size-6 shrink-0" /> 噜噜管理
                </Link>
                <Link to="/admin/cobuilds" className={ROW} data-kubai-trigger>
                  <Users className="size-6 shrink-0" /> 开共建
                </Link>
              </>
            )}
          </section>

          <section className="mx-4 mt-4 overflow-hidden rounded-xl border bg-card">
            <button type="button" className={`${ROW} w-full text-left`} data-kubai-trigger onClick={() => account.logout.mutate()}>
              <LogOut className="size-6 shrink-0" /> 退出登录
            </button>
          </section>
        </div>
      </div>
    </RailShell>
    </>
  )
}
