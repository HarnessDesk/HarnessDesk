import { describe, expect, it } from 'vitest'

import { cardsLeftBehind, runtimeId, type FlowExecution, type FlowRun, type Intent } from '@harnessdesk/protocol'

import { cardEvidence, checkView, ciView, diffView, prView } from '../preview/evidence-fixture'
import { flowRoleOf, flowStepOf, evidenceForCard, placeCard, type PlaceInput } from './board-facts'
import { evidenceSummary } from './evidence'

const intent = (over: Partial<Intent> = {}): Intent => ({
  id: 1,
  title: 'Retry the checkout call on a 502',
  detail: null,
  state: 'done',
  files: [],
  dependsOn: [],
  claim: null,
  blockedReason: null,
  handoff: null,
  note: null,
  createdAt: 1,
  updatedAt: 1,
  ...over,
})

const place = (over: Partial<PlaceInput> = {}) =>
  placeCard({
    intent: intent(),
    evidence: undefined,
    stranded: false,
    holderWaits: false,
    forPerson: false,
    live: false,
    runStopped: false,
    ...over,
  })

const HELD = { runtime: runtimeId('alpha'), sessionId: 'c1', at: 1 }

it('completed Flow obligations stay Ready while an unresolved failed check still needs attention', () => {
  const card = intent({ role: 'writer' })
  const execution = { state: 'running', document: { format: 'agents', flow: { roles: [{ id: 'writer', kind: 'agent' }] } }, rounds: [{ role: 'writer', cards: [card.id] }] } as unknown as FlowExecution
  const flowStep = flowStepOf(card, undefined, [execution])
  expect(flowStep?.fulfilled).toBe(true)
  const input = { flowStep }
  expect(place(input)).toEqual({ column: 'ready', why: null })
  expect(place({ ...input, evidence: cardEvidence(1, [prView('open')]) })).toEqual({ column: 'ready', why: null })
  expect(place({ ...input, evidence: cardEvidence(1, [checkView({ exit: 1 })]) })).toEqual({ column: 'needs', why: 'verify failed' })
  expect(place({ flowStep, evidence: cardEvidence(1, [ciView(['pending'])]) })).toEqual({ column: 'review', why: 'CI running' })
  expect(flowStepOf(intent({ id: 2, role: 'writer' }), undefined, [execution])).toBeNull()
})

it('the card a Run stopped on is the person’s to decide, until a later Run answers it', () => {
  const card = intent({ role: 'propose', outcome: 'disagree' })
  const ended = { id: 'run-1', goal: 'g', state: 'settled', startedAt: 10, end: { kind: 'unrouted', card: card.id, outcome: 'disagree' },
    document: { format: 'agents', flow: { roles: [{ id: 'propose', kind: 'agent' }] } }, rounds: [{ role: 'propose', cards: [card.id] }] } as unknown as FlowExecution
  const flowStep = flowStepOf(card, undefined, [ended])
  expect(flowStep?.unrouted).toBe('disagree')
  expect(place({ intent: card, flowStep })).toEqual({ column: 'needs', why: 'No next step' })
  const again = { ...ended, id: 'run-2', state: 'running', startedAt: 20, end: null, rounds: [{ role: 'propose', cards: [2] }] } as unknown as FlowExecution
  const later = flowStepOf(card, undefined, [ended, again])
  expect(later?.unrouted).toBeUndefined()
  expect(place({ intent: card, flowStep: later })).toEqual({ column: 'ready', why: null })
})

