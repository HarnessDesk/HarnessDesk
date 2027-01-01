import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { PHONE_ALERTS_REASONS, phoneAlertsOf, type PhoneDeviceView, type PhoneLinkState, type PhonePairing, type ScreenState } from '@harnessdesk/protocol'
import { createPhoneState } from '../state/phone'
import { ALERTS_WHILE_CLOSED, alertsWhileClosed, BROWSER_ALLOW_WORDS, BROWSER_ANSWER_WORDS, BROWSER_LINK_DESC, BROWSER_LINK_NEEDS, BROWSER_LINK_STOPPED, BROWSER_START_DESC, connection, expiresIn, lastSeen, type PairingClock, PHONE_ALLOW_WORDS, PhoneAsk, phoneMatchCode, PhoneSettings, REMOVE_LAST_TURNS_OFF, PhoneSettingsSection, SWITCH_DESC, SWITCH_NO_PHONE, SWITCH_OFF_WITH_LAST_PHONE, USE_APPS_CHOOSE, USE_APPS_NEEDS_SWITCH, USE_APPS_ONLY_THIS } from './PhoneSettings'
import { PHONE_APP_URL } from './PhoneApp'
import { StoreProvider } from '../state/context'
import { ACCESSIBILITY_ELSEWHERE } from '../lib/mac-permissions'
import { previewStore } from '../preview/harness'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const clean: (() => void)[] = []
afterEach(() => { clean.splice(0).forEach(fn => fn()); document.body.innerHTML = '' })

const linked: PhoneLinkState = {
  enabled: true, deskName: 'Studio', deskId: 'desk', port: 4455, relay: 'off',
  devices: [{ id: 'd1', name: 'Jane Doe’s phone', tiers: ['read', 'run', 'answer'], createdAt: 1, lastSeenAt: null, route: null }],
  pending: [{ id: 'p1', name: 'Jane Doe’s tablet', deviceId: 'd2e4f6a8b0c1', requestedAt: 2 }],
  usedCodes: [],
  replacedCodes: [],
  refusals: [],
  refusalsMore: 0,
}
const code = (expiresAt: number, away = false): PhonePairing => ({ id: 'code-1', url: 'harnessdesk://pair?c=abc', expiresAt, addresses: [], away })
const mount = (state: PhoneLinkState, pairing: PhonePairing | null = null) => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  const handlers = { onPair: vi.fn(), onRevoke: vi.fn(), onCopyFailed: vi.fn() }
  const render = (next: PhoneLinkState, shown: PhonePairing | null = pairing, busy = false) =>
    act(() => root.render(<PhoneSettings state={next} pairing={shown} error={null} busy={busy} {...handlers} />))
  render(state)
  clean.push(() => { act(() => root.unmount()); box.remove() })
  return { box, render, ...handlers }
}
const press = (label: string, scope: ParentNode = document) =>
  act(() => { [...scope.querySelectorAll('button')].find(b => b.textContent === label)!.click() })

it('says the link is off when the desk was not started with it', () => {
  const { box } = mount({ ...linked, enabled: false })
  expect(box.textContent).toContain('The phone link is off on this desk.')
  expect(box.querySelector('button')).toBeNull()
})
it('lists paired phones, and leaves a waiting one to the one Allow this phone? dialog', () => {
  const { box } = mount(linked)
  expect(box.textContent).toContain('Jane Doe’s phone')
  // The dialog asks whatever page is open; the page asking again was the same question twice.
  expect(box.textContent).not.toContain('Jane Doe’s tablet')
  expect([...box.querySelectorAll('button')].some(button => button.textContent === 'Allow' || button.textContent === 'Not now')).toBe(false)
})
it('a phone\'s Read, Run, Answer chip says on hover what the phone can do with each', () => {
  const { box } = mount(linked)
  const chip = [...box.querySelectorAll<HTMLElement>('[title]')].find(one => one.textContent === 'Read, Run, Answer')
  expect(chip?.title).toBe("This phone can see sessions, Teams and the dashboard (Read); start, message, stop, rename and delete sessions (Run); approve or deny requests and answer the Lead's questions (Answer).")
})
it('asks about a waiting phone once, in the dialog, and answers it', async () => {
  const store = previewStore({ features: { lead: false, mobile: true } })
  store.phone.changed({ method: 'phone/changed', params: linked })
  const allow = vi.spyOn(store.phone, 'allow').mockResolvedValue(undefined as never)
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  clean.push(() => { act(() => root.unmount()); box.remove() })
  await act(async () => { root.render(<StoreProvider store={store}><PhoneAsk /></StoreProvider>) })
  const dialog = document.querySelector('[role="alertdialog"]')!
  expect(dialog.textContent).toContain('Jane Doe’s tablet showed this desk')
  const code = dialog.querySelector('code')!
  expect(code.textContent).toBe(phoneMatchCode(linked.pending[0]!.deviceId))
  expect(code.textContent).toMatch(/^\S{4}\u2009\S{4}$/)
  expect(code.textContent!.replace('\u2009', '')).toBe(linked.pending[0]!.deviceId.slice(0, 8))
  expect(code.getAttribute('data-slot')).toBe('code-text')
  expect(dialog.textContent).toContain(PHONE_ALLOW_WORDS)
  await act(async () => { [...dialog.querySelectorAll('button')].find(b => b.textContent?.startsWith('Allow'))!.click() })
  expect(allow).toHaveBeenCalledWith('p1')
})
it('a phone that left while it is asked about cannot be allowed until it is back, in the same dialog', async () => {
  const store = previewStore({ features: { lead: false, mobile: true } })
  const [ask] = linked.pending
  const say = (left?: 'away' | 'gone') => act(async () => { store.phone.changed({ method: 'phone/changed', params: { ...linked, pending: [{ ...ask!, ...(left ? { left } : {}) }] } }) })
  const allow = vi.spyOn(store.phone, 'allow').mockResolvedValue(undefined as never)
  await say()
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  clean.push(() => { act(() => root.unmount()); box.remove() })
  await act(async () => { root.render(<StoreProvider store={store}><PhoneAsk /></StoreProvider>) })
  const dialog = document.querySelector('[role="alertdialog"]')!
  const button = (label: string) => [...dialog.querySelectorAll('button')].find(one => one.textContent === label)
  expect(button('Allow')!.disabled).toBe(false)
  await say('away')
  expect(dialog.textContent).toContain('Allow this phone?')
  expect(dialog.textContent).toContain('Jane Doe’s tablet is not connected. Open HarnessDesk on it and try the same code again.')
  // Its screen shows nothing to compare with now; the code comes back with the phone.
  expect(dialog.textContent).not.toContain('Match on both screens'); expect(dialog.querySelector('code')).toBeNull()
  expect(button('Allow')!.disabled).toBe(true); expect(button('Not now')!.disabled).toBe(false)
  await act(async () => { button('Allow')!.click() })
  expect(allow).not.toHaveBeenCalled()
  // Back: the same dialog, which was never taken down, asks as before.
  await say()
  expect(document.querySelector('[role="alertdialog"]')).toBe(dialog)
  expect(dialog.textContent).not.toContain('not connected')
  expect(dialog.textContent).toContain('Match on both screens:')
  expect(dialog.querySelector('code')!.textContent).toBe(phoneMatchCode(ask!.deviceId))
  await act(async () => { button('Allow')!.click() })
  expect(allow).toHaveBeenCalledWith('p1')
})
it('a phone that is there is asked about before one that is away, and keeps its question when the other comes back', async () => {
  const store = previewStore({ features: { lead: false, mobile: true } })
  const one = (id: string, name: string, left?: 'away') => ({ id, name, deviceId: `${id}aaaaaaaa`, requestedAt: 1, code: id, ...(left ? { left } : {}) })
  const say = (...pending: PhoneLinkState['pending']) => act(async () => { store.phone.changed({ method: 'phone/changed', params: { ...linked, pending } }) })
  await say(one('p1', 'First phone', 'away'))
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  clean.push(() => { act(() => root.unmount()); box.remove() })
  await act(async () => { root.render(<StoreProvider store={store}><PhoneAsk /></StoreProvider>) })
  const shown = () => {
    const dialogs = [...document.querySelectorAll('[role="alertdialog"]')]
    expect(dialogs).toHaveLength(1)
    return [/First phone|Second phone/.exec(dialogs[0]!.textContent!)![0], ![...dialogs[0]!.querySelectorAll('button')].find(b => b.textContent === 'Allow')!.disabled]
  }
  expect(shown()).toEqual(['First phone', false])
  await say(one('p1', 'First phone', 'away'), one('p2', 'Second phone'))
  expect(shown()).toEqual(['Second phone', true])
  // Allow is about to be pressed for the second: the first coming back does not take the button's place.
  await say(one('p1', 'First phone'), one('p2', 'Second phone'))
  expect(shown()).toEqual(['Second phone', true])
  await say(one('p1', 'First phone'))
  expect(shown()).toEqual(['First phone', true])
})
it('a phone that is away while the desk is full is not said to be let in when it is back', async () => {
  const store = previewStore({ features: { lead: false, mobile: true } })
  store.phone.changed({ method: 'phone/changed', params: { ...linked, pending: [{ ...linked.pending[0]!, left: 'full' }] } })
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  clean.push(() => { act(() => root.unmount()); box.remove() })
  await act(async () => { root.render(<StoreProvider store={store}><PhoneAsk /></StoreProvider>) })
  const dialog = document.querySelector('[role="alertdialog"]')!
  expect(dialog.textContent).toContain('Jane Doe’s tablet is not connected, and this desk is already at its limit of paired devices. Remove one to add another.')
  expect(dialog.textContent).not.toContain('same code'); expect(dialog.textContent).not.toContain('Match on both screens')
  expect([...dialog.querySelectorAll('button')].find(b => b.textContent === 'Allow')!.disabled).toBe(true)
})
it('a phone that is gone: the dialog says so and offers a new code, which Settings › Mobile then shows', async () => {
  const store = previewStore({ features: { lead: false, mobile: true } })
  store.phone.changed({ method: 'phone/changed', params: { ...linked, pending: [{ ...linked.pending[0]!, left: 'gone' }] } })
  const deny = vi.spyOn(store.phone, 'deny').mockImplementation(async () => { store.phone.changed({ method: 'phone/changed', params: { ...linked, pending: [] } }) })
  const open = vi.fn()
  Object.assign(store, { openDestination: open })
  const issued = vi.spyOn(store.phone, 'pairing')
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  clean.push(() => { act(() => root.unmount()); box.remove() })
  await act(async () => { root.render(<StoreProvider store={store}><PhoneAsk /></StoreProvider>) })
  const dialog = document.querySelector('[role="alertdialog"]')!
  expect(dialog.textContent).toContain('This phone has gone')
  expect(dialog.textContent).toContain('Jane Doe’s tablet left before it was allowed.')
  expect([...dialog.querySelectorAll('button')].some(one => one.textContent === 'Allow')).toBe(false)
  await act(async () => { [...dialog.querySelectorAll('button')].find(one => one.textContent === 'New code')!.click() })
  expect(deny).toHaveBeenCalledWith('p1')
  expect(open).toHaveBeenCalledWith({ kind: 'settings', route: { kind: 'section', section: 'phone', focus: null } })
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  // The page makes the code as it comes into view, once, also with a phone paired already.
  const page = await openPage(store)
  expect(issued).toHaveBeenCalledTimes(1)
  expect(qr(page)).not.toBeNull()
  await act(async () => { store.phone.changed({ method: 'phone/changed', params: { ...linked, pending: [] } }) })
  expect(issued).toHaveBeenCalledTimes(1)
})
it('draws the code from the link and asks before removing a phone', () => {
  const { box, onRevoke, onPair } = mount(linked, code(Date.now() + 1000))
  expect(box.querySelector('svg[aria-label="Pairing code"]')).not.toBeNull()
  press('New code', box); expect(onPair).toHaveBeenCalled()
  press('Remove', box)
  expect(onRevoke).not.toHaveBeenCalled()
  press('Remove phone'); expect(onRevoke).toHaveBeenCalledWith(linked.devices[0])
})
it('says how each phone is connected, and whether the code works away from this network', () => {
  const { box } = mount({ ...linked, devices: [{ ...linked.devices[0]!, route: 'account' }, { ...linked.devices[0]!, id: 'd3', name: 'Tablet', route: 'nearby' }] },
    code(Date.now() + 1000, true))
  expect(box.textContent).toContain('Connected through your account')
  expect(box.textContent).toContain('Connected on this network')
  expect(box.textContent).toContain('on this network or away from it')
})
// Account-mode check, 2026-12-11: Settings › Mobile never said whether a phone could be alerted with its app closed.
it('says on each phone whether alerts reach it with its app closed, and why not, by the reason the phone is given', () => {
  const phone = linked.devices[0]!
  const { box } = mount({ ...linked, devices: [
    { ...phone, id: 'a', name: 'Ready', alerts: phoneAlertsOf(null) },
    { ...phone, id: 'b', name: 'Old', alerts: phoneAlertsOf('unconfirmed') },
    { ...phone, id: 'c', name: 'Denied', alerts: phoneAlertsOf('not-allowed') },
    { ...phone, id: 'd', name: 'Unregistered', alerts: phoneAlertsOf('not-registered') },
    { ...phone, id: 'e', name: 'Nearby', alerts: phoneAlertsOf('no-account') },
  ] }, null)
  const row = (name: string) => [...box.querySelectorAll('[data-slot="row"]')].find(one => one.textContent?.includes(name))!.textContent!
  expect(row('Ready')).toContain('Not connected yet. Alerts reach it with its app closed.')
  expect(row('Old')).toContain('the phone has not said whether it allows them')
  expect(row('Denied')).toContain('only while its app is open: notifications are not allowed for the app on the phone')
  expect(row('Unregistered')).toContain('has not registered for notifications with your account yet')
  expect(row('Nearby')).toContain('this computer is not signed in to a HarnessDesk account')
  // Every reason the phone can be given has its sentence here.
  for (const reason of PHONE_ALERTS_REASONS) expect(alertsWhileClosed(phoneAlertsOf(reason))).toBe(ALERTS_WHILE_CLOSED[reason])
})
// Account-mode check, 2026-12-11: a phone's row said "Last seen 12/11/2026, 3:15:54 PM".
it('says when a phone was last seen in the app\'s short form, never a raw timestamp', () => {
  const now = new Date(2026, 11, 11, 16, 0).getTime()
  const today = new Date(2026, 11, 11, 15, 15, 54).getTime()
  expect(lastSeen(today, now)).toMatch(/^Last seen 3:15\sPM$/)
  expect(lastSeen(new Date(2026, 11, 10, 9, 4).getTime(), now)).toMatch(/^Last seen Yesterday 9:04\sAM$/)
  expect(lastSeen(null, now)).toBe('Not connected yet')
  expect(connection({ ...linked.devices[0]!, lastSeenAt: today }, now)).not.toMatch(/2026|:54/)
})
it('Allow this phone? says what the phone may do in plain words, with no tier codes in the sentence', () => {
  expect(PHONE_ALLOW_WORDS).toContain('see your sessions')
  expect(PHONE_ALLOW_WORDS).toContain('answer permission requests')
  expect(PHONE_ALLOW_WORDS).not.toMatch(/\((Read|Run|Answer)\)/)
})

