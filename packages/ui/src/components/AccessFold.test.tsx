import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { NO_LIMITS, runtimeId, sessionId, type GrantControl, type GrantView, type RuntimeInfo, type Session } from '@harnessdesk/protocol'
import { StoreProvider } from '../state/context'
import { previewStore, PREVIEW_SESSION_KEY } from '../preview/harness'
import { AccessFold } from './AccessFold'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const roots: ReturnType<typeof createRoot>[] = []
afterEach(() => { for (const root of roots.splice(0)) act(() => root.unmount()); document.body.replaceChildren() })

const FOLDER_OFF = 'Turning this off removes this folder for this agent.'
const control: GrantControl = { settings: [], how: 'Held', includesCwd: true, folderOff: FOLDER_OFF }
const view = (over: Partial<GrantView> = {}): GrantView => ({ grant: null, source: 'none', editable: true, pending: false, dims: {}, ...over })

/**
 * The fold on a conversation in `/w` that also works in `/lib`, as the host would have told the window about it. `asked` is what the
 * host answers when the window asks which limits it holds, for a conversation it announced none for; null when it cannot say.
 */
const mount = async (grant: GrantView | undefined, options: { folders?: readonly string[]; control?: GrantControl | null; cwd?: string; asked?: GrantView | null | Promise<GrantView | null> } = {}) => {
  const seed = previewStore().getSnapshot()
  const saved = seed.sessions.get(PREVIEW_SESSION_KEY)!
  const session: Session = {
    ...saved, cwd: options.cwd ?? '/w',
    settings: { ...saved.settings!, workspaceRoots: options.folders ?? ['/lib'], ...(grant ? { grant } : {}) },
  }
  if (!grant) delete (session.settings as { grant?: unknown }).grant
  const store = previewStore({ ...seed, sessions: new Map([[PREVIEW_SESSION_KEY, session]]) })
  const setGrant = vi.fn(async () => {})
  const grantView = vi.fn(async (): Promise<GrantView | null> => options.asked ?? null)
  Object.assign(store, { setGrant, grantView })
  const info = options.control === null ? undefined : { ...store.getSnapshot().runtimes[0]!, grantControls: { write: options.control ?? control } } as RuntimeInfo
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box); roots.push(root)
  const render = (shown: Session) => act(async () => root.render(<StoreProvider store={store}><AccessFold session={shown} runtime={info} /></StoreProvider>))
  await render(session)
  const fold = () => box.querySelector<HTMLButtonElement>('[data-slot="tool-fold"] button')
  const open = async () => { await act(async () => fold()!.click()) }
  const switchOf = (name: string) => box.querySelector<HTMLElement>(`[role="switch"][aria-label="${name}"]`)
  const flip = async (name: string) => { await act(async () => switchOf(name)!.click()) }
  return { box, setGrant, grantView, render, fold, open, switchOf, flip, session, store }
}

it('is not there when the host has said nothing of this conversation\'s limits', async () => {
  const { box } = await mount(undefined)
  expect(box.querySelector('[data-slot="tool-fold"]')).toBeNull()
})

it('says in its one line what the conversation may change and that it is held, and only that', async () => {
  const { fold } = await mount(view({ grant: { ...NO_LIMITS, write: ['/w'] }, source: 'person', dims: { write: { hold: 'held', how: 'A guard blocks edits outside these folders.', why: null } } }))
  expect(fold()!.textContent).toBe('Access · Can change files in one folder · Held')
})

it('says it is only asked when the host says so, with the reason, and never that it is held', async () => {
  const { fold, open, box } = await mount(view({ grant: { ...NO_LIMITS, write: ['/w'] }, source: 'person', dims: { write: { hold: 'asked', how: null, why: 'A permission profile is active.' } } }))
  expect(fold()!.textContent).toBe('Access · Can change files in one folder · Asked, not held')
  await open()
  expect(box.textContent).toContain('A permission profile is active.')
  expect(box.textContent).not.toMatch(/\bHeld\b/)
  expect(box.textContent).not.toMatch(/each command|every command/i)
})

