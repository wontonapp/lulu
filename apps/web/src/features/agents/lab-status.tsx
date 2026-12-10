import { useLayoutEffect, useMemo, useRef, useState } from 'react'

import {
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  CircleAlert,
  CircleDashed,
  ExternalLink,
  FileImage,
  FileText,
  Globe,
  History,
  ListChecks,
  ListTodo,
  MessageCircleQuestion,
  Pencil,
  Plug,
  RotateCw,
  Search,
  Send,
  Sparkles,
  Square,
  SquareTerminal,
  Wrench,
  X,
  type IconComponent,
} from '@/components/icons'
import { useIsMobile } from '@/hooks/use-media'
import { cn } from '@/lib/utils'
import { EARLIER, ELAPSED, SCENES, STEPS, TOTAL, type Kind, type Scene, type Step, type Tone } from './lab-status-data'

/**
 * R75 静态样子：状态条、时间线和各类细节的样例。只在 /_lab 用，
 * 数据都是假的；场景由 ?scene= 选，方便截图。
 */

const ICONS: Record<Kind, IconComponent> = {
  search: Search,
  browse: Globe,
  'file-read': FileText,
  'file-write': Pencil,
  code: SquareTerminal,
  image: FileImage,
  connector: Plug,
  skill: BookOpen,
  subtask: ListTodo,
  ask: MessageCircleQuestion,
  plan: ListChecks,
  other: Wrench,
}

const TONE_ICONS: Record<Tone, IconComponent | null> = {
  run: null,
  done: Check,
  fail: CircleAlert,
  wait: MessageCircleQuestion,
  stop: Square,
  unknown: CircleDashed,
}

function statusTone(step: Step): Tone {
  if (step.status === 'running') return 'run'
  if (step.status === 'failed') return 'fail'
  if (step.status === 'waiting') return 'wait'
  if (step.status === 'stopped') return 'stop'
  if (step.status === 'unknown') return 'unknown'
  return 'done'
}

/** One mapping for the strip and the panel head, so both always agree. */
function figure(tone: Tone, kind?: Kind): IconComponent {
  if (tone === 'run') return kind ? ICONS[kind] : Sparkles
  if (tone === 'wait' && kind) return ICONS[kind]
  return TONE_ICONS[tone] ?? Check
}

/** The status mark: a pulsing dot while running, otherwise its meaning icon. */
function StatusMark({ tone }: { tone: Tone }) {
  if (tone === 'run') return <span aria-hidden className="size-2 shrink-0 animate-pulse rounded-full bg-seal" />
  const Icon = TONE_ICONS[tone]
  if (!Icon) return null
  return (
    <Icon
      className={cn(
        'size-4 shrink-0',
        tone === 'fail' && 'text-destructive',
        tone === 'done' && 'text-muted-foreground',
        tone === 'wait' && 'text-foreground',
        tone === 'unknown' && 'text-muted-foreground',
      )}
    />
  )
}

