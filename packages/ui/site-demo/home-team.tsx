/**
 * The home page's first picture: the Team's own page while one change goes from
 * written to waiting for a person. The production Team frame and sidebar over
 * the story in home-story.ts; `stage` moves it one step along the Flow.
 */
import { useEffect, useMemo, type ReactNode } from 'react'
import { runtimeId, sessionId, sessionKey, type BoardEvidence, type FindingRunView, type FindingView, type FlowExecution, type GoalView, type Intent, type SeatRecord, type Session, type TeamSignal } from '@harnessdesk/protocol'
import { Sidebar } from '../src/components/Sidebar'
import { MountProvider } from '../src/panels/mount'
import { PREVIEW_GOAL } from '../src/preview/goal-fixture'
import { previewStore, runtime } from '../src/preview/harness'
import { TeamFramePreview } from '../src/preview/TeamFramePreview'
import { KeyboardHereContext, StoreProvider } from '../src/state/context'
import type { AppSnapshot, AppStore } from '../src/state/store'
import { useTheme } from '../src/state/theme'
import { SCENE_READY } from './home-ready'
import { short, STORY } from './home-story'

export const HOME_ROOM = 'home-team'
const RUN = 'home-run'
const CODEX = runtimeId('codex')
const CLAUDE = runtimeId('claude')
const WRITER = { runtime: CODEX, sessionId: 'home-writer' }
const REVIEWER = { runtime: CLAUDE, sessionId: 'home-reviewer' }
export const HOME_RUNTIMES = [runtime('codex', 'Codex'), runtime('claude', 'Claude Code'), runtime('cursor', 'Grok Build')]

/** Where the story stands: 0 Codex writes, 1 Claude Code reads, 2 Codex answers the review, 3 Claude Code reads again, 4 it waits for the person. */
export type TeamStage = 0 | 1 | 2 | 3 | 4
export const SETTLED: TeamStage = 4

const MINUTE = 60_000
/* Minutes into the run each step began and ended; the story's clock runs back from now. */
const STEPS = [
  { role: 'write', title: STORY.team, from: 0, to: 9, outcome: 'committed', seat: 'seat-0' },
  { role: 'check', title: 'Run the tests', from: 9, to: 9.7, outcome: 'pass', seat: null },
  { role: 'review', title: 'Review the committed change', from: 9.7, to: 13, outcome: 'request-changes', seat: 'seat-1', note: STORY.sentBack },
  { role: 'write', title: 'Answer the review', from: 13, to: 17, outcome: 'committed', seat: 'seat-0' },
  { role: 'check', title: 'Run the tests', from: 17, to: 17.7, outcome: 'pass', seat: null },
  { role: 'review', title: 'Review the committed change', from: 17.7, to: 20, outcome: 'approve', seat: 'seat-1', note: STORY.approved },
  { role: 'merge', title: 'Merge into main', from: 20, to: 22, outcome: null, seat: null },
] as const
/* The step that is under way at each stage (its index in STEPS). */
const LIVE: Readonly<Record<TeamStage, number>> = { 0: 0, 1: 2, 2: 3, 3: 5, 4: 6 }
const CAUSES = ['seed', 'after:1:written', 'after:2:checked', 'after:3:changes', 'after:4:written', 'after:5:checked', 'after:6:approved']

const FLOW = { format: 'agents', flow: { version: 2, name: STORY.flow, inputs: [{ id: 'task', label: 'Task' }], messaging: 'board-only', wait: 240,
  roles: [
    { id: 'write', kind: 'agent', uses: ['implementer'], seats: [], isolate: false, grant: 'edit', independentOf: [] },
    { id: 'check', kind: 'check', check: { run: STORY.test, timeout: 600, exits: { '0': 'pass' }, otherwise: 'fail' } },
    { id: 'review', kind: 'agent', uses: ['code-reviewer'], seats: [], isolate: true, grant: 'read', independentOf: ['write'] },
    { id: 'merge', kind: 'person', outcomes: ['merged', 'dropped'] },
  ],
  rules: [
    { id: 'written', on: 'write', then: { role: 'check', title: 'Run the tests' } },
    { id: 'checked', on: 'check', when: { every: ['pass'] }, then: { role: 'review', title: 'Review the committed change' } },
    { id: 'changes', on: 'review', when: { any: ['request-changes'] }, then: { role: 'write', title: 'Answer the review' } },
    { id: 'approved', on: 'review', when: { every: ['approve'] }, then: { role: 'merge', title: 'Merge into main' } },
  ],
  seed: { role: 'write', title: STORY.team } } } as unknown as FlowExecution['document']

