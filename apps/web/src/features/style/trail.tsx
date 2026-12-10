import { Badge } from '@/components/ui/badge'

import { useSpeechStyle } from './data'

/** The current style on its row of the lulu page; nothing while there is none. */
export function StyleTrail() {
  const style = useSpeechStyle().data
  if (!style) return null
  if (style.status === 'extracting') return <Badge variant="secondary" className="shrink-0 text-seal" data-style-status="extracting">提炼中</Badge>
  if (style.status === 'failed') return <Badge variant="destructive" className="shrink-0" data-style-status="failed">出错了</Badge>
  return <span className="min-w-0 max-w-32 truncate text-xs text-muted-foreground" data-style-status="ready">{style.name}</span>
}