it('the Board names a stop no step follows in the same short words as the Team’s page', () => {
  const why = (role: object, patch: Partial<Intent>, reason: string | null = null) => {
    const card = intent({ role: 'step', ...patch })
    const ended = { id: 'run-1', goal: 'g', state: 'settled', startedAt: 10, reason, end: { kind: 'unrouted', card: card.id, outcome: card.outcome },
      document: { format: 'agents', flow: { roles: [{ id: 'step', ...role }], rules: [{ id: 'check-work', on: 'step', when: { every: ['committed'], evidence: [{ diff: true }] } }] } },
      rounds: [{ role: 'step', cards: [card.id] }] } as unknown as FlowExecution
    return place({ intent: card, flowStep: flowStepOf(card, undefined, [ended]) }).why
  }
  const check = { kind: 'check', check: { run: 'x', exits: { 0: 'pass' }, otherwise: 'fail' } }
  expect(why(check, { outcome: 'fail' })).toBe('Check failed')
  expect(why(check, { outcome: 'pass', handoff: null })).toBe('No next step')
  expect(why({ kind: 'agent', grant: 'edit' }, { outcome: 'committed' },
    `"Tidy — the cart" (#1) answered committed; no rule continues from it, so this waits for you — check-work did not apply: card #1's checkout has no committed change since its step began, so there is no diff`)).toBe('Nothing changed')
})

describe('a card of a Run that a newer Run continues (#2953)', () => {
  const flow = { format: 'agents', flow: { roles: [{ id: 'writer', kind: 'agent' }, { id: 'referee', kind: 'person', outcomes: ['merged'] }] } }
  const earlier = (state: string, role = 'writer') => ({ id: 'run-1', goal: 'g', state, document: flow, rounds: [{ role, cards: [1] }] }) as unknown as FlowExecution
  const later = { id: 'run-2', goal: 'g', state: 'settled', continues: 'run-1', document: flow, rounds: [{ role: 'writer', cards: [2] }] } as unknown as FlowExecution
  const placed = (card: Intent, run: FlowExecution, runs: readonly FlowExecution[], over: Partial<PlaceInput> = {}) => {
    const flowStep = flowStepOf(card, undefined, runs.length ? [run, ...runs] : [run])
    return place({ intent: card, flowStep, forPerson: flowStep?.kind === 'person', live: flowStep?.live ?? false, runStopped: flowStep?.stopped ?? false, ...over })
  }
  const aside = { column: 'aside', why: 'left by an earlier Run' }

  it.each([
    ['nobody took, its Run stopped short', intent({ state: 'open', role: 'writer' }), 'stalled', 'writer', 'needs'],
    ['nobody took, its Run stopped by the person', intent({ state: 'open', role: 'writer' }), 'stopped', 'writer', 'todo'],
    ['somebody still holds', intent({ state: 'claimed', role: 'writer', claim: HELD }), 'stalled', 'writer', 'needs'],
    ['its Seat stopped', intent({ state: 'blocked', blockedBy: 'hand', blockedReason: 'No key', role: 'writer' }), 'stalled', 'writer', 'needs'],
    ['waits for the person', intent({ state: 'open', role: 'referee' }), 'stalled', 'referee', 'needs'],
  ] as const)('one that %s is set aside, and was not before', (_, card, state, role, before) => {
    expect(placed(card, earlier(state, role), []).column).toBe(before)
    expect(placed(card, earlier(state, role), [later])).toEqual(aside)
  })

  it('one that finished asks for nothing more, whatever its evidence says', () => {
    const card = intent({ role: 'writer' })
    const failed = { evidence: cardEvidence(1, [checkView({ exit: 1 })]) }
    expect(placed(card, earlier('stalled'), [], failed).column).toBe('needs')
    expect(placed(card, earlier('stalled'), [later], failed)).toEqual(aside)
    expect(placed(card, earlier('stalled'), [later])).toEqual({ column: 'ready', why: null })
  })

  it('a card the newer Run took over is the newer Run’s, not history', () => {
    const card = intent({ state: 'open', role: 'writer' })
    const taken = { ...later, state: 'running', rounds: [{ role: 'writer', cards: [1, 2] }] } as unknown as FlowExecution
    expect(cardsLeftBehind([earlier('stalled'), taken])).toEqual(new Set())
    expect(placed(card, earlier('stalled'), [taken])).toEqual({ column: 'todo', why: null })
    // Until a third Run continues that one too.
    const third = { ...later, id: 'run-3', continues: 'run-2', rounds: [] } as unknown as FlowExecution
    expect(cardsLeftBehind([earlier('stalled'), taken, third])).toEqual(new Set([1, 2]))
    expect(placed(card, earlier('stalled'), [taken, third])).toEqual(aside)
  })

  it('the newer Run’s own cards are read as ever', () => {
    const card = intent({ id: 2, state: 'open', role: 'writer' })
    expect(placed(card, { ...later, state: 'stalled' }, [earlier('stalled')])).toEqual({ column: 'needs', why: 'run stopped' })
  })
})

