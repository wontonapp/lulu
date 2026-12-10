import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { toast } from 'sonner'

import { PageHeader } from '@/components/page-header'
import { X } from '@/components/icons'
import { ErrorState } from '@/components/error-state'
import { RailShell } from '@/features/agents/rail-shell'
import { useAgent } from '@/features/agents/data'
import { useMe } from '@/features/auth/session'
import { api } from '@/lib/api'
import type { ErrorCopy } from '@/lib/errors'
import { enqueueUploads } from '@/lib/upload-files'
import { randomId } from '@/lib/random-id'
import { useTheme } from '@/lib/theme'


declare const __BUILD_SHA__: string

const MAX_IMAGES = 3
const IN_APP_PATH = /^\/(?![\\/])[^\s\\\x00-\x1f]{0,299}$/

function device(dark: boolean): Record<string, unknown> {
  return {
    userAgent: navigator.userAgent,
    width: window.innerWidth,
    height: window.innerHeight,
    dark,
  }
}

type Failure = { error?: unknown; copy?: ErrorCopy }

export function FeedbackPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const me = useMe().data
  const agent = useAgent().data
  const dark = useTheme().resolved === 'dark'
  const rawFrom = typeof (location.state as { from?: unknown } | null)?.from === 'string' ? (location.state as { from: string }).from : ''
  const from = IN_APP_PATH.test(rawFrom) ? rawFrom : ''
  const [text, setText] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [previews, setPreviews] = useState<string[]>([])
  const [sending, setSending] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(null)
  const picker = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const urls = files.map((file) => URL.createObjectURL(file))
    setPreviews(urls)
    return () => urls.forEach((url) => URL.revokeObjectURL(url))
  }, [files])

  const add = (incoming: File[]): void => {
    const images = incoming.filter((file) => file.type.startsWith('image/'))
    if (images.length === 0) return
    setFiles((current) => [...current, ...images].slice(0, MAX_IMAGES))
  }

  const submit = async (): Promise<void> => {
    const body = text.trim()
    if (body === '' || !me || !agent) return
    setSending(true)
    setFailure(null)
    try {
      const uploaded = files.length > 0 ? await enqueueUploads(me.id, agent.mainChatId, randomId(), files) : []
      const failed = files.filter((_, index) => !uploaded[index])
      if (failed.length > 0) {
        setFailure({
          copy: {
            code: 'upload_failed',
            title: failed.length === files.length ? '图片没传上' : '有图片没传上',
            hint: '网好了点重试；不想等也可以去掉图片再提交。',
            detail: failed.map((file) => file.name).join('\n'),
          },
        })
        return
      }
      await api('/api/feedback', {
        method: 'POST',
        body: { text: body, images: uploaded, ...(from ? { page: from } : {}), appVersion: typeof __BUILD_SHA__ === 'string' ? __BUILD_SHA__ : 'dev', device: device(dark) },
      })
      toast('收到了')
      navigate(from || '/me', { replace: true })
    } catch (error) {
      setFailure({ error })
    } finally {
      setSending(false)
    }
  }

  const ready = me !== undefined && agent !== undefined

  return (
    <RailShell>
      <div className="mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col">
        <PageHeader title="反馈" />
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 pt-4 pb-8">
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault()
              void submit()
            }}
            onPaste={(event) => {
              const pasted = [...event.clipboardData.files].filter((file) => file.type.startsWith('image/'))
              if (pasted.length === 0) return
              event.preventDefault()
              add(pasted)
            }}
          >
            <textarea
              value={text}
              onChange={(event) => setText(event.target.value.slice(0, 4_000))}
              placeholder="想反馈什么？"
              rows={6}
              className="w-full resize-none rounded-xl border bg-card px-3 py-2.5 text-sm outline-none focus:border-ring/60"
            />
            <div className="flex flex-wrap items-center gap-2">
              {files.map((file, index) => (
                <span key={`${file.name}-${index}`} className="relative">
                  <img src={previews[index]} alt={file.name} className="size-16 rounded-lg border object-cover" />
                  <button
                    type="button"
                    aria-label={`移除 ${file.name}`}
                    className="absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-full bg-foreground text-xs text-background"
                    onClick={() => setFiles((current) => current.filter((_, at) => at !== index))}
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
              {files.length < MAX_IMAGES && (
                <button type="button" className="grid size-16 place-items-center rounded-lg border text-xs text-muted-foreground" onClick={() => picker.current?.click()}>
                  加图
                </button>
              )}
              <input ref={picker} type="file" accept="image/*" multiple hidden onChange={(event) => { add([...(event.target.files ?? [])]); event.target.value = '' }} />
            </div>
            <p className="text-xs text-muted-foreground">{from ? `会附上：${from}、设备、版本` : '会附上：设备、版本'}</p>
            <button type="submit" disabled={!ready || sending || text.trim() === ''} className="h-10 w-full rounded-xl bg-foreground text-sm font-medium text-background disabled:opacity-40">
              {sending ? '发送中…' : '提交'}
            </button>
            {failure && (
              <div className="rounded-xl border bg-card p-3">
                <ErrorState compact error={failure.error} copy={failure.copy} onRetry={() => void submit()} />
              </div>
            )}
          </form>
        </div>
      </div>
    </RailShell>
  )
}
