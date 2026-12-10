import { Paperclip, X } from '@/components/icons'
import { useRef } from 'react'

import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'

import { FileTiles } from './attachment-tile'

/** The file a template asks for, picked on its own row. */
export function TemplateSlot({ title, files, onFiles }: { title: string; files: File[]; onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed px-3 py-2 text-muted-foreground">
      <Paperclip className="size-3.5" />
      <span>这个模板需要：{title}</span>
      <input
        ref={input}
        type="file"
        hidden
        aria-label={`选择${title}`}
        onChange={(event) => {
          const picked = Array.from(event.target.files ?? [])
          if (picked.length) onFiles(picked)
          event.target.value = ''
        }}
      />
      <Button variant="outline" size="sm" className="h-7" onClick={() => input.current?.click()}>
        选择文件
      </Button>
      {files.length > 0 && (
        <div className="flex w-full min-w-0 flex-col">
          <FileTiles files={files} onRemove={(index) => onFiles(files.filter((_, i) => i !== index))} />
        </div>
      )}
    </div>
  )
}

/** Preview elements picked for the next message. */
export function PickChips({ picks }: { picks: { key: string; label: string; onRemove: () => void }[] }) {
  if (picks.length === 0) return null
  return (
    <div className="flex flex-wrap gap-1.5">
      {picks.map((pick) => (
        <span key={pick.key} className="inline-flex max-w-full items-center gap-1 rounded-md border border-info/30 bg-info/8 py-0.5 pr-1 pl-2 text-[11px] text-info">
          <span className="truncate">{pick.label}</span>
          <button type="button" className="shrink-0 rounded p-0.5 hover:bg-background" onClick={pick.onRemove} aria-label={`移除 ${pick.label}`}>
            <X className="size-3" />
          </button>
        </span>
      ))}
    </div>
  )
}

export function SendProgress({ progress }: { progress: { done: number; total: number; name: string } | null | undefined }) {
  return (
    <div className="flex items-center gap-2 text-muted-foreground">
      <Spinner className="size-3" />
      {progress ? `正在传第 ${progress.done + 1}/${progress.total} 个：${progress.name}` : '正在发送…'}
    </div>
  )
}
