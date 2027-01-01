import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  cardReview, placeCard, sessionKey,
  type BoardEvidence, type CardMember, type EvidenceView, type Intent,
} from '@harnessdesk/protocol'

/**
 * What a Team's review cards say of a finished card, on records alone: who may
 * approve, what does not count as an answer, and what a review does not stand over.
 */

const runtime = 'codex' as CardMember['runtime']
const member = (sessionId: string): CardMember => ({ runtime, sessionId })
const writer = member('writer'), reader = member('reader'), second = member('second')
const keys = (...members: CardMember[]) => members.map((one) => sessionKey(one.runtime, one.sessionId))
const TEAM = keys(writer, reader, second)
/** Evidence that was read and says nothing of any branch. */
const NONE: BoardEvidence = { room: 'r', stamp: 1, checks: [], refused: [], unreadable: null, cards: [] }

const card = (id: number, over: Partial<Intent> = {}): Intent =>
  ({ id, title: `Card ${id}`, state: 'done', files: [], dependsOn: [], createdAt: 1, updatedAt: 1, ...over }) as Intent

const work = (id = 1, commit = 'aaa', over: Partial<Intent> = {}): Intent =>
  card(id, { committed: { commit, base: 'root', branch: 'topic', by: writer, at: id }, ...over })

/** A review card for a commit, answered by `doneBy` unless it is left open. */
const review = (id: number, answer: { readonly outcome?: string; readonly doneBy?: CardMember; readonly state?: Intent['state'] } = {},
  about: { readonly card?: number; readonly commit?: string; readonly for?: CardMember } = {}): Intent =>
  card(id, {
    state: answer.state ?? 'done', outcome: answer.outcome ?? null,
    ask: { kind: 'review', card: about.card ?? 1, commit: about.commit ?? 'aaa', branch: 'topic', round: 1,
      for: [about.for ?? reader], writers: [writer], ...(answer.doneBy ? { doneBy: answer.doneBy } : {}) },
  })

const approved = (id = 2, about = {}) => review(id, { outcome: 'approve', doneBy: reader }, about)
const changes = (id = 2) => review(id, { outcome: 'request-changes', doneBy: reader })
const fix = (id: number, over: Partial<Intent> = {}): Intent =>
  card(id, { dependsOn: [2], ask: { kind: 'fix', card: 1, commit: 'aaa', branch: 'topic', round: 1, for: [writer], writers: [writer] }, ...over })

const reviewOf = (cards: readonly Intent[], of: Intent = cards[0]!, at: BoardEvidence | null = NONE, team = TEAM) => cardReview(of, cards, team, at)
const column = (found: ReturnType<typeof cardReview>, of: Intent) =>
  placeCard({ intent: of, evidence: undefined, review: found, stranded: false, holderWaits: false, forPerson: false, live: false, runStopped: false }).column
const state = (...cards: Intent[]) => reviewOf(cards)?.state ?? null

test('only another agent’s own answer on the review card approves', () => {
  assert.equal(state(work(), approved()), 'approved')
  assert.equal(state(work(), review(2, { outcome: 'approve', doneBy: writer })), null, 'nobody approves their own work')
  assert.equal(state(work(1, 'aaa', { committed: { commit: 'aaa', base: null, branch: 'topic', by: writer, or: [reader], at: 1 } }), approved()), null, 'nor one that may have made it')
  assert.equal(state(work(), review(2, { outcome: 'approve' })), null, 'a card marked done by hand')
  assert.equal(state(work(), review(2, { doneBy: reader })), null, 'finished with no answer')
  assert.equal(state(work(), review(2, { state: 'abandoned' })), null, 'set aside')
  assert.equal(state(work(), approved(2, { commit: 'other', card: 9 })), null, 'a review of another commit')
  assert.equal(state(work(), card(2, { outcome: 'approve', note: 'approve' })), null, 'any other card that says approve')
  assert.equal(state(card(1), approved()), null, 'a card that committed nothing')
})

test('a second reviewer still reading, or asking for changes, is not overruled by the first', () => {
  const open = review(3, { state: 'open' }, { for: second })
  assert.equal(state(work(), approved(), open), 'reading')
  assert.equal(state(work(), approved(), review(3, { outcome: 'request-changes', doneBy: second }, { for: second })), 'changes')
})

