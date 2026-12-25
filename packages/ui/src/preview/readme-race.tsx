/** The README's race: two Seats build the same brief Side by side, each in its own Browser, and the judge picks one. */
import { useEffect, useMemo, type ReactNode } from 'react'
import { sessionBrowserProfile, type Session, type SessionKey } from '@harnessdesk/protocol'
import { MountProvider } from '../panels/mount'
import { KeyboardHereContext, StoreProvider } from '../state/context'
import { browserView } from '../state/layout'
import { mountedViews, replaceView } from '../state/workbench'
import { useTheme } from '../state/theme'
import type { AppSnapshot, AppStore } from '../state/store'
import { comparisonVerdictStore } from './comparison-verdict-fixture'
import { PREVIEW_ROOM } from './harness'
import { PREVIEW_ROOT } from './sidebar-fixture'
import { README_RACE_RUNTIMES } from './readme-names'
import { SIDE_BY_SIDE_KEYS, SIDE_BY_SIDE_MEMBERS } from './side-by-side-fixture'
import { Sidebar } from '../components/Sidebar'
import { TeamFramePreview } from './TeamFramePreview'

/** Each Seat's lane serves its attempt on the lane's first port. */
export const README_RACE_URLS = { 'lane-alpha': 'http://localhost:30000/', 'lane-beta': 'http://localhost:30020/' } as const
const LANES = Object.keys(README_RACE_URLS) as (keyof typeof README_RACE_URLS)[]
/** The fixture names its Browsers for their Seat's session, so the race reads that profile back to the lane it shows. */
const LANE_BY_PROFILE = Object.fromEntries(
  SIDE_BY_SIDE_MEMBERS.slice(0, 2).map((member, index) => [sessionBrowserProfile(member.runtime, member.id), LANES[index]!]),
) as Readonly<Record<string, keyof typeof README_RACE_URLS>>
const laneFor = (profile: string): keyof typeof README_RACE_URLS | undefined =>
  Object.hasOwn(LANE_BY_PROFILE, profile) ? LANE_BY_PROFILE[profile] : undefined
const BRIEF = 'Build a 3D game that plays itself, in the browser.'
/* Both games, both closing messages and the judge's words come from one real run of this brief, shortened. */
const ANSWERS = [
  'Sky Rally: a self-flying stunt plane races through golden rings, dodges pylons, and performs barrel rolls over an alpine lake.',
  'Ninth Wave: an axolotl in a yellow raincoat surfs one endless giant wave. It dodges rocks and kraken arms, launches spinning airs off the lip, and rides barrels that open under a different sky each time.',
]
const VERDICT = 'Picked Ninth Wave over Sky Rally for stronger originality, expressive autopilot…'
const RUNTIMES = README_RACE_RUNTIMES
/** A placeholder account: this page is a public picture, and the sidebar's footer names who new sessions run as. */
const ACCOUNTS = Object.fromEntries(RUNTIMES.map(one => [one.id, { signedIn: true, accounts: [{ kind: 'oauth', label: 'dev@example.com', email: 'dev@example.com' }] }])) as unknown as AppSnapshot['accountsByRuntime']
const MODELS = [{ id: 'model-a', displayName: 'Astra 6.3' }, { id: 'model-b', displayName: 'Opus 5.6' }, { id: 'model-c', displayName: 'Auto' }]

export type RaceStage = 0 | 1 | 2 | 3
type Stage = RaceStage
type Patchable = AppStore & { patch: (partial: Partial<AppSnapshot>) => void }

/** Who is still working at each stage: both, then only Beta, then neither while the judge reads, then the pick. */
const busyAt = (stage: Stage, index: number) => stage === 0 || (stage === 1 && index === 1) || (stage === 2 && index === 2)

