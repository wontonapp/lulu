import { BookOpen, Briefcase, ChartBar, Code, Flask, Folder, Megaphone, Pencil, Rocket, Star, type IconComponent } from '@/components/icons'

import { cn } from '@/lib/utils'

const ICONS: Record<string, IconComponent> = {
  folder: Folder,
  briefcase: Briefcase,
  flask: Flask,
  pen: Pencil,
  megaphone: Megaphone,
  code: Code,
  chart: ChartBar,
  book: BookOpen,
  rocket: Rocket,
  star: Star,
}

export const PROJECT_ICONS = Object.keys(ICONS)
export const PROJECT_COLORS = ['seal', 'blue', 'green', 'amber', 'rose', 'violet', 'slate'] as const

const TONES: Record<string, string> = {
  seal: 'bg-seal-soft text-seal',
  blue: 'bg-sky-500/12 text-sky-700 dark:text-sky-300',
  green: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
  amber: 'bg-amber-500/14 text-amber-700 dark:text-amber-300',
  rose: 'bg-rose-500/12 text-rose-700 dark:text-rose-300',
  violet: 'bg-violet-500/12 text-violet-700 dark:text-violet-300',
  slate: 'bg-slate-500/12 text-slate-700 dark:text-slate-300',
}

export const TONE_DOTS: Record<string, string> = {
  seal: 'bg-seal',
  blue: 'bg-sky-500',
  green: 'bg-emerald-500',
  amber: 'bg-amber-500',
  rose: 'bg-rose-500',
  violet: 'bg-violet-500',
  slate: 'bg-slate-500',
}

export function ProjectIcon({ icon, color, className }: { icon: string; color: string; className?: string }) {
  const Icon = ICONS[icon] ?? Folder
  return (
    <span className={cn('grid size-8 shrink-0 place-items-center rounded-lg', TONES[color] ?? TONES.seal, className)}>
      <Icon className="size-4" />
    </span>
  )
}
