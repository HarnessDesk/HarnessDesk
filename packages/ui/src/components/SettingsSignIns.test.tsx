import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { SavedSignIns } from './SettingsSignIns'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('adds, replaces and removes a saved sign-in without printing either secret', async () => {
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  const snapshot = emptySnapshot()
  const empty = { items: [], available: true, protection: 'test' }
  const site = 'staging.acme.dev'
  const username = 'jane@acme.dev'
  const saved = { ...empty, items: [{ id: 'one', site, label: site, username, hasCode: true, createdAt: 1, lastUsed: 42 }] }
  const store = {
    subscribe: () => () => {}, getSnapshot: () => snapshot,
    listSignIns: vi.fn(async () => empty), addSignIn: vi.fn(async () => saved),
    replaceSignIn: vi.fn(async () => saved), removeSignIn: vi.fn(async () => empty),
  }
  const click = async (text: string) => act(async () => {
    const item = [...document.querySelectorAll<HTMLElement>('button,[role=menuitem]')].find(node => node.textContent === text)
    expect(item, text).toBeTruthy()
    item!.click()
  })
  const menu = async () => act(async () => container.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click())
  const type = async (index: number, text: string) => act(async () => {
    const input = document.querySelectorAll<HTMLInputElement>('[role=dialog] input')[index]!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  try {
    await act(async () => root.render(<StoreProvider store={store as unknown as AppStore}><SavedSignIns /></StoreProvider>))
    expect(container.textContent).toContain('No saved sign-ins')
    await click('Add…')
    await type(0, 'http://staging.acme.dev')
    expect(document.body.textContent).toContain('HTTPS')
    await type(0, 'https://STAGING.acme.dev/login')
    expect(document.body.textContent).toContain(site)
    await type(1, username)
    await type(2, 'fake password')
    await type(3, 'JBSWY3DPEHPK3PXP')
    expect(document.querySelectorAll('input[type=password]')).toHaveLength(2)
    expect(document.body.textContent).not.toMatch(/fake password|JBSW/)
    store.addSignIn.mockRejectedValueOnce(new Error('fake password JBSWY3DPEHPK3PXP'))
    await click('Save sign-in')
    expect(document.body.textContent).toContain('Could not save this sign-in')
    expect(document.body.textContent).not.toMatch(/fake password|JBSW/)
    await click('Save sign-in')
    expect(store.addSignIn).toHaveBeenCalledTimes(2)
    expect(container.textContent).toContain(username)
    expect(container.textContent).toMatch(/One-time code.*Last used/)
    await menu()
    await click('Replace password…')
    expect(document.querySelector<HTMLInputElement>('input[type=password]')?.value).toBe('')
    await type(0, 'replacement')
    await click('Replace password')
    expect(store.replaceSignIn).toHaveBeenCalledWith('one', 'replacement')
    await menu()
    await click('Remove…')
    await click('Remove sign-in')
    expect(store.removeSignIn).toHaveBeenCalledWith('one')
    expect(container.textContent).toContain('No saved sign-ins')
    const unavailable = { ...store, listSignIns: async () => ({ ...empty, available: false, protection: 'Encrypted storage unavailable' }) }
    await act(async () => root.render(<StoreProvider store={unavailable as unknown as AppStore}><SavedSignIns /></StoreProvider>))
    expect(container.textContent).toContain('Encrypted storage unavailable')
    expect(container.querySelector('button')?.disabled).toBe(true)
  } finally { act(() => root.unmount()); container.remove() }
})
