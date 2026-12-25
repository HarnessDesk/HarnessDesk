import { describe, expect, it } from 'vitest'
import { mergeWordsInPlace, ruleTitleWords, type CardEvidence } from '@harnessdesk/protocol'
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
  const run = (first: readonly number[]) => ({
    document: { format: 'agents', flow: { roles: [{ id: 'plan', kind: 'person' }, { id: 'writer', kind: 'agent' }, { id: 'reviewer', kind: 'agent' }] } },
    rounds: [{ role: 'plan', cards: [9] }, { role: 'writer', cards: first }, { role: 'reviewer', cards: [3] }, { role: 'writer', cards: [4] }],
  }) as unknown as Parameters<typeof changeStart>[0]
  const card = (id: number, from: string, to: string, restored = false) => ({ card: id, running: [], facts: [{ freshness: 'fresh', by: null,
    record: { id: `r${id}`, observedAt: id, fact: { kind: 'diff', files: 1, added: 1, removed: 1, from, to }, ...(restored ? { restored: { at: 1 } } : {}) } }] }) as unknown as CardEvidence

  it('is where the first agent began, also when a commit nobody recorded came before the repair', () => {
    // a to b was written, x came from elsewhere, and the repair is x to c: only the start at a shows all three.
    expect(changeStart(run([1]), [card(4, 'x', 'c'), card(3, 'b', 'b'), card(1, 'a', 'b')])).toBe('a')
  })
  it('is not guessed when the first agent left no record, only a restored one, or several began apart', () => {
    expect(changeStart(run([1]), [card(4, 'x', 'c')])).toBeNull()
    expect(changeStart(run([1]), [card(1, 'a', 'b', true), card(4, 'x', 'c')])).toBeNull()
    expect(changeStart(run([1, 2]), [card(1, 'a', 'b'), card(2, 'b', 'c')])).toBeNull()
    expect(changeStart(run([1, 2]), [card(1, 'a', 'b'), card(2, 'a', 'c')])).toBe('a')
  })
})

it('asks for an answer in the built-in words only, when there is nothing to merge', () => {
  expect(mergeWordsInPlace('Merge the reviewed change into {{merge.into}}')).toBe('Approve the reviewed change')
  expect(mergeWordsInPlace('Ship {{evidence.review.short}} to {{merge.into}}')).toBe('Ship {{evidence.review.short}} to {{merge.into}}')
})

it('reads a title that names the merge branch before there is one to name', () => {
  expect(ruleTitleWords('Merge the reviewed change into {{merge.into}}')).toBe('Merge the reviewed change into the base branch')
  expect(ruleTitleWords('Answer the reviews')).toBe('Answer the reviews')
})