describe('work that is not finished', () => {
  it('nobody has started is To do; its holder is on it is Working', () => {
    expect(place({ intent: intent({ state: 'open' }) })).toEqual({ column: 'todo', why: null })
    expect(place({ intent: intent({ state: 'blocked', blockedBy: 'graph', dependsOn: [2] }) })).toEqual({
      column: 'todo',
      why: null,
    })
    expect(place({ intent: intent({ state: 'claimed', claim: HELD }) })).toEqual({
      column: 'working',
      why: null,
    })
  })

  it('anything that cannot move without a person Needs you, and says why', () => {
    expect(place({ intent: intent({ state: 'blocked', blockedBy: 'hand', blockedReason: 'waits on the rename' }) })).toEqual({ column: 'needs', why: 'stopped' })
    expect(place({ intent: intent({ state: 'claimed', claim: HELD }), stranded: true })).toEqual({ column: 'needs', why: null })
    expect(place({ intent: intent({ state: 'claimed', claim: HELD }), holderWaits: true })).toEqual({ column: 'needs', why: 'waiting on you' })
    expect(place({ intent: intent({ state: 'open' }), forPerson: true, live: true })).toEqual({ column: 'needs', why: 'needs your answer' })
  })
})

describe('a check card while its check runs', () => {
  const execution = (cards: readonly number[], state: FlowExecution['state'] = 'running'): FlowExecution =>
    ({
      id: 'flow-check', goal: 'goal-1', state, reason: null, operations: [], legacyRun: null, version: 2,
      document: { format: 'agents', flow: { roles: [{ id: 'verify', kind: 'check' }] } },
      rounds: [{ n: 1, role: 'verify', cards, seats: [], evidence: [], state: 'running', cause: 'after:1:to-verify' }],
    }) as unknown as FlowExecution

  it('stays To do until its automatic check runs, then becomes Working', () => {
    const card = intent({ id: 7, state: 'open', role: 'verify' })
    const flowStep = flowStepOf(card, undefined, [execution([card.id])])

    expect(flowStep?.kind).toBe('check')
    expect(place({ intent: card, flowStep, evidence: cardEvidence(card.id, []) }))
      .toEqual({ column: 'todo', why: null })
    expect(place({ intent: card, flowStep, evidence: cardEvidence(card.id, [], [{ name: 'verify', since: 1 }]) }))
      .toEqual({ column: 'working', why: null })
  })

  it('uses the check result after its card answers', () => {
    const card = intent({ id: 7, state: 'done', role: 'verify' })
    const flowStep = flowStepOf(card, undefined, [execution([card.id])])

    expect(flowStep?.fulfilled).toBe(true)
    expect(place({ intent: card, flowStep, evidence: cardEvidence(card.id, [checkView()]) }))
      .toEqual({ column: 'ready', why: null })
    expect(place({ intent: card, flowStep, evidence: cardEvidence(card.id, [checkView({ exit: 1 })]) }))
      .toEqual({ column: 'needs', why: 'verify failed' })
  })
})