it('the apps switch says, before it is turned on, that an allowed phone sees open windows by title', () => {
  expect(SWITCH_DESC).toContain('open windows by title')
})

/* Add a phone: the code on the page while it can pair, and only then. */

const COPY = '[aria-label="Copy the pairing link"]'
const qr = (box: ParentNode) => box.querySelector('svg[aria-label="Pairing code"]')
const copyButton = (box: ParentNode) => box.querySelector<HTMLButtonElement>(COPY)
const clipboard = (writeText: (text: string) => Promise<void>) => {
  const before = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  clean.push(() => { if (before) Object.defineProperty(navigator, 'clipboard', before); else delete (navigator as { clipboard?: unknown }).clipboard })
}

it('shows the pairing link whole, as text the person can select, and copies exactly that link', async () => {
  const writeText = vi.fn(async (_text: string) => {}); clipboard(writeText)
  const pairing = code(Date.now() + 60_000)
  const { box, onCopyFailed } = mount(linked, pairing)
  expect(box.textContent).toContain('Or paste the link on the phone')
  // A labelled button, not a bare icon: the fallback is an action the person has to find.
  expect(copyButton(box)!.textContent).toBe('Copy link')
  // The link is on the page beside its code, selectable in one click: a copy that never reached the phone left no
  // other way to carry it there (blind review, round 28).
  const shown = box.querySelector('[data-slot="pairing-link"]')!
  expect(shown.textContent).toBe(pairing.url)
  expect(shown.className).toContain('select-all')
  await act(async () => { copyButton(box)!.click() })
  expect(writeText).toHaveBeenCalledTimes(1)
  expect(writeText).toHaveBeenCalledWith(pairing.url)
  expect(onCopyFailed).not.toHaveBeenCalled()
})

it('a clipboard that refuses is handed to the page to say so', async () => {
  clipboard(vi.fn(async () => { throw new Error('denied') }))
  const { box, onCopyFailed } = mount(linked, code(Date.now() + 60_000))
  await act(async () => { copyButton(box)!.click() })
  await act(async () => { await Promise.resolve() })
  expect(onCopyFailed).toHaveBeenCalledTimes(1)
})

it('an expired code leaves the page at its time, and New code stays', () => {
  vi.useFakeTimers({ now: 1_000_000 })
  clean.push(() => vi.useRealTimers())
  const { box, onPair } = mount({ ...linked, pending: [] }, code(1_000_000 + 600_000))
  expect(qr(box)).not.toBeNull(); expect(copyButton(box)).not.toBeNull()
  act(() => { vi.advanceTimersByTime(599_999) })
  expect(qr(box)).not.toBeNull()
  act(() => { vi.advanceTimersByTime(1) })
  expect(qr(box)).toBeNull(); expect(copyButton(box)).toBeNull()
  expect(box.textContent).toContain('Expired. Choose New code.')
  expect(box.textContent).not.toContain('Expires in')
  // A fact on the row, not an alarm.
  expect(box.querySelector('[role=alert]')).toBeNull()
  press('New code', box); expect(onPair).toHaveBeenCalled()
})

it('counts the code down every second on the page’s own clock, then says it expired', () => {
  let now = 5_000_000
  const ticks = new Set<() => void>()
  const alarms = new Map<() => void, number>()
  const clock: PairingClock = {
    now: () => now,
    every: (_ms, tick) => { ticks.add(tick); return () => ticks.delete(tick) },
    after: (ms, done) => { alarms.set(done, now + ms); return () => alarms.delete(done) },
  }
  const advance = (ms: number) => act(() => {
    now += ms
    ticks.forEach(tick => tick())
    alarms.forEach((at, done) => { if (now >= at) { alarms.delete(done); done() } })
  })
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  act(() => root.render(<PhoneSettings state={{ ...linked, pending: [] }} pairing={code(now + 272_000)} error={null} busy={false}
    onPair={vi.fn()} onRevoke={vi.fn()} clock={clock} />))
  clean.push(() => { act(() => root.unmount()); box.remove() })
  expect(box.textContent).toContain('Expires in 4:32.')
  // One line ticks every second; the page itself waits on a single alarm at the code's end.
  expect(ticks.size).toBe(1); expect([...alarms.values()]).toEqual([now + 272_000])
  expect(box.textContent).not.toMatch(/until|[AP]M/)
  advance(1000); expect(box.textContent).toContain('Expires in 4:31.')
  advance(500); expect(box.textContent).toContain('Expires in 4:31.')
  advance(270_000); expect(box.textContent).toContain('Expires in 0:01.')
  advance(500); expect(box.textContent).toContain('Expired. Choose New code.')
  expect(qr(box)).toBeNull()
  expect(ticks.size).toBe(0); expect(alarms.size).toBe(0)
})

it('writes what is left as minutes and seconds, rounding a part second up', () => {
  expect(expiresIn(600_000)).toBe('10:00')
  expect(expiresIn(272_000)).toBe('4:32')
  expect(expiresIn(59_001)).toBe('1:00')
  expect(expiresIn(1)).toBe('0:01')
  expect(expiresIn(-5)).toBe('0:00')
})

