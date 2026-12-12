import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sessionKey, type GitConclusion, type GitFileStatus } from '@harnessdesk/protocol'
import { StoreProvider, PaneProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { MountProvider } from '../panels/mount'
import { ChangesView } from './Details'

/**
 * A merge that stopped on a conflict, as the Changes pane shows it (#2340).
 * git stages the files it merged by itself and leaves only the conflicts in
 * the working tree, so the pane read "Working tree · 1" in the middle of a
 * six-file merge; the merge's staged files now stay in view beside the
 * conflict. A conflicted file opens as its conflicts, not as raw markers.
 */

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const mounted: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const undo of mounted.splice(0)) await undo()
})

const MARKED = 'a\n<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> ' + 'd'.repeat(40) + '\n'

const open = async (files: readonly GitFileStatus[], concluding: GitConclusion | null, content = MARKED, pinned?: string, workspace = '/fixture') => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const key = sessionKey('fixture', 'one')
  const snapshot = { ...emptySnapshot(), workspace: { path: workspace, name: 'Fixture', lastOpenedAt: 1 } }
  const request = vi.fn(async (method: string, _params?: unknown) => {
    if (method === 'git/status') return { root: pinned ?? '/fixture', branch: 'main', ahead: 0, behind: 0, files, concluding }
    if (method === 'git/concludingMessage') return { message: concluding ? "Merge branch 'feature' into main" : null }
    if (method === 'workspace/readFile') return { kind: 'text', content, hash: 'h0', truncated: false }
    if (method === 'git/stage' || method === 'git/unstage') return null
    return { diff: '' }
  })
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, focusPane: vi.fn(), notice: vi.fn(), openFile: vi.fn(), transport: { request } } as unknown as AppStore
  await act(async () => root.render(
    <StoreProvider store={store}>
      <PaneProvider scope={{ paneId: 'owner', keyboardMountId: 'tool', view: { kind: 'conversation', session: key }, sessionKey: key }}>
        <MountProvider scope={{ area: 'right', id: 'changes-1', view: pinned ? { kind: 'changes', root: pinned } : { kind: 'changes' }, fixed: true }}>
          <ChangesView />
        </MountProvider>
      </PaneProvider>
    </StoreProvider>,
  ))
  mounted.push(async () => { await act(async () => root.unmount()); host.remove() })
  const select = async (name: string) => {
    const row = [...host.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.includes(name))!
    await act(async () => row.click())
  }
  const calls = (method: string) => request.mock.calls.filter((call) => call[0] === method).map((call) => call[1])
  const filter = async (value: string) => {
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Filter files"]')!
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })) })
  }
  return { host, select, calls, filter, store }
}

const conflict: GitFileStatus = { path: 'src/data.js', status: 'conflicted', staged: false }
const MERGED: GitFileStatus[] = [
  { path: 'src/one.js', status: 'modified', staged: true },
  { path: 'src/two.js', status: 'added', staged: true },
  { path: 'README.md', status: 'modified', staged: true },
]

