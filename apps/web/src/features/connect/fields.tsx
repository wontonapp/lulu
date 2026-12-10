import { TriangleAlert } from '@/components/icons'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

import type { ConnectTool } from './data'
import type { CatalogField } from '@/lib/types'

export function FieldInput({ field, value, onChange }: { field: CatalogField; value: string; onChange: (value: string) => void }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={`field-${field.key}`}>{field.label}</Label>
      <Input
        id={`field-${field.key}`}
        type={field.secret ? 'password' : 'text'}
        value={value}
        placeholder={field.placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
      {field.hint && <p className="text-xs text-muted-foreground">{field.hint}</p>}
    </div>
  )
}

/** One line per upstream tool: a name and what it does, writes marked. */
export function Tools({ tools, original }: { tools: ConnectTool[]; original: boolean }) {
  if (tools.length === 0) return null
  return (
    <div className="divide-y overflow-hidden rounded-xl border">
      {tools.map((tool) => (
        <div key={tool.name} className="flex gap-3 px-3 py-2.5">
          <div className="min-w-0 flex-1">
            <p className="truncate font-mono text-xs text-muted-foreground">{tool.name}</p>
            <p className="mt-0.5 text-sm">{original ? tool.description : tool.descriptionZh || tool.description}</p>
          </div>
          {tool.write && <span className="shrink-0 self-start rounded border px-1.5 py-0.5 text-[11px] text-muted-foreground">会改数据</span>}
        </div>
      ))}
    </div>
  )
}

export function Writes({ count }: { count: number }) {
  if (count === 0) return <p className="text-sm">都是只读工具，不改你的东西。</p>
  return (
    <p className="flex items-start gap-1.5 text-sm">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      有 {count} 个工具会真的改数据。
    </p>
  )
}
