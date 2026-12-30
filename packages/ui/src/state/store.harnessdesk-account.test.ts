import { expect, it, vi } from 'vitest'
import { AppStore } from './store'
const expected = { accountId: 'account-jane', signInGeneration: 'sign-in-1' }

it('deletes the HarnessDesk account through the host and replaces its status without changing runtime accounts', async () => {
  const store = new AppStore('ws://localhost:0/')
  const signedIn = { status: 'signedIn', signInGeneration: expected.signInGeneration, account: { id: expected.accountId, name: 'Jane Doe', email: 'jane@example.com', pictureUrl: null }, desk: { name: 'Demo desk', reachable: true }, phones: [{ deviceId: 'AAAAAAAAAAAAAAAAAAAAAA', name: 'iPhone', lastSeenAt: null }] }
  const signedOut = { status: 'signedOut', desk: { name: 'Demo desk', reachable: false }, phones: [] }
  const request = vi.spyOn(store.transport, 'request').mockResolvedValueOnce(signedIn as never).mockResolvedValueOnce(signedOut as never)
  await store.loadHarnessDeskAccount()
  const accounts = store.getSnapshot().accountsByRuntime
  await store.deleteHarnessDeskAccount(expected)
  expect(request).toHaveBeenLastCalledWith('account/delete', expected)
  expect(store.getSnapshot().harnessDeskAccount).toEqual(signedOut)
  expect(store.getSnapshot().accountsByRuntime).toBe(accounts)
})

it('keeps the signed-in account if cloud deletion fails and never falls back to sign-out', async () => {
  const store = new AppStore('ws://localhost:0/')
  const signedIn = { status: 'signedIn', signInGeneration: expected.signInGeneration, account: { id: expected.accountId, name: 'Jane Doe', email: 'jane@example.com', pictureUrl: null }, desk: { name: 'Demo desk', reachable: true }, phones: [] }
  const failure = Object.assign(new Error("Can't reach HarnessDesk. Try again when you're online."), { code: 'accountCloudUnreachable' })
  const request = vi.spyOn(store.transport, 'request').mockResolvedValueOnce(signedIn as never).mockRejectedValueOnce(failure)
  await store.loadHarnessDeskAccount()
  await expect(store.deleteHarnessDeskAccount(expected)).rejects.toBe(failure)
  expect(request.mock.calls).toEqual([['account/status', {}], ['account/delete', expected]])
  expect(store.getSnapshot().harnessDeskAccount).toEqual(signedIn)
})

it('keeps HarnessDesk mutations separate from runtime account credentials', async () => {
  const store = new AppStore('ws://localhost:0/')
  const status = { status: 'signedIn', account: { name: 'Jane Doe', email: 'jane@example.com', pictureUrl: null }, desk: { name: 'Demo desk', reachable: true }, phones: [] }
  const request = vi.spyOn(store.transport, 'request').mockResolvedValue(status as never)
  await store.signInToHarnessDesk()
  expect(request).toHaveBeenLastCalledWith('account/signIn', {})
  expect(store.getSnapshot().harnessDeskAccount).toEqual(status)
  await store.renameHarnessDesk('Demo laptop')
  expect(request).toHaveBeenLastCalledWith('account/renameDesk', { name: 'Demo laptop' })
  await store.setHarnessDeskReachable(false)
  expect(request).toHaveBeenLastCalledWith('account/setReachable', { reachable: false })
  await store.unlinkHarnessDeskPhone('AAAAAAAAAAAAAAAAAAAAAA')
  expect(request).toHaveBeenLastCalledWith('account/unlinkPhone', { deviceId: 'AAAAAAAAAAAAAAAAAAAAAA' })
  await store.signOutOfHarnessDesk()
  expect(request).toHaveBeenLastCalledWith('account/signOut', {})
  expect(store.getSnapshot().accountsByRuntime).toEqual({})
})

it('explicitly requests desk-only sign-out when the person chooses the offline fallback', async () => {
  const store = new AppStore('ws://localhost:0/')
  const status = { status: 'signedOut', desk: { name: 'Demo desk', reachable: false }, phones: [] }
  const request = vi.spyOn(store.transport, 'request').mockResolvedValue(status as never)
  await store.signOutOfHarnessDesk(true)
  expect(request).toHaveBeenLastCalledWith('account/signOut', { localOnly: true })
  expect(store.getSnapshot().harnessDeskAccount).toEqual(status)
})

it('does not replace a pushed sign-in with an older status read', async () => {
  const store = new AppStore('ws://localhost:0/')
  let resolve!: (value: unknown) => void
  vi.spyOn(store.transport, 'request').mockImplementation(() => new Promise(done => { resolve = done }) as never)
  const reading = store.loadHarnessDeskAccount()
  const status = { status: 'signedIn', account: { name: 'Jane Doe', email: 'jane@example.com', pictureUrl: null }, desk: { name: 'Demo desk', reachable: false }, phones: [] }
  const handlers = (store.transport as unknown as { handlers: { onNotification: (value: unknown) => void } }).handlers
  handlers.onNotification({ method: 'account/changed', params: { status } })
  resolve({ status: 'signedOut', desk: status.desk, phones: [] })
  await reading
  expect(store.getSnapshot().harnessDeskAccount).toEqual(status)
})

it('refreshes the HarnessDesk account after the socket reconnects', async () => {
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockResolvedValue({ status: 'signedOut', desk: { name: 'Demo desk', reachable: false }, phones: [] } as never)
  await store.loadHarnessDeskAccount()
  const load = vi.spyOn(store, 'loadHarnessDeskAccount').mockResolvedValue()
  vi.spyOn(store, 'loadCaptureHealth').mockResolvedValue()
  const handlers = (store.transport as unknown as { handlers: { onStatus: (value: string) => void } }).handlers
  handlers.onStatus('reconnecting')
  handlers.onStatus('open')
  expect(load).toHaveBeenCalledOnce()
})

