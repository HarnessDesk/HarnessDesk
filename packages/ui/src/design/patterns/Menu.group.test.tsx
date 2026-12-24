import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Menu, MenuGroup, MenuItem, MenuSeparator, MenuToggle, Submenu } from './Menu'
import { SeatList, type SeatListRow } from './SeatList'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let container: HTMLDivElement
let root: Root
beforeEach(() => { container = document.createElement('div'); document.body.append(container); root = createRoot(container) })
afterEach(() => { act(() => root.unmount()); container.remove() })

const REASON = 'This Team is wrapped'
const row = (label: string) => [...document.querySelectorAll<HTMLElement>('[role^="menuitem"],[role="switch"]')]
  .find(one => one.querySelector('[data-menu-label]')?.textContent === label)!
const notes = () => [...document.querySelectorAll<HTMLElement>('[data-menu-note]')]

it('a refusing group says its reason once, and its rows are off with no line of their own', () => {
  act(() => root.render(<Menu close={() => {}}>
    <MenuItem label="Open pull request" onSelect={() => {}} />
    <MenuGroup refusal={REASON}>
      <MenuItem label="Rename" title="Rename this Team" onSelect={() => {}} />
      <MenuItem label="Stop run…" disabled="This Run is not running" onSelect={() => {}} />
      <MenuSeparator />
      <MenuToggle label="Hold messages" checked={false} onChange={() => {}} />
      <Submenu label="Move to">{null}</Submenu>
    </MenuGroup>
  </Menu>))
  expect(notes().map(note => note.textContent)).toEqual([REASON])
  const note = notes()[0]!
  for (const label of ['Rename', 'Stop run…', 'Hold messages', 'Move to']) {
    const one = row(label)
    expect(one.getAttribute('aria-disabled') ?? (one as HTMLButtonElement).disabled.toString(), label).toBe('true')
    expect(one.querySelector('[data-menu-hint]'), label).toBeNull()
    expect(one.hasAttribute('data-has-hint'), label).toBe(false)
    // The reason is still the row's: its hover, and its accessible description.
    expect(one.title, label).toBe(REASON)
    expect(one.getAttribute('aria-describedby'), label).toBe(note.id)
  }
  // A row the reason does not touch stays as it is.
  const open = row('Open pull request')
  expect(open.hasAttribute('data-disabled')).toBe(false)
  expect(open.hasAttribute('aria-describedby')).toBe(false)
})

it('a refused row in a group is still where the arrows stop, so a keyboard reaches its reason', () => {
  act(() => root.render(<Menu close={() => {}}>
    <MenuGroup refusal={REASON}>
      <MenuItem label="Rename" onSelect={() => {}} />
      <MenuItem label="Run again…" onSelect={() => {}} />
    </MenuGroup>
  </Menu>))
  const rename = row('Rename') as HTMLButtonElement
  expect(rename.getAttribute('aria-disabled')).toBe('true')
  expect(rename.disabled).toBe(false)
  act(() => rename.focus())
  expect(document.activeElement).toBe(rename)
  expect(document.getElementById(rename.getAttribute('aria-describedby')!)?.textContent).toBe(REASON)
})

it('a group with no refusal draws nothing, and its rows keep their own reasons', () => {
  act(() => root.render(<Menu close={() => {}}>
    <MenuGroup refusal={false}>
      <MenuItem label="Rename" onSelect={() => {}} />
      <MenuItem label="Stop run…" disabled="This Run is not running" onSelect={() => {}} />
    </MenuGroup>
  </Menu>))
  expect(notes()).toHaveLength(0)
  expect(document.querySelector('[data-menu-refused]')).toBeNull()
  expect(row('Rename').hasAttribute('data-disabled')).toBe(false)
  expect(row('Stop run…').querySelector('[data-menu-hint]')?.textContent).toBe('This Run is not running')
})

it('a group inside a refusing one adds no second note; the outer reason holds', () => {
  act(() => root.render(<Menu close={() => {}}>
    <MenuGroup refusal="Conversation not kept">
      <MenuItem label="Open conversation" onSelect={() => {}} />
      <MenuGroup refusal="This Seat is stopped">
        <MenuItem label="Message" onSelect={() => {}} />
      </MenuGroup>
    </MenuGroup>
  </Menu>))
  expect(notes().map(note => note.textContent)).toEqual(['Conversation not kept'])
  expect(row('Message').title).toBe('Conversation not kept')
  expect(row('Message').getAttribute('aria-describedby')).toBe(notes()[0]!.id)
})

const seat = (extra: Partial<SeatListRow>): SeatListRow => ({
  id: 'seat', name: 'Alpha', detail: 'Review model', state: 'Stopped', inbound: 'accept',
  open: () => {}, watch: () => {}, message: () => {}, setInbound: () => {}, stop: () => {}, remove: () => {}, ...extra,
})
const openSeatMenu = () => {
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="Actions for Alpha"]')!
  act(() => trigger.click())
}

it("a stopped Seat's menu says so once, under its conversation, and its other actions are dim", () => {
  const stopped = 'This Seat is stopped. Open its conversation to read the kept history.'
  act(() => root.render(<SeatList rows={[seat({ actionsRefusal: stopped, messageRefusal: 'Add this runtime first' })]} />))
  openSeatMenu()
  expect(notes().map(note => note.textContent)).toEqual([stopped])
  expect(row('Open conversation').hasAttribute('data-disabled')).toBe(false)
  for (const label of ['Watch beside', 'Message', 'Accept messages', 'Hold messages', 'Refuse messages', 'Stop this seat…', 'Remove from Team']) {
    expect(row(label).querySelector('[data-menu-hint]'), label).toBeNull()
    expect(row(label).title, label).toBe(stopped)
  }
  // The note sits between the conversation and the rows it refuses.
  const note = notes()[0]!
  expect(row('Open conversation').compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(note.compareDocumentPosition(row('Watch beside')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

it("a Seat whose conversation was not kept refuses every row once; an open Seat's own reason stays on its row", () => {
  act(() => root.render(<SeatList rows={[seat({ refusal: 'Conversation not kept' })]} />))
  openSeatMenu()
  expect(notes().map(note => note.textContent)).toEqual(['Conversation not kept'])
  expect(row('Open conversation').title).toBe('Conversation not kept')
  expect(row('Open conversation').getAttribute('aria-disabled')).toBe('true')
  act(() => root.render(<SeatList rows={[seat({ state: 'Idle', watchRefusal: 'No tile is free; unpin one first' })]} />))
  openSeatMenu()
  expect(notes()).toHaveLength(0)
  expect(row('Watch beside').querySelector('[data-menu-hint]')?.textContent).toBe('No tile is free; unpin one first')
  expect(row('Message').hasAttribute('data-disabled')).toBe(false)
})
