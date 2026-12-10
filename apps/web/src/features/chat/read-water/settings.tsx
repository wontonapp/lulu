import { useQueryClient } from '@tanstack/react-query'

import { Switch } from '@/components/ui/switch'
import { meKey, useMe } from '@/features/auth/session'
import { useSaveProfile } from '@/features/settings/data'

/** Whether the reader turned unread water on; off for everyone until they do. */
export function useWaterEnabled(): boolean {
  return useMe().data?.experiments?.['read-water'] === true
}

/** The settings switch, rendered in place like any other settings row. */
export function WaterSetting() {
  const me = useMe()
  const save = useSaveProfile()
  const client = useQueryClient()
  const on = me.data?.experiments?.['read-water'] === true
  const toggle = (value: boolean): void => {
    save.mutate(
      { experiments: { 'read-water': value } },
      {
        // The switch and every chat read the me query; keep it in step at once.
        onSuccess: (data) => client.setQueryData(meKey, (old) => (old ? { ...old, experiments: data.profile.experiments } : old)),
      },
    )
  }
  return (
    <div className="flex min-h-12 items-center gap-3 px-3 text-sm">
      <span className="flex-1">未读水</span>
      <Switch checked={on} onCheckedChange={toggle} disabled={!me.data} aria-label="未读水" />
    </div>
  )
}
