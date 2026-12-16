import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { ConfigOption, ModelInfo, RuntimeInfo } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { ModelControl } from './ComposerControls'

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

const runtime = {
  id: 'alpha',
  name: 'Alpha',
  capabilities: {},
  presentation: { name: 'Alpha', tagline: 'An agent.' },
} as unknown as RuntimeInfo

const catalog: ModelInfo[] = [
  { id: 'default', displayName: 'Sonnet 5.5', reasoningLevels: [] },
  { id: 'sonnet', displayName: 'Sonnet 5.5', reasoningLevels: [], isDefault: true },
  { id: 'haiku', displayName: 'Haiku 4.5', reasoningLevels: [] },
] as unknown as ModelInfo[]

/** An agent that offers its default as a row of its own, beside the row it runs. */
const model = (currentValue: string): ConfigOption => ({
  id: 'model',
  label: 'Model',
  category: 'model',
  type: 'select',
  currentValue,
  choices: [
    { value: 'default', label: 'Sonnet 5.5', aliasOf: 'sonnet' },
    { value: 'sonnet', label: 'Sonnet 5.5' },
    { value: 'haiku', label: 'Haiku 4.5' },
  ],
})

const render = (options: ConfigOption[] | null, over: Partial<AppSnapshot> = {}): void => {
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    runtimes: [runtime],
    activeRuntime: runtime.id,
    draftOptions: options,
    models: catalog,
    health: { state: 'ready' },
    ...over,
  } as unknown as AppSnapshot
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    setOption: vi.fn(async () => {}),
    askSettings: vi.fn(),
    refreshCatalog: vi.fn(async () => null),
  } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><ModelControl /></StoreProvider>))
}

const trigger = (): HTMLButtonElement => document.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!

/**
 * Round 14's blind test: the trigger read "Sonnet 5.5" while the agent was
 * still starting, and "Default (recommended)" once its menu opened — one
 * model, two names. The trigger and the selected row now say the same, the
 * model is listed once, and the row a new chat starts on is chipped.
 */
it('names one model the same on the trigger, before and after the list arrives, and in the menu', () => {
  // Round 17: before the list arrives nothing is guessed — the catalogue's
  // default was read in another folder and could name another model.
  render(null)
  expect(trigger().textContent).toContain('Model')
  expect(trigger().textContent).not.toContain('Sonnet 5.5')

  render([model('default')])
  expect(trigger().textContent).toContain('Sonnet 5.5')
  act(() => { trigger().dispatchEvent(new MouseEvent('click', { bubbles: true })) })
  const rows = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
  expect(rows.map((row) => row.textContent?.trim())).toEqual(['Sonnet 5.5Default', 'Haiku 4.5'])
  expect(rows[0]!.getAttribute('aria-checked')).toBe('true')
})

it('lists two models that only share a name as two pickable rows, neither chipped', () => {
  render([{ ...model('sonnet'), choices: [
    { value: 'default', label: 'Sonnet 5.5' },
    { value: 'sonnet', label: 'Sonnet 5.5' },
    { value: 'haiku', label: 'Haiku 4.5' },
  ] } as ConfigOption])
  act(() => { trigger().dispatchEvent(new MouseEvent('click', { bubbles: true })) })
  const rows = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
  expect(rows.map((row) => row.textContent?.trim())).toEqual(['Sonnet 5.5', 'Sonnet 5.5', 'Haiku 4.5'])
  expect(rows.map((row) => row.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false'])
})

/**
 * Round 17's blind test: the chip read "Sonnet 5.5" while the agent started
 * — the catalogue's default — then "Opus 5.5" once the agent said what this
 * folder starts on. Only the person's own remembered pick is named early,
 * and that is the pick the agent then reports, so the name never changes on
 * its own.
 */
it('never names one model while waiting and another once the agent answers', () => {
  const opusDefault: ConfigOption = { ...model('default'), choices: [
    { value: 'default', label: 'Opus 5.5', aliasOf: 'opus' },
    { value: 'opus', label: 'Opus 5.5' },
    { value: 'sonnet', label: 'Sonnet 5.5' },
  ] } as ConfigOption
  render(null)
  const waiting = trigger().textContent ?? ''
  render([opusDefault])
  const loaded = trigger().textContent ?? ''
  expect(loaded).toContain('Opus 5.5')
  expect(waiting).not.toContain('Sonnet 5.5')
  expect(waiting).not.toContain('Opus 5.5')
})

/** A draft that read "Model" until the agent answered hid what Send would start on (blind test, 2026-12-15). */
it('names what the agent last answered for this project while its list is read', () => {
  const workspace = { path: '/project-a', name: 'project-a', lastOpenedAt: 0 } as unknown as AppSnapshot['workspace']
  const other = { ...workspace!, path: '/project-b', name: 'project-b' }
  const workspaces = [workspace!, other]
  const lastModels = { alpha: { '/project-a': { option: 'model', id: 'opus', label: 'Opus 5.5' } } }
  render(null, { workspace, workspaces, lastModels })
  expect(trigger().textContent).toContain('Opus 5.5')

  // Another project's answer is not this one's.
  render(null, { workspace: other, workspaces, lastModels })
  expect(trigger().textContent).toContain('Model')

  // A pick saved since is what the conversation starts on.
  render(null, { workspace, workspaces, lastModels, draftValues: { model: 'haiku' } })
  expect(trigger().textContent).toContain('Haiku 4.5')
  render(null, { workspace, workspaces, lastModels, draftValues: { model: 'unlisted' } })
  expect(trigger().textContent).not.toContain('Opus 5.5')
})