const withStage = (base: AppSnapshot, picked: AppSnapshot, stage: Stage): Partial<AppSnapshot> => {
  const source = stage === 3 ? picked : base
  const sessions = new Map([...picked.sessions].map(([key, session]): [SessionKey, Session] => {
    const index = SIDE_BY_SIDE_KEYS.indexOf(key)
    if (index < 0 || index > 2) return [key, session]
    const busy = busyAt(stage, index)
    const turn = {
      id: `${key}-race`, status: busy ? 'inProgress' : 'completed',
      items: [
        { id: `${key}-race-u`, type: 'userMessage', content: [{ type: 'text', text: index === 2 ? 'Pick the better attempt.' : BRIEF }] },
        ...(busy ? [] : [{ id: `${key}-race-a`, type: 'assistantMessage', phase: 'final', text: index === 2 ? VERDICT : ANSWERS[index] }]),
      ],
    }
    return [key, { ...session, status: { type: busy ? 'active' as const : 'idle' as const }, settings: { ...session.settings, model: MODELS[index]!.id },
      turns: [turn] as unknown as typeof session.turns } as Session]
  }))
  return { sessions, teams: source.teams, goals: source.goals, flowExecutions: source.flowExecutions, boardEvidence: source.boardEvidence }
}

/** The fixture's judge reviews the first attempt and the second fails its check; in this race both held and the second was picked. */
const pickSecond = (snapshot: AppSnapshot): AppSnapshot => ({ ...snapshot, boardEvidence: new Map([...snapshot.boardEvidence].map(([room, evidence]) => {
  const second = evidence.cards.find(card => card.card === 2)?.facts.find(view => view.record.fact.kind === 'diff')?.record
  if (second?.fact.kind !== 'diff') return [room, evidence]
  const { checkout, fact: { to } } = second
  return [room, { ...evidence, cards: evidence.cards.map(card => ({ ...card, facts: card.facts.map(view => {
    const fact = view.record.fact
    if (fact.kind === 'review' && card.card === 5) return { ...view, record: { ...view.record, checkout, fact: { ...fact, at: to } } }
    return fact.kind === 'check' ? { ...view, record: { ...view.record, fact: { ...fact, exit: 0, tail: 'Tests passed' } } } : view
  }) })) }]
})) })

/** The Flow's revision is a short placeholder, so the Run's facts read as a revision and not a run of one character. */
const REVISION = '3f9a1c'
const shortRevision = (snapshot: AppSnapshot): AppSnapshot => ({ ...snapshot,
  flowExecutions: new Map([...snapshot.flowExecutions].map(([id, run]) => [id, run.revision ? { ...run, revision: REVISION } : run])) })

