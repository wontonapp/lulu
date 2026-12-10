import { Navigate, useParams, useSearchParams } from 'react-router'

/** Old settings addresses keep working; every one lands on the connect hub. */
export function OldConnectorsPage() {
  return <Navigate to="/settings/connect" replace />
}

export function OldWechatPage() {
  const [params] = useSearchParams()
  const next = params.get('next')
  return <Navigate to={`/settings/connect/wechat${next ? `?next=${encodeURIComponent(next)}` : ''}`} replace />
}

export function OldConnectorInstallPage() {
  const [params] = useSearchParams()
  const next = params.get('next')
  const suffix = next ? `?next=${encodeURIComponent(next)}` : ''
  const catalog = params.get('catalog')
  if (catalog) return <Navigate to={`/settings/connect/catalog/${encodeURIComponent(catalog)}/install${suffix}`} replace />
  const source = params.get('source')
  return <Navigate to={`/settings/connect/add${source ? `?source=${encodeURIComponent(source)}` : ''}`} replace />
}

export function OldConnectorDetailPage() {
  const { id = '' } = useParams()
  return <Navigate to={`/settings/connect/installed/${encodeURIComponent(id)}`} replace />
}
