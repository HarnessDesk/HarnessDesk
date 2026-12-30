import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { InboxMenu } from './InboxMenu'

import noticeCss from './Notices.module.css?raw'

const { toast } = vi.hoisted(() => {
  const toast = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), promise: vi.fn(), dismiss: vi.fn() })
  return { toast }
})
vi.mock('../ui/toast', () => ({ toast }))

import { ACTION_TOAST_MS, ComposerTail, ComposerNotice, FAILURE_TOAST_MS, InboxList, InboxPanel, NoticeCard, NoticeStrip, showProgress, showToast, type NoticeMessage } from './Notices'

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(() => root.unmount())
  document.body.innerHTML = ''
  vi.clearAllMocks()
})

const update: NoticeMessage = { id: 'update', tone: 'info', title: 'Relaunch to update', body: 'HarnessDesk 0.2.5 is ready.', action: { label: 'Relaunch', onSelect: vi.fn(), shortcut: '⌘R' } }
const offer: NoticeMessage = { id: 'offer', title: 'Skills to share', body: 'Nothing is copied until you confirm.' }

it('gives one-line composer copy a control-height box and keeps its lead centred when copy wraps', () => {
  expect(noticeCss).toMatch(/\.composer\s*\{[^}]*align-items:\s*center/s)
  expect(noticeCss).toMatch(/\.composer \.line\s*\{[^}]*min-height:\s*var\(--hd-btn-h-sm\)/s)
  expect(noticeCss).toMatch(/\.composer \.lineText\s*\{[^}]*overflow-wrap:\s*anywhere/s)
  expect(noticeCss).toMatch(/\.lineText\s*\{[^}]*min-width:\s*0/s)
  // Rule C: the first-line pin is gone; a wrapped composer notice centres its
  // tile on the copy, as a wrapped strip and a wrapped Banner do.
  expect(noticeCss).not.toMatch(/\[data-wrapped\][^{]*notice-lead/)
})

/** A rule's declarations, read from the stylesheet with its comments taken out. */
const ruleOf = (selector: string): string => {
  const css = noticeCss.replace(/\/\*[\s\S]*?\*\//g, '')
  // From the start of a line, so `.strip` is not found inside `.composerStack .strip`.
  const at = css.indexOf(`\n${selector} {`)
  expect(at, `${selector} is gone from Notices.module.css`).toBeGreaterThan(-1)
  return css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at))
}

