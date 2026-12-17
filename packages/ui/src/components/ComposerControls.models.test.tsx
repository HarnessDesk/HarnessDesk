import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { ConfigOption, RuntimeInfo } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { ModelControl, ModeControl, MoreControl, PermissionControl } from './ComposerControls'

// ModelControl does not render either primitive, but ComposerControls imports
// them through the full design barrel. Keep this focused test from loading
// unrelated design-preview dependencies.
vi.mock('../design', async (importOriginal) => ({ ...(await importOriginal<typeof import('../design')>()), Button: () => null, Dialog: () => null }))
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

const cursor: RuntimeInfo = {
  id: 'cursor',
  name: 'Cursor',
  capabilities: {},
  presentation: { name: 'Cursor', tagline: 'The Cursor agent.' },
} as unknown as RuntimeInfo

/** The runtime's whole catalogue, as its draft option declares it. */
const model: ConfigOption = {
  id: 'model',
  label: 'Model',
  category: 'model',
  type: 'select',
  currentValue: 'spark-3',
  choices: [
    { value: 'brain-9', label: 'Brain 9' },
    { value: 'orb-2', label: 'Orb 2' },
    { value: 'spark-3', label: 'Spark 3' },
    { value: 'quill-1', label: 'Quill 1' },
  ],
}

const click = (element: Element): void => {
  act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

/**
 * The picker offers what Settings › Models left in it. A hidden model is a
 * setting, not a catalogue change: the agent still serves it to anything that
 * names it, and the one the draft is already on is never hidden from its own
 * control — a row you cannot see is a setting you cannot read back.
 *
 * Pinned because a recording claims it: three request-billed Cursor families
 * in a picker of thirty-four, exactly as the person left them.
 */
it('offers only the models Settings left visible, and always the one the draft is on', () => {
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    runtimes: [cursor],
    activeRuntime: cursor.id,
    draftOptions: [model],
    // Two hidden, one of which is the current pick.
    hiddenModels: { cursor: ['brain-9', 'spark-3'] },
  }
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    setOption: vi.fn(async () => {}),
    askSettings: vi.fn(),
    refreshCatalog: vi.fn(async () => null),
  } as unknown as AppStore

  act(() => {
    root.render(
      <StoreProvider store={store}>
        <ModelControl />
      </StoreProvider>,
    )
  })

  /* Found by the role it plays, not by an `aria-label` — because the control
     shows the model's name and a trigger with visible words keeps them as its
     accessible name (WCAG 2.5.3). `title` becomes the accessible *description*
     in that case, which is where "Model and reasoning" belongs. */
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')
  expect(trigger).not.toBeNull()
  expect(trigger!.getAttribute('title')).toBe('Spark 3 · Model and reasoning')
  expect(trigger!.textContent?.trim()).not.toBe('')
  click(trigger!)

  const rows = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].map((row) =>
    (row.textContent ?? '').trim(),
  )
  expect(rows).toEqual(['Orb 2', 'Spark 3', 'Quill 1'])
  expect(rows.join(' ')).not.toContain('Brain 9')
})

it('keeps a long model name on the trigger and reports its status in the title and menu', () => {
  const longModel: ConfigOption = { ...model, choices: [{ value: 'spark-3', label: 'Spark Research 3' }] }
  let snapshot: AppSnapshot = {
    ...emptySnapshot(), status: 'open', runtimes: [cursor], activeRuntime: cursor.id,
    draftOptions: [longModel, { id: 'wide-window', type: 'boolean', label: 'Wide window',
      currentValue: true, modelStatus: 'Auto window' }],
  }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  const render = () => act(() => root.render(<StoreProvider store={store}><ModelControl /></StoreProvider>))
  render()
  const trigger = () => container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!
  expect(trigger().textContent).toContain('Spark Research 3')
  expect(trigger().textContent).not.toContain('Auto window')
  expect(trigger().title).toContain('Auto window')
  click(trigger())
  expect(document.querySelector('[role="menu"]')?.textContent).toContain('Auto window')
  click(trigger())
  snapshot = { ...snapshot, draftOptions: [longModel] }
  render()
  expect(trigger().textContent).not.toContain('Auto window')
  expect(trigger().title).not.toContain('Auto window')
  click(trigger())
  expect(document.querySelector('[role="menu"]')?.textContent).not.toContain('Auto window')
})

