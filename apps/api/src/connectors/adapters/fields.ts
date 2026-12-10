import type { InstallField } from '../types.js'

export interface FieldInput {
  name?: string
  description?: string
  is_secret?: boolean
  isSecret?: boolean
  is_required?: boolean
  isRequired?: boolean
  default?: string
  choices?: string[]
  value?: string
}

export function field(input: FieldInput): InstallField | null {
  const key = input.name?.trim()
  if (!key) return null
  return {
    key,
    label: key,
    description: input.description,
    secret: (input.is_secret ?? input.isSecret) === true,
    required: (input.is_required ?? input.isRequired) === true,
    ...(input.default !== undefined ? { def: input.default } : {}),
    ...(input.choices?.length ? { choices: input.choices } : {}),
  }
}

/** server.json templates use `{name}`; the installer uses `${name}`. */
export function template(value: string): string {
  return value.replace(/\{(\w+)\}/g, (_, name: string) => `\${${name}}`)
}

export function args(list: { type?: string; name?: string; value?: string }[] | undefined): string[] {
  const out: string[] = []
  for (const entry of list ?? []) {
    const value = entry.value !== undefined ? template(entry.value) : ''
    if (entry.type === 'named' && entry.name) out.push(`${entry.name}=${value}`)
    else if (value) out.push(value)
  }
  return out
}

/** A header value like `Bearer {token}` asks for `token`, not the header name. */
export function headerFields(list: FieldInput[] | undefined): InstallField[] {
  return (list ?? [])
    .flatMap((header) => {
      const names = [...(header.value ?? '').matchAll(/\{(\w+)\}/g)].map((match) => match[1] as string)
      if (names.length) {
        return names.map((name) =>
          field({
            name,
            description: header.description,
            is_secret: header.is_secret,
            isSecret: header.isSecret,
            is_required: header.is_required,
            isRequired: header.isRequired,
          }),
        )
      }
      const entry = field(header)
      return entry ? [entry] : []
    })
    .filter((entry): entry is InstallField => entry !== null)
}
