import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'

import type { ImportableConfig, Library, RuntimeId, RuntimeInfo } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { afterDismiss, type NoticeIdentity } from '../lib/notice-policy'
import { ShellProvider } from '../panels/views'
import { SidebarNotices } from './Notices'

/**
 * "Not now" has to mean not now, and not once per agent.
 *
 * The offer used to write a flag per runtime, so the same question came back
 * for every agent on the roster and again for each one registered afterwards —
 * four agents, four refusals of one decision. It is a `once` notice now, which
 * is the lifetime that answers a question for good.
 */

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

const FOUND: readonly ImportableConfig[] = [
  { kind: 'SKILLS', label: 'Migrate skills from /home/u/.claude/skills' },
  { kind: 'MCP_SERVER_CONFIG', label: 'Migrate MCP servers from /home/u into /home/u/.codex' },
] as unknown as readonly ImportableConfig[]

const runtimeId = (value: string): RuntimeId => value as unknown as RuntimeId

const runtime = (id: string, name: string): RuntimeInfo =>
  ({
    id,
    name,
    capabilities: { extensionStore: true },
    presentation: { name },
  }) as unknown as RuntimeInfo

/** What the desk's own reading says: a skill and a server that one added runtime loads and the other does not. */
const shared = (kinds: readonly ('skill' | 'mcp')[], readOnly = false): Library => ({
  generatedAt: 1, home: '/home/u', runtimes: [runtimeId('codex'), runtimeId('cursor')], gaps: [],
  locations: ['skill', 'mcp'].map((kind) => ({ runtime: runtimeId('codex'), kind, scope: 'user', scanned: true, readOnly })),
  entries: kinds.map((kind) => ({ kind, name: `one-${kind}`, reach: [{ state: 'absent' }, { state: 'reaches' }],
    copies: [{ path: `/home/u/.cursor/${kind}`, digest: 'a', hollow: false, readOnly: false, readBy: [runtimeId('cursor')] }] })),
}) as unknown as Library

const makeStore = (over: Partial<AppSnapshot>, library: Library | Error = shared(['skill', 'mcp'])) => {
  let snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    activeRuntime: runtimeId('codex'),
    runtimes: [runtime('codex', 'OpenAI Codex'), runtime('cursor', 'Cursor')],
    preferencesLoaded: true,
    // A desk where a runtime has finished a turn: the offer waits for that (#2333).
    history: [{ runtime: 'codex', id: 'used', cwd: '/repo', status: { type: 'notLoaded' }, createdAt: 1, updatedAt: 2, lastCompletedAt: 2 }] as unknown as AppSnapshot['history'],
    ...over,
  }
  const listeners = new Set<() => void>()
  let detections = 0
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => snapshot,
    detectImports: () => {
      detections += 1
      return Promise.resolve(FOUND)
    },
    transport: { request: (method: string) => method === 'library/read' && !(library instanceof Error) ? Promise.resolve(library) : Promise.reject(new Error(method)) },
    dismissStanding: (identity: NoticeIdentity) => {
      snapshot = { ...snapshot, noticePolicy: afterDismiss(snapshot.noticePolicy, identity, Date.now()) }
      for (const listener of listeners) listener()
    },
    // `useKeptOnce` calls these unconditionally as the offer's identity moves
    // between found, dismissed and gone again; no test here reads them back,
    // so a no-op is enough to keep the hook from throwing on a stub store.
    keep: () => {},
    markNoticeKept: () => {},
    clearNoticeKept: () => {},
    policy: () => snapshot.noticePolicy,
    detections: () => detections,
  } as unknown as AppStore & {
    policy: () => AppSnapshot['noticePolicy']
    detections: () => number
  }
}

const mount = async (
  over: Partial<AppSnapshot>,
  onReview: () => void = () => {},
  library?: Library | Error,
): Promise<ReturnType<typeof makeStore>> => {
  const store = makeStore(over, library)
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        {/* Its default place: the card at the sidebar's foot. */}
        <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: onReview }}>
          <SidebarNotices />
        </ShellProvider>
      </StoreProvider>,
    )
  })
  return store
}

const notNow = (): HTMLButtonElement | null =>
  container.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')

it('offers what it found, once there is something to offer', async () => {
  await mount({})
  expect(container.textContent).toContain('Skills and servers to share')
  // The evidence is the *kind* of thing found, never the detector's label —
  // those labels carry absolute paths nobody can read in a glance.
  expect(container.textContent).toContain('Your other runtimes have skills and MCP servers this machine could use')
  expect(container.textContent).not.toContain('/home/u')
  // The promise the Library keeps: the banner sells a preview, not a migration.
  expect(container.textContent).toContain('Nothing is copied until you confirm it')
})

