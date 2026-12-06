import { ArrowRight } from '@/components/icons'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router'

import { Mark } from '@/components/brand'
import { ErrorDetails } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Spinner } from '@/components/ui/spinner'
import { api } from '@/lib/api'
import { describeError } from '@/lib/errors'

import { BrandAside } from './brand-aside'


export function ForgotPage() {
  const { token } = useParams()
  const [password, setPassword] = useState('')
  const [target, setTarget] = useState<string>()
  const [done, setDone] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<unknown>()

  useEffect(() => {
    if (!token) return
    api<{ username: string }>(`/api/auth/forgot/${token}`)
      .then((data) => setTarget(data.username))
      .catch(setFailure)
  }, [token])

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    setBusy(true)
    setFailure(undefined)
    try {
      await api(`/api/auth/forgot/${token}`, { method: 'POST', body: { password } })
      setDone(true)
    } catch (error) {
      setFailure(error)
    } finally {
      setBusy(false)
    }
  }

  const copy = failure ? describeError(failure) : null
  return (
    <div className="grid min-h-full lg:grid-cols-[1.1fr_1fr]">
      <BrandAside />

      <main className="flex items-center justify-center p-6">
        <div className="w-full max-w-[360px] space-y-6">
          <div className="space-y-3">
            <Mark className="size-12 rounded-xl lg:hidden" />
            <h1 className="text-xl font-semibold tracking-tight">{token ? '设置新密码' : '忘记密码'}</h1>
            {token && target && <p className="text-sm text-muted-foreground">为 <span className="text-foreground">{target}</span> 设置新密码，设好后所有设备要重新登录。</p>}
          </div>
          {!token && (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">找管理员重置：管理员在后台的用户页生成一条一次性链接发给你，1 小时内有效。</p>
              <Button asChild className="w-full"><Link to="/login">回登录</Link></Button>
            </div>
          )}
          {token && done && (
            <div className="space-y-3">
              <p className="rounded-md border border-ok/30 bg-ok/5 px-3 py-2 text-sm">密码已经改好。</p>
              <Button asChild className="w-full"><Link to="/login">去登录</Link></Button>
            </div>
          )}
          {token && !done && (
            <form onSubmit={(event) => void submit(event)} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="password">新密码</Label>
                <Input id="password" type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="至少 8 位" />
              </div>
              {copy && <div role="alert" className="space-y-1 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive"><p>{copy.title}。{copy.hint}</p><ErrorDetails detail={copy.detail} /></div>}
              <Button type="submit" className="w-full" disabled={busy || password.length < 8}>
                {busy ? <Spinner /> : <ArrowRight />}
                改密码
              </Button>
            </form>
          )}
        </div>
      </main>
    </div>
  )
}