it('lists each folder with a switch, the adapter\'s own consequence once, and sends the narrowed list when one is switched off', async () => {
  const { box, open, flip, switchOf, setGrant, session } = await mount(view({ grant: { ...NO_LIMITS, write: ['/w', '/lib'] }, source: 'person', dims: { write: { hold: 'held', how: 'Held', why: null } } }))
  await open()
  expect(switchOf('Limit what this conversation may change')?.getAttribute('aria-checked')).toBe('true')
  expect(switchOf('Can change files in w')?.getAttribute('aria-checked')).toBe('true')
  expect(switchOf('Can change files in lib')?.getAttribute('aria-checked')).toBe('true')
  expect(box.textContent?.split(FOLDER_OFF).length).toBe(2)
  await flip('Can change files in lib')
  expect(setGrant).toHaveBeenCalledWith(session.runtime, session.id, { ...NO_LIMITS, write: ['/w'] })
})

it('turns every folder on when limits are switched on, each once, and clears them when switched off', async () => {
  const off = await mount(view(), { folders: ['/lib', '/w', '/lib'] })
  await off.open()
  await off.flip('Limit what this conversation may change')
  expect(off.setGrant).toHaveBeenCalledWith(off.session.runtime, off.session.id, { ...NO_LIMITS, write: ['/w', '/lib'] })
  const on = await mount(view({ grant: { ...NO_LIMITS, write: ['/w'] }, source: 'carried' }))
  await on.open()
  expect(on.box.textContent).toContain('Kept from the conversation this was copied from. Clear the limits to lift them.')
  await on.flip('Limit what this conversation may change')
  expect(on.setGrant).toHaveBeenCalledWith(on.session.runtime, on.session.id, null)
})

it('lets a person choose that desk tools read only these folders', async () => {
  const { open, flip, switchOf, setGrant, session } = await mount(view({ grant: { ...NO_LIMITS, write: ['/w'] }, source: 'person' }))
  await open()
  expect(switchOf('Desk tools read only these folders')?.getAttribute('aria-checked')).toBe('false')
  await flip('Desk tools read only these folders')
  expect(setGrant).toHaveBeenCalledWith(session.runtime, session.id, { ...NO_LIMITS, write: ['/w'], read: 'write' })
})

it('offers nothing to change where the host will not take a change, and says whose limits they are', async () => {
  const { box, open, flip, switchOf, setGrant } = await mount(view({ grant: { ...NO_LIMITS, level: 'read', write: ['/w'] }, source: 'seat', editable: false }))
  await open()
  expect(box.textContent).toContain('Set when this agent was seated. Change them where it was seated.')
  for (const name of ['Limit what this conversation may change', 'Can change files in w', 'Desk tools read only these folders']) {
    expect(switchOf(name)?.hasAttribute('disabled') || switchOf(name)?.getAttribute('aria-disabled') === 'true').toBe(true)
  }
  await flip('Can change files in w')
  expect(setGrant).not.toHaveBeenCalled()
})

it('shows limits that name no folders without folder rows, and says who set them', async () => {
  const { open, box, fold } = await mount(view({ grant: { ...NO_LIMITS, level: 'read', delegate: [] }, source: 'consult', editable: false }))
  expect(fold()!.textContent).toBe('Access · Limited')
  await open()
  expect(box.textContent).toContain('Opened to answer one question: it reads, and asks nobody.')
  expect(box.textContent).not.toContain('Can change files in')
  expect(box.querySelector('[role="switch"][aria-label="Desk tools read only these folders"]')).toBeNull()
  expect(box.textContent).toContain('Nobody')
})

it('says a helper is waiting to be placed, with nothing to change', async () => {
  const { fold, open, box, setGrant, flip } = await mount(view({ pending: true, editable: false }))
  expect(fold()!.textContent).toBe('Access · Waiting to be placed under the conversation that started it')
  await open()
  await flip('Limit what this conversation may change')
  expect(setGrant).not.toHaveBeenCalled()
  expect(box.querySelectorAll('[role="switch"]')).toHaveLength(1)
})

it('names the agents it may ask by their own names, never by their ids', async () => {
  const { open, box } = await mount(view({ grant: { ...NO_LIMITS, write: ['/w'], delegate: [runtimeId('claude')] }, source: 'person' }))
  await open()
  const row = [...box.querySelectorAll('[data-slot="row"]')].find((one) => one.textContent?.includes('May ask other agents'))
  expect(row?.textContent).toContain('Beta')
  expect(row?.textContent).not.toContain('claude')
})

it('says "Nobody" when it may ask no one', async () => {
  const { open, box } = await mount(view({ grant: { ...NO_LIMITS, write: ['/w'], delegate: [] }, source: 'person' }))
  await open()
  const row = [...box.querySelectorAll('[data-slot="row"]')].find((one) => one.textContent?.includes('May ask other agents'))
  expect(row?.textContent).toContain('Nobody')
})

