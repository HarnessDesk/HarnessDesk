import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runtimeId, sessionKey, turnId, type FileChange, type GitCommitFile, type SessionId, type Turn } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore, type TurnUndo } from '../state/store'
import { closedTurnFilesKey } from '../state/snapshot'
import { TurnFiles } from './TurnFiles'

/**
 * The card under a turn, and the one refusal it can offer a way out of.
 *
 * A turn holding a deletion the agent recorded no content for cannot be undone
 * whole — writing an empty file back over the real one is the loss an undo
 * exists to prevent — and that refusal used to be the end of it, even though
 * the updates and recorded deletions beside it could still go back (#237).
 *
 * What must not happen is the offer appearing on its own: it is drawn off the
 * code the host put on that one refusal, never up front and never off any
 * other failure.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
let gitStatus: unknown = null

beforeEach(() => {
  gitStatus = null
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const KEY = sessionKey(runtimeId('codex'), 's1' as SessionId)
const TURN: Turn = { id: turnId('t1'), items: [], status: 'completed', diff: null }
const CHANGES: readonly FileChange[] = [
  { path: '/work/storefront/src/retry.ts', kind: { type: 'update' }, diff: '@@ -1,2 +1,2 @@\n-one\n+1\n two\n' },
]

const rig = async (
  answers: TurnUndo[],
  changes: readonly FileChange[] = CHANGES,
  turn = TURN,
  pendingRevert?: Promise<TurnUndo>,
  redoAnswers: TurnUndo[] = [],
  committed: string | null = null,
) => {
  let snapshot = { ...emptySnapshot(), status: 'open', activeSessionKey: KEY } as unknown as AppSnapshot
  const listeners = new Set<() => void>()
  const revertTurn = vi.fn(async () => answers.shift() ?? pendingRevert ?? { done: true, unrecoverable: false, partial: false })
  const store = {
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) },
    getSnapshot: () => snapshot,
    revertTurn,
    transport: { request: vi.fn(async (method: string) => method === 'git/status' ? gitStatus : { sha: committed }) },
    redoTurn: vi.fn(async () => redoAnswers.shift() ?? { done: true, unrecoverable: false, partial: false }),
    setDetailsTab: vi.fn(),
    openFile: vi.fn(),
    closeTurnFiles: (key: string, turnId: string) => {
      const closedTurnFiles = new Set(snapshot.closedTurnFiles)
      closedTurnFiles.add(closedTurnFilesKey(key, turnId))
      snapshot = { ...snapshot, closedTurnFiles }
      listeners.forEach((listener) => listener())
    },
  } as unknown as AppStore
  const renderCard = (nextTurn: Turn) => (
    root.render(
      <StoreProvider store={store}>
        <TurnFiles turn={nextTurn} changes={changes} root="/work/storefront" />
      </StoreProvider>,
    )
  )
  await act(async () => renderCard(turn))
  return { revertTurn, store, renderCard, refresh: (patch: Partial<AppSnapshot>) => {
    snapshot = { ...snapshot, ...patch }
    listeners.forEach(listener => listener())
  } }
}

const button = (text: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find((entry) => entry.textContent === text)

it('offers the recoverable half of a turn only after the host refuses for that reason (#237)', async () => {
  const { revertTurn } = await rig([{ done: false, unrecoverable: true, partial: false }])

  // The control: nothing extra is offered up front. Most turns have nothing
  // unrecoverable in them, and an undo that can go whole must not read as half.
  expect(button('Undo the rest')).toBeUndefined()

  await act(async () => button('Undo')!.click())
  expect(revertTurn).toHaveBeenLastCalledWith(TURN.id, KEY, {})

  const rest = button('Undo the rest')
  expect(rest).toBeDefined()
  await act(async () => rest!.click())
  expect(revertTurn).toHaveBeenLastCalledWith(TURN.id, KEY, { skipUnrecoverable: true })
})

it('offers nothing extra for a refusal with no way out', async () => {
  // A file edited since is the ordinary refusal: there is no half of it to ask for.
  const { revertTurn } = await rig([{ done: false, unrecoverable: false, partial: false }])

  await act(async () => button('Undo')!.click())

  expect(button('Undo the rest')).toBeUndefined()
  expect(button('Undo')).toBeDefined()
  expect(revertTurn).toHaveBeenCalledTimes(1)
})

it('an undo that went through offers a redo, and nothing to skip', async () => {
  await rig([{ done: true, unrecoverable: false, partial: false }])

  await act(async () => button('Undo')!.click())

  expect(button('Redo')).toBeDefined()
  expect(button('Undo the rest')).toBeUndefined()
})

it('names one edited file in the title with its totals', async () => {
  await rig([])

  expect(container.textContent).toContain('Edited retry.ts')
  expect(container.textContent).toContain('+1')
  expect(container.textContent).toContain('−1')
  expect(container.textContent).not.toContain('Edited 1 file')
  expect(container.querySelector('button[title="Open src/retry.ts"]')).toBeNull()
})

it('identifies counts from an edit report when no aggregate turn diff was recorded', async () => {
  const reported = Array.from({ length: 20 }, (_, index) => `+line ${index}\n`).join('')
  const { renderCard } = await rig([], [{ ...CHANGES[0]!, diff: reported }])
  const stats = () => container.querySelector('[data-slot="change-stats"]')
  expect(stats()?.textContent).toBe('+20−0reported edits')
  expect(stats()?.getAttribute('title')).toContain('Review counts each file against its last commit')

  const diff = 'diff --git a/src/retry.ts b/src/retry.ts\n--- a/src/retry.ts\n+++ b/src/retry.ts\n@@ -3,0 +4,15 @@\n'
    + reported.split('\n').slice(0, 15).join('\n') + '\n'
  await act(async () => renderCard({ ...TURN, diff }))
  expect(stats()?.textContent).toBe('+15−0this turn')
})

it('names a one-file addition as created', async () => {
  await rig([], [{
    path: '/work/storefront/src/new.ts',
    kind: { type: 'add' },
    diff: 'export const ready = true\n',
  }])

  expect(container.textContent).toContain('Created new.ts')
  expect(container.textContent).not.toContain('Edited new.ts')
})

it('names a one-file removal as deleted', async () => {
  await rig([], [{
    path: '/work/storefront/src/old.ts',
    kind: { type: 'delete' },
    diff: 'export const retired = true\n',
  }])

  expect(container.textContent).toContain('Deleted old.ts')
  expect(container.textContent).not.toContain('Edited old.ts')
})

it('shows three file rows and expands the rest from an N more row', async () => {
  const changes = Array.from({ length: 5 }, (_, index): FileChange => ({
    path: `/work/storefront/src/file-${index + 1}.ts`,
    kind: { type: 'update' },
    diff: '@@ -1 +1 @@\n-old\n+new\n',
  }))
  await rig([], changes)

  const fileRows = () => [...container.querySelectorAll<HTMLButtonElement>('button[title^="Open src/file-"]')]
  expect(container.textContent).toContain('Edited 5 files')
  // The counts are the app's one reading of additions and removals, and the
  // card is the system's plate card rather than a drawing of its own.
  const head = container.querySelector('[data-slot="card"] [data-slot="change-stats"]')
  // Its own scope, said: Review counts the same files against their last commit (UX round 12-15).
  expect(head?.textContent).toBe('+5−5reported edits')
  expect(head?.getAttribute('title')).toMatch(/^Counted from the edits the agent reported.*Review counts each file against its last commit/)
  expect(fileRows()[0]?.querySelector('[data-slot="change-stats"]')?.getAttribute('title')).toBe(head?.getAttribute('title'))
  expect(container.querySelector('[data-slot="card"]')?.getAttribute('data-variant')).toBe('plate')
  expect(fileRows()).toHaveLength(3)
  expect(fileRows()[0]?.querySelector('[data-slot="change-stats"]')?.textContent).toBe('+1−1')
  expect(button('2 more')).toBeDefined()

  act(() => button('2 more')?.click())
  expect(fileRows()).toHaveLength(5)
  expect(button('2 more')).toBeUndefined()
})

it('closes from an icon control at the end of the head', async () => {
  await rig([])
  const close = container.querySelector<HTMLButtonElement>('button[aria-label="Close"]')
  expect(close?.title).toBe('Hide this card. The changes stay in the Changes panel.')
  expect(close?.parentElement?.dataset.slot).toBe('tool-controls')
  expect(close?.parentElement?.lastElementChild).toBe(close)
  await act(async () => close!.click())
  expect(container.querySelector('[data-slot="card"]')).toBeNull()
})

it('keeps the close choice in the store across remounts and scopes it to the turn', async () => {
  const { renderCard } = await rig([])
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click())
  expect(container.querySelector('[data-slot="card"]')).toBeNull()
  await act(async () => root.render(null))
  await act(async () => renderCard(TURN))
  expect(container.querySelector('[data-slot="card"]')).toBeNull()
  await act(async () => root.render(null))
  await act(async () => renderCard({ ...TURN, id: turnId('t2') }))
  expect(container.querySelector('[data-slot="card"]')).not.toBeNull()
})

it('keeps Close disabled while undone, then enables it after Redo', async () => {
  await rig([{ done: true, unrecoverable: false, partial: false }])
  const close = () => container.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!
  await act(async () => button('Undo')!.click())
  expect(close().disabled).toBe(true)
  expect(close().title).toBe('Redo or keep these edits first — this card is the only way to write them back.')
  await act(async () => button('Redo')!.click())
  expect(close().disabled).toBe(false)
})

it('keeps Close present but greyed while Undo is in flight, then says why once the edits are put back', async () => {
  let finishUndo!: (result: TurnUndo) => void
  const pendingUndo = new Promise<TurnUndo>((resolve) => { finishUndo = resolve })
  await rig([], CHANGES, TURN, pendingUndo)
  await act(async () => button('Undo')!.click())
  const close = container.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!
  // Nothing is reverted yet, so there is nothing to protect to name: the
  // control only waits for the answer.
  expect(close.disabled).toBe(true)
  expect(close.title).toBe('Hide this card. The changes stay in the Changes panel.')
  await act(async () => finishUndo({ done: true, unrecoverable: false, partial: false }))
  const after = container.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!
  expect(after.disabled).toBe(true)
  expect(after.title).toBe('Redo or keep these edits first — this card is the only way to write them back.')
})

it('greys Close after a refusal that changed files, then moves to the Redo reason after success', async () => {
  await rig([
    { done: false, unrecoverable: false, partial: true },
    { done: true, unrecoverable: false, partial: false },
  ])
  const close = () => container.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!
  await act(async () => button('Undo')!.click())
  expect(close().disabled).toBe(true)
  expect(close().title).toBe("This turn's files are half changed — finish or reverse it here first.")

  await act(async () => button('Undo')!.click())
  expect(close().disabled).toBe(true)
  expect(close().title).toBe('Redo or keep these edits first — this card is the only way to write them back.')
})

it('keeps Close greyed when a refusal that changed nothing follows one that stopped partway', async () => {
  await rig([
    { done: false, unrecoverable: false, partial: true },
    { done: false, unrecoverable: false, partial: false },
  ])
  const close = () => container.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!
  await act(async () => button('Undo')!.click())
  // The second attempt is refused before it touches anything, so the files
  // are exactly as half changed as the first attempt left them.
  await act(async () => button('Undo')!.click())
  expect(close().disabled).toBe(true)
  expect(close().title).toBe("This turn's files are half changed — finish or reverse it here first.")
})

it('leaves Close enabled after an Undo refusal that changed nothing', async () => {
  await rig([{ done: false, unrecoverable: false, partial: false }])
  await act(async () => button('Undo')!.click())
  const close = container.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!
  expect(close.disabled).toBe(false)
  expect(close.title).toBe('Hide this card. The changes stay in the Changes panel.')
})

it('uses the partial reason for a stopped Redo and clears it after Redo succeeds', async () => {
  await rig(
    [{ done: true, unrecoverable: false, partial: false }],
    CHANGES,
    TURN,
    undefined,
    [
    { done: false, unrecoverable: false, partial: true },
    { done: true, unrecoverable: false, partial: false },
    ],
  )
  const close = () => container.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!
  await act(async () => button('Undo')!.click())
  await act(async () => button('Redo')!.click())
  expect(close().disabled).toBe(true)
  expect(close().title).toBe("This turn's files are half changed — finish or reverse it here first.")

  await act(async () => button('Redo')!.click())
  expect(close().disabled).toBe(false)
  expect(close().title).toBe('Hide this card. The changes stay in the Changes panel.')
})

it('Review opens Changes beside the conversation on the files the turn edited, never Editor mode', async () => {
  const { store } = await rig([])
  ;(store as any).reviewEditorFiles = vi.fn()
  ;(store as any).reviewTurnChanges = vi.fn()
  await act(async () => button('Review')!.click())
  // Named as git names them, so Changes finds them in the tree or among the branch's commits.
  expect((store as any).reviewTurnChanges).toHaveBeenCalledWith(KEY, ['src/retry.ts'])
  // Editor mode would move the conversation to the other side of the window (blind test round 3, G4).
  expect((store as any).reviewEditorFiles).not.toHaveBeenCalled()
})

it('Review of a committed turn still opens Changes on its files', async () => {
  const diff = 'diff --git a/src/retry.ts b/src/retry.ts\n--- a/src/retry.ts\n+++ b/src/retry.ts\n@@ -4,4 +4,4 @@\n a\n b\n-c\n+C\n d\n'
  const { store } = await rig([], CHANGES, { ...TURN, diff }, undefined, [], 'abcd1234567890')
  ;(store as any).reviewTurnChanges = vi.fn()
  expect(container.textContent).toContain('Committed abcd123')
  await act(async () => button('Review')!.click())
  expect((store as any).reviewTurnChanges).toHaveBeenCalledWith(KEY, ['src/retry.ts'])
})

it('retires Undo for a committed turn while retaining Review', async () => {
  await rig([], CHANGES, TURN, undefined, [], 'abcd1234567890')
  expect(container.textContent).toContain('Committed abcd123')
  expect(button('Undo')).toBeUndefined()
  expect(button('Undo the rest')).toBeUndefined()
  expect(button('Review')).toBeDefined()
})

it('keeps Undo for edits that have not been committed', async () => {
  await rig([])
  expect(button('Undo')).toBeDefined()
  expect(container.textContent).not.toContain('Committed')
})

it('retires Undo when a commit made elsewhere is observed on window focus', async () => {
  const { store } = await rig([])
  expect(button('Undo')).toBeDefined()
  vi.mocked(store.transport.request).mockResolvedValueOnce({ sha: 'beef123456' } as never)
  await act(async () => window.dispatchEvent(new Event('focus')))
  expect(container.textContent).toContain('Committed beef123')
  expect(button('Undo')).toBeUndefined()
})

// The workspace list refreshes after Commit even when its first entry is a
// different checkout. Its SHA cannot stand in for this turn's worktree.
it.each([true, false])('refreshes commit evidence for a worktree with a saved workspace entry: %s', async (listed) => {
  const { store, refresh } = await rig([])
  const main = { path: '/work/main', name: 'main', lastOpenedAt: 1, git: { branch: 'main', sha: 'unchanged' } }
  const tree = { path: '/work/storefront', name: 'storefront', lastOpenedAt: 0 }
  await act(async () => refresh({ workspace: main, workspaces: listed ? [main, tree] : [main] }))
  expect(button('Undo')).toBeDefined()
  vi.mocked(store.transport.request).mockResolvedValueOnce({ sha: 'beef123456' } as never)
  await act(async () => refresh({ workspaces: listed ? [{ ...main }, { ...tree }] : [{ ...main }] }))
  expect(container.textContent).toContain('Committed beef123')
  expect(button('Undo')).toBeUndefined()
})

it('labels outside edits without changing the turn total or undo request and follows open roots', async () => {
  const changes: FileChange[] = [
    ...CHANGES,
    { path: '/work/storefront/a.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-a\n+b' },
    { path: '/work/storefront/b.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-a\n+b' },
    { path: '/tmp/check.js', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-a\n+b' },
  ]
  const { revertTurn, refresh } = await rig([], changes)
  expect(container.textContent).toContain('Edited 4 files')
  expect(container.textContent).toContain('1 outside')
  await act(async () => button('1 more')!.click())
  expect(container.textContent).toContain('Outside')
  await act(async () => button('Undo')!.click())
  expect(revertTurn).toHaveBeenCalledWith(TURN.id, KEY, {})
  await act(async () => refresh({ workspaces: [{ path: '/tmp', name: 'tmp', lastOpenedAt: 1 }] } as Partial<AppSnapshot>))
  expect(container.textContent).not.toContain('Outside')
  expect(container.textContent).not.toContain('1 outside')
})

it('does not label an edit in a folder the conversation was given as outside, and still does for one it was not', async () => {
  const changes: FileChange[] = [
    ...CHANGES,
    // A repository the project links from beside its own folder: the host gave it to the conversation.
    { path: '/work/lib/src/x.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-a\n+b' },
    { path: '/tmp/check.js', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-a\n+b' },
  ]
  const { refresh } = await rig([], changes)
  const holding = (workspaceRoots: readonly string[]) => ({
    sessions: new Map([[KEY, { cwd: '/work/storefront', status: { type: 'idle' }, settings: { cwd: '/work/storefront', workspaceRoots } }]]),
  }) as unknown as Partial<AppSnapshot>
  // The host has not said what the conversation holds: both are outside, as they always were.
  expect(container.textContent).toContain('2 outside')
  await act(async () => refresh(holding(['/work/storefront', '/work/lib'])))
  expect(container.textContent).toContain('1 outside')
  expect(container.textContent).not.toContain('2 outside')
  expect([...container.querySelectorAll('[data-slot="chip"]')].filter(el => el.textContent === 'Outside')).toHaveLength(1)
  expect(container.querySelector('button[title="Open /tmp/check.js"]')?.textContent).toContain('Outside')
  expect(container.querySelector('button[title="Open /work/lib/src/x.ts"]')?.textContent).not.toContain('Outside')
  await act(async () => refresh(holding(['/work/storefront'])))
  expect(container.textContent).toContain('2 outside')
})

it('labels a single outside edit in its heading', async () => {
  await rig([], [{ path: '/tmp/check.js', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-a\n+b' }])
  expect(container.textContent).toContain('Edited check.js')
  expect(container.textContent).toContain('Outside')
})

it('labels both endpoints of a rename without changing file or line totals', async () => {
  await rig([], [
    { path: '/work/storefront/src/a.ts', kind: { type: 'update', movePath: '/tmp/a.ts' }, diff: '@@ -1 +1 @@\n-a\n+b' },
    { path: '/tmp/b.ts', kind: { type: 'update', movePath: '/work/storefront/src/b.ts' }, diff: '@@ -1 +1 @@\n-a\n+b' },
    { path: '/work/storefront/src/c.ts', kind: { type: 'update', movePath: '/work/storefront/src/d.ts' }, diff: '@@ -1 +1 @@\n-a\n+b' },
  ])
  expect(container.textContent).toContain('Edited 3 files')
  expect(container.textContent).toContain('2 outside')
  expect(container.querySelector('[data-slot="card"] [data-slot="change-stats"]')?.textContent).toBe('+3−3reported edits')
  expect(container.querySelector('button[title="Open src/a.ts"]')?.textContent).toContain('Outside')
  expect(container.querySelector('button[title="Open /tmp/b.ts"]')?.textContent).toContain('Outside')
  expect(container.querySelector('button[title="Open src/c.ts"]')?.textContent).not.toContain('Outside')
})

it('labels a single rename outside when only its destination is outside', async () => {
  await rig([], [{ path: '/work/storefront/src/a.ts', kind: { type: 'update', movePath: '/tmp/a.ts' }, diff: '@@ -1 +1 @@\n-a\n+b' }])
  expect(container.textContent).toContain('Edited a.ts')
  expect(container.textContent).toContain('Outside')
})

it('marks an ambiguous reported name unknown without counting it as outside', async () => {
  await rig([], [
    ...CHANGES,
    { path: 'C:relative.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-a\n+b' },
  ])
  expect(container.textContent).toContain('Edited 2 files')
  expect(container.textContent).toContain('Location unknown')
  expect(container.textContent).not.toContain('outside')
})

const THREE_EDITS: readonly FileChange[] = [
  { path: '/work/storefront/src/cart.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-const a = 1\n+const a = 2\n' },
  { path: '/work/storefront/src/cart.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-const a = 2\n+const a = 3\n' },
  { path: '/work/storefront/src/cart.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-const a = 3\n+const a = 4\n' },
]
const SHELL_TURN: Turn = {
  id: turnId('t2'), status: 'completed', diff: null,
  items: [{ id: 'c1' as never, type: 'command', command: "cat > scripts/seed.sh <<'EOF'\necho a\nEOF", cwd: '/work/storefront', origin: 'agent', status: 'completed', actions: [], output: '', exitCode: 0, durationMs: 10 }],
}

it('shows the net change of a file edited three times, not the sum (#2297)', async () => {
  await rig([], THREE_EDITS)
  expect(container.querySelector('[data-slot="card"] [data-slot="change-stats"]')?.textContent).toBe('+1−1reported edits')
})

it('keeps what Undo will not put back on Undo itself, with no warning on the card (#2298)', async () => {
  gitStatus = { root: '/work/storefront', ahead: 0, behind: 0, files: [
    { path: 'src/cart.ts', status: 'modified', staged: false },
    { path: 'scripts/seed.sh', status: 'untracked', staged: false },
  ] }
  await rig([], THREE_EDITS, SHELL_TURN)
  expect(container.textContent).not.toContain('shell command')
  expect(button('Undo')!.title).toContain('A shell command also changed seed.sh, which stays as it is.')
})

it('counts a file once when it is both staged and unstaged (#2298)', async () => {
  gitStatus = { root: '/work/storefront', ahead: 0, behind: 0, files: [
    { path: 'scripts/seed.sh', status: 'added', staged: true },
    { path: 'scripts/seed.sh', status: 'modified', staged: false },
  ] }
  await rig([], THREE_EDITS, SHELL_TURN)
  expect(button('Undo')!.title).toContain('seed.sh')
})

it('does not charge earlier dirty files to a turn whose command wrote elsewhere (#2298)', async () => {
  gitStatus = { root: '/work/storefront', ahead: 0, behind: 0, files: ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts'].map((path) => ({ path, status: 'modified', staged: false })) }
  const turn: Turn = { ...SHELL_TURN, items: [{ ...(SHELL_TURN.items[0] as object), command: 'rm tmp.log' } as never] }
  await rig([], THREE_EDITS, turn)
  expect(button('Undo')!.title).not.toContain('shell command')
})

it('stays quiet when the tree is dirty but no command in the turn could have written it', async () => {
  gitStatus = { root: '/work/storefront', ahead: 0, behind: 0, files: [{ path: 'notes.md', status: 'modified', staged: false }] }
  await rig([], THREE_EDITS)
  expect(button('Undo')!.title).not.toContain('shell command')
})

it('lists a file a shell command wrote when the turn carries its own diff, and needs no note', async () => {
  const diff = 'diff --git a/scripts/seed.sh b/scripts/seed.sh\nnew file mode 100644\n--- /dev/null\n+++ b/scripts/seed.sh\n@@ -0,0 +1,2 @@\n+echo a\n+echo b\n'
  await rig([], THREE_EDITS, { ...SHELL_TURN, diff })
  expect(container.textContent).toContain('Edited 2 files')
  expect(button('Undo')!.title).not.toContain('shell command')
})

it('names a file a shell command wrote from the repository root when the conversation runs below it', async () => {
  gitStatus = { root: '/work', resolvedRoot: '/work/storefront', ahead: 0, behind: 0, files: [] }
  const diff = 'diff --git a/storefront/gen.ts b/storefront/gen.ts\nnew file mode 100644\n--- /dev/null\n+++ b/storefront/gen.ts\n@@ -0,0 +1,2 @@\n+a\n+b\n'
  const { store } = await rig([], [], { ...SHELL_TURN, diff })
  expect(container.querySelector('[data-slot="card"] [data-slot="change-stats"]')?.textContent).toBe('+2−0this turn')
  const review = vi.fn()
  ;(store as unknown as { reviewTurnChanges: typeof review }).reviewTurnChanges = review
  await act(async () => button('Review')!.click())
  // Relative to the repository's top, which is above the conversation's folder.
  expect(review).toHaveBeenCalledWith(KEY, ['storefront/gen.ts'])
})

it('shows Redo on a remounted card when the host remembers the undo', async () => {
  const { store, renderCard } = await rig([])
  await act(async () => button('Undo')!.click())
  expect(button('Redo')).toBeDefined()

  vi.mocked(store.transport.request).mockResolvedValue({ sha: null, reverted: true })
  await act(async () => root.render(null))
  await act(async () => renderCard(TURN))

  expect(button('Undo')).toBeUndefined()
  expect(button('Redo')).toBeDefined()
  expect(container.textContent).toContain('put back')
  await act(async () => button('Redo')!.click())
  expect(store.redoTurn).toHaveBeenCalledWith(TURN.id, KEY)
  expect(button('Undo')).toBeDefined()
})

/** A card whose turn is found in these commits, oldest first, each with the files `git/commit` answers. */
const committedRig = async (
  commits: Record<string, readonly GitCommitFile[]>,
  { changes = CHANGES, turn = TURN, status = { root: '/work/storefront', ahead: 0, behind: 0, files: [] } }: {
    changes?: readonly FileChange[]; turn?: Turn; status?: object
  } = {},
) => {
  gitStatus = status
  const made = await rig([], changes, turn)
  const review = vi.fn()
  ;(made.store as unknown as { reviewTurnChanges: typeof review }).reviewTurnChanges = review
  const shas = Object.keys(commits)
  let evidence: object = { sha: shas.at(-1), commits: shas }
  let held = commits
  vi.mocked(made.store.transport.request).mockImplementation((async (method: string, params: { sha: string }) => {
    if (method === 'git/status') return gitStatus
    if (method !== 'git/commit') return evidence
    const files = held[params.sha]
    if (!files) throw new Error('unknown revision')
    return { sha: params.sha, files }
  }) as never)
  const observe = () => act(async () => { window.dispatchEvent(new Event('focus')) })
  await observe()
  return { ...made, review, answer: async (next: object, files = held) => { evidence = next; held = files; await observe() } }
}
const SHA = '5616410'.padEnd(40, '0')
const NEXT = 'beef123'.padEnd(40, '0')
const file = (path: string, added: number | null, removed: number | null, more: Partial<GitCommitFile> = {}): GitCommitFile =>
  ({ path, status: 'modified', added, removed, ...more })