it('a code a phone used leaves the page with the host’s word, and stays used past its time', () => {
  vi.useFakeTimers({ now: 1_000_000 })
  clean.push(() => vi.useRealTimers())
  const pairing = code(1_000_000 + 600_000)
  const { box, render } = mount({ ...linked, pending: [] }, pairing)
  expect(qr(box)).not.toBeNull()
  // Another code used, or a used list that names a different code, leaves this one on the page.
  render({ ...linked, pending: [], usedCodes: ['code-0'] })
  expect(qr(box)).not.toBeNull()
  // The host spends the code when the phone shows it; "Allow this phone?" follows with it still spent.
  render({ ...linked, pending: [], usedCodes: ['code-0', pairing.id] })
  expect(qr(box)).toBeNull(); expect(copyButton(box)).toBeNull()
  expect(box.textContent).toContain('A phone used this code.')
  render({ ...linked, usedCodes: ['code-0', pairing.id] })
  expect(box.textContent).not.toContain('Jane Doe’s tablet') // asked in the dialog, not again on the page
  expect(qr(box)).toBeNull()
  act(() => { vi.advanceTimersByTime(600_000) })
  expect(box.textContent).toContain('A phone used this code.')
  expect([...box.querySelectorAll('button')].some(button => button.textContent === 'New code')).toBe(true)
})

it('a used code leaves the page once its phone is answered: unpairing later does not bring the old word back', () => {
  const pairing = code(Date.now() + 600_000)
  const { box, render } = mount({ ...linked, pending: [] }, pairing)
  render({ ...linked, usedCodes: [pairing.id] })
  expect(box.textContent).toContain('A phone used this code.')
  // Allowed: the ask is gone and the phone is paired.
  render({ ...linked, pending: [], devices: [...linked.devices, { ...linked.devices[0]!, id: 'd2', name: 'Jane Doe’s tablet' }], usedCodes: [pairing.id] })
  expect(box.textContent).not.toContain('A phone used this code.')
  expect(box.textContent).toContain('Shows a code that works once, for ten minutes.')
  expect([...box.querySelectorAll('button')].some(button => button.textContent === 'Show code')).toBe(true)
  render({ ...linked, pending: [], devices: [], usedCodes: [pairing.id] })
  expect(box.textContent).not.toContain('A phone used this code.')
})

it('a used code leaves the page when its phone is allowed between two reads, with no ask ever drawn', () => {
  const pairing = code(Date.now() + 600_000)
  const { box, render } = mount({ ...linked, pending: [] }, pairing)
  const tablet = { ...linked.devices[0]!, id: 'd2', name: 'Jane Doe’s tablet' }
  render({ ...linked, pending: [], devices: [...linked.devices, tablet], usedCodes: [pairing.id] })
  expect(box.textContent).not.toContain('A phone used this code.')
  expect([...box.querySelectorAll('button')].some(button => button.textContent === 'Show code')).toBe(true)
  render({ ...linked, pending: [], devices: [], usedCodes: [pairing.id] })
  expect(box.textContent).not.toContain('A phone used this code.')
})

it('a used code with no new phone and no ask seen still says it was used', () => {
  const pairing = code(Date.now() + 600_000)
  const { box, render } = mount({ ...linked, pending: [] }, pairing)
  render({ ...linked, pending: [], usedCodes: [pairing.id] })
  expect(box.textContent).toContain('A phone used this code.')
})

it('keeps saying a phone used the code while an assistant asks or connects, since that is answered on its own page', () => {
  const pairing = code(Date.now() + 600_000)
  const { box, render } = mount({ ...linked, pending: [] }, pairing)
  render({ ...linked, pending: [], usedCodes: [pairing.id] })
  expect(box.textContent).toContain('A phone used this code.')
  render({ ...linked, pending: [{ id: 'a1', kind: 'assistant', name: 'Example Assistant', deviceId: 'd9', requestedAt: 1 }], usedCodes: [pairing.id] })
  render({ ...linked, pending: [], devices: [...linked.devices, { ...linked.devices[0]!, id: 'd9', kind: 'assistant', name: 'Example Assistant' }], usedCodes: [pairing.id] })
  expect(box.textContent).toContain('A phone used this code.')
})

it('a code a newer code replaced leaves the page and says so, and New code stays', () => {
  const pairing = code(Date.now() + 600_000)
  const { box, render } = mount({ ...linked, pending: [], replacedCodes: ['code-0'] }, pairing)
  expect(qr(box)).not.toBeNull()
  render({ ...linked, pending: [], replacedCodes: ['code-0', pairing.id] })
  expect(qr(box)).toBeNull(); expect(copyButton(box)).toBeNull()
  expect(box.textContent).toContain('A newer code replaced this one.')
  expect([...box.querySelectorAll('button')].some(button => button.textContent === 'New code')).toBe(true)
})

it('New code pressed here does not call the code on the page replaced while its answer is on the way', () => {
  const pairing = code(Date.now() + 600_000)
  const { box, render } = mount({ ...linked, pending: [] }, pairing)
  render({ ...linked, pending: [], replacedCodes: [pairing.id] }, pairing, true)
  expect(qr(box)).not.toBeNull()
  expect(box.textContent).not.toContain('A newer code replaced this one.')
  render({ ...linked, pending: [], replacedCodes: [pairing.id] }, { ...pairing, id: 'code-2' }, false)
  expect(qr(box)).not.toBeNull()
  expect(box.textContent).not.toContain('A newer code replaced this one.')
})

it('a new code after a used one is on the page again, with its own link', async () => {
  const writeText = vi.fn(async (_text: string) => {}); clipboard(writeText)
  const used = code(Date.now() + 60_000)
  const { box, render } = mount({ ...linked, usedCodes: [used.id] }, used)
  expect(qr(box)).toBeNull()
  const fresh = { ...used, id: 'code-2', url: 'harnessdesk://pair?c=def' }
  render({ ...linked, usedCodes: [used.id] }, fresh)
  expect(qr(box)).not.toBeNull()
  await act(async () => { copyButton(box)!.click() })
  expect(writeText).toHaveBeenCalledWith(fresh.url)
})

it('the page drops the code it showed once the host says a phone used it', async () => {
  const store = previewStore({ features: { lead: false, mobile: true } })
  store.phone.changed({ method: 'phone/changed', params: { ...linked, pending: [] } })
  const issued = vi.spyOn(store.phone, 'pairing')
  const box = await openPage(store)
  await act(async () => { [...box.querySelectorAll('button')].find(b => b.textContent === 'Show code')!.click() })
  expect(qr(box)).not.toBeNull()
  const { id } = await issued.mock.results[0]!.value as PhonePairing
  await act(async () => { store.phone.changed({ method: 'phone/changed', params: { ...linked, usedCodes: [id] } }) })
  expect(qr(box)).toBeNull()
  expect(box.textContent).toContain('A phone used this code.')
  expect(box.textContent).not.toContain('Jane Doe’s tablet') // asked in the dialog, not again on the page
})

it('the state follows the host: notifications replace it, a reset turns it off, actions name the method', async () => {
  const request = vi.fn(async () => linked) as never
  const phone = createPhoneState({ request })
  const seen = vi.fn(); phone.subscribe(seen)
  phone.changed({ method: 'phone/changed', params: linked })
  expect(phone.state.devices).toHaveLength(1); expect(seen).toHaveBeenCalledTimes(1)
  await phone.allow('p1'); await phone.revoke('d1'); await phone.deny('p1'); await phone.pairing()
  expect((request as unknown as ReturnType<typeof vi.fn>).mock.calls.map(c => c[0])).toEqual(['phone/allow', 'phone/revoke', 'phone/deny', 'phone/pairing'])
  phone.reset(); expect(phone.state.enabled).toBe(false)
})

/* Settings › Mobile › This computer's apps. */

const granted = { screenRecording: true, accessibility: true }
const screenOff: ScreenState = { enabled: false, available: false, reason: 'off', permissions: granted, session: null }
const ready: ScreenState = { enabled: true, available: true, permissions: granted, session: null }
const mountScreen = (screen: ScreenState, state: PhoneLinkState = linked) => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  const actions = { onEnable: vi.fn(), onAllowPermission: vi.fn(), onUseApps: vi.fn(), onStop: vi.fn() }
  act(() => root.render(<PhoneSettings state={state} pairing={null} error={null} busy={false} onPair={vi.fn()} onRevoke={vi.fn()}
    screen={screen} screenActions={actions} />))
  clean.push(() => { act(() => root.unmount()); box.remove() })
  return { box, ...actions }
}
const toggle = (label: string, scope: ParentNode = document) => {
  const control = scope.querySelector<HTMLElement>(`[aria-label="${label}"]`)!
  act(() => { control.click() })
  return control
}
const SWITCH = 'Use this computer\'s apps from a phone'

it('off: the switch unchecked, and a phone\u2019s own Use apps turns both on in one act (round 19); the desk\u2019s switch alone turns no phone on', () => {
  const { box, onEnable, onUseApps } = mountScreen(screenOff)
  const control = box.querySelector(`[aria-label="${SWITCH}"]`)!
  expect(control.getAttribute('aria-checked')).toBe('false')
  expect(box.textContent).not.toContain('macOS permissions')
  const phone = box.querySelector<HTMLElement>('[aria-label="Let Jane Doe’s phone use apps"]')!
  expect(phone.hasAttribute('disabled') || phone.getAttribute('aria-disabled') === 'true').toBe(false)
  expect(box.textContent).toContain(USE_APPS_NEEDS_SWITCH)
  expect(USE_APPS_NEEDS_SWITCH).toContain('Also turns on using this computer\'s apps from a phone')
  act(() => { phone.click() })
  expect(onUseApps).toHaveBeenCalledWith(linked.devices[0], true, true)
  expect(onEnable).not.toHaveBeenCalled()
  toggle(SWITCH, box)
  expect(onEnable).toHaveBeenCalledWith(true)
  expect(onUseApps).toHaveBeenCalledTimes(1)
})

it('turning the switch on leaves each phone\u2019s Use apps where it was: the note above them changes its words, not its place', () => {
  const off = mountScreen(screenOff)
  // The Use apps block, line by line: its label, the note, then the phones' rows.
  const lines = (box: HTMLElement) => {
    const phone = box.querySelector('[aria-label="Let Jane Doe’s phone use apps"]')!
    const head = [...box.querySelectorAll('*')].find(node => node.textContent === 'Use apps' && node.children.length === 0)!
    let block: Element | null = head.parentElement
    while (block && !block.contains(phone)) block = block.parentElement
    return [...(block?.children ?? [])].map(child => child.contains(phone) ? 'rows' : child.textContent ?? '')
  }
  const before = lines(off.box)
  expect(before.some(line => line === USE_APPS_NEEDS_SWITCH)).toBe(true)
  const on = mountScreen(ready)
  const after = lines(on.box)
  expect(after.some(line => line === USE_APPS_CHOOSE)).toBe(true)
  expect(after.length).toBe(before.length)
  expect(after.indexOf('rows')).toBe(before.indexOf('rows'))
})

