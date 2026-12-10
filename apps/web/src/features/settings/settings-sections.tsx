import { Archive, ArrowLeft, Bell, BellOff, BellRing, BrainTinted, ChartBar, Check, ChevronRight, Cpu, Download, IdCard, Monitor, Plug, Smartphone, type IconComponent } from '@/components/icons'
import { PlatformIcon } from '@/components/platform-icons'
import { Link } from 'react-router'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { COMMON_TIMEZONES, isReservedName, RESERVED_NAME_HINT } from '@cellar/shared'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { requestNotificationPermission } from '@/features/notifications/data'
import { disablePush, enablePush, pushSupported, usePushState } from '@/features/notifications/push'
import { setSoundEnabled, useSoundEnabled } from '@/features/notifications/sound'
import { api } from '@/lib/api'
import { disableDirect, directState, enableDirect, startDirect, subscribeDirect } from '@/lib/direct'
import { describeError } from '@/lib/errors'
import { Spinner } from '@/components/ui/spinner'
import { useMe } from '@/features/auth/session'

import { useShowToolDetails, setShowToolDetails } from '@/lib/display-prefs'
import { THEME_CHOICES } from '@/features/me/account'
import { setMotionEnabled, useReducedMotion } from '@/lib/motion'
import { useTheme, type ThemeChoice } from '@/lib/theme'

import { useDeleteMemory, useProfile, useSaveProfile } from './data'
import { clearHistory } from '@/features/suggest/composer/history-store'
import type { Profile } from '@/lib/types'

function errorToast(failure: unknown): void {
  const copy = describeError(failure)
  toast.error(copy.title, { description: copy.hint })
}

