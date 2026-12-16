import { describe, expect, it } from 'vitest'
import { ruleTitleWords } from '@harnessdesk/protocol'
import { personMergeDestination } from './person-answer'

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
    expect(personMergeDestination(refs('feature', ['feature']), 'feature')).toBeNull()
  })
})

it('reads a title that names the merge branch before there is one to name', () => {
  expect(ruleTitleWords('Merge the reviewed change into {{merge.into}}')).toBe('Merge the reviewed change into the base branch')
  expect(ruleTitleWords('Answer the reviews')).toBe('Answer the reviews')
})