it('off without phones: no Use apps list at all', () => {
  const { box } = mountScreen(screenOff, { ...linked, devices: [], pending: [] })
  expect(box.querySelector('[aria-label^="Let "][aria-label$=" use apps"]')).toBeNull()
  expect(box.textContent).not.toContain(USE_APPS_NEEDS_SWITCH)
})

it('on with a grant missing: each grant says where it stands, and only the missing one has a button', () => {
  const { box, onAllowPermission } = mountScreen({ ...ready, available: false, reason: 'permissions', permissions: { screenRecording: false, accessibility: true } })
  expect(box.textContent).toContain('macOS permissions')
  expect(box.textContent).toContain('Not granted')
  expect(box.textContent).toContain('Granted')
  expect([...box.querySelectorAll('button')].some(button => button.textContent === 'Allow Accessibility')).toBe(false)
  press('Allow Screen Recording', box)
  expect(onAllowPermission).toHaveBeenCalledWith('screenRecording')
  expect(box.textContent).not.toContain(ACCESSIBILITY_ELSEWHERE)
})

it('Accessibility missing: the row gives the name newer versions of macOS list it under', () => {
  const { box } = mountScreen({ ...ready, available: false, reason: 'permissions', permissions: { screenRecording: true, accessibility: false } })
  expect(box.textContent).toContain('Allow Accessibility')
  expect(box.textContent).toContain(ACCESSIBILITY_ELSEWHERE)
  // As System Settings titles that list on macOS 27.2.1 and on 27.3.1.
  for (const name of ['Device Control and Data Access', 'System & App Protection Override']) expect(box.textContent).toContain(name)
  // On 27.3.1 an app that asked is not in the list until it is chosen under the +.
  expect(box.textContent).toContain('press + there and choose it')
})

it('on below macOS 14: the reason, with nothing to press', () => {
  const { box } = mountScreen({ ...ready, available: false, reason: 'macos', permissions: { screenRecording: false, accessibility: false } })
  expect(box.textContent).toContain('This computer needs macOS 14 or later to share its apps with a phone.')
  expect([...box.querySelectorAll('button')].some(button => button.textContent?.startsWith('Allow '))).toBe(false)
})

it('a computer that cannot share its apps says why with the switch off, and offers nothing to turn on', () => {
  const unsupported = { ...screenOff, reason: 'macos', permissions: { screenRecording: false, accessibility: false } } as const
  const { box, onEnable } = mountScreen(unsupported)
  expect(box.textContent).toContain('This computer needs macOS 14 or later to share its apps with a phone.')
  expect(box.querySelector(`[aria-label="${SWITCH}"]`)!.hasAttribute('disabled') || box.querySelector(`[aria-label="${SWITCH}"]`)!.getAttribute('aria-disabled') === 'true').toBe(true)
  expect(box.querySelector('[aria-label^="Let "][aria-label$=" use apps"]')).toBeNull()
  expect(box.textContent).not.toContain('macOS permissions')
  toggle(SWITCH, box)
  expect(onEnable).not.toHaveBeenCalled()
  // A phone that still holds the permission keeps its row, so it can be turned off there.
  const held: PhoneLinkState = { ...linked, devices: [{ ...linked.devices[0]!, tiers: ['read', 'screen'] }] }
  const kept = mountScreen(unsupported, held)
  const phone = kept.box.querySelector('[aria-label="Let Jane Doe’s phone use apps"]')!
  expect(phone.getAttribute('aria-checked')).toBe('true')
  toggle('Let Jane Doe’s phone use apps', kept.box)
  expect(kept.onUseApps).toHaveBeenCalledWith(held.devices[0], false)
})

it('on and ready with phones: no grants to show, and Use apps per phone, off unless granted', () => {
  const state: PhoneLinkState = { ...linked, devices: [linked.devices[0]!, { ...linked.devices[0]!, id: 'd3', name: 'Jane Doe’s tablet', tiers: ['read', 'screen'] }] }
  const { box, onUseApps } = mountScreen(ready, state)
  expect(box.textContent).not.toContain('macOS permissions')
  expect(box.querySelector('[aria-label="Let Jane Doe’s phone use apps"]')!.getAttribute('aria-checked')).toBe('false')
  expect(box.querySelector('[aria-label="Let Jane Doe’s tablet use apps"]')!.getAttribute('aria-checked')).toBe('true')
  expect(box.textContent).toContain('Read, Use apps')
  toggle('Let Jane Doe’s phone use apps', box)
  expect(onUseApps).toHaveBeenCalledWith(state.devices[0], true)
})

it('on and ready without phones: no Use apps list, and the switch says no phone is paired and what turns it off', () => {
  const { box } = mountScreen(ready, { ...linked, devices: [], pending: [] })
  expect(box.textContent).toContain(SWITCH)
  expect(box.textContent).not.toContain('Use apps')
  expect(box.querySelector('[aria-label^="Let "][aria-label$=" use apps"]')).toBeNull()
  expect(box.textContent?.match(/No phone is paired\./g)).toHaveLength(1)
  // On with no phone (turned on before any phone was paired): its row says why nothing uses it.
  expect(box.querySelector(`[aria-label="${SWITCH}"]`)!.getAttribute('aria-checked')).toBe('true')
  expect(box.textContent).toContain(SWITCH_NO_PHONE)
  expect(box.textContent).not.toContain(SWITCH_DESC)
})

it('with a phone paired the switch keeps its own description, and off it never says a phone is missing', () => {
  expect(mountScreen(ready).box.textContent).not.toContain(SWITCH_NO_PHONE)
  const off = mountScreen(screenOff, { ...linked, devices: [], pending: [] }).box.textContent
  expect(off).toContain(SWITCH_DESC)
  expect(off).not.toContain(SWITCH_NO_PHONE)
})

it('off because the last phone was removed, the switch says so in its own line', () => {
  const none = { ...linked, devices: [], pending: [] }
  const box = mountScreen({ ...screenOff, offWithLastPhone: true }, none).box
  expect(box.textContent).toContain(SWITCH_OFF_WITH_LAST_PHONE)
  expect(box.textContent).not.toContain(SWITCH_DESC)
  expect(mountScreen(screenOff, none).box.textContent).not.toContain(SWITCH_OFF_WITH_LAST_PHONE)
})

it('a live session names the phone, the app and the window, and Stop ends it', () => {
  const { box, onStop } = mountScreen({ ...ready, session: { device: 'd1', deviceName: 'Jane Doe’s phone', app: 'Safari', title: 'Sign in – Example' } })
  expect(box.textContent).toContain('Jane Doe’s phone is using Safari')
  expect(box.textContent).toContain('Sign in – Example')
  press('Stop', box)
  expect(onStop).toHaveBeenCalled()
})

it('the screen state follows the host: screen/changed replaces it, a reset clears it, actions name their methods', async () => {
  const request = vi.fn(async (method: string) => method === 'phone/device/update' ? linked : method === 'screen/stop' ? { restored: true } : ready) as never
  const phone = createPhoneState({ request })
  expect(phone.screen).toBeNull()
  phone.changed({ method: 'screen/changed', params: ready })
  expect(phone.screen).toEqual(ready)
  await phone.refreshScreen(); await phone.setScreenEnabled(false); await phone.stopScreen(); await phone.setTiers('d1', ['read', 'screen'])
  const calls = (request as unknown as ReturnType<typeof vi.fn>).mock.calls
  expect(calls.map(c => c[0])).toEqual(['screen/state', 'screen/settings/update', 'screen/stop', 'screen/state', 'phone/device/update'])
  expect(calls[1]![1]).toEqual({ enabled: false })
  expect(calls[2]![1]).toEqual({})
  expect(calls[4]![1]).toEqual({ device: 'd1', tiers: ['read', 'screen'] })
  phone.reset(); expect(phone.screen).toBeNull()
})

it('the page asks macOS for a missing grant, opens System Settings when macOS has asked before, and reads the state again on focus', async () => {
  const store = previewStore({ features: { lead: false, mobile: true } })
  store.phone.changed({ method: 'phone/changed', params: linked })
  store.screenState = { ...ready, available: false, reason: 'permissions', permissions: { screenRecording: false, accessibility: true } }
  const asked = vi.spyOn(store, 'requestComputerPermissions').mockResolvedValue({ settings: { enabled: false, alwaysAllow: [], alwaysDeny: [] }, permissions: { screenRecording: false, accessibility: true }, available: true })
  const opened = vi.spyOn(store, 'openComputerPermissionSettings').mockResolvedValue()
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  await act(async () => root.render(<StoreProvider store={store}><PhoneSettingsSection /></StoreProvider>))
  clean.push(() => { act(() => root.unmount()); box.remove() })
  expect(box.textContent).toContain('Not granted')
  await act(async () => { [...box.querySelectorAll('button')].find(b => b.textContent === 'Allow Screen Recording')!.click() })
  expect(asked).toHaveBeenCalled()
  expect(opened).toHaveBeenCalledWith('screenRecording')
  store.screenState = ready
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(box.textContent).not.toContain('Not granted')
  expect(box.querySelector('[aria-label="Let Jane Doe’s phone use apps"]')).not.toBeNull()
})

const openPage = async (store: ReturnType<typeof previewStore>) => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  await act(async () => root.render(<StoreProvider store={store}><PhoneSettingsSection /></StoreProvider>))
  clean.push(() => { act(() => root.unmount()); box.remove() })
  return box
}
const switchOf = (box: ParentNode) => box.querySelector(`[aria-label="Use this computer's apps from a phone"]`)
const held = (box: ParentNode) => switchOf(box)!.hasAttribute('disabled') || switchOf(box)!.getAttribute('aria-disabled') === 'true'

