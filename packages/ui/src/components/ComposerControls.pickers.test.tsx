import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { ConfigOption, RuntimeInfo } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { ModelControl } from './ComposerControls'

/**
 * The model picker draws with the system's parts, never its own: the trigger's
 * words are text roles, the long list's filter is the shared `MenuSearch`, and
 * an available update is one row whose title keeps its install command.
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
  document.body.innerHTML = ''
})

const codex: RuntimeInfo = {
  id: 'codex',
  name: 'Codex',
  version: 'codex-cli 0.154.0',
  update: { version: '0.155.0', command: 'npm i -g @openai/codex@latest' },
  capabilities: {},
  presentation: { name: 'Codex' },
} as unknown as RuntimeInfo

const NAMES = ['Terra', 'Sol', 'Luna', 'Nova', 'Vega', 'Rigel', 'Deneb', 'Altair', 'Sirius', 'Codex One', 'Codex Two', 'Polaris', 'Castor', 'Pollux']

const options: ConfigOption[] = [
  {
    id: 'model',
    label: 'Model',
    category: 'model',
    type: 'select',
    currentValue: 'terra',
    choices: NAMES.map((label) => ({ value: label.toLowerCase().replace(' ', '-'), label })),
  },
  {
    id: 'effort',
    label: 'Reasoning effort',
    category: 'thought_level',
    type: 'select',
    currentValue: 'high',
    choices: [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }],
  },
] as unknown as ConfigOption[]

const frame = () => act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 30))
})

const mount = async (draftOptions = options, inComposer = false) => {
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    runtimes: [codex],
    activeRuntime: codex.id,
    draftOptions,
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
        {inComposer ? (
          <div data-slot="composer">
            <textarea data-slot="composer-text" aria-label="Message" />
            <ModelControl />
          </div>
        ) : <ModelControl />}
      </StoreProvider>,
    )
  })
  return store
}

const trigger = () => document.querySelector<HTMLButtonElement>('[data-composer-track="model"] button')!

const open = async () => {
  act(() => trigger().dispatchEvent(new MouseEvent('click', { bubbles: true })))
  await frame()
}

const row = (name: string): HTMLElement =>
  [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((one) => one.textContent?.includes(name))!

const searchFor = (field: HTMLInputElement, value: string) => {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setValue.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('names the model in the row role and its effort in the muted ink', async () => {
  await mount()
  const words = [...trigger().querySelectorAll<HTMLElement>('[data-slot="text"]')]
  const model = words.find((one) => one.textContent === 'Terra')
  const effort = words.find((one) => one.textContent === 'High')
  expect(model?.getAttribute('data-role')).toBe('row')
  expect(effort?.getAttribute('data-ink')).toBe('muted')
})

it('searches every offered model from the first menu and Enter picks the match', async () => {
  const store = await mount()
  await open()
  const search = document.querySelector<HTMLElement>('[data-slot="search"]')
  expect(search?.closest('[data-menu-search]')).not.toBeNull()
  expect(search?.getAttribute('data-size')).toBe('compact')
  const field = search!.querySelector('input')!

  // The menu takes a letter to jump to the row it starts; inside the field it must not.
  const letter = new KeyboardEvent('keydown', { key: 'c', bubbles: true, cancelable: true })
  act(() => { field.dispatchEvent(letter) })
  expect(letter.defaultPrevented).toBe(false)

  searchFor(field, 'codex')
  const shown = [...document.querySelectorAll('[role="menuitemradio"]')].map((one) => one.textContent?.trim())
  expect(shown).toContain('Codex One')
  expect(shown).not.toContain('Polaris')

  act(() => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
  expect(store.setOption).toHaveBeenCalledWith('model', 'codex-one')
})

const openFilter = async () => {
  await open()
  return document.querySelector<HTMLElement>('[data-slot="search"] input') as HTMLInputElement
}

it.each(['Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'Home', 'End'])('keeps %s in the filter: the field edits, the flyout stays', async (key) => {
  await mount()
  const field = await openFilter()
  act(() => field.focus())
  // The key is the field's alone: neither the menu nor anything past it hears it.
  const past = vi.fn()
  document.addEventListener('keydown', past)
  const press = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  act(() => { field.dispatchEvent(press) })
  document.removeEventListener('keydown', past)
  await frame()
  await frame()
  expect(press.defaultPrevented).toBe(false)
  expect(past).not.toHaveBeenCalled()
  expect(trigger().getAttribute('aria-expanded')).toBe('true')
  expect(document.activeElement).toBe(field)
})

it('leaves ↓ with the menu: it moves from the field to a row', async () => {
  await mount()
  const field = await openFilter()
  act(() => field.focus())
  act(() => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
  await frame()
  expect(document.activeElement).not.toBe(field)
})

it('keeps an available update as one row, with the install command in its title', async () => {
  await mount()
  await open()
  const update = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(one => one.querySelector('[data-menu-label]')?.textContent?.trim() === `Update ${codex.presentation.name} to ${codex.update?.version}`)
  expect(update).toBeDefined()
  expect(update?.closest('[data-popup-kind]')?.getAttribute('data-menu-icons')).toBe('none')
  expect(update?.querySelector('[data-menu-icon]')).toBeNull()
  expect(update?.getAttribute('title')).toBe(codex.update?.command)
  expect(update?.querySelector('[data-menu-hint]')).toBeNull()
  expect(document.querySelector('[data-testid="runtime-update"]')).toBeNull()
  expect(document.querySelector('[data-slot="code-text"]')).toBeNull()
})
it.each([5, 6])('offers a direct search once the model list folds (%s choices)', async count => {
  const choices = NAMES.slice(0, count).map((label, at) => ({
    label, value: label.toLowerCase(), ...(at === 0 ? { disabled: 'Unavailable here.' } : {}),
  }))
  const store = await mount([{ ...options[0], choices } as ConfigOption, options[1]!])
  await open()
  const field = document.querySelector<HTMLInputElement>('[data-menu-search] input')
  if (count === 5) { expect(field).toBeNull(); return }
  expect(field).not.toBeNull()
  searchFor(field!, 'e')
  act(() => field!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  expect(store.setOption).toHaveBeenCalledWith('model', 'vega')
})

it.each(['', '   '])('preserves the current model when confirming an empty search (%j)', async query => {
  const store = await mount([{ ...options[0], currentValue: 'luna' } as ConfigOption])
  const field = await openFilter()
  searchFor(field, query)
  act(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  await frame()
  expect(store.setOption).not.toHaveBeenCalled()
  expect(trigger().getAttribute('aria-expanded')).toBe('false')
})

it('lets the input method finish composing a model search before Enter selects a match', async () => {
  const store = await mount()
  const field = await openFilter()
  searchFor(field, 'sol')
  act(() => field.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Enter', isComposing: true, bubbles: true, cancelable: true,
  })))
  await frame()
  expect(store.setOption).not.toHaveBeenCalled()
  expect(trigger().getAttribute('aria-expanded')).toBe('true')
  expect(document.activeElement).toBe(field)
})

it('keeps the selection when the model setting is disabled', async () => {
  const store = await mount([{ ...options[0], disabled: 'Locked for this turn.' } as ConfigOption])
  await open()
  const field = document.querySelector<HTMLInputElement>('[data-menu-search] input')
  expect(field).not.toBeNull()
  searchFor(field!, 'sol')
  act(() => field!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  expect(store.setOption).not.toHaveBeenCalled()
})

it('says a refused model setting once, above its choices, not under each of them', async () => {
  await mount([{ ...options[0], disabled: 'Locked for this turn.' } as ConfigOption])
  await open()
  const notes = [...document.querySelectorAll<HTMLElement>('[data-menu-note]')].filter(note => note.textContent === 'Locked for this turn.')
  expect(notes).toHaveLength(1)
  const choices = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
  expect(choices.length).toBeGreaterThan(1)
  for (const choice of choices) {
    expect(choice.getAttribute('aria-disabled')).toBe('true')
    expect(choice.querySelector('[data-menu-hint]')).toBeNull()
    expect(choice.getAttribute('aria-describedby')).toBe(notes[0]!.id)
  }
})

it('keeps named effort choices compact while preserving their explanation and selection', async () => {
  const store = await mount([options[0]!, {
    id: 'effort', label: 'Reasoning effort', description: 'How hard the model thinks before answering.', category: 'thought_level', type: 'select', currentValue: 'low',
    choices: [
      { value: 'low', label: 'Low', description: 'Less reasoning for quicker replies.' },
      { value: 'high', label: 'High', description: 'More reasoning for difficult tasks.' },
    ],
  }])
  await open()
  const effort = row('Reasoning effort')
  expect(effort.title).toBe('How hard the model thinks before answering.')
  act(() => effort.focus())
  act(() => effort.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
  await frame()
  const high = row('High')
  expect(high.querySelector('[data-menu-hint]')).toBeNull()
  expect(high.title).toBe('More reasoning for difficult tasks.')
  act(() => high.click())
  expect(store.setOption).toHaveBeenCalledWith('effort', 'high')
})

it('hands the keyboard back to the message once a model is chosen, so typing goes on (priya-04)', async () => {
  const store = await mount(options, true)
  const text = document.querySelector<HTMLTextAreaElement>('[data-slot="composer-text"]')!

  act(() => trigger().focus())
  await open()
  const sol = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(one => one.textContent?.trim() === 'Sol')!
  act(() => sol.focus())
  act(() => sol.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  await frame()
  await frame()
  expect(store.setOption).toHaveBeenCalledWith('model', 'sol')
  expect(document.activeElement).toBe(text)

  // Escape leaves the menu without choosing: the keyboard stays on the picker.
  act(() => trigger().focus())
  await open()
  act(() => { document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  await frame()
  await frame()
  expect(document.activeElement).toBe(trigger())
})
