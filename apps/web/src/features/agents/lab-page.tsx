import { useState } from 'react'

import { PagePanel } from '@/features/pages/page-panel'
import { useIsMobile } from '@/hooks/use-media'
import { cn } from '@/lib/utils'

import { AgentSidebar } from './agent-sidebar'
import { Conversation } from './conversation'
import { LabStatusScene } from './lab-status'
import { MemoryPage } from './memory-page'
import type { AgentProfile, PageRef, Round } from './model'

const PORTRAIT = '/icon.svg'

const AGENT: AgentProfile = {
  name: '咪咪',
  persona: '',
  state: 'working',
  activePet: { id: 'mimi', name: '咪咪', portrait: PORTRAIT, portraitSmall: PORTRAIT },
  clips: [{ name: 'idle', url: PORTRAIT, kind: 'image' }],
  portrait: PORTRAIT,
  portraitSmall: PORTRAIT,
  unread: 0,
  mainChatId: 't1',
  frames: [],
  activePetId: 'mimi',
  tool: null,
  target: null,
  reaction: null,
}

const PAGE: PageRef = { id: 'p1', title: '周末去哪儿', version: 3, kind: 'page' }

function seed(): Round[] {
  return [
    {
      id: 'r1',
      status: 'done',
      user: { id: 'u1', text: '帮我看看周末带孩子去哪儿', attachments: [], reactions: [] },
      process: {
        steps: [
          { key: 's1', text: '查了 3 个网页', tone: 'done' },
          { key: 's2', text: '整理了 2 个地方的路线', tone: 'done' },
        ],
        tools: [{ category: 'search' }, { category: 'search' }, { category: 'search' }, { category: 'file' }],
        durationMs: 72_000,
        failed: false,
        running: false,
      },
      bubbles: [{ kind: 'text', text: '找到两个不用排队的公园，下午三点后人少。要不要做成一张图？' }],
      tasks: [],
    },
    {
      id: 'r2',
      status: 'failed',
      category: 'upstream',
      user: { id: 'u2', text: '做成一张小卡片', attachments: [], reactions: [] },
      process: {
        steps: [{ key: 's3', text: '做了网页', tone: 'done' }],
        tools: [{ category: 'code' }],
        durationMs: 31_000,
        failed: false,
        running: false,
      },
      bubbles: [{ kind: 'page', page: PAGE }],
      tasks: [{ id: 't9', title: '打电话问公园门票', status: 'running', unread: false }],
    },
  ]
}

export function LabPage() {
  const mobile = useIsMobile()
  const [rounds, setRounds] = useState<Round[]>(seed)
  const [running, setRunning] = useState(false)
  const [live, setLive] = useState<string | null>(null)
  const [screen, setScreen] = useState<'chat' | 'memory' | 'status'>(() => {
    const value = new URLSearchParams(window.location.search).get('screen')
    return value === 'status' || value === 'memory' ? value : 'chat'
  })
  const [openPage, setOpenPage] = useState<PageRef | null>(null)
  const [sideChats, setSideChats] = useState([{ id: 's1', title: '问天气', at: new Date().toISOString(), status: 'done', unread: false, pinned: false }])
  const agent = AGENT

  const send = async (text: string): Promise<void> => {
    const id = `r${Date.now()}`
    setRounds((previous) => [
      ...previous,
      { id, status: 'running', user: { id: 'u', text, attachments: [], reactions: [] }, process: { steps: [], tools: [], durationMs: 0, failed: false, running: true }, bubbles: [], tasks: [] },
    ])
    setLive(id)
    setRunning(true)
    setTimeout(() => {
      setRounds((previous) =>
        previous.map((round) =>
          round.id === id
            ? {
                ...round,
                process: { ...round.process!, running: false, durationMs: 8000, failed: false, steps: [{ key: 'x', text: '做完了', tone: 'done' }] },
                status: 'done',
                bubbles: [{ kind: 'text', text: `收到：${text}` }],
              }
            : round,
        ),
      )
      setRunning(false)
      setLive(null)
    }, 2500)
  }

  const content =
    screen === 'status' ? (
      <LabStatusScene />
    ) : screen === 'memory' ? (
      <MemoryPage agentName={agent.name} portrait={PORTRAIT} />
    ) : (
      <Conversation
        name={agent.name}
        portrait={agent.portrait}
        portraitSmall={agent.portraitSmall}
        state={running ? 'working' : 'idle'}
        clip={null}
        rounds={rounds}
        firstUnreadSeq={null}
        liveRoundId={live}
        running={running}
        ask={null}
        sideChats={sideChats}
        onOpenPage={setOpenPage}
        onAnswer={async () => {}}
        onStop={() => {
          setRunning(false)
          setLive(null)
        }}
        onSend={send}
        onNewSideChat={async () => setSideChats((previous) => [...previous, { id: `s${Date.now()}`, title: '新临时会话', at: new Date().toISOString(), status: 'done', unread: false, pinned: false }])}
        empty={<p className="text-center text-sm text-muted-foreground">跟 {agent.name} 说点什么</p>}
      />
    )

  const sidebar = (
    <AgentSidebar
      agent={agent}
      active="main"
      sideChats={sideChats}
      activeSideId={null}
      tasks={[]}
      onNewSideChat={async () => setSideChats((previous) => [...previous, { id: `s${Date.now()}`, title: '新临时会话', at: new Date().toISOString(), status: 'done', unread: false, pinned: false }])}
      onPick={() => setScreen('chat')}
    />
  )

  return (
    <div className="flex h-dvh">
      {!mobile && screen !== 'status' && <aside className="w-64 shrink-0 border-r">{sidebar}</aside>}
      <main className="min-w-0 flex-1">{content}</main>
      <div className="absolute top-1 right-1 z-30 flex gap-1 rounded bg-background/80 p-1 text-xs shadow">
        <button type="button" className={cn('rounded px-2 py-1', screen === 'chat' && 'bg-muted')} onClick={() => setScreen('chat')}>
          对话
        </button>
        <button type="button" className={cn('rounded px-2 py-1', screen === 'memory' && 'bg-muted')} onClick={() => setScreen('memory')}>
          记忆
        </button>
        <button type="button" className={cn('rounded px-2 py-1', screen === 'status' && 'bg-muted')} onClick={() => setScreen('status')}>
          状态
        </button>
      </div>
      {openPage && (
        <div className={mobile ? '' : 'w-[38%] min-w-[320px] max-w-[560px] shrink-0'}>
          <PagePanel pageId={openPage.id} initial={openPage} onClose={() => setOpenPage(null)} />
        </div>
      )}
    </div>
  )
}