it('a read still out holds nothing: the switch is drawn held until the screen state answers, and the page can be pressed meanwhile', async () => {
  const store = previewStore({ features: { lead: false, mobile: true } })
  store.phone.changed({ method: 'phone/changed', params: linked })
  // The host's screen state waits on macOS's grants and can take seconds; the link's own read is also slow here.
  let answer!: (state: ScreenState) => void
  vi.spyOn(store.phone, 'refreshScreen').mockImplementationOnce(() => new Promise<ScreenState>(resolve => { answer = resolve }).then(state => store.phone.changed({ method: 'screen/changed', params: state })))
  vi.spyOn(store.phone, 'refresh').mockImplementationOnce(() => new Promise(() => {}))
  const box = await openPage(store)
  expect(switchOf(box)).not.toBeNull()
  expect(held(box)).toBe(true)
  expect([...box.querySelectorAll('button')].find(b => b.textContent === 'Show code')!.disabled).toBe(false)
  await act(async () => answer({ ...ready, enabled: false, reason: 'off' }))
  expect(held(box)).toBe(false)
})

it('a read the store discarded is read again: a reset while the page is open does not leave the switch unread', async () => {
  const store = previewStore({ features: { lead: false, mobile: true } })
  store.phone.changed({ method: 'phone/changed', params: linked })
  store.screenState = { ...ready, enabled: false, reason: 'off' }
  const reads = vi.spyOn(store.phone, 'refreshScreen')
  // The first read is out when the store resets and the link comes back as it was: the read is discarded, and the
  // page has to notice the reset even though the state it shows did not change.
  let discard!: (error: Error) => void
  reads.mockImplementationOnce(() => new Promise((_, reject) => { discard = reject }))
  const box = await openPage(store)
  await act(async () => {
    store.phone.reset()
    discard(new Error('Mobile settings changed. Try again.'))
    store.phone.changed({ method: 'phone/changed', params: linked })
  })
  expect(reads.mock.calls.length).toBeGreaterThanOrEqual(2)
  expect(box.textContent).not.toContain('Mobile settings changed')
  expect(held(box)).toBe(false)
})

it('says a device tried to connect, why it was refused and how long ago, and drops the notice when it expires or a phone pairs', () => {
  vi.useFakeTimers()
  try {
    const at = Date.now() - 120_000
    const refused = { ...linked, devices: [], pending: [], refusals: [{ reason: 'not-paired', at, name: 'Jane Doe’s phone' } as const] }
    const { box, render } = mount(refused)
    expect(box.textContent).toContain('A device tried to connect')
    expect(box.textContent).toContain('“Jane Doe’s phone” tried to connect 2 minutes ago, but it is not paired. Pair it with a new code.')
    // An unnamed device and each other reason read in their own words.
    render({ ...refused, refusals: [
      { reason: 'code-used', at, name: null }, { reason: 'code-expired', at, name: null }, { reason: 'removed', at, name: null }, { reason: 'unknown-key', at, name: null },
    ] })
    expect(box.textContent).toContain('A device tried to connect 2 minutes ago, but its pairing code had already been used.')
    expect(box.textContent).toContain('its pairing code had expired or been replaced')
    expect(box.textContent).toContain('it was removed from this desk')
    expect(box.textContent).toContain('it could not prove it is the phone it claims to be')
    // Ten minutes on, with no word from the host, the notice is gone.
    render(refused)
    act(() => { vi.advanceTimersByTime(7 * 60_000) })
    expect(box.textContent).toContain('9 minutes ago')
    act(() => { vi.advanceTimersByTime(2 * 60_000) })
    expect(box.textContent).not.toContain('A device tried to connect')
    // A pairing empties the list host-side, and the notice goes with it.
    render({ ...refused, refusals: [{ reason: 'not-paired', at: Date.now(), name: null }] })
    expect(box.textContent).toContain('A device tried to connect')
    render({ ...refused, refusals: [] })
    expect(box.textContent).not.toContain('A device tried to connect')
  } finally { vi.useRealTimers() }
})

it('shows a refused device\'s name as text, cleaned of control sequences and markup', () => {
  const { box } = mount({ ...linked, refusals: [{ reason: 'not-paired', at: Date.now(), name: '\u001b[31m<img src=x onerror=alert(1)>Evil' }] })
  expect(box.querySelector('img')).toBeNull()
  expect(box.textContent).not.toContain('\u001b')
  expect(box.textContent).toContain('Evil')
})

it('words the unmatched code, the full desk and the overflow without a call to action where none is earned, and strips bidi and quote characters from a name', () => {
  const at = Date.now()
  const { box } = mount({ ...linked, refusalsMore: 3, refusals: [
    { reason: 'code-unknown', at, name: null }, { reason: 'unknown-key', at, name: null }, { reason: 'desk-full', at, name: 'Eve‮​ “x”' },
  ] })
  expect(box.textContent).toContain('its pairing code is not one this desk can match.')
  expect(box.textContent).toContain('it could not prove it is the phone it claims to be.')
  expect(box.textContent).not.toContain('could not prove it is the phone it claims to be. Pair')
  expect(box.textContent).toContain('this desk is already at its limit of paired devices. Remove one to add another.')
  expect(box.textContent).toContain("“Eve 'x'” tried to connect")
  expect(box.textContent).not.toMatch(/[‮​]/)
  expect(box.textContent).toContain('and 3 more')
})

it('shows "999+" once the count has reached its cap', () => {
  const { box } = mount({ ...linked, refusalsMore: 999, refusals: [{ reason: 'not-paired', at: Date.now(), name: null }] })
  expect(box.textContent).toContain('and 999+ more')
})


it('while the switch is turning on, it shows where it is going and says the desk is checking with macOS', async () => {
  const store = previewStore({ features: { lead: false, mobile: true } })
  store.phone.changed({ method: 'phone/changed', params: linked })
  store.phone.changed({ method: 'screen/changed', params: { enabled: false, available: false, reason: 'off', permissions: { screenRecording: false, accessibility: false }, session: null } })
  vi.spyOn(store.phone, 'refreshScreen').mockResolvedValue()
  let finish!: () => void
  vi.spyOn(store.phone, 'setScreenEnabled').mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  const box = await openPage(store)
  expect(box.textContent).not.toContain('Turning on')
  await act(async () => { (switchOf(box) as HTMLElement).click() })
  expect(box.textContent).toContain('Turning on: checking Screen Recording and Accessibility with macOS.')
  expect(switchOf(box)!.getAttribute('aria-busy')).toBe('true')
  expect(switchOf(box)!.getAttribute('aria-checked')).toBe('true')
  await act(async () => { finish() })
  expect(box.textContent).not.toContain('Turning on')
})

it('allowing a phone while the apps switch is off turns the switch on first, then allows that phone (round 19)', async () => {
  const store = previewStore({ features: { lead: false, mobile: true } })
  store.phone.changed({ method: 'phone/changed', params: linked })
  store.phone.changed({ method: 'screen/changed', params: { enabled: false, available: false, reason: 'off', permissions: { screenRecording: true, accessibility: true }, session: null } })
  vi.spyOn(store.phone, 'refreshScreen').mockResolvedValue()
  const order: string[] = []
  vi.spyOn(store.phone, 'setScreenEnabled').mockImplementation(async (enabled: boolean) => { order.push(`switch ${enabled}`) })
  vi.spyOn(store.phone, 'setTiers').mockImplementation(async (id: string, tiers: readonly string[]) => { order.push(`${id} ${tiers.join(',')}`) })
  const box = await openPage(store)
  await act(async () => { box.querySelector<HTMLElement>('[aria-label="Let Jane Doe’s phone use apps"]')!.click() })
  expect(order).toEqual(['switch true', `d1 ${[...linked.devices[0]!.tiers.filter(tier => tier !== 'screen'), 'screen'].join(',')}`])
})

const offWithPhones = async (devices: PhoneLinkState['devices']) => {
  const store = previewStore({ features: { lead: false, mobile: true } })
  store.phone.changed({ method: 'phone/changed', params: { ...linked, devices } })
  store.phone.changed({ method: 'screen/changed', params: { enabled: false, available: false, reason: 'off', permissions: { screenRecording: true, accessibility: true }, session: null } })
  vi.spyOn(store.phone, 'refreshScreen').mockResolvedValue()
  const order: string[] = []
  vi.spyOn(store.phone, 'setScreenEnabled').mockImplementation(async (enabled: boolean) => { order.push(`switch ${enabled}`) })
  const setTiers = vi.spyOn(store.phone, 'setTiers').mockImplementation(async (id: string, tiers: readonly string[]) => { order.push(`${id} ${tiers.join(',')}`) })
  return { store, order, setTiers, box: await openPage(store) }
}

it('allowing phone B while the switch is off never silently brings back phone A, allowed before the switch went off (round 19 review)', async () => {
  const a = { ...linked.devices[0]!, id: 'dA', name: 'Phone A', tiers: ['read', 'screen'] as PhoneLinkState['devices'][number]['tiers'] }
  const b = { ...linked.devices[0]!, id: 'dB', name: 'Phone B', tiers: ['read'] as PhoneLinkState['devices'][number]['tiers'] }
  const { box, order } = await offWithPhones([a, b])
  // A's allowance is still held, so the note says the act is for the named phone only.
  expect(box.textContent).toContain(USE_APPS_ONLY_THIS)
  await act(async () => { box.querySelector<HTMLElement>('[aria-label="Let Phone B use apps"]')!.click() })
  expect(order).toEqual(['dA read', 'switch true', 'dB read,screen'])
})

it('a phone update that fails after the switch went on says why, and leaves no phone allowed it was not asked for', async () => {
  const { box, order, setTiers } = await offWithPhones(linked.devices)
  setTiers.mockImplementationOnce(async () => { order.push('d1 failed'); throw new Error('The phone link did not answer.') })
  await act(async () => { box.querySelector<HTMLElement>('[aria-label="Let Jane Doe’s phone use apps"]')!.click() })
  expect(order).toEqual(['switch true', 'd1 failed'])
  expect(box.textContent).toContain('The phone link did not answer.')
  expect(box.textContent).not.toContain('Turning on')
})

it('says, as the last phone is removed, that the apps switch goes off with it', () => {
  const removeDialog = () => document.querySelector('[role="alertdialog"]')
  const { box } = mountScreen(ready)
  press('Remove', box)
  expect(removeDialog()?.textContent).toContain(REMOVE_LAST_TURNS_OFF)
  press('Keep phone')
  // With the switch off, or another phone still paired, there is nothing to say.
  const off = mountScreen(screenOff)
  press('Remove', off.box)
  expect(removeDialog()?.textContent).not.toContain(REMOVE_LAST_TURNS_OFF)
  press('Keep phone')
  const two = mountScreen(ready, { ...linked, devices: [...linked.devices, { ...linked.devices[0]!, id: 'd3', name: 'Tablet' }] })
  press('Remove', two.box)
  expect(removeDialog()?.textContent).not.toContain(REMOVE_LAST_TURNS_OFF)
})