const seat = (n: 0 | 1, start: number): SeatRecord => ({ id: `seat-${n}`, session: n ? REVIEWER : WRITER, role: n ? 'review' : 'write', openedAt: start, closed: null,
  agent: { name: n ? 'Claude Code' : 'Codex' }, seatLabel: n ? 'Claude Code' : 'Codex' } as unknown as SeatRecord)

const conversation = (n: 0 | 1, start: number, working: boolean): Session => ({ runtime: n ? CLAUDE : CODEX, id: sessionId(n ? REVIEWER.sessionId : WRITER.sessionId),
  title: n ? 'Review the committed change' : STORY.team, cwd: STORY.root, createdAt: start, updatedAt: start, status: { type: working ? 'active' : 'idle' }, itemsLoaded: true, turns: [] } as unknown as Session)

const other = (index: number, title: string, start: number): Session => ({ runtime: index % 2 ? CLAUDE : CODEX, id: sessionId(`home-other-${index}`), title, cwd: STORY.root,
  createdAt: start - (index + 2) * 3_600_000, updatedAt: start - (index + 1) * 3_000_000, status: { type: 'idle' }, itemsLoaded: true, turns: [] } as unknown as Session)

/** Everything the Team's page reads, as it stands at one stage of the story. */
export const teamAt = (stage: TeamStage, now = Date.now()): Partial<AppSnapshot> => {
  const live = LIVE[stage]
  const start = now - (STEPS[live]!.from + 2) * MINUTE
  const at = (minutes: number) => start + minutes * MINUTE
  const steps = STEPS.slice(0, live + 1)
  const person = stage === SETTLED
  const cards: Intent[] = steps.map((step, index) => {
    const running = index === live
    return { id: index + 1, title: step.title, detail: null, role: step.role, files: [], dependsOn: [], blockedReason: null, handoff: null, note: !running && 'note' in step ? step.note : null,
      state: running ? (person ? 'open' : 'claimed') : 'done', outcome: running ? null : step.outcome,
      claim: running && step.seat ? { ...(step.seat === 'seat-0' ? WRITER : REVIEWER), at: at(step.from) } : null,
      createdAt: at(step.from), updatedAt: running ? at(step.from) : at(step.to) } as unknown as Intent
  })
  const execution = { version: 2, id: RUN, goal: HOME_ROOM, state: 'running', reason: null, legacyRun: null, startedAt: start, endedAt: null, currentEndedAt: null,
    revision: short(STORY.first), brief: STORY.brief, end: null, document: FLOW,
    rounds: steps.map((step, index) => ({ n: index + 1, role: step.role, cards: [index + 1], seats: step.seat ? [step.seat] : [], evidence: [], cause: CAUSES[index]!, state: index === live ? 'running' : 'closed' })),
    operations: steps.slice(0, live).map((step, index) => step.seat ? { key: `seat-${index + 1}`, kind: 'seat', state: 'finished', card: index + 1, seat: step.seat }
      : { key: `check:${index + 1}:0`, kind: 'check', card: index + 1, seat: null, state: 'finished' }),
  } as unknown as FlowExecution
  const check = (card: number, revision: string, minutes: number) => ({ card, running: [], facts: [{ by: null, freshness: { state: 'fresh' as const },
    record: { id: `check-${card}`, observedAt: at(minutes), round: card, fact: { kind: 'check' as const, name: 'check', run: STORY.test, exit: 0, timedOut: false, dirty: false, at: revision, tail: 'Tests: 46 passed' } } }] })
  const evidence = { room: HOME_ROOM, stamp: start, checks: [], refused: [], unreadable: null,
    cards: [...(live >= 2 ? [check(2, STORY.first, 9.7)] : []), ...(live >= 5 ? [check(5, STORY.repaired, 17.7)] : [])] } as unknown as BoardEvidence
  const signals: TeamSignal[] = steps.flatMap((step, index) => step.seat ? [{ id: `claim-${index + 1}`, kind: 'signal', signal: 'claimed', intent: index + 1, title: step.title, at: at(step.from),
    by: { kind: 'agent', ...(step.seat === 'seat-0' ? WRITER : REVIEWER), title: step.seat === 'seat-0' ? 'Codex' : 'Claude Code' } } as unknown as TeamSignal] : [])
  const finding: FindingView[] = live < 3 ? [] : [{ id: 'home-finding', origin: { goal: HOME_ROOM, run: RUN, round: 3, card: 3, seat: 'seat-1', at: STORY.first }, ownerGoal: HOME_ROOM,
    title: STORY.finding.title, body: STORY.finding.body, category: 'ordinary', blocking: true, related: null, anchor: null,
    lifecycle: live >= 6 ? { state: 'repaired', confirmed: true, repairs: [STORY.repaired] } : { state: 'open', confirmed: false, repairs: [] },
    sequence: 1, evidence: [], posted: [], restored: false, problem: null } as unknown as FindingView]
  // The story has no pull request, so each finished review is kept on the desk: the app then says "This desk only"
  // where a posted review would name its pull request.
  const reviewed = steps.flatMap((step, index) => step.role === 'review' && index < live ? [index + 1] : [])
  const open = live >= 6 ? 0 : finding.length
  const findingRun = { run: RUN, goal: HOME_ROOM, round: live + 1, finished: reviewed.length, total: reviewed.length, embargoed: false, open, blocking: open, reason: null, ceilingStop: false,
    stamp: String(start), publication: 'local', rounds: reviewed.map(round => ({ round, state: 'local', reason: null, pr: null, cards: [round] })), reviewersFinished: null } as unknown as FindingRunView
  const seats = [seat(0, start), seat(1, start)]
  const working = STEPS[live]!.seat
  const sessions = new Map([
    [sessionKey(CODEX, WRITER.sessionId), conversation(0, start, working === 'seat-0')],
    [sessionKey(CLAUDE, REVIEWER.sessionId), conversation(1, start, working === 'seat-1')],
    ...STORY.others.map((title, index) => { const one = other(index, title, start); return [sessionKey(one.runtime, one.id), one] as const }),
  ])
  const board = { ...PREVIEW_GOAL.board, id: HOME_ROOM, name: STORY.team, root: STORY.root, members: [], intents: cards, channel: signals, nicknames: {} }
  const goal = { ...PREVIEW_GOAL, goal: { ...PREVIEW_GOAL.goal, id: HOME_ROOM, sentence: STORY.team, root: STORY.root, cwd: STORY.root, origin: { kind: 'person' } }, board, members: seats,
    activity: person ? 'needs-you' : 'working' } as unknown as GoalView
  return {
    teams: new Map([[HOME_ROOM, board]]) as AppSnapshot['teams'], goals: new Map([[HOME_ROOM, goal]]), flowExecutions: new Map([[RUN, execution]]),
    boardEvidence: new Map([[HOME_ROOM, evidence]]), sessions: sessions as AppSnapshot['sessions'], history: [...sessions.values()],
    findingRuns: new Map(reviewed.length ? [[RUN, findingRun]] : []),
    findings: new Map(finding.length ? [[HOME_ROOM, { filter: 'all' as const, rows: finding, totals: { all: 1, open: live >= 6 ? 0 : 1, blocking: live >= 6 ? 0 : 1 }, next: null, problem: null, loading: false, loadingMore: false, error: null, stale: false }]] : []) as AppSnapshot['findings'],
  }
}

