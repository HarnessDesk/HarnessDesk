import { act, useLayoutEffect, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { NO_LIMITS, runtimeId, sessionId, type ConfigOption, type GrantControl, type GrantView, type RuntimeInfo, type Session } from '@harnessdesk/protocol'
import { StoreProvider } from '../state/context'
import { previewStore, PREVIEW_SESSION_KEY } from '../preview/harness'
import { AccessFold } from './AccessFold'
import { PermissionControl } from './ComposerControls'
import { ON_TOP_OF_PERMISSIONS } from '../lib/grants'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const roots: ReturnType<typeof createRoot>[] = []
afterEach(() => { for (const root of roots.splice(0)) act(() => root.unmount()); document.body.replaceChildren() })

/** The one line of a conversation nothing extra limits: the preview chat's own permission word, as its message box says it. */
const UNLIMITED = 'Access · When it asks'
const FOLDER_OFF = 'Turning this off removes this folder for this agent.'
const control: GrantControl = { settings: [], how: 'Held', includesCwd: true, folderOff: FOLDER_OFF }
/** What the host says of a conversation it works in `/w` and `/lib` for: the folders a person may choose are the ones it holds. */
const view = (over: Partial<GrantView> = {}): GrantView => ({ grant: null, source: 'none', editable: true, folders: ['/w', '/lib'], pending: false, dims: {}, ...over })

/**
 * The fold on a conversation as the host would have told the window about it. `asked` is what the host answers when the window asks
 * which limits it holds, for a conversation it announced none for; null when it cannot say. `cwd` and `roots` are what the agent
 * announced of itself, which the fold never lists: the folders it offers are the host's, in the view.
 */
const mount = async (grant: GrantView | undefined, options: { roots?: readonly string[]; control?: GrantControl | null; cwd?: string; asked?: GrantView | null | Promise<GrantView | null>; options?: readonly ConfigOption[] } = {}) => {
  const seed = previewStore().getSnapshot()
  const saved = seed.sessions.get(PREVIEW_SESSION_KEY)!
  const session: Session = {
    ...saved, cwd: options.cwd ?? '/w', ...(options.options ? { options: options.options } : {}),
    settings: { ...saved.settings!, workspaceRoots: options.roots ?? ['/lib'], ...(grant ? { grant } : {}) },
  }
  if (!grant) delete (session.settings as { grant?: unknown }).grant
  const store = previewStore({ ...seed, sessions: new Map([[PREVIEW_SESSION_KEY, session]]) })
  const setGrant = vi.fn(async () => {})
  const grantView = vi.fn(async (): Promise<GrantView | null> => options.asked ?? null)
  Object.assign(store, { setGrant, grantView })
  const info = options.control === null ? undefined : { ...store.getSnapshot().runtimes[0]!, grantControls: { write: options.control ?? control } } as RuntimeInfo
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box); roots.push(root)
  const render = (shown: Session, beside?: ReactNode) => act(async () => root.render(<StoreProvider store={store}><AccessFold session={shown} runtime={info} />{beside}</StoreProvider>))
  await render(session)
  const fold = () => box.querySelector<HTMLButtonElement>('[data-slot="tool-fold"] button')
  const open = async () => { await act(async () => fold()!.click()) }
  const switchOf = (name: string) => box.querySelector<HTMLElement>(`[role="switch"][aria-label="${name}"]`)
  const rowOf = (name: string) => switchOf(name)?.closest<HTMLElement>('[data-slot="row"]') ?? null
  const names = () => [...box.querySelectorAll('[role="switch"]')].map((one) => one.getAttribute('aria-label'))
  const flip = async (name: string) => { await act(async () => switchOf(name)!.click()) }
  return { box, setGrant, grantView, render, fold, open, switchOf, rowOf, names, flip, session, store }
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
  expect(switchOf('Can change files in /w')?.getAttribute('aria-checked')).toBe('true')
  expect(switchOf('Can change files in /lib')?.getAttribute('aria-checked')).toBe('true')
  expect(box.textContent?.split(FOLDER_OFF).length).toBe(2)
  await flip('Can change files in /lib')
  expect(setGrant).toHaveBeenCalledWith(session.runtime, session.id, { ...NO_LIMITS, write: ['/w'] })
})

