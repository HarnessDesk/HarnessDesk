import { RuntimesTestPage as RuntimesSection } from '../test-support/settings-page'
import { act } from 'react'
import { previewStore } from '../preview/harness'
import { frameDestinationStore } from '../preview/frame-destination-store'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type {
  Account,
  AccountStatus,
  AcpRegistryAgentInfo,
  AgentTemplateInfo,
  InstallInfo,
  RuntimeInfo,
  RuntimeId,
  UsageReport,
} from '@harnessdesk/protocol'
import { NO_CAPABILITIES, runtimeId } from '@harnessdesk/protocol'

import { accountKey } from '../lib/accounts'
import { StoreProvider } from '../state/context'
import { emptySnapshot, AppStore, type AppSnapshot } from '../state/store'
import { AddAgentsTestPage as AddAgents } from '../test-support/settings-page'
import { AddAgents as ControlledAddAgents, agentReadiness } from './SettingsAgents'
import { SettingsTestScope } from '../test-support/settings-page'
import { noLead } from '../test-support/no-lead'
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

const CATALOG: AgentTemplateInfo[] = [
  {
    key: 'agent-one',
    name: 'Agent One',
    tagline: 'The one that works.',
    available: true,
    registered: false,
    requires: { command: 'one', found: true },
  },
  {
    key: 'agent-two',
    name: 'Agent Two',
    available: false,
    reason: 'two is not installed on this machine.',
    registered: false,
    requires: { command: 'two', found: false, installCommand: 'npm install -g two' },
  },
  {
    key: 'agent-three',
    name: 'Agent Three',
    available: true,
    registered: true,
  },
]

const mount = async (
  catalog: readonly AgentTemplateInfo[] = CATALOG,
  registryAgents: readonly AcpRegistryAgentInfo[] = [],
  addAgentImpl: () => Promise<string | null> = async () => 'agent-one',
  firstRead?: { agents: readonly AcpRegistryAgentInfo[]; fetchedAt: number | null; unavailable?: string },
  snapshotChanges: Partial<AppSnapshot> = {},
): Promise<{
  store: AppStore
  agentCatalog: ReturnType<typeof vi.fn>
  addAgent: ReturnType<typeof vi.fn>
  acpRegistry: ReturnType<typeof vi.fn>
}> => {
  const agentCatalog = vi.fn(async () => catalog)
  const addAgent = vi.fn((_request?: unknown) => addAgentImpl())
  const acpRegistry = vi.fn(async () => ({ agents: registryAgents, fetchedAt: 1 }))
  if (firstRead) acpRegistry.mockResolvedValueOnce(firstRead as never)
  const snapshot: AppSnapshot = { ...emptySnapshot(), status: 'open', ...snapshotChanges }
  const store = {
    transport: { request: vi.fn(async () => null) },
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    lead: noLead,
    agentCatalog,
    lookAgain: vi.fn(async () => {}),
    addAgent,
    addAgentTelling: async (request: unknown) => {
      const added = await addAgent(request)
      return added ? { runtime: runtimeId(added) } : { error: 'HarnessDesk could not add it.' }
    },
    acpRegistry,
  } as unknown as AppStore
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <AddAgents onBack={() => {}} onDone={() => {}} />
      </StoreProvider>,
    )
  })
  return { store, agentCatalog, addAgent, acpRegistry }
}

const button = (label: string): HTMLButtonElement | undefined =>
  [...document.body.querySelectorAll('button')].find((node) => node.textContent?.includes(label))

it('shows Add a runtime with its return action in the body', async () => {
  await mount()

  const place = container.querySelector('[data-topbar="place"]')!
  expect(place.querySelector('button')).toBeNull()
  expect(button('Back to Runtimes')).toBeTruthy()
  expect(place.querySelector('[data-topbar-title]')).toBeNull()
})

/** A form field, by the visible label `Field` points at it — the name a person reads. */
const byLabel = (text: string): string => {
  const label = [...document.body.querySelectorAll('label')].find((node) => node.textContent?.trim() === text)
  if (!label) throw new Error(`no label ${text}`)
  return `[id="${label.htmlFor}"]`
}

