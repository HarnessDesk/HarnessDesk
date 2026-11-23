import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sessionKey } from '@harnessdesk/protocol'
import type { GitFileStatus } from '@harnessdesk/protocol'
import { StoreProvider, PaneProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { ChangesView } from './Details'

/** Quoting lines out of a file's diff in Changes must never pair one file's lines with another's path (#2341). */

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const mounted: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const undo of mounted.splice(0)) await undo()
})

const files: GitFileStatus[] = [
  { path: 'src/a.ts', status: 'modified', staged: false },
  { path: 'src/b.ts', status: 'modified', staged: false },
]
const diffOf = (name: string) => `--- a/src/${name}\n+++ b/src/${name}\n@@ -1 +1 @@\n-old ${name}\n+new ${name}`

describe('Changes quoting while the next file loads', () => {
  it('offers no line to quote until the selected file\'s own diff has arrived', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const key = sessionKey('fixture', 'one')
    const snapshot = { ...emptySnapshot(), workspace: { path: '/fixture', name: 'Fixture', lastOpenedAt: 1 } }
    let release: (value: { diff: string }) => void = () => {}
    const request = vi.fn(async (method: string, params?: unknown) => {
      if (method === 'git/status') return { root: '/fixture', branch: 'main', ahead: 0, behind: 0, files }
      if (method === 'git/diff') {
        const path = (params as { path: string }).path
        if (path === 'src/b.ts') return new Promise<{ diff: string }>(resolve => { release = resolve })
        return { diff: diffOf('a.ts') }
      }
      return null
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
    const select = async (name: string) => {
      const row = [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.includes(name))!
      await act(async () => row.click())
    }
    const picks = () => host.querySelectorAll('button[aria-label^="Quote"]').length

    await select('a.ts')
    expect(picks()).toBeGreaterThan(0)
    await select('b.ts')
    // b's diff is still in flight: a's lines must not be quotable under b's path.
    expect(picks()).toBe(0)
    await act(async () => release({ diff: diffOf('b.ts') }))
    expect(picks()).toBeGreaterThan(0)
  })
})
