import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { sessionKey, turnId, type Session, type TeamState } from '@harnessdesk/protocol'

import { StoreProvider, PaneProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { requestChangesReveal, requestWorkReveal } from '../lib/changes-reveal'
import { lineNotes } from '../lib/line-notes'
import { ChangesView } from './Details'
import { TurnFiles } from './TurnFiles'
import { WorkChangesView } from './WorkToolContents'

/*
 * Blind test round 3, G4: the agent committed its edit in a new worktree, and
 * Changes said "No changes yet" while the merge card beside it offered to
 * merge the commit. Changes now reads what the conversation committed on its
 * branch since it started, names it apart from what is not committed, opens
 * there on Review, and takes line notes on it.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const BASE = 'a'.repeat(40)
const HEAD = 'b'.repeat(40)
const KEY = sessionKey('fixture', 'worktree')
const BRANCH_DIFF = [
  'diff --git a/README.md b/README.md',
  'index 1111111..2222222 100644',
  '--- a/README.md',
  '+++ b/README.md',
  '@@ -1,2 +1,2 @@',
  '-# Lantern Drift',
  '+# Lantern Drift — beta',
  ' ',
].join('\n')

let host: HTMLDivElement
let root: Root
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(async () => { await act(async () => root.unmount()); host.remove(); lineNotes.clear(String(KEY)) })

interface Rig {
  readonly base?: string
  readonly files?: readonly { path: string; status: string; staged: boolean }[]
  readonly ancestor?: boolean
  readonly diffFails?: boolean
  /** The status's branch: null is a detached HEAD. */
  readonly branch?: string | null
  /** The conversation's folder and the repository's: a project folder it shares, or its own worktree. */
  readonly folder?: string
  readonly treeDiff?: string
  readonly turnDiff?: string
  readonly teamReview?: boolean
  readonly linked?: boolean
  readonly branchDiff?: string
  /** The branch the desk can merge this worktree into, and where the two last met: at the start unless it says otherwise. */
  readonly into?: string
  readonly met?: string
  /** This conversation's own part of the branch, where another one worked in the worktree before it. */
  readonly ownDiff?: string
}

/** A commit that is in the other branch by now. */
const MERGED = 'e'.repeat(40)
const rig = async ({ base = BASE, files = [], ancestor = true, diffFails = false, branch = 'harnessdesk/readme', folder = '/work/wt', treeDiff = '', turnDiff, teamReview = false, linked = false, branchDiff = BRANCH_DIFF, into, met, ownDiff }: Rig = {}) => {
  const session = { runtime: 'fixture', id: 'worktree', cwd: folder, status: { type: 'idle' }, turns: [{ id: turnId('t1'), status: 'completed', items: [], diff: turnDiff }] } as unknown as Session
  const team = { id: 'team', members: [KEY], root: '/work', intents: [] } as unknown as TeamState
  const snapshot = { ...emptySnapshot(), activeSessionKey: KEY, teams: new Map([[team.id, team]]), sessions: new Map([[KEY, session]]), workspace: { path: folder, name: 'wt', lastOpenedAt: 1 } } as AppSnapshot
  const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === 'workspace/repositories/read' && linked) return {
      anchor: folder, kind: 'folder', decided: true, found: [],
      members: ['web', 'api'].map(name => ({ path: `${folder}/${name}`, folder: name })),
    }
    if (method === 'git/status') return { root: folder, branch, headSha: HEAD, ahead: 1, behind: 0, files }
    if (method === 'session/reviewBase') return { sha: base, source: 'recorded', ...(into ? { met: { sha: met ?? base, into } } : {}) }
    if (method === 'session/turnCommit') return { sha: null }
    // The start is before the meeting place unless another conversation's commits lie between them; a merged commit is before it.
    if (method === 'git/isAncestor' && into && params.descendant === (met ?? base)) return { ancestor: params.ancestor === MERGED || (params.ancestor === base && ownDiff === undefined) }
    if (method === 'git/isAncestor') return { ancestor }
    if (method === 'git/commitPatches') return { commits: (params.shas as string[]).map(sha => ({ sha, subject: 'Work', diff: fileDiff('merged.ts', `from ${sha[0]}`) })) }
    if (method === 'git/diffRange' && params.without !== undefined) return { diff: ownDiff ?? '' }
    if (method === 'git/diffRange' && met !== undefined && params.from === met) return { diff: params.to === HEAD && met !== HEAD ? branchDiff : '' }
    if (method === 'git/diffRange') {
      if (diffFails) throw new Error('Could not diff: object not found')
      return { diff: params.from === BASE && params.to === HEAD ? branchDiff : '' }
    }
    return { diff: treeDiff }
  })
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, notice: vi.fn(), reviewTurnChanges: requestChangesReveal, transport: { request } } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}>
    {teamReview ? <>
      <PaneProvider scope={{ paneId: 'seat', view: { kind: 'conversation', session: KEY }, sessionKey: KEY }}>
        <TurnFiles root={folder} turn={session.turns[0]!} changes={['notes.md', 'plan.md'].map(path => ({ path, kind: { type: 'add' }, diff: '+reported' }))} />
      </PaneProvider>
      <PaneProvider scope={{ paneId: 'owner', view: { kind: 'room', room: team.id }, sessionKey: null }}>
        <WorkChangesView />
      </PaneProvider>
    </> : <PaneProvider scope={{ paneId: 'owner', view: { kind: 'conversation', session: KEY }, sessionKey: KEY }}><ChangesView /></PaneProvider>}
  </StoreProvider>))
  await act(async () => { await Promise.resolve() })
  return request
}

