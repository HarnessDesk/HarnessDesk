import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { sessionKey, turnId, type Session } from '@harnessdesk/protocol'
import { StoreProvider, PaneProvider } from '../state/context'
import { MountProvider } from '../panels/mount'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { ChangesView } from './Details'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/**
 * Changes opened from History names its checkout by the top level (#2442).
 * The conversation's turn belongs there when the conversation works in a
 * subfolder of that checkout, and stays out of any other checkout.
 */
it.each([
  ['the checkout the conversation works in a subfolder of', '/work/app', true],
  ['the same folder', '/work/app/packages/ui', true],
  ['another checkout', '/work/other', false],
  ['a sibling whose name starts the same', '/work/app-two', false],
] as const)('shows the turn on %s', async (_name, pinned, shown) => {
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  const key = sessionKey('fixture', 'one')
  const diff = ['diff --git a/src/a.ts b/src/a.ts', '@@ -1 +1 @@', '-a', '+b'].join('\n')
  const session = { cwd: '/work/app/packages/ui', status: { type: 'idle' }, turns: [{ id: turnId('one'), status: 'completed', items: [], diff }] } as unknown as Session
  const snapshot = { ...emptySnapshot(), activeSessionKey: key, sessions: new Map([[key, session]]), workspace: { path: '/work/app', name: 'app', lastOpenedAt: 1 } } as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, notice: vi.fn(), transport: { request: vi.fn(async (method: string) => method === 'git/status' ? { root: pinned, branch: 'main', ahead: 0, behind: 0, files: [] } : { diff: '' }) } } as unknown as AppStore
  try {
    await act(async () => root.render(<StoreProvider store={store}><PaneProvider scope={{ paneId: 'owner', view: { kind: 'conversation', session: key }, sessionKey: key }}>
      <MountProvider scope={{ area: 'right', id: 'changes-1', view: { kind: 'changes', root: pinned }, fixed: true }}><ChangesView /></MountProvider>
    </PaneProvider></StoreProvider>))
    expect(host.textContent?.includes('This turn')).toBe(shown)
  } finally { await act(async () => root.unmount()); host.remove() }
})
