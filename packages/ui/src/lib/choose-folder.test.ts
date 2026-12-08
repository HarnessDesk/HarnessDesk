import { expect, it, vi } from 'vitest'

import { chooseFolderWith } from './choose-folder'

const rig = (pick: () => Promise<boolean>, desktop = true) => {
  const browse = vi.fn(async () => true), refuse = vi.fn()
  return { browse, refuse, run: () => chooseFolderWith({ desktop, pick, browse, refuse }) }
}

it('uses the system dialog on the desktop and never shows the in-app listing beside it', async () => {
  const { browse, run } = rig(async () => false)
  expect(await run()).toBe(false)
  expect(browse).not.toHaveBeenCalled()
})

it('falls back to the in-app picker only when the build has no system dialog', async () => {
  const missing = rig(async () => { throw new Error('A native directory picker is not available in this build.') })
  expect(await missing.run()).toBe(true)
  expect(missing.browse).toHaveBeenCalledOnce()
  const browser = rig(async () => true, false)
  await browser.run()
  expect(browser.browse).toHaveBeenCalledOnce()
})

it('says why a folder chosen in the system dialog did not open, instead of offering another dialog', async () => {
  const { browse, refuse, run } = rig(async () => { throw new Error('The project folder changed or is no longer available. Open the intended folder again.') })
  expect(await run()).toBe(false)
  expect(browse).not.toHaveBeenCalled()
  expect(refuse).toHaveBeenCalledWith('The project folder changed or is no longer available. Open the intended folder again.')
})
