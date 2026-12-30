import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runtimeId, sessionId, sessionKey, type ConfigOption, type RuntimeInfo, type Session } from '@harnessdesk/protocol'

import { PaneProvider, StoreProvider } from '../state/context'
import { ShellProvider } from '../panels/views'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { ComposerTrack } from '../design'
import { AgentControl, ModeControl, ModelControl, MoreControl, PermissionControl, PlaceControl } from './ComposerControls'
import { ContextUsage } from './ContextUsage'

vi.mock('../design', async (importOriginal) => ({ ...(await importOriginal<typeof import('../design')>()), Dialog: () => null }))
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

const agent: RuntimeInfo = {
  id: runtimeId('agent-one'),
  name: 'Agent One',
  capabilities: {},
  presentation: { name: 'Agent One' },
} as unknown as RuntimeInfo

const liveSession: Session = {
  id: sessionId('session-one'),
  runtime: agent.id,
  cwd: '/repo',
  status: { type: 'idle' },
  createdAt: 1,
  updatedAt: 1,
  turns: [],
  itemsLoaded: true,
} as unknown as Session

const snapshot = (workspace = true): AppSnapshot => ({
  ...emptySnapshot(),
  status: 'open',
  runtimes: [agent],
  activeRuntime: agent.id,
  ...(workspace ? { workspace: { path: '/repo', name: 'repo' } as AppSnapshot['workspace'] } : {}),
  sessions: new Map([[sessionKey(agent.id, liveSession.id), liveSession]]),
})

const draw = (isLive = false, extra: Partial<AppSnapshot> = {}): void => {
  const state = { ...snapshot(), ...extra }
  const store = {
    subscribe: () => () => {},
    refreshWorkspaceGit: vi.fn(async () => {}),
    getSnapshot: () => state,
  } as unknown as AppStore
  const controls = (
    <>
      <AgentControl />
      <PermissionControl />
      <ModeControl />
      <ComposerTrack name="extension" />
      <MoreControl />
      <ContextUsage />
      <ModelControl />
      <PlaceControl />
    </>
  )
  act(() => {
    root.render(
      <StoreProvider store={store}>
        {isLive ? (
          <PaneProvider scope={{ paneId: 'slots', view: { kind: 'conversation', session: sessionKey(agent.id, liveSession.id) }, sessionKey: sessionKey(agent.id, liveSession.id) }}>
            {controls}
          </PaneProvider>
        ) : controls}
      </StoreProvider>,
    )
  })
}

it('keeps moot controls greyed with their reason and omits empty Extension and More actions', () => {
  draw()

  for (const reason of [
    'The runtime has not reported its settings yet',
  ]) {
    const control = container.querySelector<HTMLButtonElement>(`button[title="${reason}"]`)
    expect(control, reason).not.toBeNull()
    expect(control?.getAttribute('aria-disabled'), reason).toBe('true')
    expect(control?.disabled, reason).toBe(false)
  }
  // Nothing reported yet is not the same as nothing there. The model is the
  // exception: a new conversation's model control waits in the open (below).
  expect(container.querySelectorAll('button[title="The runtime has not reported its settings yet"]')).toHaveLength(1)
  const model = container.querySelector<HTMLButtonElement>('[data-composer-track="model"] button')
  expect(model?.getAttribute('aria-disabled')).not.toBe('true')
  expect(model?.title).toBe('Model and reasoning — Agent One is starting. Its models appear here when it is ready.')
  expect(container.querySelector('[title="This runtime has no permission setting"]')).toBeNull()
  expect(container.querySelector('[data-composer-track="extension"] button')).toBeNull()
  expect(container.querySelector('[data-composer-track="more"] button')).toBeNull()
  expect(container.querySelector('button[aria-label="Usage"][data-info-source="context"]')).not.toBeNull()
})