it('says the temporary folders stay writable where the host says so', async () => {
  const { open, box } = await mount(view({ grant: { ...NO_LIMITS, write: ['/w'] }, source: 'person', dims: { write: { hold: 'held', how: null, why: null, temporary: true } } }))
  await open()
  expect(box.textContent).toContain('Temporary folders stay writable.')
})

it('shows what an agent calls its folders as plain text, with no terminal control sequences', async () => {
  const hostile = '/w/\u001b[31mred\u001b]0;title\u0007/\u0000x'
  const { open, box } = await mount(view({ grant: { ...NO_LIMITS, write: ['/w'] }, source: 'person' }), { folders: [hostile] })
  await open()
  const text = box.textContent ?? ''
  expect(text).not.toContain('\u001b')
  expect(text).not.toContain('\u0007')
  expect(text).not.toContain('\u0000')
  expect(text).toContain('/w/red/x')
})

it('does not name a runtime, and lists a folder only once however often it is named', async () => {
  const { open, box } = await mount(view({ grant: { ...NO_LIMITS, write: ['/w'] }, source: 'person' }), { folders: ['/w', '/w', '/lib'] })
  await open()
  expect([...box.querySelectorAll('[role="switch"]')].map((one) => one.getAttribute('aria-label'))).toEqual([
    'Limit what this conversation may change', 'Can change files in w', 'Can change files in lib', 'Desk tools read only these folders',
  ])
  expect(box.textContent).not.toMatch(/codex|claude|cursor|anthropic|openai/i)
})

it('asks the host which limits it holds when it announced none, and offers to limit a conversation nothing limits', async () => {
  const { fold, open, flip, box, grantView, setGrant, session } = await mount(undefined, { asked: view(), folders: ['/lib'] })
  expect(grantView).toHaveBeenCalledWith(session.runtime, session.id)
  expect(fold()!.textContent).toBe('Access · No limits')
  await open()
  expect(box.querySelector('[role="switch"][aria-label="Limit what this conversation may change"]')?.getAttribute('aria-checked')).toBe('false')
  await flip('Limit what this conversation may change')
  expect(setGrant).toHaveBeenCalledWith(session.runtime, session.id, { ...NO_LIMITS, write: ['/w', '/lib'] })
})

it('offers nothing for a conversation the host will not limit, or cannot say about', async () => {
  expect((await mount(undefined, { asked: view({ editable: false }) })).box.querySelector('[data-slot="tool-fold"]')).toBeNull()
  expect((await mount(undefined, { asked: null })).box.querySelector('[data-slot="tool-fold"]')).toBeNull()
})

it('does not ask the host when it already announced its limits', async () => {
  const { grantView, fold } = await mount(view({ grant: { ...NO_LIMITS, write: ['/w'] }, source: 'person' }), { asked: view() })
  expect(grantView).not.toHaveBeenCalled()
  expect(fold()!.textContent).toContain('Can change files in one folder')
})

it('asks again when the limits it was announced are gone, so that a cleared conversation can be limited again', async () => {
  const { fold, grantView, render, session } = await mount(view({ grant: { ...NO_LIMITS, write: ['/w'] }, source: 'person' }), { asked: view() })
  const cleared: Session = { ...session, settings: { ...session.settings! } }
  delete (cleared.settings as { grant?: unknown }).grant
  await render(cleared)
  expect(grantView).toHaveBeenCalledWith(session.runtime, session.id)
  expect(fold()!.textContent).toBe('Access · No limits')
})

it('never shows what the host said of one conversation on another', async () => {
  const { fold, grantView, render, session } = await mount(undefined, { asked: view() })
  expect(fold()!.textContent).toBe('Access · No limits')
  grantView.mockImplementation(() => new Promise(() => {}))
  await render({ ...session, id: sessionId('another') })
  expect(grantView).toHaveBeenLastCalledWith(session.runtime, 'another')
  expect(fold()).toBeNull()
})

it('ignores a late answer about a conversation it has left', async () => {
  let release!: (view: GrantView | null) => void
  const late = new Promise<GrantView | null>((resolve) => { release = resolve })
  const { fold, grantView, render, session } = await mount(undefined, { asked: late })
  grantView.mockImplementation(async () => view())
  await render({ ...session, id: sessionId('another') })
  expect(fold()!.textContent).toBe('Access · No limits')
  await act(async () => release(view({ editable: false })))
  expect(fold()!.textContent).toBe('Access · No limits')
})
