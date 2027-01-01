import { describe, expect, it } from 'vitest'

import type { WorktreeMergeState } from '@harnessdesk/protocol'

import { commitSubject, mergeBackMark, mergeBackShown, mergeBackView, someFiles, type MergeBackSight } from './merge-back'

const STATE: WorktreeMergeState = { base: 'main', branch: 'harnessdesk/parser', tip: 'b1b1b1b', baseTip: 'a0a0a0a', ahead: 2, behind: 0, uncommitted: [], merging: false, mergeHead: null, conflicts: [] }

describe('mergeBackView', () => {
  it('asks nothing without a base to merge into, or with nothing to merge', () => {
    expect(mergeBackView({ ...STATE, base: null })).toBeNull()
    expect(mergeBackView({ ...STATE, base: 'harnessdesk/parser' })).toBeNull()
    expect(mergeBackView({ ...STATE, ahead: 0 })).toBeNull()
  })

  it('offers to bring the base in first only when it has moved', () => {
    expect(mergeBackView(STATE)?.choices.map((choice) => choice.id)).toEqual(['merge', 'see', 'later'])
    const behind = mergeBackView({ ...STATE, behind: 3 })
    expect(behind?.detail).toContain('main has 3 new commits since this branch started.')
    expect(behind?.choices.map((choice) => choice.id)).toEqual(['merge', 'see', 'bring', 'later'])
  })

  it('has a merge to press only for commits that can be opened first', () => {
    const none = { own: null, read: null }
    const pressable = (state: WorktreeMergeState, sight: MergeBackSight) => mergeBackView(state, null, '', '/w', none, sight)?.choices
      .filter((choice) => !choice.disabled && (choice.id === 'merge' || choice.id === 'commit' || choice.id === 'bring')).map((choice) => choice.id)
    const mixed = { ...STATE, uncommitted: ['a.ts'] }
    expect(pressable(STATE, 'shown')).toEqual(['merge'])
    expect(pressable(mixed, 'shown')).toEqual(['commit'])
    for (const sight of ['reading', 'commits', 'folder'] as const) for (const state of [STATE, mixed]) expect(pressable(state, sight), sight).toEqual([])
    // Files that are only in the working tree are named on the card and listed in Changes: there is no commit to read.
    expect(pressable({ ...mixed, ahead: 0 }, 'commits')).toEqual(['commit'])
    expect(mergeBackView({ ...STATE, ahead: 1 }, null, '', '/w', none, 'commits')?.detail).toBe('What it changes could not be read, so no merge is offered here. History lists the commits one by one.')
  })

  it('asks for a commit before a merge, and for an abort while one is underway', () => {
    const fresh = { ...STATE, ahead: 0 }
    expect(mergeBackView({ ...fresh, uncommitted: ['a.ts', 'b.ts'] })).toMatchObject({ kind: 'uncommitted', detail: '2 files not committed.' })
    const resolved = mergeBackView({ ...fresh, merging: true })
    expect(resolved?.detail).toBe('Conflicts resolved, not committed.')
    expect(mergeBackView({ ...fresh, merging: true, uncommitted: ['x.ts'] })?.detail).toBe('Conflicts resolved, 1 file not committed.')
    expect(resolved?.choices.map((choice) => choice.id)).toEqual(['commit', 'review', 'abort'])
  })

  it('offers no merge of work that changes the hooks the merge would run', () => {
    const committed = mergeBackView({ ...STATE, behind: 1, changesHooks: ['.hooks/post-merge'] })
    expect(committed?.message).toBe("This work changes the project's Git hooks (post-merge), which run at the merge. Review it first.")
    expect(committed?.detail).toBe('Then merge harnessdesk/parser into main yourself.')
    expect(committed?.choices.map((choice) => choice.id)).toEqual(['review', 'later'])
    expect(committed?.choices[0]).toMatchObject({ label: 'Review first', primary: true })
    const uncommitted = { ...STATE, ahead: 0, uncommitted: ['a.ts', '.hooks/post-merge'], changesHooks: ['.hooks/post-merge'] }
    expect(mergeBackView(uncommitted)?.detail).toBe('Then commit it and merge harnessdesk/parser into main yourself.')
    expect(mergeBackView(uncommitted)?.files).toBeUndefined()
    expect(mergeBackView({ ...uncommitted, merging: true })?.choices.map((choice) => choice.id)).toEqual(['review', 'abort'])
    // A conflict is still first: it is resolved in the worktree, where no hook runs.
    expect(mergeBackView({ ...uncommitted, merging: true, conflicts: ['a.ts'] })?.kind).toBe('conflicts')
  })

  it('names the branch where it is not the conversation’s own, and its commits, a few and in one line each', () => {
    const own = { own: 'harnessdesk/parser', read: 'park' }
    const on = { base: 'main', branch: 'park', tip: 'b', baseTip: 'a', ahead: 0, behind: 0, uncommitted: ['a.ts'], merging: false, mergeHead: null, conflicts: [] }
    const detail = (state: object) => mergeBackView({ ...on, ...state } as WorktreeMergeState, null, 'Name', '', own)?.detail
    expect(detail({})).toBe('1 file not committed on park.')
    expect(detail({ ahead: 7, commits: ['One', 'Two', 'Three', 'Four', `Five ${'word '.repeat(30)}`] }))
      .toBe('1 file not committed, and 7 commits on park go in with it: “One”, “Two”, “Three”, “Four”, “Five word word word word word word word word word word word word word…” and 2 more.')
  })

  it('says how many commits already on the branch go in with the files', () => {
    const detail = (more: Partial<WorktreeMergeState>) => mergeBackView({ ...STATE, uncommitted: ['a.ts'], ...more })?.detail
    expect(detail({})).toBe('1 file not committed, and 2 commits go in with it.')
    expect(detail({ ahead: 1, uncommitted: ['a.ts', 'b.ts'] })).toBe('2 files not committed, and 1 commit goes in with them.')
    expect(detail({ merging: true })).toBe('Conflicts resolved, 1 file not committed, and 2 commits go in with it.')
    expect(detail({ merging: true, uncommitted: [] })).toBe('Conflicts resolved, not committed, and 2 commits go in with it.')
    expect(detail({ leavesOut: ['hooks'] })).toBe('1 file not committed, and 2 commits go in with it. Commit hooks do not run.')
    // Nothing goes in from a card that cannot name its files.
    expect(detail({ uncommitted: Array.from({ length: 101 }, (_, at) => `${at}.ts`) })).toBe('101 files not committed, too many to name here.')
  })

  it('goes with main’s commit whenever it counted commits against it', () => {
    expect(mergeBackShown({ ...STATE, uncommitted: ['a.ts'] })).toEqual({ branch: 'harnessdesk/parser', tip: 'b1b1b1b', mergeHead: null, baseTip: 'a0a0a0a' })
    expect(mergeBackShown({ ...STATE, ahead: 0, uncommitted: ['a.ts'] })).toEqual({ branch: 'harnessdesk/parser', tip: 'b1b1b1b', mergeHead: null })
  })

  it('puts a conflict first, as a warning', () => {
    expect(mergeBackView({ ...STATE, uncommitted: ['x.ts'], merging: true, conflicts: ['x.ts'] })).toMatchObject({
      kind: 'conflicts',
      tone: 'warning',
      message: 'The merge into main stopped: x.ts conflicts.',
    })
  })

  it('offers the push only for a merge that made a commit', () => {
    const merged = { kind: 'merged', base: 'main', commit: 'abcdef123', root: '/code/repo', summary: '' } as const
    expect(mergeBackView(STATE, { ...merged, upToDate: false })?.choices.map((choice) => choice.id)).toEqual(['done', 'push', 'remove'])
    expect(mergeBackView(STATE, { ...merged, upToDate: true })?.choices.map((choice) => choice.id)).toEqual(['done', 'remove'])
  })

  it('says beside a merge that landed where the person’s own edits are', () => {
    const merged = { kind: 'merged', base: 'main', commit: 'abcdef123', root: '/code/repo', summary: '', upToDate: false, note: 'Your own changes are in stash@{0}.' } as const
    const view = mergeBackView(STATE, merged)
    expect(view?.tone).toBe('success')
    expect(view?.detail).toBe('As abcdef1, not pushed. Your own changes are in stash@{0}.')
  })

  it('offers no push for a branch the main checkout does not have checked out', () => {
    const merged = { kind: 'merged', base: 'main', commit: 'abcdef123', root: '/code/repo', summary: '', upToDate: false, pushable: false } as const
    expect(mergeBackView(STATE, merged)?.choices.map((choice) => choice.id)).toEqual(['done', 'remove'])
  })
})

