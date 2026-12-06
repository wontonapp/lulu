import { AppWindow, Camera, Cpu, Pencil, FileSearch, FileText, FolderOpen, Globe, Keyboard, LayoutTemplate, ListChecks, MessageCircleQuestion, MousePointerClick, Package, Rocket, Search, Smartphone, SquareTerminal, Wrench, type IconComponent } from '@/components/icons'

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
    case 'web.search':
      return { icon: Search, running: '正在搜索', done: '搜索了', target: s(args.query) }
    case 'web.fetch':
      return { icon: Globe, running: '正在读取网页', done: '读取了网页', target: host(args.url), surface: 'browser' }
    case 'shell.run':
      return { icon: SquareTerminal, running: '正在处理文件', done: '处理了文件', target: s(args.command), surface: 'terminal' }
    case 'python.run':
      return { icon: SquareTerminal, running: '正在计算', done: '计算了', target: firstLine(args.code), surface: 'terminal' }
    case 'file.list':
      return { icon: FolderOpen, running: '正在查看目录', done: '查看了目录', target: s(args.path) || '/', surface: 'files' }
    case 'file.read':
      return { icon: FileText, running: '正在读取', done: '读取了', target: s(args.path), surface: 'files' }
    case 'file.write':
      return { icon: Pencil, running: '正在写入', done: '写入了', target: s(args.path), surface: 'files' }
    case 'file.edit':
      return { icon: Pencil, running: '正在修改', done: '修改了', target: s(args.path), surface: 'files' }
    case 'browser.open':
      return { icon: AppWindow, running: '正在打开', done: '打开了', target: host(args.url), surface: 'browser' }
    case 'browser.text':
      return { icon: FileSearch, running: '正在读取页面', done: '读取了页面', target: s(args.selector), surface: 'browser' }
    case 'browser.query':
      return { icon: LayoutTemplate, running: '正在读取页面结构', done: '读取了页面结构', target: s(args.selector), surface: 'browser' }
    case 'browser.viewport':
      return {
        icon: Smartphone,
        running: '正在调整窗口尺寸',
        done: '调整了窗口尺寸',
        target: [args.width, args.height].filter(Boolean).join('×'),
        surface: 'browser',
      }
    case 'browser.click':
      return { icon: MousePointerClick, running: '正在点击', done: '点击了', target: s(args.selector), surface: 'browser' }
    case 'browser.type':
      return { icon: Keyboard, running: '正在输入', done: '输入了', target: s(args.text, 40), surface: 'browser' }
    case 'browser.screenshot':
      return { icon: Camera, running: '正在截图', done: '截了图', surface: 'browser' }
    case 'preview.publish':
      return { icon: Rocket, running: '正在发布网页预览', done: '发布了网页预览', target: s(args.file), surface: 'preview' }
    case 'deliver':
      return { icon: Package, running: '正在整理交付物', done: '交付了', target: s(args.name) || s(args.path), surface: 'files' }
    case 'env.request_resources':
      return {
        icon: Cpu,
        running: '正在申请更多资源',
        done: '申请了资源',
        target: [args.cpu ? `${String(args.cpu)} 核` : '', args.memoryMb ? `${String(args.memoryMb)} MB` : ''].filter(Boolean).join(' · '),
      }
    case 'plan.update':
      return { icon: ListChecks, running: '正在更新计划', done: '更新了计划' }
    case 'ask.user':
      return { icon: MessageCircleQuestion, running: '在问你', done: '问了你', target: s(args.question) }
    default:
      return { icon: Wrench, running: `正在调用 ${name}`, done: `调用了 ${name}` }
  }
}

function extension(value: unknown): string {
  const text = typeof value === 'string' ? value : ''
  return text.split('?')[0]?.split('.').pop()?.toLowerCase() ?? ''
}

/** Short, non-technical noun for a collapsed group's "（…）" list. */
export function toolCategory(name: string): string {
  switch (name) {
    case 'web.search':
    case 'web.fetch':
    case 'browser.open':
    case 'browser.text':
    case 'browser.query':
    case 'browser.viewport':
    case 'browser.click':
    case 'browser.type':
      return '查资料'
    case 'browser.screenshot':
      return '截图'
    case 'file.list':
      return '找文件'
    case 'file.read':
      return '看文件'
    case 'file.write':
    case 'file.edit':
      return '写文档'
    case 'shell.run':
      return '处理文件'
    case 'python.run':
      return '计算'
    case 'deliver':
      return '交文件'
    case 'preview.publish':
      return '做网页'
    case 'env.request_resources':
      return '申请资源'
    case 'plan.update':
      return '列计划'
    case 'ask.user':
      return '问你'
    case 'remember':
      return '记下来'
    case 'task.finish':
      return '收尾'
    default:
      return '处理'
  }
}

/** One sentence for the step that is running now; never the raw command. */
export function runningSummary(name: string, args: Record<string, unknown>): string {
  if (name === 'file.write' || name === 'file.edit') {
    const ext = extension(args.path)
    if (ext === 'docx' || ext === 'doc') return '正在写 Word 文件'
    if (ext === 'xlsx' || ext === 'xls' || ext === 'csv' || ext === 'ods') return '正在做表格'
    if (ext === 'pptx' || ext === 'ppt') return '正在做 PPT'
    if (ext === 'pdf') return '正在导出 PDF'
    if (ext === 'html' || ext === 'htm') return '正在写网页'
    return '正在写文件'
  }
  if (name === 'deliver') return '正在整理交付物'
  return describeTool(name, args).running
}

/** "做了 12 步（查资料、写文件等）"; categories are deduped and capped at two. */
export function groupSummary(names: readonly string[]): string {
  const categories = [...new Set(names.map(toolCategory))]
  const shown = categories.slice(0, 2).join('、')
  return `做了 ${names.length} 步（${shown}${categories.length > 2 ? '等' : ''}）`
}

function span(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest > 0 ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`
}

/** "过程（12 步，用时 3 分钟）" for a finished turn's collected work. */
export function processLabel(steps: number, durationMs: number): string {
  const count = steps > 0 ? `${steps} 步，` : ''
  return `过程（${count}用时 ${span(durationMs)}）`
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