const stats = () => container.querySelector('[data-slot="card"] [data-slot="change-stats"]')?.textContent
const rows = () => [...container.querySelectorAll('li')].map((row) => row.textContent)
/** What the card says to look at, each a press away from its files. */
const sentences = () => [...container.querySelectorAll('[data-turn-note]')].map((note) => note.textContent)

it('counts every file of the commit once the work is committed, and Review opens on all of them', async () => {
  const turn: Turn = { ...SHELL_TURN, items: [{ ...(SHELL_TURN.items[0] as object), command: 'echo a > src/retry.test.ts; echo b > src/wait.test.ts' } as never] }
  const { review } = await committedRig({ [SHA]: [
    file('src/retry.test.ts', 25, 0, { status: 'added' }), file('src/retry.ts', 6, 2), file('src/wait.test.ts', 14, 0, { status: 'added' }),
  ] }, { turn })
  expect(container.textContent).toContain('Edited 3 files')
  expect(stats()).toBe('+45−2this commit')
  expect(container.textContent).toContain('Committed 5616410')
  // Each of them was written by this turn: an edit, or a command that names the file.
  expect(sentences()).toEqual([])
  expect(rows()).toEqual(['src/retry.ts+6−2', 'src/retry.test.tsnew+25−0', 'src/wait.test.tsnew+14−0'])
  expect(button('Undo')).toBeUndefined()
  await act(async () => button('Review')!.click())
  expect(review).toHaveBeenCalledWith(KEY, ['src/retry.ts', 'src/retry.test.ts', 'src/wait.test.ts'], true, [SHA])
})