it.each(['claude-code', 'codex', 'other-agent'])('renders effort without an undeclared model status for %s', (id) => {
  const runtime = { ...cursor, id, name: 'Test agent', presentation: { name: 'Test agent', tagline: 'Test agent.' } } as RuntimeInfo
  const effort: ConfigOption = { id: 'effort', label: 'Effort', category: 'thought_level', type: 'select',
    currentValue: 'max', choices: [{ value: 'max', label: 'Max' }] }
  const snapshot: AppSnapshot = { ...emptySnapshot(), status: 'open', runtimes: [runtime], activeRuntime: runtime.id,
    draftOptions: [model, effort] }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><ModelControl /></StoreProvider>))
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!
  expect(trigger.textContent).toContain('Max')
  expect(trigger.title).toBe('Spark 3 · Max · Model and reasoning')
  click(trigger)
  expect(document.querySelector('[role="menu"]')?.querySelector('[data-slot="chip"]')).toBeNull()
  expect(document.querySelector('[role="menu"]')?.textContent).not.toContain('Auto window')
})

it('keeps a removed current model visibly unavailable with valid choices and no automatic setter', () => {
  const setOption = vi.fn()
  const effort: ConfigOption = { id: 'effort', label: 'Reasoning', category: 'thought_level', type: 'select', currentValue: 'low', choices: [{ value: 'low', label: 'Low' }] }
  let snapshot: AppSnapshot = { ...emptySnapshot(), status: 'open', runtimes: [cursor], activeRuntime: cursor.id, draftOptions: [model, effort] }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, setOption } as unknown as AppStore
  const render = () => act(() => root.render(<StoreProvider store={store}><ModelControl /></StoreProvider>))
  render()
  snapshot = { ...snapshot, draftOptions: [{ ...model, choices: [{ value: 'brain-9', label: 'Brain 9' }] } as ConfigOption, effort] }
  render()
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!
  expect(trigger.textContent).toContain('spark-3')
  expect(trigger.querySelector('[data-slot="chip"]')?.textContent).toBe('Unavailable')
  expect(trigger.textContent).not.toContain('Low')
  expect(trigger.title).toContain('Low')
  click(trigger)
  expect(document.querySelector('[role="menu"]')?.textContent).toContain('spark-3 — Unavailable')
  const unavailable = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((node) => node.textContent?.includes('spark-3'))!
  expect(unavailable.querySelector('[data-menu-hint]')).toBeNull()
  expect(unavailable.querySelector('[data-slot="issue-mark"]')?.getAttribute('title')).toBe('This current value is no longer offered.')
  expect(setOption).not.toHaveBeenCalled()
  const valid = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find((node) => node.textContent?.includes('Brain 9'))!
  click(valid)
  expect(setOption).toHaveBeenCalledWith('model', 'brain-9')
})

it('keeps an unusable model route on one line with its reason on the issue mark', () => {
  const reason = 'This route needs a credential.'
  const snapshot: AppSnapshot = {
    ...emptySnapshot(), status: 'open', runtimes: [cursor], activeRuntime: cursor.id,
    draftOptions: [model],
    routes: [{ id: 'route_1', name: 'Acme proxy', endpoint: 'https://proxy.acme.dev/v1',
      wireProtocol: 'responses', credentialRef: 'cred_a', usable: false, reason }],
  }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><ModelControl /></StoreProvider>))
  click(container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!)
  const routeMenu = [...document.querySelectorAll<HTMLButtonElement>('[data-slot="dropdown-menu-sub-trigger"]')]
    .find((node) => node.textContent?.includes('Model route'))!
  click(routeMenu)
  const route = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
    .find((node) => node.textContent?.includes('Acme proxy'))!
  expect(route).toBeTruthy()
  expect(route.querySelector('[data-slot="issue-mark"]')?.getAttribute('title')).toBe(reason)
  expect(route.querySelector('[data-menu-hint]')).toBeNull()
})

