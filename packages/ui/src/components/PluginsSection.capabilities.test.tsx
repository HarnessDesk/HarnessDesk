import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'

import { sessionKey, type SessionKey } from '@harnessdesk/protocol'
import type {
  CapabilityContribution,
  PluginInstance,
  RuntimeInfo,
} from '@harnessdesk/protocol'
import { NO_PERMISSIONS } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { PluginsTestPage } from '../test/plugins-test-page'

/**
 * The capability inventory: everything plugins contribute, findable.
 *
 * Three promises. The search finds a tool by what it does, not only by its
 * wire name. The kind filter narrows to one vocabulary. And the reach note is
 * honest about an agent that refuses the session-request server: DeepSeek
 * Harness loads the same bridge from its own composition, so "no reach" was
 * a lie the moment §28.5 landed — the chip may only claim what the host can
 * actually see.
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

const runtime = (id: string, name: string, pluginTools: boolean): RuntimeInfo =>
  ({
    id,
    name,
    capabilities: { pluginTools },
    presentation: { name },
  }) as unknown as RuntimeInfo

const plugin = (id: string, name: string, contributions: CapabilityContribution[]): PluginInstance =>
  ({
    instanceId: id,
    identity: { id, name, source: { kind: 'builtin' } },
    state: { type: 'active' },
    revision: 1,
    permissions: NO_PERMISSIONS,
    injects: [],
    provides: [],
    contributions,
    enabled: true,
  }) as unknown as PluginInstance

/* `scope` is on every contribution the host sends — `ContributionBase`
   requires it — and these fixtures omitted it behind a cast, so the list
   rendered here was a list the wire never produces. It cost a crash the
   moment a row read the field. Global unless a test says otherwise, which is
   what every contribution in this repository is today. */
const tool = (
  owner: string,
  name: string,
  description: string,
  scope: CapabilityContribution['scope'] = { kind: 'global' },
  title?: string,
): CapabilityContribution =>
  ({
    id: `${owner}/${name}`,
    owner,
    revision: 1,
    scope,
    kind: 'tool',
    namespace: owner,
    name,
    description,
    title,
    inputSchema: {},
  }) as unknown as CapabilityContribution

const hook = (owner: string, name: string): CapabilityContribution =>
  ({
    id: `${owner}/${name}`,
    owner,
    revision: 1,
    scope: { kind: 'global' },
    kind: 'hook',
    event: 'preToolUse',
    description: name,
  }) as unknown as CapabilityContribution

/** What the host was asked, so a test can say the question was put to it. */
type Asked = { readonly kind: string; readonly scope: object }

const makeStore = (
  info: RuntimeInfo,
  here?: {
    readonly answers: CapabilityContribution[]
    readonly asked: Asked[]
    readonly webScope?: CapabilityContribution['scope']
    readonly activeSessionKey?: SessionKey
  },
): AppStore => {
  const git = plugin('git', 'Git', [tool('git', 'git_status', 'Show the working tree status.', undefined, 'Show Git status')])
  const guard = plugin('guardrails', 'Guardrails', [hook('guardrails', 'Checks every tool call')])
  const web = plugin('web', 'Web', [
    tool('web', 'web_fetch', 'Fetch a page from an allowed host.', here?.webScope, 'Read a web page'),
  ])
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    activeRuntime: info.id,
    runtimes: [info],
    plugins: [git, guard, web],
    contributions: [...git.contributions, ...guard.contributions, ...web.contributions],
    /* A conversation is the active one before its session object has been
       read in — the map is deliberately left empty for that case. */
    ...(here?.activeSessionKey ? { activeSessionKey: here.activeSessionKey } : {}),
  }
  return {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    listCapabilities: async (kind: string, scope: object) => {
      here?.asked.push({ kind, scope })
      return (here?.answers ?? []).filter((one) => one.kind === kind)
    },
    loadProjectPlugins: async () => {},
    checkPluginUpdates: async () => {},
    readPluginIndex: async () => {},
  } as unknown as AppStore
}

const mount = (store: AppStore, section: 'installed' | 'capabilities' = 'installed', active = true) => {
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <PluginsTestPage section={section} active={active} />
      </StoreProvider>,
    )
  })
}