it('does not claim the turn edited what else the commit holds, and does not warn of it', async () => {
  await committedRig({ [SHA]: [file('docs/notes.md', 3, 1), file('src/retry.ts', 1, 1)] })
  expect(container.textContent).toContain('2 files')
  expect(container.textContent).not.toContain('Edited')
  expect(sentences()).toEqual([])
  expect(stats()).toBe('+4−2this commit')
  // Whose it is, the desk cannot tell: said under a hover, on that file alone.
  expect([...container.querySelectorAll<HTMLElement>('li button')].map((row) => row.title)).toEqual([
    'Open src/retry.ts',
    'Open docs/notes.md. The desk cannot tell whether this turn changed it.',
  ])
})

it('adds up a turn committed in several commits, each file once', async () => {
  const { review } = await committedRig({
    [SHA]: [file('src/retry.ts', 6, 2), file('src/temp.ts', 9, 0, { status: 'added' }), file('src/old.ts', 0, 0, { status: 'renamed', oldPath: 'src/older.ts' })],
    [NEXT]: [file('src/retry.ts', 1, 1), file('src/temp.ts', 0, 9, { status: 'deleted' }), file('src/new.ts', 2, 0, { status: 'renamed', oldPath: 'src/old.ts' })],
  })
  expect(container.textContent).toContain('Committed in 2 commits')
  expect(container.querySelector('[title="5616410, beef123"]')).not.toBeNull()
  // A file one of them made and the next removed is in none of the result.
  expect(rows()).toEqual(['src/retry.ts+7−3', 'src/new.tsrenamed+2−0'])
  expect(stats()).toBe('+9−3these commits')
  expect(container.querySelector('button[title^="Open src/new.ts, renamed from src/older.ts"]')).not.toBeNull()
  await act(async () => button('Review')!.click())
  expect(review).toHaveBeenCalledWith(KEY, ['src/retry.ts', 'src/new.ts'], true, [SHA, NEXT])
})

