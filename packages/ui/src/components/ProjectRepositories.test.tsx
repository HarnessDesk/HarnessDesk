;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import type { FoundRepository, ProjectRepositories, ProjectRepository } from '@harnessdesk/protocol'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DestinationPageScope } from '../panels/destination-page'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { ProjectRepositories as Repositories } from './ProjectRepositories'
import { useProjectRepositories } from './useProjectRepositories'

/** The project folder `/acme` holds three repositories; the person linked two of them, web first. */
const member = (path: string): ProjectRepository => ({ path, folder: path.replace('/acme/', '') })
const FOUND: readonly FoundRepository[] = [
  { path: '/acme/web', folder: 'web', branch: 'main' },
  { path: '/acme/api', folder: 'api', branch: null },
  { path: '/acme/services/billing', folder: 'services/billing', branch: 'main' },
]
const answer = (paths: readonly string[], over: Partial<ProjectRepositories> = {}): ProjectRepositories =>
  ({ anchor: '/acme', kind: 'folder', decided: true, found: FOUND, members: paths.map(member), ...over })
const LINKED = ['/acme/web', '/acme/api']

/** What the host answers when a folder was chosen in its native dialog: where it really is. */
const chosen = (path: string) => ({ path })

type Handlers = {
  read?: () => ProjectRepositories | Promise<ProjectRepositories>
  set?: (paths: string[]) => ProjectRepositories | Promise<ProjectRepositories>
  pick?: () => { path: string } | null | Promise<{ path: string } | null>
}
/** A host that routes by method name, as ProjectCommands' test does, and says what it was asked. */
const fakeStore = ({ read = () => answer(LINKED), set = paths => answer(paths), pick = () => null }: Handlers = {}) => {
  const request = vi.fn(async (method: string, params: { paths?: string[] }) => {
    if (method === 'workspace/repositories/read') return read()
    if (method === 'workspace/repositories/set') return set(params.paths ?? [])
    if (method === 'workspace/repositories/pick') return pick()
    throw new Error(`unexpected ${method}`)
  })
  const snapshot = emptySnapshot()
  return { request, store: { getSnapshot: () => snapshot, subscribe: () => () => {}, transport: { request } } as unknown as AppStore }
}

let host: HTMLDivElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = '' })

const show = (store: AppStore, at = '/acme', active?: boolean) => act(async () => root.render(
  <StoreProvider store={store}>{active === undefined
    ? <Repositories root={at} />
    : <DestinationPageScope owner="project" active={active}><Repositories root={at} /></DestinationPageScope>}</StoreProvider>))
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
const rows = () => [...host.querySelectorAll<HTMLElement>('[data-slot="row"]')]
/** The row's name: a chip on its line is not part of it. */
const title = (row: Element) => (row.querySelector('[data-slot="row-title-name"]') ?? row.querySelector('[data-slot="row-title"]'))?.textContent
const chip = (row: Element) => row.querySelector('[data-slot="row-title-chip"]')?.textContent ?? null
const desc = (row: Element) => row.querySelector('[data-slot="row-desc"]')?.textContent
const titles = () => rows().map(title)
const button = (within: ParentNode, name: string) =>
  [...within.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === name || one.getAttribute('aria-label') === name)!
const rowOf = (folder: string) => rows().find(one => title(one) === folder)!
const press = (target: HTMLButtonElement) => act(async () => target.click())
const writes = (request: ReturnType<typeof fakeStore>['request']) => request.mock.calls.filter(([method]) => method === 'workspace/repositories/set')
const alert = () => host.querySelector('[role="alert"]')?.textContent ?? null

