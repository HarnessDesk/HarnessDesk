import { useMemo } from 'react'
import { RunAgain } from '../components/RunAgain'
import { runFixture } from './run-view-fixture'
import { RaceStart } from '../components/RaceStart'
import { StoreProvider } from '../state/context'
import { useTheme } from '../state/theme'
import { PREVIEW_ROOM } from './harness'
import { teamStartStore } from './frames-team-start'
import { comparisonVerdictStore } from './comparison-verdict-fixture'
import { TeamFramePreview } from './TeamFramePreview'
import { TEAM_START_POLICIES } from './team-start-fixture'
import { overviewTeamStore } from './team-overview-fixture'
import { PagePreview } from './page-preview'

/** Controlled reads and placeholder identities keep public evidence repeatable. */
export const RaceEntryFrames = () => {
  const scene = new URLSearchParams(location.search).get('race-entry')
  const store = useMemo(() => {
    if (scene === 'unstaffed') return overviewTeamStore('unstaffed')
    if (scene === 'tiles') {
      const own = comparisonVerdictStore('person')
      const snapshot = own.getSnapshot()
      const team = snapshot.teams.get(PREVIEW_ROOM)!
      const board = { ...team, intents: team.intents.filter(card => card.role === 'competitor').map(card => ({ ...card, state: 'open' as const, outcome: null, note: null })) }
      const goal = snapshot.goals.get(PREVIEW_ROOM)!
      Object.assign(snapshot, { theme: new URLSearchParams(location.search).get('theme') === 'dark' ? 'dark' : 'light',
        teams: new Map([[PREVIEW_ROOM, board]]), goals: new Map([[PREVIEW_ROOM, { ...goal, activity: 'working', board }]]),
        boardEvidence: new Map(), sessions: new Map([...snapshot.sessions].map(([key, session]) => [key, { ...session, turns: [] }])),
        flowExecutions: new Map([...snapshot.flowExecutions].map(([id, run]) => [id, { ...run, rounds: run.rounds.slice(0, 1).map(round => ({ ...round, state: 'running' })), document: run.document.format === 'agents'
          ? { ...run.document, flow: { ...run.document.flow, layout: TEAM_START_POLICIES.comparison.layout } } : run.document }])) })
      return own
    }
    const own = teamStartStore()
    return new Proxy(own, { get(target, key, receiver) {
      // An agent says what it starts with, which is what an attempt nobody chose a model for is named after.
      if (key === 'startModelFor' && scene === 'form') return async () => ({ model: 'opus', note: null, effort: null, effortLabel: null })
      if (key === 'flowSource' && scene === 'loading') return () => new Promise<string>(() => {})
      // A catalogue entry that carries its steps draws the graph at once, so the
      // loading scene reads an entry without them: only then is there nothing to draw.
      if (key === 'flowCatalog' && scene === 'loading') return (root: string) => target.flowCatalog(root).then(found => found.map(({ policy: _policy, ...entry }) => entry))
      if (key === 'flowExecutionSource') return () => scene === 'again-source' ? new Promise(() => {}) : Promise.resolve({ source: 'saved-flow', vars: {} })
      if (key === 'previewFlow' && (scene === 'loading' || scene?.startsWith('again-'))) return () => new Promise(() => {})
      const value = Reflect.get(target, key, receiver)
      return typeof value === 'function' ? value.bind(target) : value
    } })
  }, [scene])
  if (scene === 'unstaffed') return <PagePreview fixture={store} page={{ kind: 'teams', filter: 'active' }} />
  return <StoreProvider store={store}><RaceEntryScene scene={scene} /></StoreProvider>
}
const RaceEntryScene = ({ scene }: { readonly scene: string | null }) => {
  useTheme()
  return <div className="h-screen bg-background text-foreground">{scene === 'tiles'
    ? <TeamFramePreview room={PREVIEW_ROOM} view={{ kind: 'room', room: PREVIEW_ROOM }} />
    : scene?.startsWith('again-') ? <RunAgain execution={runFixture('stopped').execution} root="/work/storefront" sentence="Fix the cart total" onClose={() => {}} onStarted={() => {}} />
    : <RaceStart root="/work/storefront" task={scene === 'disabled' ? '' : 'Fix the cart total'} onClose={() => {}} />}</div>
}