// Blind test round 16: the phone's steps say to turn Mobile on and show the
// code, and with Mobile off the page had no such step. Round 21: a second
// button that turned Mobile on and showed the code sat under the switch that
// also turned it on. Enable Mobile is now the one way on, and with no phone
// paired the code follows it.
const enableMobile = (box: ParentNode) => box.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Enable Mobile"]')
it('with Mobile off, Enable Mobile is the one way on, and with no phone paired it shows the code', async () => {
  const store = previewStore({ features: { lead: false, mobile: false } })
  const turnOn = vi.spyOn(store, 'setFeature')
  vi.spyOn(store.phone, 'refresh').mockImplementation(async () => { const next = { ...linked, devices: [], pending: [] }; store.phone.changed({ method: 'phone/changed', params: next }); return next })
  const pairing = vi.spyOn(store.phone, 'pairing').mockResolvedValue(code(Date.now() + 600_000))
  const box = await openPage(store)
  // Nothing is turned on by opening the page, and nothing else offers to.
  expect(turnOn).not.toHaveBeenCalled()
  expect(box.textContent).toContain('Turning it on shows a pairing code if no phone is paired yet')
  expect(box.textContent).not.toContain('Turn on Mobile and show code')
  expect(box.textContent).not.toContain('Add a phone')
  await act(async () => { enableMobile(box)!.click() })
  await act(async () => {})
  expect(turnOn).toHaveBeenCalledWith('mobile', true)
  expect(pairing).toHaveBeenCalledTimes(1)
  expect([...box.querySelectorAll('button')].some(b => b.textContent === 'New code')).toBe(true)
})

// First-run walk, 2026-12-23: the page told a new person the phone app is in testing, and gave them nowhere to go for
// it. The row stands whether Mobile is on or off, because the app is needed before a ten-minute code is.
it.each([[false], [true]])('says where the phone app comes from, with Mobile %s, and copies that one address', async (mobile) => {
  const writeText = vi.fn(async (_text: string) => {}); clipboard(writeText)
  const store = previewStore({ features: { lead: false, mobile } })
  vi.spyOn(store.phone, 'refresh').mockImplementation(async () => { const next = { ...linked, devices: [], pending: [] }; store.phone.changed({ method: 'phone/changed', params: next }); return next })
  const box = await openPage(store)
  expect(box.textContent).toContain('Get the phone app')
  expect(box.textContent).toContain('not in the App Store yet')
  // Short enough to type on the phone by hand, so it is on the row and not only behind the button.
  expect(box.textContent).toContain(PHONE_APP_URL.replace('https://', ''))
  const copy = box.querySelector<HTMLButtonElement>('button[aria-label="Copy the link to the phone app"]')!
  expect(copy.textContent).toBe('Copy link')
  await act(async () => { copy.click() })
  expect(writeText).toHaveBeenCalledTimes(1)
  expect(writeText).toHaveBeenCalledWith(PHONE_APP_URL)
})
it('a clipboard that refuses the phone app\u2019s link is said, not swallowed', async () => {
  clipboard(vi.fn(async () => { throw new Error('denied') }))
  const store = previewStore({ features: { lead: false, mobile: false } })
  const notice = vi.fn()
  Object.assign(store, { notice })
  const box = await openPage(store)
  await act(async () => { box.querySelector<HTMLButtonElement>('button[aria-label="Copy the link to the phone app"]')!.click() })
  await act(async () => { await Promise.resolve() })
  expect(notice).toHaveBeenCalledWith('warning', 'Could not copy to the clipboard.')
})
it('the phone app\u2019s address is ours, so the page behind it can change without a new HarnessDesk', () => {
  expect(new URL(PHONE_APP_URL).origin).toBe('https://harnessdesk.app')
})

it('turning Mobile on with a phone already paired brings it back and makes no code', async () => {
  const store = previewStore({ features: { lead: false, mobile: false } })
  vi.spyOn(store.phone, 'refresh').mockImplementation(async () => { const next = { ...linked, pending: [] }; store.phone.changed({ method: 'phone/changed', params: next }); return next })
  const pairing = vi.spyOn(store.phone, 'pairing').mockResolvedValue(code(Date.now() + 600_000))
  const box = await openPage(store)
  await act(async () => { enableMobile(box)!.click() })
  await act(async () => {})
  expect(pairing).not.toHaveBeenCalled()
  expect([...box.querySelectorAll('button')].some(b => b.textContent === 'Show code')).toBe(true)
})

it('an ask to show the code ends when Mobile is turned off first: a later turn-on asks again only by itself', async () => {
  const store = previewStore({ features: { lead: false, mobile: false } })
  // The link does not come up the first time, so the ask is still waiting when Mobile is turned off.
  const refresh = vi.spyOn(store.phone, 'refresh').mockImplementation(async () => store.phone.state)
  const setFeature = store.setFeature.bind(store)
  vi.spyOn(store, 'setFeature').mockImplementationOnce(async (feature, enabled) => {
    await setFeature(feature, enabled)
    store.phone.changed({ method: 'phone/changed', params: { ...store.phone.state, enabled: false } })
  })
  const pairing = vi.spyOn(store.phone, 'pairing').mockResolvedValue(code(Date.now() + 600_000))
  const box = await openPage(store)
  await act(async () => { enableMobile(box)!.click() })
  await act(async () => {})
  expect(pairing).not.toHaveBeenCalled()
  await act(async () => { await store.setFeature('mobile', false) })
  // Paired now, so the next turn-on brings that phone back rather than making a code.
  refresh.mockImplementation(async () => { const next = { ...linked, pending: [] }; store.phone.changed({ method: 'phone/changed', params: next }); return next })
  await act(async () => { await store.setFeature('mobile', true) })
  await act(async () => {})
  expect([...box.querySelectorAll('button')].some(b => b.textContent === 'Show code')).toBe(true)
  expect(pairing).not.toHaveBeenCalled()
})

// Round 21 review: only the switch asks for a code. Mobile coming on some
// other way while the page is open (a repair, another window, the host) is
// not a person asking to pair a phone.
it('Mobile turned on from outside this page makes no code', async () => {
  const store = previewStore({ features: { lead: false, mobile: false } })
  vi.spyOn(store.phone, 'refresh').mockImplementation(async () => { const next = { ...linked, devices: [], pending: [] }; store.phone.changed({ method: 'phone/changed', params: next }); return next })
  const pairing = vi.spyOn(store.phone, 'pairing').mockResolvedValue(code(Date.now() + 600_000))
  const box = await openPage(store)
  await act(async () => { await store.setFeature('mobile', true) })
  await act(async () => {})
  expect(enableMobile(box)!.getAttribute('aria-checked')).toBe('true')
  expect(pairing).not.toHaveBeenCalled()
  expect([...box.querySelectorAll('button')].some(b => b.textContent === 'Show code')).toBe(true)
})

// Round 21 review: a paired phone is known no later than `enabled`. Until the
// link's first read comes back the state is the off one, so nothing is decided;
// it then arrives whole, devices and all, and no code is made for that phone.
it('turning the switch on with a phone paired makes no code even when the first read is slow', async () => {
  const store = previewStore({ features: { lead: false, mobile: false } })
  let answer: () => void = () => {}
  vi.spyOn(store.phone, 'refresh').mockImplementation(() => new Promise(resolve => {
    answer = () => { const next = { ...linked, pending: [] }; store.phone.changed({ method: 'phone/changed', params: next }); resolve(next) }
  }))
  const pairing = vi.spyOn(store.phone, 'pairing').mockResolvedValue(code(Date.now() + 600_000))
  const box = await openPage(store)
  await act(async () => { enableMobile(box)!.click() })
  await act(async () => {})
  expect(pairing).not.toHaveBeenCalled()
  await act(async () => { answer() })
  await act(async () => {})
  expect(pairing).not.toHaveBeenCalled()
  expect(box.textContent).toContain(linked.devices[0]!.name)
})

// Last in the file: what it closes stays closed for the page's life, which the tests above must not inherit.
it('a device-tried notice can be closed, stays closed on a later visit, and comes back only for a newer attempt', () => {
  const at = Date.now() - 60_000
  const refused = { ...linked, devices: [], pending: [], refusals: [{ reason: 'code-used', at, name: null } as const] }
  const first = mount(refused)
  expect(first.box.textContent).toContain('A device tried to connect')
  const close = [...first.box.querySelectorAll<HTMLButtonElement>('button')].find(button => /dismiss|close/i.test(button.getAttribute('aria-label') ?? button.title))!
  act(() => { close.click() })
  expect(first.box.textContent).not.toContain('A device tried to connect')
  // Leaving the page and coming back does not bring the same notice back.
  const again = mount(refused)
  expect(again.box.textContent).not.toContain('A device tried to connect')
  // A newer attempt is news.
  again.render({ ...refused, refusals: [...refused.refusals, { reason: 'not-paired', at: Date.now(), name: null }] })
  expect(again.box.textContent).toContain('A device tried to connect')
})

const STARTS = 'Let paired phones start a saved Flow'
const startsOff = { version: 1 as const, revision: 0, mayStart: false, dailyStarts: 10, day: '2026-12-23', started: 0, remaining: 10 }
const mountStarts = (starts: typeof startsOff | null) => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box), onStarts = vi.fn()
  act(() => root.render(<PhoneSettings state={{ ...linked, pending: [] }} pairing={null} error={null} busy={false} onPair={vi.fn()} onRevoke={vi.fn()} starts={starts} onStarts={onStarts} />))
  clean.push(() => { act(() => root.unmount()); box.remove() })
  return { box, onStarts }
}

it('starting a saved Flow from a phone is off until the person turns it on, and the row says what is left of the day once on', () => {
  const off = mountStarts(startsOff)
  const control = off.box.querySelector(`[aria-label="${STARTS}"]`)!
  expect(control.getAttribute('aria-checked')).toBe('false')
  expect(off.box.textContent).toContain('checkout of their own')
  expect(off.box.textContent).not.toContain('starts left today')
  toggle(STARTS, off.box)
  expect(off.onStarts).toHaveBeenCalledWith(true)
  const on = mountStarts({ ...startsOff, revision: 1, mayStart: true, started: 3, remaining: 7 })
  expect(on.box.querySelector(`[aria-label="${STARTS}"]`)!.getAttribute('aria-checked')).toBe('true')
  expect(on.box.textContent).toContain('7 of 10 starts left today.')
  toggle(STARTS, on.box)
  expect(on.onStarts).toHaveBeenCalledWith(false)
  // Until the host's answer is read the row is left out: the page never shows a switch it has not read.
  expect(mountStarts(null).box.querySelector(`[aria-label="${STARTS}"]`)).toBeNull()
})