it('lists linked repositories in order and saves moves, removals and additions', async () => {
  const { request, store } = fakeStore()
  await show(store)
  await settle()
  expect(request).toHaveBeenCalledWith('workspace/repositories/read', { root: '/acme' })
  expect(host.querySelector('section')?.getAttribute('aria-label')).toBe('Repositories')
  // Linked in their saved order, then the found ones that are not linked, each with an Add.
  expect(titles()).toEqual(['web', 'api', 'services/billing'])
  expect(rows().map(desc)).toEqual(['/acme/web', '/acme/api', '/acme/services/billing'])
  expect(button(rowOf('services/billing'), 'Add')).toBeDefined()
  expect(button(rowOf('web'), 'Add')).toBeUndefined()

  // Move web down: the whole new order is saved, and the rows are the host's answer.
  await press(button(rowOf('web'), 'Move web down'))
  expect(request).toHaveBeenLastCalledWith('workspace/repositories/set', { root: '/acme', paths: ['/acme/api', '/acme/web'] })
  expect(titles()).toEqual(['api', 'web', 'services/billing'])

  // Remove api from what that save answered with: it goes back to the found ones.
  await press(button(rowOf('api'), 'Remove'))
  expect(request).toHaveBeenLastCalledWith('workspace/repositories/set', { root: '/acme', paths: ['/acme/web'] })
  expect(titles()).toEqual(['web', 'api', 'services/billing'])
  expect(button(rowOf('web'), 'Remove')).toBeDefined()
  expect(button(rowOf('api'), 'Add')).toBeDefined()
  expect(button(rowOf('api'), 'Remove')).toBeUndefined()

  // Add billing after web.
  await press(button(rowOf('services/billing'), 'Add'))
  expect(request).toHaveBeenLastCalledWith('workspace/repositories/set', { root: '/acme', paths: ['/acme/web', '/acme/services/billing'] })
  expect(titles()).toEqual(['web', 'services/billing', 'api'])
  expect(writes(request)).toHaveLength(3)
})

it('moves a repository up, and the first cannot go up nor the last down', async () => {
  const { request, store } = fakeStore({ read: () => answer(['/acme/web', '/acme/api', '/acme/services/billing']) })
  await show(store)
  await settle()
  expect(button(rowOf('web'), 'Move web up').disabled).toBe(true)
  expect(button(rowOf('web'), 'Move web down').disabled).toBe(false)
  expect(button(rowOf('services/billing'), 'Move services/billing down').disabled).toBe(true)
  expect(button(rowOf('services/billing'), 'Move services/billing up').disabled).toBe(false)
  await press(button(rowOf('services/billing'), 'Move services/billing up'))
  expect(request).toHaveBeenLastCalledWith('workspace/repositories/set', { root: '/acme', paths: ['/acme/web', '/acme/services/billing', '/acme/api'] })
  expect(titles()).toEqual(['web', 'services/billing', 'api'])
})

it('shows what the host answered, not what was asked: a path it resolved elsewhere', async () => {
  const { store } = fakeStore({
    pick: () => chosen('/acme-link/tools'),
    set: paths => answer(paths.map(path => path.replace('/acme-link/', '/acme/')), { found: [...FOUND, { path: '/acme/tools', folder: 'tools', branch: null }] }),
  })
  await show(store)
  await settle()
  await press(button(host, 'Add repository…'))
  expect(titles()).toEqual(['web', 'api', 'tools', 'services/billing'])
  expect(rows().map(desc)[2]).toBe('/acme/tools')
})

it('adds a picked folder with Add repository…', async () => {
  const { request, store } = fakeStore({ pick: () => chosen('/acme/tools') })
  await show(store)
  await settle()
  await press(button(host, 'Add repository…'))
  // The dialog that opens in the project's folder and opens no workspace, not the one that does.
  expect(request).toHaveBeenCalledWith('workspace/repositories/pick', { root: '/acme' })
  expect(request.mock.calls.some(([method]) => method === 'workspace/pick')).toBe(false)
  expect(request).toHaveBeenLastCalledWith('workspace/repositories/set', { root: '/acme', paths: ['/acme/web', '/acme/api', '/acme/tools'] })
  expect(titles()).toEqual(['web', 'api', 'tools', 'services/billing'])
})

it('links the picked folder to what is linked when the dialog closes, not to what was before it opened', async () => {
  // Another part of the window (the sidebar's header, a first-open question) saves while the dialog is open.
  let other: ReturnType<typeof useProjectRepositories> | null = null
  const Other = () => { other = useProjectRepositories('/acme'); return null }
  const { request, store } = fakeStore({
    pick: async () => { await other!.save([...LINKED, '/acme/services/billing']); return chosen('/acme/tools') },
  })
  await act(async () => root.render(<StoreProvider store={store}><Repositories root="/acme" /><Other /></StoreProvider>))
  await settle()
  await press(button(host, 'Add repository…'))
  expect(request).toHaveBeenLastCalledWith('workspace/repositories/set',
    { root: '/acme', paths: ['/acme/web', '/acme/api', '/acme/services/billing', '/acme/tools'] })
  expect(titles()).toEqual(['web', 'api', 'services/billing', 'tools'])
})

