import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { ExtensionEvent } from '@harnessdesk/protocol'

import type { TransportEvents } from '../lib/transport'
import { StoreProvider } from '../state/context'
import { AppStore } from '../state/store'
import { PluginReview } from './PluginReview'

/**
 * The install dialog a save from `harnessdesk plugin dev` opens by itself
 * when the plugin's manifest changed: the same review as any update from its
 * folder, saying why it opened, and asked once for each manifest.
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

const review = (manifestDigest: string, name = 'Demo plugin'): ExtensionEvent => ({
  type: 'plugin/review', pluginId: 'demo', name, source: '/work/demo', manifestDigest,
})

const rig = () => {
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'plugin/inspect') {
      return { id: 'demo', name: 'Demo plugin', source: { kind: 'local', path: '/work/demo' }, permissions: ['Run shell commands'], alreadyInstalled: true, manifestDigest: 'b'.repeat(64) }
    }
    if (method === 'plugin/list') return []
    return null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  const send = (event: ExtensionEvent) => act(() => handlers.onNotification({ method: 'extension', params: { event } }))
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <PluginReview />
      </StoreProvider>,
    )
  })
  return { store, request, send }
}

const dialog = () => document.querySelector('[role="dialog"]')
// The store tells its subscribers once a frame, and at the latest 32 ms after a change.
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })

it('opens the update review for the folder, says why, and installs only what it shows', async () => {
  const { request, send } = rig()
  expect(dialog()).toBeNull()
  send(review('b'.repeat(64)))
  await settle()
  expect(dialog()?.textContent).toContain('Update from source')
  expect(dialog()?.textContent).toContain('Demo plugin changed what it asks for. The new code loads once you agree here.')
  expect(dialog()?.textContent).toContain('Run shell commands')
  expect(request).toHaveBeenCalledWith('plugin/inspect', { specifier: '/work/demo' })
  expect(request.mock.calls.some(([method]) => method === 'plugin/install'), 'nothing is installed before the person agrees').toBe(false)
  // It opens by itself, maybe while the person types: a key pressed then must not install.
  expect(document.activeElement?.tagName, 'the focus is not on a button').not.toBe('BUTTON')

  const install = [...document.querySelectorAll('button')].find((button) => button.textContent === 'Install and enable')!
  act(() => install.click())
  await settle()
  await settle()
  expect(request).toHaveBeenCalledWith('plugin/install', { specifier: '/work/demo', manifestDigest: 'b'.repeat(64) })
  expect(dialog()).toBeNull()
})

it('says why with nothing in the plugin’s name hidden', async () => {
  const { send } = rig()
  send(review('b'.repeat(64), 'Demo\u202e plugin'))
  await settle()
  expect(dialog()?.textContent).toContain('Demo\\u202e plugin changed what it asks for.')
})

it('asks once for each manifest: closed, the same one is not put again, and a newer one is', async () => {
  const { send } = rig()
  send(review('b'.repeat(64)))
  await settle()
  const back = [...document.querySelectorAll('button')].find((button) => button.textContent === 'Back')!
  act(() => back.click())
  const cancel = [...document.querySelectorAll('button')].find((button) => button.textContent === 'Cancel')!
  act(() => cancel.click())
  await settle()
  expect(dialog()).toBeNull()

  send(review('b'.repeat(64)))
  await settle()
  expect(dialog(), 'the same manifest again, after the person closed it').toBeNull()

  send(review('c'.repeat(64)))
  await settle()
  expect(dialog()?.textContent).toContain('Update from source')
})

it('a plugin\'s own process cannot raise it: only the host\'s event does', async () => {
  // The extension host drops any event type a plugin process sends that it does
  // not know (`#checkedEvent`), so the event reaching the window is the host's.
  // Here the window shows nothing for an event that is not a review.
  const { send } = rig()
  send({ type: 'extension/log', owner: 'demo' as never, level: 'info', message: 'plugin/review' })
  await settle()
  expect(dialog()).toBeNull()
})
