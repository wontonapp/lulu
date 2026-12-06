import { Readability } from '@mozilla/readability'
import { parseHTML } from 'linkedom'
import TurndownService from 'turndown'

const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced' })

export interface Readable {
  title: string
  text: string
  byline?: string
  excerpt?: string
}

/** Turns a fetched HTML page into readable Markdown. */
export async function extractReadable(html: string): Promise<Readable> {
  const { document } = parseHTML(html)
  for (const node of document.querySelectorAll('script, style, noscript, svg')) node.remove()
  const article = new Readability(document, { charThreshold: 200 }).parse()
  if (article?.content) {
    return {
      title: article.title ?? document.title ?? '',
      text: turndown.turndown(article.content).slice(0, 200_000),
      ...(article.byline ? { byline: article.byline } : {}),
      ...(article.excerpt ? { excerpt: article.excerpt } : {}),
    }
  }
  const body = document.body?.textContent ?? ''
  return {
    title: document.title ?? '',
    text: body.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, 100_000),
  }
}