it('offers a way to add a runtime when only one is set up, instead of a dead end', async () => {
  const openRuntimes = vi.fn()
  const state = snapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => state, transport: { request: async () => ({}) } } as unknown as AppStore
  act(() => root.render(
    <StoreProvider store={store}>
      <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes, openAgents: () => {}, reviewImports: () => {} }}>
        <AgentControl />
      </ShellProvider>
    </StoreProvider>,
  ))
  const trigger = container.querySelector<HTMLButtonElement>('button[title$=" — Which runtime starts this conversation"]')
  expect(trigger).not.toBeNull()
  expect(trigger?.getAttribute('aria-disabled')).not.toBe('true')
  expect(trigger?.textContent).toContain('Agent One')
  await act(async () => { trigger?.click() })
  const add = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((row) => row.textContent?.includes('Add a runtime…'))
  expect(add).toBeDefined()
  await act(async () => { add?.click() })
  expect(openRuntimes).toHaveBeenCalledTimes(1)
})

it.each([false, true])('says a runtime has no permission or model setting only once it has reported its controls (live: %s)', (isLive) => {
  const key = sessionKey(agent.id, liveSession.id)
  const state: AppSnapshot = { ...snapshot(), draftOptions: [], sessions: new Map([[key, { ...liveSession, options: [] }]]) }
  const store = { subscribe: () => () => {}, getSnapshot: () => state, transport: { request: async () => ({}) } } as unknown as AppStore
  const controls = <><PermissionControl /><ModelControl /></>
  act(() => root.render(<StoreProvider store={store}>
    {isLive ? <PaneProvider scope={{ paneId: 'slots', view: { kind: 'conversation', session: key }, sessionKey: key }}>{controls}</PaneProvider> : controls}
  </StoreProvider>))
  expect(container.querySelector('button[title="This runtime has no permission setting"]')).not.toBeNull()
  expect(container.querySelector('button[title="This runtime has no model setting"]')).not.toBeNull()
})

const permissionMode: ConfigOption = {
  id: 'mode', label: 'Mode', description: 'Session permission mode', category: '_permissions', type: 'select',
  currentValue: 'default',
  choices: [{ value: 'default', label: 'Manual' }, { value: 'acceptEdits', label: 'Accept edits' }],
}

it.each([false, true])('omits the permission placeholder when the declared mode governs permissions (live: %s)', (isLive) => {
  const key = sessionKey(agent.id, liveSession.id)
  const state: AppSnapshot = { ...snapshot(), draftOptions: [permissionMode],
    sessions: new Map([[key, { ...liveSession, options: [permissionMode] }]]) }
  const store = { subscribe: () => () => {}, getSnapshot: () => state, transport: { request: async () => ({}) } } as unknown as AppStore
  const controls = <><PermissionControl /><ModeControl /></>
  act(() => root.render(<StoreProvider store={store}>
    {isLive ? <PaneProvider scope={{ paneId: 'slots', view: { kind: 'conversation', session: key }, sessionKey: key }}>{controls}</PaneProvider> : controls}
  </StoreProvider>))
  expect(container.querySelector('[title="This runtime has no permission setting"]')).toBeNull()
  expect(container.textContent).toContain('Manual')
})

it('keeps the permission placeholder for a collaboration mode that declares no permissions', () => {
  const state = { ...snapshot(), draftOptions: [{ ...permissionMode, category: 'mode', description: 'How the agent works' }] }
  const store = { subscribe: () => () => {}, getSnapshot: () => state, transport: { request: async () => ({}) } } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><PermissionControl /></StoreProvider>))
  expect(container.querySelector('[title="This runtime has no permission setting"]')).not.toBeNull()
})