it('reads the current account after a stale deletion overtakes a delayed reconnect read', async () => {
  const store = new AppStore('ws://localhost:0/')
  const desk = { name: 'Demo desk', reachable: false }
  const old = { status: 'signedIn', signInGeneration: expected.signInGeneration, account: { id: expected.accountId, name: null, email: null, pictureUrl: null }, desk, phones: [] }
  const current = { ...old, signInGeneration: 'sign-in-2', account: { ...old.account, id: 'account-other' } }
  const refusal = Object.assign(new Error('The signed-in account changed, so open Delete account again.'), { code: 'accountConfirmationStale' })
  let finishReconnectRead!: (value: unknown) => void
  let finishFreshRead!: (value: unknown) => void
  const reconnect = new Promise(resolve => { finishReconnectRead = resolve })
  const fresh = new Promise(resolve => { finishFreshRead = resolve })
  const reads = [Promise.resolve(old), reconnect, fresh]
  const request = vi.spyOn(store.transport, 'request').mockImplementation((method) => {
    if (method === 'account/delete') return Promise.reject(refusal)
    if (method === 'account/status') return reads.shift() as never
    return Promise.resolve([]) as never
  })
  await store.loadHarnessDeskAccount()
  vi.spyOn(store, 'loadCaptureHealth').mockResolvedValue()
  const { handlers } = store.transport as unknown as { handlers: { onStatus: (value: string) => void } }
  handlers.onStatus('reconnecting'); handlers.onStatus('open')

  const deleting = store.deleteHarnessDeskAccount(expected)
  try {
    await expect(deleting).rejects.toBe(refusal)
    expect(request.mock.calls.filter(([method]) => method.startsWith('account/'))).toEqual([
      ['account/status', {}], ['account/status', {}], ['account/delete', expected], ['account/status', {}],
    ])
    finishReconnectRead(old)
    finishFreshRead(current)
    await vi.waitFor(() => expect(store.getSnapshot().harnessDeskAccount).toEqual(current))
  } finally {
    finishReconnectRead(old)
    finishFreshRead(current)
  }
})

it('opens the local desk without waiting for a cloud account status read', async () => {
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'connect').mockImplementation(() => {})
  vi.spyOn(store.transport, 'status', 'get').mockReturnValue('open')
  vi.spyOn(store.transport, 'request').mockResolvedValue({ runtimes: [] } as never)
  for (const method of ['loadHistory', 'loadPreferences', 'refreshRuntime', 'loadWorkspaces', 'loadPlugins', 'loadAccounts', 'loadGoals', 'loadUsage'] as const) {
    vi.spyOn(store, method).mockResolvedValue(undefined as never)
  }
  const cloud = vi.spyOn(store, 'loadHarnessDeskAccount').mockImplementation(() => new Promise(() => {}))
  let opened = false
  void store.connect().then(() => { opened = true })
  for (let pass = 0; pass < 20; pass += 1) await Promise.resolve()
  expect(cloud).toHaveBeenCalledOnce()
  expect(opened).toBe(true)
})

it('does not read cloud account state on reconnect before that state has been requested', () => {
  const store = new AppStore('ws://localhost:0/')
  const load = vi.spyOn(store, 'loadHarnessDeskAccount').mockResolvedValue()
  vi.spyOn(store, 'loadCaptureHealth').mockResolvedValue()
  const handlers = (store.transport as unknown as { handlers: { onStatus: (value: string) => void } }).handlers
  handlers.onStatus('reconnecting'); handlers.onStatus('open')
  expect(load).not.toHaveBeenCalled()
})

it('saves a nickname through the host and keeps drafts/errors outside the committed identity', async () => {
  const store = new AppStore('ws://localhost:0/')
  const signedIn = { status: 'signedIn', account: { id: 'jane', nickname: null, name: 'Jane Doe', email: 'jane@example.com', pictureUrl: null }, desk: { name: 'Demo desk', reachable: false }, phones: [] }
  const updated = { ...signedIn, account: { ...signedIn.account, nickname: 'Work Jane' } }
  const request = vi.spyOn(store.transport, 'request').mockResolvedValueOnce(signedIn as never).mockResolvedValueOnce(updated as never).mockRejectedValueOnce(new Error('offline'))
  await store.loadHarnessDeskAccount(); await store.updateHarnessDeskProfile('Work Jane')
  expect(request).toHaveBeenLastCalledWith('account/updateProfile', { nickname: 'Work Jane' })
  await expect(store.updateHarnessDeskProfile(null)).rejects.toThrow('offline')
  expect(store.getSnapshot().harnessDeskAccount).toEqual(updated)
})
it('rejects a late nickname response after a pushed account switch', async () => {
  const store = new AppStore('ws://localhost:0/')
  let resolve!: (value: unknown) => void
  vi.spyOn(store.transport, 'request').mockImplementation(() => new Promise(done => { resolve = done }) as never)
  const saving = store.updateHarnessDeskProfile('Old draft')
  const status = { status: 'signedIn', account: { id: 'other', name: 'Demo Person', email: null, pictureUrl: null }, desk: { name: 'Demo desk', reachable: false }, phones: [] }
  const handlers = (store.transport as unknown as { handlers: { onNotification: (value: unknown) => void } }).handlers
  handlers.onNotification({ method: 'account/changed', params: { status } })
  resolve({ ...status, account: { ...status.account, id: 'old', nickname: 'Old draft' } }); await saving
  expect(store.getSnapshot().harnessDeskAccount).toEqual(status)
})