type Patchable = AppStore & { patch: (partial: Partial<AppSnapshot>) => void }

export const homeTeamStore = (theme: 'light' | 'dark'): Patchable & { stage: (stage: TeamStage) => void } => {
  const now = Date.now()
  // The picture opens on the settled step, as its still does.
  const base = previewStore({ theme, runtimes: HOME_RUNTIMES, inbox: [], approvals: [], usage: [],
    accountsByRuntime: Object.fromEntries(HOME_RUNTIMES.map(one => [one.id, { signedIn: true, accounts: [{ kind: 'oauth', label: STORY.account, email: STORY.account }] }])) as unknown as AppSnapshot['accountsByRuntime'],
    workspace: { path: STORY.root, name: STORY.project, lastOpenedAt: now }, workspaces: [{ path: STORY.root, name: STORY.project, lastOpenedAt: now }],
    ...teamAt(SETTLED, now) } as Partial<AppSnapshot>) as Patchable
  base.patch({ listPrefs: { ...base.getSnapshot().listPrefs, collapsed: [], pinned: [] } })
  const quiet = async () => {}
  return new Proxy(base, { get(target, key) {
    if (key === 'stage') return (stage: TeamStage) => target.patch(teamAt(stage))
    if (key === 'teamPeers') return async () => []
    // Each check ran once, on the commit it was given.
    if (key === 'readCheckAttempts') return async (_run: string, card: number) => ({ complete: true, attempts: card === 2 || card === 5
      ? [{ id: `attempt-${card}`, n: 1, at: now, commit: card === 2 ? STORY.first : STORY.repaired, exit: 0, timedOut: false, outcome: 'pass', tail: 'Tests: 46 passed' }] : [] })
    if (key === 'loadFindings' || key === 'loadFindingRun' || key === 'loadVisibleFindingRun' || key === 'loadBoardEvidence' || key === 'loadTeamRuns' || key === 'loadGoals') return quiet
    if (key === 'notice') return () => {}
    return Reflect.get(target, key)
  } }) as Patchable & { stage: (stage: TeamStage) => void }
}

