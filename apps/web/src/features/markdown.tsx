import { useEffect, useState } from 'react'

import { isLoaded, Retryable } from '@/lib/retryable'
import { markdownComponents } from './markdown-link'
import { cn } from '@/lib/utils'

// Streamdown (markdown + shiki + mermaid) is ~500 kB. Keep it out of the entry
// chunk: plain text shows immediately and the renderer takes over on load. A
// failed download keeps the plain text and offers a retry in place.
const loadStyles = () => import('streamdown/styles.css')
const loadMarkdown = () => Promise.all([loadStyles(), import('streamdown')]).then(([, m]) => ({ default: m.Streamdown }))
const loadCodeBlock = () => Promise.all([loadStyles(), import('streamdown')]).then(([, m]) => ({ default: m.CodeBlock }))

export interface MarkdownProps {
  children: string
  className?: string
  mode?: 'static' | 'streaming'
  isAnimating?: boolean
}

export function Markdown({ children, className, mode, isAnimating }: MarkdownProps) {
  const live = mode === 'streaming' || isAnimating
  // Once the renderer is in memory it paints in the first pass: a second
  // pass would change every bubble's height under a list that just opened.
  const [ready, setReady] = useState(() => live || isLoaded(loadMarkdown))
  // Settled history first paints as plain text; the renderer's chunk waits
  // for an idle moment so it does not compete with the shell on a slow link.
  useEffect(() => {
    if (live || ready) return
    const idle = typeof requestIdleCallback === 'function' ? requestIdleCallback(() => setReady(true), { timeout: 700 }) : null
    const timer = idle === null ? setTimeout(() => setReady(true), 700) : null
    return () => {
      if (idle !== null) cancelIdleCallback(idle)
      if (timer !== null) clearTimeout(timer)
    }
  }, [live, ready])
  if (!ready) return <div className={cn('whitespace-pre-wrap', className)}>{children}</div>
  return (
    <Retryable
      load={loadMarkdown}
      compact
      fallback={
        <div className={cn('whitespace-pre-wrap', className)} data-md-pending>
          {children}
        </div>
      }
      className={className}
      mode={mode}
      isAnimating={isAnimating}
      components={markdownComponents}
    >
      {children}
    </Retryable>
  )
}

export function MarkdownCode({ code, language = 'text' }: { code: string; language?: string }) {
  return (
    <Retryable
      load={loadCodeBlock}
      compact
      fallback={
        <pre className="overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap">{code}</pre>
      }
      code={code}
      language={language}
    />
  )
}
