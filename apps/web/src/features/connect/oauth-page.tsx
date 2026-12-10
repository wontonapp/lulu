import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'

import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { LuluShell } from '@/features/lulu/lulu-shell'

import { useOauthResume } from './data'

/** Landing spot for the OAuth callback: resume the preview, then the install page. */
export function ConnectOauthPage() {
  const resume = useOauthResume()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const [error, setError] = useState('')

  useEffect(() => {
    const failed = params.get('oauth_error')
    if (failed) {
      setError(failed)
      return
    }
    const draft = sessionStorage.getItem('connect-oauth')
    if (!draft) {
      setError('授权回来了，但交接信息丢了，回连接里再试一次。')
      return
    }
    sessionStorage.removeItem('connect-oauth')
    const target = sessionStorage.getItem('connect-oauth-return') || '/settings/connect'
    sessionStorage.removeItem('connect-oauth-return')
    const { previewId } = JSON.parse(draft) as { previewId: string }
    void resume
      .mutateAsync(previewId)
      .then((result) => {
        sessionStorage.setItem('connect-preview', JSON.stringify({ previewId: result.previewId, tools: result.tools, writes: 0, domains: result.domains, oauth: false }))
        navigate(`${target}?preview=${encodeURIComponent(result.previewId)}`, { replace: true })
      })
      .catch((failure: unknown) => setError(failure instanceof Error ? failure.message : '授权没接上，回连接里重试。'))
  }, [])

  return (
    <LuluShell title="授权">
      <div className="flex items-center gap-2 text-sm">
        {error ? (
          <div className="space-y-3">
            <p>{error}</p>
            <Button variant="outline" onClick={() => navigate('/settings/connect')}>回连接</Button>
          </div>
        ) : (
          <>
            <Spinner /> 正在接回授权…
          </>
        )}
      </div>
    </LuluShell>
  )
}