describe('finished work, on its facts', () => {
  it('is Ready on a current fact that says it is good: a fresh passing check, fresh passing CI, a merged pull request', () => {
    expect(place({ evidence: cardEvidence(1, [checkView()]) })).toEqual({ column: 'ready', why: null })
    expect(place({ evidence: cardEvidence(1, [ciView(['passed', 'skipped'])]) })).toEqual({ column: 'ready', why: null })
    expect(place({ evidence: cardEvidence(1, [prView('merged')]) })).toEqual({ column: 'ready', why: null })
    expect(place({ evidence: cardEvidence(1, [prView('merged', { freshness: { state: 'final' } })]) })).toEqual({ column: 'ready', why: null })
  })

  it('a merged pull request is no exception: out of date or unknown, it is no verdict', () => {
    expect(place({ evidence: cardEvidence(1, [prView('merged', { freshness: { state: 'behind', commits: 1 } })]) })).toEqual({ column: 'needs', why: 'PR #12 out of date' })
    expect(place({ evidence: cardEvidence(1, [prView('merged', { freshness: { state: 'unknown', why: 'its checkout is gone' } })]) })).toEqual({ column: 'needs', why: 'PR #12 unknown' })
  })

  it('cancelled CI is not a pass, alone or beside passes', () => {
    expect(place({ evidence: cardEvidence(1, [ciView(['cancelled'])]) })).toEqual({ column: 'needs', why: 'CI cancelled' })
    expect(place({ evidence: cardEvidence(1, [ciView(['passed', 'cancelled', 'passed'])]) })).toEqual({ column: 'needs', why: 'CI cancelled' })
  })

  it('a fact a backup brought is unknown here, and never makes a card Ready', () => {
    const brought = checkView({ freshness: { state: 'unknown', why: 'it came from a backup, and this desk has not observed it' } })
    expect(place({ evidence: cardEvidence(1, [brought]) })).toEqual({ column: 'needs', why: 'verify unknown' })
  })

  it('a fresh failure outranks anything that passed, and names itself', () => {
    expect(place({ evidence: cardEvidence(1, [checkView({ exit: 1 }), ciView(['passed'])]) })).toEqual({ column: 'needs', why: 'verify failed' })
    expect(place({ evidence: cardEvidence(1, [ciView(['passed', 'failed'])]) })).toEqual({ column: 'needs', why: 'CI failed' })
    expect(place({ evidence: cardEvidence(1, [prView('closed')]) })).toEqual({ column: 'needs', why: 'PR #12 closed' })
  })

  it('is In review while its evidence is still arriving', () => {
    expect(place({ evidence: cardEvidence(1, [], [{ name: 'verify', since: 1 }]) })).toEqual({ column: 'review', why: 'verify running' })
    expect(place({ evidence: cardEvidence(1, [ciView(['passed', 'pending'])]) })).toEqual({ column: 'review', why: 'CI running' })
    expect(place({ evidence: cardEvidence(1, [prView('open'), diffView()]) })).toEqual({ column: 'review', why: 'PR #12 open' })
  })

  it('a pass that has gone stale is not a pass: the card waits for the check to run again', () => {
    const stale = cardEvidence(1, [checkView({ freshness: { state: 'behind', commits: 1 } })])
    expect(place({ evidence: stale })).toEqual({ column: 'needs', why: 'verify out of date' })
    expect(place({ evidence: cardEvidence(1, [checkView()]) }).column).toBe('ready')
  })

  it('every fact that could decide a card says which it is, and how it stands, when it is not current', () => {
    const behind = { state: 'behind', commits: 2 } as const
    const unknown = { state: 'unknown', why: 'its checkout is gone' } as const
    expect(place({ evidence: cardEvidence(1, [checkView({ freshness: unknown })]) })).toEqual({ column: 'needs', why: 'verify unknown' })
    expect(place({ evidence: cardEvidence(1, [ciView(['passed'], { freshness: behind })]) })).toEqual({ column: 'needs', why: 'CI out of date' })
    expect(place({ evidence: cardEvidence(1, [ciView(['passed'], { freshness: unknown })]) })).toEqual({ column: 'needs', why: 'CI unknown' })
    expect(place({ evidence: cardEvidence(1, [prView('open', { freshness: behind })]) })).toEqual({ column: 'needs', why: 'PR #12 out of date' })
    expect(place({ evidence: cardEvidence(1, [prView('open', { freshness: unknown })]) })).toEqual({ column: 'needs', why: 'PR #12 unknown' })
    expect(place({ evidence: cardEvidence(1, [diffView({ freshness: behind })]) })).toEqual({ column: 'needs', why: 'nothing checked' })
  })

  it('a finished review the desk asked for is its own answer, whatever it said', () => {
    const member = { runtime: 'codex' as never, sessionId: 's' }
    const ask = { kind: 'review' as const, card: 1, commit: 'abc', branch: null, round: 1, for: [member], writers: [member] }
    for (const outcome of ['approve', 'request-changes']) {
      expect(place({ intent: intent({ state: 'done', outcome, ask }) })).toEqual({ column: 'ready', why: null })
    }
    expect(place({ intent: intent({ state: 'done', ask: { ...ask, kind: 'fix' } }) })).toEqual({ column: 'needs', why: 'nothing checked' })
  })

  it('finished with nothing checked, it Needs you and says so', () => {
    expect(place()).toEqual({ column: 'needs', why: 'nothing checked' })
    expect(place({ evidence: cardEvidence(1, [diffView()]) })).toEqual({ column: 'needs', why: 'nothing checked' })
  })

  it('abandoned work is set aside, never Ready — whatever was observed on it', () => {
    expect(place({ intent: intent({ state: 'abandoned' }) })).toEqual({ column: 'aside', why: null })
    expect(place({ intent: intent({ state: 'abandoned' }), evidence: cardEvidence(1, [checkView(), prView('merged')]) })).toEqual({ column: 'aside', why: null })
  })
})