it('flags a stale saved model in the control and offers one click to clear its original pick', () => {
  const clearNewSessionDefault = vi.fn()
  const snapshot: AppSnapshot = { ...emptySnapshot(), status: 'open', runtimes: [cursor], activeRuntime: cursor.id, draftOptions: [model],
    staleDraftDefaults: { [cursor.id]: [{ id: 'model', label: 'Model', category: 'model', value: 'retired', valueLabel: 'Retired model', reason: 'This value is no longer offered.' }] } }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, clearNewSessionDefault } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><ModelControl /></StoreProvider>))
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!
  expect(trigger.querySelector('[aria-label="Stale saved default"]')).not.toBeNull()
  click(trigger)
  const row = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((node) => node.textContent?.includes('Use the runtime’s current value'))!
  expect(row.querySelector('[data-menu-hint]')).toBeNull()
  expect(row.querySelector('[data-slot="issue-mark"]')?.getAttribute('title')).toContain('Retired model. This value is no longer offered.')
  click(row)
  expect(clearNewSessionDefault).toHaveBeenCalledWith(cursor.id, 'model')
})

it('reports a recommendation refusal when clearing a stale composer pick', async () => {
  const clearNewSessionDefault = vi.fn().mockRejectedValue(new Error('Recommendation unavailable.'))
  const resultNotice = vi.fn()
  const snapshot: AppSnapshot = { ...emptySnapshot(), status: 'open', runtimes: [cursor], activeRuntime: cursor.id, draftOptions: [model],
    staleDraftDefaults: { [cursor.id]: [{ id: 'model', label: 'Model', category: 'model', value: 'retired', valueLabel: 'Retired model', reason: 'Removed.' }] } }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, clearNewSessionDefault, resultNotice } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><ModelControl /></StoreProvider>))
  click(container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!)
  const row = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(node => node.textContent?.includes('Use the runtime’s current value'))!
  await act(async () => row.click())
  expect(resultNotice).toHaveBeenCalledWith('warning', 'Recommendation unavailable.')
})

it('puts a mode’s consequence on hover, never under its name', () => {
  const setOption = vi.fn()
  const mode: ConfigOption = { id: 'mode', label: 'Mode', category: 'mode', type: 'select', currentValue: 'default', choices: [
    { value: 'default', label: 'Default', description: 'Ask before running commands.' },
    { value: 'unattended', label: 'Unattended', description: 'Run commands without asking for permission.' },
  ] }
  const snapshot: AppSnapshot = { ...emptySnapshot(), status: 'open', runtimes: [cursor], activeRuntime: cursor.id, draftOptions: [mode] }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, setOption } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><ModeControl /></StoreProvider>))
  click(container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!)
  const unattended = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(one => one.textContent?.includes('Unattended'))!
  expect(unattended.querySelector('[data-menu-hint]')).toBeNull()
  expect(unattended.title).toBe('Run commands without asking for permission.')
  click(unattended)
  expect(setOption).toHaveBeenCalledWith('mode', 'unattended')
})

it.each([['other', MoreControl], ['thought_level', ModelControl]] as const)('puts every %s switch’s description on hover, even one named by its identifier', (category, Control) => {
  const opaque: ConfigOption = { type: 'boolean', id: 'options.runic', category, label: 'runic', description: 'Enable the experimental task history index.', currentValue: false }
  const ordinary: ConfigOption = { type: 'boolean', id: 'verbose', category, label: 'Show detailed output', description: 'Include additional progress details.', currentValue: false }
  const snapshot: AppSnapshot = { ...emptySnapshot(), status: 'open', runtimes: [cursor], activeRuntime: cursor.id, draftOptions: [model, opaque, ordinary] }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, setOption: vi.fn() } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><Control /></StoreProvider>))
  click(container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!)
  const switches = [...document.querySelectorAll<HTMLButtonElement>('[role="switch"]')]
  const unknown = switches.find(one => one.textContent?.includes('runic'))!
  const clear = switches.find(one => one.textContent?.includes('Show detailed output'))!
  expect(unknown.querySelector('[data-menu-hint]')).toBeNull()
  expect(unknown.title).toBe(opaque.description)
  expect(clear.querySelector('[data-menu-hint]')).toBeNull()
  expect(clear.title).toBe(ordinary.description)
})