it('keeps a separate permission option alongside a permission mode', () => {
  const permission: ConfigOption = { id: 'approval', label: 'Approval', category: '_permissions', type: 'select',
    currentValue: 'ask', choices: [{ value: 'ask', label: 'Ask first' }] }
  const state = { ...snapshot(), draftOptions: [permission, permissionMode] }
  const store = { subscribe: () => () => {}, getSnapshot: () => state, transport: { request: async () => ({}) } } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><PermissionControl /></StoreProvider>))
  expect(container.querySelector('[title^="Permissions: Ask first"]')?.textContent).toContain('Ask first')
})

it('shows a single declared mode as a fact instead of opening a one-choice menu', () => {
  const onlyMode = {
    id: 'mode', label: 'Mode', category: 'mode', type: 'select', currentValue: 'default',
    choices: [{ value: 'default', label: 'Default' }],
  } as unknown as ConfigOption
  const state = { ...snapshot(), draftOptions: [onlyMode] }
  const store = { subscribe: () => () => {}, getSnapshot: () => state, transport: { request: async () => ({}) } } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><ModeControl /></StoreProvider>))
  expect(container.textContent).toContain('Default')
  expect(container.querySelector('[data-slot="popover-trigger"]')).toBeNull()
  expect(container.querySelector('[role="menu"]')).toBeNull()
})

it('keeps the ordinary Profile choice explanation in its title', () => {
  const profile: ConfigOption = {
    id: 'profile', label: 'Profile', category: '_profile', type: 'select', currentValue: '',
    choices: [{ value: '', label: 'None', description: 'Use the ordinary configuration unchanged.' }],
  } as unknown as ConfigOption
  const state = { ...snapshot(), draftOptions: [profile] }
  const store = { subscribe: () => () => {}, getSnapshot: () => state, transport: { request: async () => ({}) } } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><MoreControl /></StoreProvider>))
  act(() => container.querySelector<HTMLButtonElement>('button[title="More options"]')!.click())
  const none = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
    .find(item => item.querySelector('[data-menu-label]')?.textContent?.trim() === 'None')!
  expect(none.querySelector('[data-menu-hint]')).toBeNull()
  expect(none.getAttribute('title')).toBe('Use the ordinary configuration unchanged.')
})

it('shows every Permissions description on hover, and marks the risky levels with a chip', () => {
  const permissions = {
    id: 'permissions', label: 'Permissions', category: '_permissions', type: 'select', currentValue: 'workspace',
    choices: [
      { value: 'workspace', label: 'Workspace', description: 'Can work in this project.' },
      { value: 'full', label: 'Full access', risk: 'high', description: 'Can make changes anywhere.' },
      { value: 'asked', label: 'Never ask', risk: 'high', description: 'Runs without another question.' },
      { value: 'read', label: 'Read only', description: 'Can inspect files without changing them.' },
    ],
  } as unknown as ConfigOption
  const state = { ...snapshot(), draftOptions: [permissions] }
  const store = { subscribe: () => () => {}, getSnapshot: () => state, transport: { request: async () => ({}) } } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><PermissionControl /></StoreProvider>))
  // The chip says on hover what the chosen mode does, before its menu is opened.
  const chip = container.querySelector<HTMLButtonElement>('[title^="Permissions: Workspace — Can work in this project."]')!
  expect(chip).not.toBeNull()
  // A pick before the first message is the agent's default from then on.
  expect(chip.title.split('\n')[1]).toBe('New conversations with this agent start on this choice. Settings › New conversations sets it too.')
  act(() => chip.click())
  const menu = document.querySelector<HTMLElement>('[role="menu"]')!
  expect(menu.closest('[data-popup-kind]')?.getAttribute('data-menu-icons')).toBe('none')
  expect(menu.querySelector('[data-menu-icon]')).toBeNull()
  // A risky level wears a chip inside its label, so the row is found by its name alone.
  const item = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
    .find(one => one.querySelector('[data-menu-label]')?.firstChild?.textContent?.trim() === label)!
  // What each level lets through is on hover, as it is on the chip; the menu lists names (2026-12-20).
  for (const [label, line] of [['Workspace', 'Can work in this project.'], ['Full access', 'Can make changes anywhere.'],
    ['Never ask', 'Runs without another question.'], ['Read only', 'Can inspect files without changing them.']]) {
    expect(item(label!).querySelector('[data-menu-hint]')).toBeNull()
    expect(item(label!).title).toBe(line)
  }
  expect(item('Full access').title).toBe('Can make changes anywhere.')
  expect(item('Never ask').title).toBe('Runs without another question.')
  // The widest levels wear one word instead of a sentence.
  expect(item('Full access').querySelector('[data-menu-badge]')?.textContent).toBe('Risky')
  expect(item('Never ask').querySelector('[data-menu-badge]')?.textContent).toBe('Risky')
  expect(item('Workspace').querySelector('[data-menu-badge]')).toBeNull()
  expect(item('Workspace').getAttribute('aria-checked')).toBe('true')
  expect(item('Workspace').querySelector('[data-menu-trailing] svg')).not.toBeNull()
})

