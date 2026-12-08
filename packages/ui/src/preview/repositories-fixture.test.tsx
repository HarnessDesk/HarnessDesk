import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { runtimeId, sessionKey, type ProjectRepositories, type SessionKey } from '@harnessdesk/protocol'
import { StoreProvider, PaneProvider } from '../state/context'
import { ChangesView } from '../components/Details'
import { previewStore, PREVIEW_SESSION_KEY } from './harness'
import { PREVIEW_ROOT } from './sidebar-fixture'

/**
 * The preview's answers about a project folder's repositories: the demo folder holds two (`web` and `api`), every other
 * folder is one repository on its own, so `pnpm design` and the frames show the grouped Changes view.
 */

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

afterEach(() => { document.body.innerHTML = '' })

const frame = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })

describe('the preview answers about a folder\'s repositories', () => {
  it('reads the demo folder as a project of two repositories, already decided', async () => {
    const store = previewStore()
    const answer = await store.transport.request('workspace/repositories/read', { root: PREVIEW_ROOT }) as ProjectRepositories
    expect(answer.kind).toBe('folder')
    expect(answer.anchor).toBe(PREVIEW_ROOT)
    expect(answer.decided).toBe(true)
    expect(answer.members).toEqual([
      { path: `${PREVIEW_ROOT}/web`, folder: 'web' },
      { path: `${PREVIEW_ROOT}/api`, folder: 'api' },
    ])
    expect(answer.found.map(found => found.folder)).toEqual(['web', 'api'])
  })

  it('searches nothing when only the count is asked for', async () => {
    const answer = await previewStore().transport.request('workspace/repositories/read', { root: PREVIEW_ROOT, discover: false }) as ProjectRepositories
    expect(answer.members).toHaveLength(2)
    expect(answer.found).toEqual([])
  })

  it('reads any other folder as one repository with nothing linked', async () => {
    const answer = await previewStore().transport.request('workspace/repositories/read', { root: '/work/storefront' }) as ProjectRepositories
    expect(answer).toEqual({ anchor: '/work/storefront', kind: 'repository', members: [], found: [], decided: true })
  })

  it('echoes the repositories a save names, and picks nothing', async () => {
    const store = previewStore()
    const saved = await store.transport.request('workspace/repositories/set', { root: PREVIEW_ROOT, paths: [`${PREVIEW_ROOT}/api`] }) as ProjectRepositories
    expect(saved.members).toEqual([{ path: `${PREVIEW_ROOT}/api`, folder: 'api' }])
    expect(saved.decided).toBe(true)
    expect(await store.transport.request('workspace/repositories/pick', { root: PREVIEW_ROOT })).toBeNull()
  })
})

const mount = async (key: SessionKey) => {
  const store = previewStore()
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(
    <StoreProvider store={store}>
      <PaneProvider scope={{ paneId: 'owner', keyboardMountId: 'tool', view: { kind: 'conversation', session: key }, sessionKey: key }}>
        <ChangesView />
      </PaneProvider>
    </StoreProvider>,
  ))
  await frame()
  await frame()
  return { host, unmount: () => act(async () => root.unmount()) }
}

describe('the preview\'s Changes view', () => {
  it('shows a conversation in the demo folder its two repositories as two groups, each with changes, and Commit all…', async () => {
    const view = await mount(sessionKey(runtimeId('codex'), 'c1'))
    expect([...view.host.querySelectorAll('[role="group"]')].map(group => group.getAttribute('aria-label'))).toEqual(['web', 'api'])
    expect(view.host.textContent).toContain('Repositories · 2')
    expect(view.host.querySelector('[role="group"][aria-label="web"]')!.textContent).toContain('2 changed')
    expect(view.host.querySelector('[role="group"][aria-label="api"]')!.textContent).toContain('1 changed')
    const all = [...view.host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Commit all…')
    expect(all?.disabled).toBe(false)
    expect(view.host.querySelector('button[aria-label="Commit web…"]')).toBeTruthy()
    expect(view.host.querySelector('button[aria-label="Commit api…"]')).toBeTruthy()
    await view.unmount()
  })

  it('leaves the headline conversation, which works in a worktree of the demo folder, as one list', async () => {
    const view = await mount(PREVIEW_SESSION_KEY)
    expect(view.host.querySelector('[role="group"]')).toBeNull()
    expect(view.host.textContent).not.toContain('Commit all…')
    await view.unmount()
  })
})