it.each(['stale default', 'unavailable current value'] as const)('keeps a single mode actionable for a %s', (state) => {
  const clearNewSessionDefault = vi.fn()
  const setOption = vi.fn()
  const mode: ConfigOption = { id: 'mode', label: 'Mode', category: 'mode', type: 'select',
    currentValue: state === 'stale default' ? 'plan' : 'retired', choices: [{ value: 'plan', label: 'Plan' }] }
  const snapshot: AppSnapshot = { ...emptySnapshot(), status: 'open', runtimes: [cursor], activeRuntime: cursor.id, draftOptions: [mode],
    staleDraftDefaults: { [cursor.id]: state === 'stale default'
      ? [{ id: 'mode', label: 'Mode', category: 'mode', value: 'retired', valueLabel: 'Retired mode', reason: 'This value is no longer offered.' }] : [] } }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, clearNewSessionDefault, setOption } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><ModeControl /></StoreProvider>))
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!
  expect(trigger).toBeTruthy()
  click(trigger)
  if (state === 'stale default') {
    expect(trigger.querySelector('[aria-label="Stale saved default"]')).not.toBeNull()
    const clear = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((one) => one.textContent?.includes('Use the runtime’s current value'))!
    expect(clear.querySelector('[data-slot="issue-mark"]')?.getAttribute('title')).toContain('Retired mode')
    click(clear)
    expect(clearNewSessionDefault).toHaveBeenCalledWith(cursor.id, 'mode')
  } else {
    expect(trigger.textContent).toContain('retired — Unavailable')
    const valid = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find((one) => one.textContent?.includes('Plan'))!
    click(valid)
    expect(setOption).toHaveBeenCalledWith('mode', 'plan')
  }
})

it.each([['model', ModelControl], ['mode', ModeControl], ['_permissions', PermissionControl], ['_custom', MoreControl]] as const)('keeps the stale %s pick reachable after the whole option disappears', (category, Control) => {
  const clearNewSessionDefault = vi.fn()
  const snapshot: AppSnapshot = { ...emptySnapshot(), status: 'open', runtimes: [cursor], activeRuntime: cursor.id, draftOptions: [],
    staleDraftDefaults: { [cursor.id]: [{ id: 'removed', label: 'Removed setting', category, value: 'original', valueLabel: 'Original value', reason: 'This setting is no longer offered.' }] } }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, clearNewSessionDefault } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><Control /></StoreProvider>))
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!
  expect(trigger).toBeTruthy()
  expect(trigger.querySelector('[aria-label="Stale saved default"]')).not.toBeNull()
  click(trigger)
  const clear = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((one) => one.textContent?.includes('Use the runtime’s current value'))!
  expect(clear.querySelector('[data-slot="issue-mark"]')?.getAttribute('title')).toContain('Original value')
  click(clear)
  expect(clearNewSessionDefault).toHaveBeenCalledWith(cursor.id, 'removed')
})

/*
 * An agent that names each model by its route repeated the provider on every
 * row and on the trigger ("go/Kimi K3.1 Pro", twenty-nine times), and its
 * untouched effort read as a second "Default" beside the name. Said once, as
 * the list's heading; a default level says nothing on the trigger.
 */
it('says a provider every model shares once, and leaves a default level off the trigger', () => {
  const routed: ConfigOption = {
    ...model,
    currentValue: 'go/kimi-k3.1-pro',
    choices: [
      { value: 'go/kimi-k3.1-pro', label: 'go/Kimi K3.1 Pro' },
      { value: 'go/glm-5.3', label: 'go/GLM-5.3' },
    ],
  }
  const effort: ConfigOption = {
    id: 'effort', label: 'Effort', category: 'thought_level', type: 'select', currentValue: 'default',
    choices: [{ value: 'default', label: 'Default' }, { value: 'high', label: 'High' }],
  }
  const snapshot: AppSnapshot = {
    ...emptySnapshot(), status: 'open', runtimes: [cursor], activeRuntime: cursor.id, draftOptions: [routed, effort],
  }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, setOption: vi.fn(async () => {}) } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><ModelControl /></StoreProvider>))

  const trigger = document.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!
  expect(trigger.textContent?.trim()).toBe('Kimi K3.1 Pro')
  expect(trigger.querySelector('.truncate bdi')?.textContent).toBe('Kimi K3.1 Pro')
  expect(trigger.querySelector('[data-truncate-from]')).toBeNull()
  click(trigger)
  const rows = [...document.querySelectorAll('[role="menuitemradio"]')].map((row) => (row.textContent ?? '').trim())
  expect(rows).toEqual(['Kimi K3.1 Pro', 'GLM-5.3'])
  expect([...document.querySelectorAll('[data-menu-group]')].map((label) => label.textContent)).toContain('go')
})

