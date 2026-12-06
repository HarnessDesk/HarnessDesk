import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { InboxMenu } from './InboxMenu'

import noticeCss from './Notices.module.css?raw'

const { toast } = vi.hoisted(() => {
  const toast = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), promise: vi.fn(), dismiss: vi.fn() })
  return { toast }
})
vi.mock('../ui/toast', () => ({ toast }))

import { ComposerTail, ComposerNotice, InboxList, InboxPanel, NoticeCard, NoticeStrip, showProgress, showToast, type NoticeMessage } from './Notices'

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

it('gives one-line composer copy a control-height box and moves its lead only when copy wraps', () => {
  expect(noticeCss).toMatch(/\.composer\s*\{[^}]*align-items:\s*center/s)
  expect(noticeCss).toMatch(/\.composer \.line\s*\{[^}]*min-height:\s*var\(--hd-btn-h-sm\)/s)
  expect(noticeCss).toMatch(/\.composer \.lineText\s*\{[^}]*overflow-wrap:\s*anywhere/s)
  expect(noticeCss).toMatch(/\.lineText\s*\{[^}]*min-width:\s*0/s)
  expect(noticeCss).toMatch(/\.composer\[data-wrapped\] > \[data-slot='notice-lead'\]\s*\{[^}]*align-self:\s*flex-start/s)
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
  const line = ruleOf('.strip .line')
  expect(line).toMatch(/flex:\s*0 1 auto/)
  expect(line).toMatch(/overflow-wrap:\s*anywhere/)
  expect(line).not.toMatch(/white-space|text-overflow|overflow:/)
  expect(noticeCss).not.toMatch(/\.strip[^{]*\{[^}]*(text-overflow:\s*ellipsis|white-space:\s*nowrap)/s)
})

it('centres a wrapped strip’s tile and action on the copy and keeps its pager and dismiss at the top', () => {
  expect(ruleOf('.strip')).toMatch(/align-items:\s*center/)
  expect(ruleOf('.strip[data-wrapped] > .pager,\n.strip[data-wrapped] > .dismiss')).toMatch(/align-self:\s*flex-start/)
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

it('marks a strip wrapped only when its message takes more than one line', async () => {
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
  expect(bell?.textContent).toBe('Inbox, 2 need you')
  await act(async () => { host.querySelector<HTMLButtonElement>('button')!.click() })
  const menu = document.querySelector('[data-popup-kind="wide-menu"]')!
  expect(menu.textContent).toContain('Needs you · 2')
  expect(menu.textContent!.indexOf('build a game')).toBeLessThan(menu.textContent!.indexOf('Skills to share'))
  const row = [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find(node => node.textContent?.startsWith('build a game'))!
  await act(async () => { row.click() })
  expect(opened).toHaveBeenCalledTimes(1)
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
  expect(toast.success).toHaveBeenCalledWith('Saved 3 skills', { action: { label: 'View changes', onClick: onSelect } })
})


it('offers a plain composer tail without applying the tinted child strip policy', () => {
 act(() => root.render(<ComposerTail variant="plain"><span>2 agents working · Sends after their turns</span></ComposerTail>))
 expect(host.querySelector('[data-slot="composer-tail"]')?.getAttribute('data-variant')).toBe('plain')
 expect(noticeCss).toContain(".tail[data-slot='composer-tail']:not([data-variant='plain']) > *")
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
