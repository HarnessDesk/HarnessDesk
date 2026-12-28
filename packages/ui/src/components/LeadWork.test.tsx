import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it } from 'vitest'
import { LEAD_WORK_GROUP_LABELS, leadWorkOpenCount, leadWorkWaiting, type LeadInbox } from '@harnessdesk/protocol'
import { StoreProvider } from '../state/context'
import { createLeadFixtureStore } from '../preview/frames-lead'
import { leadWorkFixture } from '../preview/lead-fixture'
import { RailLeaveProvider } from '../panels/top-bar'
import { LeadDetails } from './LeadDetails'
import { leadWorkGroups } from './LeadWork'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const clean: (() => void)[] = []
afterEach(() => { clean.splice(0).forEach(fn => fn()) })
const mount = async (scene: 'work-ledger' | 'empty', leave?: () => void) => {
  const store = createLeadFixtureStore(scene), box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  const details = <StoreProvider store={store}><LeadDetails /></StoreProvider>
  await act(async () => root.render(leave ? <RailLeaveProvider value={leave}>{details}</RailLeaveProvider> : details))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  clean.push(() => { act(() => root.unmount()); box.remove() })
  return { box, store }
}
const groups = (box: HTMLElement) => [...box.querySelectorAll<HTMLElement>('[data-work-group]')].map(group => group.getAttribute('data-work-group'))
const items = (box: HTMLElement, group: string) => [...box.querySelectorAll(`[data-work-group="${group}"] [data-work-item]`)].map(row => row.getAttribute('data-work-item'))

it('groups the host board in the order the phone uses, Needs you first, and keeps a stage nobody set here', () => {
  expect(leadWorkGroups(leadWorkFixture).map(entry => entry.label)).toEqual([LEAD_WORK_GROUP_LABELS['needs-you'], 'Working', 'To check', 'Done'])
  expect(leadWorkGroups({ version: 1, more: 0, items: leadWorkFixture.items.filter(item => item.group !== 'needs-you') })[0]!.group).toBe('working')
})

it('draws the rail from the host board: a card per group, the wait on the line that earns it', async () => {
  const { box } = await mount('work-ledger')
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)) })
  const count = (label: string) => box.querySelector(`section[aria-label="${label}"] [data-slot="tool-section-value"]`)?.textContent
  expect(groups(box)).toEqual(['needs-you', 'working', 'in-review', 'reminders', 'done'])
  expect(items(box, 'needs-you')).toEqual(['work-4'])
  expect(items(box, 'working')).toEqual(['work-3', 'work-5'])
  // The item that waits on an approval, and the Team the desk says needs you that no item holds.
  expect(count('Needs you')).toBe('2')
  expect(box.querySelector('[data-work-item="work-4"]')!.textContent).toContain('An approval waits for you')
  expect(box.querySelector('[data-work-item="work-3"]')!.textContent).not.toContain('A chat is working')
  expect([count('Working'), count('To check'), count('Reminders'), count('Done')]).toEqual(['2', '1', '3', '2'])
  // Where work stands is a mark with a name; finished work nobody looked at says so, and earns no green tick.
  expect(box.querySelector('[data-work-item="work-4"] [role="img"]')!.getAttribute('aria-label')).toBe('Needs you')
  expect(box.querySelector('[data-work-group="in-review"] [data-work-item]')!.textContent).toContain('Not checked')
})

it('counts a Team once when the board links it by its room and the inbox names it by its goal (#2110)', async () => {
  const { box, store } = await mount('work-ledger')
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)) })
  // The same desk, with the open item holding the Team by the room its board is: game-room for the goal game-team.
  const board = { ...leadWorkFixture, items: leadWorkFixture.items.map(item => item.id === 'work-4' ? { ...item, links: { ...item.links, teams: ['game-room'] } } : item) }
  const request = store.transport.request.bind(store.transport)
  store.transport.request = (async (method: string, params: unknown) => method === 'lead/work/list' ? board : request(method as never, params as never)) as typeof store.transport.request
  await act(async () => { await store.lead.readWork() })
  expect([...box.querySelectorAll('[data-work-waiting]')].map(row => row.getAttribute('data-work-waiting'))).toEqual([])
  const inbox: LeadInbox = { version: 1, needsYou: 1, items: [{ id: 'team:game-team', kind: 'team', title: 'Build a small browser game', at: 1, needsYou: true, target: 'game-team' }] }
  expect(leadWorkOpenCount(board, leadWorkWaiting(board, inbox))).toBe(6)
  expect(box.querySelector('section[aria-label="Needs you"] [data-slot="tool-section-value"]')!.textContent).toBe('1')
})

