/**
 * @assistant-ui/react 0.15.38 ships `AssistantRuntimeProvider` at runtime but
 * omits it from its bundled index.d.ts. Augment the module until upstream ships it.
 */
import type { AssistantRuntime } from '@assistant-ui/react'
import type { FC, PropsWithChildren } from 'react'

declare module '@assistant-ui/react' {
  export const AssistantRuntimeProvider: FC<PropsWithChildren<{ runtime: AssistantRuntime }>>
}