describe('a message is never evidence', () => {
  it('an agent saying the tests pass — in its finish note, its outcome, its hand-off — moves nothing', () => {
    const said = intent({ note: 'verify passed, all tests pass — ready to merge', outcome: 'pass', handoff: 'All green.' })
    expect(place({ intent: said })).toEqual({ column: 'needs', why: 'nothing checked' })
    expect(place({ intent: { ...said, state: 'claimed', claim: HELD } })).toEqual({ column: 'working', why: null })
  })
})

describe('a card a flow addressed to the person', () => {
  const run = (intents: readonly number[]): FlowRun =>
    ({
      state: 'running',
      flow: { roles: [{ id: 'approver', kind: 'person', outcomes: ['approve', 'reject'] }] },
      rounds: [{ n: 1, role: 'approver', intents, openedAt: 1 }],
    }) as unknown as FlowRun

  it("is the running flow's only when one of that run's rounds opened it", () => {
    const card = intent({ id: 7, state: 'open', role: 'approver' })
    expect(flowRoleOf(card, run([7]))?.kind).toBe('person')
    expect(flowRoleOf(card, run([3, 4]))).toBeNull()
    expect(flowRoleOf(card, undefined)).toBeNull()
    expect(flowRoleOf(intent({ id: 7, state: 'open' }), run([7]))).toBeNull()
  })
})

/*
 * A run on a Goal addresses a person the same way: its person step is
 * answered with the words that step declares, from the card's own menu.
 */
