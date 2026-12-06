import type { PlanStep } from '@cellar/shared'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { stoppedSteps } from '../src/lib/stopped'
import { StatusBanner } from '../src/pages/status-banner'

type Step = PlanStep
const plan = (...statuses: PlanStep['status'][]): Step[] =>
  statuses.map((status, index) => ({ id: `s${index}`, title: `第 ${index + 1} 步`, status }))

function render(status: string, steps: Step[]): string {
  return renderToStaticMarkup(
    <StatusBanner
      status={status}
      queuePosition={null}
      seen={false}
      replaying={false}
      liveTask
      streamState="live"
      unfinishedSteps={stoppedSteps(status, steps)}
      onLive={() => undefined}
      onResume={() => undefined}
      onRestart={() => undefined}
      onCarryOn={() => undefined}
    />,
  )
}

describe('status banner after a stop', () => {
  it('stays quiet after a completed task whose follow-up left steps unticked', () => {
    const markup = render('done', plan('done', 'pending', 'pending', 'running'))
    expect(markup).not.toContain('停下了')
    expect(markup).not.toContain('没做完')
    expect(markup).not.toContain('接着做')
  })

  it('still offers the carry-on when the step limit stopped the run', () => {
    const markup = render('failed', plan('done', 'pending', 'running'))
    expect(markup).toContain('计划还有 2 步没做完')
    expect(markup).toContain('接着做')
    expect(markup).toContain('重来一次')
  })

  it('falls back to the plain continue strip when a failure left no steps', () => {
    const markup = render('failed', plan('done', 'done'))
    expect(markup).toContain('任务停在这里了')
    expect(markup).toContain('接着做')
    expect(markup).toContain('重来一次')
  })

function renderStream(streamState: 'updating' | 'reconnecting'): string {
  return renderToStaticMarkup(
    <StatusBanner
      status="running"
      queuePosition={null}
      seen={false}
      replaying={false}
      liveTask
      streamState={streamState}
      unfinishedSteps={0}
      onLive={() => undefined}
      onResume={() => undefined}
      onRestart={() => undefined}
      onCarryOn={() => undefined}
    />,
  )
}

describe('status banner while the server updates', () => {
  it('says the server is updating while the drain announcement streams in', () => {
    const markup = renderStream('updating')
    expect(markup).toContain('服务器正在更新')
    expect(markup).toContain('不用刷新')
  })

  it('keeps the same wording while reconnecting instead of showing an error', () => {
    const markup = renderStream('reconnecting')
    expect(markup).toContain('服务器正在更新')
    expect(markup).toContain('自动接上')
  })

  it('says the connection dropped when the browser is offline', () => {
    const original = navigator.onLine
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    try {
      const markup = renderStream('reconnecting')
      expect(markup).toContain('连接断了')
      expect(markup).toContain('任务在服务器上继续跑')
    } finally {
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: original })
    }
  })
})
})
