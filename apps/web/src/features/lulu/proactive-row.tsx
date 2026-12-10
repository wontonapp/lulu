import { toast } from 'sonner'

import { EyeLine } from '@/components/icons'
import { Switch } from '@/components/ui/switch'
import { useAgentHeartbeat, useUpdateAgentHeartbeat } from '@/features/agents/data'
import { describeError } from '@/lib/errors'

import { ROW } from './section-shell'

const LABEL = '主动来看看'

/** The one switch on the lulu page: it saves as soon as it is flipped, and goes back if the save does not go through. */
export function ProactiveRow() {
  const heartbeat = useAgentHeartbeat()
  const save = useUpdateAgentHeartbeat()
  // While the save is out the switch already shows the new side; if it fails
  // the stored value is still the old one and the switch is back where it was.
  const checked = save.isPending ? save.variables?.enabled === true : heartbeat.data?.enabled === true
  const flip = (enabled: boolean): void => {
    save.mutate({ enabled }, {
      onError: (failure) => {
        const copy = describeError(failure)
        toast.error(copy.title, { description: copy.hint })
      },
    })
  }
  return (
    <div className={ROW}>
      <EyeLine className="size-6 shrink-0" />
      <span className="flex-1">{LABEL}</span>
      {heartbeat.isError ? (
        <button type="button" className="text-xs text-info hover:underline" onClick={() => void heartbeat.refetch()}>没读到，重试</button>
      ) : (
        <Switch checked={checked} disabled={heartbeat.data === undefined || save.isPending} onCheckedChange={flip} aria-label={LABEL} />
      )}
    </div>
  )
}
