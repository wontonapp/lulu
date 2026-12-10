import { AboutMe } from '@/features/settings/settings-sections'
import { Models } from '@/features/settings/models-panel'
import { UsageLimits } from '@/features/settings/usage-limits'

import { LuluShell } from './lulu-shell'

export function LuluProfilePage() {
  return <LuluShell title="关于我" active="/settings/profile"><AboutMe /></LuluShell>
}

export function LuluQuotaPage() {
  return <LuluShell title="用量" active="/settings/quota"><UsageLimits /></LuluShell>
}

export function LuluModelsPage() {
  return <LuluShell title="模型" active="/settings/models"><Models /></LuluShell>
}
