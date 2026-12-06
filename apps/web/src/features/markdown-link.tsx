import type { AnchorHTMLAttributes } from 'react'
import { Link } from 'react-router'
import type { Components } from 'streamdown'

import { cn } from '@/lib/utils'

type Props = AnchorHTMLAttributes<HTMLAnchorElement> & { node?: unknown }

const LOOK = 'font-medium text-primary underline underline-offset-4'

/**
 * Chat answers and help pages use the same renderer. A site link (`/...`)
 * navigates inside the app; anything else keeps the normal new-tab behavior.
 */
export function MarkdownLink({ href, children, node: _node, target, className, ...rest }: Props) {
  if (href?.startsWith('/api/')) {
    // Downloads answer with content-disposition; a router link would land inside the SPA.
    return (
      <a href={href} download className={cn(LOOK, className)} {...rest}>
        {children}
      </a>
    )
  }
  if (href?.startsWith('/')) {
    return (
      <Link to={href} target={undefined} className={cn(LOOK, className)} {...rest}>
        {children}
      </Link>
    )
  }
  return (
    <a href={href} target={target ?? '_blank'} rel="noreferrer" className={cn(LOOK, className)} {...rest}>
      {children}
    </a>
  )
}

export const markdownComponents = { a: MarkdownLink } as Components
