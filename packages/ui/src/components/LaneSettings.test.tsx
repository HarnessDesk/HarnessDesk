import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { LaneSettings } from './LaneSettings'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let container: HTMLDivElement; let root: Root
beforeEach(() => {
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container)
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
})
afterEach(() => { act(() => root.unmount()); container.remove(); vi.restoreAllMocks() })

const lane = { id: 'l1', goal: 'g1', seat: null, cwd: '/repo/lane', branch: 'lane', ports: { start: 30000, end: 30019 }, browserProfile: 'lane-a', state: 'retained', createdAt: 1 }
/** A host that holds each save open until the test lets it answer. */
const mount = (save: (prefs: unknown) => Promise<void> = async () => {}, more: Record<string, unknown> = {}, release: () => Promise<unknown> = async () => ({ ...lane, state: 'released' })) => {
  const snapshot = { ...emptySnapshot(), lanePreferences: { start: 30000, width: 20, browserProfile: true }, lanes: [lane], ...more } as unknown as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, loadLanePreferences: vi.fn(), saveLanePreferences: vi.fn(save), releaseLane: vi.fn(release) } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><LaneSettings root="/repo" /></StoreProvider>))
  return store
}
const input = (label: string): HTMLInputElement => container.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement
const type = (field: HTMLInputElement, value: string): void => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  act(() => { setter?.call(field, value); field.dispatchEvent(new Event('input', { bubbles: true })) })
}
const press = (field: HTMLInputElement, key: string): void => { act(() => { field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) }) }
const note = (field: HTMLInputElement): string | null | undefined => {
  const id = field.getAttribute('aria-describedby')
  return id ? document.getElementById(id)?.textContent : null
}

it('applies each lane default as it is changed, with no Save button', async () => {
  const store = mount()
  expect([...container.querySelectorAll('button')].some((one) => one.textContent === 'Save')).toBe(false)
  type(input('Starting port'), '31000')
  press(input('Starting port'), 'Enter')
  await act(async () => {})
  expect(store.saveLanePreferences).toHaveBeenLastCalledWith({ start: 31000, width: 20, browserProfile: true })
  type(input('Ports per lane'), '40')
  press(input('Ports per lane'), 'Enter')
  await act(async () => {})
  expect(store.saveLanePreferences).toHaveBeenLastCalledWith(expect.objectContaining({ width: 40 }))
})

it('builds a quick second edit on the first, not on the value last drawn', async () => {
  let answer!: () => void
  const store = mount(() => new Promise<void>((resolve) => { answer = resolve }))
  type(input('Starting port'), '31000')
  press(input('Starting port'), 'Enter')
  // The host has not answered the port yet when the switch is flipped.
  act(() => (container.querySelector('[role="switch"]') as HTMLElement).click())
  expect(store.saveLanePreferences).toHaveBeenLastCalledWith({ start: 31000, width: 20, browserProfile: false })
  await act(async () => { answer() })
})

it('keeps a port the host would refuse in its field, reads the reason with it, and saves nothing', async () => {
  const store = mount()
  type(input('Ports per lane'), '0')
  press(input('Ports per lane'), 'Enter')
  await act(async () => {})
  expect(store.saveLanePreferences).not.toHaveBeenCalled()
  expect(input('Ports per lane').value).toBe('0')
  expect(input('Ports per lane').getAttribute('aria-invalid')).toBe('true')
  expect(note(input('Ports per lane'))).toContain('width from 1 to 1000')
  expect(input('Starting port').getAttribute('aria-describedby')).toBeNull()
})

it('keeps each field’s reason its own: mending another does not clear it, and Escape in it does', async () => {
  mount()
  type(input('Ports per lane'), '0')
  press(input('Ports per lane'), 'Enter')
  type(input('Starting port'), '31000')
  press(input('Starting port'), 'Enter')
  await act(async () => {})
  // The port was taken; the width is still refused, and still says why.
  expect(input('Ports per lane').getAttribute('aria-invalid')).toBe('true')
  expect(note(input('Ports per lane'))).toContain('width from 1 to 1000')
  press(input('Ports per lane'), 'Escape')
  expect(input('Ports per lane').value).toBe('20')
  expect(input('Ports per lane').getAttribute('aria-invalid')).toBeNull()
  expect(container.querySelector('[role="alert"]')).toBeNull()
})

it('Escape in the starting port clears its own refusal', async () => {
  mount()
  type(input('Starting port'), '80')
  press(input('Starting port'), 'Enter')
  await act(async () => {})
  expect(input('Starting port').getAttribute('aria-invalid')).toBe('true')
  press(input('Starting port'), 'Escape')
  expect(input('Starting port').getAttribute('aria-invalid')).toBeNull()
  expect(input('Starting port').getAttribute('aria-describedby')).toBeNull()
})

