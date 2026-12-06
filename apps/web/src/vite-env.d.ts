/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

/** False in local-only builds (PUBLIC_ENABLED=0 at build time). */
declare const __PUBLIC_ENABLED__: boolean

import type { CSSProperties } from 'react'

declare module 'react' {
  interface CSSProperties {
    '--ki-c'?: string
  }
}