it('lets unbreakable card and strip copy wrap, and never cuts a strip sentence', () => {
  expect(noticeCss).toMatch(/\.card \[data-part='notice-title'\]\s*\{[^}]*overflow-wrap:\s*anywhere/s)
  expect(noticeCss).toMatch(/\.cardBody\s*\{[^}]*overflow-wrap:\s*anywhere/s)
  // The strip's message keeps the width it needs and wraps past the row:
  // nowrap plus an ellipsis cut the instruction off the end of a long one.
  const strip = ruleOf('.strip .line')
  expect(strip).toMatch(/overflow-wrap:\s*anywhere/)
  // The words keep their one-line width at most, so the link reads on from them.
  const line = ruleOf('.line')
  expect(line).toMatch(/max-width:\s*max-content/)
  for (const rule of [strip, line]) expect(rule).not.toMatch(/white-space|text-overflow|overflow:/)
  expect(noticeCss).not.toMatch(/\.strip[^{]*\{[^}]*(text-overflow:\s*ellipsis|white-space:\s*nowrap)/s)
})

it('gives both bar notices one wrapped rule: tile and action centred, pager and dismiss at the top', () => {
  expect(ruleOf('.strip')).toMatch(/align-items:\s*center/)
  expect(ruleOf('.composer')).toMatch(/align-items:\s*center/)
  expect(ruleOf('.composer[data-wrapped] > .dismiss,\n.strip[data-wrapped] > .pager,\n.strip[data-wrapped] > .dismiss')).toMatch(/align-self:\s*flex-start/)
})

it('folds a bar notice’s action by the room its words get, never by a width', () => {
  const message = ruleOf('.message')
  // One row of tile, words and action that wraps on its own as the room changes.
  expect(message).toMatch(/display:\s*flex/)
  expect(message).toMatch(/flex-wrap:\s*wrap/)
  expect(message).toMatch(/flex:\s*1 1 auto/)
  expect(message).toMatch(/min-width:\s*0/)
  // The measure the words are offered beside the action: 256px, from the scale.
  expect(message).toMatch(/--notice-measure:\s*calc\(var\(--hd-space-16\) \* 4\)/)
  const line = ruleOf('.line')
  expect(line).toMatch(/flex:\s*1 1 min\(var\(--notice-measure\), 100%\)/)
  expect(line).toMatch(/max-width:\s*max-content/)
  expect(ruleOf('.stripAction')).toMatch(/flex:\s*none/)
  // Folded or not, a composer notice's buttons keep its right edge.
  const actions = ruleOf('.composerActions')
  expect(actions).toMatch(/margin-inline-start:\s*auto/)
  expect(actions).toMatch(/justify-content:\s*flex-end/)
  // The tile hangs in the row's start padding: a folded action starts where
  // the words start, and the tile stays centred on the words.
  expect(message).toMatch(/padding-inline-start:\s*var\(--notice-lead-room\)/)
  expect(ruleOf(".message > [data-slot='notice-lead']")).toMatch(/margin-inline-start:\s*calc\(-1 \* var\(--notice-lead-room\)\)/)
  // Each notice's lead room is its tile and its row's column gap, so the words
  // start where they did beside a tile.
  expect(ruleOf('.strip .message')).toMatch(/--notice-lead-room:\s*calc\(var\(--hd-space-5\) \+ var\(--hd-space-2\)\);\s*gap:\s*var\(--hd-space-1\) var\(--hd-space-2\)/)
  expect(ruleOf('.composer .message')).toMatch(/--notice-lead-room:\s*calc\(var\(--hd-space-6\) \+ var\(--hd-space-2-5\)\);\s*gap:\s*var\(--hd-space-2\) var\(--hd-space-2-5\)/)
  expect(ruleOf('.tile')).toMatch(/width:\s*var\(--hd-space-6\)/)
  expect(ruleOf(".tile[data-size='sm']")).toMatch(/width:\s*var\(--hd-space-5\)/)
  // No width threshold and no reordering: the room decides, in reading order.
  const css = noticeCss.replace(/\/\*[\s\S]*?\*\//g, '')
  // (A short window's height query is not a width threshold: it only shortens the sidebar card.)
  expect(css).not.toMatch(/@container|@media[^{]*width/)
  expect(css).not.toMatch(/\border:/)
  expect(ruleOf('.strip')).not.toMatch(/container|width:/)
})

it('puts a strip’s tile, words and link in one message row, ahead of the pager and dismiss', async () => {
  await act(() => root.render(<NoticeStrip messages={[update, offer]} onDismiss={() => {}} />))
  const strip = host.querySelector('[data-slot="notice-strip"]')!
  const slots = (parent: Element) => [...parent.children].map(child => child.matches('[aria-label="Dismiss"]') ? 'Dismiss' : child.getAttribute('data-slot') ?? '')
  expect(slots(strip)).toEqual(['notice-message', 'notice-pager', 'Dismiss'])
  const message = strip.querySelector(':scope > [data-slot="notice-message"]')!
  expect(slots(message)).toEqual(['notice-lead', 'notice-message-line', 'notice-strip-action'])
  const action = message.querySelector(':scope > [data-slot="notice-strip-action"]')!
  expect(action.querySelector('button')?.textContent).toBe('Relaunch')
})

/** Every text range reports these line tops, standing in for a layout jsdom does not do. */
const layOutLines = (tops: readonly number[]) => {
  const prototype = Range.prototype as { getClientRects?: () => DOMRectList }
  const original = Object.getOwnPropertyDescriptor(prototype, 'getClientRects')
  prototype.getClientRects = () => tops.map(top => ({ top, left: 0, width: 120, height: 20 })) as unknown as DOMRectList
  return () => {
    if (original) Object.defineProperty(prototype, 'getClientRects', original)
    else delete prototype.getClientRects
  }
}

it('marks a strip wrapped when its message takes more than one line', async () => {
  const long: NoticeMessage = { id: 'version', tone: 'danger', title: 'Alpha was found at /usr/bin/false but would not report its version.', body: 'Run alpha --version in a terminal to see why, then choose Alpha again.', action: { label: 'Choose Alpha', onSelect: () => {} } }
  let restore = layOutLines([0])
  try {
    await act(() => root.render(<NoticeStrip messages={[long, offer]} onDismiss={() => {}} />))
    const strip = host.querySelector('[data-slot="notice-strip"]')!
    expect(strip.hasAttribute('data-wrapped')).toBe(false)
  } finally {
    restore()
  }
  await act(() => root.unmount())
  root = createRoot(host)
  restore = layOutLines([0, 20, 40])
  try {
    await act(() => root.render(<NoticeStrip messages={[long, offer]} onDismiss={() => {}} />))
    const strip = host.querySelector('[data-slot="notice-strip"]')!
    expect(strip.hasAttribute('data-wrapped')).toBe(true)
    // The whole message is in the line, and nothing on it asks to be cut.
    const line = strip.querySelector<HTMLElement>('[data-slot="notice-message-line"]')!
    expect(line.textContent).toContain('then choose Alpha again.')
    expect(line.className).not.toMatch(/truncate|ellipsis|nowrap/)
    expect(line.getAttribute('style')).toBeNull()
    // The pager and the dismiss stay the strip's own children, the pair the wrapped rule pins.
    expect(strip.querySelector(':scope > [data-slot="notice-pager"]')).not.toBeNull()
    expect(strip.querySelector(':scope > button[aria-label="Dismiss"]')).not.toBeNull()
  } finally {
    restore()
  }
})

it('marks a composer notice wrapped by the same measure, with its dismiss its own child', async () => {
  const long: NoticeMessage = { id: 'version', tone: 'danger', title: 'Alpha was found at /usr/bin/false but would not report its version.', body: 'Run alpha --version in a terminal to see why, then choose Alpha again.', action: { label: 'Choose Alpha', onSelect: () => {} } }
  let restore = layOutLines([0])
  try {
    await act(() => root.render(<ComposerNotice message={long} onDismiss={() => {}} />))
    expect(host.querySelector('[data-slot="composer-notice"]')!.hasAttribute('data-wrapped')).toBe(false)
  } finally {
    restore()
  }
  await act(() => root.unmount())
  root = createRoot(host)
  restore = layOutLines([0, 20])
  try {
    await act(() => root.render(<ComposerNotice message={long} onDismiss={() => {}} />))
    const notice = host.querySelector('[data-slot="composer-notice"]')!
    expect(notice.hasAttribute('data-wrapped')).toBe(true)
    // The message row is the strip's, and the dismiss is the notice's own child, the one the wrapped rule pins.
    const message = notice.querySelector(':scope > [data-slot="notice-message"]')!
    expect([...message.children].map(child => child.getAttribute('data-slot'))).toEqual(['notice-lead', 'notice-message-line', 'notice-actions'])
    expect(message.querySelector(':scope > [data-slot="notice-message-line"]')?.textContent).toContain('then choose Alpha again.')
    expect(notice.querySelector(':scope > button[aria-label="Dismiss"]')).not.toBeNull()
  } finally {
    restore()
  }
})

/** The words' line and the action's box at these tops, standing in for the flex layout jsdom does not do. */
const placeAction = (actionTop: number) => {
  const original = Element.prototype.getBoundingClientRect
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const slot = this.getAttribute('data-slot')
    if (slot === 'notice-message-line') return DOMRect.fromRect({ x: 28, y: 0, width: 240, height: 20 })
    if (slot === 'notice-strip-action' || slot === 'notice-actions') return DOMRect.fromRect({ x: 28, y: actionTop, width: 80, height: 20 })
    return original.call(this)
  }
  return () => { Element.prototype.getBoundingClientRect = original }
}

it('marks both bar notices wrapped when the action folds under one line of words', async () => {
  const short: NoticeMessage = { id: 'continue', tone: 'warning', title: 'Alpha can continue.', body: 'Continue when ready.', action: { label: 'Continue with Alpha', onSelect: () => {} } }
  const render = async (actionTop: number) => {
    const restoreLines = layOutLines([0])
    const restoreAction = placeAction(actionTop)
    try {
      await act(() => root.render(<>
        <NoticeStrip messages={[short, offer]} onDismiss={() => {}} />
        <ComposerNotice message={short} onDismiss={() => {}} />
      </>))
      return ['notice-strip', 'composer-notice'].map(slot => host.querySelector(`[data-slot="${slot}"]`)!.hasAttribute('data-wrapped'))
    } finally {
      restoreAction()
      restoreLines()
    }
  }
  // Beside the words, centred on their line: one line, so nothing is wrapped.
  expect(await render(0)).toEqual([false, false])
  await act(() => root.unmount())
  root = createRoot(host)
  // On the line under them: the notice is two lines tall, and its controls go to the top inset.
  expect(await render(24)).toEqual([true, true])
})

const button = (name: string) =>
  [...host.querySelectorAll('button')].find((node) => node.getAttribute('aria-label') === name || node.textContent?.trim().startsWith(name)) as HTMLButtonElement

it('shows one card at a time, says how many wait, and pages between them', async () => {
  const onDismiss = vi.fn()
  await act(() => root.render(<NoticeCard messages={[update, offer]} onDismiss={onDismiss} />))
  expect(host.textContent).toContain('Relaunch to update')
  expect(host.querySelector('[data-part="notice-title"][data-slot="text"][data-role="subject"]')?.textContent).toBe('Relaunch to update')
  expect(host.textContent).not.toContain('Skills to share')
  expect(host.textContent).toContain('1 of 2')
  expect(host.querySelector('[data-slot="notice-pager"]')?.getAttribute('role')).toBe('toolbar')
  await act(() => button('Next message').click())
  expect(host.textContent).toContain('Skills to share')
  await act(() => button('Dismiss').click())
  expect(onDismiss).toHaveBeenCalledWith('offer')
})

it('uses one pager tab stop and moves it by toolbar keys, skipping disabled buttons', async () => {
  await act(() => root.render(<NoticeCard messages={[update, offer, { ...offer, id: 'third' }]} onDismiss={() => {}} />))
  const previous = button('Previous message')
  const next = button('Next message')
  const press = async (target: HTMLButtonElement, key: string) => {
    await act(() => target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
  }

  expect([previous.tabIndex, next.tabIndex]).toEqual([-1, 0])
  await press(next, 'ArrowLeft')
  expect(document.activeElement).toBe(next) // Previous is disabled at the first page.
  await act(() => next.click())
  expect(host.textContent).toContain('2 of 3')

  await press(next, 'Home')
  expect(document.activeElement).toBe(previous)
  expect([previous.tabIndex, next.tabIndex]).toEqual([0, -1])
  await press(previous, 'End')
  expect(document.activeElement).toBe(next)
  await press(next, 'ArrowLeft')
  expect(document.activeElement).toBe(previous)
  await press(previous, 'ArrowLeft')
  expect(document.activeElement).toBe(next)
})

it('keeps inbox notice leads full size in a first-line-height wrapper', async () => {
  await act(() => root.render(<InboxList messages={[{ ...offer, read: false }]} />))
  const lead = host.querySelector('[data-size="md"]')
  expect(lead?.parentElement?.className).toContain('h-(--hd-line-sm)')
  expect(lead?.querySelector('svg')?.getAttribute('width')).toBe('14')
})

it('pulls each trailing notice glyph to the surface text edge', async () => {
  await act(() => root.render(<NoticeStrip messages={[update, offer]} onDismiss={() => {}} />))
  for (const name of ['Next message', 'Dismiss']) {
    expect(button(name).className).toContain('me-(--edge-pull)')
  }

  await act(() => root.render(<InboxList messages={[{ ...offer, read: false }]} onMarkAllRead={() => {}} onClear={() => {}} />))
  expect(button('Clear the inbox').className).toContain('me-(--edge-pull)')
  expect(host.querySelector('[data-slot="inbox-list"]')?.hasAttribute('data-surface')).toBe(true)
})

it('a single card has no pager, and its action carries its shortcut', async () => {
  await act(() => root.render(<NoticeCard messages={[update]} onDismiss={() => {}} />))
  expect(host.textContent).not.toContain('1 of 1')
  expect(host.querySelector('kbd')?.textContent).toBe('⌘R')
  await act(() => button('Relaunch').click())
  expect(update.action?.onSelect).toHaveBeenCalled()
})

it('a composer notice wears its tone and says its action as a link', async () => {
  await act(() => root.render(<ComposerNotice message={{ id: 'pace', tone: 'warning', title: 'On course to run out.', action: { label: 'Switch agent', onSelect: () => {} } }} />))
  const notice = host.querySelector('[data-slot="composer-notice"]')
  expect(notice?.getAttribute('data-tone')).toBe('warning')
  expect(notice?.getAttribute('role')).toBe('status')
  expect(button('Switch agent')).toBeTruthy()
})

it('a strip shows one message and pages like the card', async () => {
  await act(() => root.render(<NoticeStrip messages={[update, offer]} onDismiss={() => {}} />))
  expect(host.textContent).toContain('Relaunch to update')
  await act(() => button('Next message').click())
  expect(host.textContent).toContain('Skills to share')
})

it('the inbox bell says how many are unread and tints itself only then', async () => {
  await act(() => root.render(<InboxPanel messages={[offer, update, { ...offer, id: 'third' }]} />))
  const bell = host.querySelector('[data-slot="inbox-button"]')
  expect(bell?.hasAttribute('data-unread')).toBe(true)
  expect(bell?.textContent).toBe('Inbox, 3 unread')
  expect(bell?.querySelector('[aria-hidden]')).not.toBeNull()
  await act(() => root.render(<InboxPanel messages={[{ ...offer, read: true }]} />))
  expect(host.querySelector('[data-slot="inbox-button"]')?.hasAttribute('data-unread')).toBe(false)
})

it('lists what the desk says needs the person above the kept messages, counts it on the bell, and opens it', async () => {
  const opened = vi.fn()
  await act(async () => root.render(<InboxPanel messages={[{ ...offer, read: true }]} waiting={[{ id: 'team:game', title: 'build a game', place: 'Widgets', onOpen: opened }, { id: 'lead', title: 'Dex is waiting for you' }]} />))
  const bell = host.querySelector('[data-slot="inbox-button"]')
  expect(bell?.hasAttribute('data-unread')).toBe(true)
  expect(bell?.querySelector('.sr-only')?.textContent).toBe('Inbox, 2 need you')
  await act(async () => { host.querySelector<HTMLButtonElement>('button')!.click() })
  const menu = document.querySelector('[data-popup-kind="wide-menu"]')!
  expect(menu.textContent).toContain('Needs you · 2')
  expect(menu.textContent!.indexOf('build a game')).toBeLessThan(menu.textContent!.indexOf('Skills to share'))
  const row = [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find(node => node.textContent?.startsWith('build a game'))!
  await act(async () => { row.click() })
  expect(opened).toHaveBeenCalledTimes(1)
})

it('names the chat a kept message is from before it is opened, once', async () => {
  await act(async () => root.render(<InboxPanel messages={[{ ...offer, read: true, title: 'Question expired', from: 'Which players?' }]} />))
  await act(async () => { host.querySelector<HTMLButtonElement>('button')!.click() })
  const menu = document.querySelector('[data-popup-kind="wide-menu"]')!
  const row = () => [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find(node => node.textContent?.includes('Question expired'))!
  expect(row().textContent).toContain('Which players?')
  await act(async () => { row().click() })
  expect(menu.textContent!.split('Which players?')).toHaveLength(2)
})

it('draws on the bell how many need the person, and only a dot for what is merely unread', async () => {
  const count = () => host.querySelector('[data-slot="inbox-count"]')?.textContent ?? null
  const dot = () => host.querySelector('[data-slot="inbox-dot"]')
  await act(async () => root.render(<InboxPanel messages={[offer]} needs={3} />))
  expect(count()).toBe('3')
  expect(dot()).toBeNull()
  expect(host.querySelector('button')?.title).toBe('Inbox, 3 need you, 1 unread')
  await act(async () => root.render(<InboxPanel messages={[offer]} needs={120} />))
  expect(count()).toBe('99+')
  await act(async () => root.render(<InboxPanel messages={[offer]} />))
  expect(count()).toBeNull()
  expect(dot()).not.toBeNull()
  await act(async () => root.render(<InboxPanel messages={[{ ...offer, read: true }]} />))
  expect(count() ?? dot()).toBeNull()
})

it('lists an archived conversation that is not finished by what it does, with Open and Stop, and says at once that Stop was pressed', async () => {
  const stop = vi.fn(), open = vi.fn(), row = { id: 'agent:one', title: 'Greeting test', state: 'Still running', detail: 'Its terminal still runs python3.', stopping: false, onOpen: open, onStop: stop }
  await act(async () => root.render(<InboxPanel messages={[]} running={[row]} />))
  expect(host.querySelector('[data-slot="inbox-button"]')?.textContent).toBe('Inbox, 1 archived and not finished')
  await act(async () => { host.querySelector<HTMLButtonElement>('button')!.click() })
  const items = () => [...document.querySelectorAll<HTMLButtonElement>('[data-popup-kind="wide-menu"] [role^="menuitem"]')].map(node => node.textContent)
  const item = (label = 'Stop') => [...document.querySelectorAll<HTMLButtonElement>('[data-popup-kind="wide-menu"] [role^="menuitem"]')].find(node => node.textContent === label)!
  expect(items()).toEqual(['Greeting testStill running', 'Open the conversation', 'Stop'])
  expect(document.querySelector('[data-popup-kind="wide-menu"]')?.textContent).toContain('Its terminal still runs python3.')
  expect(document.querySelector('[data-popup-kind="wide-menu"]')?.textContent).not.toContain('Nothing kept yet')
  await act(async () => { item().click() })
  expect(stop).toHaveBeenCalledOnce()
  await act(async () => root.render(<InboxPanel messages={[]} running={[{ ...row, stopping: true }]} />))
  expect(items()[0]).toBe('Greeting testStopping…')
  expect(item().getAttribute('aria-disabled') ?? String(item().disabled)).toBe('true')
  // Several are a list first: each opens to its own ways on.
  const later = { ...row, id: 'agent:two', title: 'Water the plants', state: 'Sends tomorrow, 9:00 AM', detail: undefined }
  await act(async () => root.render(<InboxPanel messages={[]} running={[{ ...row, state: 'Waits for your answer' }, later]} />))
  expect(items()).toEqual(['Greeting testWaits for your answer', 'Water the plantsSends tomorrow, 9:00 AM'])
  await act(async () => { item('Greeting testWaits for your answer').click() })
  await act(async () => { item('Open the conversation').click() })
  expect(open).toHaveBeenCalledOnce()
})

it('says kept messages stay until cleared only when there are kept messages or nothing at all', async () => {
  await act(async () => root.render(<InboxPanel messages={[]} waiting={[{ id: 'lead', title: 'Dex is waiting for you' }]} />))
  await act(async () => { host.querySelector<HTMLButtonElement>('button')!.click() })
  expect(document.querySelector('[data-popup-kind="wide-menu"] [data-menu-footer]')).toBeNull()
})

it('lets the header use the rail target while the default Inbox keeps its target', async () => {
  await act(() => root.render(<InboxPanel messages={[]} size="icon-xs" side="bottom" />))
  expect(host.querySelector('button')?.className).toContain('size-(--hd-icon-target)')
  expect(host.querySelector('button')?.querySelector('.sr-only')?.textContent).toBe('Inbox')
  expect(host.querySelector('button')?.title).toBe('Inbox')
  await act(() => root.render(<InboxPanel messages={[]} />))
  expect(host.querySelector('button')?.className).toContain('size-(--hd-btn-h-sm)')
})

it('the inbox marks a message read when it is opened, and says so when empty', async () => {
  const onOpen = vi.fn()
  await act(() => root.render(<InboxList messages={[{ ...offer, at: 0 }, { ...update, read: true, at: 0 }]} onOpen={onOpen} now={5 * 60_000} />))
  const items = host.querySelectorAll('li')
  expect(items[0]?.hasAttribute('data-unread')).toBe(true)
  expect(items[1]?.hasAttribute('data-unread')).toBe(false)
  expect(items[0]?.querySelector('[data-slot="text"][data-role="row"]')?.textContent).toBe('Skills to share')
  expect(host.querySelector('[data-part="inbox-heading"][data-slot="text"][data-role="subject"]')?.textContent).toBe('Inbox')
  expect(items[0]?.querySelector('time')?.textContent).toBe(new Date(0).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))
  await act(() => host.querySelector<HTMLButtonElement>('[title="Mark read"]')!.click())
  expect(onOpen).toHaveBeenCalledWith('offer')
  expect(host.textContent).toContain('· 1 new')
  expect(host.querySelector('button[aria-expanded="true"]')).not.toBeNull()
  await act(() => root.render(<InboxList messages={[]} />))
  expect(host.textContent).toContain('Nothing kept yet')
})

it('a toast takes the same message, by tone', () => {
  showToast({ tone: 'danger', title: 'Could not save', body: 'The disk is full.' })
  expect(toast.error).toHaveBeenCalledWith('Could not save', { description: 'The disk is full.' })
  showToast({ title: 'Backup saved', action: { label: 'Show', onSelect: () => {} } })
  expect(toast).toHaveBeenCalledWith('Backup saved', expect.objectContaining({ action: expect.objectContaining({ label: 'Show' }) }))
})

it('a message from an Agent leads with its face instead of the tone dot', async () => {
  await act(() => root.render(<ComposerNotice message={{ id: 'agent', title: 'Opus wants a decision.', mark: <span data-testid="face">O</span> }} />))
  expect(host.querySelector('[data-testid="face"]')).toBeTruthy()
  expect(host.querySelector('svg')).toBeNull()
  expect(host.querySelector('[data-testid="face"]')?.parentElement?.parentElement?.className).toContain('h-(--hd-line)')
  // It is a face, so it takes the shape chosen for faces; a tone's icon does not.
  expect(host.querySelector('[data-testid="face"]')?.parentElement?.getAttribute('data-shape')).toBe('face')
})

it('a tone leads with its icon in the plain tile, not a face', async () => {
  await act(() => root.render(<ComposerNotice message={{ id: 'plain', title: 'Reconnecting.', tone: 'warning' }} />))
  expect(host.querySelector('svg')?.parentElement?.hasAttribute('data-shape')).toBe(false)
})

it('work that takes a moment is one toast that turns into how it ended', () => {
  const work = Promise.resolve(4)
  showProgress(work, { working: 'Importing skills…', done: (count) => `Imported ${count} skills.`, failed: 'Could not import.' })
  expect(toast.promise).toHaveBeenCalledWith(work, expect.objectContaining({ loading: 'Importing skills…', error: 'Could not import.' }))
})

it('expands a kept message in place, with its count, detail and actions', async () => {
  const opened = vi.fn()
  const muted = vi.fn()
  await act(() => root.render(<InboxList messages={[{ id: 'config', title: 'Ignored two settings', body: 'Runs without them.', count: 3, at: 1, read: false, actions: [{ label: 'Open the file', onSelect: opened }, { label: "Don't show this again", onSelect: muted }] }]} onOpen={() => {}} now={1000} />))
  expect(host.textContent).toContain('×3')
  expect(host.textContent).not.toContain('Runs without them.')
  await act(() => button('Ignored two settings').click())
  expect(button('Ignored two settings').getAttribute('aria-expanded')).toBe('true')
  expect(host.textContent).toContain('Runs without them.')
  await act(() => button('Open the file').click())
  expect(opened).toHaveBeenCalledOnce()
  expect(button('Ignored two settings').getAttribute('aria-expanded')).toBe('true')
  await act(() => button("Don't show this again").click())
  expect(muted).toHaveBeenCalledOnce()
})


it('reveals a complete title when a title-only Inbox message expands', async () => {
  const title = 'A long runtime warning with guidance at its end that must remain readable after expansion'
  await act(() => root.render(<InboxList messages={[{ id: 'long', title, read: false }]} />))
  await act(() => button(title).click())
  expect(host.querySelector('[data-part="inbox-full-title"]')?.textContent).toBe(title)
})

it('an Undo deadline dismisses the toast even when its ordinary duration is paused', () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(1_000)
    toast.mockReturnValue('undo')
    showToast({ id: 'undo', title: 'Removed from HarnessDesk' }, { expiresAt: 9_000 })
    expect(toast).toHaveBeenLastCalledWith('Removed from HarnessDesk', { id: 'undo', duration: 8_000 })
    vi.advanceTimersByTime(8_000)
    expect(toast.dismiss).toHaveBeenCalledWith('undo')
  } finally { vi.useRealTimers() }
})

it('the bell offers notification actions through the wide menu and closes once', async () => {
  const opened = vi.fn()
  const readAll = vi.fn()
  const cleared = vi.fn()
  const followed = vi.fn()
  await act(async () => root.render(<InboxPanel messages={[{ id: 'decision', title: 'Storefront review needs a decision', body: 'The checkout is kept.', read: false, actions: [{ label: 'Open findings', onSelect: followed }] }]} onOpen={opened} onMarkAllRead={readAll} onClear={cleared} />))
  const click = async (match: (node: HTMLElement) => boolean) => {
    const node = [...document.querySelectorAll<HTMLElement>('button,[role^="menuitem"]')].find(match)
    expect(node).toBeTruthy()
    await act(async () => { node!.click() })
  }
  const bell = (node: HTMLElement) => node.getAttribute('title') === 'Inbox, 1 unread'
  const label = (words: string) => (node: HTMLElement) => node.querySelector('[data-menu-label]')?.textContent === words
  await click(bell)
  expect(document.querySelector('[data-popup-kind="wide-menu"]')).not.toBeNull()
  await click(label('Storefront review needs a decisionUnread'))
  expect(opened).toHaveBeenCalledTimes(1)
  expect(opened).toHaveBeenCalledWith('decision')
  await click(label('Storefront review needs a decisionUnread'))
  await click(label('Storefront review needs a decisionUnread'))
  expect(opened).toHaveBeenCalledTimes(1)
  await click(label('Open findings'))
  expect(followed).toHaveBeenCalledTimes(1)
  await click(bell)
  await click(label('Mark all read'))
  expect(readAll).toHaveBeenCalledTimes(1)
  await click(label('Clear the inbox'))
  expect(cleared).toHaveBeenCalledTimes(1)
})


it('the canonical Inbox menu retains a complete title when title-only guidance expands', async () => {
  const title = 'A background warning contains the whole instruction: check the configuration before the next run.'
  await act(async () => root.render(<InboxMenu close={() => {}} messages={[{ id: 'title-only', title }]} />))
  expect(host.querySelector('[data-part="inbox-full-title"]')).toBeNull()
  await act(async () => host.querySelector<HTMLElement>('[role="menuitem"]')!.click())
  expect(host.querySelector('[data-part="inbox-full-title"]')?.textContent).toBe(title)
  expect((host.textContent ?? '').split(title)).toHaveLength(2)
})

it('routes a completed Library write through success with its single action and no body', () => {
  const onSelect = vi.fn()
  showToast({ tone: 'success', title: 'Saved 3 skills', action: { label: 'View changes', onSelect } })
  expect(toast.success).toHaveBeenCalledWith('Saved 3 skills', { duration: ACTION_TOAST_MS, closeButton: true, action: { label: 'View changes', onClick: onSelect } })
})


it('offers a plain composer tail without applying the tinted child strip policy', () => {
 act(() => root.render(<ComposerTail variant="plain"><span>2 agents working · Sends after their turns</span></ComposerTail>))
 expect(host.querySelector('[data-slot="composer-tail"]')?.getAttribute('data-variant')).toBe('plain')
 expect(noticeCss).toContain(".tail[data-slot='composer-tail'][data-variant='default'] > *")
})

it('puts a floating composer tail on one card, and draws none for no lines', () => {
  act(() => root.render(<ComposerTail variant="floating"><span>Alpha: delivered</span></ComposerTail>))
  const tail = () => host.querySelector('[data-slot="composer-tail"]')!
  expect(tail().getAttribute('data-tail')).toBe('floating')
  expect(tail().textContent).toBe('Alpha: delivered')
  act(() => root.render(<ComposerTail variant="floating">{null}{false}</ComposerTail>))
  expect(tail().childNodes).toHaveLength(0)
  expect(noticeCss).toMatch(/\.tail\[data-tail='floating'\]:empty \{\s*display: none;/)
})

it('offers a primary and a secondary composer action in the canonical action group', async () => {
  const retry = vi.fn(), reset = vi.fn()
  await act(() => root.render(<ComposerNotice message={{ id: 'read-error', title: 'Chat control could not be read.', action: { label: 'Try again', onSelect: retry } }} secondaryAction={{ label: 'Reset chat control', onSelect: reset }} />))
  expect(Array.from(host.querySelectorAll('button')).map(button => button.textContent)).toEqual(['Try again', 'Reset chat control'])
  await act(() => button('Try again').click())
  await act(() => button('Reset chat control').click())
  expect(retry).toHaveBeenCalledOnce()
  expect(reset).toHaveBeenCalledOnce()
})

it('a failure toast can be closed at once and leaves by itself after about a minute', () => {
  toast.error.mockClear()
  showToast({ tone: 'danger', title: 'Could not save' }, { persist: true })
  expect(toast.error).toHaveBeenLastCalledWith('Could not save', { duration: FAILURE_TOAST_MS, closeButton: true })
  expect(FAILURE_TOAST_MS).toBe(60_000)
})

it('a result with Undo stays long enough to be reached, with a ×, unless it names its own deadline', () => {
  toast.mockClear()
  const undo = vi.fn()
  showToast({ tone: 'info', title: 'Archived "Greeting test".', action: { label: 'Undo', onSelect: undo } })
  expect(toast).toHaveBeenLastCalledWith('Archived "Greeting test".', { duration: ACTION_TOAST_MS, closeButton: true, action: { label: 'Undo', onClick: undo } })
  expect(ACTION_TOAST_MS).toBe(10_000)
  showToast({ tone: 'info', title: 'Done' })
  expect(toast).toHaveBeenLastCalledWith('Done', {})
})

it('a result can say where the thing went, as a link at the end of its body that closes the toast (round 19, G14)', () => {
  toast.mockClear()
  const open = vi.fn()
  showToast({ id: 'archived-1', tone: 'info', title: 'Archived "Greeting test".', body: 'It is in', action: { label: 'Undo', onSelect: () => {} }, place: { label: 'Settings › Archive', onSelect: open } })
  const options = toast.mock.lastCall![1] as { id: string; action: { label: string }; description: ReactNode }
  expect(options.id).toBe('archived-1')
  expect(options.action.label).toBe('Undo')
  act(() => root.render(<>{options.description}</>))
  expect(host.textContent).toBe('It is in Settings › Archive')
  const link = host.querySelector<HTMLButtonElement>('[data-slot="toast-place"]')!
  act(() => link.click())
  expect(open).toHaveBeenCalledOnce()
  expect(toast.dismiss).toHaveBeenCalledWith('archived-1')
})

it('keeps a sidebar card to its title and action in a short window, with its sentence on the title\'s hover (round 26)', () => {
  const css = noticeCss.replace(/\/\*[\s\S]*?\*\//g, '')
  const short = css.match(/@media \(max-height: 720px\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? ''
  // Never removed outright: a plain sentence is hidden from sight only, and anything else keeps one clamped line.
  expect(short).not.toMatch(/display:\s*none/)
  expect(short).toMatch(/\.cardBody\[data-plain\]\s*\{[^}]*clip-path:\s*inset\(50%\)/)
  expect(short).toMatch(/\.cardBody:not\(\[data-plain\]\)\s*\{[^}]*-webkit-line-clamp:\s*1/)
  act(() => root.render(<NoticeCard messages={[offer]} onDismiss={vi.fn()} />))
  expect(host.querySelector('[data-part="notice-title"]')?.getAttribute('title')).toBe(offer.body)
  const plain = host.querySelector('[data-slot="notice-description"]')!
  expect(plain.hasAttribute('data-plain')).toBe(true)
  expect(plain.textContent).toBe(offer.body)
  // A body with a part of its own has no hover to move to: it stays in the card, unmarked, and the title has no hover.
  act(() => root.render(<NoticeCard messages={[{ ...offer, body: <>Read <a href="#guide">the guide</a></> }]} onDismiss={vi.fn()} />))
  const rich = host.querySelector('[data-slot="notice-description"]')!
  expect(rich.hasAttribute('data-plain')).toBe(false)
  expect(rich.textContent).toBe('Read the guide')
  expect(host.querySelector('[data-part="notice-title"]')?.hasAttribute('title')).toBe(false)
})