const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === label || one.getAttribute('aria-label') === label)

it('shows what the conversation committed on its branch, never "No changes yet"', async () => {
  const request = await rig()
  expect(host.textContent).not.toContain('No changes yet')
  expect(host.textContent).toContain('Committed since this conversation started · 1')
  expect(host.textContent).toContain('README.md')
  // The tree is clean, and says so under its own name.
  expect(host.textContent).toContain('Not committed · 0')
  expect(request).toHaveBeenCalledWith('git/isAncestor', { root: '/work/wt', ancestor: BASE, descendant: HEAD })
  expect(request).toHaveBeenCalledWith('git/diffRange', { root: '/work/wt', from: BASE, to: HEAD })
})

it('says it could not read the committed changes rather than "No changes yet" when the diff fails', async () => {
  await rig({ diffFails: true })
  expect(host.textContent).toContain('Could not read the committed changes.')
  expect(host.textContent).not.toContain('No changes yet')
})

it('shows nothing committed when HEAD is not after the start: another branch checked out in a shared folder', async () => {
  // The conversation began on main in the project folder; the person then checked out a branch beside it.
  const request = await rig({ ancestor: false, branch: 'feature/elsewhere', folder: '/work/project' })
  expect(host.textContent).not.toContain('Committed since')
  expect(host.textContent).toContain('No changes yet')
  expect(request).not.toHaveBeenCalledWith('git/diffRange', expect.anything())
})

it('names commits in a shared project folder for what they are: committed since the conversation started', async () => {
  await rig({ branch: 'main', folder: '/work/project' })
  expect(host.textContent).toContain('Committed since this conversation started · 1')
  expect(host.textContent).not.toContain('on this branch')
})

it('reads committed work on a detached HEAD the same way', async () => {
  await rig({ branch: null })
  expect(host.textContent).toContain('Committed since this conversation started · 1')
})

it('lists a file edited again after its commit in both places', async () => {
  const treeDiff = ['diff --git a/README.md b/README.md', '--- a/README.md', '+++ b/README.md', '@@ -1 +1 @@', '-# Lantern Drift — beta', '+# Lantern Drift - beta'].join('\n')
  await rig({ files: [{ path: 'README.md', status: 'modified', staged: false }], treeDiff })
  expect(host.textContent).toContain('Committed since this conversation started · 1')
  expect(host.textContent).toContain('Not committed · 1')
  expect([...host.querySelectorAll('[title="README.md"]')].length).toBe(2)
})

// What the host measures from there is tested on real repositories (packages/server/test/merge-shown.test.ts).
it('names what a merge would bring by the branch that does not have it, not by when the conversation started', async () => {
  await rig({ into: 'main' })
  expect(host.textContent).toContain('Not in main yet · 1')
  expect(host.textContent).not.toContain('since this conversation started')
})

it('says there is nothing that branch does not have, also once all of it is merged', async () => {
  await rig({ into: 'main', base: HEAD })
  expect(host.textContent).toContain('No changes that main does not have')
  expect(host.textContent).not.toContain('No changes yet')
})

