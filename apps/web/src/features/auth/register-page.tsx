import { ArrowRight } from '@/components/icons'
import { useState, type FormEvent } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router'
import { isReservedName, RESERVED_NAME_HINT } from '@cellar/shared'

import { Mark } from '@/components/brand'
import { ErrorDetails } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Spinner } from '@/components/ui/spinner'
import { isApiError } from '@/lib/api'
import { describeError } from '@/lib/errors'
import { safeNext } from '@/lib/safe-next'

import { useMe, useRegister } from './session'

function registerMessage(error: unknown): { text: string; detail?: string } {
  if (isApiError(error, 'conflict')) return { text: '这个用户名已经有人用了，换一个。' }
  if (isApiError(error) && error.status === 429) return { text: '试得太频繁了，等一分钟再试。' }
  const copy = describeError(error)
  return { text: `${copy.title}。${copy.hint}`, ...(copy.detail ? { detail: copy.detail } : {}) }
}

export function RegisterPage() {
  const me = useMe()
  const register = useRegister()
  const [params] = useSearchParams()
  const [username, setUsername] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [password, setPassword] = useState('')
  const [hint, setHint] = useState('')
  const next = safeNext(params.get('next'))

  if (me.data) return <Navigate to={next} replace />

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    const name = username.trim().toLowerCase()
    const display = displayName.trim()
    if (!name || password.length < 8) return
    if (isReservedName(name) || (display !== '' && isReservedName(display))) {
      setHint(RESERVED_NAME_HINT)
      return
    }
    setHint('')
    register.mutate(
      { username: name, password, ...(display ? { displayName: display } : {}) },
      {
        onSuccess: () => window.location.assign(next),
      },
    )
  }
  const failure = register.error ? registerMessage(register.error) : null

  return (
    <div className="grid min-h-full lg:grid-cols-[1.1fr_1fr]">
      <aside className="relative hidden overflow-hidden border-r bg-sidebar lg:block">
        <div className="hairline-grid absolute inset-0 opacity-60 [mask-image:radial-gradient(ellipse_at_30%_40%,black,transparent_75%)]" />
        <div className="relative flex h-full flex-col justify-between p-12">
          <div className="flex items-center gap-2.5">
            <Mark />
            <span className="font-semibold tracking-tight">噜噜</span>
          </div>
          <div className="max-w-xl space-y-5">
            <h1 className="text-[2.1rem] leading-[1.2] font-semibold tracking-[-0.02em] text-balance xl:text-[2.6rem]">
              一个用户名和密码，
              <br />
              <span className="whitespace-nowrap text-muted-foreground">东西就不会丢。</span>
            </h1>
          </div>
        </div>
      </aside>

      <main className="flex items-start justify-center p-6 pt-12">
        <form onSubmit={submit} className="w-full max-w-[340px] space-y-6">
          <div className="space-y-3">
            <Mark className="size-12 rounded-xl lg:hidden" />
            <h2 className="text-xl font-semibold tracking-tight">注册</h2>
          </div>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="username">用户名</Label>
              <Input
                id="username"
                name="username"
                autoComplete="username"
                autoCapitalize="none"
                autoFocus
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="小写字母、数字、点、横线"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="displayName">显示名（可选）</Label>
              <Input
                id="displayName"
                name="name"
                autoComplete="name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="可以写中文，别人看到的是这个"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="password">密码</Label>
              <Input
                id="password"
                name="password"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="至少 8 位"
              />
            </div>
          </div>
          {(failure || hint) && (
            <div role="alert" className="space-y-1 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
              <p>{failure?.text ?? hint}</p>
              <ErrorDetails detail={failure?.detail} />
            </div>
          )}
          <Button type="submit" className="w-full" disabled={register.isPending || !username.trim() || password.length < 8}>
            {register.isPending ? <Spinner /> : <ArrowRight />}
            注册并进入
          </Button>
          <p className="space-x-3 text-center text-xs text-muted-foreground">
            <span>已有账号？<Link to={`/login?next=${encodeURIComponent(next)}`} className="text-foreground underline-offset-4 hover:underline">去登录</Link></span>
          </p>
        </form>
      </main>
    </div>
  )
}
