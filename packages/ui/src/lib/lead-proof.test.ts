import { expect, it } from 'vitest'
import type { LeadProofLine, LeadWorkBoard, LeadWorkCard, LeadWorkStage } from '@harnessdesk/protocol'
import { leadWorkGroup } from '@harnessdesk/protocol'
import { leadJobPlaces, leadProofPlaces, leadProofReading, leadProofWords, leadWorkAllShown, leadWorkShown } from './lead-proof'

const now = 'aaaa', at = 1
const line = (extra: Partial<LeadProofLine> = {}): LeadProofLine => ({ id: 'line-1', text: 'Coupons apply', need: 'check', ...extra })
const card = (n: number, stage: LeadWorkStage, extra: Partial<LeadWorkCard> = {}): LeadWorkCard => ({ id: `work-${n}`, title: `Job ${n}`, project: 'storefront', stage, group: leadWorkGroup(stage),
  links: { chats: [`alpha:chat-${n}`], teams: [], prs: [], issues: [] }, createdAt: n, updatedAt: n, ...extra })
const board = (...items: LeadWorkCard[]): LeadWorkBoard => ({ version: 1, more: 0, items })
const say = (id: string, text: string, refs?: { kind: 'work' | 'chat'; id: string }[], role = 'assistant') => ({ id, role, text, ...(refs ? { refs } : {}) })

it('a line says what shows it is done, and only the desk or the person can end it', () => {
  const read = (extra: Partial<LeadProofLine>, version: string | null = now) => { const { look, label, open } = leadProofReading(line(extra), version); return [look, label, open] }
  expect(read({ mark: { kind: 'check', passed: true, name: 'test', version: now, at } })).toEqual(['shown', 'Test passed', false])
  expect(read({ mark: { kind: 'check', passed: false, name: 'test', version: now, at } })).toEqual(['failed', 'Test failed', true])
  expect(read({ mark: { kind: 'check', passed: true, name: 'pnpm test', version: now, at } })).toEqual(['shown', 'pnpm test passed', false])
  expect(read({ need: 'files', mark: { kind: 'files', passed: false, others: ['src/tax.ts'], version: now, at } })).toEqual(['failed', 'Other files changed', true])
  // Another agent's word is an opinion under its name, never a tick: the person can settle the line after either.
  expect(read({ need: 'opinion', mark: { kind: 'opinion', yes: true, agent: 'Beta', version: now, at } })).toEqual(['opinion', 'Beta: yes', true])
  expect(read({ need: 'opinion', mark: { kind: 'opinion', yes: false, agent: 'Beta', version: now, at } })).toEqual(['against', 'Beta: no', true])
  expect(read({ mark: { kind: 'person', version: now, at } })).toEqual(['person', 'You checked it', false])
  expect(read({ mark: { kind: 'waived', at } })).toEqual(['waived', 'Not needed', false])
  expect(read({})).toEqual(['missing', 'Not shown', true])
  expect(read({ running: true })).toEqual(['running', 'Checking…', false])
  // The work changed after it was looked at: what was found then says nothing of now.
  expect(read({ mark: { kind: 'check', passed: true, name: 'test', version: 'old', at } })).toEqual(['missing', 'Changed since it was checked', true])
})

it('a try that showed nothing is said beside what was shown before it', () => {
  const detail = (extra: Partial<LeadProofLine>) => leadProofReading(line({ why: 'Nobody answered.', ...extra }), now).detail
  expect(detail({ need: 'opinion', mark: { kind: 'opinion', yes: true, agent: 'Beta', said: 'the steps are in order', version: now, at } })).toBe('the steps are in order · Tried again: Nobody answered.')
  expect(detail({ mark: { kind: 'check', passed: true, name: 'test', version: now, at } })).toBe('Tried again: Nobody answered.')
  expect(detail({ mark: { kind: 'check', passed: true, name: 'test', version: 'old', at } })).toBe('Tried again: Nobody answered.')
  expect(detail({})).toBe('Nobody answered.')
})

