/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

/** False in local-only builds (PUBLIC_ENABLED=0 at build time). */
declare const __PUBLIC_ENABLED__: boolean
declare const __BUILD_SHA__: string

import type { CSSProperties } from 'react'

declare module 'react' {
  interface CSSProperties {
    '--ki-c'?: string
  }
}
