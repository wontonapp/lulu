import { ArrowLeft, LoaderCircle } from '@/components/icons'
import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'

import type { FaceCodeView } from '@cellar/shared'

import { AgentAvatar } from '@/features/agents/avatar'
import { RailShell } from '@/features/agents/rail-shell'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { describeError } from '@/lib/errors'

import { useFaceEnter, useFaceInput, useFacePoll } from './data'

function clock(ms: number): string {
  const left = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
}

export function FacePage() {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const initial = /^\d{4}$/.test(params.get('code') ?? '') ? params.get('code')! : null
  const [digits, setDigits] = useState(initial ?? '')
  const [code, setCode] = useState<string | null>(initial)
  const [now, setNow] = useState(Date.now())
  const input = useFaceInput()
  const poll = useFacePoll(code)
  const expired = poll.isError && !poll.isPending && !input.isPending
  const enter = useFaceEnter(code ?? '')
  const data: FaceCodeView | undefined = input.data?.code === code ? input.data : poll.data

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    if (initial) input.mutate(initial)
    // The URL is the only source on the first paint.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const submit = (value: string): void => {
    setCode(value)
    setParams({ code: value }, { replace: true })
    setNow(Date.now())
    input.mutate(value, {
      onSuccess: () => poll.refetch(),
      onError: () => setCode(value),
    })
  }

  const change = (raw: string): void => {
    const next = raw.replace(/\D/g, '').slice(0, 4)
    setDigits(next)
    if (next.length < 4) {
      setCode(null)
      setParams({}, { replace: true })
      return
    }
    if (next !== code) submit(next)
  }

  const back = (): void => {
    setCode(null)
    setDigits('')
    setParams({}, { replace: true })
    input.reset()
  }


  const join = (): void => {
    enter.mutate(undefined, {
      onSuccess: (result) => navigate(`/group/${result.groupId}`),
    })
  }

  const waiting = code !== null
  const minutes = data ? clock(data.expiresAt - now) : ''

  return (
    <RailShell active="chat">
      <div className="flex h-full min-h-0 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-2">
          <Link to="/contacts" className="grid size-8 place-items-center rounded text-muted-foreground hover:bg-muted md:hidden" aria-label="返回通讯录">
            <ArrowLeft className="size-4" />
          </Link>
          <h1 className="text-sm font-medium">面对面建群</h1>
          {waiting && (
            <Button variant="ghost" size="sm" className="ml-auto text-muted-foreground" onClick={back}>
              换一个数
            </Button>
          )}
        </header>

        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 py-8">
          <div className="mx-auto max-w-sm">
            {!waiting ? (
              <>
                <p className="mb-6 text-center text-sm text-muted-foreground">和身边的人约好同一个 4 位数。</p>
                <Input
                  value={digits}
                  onChange={(event) => change(event.target.value)}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  autoFocus
                  placeholder="0000"
                  className="h-16 text-center text-3xl tracking-[0.5em] tabular-nums"
                />
                {input.isPending && <p className="mt-5 text-center text-xs text-muted-foreground">找这个数…</p>}
                {input.isError && (
                  <div className="mt-5 space-y-2 text-center text-sm">
                    <p>{describeError(input.error).title}</p>
                    <p className="text-xs text-muted-foreground">{describeError(input.error).hint}</p>
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="text-center">
                  <p className="text-4xl font-medium tracking-[0.4em] tabular-nums">{code}</p>
                  <p className="mt-2 text-xs text-muted-foreground">{input.isError ? '这个数用不了' : expired ? '这个数过期了' : `还有 ${minutes}`}</p>
                </div>

                {input.isError ? (
                  <>
                    <p className="mt-6 text-center text-sm">{describeError(input.error).title}</p>
                    <p className="mt-1 text-center text-xs text-muted-foreground">{describeError(input.error).hint}</p>
                    <Button className="mt-6 w-full" onClick={back}>
                      换一个数
                    </Button>
                  </>
                ) : expired ? (
                  <Button className="mt-8 w-full" onClick={back}>
                    重新输入
                  </Button>
                ) : (
                  <>
                    <p className="mt-8 mb-2 text-xs text-muted-foreground">已经输入这个数的人</p>
                    <div className="divide-y rounded-xl border bg-card px-3">
                      {data?.members.map((member) => (
                        <div key={member.userId} className="flex items-center gap-2.5 py-2">
                          <AgentAvatar src={member.image} name={member.name} className="size-9" />
                          <span className="min-w-0 flex-1 truncate text-sm">
                            {member.name}
                            {member.me && <span className="ml-1 text-xs text-muted-foreground">是你</span>}
                          </span>
                        </div>
                      ))}
                      {data && data.members.length === 0 && <p className="py-4 text-center text-xs text-muted-foreground">还没有别人</p>}
                    </div>

                    <div className="mt-6">
                      {data?.full ? (
                        <p className="text-center text-sm">群满了，这个数进不去了</p>
                      ) : (
                        <Button className="w-full" disabled={!data || enter.isPending} onClick={join}>
                          {enter.isPending && <LoaderCircle className="animate-spin" />}
                          {data?.groupId ? '进入这个群' : '建群'}
                        </Button>
                      )}
                      {enter.isError && <p className="mt-3 text-center text-sm">{describeError(enter.error).title}</p>}
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </RailShell>
  )
}