it('turns every folder the host offers on when limits are switched on, each once, and clears them when switched off', async () => {
  const off = await mount(view({ folders: ['/w', '/lib', '/w'] }))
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
  const { box, open, flip, switchOf, setGrant } = await mount(view({ grant: { ...NO_LIMITS, level: 'read', write: ['/w'] }, source: 'seat', editable: false, folders: undefined }))
  await open()
  expect(box.textContent).toContain('Set when this agent was seated. Change them where it was seated.')
  for (const name of ['Limit what this conversation may change', 'Can change files in /w', 'Desk tools read only these folders']) {
    expect(switchOf(name)?.hasAttribute('disabled') || switchOf(name)?.getAttribute('aria-disabled') === 'true').toBe(true)
  }
  await flip('Can change files in /w')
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

it('shows what a folder is called on disk as plain text, with no terminal control sequences', async () => {
  const hostile = '/w/\u001b[31mred\u001b]0;title\u0007/\u0000x'
  const { open, box, names } = await mount(view({ grant: { ...NO_LIMITS, write: [hostile] }, source: 'person', folders: [hostile] }))
  await open()
  const text = box.textContent ?? ''
  expect(text).not.toContain('\u001b')
  expect(text).not.toContain('\u0007')
  expect(text).not.toContain('\u0000')
  expect(text).toContain('/w/red/x')
  expect(names().join(' | ')).not.toMatch(/[\u0000-\u001f]/)
  expect(names()).toContain('Can change files in /w/red/x')
})

it('does not name a runtime, and lists a folder only once however often the host names it', async () => {
  const { open, box, names } = await mount(view({ grant: { ...NO_LIMITS, write: ['/w'] }, source: 'person', folders: ['/w', '/w', '/lib'] }))
  await open()
  expect(names()).toEqual([
    'Limit what this conversation may change', 'Can change files in /w', 'Can change files in /lib', 'Desk tools read only these folders',
  ])
  expect(box.textContent).not.toMatch(/codex|claude|cursor|anthropic|openai/i)
})

it('asks the host which limits it holds when it announced none, and offers to limit a conversation nothing limits', async () => {
  const { fold, open, flip, box, grantView, setGrant, session } = await mount(undefined, { asked: view() })
  expect(grantView).toHaveBeenCalledWith(session.runtime, session.id)
  expect(fold()!.textContent).toBe(UNLIMITED)
  await open()
  // A layer over the agent's own permission setting, said so: never read as contradicting the composer's chip.
  expect(box.textContent).toContain(ON_TOP_OF_PERMISSIONS)
  expect(box.querySelector('[role="switch"][aria-label="Limit what this conversation may change"]')?.getAttribute('aria-checked')).toBe('false')
  await flip('Limit what this conversation may change')
  expect(setGrant).toHaveBeenCalledWith(session.runtime, session.id, { ...NO_LIMITS, write: ['/w', '/lib'] })
})

it('offers nothing for a conversation the host will not limit, or cannot say about', async () => {
  const refused = view({ editable: false, folders: undefined, reason: 'This desk did not open this conversation in a folder, so it has no folder to limit it to. Start a new conversation in a project folder to limit it.' })
  expect((await mount(undefined, { asked: refused })).box.querySelector('[data-slot="tool-fold"]')).toBeNull()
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
  expect(fold()!.textContent).toBe(UNLIMITED)
})

it('never shows what the host said of one conversation on another', async () => {
  const { fold, grantView, render, session } = await mount(undefined, { asked: view() })
  expect(fold()!.textContent).toBe(UNLIMITED)
  grantView.mockImplementation(() => new Promise(() => {}))
  await render({ ...session, id: sessionId('another') })
  expect(grantView).toHaveBeenLastCalledWith(session.runtime, 'another')
  expect(fold()).toBeNull()
})

it('never shows what the host said of one conversation, not even for the moment before it asks about another', async () => {
  const { box, grantView, render, session } = await mount(undefined, { asked: view() })
  expect(box.textContent).toContain(UNLIMITED)
  grantView.mockImplementation(() => new Promise(() => {}))
  // The window as the move is committed, read before anything the fold does about it has run: a switch there would be the one it was
  // showing, acting on the conversation it has just been moved to.
  const committed: string[] = []
  const Probe = () => { useLayoutEffect(() => { committed.push(box.textContent ?? '') }); return null }
  await render({ ...session, id: sessionId('another') }, <Probe />)
  expect(committed.length).toBeGreaterThan(0)
  expect(committed.filter((text) => text !== '')).toEqual([])
})

it('ignores a late answer about a conversation it has left', async () => {
  let release!: (view: GrantView | null) => void
  const late = new Promise<GrantView | null>((resolve) => { release = resolve })
  const { fold, grantView, render, session } = await mount(undefined, { asked: late })
  grantView.mockImplementation(async () => view())
  await render({ ...session, id: sessionId('another') })
  expect(fold()!.textContent).toBe(UNLIMITED)
  await act(async () => release(view({ editable: false })))
  expect(fold()!.textContent).toBe(UNLIMITED)
})

// ----------------------------------------------------------------------------------- the folders are the host's, not the agent's

it('lists the folders the host offers, in its order, and none that the agent announced of itself', async () => {
  const { open, box, names, fold } = await mount(view({ grant: { ...NO_LIMITS, write: ['/w'] }, source: 'person', folders: ['/w', '/lib'] }), { cwd: '/announced', roots: ['/also-announced', '/w'] })
  expect(fold()!.textContent).toBe('Access · Can change files in one folder')
  await open()
  expect(names()).toEqual(['Limit what this conversation may change', 'Can change files in /w', 'Can change files in /lib', 'Desk tools read only these folders'])
  expect(box.textContent).not.toContain('announced')
})

it('shows a conversation that was opened through a link once, as the real folder the host holds it by, and on', async () => {
  const { open, names, switchOf } = await mount(view({ grant: { ...NO_LIMITS, write: ['/real/w'] }, source: 'person', folders: ['/real/w'] }), { cwd: '/link/w', roots: ['/link/w'] })
  await open()
  expect(names()).toEqual(['Limit what this conversation may change', 'Can change files in /real/w', 'Desk tools read only these folders'])
  expect(switchOf('Can change files in /real/w')?.getAttribute('aria-checked')).toBe('true')
})

it('offers to limit a conversation to the folders the host gave it, and to none it did not', async () => {
  const { open, flip, setGrant, session } = await mount(undefined, { asked: view({ folders: ['/w'] }), cwd: '/w', roots: ['/never-given'] })
  await open()
  await flip('Limit what this conversation may change')
  expect(setGrant).toHaveBeenCalledWith(session.runtime, session.id, { ...NO_LIMITS, write: ['/w'] })
})

it('offers nothing to limit a conversation to when the host names no folder to limit it to', async () => {
  expect((await mount(undefined, { asked: view({ folders: [] }) })).box.querySelector('[data-slot="tool-fold"]')).toBeNull()
  expect((await mount(undefined, { asked: view({ folders: undefined }) })).box.querySelector('[data-slot="tool-fold"]')).toBeNull()
})

it('gives every folder its own name, even where two end in the same word', async () => {
  const { open, names } = await mount(view({ grant: { ...NO_LIMITS, write: ['/a/app', '/b/app'] }, source: 'person', folders: ['/a/app', '/b/app'] }))
  await open()
  expect(names()).toContain('Can change files in /a/app')
  expect(names()).toContain('Can change files in /b/app')
  expect(new Set(names()).size).toBe(names().length)
})

it('says "no folder" when the list is empty, never "0 folders"', async () => {
  const { fold } = await mount(view({ grant: { ...NO_LIMITS, write: [] }, source: 'person' }))
  expect(fold()!.textContent).toBe('Access · Can change files in no folder')
})

// -------------------------------------------------------------------------------------------- a folder inside a folder that is on

const NESTED = ['/p', '/p/a', '/p/b']
const nested = () => view({ grant: { ...NO_LIMITS, write: ['/p'] }, source: 'person', folders: NESTED, dims: { write: { hold: 'held', how: 'Held', why: null } } })

it('shows a folder inside one that is on as on, and leaves it alone, with the reason on hover and not as another line', async () => {
  const { open, box, switchOf, rowOf, flip, setGrant, fold } = await mount(nested(), { cwd: '/p' })
  expect(fold()!.textContent).toBe('Access · Can change files in 3 folders · Held')
  await open()
  const why = 'Included in /p, which is on. Turn that off to choose this one alone.'
  expect(switchOf('Can change files in /p')?.getAttribute('aria-checked')).toBe('true')
  expect(switchOf('Can change files in /p')?.hasAttribute('disabled')).toBe(false)
  for (const inner of ['/p/a', '/p/b']) {
    const one = switchOf(`Can change files in ${inner}`)
    expect(one?.getAttribute('aria-checked')).toBe('true')
    expect(one?.hasAttribute('disabled') || one?.getAttribute('aria-disabled') === 'true').toBe(true)
    expect(rowOf(`Can change files in ${inner}`)?.getAttribute('title')).toBe(why)
  }
  expect(rowOf('Can change files in /p')?.getAttribute('title')).toBeNull()
  expect(box.textContent).not.toContain('Included in')
  await flip('Can change files in /p/a')
  expect(setGrant).not.toHaveBeenCalled()
})

it('turns every folder a folder includes off with it, and lets each be chosen alone once it is off', async () => {
  const { open, flip, setGrant, render, session, switchOf } = await mount(nested(), { cwd: '/p' })
  await open()
  await flip('Can change files in /p')
  expect(setGrant).toHaveBeenLastCalledWith(session.runtime, session.id, { ...NO_LIMITS, write: [] })
  // The host answers with what it holds now: nothing may be changed anywhere, and each folder may be chosen on its own.
  await render({ ...session, settings: { ...session.settings!, grant: view({ grant: { ...NO_LIMITS, write: [] }, source: 'person', folders: NESTED }) } })
  expect(switchOf('Can change files in /p/a')?.getAttribute('aria-checked')).toBe('false')
  expect(switchOf('Can change files in /p/a')?.hasAttribute('disabled')).toBe(false)
  await flip('Can change files in /p/a')
  expect(setGrant).toHaveBeenLastCalledWith(session.runtime, session.id, { ...NO_LIMITS, write: ['/p/a'] })
})

it('offers every folder it was given when limits are switched on over folders that lie inside one another', async () => {
  const { open, flip, setGrant, session } = await mount(undefined, { asked: view({ folders: NESTED }), cwd: '/p' })
  await open()
  await flip('Limit what this conversation may change')
  expect(setGrant).toHaveBeenCalledWith(session.runtime, session.id, { ...NO_LIMITS, write: NESTED })
})

// ---------------------------------------------------------------------------------------- what is said where nothing can be changed

it('does not say what switching a folder off does where no folder can be switched', async () => {
  const { open, box } = await mount(view({ grant: { ...NO_LIMITS, write: ['/w'] }, source: 'seat', editable: false, folders: undefined }))
  await open()
  expect(box.textContent).not.toContain(FOLDER_OFF)
})

it('says on hover, not as another line, why nothing can be changed where the host has a reason', async () => {
  const reason = 'This desk did not open this conversation in a folder, so it has no folder to limit it to. Start a new conversation in a project folder to limit it.'
  const { open, box, rowOf } = await mount(view({ grant: { ...NO_LIMITS, write: ['/w'] }, source: 'carried', editable: false, folders: undefined, reason }))
  await open()
  for (const name of ['Limit what this conversation may change', 'Can change files in /w', 'Desk tools read only these folders']) {
    expect(rowOf(name)?.getAttribute('title')).toBe(reason)
  }
  expect(box.textContent).not.toContain(reason)
  expect(box.textContent).not.toContain('Clear the limits to lift them')
})

it('says nothing on hover where the host has no reason, and a change is allowed', async () => {
  const { open, rowOf } = await mount(view({ grant: { ...NO_LIMITS, write: ['/w'] }, source: 'person' }))
  await open()
  expect(rowOf('Limit what this conversation may change')?.hasAttribute('title')).toBe(false)
  expect(rowOf('Can change files in /w')?.hasAttribute('title')).toBe(false)
})

// ------------------------------------------------------------------ an answer is never taken for a later one it was not given for

it('never shows what it was told before the host announced limits, once they are gone and it asks again', async () => {
  const { fold, grantView, render, session } = await mount(undefined, { asked: view() })
  expect(fold()!.textContent).toBe(UNLIMITED)
  await render({ ...session, settings: { ...session.settings!, grant: view({ grant: { ...NO_LIMITS, write: ['/w'] }, source: 'person' }) } })
  expect(fold()!.textContent).toContain('Can change files in one folder')
  grantView.mockImplementation(() => new Promise(() => {}))
  await render(session)
  expect(grantView).toHaveBeenCalledTimes(2)
  expect(fold()).toBeNull()
})

it('asks again when the conversation\'s settings change while nothing is announced, and shows only what it is then told', async () => {
  const { fold, grantView, render, session } = await mount(undefined, { asked: view() })
  expect(fold()!.textContent).toBe(UNLIMITED)
  let answer!: (view: GrantView | null) => void
  grantView.mockImplementation(() => new Promise<GrantView | null>((resolve) => { answer = resolve }))
  await render({ ...session, settings: { ...session.settings!, model: 'another-model' } })
  expect(grantView).toHaveBeenCalledTimes(2)
  expect(fold()).toBeNull()
  await act(async () => answer(view({ folders: ['/w', '/lib', '/added'] })))
  expect(fold()!.textContent).toBe(UNLIMITED)
  grantView.mockImplementation(async () => view({ editable: false, folders: undefined }))
  await render({ ...session, settings: { ...session.settings!, model: 'a-third-model' } })
  expect(fold()).toBeNull()
})

// ----------------------------------------------------------------------------------- one word, the message box's

/** An agent's own permission setting, in its own words: what the message box's chip reads. */
const levels = (currentValue: string): ConfigOption => ({
  id: 'levels', type: 'select', category: '_permissions', label: 'Mode', currentValue,
  choices: [{ value: 'ask', label: 'Manual' }, { value: 'auto', label: 'Auto' }],
})

/** The card and the message box's chip, on the same conversation. */
const besideTheChip = async (options: readonly ConfigOption[], grant: GrantView) => {
  const shown = await mount(grant, { options })
  await shown.render({ ...shown.session }, <PermissionControl />)
  const chip = () => shown.box.querySelector<HTMLButtonElement>('[data-composer-track="permissions"] button')!.getAttribute('aria-label')
  return { ...shown, chip }
}

it('says of a conversation nothing extra limits the word the message box says', async () => {
  const { fold, chip } = await besideTheChip([levels('auto')], view())
  expect(chip()).toBe('Permissions: Auto')
  expect(fold()!.textContent).toBe('Access · Auto')
})

it('follows the message box to whichever setting it names, where the agent has several', async () => {
  const sandbox: ConfigOption = {
    id: 'sandbox', type: 'select', category: '_permissions', label: 'Permissions', currentValue: 'workspace', recommendedValue: 'workspace',
    choices: [{ value: 'workspace', label: 'Workspace write' }],
  }
  const approvals: ConfigOption = {
    id: 'approvals', type: 'select', category: '_permissions', label: 'Approvals', currentValue: 'never', recommendedValue: 'on-request',
    choices: [{ value: 'on-request', label: 'Agent decides' }, { value: 'never', label: 'Never ask' }],
  }
  const { fold, chip } = await besideTheChip([sandbox, approvals], view())
  expect(chip()).toBe('Permissions: Never ask')
  expect(fold()!.textContent).toBe('Access · Never ask')
})

it('keeps its own words where the message box has none to give', async () => {
  const { fold } = await mount(view(), { options: [] })
  expect(fold()!.textContent).toBe('Access · No extra limits')
})

it('claims nothing of an agent that has not said what it is set to, and says what was kept where there is something', async () => {
  const { fold, render, session, open, switchOf } = await mount(view())
  const { options: _unsaid, ...before } = session
  await render(before)
  expect(fold()!.textContent).toBe('Access')
  await open()
  expect(switchOf('Limit what this conversation may change')).not.toBeNull()
  await render({ ...before, lastOn: { permission: 'Workspace write' } })
  expect(fold()!.textContent).toBe('Access · Workspace write')
})

it('still says what the host limits, where it limits something', async () => {
  const { fold } = await mount(view({ grant: { ...NO_LIMITS, write: ['/w'] }, source: 'person' }), { options: [levels('auto')] })
  expect(fold()!.textContent).toBe('Access · Can change files in one folder')
})
