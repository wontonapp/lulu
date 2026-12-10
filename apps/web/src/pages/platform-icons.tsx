import { PlatformIcon, platformIdOf } from '@/components/platform-icons'
import { cn } from '@/lib/utils'

const IDS = ['wechat', 'wecom', 'feishu', 'dingtalk', 'baidu-netdisk', 'email']
const SIZES = [20, 28, 40]

/** Temporary check sheet for the platform marks; VITE_CHECK_SHEETS=1 opens it. */
export function PlatformIconsPage() {
  return (
    <div className="min-h-dvh space-y-5 bg-background p-5">
      <h1 className="text-base font-medium">平台图标</h1>
      {(['light', 'dark'] as const).map((theme) => (
        <div key={theme} className={cn('space-y-3 rounded-xl border p-4', theme === 'light' ? 'light bg-background text-foreground' : 'dark bg-background text-foreground')}>
          {SIZES.map((size) => (
            <div key={size} className="flex items-center gap-5">
              {IDS.map((id) => (
                <span key={id} className="block shrink-0" style={{ width: size, height: size }}>
                  <PlatformIcon id={platformIdOf(id)} className="size-full" />
                </span>
              ))}
              <span className="text-xs text-muted-foreground">{size}px</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}
