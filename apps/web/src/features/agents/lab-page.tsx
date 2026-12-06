import { useState } from 'react'

import { PagePanel } from '@/features/pages/page-panel'
import { useIsMobile } from '@/hooks/use-media'
import { cn } from '@/lib/utils'

import { AgentSidebar } from './agent-sidebar'
import { Conversation } from './conversation'
import { MemoryPage, type MemoryGroup } from './memory-page'
import type { AgentProfile, PageRef, Round } from './model'
import { AgentSettingsPage } from './settings-page'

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
      user: { text: '帮我看看周末带孩子去哪儿', attachments: [] },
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
      user: { text: '做成一张小卡片', attachments: [] },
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

const MEMORIES: MemoryGroup[] = [
  { key: 'about', title: '关于我', aboutMe: true, items: [{ id: 'm1', text: '周末想带孩子出门，不要太远。', createdAt: new Date().toISOString() }] },
  { key: 'agent', title: '咪咪', portrait: PORTRAIT, items: [{ id: 'm2', text: '喜欢先看路线再决定。' }] },
]

export function LabPage() {
  const mobile = useIsMobile()
  const [rounds, setRounds] = useState<Round[]>(seed)
  const [running, setRunning] = useState(false)
  const [live, setLive] = useState<string | null>(null)
  const [screen, setScreen] = useState<'chat' | 'memory' | 'settings'>('chat')
  const [openPage, setOpenPage] = useState<PageRef | null>(null)
  const [sideChats, setSideChats] = useState([{ id: 's1', title: '问天气', at: new Date().toISOString(), status: 'done', unread: false }])
  const agent = AGENT

  const send = async (text: string): Promise<void> => {
    const id = `r${Date.now()}`
    setRounds((previous) => [
      ...previous,
      { id, status: 'running', user: { text, attachments: [] }, process: { steps: [], tools: [], durationMs: 0, failed: false, running: true }, bubbles: [], tasks: [] },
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
    screen === 'memory' ? (
      <MemoryPage groups={MEMORIES} onDelete={async () => {}} onClear={async () => {}} />
    ) : screen === 'settings' ? (
      <AgentSettingsPage
        pets={[agent.activePet!]}
        initial={{ name: agent.name, persona: '' }}
        activePetId={agent.activePet?.id ?? null}
        onPickPet={async () => {}}
        onSave={async () => {}}
      />
    ) : (
      <Conversation
        name={agent.name}
        portrait={agent.portrait}
        portraitSmall={agent.portraitSmall}
        state={running ? 'working' : 'idle'}
        clip={null}
        rounds={rounds}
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
        onNewSideChat={async () => setSideChats((previous) => [...previous, { id: `s${Date.now()}`, title: '新旁聊', at: new Date().toISOString(), status: 'done', unread: false }])}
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
      onNewSideChat={async () => setSideChats((previous) => [...previous, { id: `s${Date.now()}`, title: '新旁聊', at: new Date().toISOString(), status: 'done', unread: false }])}
      onPick={() => setScreen('chat')}
    />
  )

  return (
    <div className="flex h-dvh">
      {!mobile && <aside className="w-64 shrink-0 border-r">{sidebar}</aside>}
      <main className="min-w-0 flex-1">{content}</main>
      <div className="absolute top-1 right-1 z-30 flex gap-1 rounded bg-background/80 p-1 text-xs shadow">
        <button type="button" className={cn('rounded px-2 py-1', screen === 'chat' && 'bg-muted')} onClick={() => setScreen('chat')}>
          对话
        </button>
        <button type="button" className={cn('rounded px-2 py-1', screen === 'memory' && 'bg-muted')} onClick={() => setScreen('memory')}>
          记忆
        </button>
        <button type="button" className={cn('rounded px-2 py-1', screen === 'settings' && 'bg-muted')} onClick={() => setScreen('settings')}>
          设置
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
