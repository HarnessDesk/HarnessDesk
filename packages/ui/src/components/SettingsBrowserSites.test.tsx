import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { BrowserSitesChange, BrowserSitesView } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { BrowserSitesSection } from './SettingsBrowserSites'

/**
 * Settings › Browser › Sites: the local default, every site always allowed
 * or blocked, each removable, and a way to add one by hand.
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

const VIEW: BrowserSitesView = {
  allowLocal: true,
  rules: [
    { site: 'example.com', label: 'example.com', kind: 'site', decision: 'allow', at: 2 },
    { site: 'acme.dev', label: 'acme.dev', kind: 'site', decision: 'block', at: 1 },
    { site: 'example.com', label: 'example.com', kind: 'download', decision: 'allow', at: 0 },
  ],
}

/** The host's answer to each change, applied to what it last said. */
const apply = (view: BrowserSitesView, change: BrowserSitesChange): BrowserSitesView => {
  if ('allowLocal' in change) return { ...view, allowLocal: change.allowLocal }
  if ('dismissReset' in change) {
    const { reset: _reset, ...rest } = view
    return rest
  }
  if ('remove' in change) return { ...view, rules: view.rules.filter((rule) => !(rule.site === change.remove.site && rule.kind === change.remove.kind)) }
  return { ...view, rules: [{ ...change.add, label: change.add.site, at: 3 }, ...view.rules] }
}

const mount = async (first: BrowserSitesView = VIEW) => {
  let view = first
  const snapshot = emptySnapshot()
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    loadBrowserSites: vi.fn(async () => view),
    changeBrowserSites: vi.fn(async (change: BrowserSitesChange) => (view = apply(view, change))),
  } as unknown as AppStore & { changeBrowserSites: ReturnType<typeof vi.fn> }
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <BrowserSitesSection />
      </StoreProvider>,
    )
  })
  return store
}

const rows = (): string[] =>
  [...container.querySelectorAll('[aria-label="Sites"] > *')].map((row) => row.textContent ?? '')

it('lists every rule with its state, and the local default first', async () => {
  await mount()
  const texts = rows()
  expect(texts[0]).toContain('Allow local sites without asking')
  expect(texts.some((text) => text.includes('example.com') && text.includes('Always allowed'))).toBe(true)
  expect(texts.some((text) => text.includes('acme.dev') && text.includes('Blocked'))).toBe(true)
  expect(texts.some((text) => text.includes('example.com') && text.includes('Downloads allowed'))).toBe(true)
  const local = container.querySelector<HTMLElement>('[aria-label="Allow local sites without asking"]')!
  expect(local.getAttribute('aria-checked')).toBe('true')
})

it('removes a rule, and turns the local default off', async () => {
  const store = await mount()
  const remove = container.querySelector<HTMLButtonElement>('button[aria-label="Remove acme.dev"]')!
  await act(async () => remove.click())
  expect(store.changeBrowserSites).toHaveBeenCalledWith({ remove: { site: 'acme.dev', kind: 'site' } })
  expect(rows().some((text) => text.includes('acme.dev'))).toBe(false)

  const local = container.querySelector<HTMLElement>('[aria-label="Allow local sites without asking"]')!
  await act(async () => local.click())
  expect(store.changeBrowserSites).toHaveBeenCalledWith({ allowLocal: false })
})

it('adds a site typed the way an address bar takes it, and refuses one it cannot read', async () => {
  const store = await mount()
  const input = container.querySelector<HTMLInputElement>('input[aria-label="Site to always allow or block"]')!
  const [allow, block] = [...container.querySelectorAll<HTMLButtonElement>('form[aria-label="Add a site"] button')]
  expect(allow!.disabled).toBe(true)

  const type = async (value: string) => {
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  await type('https://shop.example.com/cart')
  expect(allow!.disabled).toBe(false)
  await act(async () => block!.click())
  expect(store.changeBrowserSites).toHaveBeenCalledWith({ add: { site: 'shop.example.com', kind: 'site', decision: 'block' } })
  expect(input.value).toBe('')
  expect(rows().some((text) => text.includes('shop.example.com') && text.includes('Blocked'))).toBe(true)

  await type('not a site at all')
  expect(input.getAttribute('aria-invalid')).toBe('true')
  expect(allow!.disabled).toBe(true)
})

it('holds the switch still on a store with no host to ask', async () => {
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <BrowserSitesSection />
      </StoreProvider>,
    )
  })
  // The switch is drawn but cannot be moved until the host has answered.
  const local = container.querySelector<HTMLElement>('[aria-label="Allow local sites without asking"]')!
  expect(local.hasAttribute('disabled') || local.getAttribute('aria-disabled') === 'true').toBe(true)
})

it('says when an unreadable list was set aside, until the person dismisses it', async () => {
  const store = await mount({ allowLocal: true, rules: [], reset: { at: 1, file: 'browser-sites.json.corrupt-1' } })
  const banner = (): HTMLElement | null =>
    [...container.querySelectorAll<HTMLElement>('*')].find((node) => node.textContent?.startsWith('The standing answers were reset')) ?? null
  expect(banner()).not.toBeNull()
  expect(container.textContent).toContain('browser-sites.json.corrupt-1')
  const dismiss = container.querySelector<HTMLElement>('button[aria-label^="Dismiss"]')
  expect(dismiss).not.toBeNull()
  await act(async () => dismiss!.click())
  expect(store.changeBrowserSites).toHaveBeenCalledWith({ dismissReset: true })
  expect(container.textContent).not.toContain('The standing answers were reset')
})

it('draws no notice over a list that read cleanly', async () => {
  await mount()
  expect(container.textContent).not.toContain('The standing answers were reset')
})
