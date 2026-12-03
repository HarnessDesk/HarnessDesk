import { beforeEach, expect, it, vi } from 'vitest'

import type { HostMethodName } from '@harnessdesk/protocol'

import { AppStore } from './store'

/**
 * A preference that does not reach the host says so.
 *
 * Every setting is applied locally first, so for a moment the window is
 * showing a value the host has not accepted. The host's answer used to be
 * thrown away — `.catch(() => {})` on every write — so a refused write or a
 * socket that dropped mid-write left the new value on screen and the old one
 * in the file, and nothing said so until a relaunch put the old value back
 * (#203). The value stays where the user put it; what changes is that the
 * window stops claiming it is saved.
 */

let store: AppStore
let refuse: boolean

beforeEach(() => {
  store = new AppStore('ws://localhost:0/')
  refuse = false
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'app/state/set' && refuse) throw new Error('the host is not taking writes')
    return null
  }) as never)
})

const messages = (): string[] => store.getSnapshot().notices.map((notice) => notice.message)

it('says so when a preference does not reach the host', async () => {
  refuse = true
  store.setTheme('dark')
  await vi.waitFor(() => expect(messages()).toHaveLength(1))

  expect(messages()[0]).toContain('The theme could not be saved')
  expect(messages()[0]).toContain('the next launch will not have it')
  // Still where the user put it: this reports a failure, it does not fight
  // the hand that moved the control.
  expect(store.getSnapshot().theme).toBe('dark')
})

it('says nothing when the write lands', async () => {
  // The control. Same setter, same assertion shape, host accepting: if this
  // ever fails, the test above is passing for the wrong reason.
  store.setTheme('dark')
  await new Promise((resolve) => setTimeout(resolve, 0))

  expect(messages()).toEqual([])
  expect(store.getSnapshot().theme).toBe('dark')
})

it('reports every preference, not just one of them', async () => {
  // The reason this is one helper rather than a fix to one setter: whichever
  // setting nobody had got to would be the one that still failed in silence.
  refuse = true
  store.setAccent('violet')
  store.setProfile({ name: 'Jane Doe' })
  store.setBrowserPrefs({ placement: 'window' })
  await vi.waitFor(() => expect(messages()).toHaveLength(3))

  expect(messages()[0]).toContain('The accent colour could not be saved')
  expect(messages()[1]).toContain('Your profile could not be saved')
  expect(messages()[2]).toContain('The browser settings could not be saved')
})

it('remembers the spend chart Bars/Line choice the same way every other preference is kept', async () => {
  expect(store.getSnapshot().spendChartMode).toBe('bars')
  store.setSpendChartMode('line')
  expect(store.getSnapshot().spendChartMode).toBe('line')
  await new Promise((resolve) => setTimeout(resolve, 0))
  // The write landed: no failure notice, the same control this file runs on
  // `setTheme` above.
  expect(messages()).toEqual([])
})

it('says so when the spend chart mode cannot be saved, without losing the choice on screen', async () => {
  refuse = true
  store.setSpendChartMode('line')
  await vi.waitFor(() => expect(messages()).toHaveLength(1))

  expect(messages()[0]).toContain('The spend chart view could not be saved')
  expect(store.getSnapshot().spendChartMode).toBe('line')
})

it('reads and writes what happens when a ceiling cannot be held, as the host reads it', async () => {
  const answers: unknown[] = [
    {},
    { unheldCeilings: { watched: 'refuse' } },
    { unheldCeilings: { watched: 'seat' } },
    { unheldCeilings: { watched: 'later' } },
    { unheldCeilings: null },
    { unheldCeilings: [] },
    { unheldCeilings: 'refuse' },
  ]
  const asked: Array<{ method: string; params: unknown }> = []
  vi.mocked(store.transport.request).mockImplementation((async (method: string, params: unknown) => {
    asked.push({ method, params })
    if (method === 'app/state/get') return answers.shift()
    return null
  }) as never)

  expect(await Promise.all(Array.from({ length: 7 }, () => store.loadUnheldCeilings()))).toEqual([
    'seat', 'refuse', 'seat', 'seat', 'seat', 'seat', 'seat',
  ])
  await store.saveUnheldCeilings('refuse')
  expect(asked.at(-1)).toEqual({
    method: 'app/state/set',
    params: { patch: { unheldCeilings: { watched: 'refuse' } } },
  })
})

it('an unreadable ceiling preference uses the host default', async () => {
  vi.mocked(store.transport.request).mockRejectedValueOnce(new Error('state is unreadable'))
  await expect(store.loadUnheldCeilings()).resolves.toBe('seat')
  expect(store.transport.request).toHaveBeenCalledTimes(1)
})

it('reports a failed ceiling preference write', async () => {
  refuse = true
  await store.saveUnheldCeilings('refuse')
  expect(messages()).toHaveLength(1)
  expect(messages()[0]).toContain('What happens when a ceiling cannot be held could not be saved')
  expect(messages()[0]).toContain('the host is not taking writes')
})

