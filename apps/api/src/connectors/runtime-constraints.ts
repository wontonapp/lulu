import { readFileSync } from 'node:fs'

interface Rule {
  package: string
  /** Applies to versions below this string. */
  below: string
  constraints: Record<string, string>
}

const RULES = JSON.parse(readFileSync(new URL('./runtime-constraints.json', import.meta.url), 'utf8')) as Rule[]

/** Extra pip constraints for packages whose own pins are too loose. */
export function constraintsFor(pkg: string, version: string): string[] {
  return RULES.filter((rule) => rule.package === pkg && version < rule.below).flatMap((rule) =>
    Object.entries(rule.constraints).map(([name, range]) => `${name}${range}`),
  )
}
