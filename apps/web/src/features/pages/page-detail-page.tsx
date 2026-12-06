import { useNavigate, useParams } from 'react-router'

import { RailShell } from '@/features/agents/rail-shell'

import { PagePanel } from './page-panel'

export function PageDetailPage() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  return (
    <RailShell active="me">
      <PagePanel pageId={id} manage inline onClose={() => navigate('/pages')} />
    </RailShell>
  )
}