it('says what a partly committed turn left out, opens it, and offers no Undo', async () => {
  const { answer, review } = await committedRig({ [SHA]: [file('src/retry.ts', 1, 1)] })
  expect(sentences()).toEqual([])
  await answer({ sha: SHA, commits: [SHA], uncommitted: ['src/wait.ts'] })
  expect(sentences()).toEqual(['Not in the commit: wait.ts'])
  expect(container.textContent).toContain('Edited retry.ts')
  expect(button('Undo')).toBeUndefined()
  await act(async () => button('Not in the commit: wait.ts')!.click())
  // What is not committed, not the commit's files.
  expect(review).toHaveBeenLastCalledWith(KEY, ['src/wait.ts'])
})

it('names what the commit holds from before the turn, and opens it', async () => {
  const { answer, review } = await committedRig({ [SHA]: [file('src/retry.ts', 1, 1), file('notes.md', 2, 0)] })
  await answer({ sha: SHA, commits: [SHA], before: ['notes.md'] })
  expect(sentences()).toEqual(['In the commit, changed before this turn: notes.md'])
  await act(async () => button('In the commit, changed before this turn: notes.md')!.click())
  expect(review).toHaveBeenLastCalledWith(KEY, ['notes.md'], true, [SHA])
  // Known to be from before, so nothing is left unknown under its row's hover.
  expect([...container.querySelectorAll<HTMLElement>('li button')].map((row) => row.title)).toEqual(['Open src/retry.ts', 'Open notes.md'])
})

