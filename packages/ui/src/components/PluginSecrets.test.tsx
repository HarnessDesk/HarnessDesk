import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

import { NO_PERMISSIONS, type PluginInstance, type PluginSecretStatus, type PluginSecretsView } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { PluginSecrets } from './PluginSecrets'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/*
 * A plugin's secrets on its page. Each kind gets its own fields, every value
 * field is entered without being shown, and once saved the page says only
 * that it is set, whose it is and its role. Values here are stand-ins typed
 * for the test.
 */

const TOKEN = 'fake-token-for-the-form' // hd-secrets-ok: a stand-in typed for this test
const PASSWORD = 'fake-password-for-the-form' // hd-secrets-ok: a stand-in typed for this test
const KEY = '-----BEGIN PRIVATE KEY-----\nfake-key-body\n-----END PRIVATE KEY-----' // hd-secrets-ok: not a key, a stand-in typed for this test
const SERVICE_ACCOUNT = '{"client_email":"deploy@acme.dev","private_key":"fake-json-key"}' // hd-secrets-ok: a stand-in typed for this test

const declared: PluginSecretStatus[] = [
  { name: 'deploy', label: 'Deploy token', kind: 'bearer', set: false },
  { name: 'ci', label: 'CI login', kind: 'basic', set: false },
  { name: 'asc', label: 'App Store Connect', kind: 'asc-jwt', set: false, hosts: ['api.appstoreconnect.apple.com'] },
  { name: 'play', label: 'Google Play', kind: 'google-service-account', set: false },
]

const plugin = {
  instanceId: 'acme-deploy#installed',
  identity: { id: 'acme-deploy', name: 'Acme deploy', source: { kind: 'local', path: '/p' } },
  state: { type: 'active' },
  permissions: { ...NO_PERMISSIONS, secrets: declared.map(({ name, label, kind }) => ({ name, label, kind })) },
} as unknown as PluginInstance

const viewOf = (items: PluginSecretStatus[], available = true): PluginSecretsView => ({ pluginId: 'acme-deploy', items, protection: 'test', available })

