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
  // A Windows conversation reports its cwd with backslashes, and the drive's
  // letter case can differ from the checkout's own spelling (#2600).
  ['a Windows checkout the conversation works in a subfolder of', 'C:\\work\\app', true, 'C:\\work\\app\\packages\\ui'],
  ['a Windows checkout spelled with forward slashes and another case', 'c:/Work/App', true, 'C:\\work\\app\\packages\\ui'],
  ['a Windows sibling whose name starts the same', 'C:\\work\\app-two', false, 'C:\\work\\app\\packages\\ui'],
] as const)('shows the turn on %s', async (_name, pinned, shown, cwd: string = '/work/app/packages/ui') => {
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  const key = sessionKey('fixture', 'one')
  const diff = ['diff --git a/src/a.ts b/src/a.ts', '@@ -1 +1 @@', '-a', '+b'].join('\n')
  const session = { cwd, status: { type: 'idle' }, turns: [{ id: turnId('one'), status: 'completed', items: [], diff }] } as unknown as Session
  const snapshot = { ...emptySnapshot(), activeSessionKey: key, sessions: new Map([[key, session]]), workspace: { path: '/work/app', name: 'app', lastOpenedAt: 1 } } as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, notice: vi.fn(), transport: { request: vi.fn(async (method: string) => method === 'git/status' ? { root: pinned, branch: 'main', ahead: 0, behind: 0, files: [] } : { diff: '' }) } } as unknown as AppStore
  try {
    await act(async () => root.render(<StoreProvider store={store}><PaneProvider scope={{ paneId: 'owner', view: { kind: 'conversation', session: key }, sessionKey: key }}>
      <MountProvider scope={{ area: 'right', id: 'changes-1', view: { kind: 'changes', root: pinned }, fixed: true }}><ChangesView /></MountProvider>
    </PaneProvider></StoreProvider>))
    expect(host.textContent?.includes('This turn')).toBe(shown)
  } finally { await act(async () => root.unmount()); host.remove() }
})

/**
 * A conflicted file in another checkout is the host's file: the
 * conversation's runtime may see a different filesystem (a remote
 * environment), so it reads and saves through it only in its own checkout.
 */
it.each([
  ['its own checkout', '/work/app', 'fixture'],
  ['another checkout', '/work/other', undefined],
] as const)('reads a conflicted file in %s through the right file service', async (_name, pinned, runtime) => {
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  const key = sessionKey('fixture', 'one')
  const session = { runtime: 'fixture', cwd: '/work/app/packages/ui', status: { type: 'idle' }, turns: [] } as unknown as Session
  const snapshot = { ...emptySnapshot(), activeSessionKey: key, sessions: new Map([[key, session]]), workspace: { path: '/work/app', name: 'app', lastOpenedAt: 1 } } as AppSnapshot
  const marked = 'a\n<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> feature\n'
  const request = vi.fn(async (method: string, _params?: unknown) => {
    if (method === 'git/status') return { root: pinned, branch: 'main', ahead: 0, behind: 0, files: [{ path: 'src/data.js', status: 'conflicted', staged: false }], concluding: 'merge' }
    if (method === 'git/concludingMessage') return { message: null }
    if (method === 'workspace/readFile') return { kind: 'text', content: marked, hash: 'h0', truncated: false }
    return { diff: '' }
  })
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, focusPane: vi.fn(), notice: vi.fn(), openFile: vi.fn(), transport: { request } } as unknown as AppStore
  try {
    await act(async () => root.render(<StoreProvider store={store}><PaneProvider scope={{ paneId: 'owner', view: { kind: 'conversation', session: key }, sessionKey: key }}>
      <MountProvider scope={{ area: 'right', id: 'changes-1', view: { kind: 'changes', root: pinned }, fixed: true }}><ChangesView /></MountProvider>
    </PaneProvider></StoreProvider>))
    const row = [...host.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.includes('data.js'))
    if (row && !host.textContent?.includes('Keep current')) await act(async () => row.click())
    const reads = request.mock.calls.filter((call) => call[0] === 'workspace/readFile').map((call) => call[1] as { runtime?: string })
    expect(reads.length).toBeGreaterThan(0)
    for (const read of reads) expect(read.runtime).toBe(runtime)
  } finally { await act(async () => root.unmount()); host.remove() }
})

it.each([
  ['a turn since the folder was opened again', 150, true],
  ['a turn from the folder that was here before', 50, false],
] as const)('shows %s as this turn: %s', async (_name, completedAt, shown) => {
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  const key = sessionKey('fixture', 'one')
  const diff = ['diff --git a/src/a.ts b/src/a.ts', '@@ -1 +1 @@', '-a', '+b'].join('\n')
  const session = { runtime: 'fixture', id: 'one', cwd: '/work/app', folderSince: 100, status: { type: 'idle' }, turns: [{ id: turnId('one'), status: 'completed', items: [], diff, completedAt }] } as unknown as Session
  const snapshot = { ...emptySnapshot(), activeSessionKey: key, sessions: new Map([[key, session]]), workspace: { path: '/work/app', name: 'app', lastOpenedAt: 1 } } as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, notice: vi.fn(), transport: { request: vi.fn(async (method: string) => method === 'git/status' ? { root: '/work/app', branch: 'main', ahead: 0, behind: 0, files: [] } : { diff: '' }) } } as unknown as AppStore
  try {
    await act(async () => root.render(<StoreProvider store={store}><PaneProvider scope={{ paneId: 'owner', view: { kind: 'conversation', session: key }, sessionKey: key }}>
      <MountProvider scope={{ area: 'right', id: 'changes-1', view: { kind: 'changes', root: '/work/app' }, fixed: true }}><ChangesView /></MountProvider>
    </PaneProvider></StoreProvider>))
    expect(host.textContent?.includes('This turn')).toBe(shown)
  } finally { await act(async () => root.unmount()); host.remove() }
})