it('waits until a runtime has finished a turn here, without even looking (#2333)', async () => {
  const store = await mount({ history: [] })
  expect(container.textContent).not.toContain('Skills and servers to share')
  expect(store.detections()).toBe(0)
})

/* What is found may belong to an agent that is on the Mac and not on the desk. The card then led to an import whose one
   runtime stood under From and under To, with nothing to choose (#2933). */
it('waits, without looking, until there are two runtimes to share between (#2933)', async () => {
  const one = await mount({ runtimes: [runtime('codex', 'OpenAI Codex')] })
  expect(container.textContent).not.toContain('Skills and servers to share')
  expect(one.detections()).toBe(0)
  // A second account of the same runtime keeps the same skills and servers: there is still nothing to share.
  const account = (id: string, name: string) => ({ ...runtime(id, name), presentation: { name, brand: 'codex' } }) as unknown as RuntimeInfo
  const two = await mount({ runtimes: [account('codex', 'OpenAI Codex'), account('codex-2', 'Codex 2')] })
  expect(container.textContent).not.toContain('Skills and servers to share')
  expect(two.detections()).toBe(0)
})

/* The detector never says whose settings it found. With two runtimes added, what it found can still belong to a third. */
it('offers only what one added runtime could take from another (#2933)', async () => {
  const none = await mount({ workspace: { path: '/none' } as unknown as AppSnapshot['workspace'] }, undefined, shared([]))
  expect(none.detections()).toBe(1)
  expect(container.textContent).not.toContain('Skills and servers to share')
  await mount({ workspace: { path: '/servers' } as unknown as AppSnapshot['workspace'] }, undefined, shared(['mcp']))
  expect(container.textContent).toContain('Your other runtimes have MCP servers this machine could use')
})

it('does not count a runtime whose own files HarnessDesk only reads (#2933)', async () => {
  await mount({ workspace: { path: '/read-only' } as unknown as AppSnapshot['workspace'] }, undefined, shared(['mcp'], true))
  expect(container.textContent).not.toContain('Skills and servers to share')
})

it('asks again after a reading that failed, once the desk is back (#2933)', async () => {
  const workspace = { path: '/dropped' } as unknown as AppSnapshot['workspace']
  await mount({ workspace }, undefined, new Error('closed'))
  expect(container.textContent).not.toContain('Skills and servers to share')
  await mount({ workspace, status: 'connecting' })
  expect(container.textContent).not.toContain('Skills and servers to share')
  await mount({ workspace })
  expect(container.textContent).toContain('Skills and servers to share')
})

it('looks again once another runtime is added (#2933)', async () => {
  const workspace = { path: '/later' } as unknown as AppSnapshot['workspace']
  await mount({ workspace }, undefined, shared([]))
  expect(container.textContent).not.toContain('Skills and servers to share')
  await mount({ workspace, runtimes: [runtime('codex', 'OpenAI Codex'), runtime('cursor', 'Cursor'), runtime('cursor-2', 'Cursor')] })
  expect(container.textContent).toContain('Skills and servers to share')
})

it('routes to the Library and never asks again — following the signpost answers it', async () => {
  let reviewed = 0
  const store = await mount({}, () => {
    reviewed += 1
  })
  const review = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent === 'Review in Customize',
  )
  act(() => review?.click())
  expect(reviewed).toBe(1)
  expect(container.textContent).toBe('')

  // The question was answered by being followed: a later launch stays quiet.
  act(() => root.unmount())
  root = createRoot(container)
  await mount({ noticePolicy: store.policy() })
  expect(container.textContent).toBe('')
})

it('takes a dismissal as an answer, for every agent and not just this one', async () => {
  const store = await mount({})
  act(() => notNow()?.click())
  expect(container.textContent).toBe('')

  // A later launch, on a different agent, reading the same host state.
  act(() => root.unmount())
  root = createRoot(container)
  const next = await mount({ activeRuntime: runtimeId('cursor'), noticePolicy: store.policy() })
  expect(container.textContent).toBe('')
  // And it did not even go looking: an answered question costs nothing to
  // re-ask only if nobody re-asks it.
  expect(next.detections()).toBe(0)
})

it('waits for the host before asking, so an answered question never flashes', async () => {
  const store = await mount({ preferencesLoaded: false })
  expect(container.textContent).toBe('')
  expect(store.detections()).toBe(0)
})