it('reads the answer once the desk says it has worked the turn out, without the person doing anything', async () => {
  const { store, refresh } = await rig([])
  expect(container.textContent).not.toContain('Committed')
  vi.mocked(store.transport.request).mockImplementation((async (method: string) =>
    method === 'session/turnCommit' ? { sha: SHA, uncommitted: ['src/wait.ts'] } : null) as never)
  await act(async () => refresh({ answeredTurns: new Map([[closedTurnFilesKey(KEY, TURN.id), 1]]) }))
  expect(container.textContent).toContain('Committed 5616410')
  expect(sentences()).toEqual(['Not in the commit: wait.ts'])

  // Told again, after a reset took the commit away: the card follows.
  vi.mocked(store.transport.request).mockImplementation((async (method: string) =>
    method === 'session/turnCommit' ? { sha: null } : null) as never)
  await act(async () => refresh({ answeredTurns: new Map([[closedTurnFilesKey(KEY, TURN.id), 2]]) }))
  expect(container.textContent).not.toContain('Committed')
  expect(button('Undo')).toBeDefined()
})

it('names three files and counts the rest, and one press opens all of them', async () => {
  const before = ['a/one.ts', 'b/one.ts', 'two.ts', 'three.ts', 'four.ts']
  const { answer, review } = await committedRig({ [SHA]: [file('src/retry.ts', 1, 1)] })
  await answer({ sha: SHA, commits: [SHA], before })
  // Two files share a name, so each is given by its whole path.
  const says = 'In the commit, changed before this turn: a/one.ts, b/one.ts, two.ts and 2 more'
  expect(sentences()).toEqual([says])
  await act(async () => button(says)!.click())
  expect(review).toHaveBeenLastCalledWith(KEY, before, true, [SHA])
})