/* Seconds into the loop each stage begins. It opens on the step that waits for a person, which is the picture
   the page shows before this scene has loaded, holds it, then plays the run from its first step back to there. */
const TIMELINE: ReadonlyArray<readonly [number, TeamStage]> = [[0, 4], [4, 0], [6.6, 1], [9.2, 2], [11.8, 3], [14.4, 4]]
const LOOP = 22

const Themed = ({ children }: { children: ReactNode }) => { useTheme(); return children }

export const HomeTeamScene = ({ store, motion, narrow = false }: { store: ReturnType<typeof homeTeamStore>; motion?: 'reduce'; narrow?: boolean }) => {
  useEffect(() => {
    if (motion === 'reduce') { store.stage(SETTLED); return }
    let started = performance.now()
    let shown: TeamStage | null = null
    // It stays on the settled step until it has told the page it is ready, and counts from then. The page also says
    // when the picture first comes on screen, and the loop starts again there.
    let held = true, seen = false
    const onReady = () => { held = false; started = performance.now() }
    const onScreen = (event: MessageEvent) => { if (event.data?.type === 'visible' && event.data.value === true && !seen) { seen = true; started = performance.now() } }
    window.addEventListener(SCENE_READY, onReady)
    window.addEventListener('message', onScreen)
    const tick = () => {
      const at = held ? 0 : ((performance.now() - started) / 1000) % LOOP
      const next = [...TIMELINE].reverse().find(([from]) => from <= at)?.[1] ?? SETTLED
      if (next !== shown) { shown = next; store.stage(next) }
    }
    tick()
    const timer = window.setInterval(tick, 200)
    return () => { window.clearInterval(timer); window.removeEventListener(SCENE_READY, onReady); window.removeEventListener('message', onScreen) }
  }, [store, motion])
  // The Run's card opens on its record: the brief, who started it and the commit it began from.
  useEffect(() => {
    if (narrow) return
    let tries = 0
    const open = window.setInterval(() => {
      const record = [...document.querySelectorAll('button')].find(button => (button.textContent ?? '').trim() === 'Record details')
      if (record && record.getAttribute('aria-expanded') !== 'true') record.click()
      if (record || ++tries > 40) window.clearInterval(open)
    }, 100)
    return () => window.clearInterval(open)
  }, [store, narrow])
  const view = useMemo(() => ({ kind: 'room' as const, room: HOME_ROOM, framePage: 'run' as const }), [])
  return <div data-home-team className="relative h-full bg-background text-foreground">
    <StoreProvider store={store}>
      <MountProvider scope={{ area: 'main', id: 'team-room', view }}>
        <KeyboardHereContext.Provider value={false}>
          <Themed><TeamFramePreview room={HOME_ROOM} view={view} railOpen={!narrow} sidebar={<Sidebar onOpenSettings={() => {}} onOpenAgents={() => {}} onOpenTeams={() => {}} onOpenUsage={() => {}} onBrowseFolders={() => {}} onSignIn={() => {}} onSearch={() => {}} />} /></Themed>
        </KeyboardHereContext.Provider>
      </MountProvider>
    </StoreProvider>
  </div>
}