const harness = async (view: PluginSecretsView) => {
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  const snapshot = emptySnapshot()
  let current = view
  const store = {
    subscribe: () => () => {}, getSnapshot: () => snapshot,
    listPluginSecrets: vi.fn(async () => current),
    setPluginSecret: vi.fn(async (input: { name: string; owner: 'person' | 'lead'; role: string }) => {
      current = viewOf(current.items.map(one => one.name === input.name
        ? { ...one, set: true, owner: input.owner, ...(input.role ? { role: input.role } : {}) } : one))
      return current
    }),
    removePluginSecret: vi.fn(async (_: string, name: string) => {
      current = viewOf(current.items.map(one => one.name === name ? { name: one.name, label: one.label, kind: one.kind, set: false } : one))
      return current
    }),
  }
  await act(async () => root.render(<StoreProvider store={store as unknown as AppStore}><PluginSecrets plugin={plugin} /></StoreProvider>))
  const click = async (text: string) => act(async () => {
    const item = [...document.querySelectorAll<HTMLElement>('button,[role=menuitem],[role=radio]')].find(node => node.textContent === text)
    expect(item, text).toBeTruthy()
    item!.click()
  })
  const row = (label: string) => [...container.querySelectorAll<HTMLElement>('[data-slot="row"]')].find(one => one.textContent?.includes(label))!
  const enter = async (label: string) => act(async () => {
    ;[...row(label).querySelectorAll('button')].find(one => one.textContent === 'Enter…')!.click()
  })
  const inputs = () => [...document.querySelectorAll<HTMLInputElement>('[role=dialog] input:not([type=file])')]
  const choose = async (value: string) => act(async () => {
    const select = document.querySelector<HTMLSelectElement>('[role=dialog] select')!
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, value)
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  const type = async (index: number, text: string) => act(async () => {
    const input = inputs()[index]!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const close = () => { act(() => root.unmount()); container.remove() }
  return { container, store, click, row, enter, inputs, type, choose, close }
}

it('each kind asks for its own fields, every value hidden', async () => {
  const page = await harness(viewOf(declared))
  try {
    const shapes: Record<string, string[]> = {}
    for (const label of ['Deploy token', 'CI login', 'App Store Connect', 'Google Play']) {
      await page.enter(label)
      shapes[label] = page.inputs().map(one => one.type)
      expect(document.querySelectorAll('[role=dialog] input[type=file]').length, label).toBe(label === 'App Store Connect' || label === 'Google Play' ? 1 : 0)
      await page.click('Cancel')
    }
    // The last input of each is the role.
    expect(shapes).toEqual({
      'Deploy token': ['password', 'text'],
      'CI login': ['text', 'password', 'text'],
      'App Store Connect': ['text', 'text', 'password', 'text'],
      'Google Play': ['password', 'text'],
    })
  } finally { page.close() }
})

it('saves, replaces and removes a secret, and shows no value at any point', async () => {
  const page = await harness(viewOf(declared))
  try {
    expect(page.row('Deploy token').textContent).toContain('Not set')
    expect(page.row('App Store Connect').getAttribute('title') ?? page.row('App Store Connect').innerHTML).toContain('api.appstoreconnect.apple.com')
    await page.enter('Deploy token')
    const saveButton = () => [...document.querySelectorAll<HTMLButtonElement>('[role=dialog] button')].find(one => one.textContent === 'Save')
    expect(saveButton()?.disabled).toBe(true)
    await page.type(0, 'short')
    expect(document.body.textContent).toContain('At least 8 characters.')
    expect(saveButton()?.disabled).toBe(true)
    await page.type(0, TOKEN)
    await page.choose('lead')
    await page.type(1, 'App Manager')
    page.store.setPluginSecret.mockRejectedValueOnce(new Error(`refused ${TOKEN}`))
    await page.click('Save')
    expect(document.body.textContent).toContain('Could not save this secret')
    expect(document.body.textContent).not.toContain(TOKEN)
    await page.click('Save')
    expect(page.store.setPluginSecret).toHaveBeenLastCalledWith({ pluginId: 'acme-deploy', name: 'deploy', value: { kind: 'bearer', token: TOKEN }, owner: 'lead', role: 'App Manager' })
    expect(document.querySelector('[role=dialog]')).toBeNull()
    expect(page.row('Deploy token').textContent).not.toContain('Not set')
    expect(page.row('Deploy token').textContent).toContain('Token · The Lead’s · App Manager')

    await act(async () => page.row('Deploy token').querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click())
    await page.click('Replace…')
    expect(page.inputs()[0]?.value, 'a replace starts empty: the value never comes back').toBe('')
    await page.type(0, `${TOKEN}-2`)
    await page.choose('person')
    await page.click('Replace')
    expect(page.store.setPluginSecret).toHaveBeenLastCalledWith(expect.objectContaining({ owner: 'person', role: 'App Manager' }))
    expect(page.row('Deploy token').textContent).toContain('Yours · App Manager')

    await page.enter('CI login')
    await page.type(0, 'jane')
    await page.type(1, PASSWORD)
    await page.click('Save')
    expect(page.store.setPluginSecret).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'ci', value: { kind: 'basic', username: 'jane', password: PASSWORD } }))

    await page.enter('App Store Connect')
    await page.type(0, ' issuer-acme ')
    await page.type(1, 'KEY0ACME01')
    await page.type(2, KEY)
    await page.click('Save')
    expect(page.store.setPluginSecret).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'asc', value: { kind: 'asc-jwt', issuerId: 'issuer-acme', keyId: 'KEY0ACME01', privateKey: KEY.replace(/\n/g, '') } }))
    // A single-line field drops the key's line breaks; the host lays the PEM out again.

    for (const value of [TOKEN, PASSWORD, 'fake-key-body']) expect(document.body.innerHTML).not.toContain(value)

    await act(async () => page.row('Deploy token').querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click())
    await page.click('Remove…')
    await page.click('Remove secret')
    expect(page.store.removePluginSecret).toHaveBeenCalledWith('acme-deploy', 'deploy')
    expect(page.row('Deploy token').textContent).toContain('Not set')
  } finally { page.close() }
})

it('a key file is read in the window and named, not shown', async () => {
  const page = await harness(viewOf(declared))
  try {
    await page.enter('Google Play')
    const picker = document.querySelector<HTMLInputElement>('[role=dialog] input[type=file]')!
    const file = new File([SERVICE_ACCOUNT], 'play-key.json', { type: 'application/json' })
    Object.defineProperty(picker, 'files', { value: [file], configurable: true })
    await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(document.body.textContent).toContain('From play-key.json')
    expect(document.body.innerHTML).not.toContain('fake-json-key')
    await page.click('Save')
    expect(page.store.setPluginSecret).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'play', value: { kind: 'google-service-account', serviceAccount: SERVICE_ACCOUNT } }))
  } finally { page.close() }
})

it('a host that cannot encrypt offers no way to enter one', async () => {
  const page = await harness(viewOf(declared, false))
  try {
    expect(page.container.textContent).toContain('Cannot store secrets with the current protection (test)')
    const enter = [...page.row('Deploy token').querySelectorAll('button')].find(one => one.textContent === 'Enter…')!
    expect(enter.disabled).toBe(true)
  } finally { page.close() }
})