test('changes asked for: open fix, no fix, fix set aside, and fix finished with nothing committed', () => {
  assert.equal(state(work(), changes(), fix(3, { state: 'open' })), 'fixing')
  assert.equal(state(work(), changes()), 'changes')
  assert.equal(state(work(), changes(), fix(3, { state: 'abandoned' })), 'set-aside')
  assert.equal(state(work(), changes(), fix(3)), 'changes')
  const of = (...cards: Intent[]) => column(reviewOf(cards), cards[0]!)
  assert.equal(of(work(), changes()), 'needs')
  assert.equal(of(work(), changes(), fix(3, { state: 'open' })), 'review')
  assert.equal(of(work(), changes(), fix(3, { state: 'abandoned' })), 'done')
})

test('a review or a fix nobody on the Team can take is not one under way', () => {
  const open = review(2, { state: 'open' })
  assert.equal(reviewOf([work(), open])?.state, 'reading')
  assert.equal(reviewOf([work(), open], work(), NONE, keys(writer)), null, 'its reviewer left')
  assert.equal(reviewOf([work(), approved(), review(3, { state: 'open' }, { for: second })], work(), NONE, keys(writer, reader))?.state, 'approved')
  const toFix = fix(3, { state: 'open' })
  assert.equal(reviewOf([work(), changes(), toFix])?.state, 'fixing')
  assert.equal(reviewOf([work(), changes(), toFix], work(), NONE, keys(reader))?.state, 'changes', 'its writer left')
  const taken = fix(3, { state: 'claimed', claim: { runtime, sessionId: 'second', at: 2 } })
  assert.equal(reviewOf([work(), changes(), taken], work(), NONE, keys(second))?.state, 'fixing', 'somebody else took it')
})

test('finished again with a newer commit, the older approval does not carry over', () => {
  assert.equal(state(work(1, 'bbb'), approved()), 'moved')
  assert.equal(state(work(1, 'bbb'), approved(), review(3, { state: 'open' }, { commit: 'bbb' })), 'reading')
})

const fixed = (over: Partial<NonNullable<Intent['committed']>> = {}) =>
  fix(3, { committed: { commit: 'bbb', base: 'aaa', branch: 'topic', by: writer, at: 3, ...over } })
const again = () => review(4, { outcome: 'approve', doneBy: reader }, { card: 3, commit: 'bbb' })

test('a fix nobody was asked to review leaves the card it replaced with nothing approved', () => {
  assert.deepEqual(reviewOf([work(), changes(), fixed()]), { state: 'unreviewed', by: [], fix: 3 })
  assert.equal(reviewOf([work(), changes(), fixed()], fixed()), null, 'the fix itself is simply unchecked')
})

const evidence = (freshness: EvidenceView['freshness'], facts: readonly EvidenceView[] = []): BoardEvidence =>
  ({ room: 'r', stamp: 1, checks: [], refused: [], unreadable: null, cards: [{ card: 1, facts, running: [], commit: { sha: 'aaa', freshness } }] })

const check = (exit: number): EvidenceView => ({
  record: { id: `check-${exit}`, fact: { kind: 'check', name: 'verify', run: 'true', exit, timedOut: false, at: 'aaa', dirty: false, tail: '' },
    card: { board: 'r', id: 1 }, checkout: null, seat: null, round: null, observedAt: 1, posted: null },
  freshness: { state: 'fresh' }, by: null,
})

test('where the branch stands is part of an approval, and a check still counts beside a review', () => {
  const read = (at: BoardEvidence, ...rest: Intent[]) => {
    const cards = [work(), ...rest]
    const found = reviewOf(cards, cards[0]!, at)
    const placed = placeCard({ intent: cards[0]!, evidence: at.cards[0], review: found, stranded: false, holderWaits: false, forPerson: false, live: false, runStopped: false })
    return [found?.state ?? null, placed.column, placed.why]
  }
  assert.deepEqual(read(evidence({ state: 'behind', commits: 1 }), approved()), ['moved', 'needs', 'changed since its review'])
  assert.deepEqual(read(evidence({ state: 'moved' }), approved()), ['moved', 'needs', 'changed since its review'])
  assert.deepEqual(read(evidence({ state: 'unknown', why: 'gone' }), approved()), ['unknown', 'needs', 'branch unknown since its review'])
  assert.deepEqual(read(evidence({ state: 'fresh' }, [check(1)]), approved()), ['approved', 'needs', 'verify failed'])
  assert.deepEqual(read(evidence({ state: 'fresh' }, [check(0)]), changes()), ['changes', 'needs', 'changes requested'])
})

