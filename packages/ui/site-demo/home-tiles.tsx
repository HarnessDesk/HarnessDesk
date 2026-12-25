/**
 * The home page's smaller pictures: one part of the App each, close enough to read,
 * telling the same story as the Team above them (home-story.ts). Each is the shipped
 * component over invented data: the conversation after a change of agent, and a
 * walkthrough of the repair.
 */
import { useEffect, useMemo, useRef } from 'react'
import { runtimeId, sessionKey, type AgentItem, type AssistantsState, type ConversationLineage, type Session, type SessionId, type WalkthroughFile, type WalkthroughView } from '@harnessdesk/protocol'
import { AssistantAsk } from '../src/components/Assistants'
import { ConversationHistory } from '../src/components/ConversationHistory'
import { ItemView } from '../src/components/Items'
import { Page, PageStack } from '../src/design'
import { ANNOTATE_SOURCE, annotateCall, annotateTheme } from '../src/lib/annotate'
import { assistantAskFixture } from '../src/preview/assistants-fixture'
import { PreviewWalkthrough } from '../src/preview/frames-walkthrough'
import { previewStore } from '../src/preview/harness'
import { previewSession } from '../src/preview/sidebar-fixture'
import { PaneProvider } from '../src/state/context'
import type { AppStore } from '../src/state/store'
import { HOME_PAGES } from './home-pages'
import { HOME_RUNTIMES } from './home-team'
import { STORY } from './home-story'

export type HomeTile = 'home-switch' | 'home-walkthrough' | 'home-point' | 'home-assistant'

const CODEX = runtimeId('codex')
const CLAUDE = runtimeId('claude')

const user = (id: string, text: string): AgentItem => ({ id: id as never, type: 'userMessage', content: [{ type: 'text', text }] })
const answer = (id: string, text: string): AgentItem => ({ id: id as never, type: 'assistantMessage', phase: 'final', text })
const conversation = (runtime: typeof CODEX, id: string, items: AgentItem[]): Session => ({
  ...(previewSession as unknown as Session), id: id as SessionId, runtime, title: STORY.team, cwd: STORY.root, goal: null, itemsLoaded: true,
  status: { type: 'idle' }, turns: [{ id: `${id}-turn` as never, status: 'completed', items }],
})

/* What an agent did between a message and its answer: one file changed, and the tests run. */
const edited = (id: string, path: string, diff: string): AgentItem => ({ id: id as never, type: 'fileChange', status: 'completed', changes: [{ path, kind: { type: 'update' }, diff }] } as unknown as AgentItem)
const ran = (id: string, output: string): AgentItem => ({ id: id as never, type: 'command', command: STORY.test, durationMs: 41_000, cwd: STORY.root, origin: 'agent', status: 'completed',
  actions: [{ type: 'unknown', command: STORY.test }], output, exitCode: 0 } as unknown as AgentItem)

/* One conversation, two agents: Codex ran out part way, and Claude Code carried on from what it was handed. */
const EARLIER = conversation(CODEX, 'home-first', [
  user('home-1', 'When a class is full, let people join a waitlist.'),
  edited('home-1a', 'src/classes/waitlist.ts', '@@ -0,0 +1,3 @@\n+export const joinWaitlist = (classId: string, person: Person) =>\n+  db.waitlist.insert({ classId, person, at: now() })\n+'),
  ran('home-1b', 'Tests: 46 passed'),
  answer('home-2', 'A full class now offers Join the waitlist, and the list keeps its order. All 46 tests pass.'),
])
const AFTER = conversation(CLAUDE, 'home-second', [
  user('home-3', 'Email the first person on the list when a seat opens.'),
  edited('home-3a', 'src/classes/waitlist.ts', '@@ -3,0 +4,3 @@\n+export const seatOpened = async (classId: string) =>\n+  notify(await db.waitlist.first(classId))\n+'),
  ran('home-3b', 'Tests: 48 passed'),
  answer('home-4', 'Done. When a booking is cancelled, the first person on the waitlist gets the seat and an email. I added two tests, and all 48 pass.'),
])
const KEY = sessionKey(AFTER.runtime, AFTER.id)
const LINEAGE: ConversationLineage = { conversationId: 'home-switch', segments: [
  { runtime: CODEX, sessionId: EARLIER.id },
  { runtime: CLAUDE, sessionId: AFTER.id, handoff: { state: 'sent', characters: 1_284, recentTurns: 1 } },
] }