it('lists what this conversation did, and says what else its branch holds without listing it', async () => {
  // A reviewer that began in the writer's worktree, once the writer had committed.
  await rig({ into: 'main', met: 'c'.repeat(40), ownDiff: '', branchDiff: fileDiff('writer.ts', 'written') })
  expect(host.textContent).not.toContain('writer.ts')
  expect(host.textContent).not.toContain('No changes')
  expect(host.textContent).toContain('Not in main yet · 1')
  // A press shows it, and another puts it away.
  await act(async () => button('Show')!.click())
  expect(host.textContent).toContain('writer.ts')
  await act(async () => button('Hide')!.click())
  expect(host.textContent).not.toContain('writer.ts')
  // See changes is about the merge, which takes all of it.
  await act(async () => requestWorkReveal(KEY, 'commits'))
  expect(host.textContent).toContain('writer.ts')
  expect(openedRows()).toBe(1)
})

it('keeps the two apart when both have committed', async () => {
  await rig({ into: 'main', met: 'c'.repeat(40), ownDiff: fileDiff('mine.ts', 'mine'), branchDiff: fileDiff('mine.ts', 'mine') + fileDiff('writer.ts', 'written') })
  expect(host.textContent).toContain('Committed since this conversation started · 1')
  expect(host.textContent).toContain('mine.ts')
  expect(host.textContent).toContain('Not in main yet · 2')
  expect(host.textContent).not.toContain('writer.ts')
})

it('finds the commits of an earlier turn by a Review of it, though they are merged', async () => {
  const request = await rig({ into: 'main', met: HEAD })
  expect(host.textContent).toContain('No changes that main does not have')
  await act(async () => requestChangesReveal(KEY, ['merged.ts'], true, [MERGED]))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(request).toHaveBeenCalledWith('git/commitPatches', { root: '/work/wt', shas: [MERGED] })
  expect(host.textContent).toContain('This turn’s commits · 1')
  expect(host.textContent).toContain('merged.ts')
  expect(openedRows()).toBe(1)
  expect(host.querySelector('[role="status"]')?.textContent ?? '').not.toContain('no patch is available')
  // Another turn's Review is another turn's: what this one showed goes.
  await act(async () => requestWorkReveal(KEY, 'uncommitted'))
  expect(host.textContent).not.toContain('merged.ts')
})

it('leaves the Review of a turn that is not merged where its commits are listed', async () => {
  const request = await rig({ into: 'main' })
  await act(async () => requestChangesReveal(KEY, ['README.md'], true, ['d'.repeat(40)]))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(request).not.toHaveBeenCalledWith('git/commitPatches', expect.anything())
  expect(host.textContent).not.toContain('This turn’s commits')
  expect(openedRows()).toBe(1)
})

it('finds an earlier turn’s merged files where nobody can name its commits, from where the conversation started', async () => {
  await rig({ into: 'main', met: HEAD })
  await act(async () => requestChangesReveal(KEY, ['README.md']))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(host.textContent).toContain('Committed earlier in this conversation · 1')
  expect(host.textContent).toContain('README.md')
  expect(openedRows()).toBe(1)
})

it('opens on the uncommitted files for a press that asks for them, whatever was set before', async () => {
  await rig({ into: 'main', files: [{ path: 'draft.ts', status: 'modified', staged: false }] })
  await act(async () => [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find(one => one.textContent === 'Staged')!.click())
  expect(host.textContent).toContain('Nothing staged.')
  const scrolled: Element[] = []
  const original = Element.prototype.scrollIntoView
  Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this) }
  try { await act(async () => requestWorkReveal(KEY, 'uncommitted')) } finally { Element.prototype.scrollIntoView = original }
  expect(host.textContent).toContain('draft.ts')
  expect(scrolled.at(-1)?.textContent).toBe('Not committed · 1')
})

it('says "No changes yet" only when nothing is committed since the start either', async () => {
  await rig({ base: HEAD })
  expect(host.textContent).toContain('No changes yet')
  expect(host.textContent).not.toContain('Committed since')
})

it.each([false, true])('explains once why the reported files in a Team seat cannot be reviewed (linked repositories: %s)', async linked => {
  await rig({ base: HEAD, teamReview: true, linked })
  expect(host.textContent).toContain('Created 2 files')
  await act(async () => button('Review')!.click())
  expect([...host.querySelectorAll('[role="status"]')].map(status => status.textContent)
    .filter(text => text?.includes('no patch'))).toEqual(['The agent reported these edits, but no patch is available for those files.'])
})