it('does nothing when the picker is cancelled or the picked folder is already linked', async () => {
  let picked: { path: string } | null = null
  const { request, store } = fakeStore({ pick: () => picked })
  await show(store)
  await settle()
  await press(button(host, 'Add repository…'))
  expect(request).toHaveBeenCalledWith('workspace/repositories/pick', { root: '/acme' })
  expect(writes(request)).toHaveLength(0)

  // The host answers where the folder really is, which is how a linked one is known again.
  picked = chosen('/acme/api')
  await press(button(host, 'Add repository…'))
  expect(request.mock.calls.filter(([method]) => method === 'workspace/repositories/pick')).toHaveLength(2)
  expect(writes(request)).toHaveLength(0)
  expect(alert()).toBeNull()
})

it('says why a change was refused, keeps the rows, and lets the next try through', async () => {
  let refuse = true
  const { request, store } = fakeStore({
    pick: () => chosen('/acme/notes'),
    set: paths => { if (refuse) throw new Error('/acme/notes is not a git repository.'); return answer(paths) },
  })
  await show(store)
  await settle()
  await press(button(host, 'Add repository…'))
  expect(alert()).toBe('/acme/notes is not a git repository.')
  expect(titles()).toEqual(['web', 'api', 'services/billing'])
  expect(button(host, 'Add repository…').disabled).toBe(false)
  refuse = false
  await press(button(rowOf('services/billing'), 'Add'))
  expect(alert()).toBeNull()
  expect(titles()).toEqual(['web', 'api', 'services/billing'])
  expect(writes(request)).toHaveLength(2)
})

it('says why the picker could not open', async () => {
  const { request, store } = fakeStore({ pick: () => { throw new Error('A native directory picker is not available in this build.') } })
  await show(store)
  await settle()
  await press(button(host, 'Add repository…'))
  expect(alert()).toBe('A native directory picker is not available in this build.')
  expect(writes(request)).toHaveLength(0)
  expect(button(host, 'Add repository…').disabled).toBe(false)
})

/** A control that does nothing now: really disabled, or held by the save while it stays where focus can rest. */
const held = (one: HTMLButtonElement) => one.disabled || one.getAttribute('aria-disabled') === 'true'

it('holds every control while a change is being saved', async () => {
  let finish: (value: ProjectRepositories) => void = () => {}
  const { request, store } = fakeStore({ set: () => new Promise(resolve => { finish = resolve }) })
  await show(store)
  await settle()
  await act(async () => { button(rowOf('web'), 'Move web down').click() })
  expect(writes(request)).toHaveLength(1)
  const controls = [...host.querySelectorAll<HTMLButtonElement>('button')]
  expect(controls.length).toBeGreaterThan(0)
  expect(controls.every(held)).toBe(true)
  await act(async () => { button(rowOf('api'), 'Remove').click() })
  expect(writes(request)).toHaveLength(1)
  await act(async () => finish(answer(['/acme/api', '/acme/web'])))
  expect(titles()).toEqual(['api', 'web', 'services/billing'])
  expect(held(button(rowOf('api'), 'Remove'))).toBe(false)
})

const focused = () => document.activeElement as HTMLElement | null

it('keeps focus on the control that was pressed, through the save and the new order', async () => {
  let finish: (value: ProjectRepositories) => void = () => {}
  const { store } = fakeStore({
    read: () => answer(['/acme/web', '/acme/api', '/acme/services/billing']),
    set: () => new Promise(resolve => { finish = resolve }),
  })
  await show(store)
  await settle()
  const down = button(rowOf('web'), 'Move web down')
  down.focus()
  await act(async () => { down.click() })
  // While the host is answering the control is held, and focus has not left it: held, not disabled, which would drop focus.
  expect(down.getAttribute('aria-disabled')).toBe('true')
  expect(down.disabled).toBe(false)
  expect(focused()).toBe(down)
  // The rows come back in the new order, and focus is on the same button of the row that moved.
  await act(async () => finish(answer(['/acme/api', '/acme/web', '/acme/services/billing'])))
  expect(titles()).toEqual(['api', 'web', 'services/billing'])
  expect(focused()).toBe(button(rowOf('web'), 'Move web down'))
  expect(held(focused() as HTMLButtonElement)).toBe(false)

  // Down again takes it to the end, where it can go no further: focus goes to its other arrow, not out of the section.
  await press(button(rowOf('web'), 'Move web down'))
  await act(async () => finish(answer(['/acme/api', '/acme/services/billing', '/acme/web'])))
  expect(titles()).toEqual(['api', 'services/billing', 'web'])
  expect(focused()).toBe(button(rowOf('web'), 'Move web up'))
})

it('keeps focus on the row that was changed when it is removed or added', async () => {
  const { store } = fakeStore()
  await show(store)
  await settle()
  button(rowOf('api'), 'Remove').focus()
  await press(button(rowOf('api'), 'Remove'))
  // api is a found folder again, with an Add where its Remove was.
  expect(focused()).toBe(button(rowOf('api'), 'Add'))
  await press(button(rowOf('api'), 'Add'))
  expect(focused()).toBe(button(rowOf('api'), 'Remove'))
})