/** Details keep only what the meaning needs; never raw arguments. */
function Detail({ step }: { step: Step }) {
  if (step.kind === 'search' && step.hits) {
    return (
      <div className="px-3 pb-2.5 pl-8">
        <ul className="space-y-1">
          {step.hits.map((hit) => (
            <li key={hit.url}>
              <a
                href={hit.url}
                target="_blank"
                rel="noreferrer"
                className="group flex items-start gap-2 rounded-md px-1.5 py-1.5 hover:bg-muted"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs text-foreground">{hit.title}</span>
                  <span className="block text-[11px] text-muted-foreground">{hit.site}</span>
                </span>
                <ExternalLink className="mt-0.5 size-3.5 shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100" />
              </a>
            </li>
          ))}
        </ul>
      </div>
    )
  }
  if (step.kind === 'browse' && step.page) {
    return (
      <div className="pb-2.5 pl-8 pr-3">
        <a
          href={step.page.url}
          target="_blank"
          rel="noreferrer"
          className="flex items-center gap-2 rounded-md border bg-card px-2.5 py-2 hover:border-ring/60"
        >
          <Globe className="size-5 shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs">{step.page.title}</span>
            <span className="block text-[11px] text-muted-foreground">{step.page.site}</span>
          </span>
          <ArrowUpRight className="size-4 shrink-0 text-muted-foreground" />
        </a>
      </div>
    )
  }
  if ((step.kind === 'file-read' || step.kind === 'file-write') && step.file) {
    return (
      <div className="pb-2.5 pl-8 pr-3">
        <button type="button" className="flex w-full items-center gap-2 rounded-md border bg-card px-2.5 py-2 text-left hover:border-ring/60">
          <FileText className="size-5 shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs">{step.file.name}</span>
            <span className="block text-[11px] text-muted-foreground">{step.file.size} · 在预览里打开</span>
          </span>
          <ArrowUpRight className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </div>
    )
  }
  if (step.kind === 'code') {
    return (
      <div className="space-y-2 pb-2.5 pl-8 pr-3">
        {step.note && <p className="text-xs text-muted-foreground">{step.note}</p>}
        <details open={true} className="text-xs">
          <summary className="flex min-h-10 cursor-pointer items-center text-muted-foreground">输出</summary>
          <pre className="scrollbar-thin mt-1 max-h-44 overflow-auto rounded-md bg-muted/70 p-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">{step.output}</pre>
        </details>
        {(step.status === 'failed' || step.errorCode) && (
          <details className="text-[11px] text-muted-foreground">
            <summary className="flex min-h-10 cursor-pointer items-center">详情</summary>
            <p className="mt-1">
              {step.errorCode} · 耗时 {step.seconds} 秒 · 退出码 1
            </p>
          </details>
        )}
      </div>
    )
  }
  if (step.kind === 'image') {
    return (
      <div className="flex items-center gap-2.5 pb-2.5 pl-8 pr-3">
        <img src="/lab-art.svg" alt="" className="size-20 rounded-md border object-cover" />
        <span className="min-w-0 flex-1 text-[11px] text-muted-foreground">{step.prompt}</span>
      </div>
    )
  }
  if ((step.kind === 'connector' || step.kind === 'skill') && step.connector) {
    return (
      <div className="pb-2.5 pl-8 pr-3 text-xs">
        <p className="text-muted-foreground">{step.connector.result}</p>
      </div>
    )
  }
  if (step.kind === 'subtask' && step.task) {
    return (
      <div className="pb-2.5 pl-8 pr-3">
        <a href={`/t/${step.task.id}`} className="flex items-center gap-2 rounded-md border bg-card px-2.5 py-2 hover:border-ring/60">
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs">{step.task.title}</span>
            <span className="mt-1 block h-1 overflow-hidden rounded-full bg-muted">
              <span className="block h-full rounded-full bg-seal" style={{ width: `${step.task.progress}%` }} />
            </span>
          </span>
          <span className="text-[11px] text-muted-foreground">{step.task.progress}%</span>
          <ArrowUpRight className="size-4 shrink-0 text-muted-foreground" />
        </a>
      </div>
    )
  }
  if (step.kind === 'ask' && step.question) {
    return (
      <div className="space-y-2 pb-2.5 pl-8 pr-3">
        <p className="text-xs leading-relaxed">{step.question}</p>
        {step.answer ? (
          <p className="text-xs text-muted-foreground">回答：{step.answer}</p>
        ) : (
          <>
            <div className="flex flex-col gap-1.5 md:flex-row md:flex-wrap">
              {step.options?.map((option) => (
                <button key={option} type="button" className="flex min-h-10 items-center rounded-lg border bg-card px-3 text-left text-xs hover:bg-accent md:min-h-0 md:w-auto md:rounded-full md:px-2.5 md:py-1">
                  {option}
                </button>
              ))}
            </div>
            <div className="flex gap-1.5">
              <div className="flex h-10 flex-1 items-center rounded-lg border bg-card px-2.5 text-xs text-muted-foreground">或者自己写…</div>
              <button type="button" className="grid size-10 shrink-0 place-items-center rounded-lg border bg-card text-muted-foreground hover:bg-accent" aria-label="发送回答">
                <Send className="size-4" />
              </button>
            </div>
          </>
        )}
      </div>
    )
  }
  if (step.note) {
    return <p className="pb-2.5 pl-8 pr-3 text-xs text-muted-foreground">{step.note}</p>
  }
  return null
}

