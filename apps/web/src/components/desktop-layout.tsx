import type { ReactNode, RefObject } from 'react'
import type { PanelImperativeHandle } from 'react-resizable-panels'

import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
/** Desktop-only split of the resizable panels. */
export function DesktopLayout({
  leftRef,
  rightRef,
  onLeftResize,
  onRightResize,
  sidebar,
  chat,
  computer,
}: {
  leftRef: RefObject<PanelImperativeHandle | null>
  rightRef: RefObject<PanelImperativeHandle | null>
  onLeftResize: (collapsed: boolean) => void
  onRightResize: (collapsed: boolean) => void
  sidebar: ReactNode
  chat: ReactNode
  computer: ReactNode
}) {
  return (
    <ResizablePanelGroup orientation="horizontal" className="h-dvh">
      <ResizablePanel
        id="tasks"
        panelRef={leftRef}
        defaultSize="19"
        minSize="200px"
        maxSize="30"
        collapsible
        collapsedSize="0"
        onResize={(size) => onLeftResize(size.inPixels < 2)}
      >
        {sidebar}
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel id="chat" minSize="30">
        {chat}
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel
        id="computer"
        panelRef={rightRef}
        defaultSize="38"
        minSize="300px"
        collapsible
        collapsedSize="0"
        onResize={(size) => onRightResize(size.inPixels < 2)}
      >
        {computer}
      </ResizablePanel>
    </ResizablePanelGroup>
  )
}
