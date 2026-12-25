/**
 * The home page's second picture: two attempts at one task, Side by side, each in its own
 * Browser, and the one that was picked. It is the README's race retold for the home page's
 * story (home-story.ts), as the app starts one today: both attempts are Codex, on two models,
 * because a step that writes must be held to local edits, and the judge is Claude Code.
 */
import { useEffect, useRef, type ReactNode } from 'react'
import { runtimeId, sessionBrowserProfile, sessionKey, type SessionKey } from '@harnessdesk/protocol'
import { Sidebar } from '../src/components/Sidebar'
import { MountProvider } from '../src/panels/mount'
import { PREVIEW_ROOM } from '../src/preview/harness'
import { raceStore, type RaceStage } from '../src/preview/readme-race'
import { SIDE_BY_SIDE_KEYS, SIDE_BY_SIDE_MEMBERS } from '../src/preview/side-by-side-fixture'
import { TeamFramePreview } from '../src/preview/TeamFramePreview'
import { KeyboardHereContext, StoreProvider } from '../src/state/context'
import type { AppSnapshot } from '../src/state/store'
import { useTheme } from '../src/state/theme'
import { HOME_PAGES } from './home-pages'
import { STORY } from './home-story'

/* The race seats Codex, Claude Code and Cursor. Here the second attempt is Codex too, and Claude Code judges. */
const [first, second, judge] = SIDE_BY_SIDE_MEMBERS
const SEATS = [
  { from: second, to: runtimeId('codex') },
  { from: judge, to: runtimeId('claude') },
].map(({ from, to }) => ({ runtime: from.runtime, id: from.id, to,
  key: [sessionKey(from.runtime, from.id), sessionKey(to, from.id)] as const,
  profile: [sessionBrowserProfile(from.runtime, from.id), sessionBrowserProfile(to, from.id)] as const }))
export const PICK_TILES = [SIDE_BY_SIDE_KEYS[0]!, sessionKey(runtimeId('codex'), second.id)] as SessionKey[]
const JUDGE = sessionKey(runtimeId('claude'), judge.id)
void first

/* The race's words, and what this story says in their place. Applied in order; the marks keep one answer from being read as another. */
const WORDS: ReadonlyArray<readonly [string, string]> = [
  ['3D game comparison', 'The page for a full class'],
  ['Build a 3D game that plays itself, in the browser', 'Design the page people see when a class is full'],
  ['Sky Rally: a self-flying stunt plane races through golden rings, dodges pylons, and performs barrel rolls over an alpine lake.', 'The class page now says Full and offers Join the waitlist, with how many people are waiting. Tests pass.'],
  ['Ninth Wave: an axolotl in a yellow raincoat surfs one endless giant wave. It dodges rocks and kraken arms, launches spinning airs off the lip, and rides barrels that open under a different sky each time.', 'The page shows the eight seats, your place in line, and what happens when a seat opens. Tests pass.'],
  ['Picked Ninth Wave over Sky Rally for stronger originality, expressive autopilot…', 'Picked B: it shows your place in line and says what happens when a seat opens.'],
  ['/workspace/demo-client', STORY.root],
  ...SEATS.flatMap(seat => [seat.key, seat.profile]),
]
/* Fields that hold one whole value: the address each attempt serves its page on. Applying it twice changes nothing. */
const WHOLE: Readonly<Record<string, string>> = {
  'http://localhost:30000/': 'http://localhost:30000/class/wheel-saturday', 'http://localhost:30020/': 'http://localhost:30020/class/wheel-saturday' }
/* Who sits in the three seats, and the model each runs on. Set by seat, so a later patch cannot rename them again. */
const AGENTS = ['Codex', 'Codex', 'Claude Code']
const MODELS = ['Sol', 'Astra 6.3', 'Opus 5.6']
const word = (text: string) => Object.hasOwn(WHOLE, text) ? WHOLE[text]! : WORDS.reduce((value, [from, to]) => value.split(from).join(to), text)

/** The same value with the story's words and seats: strings, map keys and the seats' own records. */
const retold = <T,>(value: T, seen = new WeakMap<object, unknown>()): T => {
  if (typeof value === 'string') return word(value) as T
  if (!value || typeof value !== 'object') return value
  if (seen.has(value)) return seen.get(value) as T
  if (value instanceof Map) {
    const next = new Map()
    seen.set(value, next)
    for (const [key, entry] of value) next.set(retold(key, seen), retold(entry, seen))
    return next as T
  }
  if (Array.isArray(value)) {
    const next: unknown[] = []
    seen.set(value, next)
    for (const entry of value) next.push(retold(entry, seen))
    return next as T
  }
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) return value
  const next: Record<string, unknown> = {}
  seen.set(value, next)
  const record = value as Record<string, unknown>
  const seat = SEATS.find(one => record.runtime === one.runtime && (record.sessionId === one.id || record.id === one.id))
  for (const [key, entry] of Object.entries(record)) next[retold(key, seen)] = key === 'runtime' && seat ? seat.to : retold(entry, seen)
  return next as T
}

/** The seats go by what they are in this Team: two attempts and a judge. */
const NAMES: Readonly<Record<string, string>> = { [PICK_TILES[0]!]: 'Attempt A', [PICK_TILES[1]!]: 'Attempt B', [JUDGE]: 'Judge' }
const named = (partial: Partial<AppSnapshot>): Partial<AppSnapshot> => ({ ...partial,
  ...(partial.models ? { models: partial.models.map((model, index) => ({ ...model, displayName: MODELS[index] ?? model.displayName })) } : {}),
  ...(partial.teams ? { teams: new Map([...partial.teams].map(([id, team]) => [id, { ...team, nicknames: { ...team.nicknames, ...NAMES } }])) } : {}),
  ...(partial.goals ? { goals: new Map([...partial.goals].map(([id, goal]) => [id, goal.board ? { ...goal, board: { ...goal.board, nicknames: { ...goal.board.nicknames, ...NAMES } } } : goal])) } : {}),
})

