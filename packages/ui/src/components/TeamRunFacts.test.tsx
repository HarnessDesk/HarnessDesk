import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import { runFixture } from '../preview/run-view-fixture'
import { TeamRunFacts } from './TeamRunFacts'
import type { BoardEvidence } from '@harnessdesk/protocol'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
it('preserves the recorded brief, frozen base and only fresh checks and clean changes at the observed PR head', () => {
  const fixture = runFixture()
  const input = { ...fixture, execution: { ...fixture.execution, base: { remote: 'origin', branch: 'main', at: 'abc123' } },
    evidence: { room: fixture.execution.goal, stamp: 1, checks: [], refused: [], unreadable: null, cards: [{card:1,running:[],facts:[
      {record:{id:'pr',observedAt:4,fact:{kind:'pr',number:7,url:'https://example.com/pull/7',head:'head-a',state:'open'},checkout:{branch:'review/old'}},freshness:{state:'fresh'},by:null},
      {record:{id:'ci',observedAt:3,fact:{kind:'ci',at:'head-a',checks:[{name:'compile',state:'success'}]}},freshness:{state:'fresh'},by:null},
      {record:{id:'diff',observedAt:2,fact:{kind:'diff',to:'head-a',dirty:false,added:5,removed:2}},freshness:{state:'fresh'},by:null},
      {record:{id:'stale',observedAt:6,fact:{kind:'ci',at:'head-a',checks:[{name:'old',state:'failure'}]}},freshness:{state:'stale'},by:null},
      {record:{id:'other',observedAt:7,fact:{kind:'ci',at:'other-head',checks:[{name:'other',state:'pending'}]}},freshness:{state:'fresh'},by:null},
    ]}] } as unknown as BoardEvidence }
  const container = document.createElement('div'), root = createRoot(container)
  try {
    act(() => root.render(<TeamRunFacts input={input} number={1} at="head-a" />))
    act(() => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Record details'))!.click())
    for (const words of [fixture.execution.brief!, 'origin · main · abc123', '1 success', '5', '2']) expect(container.textContent).toContain(words)
    expect(container.textContent).not.toContain('failure')
    expect(container.textContent).not.toContain('pending')
    expect(container.querySelector('[data-slot="card"]')).toBeNull()
  } finally {act(() => root.unmount())}
})

it('keeps the origin description and its Open action on Started by', () => {
  const fixture = runFixture()
  const container = document.createElement('div'), root = createRoot(container)
  try {
    act(() => root.render(<TeamRunFacts input={fixture} number={1} at="head-a" originNote="From the pull request" originAction={<button type="button">Open origin</button>} />))
    act(() => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Record details'))!.click())
    const row = [...container.querySelectorAll('[data-slot="summary-item"]')].find(one => one.textContent?.includes('Started by'))
    expect(row?.textContent).toContain('From the pull request')
    expect(row?.querySelector('button')?.textContent).toBe('Open origin')
  } finally { act(() => root.unmount()) }
})

it('names a revision by its first seven characters and keeps the whole hash as the title', () => {
  const fixture = runFixture()
  const revision = 'f'.repeat(40)
  const container = document.createElement('div'), root = createRoot(container)
  try {
    act(() => root.render(<TeamRunFacts input={{ ...fixture, execution: { ...fixture.execution, revision } }} number={1} at="head-a" />))
    expect(container.textContent).not.toContain(`Revision ${revision}`)
    act(() => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Record details'))!.click())
    const row = [...container.querySelectorAll('[data-slot="summary-item"]')].find(one => one.querySelector('dt')?.textContent === 'Revision')
    expect(row?.querySelector('[data-slot="summary-value"]')?.textContent).toBe('fffffff')
    expect(row?.getAttribute('title')).toBe(revision)
  } finally { act(() => root.unmount()) }
})

it('keeps the first glance concise and puts the complete brief behind an explicit detail door', () => {
  const fixture = runFixture()
  const brief = 'A long task description. '.repeat(80)
  const container = document.createElement('div'), root = createRoot(container)
  try {
    act(() => root.render(<TeamRunFacts input={{ ...fixture, execution: { ...fixture.execution, brief } }} number={1} at={null} />))
    expect(container.textContent).not.toContain(brief)
    expect(container.textContent).not.toContain('Not recorded for this Run:')
    const labels = [...container.querySelectorAll('[aria-label="Team Run facts"] dt')].map(one => one.textContent)
    expect(labels).not.toContain('Run')
    expect(labels).not.toContain('No progress')
    act(() => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Record details'))!.click())
    expect(container.textContent).toContain(brief)
    const cost = [...container.querySelectorAll('[aria-label="Run record details"] [data-slot="summary-item"]')].find(one => one.querySelector('dt')?.textContent === 'Seat cost')
    expect(cost).toBeUndefined()
  } finally { act(() => root.unmount()) }
})


it('says which Run on the Flow row, keeps the flow file with the record details, and sets the brief as a paragraph', () => {
  const fixture = runFixture()
  const container = document.createElement('div'), root = createRoot(container)
  try {
    act(() => root.render(<TeamRunFacts input={{ ...fixture, execution: { ...fixture.execution, brief: 'Retry the checkout call.' } }} number={1} at={null} flowFile={<button>Flow file</button>} />))
    const flow = [...container.querySelectorAll('[aria-label="Team Run facts"] [data-slot="summary-item"]')].find(one => one.querySelector('dt')?.getAttribute('title') === 'Flow')
    expect(flow?.querySelector('[data-slot="summary-action"]')?.textContent).toBe('Run 1')
    expect(flow?.querySelector('button')).toBeNull()
    act(() => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Record details'))!.click())
    const details = container.querySelector('[aria-label="Run record details"]')!
    expect([...details.querySelectorAll('dt')].map(one => one.textContent)).not.toContain('Brief')
    expect([...details.querySelectorAll('[data-slot="summary-item"]')].find(one => one.querySelector('dt')?.textContent === 'Flow')?.querySelector('button')?.textContent).toBe('Flow file')
    expect(details.textContent).not.toContain('Retry the checkout call.')
    expect(container.querySelector('[data-slot="tool-prose"]')?.textContent).toBe('Retry the checkout call.')
  } finally { act(() => root.unmount()) }
})

it('leaves the state to the card head and says no elapsed time it did not measure', () => {
  const fixture = runFixture()
  const execution = { ...fixture.execution, state: 'stalled' as const, startedAt: undefined, rounds: [fixture.execution.rounds[0]!],
    findings: { ...fixture.execution.findings!, budget: { rounds: 4, withoutProgress: 2 }, closedRounds: [], idleRounds: 0 } }
  const container = document.createElement('div'), root = createRoot(container)
  try {
    act(() => root.render(<TeamRunFacts input={{ ...fixture, execution }} number={1} at={null} />))
    const value = (label: string) => [...container.querySelectorAll('[aria-label="Team Run facts"] [data-slot="summary-item"]')].find(one => one.querySelector('dt')?.textContent === label)?.querySelector('[data-slot="summary-value"]')?.textContent
    expect(value('State')).toBeUndefined()
    expect(value('Progress')).toBe('Round 1 of 1')
    expect(value('Elapsed')).toBeUndefined()
    expect(value('Started')).toBeUndefined()
    expect(value('Rounds')).toBeUndefined()
  } finally { act(() => root.unmount()) }
})

it('keeps execution identity and the chooser available when there are multiple Runs', () => {
  const container = document.createElement('div'), root = createRoot(container)
  try {
    act(() => root.render(<TeamRunFacts input={runFixture()} number={2} chooser={<button>Choose Run</button>} at={null} />))
    const row = [...container.querySelectorAll('[aria-label="Team Run facts"] [data-slot="summary-item"]')].find(one => one.querySelector('dt')?.textContent === 'Flow')
    expect(row?.textContent).toContain(runFixture().execution.document.flow.name)
    expect(row?.querySelector('button')?.textContent).toBe('Choose Run')
  } finally { act(() => root.unmount()) }
})

it('names a folder by its last part but says a Run target whole', () => {
  const fixture = runFixture()
  const container = document.createElement('div'), root = createRoot(container)
  const atRow = () => [...container.querySelectorAll('[data-slot="summary-item"]')].find(row => row.textContent?.startsWith('At'))
  try {
    act(() => root.render(<TeamRunFacts input={fixture} number={1} at="/work/acme/worktree-retry" />))
    expect(atRow()?.textContent).toBe('Atworktree-retry')
    act(() => root.render(<TeamRunFacts input={fixture} number={1} at="abc1234 on branch feature/retry" />))
    expect(atRow()?.textContent).toBe('Atabc1234 on branch feature/retry')
    act(() => root.render(<TeamRunFacts input={fixture} number={1} at={'C:\\work\\retry'} />))
    expect(atRow()?.textContent).toBe('Atretry')
    act(() => root.render(<TeamRunFacts input={fixture} number={1} at="/work/acme/my retry" />))
    expect(atRow()?.textContent).toBe('Atmy retry')
  } finally {act(() => root.unmount())}
})

it('counts a write and its review as one round, the way the Flow and its start dialog count them (#2322)', () => {
  const fixture = runFixture()
  const flow = { version: 2 as const, name: 'Write and review', inputs: [], messaging: 'board-only' as const, wait: 240, budget: { rounds: 7, withoutProgress: 2 },
    roles: [
      { id: 'fixer', kind: 'agent' as const, uses: ['implementer'], seats: [], isolate: false, grant: 'edit' as const, independentOf: [] },
      { id: 'reviewer', kind: 'agent' as const, uses: ['code-reviewer'], seats: [], isolate: false, grant: 'read' as const, independentOf: ['fixer'] },
      { id: 'referee', kind: 'person' as const, outcomes: ['merged', 'dropped'] },
    ],
    rules: [
      { id: 'review-it', on: 'fixer', when: { every: ['committed'] }, then: { role: 'reviewer', title: 'Review the committed change' } },
      { id: 'fix-again', on: 'reviewer', when: { any: ['request-changes'] }, then: { role: 'fixer', title: 'Answer the reviews' } },
      { id: 'hand-to-the-person', on: 'reviewer', when: { every: ['approve'] }, then: { role: 'referee', title: 'Merge the reviewed change into {{merge.into}}' } },
    ],
    seed: { role: 'fixer', title: 'Fix the cart' } }
  const round = (n: number, role: string, state: 'running' | 'closed') => ({ n, role, cards: [n], seats: [], evidence: [], cause: n === 1 ? 'seed' : 'rule', state })
  const progress = (roles: readonly string[]) => {
    const execution = { ...fixture.execution, document: { format: 'agents' as const, flow },
      rounds: roles.map((role, i) => round(i + 1, role, i === roles.length - 1 ? 'running' : 'closed')),
      findings: { ...fixture.execution.findings!, budget: { rounds: 7, withoutProgress: 2 }, closedRounds: [], idleRounds: 0 } }
    const container = document.createElement('div'), root = createRoot(container)
    try {
      act(() => root.render(<TeamRunFacts input={{ ...fixture, execution }} number={1} at={null} />))
      return [...container.querySelectorAll('[aria-label="Team Run facts"] [data-slot="summary-item"]')].find(one => one.querySelector('dt')?.textContent === 'Progress')?.querySelector('[data-slot="summary-value"]')?.textContent
    } finally { act(() => root.unmount()) }
  }
  // Seven engine rounds are three writes, three reviews and the handoff: up to three rounds.
  expect(progress(['fixer'])).toBe('Round 1 of 3')
  expect(progress(['fixer', 'reviewer'])).toBe('Round 1 of 3')
  // The person's card closes the round its review opened; it is not a round of its own.
  expect(progress(['fixer', 'reviewer', 'referee'])).toBe('Round 1 of 3')
  expect(progress(['fixer', 'reviewer', 'fixer', 'reviewer'])).toBe('Round 2 of 3')
  // The final repair after the third review answers that round; it is not a fourth.
  expect(progress(['fixer', 'reviewer', 'fixer', 'reviewer', 'fixer', 'reviewer'])).toBe('Round 3 of 3')
  expect(progress(['fixer', 'reviewer', 'fixer', 'reviewer', 'fixer', 'reviewer', 'fixer'])).toBe('Round 3 of 3')
})

it('keeps the Flow on one line beside the run picker, whole on hover while it is cut (#2831)', () => {
  const container = document.createElement('div'), root = createRoot(container)
  try {
    act(() => root.render(<TeamRunFacts input={runFixture()} number={1} at={null} />))
    const row = [...container.querySelectorAll('[data-slot="summary-item"]')].find(one => one.querySelector('dt')?.textContent === 'Flow')!
    const name = row.querySelector<HTMLElement>('[data-slot="summary-value"] .truncate')
    expect(name).not.toBeNull()
    Object.defineProperties(name!, { scrollWidth: { value: 200 }, clientWidth: { value: 80 } })
    act(() => { name!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(name!.title).toBe(name!.textContent)
  } finally { act(() => root.unmount()) }
})
