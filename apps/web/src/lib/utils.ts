import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// The utilities of styles.css: `text-chat` is a font size and `px-page` a side
// padding; an unknown `text-*` would otherwise be taken for a colour and
// dropped next to `text-foreground`.
const twMerge = extendTailwindMerge({ extend: { classGroups: { 'font-size': [{ text: ['chat'] }], px: [{ px: ['page'] }] } } })

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
