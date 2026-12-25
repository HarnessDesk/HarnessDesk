import { describe, expect, it } from 'vitest'
import { mergeWordsInPlace, ruleTitleWords } from '@harnessdesk/protocol'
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

it('finds where a repaired change began, and nothing for one never recorded', () => {
  const diff = (from: string, to: string) => ({ kind: 'diff' as const, files: 1, added: 1, removed: 1, from, to })
  // A reviewer's own record changes nothing: it starts and ends at the same commit.
  const facts = [diff('b', 'c'), diff('b', 'b'), diff('a', 'b')]
  expect(changeStart(facts, 'c')).toBe('a')
  expect(changeStart(facts, 'z')).toBeNull()
  expect(changeStart([diff('c', 'b'), diff('b', 'c')], 'c')).toBe('b')
})

it('asks for an answer in the built-in words only, when there is nothing to merge', () => {
  expect(mergeWordsInPlace('Merge the reviewed change into {{merge.into}}')).toBe('Approve the reviewed change')
  expect(mergeWordsInPlace('Ship {{evidence.review.short}} to {{merge.into}}')).toBe('Ship {{evidence.review.short}} to {{merge.into}}')
})

it('reads a title that names the merge branch before there is one to name', () => {
  expect(ruleTitleWords('Merge the reviewed change into {{merge.into}}')).toBe('Merge the reviewed change into the base branch')
  expect(ruleTitleWords('Answer the reviews')).toBe('Answer the reviews')
})
