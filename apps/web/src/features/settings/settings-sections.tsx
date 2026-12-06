import { Archive, ArrowLeft, Bell, BellOff, BellRing, BrainTinted, ChartBar, Check, ChevronRight, Cpu, Download, IdCard, Monitor, Plug, Smartphone, Trash, type IconComponent } from '@/components/icons'
import { useEffect, useState, useSyncExternalStore, type ComponentType } from 'react'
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
import { api, ApiError } from '@/lib/api'
import { directLabel, directState, enableDirect, subscribeDirect } from '@/lib/direct'
import { describeError } from '@/lib/errors'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'
import { useMe } from '@/features/auth/session'

import { useShowToolDetails, setShowToolDetails } from '@/lib/display-prefs'
import { THEME_CHOICES } from '@/features/me/account'
import { useTheme, type ThemeChoice } from '@/lib/theme'

import { useProfile, useSaveProfile } from './data'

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
      await save.mutateAsync({ name, occupation, reply, timezone: timezone === 'default' ? '' : timezone, cardIntro, humanButton })
      toast.success('已保存，新任务会按这些偏好来')
    } catch (failure) {
      errorToast(failure)
    }
  }

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="pref-display">显示名</Label>
        <Input id="pref-display" value={displayName} maxLength={60} onChange={(event) => setDisplayName(event.target.value)} placeholder="侧栏和同事看到的名字" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="pref-name">怎么称呼你</Label>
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
        <Label htmlFor="pref-intro">名片介绍</Label>
        <Input id="pref-intro" value={cardIntro} maxLength={120} onChange={(event) => setCardIntro(event.target.value)} placeholder="一句话，同事都能看到" />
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
  const me = useMe()
  const client = useQueryClient()
  const [webhook, setWebhook] = useState('')
  const [saving, setSaving] = useState(false)
  const [permission, setPermission] = useState<string>('default')
  const [pushBusy, setPushBusy] = useState(false)
  const push = usePushState()
  const sound = useSoundEnabled()
  const secure = typeof window !== 'undefined' && window.isSecureContext
  const supported = pushSupported()

  useEffect(() => {
    setWebhook(me.data?.notifyWebhook ?? '')
    if (typeof Notification !== 'undefined') setPermission(Notification.permission)
  }, [me.data?.notifyWebhook])

  const save = async (): Promise<void> => {
    setSaving(true)
    try {
      await api('/api/auth/me', { method: 'PATCH', body: { notifyWebhook: webhook.trim() } })
      await client.invalidateQueries({ queryKey: ['me'] })
      toast.success('已保存')
    } catch (failure) {
      if (failure instanceof ApiError && failure.message) {
        toast.error(failure.message)
      } else {
        const copy = describeError(failure)
        toast.error(copy.title, { description: copy.hint })
      }
    } finally {
      setSaving(false)
    }
  }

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
                {permission === 'granted' ? '已允许，页面在后台时弹系统通知' : permission === 'denied' ? '被浏览器拒绝，需在站点设置里打开' : '点了才申请权限'}
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={permission === 'granted' || permission === 'denied'}
              onClick={async () => {
                const granted = await requestNotificationPermission()
                setPermission(granted ? 'granted' : Notification.permission)
                if (granted) toast.success('已开启浏览器通知')
              }}
            >
              <BellRing /> 开启
            </Button>
          </div>
          <div className="rounded-lg border p-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-medium">关掉页面也通知</p>
                <p className="text-xs text-muted-foreground">
                  {!supported
                    ? '这个浏览器不支持推送'
                    : push.data && !push.data.reachable
                      ? '推送服务连不上（出网代理不通），任务仍会进铃铛'
                      : push.data?.subscribed
                        ? '已开启'
                        : '没开'}
                </p>
              </div>
              {push.data?.subscribed ? (
                <Button variant="outline" size="sm" disabled={pushBusy} onClick={() => void togglePush(false)}>
                  <BellOff /> 关闭
                </Button>
              ) : (
                <Button variant="outline" size="sm" disabled={pushBusy || !supported} onClick={() => void togglePush(true)}>
                  {pushBusy ? <Spinner /> : <BellRing />} 开启
                </Button>
              )}
            </div>
          </div>
        </>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="webhook">Webhook（可选）</Label>
        <Input
          id="webhook"
          value={webhook}
          onChange={(event) => setWebhook(event.target.value)}
          placeholder="企业微信或飞书机器人地址"
          inputMode="url"
        />
      </div>
      <div className="flex justify-end">
        <Button onClick={() => void save()} disabled={saving}>
          {saving && <Spinner />} 保存 Webhook
        </Button>
      </div>
    </div>
  )
}

export function Display() {
  const show = useShowToolDetails()
  const direct = useSyncExternalStore(subscribeDirect, directState)
  const { theme, setTheme } = useTheme()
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
        <div>
          <p className="text-sm font-medium">显示每一步的细节</p>
        </div>
        <Switch checked={show} onCheckedChange={setShowToolDetails} aria-label="显示每一步的细节" />
      </div>
      {direct.status === 'denied' && (
        <div className="rounded-lg border p-3">
          <p className="text-sm font-medium">局域网直连被浏览器禁用</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            在地址栏左边的网站设置里，把“本地网络访问”改回允许再刷新；改好后这里会自动接上。现在的画面和文件走中转，慢一些但不断。
          </p>
          <Button size="sm" variant="outline" className="mt-2" onClick={() => void enableDirect()}>
            已改好，重试
          </Button>
        </div>
      )}
      {(direct.status === 'off' || direct.status === 'unavailable') && (
        <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
          <div>
            <p className="text-sm font-medium">公司内直连</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {direct.status === 'off' ? '已关掉；打开后画面和文件在公司网络里会更快。' : `现在直连不可用：${direct.reason ?? '探测失败'}。`}
            </p>
          </div>
          <Button size="sm" variant="outline" onClick={() => void enableDirect()}>
            {direct.status === 'off' ? '开启' : '重试'}
          </Button>
        </div>
      )}
      <p className="text-xs text-muted-foreground">{directLabel(direct)}</p>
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
      <p className="text-xs text-muted-foreground">不会中断正在跑的任务；文件按原样放进压缩包。</p>
    </div>
  )
}

