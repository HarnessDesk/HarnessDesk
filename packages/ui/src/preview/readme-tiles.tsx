/**
 * The README's feature tiles that no other scene draws at tile size: the real transcript, review panel, approval
 * card and plugin panel at one narrow width, naming the shipped agents. `script/shots/readme-scenes.mjs` records them and
 * `script/shots/readme-film.mjs` frames them.
 *
 *   preview.html?readme-tile=switch|walkthrough|plugin|computer[&theme=dark]
 */
import { useMemo } from 'react'
import { runtimeId, sessionKey, type AgentItem, type Approval, type ConversationLineage, type Session, type SessionId, type UiBlock } from '@harnessdesk/protocol'
import { Approvals } from '../components/Approvals'
import { ConversationHistory } from '../components/ConversationHistory'
import { ItemView } from '../components/Items'
import { Page, PageStack } from '../design'
import { Block } from '../slots/PanelBlocks'
import { PaneProvider, StoreProvider } from '../state/context'
import type { AppStore } from '../state/store'
import { useTheme } from '../state/theme'
import { computerApprovalFixture } from './computer-fixture'
import { PreviewWalkthrough, written } from './frames-walkthrough'
import { previewStore } from './harness'
import { README_RACE_RUNTIMES } from './readme-names'
import { previewSession } from './sidebar-fixture'

export const README_TILES = ['switch', 'walkthrough', 'plugin', 'computer'] as const
type Tile = (typeof README_TILES)[number]

const CODEX = runtimeId('codex')
const CLAUDE = runtimeId('claude')
const CWD = '/workspace/storefront'

const user = (id: string, text: string): AgentItem => ({ id: id as never, type: 'userMessage', content: [{ type: 'text', text }] })
const answer = (id: string, text: string): AgentItem => ({ id: id as never, type: 'assistantMessage', phase: 'final', text })
const conversation = (runtime: typeof CODEX, id: string, status: 'idle' | 'active', items: AgentItem[]): Session => ({
  ...(previewSession as unknown as Session), id: id as SessionId, runtime, title: 'Retry the checkout call', cwd: CWD, goal: null, itemsLoaded: true,
  status: { type: status }, turns: [{ id: `${id}-turn` as never, status: status === 'idle' ? 'completed' : 'inProgress', items }],
})

const EARLIER = conversation(CODEX, 'readme-first', 'idle', [
  user('readme-1', 'Make the checkout client retry once after a timeout.'),
  answer('readme-2', 'Checkout now retries once after a timeout. All 14 checkout tests pass.'),
])
const SHOWN = {
  switch: conversation(CLAUDE, 'readme-second', 'idle', [
    user('readme-3', 'Check that change with fresh eyes.'),
    answer('readme-4', 'One problem: the retry sends a new payment key, so a slow first request could charge twice. I reused the key and added a test for it.'),
  ]),
  computer: conversation(CODEX, 'readme-computer', 'active', [
    user('readme-6', 'Open the exported invoice in TextEdit and check the total.'),
    answer('readme-7', 'The invoice is exported. I need TextEdit to see it the way your customer will.'),
  ]),
} as const
type Shown = keyof typeof SHOWN
const keyOf = (tile: Shown) => sessionKey(SHOWN[tile].runtime, SHOWN[tile].id)

const LINEAGE: ConversationLineage = { conversationId: 'readme-switch', segments: [
  { runtime: CODEX, sessionId: EARLIER.id },
  { runtime: CLAUDE, sessionId: SHOWN.switch.id, handoff: { state: 'sent', characters: 1_284, recentTurns: 1 } },
] }
const QUESTIONS: Readonly<Partial<Record<Shown, Approval>>> = {
  computer: { ...computerApprovalFixture('Full'), sessionId: SHOWN.computer.id },
}

/** A plugin's own panel, drawn from the blocks any plugin may send. */
const FIGURES: readonly UiBlock[] = [
  { type: 'progress', label: 'Sending build 42 to testers', fraction: 0.72, value: '72%' },
  { type: 'chart', kind: 'line', label: 'Sessions without a crash', value: '99.8%', points: [97.9, 98.4, 98.2, 99.0, 99.1, 99.6, 99.8].map(value => ({ value })) },
  { type: 'chart', kind: 'bar', label: 'Testers a day', value: '184', points: ([['Mon', 96], ['Tue', 121], ['Wed', 112], ['Thu', 158], ['Fri', 184]] as const).map(([label, value]) => ({ label, value })) },
]

/** The walkthrough's first stop, close enough to read its code. */
const ONE_STOP = { ...written, uncovered: [], result: { ...written.result!, stops: written.result!.stops.slice(0, 1) } }

const readmeTileStore = (theme: 'light' | 'dark'): AppStore => Object.assign(previewStore({
  theme, runtimes: README_RACE_RUNTIMES,
  sessions: new Map(Object.keys(SHOWN).map(tile => [keyOf(tile as Shown), SHOWN[tile as Shown]])),
  approvals: Object.entries(QUESTIONS).map(([tile, approval]) => ({ key: keyOf(tile as Shown), approval })),
}), { readConversationSegment: async () => EARLIER })

const Transcript = ({ tile }: { tile: Shown }) => {
  const session = SHOWN[tile], key = keyOf(tile)
  return <PaneProvider scope={{ paneId: 'readme-tile' as never, view: { kind: 'conversation', session: key }, sessionKey: key }}>
    <div className="min-h-0 flex-1 overflow-hidden px-4 pt-4">
      {/* The camera starts at the first agent's answer, so the switch and the second agent's answer are both in it. */}
      {tile === 'switch' && <div className="-mt-34"><ConversationHistory lineage={LINEAGE} onRevealEarlier={() => {}} /></div>}
      {session.turns.flatMap(turn => turn.items).map(item => <ItemView key={item.id} item={item} root={CWD} />)}
    </div>
    {QUESTIONS[tile] && <div className="relative px-4 pb-4"><Approvals placement="docked" /></div>}
  </PaneProvider>
}

const Body = ({ tile }: { tile: Tile }) => {
  useTheme()
  if (tile === 'plugin') return <div className="flex flex-col gap-4 p-4">{FIGURES.map((block, index) => <Block key={index} block={block} />)}</div>
  if (tile !== 'walkthrough') return <Transcript tile={tile} />
  /* The camera starts at the first stop, so its code is in the picture; the panel's own heading is above it. */
  return <div className="-mt-36"><Page width="canvas" topInset="compact"><PageStack><PreviewWalkthrough view={ONE_STOP} active /></PageStack></Page></div>
}

/** Where the camera sits on each: how wide and how tall the picture is. */
const SIZE: Readonly<Record<Tile, string>> = { switch: 'h-[360px] w-[464px]', walkthrough: 'h-[400px] w-[540px]', plugin: 'h-[352px] w-[500px]', computer: 'h-[380px] w-[540px]' }

export const ReadmeTile = () => {
  const query = new URLSearchParams(window.location.search)
  const tile = README_TILES.find(name => name === query.get('readme-tile')) ?? 'switch'
  const store = useMemo(() => readmeTileStore(new URLSearchParams(window.location.search).get('theme') === 'dark' ? 'dark' : 'light'), [])
  return <StoreProvider store={store}>
    <div data-readme-tile={tile} className={`relative flex flex-col overflow-hidden bg-background text-foreground ${SIZE[tile]}`}><Body tile={tile} /></div>
  </StoreProvider>
}