const type = (selector: string, value: string): void => {
  const field = document.body.querySelector(selector) as HTMLInputElement | HTMLTextAreaElement | null
  if (!field) throw new Error(`no field ${selector}`)
  act(() => {
    const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(proto.prototype, 'value')?.set
    setter?.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('renders the catalogue with honesty per row', async () => {
  await mount()

  // Available: name, tagline, a live Add button.
  expect(document.body.textContent).toContain('Agent One')
  expect(document.body.textContent).toContain('The one that works.')

  // Unavailable: the reason and the way out, not a bare grey button.
  expect(document.body.textContent).toContain('two is not installed on this machine.')
  expect(document.body.textContent).toContain('npm install -g two')

  // Registered: said, not re-offered.
  expect(document.body.textContent).toContain('Added')
})

it('explains the effect on automatic seating before an agent is added', async () => {
  const { addAgent } = await mount()
  const notice = [...container.querySelectorAll('p')].find(one => one.textContent?.startsWith('Adding one can change'))
  expect(notice?.textContent).toContain('which runtime a Team’s roles start on')
  expect(notice?.compareDocumentPosition(button('Add')!) ?? 0).toEqual(Node.DOCUMENT_POSITION_FOLLOWING)
  expect(addAgent).not.toHaveBeenCalled()
})

it('adds a template and re-reads the catalogue', async () => {
  const { agentCatalog, addAgent } = await mount()

  await act(async () => {
    button('Add')?.click()
  })

  expect(addAgent).toHaveBeenCalledWith({ template: 'agent-one' })
  // The page re-asks rather than guessing what changed.
  expect(agentCatalog).toHaveBeenCalledTimes(2)
})

it('keeps a row\'s sentence as it was when it is added, so nothing under it moves', async () => {
  const found = { ...CATALOG[0]!, requires: { command: 'one', found: true, version: '1.2.3' } }
  const { agentCatalog } = await mount([found])
  const sentence = () => [...container.querySelectorAll('[data-kind="record"]')].find(row => row.textContent?.includes('Agent One'))!
    .textContent!.replace(/Added|Adding…|Add/g, '')
  const before = sentence()
  expect(before).toContain('Found one 1.2.3.')
  agentCatalog.mockResolvedValue([{ ...found, registered: true }])
  await act(async () => { button('Add')?.click() })
  expect(document.body.textContent).toContain('Added')
  expect(sentence()).toBe(before)
})

it.each([true, false])('says a runtime works without its program only when this build carries a copy (%s)', async (carried) => {
  await mount([{ ...CATALOG[0]!, requires: { command: 'one', found: false, carried } }])
  const row = [...container.querySelectorAll('[data-kind="record"]')].find(one => one.textContent?.includes('Agent One'))!
  expect(row.textContent!.includes('Works without one installed')).toBe(carried)
})

it('reads this Mac again when the person comes back from the terminal, and keeps the list when it cannot', async () => {
  const missing = { ...CATALOG[0]!, available: false, reason: 'one is not installed on this machine.', requires: { command: 'one', found: false, installCommand: 'npm install -g one' } }
  const { store, agentCatalog } = await mount([missing])
  expect(button('Install required')).toBeTruthy()

  // A read that failed answers an empty list, which is no news about this Mac.
  agentCatalog.mockResolvedValueOnce([])
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(button('Install required')).toBeTruthy()

  agentCatalog.mockResolvedValue([CATALOG[0]!])
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(store.lookAgain).toHaveBeenCalledTimes(2)
  expect(button('Install required')).toBeUndefined()
  expect(button('Add')?.disabled).toBe(false)
})

it('an older, slower reading does not put a missing agent back over what a later one found', async () => {
  const missing = { ...CATALOG[0]!, available: false, reason: 'one is not installed on this machine.', requires: { command: 'one', found: false, installCommand: 'npm install -g one' } }
  const { agentCatalog } = await mount([missing])
  let slow!: (value: typeof CATALOG) => void
  agentCatalog.mockImplementationOnce(() => new Promise(resolve => { slow = resolve as typeof slow }))
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  agentCatalog.mockResolvedValue([CATALOG[0]!])
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(button('Install required')).toBeUndefined()
  await act(async () => { slow([missing] as never) })
  expect(button('Install required')).toBeUndefined()
  expect(button('Add')?.disabled).toBe(false)
})

it('keeps the list when reading it after Add fails, and lets a reading that began before still bring the news', async () => {
  const missing = { ...CATALOG[1]!, key: 'agent-four', name: 'Agent Four', available: false, registered: false, reason: 'four is not installed on this machine.', requires: { command: 'four', found: false, installCommand: 'npm install -g four' } }
  const { agentCatalog } = await mount([CATALOG[0]!, missing])
  let slow!: (value: readonly AgentTemplateInfo[]) => void
  agentCatalog.mockImplementationOnce(() => new Promise(resolve => { slow = resolve as typeof slow }))
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  agentCatalog.mockResolvedValueOnce([])
  await act(async () => { button('Add')!.click() })
  expect(container.textContent).toContain('Agent Four')
  expect(button('Install required')).toBeTruthy()
  // Added is a fact of the Add, not of the reading after it.
  expect([...container.querySelectorAll('[data-kind="record"]')].find(one => one.textContent?.includes('Agent One'))?.textContent).toContain('Added')
  await act(async () => { slow([{ ...CATALOG[0]!, registered: true }, { ...missing, available: true, reason: undefined, requires: { command: 'four', found: true } } as AgentTemplateInfo]) })
  expect(button('Install required')).toBeUndefined()
})

it('a template that cannot be added has no live button', async () => {
  await mount()
  expect(button('Install required')?.disabled).toBe(true)
})

it('sends the custom form as typed, arguments split by line', async () => {
  const { addAgent } = await mount()

  await act(async () => {
    button('Set up…')?.click()
  })
  type(byLabel('Name'), 'My Harness')
  type(byLabel('Command'), '/usr/local/bin/my-harness')
  type(byLabel('Arguments'), '--acp\n--config /tmp/x.yml\n')

  await act(async () => {
    button('Add runtime')?.click()
  })

  expect(addAgent).toHaveBeenCalledWith({
    custom: {
      name: 'My Harness',
      command: '/usr/local/bin/my-harness',
      args: ['--acp', '--config /tmp/x.yml'],
    },
  })
})

it('forgets what was typed when the custom form is cancelled', async () => {
  await mount()
  await act(async () => {
    button('Set up…')?.click()
  })
  type(byLabel('Name'), 'My Harness')
  type(byLabel('Command'), '/usr/local/bin/my-harness')
  await act(async () => {
    button('Cancel')?.click()
  })
  expect(document.body.querySelector('[role="dialog"][aria-label="Add a custom runtime"]')).toBeNull()
  await act(async () => {
    button('Set up…')?.click()
  })
  const name = document.body.querySelector(byLabel('Name')) as HTMLInputElement
  const command = document.body.querySelector(byLabel('Command')) as HTMLInputElement
  expect(name.value).toBe('')
  expect(command.value).toBe('')
})

it('says so, in the dialog, when adding fails', async () => {
  await mount(CATALOG, [], async () => null)
  await act(async () => {
    button('Set up…')?.click()
  })
  type(byLabel('Name'), 'My Harness')
  type(byLabel('Command'), '/usr/local/bin/my-harness')
  await act(async () => {
    button('Add runtime')?.click()
  })
  const dialog = document.body.querySelector('[role="dialog"][aria-label="Add a custom runtime"]')
  expect(dialog).not.toBeNull()
  const alert = dialog?.querySelector('[role="alert"]')
  expect(alert?.textContent).toContain('could not add it')
})

it('says so when adding throws', async () => {
  await mount(CATALOG, [], async () => {
    throw new Error('the command exited with 127')
  })
  await act(async () => {
    button('Set up…')?.click()
  })
  type(byLabel('Name'), 'My Harness')
  type(byLabel('Command'), 'nope')
  await act(async () => {
    button('Add runtime')?.click()
  })
  const alert = document.body.querySelector('[role="dialog"] [role="alert"]')
  expect(alert?.textContent).toContain('exited with 127')
})

/**
 * The ACP registry section: the protocol's own list, every entry shown. An
 * addable row speaks in the registry's words, a blocked one wears the reason
 * where the description would be, and a registered one is said rather than
 * re-offered — the same honesty the template rows hold to.
 */

const REGISTRY: AcpRegistryAgentInfo[] = [
  {
    id: 'goose',
    name: 'goose',
    version: '1.48.0',
    description: 'A local, extensible agent.',
    run: 'binary',
    integrity: 'sha256',
    available: true,
    registered: false,
  },
  {
    id: 'z-agent',
    name: 'Z Agent',
    version: '0.0.0-dev',
    description: 'Unverified binary agent.',
    run: 'binary',
    integrity: 'none',
    available: true,
    registered: false,
  },
  {
    id: 'fast-agent',
    name: 'fast-agent',
    version: '0.10.1',
    description: 'Multi-provider agent.',
    run: 'uvx',
    available: false,
    reason: 'Needs uvx (uv), which is not on PATH.',
    registered: false,
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    version: '0.57.0',
    run: 'npx',
    available: true,
    registered: true,
  },
]

it('keeps third-party entries behind Browse more and explains the group once', async () => {
  await mount(CATALOG, REGISTRY)
  expect(document.body.textContent).not.toContain('From the ACP registry')
  expect(document.body.textContent).not.toContain('A local, extensible agent.')
  expect(button('Browse more…')).toBeDefined()
  await act(async () => button('Browse more…')!.click())
  expect(document.body.textContent).toContain('A local, extensible agent.')
  expect(document.body.textContent?.split('Third-party entries from the ACP registry. HarnessDesk has not reviewed them.')).toHaveLength(2)
})

it('shows detected registry installs before opening Browse more', async () => {
  await mount(CATALOG, [{
    id: 'detected-agent', name: 'Detected Agent', version: '1.0', run: 'binary', available: true, registered: false,
    installed: { path: '/opt/bin/detected-agent', version: '1.0', channelLabel: 'Standalone' },
  }])
  const detected = [...container.querySelectorAll('[data-slot="row"]')].find(row => row.textContent?.includes('Detected Agent'))
  expect(detected?.querySelector('button')?.textContent).toBe('Add')
  expect(container.textContent).toContain('Found on this Mac')

  await act(async () => button('Browse more…')!.click())
  expect(container.textContent).toContain('No other registry entries to show')
})

it('explains which Team role could switch on addable rows in both registry groups', async () => {
  const entries: AcpRegistryAgentInfo[] = [
    { id: 'detected-agent', name: 'Detected Agent', version: '1.0', run: 'binary', available: true, registered: false,
      installed: { path: '/opt/bin/detected-agent', version: '1.0', channelLabel: 'Standalone' } },
    { id: 'browse-agent', name: 'Browse Agent', version: '1.0', run: 'npx', available: true, registered: false },
    { id: 'blocked-agent', name: 'Blocked Agent', version: '1.0', run: 'npx', available: false, registered: false },
  ]
  const prefer = entries.map(entry => ({ runtime: entry.id }))
  await mount([], entries, undefined, undefined, {
    agents: [{
      id: 'reviewer', origin: 'builtin', path: '/work/agents/reviewer/AGENT.md', digest: 'reviewer', shadows: [], problems: [],
      definition: { id: 'reviewer', name: 'Reviewer', description: null, ceiling: 'edit', ceilingFrom: 'permission',
        answers: [], produces: [], skills: [], mcp: [], prefer, brief: 'Review the change.' },
    }],
    agentPlans: new Map([['reviewer', {
      id: 'reviewer', from: 'prefer', winner: null, blocked: null, ceiling: { level: 'edit', hold: 'asked' },
      candidates: entries.map(entry => ({
        seat: { runtime: entry.id }, label: entry.name, runtimeName: entry.name, state: 'passed',
        reason: { kind: 'notInstalled', added: false }, fix: { kind: 'add', runtime: entry.id },
      })),
    }]]),
  })
  const rows = () => [...container.querySelectorAll('[data-slot="row"]')]
  const row = (name: string) => rows().find(one => one.querySelector('[data-slot="row-title"]')?.textContent === name)
  const effect = 'If ready, this runtime may seat Reviewer.'
  expect(row('Detected Agent')?.textContent).toContain(effect)
  expect(row('Browse Agent')).toBeUndefined()

  await act(async () => button('Browse more…')!.click())
  expect(rows().filter(one => one.querySelector('[data-slot="row-title"]')?.textContent === 'Detected Agent')).toHaveLength(1)
  expect(row('Browse Agent')?.textContent).toContain(effect)
  expect(row('Blocked Agent')).toBeDefined()
  expect(row('Blocked Agent')?.textContent).not.toContain(effect)
})

it('finds an installed program by its former name and shows the shared executable once', async () => {
  await mount([...CATALOG, {
    key: 'new-agent', name: 'New Agent', available: true, registered: false,
    catalogAliases: ['old-agent', 'new-agent'],
  }], ['new-agent', 'old-agent'].map(id => ({
    id, name: 'Registry copy', available: true, registered: false, version: '2', run: 'binary',
  })))
  await act(async () => button('Browse more…')!.click())
  expect(container.textContent).not.toContain('Registry copy')
  type('input[aria-label="Search runtimes"]', 'OLD-agent')
  expect(container.textContent).toContain('New Agent')
  expect(container.textContent).not.toContain('Agent One')
})

it('renders the registry with the same honesty per row', async () => {
  await mount(CATALOG, REGISTRY)
  await act(async () => button('Browse more…')!.click())

  expect(document.body.textContent).toContain('From the ACP registry')
  // Addable: the registry's own words under the name.
  expect(document.body.textContent).toContain('A local, extensible agent.')
  // Blocked: the reason where the description would be.
  expect(document.body.textContent).toContain('Needs uvx (uv), which is not on PATH.')
  // Registered: two Added chips now — the template's and Gemini's.
  expect(document.body.textContent).toContain('Gemini CLI')
  // Unverified binary build: carries the unverified badge on its cell.
  expect(document.body.textContent).toContain('Unverified')
  // Every entry is a plate card, compact — the card the transcript's cards
  // are, not a box drawn for the registry alone.
  const cells = REGISTRY.map((agent) =>
    [...document.body.querySelectorAll('[data-slot="row"]')].find((card) => card.textContent?.includes(agent.name)),
  )
  expect(cells.every(Boolean)).toBe(true)
  for (const cell of cells) {
    expect(cell?.querySelector('[data-slot="row-title"]')).not.toBeNull()
  }
})

it('adds a registry entry by its id and re-reads the registry', async () => {
  const { addAgent, acpRegistry } = await mount([], REGISTRY)
  await act(async () => button('Browse more…')!.click())

  // goose ships as a binary, so its button discloses the download before the
  // click — the label is the consent, not a surprise after it.
  await act(async () => {
    button('Download')?.click()
  })

  expect(addAgent).toHaveBeenCalledWith({ registry: { id: 'goose' } })
  expect(acpRegistry).toHaveBeenCalledTimes(2)
})

it('offers Try again in place when the registry could not be read', async () => {
  const { acpRegistry } = await mount([], REGISTRY, undefined, {
    agents: [], fetchedAt: null, unavailable: 'The ACP registry could not be reached. The list appears when it can be.',
  })
  await act(async () => button('Browse more…')!.click())
  expect(container.textContent).toContain('could not be reached')
  expect(button('Try again')).toBeDefined()
  await act(async () => button('Try again')!.click())
  expect(acpRegistry).toHaveBeenCalledTimes(2)
  expect(button('Try again')).toBeUndefined()
  expect(container.textContent).toContain('goose')
})

it('keeps Try again when a search is still typed and the re-read after an add fails', async () => {
  const many = [
    ...REGISTRY,
    ...Array.from({ length: 6 }, (_, index): AcpRegistryAgentInfo => ({
      id: `filler-${index}`, name: `Filler ${index}`, version: '1.0.0', run: 'npx', available: true, registered: false,
    })),
  ]
  const { acpRegistry } = await mount(CATALOG, many)
  await act(async () => button('Browse more…')!.click())
  type('input[aria-label="Search runtimes"]', 'extensible')
  acpRegistry.mockResolvedValueOnce({ agents: [], fetchedAt: null, unavailable: 'The ACP registry could not be reached.' } as never)
  await act(async () => {
    button('Download')?.click()
  })
  expect(container.textContent).toContain('could not be reached')
  expect(button('Try again')).toBeDefined()
})

it('keeps an agent found on this Mac, as added, when reading the registry after its Add fails', async () => {
  const { acpRegistry } = await mount([CATALOG[2]!], [{ id: 'goose', name: 'Goose', version: '1.0.0', run: 'binary', available: true, registered: false, installed: { path: '/usr/local/bin/goose', version: '1.0.0', channelLabel: 'Homebrew' } }])
  const row = () => [...container.querySelectorAll('[data-kind="record"]')].find(one => one.textContent?.includes('Goose'))
  acpRegistry.mockResolvedValueOnce({ agents: [], fetchedAt: null, unavailable: 'The ACP registry could not be reached.' } as never)
  await act(async () => { row()!.querySelector('button')!.click() })
  expect(acpRegistry).toHaveBeenCalledTimes(2)
  expect(row()?.textContent).toContain('Added')
})

it('search appears with the long list and narrows it to the words a person knows', async () => {
  // Eight rows scan; the ninth is where the field earns its place.
  const many = [
    ...REGISTRY,
    ...Array.from({ length: 6 }, (_, index): AcpRegistryAgentInfo => ({
      id: `filler-${index}`,
      name: `Filler ${index}`,
      version: '1.0.0',
      run: 'npx',
      available: true,
      registered: false,
    })),
  ]
  await mount(CATALOG, many)
  await act(async () => button('Browse more…')!.click())

  type('input[aria-label="Search runtimes"]', 'extensible')
  expect(document.body.textContent).toContain('goose')
  expect(document.body.textContent).not.toContain('fast-agent')
  expect(document.body.textContent).not.toContain('Filler 3')
})

/**
 * The list itself: ten agents on one page, read as a management roster.
 *
 * What the page owes someone with that many is a way to see all of them at
 * once and a way to find one of them — so what needs attention is listed
 * first, each agent is one line saying who it is signed in as, a signed-out
 * one carries its Sign in on that line, and the line opens the agent's page,
 * where its accounts are.
 */

const runtime = (over: Record<string, unknown>): RuntimeInfo =>
  ({
    capabilities: { ...NO_CAPABILITIES, account: true },
    presentation: { name: String(over.name ?? over.id) },
    ...over,
  }) as unknown as RuntimeInfo

const signedIn = (accounts: readonly Partial<Account>[], flows: readonly string[]) =>
  ({
    accounts,
    signInMethods: flows.map((flow, index) => ({ id: `m${index}`, label: flow, flow })),
  }) as unknown as AccountStatus

const ROSTER = {
  runtimes: [
    runtime({
      id: 'alpha',
      name: 'Alpha',
      version: '1.2.3',
      presentation: { name: 'Alpha', tagline: 'The one with two accounts.' },
    }),
    runtime({
      id: 'alpha#2',
      name: 'Alpha',
      presentation: { name: 'Alpha' },
      slot: { agent: 'alpha', home: '/tmp/alpha-2', removable: true, canAdd: true },
    }),
    runtime({ id: 'beta', name: 'Beta', presentation: { name: 'Beta' } }),
    runtime({ id: 'gamma', name: 'Gamma', presentation: { name: 'Gamma' } }),
  ] as RuntimeInfo[],
  accountsByRuntime: {
    alpha: signedIn([{ kind: 'oauth', label: 'ada@example.com', email: 'ada@example.com', planType: 'Pro' }], ['browser']),
    'alpha#2': signedIn([{ kind: 'oauth', label: 'grace@example.com', email: 'grace@example.com', planType: 'Team' }], ['browser']),
    beta: signedIn([{ kind: 'apiKey', label: 'API key' }], ['apiKey']),
    gamma: signedIn([], ['browser']),
  },
  usage: [
    {
      runtime: runtimeId('alpha'),
      account: 'ada@example.com',
      plan: 'Pro',
      lanes: [
        { id: 'session', label: '5h', usedPercent: 30, windowMinutes: 300, resetsAt: null },
        { id: 'weekly', label: 'weekly', usedPercent: 73, windowMinutes: 10_080, resetsAt: null },
      ],
      credits: null,
      spend: null,
      reached: null,
      source: { kind: 'runtime', label: 'from the agent' },
      fetchedAt: Date.now(),
      staleAfterMs: 900_000,
      error: null,
    } satisfies UsageReport,
  ],
}

const mountList = async (
  over: Record<string, unknown> & { store?: Record<string, unknown> } = {},
  onSignIn: (runtime: RuntimeId) => void = () => {},
): Promise<void> => {
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    activeRuntime: 'alpha',
    ...ROSTER,
    ...over,
    store: undefined,
  } as unknown as AppSnapshot
  const store = {
    transport: { request: vi.fn(async () => null) },
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    lead: noLead,
    hostTime: () => ({ lowerMs: Date.now(), upperMs: Date.now() }),
    loadAccounts: async () => {},
    // What an agent's own page asks for beyond the list's needs. Stubbed to
    // nothing so a test can mount the page and override only what it is about.
    installsFor: async () => null,
    healthFor: async () => null,
    newSessionDefaultsFor: async () => ({}),
    optionsFor: async () => [],
    listModels: async () => [],
    loadCarryOnPolicy: async () => ({ onLimit: 'ask', otherAgents: true }),
    readCarryOnRules: async () => true,
    readPlan: async () => ({ entry: null, suggestion: null, refusal: null }),
    ...(over.store ?? {}),
  } as unknown as AppStore
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <RuntimesSection onSignIn={onSignIn} />
      </StoreProvider>,
    )
  })
}

/** The name of every agent currently drawn, in order — read off its line. */
const listed = (): string[] =>
  [...document.body.querySelectorAll('[data-slot="agent-row"]')].map(
    (node) => node.querySelector('[data-slot="runtime-name"]')?.textContent ?? '',
  )

/** The agents under each group's head, by group. */
const grouped = (): Record<string, string[]> =>
  Object.fromEntries(
    [...document.body.querySelectorAll('[data-group]')].map((group) => [
      group.getAttribute('data-group'),
      [...group.querySelectorAll('[data-slot="agent-row"]')].map(
        (node) => node.querySelector('[data-slot="runtime-name"]')?.textContent ?? '',
      ),
    ]),
  )

