import { toolText } from '@cellar/shared'
import { AppWindow, Camera, Cpu, Pencil, FileSearch, FileText, FolderOpen, Globe, Keyboard, LayoutTemplate, ListChecks, MessageCircleQuestion, MousePointerClick, Package, Rocket, Search, Smartphone, SquareTerminal, Wrench, type IconComponent } from '@/components/icons-core'

import type { ToolView } from './task-view'

const s = (value: unknown, max = 80): string => {
  const text = typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value)
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max)}…` : line
}

function host(url: unknown): string {
  try {
    return new URL(String(url)).host
  } catch {
    return s(url, 60)
  }
}

/** First line of a script that says something (skips blanks, shebangs and imports when it can). */
function firstLine(code: unknown): string {
  const lines = String(code ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#!'))
  const telling = lines.find((line) => !/^(import|from)\s/.test(line) && !line.startsWith('#')) ?? lines[0] ?? ''
  return s(telling, 60)
}

interface ToolCopy {
  icon: IconComponent
  /** Present tense while running, past tense once done. */
  running: string
  done: string
  target?: string
  /** Where the details live in the computer panel. */
  surface?: 'terminal' | 'browser' | 'files' | 'preview'
}

export function describeTool(name: string, args: Record<string, unknown>): ToolCopy {
  switch (name) {
    case 'web_search':
      return { icon: Search, ...toolText(name), target: s(args.query) }
    case 'web_fetch':
      return { icon: Globe, ...toolText(name), target: host(args.url), surface: 'browser' }
    case 'shell_run':
      return { icon: SquareTerminal, ...toolText(name), target: s(args.command), surface: 'terminal' }
    case 'python_run':
      return { icon: SquareTerminal, ...toolText(name), target: firstLine(args.code), surface: 'terminal' }
    case 'file_list':
      return { icon: FolderOpen, ...toolText(name), target: s(args.path) || '/', surface: 'files' }
    case 'file_read':
      return { icon: FileText, ...toolText(name), target: s(args.path), surface: 'files' }
    case 'file_write':
      return { icon: Pencil, ...toolText(name), target: s(args.path), surface: 'files' }
    case 'file_edit':
      return { icon: Pencil, ...toolText(name), target: s(args.path), surface: 'files' }
    case 'browser_open':
      return { icon: AppWindow, ...toolText(name), target: host(args.url), surface: 'browser' }
    case 'browser_text':
      return { icon: FileSearch, ...toolText(name), target: s(args.selector), surface: 'browser' }
    case 'browser_query':
      return { icon: LayoutTemplate, ...toolText(name), target: s(args.selector), surface: 'browser' }
    case 'browser_viewport':
      return {
        icon: Smartphone,
        ...toolText(name),
        target: [args.width, args.height].filter(Boolean).join('×'),
        surface: 'browser',
      }
    case 'browser_click':
      return { icon: MousePointerClick, ...toolText(name), target: s(args.selector), surface: 'browser' }
    case 'browser_type':
      return { icon: Keyboard, ...toolText(name), target: s(args.text, 40), surface: 'browser' }
    case 'browser_screenshot':
      return { icon: Camera, ...toolText(name), surface: 'browser' }
    case 'preview_new':
    case 'preview_update':
      return { icon: Rocket, ...toolText(name), target: s(args.file), surface: 'preview' }
    case 'deliver':
      return { icon: Package, ...toolText(name), target: s(args.name) || s(args.path), surface: 'files' }
    case 'env_request_resources':
      return {
        icon: Cpu,
        ...toolText(name),
        target: [args.cpu ? `${String(args.cpu)} 核` : '', args.memoryMb ? `${String(args.memoryMb)} MB` : ''].filter(Boolean).join(' · '),
      }
    case 'plan_update':
      return { icon: ListChecks, ...toolText(name) }
    case 'ask_user':
      return { icon: MessageCircleQuestion, ...toolText(name), target: s(args.question) }
    case 'site_propose':
      return { icon: ListChecks, ...toolText(name), target: s(args.title) }
    case 'onboarding_ask':
      return { icon: MessageCircleQuestion, ...toolText(name) }
    case 'onboarding_save':
      return { icon: ListChecks, ...toolText(name) }
    case 'onboarding_skip':
      return { icon: ListChecks, ...toolText(name) }
    default:
      return { icon: Wrench, ...toolText(name) }
  }
}

function extension(value: unknown): string {
  const text = typeof value === 'string' ? value : ''
  return text.split('?')[0]?.split('.').pop()?.toLowerCase() ?? ''
}

/** Short, non-technical noun for a collapsed group's "（…）" list. */
export function toolCategory(name: string): string {
  switch (name) {
    case 'web_search':
    case 'web_fetch':
    case 'browser_open':
    case 'browser_text':
    case 'browser_query':
    case 'browser_viewport':
    case 'browser_click':
    case 'browser_type':
      return '查资料'
    case 'browser_screenshot':
      return '截图'
    case 'file_list':
      return '找文件'
    case 'file_read':
      return '看文件'
    case 'file_write':
    case 'file_edit':
      return '写文档'
    case 'shell_run':
      return '处理文件'
    case 'python_run':
      return '计算'
    case 'deliver':
      return '交文件'
    case 'preview_new':
    case 'preview_update':
      return '做网页'
    case 'env_request_resources':
      return '申请资源'
    case 'plan_update':
      return '列计划'
    case 'ask_user':
      return '问你'
    case 'site_propose':
      return '站内动作'
    case 'remember':
      return '记下来'
    case 'onboarding_ask':
      return '问你'
    case 'onboarding_save':
      return '记下来'
    case 'onboarding_skip':
      return '跳过'
    case 'task_finish':
      return '收尾'
    default:
      return '处理'
  }
}

/** One sentence for the step that is running now; never the raw command. */
export function runningSummary(name: string, args: Record<string, unknown>): string {
  if (name === 'file_write' || name === 'file_edit') {
    const ext = extension(args.path)
    if (ext === 'docx' || ext === 'doc') return '正在写 Word 文件'
    if (ext === 'xlsx' || ext === 'xls' || ext === 'csv' || ext === 'ods') return '正在做表格'
    if (ext === 'pptx' || ext === 'ppt') return '正在做 PPT'
    if (ext === 'pdf') return '正在导出 PDF'
    if (ext === 'html' || ext === 'htm') return '正在写网页'
    return '正在写文件'
  }
  return describeTool(name, args).running
}

/** "做了 12 步（查资料、写文件等）"; categories are deduped and capped at two. */
export function groupSummary(names: readonly string[]): string {
  const categories = [...new Set(names.map(toolCategory))]
  const shown = categories.slice(0, 2).join('、')
  return `做了 ${names.length} 步（${shown}${categories.length > 2 ? '等' : ''}）`
}

/** "过程（12 步）" for a turn's collected work. No clock: a running tally reads as pressure. */
export function processLabel(steps: number): string {
  return steps > 0 ? `过程（${steps} 步）` : '过程'
}

export function toolLabel(tool: Pick<ToolView, 'name' | 'args' | 'done'>): { icon: IconComponent; verb: string; target: string } {
  const copy = describeTool(tool.name, tool.args)
  return { icon: copy.icon, verb: tool.done ? copy.done : copy.running, target: copy.target ?? '' }
}

export function stringifyResult(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}