it('a failed save undoes only the fields it alone set: a later edit survives it', async () => {
  const answers: { resolve: () => void; reject: (error: Error) => void }[] = []
  const store = mount(() => new Promise<void>((resolve, reject) => { answers.push({ resolve, reject }) }))
  // First: the port. Second, before the host answers: the switch.
  type(input('Starting port'), '31000')
  press(input('Starting port'), 'Enter')
  act(() => (container.querySelector('[role="switch"]') as HTMLElement).click())
  // Third: the width, also before either answer.
  type(input('Ports per lane'), '40')
  press(input('Ports per lane'), 'Enter')
  // The second request set the switch; the first fails; the third answers.
  await act(async () => { answers[0]!.reject(new Error('The desk did not save lane defaults.')) })
  await act(async () => { answers[1]!.resolve(); answers[2]!.resolve() })
  // The next request carries the port back to what is stored (only the first
  // set it) and keeps the switch and the width the later requests set.
  type(input('Ports per lane'), '41')
  press(input('Ports per lane'), 'Enter')
  expect(store.saveLanePreferences).toHaveBeenLastCalledWith({ start: 30000, width: 41, browserProfile: false })
  await act(async () => { answers[3]!.resolve() })
})

it('a failed save undoes nothing a later request set again', async () => {
  const answers: { resolve: () => void; reject: (error: Error) => void }[] = []
  const store = mount(() => new Promise<void>((resolve, reject) => { answers.push({ resolve, reject }) }))
  type(input('Starting port'), '31000')
  press(input('Starting port'), 'Enter')
  type(input('Starting port'), '32000')
  press(input('Starting port'), 'Enter')
  await act(async () => { answers[0]!.reject(new Error('The desk did not save lane defaults.')) })
  type(input('Ports per lane'), '41')
  press(input('Ports per lane'), 'Enter')
  expect(store.saveLanePreferences).toHaveBeenLastCalledWith({ start: 32000, width: 41, browserProfile: true })
  await act(async () => { answers[1]!.resolve(); answers[2]!.resolve() })
})

it('releases a retained lane only through the host', async () => {
  const store = mount()
  act(() => [...document.querySelectorAll('button')].find(one => one.textContent?.includes('Release ports'))!.click())
  await act(async () => {})
  expect(store.releaseLane).toHaveBeenCalledWith('l1')
  expect(document.querySelector('[data-slot="row"][title="/repo/lane"]')).not.toBeNull()
})

/** A wrapped Team whose receipt kept one member under the Agent's name. */
const wrapped = new Map([['g1', {
  goal: { id: 'g1', root: '/repo', sentence: 'Fix the sign-in retry', state: 'wrapped', origin: { kind: 'person' }, createdAt: 1 },
  members: [], board: {},
  receipt: { seats: ['seat-1'], members: [{ seat: 'seat-1', agent: 'Implementer', seatLabel: 'Alpha High', session: { runtime: 'a', sessionId: 's' } }], answers: [] },
}]])

it('calls a row by its member and its Team, and says what still uses its ports', () => {
  mount(undefined, { goals: wrapped, lanes: [{ ...lane, seat: 'seat-1', branch: 'harnessdesk/lane-1', use: 'listening' }] })
  const row = [...container.querySelectorAll('[data-slot="row"]')].find(one => one.textContent?.includes('Release ports'))!
  expect(row.querySelector('[data-slot="row-title"]')?.textContent).toBe('Implementer · Fix the sign-in retry')
  expect(row.querySelector('[data-slot="row-desc"]')?.textContent).toBe('Ports 30000–30019 · a server still listens')
  expect(row.textContent).not.toContain('harnessdesk/lane-1')
})

it('still names a member who left the Team before it was wrapped', () => {
  const left = new Map([['g1', { ...wrapped.get('g1')!, pastMembers: [{ id: 'seat-2', agent: { name: 'Code reviewer' }, seatLabel: 'Beta' }] }]])
  mount(undefined, { goals: left, lanes: [{ ...lane, seat: 'seat-2' }] })
  expect(container.textContent).toContain('Code reviewer · Fix the sign-in retry')
})

it('says why the ports were not released', async () => {
  mount(undefined, {}, async () => { throw new Error('A port in this lane is still in use. Stop its server before releasing the ports.') })
  act(() => [...document.querySelectorAll('button')].find(one => one.textContent === 'Release ports')!.click())
  await act(async () => {})
  expect(container.textContent).toContain('Stop its server before releasing the ports.')
})
