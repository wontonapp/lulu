import { useState, type ComponentProps, type CSSProperties, type ReactNode } from 'react'

import { EyeLine, EyeOffLine } from '@/components/icons'
import { cn } from '@/lib/utils'

/** Which icon colour the outline takes while the field has focus. */
export type FieldTone = 'people' | 'lulu' | 'system'

/**
 * A rounded field with a soft, slightly thick outline and a coloured icon in
 * front. Focus turns the outline to the icon's colour and gives the icon a
 * small hop; hovering plays the icon's own motion. `reveal` adds the
 * show/hide switch of a password field. The text stays 16px at every width,
 * so a phone does not zoom in on focus.
 */
export function SoftField({
  icon,
  tone = 'people',
  reveal = false,
  className,
  type,
  ...props
}: Omit<ComponentProps<'input'>, 'size'> & { icon: ReactNode; tone?: FieldTone; reveal?: boolean }) {
  const [shown, setShown] = useState(false)
  return (
    <div data-kubai-trigger className={cn('soft-field', className)} style={{ '--field-tone': `var(--icon-${tone})` } as CSSProperties}>
      <span aria-hidden className="soft-field-icon">
        {icon}
      </span>
      <input {...props} type={reveal && shown ? 'text' : type} data-slot="input" className="soft-field-input" />
      {reveal && (
        <button type="button" aria-pressed={shown} aria-label="显示密码" className="soft-field-reveal" onClick={() => setShown((value) => !value)}>
          {shown ? <EyeOffLine /> : <EyeLine />}
        </button>
      )}
    </div>
  )
}
