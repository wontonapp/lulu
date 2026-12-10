import { useEffect, useState } from 'react'
import { toast } from 'sonner'

import { LinkOff, RotateCw } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { useMe } from '@/features/auth/session'
import { describeError } from '@/lib/errors'
import type { ChannelView } from '@/lib/types'

import { useChannelCode, useUnbindChannel, useReconnectChannel } from './channel-data'

function say(failure: unknown): void {
  const copy = describeError(failure)
  toast.error(copy.title, { description: copy.hint })
}

function useLeft(expiresAt: number | undefined): number {
  const [left, setLeft] = useState(0)
  useEffect(() => {
    if (expiresAt === undefined) {
      setLeft(0)
      return
    }
    const tick = (): void => setLeft(Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)))
    tick()
    const timer = setInterval(tick, 1_000)
    return () => clearInterval(timer)
  }, [expiresAt])
  return left
}

const NAME: Record<ChannelView['channel'], string> = { feishu: '飞书', wecom: '企业微信' }

export function ChannelPanel({ channel }: { channel: ChannelView }) {
  const me = useMe()
  const code = useChannelCode()
  const unbind = useUnbindChannel()
  const reconnect = useReconnectChannel()
  const showing = channel.code ?? code.data
  const left = useLeft(showing?.expiresAt)
  const name = NAME[channel.channel]
  const admin = me.data?.role === 'admin'
  const abnormal = channel.state === 'kicked' || channel.state === 'error' || channel.state === 'credentials' || channel.state === 'quota'

  if (!channel.configured) {
    return <p className="text-sm">{name}还没开通，等管理员在部署环境配好。</p>
  }

  const failure = channel.state === 'kicked'
    ? '被别处顶掉了，等管理员重新连接。'
    : channel.state === 'credentials'
      ? '凭据不对，管理员要看一看。'
      : channel.state === 'quota'
        ? '平台的额度用完了。'
        : channel.state === 'error'
          ? channel.error ?? '连不上。'
          : channel.state === 'reconnecting'
            ? '在重连。'
            : ''

  if (channel.bound) {
    return (
      <div className="space-y-3">
        <p className="text-sm">已绑定。</p>
        {failure && <p className="text-sm text-destructive">{failure}</p>}
        <div className="flex gap-2">
          {admin && abnormal && (
            <Button size="sm" variant="outline" onClick={() => reconnect.mutate(channel.channel, { onError: say })} disabled={reconnect.isPending}>
              <RotateCw /> 重新连接
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => unbind.mutate(channel.channel, { onError: say })} disabled={unbind.isPending}>
            <LinkOff /> 解绑
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-3">
      <p className="text-sm">在{name}里搜到「噜噜」，把这个码发给它。</p>
      {showing && left > 0 ? (
        <div className="flex items-center gap-4">
          <span className="font-mono text-2xl tracking-[0.3em] tabular-nums">{showing.code}</span>
          <span className="text-sm tabular-nums text-muted-foreground">{Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</span>
        </div>
      ) : (
        <Button size="sm" onClick={() => code.mutate(channel.channel, { onError: say })} disabled={code.isPending}>
          {code.isPending ? <Spinner /> : '获取绑定码'}
        </Button>
      )}
      {showing && left > 0 && (
        <Button size="sm" variant="ghost" onClick={() => code.mutate(channel.channel, { onError: say })} disabled={code.isPending}>
          换一个
        </Button>
      )}
      {failure && <p className="text-sm text-destructive">{failure}</p>}
      {admin && abnormal && (
        <Button size="sm" variant="outline" onClick={() => reconnect.mutate(channel.channel, { onError: say })} disabled={reconnect.isPending}>
          <RotateCw /> 重新连接
        </Button>
      )}
    </div>
  )
}