export function AboutMe() {
  const profile = useProfile()
  const save = useSaveProfile()
  const me = useMe()
  const client = useQueryClient()
  const [displayName, setDisplayName] = useState('')
  const [name, setName] = useState('')
  const [occupation, setOccupation] = useState('')
  const [reply, setReply] = useState('')
  const [glossary, setGlossary] = useState('')
  const [timezone, setTimezone] = useState('default')
  const [cardIntro, setCardIntro] = useState('')
  const [humanButton, setHumanButton] = useState<'all' | 'starred' | 'off'>('all')

  useEffect(() => {
    if (me.data) setDisplayName(me.data.displayName ?? '')
  }, [me.data])

  useEffect(() => {
    if (!profile.data?.profile) return
    setName(profile.data.profile.name)
    setCardIntro(profile.data.profile.cardIntro)
    setHumanButton(profile.data.profile.humanButton)
    setOccupation(profile.data.profile.occupation)
    setReply(profile.data.profile.reply)
    setGlossary(profile.data.profile.voiceGlossary ?? '')
    setTimezone(profile.data.profile.timezone || 'default')
  }, [profile.data])

  const submit = async () => {
    const nextDisplay = displayName.trim()
    if (nextDisplay && nextDisplay !== me.data?.displayName && isReservedName(nextDisplay)) {
      toast.error(RESERVED_NAME_HINT)
      return
    }
    try {
      if (nextDisplay && nextDisplay !== me.data?.displayName) {
        await api('/api/auth/me', { method: 'PATCH', body: { displayName: displayName.trim() } })
        await client.invalidateQueries({ queryKey: ['me'] })
      }
      await save.mutateAsync({ name, occupation, reply, timezone: timezone === 'default' ? '' : timezone, cardIntro, humanButton, voiceGlossary: glossary })
      toast.success('已保存，新对话会按这些偏好来')
    } catch (failure) {
      errorToast(failure)
    }
  }

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="pref-display">昵称 <span className="font-normal text-muted-foreground">别人能看到</span></Label>
        <Input id="pref-display" value={displayName} maxLength={60} onChange={(event) => setDisplayName(event.target.value)} placeholder="侧栏和别人看到的名字" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="pref-name">怎么称呼你 <span className="font-normal text-muted-foreground">只有噜噜用</span></Label>
        <Input id="pref-name" value={name} maxLength={40} onChange={(event) => setName(event.target.value)} placeholder="比如：花店老板" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="pref-occupation">职业 / 部门</Label>
        <Input id="pref-occupation" value={occupation} maxLength={80} onChange={(event) => setOccupation(event.target.value)} placeholder="比如：市场部" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="pref-reply">回复偏好</Label>
        <Textarea
          id="pref-reply"
          value={reply}
          maxLength={1000}
          rows={4}
          onChange={(event) => setReply(event.target.value)}
          placeholder="比如：结论先行；表格用 Excel；少用列表"
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="pref-glossary">常用词</Label>
        <Textarea
          id="pref-glossary"
          value={glossary}
          maxLength={2000}
          rows={3}
          onChange={(event) => setGlossary(event.target.value)}
          placeholder={'每行一个，听错的写法用等号接在后面，比如：噜噜 = 路路 露露'}
        />
        <p className="text-right text-xs text-muted-foreground">{(glossary ?? '').split(/\r?\n/).length}/200 行 · {[...(glossary ?? '')].length}/2000 字</p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="pref-intro">名片介绍</Label>
        <Input id="pref-intro" value={cardIntro} maxLength={120} onChange={(event) => setCardIntro(event.target.value)} placeholder="一句话，别人都能看到" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="pref-human">谁能点「找本人聊」</Label>
        <Select value={humanButton} onValueChange={(value) => setHumanButton(value as 'all' | 'starred' | 'off')}>
          <SelectTrigger id="pref-human"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">所有好友</SelectItem>
            <SelectItem value="starred">只有星标好友</SelectItem>
            <SelectItem value="off">关掉</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="pref-timezone">时区</Label>
        <Select value={timezone} onValueChange={setTimezone}>
          <SelectTrigger id="pref-timezone">
            <SelectValue placeholder="选择时区" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="default">
              跟随平台默认（{COMMON_TIMEZONES.find((option) => option.zone === profile.data?.profile?.defaultTimezone)?.label ?? profile.data?.profile?.defaultTimezone ?? 'Asia/Shanghai'}）
            </SelectItem>
            {COMMON_TIMEZONES.map((option) => (
              <SelectItem key={option.zone} value={option.zone}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="flex justify-end">
        <Button onClick={() => void submit()} disabled={save.isPending}>
          {save.isPending && <Spinner />} 保存偏好
        </Button>
      </div>
    </div>
  )
}

export function Notifications() {
  const [permission, setPermission] = useState<string>('default')
  const [pushBusy, setPushBusy] = useState(false)
  const push = usePushState()
  const sound = useSoundEnabled()
  const secure = typeof window !== 'undefined' && window.isSecureContext
  const supported = pushSupported()

  useEffect(() => {
    if (typeof Notification !== 'undefined') setPermission(Notification.permission)
  }, [])

  const togglePush = async (enable: boolean): Promise<void> => {
    setPushBusy(true)
    try {
      if (enable) {
        if (!push.data?.publicKey) throw new Error('推送参数还没读到')
        await enablePush(push.data.publicKey)
        toast.success('已开启，关掉页面也能收到')
      } else {
        await disablePush()
        toast.success('已关闭推送')
      }
      await push.refetch()
    } catch (failure) {
      toast.error(describeError(failure).title, { description: failure instanceof Error ? failure.message : undefined })
    } finally {
      setPushBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between rounded-lg border p-3">
        <div>
          <p className="text-sm font-medium">提示音</p>
          <p className="text-xs text-muted-foreground">浏览器不让自动播放时会安静跳过。</p>
        </div>
        <Switch checked={sound} onCheckedChange={setSoundEnabled} aria-label="提示音" />
      </div>
      {!secure ? (
        <div className="rounded-lg border border-dashed p-3">
          <p className="text-sm font-medium">通知和安装需要 https</p>
          <p className="mt-0.5 text-xs text-muted-foreground">http 下浏览器不给通知和安装；换 https 就能开。</p>
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between rounded-lg border p-3">
            <div>
              <p className="text-sm font-medium">浏览器通知</p>
              <p className="text-xs text-muted-foreground">
                {permission === 'granted' ? '已允许，页面在后台时弹系统通知' : permission === 'denied' ? '被浏览器拒绝，需在站点设置里打开' : '打开时申请权限'}
              </p>
            </div>
            <Switch
              checked={permission === 'granted'}
              disabled={permission !== 'default'}
              onCheckedChange={async (on) => {
                if (!on) return
                const granted = await requestNotificationPermission()
                setPermission(granted ? 'granted' : Notification.permission)
                if (granted) toast.success('已开启浏览器通知')
              }}
              aria-label="浏览器通知"
            />
          </div>
          <div className="rounded-lg border p-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-medium">关掉页面也通知</p>
                <p className="text-xs text-muted-foreground">
                  {!supported
                    ? '这个浏览器不支持推送'
                    : push.data && !push.data.reachable
                      ? '推送服务连不上（出网代理不通），任务做完仍会在对话上亮未读'
                      : push.data?.subscribed
                        ? '已开启'
                        : '没开'}
                </p>
              </div>
              <Switch
                checked={Boolean(push.data?.subscribed)}
                disabled={pushBusy || !supported}
                onCheckedChange={(on) => void togglePush(on)}
                aria-label="关掉页面也通知"
              />
            </div>
          </div>
        </>
      )}
      <Link to="/lulu" className="flex min-h-12 items-center gap-3 rounded-lg border px-3 text-sm hover:bg-muted">
        <span className="flex shrink-0 items-center gap-1"><PlatformIcon id="feishu" className="size-5" /><PlatformIcon id="wecom" className="size-5" /></span>
        <span className="flex-1">推到飞书、企业微信</span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
      </Link>
    </div>
  )
}

export function Display() {
  const show = useShowToolDetails()
  const direct = useSyncExternalStore(subscribeDirect, directState)
  const { theme, setTheme } = useTheme()
  const reducedMotion = useReducedMotion()
  useEffect(() => {
    void startDirect()
  }, [])
  const profile = useProfile()
  const save = useSaveProfile()
  const me = useMe()
  const [clearing, setClearing] = useState(false)
  const flag = (key: 'suggestFollowups' | 'suggestHistory' | 'suggestAutocomplete'): boolean => profile.data?.profile?.[key] !== false
  const toggle = (key: 'suggestFollowups' | 'suggestHistory' | 'suggestAutocomplete', value: boolean): void => {
    save.mutate({ [key]: value } as Partial<Profile>)
  }
  const clear = async (): Promise<void> => {
    if (!me.data) return
    setClearing(true)
    try {
      await clearHistory(me.data.id)
      toast.success('已经清空')
    } finally {
      setClearing(false)
    }
  }
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <p className="text-sm">主题</p>
        <ToggleGroup type="single" value={theme} onValueChange={(value) => value && setTheme(value as ThemeChoice)} className="w-full" size="sm">
          {THEME_CHOICES.map(({ value, label, icon: Icon }) => (
            <ToggleGroupItem key={value} value={value} className="flex-1 gap-1.5 text-xs">
              <Icon className="size-4" /> {label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
        <p className="text-sm font-medium">动效</p>
        <Switch checked={!reducedMotion} onCheckedChange={setMotionEnabled} aria-label="动效" />
      </div>
      <div className="border-t pt-3" />
      <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
        <p className="text-sm font-medium">回复后的建议</p>
        <Switch checked={flag('suggestFollowups')} onCheckedChange={(value) => toggle('suggestFollowups', value)} aria-label="回复后的建议" />
      </div>
      <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
        <p className="text-sm font-medium">按我说过的话提示</p>
        <Switch checked={flag('suggestHistory')} onCheckedChange={(value) => toggle('suggestHistory', value)} aria-label="按我说过的话提示" />
      </div>
      <div className="flex justify-end">
        <Button size="sm" variant="outline" onClick={() => void clear()} disabled={clearing}>
          {clearing && <Spinner />} 清空输入历史
        </Button>
      </div>
      <div className="border-t pt-3" />
      <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
        <div>
          <p className="text-sm font-medium">显示每一步的细节</p>
        </div>
        <Switch checked={show} onCheckedChange={setShowToolDetails} aria-label="显示每一步的细节" />
      </div>
      {direct.status !== 'idle' && direct.status !== 'unconfigured' && (
        <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
          <div>
            <p className="text-sm font-medium">局域网直连</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {direct.status === 'probing'
                ? '正在检测同一网络…'
                : direct.status === 'ready'
                  ? '已连上，画面和文件在同一网络里走直连。'
                  : direct.status === 'denied'
                    ? '浏览器禁用了局域网访问。在地址栏左边的网站设置里改回允许再试。'
                    : direct.status === 'off'
                      ? '已关掉；打开后画面和文件在同一网络里会更快。'
                      : direct.status === 'ask'
                        ? '打开后画面和文件在同一网络里会更快。'
                        : `连接检测没通过：${direct.reason ?? '对不上'}。`}
            </p>
          </div>
          {direct.status === 'ready' ? (
            <Button data-testid="direct-action" size="sm" variant="outline" onClick={() => disableDirect()}>关掉</Button>
          ) : (
            <Button data-testid="direct-action" size="sm" variant="outline" disabled={direct.status === 'probing'} onClick={() => void enableDirect()}>
              {direct.status === 'probing' ? '检测中…' : direct.status === 'denied' ? '已改好，重试' : direct.status === 'unavailable' ? '重试' : '开启'}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

export function MyData() {
  return (
    <div className="space-y-3">
      <Button asChild className="gap-1.5" onClick={() => toast.success('开始打包，文件多时浏览器会直接下载')}>
        <a href="/api/export">
          <Download /> 导出我的数据
        </a>
      </Button>
    </div>
  )
}