export const homePickStore = (theme: 'light' | 'dark') => {
  const store = raceStore(theme)
  // What the race holds now, and whatever a later stage patches in, both read as this story.
  const patch = store.patch.bind(store)
  const tell = (partial: Partial<AppSnapshot>) => named(retold(partial))
  store.patch = partial => patch(tell(partial))
  const { sessions, teams, goals, flowExecutions, boardEvidence, workbench, layout, models, history, approvals, inbox, findings, findingRuns } = store.getSnapshot()
  patch(tell({ sessions, teams, goals, flowExecutions, boardEvidence, workbench, layout, models, history, approvals, inbox, findings, findingRuns,
    workspace: { path: STORY.root, name: STORY.project, lastOpenedAt: Date.now() }, workspaces: [{ path: STORY.root, name: STORY.project, lastOpenedAt: Date.now() }] }))
  const peers = store.teamPeers.bind(store)
  store.teamPeers = async room => retold(await peers(room)).map((peer, index) => ({ ...peer, agent: AGENTS[index] ?? peer.agent, model: MODELS[index] ?? peer.model }))
  // A tile finds its seat's model by name in the catalogue every agent offers, so the catalogue lists the same three names.
  const offered = store.modelsFor.bind(store)
  store.modelsFor = (async (...args: Parameters<typeof offered>) => (await offered(...args)).map((model, index) => MODELS[index] ? { ...model, id: MODELS[index], displayName: MODELS[index] } : model)) as typeof store.modelsFor
  store.notice = () => {}
  // The picture opens on the pick, as its still does.
  store.stage(3)
  return store
}

/* Seconds into the loop: [build level of A, build level of B, stage]. It opens on the pick, which is the picture the
   page shows before this scene has loaded, holds it, then plays from the start: both draft, A finishes, B finishes,
   the judge reads, the pick. */
const TIMELINE: ReadonlyArray<readonly [number, number, number, RaceStage]> = [
  [0.0, 3, 3, 3], [4.0, 1, 1, 0], [5.4, 2, 1, 0], [6.4, 3, 2, 1], [7.8, 3, 3, 2], [9.6, 3, 3, 3],
]
const LOOP = 19
const SETTLED = TIMELINE[TIMELINE.length - 1]!
type Guest = Window & { build?: (level: number) => void }

const Themed = ({ children }: { children: ReactNode }) => { useTheme(); return children }

export const HomePickScene = ({ store, motion, narrow = false }: { store: ReturnType<typeof homePickStore>; motion?: 'reduce'; narrow?: boolean }) => {
  const started = useRef(performance.now())
  const shown = useRef(false)
  useEffect(() => {
    const built = new WeakMap<Window, number>()
    let stage: RaceStage | null = null
    const apply = ([, levelA, levelB, next]: readonly [number, number, number, RaceStage]) => {
      for (const frame of document.querySelectorAll('iframe')) {
        const page = frame.getAttribute('src') ?? ''
        const level = page.endsWith(HOME_PAGES.a) ? levelA : page.endsWith(HOME_PAGES.b) ? levelB : null
        const guest = frame.contentWindow as Guest | null
        if (level === null || !guest?.build || built.get(guest) === level) continue
        guest.build(level)
        built.set(guest, level)
      }
      if (next !== stage) { stage = next; store.stage(next) }
    }
    // The page says when the picture comes on screen: the loop starts then, on the pick.
    const seen = (event: MessageEvent) => { if (event.data?.type === 'visible' && event.data.value === true && !shown.current) { shown.current = true; started.current = performance.now() } }
    window.addEventListener('message', seen)
    const tick = () => {
      if (motion === 'reduce') return apply(SETTLED)
      const at = ((performance.now() - started.current) / 1000) % LOOP
      apply([...TIMELINE].reverse().find(([from]) => from <= at) ?? TIMELINE[0]!)
    }
    tick()
    const timer = window.setInterval(tick, 200)
    return () => { window.clearInterval(timer); window.removeEventListener('message', seen) }
  }, [store, motion])
  const view = { kind: 'room' as const, room: PREVIEW_ROOM, framePage: 'room' as const, chatLayout: 'side-by-side' as const,
    // A phone-wide window shows one attempt at a time: the picked one.
    sideBySide: { tiles: PICK_TILES, focused: PICK_TILES[narrow ? 1 : 0], modes: Object.fromEntries(PICK_TILES.map(key => [key, 'browser' as const])) } }
  return <div data-home-pick className="relative h-full bg-background text-foreground">
    <StoreProvider store={store}>
      <MountProvider scope={{ area: 'main', id: 'team-room', view }}>
        <KeyboardHereContext.Provider value={false}>
          <Themed><TeamFramePreview room={PREVIEW_ROOM} view={view} railOpen={false} sidebar={<Sidebar onOpenSettings={() => {}} onOpenAgents={() => {}} onOpenTeams={() => {}} onOpenUsage={() => {}} onBrowseFolders={() => {}} onSignIn={() => {}} onSearch={() => {}} />} /></Themed>
        </KeyboardHereContext.Provider>
      </MountProvider>
    </StoreProvider>
  </div>
}