it('does not take focus back from where the person has gone while the change was saved', async () => {
  let finish: (value: ProjectRepositories) => void = () => {}
  const { store } = fakeStore({ set: () => new Promise(resolve => { finish = resolve }) })
  await show(store)
  await settle()
  button(rowOf('web'), 'Move web down').focus()
  await act(async () => { button(rowOf('web'), 'Move web down').click() })
  const elsewhere = document.createElement('input')
  document.body.append(elsewhere)
  elsewhere.focus()
  await act(async () => finish(answer(['/acme/api', '/acme/web'])))
  expect(focused()).toBe(elsewhere)
})

it('shows an empty project as a row of its own, still with a way to add', async () => {
  const { store } = fakeStore({ read: () => answer([], { found: [] }) })
  await show(store)
  await settle()
  expect(titles()).toEqual([])
  expect(host.querySelector('[data-slot="empty-state"]')?.textContent).toBe('No repositories linked')
  expect(button(host, 'Add repository…')).toBeDefined()
})

it('is hidden when the project folder is itself a repository, and says nothing while it has not been read', async () => {
  const repository = fakeStore({ read: () => answer([], { kind: 'repository', found: [] }) })
  await show(repository.store)
  await settle()
  expect(repository.request).toHaveBeenCalledWith('workspace/repositories/read', { root: '/acme' })
  expect(host.textContent).toBe('')

  let finish: (value: ProjectRepositories) => void = () => {}
  const pending = fakeStore({ read: () => new Promise(resolve => { finish = resolve }) })
  await show(pending.store)
  expect(host.textContent).toBe('')
  await act(async () => finish(answer(LINKED)))
  expect(host.querySelector('section')?.getAttribute('aria-label')).toBe('Repositories')
})

it('stays hidden for a repository when a later read of it fails', async () => {
  let reads = 0
  const { request, store } = fakeStore({
    read: () => { if (reads++ > 0) throw new Error('This folder is not open.'); return answer([], { kind: 'repository', found: [] }) },
  })
  await show(store, '/acme', true)
  await settle()
  await show(store, '/acme', false)
  await show(store, '/acme', true)
  await settle()
  expect(request.mock.calls.filter(([method]) => method === 'workspace/repositories/read')).toHaveLength(2)
  expect(host.textContent).toBe('')
})

it('names the problem under its own heading when the folder could not be read at all', async () => {
  const { store } = fakeStore({ read: () => { throw new Error('This folder is not open.') } })
  await show(store)
  await settle()
  expect(host.querySelector('section')?.getAttribute('aria-label')).toBe('Repositories')
  expect(alert()).toBe('This folder is not open.')
  expect(host.querySelector('button')).toBeNull()
})

it('reads the folder only while its page is the one in front', async () => {
  const { request, store } = fakeStore()
  await show(store, '/acme', false)
  await settle()
  expect(request).not.toHaveBeenCalled()
  expect(host.textContent).toBe('')
  await show(store, '/acme', true)
  await settle()
  expect(request).toHaveBeenCalledWith('workspace/repositories/read', { root: '/acme' })
  expect(titles()).toEqual(['web', 'api', 'services/billing'])
})

it('describes the section in one plain sentence that names no agent, and does not count a repository that is not linked', async () => {
  const { store } = fakeStore()
  await show(store)
  await settle()
  const description = host.querySelector('[data-slot="section-description"]')?.textContent ?? ''
  expect(description).toBe('Conversations in this project can work across the linked repositories.')
  expect(description).not.toMatch(/codex|claude|cursor|every|listed/i)
})

it('marks a repository the folder holds that is not linked on the line of its name, and no other', async () => {
  const { store } = fakeStore()
  await show(store)
  await settle()
  expect(rows().map(chip)).toEqual([null, null, 'Not linked'])
  // The line below is still its path alone: the state is a word beside the name, not a sentence of its own.
  expect(rows().map(desc)).toEqual(['/acme/web', '/acme/api', '/acme/services/billing'])
  // Adding it takes the mark off, and removing a linked one puts it on.
  await press(button(rowOf('services/billing'), 'Add'))
  expect(rows().map(chip)).toEqual([null, null, null])
  await press(button(rowOf('api'), 'Remove'))
  expect(titles()).toEqual(['web', 'services/billing', 'api'])
  expect(rows().map(chip)).toEqual([null, null, 'Not linked'])
})