/** An agent's line, by its name. */
const line = (name: string): HTMLButtonElement =>
  [...document.body.querySelectorAll('[data-slot="agent-row"]')].find(
    (node) => node.querySelector('[data-slot="runtime-name"]')?.textContent === name,
  ) as HTMLButtonElement

it("each agent's line says who it is signed in as, and at its end only what is not fine", async () => {
  await mountList()

  // Every account is named, across the agent's runtimes — not a count, and
  // not "the first and 1 more", which hid the very account a person came for.
  const accountLines = [...line('Alpha').querySelectorAll('[data-slot="desc-line"]')]
  expect(accountLines.map((node) => node.querySelector('[data-slot="desc-line-name"]')?.textContent)).toEqual(['ada', 'grace'])
  expect(accountLines.map((node) => node.getAttribute('title'))).toEqual(['ada@example.com', 'grace@example.com'])
  expect(line('Alpha').textContent).not.toContain('and 1 more')
  expect(line('Beta').textContent).toContain('API key')
  expect(document.body.textContent).not.toMatch(/\b1 account\b/)
  // How the credential arrives is the agent's definition, not a state: it is
  // on its page and in Sign in, not on every line.
  expect(document.body.textContent).not.toContain('Browser sign-in')
  // Nothing is said where there is nothing to say: no "No account", no "Ready".
  expect(document.body.textContent).not.toContain('No account')
  const chips = [...document.body.querySelectorAll('[class*=chip]')].map((node) => node.textContent)
  expect(chips).toContain('Default')
  expect(chips).not.toContain('Ready')
  // A signed-out agent carries its Sign in, not a chip saying it needs one.
  expect(chips).not.toContain('Sign in needed')
})

it('lists what needs you first, with its Sign in on its own line', async () => {
  const signInAgent = vi.fn(async () => {})
  await mountList({ store: { signInAgent } })

  // Alpha's second account is signed in too, so an unfinished sibling is not
  // allowed to report the whole agent as needing one.
  expect(grouped()).toEqual({ 'Needs you': ['Gamma'], Ready: ['Alpha', 'Beta'] })

  // A real button beside the line, not inside it: the line opens the page.
  const signIn = line('Gamma').closest('[data-slot="row-folding"]')?.querySelector('[data-slot="row-action"] button')
  expect(signIn?.textContent).toContain('Sign in')
  expect(line('Gamma').contains(signIn ?? null)).toBe(false)
  await act(async () => (signIn as HTMLButtonElement).click())
  expect(signInAgent).toHaveBeenCalledWith('gamma')
})

it('a failed spawn is under Needs attention with its reason on the runtime line', async () => {
  const message = 'Beta could not start its program.'
  await mountList({ healthByRuntime: { beta: { state: 'unavailable', reason: 'spawnFailed', message } } })
  expect(grouped()['Needs you']).toContain('Beta')
  expect(line('Beta').textContent).toContain(message)
})

it('lists a starting agent under Not checked yet', async () => {
  await mountList({ healthByRuntime: { beta: { state: 'starting' } } })

  expect(grouped()).toEqual({ 'Needs you': ['Gamma'], 'Not checked yet': ['Beta'], Ready: ['Alpha'] })
})

it('gives an agent that has not answered yet its own heading, neither Needs attention nor Ready', async () => {
  // Gamma absent from accountsByRuntime altogether: still loading, or a read
  // that failed silently — it has not asked anyone for anything yet, unlike
  // a confirmed sign-out, so it does not belong beside a dead agent or a
  // spent plan window under "Needs attention". And "Ready" is a claim
  // `unknown` promises never to make, so it is not folded in there either.
  const accounts = { ...ROSTER.accountsByRuntime }
  delete (accounts as Record<string, unknown>).gamma
  await mountList({ accountsByRuntime: accounts })

  expect(grouped()).toEqual({ 'Not checked yet': ['Gamma'], Ready: ['Alpha', 'Beta'] })
  // The heading says it once; no row repeats it, and none claims a sign-in.
  const chips = [...line('Gamma').querySelectorAll('[class*=chip]')].map((node) => node.textContent)
  expect(chips).not.toContain('Not checked yet')
  expect(chips).not.toContain('Sign in needed')
  // No Sign in either: readiness has not said one is needed.
  expect(line('Gamma').closest('[data-slot="row-folding"]')?.querySelector('[data-slot="row-action"] button')).toBeFalsy()
})

it('orders its groups by what they ask of you: needs attention, then not answered yet, then ready', async () => {
  // One of each: Beta crashed (blocking), Gamma has not answered, Alpha ready.
  const accounts = { ...ROSTER.accountsByRuntime }
  delete (accounts as Record<string, unknown>).gamma
  await mountList({
    accountsByRuntime: accounts,
    healthByRuntime: { alpha: { state: 'ready' }, beta: { state: 'unavailable', reason: 'crashed', message: 'exited' }, gamma: { state: 'ready' } },
  })
  const order = [...document.body.querySelectorAll('[data-group]')].map((group) => group.getAttribute('data-group'))
  expect(order).toEqual(['Needs you', 'Not checked yet', 'Ready'])
})

it('an unanswered default wears its Default chip alone', async () => {
  const accounts = { ...ROSTER.accountsByRuntime }
  delete (accounts as Record<string, unknown>).gamma
  await mountList({ accountsByRuntime: accounts, activeRuntime: 'gamma' })
  const chips = [...line('Gamma').querySelectorAll('[data-slot="chip"]')].map((node) => node.textContent)
  expect(chips).toEqual(['Default'])
})

it.each([
  ['unanswered', {}],
  ['unavailable', { healthByRuntime: { gamma: { state: 'unavailable', reason: 'crashed', message: 'exited' } } }],
  ['without desk accounts', { runtimes: [runtime({ id: 'gamma', name: 'Gamma', capabilities: { ...NO_CAPABILITIES } })] }],
  ['with an unanswered sibling', {
    runtimes: [ROSTER.runtimes[3], runtime({ id: 'gamma#2', name: 'Gamma', slot: { agent: 'gamma' } })],
    accountsByRuntime: { gamma: signedIn([], ['browser']) },
  }],
])('does not claim sign-out for a runtime %s', async (_state, over) => {
  await mountList({ accountsByRuntime: {}, ...over })
  expect(line('Gamma').textContent).not.toContain('Signed out')
})

it('reports a confirmed sign-out and retains an anonymous sign-in', async () => {
  await mountList({ accountsByRuntime: { ...ROSTER.accountsByRuntime, beta: signedIn([{ anonymous: true }], []) } })
  expect(line('Gamma').textContent).toContain('Signed out')
  expect(line('Beta').textContent).toContain('Signed in')
  await act(async () => line('Beta').click())
  expect(container.querySelector('[data-slot="row-title-chip"]')?.textContent).toContain('Signed in')
})

it('an unanswered row that is not the default carries no control at all', async () => {
  const accounts = { ...ROSTER.accountsByRuntime }
  delete (accounts as Record<string, unknown>).gamma
  await mountList({ accountsByRuntime: accounts })
  expect(line('Gamma').querySelector('[class*=rowCtl]')).toBeNull()
})

it("an agent's page says it has not answered yet, rather than that nobody is signed in", async () => {
  // Control: answered with no account is a real sign-out.
  await mountList()
  await act(async () => line('Gamma').click())
  expect(document.body.textContent).toContain('Signed out')
  act(() => root.unmount())
  root = createRoot(container)

  const accounts = { ...ROSTER.accountsByRuntime }
  delete (accounts as Record<string, unknown>).gamma
  await mountList({ accountsByRuntime: accounts })
  await act(async () => line('Gamma').click())
  expect(document.body.textContent).toContain('Not checked yet')
  expect(document.body.textContent).toContain('Its accounts show once it answers.')
  expect(document.body.textContent).not.toContain('Signed out')
  expect(document.body.textContent).not.toContain('has no credential here yet')
})

it("an extra account that has not answered is not \"waiting to be signed in\"", async () => {
  // Control: an extra slot that answered with no account is an abandoned sign-in.
  await mountList({ accountsByRuntime: { ...ROSTER.accountsByRuntime, 'alpha#2': signedIn([], ['browser']) } })
  await act(async () => line('Alpha').click())
  expect(document.body.textContent).toContain('Waiting to be signed in')
  act(() => root.unmount())
  root = createRoot(container)

  const accounts = { ...ROSTER.accountsByRuntime }
  delete (accounts as Record<string, unknown>)['alpha#2']
  await mountList({ accountsByRuntime: accounts })
  await act(async () => line('Alpha').click())
  expect(document.body.textContent).toContain('ada@example.com')
  expect(document.body.textContent).toContain('Not checked yet')
  // Its line is where its credential lives, the one fact that varies.
  expect(document.body.textContent).toContain('/tmp/alpha-2')
  expect(document.body.textContent).not.toContain('Waiting to be signed in')
  expect(container.querySelector('button[aria-label="Alpha actions · /tmp/alpha-2"]')).toBeTruthy()
})

it('an extra account that could not start says so on its page, as the list does (#1038)', async () => {
  const accounts = { ...ROSTER.accountsByRuntime }
  delete (accounts as Record<string, unknown>)['alpha#2']
  const titleOf = (desc: string): string | undefined =>
    [...document.body.querySelectorAll('[data-slot="row"]')]
      .find((row) => row.querySelector('[data-slot="row-desc"]')?.textContent === desc)
      ?.querySelector('[data-slot="row-title"]')?.textContent ?? undefined

  // Control: still starting, it has only not answered yet.
  await mountList({ accountsByRuntime: accounts })
  await act(async () => line('Alpha').click())
  expect(titleOf('/tmp/alpha-2')).toBe('Not checked yet')
  act(() => root.unmount())
  root = createRoot(container)

  await mountList({
    accountsByRuntime: accounts,
    healthByRuntime: { 'alpha#2': { state: 'unavailable', reason: 'crashed', message: 'It exited before it was ready.' } },
  })
  expect(grouped()['Needs you']).toContain('Alpha')
  await act(async () => line('Alpha').click())
  expect(titleOf('/tmp/alpha-2')).toBe('Not working')
})

it("an extra account that could not start is not one the page is waiting on (#1038)", async () => {
  const accounts = { ...ROSTER.accountsByRuntime, alpha: signedIn([], ['browser']) }
  delete (accounts as Record<string, unknown>)['alpha#2']
  await mountList({
    accountsByRuntime: accounts,
    healthByRuntime: { 'alpha#2': { state: 'unavailable', reason: 'crashed', message: 'It exited before it was ready.' } },
  })
  await act(async () => line('Alpha').click())
  // Nothing else is going to answer, so the claim is back.
  expect(document.body.textContent).toContain('Signed out. Sign in to start a session.')
  expect(document.body.textContent).not.toContain('not answered yet.')
})