function Row({ step, open, onToggle, readOnly }: { step: Step; open: boolean; onToggle: () => void; readOnly?: boolean }) {
  const Icon = ICONS[step.kind]
  const tone = statusTone(step)
  const hasDetail = Boolean(step.hits || step.page || step.file || step.output || step.prompt || step.connector || step.task || step.question || step.note)
  return (
    <li className={cn('border-l-2', tone === 'fail' ? 'border-destructive/50' : 'border-transparent')}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className={cn(
          'flex min-h-10 w-full items-center gap-2 px-3 py-2.5 text-left text-[13px] transition-colors md:py-1.5',
          tone === 'fail' ? 'text-destructive' : tone === 'unknown' || tone === 'stop' ? 'text-muted-foreground' : 'text-foreground',
          tone === 'run' && 'bg-seal-soft/50',
          open && 'bg-muted/60',
        )}
      >
        <Icon className={cn('size-4 shrink-0', tone === 'run' && 'text-seal')} />
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <span className="min-w-0 truncate">{step.title}</span>
          {step.target && (
            <span className="max-w-[45%] shrink-0 truncate rounded-full border px-1.5 text-[11px] leading-5 text-muted-foreground">
              {step.target}
            </span>
          )}
        </span>
        <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
          {tone === 'unknown' ? '' : step.seconds !== undefined ? `${step.seconds} 秒` : ''}
        </span>
        <StatusMark tone={tone} />
        {hasDetail && <ChevronDown className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} />}
      </button>
      {step.error && <p className="pb-1.5 pl-8 pr-3 text-xs text-destructive">{step.error}</p>}
      {step.status === 'unknown' && <p className="pb-1.5 pl-8 pr-3 text-xs text-muted-foreground">不知道做完没有</p>}
      {step.status === 'failed' && !readOnly && (
        <div className="pb-2 pl-8 pr-3">
          <button type="button" className="inline-flex h-9 items-center gap-1 rounded-full border border-destructive/25 bg-card px-2.5 text-[11px] text-foreground hover:bg-accent md:h-6">
            <RotateCw className="size-3" /> 重试
          </button>
        </div>
      )}
      {open && hasDetail && <Detail step={step} />}

    </li>
  )
}

/** The tiny per-reply door into this round's process; collapsed by default. */
function ReplyEntry({
  round,
  open,
  onToggle,
}: {
  round: { id: string; duration: string; failed?: boolean; stopped?: boolean; steps: Step[] }
  open: boolean
  onToggle: () => void
}) {
  const [openStep, setOpenStep] = useState<string | null>(null)
  return (
    <div data-entry={round.id} className="my-1 max-w-full">
      <button
        type="button"
        data-process-entry
        aria-expanded={open}
        onClick={onToggle}
        className="flex min-h-10 items-center gap-1.5 rounded-md pr-1.5 text-[11px] text-muted-foreground hover:text-foreground"
      >
        <History className="size-3.5 shrink-0" />
        <span>
          {round.steps.length} 步 · {round.duration}
          {round.failed ? <span className="text-destructive"> · 没做成</span> : ''}
          {round.stopped ? ' · 已停' : ''}
        </span>
        <ChevronDown className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="mt-1 rounded-lg border bg-card/70 py-1 [overflow-anchor:none]" data-inline-process>
          <ol>
            {round.steps.map((step) => (
              <Row
                key={step.id}
                step={step}
                open={openStep === step.id}
                readOnly
                onToggle={() => setOpenStep(openStep === step.id ? null : step.id)}
              />
            ))}
          </ol>
        </div>
      )}
    </div>
  )
}

