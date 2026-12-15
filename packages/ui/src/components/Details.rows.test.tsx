import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sessionKey, type GitFileStatus } from '@harnessdesk/protocol'
import { StoreProvider, PaneProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { MountProvider } from '../panels/mount'
import { ChangesView } from './Details'

/**
 * What a Changes row says about its file: a binary file says it is binary
 * rather than `+0 −0` (#2453), and a renamed file names where it came from in
 * the default view too, without a `+0 −0` for a pure move (#2455).
 */

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const mounted: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const undo of mounted.splice(0)) await undo()
})

const open = async (files: readonly GitFileStatus[], diff: string) => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const key = sessionKey('fixture', 'one')
  const snapshot = { ...emptySnapshot(), workspace: { path: '/fixture', name: 'Fixture', lastOpenedAt: 1 } }
  const request = vi.fn(async (method: string) => {
    if (method === 'git/status') return { root: '/fixture', branch: 'main', ahead: 0, behind: 0, files, concluding: null }
    return { diff }
  })
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, focusPane: vi.fn(), notice: vi.fn(), openFile: vi.fn(), transport: { request } } as unknown as AppStore
  await act(async () => root.render(
    <StoreProvider store={store}>
      <PaneProvider scope={{ paneId: 'owner', keyboardMountId: 'tool', view: { kind: 'conversation', session: key }, sessionKey: key }}>
        <MountProvider scope={{ area: 'right', id: 'changes-1', view: { kind: 'changes' }, fixed: true }}>
          <ChangesView />
        </MountProvider>
      </PaneProvider>
    </StoreProvider>,
  ))
  mounted.push(async () => { await act(async () => root.unmount()); host.remove() })
  const row = (name: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.includes(name))!
  return { host, row }
}

describe('Changes rows', () => {
  it('marks a changed binary file as binary, not +0 −0 (#2453)', async () => {
    const diff = ['diff --git a/logo.png b/logo.png', 'index 1111111..2222222 100644', 'Binary files a/logo.png and b/logo.png differ', ''].join('\n')
    const view = await open([{ path: 'logo.png', status: 'modified', staged: false }], diff)
    const row = view.row('logo.png')
    expect(row.textContent).toContain('binary')
    expect(row.textContent).not.toContain('+0')
  })

  it('keeps a file row to one line: the folder before the name, the status a chip beside it (V1)', async () => {
    const diff = ['diff --git a/src/flight.js b/src/flight.js', '--- a/src/flight.js', '+++ b/src/flight.js', '@@ -1 +1 @@', '-old', '+new', ''].join('\n')
    const view = await open([{ path: 'src/flight.js', status: 'modified', staged: false }], diff)
    const row = view.row('flight.js')
    expect(row.querySelector('[data-slot="inspector-row-name"]')?.textContent).toBe('src/flight.js')
    expect(row.querySelector('[data-slot="inspector-row-chip"]')?.textContent).toBe('modified')
    // No second line under the name: the row is one line, like its neighbours.
    const column = row.querySelector('[data-slot="inspector-row-name"]')!.parentElement!.parentElement!
    expect(column.children).toHaveLength(1)
  })

  it('says a renamed and edited file was renamed, and from where, in the default view (#2455)', async () => {
    const diff = ['diff --git a/src/shop-data.js b/src/shop-data.js', '--- a/src/shop-data.js', '+++ b/src/shop-data.js', '@@ -1 +1 @@', '-old', '+new', ''].join('\n')
    const view = await open([
      { path: 'src/shop-data.js', status: 'renamed', staged: true, origin: 'src/data.js' },
      { path: 'src/shop-data.js', status: 'modified', staged: false, origin: 'src/data.js' },
    ], diff)
    const row = view.row('shop-data.js')
    // What happened is the chip on the name's line; where it came from is the one earned second line.
    expect(row.querySelector('[data-slot="inspector-row-chip"]')?.textContent).toBe('modified')
    expect(row.textContent).toContain('renamed from src/data.js')
    expect(row.textContent).toContain('+1')
    expect(view.host.querySelector('[title="src/data.js → src/shop-data.js"]')).not.toBeNull()
  })

  it("sets an open file's actions on the diff's one tool strip, beside its options (V2)", async () => {
    const diff = ['diff --git a/src/flight.js b/src/flight.js', '--- a/src/flight.js', '+++ b/src/flight.js', '@@ -1 +1 @@', '-old', '+new', ''].join('\n')
    const view = await open([{ path: 'src/flight.js', status: 'modified', staged: false }], diff)
    await act(async () => view.row('flight.js').click())
    await act(async () => { await Promise.resolve() })
    const strips = view.host.querySelectorAll('[data-diff-strip]')
    expect(strips).toHaveLength(1)
    const labels = [...strips[0]!.querySelectorAll('button')].map(button => button.getAttribute('aria-label') ?? button.textContent)
    expect(labels).toEqual(['Open', 'Revise…', 'Stage', 'Discard changes…', 'Diff view options'])
  })

  it('gives a pure rename no +0 −0 (#2455)', async () => {
    const diff = ['diff --git a/src/data.js b/src/shop-data.js', 'similarity index 100%', 'rename from src/data.js', 'rename to src/shop-data.js', ''].join('\n')
    const view = await open([{ path: 'src/shop-data.js', status: 'renamed', staged: true, origin: 'src/data.js' }], diff)
    // Unstaged view: the rename is listed as staged, by its old path.
    expect(view.host.textContent).toContain('Staged · 1')
    expect(view.host.textContent).toContain('renamed from src/data.js')
    // Staged view: the rename's row, counted from its staged patch.
    const toggle = [...view.host.querySelectorAll<HTMLElement>('[role="tab"]')].find(tab => tab.textContent === 'Staged')!
    await act(async () => toggle.click())
    expect(view.host.textContent).toContain('Staged · 1')
    expect(view.row('shop-data.js').textContent).toContain('renamed from src/data.js')
    expect(view.host.textContent).not.toContain('+0')
  })
})