it('keeps the shape of faces like every other appearance preference, and reads it back', async () => {
  const asked: Array<{ method: string; params: unknown }> = []
  // The host's file: what is written is what is read back, and nothing else.
  const stored: Record<string, unknown> = {}
  vi.mocked(store.transport.request).mockImplementation((async (method: string, params: unknown) => {
    asked.push({ method, params })
    if (method === 'app/state/set') Object.assign(stored, (params as { patch: Record<string, unknown> }).patch)
    return method === 'app/state/get' ? stored : null
  }) as never)

  expect(store.getSnapshot().faces).toBe('round')
  store.setFaces('square')
  expect(store.getSnapshot().faces).toBe('square')
  await vi.waitFor(() => expect(asked).toContainEqual({ method: 'app/state/set', params: { patch: { faces: 'square' } } }))
  expect(stored['faces']).toBe('square')

  // A fresh window reads it back; a value this build does not know is ignored,
  // never trusted onto the body.
  const fresh = new AppStore('ws://localhost:0/')
  vi.spyOn(fresh.transport, 'request').mockImplementation((async (method: string) =>
    method === 'app/state/get' ? stored : null) as never)
  await fresh.loadPreferences()
  expect(fresh.getSnapshot().faces).toBe('square')
  stored['faces'] = 'hexagon'
  const other = new AppStore('ws://localhost:0/')
  vi.spyOn(other.transport, 'request').mockImplementation((async (method: string) =>
    method === 'app/state/get' ? stored : null) as never)
  await other.loadPreferences()
  expect(other.getSnapshot().faces).toBe('round')
})

it('says so when the shape of faces does not reach the host', async () => {
  refuse = true
  store.setFaces('square')
  await vi.waitFor(() => expect(messages()).toHaveLength(1))
  expect(messages()[0]).toContain('The shape of faces could not be saved')
  expect(store.getSnapshot().faces).toBe('square')
})

it('reports a refused diff preference write while preserving the visible choice', async () => {
  refuse = true
  store.setDiffPrefs({ wrap: false })
  await vi.waitFor(() => expect(messages()).toHaveLength(1))
  expect(messages()[0]).toContain('The diff settings could not be saved')
  expect(store.getSnapshot().diffPrefs.wrap).toBe(false)
})

it('keeps the surface and typography theme and reads them back independently', async () => {
  const stored: Record<string, unknown> = {}
  vi.mocked(store.transport.request).mockImplementation((async (method: string, params: unknown) => {
    if (method === 'app/state/set') Object.assign(stored, (params as { patch: Record<string, unknown> }).patch)
    return method === 'app/state/get' ? stored : null
  }) as never)

  expect(store.getSnapshot().surface).toBe('cards')
  expect(store.getSnapshot().typography).toBe('default')
  store.setTypography('system')
  store.setSurface('sheet')
  expect(store.getSnapshot().surface).toBe('sheet')
  await vi.waitFor(() => expect(stored['surface']).toBe('sheet'))
  await vi.waitFor(() => expect(stored['typography']).toBe('system'))

  const reread = async (): Promise<AppStore> => {
    const fresh = new AppStore('ws://localhost:0/')
    vi.spyOn(fresh.transport, 'request').mockImplementation((async (method: string) =>
      method === 'app/state/get' ? stored : null) as never)
    await fresh.loadPreferences()
    return fresh
  }
  expect((await reread()).getSnapshot().surface).toBe('sheet')
  expect((await reread()).getSnapshot().typography).toBe('system')
  stored['typography'] = 'unknown'
  expect((await reread()).getSnapshot().typography).toBe('default')
  // A surface this build does not know is Cards, never a value put on the body.
  stored['surface'] = 'paper'
  expect((await reread()).getSnapshot().surface).toBe('cards')
})

it('says so when the surface does not reach the host', async () => {
  refuse = true
  store.setSurface('sheet')
  await vi.waitFor(() => expect(messages()).toHaveLength(1))
  expect(messages()[0]).toContain('The surface could not be saved')
  expect(store.getSnapshot().surface).toBe('sheet')
})

it('loads saved preferences even when the independent pins read fails', async () => {
  Object.assign(store.getSnapshot().listPrefs, { pinnedSessions: ['agent:kept'] })
  vi.mocked(store.transport.request).mockImplementation((async (method: string) => {
    if (method === 'app/state/get') return { theme: 'dark', listPrefs: { sort: 'name', pinned: ['/demo'], densityPicked: true, density: 'comfortable' } }
    if (method === 'session/pins') throw new Error('Pins unavailable')
    return null
  }) as never)
  await store.loadPreferences()
  expect(store.getSnapshot().theme).toBe('dark')
  expect(store.getSnapshot().listPrefs).toMatchObject({ sort: 'name', pinned: ['/demo'], density: 'comfortable', pinnedSessions: ['agent:kept'] })
})
