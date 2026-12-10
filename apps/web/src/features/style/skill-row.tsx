import { toast } from 'sonner'

import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { describeError } from '@/lib/errors'

import { useClearSpeechStyle, useRefreshSpeechStyle, useSetSpeechStyle, useSpeechStyle } from './data'
import { StyleFailure } from './failure'

const LABEL = '当说话风格'

function fail(failure: unknown): void {
  const copy = describeError(failure)
  toast.error(copy.title, { description: copy.hint })
}

/** One switch on an installed skill's page: this skill is how the lulu talks. */
export function SpeechStyleRow({ skillId, enabled }: { skillId: string; enabled: boolean }) {
  const style = useSpeechStyle()
  const set = useSetSpeechStyle()
  const clear = useClearSpeechStyle()
  const retry = useRefreshSpeechStyle()
  const mine = style.data?.skillId === skillId ? style.data : null
  const busy = set.isPending || clear.isPending || retry.isPending
  const checked = set.isPending ? true : clear.isPending ? false : mine !== null
  const flip = (on: boolean): void => {
    if (on) set.mutate(skillId, { onError: fail })
    else clear.mutate(undefined, { onError: fail })
  }
  return (
    <div className="space-y-2">
      <div className="flex min-h-8 items-center gap-3">
        <span className="flex-1 text-sm">{LABEL}</span>
        <Switch checked={checked} disabled={!enabled || busy || style.data === undefined} data-style-switch onCheckedChange={flip} aria-label={LABEL} />
      </div>
      {mine?.status === 'extracting' && <p className="flex items-center gap-1.5 text-xs text-seal" data-style-status="extracting"><Spinner /> 正在提炼</p>}
      {mine?.status === 'failed' && <StyleFailure style={mine} busy={busy} onRetry={() => retry.mutate(undefined, { onError: fail })} />}
    </div>
  )
}