it('says on a running conversation’s chip which level the project’s next conversation starts on', () => {
  const key = sessionKey(agent.id, liveSession.id)
  const state: AppSnapshot = { ...snapshot(), sessions: new Map([[key, { ...liveSession, options: [permissionMode] }]]) }
  const store = { subscribe: () => () => {}, getSnapshot: () => state, transport: { request: async () => ({}) } } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}>
    <PaneProvider scope={{ paneId: 'slots', view: { kind: 'conversation', session: key }, sessionKey: key }}><PermissionControl /></PaneProvider>
  </StoreProvider>))
  const chip = container.querySelector<HTMLButtonElement>('[data-composer-track="permissions"] button')!
  expect(chip.getAttribute('aria-label')).toBe('Permissions: Manual')
  expect(chip.title.split('\n')[1]).toBe('A level no wider than the agent’s default is where this project’s next conversation starts too. Settings › New conversations sets a default for every project.')
  // The menu opens on whom the setting is for, once, as a note rather than a hint on every row (round 24).
  act(() => chip.click())
  const notes = [...document.querySelectorAll('[role="menu"] [data-menu-note]')].map(note => note.textContent)
  expect(notes[0]).toBe('For this chat.')
})

it('says in a new chat that its level comes from the project’s last chat', () => {
  const approvals = { id: 'approvals', label: 'Approvals', category: '_permissions', type: 'select', currentValue: 'on-request',
    recommendedValue: 'on-request', carefulOrder: ['untrusted', 'on-request', 'never'],
    choices: [{ value: 'untrusted', label: 'Ask for everything' }, { value: 'on-request', label: 'Agent decides' }] } as unknown as ConfigOption
  const state = { ...snapshot(), draftOptions: [approvals], draftCarried: { approvals: 'untrusted' } }
  const store = { subscribe: () => () => {}, getSnapshot: () => state, transport: { request: async () => ({}) } } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><PermissionControl /></StoreProvider>))
  const chip = container.querySelector<HTMLButtonElement>('[data-composer-track="permissions"] button')!
  expect(chip.getAttribute('aria-label')).toBe('Permissions: Ask for everything')
  expect(chip.title.split('\n')[1]).toBe('From your last chat in this project. Settings › New conversations sets a default for every project.')
  act(() => chip.click())
  expect(document.querySelector('[role="menu"]')?.textContent).toContain('From your last chat in this project.')
})

it('draws Work in for drafts and leaves its track out of a live conversation', () => {
  draw()
  expect(container.querySelector('[data-composer-track="work-in"]')).not.toBeNull()

  draw(true)
  expect(container.querySelector('[data-composer-track="work-in"]')).toBeNull()
})