it('removing an extra account that has not answered asks first — it may be signed in', async () => {
  const removed: string[] = []
  const accounts = { ...ROSTER.accountsByRuntime }
  delete (accounts as Record<string, unknown>)['alpha#2']
  await mountList({
    accountsByRuntime: accounts,
    store: { removeAccount: async (id: string) => void removed.push(id) },
  })
  await act(async () => line('Alpha').click())
  await act(async () => (container.querySelector('button[aria-label="Alpha actions · /tmp/alpha-2"]') as HTMLButtonElement).click())
  await act(async () => (document.body.querySelector('[role="menuitem"]') as HTMLElement).click())
  expect(removed).toEqual([])
  const confirm = [...document.body.querySelectorAll('button')].find((node) => node.textContent?.trim() === 'Remove account')
  expect(confirm).toBeTruthy()
  await act(async () => confirm!.click())
  expect(removed).toEqual(['alpha#2'])
  expect(document.body.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull()
})

it('keeping an unanswered extra account removes nothing, and its confirm names where its sign-in lives', async () => {
  const removed: string[] = []
  const accounts = { ...ROSTER.accountsByRuntime }
  delete (accounts as Record<string, unknown>)['alpha#2']
  await mountList({
    home: '/tmp',
    accountsByRuntime: accounts,
    store: { removeAccount: async (id: string) => void removed.push(id) },
  })
  await act(async () => line('Alpha').click())
  // The row's line is the credential home, shortened against the host's home.
  expect(document.body.textContent).toContain('~/alpha-2')
  expect(document.body.textContent).not.toContain('/tmp/alpha-2')
  await act(async () => (container.querySelector('button[aria-label="Alpha actions · ~/alpha-2"]') as HTMLButtonElement).click())
  await act(async () => (document.body.querySelector('[role="menuitem"]') as HTMLElement).click())
  expect(document.body.textContent).toContain('Its sign-in at ~/alpha-2 is forgotten')
  const keep = [...document.body.querySelectorAll('button')].find((node) => node.textContent?.trim() === 'Keep')
  await act(async () => keep!.click())
  expect(removed).toEqual([])
  expect(document.body.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull()
})

it("an agent's page claims no session would fail while another of its accounts is still answering", async () => {
  // Control: every account answered, none signed in — the claim is true.
  await mountList({
    accountsByRuntime: { ...ROSTER.accountsByRuntime, alpha: signedIn([], ['browser']), 'alpha#2': signedIn([], ['browser']) },
  })
  await act(async () => line('Alpha').click())
  expect(document.body.textContent).toContain('Signed out. Sign in to start a session.')
  act(() => root.unmount())
  root = createRoot(container)

  const accounts = { ...ROSTER.accountsByRuntime, alpha: signedIn([], ['browser']) }
  delete (accounts as Record<string, unknown>)['alpha#2']
  await mountList({ accountsByRuntime: accounts })
  await act(async () => line('Alpha').click())
  expect(document.body.textContent).toContain('Signed out')
  expect(document.body.textContent).toContain('Another account has not answered yet.')
  expect(document.body.textContent).not.toContain('Signed out. Sign in to start a session.')
  expect(button('Sign in')).toBeTruthy()
})

it("an agent nobody has asked yet is not called signed out or accountless", async () => {
  // #1759: before its first session an ACP agent has not said either way.
  const delta = runtime({ id: 'delta', name: 'Delta', capabilities: { ...NO_CAPABILITIES, account: true }, presentation: { name: 'Delta' } })
  await mountList({
    runtimes: [...ROSTER.runtimes, delta],
    accountsByRuntime: { ...ROSTER.accountsByRuntime, delta: { accounts: [], signInMethods: [], unchecked: true } },
  })
  // Only a session asks it, so it is listed where a session can be given to it.
  expect(grouped()['Ready']).toContain('Delta')
  await act(async () => line('Delta').click())
  expect(document.body.textContent).toContain('Not checked yet')
  expect(document.body.textContent).not.toContain('Signed out')
  expect(document.body.textContent).not.toContain('No account needed')
  expect(button('Sign in')).toBeUndefined()
})

it.each([
  ['browser', [{ id: 'login', label: 'Log in', flow: 'browser' }]],
  ['API key', [{ id: 'key', label: 'API key', flow: 'apiKey' }]],
  ['mixed external and browser', [{ id: 'external', label: 'Outside', flow: 'external' }, { id: 'login', label: 'Log in', flow: 'browser' }]],
])('offers unchecked %s sign-in without claiming a conversation is required', async (_label, methods) => {
  const delta = runtime({ id: 'delta', name: 'Delta', capabilities: NO_CAPABILITIES, presentation: { name: 'Delta' } })
  const onSignIn = vi.fn()
  await mountList({ runtimes: [...ROSTER.runtimes, delta], accountsByRuntime: { ...ROSTER.accountsByRuntime, delta: { accounts: [], signInMethods: methods, unchecked: true } } }, onSignIn)
  await act(async () => line('Delta').click())
  const action = button('Sign in')
  expect(action).toBeTruthy()
  expect(document.body.textContent).not.toContain('first conversation')
  await act(async () => action!.click())
  expect(onSignIn).toHaveBeenCalledWith('delta')
})

it('does not offer unchecked sign-in without a driveable method', async () => {
  const delta = runtime({ id: 'delta', name: 'Delta', capabilities: NO_CAPABILITIES, presentation: { name: 'Delta' } })
  await mountList({ runtimes: [...ROSTER.runtimes, delta], accountsByRuntime: { ...ROSTER.accountsByRuntime, delta: { accounts: [], signInMethods: [{ id: 'external', label: 'Outside', flow: 'external' }], unchecked: true } } })
  await act(async () => line('Delta').click())
  expect(button('Sign in')).toBeUndefined()
})

it("an unanswered agent's page says so only when nothing else answers for it", async () => {
  const unanswered = 'Its accounts show once it answers.'
  // An agent that needs no account has nothing to answer.
  const delta = runtime({ id: 'delta', name: 'Delta', capabilities: NO_CAPABILITIES, presentation: { name: 'Delta' } })
  await mountList({ runtimes: [...ROSTER.runtimes, delta] })
  await act(async () => line('Delta').click())
  expect(document.body.textContent).toContain('No account needed')
  expect(document.body.textContent).not.toContain(unanswered)
  act(() => root.unmount())
  root = createRoot(container)

  // A signed-in extra account is an answer: the page lists it.
  const accounts = { ...ROSTER.accountsByRuntime }
  delete (accounts as Record<string, unknown>).alpha
  await mountList({ accountsByRuntime: accounts })
  await act(async () => line('Alpha').click())
  expect(document.body.textContent).toContain('grace@example.com')
  expect(document.body.textContent).not.toContain(unanswered)
  act(() => root.unmount())
  root = createRoot(container)

  // So is a gateway account, which never signs in.
  const gateway = runtime({
    id: 'alpha#3',
    name: 'Alpha',
    presentation: { name: 'Alpha' },
    slot: { agent: 'alpha', home: '/tmp/alpha-3', removable: true, canAdd: true, gateway: { name: 'Acme gateway', endpoint: 'https://gw.acme.dev' } },
  })
  const bare = { ...ROSTER.accountsByRuntime }
  delete (bare as Record<string, unknown>).alpha
  delete (bare as Record<string, unknown>)['alpha#2']
  await mountList({ runtimes: [ROSTER.runtimes[0]!, gateway, ...ROSTER.runtimes.slice(2)], accountsByRuntime: bare })
  await act(async () => line('Alpha').click())
  expect(document.body.textContent).toContain('Acme gateway')
  expect(document.body.textContent).not.toContain(unanswered)
})

it("a line opens its agent's page, where the accounts under it are", async () => {
  await mountList()
  expect(document.body.textContent).not.toContain('grace@example.com')

  await act(async () => line('Alpha').click())
  const accounts = [...document.body.querySelectorAll('[data-slot="section-name"]')].find(
    (node) => node.textContent === 'Accounts',
  )
  expect(accounts).toBeTruthy()
  expect(document.body.textContent).toContain('ada@example.com')
  expect(document.body.textContent).toContain('grace@example.com')
  // The account's plan and which way its figure counts: automatic uses the
  // shortest reported account-wide window, so 70% remains in the 5-hour lane
  // while the longer weekly lane has 27% remaining.
  expect(document.body.textContent).toContain('Pro')
  expect(document.body.textContent).toContain('70% left')
  expect(document.body.textContent).not.toMatch(/\b27% left/)
  // Its ways to add another stand in the section's head.
  expect(button('Add account')).toBeTruthy()

  const back = container.querySelector<HTMLButtonElement>('button[aria-label="Back to Runtimes"]')
  expect(back).not.toBeNull()
  expect(container.querySelector('h1')?.textContent).toBe('Alpha')
  await act(async () => back?.click())
  expect(listed()).toEqual(['Gamma', 'Alpha', 'Beta'])
})

it('an agent that will not start shows its own words on its page, its lines kept, and the repair', async () => {
  const health = {
    state: 'unavailable',
    reason: 'unknown',
    message:
      'Delta refuses its own configuration:\nconfig is invalid: ~/.delta/x.json\n\u00d7 x.json:12 \u2014 Unrecognized key: "a"',
    remediation: '`delta doctor --fix` migrates the keys it knows.',
  }
  await mountList({
    runtimes: [
      ...ROSTER.runtimes,
      runtime({ id: 'delta', name: 'Delta', presentation: { name: 'Delta' } }),
    ],
    accountsByRuntime: { ...ROSTER.accountsByRuntime, delta: signedIn([], []) },
    healthByRuntime: { delta: health },
    store: { healthFor: async () => health },
  })

  // On the list it is named, not explained: the explanation is its page's.
  expect(grouped()['Needs you']).toContain('Delta')
  expect([...line('Delta').querySelectorAll('[class*=chip]')].map((node) => node.textContent)).toContain('Not working')
  await act(async () => line('Delta').click())

  // The agent's own output keeps its line breaks; a validator writes one
  // finding per line and a paragraph of them is what nobody read.
  const block = document.body.querySelector('pre')
  // It scrolls inside a window of 170px, and the window is a flush card that
  // keeps its corners.
  const window = block?.closest('[data-slot="card-viewport"]') as HTMLElement | null
  expect(window?.getAttribute('data-size')).toBe('lines')
  expect(window?.style.maxHeight).toBe('170px')
  expect(window?.closest('[data-slot="card"]')?.getAttribute('data-variant')).toBe('flush')
  expect(block?.textContent).toContain('\u00d7 x.json:12')
  expect(block?.textContent).toContain('config is invalid: ~/.delta/x.json')
  // Our sentence introduces the block rather than being buried inside it,
  // and its lead-in colon does not dangle.
  expect(block?.textContent).not.toContain('refuses its own configuration')
  expect(document.body.textContent).toContain('Delta refuses its own configuration')
  expect(document.body.textContent).not.toContain('configuration:')
  // The repair is a command, set as one — not backticks printed on screen.
  expect(document.body.textContent).not.toContain('`delta doctor --fix`')
  expect([...document.body.querySelectorAll('code')].map((node) => node.textContent)).toContain(
    'delta doctor --fix',
  )
  // Said once: the accounts card does not tell a dead agent's story again, nor
  // call it one that needs a credential.
  expect(document.body.textContent).not.toContain('has no credential here yet')
})

it('search finds an agent by the address of an account under it', async () => {
  await mountList()
  type('input[aria-label="Search runtimes or accounts"]', 'grace@')
  expect(listed()).toEqual(['Alpha'])
})

it('a search that finds nothing offers the way back', async () => {
  await mountList()
  type('input[aria-label="Search runtimes or accounts"]', 'nobody')

  expect(listed()).toEqual([])
  expect(document.body.textContent).toContain('No runtime matches')

  await act(async () => button('Clear search')?.click())
  expect(listed()).toEqual(['Gamma', 'Alpha', 'Beta'])
})

it('a pin on a copy that has gone says so, and names the copy that runs (#219)', async () => {
  const chosen = {
    path: '/opt/homebrew/bin/opencode',
    version: '1.18.29',
    channel: 'homebrew' as const,
    channelLabel: 'Homebrew',
    standing: 'chosen' as const,
    managed: false,
    updateCommand: 'brew upgrade opencode',
  }
  // A pin is still recorded, on a copy that is no longer on the machine.
  const install = { copies: [chosen], chosen, policy: 'pinned' as const, fallback: null, checkedAt: 0 }
  const info = runtime({
    id: 'opencode',
    name: 'OpenCode',
    presentation: { name: 'OpenCode' },
    origin: 'registry',
    capabilities: { ...NO_CAPABILITIES },
    install,
  })
  await mountList({
    runtimes: [info],
    accountsByRuntime: { opencode: signedIn([], []) },
    store: { installsFor: vi.fn(async () => install), useInstall: vi.fn(async () => install), updateAgent: vi.fn(async () => true) },
  })
  const open = [...document.body.querySelectorAll('button')].find((node) => node.querySelector('[data-slot="runtime-name"]')) as HTMLButtonElement
  await act(async () => open.click())
  expect(document.body.textContent).toContain('Running 1.18.29 · via Homebrew')
  expect(document.body.textContent).not.toContain('Pinned to')
  expect(document.body.textContent).toContain('The pinned copy is gone or too old')
  // The pin is recorded, so it can still be cleared.
  expect(document.body.textContent).toContain('Use newest')
})

/** One agent's own page, opened on one install — the Install section it draws. */
const openInstall = async (install: InstallInfo): Promise<void> => {
  await mountList({
    runtimes: [
      runtime({
        id: 'opencode',
        name: 'OpenCode',
        presentation: { name: 'OpenCode' },
        origin: 'registry',
        capabilities: { ...NO_CAPABILITIES },
        install,
      }),
    ],
    accountsByRuntime: { opencode: signedIn([], []) },
    store: { installsFor: vi.fn(async () => install), useInstall: vi.fn(async () => install), updateAgent: vi.fn(async () => true) },
  })
  const head = [...document.body.querySelectorAll('button')].find((node) => node.querySelector('[data-slot="runtime-name"]')) as
    | HTMLButtonElement
    | undefined
  if (head) await act(async () => head.click())
}

it('a pin recorded with nothing new enough left says no installed copy answers (#251)', async () => {
  // A pin is recorded on a copy that has gone, and the rule that picks again
  // picks nothing: every copy left is too old or never answered for its
  // version, so the host chose none at all (`judgeInstalls`).
  const tooOld = {
    path: '/opt/homebrew/bin/opencode',
    version: '1.0.0',
    channel: 'homebrew' as const,
    channelLabel: 'Homebrew',
    standing: 'too-old' as const,
    managed: false,
    updateCommand: 'brew upgrade opencode',
  }
  const unreadable = {
    path: '/Users/x/.npm-global/bin/opencode',
    version: null,
    channel: 'npm-global' as const,
    channelLabel: 'npm',
    standing: 'unreadable' as const,
    managed: false,
    updateCommand: null,
  }
  await openInstall({ copies: [tooOld, unreadable], chosen: null, policy: 'pinned', fallback: null, minVersion: '1.18.0', checkedAt: 0 })

  // The title line says none of them qualifies, and says it either way.
  expect(document.body.textContent).toContain('No installed copy qualifies, and there is no fallback')
  // The line under it used to promise the copy the line above it had denied.
  expect(document.body.textContent).toContain('so no installed copy answers')
  expect(document.body.textContent).not.toContain('the newest copy that is new enough answers until you pin another')
  // The pin is recorded, so it can still be cleared.
  expect(document.body.textContent).toContain('Use newest')
})

it('a pin that holds still reads as one — the control for #251', async () => {
  const pinned = {
    path: '/opt/homebrew/bin/opencode',
    version: '1.18.29',
    channel: 'homebrew' as const,
    channelLabel: 'Homebrew',
    standing: 'pinned' as const,
    managed: false,
    updateCommand: 'brew upgrade opencode',
  }
  await openInstall({ copies: [pinned], chosen: pinned, policy: 'pinned', fallback: null, checkedAt: 0 })
  expect(document.body.textContent).toContain('Pinned to 1.18.29 · via Homebrew')
  expect(document.body.textContent).toContain('A pinned copy answers even when a newer one is installed.')
})

/*
 * The same contradiction on the other half of the rule (#251, round 2).
 *
 * With no pin recorded the policy is `newest` whatever the scan found
 * (`service.ts`), and `judgeInstalls` still chooses nothing when no copy on
 * the machine is usable — so `chosen` is null under `policy: 'newest'` too.
 * The description promised "the newest copy that is new enough answers" in
 * every one of those states, directly under a title line saying none does.
 */
const TOO_OLD = {
  path: '/opt/homebrew/bin/opencode',
  version: '1.0.0',
  channel: 'homebrew' as const,
  channelLabel: 'Homebrew',
  standing: 'too-old' as const,
  managed: false,
  updateCommand: 'brew upgrade opencode',
}
const UNREADABLE = {
  path: '/Users/x/.npm-global/bin/opencode',
  version: null,
  channel: 'npm-global' as const,
  channelLabel: 'npm',
  standing: 'unreadable' as const,
  managed: false,
  updateCommand: null,
}
/** The promise that must not be made when no installed copy answers. */
const NEWEST_ANSWERS = 'The newest copy that is new enough answers'

it('no pin and nothing new enough says so, with no fallback to run (#251)', async () => {
  await openInstall({ copies: [TOO_OLD, UNREADABLE], chosen: null, policy: 'newest', fallback: null, minVersion: '1.18.0', checkedAt: 0 })
  expect(document.body.textContent).toContain('No installed copy qualifies, and there is no fallback')
  expect(document.body.textContent).toContain('No copy installed is new enough')
  expect(document.body.textContent).not.toContain(NEWEST_ANSWERS)
})

it('no pin and nothing new enough says so while the fallback runs (#251)', async () => {
  await openInstall({
    copies: [TOO_OLD, UNREADABLE],
    chosen: null,
    policy: 'newest',
    fallback: { command: 'npx -y opencode-ai@latest', version: null, managed: false },
    minVersion: '1.18.0',
    checkedAt: 0,
  })
  expect(document.body.textContent).toContain('no installed copy qualifies')
  expect(document.body.textContent).toContain('No copy installed is new enough')
  expect(document.body.textContent).not.toContain(NEWEST_ANSWERS)
})

it('a machine with no copy at all is told that, not that the newest answers (#251)', async () => {
  await openInstall({ copies: [], chosen: null, policy: 'newest', fallback: null, minVersion: '1.18.0', checkedAt: 0 })
  expect(document.body.textContent).toContain('Not installed')
  expect(document.body.textContent).toContain('No copy is installed')
  expect(document.body.textContent).not.toContain(NEWEST_ANSWERS)
})

it('a copy that does qualify still reads as the newest answering — the control for #251', async () => {
  const chosen = {
    path: '/opt/homebrew/bin/opencode',
    version: '1.19.0',
    channel: 'homebrew' as const,
    channelLabel: 'Homebrew',
    standing: 'chosen' as const,
    managed: false,
    updateCommand: 'brew upgrade opencode',
  }
  await openInstall({ copies: [chosen, TOO_OLD], chosen, policy: 'newest', fallback: null, minVersion: '1.18.0', checkedAt: 0 })
  expect(document.body.textContent).toContain('Running 1.19.0 · via Homebrew')
  expect(document.body.textContent).toContain(
    'The newest copy that is new enough answers; a copy installed or updated later is picked up on the next check.',
  )
})

it("an agent's own page shows every copy on the machine, and offers the two verbs", async () => {
  const install = {
    copies: [
      {
        path: '/opt/homebrew/bin/opencode',
        version: '1.18.29',
        channel: 'homebrew' as const,
        channelLabel: 'Homebrew',
        standing: 'chosen' as const,
        managed: false,
        updateCommand: 'brew upgrade opencode',
      },
      {
        path: '/Users/x/.npm-global/bin/opencode',
        version: '1.18.20',
        channel: 'npm-global' as const,
        channelLabel: 'npm',
        standing: 'older' as const,
        managed: false,
        updateCommand: 'npm install -g opencode-ai@latest',
      },
    ],
    policy: 'newest' as const,
    fallback: { command: '/tmp/state/acp-agents/opencode/1.18.20/opencode', version: '1.18.20', managed: true },
    registryUpdate: { version: '1.18.30' },
    home: { path: '~/.local/share/opencode', env: 'XDG_DATA_HOME' },
    signIn: { terminal: 'opencode auth login', note: 'Providers are added one at a time.' },
    installCommand: 'brew install opencode',
    checkedAt: 0,
  }
  const info = runtime({
    id: 'opencode',
    name: 'OpenCode',
    presentation: { name: 'OpenCode' },
    origin: 'registry',
    capabilities: { ...NO_CAPABILITIES },
    install: { ...install, chosen: install.copies[0] },
  })
  const installsFor = vi.fn(async () => info.install)
  const useInstall = vi.fn(async () => info.install)
  const updateAgent = vi.fn(async () => true)
  await mountList({
    runtimes: [info],
    accountsByRuntime: { opencode: signedIn([], []) },
    store: { installsFor, useInstall, updateAgent },
  })

  // The agent's line opens its own page.
  await act(async () => line('OpenCode').click())

  expect(installsFor).toHaveBeenCalledWith('opencode')
  // Every copy, its road, and why each stands where it does.
  expect(document.body.textContent).toContain('Running 1.18.29 · via Homebrew (1 other copy found)')
  expect(document.body.textContent).toContain('/opt/homebrew/bin/opencode')
  expect(document.body.textContent).toContain('1.18.20 · via npm')
  // An outranked copy says what to do about it; the one in use says where it
  // is, which is the fact you check against your own terminal.
  expect(document.body.textContent).toContain('npm install -g opencode-ai@latest')
  expect([...document.body.querySelectorAll('[class*=chip]')].map((node) => node.textContent)).toEqual(
    expect.arrayContaining(['In use', 'Older']),
  )
  // The desk updates what it downloaded, and names the command for the rest.
  // The desk updates the build it downloaded, from the fallback's own row.
  expect(document.body.textContent).toContain('Update to 1.18.30')
  // Where it keeps its own world, and how it is signed into.
  expect(document.body.textContent).toContain('~/.local/share/opencode')
  // The default home is not said to be moved; the variable that could move it is on hover (#2419).
  expect(document.body.textContent).not.toContain('moved by')
  expect(document.body.querySelector('[title="Set XDG_DATA_HOME to move it"]')?.textContent).toBe('~/.local/share/opencode')
  expect(document.body.textContent).toContain('opencode auth login')

  // Every copy that could answer offers the pin: the one in use, to freeze
  // today's winner, and the one outranked, to override the rule.
  const pins = [...document.body.querySelectorAll('button')].filter((node) => node.textContent === 'Pin')
  expect(pins).toHaveLength(2)
  await act(async () => (pins[1] as HTMLButtonElement).click())
  expect(useInstall).toHaveBeenCalledWith('opencode', '/Users/x/.npm-global/bin/opencode')

  const update = [...document.body.querySelectorAll('button')].find((node) =>
    node.textContent?.includes('Update to'),
  )
  await act(async () => (update as HTMLButtonElement).click())
  expect(updateAgent).toHaveBeenCalledWith('opencode')
})

it('a search hit on a second account is marked on its own line', async () => {
  await mountList()
  type('input[aria-label="Search runtimes or accounts"]', 'grace@')
  // Each account has its own line now, so the hit is marked where it stands.
  expect(line('Alpha').querySelector('[data-slot="desc-line-name"] [data-ink="primary"]')?.textContent).toBe('grace')
})

it('a key-only agent hands its Sign in to the page that has a field, and a pending one waits', async () => {
  const onSignIn = vi.fn()
  const signInAgent = vi.fn(async () => {})
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    activeRuntime: 'gamma',
    ...ROSTER,
    accountsByRuntime: { ...ROSTER.accountsByRuntime, beta: signedIn([], ['apiKey']) },
    logins: { gamma: { method: 'm0', start: { type: 'browser', loginId: 'l1' }, outcome: { type: 'pending' } } },
  } as unknown as AppSnapshot
  const store = {
    transport: { request: vi.fn(async () => null) },
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    lead: noLead,
    loadAccounts: async () => {},
    signInAgent,
  } as unknown as AppStore
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <RuntimesSection onSignIn={onSignIn} />
      </StoreProvider>,
    )
  })
  const action = (name: string) =>
    line(name).closest('[data-slot="row-folding"]')?.querySelector('[data-slot="row-action"] button') as HTMLButtonElement
  await act(async () => action('Beta').click())
  expect(onSignIn).toHaveBeenCalledWith('beta')
  expect(signInAgent).not.toHaveBeenCalled()
  // Gamma is the default and signed out: its Default chip and its Sign in,
  // never a third chip saying what the button says.
  const chips = new Set([...line('Gamma').querySelectorAll('[class*=chip]')].map((node) => node.textContent))
  expect([...chips]).toEqual(['Default'])
  expect(action('Gamma').textContent).toContain('Waiting')
  expect(action('Gamma').disabled).toBe(true)
})