test('a claim taken past the approved commit does not hide what was committed before it', () => {
  const holding = (head: string) => card(3, { state: 'claimed', claim: { runtime, sessionId: 'writer', at: 2, head } })
  const behind = evidence({ state: 'behind', commits: 1 })
  const of = (head: string) => reviewOf([work(), approved(), holding(head)], work(), behind)?.state
  assert.equal(of('aaa'), 'approved')
  assert.equal(of('unasked'), 'moved')
})

test('a commit between the one sent back and its fix is in neither review: the fix’s card asks the person', () => {
  const of = (base: string, ...more: Intent[]) => {
    const cards = [work(), changes(), fixed({ base }), again(), ...more]
    return [cards[0]!, cards[2]!].map((one) => {
      const found = reviewOf(cards, one)
      return [found?.state, column(found, one)]
    })
  }
  assert.deepEqual(of('aaa'), [['approved', 'ready'], ['approved', 'ready']])
  assert.deepEqual(of('unasked'), [['gap', 'done'], ['gap', 'needs']])
  const between = work(5, 'ccc', { committed: { commit: 'ccc', base: 'aaa', branch: 'topic', by: writer, at: 2 } })
  assert.deepEqual(of('ccc', between), [['approved', 'ready'], ['approved', 'ready']], 'another card’s own commit has its own review')
})

test('a fix whose range begins before the commit sent back covers what came between', () => {
  const of = (base: string | null) => reviewOf([work(), changes(), fixed({ base }), again()], fixed({ base }))?.state
  // Where two members worked in one checkout, the range starts where the first of them began.
  assert.equal(of('root'), 'approved')
  assert.equal(of(null), 'approved', 'from the repository’s start')
  const earlier = work(5, 'root', { committed: { commit: 'root', base: 'older', branch: 'topic', by: writer, at: 0 } })
  const at = fixed({ base: 'older' })
  assert.equal(reviewOf([work(), changes(), at, again(), earlier], at)?.state, 'approved', 'further back, by another card’s own base')
  assert.equal(of('unasked'), 'gap')
})

test('what a sent-back card left uncommitted is not cleared by its fix unless the same checkout ends clean', () => {
  const left = work(1, 'aaa', { committed: { commit: 'aaa', base: 'root', branch: 'topic', by: writer, at: 1, left: [{ in: 'lane' }] } })
  const of = (over: Partial<NonNullable<Intent['committed']>>) => reviewOf([left, changes(), fixed(over), again()], left)?.state
  assert.equal(of({}), 'left')
  assert.equal(of({ clean: 'another' }), 'left')
  assert.equal(of({ clean: 'lane' }), 'approved')
  const twice = work(1, 'aaa', { committed: { commit: 'aaa', base: 'root', branch: 'topic', by: writer, at: 1, left: [{ in: 'lane' }, { in: 'another' }] } })
  assert.equal(reviewOf([twice, changes(), fixed({ clean: 'lane' }), again()], twice)?.state, 'left', 'the other checkout’s stand')
})

test('commits on a card that its finished work does not hold are said, not approved over', () => {
  const apart = work(1, 'aaa', { committed: { commit: 'aaa', base: 'root', branch: 'topic', by: writer, at: 1, apart: true } })
  const found = reviewOf([apart, approved()])
  assert.deepEqual([found?.state, column(found, apart)], ['apart', 'needs'])
  assert.equal(reviewOf([apart, changes()])?.state, 'changes')
})

test('leftovers that could not be read are said, and so is a branch that could not be', () => {
  const unread = work(1, 'aaa', { committed: { commit: 'aaa', base: 'root', branch: 'topic', by: writer, at: 1, left: [{ in: 'lane', unread: true }] } })
  const found = reviewOf([unread, approved()])
  assert.deepEqual([found?.state, column(found, unread)], ['unread', 'needs'])
  assert.equal(reviewOf([work(), approved()], work(), null)?.state, 'unknown', 'the evidence was not read')
})