describe('Changes during a merge', () => {
  it("keeps the merge's staged files in view beside the conflict, without turning Staged on", async () => {
    const view = await open([conflict, ...MERGED], 'merge')
    expect(view.host.textContent).toContain('Not committed · 1')
    expect(view.host.textContent).toContain('Staged for the merge · 3')
    for (const name of ['one.js', 'two.js', 'README.md']) expect(view.host.textContent).toContain(name)
  })

  it('lists a file staged and changed again once, in the working tree', async () => {
    const view = await open([conflict, ...MERGED, { path: 'src/one.js', status: 'modified', staged: false }], 'merge')
    expect(view.host.textContent).toContain('Not committed · 2')
    expect(view.host.textContent).toContain('Staged for the merge · 2')
  })

  it("shows a merged file's staged diff", async () => {
    const view = await open([conflict, ...MERGED], 'merge')
    await view.select('two.js')
    expect(view.calls('git/diff')).toContainEqual({ root: '/fixture', path: 'src/two.js', staged: true })
  })

  it('says what is left once every conflict is settled', async () => {
    const view = await open(MERGED, 'merge')
    expect(view.host.textContent).toContain('No conflicts left. Commit to conclude the merge.')
    expect(view.host.textContent).toContain('Staged for the merge · 3')
  })

  it('lets a filter that matches only staged merge files show them, with no empty line', async () => {
    const view = await open([conflict, ...MERGED], 'merge')
    await view.filter('README')
    expect(view.host.textContent).toContain('Staged for the merge · 1')
    expect(view.host.textContent).not.toContain('No files match that filter.')
    await view.filter('nothing-like-this')
    expect(view.host.textContent).toContain('No files match that filter.')
  })

  it("opens a merged file from the repository's top level when the folder is a subdirectory", async () => {
    const view = await open([conflict, ...MERGED], 'merge', MARKED, undefined, '/fixture/src')
    await view.select('README.md')
    const openButton = [...view.host.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent === 'Open')!
    await act(async () => openButton.click())
    expect(view.store.openFile).toHaveBeenCalledWith('/fixture/README.md')
  })

  it('lists staged-only files as Staged, not as staged for a merge, with no merge underway (#2384)', async () => {
    const view = await open([{ path: 'src/a.ts', status: 'modified', staged: false }, ...MERGED], null)
    expect(view.host.textContent).not.toContain('Staged for the merge')
    expect(view.host.textContent).toContain('Staged · 3')
    expect(view.host.textContent).toContain('one.js')
  })

  it('never says nothing is uncommitted while a change is staged, and lets it be unstaged (#2384)', async () => {
    const view = await open([{ path: 'scratch.txt', status: 'deleted', staged: true }], null)
    expect(view.host.textContent).not.toContain('No uncommitted changes.')
    expect(view.host.textContent).toContain('Nothing unstaged.')
    expect(view.host.textContent).toContain('Staged · 1')
    await view.select('scratch.txt')
    const buttons = [...view.host.querySelectorAll<HTMLButtonElement>('button')]
    // A deleted file has nothing to open.
    expect(buttons.some((item) => item.textContent === 'Open')).toBe(false)
    const unstage = buttons.find((item) => item.textContent === 'Unstage')!
    await act(async () => unstage.click())
    expect(view.calls('git/unstage')).toEqual([{ root: '/fixture', paths: ['scratch.txt'] }])
    // The row's diff is the staged one, which is the only one it has.
    expect(view.calls('git/diff').filter((call) => (call as { path?: string }).path === 'scratch.txt')).toContainEqual({ root: '/fixture', path: 'scratch.txt', staged: true })
  })

  it('opens a conflicted file as its conflicts, named by branch', async () => {
    const view = await open([conflict, ...MERGED], 'merge')
    await view.select('data.js')
    expect(view.host.querySelector('[data-slot="conflict-view"]')).not.toBeNull()
    expect(view.host.textContent).toContain('Current · main')
    expect(view.host.textContent).toContain('Incoming · feature')
    expect(view.calls('workspace/readFile')).toContainEqual(expect.objectContaining({ path: '/fixture/src/data.js' }))
    // Its marker size is asked of git by the path status gave.
    expect(view.calls('git/conflictMarkerSize')).toContainEqual({ root: '/fixture', path: 'src/data.js' })
  })

  // History opens Changes on the repository it shows, which can be another
  // checkout than the conversation's; the merge to settle is there (#2442).
  it('reads and settles the folder it was opened on, not the conversation\'s', async () => {
    const view = await open([conflict, ...MERGED], 'merge', MARKED, '/elsewhere')
    expect(view.calls('git/status')).toContainEqual(expect.objectContaining({ root: '/elsewhere' }))
    expect(view.calls('git/status')).not.toContainEqual(expect.objectContaining({ root: '/fixture' }))
    await view.select('data.js')
    expect(view.calls('workspace/readFile')).toContainEqual(expect.objectContaining({ path: '/elsewhere/src/data.js' }))
  })

  it('marks a conflicted file with no markers left resolved by staging it', async () => {
    const view = await open([conflict, ...MERGED], 'merge', 'a\nsettled\n')
    await view.select('data.js')
    const mark = [...view.host.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent === 'Mark resolved')
    expect(mark).toBeTruthy()
    await act(async () => mark!.click())
    expect(view.calls('git/stage')).toEqual([{ root: '/fixture', paths: ['src/data.js'] }])
  })
})
