/**
 * Element picker injected into preview pages by the gate (or inlined into
 * srcdoc frames). Runs on untrusted content: it only talks to the parent
 * through postMessage, and only after the parent origin is in data-parents.
 */
import { finder } from '@medv/finder'

interface Rect {
  x: number
  y: number
  width: number
  height: number
}

const script = document.currentScript as HTMLScriptElement | null
const parents = (script?.dataset.parents ?? '').split(/\s+/).filter(Boolean)
const allowed = new Set(parents)
let active = false
let parentOrigin = parents[0] ?? ''
let host: HTMLDivElement | null = null
let box: HTMLDivElement | null = null
let label: HTMLDivElement | null = null

function send(message: Record<string, unknown>, origin = parentOrigin): void {
  if (window.parent !== window) window.parent.postMessage(message, origin || '*')
}

function elementAt(event: Event): Element | null {
  for (const node of event.composedPath()) if (node instanceof Element && node !== host) return node
  return event.target instanceof Element ? event.target : null
}

function nameOf(element: Element): string {
  const tag = element.tagName.toLowerCase()
  const id = element.id ? `#${element.id}` : ''
  const classes = Array.from(element.classList).slice(0, 3).map((name) => `.${name}`).join('')
  return `${tag}${id}${classes}`
}

function paint(element: Element | null): void {
  if (!box || !label) return
  if (!element) {
    box.style.display = 'none'
    label.style.display = 'none'
    return
  }
  const r = element.getBoundingClientRect()
  box.style.display = 'block'
  box.style.transform = `translate(${Math.round(r.x)}px, ${Math.round(r.y)}px)`
  box.style.width = `${Math.max(1, Math.round(r.width))}px`
  box.style.height = `${Math.max(1, Math.round(r.height))}px`
  label.textContent = `${nameOf(element)} ${Math.round(r.width)}×${Math.round(r.height)}`.slice(0, 120)
  label.style.display = 'block'
  label.style.transform = `translate(${Math.max(2, Math.round(r.x))}px, ${Math.max(2, Math.round(r.y < 24 ? r.y + r.height + 4 : r.y - 22))}px)`
}

function mount(origin: string): void {
  if (active) return
  parentOrigin = origin || parentOrigin
  active = true
  host = document.createElement('zing-picker')
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none'
  const shadow = host.attachShadow({ mode: 'closed' })
  box = document.createElement('div')
  box.style.cssText = 'position:fixed;left:0;top:0;display:none;box-sizing:border-box;outline:2px solid #4f7df3;background:rgba(79,125,243,.12)'
  label = document.createElement('div')
  label.style.cssText = 'position:fixed;left:0;top:0;display:none;max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;background:#1f2937;color:#fff;font:11px/18px ui-monospace,monospace;padding:1px 6px;border-radius:3px'
  shadow.append(box, label)
  document.documentElement.append(host)
}

function stop(): void {
  active = false
  host?.remove()
  host = null
  box = null
  label = null
}

function pick(element: Element): void {
  const text = ((element as HTMLElement).innerText ?? element.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 200)
  let html = element.outerHTML
  const truncated = html.length > 2_048
  if (truncated) html = html.slice(0, 2_048)
  let selector = ''
  try {
    selector = finder(element, { root: document.body, timeoutMs: 1_000 })
  } catch {
    selector = nameOf(element)
  }
  const r = element.getBoundingClientRect()
  const rect: Rect = { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }
  const data = {
    path: location.pathname.slice(0, 300),
    selector: selector.slice(0, 500),
    tag: element.tagName.toLowerCase().slice(0, 32),
    id: element.id.slice(0, 200),
    classes: Array.from(element.classList).slice(0, 20).map((name) => name.slice(0, 80)),
    text,
    html,
    truncated,
    rect,
    viewport: { width: window.innerWidth, height: window.innerHeight },
  }
  stop()
  send({ type: 'zing:picked', pick: data })
}

document.addEventListener('pointerover', (event) => {
  if (active) paint(elementAt(event))
}, true)
document.addEventListener('pointerdown', (event) => {
  if (!active) return
  event.preventDefault()
  event.stopPropagation()
}, true)
document.addEventListener('click', (event) => {
  if (!active) return
  event.preventDefault()
  event.stopPropagation()
  const element = elementAt(event)
  if (element) pick(element)
}, true)
document.addEventListener('keydown', (event) => {
  if (!active || event.key !== 'Escape') return
  event.preventDefault()
  event.stopPropagation()
  stop()
  send({ type: 'zing:cancelled' })
}, true)

window.addEventListener('message', (event) => {
  if (event.source !== window.parent) return
  if (!allowed.has(event.origin) && event.origin !== 'null') return
  const data = event.data as { type?: string; on?: boolean } | null
  if (!data) return
  if (data.type === 'zing:probe') {
    send({ type: 'zing:ready' }, event.origin)
    return
  }
  if (data.type !== 'zing:pick') return
  if (data.on === true) mount(event.origin)
  else stop()
})

send({ type: 'zing:ready' })
