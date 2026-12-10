import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from 'recharts'

import { ErrorState } from '@/components/error-state'
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart'
import { Skeleton } from '@/components/ui/skeleton'
import { formatBytes, formatTime } from '@/lib/format'
import { cn } from '@/lib/utils'

import { CHART_WINDOW, machine, useCacheHit, useHostHistory, useOverview, useSandboxes } from './data'

function Gauge({ label, value, max, text, sub, bar = true }: { label: string; value: number; max: number; text: string; sub?: string; bar?: boolean }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0
  const tone = pct >= 90 ? 'bg-destructive' : pct >= 70 ? 'bg-warn' : 'bg-ok'
  return (
    <div className="min-w-0 space-y-3 rounded-lg border bg-card p-3 sm:p-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div>
        <div className="font-mono text-[17px] font-medium tracking-tight whitespace-nowrap tabular-nums sm:text-2xl">{text}</div>
        <div className="mt-0.5 min-h-4 font-mono text-xs text-muted-foreground">{sub}</div>
      </div>
      {bar && (
        <div className="h-1.5 overflow-hidden rounded-full bg-muted">
          <div className={cn('h-full rounded-full transition-[width] duration-700', tone)} style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  )
}

const EXEC_COPY: Record<string, { text: string; tone: string }> = {
  sandboxd: { text: '执行层正常', tone: 'text-ok' },
  // The API says local whenever sandboxd misses a probe, whether or not host fallback is on.
  local: { text: '执行层连不上', tone: 'text-warn' },
  'local-fallback': { text: '执行层不可用，正在用本机兜底', tone: 'text-warn' },
  down: { text: '执行层不可用', tone: 'text-destructive' },
}

interface CertView {
  text: string
  tone: string
  next: string
  /** Days left below a week, or already gone: paint the whole box. */
  alarm: boolean
}

function publicCert(info: { enabled: boolean; cert: string; days: number | null; notAfter: string | null; static: boolean } | undefined): CertView {
  const expiry = info?.notAfter ? `到期 ${formatTime(info.notAfter)}` : ''
  const days = info?.days ?? null
  const remain = days === null ? '' : days < 0 ? '已过期' : days === 0 ? '今天到期' : `还有 ${days} 天到期`
  const alarm = days !== null && days < 7
  if (!info) return { text: '未知', tone: 'text-muted-foreground', next: '', alarm: false }
  if (!info.enabled) return { text: '未开公网', tone: 'text-muted-foreground', next: '不用管', alarm: false }
  if (info.cert === 'no-credentials') {
    return {
      text: `${remain || '期限读不出来'} · 缺 DNS-01 凭据${expiry ? ` · ${expiry}` : ''}`,
      tone: alarm ? 'text-destructive' : 'text-warn',
      next: '把腾讯云 DNS 凭据放到 DNS 凭据文件（ATELIER_DNS_ENV），续期才能自动跑；现在就快到期就跑 scripts/tls-issue.sh',
      alarm,
    }
  }
  if (info.cert === 'missing-cert') {
    return {
      text: info.static ? '找不到证书文件' : '证书未签发',
      tone: 'text-warn',
      next: info.static
        ? '检查 ATELIER_PUBLIC_CERT / ATELIER_PUBLIC_CERT_KEY 指向的证书和私钥文件，装好后再跑 scripts/up.sh'
        : '先补 DNS-01 凭据，再跑 scripts/tls-issue.sh 签一张',
      alarm,
    }
  }
  if (info.cert === 'expired') {
    return {
      text: `已过期${expiry ? ` · ${expiry}` : ''}`,
      tone: 'text-destructive',
      next: info.static
        ? '换掉 ATELIER_PUBLIC_CERT / ATELIER_PUBLIC_CERT_KEY 指的文件再跑 scripts/up.sh；公网可能已经打不开'
        : '先补凭据重签；公网可能已经打不开',
      alarm: true,
    }
  }
  return {
    text: `${remain || '到期日读不出来'}${expiry ? ` · ${expiry}` : ''}`,
    tone: alarm ? 'text-destructive' : info.cert === 'expiring' ? 'text-warn' : 'text-muted-foreground',
    next: info.static
      ? '静态证书不会自动续；到期前换 ATELIER_PUBLIC_CERT / ATELIER_PUBLIC_CERT_KEY 指的文件，再跑 scripts/up.sh'
      : alarm ? '马上就到期：先看凭据文件，再跑 scripts/tls-issue.sh 手动重签' : '到期前 30 天 acme-renew 会自动续，不用手动签',
    alarm,
  }
}
const hostChart = {
  load: { label: 'CPU 负载', color: 'var(--chart-2)' },
  mem: { label: '内存', color: 'var(--chart-3)' },
} satisfies ChartConfig

export function OverviewSection() {
  const overview = useOverview()
  const cache = useCacheHit()
  const stats = useSandboxes()
  const history = useHostHistory(overview.data)
  // Load can pass 100% (more runnable work than cores); grow the axis in round steps.
  const peakLoad = Math.max(100, ...history.map((h) => h.load))
  const loadStep = peakLoad > 200 ? 100 : 50
  const loadTop = Math.ceil(peakLoad / loadStep) * loadStep
  const loadTicks = Array.from({ length: loadTop / loadStep + 1 }, (_, i) => i * loadStep)
  if (overview.isPending) {
    return (
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-28" />
        ))}
      </div>
    )
  }
  if (overview.isError) return <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />
  const m = machine(overview.data)
  const pool = m.pool ?? stats.data?.pool ?? null
  const loadPct = m.cpus && m.load1 !== null ? (m.load1 / m.cpus) * 100 : null
  const exec = m.execMode ? (EXEC_COPY[m.execMode] ?? { text: `执行层：${m.execMode}`, tone: 'text-muted-foreground' }) : null
  const cert = publicCert(overview.data?.public)

  return (
    <div className="space-y-4">
      {(m.hostname || exec) && (
        <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          {m.hostname && <span className="font-mono">{m.hostname}</span>}
          {exec && (
            <span className={cn('inline-flex items-center gap-1.5', exec.tone)}>
              <span className="size-1.5 rounded-full bg-current" />
              {exec.text}
            </span>
          )}
          <span className="font-mono">出口 IP：{overview.data?.egress?.ip ?? `未知（${overview.data?.egress?.reason || '还没探测到'}）`}</span>
          <span className="w-full">
            {overview.data?.egress?.ip
              ? `出口 IP 每 5 分钟经回显探一次${overview.data.egress.at ? `，上次成功 ${new Date(overview.data.egress.at).toLocaleTimeString()}` : ''}。`
              : '要能看到出口 IP，得先签好证书让回显探测跑通；也可以先用 PUBLIC_EGRESS_OVERRIDE 填固定值。'}
          </span>
          <span className="font-mono">
            直连：{overview.data?.direct?.ready ? '可用' : overview.data?.direct?.dns?.kind === 'unconfigured' ? '未配置 DNS 密钥' : overview.data?.direct?.reason ?? '未配置'}
            {overview.data?.direct?.dns?.localIp ? ` · 内网 IP ${overview.data.direct.dns.localIp}` : ''}
            {overview.data?.direct?.dns?.dns
              ? ` · 解析 ${Object.entries(overview.data.direct.dns.dns).map(([name, rows]) => `${name}=${rows.join(',') || '无'}`).join('；')}`
              : ''}
            {overview.data?.direct?.dns?.at ? ` · 上次同步 ${new Date(overview.data.direct.dns.at).toLocaleTimeString()}` : ''}
          </span>
          {overview.data?.direct?.dns?.kind === 'unconfigured' && (
            <span className="w-full">不配 DNS 密钥也能在局域网开，但外网远程连不上直连地址；把腾讯云 DNSPod 的 TENCENTCLOUD_SECRET_ID / TENCENTCLOUD_SECRET_KEY 配上，重启后自动同步两条 LAN 记录。</span>
          )}
        </div>
      )}
      <div className={cn('rounded-lg border px-3 py-2 text-xs', cert.alarm ? 'border-destructive/40 bg-destructive/5' : 'bg-card')}>
        <span className={cn('font-mono', cert.tone)}>公网证书：{cert.text}</span>
        {cert.next && <p className="mt-1 text-muted-foreground">下一步：{cert.next}</p>}
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {loadPct !== null ? (
          <Gauge label="CPU 负载" value={loadPct} max={100} text={`${Math.round(loadPct)}%`} sub={`${m.load1!.toFixed(1)} / ${m.cpus} 核`} />
        ) : (
          <Gauge label="CPU 负载" value={0} max={0} text="—" sub="后端没给数据" />
        )}
        {m.memTotal !== null && m.memUsed !== null ? (
          <Gauge label="内存" value={m.memUsed} max={m.memTotal} text={`${formatBytes(m.memUsed)} · ${Math.round((m.memUsed / m.memTotal) * 100)}%`} sub={`/ ${formatBytes(m.memTotal)}`} />
        ) : (
          <Gauge label="内存" value={0} max={0} text="—" sub="后端没给数据" />
        )}
        {m.diskTotal !== null && m.diskUsed !== null ? (
          <Gauge label="磁盘" value={m.diskUsed} max={m.diskTotal} text={`${formatBytes(m.diskUsed)} · ${Math.round((m.diskUsed / m.diskTotal) * 100)}%`} sub={`/ ${formatBytes(m.diskTotal)}`} />
        ) : (
          <Gauge label="磁盘" value={0} max={0} text="—" sub="后端没给数据" />
        )}
        <Gauge
          label="噜噜任务"
          bar={false}
          value={m.running}
          max={0}
          text={`${m.running} 运行`}
          sub={[m.queued ? `${m.queued} 排队` : '无排队', m.failedToday ? `今天失败 ${m.failedToday}` : '', '设计另见「设计队列」'].filter(Boolean).join(' · ')}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Gauge label="首请求缓存命中（24 小时）" value={cache.data?.first.hit ?? 0} max={100} text={cache.data ? `${cache.data.first.hit}%` : '—'} sub={cache.data ? `${cache.data.first.cached} / ${cache.data.first.input}` : '没有数据'} />
        <Gauge label="后续请求缓存命中（24 小时）" value={cache.data?.follow.hit ?? 0} max={100} text={cache.data ? `${cache.data.follow.hit}%` : '—'} sub={cache.data ? `${cache.data.follow.cached} / ${cache.data.follow.input}` : '没有数据'} />
      </div>

      <div className="grid gap-3 lg:grid-cols-[1fr_320px]">
        <div className="rounded-lg border bg-card p-4">
          <div className="mb-2 flex items-center justify-between text-sm">
            <span className="flex items-center gap-3">
              <span className="font-medium">整机</span>
              {(['load', 'mem'] as const).map((key) => (
                <span key={key} className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span className="size-2 rounded-full" style={{ background: hostChart[key].color }} />
                  {hostChart[key].label}
                </span>
              ))}
            </span>
            <span className="font-mono text-[11px] text-muted-foreground">打开本页后开始记录</span>
          </div>
          {history.length < 2 ? (
            <div className="relative h-48 w-full overflow-hidden rounded-md border border-dashed">
              <div className="absolute inset-0 [background-image:linear-gradient(to_right,var(--border)_1px,transparent_1px)] [background-size:calc(100%/5)_100%]" />
              <p className="absolute inset-0 flex items-center justify-center text-xs text-muted-foreground">采集几秒后出现趋势</p>
              <div className="absolute inset-x-2 bottom-1 flex justify-between font-mono text-[10px] text-muted-foreground"><span>1 分钟前</span><span>现在</span></div>
            </div>
          ) : (
            <ChartContainer config={hostChart} className="aspect-auto h-48 w-full">
              <AreaChart data={history} margin={{ left: 0, right: 8, top: 8 }}>
                <CartesianGrid vertical={false} />
                <XAxis dataKey="t" type="number" scale="time" domain={CHART_WINDOW} allowDataOverflow hide />
                <YAxis domain={[0, loadTop]} ticks={loadTicks} width={46} tickFormatter={(v: number) => `${v}%`} tickLine={false} axisLine={false} fontSize={11} />
                <ChartTooltip content={<ChartTooltipContent hideLabel formatter={(v, name) => `${hostChart[name as keyof typeof hostChart]?.label ?? name} ${Number(v).toFixed(0)}%`} />} />
                <Area dataKey="load" type="monotone" stroke="var(--color-load)" fill="var(--color-load)" fillOpacity={0.12} strokeWidth={1.5} isAnimationActive={false} />
                <Area dataKey="mem" type="monotone" stroke="var(--color-mem)" fill="var(--color-mem)" fillOpacity={0.1} strokeWidth={1.5} isAnimationActive={false} />
              </AreaChart>
            </ChartContainer>
          )}
        </div>
        <div className="space-y-4 rounded-lg border bg-card p-4">
          <div className="text-sm font-medium">沙箱池水位</div>
          {pool ? (
            <>
              <PoolBar label="沙箱数" used={pool.used?.sandboxes ?? 0} limit={pool.limits?.maxSandboxes ?? 0} unit="" />
              <PoolBar label="已分配 CPU" used={pool.used?.cpu ?? 0} limit={pool.limits?.maxTotalCpu ?? 0} unit=" 核" />
              <PoolBar
                label="已分配内存"
                used={(pool.used?.memoryMb ?? 0) * 1024 * 1024}
                limit={(pool.limits?.maxTotalMemoryMb ?? 0) * 1024 * 1024}
                bytes
              />
              <div className="space-y-1.5">
                <div className="text-xs text-muted-foreground">预热待命</div>
                <div className="flex gap-2">
                  {['L0', 'L1', 'L2'].map((tier) => (
                    <div key={tier} className="flex-1 rounded-md border px-2 py-1.5 text-center">
                      <div className="font-mono text-lg tabular-nums">{pool.warm?.[tier] ?? '—'}</div>
                      <div className="font-mono text-[10px] text-muted-foreground">{tier}</div>
                    </div>
                  ))}
                </div>
              </div>
              {(pool.queue ?? 0) > 0 && <p className="text-xs text-warn">准入队列里有 {pool.queue} 个请求在等资源</p>}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">执行层还没报池子数据。</p>
          )}
        </div>
      </div>
    </div>
  )
}

function PoolBar({ label, used, limit, unit = '', bytes }: { label: string; used: number; limit: number; unit?: string; bytes?: boolean }) {
  const pct = limit > 0 ? Math.min(100, (used / limit) * 100) : 0
  const fmt = (v: number): string => (bytes ? formatBytes(v) : `${Number.isInteger(v) ? v : v.toFixed(1)}${unit}`)
  return (
    <div className="space-y-1.5">
      <div className="flex justify-between gap-2 text-xs">
        <span className="min-w-0 text-muted-foreground">{label}</span>
        <span className="shrink-0 font-mono whitespace-nowrap">{limit > 0 ? `${fmt(used)} / ${fmt(limit)}` : fmt(used)}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div className={cn('h-full rounded-full', pct >= 90 ? 'bg-destructive' : pct >= 70 ? 'bg-warn' : 'bg-info')} style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}
