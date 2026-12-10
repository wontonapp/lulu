import type { ActivityStep as WireStep } from '@cellar/shared'

export interface ActivityStep {
  key: string
  kind: WireStep['kind']
  text: string
  /** Steps of one sort share this line; the panel folds neighbours that do. */
  sort: string
  /** What this one step was about: a site, a file name. */
  detail: string | null
}

export interface StepGroup {
  key: string
  kind: WireStep['kind']
  text: string
  count: number
  /** What the steps named, oldest first; the same name twice in a row counts up. */
  details: { text: string; count: number }[]
}

/** Kinds whose steps differ only in what they were pointed at; a run of them reads as one line. */
const SORTS: Partial<Record<WireStep['kind'], string>> = { search: '在查', browse: '在开网页', 'file-read': '在看文件', 'file-write': '在写文件' }

/** One activity row as the panel reads it. */
export function activityStep(step: Pick<WireStep, 'id' | 'kind' | 'title' | 'target'>): ActivityStep {
  const target = step.target
  const detail = target?.kind === 'domain' ? target.value : target?.kind === 'file' && target.name !== '.' ? target.name : null
  return { key: step.id, kind: step.kind, text: step.title, sort: SORTS[step.kind] ?? step.title, detail }
}

/**
 * Fold a run of same-sort steps into one line with a count. A lone step keeps
 * its own wording; only a run takes the shared one.
 */
export function groupSteps(steps: ActivityStep[]): StepGroup[] {
  const groups: (StepGroup & { sort: string })[] = []
  for (const step of steps) {
    const last = groups.at(-1)
    if (last && last.sort === step.sort) {
      last.count += 1
      last.text = step.sort
      if (step.detail) {
        const named = last.details.at(-1)
        if (named?.text === step.detail) named.count += 1
        else last.details.push({ text: step.detail, count: 1 })
      }
      continue
    }
    groups.push({ key: step.key, kind: step.kind, text: step.text, sort: step.sort, count: 1, details: step.detail ? [{ text: step.detail, count: 1 }] : [] })
  }
  return groups.map(({ key, kind, text, count, details }) => ({ key, kind, text, count, details }))
}
