import type { ReactNode } from 'react'
import { Link } from 'react-router'

import { ArrowLeft } from '@/components/icons'

const LINK_LOOK = 'font-medium text-primary underline decoration-primary/40 underline-offset-4 hover:decoration-primary'

const INLINE_RE = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g

/** Renders inline markdown (code, bold, internal/external links) as React nodes. */
export function HelpInline({ text }: { text: string }): ReactNode {
  const nodes: ReactNode[] = []
  let last = 0
  let key = 0

  for (const match of text.matchAll(INLINE_RE)) {
    const start = match.index ?? 0
    if (start > last) nodes.push(text.slice(last, start))

    const [, code, bold, label, href] = match
    if (code !== undefined) {
      nodes.push(
        <code key={key++} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.85em] text-foreground">
          {code}
        </code>,
      )
    } else if (bold !== undefined) {
      nodes.push(
        <strong key={key++} className="font-semibold text-foreground">
          <HelpInline text={bold} />
        </strong>,
      )
    } else if (label !== undefined && href !== undefined) {
      if (href.startsWith('/api/')) {
        nodes.push(
          <a key={key++} href={href} download className={LINK_LOOK}>
            <HelpInline text={label} />
          </a>,
        )
      } else if (href.startsWith('/')) {
        nodes.push(
          <Link key={key++} to={href} className={LINK_LOOK}>
            <HelpInline text={label} />
          </Link>,
        )
      } else {
        nodes.push(
          <a key={key++} href={href} target="_blank" rel="noreferrer" className={LINK_LOOK}>
            <HelpInline text={label} />
          </a>,
        )
      }
    }
    last = start + match[0].length
  }

  if (last < text.length) nodes.push(text.slice(last))
  return <>{nodes}</>
}

type Block =
  | { type: 'paragraph'; text: string }
  | { type: 'ordered'; items: string[] }
  | { type: 'unordered'; items: string[] }
  | { type: 'subheading'; text: string }

interface FaqItem {
  question: string
  blocks: Block[]
}

interface Section {
  title: string
  blocks: Block[]
  faqs: FaqItem[]
}

interface ParsedArticle {
  title: string
  intro: Block[]
  sections: Section[]
}

const BACK_TO_INDEX_RE = /^\[[^\]]+\]\(\/help\)$/
const ORDERED_RE = /^\d+\.\s+(.*)$/
const UNORDERED_RE = /^[-*]\s+(.*)$/

function parseBlocks(lines: string[]): Block[] {
  const blocks: Block[] = []
  let i = 0

  while (i < lines.length) {
    const raw = lines[i] ?? ''
    const line = raw.trim()
    if (!line || BACK_TO_INDEX_RE.test(line)) {
      i += 1
      continue
    }

    if (line.startsWith('### ')) {
      blocks.push({ type: 'subheading', text: line.slice(4).trim() })
      i += 1
      continue
    }

    if (ORDERED_RE.test(line)) {
      const items: string[] = []
      while (i < lines.length) {
        const current = (lines[i] ?? '').trim()
        const matched = ORDERED_RE.exec(current)
        if (!matched) break
        items.push((matched[1] ?? '').trim())
        i += 1
      }
      blocks.push({ type: 'ordered', items })
      continue
    }

    if (UNORDERED_RE.test(line)) {
      const items: string[] = []
      while (i < lines.length) {
        const current = (lines[i] ?? '').trim()
        const matched = UNORDERED_RE.exec(current)
        if (!matched) break
        items.push((matched[1] ?? '').trim())
        i += 1
      }
      blocks.push({ type: 'unordered', items })
      continue
    }

    const parts: string[] = []
    while (i < lines.length) {
      const current = (lines[i] ?? '').trim()
      if (!current || BACK_TO_INDEX_RE.test(current) || current.startsWith('### ') || ORDERED_RE.test(current) || UNORDERED_RE.test(current)) {
        break
      }
      parts.push(current)
      i += 1
    }
    if (parts.length > 0) blocks.push({ type: 'paragraph', text: parts.join(' ') })
  }

  return blocks
}

function parseFaqSection(lines: string[]): { blocks: Block[]; faqs: FaqItem[] } {
  const faqs: FaqItem[] = []
  const leading: string[] = []
  let current: { question: string; lines: string[] } | null = null

  for (const raw of lines) {
    const trimmed = raw.trim()
    if (BACK_TO_INDEX_RE.test(trimmed)) continue
    if (trimmed.startsWith('### ')) {
      if (current) faqs.push({ question: current.question, blocks: parseBlocks(current.lines) })
      current = { question: trimmed.slice(4).trim(), lines: [] }
    } else if (current) {
      current.lines.push(raw)
    } else {
      leading.push(raw)
    }
  }

  if (current) faqs.push({ question: current.question, blocks: parseBlocks(current.lines) })
  return { blocks: parseBlocks(leading), faqs }
}

function parseArticle(markdown: string): ParsedArticle {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  let title = ''
  const introLines: string[] = []
  const rawSections: { title: string; lines: string[] }[] = []
  let active: { title: string; lines: string[] } | null = null

  for (const raw of lines) {
    const trimmed = raw.trim()
    if (!title && trimmed.startsWith('# ')) {
      title = trimmed.slice(2).trim()
      continue
    }
    if (trimmed.startsWith('## ')) {
      active = { title: trimmed.slice(3).trim(), lines: [] }
      rawSections.push(active)
      continue
    }
    if (active) active.lines.push(raw)
    else introLines.push(raw)
  }

  const sections: Section[] = rawSections.map((section) => {
    if (section.title === '常见问题') {
      const parsed = parseFaqSection(section.lines)
      return { title: section.title, blocks: parsed.blocks, faqs: parsed.faqs }
    }
    return { title: section.title, blocks: parseBlocks(section.lines), faqs: [] }
  })

  return { title, intro: parseBlocks(introLines), sections }
}

