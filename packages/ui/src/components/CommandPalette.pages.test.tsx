import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { CommandPalette } from './CommandPalette'

/**
 * Every settings page can be reached from ⌘K (#104). The pages are keyed by
 * section, so one left out doesn't compile; the Archive is the one on purpose,
 * offered in the Actions group under its own name, and this pins that typing
 * "archive" reaches it. Profile is the other page not called by its nav row,
 * which carries your name: it is found by the words someone looking for it
 * would type.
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

const mount = async (
  patch: Partial<AppSnapshot> = {},
): Promise<{ openSettings: ReturnType<typeof vi.fn>; openAgents: ReturnType<typeof vi.fn> }> => {
  const request = vi.fn(async () => ({ data: [], nextCursor: null }))
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    runtimes: [],
    history: [],
    ...patch,
  } as AppSnapshot
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    loadAgents: async () => {},
    transport: { request },
    openSession: vi.fn(async () => {}),
  } as unknown as AppStore
  const openSettings = vi.fn()
  const openAgents = vi.fn()
  const host = { close: () => {}, chooseFolder: () => {}, openSettings, openUsage: () => {}, openAgents, openFrontDoor: () => {} }
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <CommandPalette host={host} />
      </StoreProvider>,
    )
  })
  return { openSettings, openAgents }
}

const type = (value: string): void => {
  const field = document.body.querySelector<HTMLInputElement>('[aria-label="Command palette"] input')
  if (!field) throw new Error('no palette input')
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const choose = async (label: string): Promise<void> => {
  await act(async () => {})
  const option = [...document.body.querySelectorAll<HTMLElement>('[aria-label="Command palette"] [role="option"]')].find((one) => one.textContent?.includes(label))
  expect(option, `an option for ${label}`).toBeTruthy()
  act(() => option!.click())
}

it('typing "archive" reaches the Archive page', async () => {
  const { openSettings } = await mount()
  type('archive')
  await choose('Archive')
  expect(openSettings).toHaveBeenCalledWith('archive')
})

it('Profile, whose nav row carries your name, is reached by what someone would call it', async () => {
  for (const query of ['profile', 'nickname', 'display name', 'picture']) {
    const { openSettings } = await mount()
    type(query)
    await choose('Settings › Account')
    expect(openSettings).toHaveBeenCalledWith('profile')
    act(() => root.unmount())
    root = createRoot(container)
  }
})

it('a settings page is reached by the name on its nav row', async () => {
  const { openSettings } = await mount()
  type('appearance')
  await choose('Settings › Appearance')
  expect(openSettings).toHaveBeenCalledWith('appearance')
})

it('Skills searches reach Customize once, including the runtime’s command label', async () => {
  // Every ACP agent calls it "Skills & commands", and so does the Settings nav.
  const runtime = { id: 'gemini', name: 'gemini', presentation: { name: 'Gemini CLI', skillsLabel: 'Skills & commands' } }
  const { openSettings } = await mount({ runtimes: [runtime], activeRuntime: 'gemini' } as unknown as Partial<AppSnapshot>)
  type('skills & commands')
  const labels = [...document.body.querySelectorAll('[role="option"]')].map(one => one.textContent)
  expect(labels.filter(label => label?.includes('Customize'))).toHaveLength(1)
  expect(labels.some(label => label?.includes('Settings › Skills'))).toBe(false)
  await choose('Customize')
  expect(openSettings).toHaveBeenCalledWith('library')
})

it('Agents opens the window, never Settings — it is not one of the settings pages', async () => {
  const { openAgents, openSettings } = await mount()
  type('agents')
  await choose('Agents')
  expect(openAgents).toHaveBeenCalledWith()
  expect(openSettings).not.toHaveBeenCalled()
})

it('history import keywords reach the Imported settings section', async () => {
  const { openSettings } = await mount()
  type('past conversations')
  await choose('Settings › Imported')
  expect(openSettings).toHaveBeenCalledWith('history')
})

it.each(['storage', 'disk', 'space', 'clean up', 'cache'])('finds Storage by %s', async query => {
  const { openSettings } = await mount()
  type(query)
  await choose('Storage')
  expect(openSettings).toHaveBeenCalledWith('storage')
})

it.each([false, true])('Settings › Lead remains available in the palette with capability=%s', async leadAvailable => {
  await mount({ leadAvailable }); type('lead')
  await act(async () => {})
  const options = [...document.body.querySelectorAll('[role="option"]')].filter(node => node.textContent?.includes('Settings › Lead'))
  expect(options).toHaveLength(1)
})

it.each([['desk name', 'General', 'general'], ['rename', 'General', 'general'], ['app icon', 'Appearance', 'appearance'], ['dock icon', 'Appearance', 'appearance']])('finds the distinct %s setting', async (query, label, section) => {
 const { openSettings } = await mount(); type(query); await choose(`Settings › ${label}`); expect(openSettings).toHaveBeenCalledWith(section)
})

it.each(['connect a phone', 'pair phone', 'iphone'])('"%s" reaches Connect a phone, which opens Settings › Mobile', async query => {
  const { openSettings } = await mount()
  type(query)
  await choose('Connect a phone')
  expect(openSettings).toHaveBeenCalledWith('phone')
})
