import { describe, expect, it } from 'vitest'
import { landedWords, mergeWordsInPlace, mergeWordsLanded, ruleTitleWords } from '@harnessdesk/protocol'
import { changeStart, personAnswerWords, personMergeDestination } from './person-answer'

const tip = (name: string, current = false) => ({ name, sha: 'a'.repeat(40), current, committedAt: 0, upstream: null, ahead: 0, behind: 0, gone: false })
const refs = (branch: string | null, names: readonly string[]) => ({ branch, headSha: 'f'.repeat(40), branches: names.map(name => tip(name, name === branch)), remotes: [], tags: [], stashes: [] })

describe('personMergeDestination', () => {
  it('merges into the branch checked out here when the attempt is elsewhere', () => {
    expect(personMergeDestination(refs('main', ['main', 'lane-1']), 'lane-1')).toEqual({ branch: 'main', checkedOut: true })
  })
  it('offers the base branch, never the attempt’s own branch, when the Team works on the branch checked out here', () => {
    expect(personMergeDestination(refs('feature', ['feature', 'main']), 'feature')).toEqual({ branch: 'main', checkedOut: false })
    expect(personMergeDestination(refs('feature', ['feature', 'master']), 'feature')).toEqual({ branch: 'master', checkedOut: false })
  })
  it('has nothing to offer when no base branch is here', () => {
    expect(personMergeDestination(refs('feature', ['feature', 'other']), 'feature')).toBeNull()
  })
  it('knows an attempt made on the project’s own branch is already there', () => {
    expect(personMergeDestination(refs('main', ['main']), 'main')).toEqual({ branch: 'main', checkedOut: true, already: true })
    expect(personMergeDestination(refs('development', ['development', 'main']), 'development')).toEqual({ branch: 'development', checkedOut: true, already: true })
    // The only branch there is can only be the project's own, whatever it is called.
    expect(personMergeDestination(refs('work', ['work']), 'work')).toEqual({ branch: 'work', checkedOut: true, already: true })
    const merge = { attempt: 'Attempt A', destination: { branch: 'main', checkedOut: true, already: true as const } }
    expect(personAnswerWords('merged', merge)).toEqual({ title: 'Approve', desc: 'Already on main, where the Team worked. Records merged.' })
    expect(personAnswerWords('dropped', merge)).toEqual({ title: 'Drop it', desc: 'Records dropped. The change stays on main.' })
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
    expect(changeStart(run(['w1']), [seat('w3', 'x'), seat('r', 'b'), seat('w1', 'a')], 'main')).toBe('a')
  })
  it('is the first Seat of a round where another took over', () => {
    expect(changeStart(run(['w1', 'w2']), [seat('w2', 'b'), seat('w1', 'a')], 'main')).toBe('a')
  })
  it('is not guessed when a first Seat is missing or restored, had no commit, or opened on another branch', () => {
    expect(changeStart(run(['w1']), [seat('w3', 'x')], 'main')).toBeNull()
    expect(changeStart(run(['w1', 'w2']), [seat('w2', 'b')], 'main')).toBeNull()
    expect(changeStart(run([]), [seat('w3', 'x')], 'main')).toBeNull()
    expect(changeStart(run(['w1']), [seat('w1', 'a', { restored: { at: 1 } })], 'main')).toBeNull()
    expect(changeStart(run(['w1']), [seat('w1', null)], 'main')).toBeNull()
    expect(changeStart(run(['w1']), [seat('w1', 'a')], 'lane-2')).toBeNull()
  })
})

it('asks for an answer in the built-in words only, when there is nothing to merge', () => {
  expect(mergeWordsInPlace('Merge the reviewed change into {{merge.into}}')).toBe('Approve the reviewed change')
  expect(mergeWordsInPlace('Ship {{evidence.review.short}} to {{merge.into}}')).toBe('Ship {{evidence.review.short}} to {{merge.into}}')
})