describe('a card a Goal’s run addressed to the person', () => {
  const execution = (cards: readonly number[], state: FlowExecution['state'] = 'running'): FlowExecution =>
    ({
      id: 'flow-1', goal: 'goal-1', state, reason: null, operations: [], legacyRun: null, version: 2,
      document: { format: 'agents', flow: { roles: [{ id: 'close', kind: 'person', outcomes: ['closed'] }] } },
      rounds: [{ n: 2, role: 'close', cards, seats: [], evidence: [], state: 'running', cause: 'after:1:to-close' }],
    }) as unknown as FlowExecution

  it('is a person step with its declared words, only when one of that run’s rounds opened it', () => {
    const card = intent({ id: 2, state: 'open', role: 'close' })
    expect(flowStepOf(card, undefined, [execution([2])])).toEqual({ kind: 'person', outcomes: ['closed'], stopped: false, live: true })
    expect(flowStepOf(card, undefined, [execution([5])])).toBeNull()
    expect(flowStepOf(card, undefined, [])).toBeNull()
  })

  /*
   * A round's own card keeps its role forever, whatever the run that opened
   * it is doing now. A flow settling — the ordinary way one ends — must not
   * erase which of its cards was the person's own decision: the moment it
   * settles is the moment its last card, the person's own answer, would
   * otherwise fall back to being read as an unchecked diff and land back in
   * Needs you for good (#1022).
   */
  it('keeps a card’s role once the run that opened it has settled or stopped', () => {
    const card = intent({ id: 2, state: 'done', outcome: 'closed', role: 'close' })
    const finished = flowStepOf(card, undefined, [execution([2], 'settled')])
    expect(finished).toEqual({ kind: 'person', outcomes: ['closed'], stopped: false, live: false, finished: true })
    expect(place({ intent: card, forPerson: true, flowStep: finished })).toEqual({ column: 'done', why: null })
    expect(flowStepOf(card, undefined, [execution([2], 'stopped')])).toEqual({ kind: 'person', outcomes: ['closed'], stopped: false, live: false })
    // A done card keeps its role regardless of live: it needs no run still asking.
    expect(place({ intent: card, forPerson: true, live: false })).toEqual({ column: 'ready', why: null })
  })

  /*
   * The other half of the same fix: an *unanswered* card (`open` or
   * `claimed`) is only the person's own step while the run that opened it
   * is still asking — `running` or `stalled`. Once it settles or stops,
   * nothing is asking any more, so answering it would do nothing: it must
   * not sit in Needs you, and must not be counted as waiting on the person
   * (the review finding on #1022's own fix, which had dropped this half of
   * the check entirely).
   */
  it('an open card is the person’s to answer only while the run that opened it is live', () => {
    const card = intent({ id: 2, state: 'open', role: 'close' })

    const settledStep = flowStepOf(card, undefined, [execution([2], 'settled')])
    expect(settledStep).toEqual({ kind: 'person', outcomes: ['closed'], stopped: false, live: false })
    expect(place({ intent: card, forPerson: settledStep?.kind === 'person', live: settledStep?.live ?? false }))
      .toEqual({ column: 'todo', why: null })

    const stoppedStep = flowStepOf(card, undefined, [execution([2], 'stopped')])
    expect(stoppedStep).toEqual({ kind: 'person', outcomes: ['closed'], stopped: false, live: false })
    expect(place({ intent: card, forPerson: stoppedStep?.kind === 'person', live: stoppedStep?.live ?? false }))
      .toEqual({ column: 'todo', why: null })

    const runningStep = flowStepOf(card, undefined, [execution([2], 'running')])
    expect(runningStep).toEqual({ kind: 'person', outcomes: ['closed'], stopped: false, live: true })
    expect(place({ intent: card, forPerson: runningStep?.kind === 'person', live: runningStep?.live ?? false }))
      .toEqual({ column: 'needs', why: 'needs your answer' })
  })

  /*
   * A run stopped for its person — a Seat's question nobody answered in time,
   * say — holds its unfinished cards until they act. The header already reads
   * "Needs you" for it; the board draws those cards there too, so the two
   * never disagree about the same Goal. Once the run goes on, they are Working.
   */
  it('a card of a run stopped for its person Needs you, and is Working again once the run goes on', () => {
    const card = intent({ id: 2, state: 'claimed', role: 'close', claim: HELD })
    const stopped = flowStepOf(card, undefined, [execution([2], 'stalled')])
    expect(stopped?.stopped).toBe(true)
    expect(place({ intent: card, runStopped: stopped?.stopped ?? false })).toEqual({ column: 'needs', why: 'run stopped' })
    const going = flowStepOf(card, undefined, [execution([2], 'running')])
    expect(place({ intent: card, runStopped: going?.stopped ?? false })).toEqual({ column: 'working', why: null })
    // Not yet taken, it is still the person's; a finished one keeps its evidence verdict.
    expect(place({ intent: intent({ id: 2, state: 'open', role: 'close' }), runStopped: true })).toEqual({ column: 'needs', why: 'run stopped' })
    expect(place({ intent: intent({ state: 'abandoned' }), runStopped: true })).toEqual({ column: 'aside', why: null })
  })

  /*
   * A run's stall holds whoever it is still waiting on — never a card that
   * already answered. Three reviewers on one round: the first approved
   * before a teammate's card stalled the run on its usage limit, and the
   * board once put all three in Needs you, the finished one included.
   */
  it('a finished card of a stalled round stays out of Needs you, and its still-unfinished siblings stay in it', () => {
    const stalled = execution([2, 3, 4], 'stalled')
    const approved = intent({ id: 2, state: 'done', role: 'close', outcome: 'closed' })
    const waiting = intent({ id: 3, state: 'open', role: 'close' })
    const held = intent({ id: 4, state: 'claimed', role: 'close', claim: HELD })

    const approvedStep = flowStepOf(approved, undefined, [stalled])
    expect(approvedStep?.stopped).toBe(true)
    expect(place({ intent: approved, forPerson: approvedStep?.kind === 'person', live: approvedStep?.live ?? false, runStopped: approvedStep?.stopped ?? false })).toEqual({
      column: 'ready',
      why: null,
    })

    const waitingStep = flowStepOf(waiting, undefined, [stalled])
    expect(place({ intent: waiting, forPerson: waitingStep?.kind === 'person', live: waitingStep?.live ?? false, runStopped: waitingStep?.stopped ?? false })).toEqual({
      column: 'needs',
      why: 'needs your answer',
    })

    const heldStep = flowStepOf(held, undefined, [stalled])
    expect(place({ intent: held, forPerson: heldStep?.kind === 'person', live: heldStep?.live ?? false, runStopped: heldStep?.stopped ?? false })).toEqual({
      column: 'needs',
      why: 'run stopped',
    })
  })
})

