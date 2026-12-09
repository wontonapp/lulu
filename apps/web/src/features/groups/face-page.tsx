import { LoaderCircle } from '@/components/icons'
import { BackButton } from '@/components/page-header'
import { LinkStatus } from '@/components/network-status'
import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'

import type { FaceCodeView } from '@cellar/shared'

import { AgentAvatar } from '@/features/agents/avatar'
import { RailShell } from '@/features/agents/rail-shell'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { describeError } from '@/lib/errors'

import { MemberTag } from './member-tag'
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
  const [joining, setJoining] = useState(false)
  const [now, setNow] = useState(Date.now())
  const input = useFaceInput()
  const poll = useFacePoll(code)
  const data: FaceCodeView | undefined = poll.data ?? (input.data?.code === code ? input.data : undefined)
  const expired = (poll.isError && !poll.isPending && !input.isPending) || (data !== undefined && data.expiresAt <= now)
  const enter = useFaceEnter(code ?? '')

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

  const join = async (): Promise<void> => {
    if (joining) return
    setJoining(true)
    try {
      // The first tap may come before the first poll answered.
      if (!data) {
        const fresh = await poll.refetch()
        if (!fresh.data) return
      }
      const result = await enter.mutateAsync()
      navigate(`/group/${result.groupId}`)
    } finally {
      setJoining(false)
    }
  }

  const waiting = code !== null
  const solo = data !== undefined && data.members.length < 2 && data.groupId === null
  const minutes = data ? clock(data.expiresAt - now) : ''

  return (
    <RailShell>
      <div className="flex h-full min-h-0 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-2">
          <BackButton />
          <h1 className="text-sm font-medium">面对面建群</h1>
          {waiting && (
            <Button variant="ghost" size="sm" className="ml-auto text-muted-foreground" onClick={back}>
              换个数字
            </Button>
          )}
          <LinkStatus {...(waiting ? {} : { className: 'ml-auto' })} />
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
                {input.isPending && <p className="mt-5 text-center text-xs text-muted-foreground">正在匹配…</p>}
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
                  <p className="pl-[0.4em] text-4xl font-medium tracking-[0.4em] tabular-nums">{code}</p>
                  <p className="mt-2 text-xs text-muted-foreground">{input.isError ? '该数字不可用' : expired ? '该数字已过期' : `还有 ${minutes}`}</p>
                </div>
                {data?.groupId && data.owner && <p className="mt-3 text-center text-sm">{data.owner} 已经建好群</p>}

                {input.isError ? (
                  <>
                    <p className="mt-6 text-center text-sm">{describeError(input.error).title}</p>
                    <p className="mt-1 text-center text-xs text-muted-foreground">{describeError(input.error).hint}</p>
                    <Button className="mt-6 w-full" onClick={back}>
                      换个数字
                    </Button>
                  </>
                ) : expired ? (
                  <Button className="mt-8 w-full" onClick={back}>
                    重新输入
                  </Button>
                ) : (
                  <>
                    <p className="mt-8 mb-2 text-xs text-muted-foreground">已输入相同数字的人</p>
                    <div className="divide-y rounded-xl border bg-card px-3">
                      {data?.members.map((member) => (
                        <div key={member.userId} className="flex items-center gap-2.5 py-2">
                          <AgentAvatar src={member.image} name={member.name} className="size-9" />
                          <span className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
                            <span className="min-w-0 truncate">{member.name}</span>
                            {member.me && <MemberTag>我</MemberTag>}
                          </span>
                        </div>
                      ))}
                      {data && data.members.length === 0 && <p className="py-4 text-center text-xs text-muted-foreground">还没有别人</p>}
                    </div>

                    <div className="mt-6">
                      {data?.full ? (
                        <p className="text-center text-sm">群已满，暂时无法加入</p>
                      ) : (
                        <Button className="w-full" variant={solo ? 'outline' : 'default'} disabled={joining || solo} onClick={() => void join()}>
                          {joining && <LoaderCircle className="animate-spin" />}
                          {data?.groupId ? '进入这个群' : solo ? '等别人也输入这个数' : data ? `建群（${data.members.length} 人）` : '建群'}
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
