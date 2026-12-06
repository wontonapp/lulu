import { ChartBar, Flask, ListChecks, UserRound } from '@/components/icons'
import { useLocation, useNavigate } from 'react-router'
import { cn } from '@/lib/utils'

import { AnalyticsExperiments, ExperimentResultPage } from './experiments'
import { AnalyticsFeatures } from './features'
import { AnalyticsFunnel } from './funnel'
import { AnalyticsOverview } from './overview'
import { AnalyticsTimeline } from './timeline'

const SECTIONS = [
  { value: 'overview', label: '概览', icon: ChartBar, path: '/admin/analytics' },
  { value: 'funnel', label: '漏斗', icon: ListChecks, path: '/admin/analytics/funnel' },
  { value: 'features', label: '功能', icon: Flask, path: '/admin/analytics/features' },
  { value: 'experiments', label: '实验', icon: ChartBar, path: '/admin/analytics/experiments' },
  { value: 'timeline', label: '用户', icon: UserRound, path: '/admin/analytics/timeline' },
]

function sectionOf(pathname: string): string {
  return SECTIONS.find((section) => section.path !== '/admin/analytics' && pathname.startsWith(section.path))?.value ?? 'overview'
}

/** Everything an admin asks about behaviour; every tab has its own address. */
export function AnalyticsSection() {
  const location = useLocation()
  const navigate = useNavigate()
  const section = sectionOf(location.pathname)
  const resultKey = location.pathname.startsWith('/admin/analytics/experiments/') ? decodeURIComponent(location.pathname.split('/').at(-1)!) : null
  return (
    <div className="space-y-4">
      <nav className="scroll-hint-x flex gap-1 border-b pb-2 text-sm">
        {SECTIONS.map(({ value, label, icon: Icon, path }) => (
          <button
            key={value}
            type="button"
            className={cn('inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1', section === value ? 'bg-secondary font-medium' : 'text-muted-foreground hover:text-foreground')}
            onClick={() => navigate(path)}
          >
            <Icon className="size-3.5" /> {label}
          </button>
        ))}
      </nav>
      {resultKey ? <ExperimentResultPage experimentKey={resultKey} /> : (
        <>
          {section === 'overview' && <AnalyticsOverview />}
          {section === 'funnel' && <AnalyticsFunnel />}
          {section === 'features' && <AnalyticsFeatures />}
          {section === 'experiments' && <AnalyticsExperiments />}
          {section === 'timeline' && <AnalyticsTimeline />}
        </>
      )}
    </div>
  )
}