it('proposes a commit subject from the conversation’s name, one line and not too long', () => {
  expect(commitSubject('  Round prices\n up ', ['a.ts'])).toBe('Round prices up')
  expect(commitSubject('', ['src/a.ts', 'b.ts', 'c.ts'])).toBe('Change a.ts, b.ts and 1 more')
  const long = commitSubject('Make the checkout retry once when it times out, and cover that with a test, please', ['a.ts'])
  expect(long).toBe('Make the checkout retry once when it times out, and cover that with a…')
})

it('takes the message of a merge underway from Git, not from the conversation', () => {
  const view = mergeBackView({ ...STATE, merging: true, uncommitted: ['x.ts'], mergeMessage: "Merge branch 'main' into harnessdesk/parser\n\n# Conflicts:" }, null, 'Round prices up')
  expect(view?.commitMessage).toBe("Merge branch 'main' into harnessdesk/parser")
})

it('names a few files and counts the rest', () => {
  expect(someFiles(['src/a.ts'])).toBe('a.ts')
  expect(someFiles(['src/a.ts', 'b.ts', 'c.ts', 'd.ts'])).toBe('a.ts, b.ts and 2 more')
})

it('marks new work as different from what was dismissed', () => {
  expect(mergeBackMark(STATE)).toBe(mergeBackMark({ ...STATE }))
  expect(mergeBackMark(STATE)).not.toBe(mergeBackMark({ ...STATE, ahead: 3 }))
})
