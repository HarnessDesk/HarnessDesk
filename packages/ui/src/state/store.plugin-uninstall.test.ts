import { beforeEach, expect, it, vi } from 'vitest'

import type { HostMethodName } from '@harnessdesk/protocol'

import { AppStore } from './store'

/** What the desk says once a plugin is uninstalled: that it is gone, and what could not be deleted with it. */

let store: AppStore
let done: unknown

beforeEach(() => {
  store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => method === 'plugin/uninstall' ? done : method === 'plugin/data/read' ? { kept: null } : []) as never)
})

it('an uninstall that could not delete the saved data says that it is still there, and why', async () => {
  const notice = vi.spyOn(store, 'resultNotice')
  done = { dataLeft: 'the disk said no' }
  await store.uninstallPlugin('word-count')
  expect(notice.mock.calls).toEqual([['warning', 'Plugin uninstalled, but the data it saved could not be deleted and is still there: the disk said no']])

  // Nothing left, and an older host that answers nothing.
  for (const answer of [{}, null]) {
    notice.mockClear()
    done = answer
    await store.uninstallPlugin('word-count')
    expect(notice.mock.calls).toEqual([['info', 'Plugin uninstalled.']])
  }
})

it('an uninstall says whether its question named the saved data, and a refusal is shown', async () => {
  const notice = vi.spyOn(store, 'resultNotice')
  done = {}
  await store.uninstallPlugin('word-count', { expectNoData: true })
  expect(store.transport.request).toHaveBeenCalledWith('plugin/uninstall', { pluginId: 'word-count', expectNoData: true })
  const refused = 'Word count saved data in HarnessDesk after you were asked, so it was not uninstalled. Uninstall it again to delete that data too.'
  vi.mocked(store.transport.request).mockRejectedValueOnce(new Error(refused))
  await store.uninstallPlugin('word-count', { expectNoData: true })
  expect(notice).toHaveBeenLastCalledWith('error', refused)
})

it('whether a plugin saved data is the host’s answer, which may be that it cannot tell', async () => {
  expect(await store.pluginDataKept('word-count')).toBe(null)
  expect(store.transport.request).toHaveBeenCalledWith('plugin/data/read', { pluginId: 'word-count' })
})
