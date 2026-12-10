import { Cat, LockKeyhole, UserRound } from '@/components/icons'
import { useState, type FormEvent } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router'
import { isReservedName, RESERVED_NAME_HINT, USERNAME_RULE, usernameError } from '@cellar/shared'

import { ErrorDetails } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { SoftField } from '@/components/ui/soft-field'
import { Spinner } from '@/components/ui/spinner'
import { isApiError } from '@/lib/api'
import { describeError } from '@/lib/errors'
import { safeNext } from '@/lib/safe-next'
import { cn } from '@/lib/utils'

import { LuluFace } from './lulu-face'
import { useMe, useRegister } from './session'

function registerMessage(error: unknown): { text: string; detail?: string } {
  if (isApiError(error, 'conflict')) return { text: '这个用户名已经有人用了，换一个。' }
  if (isApiError(error) && error.status === 429) return { text: '试得太频繁了，等一分钟再试。' }
  if (isApiError(error, 'invalid_input')) return { text: error.message }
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
  const [confirm, setConfirm] = useState('')
  const [hint, setHint] = useState('')
  const next = safeNext(params.get('next'))
  const destination = params.get('next') && next !== '/' ? next : '/welcome'
  const name = username.trim()
  const nameError = name === '' ? null : usernameError(name)
  const passwordError = password !== '' && password.length < 8 ? '密码至少 8 位' : null
  const confirmError = confirm !== '' && confirm !== password ? '两次密码不一样' : null

  if (me.data) return <Navigate to={next} replace />

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    const display = displayName.trim()
    if (!name || nameError || passwordError || password.length < 8 || confirm !== password) return
    if (isReservedName(name) || (display !== '' && isReservedName(display))) {
      setHint(RESERVED_NAME_HINT)
      return
    }
    setHint('')
    register.mutate(
      { username: name, password, ...(display ? { displayName: display } : {}) },
      {
        onSuccess: () => window.location.assign(destination),
      },
    )
  }
  const failure = register.error ? registerMessage(register.error) : null

  return (
    <div className="flex min-h-full justify-center p-6 pt-[max(1.5rem,env(safe-area-inset-top))]">
      <main className="my-auto w-full max-w-[340px]">
        <form onSubmit={submit} className="space-y-6">
          <div className="space-y-3">
            <LuluFace className="-mt-3 -mb-2 -ml-3 size-28" />
            <h1 className="text-xl font-semibold tracking-tight">注册</h1>
          </div>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="username">用户名</Label>
              <SoftField
                icon={<UserRound />}
                id="username"
                name="username"
                autoComplete="username"
                autoCapitalize="none"
                autoFocus
                value={username}
                aria-invalid={nameError !== null}
                onChange={(e) => setUsername(e.target.value.toLowerCase())}
              />
              <p className={cn('text-xs', nameError ? 'text-destructive' : 'text-muted-foreground')}>{nameError ?? USERNAME_RULE}</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="displayName">昵称（可选）</Label>
              <SoftField
                icon={<Cat />}
                tone="lulu"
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
              <SoftField
                icon={<LockKeyhole />}
                tone="system"
                reveal
                id="password"
                name="password"
                type="password"
                autoComplete="new-password"
                value={password}
                aria-invalid={passwordError !== null}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="至少 8 位"
              />
              {passwordError && <p className="text-xs text-destructive">{passwordError}</p>}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="confirm">再输一次密码</Label>
              <SoftField
                icon={<LockKeyhole />}
                tone="system"
                reveal
                id="confirm"
                name="confirm"
                type="password"
                autoComplete="new-password"
                value={confirm}
                aria-invalid={confirmError !== null}
                onChange={(e) => setConfirm(e.target.value)}
              />
              {confirmError && <p className="text-xs text-destructive">{confirmError}</p>}
            </div>
          </div>
          {(failure || hint) && (
            <div role="alert" className="space-y-1 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
              <p>{failure?.text ?? hint}</p>
              <ErrorDetails detail={failure?.detail} />
            </div>
          )}
          <Button type="submit" className="h-12 w-full rounded-2xl border border-transparent text-base disabled:border-primary/30 disabled:bg-primary/35 disabled:text-primary-foreground/80" disabled={register.isPending || !name || nameError !== null || password.length < 8 || confirm !== password}>
            {register.isPending && <Spinner />}
            注册并进入
          </Button>
          <p className="text-center text-xs text-muted-foreground">
            已有账号？<Link to={`/login?next=${encodeURIComponent(next)}`} className="text-foreground underline-offset-4 hover:underline">去登录</Link>
          </p>
        </form>
      </main>
    </div>
  )
}
