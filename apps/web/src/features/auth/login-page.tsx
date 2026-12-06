import { ArrowRight } from '@/components/icons'
import { useState, type FormEvent } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router'

import { Mark } from '@/components/brand'
import { ErrorDetails } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Spinner } from '@/components/ui/spinner'
import { isApiError } from '@/lib/api'
import { describeError } from '@/lib/errors'
import { safeNext } from '@/lib/safe-next'

import { BrandAside } from './brand-aside'
import { useLogin, useMe } from './session'

function loginMessage(error: unknown): { text: string; detail?: string; wrong?: boolean; disabled?: boolean } {
  if (isApiError(error, 'unauthorized')) return { text: '用户名或密码不对。', wrong: true }
  if (isApiError(error, 'invalid_input')) return { text: '用户名或密码不对。', wrong: true }
  if (isApiError(error, 'account_disabled')) return { text: '这个账号已停用，联系管理员重置。', disabled: true }
  if (isApiError(error, 'cookie_conflict')) return { text: '浏览器里有重复的登录 cookie，再登录一次就会清掉。' }
  // The API rate-limits logins with 429 quota_exceeded; the generic quota copy would mislead here.
  if (isApiError(error) && error.status === 429) return { text: '登录试得太频繁了，等一分钟再试。' }
  const copy = describeError(error)
  return { text: `${copy.title}。${copy.hint}`, ...(copy.detail ? { detail: copy.detail } : {}) }
}

export function LoginPage() {
  const me = useMe()
  const login = useLogin()
  const [params] = useSearchParams()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const next = safeNext(params.get('next'))

  if (me.data) return <Navigate to={next} replace />

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    if (!username.trim() || !password) return
    login.mutate({ username: username.trim(), password }, { onSuccess: () => window.location.assign(next) })
  }
  const failure = login.error ? loginMessage(login.error) : null

  return (
    <div className="grid min-h-full lg:grid-cols-[1.1fr_1fr]">
      <BrandAside />

      <main className="flex items-center justify-center p-6">
        <form onSubmit={submit} className="w-full max-w-[340px] space-y-6">
          <div className="space-y-3">
            <Mark className="size-12 rounded-xl lg:hidden" />
            <h2 className="text-xl font-semibold tracking-tight">登录</h2>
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
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="password">密码</Label>
              <Input
                id="password"
                name="password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
          </div>
          {failure && (
            <div role="alert" className="space-y-1 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
              <p>{failure.text}</p>
              {failure.wrong && <p className="text-xs"><Link to={`/login/forgot?username=${encodeURIComponent(username)}`} className="underline underline-offset-4">忘记密码？</Link></p>}
              {failure.disabled && <p className="text-xs"><Link to="/login/forgot" className="underline underline-offset-4">找管理员重置</Link></p>}
              <ErrorDetails detail={failure.detail} />
            </div>
          )}
          <Button type="submit" className="w-full" disabled={login.isPending || !username.trim() || !password}>
            {login.isPending ? <Spinner /> : <ArrowRight />}
            登录
          </Button>
          <Button variant="outline" className="w-full" asChild>
            <Link to={`/register?next=${encodeURIComponent(next)}`}>注册新账号</Link>
          </Button>
        </form>
      </main>
    </div>
  )
}