/* The repair the review asked for, as Review walks through it. */
const FILES: readonly WalkthroughFile[] = [
  { part: 'working', path: STORY.finding.file, status: 'modified', diff: [
    `diff --git a/${STORY.finding.file} b/${STORY.finding.file}`,
    `--- a/${STORY.finding.file}`,
    `+++ b/${STORY.finding.file}`,
    '@@ -18,6 +18,8 @@',
    ' export async function takeSeat(classId: string, person: Person) {',
    '-  const left = await seatsLeft(classId)',
    '-  if (left === 0) return joinWaitlist(classId, person)',
    '-  return book(classId, person)',
    '+  return db.transaction(async tx => {',
    '+    const left = await seatsLeft(tx, classId, { lock: true })',
    '+    if (left === 0) return joinWaitlist(tx, classId, person)',
    '+    return book(tx, classId, person)',
    '+  })',
    ' }',
    ' ',
  ].join('\n') },
  { part: 'working', path: 'test/waitlist.test.ts', status: 'modified', diff: [
    '@@ -43,2 +43,7 @@',
    ' })',
    ' ',
    '+test("two people cannot take the last seat", async () => {',
    '+  const [a, b] = await Promise.all([takeSeat(full, ana), takeSeat(full, ben)])',
    '+  expect([a.kind, b.kind].sort()).toEqual(["booked", "waitlisted"])',
    '+})',
    '+',
  ].join('\n') },
]
const WALKTHROUGH: WalkthroughView = { change: 'home-waitlist', files: FILES, state: 'idle', uncovered: [], result: { outOfDate: false, omitted: 0, stops: [
  { title: 'Take the seat in one step', text: 'The count and the booking now happen in one transaction, so two people can no longer take the last seat.',
    places: [{ part: 'working', path: FILES[0]!.path, side: 'after', start: 19, end: 23, available: true }] },
  { title: 'Read the new test', text: 'Two requests arrive together: one is booked and the other joins the waitlist.',
    places: [{ part: 'working', path: FILES[1]!.path, side: 'after', start: 45, end: 48, available: true }] },
] } }

/** The page an assistant on this computer brings up the first time, under the name Claude Code gives itself. */
const asking = (): AssistantsState => {
  const state = assistantAskFixture(Date.now())
  return { ...state, asking: state.asking.map(one => ({ ...one, name: 'claude-code' })) }
}

export const homeTileStore = (theme: 'light' | 'dark'): AppStore => {
  const store = Object.assign(previewStore({
    theme, runtimes: HOME_RUNTIMES, sessions: new Map([[KEY, AFTER]]), approvals: [],
  }), { readConversationSegment: async () => EARLIER })
  store.assistants.changed({ method: 'assistants/changed', params: asking() })
  return store
}

/* The camera starts at the first agent's answer, so the change of agent and the whole of the second agent's turn are in
   the picture. The earlier turn is read after the pane mounts, so look until it is there, and hold while it settles. */