function HelpBlocks({ blocks, muted = false }: { blocks: Block[]; muted?: boolean }) {
  const textTone = muted ? 'text-muted-foreground' : 'text-foreground/90'
  return (
    <>
      {blocks.map((block, index) => {
        if (block.type === 'subheading') {
          return (
            <h3 key={index} className="pt-1 text-sm font-semibold text-foreground">
              <HelpInline text={block.text} />
            </h3>
          )
        }
        if (block.type === 'paragraph') {
          return (
            <p key={index} className={`text-sm leading-7 ${textTone}`}>
              <HelpInline text={block.text} />
            </p>
          )
        }
        if (block.type === 'ordered') {
          return (
            <ol key={index} className="space-y-3">
              {block.items.map((item, step) => (
                <li key={step} className="flex items-start gap-3">
                  <span
                    aria-hidden="true"
                    className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-secondary text-xs font-semibold text-secondary-foreground"
                  >
                    {step + 1}
                  </span>
                  <span className="min-w-0 flex-1 text-sm leading-6 text-foreground">
                    <HelpInline text={item} />
                  </span>
                </li>
              ))}
            </ol>
          )
        }
        return (
          <ul key={index} className="space-y-2">
            {block.items.map((item, bullet) => (
              <li key={bullet} className={`flex items-start gap-2.5 text-sm leading-6 ${textTone}`}>
                <span aria-hidden="true" className="mt-2.5 size-1.5 shrink-0 rounded-full bg-muted-foreground/60" />
                <span className="min-w-0 flex-1">
                  <HelpInline text={item} />
                </span>
              </li>
            ))}
          </ul>
        )
      })}
    </>
  )
}

/** Structured help article view: lead summary, circular step numbers, and folded FAQ/details. */
export function HelpArticle({ markdown }: { markdown: string }) {
  const doc = parseArticle(markdown)
  const [firstIntro, ...restIntro] = doc.intro

  return (
    <article className="pb-6">
      {doc.title && (
        <h1 className="text-xl font-semibold tracking-tight text-foreground">{doc.title}</h1>
      )}

      {firstIntro && firstIntro.type === 'paragraph' ? (
        <p className="mt-2.5 text-[15px] leading-7 text-muted-foreground">
          <HelpInline text={firstIntro.text} />
        </p>
      ) : firstIntro ? (
        <div className="mt-4 space-y-3">
          <HelpBlocks blocks={[firstIntro]} />
        </div>
      ) : null}

      {restIntro.length > 0 && (
        <div className="mt-4 space-y-3">
          <HelpBlocks blocks={restIntro} />
        </div>
      )}

      {doc.sections.map((section, idx) => {
        if (section.title === '详细说明') {
          return (
            <details key={idx} className="mt-7 rounded-xl border bg-card">
              <summary className="px-4 py-3 text-sm font-medium text-muted-foreground select-none">
                {section.title}
              </summary>
              <div className="space-y-3 border-t px-4 py-3.5">
                <HelpBlocks blocks={section.blocks} muted />
              </div>
            </details>
          )
        }

        if (section.title === '常见问题') {
          if (section.faqs.length > 0) {
            return (
              <section key={idx} className="mt-8">
                <h2 className="mb-3 text-base font-semibold text-foreground">{section.title}</h2>
                {section.blocks.length > 0 && (
                  <div className="mb-3 space-y-2">
                    <HelpBlocks blocks={section.blocks} muted />
                  </div>
                )}
                <div className="divide-y rounded-xl border bg-card">
                  {section.faqs.map((faq, faqIdx) => (
                    <details key={faqIdx}>
                      <summary className="px-4 py-3 text-sm font-medium text-foreground select-none">
                        <HelpInline text={faq.question} />
                      </summary>
                      <div className="space-y-2 px-4 pt-0 pb-3.5">
                        <HelpBlocks blocks={faq.blocks} muted />
                      </div>
                    </details>
                  ))}
                </div>
              </section>
            )
          }
          return (
            <details key={idx} className="mt-7 rounded-xl border bg-card">
              <summary className="px-4 py-3 text-sm font-medium text-foreground select-none">
                {section.title}
              </summary>
              <div className="space-y-3 border-t px-4 py-3.5">
                <HelpBlocks blocks={section.blocks} muted />
              </div>
            </details>
          )
        }

        return (
          <section key={idx} className="mt-8">
            <h2 className="mb-3.5 text-base font-semibold text-foreground">{section.title}</h2>
            <div className="space-y-3.5">
              <HelpBlocks blocks={section.blocks} />
            </div>
          </section>
        )
      })}

      <div className="mt-10 border-t pt-5">
        <Link
          to="/help"
          data-kubai-trigger
          className="inline-flex items-center gap-1.5 rounded-lg border bg-card px-3.5 py-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <ArrowLeft className="size-4" />
          回帮助目录
        </Link>
      </div>
    </article>
  )
}