it('back from an account lands on its agent, and a second account\u2019s page lists the agent\u2019s own accounts', async () => {
  await mountList({ store: { limitsFor: async () => null, setAccountPrefs: () => {} } })
  await act(async () => line('Alpha').click())
  const account = [...document.body.querySelectorAll('button')].find((node) =>
    node.textContent?.includes('grace@example.com'),
  ) as HTMLButtonElement
  await act(async () => account.click())
  await act(async () => button('Alpha')?.click())
  // Its agent's page, not the list: the accounts section is there.
  expect(
    [...document.body.querySelectorAll('[data-slot="section-name"]')].some((node) => node.textContent === 'Accounts'),
  ).toBe(true)
  expect(listed()).toEqual([])
})

it('opened on a second account\u2019s runtime, the page answers for the agent', async () => {
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    activeRuntime: 'alpha',
    ...ROSTER,
  } as unknown as AppSnapshot
  const store = {
    transport: { request: vi.fn(async () => null) },
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    lead: noLead,
    loadAccounts: async () => {},
    installsFor: async () => null,
    healthFor: async () => null,
    newSessionDefaultsFor: async () => ({}),
    optionsFor: async () => [],
    listModels: async () => [],
    loadCarryOnPolicy: async () => ({ onLimit: 'ask', otherAgents: true }),
    readCarryOnRules: async () => true,
  } as unknown as AppStore
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <RuntimesSection onSignIn={() => {}} focus="alpha#2" />
      </StoreProvider>,
    )
  })
  // Both accounts, the agent's own one marked Default, and no "never
  // finished" slot invented out of the agent's own runtime.
  expect(document.body.textContent).toContain('ada@example.com')
  expect(document.body.textContent).toContain('grace@example.com')
  expect(document.body.textContent).not.toContain('Waiting to be signed in')
  const ada = [...document.body.querySelectorAll('button')].find((node) => node.textContent?.includes('ada'))
  expect(ada?.textContent).toContain('Default')
})

it('template records draw one face, a quiet Added word, and an outline Add action', async () => {
  await mount()
  const records = container.querySelectorAll('[data-kind="record"]')
  expect(records.length).toBeGreaterThanOrEqual(3)
  expect(records[0]?.querySelector('[data-slot="row-face"]')).not.toBeNull()
  expect(records[0]?.querySelector('[data-slot="row-mark"]')).toBeNull()
  expect(button('Add')?.getAttribute('data-variant')).toBe('outline')
  const added = [...container.querySelectorAll('[data-kind="record"] span')].find(node => node.textContent === 'Added' && node.children.length === 0)
  expect(added).toBeDefined()
})

it('runtime records keep Default on the name line and Sign in as an outline action', async () => {
  await mountList({ activeRuntime: 'gamma' })
  const row = line('Gamma')
  expect(row.getAttribute('data-kind')).toBe('record')
  expect(row.querySelector('[data-slot="row-title"] [data-slot="chip"]')?.textContent).toBe('Default')
  expect(row.querySelector('[data-slot="chip"]')?.getAttribute('data-tone')).toBe('neutral')
  expect(row.querySelector('[data-role="subject"]')).toBeNull()
  const action = row.closest('[data-slot="row-folding"]')?.querySelector('[data-slot="row-action"] button')
  expect(action?.getAttribute('data-variant')).toBe('outline')
})


it('accounts, gateways and unanswered slots share one unwrapped face slot', async () => {
  const gateway = runtime({
    id: 'alpha#3', name: 'Alpha',
    slot: { agent: 'alpha', home: '~/accounts/gateway', removable: true, canAdd: true, gateway: { name: 'Acme gateway', endpoint: 'https://gw.acme.dev' } },
  })
  const accounts = { ...ROSTER.accountsByRuntime }
  delete (accounts as Record<string, unknown>)['alpha#2']
  await mountList({ runtimes: [...ROSTER.runtimes, gateway], accountsByRuntime: accounts })
  const alpha = [...container.querySelectorAll<HTMLElement>('[data-slot="agent-row"]')].find(row => row.querySelector('[data-slot="row-title"]')?.textContent?.startsWith('Alpha'))!
  await act(async () => alpha.click())
  // The account rows; the Dashboard's cards under Usage are a section of their own.
  const records = [...container.querySelectorAll('[data-kind="record"]')].filter(row => !row.closest('[aria-label="Usage by account"]'))
  expect(records).toHaveLength(3)
  for (const row of records) {
    expect(row.querySelectorAll('[data-slot="row-face"]')).toHaveLength(1)
    expect(row.querySelector('[data-slot="row-mark"]')).toBeNull()
    expect(row.querySelector('[data-slot="icon-tile"] [data-slot="icon-tile"]')).toBeNull()
  }
  expect(records[0]?.querySelector('[data-slot="row-face"] [data-shape="round"]')).not.toBeNull()
  expect(records.find(row => row.textContent?.includes('Acme gateway'))?.querySelector('[data-slot="row-face"] [data-shape="face"]')).not.toBeNull()
  expect(records.find(row => row.textContent?.includes('Not checked yet'))?.querySelector('[data-slot="row-face"] [data-shape="face"]')).not.toBeNull()
})

