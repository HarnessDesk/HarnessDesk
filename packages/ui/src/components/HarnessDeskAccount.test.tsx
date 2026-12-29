import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HarnessDeskAccountStatus, PhoneRelayState } from '@harnessdesk/protocol'
import { StoreProvider } from '../state/context'
import { AppStore, emptySnapshot } from '../state/store'
import { HarnessDeskAccountSection, HarnessDeskMobileSection } from './HarnessDeskAccount'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let container: HTMLDivElement
let root: Root
beforeEach(() => { container = document.createElement('div'); document.body.append(container); root = createRoot(container) })
afterEach(() => { act(() => root.unmount()); container.remove() })
const account: HarnessDeskAccountStatus = {
  status: 'signedIn', signInGeneration: 'first-sign-in', account: { id: 'account-jane', name: 'Jane Doe', email: 'jane@example.com', pictureUrl: null },
  desk: { name: 'Jane’s MacBook Pro', reachable: true },
  phones: [{ deviceId: 'AAAAAAAAAAAAAAAAAAAAAA', name: 'iPhone', kind: 'phone', lastSeenAt: null }],
}
const mount = (status = account, sidebarCollapsed = false, phoneLink = false, relay: PhoneRelayState = 'off', mobile = false, hideAccountAddresses = false) => {
  const openDestination = vi.fn()
  const setHarnessDeskReachable = vi.fn(async () => {})
  const unlinkHarnessDeskPhone = vi.fn(async () => {})
  const renameHarnessDesk = vi.fn(async () => {})
  const signInToHarnessDesk = vi.fn(async () => {})
  const recoverHarnessDeskStorage = vi.fn(async () => {})
  const signOutOfHarnessDesk = vi.fn(async () => {})
  let snapshot = { ...emptySnapshot(), harnessDeskAccount: status, sidebarCollapsed, phoneLink, hideAccountAddresses }
  const listeners = new Set<() => void>()
  const deleteHarnessDeskAccount = vi.fn(async () => {
    snapshot = { ...snapshot, harnessDeskAccount: { status: 'signedOut', desk: { ...status.desk, reachable: false }, phones: [] } }
    for (const listener of listeners) listener()
  })
  const store = { subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }, getSnapshot: () => snapshot,
    setHarnessDeskReachable, unlinkHarnessDeskPhone, renameHarnessDesk, signInToHarnessDesk, recoverHarnessDeskStorage, signOutOfHarnessDesk, deleteHarnessDeskAccount, openDestination,
    phone: { subscribe: () => () => {}, state: { relay } },
  } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}>{mobile ? <HarnessDeskMobileSection /> : <HarnessDeskAccountSection />}</StoreProvider>))
  return { setHarnessDeskReachable, unlinkHarnessDeskPhone, renameHarnessDesk, signInToHarnessDesk, recoverHarnessDeskStorage, signOutOfHarnessDesk, deleteHarnessDeskAccount, openDestination, store }
}
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === name)!
const publishAccountStatuses = async (store: AppStore, ...statuses: HarnessDeskAccountStatus[]) => {
  const { handlers } = store.transport as unknown as { handlers: { onNotification: (value: unknown) => void } }
  await act(async () => {
    const updated = new Promise<void>(resolve => {
      const unsubscribe = store.subscribe(() => { unsubscribe(); resolve() })
    })
    for (const status of statuses) handlers.onNotification({ method: 'account/changed', params: { status } })
    await updated
  })
}
it('keeps Account identity and desk lifecycle with one always available Mobile link', () => {
  mount()
  expect(container.textContent).toContain('jane@example.com')
  expect(container.textContent).not.toContain('Jane’s MacBook Pro')
  expect(container.textContent).not.toContain('iPhone')
  expect(container.querySelector('[role="switch"]')).toBeNull()
  expect(button('Mobile settings').disabled).toBe(false)
})
// Account-mode check, 2026-12-11: an account with no name showed its address twice, and as its Display name.
it('shows an account that has no name by its address once, and says no display name is set', () => {
  mount({ ...account, account: { name: null, email: 'dev@example.com', pictureUrl: null } })
  expect(container.textContent!.split('dev@example.com').length - 1).toBe(1)
  const name = [...container.querySelectorAll('[data-slot="row"]')].find(row => row.textContent?.startsWith('Display name'))!
  expect(name.textContent).toContain('Not set')
})
it('shows a named account by its name with the address under it, and the name as its display name', () => {
  mount()
  expect(container.textContent!.split('jane@example.com').length - 1).toBe(1)
  expect(container.textContent!.split('Jane Doe').length - 1).toBe(2)
})
it('updates phone reachability through the host', async () => {
  const { setHarnessDeskReachable } = mount(account, false, true, 'off', true)
  await act(async () => container.querySelector<HTMLButtonElement>('[role="switch"]')!.click())
  expect(setHarnessDeskReachable).toHaveBeenCalledWith(false)
})
it('says on Reachable when the account offers no connection, and the way to ask again', () => {
  mount(account, false, true, 'unavailable', true)
  const row = [...document.querySelectorAll('[data-slot="row"]')].find(one => one.textContent?.startsWith('Reachable from your phone'))!
  expect(row.textContent).toContain('Not available')
  expect(row.textContent).toContain('Your account offers no connection right now; turn Reachable from your phone off and on to ask again.')
  expect(row.textContent).not.toContain('Your phones reach this desk')
  expect(row.querySelector('[role="switch"]')!.getAttribute('aria-checked')).toBe('true')
})

