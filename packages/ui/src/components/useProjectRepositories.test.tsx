;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import type { ProjectRepositories } from '@harnessdesk/protocol'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { useProjectRepositories } from './useProjectRepositories'

type Probe = ReturnType<typeof useProjectRepositories>
type Params = { root: string; paths?: string[] }

const answer = (anchor: string, paths: readonly string[] | null): ProjectRepositories => paths === null
  ? { anchor, kind: 'folder', members: [], found: [{ path: '/acme/web', folder: 'web', branch: 'main' }], decided: false }
  : { anchor, kind: 'folder', members: paths.map(path => ({ path, folder: path.split('/').at(-1)! })), found: [], decided: true }
const wire = (anchorOf: (root: string) => string = root => root) => vi.fn(async (method: string, params: Params) =>
  answer(anchorOf(params.root), method === 'workspace/repositories/read' ? null : params.paths ?? []))
const fakeStore = (request: (method: string, params: Params) => Promise<ProjectRepositories>) => {
  const snapshot = emptySnapshot()
  return { getSnapshot: () => snapshot, subscribe: () => () => {}, transport: { request } } as unknown as AppStore
}
/** A component that mounts the hook and shows what it sees, as a person's screen would. */
const mount = async (store: AppStore, roots: readonly (string | null)[]) => {
  const seen: Probe[] = roots.map(() => null as unknown as Probe)
  const Probe = ({ at, root }: { at: number; root: string | null }) => {
    seen[at] = useProjectRepositories(root)
    return <span data-probe={at}>{seen[at]!.repositories ? seen[at]!.repositories!.members.length : 'none'}</span>
  }
  const host = document.createElement('div'), root = createRoot(host); document.body.append(host)
  const render = (next: readonly (string | null)[]) => act(async () => root.render(
    <StoreProvider store={store}>{next.map((one, at) => <Probe key={at} at={at} root={one} />)}</StoreProvider>))
  await render(roots)
  return { seen, host, render, shown: (at: number) => host.querySelector(`[data-probe="${at}"]`)!.textContent,
    unmount: () => { act(() => root.unmount()); host.remove() } }
}

it('reads the repositories once and saves through the wire', async () => {
  const request = wire()
  const view = await mount(fakeStore(request), ['/acme'])
  try {
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith('workspace/repositories/read', { root: '/acme' })
    expect(view.seen[0]!.repositories?.found.length).toBe(1)
    expect(view.seen[0]!.problem).toBeNull()
    let saved: ProjectRepositories | undefined
    await act(async () => { saved = await view.seen[0]!.save(['/acme/web']) })
    expect(request).toHaveBeenCalledWith('workspace/repositories/set', { root: '/acme', paths: ['/acme/web'] })
    expect(saved?.members).toEqual([{ path: '/acme/web', folder: 'web' }])
    expect(view.seen[0]!.repositories?.members).toEqual([{ path: '/acme/web', folder: 'web' }])
  } finally { view.unmount() }
})

it('treats a failed read as no repositories, without throwing', async () => {
  const request = vi.fn(async () => { throw new Error('The folder did not answer.') })
  const view = await mount(fakeStore(request), ['/acme'])
  try {
    expect(view.seen[0]!.repositories).toBeNull()
    expect(view.seen[0]!.problem).toBe('The folder did not answer.')
    expect(view.shown(0)).toBe('none')
  } finally { view.unmount() }
})

it('asks nothing for no folder, and refuses to save into none', async () => {
  const request = wire()
  const view = await mount(fakeStore(request), [null])
  try {
    expect(request).not.toHaveBeenCalled()
    expect(view.seen[0]!.repositories).toBeNull()
    await expect(view.seen[0]!.save(['/acme/web'])).rejects.toThrow('No project folder is open.')
    expect(request).not.toHaveBeenCalled()
  } finally { view.unmount() }
})

it('shows one hook a save made through another for the same project, and no other project', async () => {
  const request = wire()
  const view = await mount(fakeStore(request), ['/acme', '/acme', '/other'])
  try {
    expect(view.seen.map(one => one.repositories?.members.length)).toEqual([0, 0, 0])
    await act(async () => { await view.seen[1]!.save(['/acme/web', '/acme/api']) })
    expect(view.seen.map(one => one.repositories?.members.length)).toEqual([2, 2, 0])
    expect([0, 1, 2].map(view.shown)).toEqual(['2', '2', '0'])
  } finally { view.unmount() }
})

it('sees a save made under another spelling of the same folder, because the host names the folder once', async () => {
  const request = wire(root => root === '/acme-link' ? '/real/acme' : root)
  const view = await mount(fakeStore(request), ['/acme-link', '/real/acme'])
  try {
    await act(async () => { await view.seen[0]!.save(['/real/acme/web']) })
    expect(view.seen[1]!.repositories?.members).toEqual([{ path: '/real/acme/web', folder: 'web' }])
  } finally { view.unmount() }
})

it('shares one read between components that mount together, and reads again for a later mount', async () => {
  const request = wire()
  const store = fakeStore(request)
  const view = await mount(store, ['/acme', '/acme', '/acme'])
  try {
    expect(request.mock.calls.filter(call => call[0] === 'workspace/repositories/read')).toHaveLength(1)
    expect(view.seen.every(one => one.repositories?.found.length === 1)).toBe(true)
    const reads = () => request.mock.calls.filter(call => call[0] === 'workspace/repositories/read').length
    await view.render(['/acme', '/acme', '/acme', '/acme'])
    expect(view.seen[3]!.repositories?.found.length).toBe(1)
    expect(reads()).toBe(2)
    await view.render([])
    await view.render(['/acme'])
    expect(reads()).toBe(3)
  } finally { view.unmount() }
})

it('never lets a read that left before a save overwrite what the save answered', async () => {
  let release: () => void = () => {}
  const gate = new Promise<void>(resolve => { release = resolve })
  const request = vi.fn(async (method: string, params: Params) => {
    if (method === 'workspace/repositories/read') { await gate; return answer(params.root, null) }
    return answer(params.root, params.paths ?? [])
  })
  const view = await mount(fakeStore(request), ['/acme'])
  try {
    expect(view.seen[0]!.repositories).toBeNull()
    await act(async () => { await view.seen[0]!.save(['/acme/web']) })
    expect(view.seen[0]!.repositories?.decided).toBe(true)
    await act(async () => { release(); await gate })
    expect(view.seen[0]!.repositories?.decided).toBe(true)
    expect(view.seen[0]!.repositories?.members).toHaveLength(1)
  } finally { view.unmount() }
})

it('keeps a separate answer for each window of the app', async () => {
  const first = await mount(fakeStore(wire()), ['/acme'])
  const second = await mount(fakeStore(wire()), ['/acme'])
  try {
    await act(async () => { await first.seen[0]!.save(['/acme/web']) })
    expect(first.seen[0]!.repositories?.members).toHaveLength(1)
    expect(second.seen[0]!.repositories?.members).toHaveLength(0)
  } finally { first.unmount(); second.unmount() }
})
