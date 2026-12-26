import { expect, it } from 'vitest'
import { HOME_PAGES } from '../../site-demo/home-pages'
import { homeDrawn } from '../../site-demo/home-ready'
import { short, STORY } from '../../site-demo/home-story'
import { HOME_ROOM, SETTLED, teamAt } from '../../site-demo/home-team'
import { SCENES } from '../../site-demo/scenes'

const HOME = Object.keys(SCENES).filter(name => name.startsWith('home-'))

it('gives each wide picture of the home page a phone-wide twin, and each row of two one height', () => {
  const wide = HOME.filter(name => !name.endsWith('-narrow'))
  expect(wide).toEqual(['home-team', 'home-race', 'home-limits', 'home-switch', 'home-point', 'home-walkthrough'])
  // The table of plans needs all of its width to show whole addresses, so it alone is wide with no twin.
  for (const name of wide.filter(name => SCENES[name as keyof typeof SCENES].width > 440 && name !== 'home-limits')) {
    const twin = SCENES[`${name}-narrow` as keyof typeof SCENES]
    expect(twin, name).toBeDefined()
    expect(twin.width, name).toBeLessThanOrEqual(520)
  }
  // Two pictures that share a row end on one line.
  expect(SCENES['home-limits'].height).toBe(SCENES['home-switch'].height)
  expect(SCENES['home-point'].height).toBe(SCENES['home-walkthrough'].height)
})

it('walks the Team from the first write to the step that waits for a person', () => {
  const run = (stage: 0 | 1 | 2 | 3 | 4) => [...teamAt(stage, 1_800_000_000_000).flowExecutions!.values()][0]!
  expect(run(0).rounds.map(round => round.role)).toEqual(['write'])
  expect(run(1).rounds.map(round => round.role)).toEqual(['write', 'check', 'review'])
  expect(run(SETTLED).rounds.map(round => round.role)).toEqual(['write', 'check', 'review', 'write', 'check', 'review', 'merge'])
  expect(run(SETTLED).rounds.at(-1)).toMatchObject({ role: 'merge', state: 'running', seats: [] })
  // Codex holds the seat that writes and Claude Code the one that reads: the pair New Team can seat.
  const settled = teamAt(SETTLED, 1_800_000_000_000)
  expect(settled.goals!.get(HOME_ROOM)!.members.map(seat => [seat.session.runtime, seat.role])).toEqual([['codex', 'write'], ['claude', 'review']])
  expect(settled.goals!.get(HOME_ROOM)!.activity).toBe('needs-you')
  // The story has no pull request, so both reviews are kept on the desk: the page then reads "This desk only", as the app does.
  expect([...settled.findingRuns!.values()][0]).toMatchObject({ publication: 'local', rounds: [{ round: 3, state: 'local', pr: null, cards: [3] }, { round: 6, state: 'local', pr: null, cards: [6] }] })
  expect(settled.goals!.get(HOME_ROOM)!.board.intents.filter(card => card.role === 'review').map(card => card.note)).toEqual([STORY.sentBack, STORY.approved])
  expect(teamAt(0, 1_800_000_000_000).findingRuns!.size).toBe(0)
  // Each check is kept with the commit it ran on, and the second ran on the repair.
  expect(settled.boardEvidence!.get(HOME_ROOM)!.cards.map(card => card.facts[0]!.record.fact).map(fact => fact.kind === 'check' ? [fact.run, short(fact.at ?? '')] : null))
    .toEqual([[STORY.test, short(STORY.first)], [STORY.test, short(STORY.repaired)]])
})

it('serves the page the annotation picture points at from a file beside the demo', () => {
  const served = Object.keys(import.meta.glob('../../site-demo/public/home/*.html')).map(path => path.replace('../../site-demo/public/', ''))
  expect(Object.values(HOME_PAGES).sort()).toEqual(served.sort())
})

it('knows when each home scene has drawn, so none says it is ready over an empty window', () => {
  for (const name of HOME) expect(homeDrawn(name as keyof typeof SCENES), name).toBeTypeOf('function')
  // The older scenes say they are ready as they always did.
  expect(homeDrawn('hero-race')).toBeNull()
  const root = document.createElement('div')
  expect(homeDrawn('home-team')!(root)).toBe(false)
  root.innerText = 'Add a waitlist for full classes\nA decision is waiting\nMerge\nNeeds you'
  expect(homeDrawn('home-team-narrow')!(root)).toBe(true)
})

it('opens the Team on the step that waits for a person, the picture its still shows', () => {
  const store = [...teamAt(SETTLED, 1_800_000_000_000).teams!.values()][0]!
  expect(store.intents.at(-1)).toMatchObject({ title: 'Merge into main', state: 'open', claim: null })
})
