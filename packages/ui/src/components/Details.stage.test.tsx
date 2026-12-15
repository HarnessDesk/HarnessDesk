import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sessionKey } from '@harnessdesk/protocol'
import type { GitFileStatus } from '@harnessdesk/protocol'
import { StoreProvider, PaneProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { ChangesView } from './Details'

/**
 * Shaping a commit from the Changes pane: stage and unstage a file or all of
 * them, and discard — which loses work, so it asks first, by name, and says
 * where an untracked file goes.
 */

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const mounted: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const undo of mounted.splice(0)) await undo()
})

const open = async (files: readonly GitFileStatus[]) => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const key = sessionKey('fixture', 'one')
  const snapshot = { ...emptySnapshot(), workspace: { path: '/fixture', name: 'Fixture', lastOpenedAt: 1 } }
  const request = vi.fn(async (method: string, _params?: unknown) => {
    if (method === 'git/status') return { root: '/fixture', branch: 'main', ahead: 0, behind: 0, files }
    if (method === 'git/discard') return { restored: [], trashed: [] }
    if (method === 'git/stage' || method === 'git/unstage') return null
    return { diff: '@@ -1 +1 @@\n-old\n+new' }
  })
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, focusPane: vi.fn(), notice: vi.fn(), openFile: vi.fn(), transport: { request } } as unknown as AppStore
  await act(async () => root.render(
    <StoreProvider store={store}>
      <PaneProvider scope={{ paneId: 'owner', keyboardMountId: 'tool', view: { kind: 'conversation', session: key }, sessionKey: key }}>
        <ChangesView />
      </PaneProvider>
    </StoreProvider>,
  ))
  mounted.push(async () => { await act(async () => root.unmount()); host.remove() })
  const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === label)
  const click = async (label: string) => {
    const target = button(label)
    expect(target, `a "${label}" button`).toBeTruthy()
    await act(async () => target!.click())
  }
  const select = async (name: string) => {
    const row = [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.includes(name))!
    await act(async () => row.click())
  }
  const calls = (method: string) => request.mock.calls.filter(call => call[0] === method).map(call => call[1])
  return { host, button, click, select, calls, store }
}

const modified: GitFileStatus = { path: 'src/a.ts', status: 'modified', staged: false }
const fresh: GitFileStatus = { path: 'notes.md', status: 'untracked', staged: false }