it('a named permission profile keeps its description on hover and its selection state in its group', () => {
  const profile: ConfigOption = { id: 'permissions', label: 'Permissions', category: '_permissions', type: 'select', currentValue: 'ci',
    choices: [{ value: ':workspace', label: 'Workspace write' }, { value: 'ci', label: 'ci', group: 'Profiles', description: 'Checks files using the project configuration.' }] }
  const state = { ...snapshot(), draftOptions: [profile] }
  const store = { subscribe: () => () => {}, getSnapshot: () => state, transport: { request: async () => ({}) } } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><PermissionControl /></StoreProvider>))
  act(() => container.querySelector<HTMLButtonElement>('button')!.click())
  const row = document.querySelector('[role="menuitemradio"][aria-checked="true"]')!
  expect(row.textContent).not.toContain('Checks files using the project configuration.')
  expect(row.getAttribute('title')).toBe('Checks files using the project configuration.')
})

it('names no guessed default while a new conversation waits for its agent, and opens on what it is waiting for', async () => {
  // Round 17: the catalogue's default (read in another folder) showed first,
  // then the agent's own default for this folder replaced it on its own.
  const waiting = {
    health: { state: 'ready' },
    draftsBeingRead: new Set([agent.id]),
    models: [
      { id: 'small', displayName: 'Small model', reasoningLevels: [], supportsImages: false },
      { id: 'large', displayName: 'Large model', reasoningLevels: [], supportsImages: false, isDefault: true },
    ],
  } as Partial<AppSnapshot>
  draw(false, waiting)
  const model = container.querySelector<HTMLButtonElement>('[data-composer-track="model"] button')!
  expect(model.textContent).toContain('Model')
  expect(model.textContent).not.toContain('Large model')
  expect(model.title).toBe('Model and reasoning — Reading the models Agent One offers…')
  await act(async () => { model.click() })
  expect(document.body.textContent).toContain('Reading the models Agent One offers…')
  expect([...document.querySelectorAll('[role="menuitem"]')].map((row) => row.textContent)).toContain('Manage models…')
  act(() => root.unmount())
  root = createRoot(container)
  // Once the agent says what this folder starts on, that is the one name shown.
  const loaded: ConfigOption = { id: 'model', label: 'Model', category: 'model', type: 'select', currentValue: 'small',
    choices: [{ value: 'small', label: 'Small model' }, { value: 'large', label: 'Large model' }] } as unknown as ConfigOption
  draw(false, { ...waiting, draftOptions: [loaded] })
  const after = container.querySelector<HTMLButtonElement>('[data-composer-track="model"] button')!
  expect(after.textContent).toContain('Small model')
})

// iOS hands-on 12-17: an agent whose account had no usable model showed a bare "Model" with nothing to say why.
it('says plainly that the agent has no models when it refused to open a conversation for want of one', async () => {
  const said = 'Agent One has no models available. Check its sign-in or plan, then try again.'
  // Even with an empty option list answered, the control says why rather than offer nothing.
  draw(false, { health: { state: 'ready' }, runtimes: [{ ...agent, modelsUnavailable: said }], draftOptions: [] } as Partial<AppSnapshot>)
  const model = container.querySelector<HTMLButtonElement>('[data-composer-track="model"] button')!
  expect(model.textContent).toContain('No models')
  expect(model.title).toBe(`Model and reasoning — ${said}`)
  await act(async () => { model.click() })
  expect(document.body.textContent).toContain(said)
})

