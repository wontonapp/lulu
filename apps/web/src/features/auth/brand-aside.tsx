import { Mark } from '@/components/brand'

/** Brand column shared by the login and forgot-password pages on wide screens. */
export function BrandAside() {
  return (
    <aside className="relative hidden overflow-hidden border-r bg-sidebar lg:block">
      <div className="hairline-grid absolute inset-0 opacity-60 [mask-image:radial-gradient(ellipse_at_30%_40%,black,transparent_75%)]" />
      <div className="relative flex h-full flex-col justify-between p-12">
        <div className="flex items-center gap-2.5">
          <Mark />
          <span className="font-semibold tracking-tight">噜噜</span>
        </div>
        <div className="max-w-xl space-y-5">
          <h1 className="text-[2.1rem] leading-[1.2] font-semibold tracking-[-0.02em] text-balance xl:text-[2.6rem]">
            说一句要做什么，
            <br />
            <span className="whitespace-nowrap text-muted-foreground">它在自己的电脑上做完。</span>
          </h1>
          <ol className="space-y-2.5 font-mono text-[13px] text-muted-foreground">
            <li className="flex gap-3"><span className="text-foreground/50">01</span>拆计划，一步步打勾</li>
            <li className="flex gap-3"><span className="text-foreground/50">02</span>搜索、写代码、开浏览器，过程都能回放</li>
            <li className="flex gap-3"><span className="text-foreground/50">03</span>交付报告、表格、网页，分享给同事</li>
          </ol>
        </div>
        <p className="font-mono text-xs text-muted-foreground">内网部署 · 数据不出这台机器</p>
      </div>
    </aside>
  )
}