describe('Changes stage, unstage and discard', () => {
  it('stages one file from its row', async () => {
    const view = await open([modified, fresh])
    await view.select('a.ts')
    await view.click('Stage')
    expect(view.calls('git/stage')).toEqual([{ root: '/fixture', paths: ['src/a.ts'] }])
  })

  it('unstages one file in the staged view, which offers no discard', async () => {
    const view = await open([{ ...modified, staged: true }])
    await act(async () => [...view.host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(tab => tab.textContent === 'Staged')!.click())
    await view.select('a.ts')
    expect(view.button('Discard changes…')).toBeUndefined()
    await view.click('Unstage')
    expect(view.calls('git/unstage')).toEqual([{ root: '/fixture', paths: ['src/a.ts'] }])
  })

  it('asks before discarding, names the file, and keeps it on Keep', async () => {
    const view = await open([modified])
    await view.select('a.ts')
    await view.click('Discard changes…')
    const dialog = document.querySelector('[role="alertdialog"]')!
    expect(dialog.textContent).toContain('src/a.ts')
    expect(dialog.textContent).toMatch(/cannot (be )?(recover|bring|undo)/i)
    expect(view.calls('git/discard')).toEqual([])
    await view.click('Keep')
    expect(view.calls('git/discard')).toEqual([])
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  })

  it('discards the file once confirmed', async () => {
    const view = await open([modified])
    await view.select('a.ts')
    await view.click('Discard changes…')
    await view.click('Discard changes')
    expect(view.calls('git/discard')).toEqual([{ root: '/fixture', paths: ['src/a.ts'] }])
  })

  it('says an untracked file goes to the Trash', async () => {
    const view = await open([fresh])
    await view.select('notes.md')
    await view.click('Discard changes…')
    expect(document.querySelector('[role="alertdialog"]')!.textContent).toContain('Trash')
  })

  it('makes the verb agree with the number of tracked files', async () => {
    const view = await open([modified])
    await view.select('a.ts')
    await view.click('Discard changes…')
    expect(document.querySelector('[role="alertdialog"]')!.textContent).toMatch(/a\.ts\s*goes back to what is staged/)
    await view.click('Keep')
    await view.click('Discard all…')
    expect(document.querySelector('[role="alertdialog"]')!.textContent).toMatch(/a\.ts\s*goes back to what is staged/)
  })

  it('says several tracked files go back, not goes', async () => {
    const view = await open([modified, { path: 'src/b.ts', status: 'deleted', staged: false }])
    await view.click('Discard all…')
    const text = document.querySelector('[role="alertdialog"]')!.textContent!
    expect(text).toContain('2 files go back to what is staged')
    expect(text).not.toContain('goes back')
  })

  it('lists a file added with intent-to-add with the new files, which go to the Trash', async () => {
    const intended: GitFileStatus = { path: 'draft.ts', status: 'added', staged: false }
    const view = await open([modified, intended])
    await view.click('Discard all…')
    const text = document.querySelector('[role="alertdialog"]')!.textContent!
    expect(text).toMatch(/a\.ts\s*goes back to what is staged/)
    expect(text).toMatch(/draft\.ts\s*is a new file and moves to the Trash/)
  })

  it('stages and discards every file from the section header, counting them', async () => {
    const view = await open([modified, fresh, { path: 'clash.ts', status: 'conflicted', staged: false }])
    await view.click('Stage all')
    // A conflicted file is resolved in the editor, not staged or discarded wholesale.
    expect(view.calls('git/stage')).toEqual([{ root: '/fixture', paths: ['src/a.ts', 'notes.md'] }])
    await view.click('Discard all…')
    expect(document.querySelector('[role="alertdialog"]')!.textContent).toContain('2 files')
    await view.click('Discard changes')
    expect(view.calls('git/discard')).toEqual([{ root: '/fixture', paths: ['src/a.ts', 'notes.md'] }])
  })

  it('offers Stage but not Discard on a new folder shown as one row', async () => {
    const folder: GitFileStatus = { path: 'fresh/', status: 'untracked', staged: false }
    const view = await open([folder, modified])
    await view.select('fresh/')
    expect(view.button('Stage')).toBeDefined()
    expect(view.button('Discard changes…')).toBeUndefined()
    // The header's Discard all leaves the folder out; it still stages it.
    await view.click('Discard all…')
    const text = document.querySelector('[role="alertdialog"]')!.textContent!
    expect(text).toContain('a.ts')
    expect(text).not.toContain('fresh')
    await view.click('Keep')
    await view.click('Stage all')
    expect(view.calls('git/stage')).toEqual([{ root: '/fixture', paths: ['fresh/', 'src/a.ts'] }])
  })

  it('offers no Discard on a submodule, and Discard all leaves it out', async () => {
    const sub: GitFileStatus = { path: 'vendor/lib', status: 'modified', staged: false, submodule: true }
    const only = await open([sub])
    await only.select('lib')
    expect(only.button('Discard changes…')).toBeUndefined()
    expect(only.button('Discard all…')).toBeUndefined()
    expect(only.button('Stage')).toBeDefined()
    const both = await open([sub, fresh])
    await both.click('Discard all…')
    expect(document.querySelectorAll('[role="alertdialog"]').length).toBeGreaterThan(0)
    expect(document.querySelector('[role="alertdialog"]')!.textContent).not.toContain('vendor/lib')
  })

  it('reports a refusal instead of swallowing it', async () => {
    const view = await open([modified])
    const request = (view.store.transport.request as ReturnType<typeof vi.fn>)
    request.mockImplementation(async (method: string) => {
      if (method === 'git/stage') throw new Error('Could not stage: nope')
      if (method === 'git/status') return { root: '/fixture', branch: 'main', ahead: 0, behind: 0, files: [modified] }
      return { diff: '' }
    })
    await view.select('a.ts')
    await view.click('Stage')
    expect(view.store.notice).toHaveBeenCalledWith('error', 'Could not stage: nope')
  })

  it('offers neither on a conflicted file', async () => {
    const view = await open([{ path: 'clash.ts', status: 'conflicted', staged: false }])
    await view.select('clash.ts')
    expect(view.button('Stage')).toBeUndefined()
    expect(view.button('Discard changes…')).toBeUndefined()
  })
})
