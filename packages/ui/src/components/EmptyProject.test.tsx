import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runtimeId, sessionId, type HostMethodName, type SessionSummary, type WireNotification } from '@harnessdesk/protocol'

import type { TransportEvents } from '../lib/transport'

import type { ProjectGroup } from '../lib/projects'
import { StoreProvider } from '../state/context'
import { AppStore } from '../state/store'
import { EmptyProject } from './EmptyProject'

/** A project with nothing in the list says where its conversations are, when they are in the archive. */
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const project: ProjectGroup = { root: '/projects/alpha', name: 'alpha', sessions: [], updatedAt: 0, folders: ['/projects/alpha'] }
const archived = (id: string, repo: string, worktree = false): SessionSummary => ({
  id: sessionId(id), runtime: runtimeId('agent'), title: id, preview: id, cwd: worktree ? `/trees/${id}` : repo, archived: true,
  repo: { root: repo, worktree }, status: { type: 'notLoaded' }, createdAt: 1, updatedAt: 2,
})

const mount = async (pages: readonly (readonly SessionSummary[])[]) => {
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { cursor?: string }) => {
    if (method !== 'session/index') return null
    const at = Number(params.cursor ?? 0)
    return { data: pages[at] ?? [], nextCursor: at + 1 < pages.length ? String(at + 1) : null }
  }) as never)
  await act(async () => root.render(<StoreProvider store={store}><EmptyProject group={project} /></StoreProvider>))
  return { store, request }
}

it('says nothing was ever here only when its archive is empty too', async () => {
  await mount([[archived('elsewhere', '/projects/beta')]])
  expect(container.textContent).toBe('No conversations yet — ⌘N starts one here.')
})

it('says how many of its conversations are in the archive, on every page, with the way there', async () => {
  const { store, request } = await mount([[archived('one', project.root), archived('other', '/projects/beta')], [archived('two', project.root, true)]])
  expect(container.textContent).toBe('2 conversations are in Settings › Archive. ⌘N starts a new one.')
  expect(request).toHaveBeenCalledWith('session/index', expect.objectContaining({ archived: 'only' }), expect.anything())
  const open = vi.spyOn(store, 'openDestination')
  act(() => container.querySelector('button')!.click())
  expect(open).toHaveBeenCalledWith({ kind: 'settings', route: { kind: 'section', section: 'archive', focus: null } })
})

it('says one in the singular', async () => {
  await mount([[archived('one', project.root)]])
  expect(container.textContent).toContain('1 conversation is in Settings › Archive.')
})

const deferredPage = () => {
  let answer!: (page: { data: readonly SessionSummary[]; nextCursor: null }) => void
  const promise = new Promise<{ data: readonly SessionSummary[]; nextCursor: null }>(resolve => { answer = resolve })
  return { promise, answer: (data: readonly SessionSummary[]) => answer({ data, nextCursor: null }) }
}

it('reads the archive again only when it changed, and joins the changes that come during a read', async () => {
  const store = new AppStore('ws://localhost:0/')
  const reads = [deferredPage(), deferredPage()]
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) =>
    method === 'session/index' ? reads[request.mock.calls.filter(([one]) => one === 'session/index').length - 1]!.promise : null) as never)
  const notify = (store.transport as unknown as { handlers: TransportEvents }).handlers.onNotification
  // The store tells its listeners a frame later.
  const push = (upserted: SessionSummary[]) => act(async () => {
    notify({ method: 'session/indexChanged', params: { upserted, removed: [] } } as unknown as WireNotification)
    await new Promise(resolve => setTimeout(resolve, 60))
  })
  await act(async () => root.render(<StoreProvider store={store}><EmptyProject group={project} /></StoreProvider>))
  const count = () => request.mock.calls.filter(([method]) => method === 'session/index').length
  const elsewhere = { ...archived('busy', '/projects/beta'), archived: false }
  await push([elsewhere])
  await push([{ ...archived('two', '/projects/beta'), archived: false }])
  expect(count()).toBe(1)
  await act(async () => reads[0]!.answer([archived('one', project.root)]))
  expect(count()).toBe(2)
  await act(async () => reads[1]!.answer([archived('one', project.root)]))
  // An agent at work elsewhere moves its row, and nothing joins or leaves the list.
  await push([{ ...elsewhere, updatedAt: 50 }])
  expect(count()).toBe(2)
  expect(container.textContent).toContain('1 conversation is in')
})

it('says nothing when the archive could not be read, rather than that there is nothing', async () => {
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockRejectedValue(new Error('the host did not answer'))
  await act(async () => root.render(<StoreProvider store={store}><EmptyProject group={project} /></StoreProvider>))
  expect(container.textContent).toBe('')
})

/** A desk whose archive is what the test says it is at each read. */
const watched = async () => {
  const store = new AppStore('ws://localhost:0/')
  let rows: readonly SessionSummary[] = [archived('one', project.root)]
  const notify = () => (store.transport as unknown as { handlers: TransportEvents }).handlers.onNotification
  const push = async (notification: unknown) => act(async () => {
    notify()(notification as WireNotification)
    await new Promise(resolve => setTimeout(resolve, 60))
  })
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'session/index') return { data: rows, nextCursor: null }
    // The host tells every window before it answers the one that asked.
    if (method === 'session/delete') notify()({ method: 'session/removed', params: { runtime: runtimeId('agent'), sessionId: sessionId('one'), deleted: true } } as unknown as WireNotification)
    return {}
  }) as never)
  await act(async () => root.render(<StoreProvider store={store}><EmptyProject group={project} /></StoreProvider>))
  return { store, push, reads: () => request.mock.calls.filter(([method]) => method === 'session/index').length, holds: (next: readonly SessionSummary[]) => { rows = next } }
}

it.each(['upserted', 'removed'])('counts an older chat archived in another window that this one never had (told as %s)', async (as) => {
  const desk = await watched()
  const older = archived('older', project.root)
  desk.holds([archived('one', project.root), older])
  const params = { upserted: [] as unknown[], removed: [] as unknown[], [as]: [as === 'upserted' ? older : { runtime: older.runtime, id: older.id, archived: true }] }
  await desk.push({ method: 'session/indexChanged', params })
  expect(container.textContent).toContain('2 conversations are in')
  // The host tells of an archived row again: nothing in the archive changed.
  await desk.push({ method: 'session/indexChanged', params })
  expect(desk.reads()).toBe(2)
})

it('reads once for one deletion here', async () => {
  const desk = await watched()
  desk.holds([])
  await act(async () => { await desk.store.deleteSession(sessionId('one'), runtimeId('agent')); await new Promise(resolve => setTimeout(resolve, 60)) })
  expect(desk.reads()).toBe(2)
  expect(container.textContent).toContain('No conversations yet')
})