// Blind test round 18: reading a folder's list can take seconds, so the catalogue the desk holds is
// offered meanwhile; a pick goes through the draft setter and names itself, with no default marked.
it('offers the known models while the folder’s list is read, and a pick does not wait for it', async () => {
  // On its way for as long as this test looks.
  const setOption = vi.fn(() => new Promise<void>(() => {}))
  const state = { ...snapshot(), health: { state: 'ready' }, draftsBeingRead: new Set([agent.id]), hiddenModels: { 'agent-one': ['hidden'] }, models: [
    { id: 'small', displayName: 'Small model', reasoningLevels: [], supportsImages: false },
    { id: 'large', displayName: 'Large model', reasoningLevels: [], supportsImages: false, isDefault: true },
    { id: 'hidden', displayName: 'Hidden model', reasoningLevels: [], supportsImages: false },
  ] } as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => state, setOption } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><ModelControl /></StoreProvider>))
  const trigger = container.querySelector<HTMLButtonElement>('[data-composer-track="model"] button')!
  await act(async () => { trigger.click() })
  const rows = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  expect(rows.map((row) => row.textContent)).toEqual(['Small model', 'Large model', 'Manage models…'])
  expect(document.body.textContent).not.toContain('Default')
  await act(async () => { rows[0]!.click() })
  expect(setOption).toHaveBeenCalledWith('model', 'small')
  expect(container.querySelector('[data-composer-track="model"] button')!.textContent).toContain('Small model')
})