const Switch = () => {
  const pane = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = pane.current
    if (!element) return
    const said = EARLIER.turns[0]!.items.find(item => item.type === 'assistantMessage')
    const words = said?.type === 'assistantMessage' ? said.text : ''
    let found = 0, tries = 0
    const frame = window.setInterval(() => {
      const answer = [...element.querySelectorAll<HTMLElement>('*')].find(node => node.childElementCount === 0 && (node.textContent ?? '').trim() === words)
      const row = answer?.closest<HTMLElement>('[class*="_item_"]') ?? answer
      // Just under the row before it, so no edge of that row shows along the top of the picture.
      const above = row?.previousElementSibling ?? null
      const top = above ? above.getBoundingClientRect().bottom + 1 : row ? row.getBoundingClientRect().top - 8 : 0
      if (row) { found++; element.scrollTop = top - element.getBoundingClientRect().top + element.scrollTop }
      if (found > 12 || ++tries > 120) window.clearInterval(frame)
    }, 50)
    return () => window.clearInterval(frame)
  }, [])
  return <PaneProvider scope={{ paneId: 'home-tile' as never, view: { kind: 'conversation', session: KEY }, sessionKey: KEY }}>
    <div ref={pane} className="min-h-0 flex-1 overflow-hidden px-5 pb-4 pt-5">
      <ConversationHistory lineage={LINEAGE} onRevealEarlier={() => {}} />
      {AFTER.turns.flatMap(turn => turn.items).map(item => <ItemView key={item.id} item={item} root={STORY.root} />)}
    </div>
  </PaneProvider>
}

/**
 * The picked page with the Browser's own annotation layer running in it: the same script the app puts
 * into a page, pointed at one button, with a comment typed and not yet added to the message.
 */
const COMMENT = 'On a narrow phone this wraps under the field. Keep them on one line.'
const Point = () => {
  const frame = useRef<HTMLIFrameElement>(null)
  useEffect(() => {
    const element = frame.current
    if (!element) return
    let timer: number | undefined
    let theme: MutationObserver | undefined
    const point = () => {
      const page = element.contentDocument
      const view = element.contentWindow as (Window & typeof globalThis) | null
      const target = page?.querySelector('button')
      if (!page || !view || !target) return
      const run = (code: string) => { const script = page.createElement('script'); script.textContent = code; page.body.appendChild(script); script.remove() }
      run(ANNOTATE_SOURCE)
      const dress = () => run(annotateCall('setTheme', annotateTheme()))
      dress()
      // The comment card wears the app's colours, so it changes with the page's theme.
      theme = new MutationObserver(dress)
      theme.observe(document.body, { attributes: true })
      const box = target.getBoundingClientRect()
      const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, bubbles: true, cancelable: true, view, button: 0 }
      const layer = page.elementFromPoint(at.clientX, at.clientY)
      for (const type of ['mousemove', 'mousedown', 'mouseup']) layer?.dispatchEvent(new view.MouseEvent(type, at))
      const field = page.querySelector<HTMLTextAreaElement | HTMLInputElement>('[placeholder="Add a comment…"]')
      if (!field) return
      field.value = COMMENT
      field.dispatchEvent(new view.Event('input', { bubbles: true }))
      field.blur()
    }
    const ready = () => { timer = window.setTimeout(point, 150) }
    if (element.contentDocument?.readyState === 'complete' && element.contentDocument.querySelector('button')) ready()
    else element.addEventListener('load', ready, { once: true })
    return () => { window.clearTimeout(timer); theme?.disconnect(); element.removeEventListener('load', ready) }
  }, [])
  return <iframe ref={frame} title="The class page, with a note on one button" src={HOME_PAGES.b} tabIndex={-1} className="h-full w-full border-0" />
}

export const HomeTileScene = ({ name }: { name: HomeTile }) => (
  <div data-home-tile={name} className="relative flex h-full flex-col overflow-hidden bg-background text-foreground">
    {name === 'home-switch' ? <Switch /> : name === 'home-point' ? <Point /> : name === 'home-assistant' ? <AssistantAsk />
      : <div data-home-walkthrough className="-mt-36"><Page width="canvas" topInset="compact"><PageStack><PreviewWalkthrough view={WALKTHROUGH} active /></PageStack></Page></div>}
  </div>
)

export const useHomeTileStore = (theme: 'light' | 'dark') => useMemo(() => homeTileStore(theme), [])
