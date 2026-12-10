import { useIsMobile } from '@/hooks/use-media'

import { LULU_SPEC, LuluShell } from './lulu-shell'
import { PersonaPane } from './persona-page'
import { SectionList } from './section-shell'

/** The list of everything about the lulu; beside it a wide screen opens the first section. */
export function LuluPage() {
  const mobile = useIsMobile()
  return <LuluShell>{mobile ? <SectionList spec={LULU_SPEC} /> : <PersonaPane />}</LuluShell>
}