it('shows the draft model’s scope and keeps an explicitly free choice on the first level', () => {
  const example = { id: 'example', presentation: { name: 'Example Agent' }, capabilities: {} } as RuntimeInfo
  const routed: ConfigOption = {
    ...model,
    currentValue: 'model-1',
    choices: ['Model One', 'Model Two', 'Model Three', 'Model Four', 'Model Five', 'Model Six Free'].map((name, index) =>
      ({ value: `model-${index + 1}`, label: `Example Studio / ${name}` })),
  }
  const snapshot = { ...emptySnapshot(), status: 'open', runtimes: [example], activeRuntime: example.id, draftOptions: [routed] } as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, setOption: vi.fn(async () => {}) } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><ModelControl /></StoreProvider>))

  click(document.querySelector('button[aria-haspopup="dialog"]')!)
  expect(document.body.textContent).toContain('Sets the model for this and future new conversations with this agent.')
  const rows = [...document.querySelectorAll('[role="menuitemradio"]')]
  expect(rows.map(row => row.querySelector('[data-menu-name]')?.textContent)).toContain('Model Six Free')
  expect(rows.map(row => row.querySelector('[data-menu-name]')?.textContent)).toContain('Model One')
  expect(rows).toHaveLength(4)
})

/**
 * A faster lane is a property of the model, so it is chosen beside the model
 * and not among the conversation's other settings — and the trigger names it
 * only while it is in use, because that is when it costs more.
 */
it('offers a model’s faster lanes in the model menu, and names one on the trigger only while it is on', () => {
  const tier: ConfigOption = { type: 'select', id: 'serviceTier', category: '_speed', label: 'Speed', description: 'Service tier for this model.',
    currentValue: 'standard', choices: [{ value: 'standard', label: 'Standard' }, { value: 'priority', label: 'Priority' }] }
  const fast: ConfigOption = { type: 'boolean', id: 'fast', category: '_speed', label: 'Fast', description: 'Quicker, and billed at a higher rate.', currentValue: false }
  const setOption = vi.fn(async () => {})
  let snapshot: AppSnapshot = { ...emptySnapshot(), status: 'open', runtimes: [cursor], activeRuntime: cursor.id, draftOptions: [model, tier, fast] }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, setOption } as unknown as AppStore
  const render = (Control: typeof ModelControl) => act(() => root.render(<StoreProvider store={store}><Control /></StoreProvider>))

  // Nothing is left for More: the lanes have a place.
  render(MoreControl)
  expect(container.querySelector('button[aria-haspopup="dialog"]')).toBeNull()

  render(ModelControl)
  const trigger = () => container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!
  expect(trigger().textContent).not.toContain('Fast')
  expect(trigger().textContent).not.toContain('Standard')
  click(trigger())
  const toggle = [...document.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find((one) => one.textContent?.includes('Fast'))!
  expect(toggle.title).toBe(fast.description)
  expect([...document.querySelectorAll('[role="menuitem"]')].some((one) => one.textContent?.includes('Speed'))).toBe(true)
  click(toggle)
  expect(setOption).toHaveBeenCalledWith('fast', true)

  snapshot = { ...snapshot, draftOptions: [model, { ...tier, currentValue: 'priority' }, { ...fast, currentValue: true }] }
  render(ModelControl)
  expect(trigger().textContent).toContain('Priority · Fast')
})