it('names a pick the agent refused no longer, and offers the models again', async () => {
  let refuse!: () => void
  const setOption = vi.fn(() => new Promise<void>((resolve) => { refuse = resolve }))
  const state = { ...snapshot(), health: { state: 'ready' }, draftsBeingRead: new Set([agent.id]), models: [
    { id: 'small', displayName: 'Small model', reasoningLevels: [], supportsImages: false },
    { id: 'large', displayName: 'Large model', reasoningLevels: [], supportsImages: false },
  ] } as unknown as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => state, setOption } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><ModelControl /></StoreProvider>))
  const trigger = () => container.querySelector<HTMLButtonElement>('[data-composer-track="model"] button')!
  await act(async () => { trigger().click() })
  await act(async () => { [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')][0]!.click() })
  expect(trigger().textContent).toContain('Small model')
  await act(async () => { refuse() })
  expect(trigger().textContent).not.toContain('Small model')
  await act(async () => { trigger().click() })
  expect([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((row) => row.textContent)).toEqual(['Small model', 'Large model', 'Manage models…'])
})

it('forgets an early pick when the folder changes, so another folder starts with nothing picked', async () => {
  const models = [
    { id: 'small', displayName: 'Small model', reasoningLevels: [], supportsImages: false },
    { id: 'large', displayName: 'Large model', reasoningLevels: [], supportsImages: false },
  ]
  let state = { ...snapshot(), health: { state: 'ready' }, draftsBeingRead: new Set([agent.id]), workspace: { path: '/work/one' }, models } as unknown as AppSnapshot
  const listeners = new Set<() => void>()
  const store = { subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) }, getSnapshot: () => state, setOption: vi.fn(() => new Promise<void>(() => {})) } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><ModelControl /></StoreProvider>))
  const trigger = () => container.querySelector<HTMLButtonElement>('[data-composer-track="model"] button')!
  await act(async () => { trigger().click() })
  await act(async () => { [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')][0]!.click() })
  expect(trigger().textContent).toContain('Small model')
  state = { ...state, workspace: { path: '/work/two' } } as unknown as AppSnapshot
  act(() => { for (const listener of listeners) listener() })
  expect(trigger().textContent).not.toContain('Small model')
  await act(async () => { trigger().click() })
  expect([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((row) => row.textContent)).toEqual(['Small model', 'Large model', 'Manage models…'])
})

// Blind test round 26: the waiting menu listed "Opus 5.5" twice, then the
// folder's list arrived and re-laid the open menu out under the pointer, so a
// click meant for one model picked another.
it('keeps an open waiting menu as it is when the list arrives, and lists each name once', async () => {
  const setOption = vi.fn(async () => {})
  const models = [
    { id: 'default', displayName: 'Large model', reasoningLevels: [], supportsImages: false, isDefault: true },
    { id: 'large', displayName: 'Large model', reasoningLevels: [], supportsImages: false },
    { id: 'small', displayName: 'Small model', reasoningLevels: [], supportsImages: false },
  ]
  let state = { ...snapshot(), health: { state: 'ready' }, draftsBeingRead: new Set([agent.id]), models } as unknown as AppSnapshot
  const listeners = new Set<() => void>()
  const store = { subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) }, getSnapshot: () => state, setOption } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><ModelControl /></StoreProvider>))
  const trigger = () => container.querySelector<HTMLButtonElement>('[data-composer-track="model"] button')!
  const rows = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]')].map((row) => row.textContent)
  await act(async () => { trigger().click() })
  const waiting = rows()
  expect(waiting).toEqual(['Large model', 'Small model', 'Manage models…'])

  const loaded = { id: 'model', label: 'Model', category: 'model', type: 'select', currentValue: 'large',
    choices: [{ value: 'small', label: 'Small model' }, { value: 'large', label: 'Large model' }] } as unknown as ConfigOption
  state = { ...state, draftOptions: [loaded] } as unknown as AppSnapshot
  act(() => { for (const listener of listeners) listener() })
  expect(rows()).toEqual(waiting)
  await act(async () => { [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')][1]!.click() })
  expect(setOption).toHaveBeenCalledWith('model', 'small')

  // Closed, it opens next time on the folder's own list.
  await act(async () => { trigger().click() })
  expect(document.body.textContent).not.toContain('Reading the models')
  expect(rows()).toContain('Small model')
})

it('names what a chat was last on until its agent has said what it is set to', () => {
  const chat = (lastOn?: Session['lastOn']) => {
    const live = { ...liveSession, ...(lastOn ? { lastOn } : {}) }
    draw(true, { sessions: new Map([[sessionKey(agent.id, liveSession.id), live]]) })
    const text = (track: string) => container.querySelector(`[data-composer-track="${track}"] button`)?.getAttribute('aria-label')
    return [text('model'), text('permissions')]
  }
  expect(chat({ model: 'Large model', effort: 'Low', permission: 'Workspace write' })).toEqual(['Large model Low', 'Workspace write'])
  expect(chat()).toEqual(['Model', 'Permissions'])
})

it('names a saved pick over the default while waiting', () => {
  draw(false, {
    health: { state: 'ready' },
    draftValues: { model: 'small' },
    models: [
      { id: 'small', displayName: 'Small model', reasoningLevels: [], supportsImages: false },
      { id: 'large', displayName: 'Large model', reasoningLevels: [], supportsImages: false, isDefault: true },
    ],
  } as Partial<AppSnapshot>)
  expect(container.querySelector('[data-composer-track="model"] button')?.textContent).toContain('Small model')
})

it('keeps the model control refused while its agent cannot start', () => {
  draw(false, { health: { state: 'unavailable', reason: 'notInstalled', message: 'Not installed.' } } as Partial<AppSnapshot>)
  expect(container.querySelectorAll('button[title="The runtime has not reported its settings yet"]')).toHaveLength(2)
})

it('takes no pick while the chat’s message is on its way, and says why', () => {
  const setOption = vi.fn(async () => {})
  const model: ConfigOption = { id: 'model', label: 'Model', category: 'model', type: 'select', currentValue: 'large',
    choices: [{ value: 'large', label: 'Large' }, { value: 'small', label: 'Small' }] }
  const state: AppSnapshot = { ...snapshot(), sessions: new Map(), draftOptions: [model], draftsStarting: new Map([[0, { text: 'Fix the parser' }]]) }
  const store = { subscribe: () => () => {}, getSnapshot: () => state, setOption } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><ModelControl /></StoreProvider>))
  const trigger = container.querySelector<HTMLButtonElement>('[data-composer-track="model"] button')!
  expect(trigger.textContent).toContain('Large')
  act(() => trigger.click())
  const menu = document.querySelector<HTMLElement>('[role="menu"]')!
  expect(menu.textContent).toContain('This chat is starting. Its settings can be changed once it is open.')
  const small = [...menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((one) => one.textContent?.includes('Small'))
  act(() => small?.click())
  expect(setOption).not.toHaveBeenCalled()
})
