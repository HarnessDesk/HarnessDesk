import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  attemptLabel, attemptLanding, changeStart, mergeWordsInPlace, personAnswerWords, personMergeDestination, ruleTitleWords, sameCandidate, type ReviewCandidate,
} from '../src/index.js'

const tip = (name: string, current = false) => ({ name, sha: 'a'.repeat(40), current, committedAt: 0, upstream: null, ahead: 0, behind: 0, gone: false })
const refs = (branch: string | null, names: readonly string[]) => ({ branch, headSha: 'f'.repeat(40), branches: names.map(name => tip(name, name === branch)), remotes: [], tags: [], stashes: [] })

describe('personMergeDestination', () => {
  it('merges into the branch checked out here when the attempt is elsewhere', () => {
    assert.deepEqual(personMergeDestination(refs('main', ['main', 'lane-1']), 'lane-1'), { branch: 'main', checkedOut: true })
  })
  it('offers the base branch, never the attempt’s own branch, when the Team works on the branch checked out here', () => {
    assert.deepEqual(personMergeDestination(refs('feature', ['feature', 'main']), 'feature'), { branch: 'main', checkedOut: false })
    assert.deepEqual(personMergeDestination(refs('feature', ['feature', 'master']), 'feature'), { branch: 'master', checkedOut: false })
  })
  it('has nothing to offer when no base branch is here', () => {
    assert.equal(personMergeDestination(refs('feature', ['feature', 'other']), 'feature'), null)
  })
  it('knows an attempt made on the project’s own branch is already there', () => {
    assert.deepEqual(personMergeDestination(refs('main', ['main']), 'main'), { branch: 'main', checkedOut: true, already: true })
    assert.deepEqual(personMergeDestination(refs('development', ['development', 'main']), 'development'), { branch: 'development', checkedOut: true, already: true })
    // The only branch there is can only be the project's own, whatever it is called.
    assert.deepEqual(personMergeDestination(refs('work', ['work']), 'work'), { branch: 'work', checkedOut: true, already: true })
    const merge = { attempt: 'Attempt A', destination: { branch: 'main', checkedOut: true, already: true as const } }
    assert.deepEqual(personAnswerWords('merged', merge), { title: 'Approve', desc: 'Already on main, where the Team worked. Records merged.' })
    assert.deepEqual(personAnswerWords('dropped', merge), { title: 'Drop it', desc: 'Records dropped. The change stays on main.' })
  })
})

describe('changeStart', () => {
  const run = (first: readonly string[]) => ({
    document: { format: 'agents', flow: { roles: [{ id: 'plan', kind: 'person' }, { id: 'writer', kind: 'agent' }, { id: 'reviewer', kind: 'agent' }] } },
    rounds: [{ role: 'plan', cards: [9], seats: [] }, { role: 'writer', cards: [1], seats: first }, { role: 'reviewer', cards: [3], seats: ['r'] }, { role: 'writer', cards: [4], seats: ['w3'] }],
  }) as unknown as Parameters<typeof changeStart>[0]
  const seat = (id: string, head: string | null, more: object = {}) =>
    ({ id, checkout: { cwd: '/code/project', project: '/code/project', branch: 'main', head }, ...more }) as unknown as Parameters<typeof changeStart>[1][number]

  it('is where the first agent was seated, whatever was committed, recorded or taken up again since', () => {
    assert.equal(changeStart(run(['w1']), [seat('w3', 'x'), seat('r', 'b'), seat('w1', 'a')], 'main'), 'a')
  })
  it('is the first Seat of a round where another took over', () => {
    assert.equal(changeStart(run(['w1', 'w2']), [seat('w2', 'b'), seat('w1', 'a')], 'main'), 'a')
  })
  it('is not guessed when a first Seat is missing or restored, had no commit, or opened on another branch', () => {
    assert.equal(changeStart(run(['w1']), [seat('w3', 'x')], 'main'), null)
    assert.equal(changeStart(run(['w1', 'w2']), [seat('w2', 'b')], 'main'), null)
    assert.equal(changeStart(run([]), [seat('w3', 'x')], 'main'), null)
    assert.equal(changeStart(run(['w1']), [seat('w1', 'a', { restored: { at: 1 } })], 'main'), null)
    assert.equal(changeStart(run(['w1']), [seat('w1', null)], 'main'), null)
    assert.equal(changeStart(run(['w1']), [seat('w1', 'a')], 'lane-2'), null)
  })
})

it('asks for an answer in the built-in words only, when there is nothing to merge', () => {
  assert.equal(mergeWordsInPlace('Merge the reviewed change into {{merge.into}}'), 'Approve the reviewed change')
  assert.equal(mergeWordsInPlace('Ship {{evidence.review.short}} to {{merge.into}}'), 'Ship {{evidence.review.short}} to {{merge.into}}')
})

it('reads a title that names the merge branch before there is one to name', () => {
  assert.equal(ruleTitleWords('Merge the reviewed change into {{merge.into}}'), 'Merge the reviewed change into the base branch')
  assert.equal(ruleTitleWords('Answer the reviews'), 'Answer the reviews')
})

describe('an attempt in front of a person', () => {
  const candidate = (more: Partial<ReviewCandidate> = {}): ReviewCandidate => ({ id: 'minted', card: 1, at: 'b'.repeat(40), branch: 'lane-1', evidence: [], ...more })
  const main = { branch: 'main', checkedOut: true }

  it('lands on the branch checked out here, or on the base branch that only moves forward', () => {
    assert.deepEqual(attemptLanding(refs('main', ['main', 'lane-1']), [candidate()], candidate(), main), { landsOn: 'f'.repeat(40), sameCommit: false, nothingToMerge: false })
    assert.equal(attemptLanding(refs('lane-1', ['main', 'lane-1']), [candidate()], candidate(), { branch: 'main', checkedOut: false }).landsOn, 'a'.repeat(40))
  })
  it('has nothing to merge when it is where it lands already', () => {
    const there = candidate({ at: 'f'.repeat(40) })
    assert.equal(attemptLanding(refs('main', ['main']), [there], there, main).nothingToMerge, true)
    assert.equal(attemptLanding(refs('main', ['main']), [candidate()], candidate(), { ...main, already: true }).nothingToMerge, true)
    assert.equal(attemptLanding(refs('main', ['main']), [there], undefined, main).nothingToMerge, false, 'not before one is picked')
  })
  it('says when attempts wrote an answer and no change', () => {
    assert.equal(attemptLanding(null, [candidate(), candidate({ card: 2 })], undefined, null).sameCommit, true)
    assert.equal(attemptLanding(null, [candidate()], undefined, null).sameCommit, false)
  })
  it('is the same one by what it holds, never by the id each read mints', () => {
    assert.equal(sameCandidate(candidate(), candidate({ id: 'minted again' })), true)
    assert.equal(sameCandidate(candidate(), candidate({ at: 'c'.repeat(40) })), false)
    assert.equal(sameCandidate(candidate(), candidate({ branch: null })), false)
  })
  it('is named by its place in its round', () => {
    const run = { rounds: [{ cards: [4, 7] }] } as unknown as Parameters<typeof attemptLabel>[0]
    assert.equal(attemptLabel(run, [candidate({ card: 7 })], 7), 'Attempt B')
    assert.equal(attemptLabel(undefined, [candidate({ card: 7 })], 7), 'Attempt A')
  })
})