it('the switch is saved against the revision the window read, and read again when the page comes back', async () => {
  const sent: { method: string; params: unknown }[] = []
  let held = { ...startsOff }
  const phone = createPhoneState({ request: (async (method: string, params: unknown) => {
    sent.push({ method, params })
    if (method === 'phone/starts/set') held = { ...held, revision: held.revision + 1, mayStart: (params as { mayStart: boolean }).mayStart }
    return held
  }) as never })
  expect(phone.starts).toBeNull()
  await phone.refreshStarts()
  expect(phone.starts?.mayStart).toBe(false)
  await phone.setMayStart(true)
  expect(sent.at(-1)).toEqual({ method: 'phone/starts/set', params: { revision: 0, mayStart: true } })
  expect(phone.starts).toMatchObject({ revision: 1, mayStart: true })
  phone.reset()
  expect(phone.starts).toBeNull()
})

it('a switch another window changed is read again when this one is refused, and Off still ends up off', async () => {
  const sent: { method: string; params: unknown }[] = []
  let held = { ...startsOff, mayStart: true, revision: 3 }
  const phone = createPhoneState({ request: (async (method: string, params: { revision?: number; mayStart?: boolean }) => {
    sent.push({ method, params })
    if (method === 'phone/starts/set') {
      // As the window receives it: the host's own name for this refusal, on the error.
      if (params.revision !== held.revision) throw Object.assign(new Error('These phone settings changed. Read them again before saving.'), { code: 'phoneStartsStale' })
      held = { ...held, revision: held.revision + 1, mayStart: params.mayStart! }
    }
    return held
  }) as never })
  await phone.refreshStarts()
  // Another window saves these settings, so the revision this window holds is old. The person presses Off here.
  held = { ...held, revision: 4 }
  await phone.setMayStart(false)
  expect(held.mayStart).toBe(false)
  expect(phone.starts).toMatchObject({ revision: 5, mayStart: false })
  expect(sent.map(one => one.method)).toEqual(['phone/starts/get', 'phone/starts/set', 'phone/starts/get', 'phone/starts/set'])
  // On is never pressed for the person. It is refused once, the page then shows what is saved, and the next press is sent against that.
  held = { ...held, revision: 9 }
  await expect(phone.setMayStart(true)).rejects.toThrow(/changed/)
  expect(phone.starts).toMatchObject({ revision: 9, mayStart: false })
  await phone.setMayStart(true)
  expect(phone.starts).toMatchObject({ revision: 10, mayStart: true })
  // Off asked for where another window already turned it off: read again, and nothing more to save.
  held = { ...held, revision: 14, mayStart: false }
  const before = sent.length
  await phone.setMayStart(false)
  expect(phone.starts).toMatchObject({ revision: 14, mayStart: false })
  expect(sent.slice(before).map(one => one.method)).toEqual(['phone/starts/set', 'phone/starts/get'])
})

it('only that refusal is tried again: any other failure of the switch is shown as it is, and nothing more is sent', async () => {
  const sent: string[] = []
  const phone = createPhoneState({ request: (async (method: string) => {
    sent.push(method)
    if (method === 'phone/starts/set') throw Object.assign(new Error('The record of phone starts could not be read.'), { code: 'methodFailed' })
    return { ...startsOff, mayStart: true, revision: 3 }
  }) as never })
  await phone.refreshStarts()
  await expect(phone.setMayStart(false)).rejects.toThrow(/could not be read/)
  expect(sent).toEqual(['phone/starts/get', 'phone/starts/set'])
})

it('an Off pressed before Mobile was turned off and on again is not sent to the Mobile that is there now', async () => {
  const sent: { method: string; params: { revision?: number; mayStart?: boolean } }[] = []
  let held = { ...startsOff, mayStart: true, revision: 3 }
  let answer!: () => void
  const pending = new Promise<void>(resolve => { answer = resolve })
  const phone = createPhoneState({ request: (async (method: string, params: { revision?: number; mayStart?: boolean }) => {
    sent.push({ method, params })
    if (method === 'phone/starts/set') {
      // The first save waits for its answer, which comes back refused as stale, after Mobile has been turned off and on.
      if (sent.filter(one => one.method === 'phone/starts/set').length === 1) {
        await pending
        throw Object.assign(new Error('These phone settings changed. Read them again before saving.'), { code: 'phoneStartsStale' })
      }
      held = { ...held, revision: held.revision + 1, mayStart: params.mayStart! }
    }
    return held
  }) as never })
  await phone.refreshStarts()
  const saving = phone.setMayStart(false)
  await Promise.resolve()
  // Mobile is turned off and on while the save is out: what the page holds belongs to the Mobile before.
  phone.reset()
  held = { ...held, mayStart: true, revision: 1 }
  answer()
  await expect(saving).rejects.toThrow()
  expect(sent.filter(one => one.method === 'phone/starts/set')).toHaveLength(1)
  expect(held.mayStart).toBe(true)
  expect(phone.starts).toBeNull()
})

// ------------------------------------------------------------------ a browser: its own button, its own list, its own dialog

const online: PhoneLinkState = { ...linked, relay: 'connected', pending: [] }
const browserRow = { id: 'b1', kind: 'browser' as const, name: 'Jane Doe’s browser', tiers: ['read'] as const, createdAt: 1, lastSeenAt: null, route: 'account' as const }
const browserLink = (expiresAt: number): PhonePairing => ({ id: 'link-1', kind: 'browser', url: 'harnessdesk://pair?c=browser', expiresAt, addresses: [], away: true })
const buttonNamed = (box: ParentNode, name: string) => [...box.querySelectorAll('button')].find(button => button.textContent === name)

it('a browser has its own button: off until the computer can be reached through the account, then a link with no code to scan', () => {
  // Signed out or Reachable off: the row says what is missing and makes nothing.
  const off = mount({ ...linked, pending: [] })
  expect(off.box.textContent).toContain(BROWSER_LINK_NEEDS)
  expect(buttonNamed(off.box, 'Show link')?.disabled).toBe(true)
  // The relay stopped on purpose here (another copy of this desk took its place, or the account refused it): the desk
  // would refuse the link, so the button is off, and the row does not ask for a sign-in that may already be done.
  for (const relay of ['replaced', 'refused'] as const) {
    const stopped = mount({ ...online, relay })
    expect(buttonNamed(stopped.box, 'Show link')?.disabled).toBe(true)
    expect(stopped.box.textContent).toContain(BROWSER_LINK_STOPPED)
    expect(stopped.box.textContent).not.toContain(BROWSER_LINK_NEEDS)
  }
  // The account offers no connection: signing in and Reachable are done, and the row says what is wrong instead.
  const unavailable = mount({ ...online, relay: 'unavailable' })
  expect(buttonNamed(unavailable.box, 'Show link')?.disabled).toBe(true)
  expect(unavailable.box.textContent).toContain('Your account offers no connection right now; turn Reachable from your phone off and on to ask again.')
  expect(unavailable.box.textContent).not.toContain(BROWSER_LINK_NEEDS)
  expect(unavailable.box.textContent).not.toContain(BROWSER_LINK_STOPPED)
  // Still connecting, or out of reach for the moment: the desk makes the link, so the button is on.
  for (const relay of ['connecting', 'unreachable'] as const) expect(buttonNamed(mount({ ...online, relay }).box, 'Show link')?.disabled).toBe(false)
  // Reachable: the button makes a browser's link, and only that.
  const on = mount(online)
  expect(on.box.textContent).toContain(BROWSER_LINK_DESC)
  act(() => { buttonNamed(on.box, 'Show link')!.click() })
  expect(on.onPair).toHaveBeenCalledWith('browser')
  act(() => { buttonNamed(on.box, 'Show code')!.click() })
  expect(on.onPair.mock.calls.at(-1)).toEqual([])
  // With a browser's link live: the link to paste, no code to scan, and the phone's row offers a code of its own.
  const now = Date.now()
  const shown = mount(online, browserLink(now + 300_000))
  expect(shown.box.querySelector('[data-slot="browser-link"]')?.textContent).toBe('harnessdesk://pair?c=browser')
  // The live link's own lines are a browser's: it goes on the website, and is never scanned, with a phone or at all.
  // Nor is it pasted "in the browser", which reads as the address bar, where the link would open the app instead.
  const browserRows = [...shown.box.querySelectorAll('[data-slot="row"]')].filter(one => /Browser link|browser-link|pair\?c=browser/.test(one.outerHTML)).map(one => one.textContent ?? '')
  expect(browserRows).toHaveLength(2)
  expect(browserRows[0]).toContain('Works once, on the HarnessDesk website. Expires in')
  expect(browserRows[1]).toContain('Paste it on the HarnessDesk website')
  for (const words of browserRows) expect(words).not.toMatch(/scan|phone|in the browser/i)
  expect(shown.box.textContent).not.toContain('Scan it with the phone')
  expect(shown.box.querySelector('[data-slot="pairing-link"]')).toBeNull()
  expect(shown.box.textContent).not.toContain('Scan with the phone')
  expect(buttonNamed(shown.box, 'New link')).toBeTruthy()
  expect(buttonNamed(shown.box, 'Show code')).toBeTruthy()
  // And the other way round: a phone's code live leaves the browser's row at rest.
  const phoneCode = mount(online, code(now + 300_000))
  expect(phoneCode.box.querySelector('[data-slot="browser-link"]')).toBeNull()
  expect(buttonNamed(phoneCode.box, 'Show link')).toBeTruthy()
  expect(buttonNamed(phoneCode.box, 'New code')).toBeTruthy()
  // A link a newer code replaced, or that ended when Reachable was turned off, says that it is over on its own row.
  const replaced = mount({ ...online, replacedCodes: ['link-1'] }, browserLink(now + 300_000))
  expect(replaced.box.textContent).toContain('This link no longer works. Choose New link.')
  expect(replaced.box.querySelector('[data-slot="browser-link"]')).toBeNull()
})