it('uses each downstream check only for its recorded predecessor revision and checkout', () => {
  const first = intent({ id: 1, role: 'writer' })
  const second = intent({ id: 2, role: 'writer' })
  const checks = [intent({ id: 3, role: 'verify', dependsOn: [1, 2] }), intent({ id: 4, role: 'verify', dependsOn: [1, 2] })]
  const flow = { id: 'run', document: { format: 'agents', flow: { roles: [{ id: 'writer', kind: 'agent' }, { id: 'verify', kind: 'check' }] } }, rounds: [{ role: 'writer', cards: [1, 2] }, { role: 'verify', cards: [3, 4] }] } as unknown as FlowExecution
  const diffA = diffView()
  const diffB = { ...diffA, record: { ...diffA.record, checkout: { cwd: '/repo/other-attempt', branch: 'other' } } }
  const qualified = (diff: typeof diffA, exit: number) => {
    const view = checkView({ at: diff.record.fact.kind === 'diff' ? diff.record.fact.to : '', exit })
    return { ...view, record: { ...view.record, checkout: diff.record.checkout } }
  }
  const board = { room: 'board', stamp: 1, checks: [], refused: [], unreadable: null, cards: [cardEvidence(1, [diffA]), cardEvidence(2, [diffB]), cardEvidence(3, [qualified(diffA, 0)]), cardEvidence(4, [qualified(diffB, 1)])] } as import('@harnessdesk/protocol').BoardEvidence
  const cards = [first, second, ...checks]
  expect(place({ evidence: evidenceForCard(first, cards, board, undefined, [flow]) })).toEqual({ column: 'ready', why: null })
  expect(place({ evidence: evidenceForCard(second, cards, board, undefined, [flow]) })).toEqual({ column: 'needs', why: 'verify failed' })
  const both = { ...board, cards: [...board.cards.slice(0, 3), cardEvidence(4, [qualified(diffB, 0)])] }
  expect(place({ evidence: evidenceForCard(second, cards, both, undefined, [flow]) })).toEqual({ column: 'ready', why: null })
  const wrongHead = { ...board, cards: [...board.cards.slice(0, 2), cardEvidence(3, [checkView({ at: 'unrelated' })])] }
  expect(evidenceForCard(first, cards, wrongHead, undefined, [flow])?.facts).toEqual([diffA])
  const unrelated = cards.map(card => card.id === 3 ? { ...card, dependsOn: [] } : card)
  expect(evidenceForCard(first, unrelated, both, undefined, [flow])?.facts).toEqual([diffA])
})

