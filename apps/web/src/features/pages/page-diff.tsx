import { useEffect, useState } from 'react'

import { ErrorState } from '@/components/error-state'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { usePageDiff } from './data'

const STATUS: Record<string, string> = { added: '新增', removed: '删除', binary: '二进制不同' }

export function PageDiff({ pageId, versions, base }: { pageId: string; versions: number[]; base: number }) {
  const [from, setFrom] = useState<number | null>(versions.at(1) ?? versions.at(0) ?? null)
  const [to, setTo] = useState<number | null>(base)
  const diff = usePageDiff(pageId, from, to)
  const versionsKey = versions.join(',')

  // Only a different version list resets the pair, not an equal array.
  useEffect(() => {
    setFrom(versions.at(1) ?? versions.at(0) ?? null)
    setTo(base)
  }, [base, versionsKey]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="min-w-0 space-y-3">
      <div className="flex items-center gap-2 text-sm">
        <Select value={from === null ? undefined : String(from)} onValueChange={(value) => setFrom(Number(value))}>
          <SelectTrigger className="w-28" aria-label="旧版本">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {versions.map((version) => (
              <SelectItem key={version} value={String(version)}>
                第 {version} 版
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="text-muted-foreground">→</span>
        <Select value={to === null ? undefined : String(to)} onValueChange={(value) => setTo(Number(value))}>
          <SelectTrigger className="w-28" aria-label="新版本">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {versions.map((version) => (
              <SelectItem key={version} value={String(version)}>
                第 {version} 版
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="rounded-lg border">
        {versions.length < 2 ? (
          <p className="p-6 text-center text-sm text-muted-foreground">只有一个版本</p>
        ) : from === to ? (
          <p className="p-6 text-center text-sm text-muted-foreground">选两个不同的版本</p>
        ) : diff.isPending ? (
          <Skeleton className="h-40" />
        ) : diff.isError ? (
          <ErrorState error={diff.error} onRetry={() => void diff.refetch()} />
        ) : diff.data.files.length === 0 ? (
          <p className="p-6 text-center text-sm text-muted-foreground">两版一样</p>
        ) : (
          diff.data.files.map((file) => (
            <section key={file.path} className="border-b last:border-0">
              <header className="flex items-center gap-2 bg-muted/40 px-3 py-1.5 font-mono text-xs">
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{file.path}</span>
                {file.status !== 'changed' && <span className="text-muted-foreground">{STATUS[file.status]}</span>}
              </header>
              {file.lines && (
                <div className="py-1 font-mono text-xs leading-5" data-diff-lines>
                  {file.lines.map((line, index) => (
                    // The sign keeps its own column, so a long line that folds stays clear of it and the row's colour covers every fold.
                    <div key={index} data-line={line.type} className={cn('grid grid-cols-[1.75rem_minmax(0,1fr)] pr-3', line.type === '+' ? 'bg-ok/10 text-ok' : line.type === '-' ? 'bg-destructive/10 text-destructive' : '')}>
                      <span className="pl-3 select-none">{line.type}</span>
                      <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{line.text}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          ))
        )}
      </div>
    </div>
  )
}