it('lists under Needs you a Team the header counts that no item of the work holds, and opens it (#2110)', async () => {
  const { box, store } = await mount('work-ledger')
  // The desk's inbox is read a moment after the page settles, as the header reads it.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)) })
  const waiting = [...box.querySelectorAll('[data-work-group="needs-you"] [data-work-waiting]')].map(row => row.getAttribute('data-work-waiting'))
  expect(waiting).toEqual(['game-team'])
  // The group counts what the header counts: the item that waits, and the Team nobody filed as work.
  expect(box.querySelector('section[aria-label="Needs you"] [data-slot="tool-section-value"]')!.textContent).toBe('2')
  const opened: string[] = []
  store.openGoal = ((id: string) => { opened.push(id) }) as typeof store.openGoal
  await act(async () => { box.querySelector<HTMLButtonElement>('[data-work-waiting="game-team"] button[aria-label="Open Build a small browser game"]')!.click() })
  expect(opened).toEqual(['game-team'])
})

it('Done closes the item through the host and it moves to Done; nothing else on the desk is touched', async () => {
  const { box, store } = await mount('work-ledger')
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)) })
  const calls: string[] = []
  const request = store.transport.request.bind(store.transport)
  store.transport.request = (async (method: string, params: unknown) => { calls.push(method); return request(method as never, params as never) }) as typeof store.transport.request
  await act(async () => { box.querySelector<HTMLButtonElement>('[aria-label="Actions for Rename the status column"]')!.click() })
  const done = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.startsWith('Done'))!
  expect(document.body.textContent).toContain('Closing leaves its chats, Teams and pull requests as they are.')
  await act(async () => { done.click(); await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(calls.filter(method => method !== 'lead/inbox/read')).toEqual(['lead/work/close'])
  expect(items(box, 'needs-you')).toEqual([])
  expect(items(box, 'done')).toEqual(['work-4', 'work-6', 'work-1'])
  // Closing the item does not answer its chat: the chat still waits on the person, so Needs you names it on its own.
  expect([...box.querySelectorAll('[data-work-waiting]')].map(row => row.getAttribute('data-work-waiting'))).toEqual(['game-team', 'fixture:rename-column'])
})

it('a working item’s menu stops its chat with the same stop the chat sends, and an item the person stopped says so', async () => {
  const { box, store } = await mount('work-ledger')
  const calls: { method: string; params: unknown }[] = []
  const request = store.transport.request.bind(store.transport)
  store.transport.request = (async (method: string, params: unknown) => { calls.push({ method, params }); return request(method as never, params as never) }) as typeof store.transport.request
  // #2108: the person stopped it (from this menu or the phone), so the card says "You stopped it", never only "Stopped".
  expect(box.querySelector('[data-work-item="work-6"]')!.textContent).toContain('You stopped it')
  expect(box.querySelector('[data-work-item="work-1"]')!.textContent).not.toContain('stopped')
  await act(async () => { box.querySelector<HTMLButtonElement>('[aria-label="Actions for Rename the status column"]')!.click() })
  expect([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].some(item => item.textContent?.startsWith('Stop'))).toBe(false)
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  await act(async () => { box.querySelector<HTMLButtonElement>('[aria-label="Actions for Make the empty state keyboard accessible"]')!.click() })
  const stop = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.startsWith('Stop'))!
  expect(stop).toBeDefined()
  await act(async () => { stop.click(); await new Promise(resolve => setTimeout(resolve, 0)) })
  // The desk's inbox is read on its own clock; only the stop is this menu's doing.
  expect(calls.map(call => call.method).filter(method => method !== 'lead/inbox/read')).toEqual(['turn/interrupt'])
  expect(calls.find(call => call.method === 'turn/interrupt')!.params).toMatchObject({ runtime: 'fixture', sessionId: 'chat-3' })
})

