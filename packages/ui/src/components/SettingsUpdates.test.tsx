import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { AppUpdateFact } from '../lib/desktop'
import { UpdatesSection } from './SettingsUpdates'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove(); delete (window as { harnessdesk?: unknown }).harnessdesk })

const FACT: AppUpdateFact = { label: 'Check for Updates…', enabled: true, version: '0.8.0', line: 'stable', checkedAt: null }
const mount = async (first: AppUpdateFact | null, save: (line: string) => Promise<unknown> = async () => null) => {
  let push: (fact: AppUpdateFact | null) => void = () => {}
  const setUpdateLine = vi.fn(async (line: 'stable' | 'beta') => { await save(line); push({ ...first!, line }); return null }), appUpdateAction = vi.fn()
  ;(window as { harnessdesk?: unknown }).harnessdesk = { readAppUpdate: async () => first,
    onAppUpdate: (receive: typeof push) => { push = receive; return () => {} }, setUpdateLine, appUpdateAction }
  await act(async () => root.render(<UpdatesSection />))
  return { setUpdateLine, appUpdateAction }
}
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent?.trim() === name)!
const choose = async (name: string) => {
  await act(async () => document.querySelector<HTMLElement>('button[title="Updates to get"]')!.click())
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role^="menuitem"], [role="option"]')].find(one => one.textContent?.includes(name))!.click())
}

it('is absent where the app does not update itself', async () => {
  await mount(null)
  expect(host.textContent).toBe('')
  await mount({ label: 'Check for Updates…', enabled: true })
  expect(host.textContent).toBe('')
})

it('asks before it follows the beta line, and says there is no way back to an older version', async () => {
  const { setUpdateLine } = await mount(FACT)
  expect(host.textContent).toContain('Finished releases only.')
  await choose('Beta')
  expect(setUpdateLine).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain('An older version cannot open conversations saved by a beta.')
  await act(async () => button('Stay on Stable').click())
  expect(setUpdateLine).not.toHaveBeenCalled()
  await choose('Beta')
  await act(async () => button('Get betas').click())
  expect(setUpdateLine).toHaveBeenCalledExactlyOnceWith('beta')
  expect(host.textContent).toContain('You get betas, and each finished release.')
})

it('leaves the beta at once, and says the beta stays until a newer finished release', async () => {
  const { setUpdateLine } = await mount({ ...FACT, version: '0.9.0-beta.2', line: 'beta' })
  await choose('Stable')
  expect(setUpdateLine).toHaveBeenCalledExactlyOnceWith('stable')
  expect(host.textContent).toContain('You keep this beta until a newer finished release comes out.')
})

it('says that a beta already downloaded still installs after leaving', async () => {
  await mount({ ...FACT, label: 'Restart to Update (0.8.0-beta.2)', version: '0.8.0-beta.1', line: 'beta', ready: '0.8.0-beta.2' })
  await choose('Stable')
  expect(host.textContent).toContain('0.8.0-beta.2 is downloaded and installs when you quit.')
})

it('says when it was up to date, offers the update, and keeps a choice that was not saved', async () => {
  const { appUpdateAction } = await mount({ ...FACT, line: 'beta', checkedAt: Date.now() - 5 * 60_000 }, async () => { throw new Error('disk') })
  expect(host.textContent).toContain('Up to date when checked 5')
  await act(async () => button('Check for Updates…').click())
  expect(appUpdateAction).toHaveBeenCalledOnce()
  await choose('Stable')
  expect(host.textContent).toContain('Could not save which updates to get.')
  expect(host.textContent).toContain('You get betas')
})
