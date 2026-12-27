import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  attemptDestination, attemptLabel, attemptLanding, changeStart, landedNote, landedWords, mergeQuestion, mergeWordsInPlace, mergeWordsLanded, personAnswerWords, personMergeDestination, ruleTitleWords, sameCandidate, type ReviewCandidate,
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
    assert.deepEqual(personAnswerWords('merged', merge), { title: 'Approve', desc: 'Already on main, where the Team worked. Nothing is merged.' })
    assert.deepEqual(personAnswerWords('dropped', merge), { title: 'Drop it', desc: 'Records dropped. The change stays on main.' })
  })
})

it('labels a plain merge outcome as approval when the step changes no Git refs', () => {
  assert.deepEqual(personAnswerWords('merged', null), { title: 'Approve', desc: 'Records your approval. Merging is a separate action.' })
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

/* A Team that moved to its own branch after its first round had already put that round on the branch it merges into (#2932). */
describe('where part of the change is on the branch already', () => {
  const landed = { branch: 'main', at: 'c1c1c1c'.padEnd(40, '0') }
  const own = { title: 'Merge the reviewed change into {{merge.into}}', detail: 'Merge revision {{evidence.review.short}} on {{evidence.review.branch}} into {{merge.into}}, or drop it. Findings still open: {{findings.open}}.' }
  it('names it in the words HarnessDesk’s own Flows carry', () => {
    assert.equal(landedWords(landed), 'This Team’s revision c1c1c1c is already on main.')
    assert.deepEqual(mergeWordsLanded(own, landed), {
      title: 'Merge the rest of the change into {{merge.into}}',
      detail: 'This Team’s revision c1c1c1c is already on {{merge.into}}. Merge revision {{evidence.review.short}} on {{evidence.review.branch}} to add the rest, or drop it: c1c1c1c stays on {{merge.into}}. Findings still open: {{findings.open}}.',
    })
  })
  it('does not call an attempt made without it the rest of it', () => {
    assert.deepEqual(mergeWordsLanded(own, { ...landed, apart: true }), {
      title: own.title,
      detail: 'This Team’s revision c1c1c1c is already on {{merge.into}}. The change under review was made without it. Merge revision {{evidence.review.short}} on {{evidence.review.branch}} into {{merge.into}}, or drop it: c1c1c1c stays on {{merge.into}}. Findings still open: {{findings.open}}.',
    })
  })
  it('asks for an answer where nothing is left to add', () => {
    assert.deepEqual(mergeWordsLanded(own, { ...landed, whole: true }), {
      title: 'Approve the reviewed change',
      detail: 'Revision {{evidence.review.short}} is already on {{merge.into}}, where this Team worked. Approve it, or drop it. Findings still open: {{findings.open}}.',
    })
    assert.equal(mergeWordsLanded({ title: 'Ship it' }, { ...landed, whole: true }).detail, 'This Team’s revision c1c1c1c is already on {{merge.into}}.')
  })
  it('leaves a project’s own words alone, and adds the sentence', () => {
    assert.deepEqual(mergeWordsLanded({ title: 'Ship it', detail: 'Ship {{evidence.review.short}}.' }, landed), { title: 'Ship it', detail: 'Ship {{evidence.review.short}}.\n\nThis Team’s revision c1c1c1c is already on {{merge.into}}.' })
    assert.deepEqual(mergeWordsLanded({ title: 'Ship it' }, landed), { title: 'Ship it', detail: 'This Team’s revision c1c1c1c is already on {{merge.into}}.' })
  })
  it('says what each answer leaves there', () => {
    const merge = { attempt: 'Attempt A', destination: { branch: 'main', checkedOut: true }, landed }
    assert.deepEqual(personAnswerWords('merged', merge), { title: 'Approve and merge', desc: 'Merges the rest of Attempt A into main, then records merged.' })
    assert.equal(personAnswerWords('merged', { ...merge, landed: { ...landed, apart: true } }).desc, 'Merges Attempt A into main, then records merged.')
    assert.deepEqual(personAnswerWords('dropped', merge), { title: 'Drop it', desc: 'Records dropped. Revision c1c1c1c stays on main; the rest is not merged, and the attempt’s branch is left as it is.' })
    assert.equal(personAnswerWords('dropped', { ...merge, landed: { ...landed, apart: true } }).desc, 'Records dropped. Revision c1c1c1c stays on main; the attempt is not merged, and its branch is left as it is.')
    assert.equal(personAnswerWords('merged', { ...merge, landed: { ...landed, whole: true } }).desc, 'Attempt A is already on main. Records merged.')
    assert.equal(personAnswerWords('dropped', { ...merge, landed: { ...landed, whole: true } }).desc, 'Records dropped. Revision c1c1c1c stays on main.')
    assert.equal(personAnswerWords('dropped', { ...merge, destination: { branch: 'main', checkedOut: true, already: true } }).desc, 'Records dropped. Revision c1c1c1c stays on main.')
  })
  it('says it beside the attempt, and where the whole change is shown', () => {
    assert.equal(landedNote(landed, 'Attempt A', 'Show diff has the whole change.'), 'This Team’s revision c1c1c1c is already on main. Show diff has the whole change.')
    assert.equal(landedNote({ ...landed, apart: true }, 'Attempt A', 'Show diff has the whole change.'), 'This Team’s revision c1c1c1c is already on main. Attempt A was made without it.')
    assert.equal(landedNote({ ...landed, whole: true }, 'Attempt A', 'Show diff has the whole change.'), 'This Team’s revision c1c1c1c is already on main.')
  })
  it('counts only for the branch it was read on, and makes work asked about in place already there', () => {
    const at = { ...landed, since: 'a'.repeat(40) }, here = refs('main', ['main', 'lane-1'])
    assert.deepEqual(attemptDestination(here, { branch: 'lane-1', landed: at }), { destination: { branch: 'main', checkedOut: true }, landed: at })
    assert.deepEqual(attemptDestination(refs('other', ['main', 'other', 'lane-1']), { branch: 'lane-1', landed: at }), { destination: { branch: 'other', checkedOut: true } })
    const there = { ...at, whole: true as const, inPlace: true as const }
    assert.deepEqual(attemptDestination(here, { branch: 'lane-1', landed: there }), { destination: { branch: 'main', checkedOut: true, already: true }, landed: there })
  })
  it('asks in the heading for what is left now, not when the card was made', () => {
    const at = { ...landed, since: 'a'.repeat(40) }, here = refs('main', ['main', 'lane-1'])
    const rest = 'Merge the rest of the change into main', approve = 'Approve the reviewed change'
    assert.equal(mergeQuestion(rest, null, []), 'Merge the rest of the change', 'until it is read, the card’s own')
    assert.equal(mergeQuestion(rest, here, [{ branch: 'lane-1', landed: at }]), 'Merge the rest of the change')
    assert.equal(mergeQuestion(rest, here, [{ branch: 'lane-1' }]), 'Merge the reviewed change')
    assert.equal(mergeQuestion(approve, here, [{ branch: 'lane-1' }]), 'Merge the reviewed change')
    assert.equal(mergeQuestion(approve, here, [{ branch: 'main' }]), approve)
    assert.equal(mergeQuestion('Ship it into main', here, [{ branch: 'lane-1' }]), 'Ship it into main', 'a project’s own title stays')
  })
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
    assert.equal(attemptLanding(refs('main', ['main']), [candidate()], candidate(), main, { branch: 'main', at: candidate().at, whole: true }).nothingToMerge, true, 'though the branch moved on since')
    assert.equal(attemptLanding(refs('main', ['main']), [candidate()], candidate(), main, { branch: 'main', at: 'c'.repeat(40) }).nothingToMerge, false, 'the rest is left to merge')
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
