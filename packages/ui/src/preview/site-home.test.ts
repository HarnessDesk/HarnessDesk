import { expect, it } from 'vitest'
import { runtimeId, sessionKey } from '@harnessdesk/protocol'
import { HOME_PAGE_URLS, HOME_PAGES } from '../../site-demo/home-pages'
import { homePickStore, PICK_TILES } from '../../site-demo/home-pick'
import { homeDrawn } from '../../site-demo/home-ready'
import { short, STORY } from '../../site-demo/home-story'
import { HOME_ROOM, SETTLED, teamAt } from '../../site-demo/home-team'
import { SCENES } from '../../site-demo/scenes'

const HOME = Object.keys(SCENES).filter(name => name.startsWith('home-'))

it('gives every picture of the home page a phone-wide twin', () => {
  const wide = HOME.filter(name => !name.endsWith('-narrow'))
  expect(wide).toEqual(['home-team', 'home-pick', 'home-limits', 'home-switch', 'home-point', 'home-walkthrough', 'home-assistant'])
  for (const name of wide) {
    const twin = SCENES[`${name}-narrow` as keyof typeof SCENES]
    expect(twin, name).toBeDefined()
    // A twin is never wider than the picture it stands in for; the table of plans needs all of its width to show whole addresses.
    expect(twin.width, name).toBeLessThanOrEqual(name === 'home-limits' ? 588 : 520)
  }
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
  // Each check is kept with the commit it ran on, and the second ran on the repair.
  expect(settled.boardEvidence!.get(HOME_ROOM)!.cards.map(card => card.facts[0]!.record.fact).map(fact => fact.kind === 'check' ? [fact.run, short(fact.at ?? '')] : null))
    .toEqual([[STORY.test, short(STORY.first)], [STORY.test, short(STORY.repaired)]])
})

it('retells the race as two Codex attempts judged by Claude Code, in the story\'s words', () => {
  const store = homePickStore('light')
  const snapshot = store.getSnapshot()
  expect(PICK_TILES).toEqual([sessionKey(runtimeId('codex'), 'c1'), sessionKey(runtimeId('codex'), 'k1')])
  for (const key of PICK_TILES) expect(snapshot.sessions.get(key)?.runtime, key).toBe('codex')
  expect(snapshot.sessions.get(sessionKey(runtimeId('claude'), 'x1'))?.runtime).toBe('claude')
  const said = JSON.stringify([...snapshot.sessions.values(), ...snapshot.teams.values(), ...snapshot.goals.values()])
  for (const word of ['3D game', 'Sky Rally', 'Ninth Wave', 'demo-client']) expect(said).not.toContain(word)
  expect(said).toContain('The page for a full class')
  // The agents keep their own names: only the seats changed hands.
  expect(snapshot.runtimes.map(one => [one.id, one.presentation.name])).toEqual([['codex', 'Codex'], ['claude', 'Claude Code'], ['cursor', 'Cursor']])
})

it('serves both attempts\' pages from files beside the demo', () => {
  const served = Object.keys(import.meta.glob('../../site-demo/public/home/*.html')).map(path => path.replace('../../site-demo/public/', ''))
  expect(Object.values(HOME_PAGES).sort()).toEqual(served.sort())
  expect(Object.values(HOME_PAGE_URLS).sort()).toEqual(Object.values(HOME_PAGES).sort())
  for (const address of Object.keys(HOME_PAGE_URLS)) expect(address).toMatch(/^http:\/\/localhost:300[02]0\/class\/wheel-saturday$/)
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