/* A Team that moved to its own branch after its first round had already put that round on the branch it merges into (#2932). */
describe('where part of the change is on the branch already', () => {
  const landed = { branch: 'main', at: 'c1c1c1c'.padEnd(40, '0') }
  const own = { title: 'Merge the reviewed change into {{merge.into}}', detail: 'Merge revision {{evidence.review.short}} on {{evidence.review.branch}} into {{merge.into}}, or drop it. Findings still open: {{findings.open}}.' }
  it('names it in the words HarnessDesk’s own Flows carry', () => {
    expect(landedWords(landed)).toBe('This Team’s revision c1c1c1c is already on main.')
    expect(mergeWordsLanded(own, landed)).toEqual({
      title: 'Merge the rest of the reviewed change into {{merge.into}}',
      detail: 'This Team’s revision c1c1c1c is already on {{merge.into}}. Merge revision {{evidence.review.short}} on {{evidence.review.branch}} to add the rest, or drop it: c1c1c1c stays on {{merge.into}}. Findings still open: {{findings.open}}.',
    })
  })
  it('does not call an attempt made without it the rest of it', () => {
    expect(mergeWordsLanded(own, { ...landed, apart: true })).toEqual({
      title: own.title,
      detail: 'This Team’s revision c1c1c1c is already on {{merge.into}}. The change under review was made without it. Merge revision {{evidence.review.short}} on {{evidence.review.branch}} into {{merge.into}}, or drop it: c1c1c1c stays on {{merge.into}}. Findings still open: {{findings.open}}.',
    })
  })
  it('asks for an answer where nothing is left to add', () => {
    expect(mergeWordsLanded(own, { ...landed, whole: true })).toEqual({
      title: 'Approve the reviewed change',
      detail: 'Revision {{evidence.review.short}} is already on {{merge.into}}, where this Team worked. Approve it, or drop it. Findings still open: {{findings.open}}.',
    })
    expect(mergeWordsLanded({ title: 'Ship it' }, { ...landed, whole: true }).detail).toBe('This Team’s revision c1c1c1c is already on {{merge.into}}.')
  })
  it('leaves a project’s own words alone, and adds the sentence', () => {
    expect(mergeWordsLanded({ title: 'Ship it', detail: 'Ship {{evidence.review.short}}.' }, landed)).toEqual({ title: 'Ship it', detail: 'Ship {{evidence.review.short}}.\n\nThis Team’s revision c1c1c1c is already on {{merge.into}}.' })
    expect(mergeWordsLanded({ title: 'Ship it' }, landed)).toEqual({ title: 'Ship it', detail: 'This Team’s revision c1c1c1c is already on {{merge.into}}.' })
  })
  it('says what each answer leaves there', () => {
    const merge = { attempt: 'Attempt A', destination: { branch: 'main', checkedOut: true }, landed }
    expect(personAnswerWords('merged', merge)).toEqual({ title: 'Approve and merge', desc: 'Merges the rest of Attempt A into main, then records merged.' })
    expect(personAnswerWords('merged', { ...merge, landed: { ...landed, apart: true } }).desc).toBe('Merges Attempt A into main, then records merged.')
    expect(personAnswerWords('dropped', merge)).toEqual({ title: 'Drop it', desc: 'Records dropped. Revision c1c1c1c stays on main; the rest is not merged, and the attempt’s branch is left as it is.' })
    expect(personAnswerWords('dropped', { ...merge, landed: { ...landed, apart: true } }).desc).toBe('Records dropped. Revision c1c1c1c stays on main; the attempt is not merged, and its branch is left as it is.')
    expect(personAnswerWords('merged', { ...merge, landed: { ...landed, whole: true } }).desc).toBe('Attempt A is already on main. Records merged.')
    expect(personAnswerWords('dropped', { ...merge, landed: { ...landed, whole: true } }).desc).toBe('Records dropped. Revision c1c1c1c stays on main.')
    expect(personAnswerWords('dropped', { ...merge, destination: { branch: 'main', checkedOut: true, already: true } }).desc).toBe('Records dropped. Revision c1c1c1c stays on main.')
  })
})

it('reads a title that names the merge branch before there is one to name', () => {
  expect(ruleTitleWords('Merge the reviewed change into {{merge.into}}')).toBe('Merge the reviewed change into the base branch')
  expect(ruleTitleWords('Answer the reviews')).toBe('Answer the reviews')
})