it('opens the committed file on Review, and takes a line note there', async () => {
  await rig()
  expect(host.querySelector('button[aria-label^="Add a note"]')).toBeNull()
  await act(async () => requestChangesReveal(KEY, ['README.md']))
  // The file the turn edited is open at its diff, with the visible note button on each line.
  const plus = host.querySelector<HTMLButtonElement>('button[aria-label="Add a note on line 1"]')
  expect(plus).not.toBeNull()
  await act(async () => plus!.click())
  const field = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Note for the agent"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Use a hyphen')
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => button('Add to notes')!.click())
  expect(lineNotes.of(String(KEY)).map(note => note.note)).toEqual(['Use a hyphen'])
  expect(lineNotes.of(String(KEY))[0]!.quoted).toContain('README.md:1')
  expect(host.textContent).toContain('Send note to agent')
})

it('keeps the scope in view on Review: the committed heading, then its file (kenji-57)', async () => {
  await rig()
  const scrolled: Element[] = []
  const original = Element.prototype.scrollIntoView
  Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this) }
  try {
    await act(async () => requestChangesReveal(KEY, ['README.md']))
  } finally { Element.prototype.scrollIntoView = original }
  // The words saying what the figure is counted against come into view first,
  // so the file never reads as this turn's own edit.
  expect(scrolled[0]?.textContent).toBe('Committed since this conversation started · 1')
  expect(scrolled[1]?.textContent).toContain('README.md')
})