it('a reminder whose message was never written says Missed, and one still being said does not claim it was', async () => {
  const { box, store } = await mount('work-ledger')
  const fired = leadWorkFixture.reminders!.find(entry => entry.id === 'remind-1')!
  const { delivery: _said, deliveredAt: _at, ...waking } = fired
  await act(async () => { store.lead.changed({ method: 'lead/work/changed', params: { ...leadWorkFixture, reminders: [
    { ...fired, delivery: 'missed', deliveredAt: fired.firedAt! + 60_000 }, { ...waking, id: 'remind-4' }] } }) })
  const missed = box.querySelector<HTMLElement>('[data-work-reminder="remind-1"]')!, pending = box.querySelector<HTMLElement>('[data-work-reminder="remind-4"]')!
  expect(missed.textContent).toContain('Missed ')
  expect(missed.textContent).not.toMatch(/Said|Fired/)
  expect(pending.textContent).toContain('not said yet')
  expect(pending.textContent).not.toContain('Said ')
})

it('a live board from the host replaces the card, and no tracked work draws no card', async () => {
  const { box, store } = await mount('empty')
  expect(box.querySelector('[data-slot="lead-work"]')).toBeNull()
  await act(async () => { store.lead.changed({ method: 'lead/work/changed', params: leadWorkFixture }) })
  expect(groups(box)).toEqual(['needs-you', 'working', 'in-review', 'reminders', 'done'])
})

const reminders = (box: HTMLElement) => [...box.querySelectorAll('[data-work-reminder]')].map(row => row.getAttribute('data-work-reminder'))

