import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { toast } from 'sonner'

import { Check, FlagRow, X } from '@/components/icons'
import { ErrorDetails } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Tag } from '@/features/pets/ui'
import { formatDuration, formatTime } from '@/lib/format'

import { useBuild, useReport, useSubmission } from './data'
import { SUBMISSION_STATUS, checkLabel, cobuildError } from './labels'
import { Portrait, Section, Shell } from './parts'
import type { Submission } from './types'

function ReportButton({ buildId, submission }: { buildId: string; submission: Submission }) {
  const report = useReport(buildId, submission.id)
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState('')
  const send = (): void => {
    report.mutate(note.trim(), {
      onSuccess: (done) => {
        setOpen(false)
        setNote('')
        toast.success(done.rolledBack ? '收到了，这份改动先撤下来再查' : '收到了，会有人来查')
      },
      onError: (error) => toast.error(cobuildError(error).title, { description: cobuildError(error).hint }),
    })
  }
  return (
    <>
      <Button data-report size="sm" variant="outline" onClick={() => setOpen(true)}><FlagRow /> 举报</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>举报这份提交</DialogTitle>
            <DialogDescription>已经上线的会先撤下来再查。</DialogDescription>
          </DialogHeader>
          <Input aria-label="哪里有问题" placeholder="哪里有问题（可不填）" value={note} maxLength={200} onChange={(event) => setNote(event.target.value)} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>取消</Button>
            <Button data-confirm variant="destructive" disabled={report.isPending} onClick={send}>{report.isPending && <Spinner />} 举报</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

function Body({ buildId, submission, diff }: { buildId: string; submission: Submission; diff: string }) {
  const build = useBuild(buildId)
  const card = build.data?.cards.find((one) => one.id === submission.cardId)
  const state = SUBMISSION_STATUS[submission.status]
  return (
    <>
      <div className="flex items-center gap-3">
        <Portrait src={submission.pet} name={submission.author} className="size-9" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{submission.author}</span>
          <span className="block text-xs text-muted-foreground">{formatTime(submission.createdAt)} · {submission.changedFiles} 个文件 · {submission.changedLines} 行</span>
        </span>
        <Tag tone={state.tone}>{submission.status === 'checking' && <Spinner className="size-3" />}{state.text}</Tag>
      </div>
      {card && <Link to={`/cobuild/${buildId}/cards/${card.id}`} className="block text-sm break-words underline-offset-2 hover:underline">{card.title}</Link>}
      {submission.description !== '' && <p className="text-sm whitespace-pre-wrap break-words">{submission.description}</p>}
      {submission.checks.length > 0 && (
        <Section title="检查">
          <ul className="divide-y rounded-xl border bg-card">
            {submission.checks.map((check) => (
              <li key={check.step} data-check={check.status} className="space-y-1 px-3 py-2">
                <div className="flex items-center gap-2 text-sm">
                  {check.status === 'pass' ? <Check aria-label="通过" className="size-4 shrink-0 text-ok" /> : <X aria-label="没过" className="size-4 shrink-0 text-destructive" />}
                  <span className="flex-1">{checkLabel(check)}</span>
                  <span className="text-xs tabular-nums text-muted-foreground">{formatDuration(check.ms)}</span>
                </div>
                {check.status === 'fail' && check.detail && <ErrorDetails detail={check.detail} />}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {diff !== '' && (
        <Section title="改动">
          <pre className="scrollbar-thin max-h-[60vh] overflow-y-auto rounded-xl bg-muted p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all">{diff}</pre>
        </Section>
      )}
      {build.data?.build.status === 'live' && <ReportButton buildId={buildId} submission={submission} />}
    </>
  )
}

export function CobuildSubmissionPage() {
  const { id = '', submissionId = '' } = useParams()
  const found = useSubmission(submissionId)
  return (
    <Shell title="提交" state={found} onRetry={() => void found.refetch()}>
      {() => <Body buildId={id} submission={found.data!.submission} diff={found.data!.diff} />}
    </Shell>
  )
}
