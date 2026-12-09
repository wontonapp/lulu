import { useParams } from 'react-router'

import { useBack } from '@/lib/back'

import { RailShell } from '@/features/agents/rail-shell'

import { PagePanel } from './page-panel'

export function PageDetailPage() {
  const { id = '' } = useParams()
  const back = useBack()
  return (
    <RailShell>
      <PagePanel pageId={id} manage inline onClose={back} />
    </RailShell>
  )
}