it('lists each reminder with when it is due or fired, and Cancel removes one through the host', async () => {
  const { box, store } = await mount('work-ledger')
  expect(reminders(box)).toEqual(['remind-2', 'remind-3', 'remind-1'])
  const set = box.querySelector<HTMLElement>('[data-work-reminder="remind-2"]')!, fired = box.querySelector<HTMLElement>('[data-work-reminder="remind-1"]')!
  const checkBack = box.querySelector<HTMLElement>('[data-work-reminder="remind-3"]')!
  expect(set.textContent).toContain('Send the changelog to the team')
  expect(set.textContent).toContain('Due ')
  expect(set.textContent).not.toContain('Fired')
  expect(set.textContent).not.toContain('Check-back')
  // The Lead's own check-back names the work by its title and says what kind it is, on the label's line.
  expect(checkBack.textContent).toContain('Check on Fix the retry status list')
  expect(checkBack.textContent).toContain('Check-back')
  expect(checkBack.textContent).not.toContain('work-2')
  // A person's reminder the Lead told them about says Said once, with its time, never Fired, and has nothing left to cancel.
  expect(fired.textContent?.match(/Said /g)).toHaveLength(1)
  expect(fired.textContent).not.toContain('Fired')
  expect(fired.querySelector('button[aria-label^="Cancel reminder"]')).toBeNull()
  const calls: { method: string; params: unknown }[] = []
  const request = store.transport.request.bind(store.transport)
  store.transport.request = (async (method: string, params: unknown) => { calls.push({ method, params }); return request(method as never, params as never) }) as typeof store.transport.request
  await act(async () => { set.querySelector<HTMLButtonElement>('button[aria-label^="Cancel reminder"]')!.click(); await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(calls).toEqual([{ method: 'lead/reminder/cancel', params: { id: 'remind-2' } }])
  expect(reminders(box)).toEqual(['remind-3', 'remind-1'])
})

it('#2144: a fired reminder has Clear, which takes it off the card through the host for good', async () => {
  const { box, store } = await mount('work-ledger')
  const fired = box.querySelector<HTMLElement>('[data-work-reminder="remind-1"]')!
  const set = box.querySelector<HTMLElement>('[data-work-reminder="remind-2"]')!
  expect(set.querySelector('button[aria-label^="Clear reminder"]'), 'a set one is cancelled, not cleared').toBeNull()
  const clear = fired.querySelector<HTMLButtonElement>('button[aria-label^="Clear reminder"]')!
  expect(clear.getAttribute('title')).toBe('Clear reminder')
  const calls: { method: string; params: unknown }[] = []
  const request = store.transport.request.bind(store.transport)
  store.transport.request = (async (method: string, params: unknown) => { calls.push({ method, params }); return request(method as never, params as never) }) as typeof store.transport.request
  await act(async () => { clear.click(); await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(calls).toEqual([{ method: 'lead/reminder/clear', params: { id: 'remind-1' } }])
  expect(reminders(box)).toEqual(['remind-2', 'remind-3'])
})

it('a reminder alone draws the card, so a reminder is never set where the person cannot see it', async () => {
  const { box, store } = await mount('empty')
  await act(async () => { store.lead.changed({ method: 'lead/work/changed', params: { version: 1, items: [], more: 0, reminders: [leadWorkFixture.reminders![0]!] } }) })
  expect(box.querySelector('[data-slot="lead-work"]')).not.toBeNull()
  expect(reminders(box)).toEqual(['remind-2'])
})

it('a Work row opens its Team or chat from the row itself, and its menu stays its own (#2175)', async () => {
  const opened: string[] = []
  const { box, store } = await mount('work-ledger', () => { opened.push('rail away') })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)) })
  store.openGoal = ((id: string) => { opened.push(`goal:${id}`) }) as typeof store.openGoal
  store.openTeamRoom = ((id: string) => { opened.push(`team:${id}`) }) as typeof store.openTeamRoom
  store.openSession = (async (session: string, options?: { runtime?: string }) => { opened.push(`chat:${options?.runtime}:${session}`); return true }) as unknown as typeof store.openSession
  const title = (selector: string) => box.querySelector<HTMLElement>(`${selector} [data-slot="list-row-title"]`)!
  // The Team the desk says needs the person, from its name rather than only the small icon at its end.
  await act(async () => { title('[data-work-waiting="game-team"]').click() })
  // An item opens what it stands for: its Team when it has one, else its latest chat.
  await act(async () => { title('[data-work-item="work-4"]').click() })
  await act(async () => { title('[data-work-item="work-3"]').click() })
  // Each one takes the person there, so the shell is told to put a floating rail away after it.
  expect(opened).toEqual(['goal:game-team', 'rail away', 'chat:fixture:rename-column', 'rail away', 'team:demo-team', 'rail away'])
  // A row that opens something is drawn as something to press.
  expect(box.querySelector('[data-work-item="work-4"]')!.className).toContain('cursor-pointer')
  expect(box.querySelector('[data-work-waiting="game-team"]')!.className).toContain('cursor-pointer')
  // The actions button and its menu answer for themselves: pressing them opens nothing behind them.
  opened.length = 0
  await act(async () => { box.querySelector<HTMLButtonElement>('[aria-label="Actions for Rename the status column"]')!.click() })
  expect(opened).toEqual([])
  const done = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.startsWith('Done'))!
  const request = store.transport.request.bind(store.transport)
  store.transport.request = (async (method: string, params: unknown) => method === 'lead/work/close' ? leadWorkFixture : request(method as never, params as never)) as typeof store.transport.request
  await act(async () => { done.click(); await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(opened).toEqual([])
})

it('#2982: a check-back a stop holds says that it waits for the person, not a time that has passed', async () => {
  const { box, store } = await mount('work-ledger')
  await act(async () => { store.lead.changed({ method: 'lead/work/changed', params: { ...leadWorkFixture, reminders: leadWorkFixture.reminders!.map(entry => entry.id === 'remind-3' ? { ...entry, held: true as const } : entry) } }) })
  const row = box.querySelector<HTMLElement>('[data-work-reminder="remind-3"]')!
  expect(row.textContent).toContain('Waits for you')
  expect(row.textContent).not.toContain('Due ')
  const why = [...row.querySelectorAll('[title]')].map(node => node.getAttribute('title')).find(title => /stopped/.test(title ?? ''))
  expect(why).toBe('Dex was stopped, so this check-back waits until you write')
  expect(row.innerHTML).not.toContain('quiet hours')
  expect(box.querySelector('[data-work-reminder="remind-2"]')!.textContent).toContain('Due ')
})