it('names renames, deletions and binary files of a commit for what they are', async () => {
  await committedRig({ [SHA]: [
    file('logo.png', null, null), file('src/again.ts', 1, 1, { status: 'renamed', oldPath: 'src/retry.ts' }), file('src/gone.ts', 0, 8, { status: 'deleted' }),
  ] })
  // The turn's own file is found under the name the commit gave it, and comes first.
  expect(rows()).toEqual(['src/again.tsrenamed+1−1', 'logo.pngbinary', 'src/gone.tsdeleted+0−8'])
})

it('draws a very large commit a part at a time and says the rest is in Review', async () => {
  const { review } = await committedRig({ [SHA]: [file('src/retry.ts', 1, 1), ...Array.from({ length: 4000 }, (_, at) => file(`gen/${at}.ts`, 1, 0))] })
  expect(container.textContent).toContain('4001 files')
  expect(stats()).toBe('+4001−1this commit')
  await act(async () => button('3998 more')!.click())
  expect(container.querySelectorAll('li button').length).toBe(100)
  expect(container.textContent).toContain('3901 more are listed in Review.')
  await act(async () => button('Review')!.click())
  expect(review.mock.calls[0]![1]).toHaveLength(4001)
})

it('names the files from the repository root when the conversation runs below it', async () => {
  const { review, store } = await committedRig({ [SHA]: [file('docs/retry.md', 4, 0), file('storefront/src/retry.ts', 1, 1)] },
    { status: { root: '/private/work', resolvedRoot: '/private/work/storefront', ahead: 0, behind: 0, files: [] } })
  expect(rows()).toEqual(['storefront/src/retry.ts+1−1', 'docs/retry.md+4−0'])
  // A file of the same commit above the conversation's folder is not an edit that strayed.
  expect(container.textContent).not.toContain('Outside')
  await act(async () => container.querySelector<HTMLButtonElement>('button[title^="Open docs/retry.md"]')!.click())
  expect(store.openFile).toHaveBeenCalledWith('/work/docs/retry.md')
  await act(async () => button('Review')!.click())
  expect(review).toHaveBeenCalledWith(KEY, ['storefront/src/retry.ts', 'docs/retry.md'], true, [SHA])
})