it.each(['off', 'connected'] as const)('keeps the Reachable row’s own words while the relay is %s', relay => {
  mount(account, false, true, relay, true)
  expect(document.body.textContent).toContain('Your phones reach this desk through your account when they are away from its network.')
  expect(document.body.textContent).not.toContain('offers no connection')
})

it('calls the list Linked phones while it holds only phones, as it always has, and each row is a phone', () => {
  mount(account, false, true, 'off', true)
  expect(document.body.textContent).toContain('Linked phones')
  expect(document.body.textContent).not.toContain('Linked devices')
  const rows = [...document.querySelectorAll('[data-slot="row"]')].filter(row => row.textContent?.includes('iPhone'))
  expect(rows).toHaveLength(1)
  // No word for its kind beside its name: in a list of phones every row is one.
  expect(rows[0]!.textContent!.replace('iPhone', '')).not.toMatch(/Phone|Browser|Device/)
  // Empty, it says what it always said.
  act(() => root.unmount()); root = createRoot(container)
  mount({ ...account, phones: [] }, false, true, 'off', true)
  expect(document.body.textContent).toContain('Linked phones')
  expect(document.body.textContent).toContain('No phones linked yet.')
})

it('calls the list Linked devices once it holds a browser, says what each row is, and never calls an unknown device a phone', async () => {
  const mixed: HarnessDeskAccountStatus = { ...account, phones: [
    { deviceId: 'AAAAAAAAAAAAAAAAAAAAAA', name: 'iPhone', kind: 'phone', lastSeenAt: null },
    { deviceId: 'BBBBBBBBBBBBBBBBBBBBBB', name: 'Jane Doe’s browser', kind: 'browser', lastSeenAt: null },
    // The account links it, and this computer has no record of it: no kind.
    { deviceId: 'CCCCCCCCCCCCCCCCCCCCCC', name: 'Something linked', lastSeenAt: null },
  ] }
  const { unlinkHarnessDeskPhone } = mount(mixed, false, true, 'off', true)
  expect(document.body.textContent).toContain('Linked devices')
  expect(document.body.textContent).not.toContain('Linked phones')
  const row = (name: string) => [...document.querySelectorAll('[data-slot="row"]')].find(one => one.textContent?.includes(name))!
  expect(row('iPhone').textContent!.replace('iPhone', '')).toContain('Phone')
  expect(row('Jane Doe’s browser').textContent).toContain('Browser')
  expect(row('Jane Doe’s browser').textContent).not.toContain('Phone')
  expect(row('Something linked').textContent).toContain('Device')
  expect(row('Something linked').textContent).not.toMatch(/Phone|Browser/)
  // Unlink is the same act for each, and the dialog names what loses access.
  for (const [name, words] of [['Jane Doe’s browser', 'This browser will lose access to this desk.'], ['Something linked', 'This device will lose access to this desk.'], ['iPhone', 'This phone will lose access to this desk.']] as const) {
    act(() => [...row(name).querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Unlink')!.click())
    const dialog = document.querySelector('[role="alertdialog"]')!
    expect(dialog.textContent).toContain(`Unlink ${name}?`)
    expect(dialog.textContent).toContain(words)
    await act(async () => [...dialog.querySelectorAll('button')].find(one => one.textContent === 'Keep linked')!.click())
  }
  expect(unlinkHarnessDeskPhone).not.toHaveBeenCalled()
})

it('confirms a phone unlink before removing its access', async () => {
  const { unlinkHarnessDeskPhone } = mount(account, false, true, 'off', true)
  act(() => button('Unlink').click())
  expect(unlinkHarnessDeskPhone).not.toHaveBeenCalled()
  const dialog = document.querySelector('[role="alertdialog"]')!
  expect(dialog.textContent).toContain('Unlink iPhone?')
  await act(async () => [...dialog.querySelectorAll('button')].find(one => one.textContent === 'Unlink')!.click())
  expect(unlinkHarnessDeskPhone).toHaveBeenCalledWith('AAAAAAAAAAAAAAAAAAAAAA')
})
it('offers sign-in while signed out without offering account-only controls', async () => {
  const { signInToHarnessDesk } = mount({ status: 'signedOut', desk: { name: 'Demo desk', reachable: false }, phones: [] })
  await act(async () => button('Sign in…').click())
  expect(signInToHarnessDesk).toHaveBeenCalledOnce()
  expect(container.querySelector('[role="switch"]')).toBeNull()
  expect(button('Delete account…')).toBeUndefined()
  expect(button('Set aside and sign in…')).toBeUndefined()
})

it('offers to keep the unreadable account file and sign in again', async () => {
  const { recoverHarnessDeskStorage, signInToHarnessDesk } = mount({ status: 'signedOut', desk: { name: 'Demo desk', reachable: false }, phones: [], recoverableStorage: true })
  expect(container.textContent).toMatch(/file.*(renamed|kept)/i)
  act(() => button('Set aside and sign in…').click())
  expect(recoverHarnessDeskStorage).not.toHaveBeenCalled()
  await act(async () => button('Set aside and sign in').click())
  expect(recoverHarnessDeskStorage).toHaveBeenCalledOnce()
  expect(signInToHarnessDesk).toHaveBeenCalledOnce()
})

it('says on Account itself only that the sign-in can no longer be read, whether read or refused', async () => {
  const LOST = 'This sign-in can no longer be read. Open Settings › Account to sign in again. The old file is kept.'
  mount({ status: 'signedOut', desk: { name: 'Demo desk', reachable: false }, phones: [], recoverableStorage: true, error: LOST })
  expect(container.textContent).toContain('This sign-in can no longer be read. The old file is kept.')
  expect(container.textContent).not.toContain('Open Settings › Account')
  expect(button('Set aside and sign in…')).toBeDefined()
  // Refused on the press, as from a store that was slow to answer.
  act(() => root.unmount()); root = createRoot(container)
  const { signInToHarnessDesk } = mount({ status: 'signedOut', desk: { name: 'Demo desk', reachable: false }, phones: [] })
  signInToHarnessDesk.mockRejectedValueOnce(new Error(LOST))
  await act(async () => button('Sign in…').click())
  expect(container.textContent).toContain('This sign-in can no longer be read. The old file is kept.')
  expect(container.textContent).not.toContain('Open Settings › Account')
})

it('explains account deletion and keeps the account when cancelled', () => {
  const { deleteHarnessDeskAccount } = mount()
  act(() => button('Delete account…').click())
  const dialog = document.querySelector('[role="alertdialog"]')!
  expect(dialog.textContent).toContain('Delete your HarnessDesk account?')
  expect(dialog.textContent).toContain('This removes the account for jane@example.com and unlinks every desk and phone. Agents and local work on this Mac are not affected. This cannot be undone.')
  expect(deleteHarnessDeskAccount).not.toHaveBeenCalled()
  act(() => button('Keep account').click())
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  expect(deleteHarnessDeskAccount).not.toHaveBeenCalled()
  expect(container.textContent).toContain('jane@example.com')
})

it('confirms deletion through the host and follows the signed-out account state', async () => {
  const { deleteHarnessDeskAccount, store } = mount()
  act(() => button('Delete account…').click())
  await act(async () => button('Delete account').click())
  expect(deleteHarnessDeskAccount).toHaveBeenCalledExactlyOnceWith({ accountId: 'account-jane', signInGeneration: 'first-sign-in' })
  expect(store.getSnapshot().harnessDeskAccount?.status).toBe('signedOut')
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  expect(button('Sign in…')).toBeDefined()
  expect(button('Delete account…')).toBeUndefined()
  expect(container.textContent).not.toContain('jane@example.com')
  expect(container.textContent).not.toContain('iPhone')
})

it('names the account in the deletion question without showing a hidden address', () => {
  mount(account, false, false, 'off', false, true)
  act(() => button('Delete account…').click())
  const dialog = document.querySelector('[role="alertdialog"]')!
  expect(dialog.textContent).toContain('the account for Jane Doe')
  expect(dialog.textContent).not.toContain('jane@example.com')
})

it('keeps deletion unavailable when the host has no sign-in generation', () => {
  mount({ ...account, signInGeneration: undefined })
  expect(button('Delete account…').disabled).toBe(true)
})

it('asks once and deletes the confirmed sign-in without an account ID', async () => {
  const { deleteHarnessDeskAccount } = mount({ ...account, account: { ...account.account!, id: undefined } })
  expect(button('Delete account…').disabled).toBe(false)
  act(() => button('Delete account…').click())
  await act(async () => button('Delete account').click())
  expect(deleteHarnessDeskAccount).toHaveBeenCalledExactlyOnceWith({ signInGeneration: 'first-sign-in' })
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
})

it.each(['Delete account', 'Sign out'])('keeps the %s question open when the same sign-in gains an account ID', async action => {
  const store = new AppStore('ws://localhost:0/')
  const before = { ...account, account: { ...account.account!, id: undefined } }
  const signedOut = { status: 'signedOut', desk: account.desk, phones: [] }
  const request = vi.spyOn(store.transport, 'request').mockResolvedValueOnce(before as never).mockResolvedValueOnce(signedOut as never)
  await store.loadHarnessDeskAccount()
  act(() => root.render(<StoreProvider store={store}><HarnessDeskAccountSection /></StoreProvider>))
  expect(button(`${action}…`).disabled).toBe(false)
  act(() => button(`${action}…`).click())
  const dialog = document.querySelector('[role="alertdialog"]')
  expect(dialog).not.toBeNull()

  await publishAccountStatuses(store, account)
  expect(document.querySelector('[role="alertdialog"]')).toBe(dialog)
  await act(async () => button(action).click())
  if (action === 'Delete account') {
    expect(request).toHaveBeenLastCalledWith('account/delete', { accountId: 'account-jane', signInGeneration: 'first-sign-in' })
  } else {
    expect(request).toHaveBeenLastCalledWith('account/signOut', {})
  }
})

it.each(['account-other', 'account-jane'])('puts away the deletion question after signing in again as %s', async accountId => {
  const first = { ...account, account: account.account! }
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockResolvedValue(first as never)
  await store.loadHarnessDeskAccount()
  act(() => root.render(<StoreProvider store={store}><HarnessDeskAccountSection /></StoreProvider>))
  act(() => button('Delete account…').click())
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull()

  await publishAccountStatuses(store, { status: 'signedOut', desk: account.desk, phones: [] },
    { ...first, account: { ...first.account, id: accountId }, signInGeneration: 'next-sign-in' })
  await act(async () => button('Delete account')?.click())
  expect(request.mock.calls).toEqual([['account/status', {}]])
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  act(() => button('Delete account…').click())
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull()
})

it('puts away the sign-out question after the same account signs in again', async () => {
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockResolvedValue(account as never)
  await store.loadHarnessDeskAccount()
  act(() => root.render(<StoreProvider store={store}><HarnessDeskAccountSection /></StoreProvider>))
  act(() => button('Sign out…').click())
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull()
  await publishAccountStatuses(store, { ...account, signInGeneration: 'next-sign-in' })
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  expect(request.mock.calls).toEqual([['account/status', {}]])
})

it.each([
  new Error('The account could not be deleted. Try again.'),
  new Error('Too many attempts. Try again in a few minutes.'),
  Object.assign(new Error("Can't reach HarnessDesk. Try again when you're online."), { code: 'accountCloudUnreachable' }),
])('keeps deletion failures in the dialog without a local-only fallback: %s', async failure => {
  const { deleteHarnessDeskAccount, signOutOfHarnessDesk, store } = mount()
  deleteHarnessDeskAccount.mockRejectedValueOnce(failure)
  act(() => button('Delete account…').click())
  await act(async () => button('Delete account').click())
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(failure.message)
  expect(store.getSnapshot().harnessDeskAccount?.status).toBe('signedIn')
  expect(container.textContent).toContain('jane@example.com')
  expect(signOutOfHarnessDesk).not.toHaveBeenCalled()
  expect(button('Delete account').disabled).toBe(false)
})

it('keeps deletion mounted on Escape while pending so a later failure remains visible', async () => {
  const { deleteHarnessDeskAccount, store } = mount()
  let reject!: (failure: Error) => void
  deleteHarnessDeskAccount.mockImplementationOnce(() => new Promise<void>((_resolve, fail) => { reject = fail }))
  act(() => button('Delete account…').click())
  const dialog = document.querySelector('[role="alertdialog"]')!
  await act(async () => button('Delete account').click())
  expect(button('Delete account').disabled).toBe(true)
  expect(button('Keep account').disabled).toBe(true)
  await act(async () => dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  expect(document.querySelector('[role="alertdialog"]')).toBe(dialog)
  const message = "Can't reach HarnessDesk. Try again when you're online."
  await act(async () => reject(new Error(message)))
  expect(document.querySelector('[role="alertdialog"]')).toBe(dialog)
  expect(dialog.querySelector('[role="alert"]')?.textContent).toBe(message)
  expect(store.getSnapshot().harnessDeskAccount?.status).toBe('signedIn')
  expect(button('Keep account').disabled).toBe(false)
  act(() => button('Keep account').click())
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
})

it('formats host last-seen timestamps as Unix seconds', () => {
  mount({ ...account, phones: [{ ...account.phones[0]!, lastSeenAt: Math.floor(Date.now() / 1000) - 120 }] }, false, true, 'off', true)
  expect(container.textContent).toContain('Last seen 2m ago')
})
it('leaves the pending sign-in banner to the visible sidebar', () => {
  mount({ status: 'pending', desk: account.desk, phones: [], pending: { userCode: 'ABCD-EFGH', verifyUrl: 'https://app.harnessdesk.app/link#code=ABCD-EFGH', expiresAt: Math.floor(Date.now() / 1000) + 60 } })
  expect(container.textContent).not.toContain('Finish in your browser')
})

it('says before sign-out that an unreachable account keeps listing this desk, and signs out in one step', async () => {
  const { signOutOfHarnessDesk } = mount({ ...account, error: 'Your account is unavailable. Retrying when connected.' })
  act(() => button('Sign out…').click())
  const dialog = document.querySelector('[role="alertdialog"]')!
  expect(dialog.textContent).toContain('stays listed on your account until you remove it from another device')
  await act(async () => button('Sign out').click())
  expect(signOutOfHarnessDesk).toHaveBeenLastCalledWith()
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
})

it('keeps other sign-out failures retryable', async () => {
  const { signOutOfHarnessDesk } = mount()
  signOutOfHarnessDesk.mockRejectedValueOnce(new Error('Secure storage is unavailable.'))
  act(() => button('Sign out…').click())
  await act(async () => button('Sign out').click())
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('Secure storage is unavailable.')
  await act(async () => button('Sign out').click())
  expect(signOutOfHarnessDesk).toHaveBeenLastCalledWith()
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
})

it('names the configured cloud host in the pending sign-in banner', () => {
  mount({ status: 'pending', desk: account.desk, phones: [], pending: { userCode: 'ABCD-EFGH', verifyUrl: 'https://staging.example.com/link#code=ABCD-EFGH', expiresAt: Math.floor(Date.now() / 1000) + 60 } }, true)
  expect(container.textContent).toContain('Sign in at staging.example.com/link.')
  expect(container.textContent).not.toContain('app.harnessdesk.app')
})

const pending = (openFailed?: boolean): HarnessDeskAccountStatus => ({ status: 'pending', desk: account.desk, phones: [],
  pending: { userCode: 'ABCD-EFGH', verifyUrl: 'https://app.harnessdesk.app/link#code=ABCD-EFGH', expiresAt: Math.floor(Date.now() / 1000) + 60, ...(openFailed ? { openFailed } : {}) } })
const actionNames = () => [...container.querySelectorAll('[data-slot="alert"] button, [role="status"] button')].map(one => one.textContent)

it('always offers the sign-in link to copy, after opening the page again', async () => {
  const writeText = vi.fn(async () => {})
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
  try {
    mount(pending(), true)
    expect(container.textContent).toContain('Finish in your browser')
    expect(container.textContent).toContain('Sign in at app.harnessdesk.app/link. Match this code: ABCD-EFGH.')
    expect(actionNames()).toEqual(['Open the page again', 'Copy link', 'Cancel'])
    await act(async () => button('Copy link').click())
    expect(writeText).toHaveBeenCalledExactlyOnceWith('https://app.harnessdesk.app/link#code=ABCD-EFGH')
    expect(container.textContent).toContain('Copied')
  } finally { vi.unstubAllGlobals() }
})

// Linux desk with no browser, 2026-12-20: the card still said "Finish in your browser" and offered no way to the page.
it('says when no browser opened, names the page to open on another device, and leads with Copy link', async () => {
  mount(pending(true), true)
  expect(container.textContent).toContain('Couldn’t open a browser')
  expect(container.textContent).not.toContain('Finish in your browser')
  expect(container.textContent).toContain('Open app.harnessdesk.app/link on another device and sign in. Match this code: ABCD-EFGH.')
  expect(actionNames()).toEqual(['Copy link', 'Try again', 'Cancel'])
  expect(button('Copy link').getAttribute('aria-label')).toBe('Copy link to the sign-in page')
})

it('says so when the link could not be copied', async () => {
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: vi.fn(async () => { throw new Error('denied') }) } })
  const exec = document.execCommand
  document.execCommand = () => false
  try {
    mount(pending(true), true)
    await act(async () => button('Copy link').click())
    expect(container.textContent).toContain('The link could not be copied. Type the address instead.')
  } finally { vi.unstubAllGlobals(); document.execCommand = exec }
})