const fileDiff = (path: string, line: string): string => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-before\n+${line}\n`
const openedRows = (): number => [...host.querySelectorAll('button')].filter(one => one.textContent === 'Revise…').length

it('opens every file of a commit on Review, though one is edited again since and the turn has a patch of its own', async () => {
  await rig({
    branchDiff: ['a.ts', 'b.ts', 'c.ts'].map(path => fileDiff(path, `committed ${path}`)).join(''),
    turnDiff: fileDiff('a.ts', 'committed a.ts'),
    files: [{ path: 'a.ts', status: 'modified', staged: false }],
    treeDiff: fileDiff('a.ts', 'edited again'),
  })
  const scrolled: Element[] = []
  const original = Element.prototype.scrollIntoView
  Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this) }
  try {
    await act(async () => requestChangesReveal(KEY, ['a.ts', 'b.ts', 'c.ts'], true))
  } finally { Element.prototype.scrollIntoView = original }
  expect(scrolled[0]?.textContent).toBe('Committed since this conversation started · 3')
  expect(openedRows()).toBe(3)
  // Stage belongs to the tree: the later edit of a.ts is not what Review opened.
  expect(button('Stage')).toBeUndefined()
  // One of several closes by itself.
  await act(async () => host.querySelector<HTMLElement>('[title="b.ts"]')!.click())
  expect(openedRows()).toBe(2)
})

it("never opens another linked repository's file of the same name for a commit it does not hold", async () => {
  await rig({ linked: true, files: [{ path: 'README.md', status: 'modified', staged: false }], treeDiff: BRANCH_DIFF })
  await act(async () => requestChangesReveal(KEY, ['README.md'], true))
  expect(openedRows()).toBe(0)
  expect(host.querySelector('[role="status"]')?.textContent).toContain('no patch is available')
})

it('lists the files of a very large commit on Review without opening every one', async () => {
  const paths = Array.from({ length: 60 }, (_, at) => `gen/${at}.ts`)
  await rig({ branchDiff: paths.map(path => fileDiff(path, 'x')).join('') })
  const scrolled: Element[] = []
  const original = Element.prototype.scrollIntoView
  Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this) }
  try {
    await act(async () => requestChangesReveal(KEY, paths, true))
  } finally { Element.prototype.scrollIntoView = original }
  expect(scrolled[0]?.textContent).toBe('Committed since this conversation started · 60')
  expect(openedRows()).toBe(0)
})

it('labels the working-tree total when opened from a turn that touched fewer files', async () => {
  await rig({
    turnDiff: BRANCH_DIFF,
    files: [{ path: 'README.md', status: 'modified', staged: false }, { path: 'notes.md', status: 'untracked', staged: false }],
  })
  await act(async () => requestChangesReveal(KEY, ['README.md']))
  expect(host.textContent).toContain('This turn · 1 file')
  expect(host.textContent).toContain('2 working tree files')
})

it('lands on the file in the tree when the turn left it uncommitted', async () => {
  await rig({ files: [{ path: 'README.md', status: 'modified', staged: false }] })
  await act(async () => requestChangesReveal(KEY, ['README.md']))
  // The uncommitted file is the one open (Stage belongs to the tree), not its committed twin.
  expect(button('Stage')).toBeDefined()
  expect([...host.querySelectorAll('button')].filter(one => one.textContent === 'Revise…')).toHaveLength(1)
})

// Blind test round 6, G4: the agent amended its commit, and the open diff kept
// the first commit's line. An amend moves HEAD sideways, the file list and its
// counts stay the same; the diff must still follow the new HEAD.
it('follows an amended commit after the turn that amended it ends', async () => {
  const AMENDED = 'c'.repeat(40)
  const AMENDED_DIFF = BRANCH_DIFF.replace('+# Lantern Drift — beta', '+# Lantern Drift - beta')
  let head = HEAD
  let session = { runtime: 'fixture', id: 'worktree', cwd: '/work/wt', status: { type: 'idle' }, turns: [{ id: turnId('t1'), status: 'completed', items: [] }] } as unknown as Session
  const listeners = new Set<() => void>()
  let snapshot = { ...emptySnapshot(), activeSessionKey: KEY, sessions: new Map([[KEY, session]]), workspace: { path: '/work/wt', name: 'wt', lastOpenedAt: 1 } } as AppSnapshot
  const publish = (next: Session): void => {
    session = next
    snapshot = { ...snapshot, sessions: new Map([[KEY, session]]) }
    listeners.forEach(one => one())
  }
  const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === 'git/status') return { root: '/work/wt', branch: 'harnessdesk/readme', headSha: head, ahead: 1, behind: 0, files: [] }
    if (method === 'session/reviewBase') return { sha: BASE, source: 'recorded' }
    if (method === 'git/isAncestor') return { ancestor: true }
    if (method === 'git/diffRange') return { diff: params.to === AMENDED ? AMENDED_DIFF : BRANCH_DIFF }
    return { diff: '' }
  })
  const store = { subscribe: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn) }, getSnapshot: () => snapshot, notice: vi.fn(), transport: { request } } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}><PaneProvider scope={{ paneId: 'owner', view: { kind: 'conversation', session: KEY }, sessionKey: KEY }}><ChangesView /></PaneProvider></StoreProvider>))
  await act(async () => { await Promise.resolve() })
  await act(async () => requestChangesReveal(KEY, ['README.md']))
  expect(host.textContent).toContain('Lantern Drift — beta')
  await act(async () => publish({ ...session, status: { type: 'active' }, turns: [...session.turns, { id: turnId('t2'), status: 'inProgress', items: [] }] } as unknown as Session))
  head = AMENDED
  await act(async () => publish({ ...session, status: { type: 'idle' }, turns: [session.turns[0], { id: turnId('t2'), status: 'completed', items: [] }] } as unknown as Session))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(host.textContent).toContain('Lantern Drift - beta')
  expect(host.textContent).not.toContain('Lantern Drift — beta')
})

// The same amend when the desk's busy and idle reach the window together (or
// the busy state is never seen): only the finished turn says anything moved.
it('follows an amended commit when the turn ends without a busy state the panel saw', async () => {
  const AMENDED = 'c'.repeat(40)
  const AMENDED_DIFF = BRANCH_DIFF.replace('+# Lantern Drift — beta', '+# Lantern Drift - beta')
  let head = HEAD
  let session = { runtime: 'fixture', id: 'worktree', cwd: '/work/wt', status: { type: 'idle' }, turns: [{ id: turnId('t1'), status: 'completed', items: [] }] } as unknown as Session
  const listeners = new Set<() => void>()
  let snapshot = { ...emptySnapshot(), activeSessionKey: KEY, sessions: new Map([[KEY, session]]), workspace: { path: '/work/wt', name: 'wt', lastOpenedAt: 1 } } as AppSnapshot
  const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === 'git/status') return { root: '/work/wt', branch: 'harnessdesk/readme', headSha: head, ahead: 1, behind: 0, files: [] }
    if (method === 'session/reviewBase') return { sha: BASE, source: 'recorded' }
    if (method === 'git/isAncestor') return { ancestor: true }
    if (method === 'git/diffRange') return { diff: params.to === AMENDED ? AMENDED_DIFF : BRANCH_DIFF }
    return { diff: '' }
  })
  const store = { subscribe: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn) }, getSnapshot: () => snapshot, notice: vi.fn(), transport: { request } } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}><PaneProvider scope={{ paneId: 'owner', view: { kind: 'conversation', session: KEY }, sessionKey: KEY }}><ChangesView /></PaneProvider></StoreProvider>))
  await act(async () => { await Promise.resolve() })
  await act(async () => requestChangesReveal(KEY, ['README.md']))
  expect(host.textContent).toContain('Lantern Drift — beta')
  head = AMENDED
  session = { ...session, turns: [session.turns[0], { id: turnId('t2'), status: 'completed', items: [] }] } as unknown as Session
  snapshot = { ...snapshot, sessions: new Map([[KEY, session]]) }
  await act(async () => { listeners.forEach(one => one()) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(host.textContent).toContain('Lantern Drift - beta')
})

// Blind test round 21, G4 (third report): after the agent revised an
// uncommitted em dash to a hyphen, the open README diff was said to still show
// the em dash. The two diffs below were recorded from real git (`git diff --
// README.md` in a repository whose README was already modified, before and
// after the second edit of the same line); the renderer may not run git itself.
// The file is open in Changes as Review leaves it, the status does not change,
// and the open diff must draw the hyphen and no em dash, mid-turn and after.
const DASH_DIFF = 'diff --git a/README.md b/README.md\nindex 85e8efa..1f871d5 100644\n--- a/README.md\n+++ b/README.md\n@@ -1,3 +1,3 @@\n-# Lantern Drift\n+# Lantern Drift — beta\n \n An original small 3D web game.\n'
const HYPHEN_DIFF = 'diff --git a/README.md b/README.md\nindex 85e8efa..fe3806a 100644\n--- a/README.md\n+++ b/README.md\n@@ -1,3 +1,3 @@\n-# Lantern Drift\n+# Lantern Drift - beta\n \n An original small 3D web game.\n'
it('redraws an open uncommitted diff when the agent revises the same line again (round 21, G4)', async () => {
  const repo = '/work/lantern-drift'
  let worktree = DASH_DIFF
  let session = { runtime: 'fixture', id: 'worktree', cwd: repo, status: { type: 'idle' }, turns: [{ id: turnId('t1'), status: 'completed', items: [] }] } as unknown as Session
  const listeners = new Set<() => void>()
  let snapshot = { ...emptySnapshot(), activeSessionKey: KEY, sessions: new Map([[KEY, session]]), workspace: { path: repo, name: 'wt', lastOpenedAt: 1 } } as AppSnapshot
  const publish = (next: Session): void => {
    session = next
    snapshot = { ...snapshot, sessions: new Map([[KEY, session]]) }
    listeners.forEach(one => one())
  }
  const head = 'f'.repeat(40)
  const request = vi.fn(async (method: string) => {
    if (method === 'git/status') return { root: repo, branch: 'main', headSha: head, ahead: 0, behind: 0, files: [{ path: 'README.md', status: 'modified', staged: false }] }
    if (method === 'session/reviewBase') return { sha: head, source: 'recorded' }
    if (method === 'git/isAncestor') return { ancestor: true }
    if (method === 'git/diffRange') return { diff: '' }
    if (method === 'git/diff') return { diff: worktree }
    return null
  })
  const store = { subscribe: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn) }, getSnapshot: () => snapshot, notice: vi.fn(), transport: { request } } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}><PaneProvider scope={{ paneId: 'owner', view: { kind: 'conversation', session: KEY }, sessionKey: KEY }}><ChangesView /></PaneProvider></StoreProvider>))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  await act(async () => requestChangesReveal(KEY, ['README.md']))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  const drawn = (): string => [...host.querySelectorAll('td')].map(cell => cell.textContent).join('\n')
  expect(drawn()).toContain('Lantern Drift — beta')

  // The note's turn: the agent's edit of the same line lands while it runs.
  await act(async () => publish({ ...session, status: { type: 'active' }, turns: [...session.turns, { id: turnId('t2'), status: 'inProgress', items: [] }] } as unknown as Session))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(drawn()).toContain('Lantern Drift — beta')
  worktree = HYPHEN_DIFF
  const edit = { id: 'e1', type: 'fileChange', status: 'completed', changes: [{ path: 'README.md', kind: { type: 'update' }, diff: '' }] }
  await act(async () => publish({ ...session, turns: [session.turns[0], { id: turnId('t2'), status: 'inProgress', items: [edit] }] } as unknown as Session))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(drawn()).toContain('Lantern Drift - beta')
  expect(drawn()).not.toContain('—')

  await act(async () => publish({ ...session, status: { type: 'idle' }, turns: [session.turns[0], { id: turnId('t2'), status: 'completed', items: [edit] }] } as unknown as Session))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(drawn()).toContain('Lantern Drift - beta')
  expect(drawn()).not.toContain('—')
})