it('shows a matching downstream check retry as running while preserving its recorded result', () => {
  const writer = intent({ id: 1, role: 'writer' })
  const check = intent({ id: 2, role: 'verify', state: 'claimed', dependsOn: [1] })
  const flow = { id: 'run', state: 'running', document: { format: 'agents', flow: { roles: [{ id: 'writer', kind: 'agent' }, { id: 'verify', kind: 'check' }] } }, rounds: [{ role: 'writer', cards: [1] }, { role: 'verify', cards: [2] }] } as unknown as FlowExecution
  const diff = diffView({ card: 1 })
  const failed = checkView({ card: 2, exit: 1 })
  const retry = { name: 'verify', since: 2, target: { at: (failed.record.fact as { at: string }).at, ...failed.record.checkout! } }
  const board = { room: 'board', stamp: 1, checks: [], refused: [], unreadable: null, cards: [cardEvidence(1, [diff]), cardEvidence(2, [failed], [retry])] } as import('@harnessdesk/protocol').BoardEvidence
  const read = (value: typeof board, cards = [writer, check]) => evidenceForCard(writer, cards, value, undefined, [flow])
  const inherited = read(board)
  expect(inherited?.facts).toEqual([diff, failed])
  expect(evidenceSummary(inherited, true)?.label).toBe('Running')
  for (const target of [undefined, { ...retry.target, at: 'new-revision' }, { ...retry.target, cwd: '/repo/new' }, { ...retry.target, branch: 'new-branch' }]) {
    const marker = { name: 'verify', since: 2, ...(target ? { target } : {}) }
    const changed = cardEvidence(2, [failed], [marker])
    expect(evidenceSummary(read({ ...board, cards: [board.cards[0]!, changed] }), true)?.label).toBe('Failed')
    expect(evidenceSummary(changed, true)?.label).toBe('Running')
  }
  expect(evidenceSummary(read({ ...board, cards: [board.cards[0]!, cardEvidence(2, [failed])] }), true)?.label).toBe('Failed')
  const other = { ...failed, record: { ...failed.record, checkout: { cwd: '/repo/other', branch: 'other' } } }
  expect(read({ ...board, cards: [board.cards[0]!, cardEvidence(2, [other], [retry])] })?.running).toEqual([])
  expect(read(board, [writer, { ...check, dependsOn: [] }])?.running).toEqual([])
  const passed = checkView({ card: 1 })
  const ownResult = { ...passed, record: { ...passed.record, observedAt: failed.record.observedAt + 1 } }
  const withOwnResult = { ...board, cards: [cardEvidence(1, [diff, ownResult]), board.cards[1]!] }
  expect(read(withOwnResult)?.running).toEqual([])
  expect(evidenceSummary(read(withOwnResult), true)?.label).toBe('Checks recorded')
  expect(place({ evidence: inherited })).toEqual({ column: 'needs', why: 'verify failed' })
})