it.each(['not a URL', 'javascript:alert(1)', 'file:///tmp/link'])('uses a generic browser instruction for an invalid approval URL: %s', verifyUrl => {
  mount({ status: 'pending', desk: account.desk, phones: [], pending: { userCode: 'ABCD-EFGH', verifyUrl, expiresAt: Math.floor(Date.now() / 1000) + 60 } }, true)
  expect(container.textContent).toContain('Sign in using your browser.')
  expect(container.textContent).not.toContain('app.harnessdesk.app')
  expect(container.textContent).not.toContain('Copy link')
})

it('opens the existing phone route from the Mobile settings link', async () => {
  const { openDestination } = mount(account, false, true)
  expect(button('Mobile settings').disabled).toBe(false)
  await act(async () => button('Mobile settings').click())
  expect(openDestination).toHaveBeenCalledExactlyOnceWith({ kind: 'settings', route: { kind: 'section', section: 'phone', focus: null } })
})

it('says beside Reachable how the relay stands, and warns only when the person has to act', () => {
  mount(account, false, true, 'connected', true)
  expect(container.textContent).toContain('Connected')
  act(() => root.render(<></>))
  mount(account, false, true, 'unreachable', true)
  expect(container.textContent).toContain('Can’t reach HarnessDesk')
  expect(container.querySelector('[data-tone="warning"], .warning, [class*="warning"]')).not.toBeNull()
  act(() => root.render(<></>))
  mount({ ...account, desk: { ...account.desk, reachable: false } }, false, true, 'connected', true)
  expect(container.textContent).not.toContain('Connected')
})

it('describes account sign-out separately from LAN pairing', () => {
  mount(account, false, true)
  act(() => button('Sign out…').click())
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('This desk will no longer be reachable through your HarnessDesk account.')
})