it('follows an amended commit, and goes back to the edits of the turn when the commit is gone or cannot be read', async () => {
  const files = [file('src/retry.test.ts', 25, 0, { status: 'added' }), file('src/retry.ts', 6, 2)]
  const { answer, review } = await committedRig({ [SHA]: files })
  expect(container.textContent).toContain('2 files')
  await answer({ sha: NEXT, commits: [NEXT] }, { [NEXT]: [...files, file('README.md', 1, 0)] })
  expect(container.textContent).toContain('3 files')
  expect(container.textContent).toContain('Committed beef123')

  // Known to be committed, but the commit itself cannot be read.
  await answer({ sha: SHA, commits: [SHA] }, {})
  expect(container.textContent).toContain('Edited retry.ts')
  expect(container.textContent).toContain('Committed 5616410')
  expect(stats()).toBe('+1−1reported edits')
  await act(async () => button('Review')!.click())
  expect(review).toHaveBeenLastCalledWith(KEY, ['src/retry.ts'])

  await answer({ sha: null })
  expect(container.textContent).not.toContain('Committed')
  expect(button('Undo')).toBeDefined()
})

it('lists the edits of the turn, as Committed, when no commit is named whose files to list', async () => {
  // Only a merge holds them, or the host is older: the commit itself holds far more.
  const { answer, review } = await committedRig({ [SHA]: [file('src/retry.ts', 1, 1), file('theirs.ts', 90, 0)] })
  await answer({ sha: SHA })
  expect(container.textContent).toContain('Edited retry.ts')
  expect(container.textContent).toContain('Committed 5616410')
  expect(stats()).toBe('+1−1reported edits')
  expect(button('Undo')).toBeUndefined()
  await act(async () => button('Review')!.click())
  expect(review).toHaveBeenCalledWith(KEY, ['src/retry.ts'])
})