it('a paired browser is listed apart, as read only, and removed as a browser; a phone’s switches never list it', () => {
  const state: PhoneLinkState = { ...online, devices: [...online.devices, browserRow] }
  const { box, onUseApps } = mountScreen(ready, state)
  const sections = [...box.querySelectorAll('section, [data-slot="section"]')].map(section => section.textContent ?? '')
  expect(box.textContent).toContain('Browsers')
  expect(box.textContent).toContain('Read only')
  // Use apps is a phone's: the browser has no switch.
  expect(box.querySelector('[aria-label="Let Jane Doe’s browser use apps"]')).toBeNull()
  expect(box.querySelector('[aria-label="Let Jane Doe’s phone use apps"]')).not.toBeNull()
  expect(onUseApps).not.toHaveBeenCalled()
  expect(sections.length).toBeGreaterThan(0)
  // Remove asks about a browser, in a browser's words.
  const removes = [...box.querySelectorAll('button')].filter(button => button.textContent === 'Remove')
  act(() => { removes.at(-1)!.click() })
  const dialog = document.querySelector('[role="alertdialog"]')!
  expect(dialog.textContent).toContain('Remove Jane Doe’s browser?')
  expect(dialog.textContent).toContain('needs a new link to come back')
  expect([...dialog.querySelectorAll('button')].map(button => button.textContent)).toContain('Remove browser')
  // A desk with no browser has no Browsers section at all.
  expect(mount(online).box.textContent).not.toContain('Browsers')
})

it('a browser’s row has Start work and Answer, each on its own, and Answer asks first', () => {
  const onBrowser = vi.fn()
  const show = (device: Partial<PhoneDeviceView>) => {
    const box = document.createElement('div'); document.body.append(box)
    const root = createRoot(box)
    clean.push(() => { act(() => root.unmount()); box.remove() })
    act(() => root.render(<PhoneSettings state={{ ...online, devices: [{ ...browserRow, ...device }] }} pairing={null} error={null} busy={false} onPair={vi.fn()} onRevoke={vi.fn()} onBrowser={onBrowser} />))
    return box
  }
  const press = (button: Element | null | undefined) => act(() => { (button as HTMLElement).click() })
  const reading = show({})
  expect(reading.textContent).toContain('Read only')
  press(reading.querySelector('[aria-label="Let Jane Doe’s browser start work"]'))
  expect(onBrowser).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'b1' }), { turn: { tier: 'run', on: true } })
  onBrowser.mockClear()
  press(reading.querySelector('[aria-label="Let Jane Doe’s browser answer"]'))
  // Nothing is turned on by the press itself: the dialog says what it lets the browser do.
  expect(onBrowser).not.toHaveBeenCalled()
  const dialog = document.querySelector('[role="alertdialog"]')!
  expect(dialog.textContent).toContain('Let Jane Doe’s browser answer?')
  expect(dialog.textContent).toContain(BROWSER_ANSWER_WORDS)
  press([...dialog.querySelectorAll('button')].find(button => button.textContent === 'Turn on'))
  expect(onBrowser).toHaveBeenCalledWith(expect.objectContaining({ id: 'b1' }), { turn: { tier: 'answer', on: true } })
  const both = show({ tiers: ['read', 'run', 'answer'] })
  expect(both.textContent).not.toContain('Read only')
  press(both.querySelector('[aria-label="Let Jane Doe’s browser answer"]'))
  expect(onBrowser).toHaveBeenLastCalledWith(expect.anything(), { turn: { tier: 'answer', on: false } })
})

it('a browser’s Answer confirmed after Start work was turned off elsewhere asks for Answer alone', async () => {
  const request = vi.fn(async () => linked) as never
  const phone = createPhoneState({ request })
  await phone.changeBrowser('b1', { turn: { tier: 'answer', on: true } })
  await phone.changeBrowser('b1', { agree: true })
  const calls = (request as unknown as ReturnType<typeof vi.fn>).mock.calls
  expect(calls).toEqual([['phone/device/update', { device: 'b1', turn: { tier: 'answer', on: true } }], ['phone/device/update', { device: 'b1', agree: true }]])
  const onBrowser = vi.fn()
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  clean.push(() => { act(() => root.unmount()); box.remove() })
  const show = (tiers: PhoneDeviceView['tiers']) => act(() => root.render(<PhoneSettings state={{ ...online, devices: [{ ...browserRow, tiers }] }} pairing={null} error={null} busy={false} onPair={vi.fn()} onRevoke={vi.fn()} onBrowser={onBrowser} />))
  show(['read', 'run'])
  act(() => { box.querySelector<HTMLElement>('[aria-label="Let Jane Doe’s browser answer"]')!.click() })
  show(['read'])
  act(() => { [...document.querySelectorAll('[role="alertdialog"] button')].find(button => button.textContent === 'Turn on')!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
  expect(onBrowser.mock.calls.map(call => call[1])).toEqual([{ turn: { tier: 'answer', on: true } }])
})

it('a switch the desk turned off by itself says so on its own row, until it is moved', () => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  clean.push(() => { act(() => root.unmount()); box.remove() })
  const show = (over: Partial<PhoneDeviceView>) => act(() => root.render(<PhoneSettings state={{ ...online, devices: [{ ...browserRow, tiers: ['read'], ...over }] }} pairing={null} error={null} busy={false} onPair={vi.fn()} onRevoke={vi.fn()} onBrowser={vi.fn()} />))
  const said = () => box.textContent!.split('Turned off after 30 days unused').length - 1
  show({ unusedOff: ['run', 'answer'] })
  expect(said()).toBe(2)
  expect(box.textContent).not.toContain(BROWSER_START_DESC)
  show({ tiers: ['read', 'run'], unusedOff: ['answer'] })
  expect(said()).toBe(1)
  expect(box.textContent).toContain(BROWSER_START_DESC)
  show({})
  expect(said()).toBe(0)
})

it('a browser let in under older words has no switches until it is allowed again', () => {
  const onBrowser = vi.fn()
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  clean.push(() => { act(() => root.unmount()); box.remove() })
  act(() => root.render(<PhoneSettings state={{ ...online, devices: [{ ...browserRow, olderWords: true }] }} pairing={null} error={null} busy={false} onPair={vi.fn()} onRevoke={vi.fn()} onBrowser={onBrowser} />))
  expect(box.querySelector('[title*="a Team’s Run and its changes, but no conversations"]')?.textContent).toBe('Read only')
  expect(box.querySelector('[aria-label="Let Jane Doe’s browser start work"]')).toBeNull()
  act(() => { box.querySelector<HTMLElement>('[aria-label="Let Jane Doe’s browser read conversations"]')!.click() })
  const dialog = document.querySelector('[role="alertdialog"]')!
  expect(dialog.textContent).toContain(BROWSER_ALLOW_WORDS)
  act(() => { [...dialog.querySelectorAll('button')].find(button => button.textContent === 'Allow')!.click() })
  expect(onBrowser).toHaveBeenCalledWith(expect.objectContaining({ id: 'b1' }), { agree: true })
})

it('Allow this browser? is asked from the desk’s record of the link it made, and says what a browser reads', async () => {
  const store = previewStore({ features: { lead: false, mobile: true } })
  store.phone.changed({ method: 'phone/changed', params: { ...online, pending: [{ id: 'p9', kind: 'browser', name: 'Jane Doe’s browser', deviceId: 'b7c9d1e3f5a7', requestedAt: 2 }] } })
  const allow = vi.spyOn(store.phone, 'allow').mockResolvedValue(undefined as never)
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  clean.push(() => { act(() => root.unmount()); box.remove() })
  await act(async () => { root.render(<StoreProvider store={store}><PhoneAsk /></StoreProvider>) })
  const dialog = document.querySelector('[role="alertdialog"]')!
  expect(dialog.textContent).toContain('Allow this browser?')
  expect(dialog.textContent).toContain('Jane Doe’s browser showed this desk\'s browser link')
  expect(dialog.textContent).toContain(BROWSER_ALLOW_WORDS)
  expect(dialog.textContent).not.toContain(PHONE_ALLOW_WORDS)
  expect(BROWSER_ALLOW_WORDS).toContain('stay off until you turn them on for this browser')
  expect(dialog.querySelector('code')!.textContent).toBe(phoneMatchCode('b7c9d1e3f5a7'))
  await act(async () => { [...dialog.querySelectorAll('button')].find(b => b.textContent?.startsWith('Allow'))!.click() })
  expect(allow).toHaveBeenCalledWith('p9')
})

it('asking for a browser’s link sends its kind, and a phone’s code sends none', async () => {
  const sent: unknown[] = []
  const phone = createPhoneState({ request: (async (method: string, params: unknown) => { sent.push([method, params]); return browserLink(1) }) as never })
  await phone.pairing('browser')
  await phone.pairing()
  await phone.pairing('phone')
  expect(sent).toEqual([['phone/pairing', { kind: 'browser' }], ['phone/pairing', {}], ['phone/pairing', {}]])
})

it('signing agents in is off for every phone until its own switch is turned on, and a browser never has one', () => {
  const label = 'Let Jane Doe’s phone sign agents in'
  const mounted = (state: PhoneLinkState) => {
    const box = document.createElement('div'); document.body.append(box)
    const root = createRoot(box), onSignIns = vi.fn()
    act(() => root.render(<PhoneSettings state={state} pairing={null} error={null} busy={false} onPair={vi.fn()} onRevoke={vi.fn()} onSignIns={onSignIns} />))
    clean.push(() => { act(() => root.unmount()); box.remove() })
    return { box, onSignIns }
  }
  const phones = { ...linked, pending: [], devices: [...linked.devices, browserRow] }
  const off = mounted(phones)
  expect(off.box.querySelector(`[aria-label="${label}"]`)!.getAttribute('aria-checked')).toBe('false')
  expect(off.box.textContent).toContain('Changes which account an agent works as here')
  expect(off.box.querySelector('[aria-label="Let Jane Doe’s browser sign agents in"]')).toBeNull()
  toggle(label, off.box)
  expect(off.onSignIns).toHaveBeenCalledWith(linked.devices[0], true)
  const held = { ...linked.devices[0]!, tiers: ['read', 'signIn'] as const }
  const on = mounted({ ...phones, devices: [held] })
  expect(on.box.textContent).toContain('Read, Sign agents in')
  toggle(label, on.box)
  expect(on.onSignIns).toHaveBeenCalledWith(held, false)
  // With no phone paired there is nobody to allow.
  expect(mounted({ ...phones, devices: [browserRow] }).box.textContent).not.toContain('Sign agents in')
})
