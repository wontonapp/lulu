import type { CatalogField } from '@/lib/types'

export type ResumeSource = { catalogId?: string; url?: string; npm?: string; git?: string; source?: string; ref?: string }

/** The OAuth round trip only needs the form's non-secret fields. */
export function resumeDraft(source: ResumeSource, fields: Record<string, string>, defs: CatalogField[], previewId: string): string {
  const secret = new Set(defs.filter((field) => field.secret).map((field) => field.key))
  return JSON.stringify({ source, fields: Object.fromEntries(Object.entries(fields).filter(([key]) => !secret.has(key))), previewId })
}