it('never lists less than the edits of the turn: one in none of the commits keeps its own row and figures', async () => {
  const changes: FileChange[] = [
    ...CHANGES,
    { path: '/work/storefront/src/wait.ts', kind: { type: 'update' }, diff: '@@ -1 +1,3 @@\n-a\n+b\n+c\n+d' },
    { path: '/tmp/check.js', kind: { type: 'add' }, diff: 'x\n' },
  ]
  const { review } = await committedRig({ [SHA]: [file('README.md', 7, 0), file('src/retry.ts', 5, 2)] }, { changes })
  expect(container.textContent).toContain('4 files')
  await act(async () => button('1 more')!.click())
  expect(rows()).toEqual(['src/retry.ts+5−2', 'src/wait.ts+3−1', '/tmp/check.jsnewOutside+1−0', 'README.md+7−0'])
  // The figures are not all of the commit's, and do not say they are.
  expect(stats()).toBe('+16−3')
  await act(async () => button('Review')!.click())
  expect(review).toHaveBeenCalledWith(KEY, ['src/retry.ts', 'src/wait.ts', '/tmp/check.js', 'README.md'], true, [SHA])
})

it('a turn from the folder that was here before stays readable and offers nothing that would write or read this one', async () => {
  const old = { ...TURN, completedAt: 50 }
  const { store, refresh } = await rig([], CHANGES, old, undefined, [], 'abc1234')
  const asked = () => (store.transport.request as unknown as ReturnType<typeof vi.fn>).mock.calls.map(([method]) => method)
  await act(async () => refresh({ history: [{ runtime: runtimeId('codex'), id: 's1' as SessionId, folderSince: 100 }] as never }))
  ;(store.transport.request as unknown as ReturnType<typeof vi.fn>).mockClear()
  await act(async () => window.dispatchEvent(new Event('focus')))
  expect(container.textContent).toContain('retry.ts')
  expect(button('Undo')).toBeUndefined()
  expect(button('Redo')).toBeUndefined()
  expect(button('Review')).toBeUndefined()
  expect(container.textContent).not.toContain('Committed')
  expect(asked()).toEqual([])
})

it('on a chat whose worktree is gone, offers no Undo or Review and says why', async () => {
  const two: readonly FileChange[] = [...CHANGES, { path: '/work/storefront/src/queue.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-a\n+b\n' }]
  const { refresh, store } = await rig([], two)
  expect(button('Undo')).toBeDefined()
  await act(async () => refresh({
    sessions: new Map([[KEY, { runtime: runtimeId('codex'), id: 's1' as SessionId, cwd: '/work/storefront', status: { type: 'idle' } }]]),
    foldersGone: new Map([['/work/storefront', 'This conversation’s folder is gone.']]),
  } as unknown as Partial<AppSnapshot>))
  expect([button('Undo'), button('Redo'), button('Review')]).toEqual([undefined, undefined, undefined])
  expect(container.textContent).toContain('Undo and Review need this chat’s folder, which is gone.')
  // Still read, and no longer pressed: there is no file to open.
  expect(container.textContent).toContain('queue.ts')
  await act(async () => [...container.querySelectorAll('li button')].forEach(one => (one as HTMLButtonElement).click()))
  expect(store.openFile).not.toHaveBeenCalled()
})

it('offers no Undo or Review where the agent still has the chat open and its folder is gone', async () => {
  const { refresh } = await rig([])
  // The message box stays, since the agent goes on; the files are gone all the same.
  await act(async () => refresh({
    sessions: new Map([[KEY, { runtime: runtimeId('codex'), id: 's1' as SessionId, cwd: '/work/storefront', status: { type: 'idle' } }]]),
    foldersGone: new Map([['/work/storefront', 'This conversation’s folder is gone.']]),
    retainedFolderSessions: new Set([KEY]),
  } as unknown as Partial<AppSnapshot>))
  expect([button('Undo'), button('Review')]).toEqual([undefined, undefined])
  expect(container.textContent).toContain('Undo and Review need this chat’s folder, which is gone.')
})

it('on a gone chat, still says what a commit left out, with nothing there to press', async () => {
  const { answer, refresh, review } = await committedRig({ [SHA]: [file('src/retry.ts', 1, 1)] })
  await answer({ sha: SHA, commits: [SHA], uncommitted: ['src/wait.ts'] })
  await act(async () => refresh({
    sessions: new Map([[KEY, { runtime: runtimeId('codex'), id: 's1' as SessionId, cwd: '/work/storefront', status: { type: 'idle' } }]]),
    foldersGone: new Map([['/work/storefront', 'This conversation’s folder is gone.']]),
  } as unknown as Partial<AppSnapshot>))
  // What was said of the commit is kept by the desk and still true; Changes has no folder to open it in.
  expect(container.textContent).toContain('Not in the commit: wait.ts')
  expect(button('Not in the commit: wait.ts')).toBeUndefined()
  expect(review).not.toHaveBeenCalled()
  expect(container.textContent).toContain('Undo and Review need this chat’s folder, which is gone.')
})