it('finished work always says how much of it is shown, and "Not checked" when nobody looked: never only "done"', () => {
  const passed = line({ mark: { kind: 'check', passed: true, name: 'test', version: now, at } })
  const some = { version: now, lines: [passed, line({ id: 'line-2' })] }, all = { version: now, lines: [passed] }
  expect(leadProofWords(some)).toBe('1 of 2 shown')
  expect(leadWorkShown(card(1, 'done', { proof: some }))).toBe('1 of 2 shown')
  expect(leadWorkShown(card(1, 'in-review'))).toBe('Not checked')
  expect(leadWorkShown(card(1, 'done'))).toBe('Not checked')
  // Work that is not finished, was dropped, or has a record of its own claims nothing.
  for (const stage of ['working', 'queued', 'blocked', 'stopped'] as const) expect(leadWorkShown(card(1, stage)), stage).toBeNull()
  expect(leadWorkShown(card(1, 'done', { outcome: 'dropped' }))).toBeNull()
  expect(leadWorkShown(card(1, 'done', { links: { chats: ['alpha:chat-1'], teams: ['team'], prs: [], issues: [] } }))).toBeNull()
  expect([leadWorkAllShown(card(1, 'done')), leadWorkAllShown(card(1, 'done', { proof: some })), leadWorkAllShown(card(1, 'done', { proof: all }))]).toEqual([false, false, true])
})

it('a finished job stands under the last reply that speaks of it, or at the end while none has', () => {
  const proof = { version: now, lines: [line()] }
  const done = card(1, 'in-review', { proof }), quiet = card(2, 'in-review'), busy = card(3, 'working', { proof }), closed = card(4, 'done', { proof, closedAt: 9 })
  const thread = [say('m1', 'All under way.', [{ kind: 'work', id: 'work-1' }]), say('m2', 'Job one is finished.', [{ kind: 'chat', id: 'alpha:chat-1' }]), say('m3', 'Job 1?', undefined, 'user')]
  const places = leadProofPlaces(board(done, quiet, busy, closed), thread)
  expect([...places.under].map(([id, cards]) => [id, cards.map(one => one.id)])).toEqual([['m2', ['work-1']]])
  expect(places.end.map(one => one.id), 'open and unspoken of, looked at or not; work closed at a time no reply here can be matched to is in the list only').toEqual(['work-2'])
})

it('proof stays in the conversation once the work is finished, under the reply that said so without naming it (#2968)', () => {
  const proof = { version: now, lines: [line({ mark: { kind: 'check' as const, passed: true, name: 'test', version: now, at } })] }
  const under = (items: LeadWorkBoard, thread: Parameters<typeof leadProofPlaces>[1]) => { const places = leadProofPlaces(items, thread); return { under: [...places.under].map(([id, cards]) => [id, cards.map(one => one.id)]), end: places.end.map(one => one.id) } }
  const thread = [{ ...say('m1', 'Both are running.'), at: 10 }, { ...say('m2', 'Both jobs are finished.'), at: 50 }]
  const jobs = (closed: boolean) => board(...[1, 2].map(n => card(n, closed ? 'done' : 'in-review', { proof, ...(closed ? { closedAt: 50 + n } : {}) })))
  expect(under(jobs(false), thread.slice(0, 1)), 'while it is checked').toEqual({ under: [], end: ['work-1', 'work-2'] })
  expect(under(jobs(true), thread), 'once it is finished').toEqual({ under: [['m2', ['work-1', 'work-2']]], end: [] })
  // Later talk does not take it along, and a reply that names the work still has it.
  expect(under(jobs(true), [...thread, { ...say('m3', 'Good morning.'), at: 90 }]).under).toEqual([['m2', ['work-1', 'work-2']]])
  expect(under(jobs(true), [...thread, { ...say('m3', 'About the first.', [{ kind: 'work', id: 'work-1' }]), at: 90 }]).under).toEqual([['m3', ['work-1']], ['m2', ['work-2']]])
  // It closed before every reply shown here: not pinned to one that has nothing to do with it.
  expect(under(jobs(true), [{ ...say('m9', 'Good morning.'), at: 90 }])).toEqual({ under: [], end: [] })
})

it('the jobs a reply handed out are listed under it in the order they were asked for, less the one whose card is there', () => {
  const thread = [say('m1', 'Three jobs.', [{ kind: 'work', id: 'work-1' }, { kind: 'work', id: 'work-2' }, { kind: 'work', id: 'work-3' }]), say('m2', 'Job 1 is finished.', [{ kind: 'work', id: 'work-1' }])]
  const items = board(card(3, 'needs-you'), card(1, 'in-review'), card(2, 'working'))
  const jobs = leadJobPlaces(items, thread, leadProofPlaces(items, thread).under)
  expect([...jobs].map(([id, cards]) => [id, cards.map(one => one.id)])).toEqual([['m1', ['work-1', 'work-2', 'work-3']]])
  const alone = [thread[1]!]
  expect([...leadJobPlaces(items, alone, leadProofPlaces(items, alone).under)], 'the card says it all').toEqual([])
  // A title in plain words is no link: it does not start a list.
  expect([...leadJobPlaces(items, [say('m1', 'Job 1 and Job 2 are next.')], new Map())]).toEqual([])
})