const openCapabilities = () => {
  act(() => container.querySelector<HTMLButtonElement>('[title="Plugin sections"]')!.click())
  const segment = [...document.body.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((button) =>
    button.textContent?.startsWith('Capabilities'),
  )
  expect(segment, 'the Capabilities segment exists').toBeTruthy()
  act(() => segment?.click())
}

const setValue = (input: HTMLInputElement | HTMLSelectElement, value: string) => {
  const proto = input instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement
  const set = Object.getOwnPropertyDescriptor(proto.prototype, 'value')?.set
  act(() => {
    set?.call(input, value)
    input.dispatchEvent(new Event('change', { bubbles: true }))
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('search finds a tool by what it does, and the kind filter narrows the list', () => {
  mount(makeStore(runtime('codex', 'Codex', true)))
  openCapabilities()

  expect(container.textContent).toContain('Show Git status')
  expect(container.textContent).toContain('Checks every tool call')

  const search = container.querySelector<HTMLInputElement>('input[aria-label="Search capabilities"]')
  expect(search).toBeTruthy()
  setValue(search as HTMLInputElement, 'working tree')
  expect(container.textContent).toContain('Show Git status')
  expect(container.textContent).not.toContain('Read a web page')
  expect(container.textContent).not.toContain('Checks every tool call')

  setValue(search as HTMLInputElement, '')
  const kind = container.querySelector<HTMLSelectElement>('select[aria-label="Filter by kind"]')
  expect(kind).toBeTruthy()
  setValue(kind as HTMLSelectElement, 'hook')
  expect(container.textContent).toContain('Checks every tool call')
  expect(container.textContent).not.toContain('Show Git status')
})

it('uses tool titles, owner second lines, and descriptions only on hover', () => {
  mount(makeStore(runtime('one', 'First Agent', true)), 'capabilities')
  const title = [...container.querySelectorAll('[data-slot="row-title"]')].find(row => row.textContent === 'Show Git status')
  const row = title?.closest('button')
  expect(row).toBeTruthy()
  expect(row?.querySelector('[data-slot="row-desc"]')?.textContent).toBe('Git')
  expect(row?.querySelector('[title="Show the working tree status."]')).toBeTruthy()
  expect(container.textContent).not.toContain('Show the working tree status.')
  setValue(container.querySelector('input[aria-label="Search capabilities"]')!, 'Show Git status')
  expect(container.textContent).toContain('Show Git status')
  expect(container.textContent).not.toContain('Read a web page')
})

it('an untitled external tool uses its name rather than model instructions', () => {
  const store = makeStore(runtime('one', 'First Agent', true))
  const snapshot = { ...store.getSnapshot(), contributions: [tool('outside', 'fetch_document', 'Model instructions belong on hover.')] }
  store.getSnapshot = () => snapshot
  mount(store, 'capabilities')
  expect(container.querySelector('[data-slot="row-title"]')?.textContent).toBe('Fetch document')
  expect(container.textContent).not.toContain('Model instructions belong on hover.')
})

it('an agent that takes the server says so once for the tool group', () => {
  mount(makeStore(runtime('codex', 'Codex', true)))
  openCapabilities()
  const note = container.querySelector('section[aria-label="2 tools"] [data-slot="section-description"]')
  expect(note?.textContent).toContain('Reaches runtime')
  expect([...container.querySelectorAll('[data-slot="chip"]')].some(chip => chip.textContent === 'Reaches runtime')).toBe(false)
  expect(container.textContent).not.toContain('Own config only')
})

it('an agent that refuses the server is not told the tools are lost', () => {
  // DeepSeek Harness refuses the session-request server yet loads the same
  // bridge from its own composition — the host cannot see which, so the chip
  // and the note may say "not through the session request" and no more.
  mount(makeStore(runtime('dsh', 'DeepSeek Harness', false)))
  openCapabilities()
  expect(container.textContent).toContain('Own config only')
  expect(container.textContent).not.toContain('no reach')
  expect(container.textContent).toContain('does not take plugin tools in the session request')
  expect(container.textContent).not.toContain('cannot receive plugin tools')
})

it('a contribution that applies to one workspace says so; a global one only names its owner', () => {
  /* The scope has been on every contribution since the capability plane
     landed and on no row: a tool a plugin offered to one checkout read here
     exactly like one offered to every agent in the app. */
  mount(
    makeStore(runtime('codex', 'Codex', true), {
      answers: [],
      asked: [],
      webScope: { kind: 'workspace', root: '/repo/api' },
    }),
  )
  openCapabilities()
  expect(container.textContent).toContain('only in /repo/api')
  // Only a narrowed scope earns more than the owner's name.
  expect(container.textContent).not.toContain('everywhere')
  expect([...container.querySelectorAll('[data-slot="row-desc"]')].map(row => row.textContent)).toContain('Git')
})

it('“applies here” is the host’s answer, not the pushed list filtered again', async () => {
  /* The whole reason `capability/list` exists. The renderer is pushed every
     contribution regardless of scope and filters by kind alone, so it cannot
     answer this question at all — only the host evaluates a scope. */
  const asked: Asked[] = []
  const only = tool('git', 'git_status', 'Show the working tree status.', undefined, 'Show Git status')
  mount(makeStore(runtime('codex', 'Codex', true), { answers: [only], asked }))
  openCapabilities()

  expect(container.textContent).toContain('Read a web page')

  const where = container.querySelector<HTMLSelectElement>('select[aria-label="Where it applies"]')
  expect(where, 'the scope filter exists').toBeTruthy()
  setValue(where as HTMLSelectElement, 'here')
  await act(async () => {})

  // Every kind was asked, and the answer replaced the list rather than
  // narrowing it: `web_fetch` is in the pushed set and not in the host's.
  expect(asked.map((one) => one.kind)).toContain('tool')
  expect(asked.map((one) => one.kind)).toContain('hook')
  expect(container.textContent).toContain('Show Git status')
  expect(container.textContent).not.toContain('Read a web page')
})

it('changing the kind under “applies here” does not show the last kind’s answer', async () => {
  /* Found by both reviewers. The list skipped kind filtering under `here` on
     the grounds that the host had already filtered — true of a fresh answer
     and false of the one still in hand while the next request is in flight.
     Selecting Tools left hooks and panels on screen until it landed. */
  const asked: Asked[] = []
  const answers = [
    tool('git', 'git_status', 'Show the working tree status.', undefined, 'Show Git status'),
    hook('guardrails', 'Checks every tool call'),
  ]
  mount(makeStore(runtime('codex', 'Codex', true), { answers, asked }))
  openCapabilities()

  const where = container.querySelector<HTMLSelectElement>('select[aria-label="Where it applies"]')
  setValue(where as HTMLSelectElement, 'here')
  await act(async () => {})
  expect(container.textContent).toContain('Checks every tool call')

  /* The kind moves and the answer for it has not arrived. `setValue` does not
     flush the effect's promise, so this is exactly the in-flight moment. */
  const kind = container.querySelector<HTMLSelectElement>('select[aria-label="Filter by kind"]')
  setValue(kind as HTMLSelectElement, 'tool')
  expect(container.textContent).not.toContain('Checks every tool call')

  await act(async () => {})
  expect(container.textContent).toContain('Show Git status')
})

it('the conversation’s id reaches the host before its session has been read in', async () => {
  /* `snapshot.sessions.get(activeSessionKey)?.id` is `undefined` for the whole
     window between a conversation becoming active and its session arriving, so
     the scope went out without a `sessionId` and the host left session-scoped
     contributions out of its answer. Found in review. The key carries the id;
     splitting it cannot be early. */
  const asked: Asked[] = []
  mount(
    makeStore(runtime('codex', 'Codex', true), {
      answers: [],
      asked,
      activeSessionKey: sessionKey('codex' as never, '01a04ec8-90f2-70b0' as never),
    }),
  )
  openCapabilities()
  const where = container.querySelector<HTMLSelectElement>('select[aria-label="Where it applies"]')
  setValue(where as HTMLSelectElement, 'here')
  await act(async () => {})

  expect(asked.length).toBeGreaterThan(0)
  for (const one of asked) {
    expect(one.scope).toMatchObject({ sessionId: '01a04ec8-90f2-70b0' })
  }
})


it('sorts plugin names naturally and omits a repeated glyph', () => {
  const store = makeStore(runtime('one', 'First Agent', true))
  const snapshot = { ...store.getSnapshot(), plugins: [plugin('ten', 'Plugin 10', []), plugin('two', 'Plugin 2', [])] }
  store.getSnapshot = () => snapshot
  mount(store)
  const rows = [...container.querySelectorAll('[data-slot="row-title"]')]
  expect(rows.map(row => row.textContent)).toEqual(['Plugin 2', 'Plugin 10'])
  expect(container.querySelector('[data-slot="row-mark"]')).toBeNull()
})

it('keeps distinct marks when a built-in plugin is in the list', () => {
  const store = makeStore(runtime('one', 'First Agent', true))
  const snapshot = { ...store.getSnapshot(), plugins: [plugin('git', 'Git', [])] }
  store.getSnapshot = () => snapshot
  mount(store)
  const mark = container.querySelector('[data-slot="row-mark"]')
  expect(mark?.querySelector('svg')).toBeTruthy()
})

it('keeps mixed and superseded plugin glyphs when search matches only an outside plugin', () => {
  const store = makeStore(runtime('one', 'First Agent', true))
  const outside = { ...plugin('outside', 'Outside helper', []), identity: { id: 'outside', name: 'Outside helper', source: { kind: 'local' as const, path: '/work/plugins/outside' } } }
  const oldGit = { ...plugin('git', 'Old Git', []), instanceId: plugin('old-git', 'Old Git', []).instanceId, identity: { id: 'git', name: 'Old Git', source: { kind: 'local' as const, path: '/work/plugins/git' } } }
  const snapshot = { ...store.getSnapshot(), plugins: [plugin('git', 'Git', []), outside, oldGit] }
  store.getSnapshot = () => snapshot
  mount(store)
  expect(container.querySelectorAll('[data-slot="row-mark"] svg')).toHaveLength(3)
  const outsideRow = [...container.querySelectorAll('[data-slot="row-title"]')].find(row => row.textContent?.includes('Outside helper'))!.closest('button')!
  expect(outsideRow.querySelector('[data-slot="row-mark"] .lucide-puzzle')).toBeTruthy()
  const superseded = [...container.querySelectorAll('[data-slot="row"]')].find(row => row.textContent?.includes('Superseded by'))!
  expect(superseded.querySelector('[data-slot="row-mark"] svg')).toBeTruthy()
  setValue(container.querySelector('input[aria-label="Search plugins"]')!, 'Outside helper')
  expect(container.querySelectorAll('[data-slot="row-mark"] svg')).toHaveLength(1)
  expect(container.querySelector('[data-slot="row-mark"] .lucide-puzzle')).toBeTruthy()
})

it('E7 restored capabilities renders the controlled section and its search in the bar', () => {
  mount(makeStore(runtime('fixture', 'Fixture agent', true)), 'capabilities')
  expect(container.querySelector('[data-topbar-title]')).toBeNull()
  expect(container.querySelector('[aria-label="Search capabilities"]')).toBeTruthy()
  expect(container.querySelector('[data-slot="top-bar"] [role="tab"][aria-selected="true"]')?.textContent).toBe('Plugins')
  expect(container.querySelector('[data-bar-fields] [title="Plugin sections"]')?.textContent).toContain('Capabilities')
})

it('E7 inactive Plugins suspends host scope reads', async () => {
  const asked: Asked[] = []
  const store = makeStore(runtime('fixture', 'Fixture agent', true), { answers: [], asked })
  mount(store, 'capabilities', false)
  const where = container.querySelector<HTMLSelectElement>('select[aria-label="Where it applies"]')!
  setValue(where, 'here')
  await act(async () => {})
  expect(asked).toEqual([])
  mount(store, 'capabilities', true)
  await act(async () => {})
  expect(asked.map(one => one.kind)).toHaveLength(7)
})

it('E7 leaving Plugins dismisses its install dialog instead of retaining a portal', () => {
  const store = makeStore(runtime('fixture', 'Fixture agent', true))
  mount(store)
  act(() => [...container.querySelectorAll<HTMLButtonElement>('[data-bar-act] button')].find(node => node.textContent === 'Add plugin')!.click())
  expect(document.querySelector('[role="dialog"]')).toBeTruthy()
  mount(store, 'installed', false)
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  mount(store)
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

it('names a Flow contribution without exposing its source', async () => {
  const { describeContribution, contributionIcon } = await import('./PluginsSection')
  expect(describeContribution({ ...tool('demo', 'print', ''), kind: 'flow', name: 'Print', source: 'private bytes' })).toBe('Print')
  expect(contributionIcon('flow')).toBeTruthy()
})