it('removes a gateway immediately and labels the menu action Remove', async () => {
  const removeAccount = vi.fn(async () => {})
  const gateway = runtime({ id: 'alpha#3', name: 'Alpha', slot: { agent: 'alpha', home: '/tmp/alpha-3', removable: true, gateway: { name: 'Acme gateway', endpoint: 'https://gw.acme.dev' } } })
  await mountList({ runtimes: [...ROSTER.runtimes, gateway], store: { removeAccount } })
  await act(async () => line('Alpha').click())
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-label^="Acme gateway actions"]')!
  await act(async () => trigger.click())
  // It sits in the account order too, so its menu leads with the moves.
  const items = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  expect(items.map((entry) => entry.textContent)).toEqual(['Move up', 'Move down', 'Remove'])
  const item = items[2]!
  await act(async () => item.click())
  expect(removeAccount).toHaveBeenCalledWith('alpha#3')
  expect(document.body.querySelector('[role="alertdialog"]')).toBeNull()
})

it('removes an empty account slot immediately and labels the menu action Remove', async () => {
  const removeAccount = vi.fn(async () => {})
  await mountList({ accountsByRuntime: { ...ROSTER.accountsByRuntime, 'alpha#2': signedIn([], ['browser']) }, store: { removeAccount } })
  await act(async () => line('Alpha').click())
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-label^="Alpha actions"]')!
  await act(async () => trigger.click())
  const item = document.body.querySelector<HTMLElement>('[role="menuitem"]')!
  expect(item.textContent).toBe('Remove')
  await act(async () => item.click())
  expect(removeAccount).toHaveBeenCalledWith('alpha#2')
  expect(document.body.querySelector('[role="alertdialog"]')).toBeNull()
})

it('an unverified retained account asks before forgetting and explains credentials may remain', async () => {
  const removeAccount = vi.fn(async () => {})
  const extra = runtime({ id: 'alpha#2', name: 'Alpha', slot: { agent: 'alpha', home: '/tmp/alpha-2', removable: true, forgetUnknown: true } })
  await mountList({ runtimes: ROSTER.runtimes.map(entry => entry.id === extra.id ? extra : entry), accountsByRuntime: { ...ROSTER.accountsByRuntime, 'alpha#2': { accounts: [], signInMethods: [], unchecked: true } }, store: { removeAccount } })
  await act(async () => line('Alpha').click())
  expect(container.textContent).not.toContain('sign-in never finished')
  expect(container.textContent).not.toContain('Waiting to be signed in')
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-label^="Alpha actions"]')!
  await act(async () => trigger.click())
  await act(async () => document.body.querySelector<HTMLElement>('[role="menuitem"]')!.click())
  expect(removeAccount).not.toHaveBeenCalled()
  expect(document.body.querySelector('[role="alertdialog"]')?.textContent).toContain('credentials may remain')
  const confirm = [...document.body.querySelectorAll('button')].find(node => node.textContent?.trim() === 'Remove account')!
  await act(async () => confirm.click())
  expect(removeAccount).toHaveBeenCalledWith('alpha#2')
})

it('offers the exact unverified extra slot its declared sign-in without opening a browser', async () => {
  const onSignIn = vi.fn()
  const signInAgent = vi.fn()
  const extra = runtime({ id: 'alpha#2', name: 'Alpha', slot: { agent: 'alpha', home: '/tmp/alpha-2', removable: true, forgetUnknown: true } })
  await mountList({ runtimes: ROSTER.runtimes.map(entry => entry.id === extra.id ? extra : entry), accountsByRuntime: { ...ROSTER.accountsByRuntime, 'alpha#2': { ...signedIn([], ['browser']), unchecked: true } }, store: { signInAgent } }, onSignIn)
  await act(async () => line('Alpha').click())
  const pending = [...container.querySelectorAll('[data-kind="record"]')].find(row => row.textContent?.includes('/tmp/alpha-2'))!
  const signIn = [...pending.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Sign in')!
  expect(signIn).toBeTruthy()
  await act(async () => signIn.click())
  expect(onSignIn).toHaveBeenCalledWith('alpha#2')
  expect(signInAgent).not.toHaveBeenCalled()
})

it('offers an explicit check for a retained slot that has never reported methods', async () => {
  const checkAccount = vi.fn(async () => {})
  const extra = runtime({ id: 'alpha#2', name: 'Alpha', slot: { agent: 'alpha', home: '/tmp/alpha-2', removable: true, forgetUnknown: true } })
  const accounts = { ...ROSTER.accountsByRuntime }
  delete (accounts as Record<string, unknown>)['alpha#2']
  await mountList({ runtimes: ROSTER.runtimes.map(entry => entry.id === extra.id ? extra : entry), accountsByRuntime: accounts, store: { checkAccount } })
  await act(async () => line('Alpha').click())
  expect(checkAccount).not.toHaveBeenCalled()
  const pending = [...container.querySelectorAll('[data-kind="record"]')].find(row => row.textContent?.includes('/tmp/alpha-2'))!
  const check = [...pending.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Check account')!
  expect(check).toBeTruthy()
  await act(async () => check.click())
  expect(checkAccount).toHaveBeenCalledWith('alpha#2')
})

it('the signed-in account page labels Remove with an ellipsis and asks before removing', async () => {
  const removeAccount = vi.fn(async () => {})
  await mountList({ store: { removeAccount, limitsFor: async () => null } })
  await act(async () => line('Alpha').click())
  const account = [...container.querySelectorAll('button')].find(node => node.textContent?.includes('grace@example.com'))!
  await act(async () => account.click())
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-label^="grace actions"]')!
  await act(async () => trigger.click())
  const item = document.body.querySelector<HTMLElement>('[role="menuitem"]')!
  expect(item.textContent).toBe('Remove…')
  await act(async () => item.click())
  expect(removeAccount).not.toHaveBeenCalled()
  const confirm = [...document.body.querySelectorAll('button')].find(node => node.textContent?.trim() === 'Remove account')!
  await act(async () => confirm.click())
  expect(removeAccount).toHaveBeenCalledWith('alpha#2')
})

it('a signed-in removable account warns that credentials may remain', async () => {
  const removeAccount = vi.fn(async () => {})
  const extra = runtime({ id: 'alpha#2', name: 'Alpha', slot: { agent: 'alpha', home: '/tmp/alpha-2', removable: true, forgetUnknown: true } })
  await mountList({ runtimes: ROSTER.runtimes.map(entry => entry.id === extra.id ? extra : entry), store: { removeAccount, limitsFor: async () => null } })
  await act(async () => line('Alpha').click())
  const account = [...container.querySelectorAll('button')].find(node => node.textContent?.includes('grace@example.com'))!
  await act(async () => account.click())
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label^="grace actions"]')!.click())
  await act(async () => document.body.querySelector<HTMLElement>('[role="menuitem"]')!.click())
  expect(document.body.querySelector('[role="alertdialog"]')?.textContent).toContain('credentials may remain')
  expect(removeAccount).not.toHaveBeenCalled()
})

it('says that an account with its own conversations takes them with it', async () => {
  const extra = runtime({ id: 'alpha#2', name: 'Alpha', slot: { agent: 'alpha', home: '/tmp/alpha-2', removable: true, ownSessions: true } })
  await mountList({ runtimes: ROSTER.runtimes.map(entry => entry.id === extra.id ? extra : entry), store: { limitsFor: async () => null } })
  await act(async () => line('Alpha').click())
  const account = [...container.querySelectorAll('button')].find(node => node.textContent?.includes('grace@example.com'))!
  await act(async () => account.click())
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label^="grace actions"]')!.click())
  await act(async () => document.body.querySelector<HTMLElement>('[role="menuitem"]')!.click())
  const question = document.body.querySelector('[role="alertdialog"]')?.textContent
  expect(question).toContain('Its conversations are its own and go with it.')
  expect(question).not.toContain('stay with the runtime')
})

it('unanswered extra account menus name the credential homes that distinguish them', async () => {
  const accounts = { ...ROSTER.accountsByRuntime }
  delete (accounts as Record<string, unknown>)['alpha#2']
  const extra = runtime({ id: 'alpha#3', name: 'Alpha', slot: { agent: 'alpha', home: '/tmp/alpha-3', removable: true } })
  await mountList({ runtimes: [...ROSTER.runtimes, extra], accountsByRuntime: accounts })
  await act(async () => line('Alpha').click())
  const names = [...container.querySelectorAll('button[aria-label^="Alpha actions"]')].map(node => node.getAttribute('aria-label'))
  expect(names).toEqual(['Alpha actions · /tmp/alpha-2', 'Alpha actions · /tmp/alpha-3'])
})

it('a runtime page keeps its presentation mark in the first body row', async () => {
  await mountList()
  await act(async () => line('Alpha').click())
  expect(container.querySelector('[data-topbar-title]')).toBeNull()
  // The mark is the first row's face now, beside the name and its build,
  // rather than a second mark in the toolbar beside Back.
  const head = container.querySelector('[data-slot="rows"] [data-slot="row-title"]')
  expect(head?.querySelector('[data-slot="runtime-name"]')?.textContent).toBe('Alpha')
  expect(head?.closest('[data-slot="rows"]')?.querySelector('[data-slot="row-face"]')).not.toBeNull()
  expect(container.querySelector('[data-slot="toolbar"] svg[width="16"]')).toBeNull()
  expect(container.querySelector('[data-topbar-mark]')).toBeNull()
})

it.each(['template','registry'] as const)('a submitted %s add finishes without catalogue reads after hiding its owner',async(kind)=>{
  let resolve!:(value:string|null)=>void
  const pending=new Promise<string|null>(yes=>{resolve=yes})
  const {store,agentCatalog,acpRegistry,addAgent}=await mount(CATALOG,REGISTRY,()=>pending)
  const render=(active:boolean)=>act(async()=>root.render(<StoreProvider store={store}><SettingsTestScope active={active}><ControlledAddAgents onBack={()=>{}} onDone={()=>{}}/></SettingsTestScope></StoreProvider>))
  await render(true);const beforeCatalog=agentCatalog.mock.calls.length,beforeRegistry=acpRegistry.mock.calls.length
  if(kind==='template')act(()=>button('Add')!.click())
  else { act(()=>button('Browse more…')!.click()); act(()=>button('Download')!.click()) }
  await render(false);await act(async()=>resolve('synthetic-added'))
  expect(addAgent).toHaveBeenCalledTimes(1);expect(agentCatalog).toHaveBeenCalledTimes(beforeCatalog);expect(acpRegistry).toHaveBeenCalledTimes(beforeRegistry)
})
it('a submitted custom add finishes after dialog unmount without revisiting its old route',async()=>{
  let resolve!:(value:string|null)=>void
  const pending=new Promise<string|null>(yes=>{resolve=yes}),onDone=vi.fn()
  const {store,addAgent}=await mount(CATALOG,[],()=>pending)
  await act(async()=>root.render(<StoreProvider store={store}><AddAgents onBack={()=>{}} onDone={onDone}/></StoreProvider>))
  act(()=>button('Set up…')!.click());type(byLabel('Name'),'Synthetic Agent');type(byLabel('Command'),'synthetic-agent')
  act(()=>button('Add runtime')!.click());act(()=>root.render(<div>Work</div>));await act(async()=>resolve('synthetic-added'))
  expect(addAgent).toHaveBeenCalledTimes(1);expect(onDone).not.toHaveBeenCalled();expect(container.textContent).toBe('Work')
})