/** The race's own store, opened on the given theme; `stage` moves it through the race. */
export const raceStore = (theme: 'light' | 'dark'): Patchable & { stage: (stage: RaceStage) => void } => {
  const picked = comparisonVerdictStore('combined') as Patchable
  const before = comparisonVerdictStore('before').getSnapshot()
  const snapshot = picked.getSnapshot()
  const workbench = mountedViews(snapshot.workbench).reduce((current, { mounted }) => {
    const profile = mounted.view.kind === 'browser' ? mounted.view.profile : null
    const lane = profile ? laneFor(profile) : undefined
    return lane ? replaceView(current, mounted.id, browserView(README_RACE_URLS[lane], profile)) : current
  }, snapshot.workbench)
  /* The Board's cards keep their recorded attempt titles; name them for this brief. */
  const named = (snap: AppSnapshot): Pick<AppSnapshot, 'teams' | 'goals'> => {
    const rename = <T extends { intents: readonly { id: number; title: string; note?: string | null }[]; name?: string; root?: string }>(team: T): T => ({ ...team, name: '3D game comparison', root: PREVIEW_ROOT,
      /* The Seats go by the agents' names in the picture. */
      nicknames: Object.fromEntries(SIDE_BY_SIDE_KEYS.slice(0, RUNTIMES.length).map((key, index) => [key, RUNTIMES[index]!.name])),
      intents: team.intents.map(card => card.id <= 2 ? { ...card, title: BRIEF.replace(/\.$/, '') }
        : card.id === 5 && card.note ? { ...card, note: VERDICT } : card) })
    return {
      teams: new Map([...snap.teams].map(([id, team]) => [id, rename(team)])),
      goals: new Map([...snap.goals].map(([id, goal]) => [id, { ...goal, board: goal.board ? rename(goal.board) : goal.board,
        goal: { ...goal.goal, sentence: '3D game comparison', root: PREVIEW_ROOT } }])),
    }
  }
  const pickedNamed = pickSecond(shortRevision({ ...snapshot, ...named(snapshot) }))
  /* "Before" is recorded without browsers; keep this Team's checkouts so each tile keeps its lane. */
  const beforeNamed = shortRevision({ ...before, ...named(before), goals: new Map([...named(before).goals].map(([id, goal]) => [id, { ...goal, members: pickedNamed.goals.get(id)?.members ?? goal.members }])) })
  picked.patch({ theme, accountsByRuntime: ACCOUNTS, usage: [], runtimes: RUNTIMES, models: MODELS.map(model => ({ ...snapshot.models[0]!, ...model, description: '' })), workbench,
    ...withStage(beforeNamed, pickedNamed, 0) })
  const peers = picked.teamPeers.bind(picked)
  const catalog = MODELS.map(model => ({ ...snapshot.models[0]!, id: model.displayName, displayName: model.displayName, description: '' }))
  return Object.assign(picked, {
    // A tile shows its seat's model by name, so the catalogue every agent offers lists the same names: the Seats card then finds each seat's model.
    teamPeers: async () => (await peers(PREVIEW_ROOM)).map((peer, index) => ({ ...peer, agent: RUNTIMES[index]!.name, model: MODELS[index]!.displayName })),
    modelsFor: async () => catalog,
    stage: (stage: Stage) => picked.patch(withStage(beforeNamed, pickedNamed, stage)),
  })
}

/** Inside the race's own store, so the page needs no outer provider and `?theme` reaches the tiles. */
const Themed = ({ children }: { children: ReactNode }) => { useTheme(); return children }

/** The production Team frame, Side by side on both attempts' Browsers. */
export const RaceFrame = ({ store, focused = 0 }: { store: AppStore; /** The attempt a window too narrow for two shows. */ focused?: 0 | 1 }) => {
  const tiles = SIDE_BY_SIDE_KEYS.slice(0, 2)
  const view = { kind: 'room' as const, room: PREVIEW_ROOM, framePage: 'room' as const, chatLayout: 'side-by-side' as const,
    sideBySide: { tiles, focused: tiles[focused], modes: Object.fromEntries(tiles.map(key => [key, 'browser' as const])) } }
  return <StoreProvider store={store}>
    <MountProvider scope={{ area: 'main', id: 'team-room', view }}>
      <KeyboardHereContext.Provider value={false}>
        <Themed><TeamFramePreview room={PREVIEW_ROOM} view={view} railOpen={false} sidebar={<Sidebar onOpenSettings={() => {}} onOpenAgents={() => {}} onOpenTeams={() => {}} onOpenUsage={() => {}} onBrowseFolders={() => {}} onSignIn={() => {}} onSearch={() => {}} />} /></Themed>
      </KeyboardHereContext.Provider>
    </MountProvider>
  </StoreProvider>
}

export const ReadmeRace = () => {
  const store = useMemo(() => raceStore(new URLSearchParams(window.location.search).get('theme') === 'dark' ? 'dark' : 'light'), [])
  useEffect(() => {
    const receive = (event: Event) => store.stage((event as CustomEvent<Stage>).detail)
    window.addEventListener('readme-race-stage', receive)
    return () => window.removeEventListener('readme-race-stage', receive)
  }, [store])
  return <div data-readme-race className="h-screen bg-background text-foreground"><RaceFrame store={store} /></div>
}