function Strip({ tone, kind, text, elapsed, onClick }: { tone: Tone; kind?: Kind; text: string; elapsed: string | null; onClick?: () => void }) {
  const Icon = figure(tone, kind)
  return (
    <button
      type="button"
      onClick={onClick}
      data-status-bar
      className={cn('flex min-h-10 max-w-full min-w-0 items-center gap-1.5 rounded-full py-1 pr-2 pl-1.5 text-left text-xs hover:bg-accent', tone === 'fail' ? 'text-destructive' : tone === 'run' ? 'text-foreground' : 'text-muted-foreground')}
    >
      <Icon className={cn('size-4 shrink-0', tone === 'run' && 'text-seal')} />
      <span className="min-w-0 flex-1 truncate">{text}</span>
      {elapsed && tone !== 'done' && <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{elapsed}</span>}
      {tone === 'run' && <span aria-hidden className="size-1.5 shrink-0 animate-breathe rounded-full bg-seal" />}
      <ChevronDown className="size-4 shrink-0" />
    </button>
  )
}

function Panel({
  rows,
  elapsed,
  open,
  setOpen,
  tasks,
  done,
  live,
  stopped,
  stopping,
  mobile,
  onClose,
}: {
  rows: Step[]
  elapsed: string
  open: string | null
  setOpen: (id: string | null) => void
  tasks: NonNullable<Scene['tasks']>
  done: boolean
  live: boolean
  stopped: boolean
  stopping: boolean
  mobile: boolean
  onClose?: () => void
}) {
  const tail = rows[rows.length - 1]
  const current = [...rows].reverse().find((step) => ['running', 'waiting', 'unknown'].includes(step.status))
  const head = current?.status ?? tail?.status ?? 'done'
  const quiet = live && !current
  const tone = stopped ? 'stop' : done ? (head === 'failed' ? 'fail' : 'done') : current ? statusTone(current) : 'run'
  const HeadIcon = stopped ? Square : figure(tone, current?.kind)
  const running = (!done && !stopped && head !== 'unknown') || tasks.some((task) => task.status === 'running')
  return (
    <div
      data-status-panel
      className={cn(
        'z-30 flex flex-col border bg-popover shadow-lg',
        mobile ? 'fixed inset-x-0 bottom-0 max-h-[78dvh] rounded-t-2xl border-t pb-[env(safe-area-inset-bottom)]' : 'mt-1 w-90 max-w-full rounded-xl',
      )}
    >
      <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
        <HeadIcon
          className={cn(
            'size-4.5 shrink-0',
            tone === 'run' && 'text-seal',
            tone === 'fail' && 'text-destructive',
            (tone === 'done' || tone === 'unknown' || tone === 'stop') && 'text-muted-foreground',
          )}
        />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">
          {stopped ? '已停' : done ? (head === 'failed' ? '这轮没做成' : `用了 ${elapsed}`) : head === 'unknown' ? '状态不确定' : quiet ? (head === 'failed' ? '没成，在想下一步' : '在想下一步') : current ? current.title : '空闲'}
        </span>
        <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{stopped || done ? `共 ${rows.length} 步` : `第 ${rows.length} 步`}</span>
        {!done && <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{elapsed}</span>}
        <button type="button" className="grid size-8 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted" onClick={onClose} aria-label="关闭状态">
          <X className="size-4" />
        </button>
      </div>
      <div data-status-scroll className="scrollbar-thin min-h-0 flex-1 overflow-y-auto py-1">
        <ol>
          {rows.map((step) => (
            <Row
              key={step.id}
              step={step}
              open={open === step.id}
              onToggle={() => setOpen(open === step.id ? null : step.id)}
            />
          ))}
        </ol>
        {tasks.length > 0 && (
          <div className="mt-2 space-y-1 border-t px-3 pt-2">
            <div className="flex items-center gap-2">
              <p className="flex-1 text-[11px] font-medium text-muted-foreground">任务</p>
              {tasks.some((task) => task.status !== 'done') && (
                <button type="button" className="flex h-9 items-center rounded-full border bg-card px-2.5 text-[11px] hover:bg-accent">全部停下</button>
              )}
            </div>
            {tasks.map((task) => (
              <div key={task.id} className="flex items-center gap-2 rounded-md border px-2 py-1.5">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs">{task.title}</span>
                  {task.status === 'queued' ? (
                    <span className="block text-[11px] text-muted-foreground">排队第 2 位</span>
                  ) : (
                    <span className="mt-1 block h-1 overflow-hidden rounded-full bg-muted">
                      <span className={cn('block h-full rounded-full', task.progress >= 100 ? 'bg-muted-foreground' : 'bg-seal')} style={{ width: `${task.progress}%` }} />
                    </span>
                  )}
                </span>
                {task.status !== 'done' && (
                  <button type="button" className="grid size-10 place-items-center rounded text-muted-foreground hover:bg-muted md:size-6" aria-label={`停止 ${task.title}`}>
                    <Square className="size-3 fill-current" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
      {running && (
        <div className={cn('shrink-0 border-t p-2', mobile && 'pb-2')}>
          <button type="button" disabled={stopping} className="flex h-8 w-full items-center justify-center gap-1.5 rounded-md border bg-card text-xs hover:bg-accent disabled:text-muted-foreground">
            <Square className="size-3 fill-current" /> {stopping ? '正在停…' : '停止这一轮'}
          </button>
        </div>
      )}
      {mobile && <div className="h-2 shrink-0" />}
    </div>
  )
}

export function LabStatusScene() {
  const mobile = useIsMobile()
  const scene = useMemo(() => {
    const key = new URLSearchParams(window.location.search).get('scene') ?? 'search'
    return { key, ...(SCENES[key] ?? SCENES.search!) }
  }, [])
  const steps = useMemo(
    () => STEPS.slice(0, scene.rows || STEPS.length).map((step) => ({ ...step, ...scene.patch?.[step.id], ...(scene.answered && step.id === 's10' ? { answer: scene.answered } : {}) })),
    [scene],
  )
  const [open, setOpen] = useState<string | null>(scene.open ?? null)
  const [panel, setPanel] = useState(scene.panel)
  const [entryOpen, setEntryOpen] = useState<string | null>(scene.entryOpen ?? null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const anchor = useRef<{ el: HTMLElement; top: number } | null>(null)
  const toggleEntry = (id: string): void => {
    const scroll = scrollRef.current
    if (scroll) {
      const top = scroll.getBoundingClientRect().top
      const visible = [...scroll.querySelectorAll<HTMLElement>('[data-message]')].find((el) => el.getBoundingClientRect().bottom > top)
      if (visible) anchor.current = { el: visible, top: visible.getBoundingClientRect().top }
    }
    setEntryOpen(entryOpen === id ? null : id)
  }
  useLayoutEffect(() => {
    const saved = anchor.current
    if (!saved) return
    anchor.current = null
    if (scrollRef.current) scrollRef.current.scrollTop += saved.el.getBoundingClientRect().top - saved.top
  }, [entryOpen])
  const tail = steps[steps.length - 1]
  const live = !scene.done && !scene.stopped
  const tone: Tone = scene.stopped ? 'stop' : scene.done ? 'done' : tail ? statusTone(tail) : 'done'
  const quiet = live && (tone === 'done' || tone === 'fail')
  const stripText = scene.strip?.text
    ?? (scene.stopped
      ? '已停止 · 1 分 12 秒'
      : scene.done
        ? '这轮做完了'
        : quiet
          ? tail?.status === 'failed' ? '没成，在想下一步' : '在想下一步'
          : tone === 'run'
            ? tail!.title
            : tone === 'wait'
              ? '在等你回答'
              : tone === 'fail'
                ? `没做成：${tail!.error ?? '出了点问题'}`
                : '不知道这一步做完没有')
  return (
    <div className="flex h-dvh flex-col bg-background" data-scene={scene.key}>
      <div className="mx-auto flex h-full w-full max-w-3xl flex-col px-3 md:px-6">
        <header className="flex shrink-0 items-start gap-2.5 pt-9 pb-3 md:pt-3">
          <img src="/icon.svg" alt="" className="size-10 rounded-full border" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium">咪咪</p>
            <div className="relative">
              <Strip tone={quiet ? 'run' : tone} kind={quiet ? undefined : tail?.kind} text={stripText} elapsed={scene.done || scene.stopped ? null : ELAPSED} onClick={() => setPanel((value) => !value)} />
              {panel && !mobile && (
                <div className="absolute top-full left-0 z-30">
                  <Panel
                    rows={steps}
                    elapsed={scene.done ? '1 分 52 秒' : scene.stopped ? '1 分 12 秒' : ELAPSED}
                    open={open}
                    setOpen={setOpen}
                    tasks={scene.tasks ?? []}
                    done={Boolean(scene.done)}
                    live={live}
                    stopped={Boolean(scene.stopped)}
                    stopping={Boolean(scene.stopping)}
                    mobile={false}
                    onClose={() => setPanel(false)}
                  />
                </div>
              )}
            </div>
          </div>
        </header>
        <div ref={scrollRef} data-scroll className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pt-4 [overflow-anchor:none]">
          {scene.history &&
            EARLIER.map((round) => (
              <div key={round.id} data-message={round.id} className="flex flex-col gap-2">
                <div className="flex flex-col items-end">
                  <p className="max-w-[85%] rounded-xl rounded-br-[4px] bg-[color-mix(in_oklch,var(--seal)_10%,var(--background))] px-3.5 py-2 text-sm leading-relaxed">{round.user}</p>
                </div>
                <div className="flex flex-col items-start">
                  <p className="max-w-[85%] text-sm leading-relaxed">{round.reply}</p>
                  <ReplyEntry round={round} open={entryOpen === round.id} onToggle={() => toggleEntry(round.id)} />
                </div>
              </div>
            ))}
          <div data-message="r3-user" className="flex flex-col items-end">
            <p className="max-w-[85%] rounded-xl rounded-br-[4px] bg-[color-mix(in_oklch,var(--seal)_10%,var(--background))] px-3.5 py-2 text-[0.94rem] leading-relaxed">
              帮我找明天下午带娃去的室内展馆，顺便做一张预算表
            </p>
          </div>
          <div data-message="r3-reply" className="flex flex-col items-start">
          {scene.done ? (
            <p className="max-w-[85%] text-sm leading-relaxed">
              科技馆和自然博物馆明天都开，科技馆 15:00 后排队少。预算表算好了，海报也做了，2 张票已经订上。
            </p>
          ) : scene.stopped ? (
            <p className="max-w-[85%] text-sm leading-relaxed text-muted-foreground">先找到两个展馆，表格还在算——</p>
          ) : (
            <p className="max-w-[85%] text-sm leading-relaxed text-muted-foreground">
              {tone === 'wait' ? '两家都还有票。' : tone === 'fail' ? '表格刚才没算成，我换个写法再试。' : '正在看几个市内场馆。'}
            </p>
          )}
          {(scene.done || scene.stopped) && (
            <ReplyEntry
              round={{ id: 'r3', duration: scene.stopped ? '1 分 12 秒' : '1 分 52 秒', stopped: scene.stopped, steps }}
              open={entryOpen === 'r3'}
              onToggle={() => toggleEntry('r3')}
            />
          )}
          </div>
          {mobile && panel && (
            <div className="flex-1" />
          )}
        </div>
        <div className="shrink-0 py-3">
          {scene.queue && (
            <div className="mb-2 flex items-center gap-2 text-xs">
              <span className="flex-1 text-muted-foreground">第 2 条排队中</span>
              <button type="button" className="flex h-10 items-center rounded-full border bg-card px-2.5">等这条完</button>
              <button type="button" className="flex h-10 items-center rounded-full bg-primary px-2.5 text-primary-foreground">插进去</button>
            </div>
          )}
          <div className="flex h-10 items-center rounded-2xl border bg-card px-3 text-sm text-muted-foreground">发消息…</div>
        </div>
      </div>
      {mobile && panel && (
        <Panel
          rows={steps}
          elapsed={scene.done ? '1 分 52 秒' : scene.stopped ? '1 分 12 秒' : ELAPSED}
          open={open}
          setOpen={setOpen}
          tasks={scene.tasks ?? []}
          done={Boolean(scene.done)}
          live={live}
          stopped={Boolean(scene.stopped)}
          stopping={Boolean(scene.stopping)}
          mobile
          onClose={() => setPanel(false)}
        />
      )}
    </div>
  )
}
