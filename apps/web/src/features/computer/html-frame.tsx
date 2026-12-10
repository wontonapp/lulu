import { useMemo } from 'react'

import pickScript from '../../../../../deploy/claude/pick.js?raw'

/** Stylesheets, scripts and images by relative path need the preview host; a srcdoc frame has no base for them. */
const RELATIVE_ASSET = /<(?:script|img|link|source|video|audio|iframe)\b[^>]*?\s(?:src|href)\s*=\s*["']?(?!https?:|data:|blob:|\/\/|#|mailto:|javascript:)[^"'\s>]/i

/**
 * The srcdoc frame runs in an opaque origin where Web Storage throws; agent-made
 * pages often keep settings there, so give them an in-memory stand-in.
 */
const STORAGE_SHIM = `<script>(function(){try{window.localStorage.length}catch(e){var mk=function(){var m=new Map();return{getItem:function(k){return m.has(String(k))?m.get(String(k)):null},setItem:function(k,v){m.set(String(k),String(v))},removeItem:function(k){m.delete(String(k))},clear:function(){m.clear()},key:function(i){return Array.from(m.keys())[i]||null},get length(){return m.size}}};try{Object.defineProperty(window,'localStorage',{value:mk()});Object.defineProperty(window,'sessionStorage',{value:mk()})}catch(e2){}}})()</script>`

function withStorageShim(html: string): string {
  // The picker talks to this app by postMessage only; an opaque srcdoc frame
  // still needs to know which parent origin may drive it.
  const parents = typeof window === 'undefined' ? '' : window.location.origin
  const pick = `<script data-parents="${parents}">${pickScript.replaceAll('</script', '<\\/script')}</script>`
  const extra = STORAGE_SHIM + pick
  // `\b`-less patterns would also match <header>.
  const head = /<head(\s[^>]*)?>/i
  const root = /<html(\s[^>]*)?>/i
  if (head.test(html)) return html.replace(head, (tag) => tag + extra)
  if (root.test(html)) return html.replace(root, (tag) => tag + extra)
  return /^\s*<!doctype/i.test(html) ? html.replace(/^\s*<!doctype[^>]*>/i, (tag) => tag + extra) : extra + html
}

/** A page that loads nothing by relative path renders the same from srcdoc as from its own host. */
export function selfContained(html: string): boolean {
  return !RELATIVE_ASSET.test(html)
}

/** Agent-made HTML, rendered in an opaque-origin sandbox so it cannot reach this app's session. */
export function HtmlFrame({ html, title }: { html: string; title: string }) {
  const doc = useMemo(() => withStorageShim(html), [html])
  return (
    // srcdoc inherits this page's origin unless sandboxed without allow-same-origin: never add it here.
    <iframe srcDoc={doc} title={title} className="min-h-0 w-full flex-1 bg-white" sandbox="allow-scripts allow-forms allow-modals allow-popups" />
  )
}
