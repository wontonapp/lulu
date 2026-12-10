import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { LinkOff, RotateCw } from '@/components/icons'
import { PlatformIcon } from '@/components/platform-icons'
import { Spinner } from '@/components/ui/spinner'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { describeError } from '@/lib/errors'
import { safeNext } from '@/lib/safe-next'
import type { LoginView, WechatLinkView } from '@/lib/types'

import {
  useCancelLogin,
  useDisconnectWechat,
  useRebindWechat,
  useSetWechatNotify,
  useStartWechat,
  useSubmitPin,
  useWechat,
} from './wechat-data'

function say(failure: unknown): void {
  const copy = describeError(failure)
  toast.error(copy.title, { description: copy.hint })
}

function loginLine(login: LoginView): string {
  switch (login.status) {
    case 'wait':
      return '手机长按二维码选「识别图中二维码」；电脑用手机微信扫。'
    case 'scaned':
      return '扫到了，在手机上确认'
    case 'need_verifycode':
      return '在手机上看到的数字，填到这里'
    case 'verify_code_blocked':
      return '数字不对，二维码换了一张，手机长按新码选「识别图中二维码」再扫一次。'
    case 'expired':
      return '二维码过期了，换一张'
    case 'blocked':
      return login.error ?? '这个微信已经连过别的噜噜'
    case 'error':
      return login.error ?? '连接失败了'
    default:
      return '连上了'
  }
}

function LinkLine({ link }: { link: WechatLinkView }) {
  const [notify, setNotify] = useState(link.notify)
  const [agent, setAgent] = useState(link.notifyAgent)
  const save = useSetWechatNotify()
  useEffect(() => {
    setNotify(link.notify)
    setAgent(link.notifyAgent)
  }, [link.notify, link.notifyAgent])
  return (
    <div className="space-y-2">
      <span className="flex items-center gap-2 text-sm">
        <PlatformIcon id="wechat" className="size-4" />
        已连接 · {link.hint}
      </span>
      <label className="flex items-center justify-between gap-3 text-sm">
        进度通知
        <Switch
          checked={notify}
          disabled={save.isPending}
          onCheckedChange={(checked) => {
            setNotify(checked)
            save.mutate({ notify: checked }, { onError: say })
          }}
        />
      </label>
      <label className="flex items-center justify-between gap-3 text-sm">
        噜噜主动汇报
        <Switch
          checked={agent}
          disabled={save.isPending}
          onCheckedChange={(checked) => {
            setAgent(checked)
            save.mutate({ notifyAgent: checked }, { onError: say })
          }}
        />
      </label>
    </div>
  )
}

export function Wechat() {
  const query = useWechat()
  const start = useStartWechat()
  const rebind = useRebindWechat()
  const cancel = useCancelLogin()
  const disconnect = useDisconnectWechat()
  const pin = useSubmitPin()
  const [code, setCode] = useState('')
  const [failure, setFailure] = useState<string | null>(null)
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const next = params.get('next') ? safeNext(params.get('next')) : ''

  const link = query.data?.link ?? null
  const login = query.data?.login ?? null

  // Came from the first-run conversation: leave as soon as the link is live.
  useEffect(() => {
    if (next !== '' && link?.status === 'active') navigate(next, { replace: true })
  }, [link?.status, navigate, next])
  useEffect(() => {
    if (login?.status === 'need_verifycode' || login?.status === 'verify_code_blocked') setCode('')
  }, [login?.status])

  const run = (fire: () => void) => {
    setFailure(null)
    fire()
  }

  const actions = (
    <div className="flex gap-2">
      <Button size="sm" variant="outline" onClick={() => run(() => rebind.mutate(undefined, { onError: say }))} disabled={rebind.isPending}>
        <RotateCw /> 重新绑定
      </Button>
      <Button size="sm" variant="ghost" onClick={() => run(() => disconnect.mutate(undefined, { onError: say }))} disabled={disconnect.isPending}>
        <LinkOff /> 断开
      </Button>
    </div>
  )

  return (
    <div className="space-y-3">
      {link?.status === 'active' && <LinkLine link={link} />}
      {link?.status === 'expired' && <p className="text-sm text-destructive">微信登录过期了，收不到也发不出。</p>}
      {link?.status === 'error' && <p className="text-sm text-destructive">{link.error?.message || '连不上微信'}，正在重试。</p>}

      {!link && !login && (
        <div className="space-y-2">
          <p className="text-sm">连上以后，在微信里找到「微信 ClawBot」会话跟噜噜说话。</p>
          <Button
            size="sm"
            onClick={() => run(() => start.mutate(undefined, { onError: (error) => { setFailure('连不上微信'); say(error) } }))}
            disabled={start.isPending}
          >
            {start.isPending ? <Spinner /> : '连微信'}
          </Button>
          {failure && <p className="text-sm text-destructive">{failure}。微信里没有微信 ClawBot 的人，先升级微信。</p>}
        </div>
      )}

      {login && (
        <div className="space-y-3">
          {login.qr && login.status !== 'blocked' && login.status !== 'error' && (
            <div className="w-fit rounded-xl bg-white p-2 shadow-sm">
              <img src={login.qr} alt="微信登录二维码" className="size-44" />
            </div>
          )}
          <p className="text-sm">{loginLine(login)}</p>
          {(login.status === 'need_verifycode' || login.status === 'verify_code_blocked') && (
            <form
              className="flex items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault()
                if (code.trim()) pin.mutate({ id: login.id, pin: code.trim() }, { onError: say })
              }}
            >
              <Input value={code} onChange={(event) => setCode(event.target.value)} inputMode="numeric" className="h-8 w-32" autoFocus />
              <Button size="sm" type="submit" disabled={pin.isPending}>确认</Button>
            </form>
          )}
          {(login.status === 'blocked' || login.status === 'error') && (
            <Button size="sm" onClick={() => run(() => start.mutate(undefined, { onError: say }))} disabled={start.isPending}>再试一次</Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => cancel.mutate(login.id, { onError: say })}>取消</Button>
        </div>
      )}

      {link && actions}
    </div>
  )
}