it('an approved option write after unmount does not read options again',async()=>{
  let resolve!:(value:boolean)=>void
  const pending=new Promise<boolean>(yes=>{resolve=yes}),optionsFor=vi.fn(async()=>[{id:'bounded',type:'boolean',label:'Bounded',currentValue:false}]),setOptionFor=vi.fn(()=>pending)
  await mountList({store:{optionsFor,setOptionFor}});await act(async()=>line('Alpha').click())
  act(()=>[...container.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find(node=>node.closest('[data-slot="row"]')?.textContent?.includes('Bounded'))!.click())
  act(()=>root.render(<div>Work</div>));await act(async()=>resolve(true))
  expect(setOptionFor).toHaveBeenCalledTimes(1);expect(optionsFor).toHaveBeenCalledTimes(1)
})

it('an approved runtime update after unmount does not read installs again',async()=>{
  let resolve!:(value:boolean)=>void
  const pending=new Promise<boolean>(yes=>{resolve=yes})
  const copy={path:'/synthetic/agent',version:'1',channel:'managed' as const,channelLabel:'Managed',standing:'chosen' as const,managed:true}
  const install={copies:[copy],chosen:copy,policy:'newest' as const,fallback:{command:copy.path,version:'1',managed:true},registryUpdate:{version:'2'},checkedAt:0}
  const info=runtime({id:'synthetic',name:'Synthetic',presentation:{name:'Synthetic'},origin:'registry',install})
  const installsFor=vi.fn(async()=>install),updateAgent=vi.fn(()=>pending)
  await mountList({runtimes:[info],accountsByRuntime:{synthetic:signedIn([],[])},store:{installsFor,updateAgent}})
  await act(async()=>line('Synthetic').click());act(()=>button('Update to 2')!.click())
  act(()=>root.render(<div>Work</div>));await act(async()=>resolve(true))
  expect(updateAgent).toHaveBeenCalledTimes(1);expect(installsFor).toHaveBeenCalledTimes(1)
})
it.each(['apiKey','browser'] as const)('a deferred %s account add keeps its approved mutation and suppresses obsolete sign-in UI',async(flow)=>{
  let resolve!:(value:string|null)=>void
  const pending=new Promise<string|null>(yes=>{resolve=yes}),onSignIn=vi.fn(),signInAgent=vi.fn(async()=>{})
  const info=runtime({id:'synthetic',name:'Synthetic',presentation:{name:'Synthetic'},slot:{agent:'synthetic',canAdd:true}})
  const snapshot={...emptySnapshot(),status:'open',activeRuntime:'synthetic',runtimes:[info],accountsByRuntime:{synthetic:signedIn([{email:'dev@example.com'}], [flow])}} as unknown as AppSnapshot
  const store={subscribe:()=>()=>{},getSnapshot:()=>snapshot,lead:noLead,transport:{request:vi.fn(async()=>null)},loadAccounts:async()=>{},healthFor:async()=>null,installsFor:async()=>null,optionsFor:async()=>[],newSessionDefaultsFor:async()=>({}),listModels:async()=>[],loadCarryOnPolicy:async()=>({onLimit:'ask',otherAgents:true}),readCarryOnRules:async()=>true,readPlan:async()=>({entry:null,suggestion:null,refusal:null}),addAccount:vi.fn(()=>pending),signInAgent} as unknown as AppStore
  await act(async()=>root.render(<StoreProvider store={store}><RuntimesSection onSignIn={onSignIn}/></StoreProvider>));await act(async()=>line('Synthetic').click())
  act(()=>button('Add account')!.click());act(()=>root.render(<div>Work</div>));await act(async()=>resolve('synthetic-extra'))
  expect(store.addAccount).toHaveBeenCalledTimes(1);expect(onSignIn).not.toHaveBeenCalled()
  if(flow==='browser')expect(signInAgent).toHaveBeenCalledWith('synthetic-extra');else expect(signInAgent).not.toHaveBeenCalled()
})

it('a successful current custom add visits its owner once',async()=>{
  const {store}=await mount(),onDone=vi.fn()
  await act(async()=>root.render(<StoreProvider store={store}><AddAgents onBack={()=>{}} onDone={onDone}/></StoreProvider>))
  act(()=>button('Set up…')!.click());type(byLabel('Name'),'Synthetic Agent');type(byLabel('Command'),'synthetic-agent')
  await act(async()=>button('Add runtime')!.click());expect(onDone).toHaveBeenCalledTimes(1)
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})


it('keeps Add a runtime reachable in a populated Settings body with a quiet bar', async () => {
  const store = frameDestinationStore(previewStore())
  store.openDestination({ kind: 'settings', route: { kind: 'section', section: 'runtimes', focus: null } })
  store.agentCatalog = async () => []
  store.acpRegistry = async () => ({ agents: [], fetchedAt: 1 })
  await act(async () => root.render(<StoreProvider store={store}><RuntimesSection onSignIn={() => {}} /></StoreProvider>))
  expect(container.querySelector('[data-topbar-title]')).toBeNull()
  const add = button('Add a runtime')
  expect(add, 'a populated runtime list still has its entry action outside the quiet bar').toBeDefined()
  expect(add!.closest('[data-slot="top-bar"]')).toBeNull()
  await act(async () => add!.click())
  expect(container.textContent).toContain('Browse more…')
  expect(container.textContent).not.toContain('From the ACP registry')
})


const mountNamingAccount = async (asksName = true, ownSessions = true) => {
  const info = runtime({ id: 'named-agent', name: 'Agent', presentation: { name: 'Agent' },
    slot: { agent: 'named-agent', home: '/tmp/synthetic-account', removable: false, canAdd: true,
      ...(asksName ? { asksName: true } : {}), ...(ownSessions ? { ownSessions: true } : {}) } })
  const request = vi.fn(async () => ({ runtime: 'new-account' }))
  const signInAgent = vi.fn(async () => {})
  await mountList({ runtimes: [info], activeRuntime: info.id,
    accountsByRuntime: { [info.id]: signedIn([{ label: 'dev@example.com' }], ['browser']) },
    store: { addAccount: AppStore.prototype.addAccount, signInAgent, transport: { request } } })
  await act(async () => line('Agent').click())
  request.mockClear() // Opening the page warms the runtime; only the Add is under test.
  return { request, signInAgent }
}

it('asks for an account name before Settings adds anything', async () => {
  const { request } = await mountNamingAccount()
  await act(async () => button('Add account')!.click())
  expect(request).not.toHaveBeenCalled()
  const dialog = document.body.querySelector('[role="dialog"][aria-label="Name this account"]')
  expect(dialog).not.toBeNull()
  expect(dialog?.querySelector('input')?.placeholder).toBe('Agent 2')
  expect(dialog?.querySelector('input')?.maxLength).toBe(80)
})

it.each(['Work', ''])('Settings sends name %j only when nonempty, then signs in', async (name) => {
  const { request, signInAgent } = await mountNamingAccount()
  await act(async () => button('Add account')!.click())
  expect(document.body.querySelector('[aria-label="Name this account"]')).not.toBeNull()
  type(byLabel('Name'), name)
  const add = [...document.body.querySelectorAll('button')].find(node => node.textContent?.trim() === 'Add')!
  await act(async () => add.click())
  expect(request).toHaveBeenCalledWith('runtime/account/add', { runtime: 'named-agent', ...(name ? { name } : {}) })
  expect(request).toHaveBeenCalledTimes(1)
  expect(signInAgent).toHaveBeenCalledWith('new-account')
})

it.each(['Cancel', 'Escape'])('Settings %s adds nothing', async (action) => {
  const { request } = await mountNamingAccount()
  await act(async () => button('Add account')!.click())
  expect(document.body.querySelector('[aria-label="Name this account"]')).not.toBeNull()
  if (action === 'Cancel') await act(async () => button('Cancel')!.click())
  else await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  expect(document.body.querySelector('[aria-label="Name this account"]')).toBeNull()
  expect(request).not.toHaveBeenCalled()
})

it('Settings adds straight away without asksName and keeps the shared sessions title', async () => {
  const { request } = await mountNamingAccount(false, false)
  expect(button('Add account')!.title).toContain('Its sessions stay shared with this one.')
  await act(async () => button('Add account')!.click())
  expect(request).toHaveBeenCalledWith('runtime/account/add', { runtime: 'named-agent' })
  expect(document.body.querySelector('[aria-label="Name this account"]')).toBeNull()
})

it('Settings describes an account with ownSessions as owning its folder and conversations', async () => {
  await mountNamingAccount()
  expect(button('Add account')!.title).toBe('A new Agent account gets a folder of its own, with its own conversations.')
})


it.each([false, true])('offers a gateway only when its slot declares gateways (%s)', async (gateways) => {
  const info = runtime({ id: 'gateway-agent', name: 'Agent',
    slot: { agent: 'gateway-agent', home: null, removable: false, canAdd: true,
      ...(gateways ? { gateways: true } : {}) } })
  await mountList({ runtimes: [info], activeRuntime: info.id,
    accountsByRuntime: { [info.id]: signedIn([{ label: 'dev@example.com' }], ['browser']) } })
  await act(async () => line('Agent').click())
  expect(Boolean(button('Add gateway account'))).toBe(gateways)
  expect(button('Add account')).toBeDefined()
})

it('a gateway keeps its place in the order and moves like any account', async () => {
  const setAccountPool = vi.fn()
  const gateway = runtime({
    id: 'alpha#3',
    name: 'Alpha',
    presentation: { name: 'Alpha' },
    slot: { agent: 'alpha', home: '/tmp/alpha-3', removable: true, canAdd: true, gateway: { name: 'Acme gateway', endpoint: 'https://gw.acme.dev' } },
  })
  const accounts = { ...ROSTER.accountsByRuntime }
  delete (accounts as Record<string, unknown>)['alpha#2']
  await mountList({
    runtimes: [ROSTER.runtimes[0]!, gateway, ...ROSTER.runtimes.slice(2)],
    accountsByRuntime: accounts,
    accountPools: { alpha: { order: ['alpha#3', 'alpha'] } },
    store: { setAccountPool, limitsFor: async () => null },
  })
  // The agent's summary on the list keeps the same order.
  const summary = [...line('Alpha').querySelectorAll('[data-slot="desc-line-name"]')].map((node) => node.textContent)
  expect(summary.slice(0, 2)).toEqual(['Acme gateway', 'ada'])
  await act(async () => line('Alpha').click())
  const titles = [...container.querySelectorAll('[data-kind="record"] [data-slot="row-title"]')].map((node) => node.textContent ?? '')
  expect(titles.slice(0, 2).map((title) => title.replace(/Gateway|Default/g, ''))).toEqual(['Acme gateway', 'ada'])

  // The account under the gateway moves up past it, as drawn.
  const menu = container.querySelector<HTMLButtonElement>('[aria-label="ada actions"]')!
  await act(async () => menu.click())
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  expect(items.map((item) => item.textContent)).toEqual(['Move up', 'Move down'])
  await act(async () => items[0]!.click())
  expect(setAccountPool).toHaveBeenCalledWith('alpha', { order: ['alpha', 'alpha#3'] })
})

it('an agent with two accounts keeps them in an order, with a rule for running out', async () => {
  const setAccountPool = vi.fn()
  await mountList({ accountPools: { alpha: { order: ['alpha#2', 'alpha'] } }, store: { setAccountPool } })
  // The list names them in the order new sessions use them.
  expect([...line('Alpha').querySelectorAll('[data-slot="desc-line-name"]')].map((node) => node.textContent)).toEqual(['grace', 'ada'])
  await act(async () => line('Alpha').click())

  const titles = [...container.querySelectorAll('[data-kind="record"] [data-slot="row-title"]')].map((node) => node.textContent ?? '')
  expect(titles.slice(0, 2).map((title) => title.replace('Default', ''))).toEqual(['grace', 'ada'])

  // The first account cannot move up; moving it down puts it second.
  const menu = container.querySelector<HTMLButtonElement>('[aria-label="grace actions"]')!
  await act(async () => menu.click())
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  expect(items.map((item) => item.textContent)).toEqual(['Move up', 'Move down'])
  expect(items[0]!.getAttribute('aria-disabled')).toBe('true')
  await act(async () => items[1]!.click())
  expect(setAccountPool).toHaveBeenCalledWith('alpha', { order: ['alpha', 'alpha#2'] })

  const rule = container.querySelector<HTMLSelectElement>('select[aria-label="When an account runs out"]')!
  // An agent with no rule of its own follows the desk's (Settings › Permissions).
  expect(rule.value).toBe('desk')
  expect([...rule.options].map((option) => option.textContent)).toEqual(['Follow the desk setting', 'Ask me', 'Continue with another agent', 'Wait until it resets', 'Stop'])
  await act(async () => {
    rule.value = 'handoff'
    rule.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(setAccountPool).toHaveBeenLastCalledWith('alpha', { whenOut: 'handoff' })
  await act(async () => {
    rule.value = 'desk'
    rule.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(setAccountPool).toHaveBeenLastCalledWith('alpha', { whenOut: undefined })
})

it('prefers the account that resets soonest, hides the hand moves, and says which to use first', async () => {
  const setAccountPool = vi.fn()
  const now = Date.now()
  const lane = (usedPercent: number, resetsIn: number) => ({ id: 'session', label: '5h', usedPercent, windowMinutes: 300, resetsAt: now + resetsIn })
  const fresh = { fetchedAt: now, staleAfterMs: 900_000, error: null, source: { kind: 'runtime', label: 'fixture' } }
  await mountList({
    accountPools: { alpha: { pace: 'soonest' } },
    usage: [
      { runtime: 'alpha', account: 'ada@example.com', plan: 'Pro', lanes: [lane(30, 4 * 3_600_000)], reached: null, ...fresh },
      { runtime: 'alpha#2', account: 'grace@example.com', plan: 'Team', lanes: [lane(20, 3_600_000)], reached: null, ...fresh },
    ] as never,
    store: { setAccountPool },
  })
  await act(async () => line('Alpha').click())
  const titles = [...container.querySelectorAll('[data-kind="record"] [data-slot="row-title"]')].map((node) => node.textContent ?? '')
  expect(titles.slice(0, 2).map((title) => title.replace('Default', ''))).toEqual(['grace', 'ada'])
  expect(container.querySelector('[aria-label="grace actions"]')).toBeNull()
  // Only the account that refills in an hour with 80% unused is flagged: ada's reset is four hours off.
  expect([...container.querySelectorAll('*')].filter((node) => node.children.length === 0 && node.textContent === 'Use it first')).toHaveLength(1)

  const order = container.querySelector<HTMLSelectElement>('select[aria-label="Order"]')!
  expect(order.value).toBe('soonest')
  await act(async () => {
    order.value = 'mine'
    order.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(setAccountPool).toHaveBeenLastCalledWith('alpha', { pace: undefined })
})

it('cannot choose another agent while the desk lets none carry on, and shows such a rule as asking', async () => {
  await mountList({ accountPools: { alpha: { whenOut: 'handoff' } }, carryOnPolicy: { onLimit: 'ask', otherAgents: false } })
  await act(async () => line('Alpha').click())
  const rule = container.querySelector<HTMLSelectElement>('select[aria-label="When an account runs out"]')!
  expect(rule.value).toBe('ask')
  expect([...rule.options].filter((option) => option.disabled).map((option) => option.value)).toEqual(['handoff'])
})

it('an agent with one account has no order, and keeps its rule for running out', async () => {
  const setAccountPool = vi.fn()
  // A rule set while there were two accounts still applies with one, so it is still here to change.
  await mountList({ accountPools: { beta: { whenOut: 'stop' } }, store: { setAccountPool } })
  await act(async () => line('Beta').click())
  expect(container.querySelector('select[aria-label="Order"]')).toBeNull()
  const rule = container.querySelector<HTMLSelectElement>('select[aria-label="When an account runs out"]')!
  expect(rule.value).toBe('stop')
  await act(async () => {
    rule.value = 'desk'
    rule.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(setAccountPool).toHaveBeenLastCalledWith('beta', { whenOut: undefined })
  expect(container.querySelector('[aria-label="API key actions"]')).toBeNull()
})

it('says on the agent’s own page whether it may work while nobody is there, and lets the person decide', async () => {
  const setAgentAway = vi.fn(async () => {})
  const one = (id: string, away: 'on' | 'off' | 'never') => ({ id, name: id, away })
  const state = { agent: { agents: [one('alpha#2', 'off'), one('beta', 'never')] } }
  await mountList({ store: { lead: { ...noLead, state, setAgentAway } } })
  await act(async () => line('Alpha').click())
  // One switch for the agent, whichever of its accounts the desk names it by.
  const box = container.querySelector<HTMLElement>('[aria-label="Alpha works when I\'m away"]')!
  expect(box.getAttribute('aria-checked')).toBe('false')
  await act(async () => box.click())
  expect(setAgentAway).toHaveBeenCalledWith('alpha#2', true)
  setAgentAway.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'lead-agent-missing' }))
  await act(async () => box.click())
  expect(container.textContent, 'a refusal is said on the row').not.toContain('Also goes on by itself when a limit resets')
})

it('a desk that does not know the switch has no row, and an agent that may not be left alone has no switch', async () => {
  await mountList()
  await act(async () => line('Beta').click())
  expect(container.textContent).not.toContain('Work when I\'m away')
  await mountList({ store: { lead: { ...noLead, state: { agent: { agents: [{ id: 'beta', name: 'Beta', away: 'never' }] } } } } })
  expect(container.textContent).toContain('Work when I\'m awayOnly while you\'re here')
  expect(container.querySelector('[aria-label="Beta works when I\'m away"]')).toBeNull()
})

it('an agent page reads the rules again each time it is shown, so a host-written "Always" is not undone', async () => {
  const readCarryOnRules = vi.fn(async () => true)
  await mountList({ store: { readCarryOnRules } })
  await act(async () => line('Beta').click())
  expect(readCarryOnRules).toHaveBeenCalled()
})

it('holds every edit to the pools until the rules read on entry is in', async () => {
  const setAccountPool = vi.fn()
  let finish!: () => void
  const readCarryOnRules = vi.fn(() => new Promise<boolean>((resolve) => { finish = () => resolve(true) }))
  await mountList({ accountPools: { alpha: { order: ['alpha#2', 'alpha'] } }, store: { setAccountPool, readCarryOnRules } })
  await act(async () => line('Alpha').click())
  // A move made against the map this page holds would write it back over an "Always" the read is bringing.
  expect(container.querySelector<HTMLSelectElement>('select[aria-label="Order"]')!.disabled).toBe(true)
  expect(container.querySelector<HTMLSelectElement>('select[aria-label="When an account runs out"]')!.disabled).toBe(true)
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="ada actions"]')!.click())
  const held = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  expect(held.map((item) => item.getAttribute('aria-disabled'))).toEqual(['true', 'true'])
  await act(async () => held[0]!.click())
  expect(setAccountPool).not.toHaveBeenCalled()
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))

  await act(async () => finish())
  expect(container.querySelector<HTMLSelectElement>('select[aria-label="Order"]')!.disabled).toBe(false)
  expect(container.querySelector<HTMLSelectElement>('select[aria-label="When an account runs out"]')!.disabled).toBe(false)
})

it('stays held, and says why, when the rules could not be read', async () => {
  const setAccountPool = vi.fn()
  await mountList({ accountPools: { alpha: { order: ['alpha#2', 'alpha'] } }, store: { setAccountPool, readCarryOnRules: async () => false } })
  await act(async () => line('Alpha').click())
  expect(container.querySelector<HTMLSelectElement>('select[aria-label="Order"]')!.disabled).toBe(true)
  expect(container.querySelector<HTMLSelectElement>('select[aria-label="When an account runs out"]')!.disabled).toBe(true)
  expect(container.textContent).toContain('could not be read, so they cannot be changed here')
  expect(container.textContent).not.toContain('New sessions follow the order above.')
})

it('two identities one runtime reports are one place in the queue, with no order to set', async () => {
  await mountList({
    accountsByRuntime: {
      ...ROSTER.accountsByRuntime,
      beta: signedIn([{ kind: 'agent', label: 'Jane Doe' }, { kind: 'externalKey', label: 'API key' }], ['apiKey']),
    },
  })
  await act(async () => line('Beta').click())
  expect(container.querySelector('select[aria-label="Order"]')).toBeNull()
  expect(document.body.textContent).not.toContain('Move up')
})

it('an identity with no report of its own does not borrow another identity\'s standing', async () => {
  await mountList({
    accountsByRuntime: {
      ...ROSTER.accountsByRuntime,
      beta: signedIn([{ kind: 'agent', label: 'Jane Doe' }, { kind: 'externalKey', label: 'API key' }], ['apiKey']),
    },
    usage: [{ runtime: 'beta', account: 'Jane Doe', plan: null, lanes: [{ id: 'weekly', label: 'weekly', usedPercent: 100, windowMinutes: null, resetsAt: null }], reached: 'weekly', fetchedAt: Date.now(), staleAfterMs: 300_000, error: null, source: { kind: 'runtime', label: 'fixture' } }] as never,
  })
  const lines = [...line('Beta').querySelectorAll('[data-slot="desc-line"]')].map((node) => node.textContent ?? '')
  expect(lines.find((text) => text.includes('Jane Doe'))).toMatch(/Limit/)
  expect(lines.find((text) => text.includes('API key'))).not.toMatch(/Limit|left/)
})

it('a runtime page reads in the order it is used: accounts first, the build after', async () => {
  await mountList({ runtimes: ROSTER.runtimes.map((entry) => entry.id === 'alpha' ? { ...entry, update: { version: '1.3.0', command: 'npm i -g alpha' } } : entry) })
  await act(async () => line('Alpha').click())
  expect(container.querySelector('[data-slot="rows"] [data-slot="row-title"]')?.textContent).toContain('1.3.0 available')
  const heads = [...container.querySelectorAll('[data-slot="section-name"]')].map((node) => node.textContent ?? '')
  const at = (name: string) => heads.findIndex((head) => head.startsWith(name))
  // New sessions draws nothing for an agent with no defaults to offer, as here.
  // Usage sits with the accounts it is about: the Dashboard's own cards, pacing and all.
  expect(heads).toEqual(['Accounts', 'Usage', 'Update', 'Process resources'])
  expect(at('Accounts')).toBe(0)
})

it('names only, when account addresses are hidden', async () => {
  await mountList({ hideAccountAddresses: true, store: { limitsFor: async () => null } })
  expect(line('Alpha').textContent).not.toContain('@')
  expect([...line('Alpha').querySelectorAll('[data-slot="desc-line"]')].map((node) => node.getAttribute('title'))).toEqual([null, null])
  await act(async () => line('Alpha').click())
  const accounts = [...container.querySelectorAll('[data-kind="record"]')].filter((row) => row.textContent?.includes('ada') || row.textContent?.includes('grace'))
  expect(accounts.map((row) => row.textContent).join(' ')).not.toContain('@')
  // Nor on the account's own page, where a hover is as public as the text.
  await act(async () => (accounts.find((row) => row.textContent?.includes('ada')) as HTMLElement).click())
  expect(container.textContent).toContain('Signed in as')
  expect(container.textContent).not.toContain('@')
  expect([...container.querySelectorAll('[title]')].map((node) => node.getAttribute('title')).join(' ')).not.toContain('@')
})

it('a nickname typed as an address is shown by name while addresses are hidden, and is not rewritten', async () => {
  const setAccountPrefs = vi.fn()
  const ada = ROSTER.accountsByRuntime.alpha.accounts[0]!
  await mountList({
    hideAccountAddresses: true,
    accountPrefs: { [accountKey('alpha' as never, ada)]: { nickname: 'work@acme.dev' } },
    store: { limitsFor: async () => null, setAccountPrefs },
  })
  expect(line('Alpha').textContent).not.toContain('@')
  await act(async () => line('Alpha').click())
  const row = [...container.querySelectorAll<HTMLElement>('[data-kind="record"]')].find((node) => node.textContent?.includes('work'))!
  await act(async () => row.click())
  const field = container.querySelector<HTMLInputElement>('input[aria-label="Account name"]')!
  expect(field.value).toBe('work')
  // Looking is not editing: leaving the field untouched saves nothing.
  await act(async () => { field.focus(); field.blur() })
  expect(setAccountPrefs).not.toHaveBeenCalled()
})

it('a gateway that new sessions run on says Default beside Gateway', async () => {
  const gateway = runtime({
    id: 'alpha#3',
    name: 'Alpha',
    presentation: { name: 'Alpha' },
    slot: { agent: 'alpha', home: '/tmp/alpha-3', removable: true, canAdd: true, gateway: { name: 'Acme gateway', endpoint: 'https://gw.acme.dev' } },
  })
  const accounts = { ...ROSTER.accountsByRuntime }
  delete (accounts as Record<string, unknown>)['alpha#2']
  await mountList({ activeRuntime: 'alpha#3' as never, runtimes: [ROSTER.runtimes[0]!, gateway, ...ROSTER.runtimes.slice(2)], accountsByRuntime: accounts })
  await act(async () => line('Alpha').click())
  const chipsOf = (text: string) =>
    [...container.querySelectorAll('[data-kind="record"]')]
      .find((row) => row.textContent?.includes(text))
      ?.querySelector('[data-slot="row-title-chip"]')?.textContent
  expect(chipsOf('Acme gateway')).toBe('GatewayDefault')
  expect(chipsOf('ada')).toBeFalsy()
})

it('an agent page is the default while new sessions run as any of its accounts', async () => {
  await mountList({ activeRuntime: 'alpha#2' as never })
  await act(async () => line('Alpha').click())
  // Not an offer to switch to the account that is out: which account is
  // the Accounts section's to say.
  expect(container.textContent).not.toContain('Use for new sessions')
  expect(container.textContent).toContain('Default')
})

it('qualifies readiness using the selected working account rather than a stale sibling report', () => {
  const now = Date.now()
  const selected = { ...ROSTER.usage[0]!, fetchedAt: now, lanes: [{ id: 'weekly', label: 'Weekly', usedPercent: 20, windowMinutes: 10080, resetsAt: null }] }
  const sibling = { ...selected, account: 'other@example.com', fetchedAt: now - 2_000_000, lanes: [{ ...selected.lanes[0]!, usedPercent: 90 }] }
  const view = { ...ROSTER, healthByRuntime: {}, usage: [sibling, selected] } as never
  expect(agentReadiness([ROSTER.runtimes[0]!], view, { lowerMs: now, upperMs: now + 1 })).toBe('ready')
})

it('keeps readiness unknown when the selected report is stale or the Host interval is unavailable or crosses freshness', () => {
  const now = Date.now()
  const selected = { ...ROSTER.usage[0]!, fetchedAt: now - 1000, staleAfterMs: 2000, lanes: [{ id: 'weekly', label: 'Weekly', usedPercent: 20, windowMinutes: 10080, resetsAt: null }] }
  const sibling = { ...selected, account: 'other@example.com', fetchedAt: now, lanes: [{ ...selected.lanes[0]!, usedPercent: 90 }] }
  const view = { ...ROSTER, healthByRuntime: {}, usage: [sibling, selected] } as never
  const agent = [ROSTER.runtimes[0]!]
  expect(agentReadiness(agent, view, null)).toBe('unknown')
  expect(agentReadiness(agent, view, { lowerMs: now, upperMs: now + 1001 })).toBe('unknown')
  expect(agentReadiness(agent, view, { lowerMs: now + 2000, upperMs: now + 2001 })).toBe('unknown')
  expect(agentReadiness(agent, view)).toBe('ready')
})
