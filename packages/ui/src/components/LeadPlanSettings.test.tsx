import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { LeadSchedule } from '@harnessdesk/protocol'
import { LeadScheduleSettings } from './LeadPlanSettings'
import { leadContract, leadProjection } from '../preview/lead-fixture'
import { createLeadFixtureStore } from '../preview/frames-lead'
import { StoreProvider } from '../state/context'
import { LeadPlanSettingsSection } from './LeadPlanSettings'

const clean: (() => void)[] = []
afterEach(() => clean.splice(0).forEach(fn => fn()))
const mount = (node: React.ReactNode) => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  act(() => root.render(node))
  clean.push(() => { act(() => root.unmount()); box.remove() })
  return box
}
const button = (box: HTMLElement, label: string) => [...box.querySelectorAll('button')].find(one => one.textContent === label)!

const schedule: LeadSchedule = { version: 1, quiet: null, tasks: [{ id: 'task-1', title: 'Morning tidy', goal: 'Close stale branches', every: 'weekdays', at: '09:00', enabled: true, lastRunAt: null }] }
it('keeps Run once now disabled for a recorded step without treating it as a model reply', async () => {
  const store = createLeadFixtureStore('settings-runs'), base = leadProjection()
  const projection = { ...base, revision: 20, requestInFlight: false, thread: { ...base.thread, state: 'stopped' as const }, recordedStepInFlight: true }
  store.lead.changed({ method: 'lead/changed', params: projection })
  vi.spyOn(store.lead, 'readSchedule').mockResolvedValue(schedule)
  const box = document.createElement('div'), root = createRoot(box); document.body.append(box)
  try {
    await act(async () => root.render(<StoreProvider store={store}><LeadPlanSettingsSection label="Dex" focus="repeat:task-1" /></StoreProvider>))
    expect(button(box, 'Run once now').disabled).toBe(true)
    await act(async () => store.lead.changed({ method: 'lead/changed', params: { ...projection, revision: 21, recordedStepInFlight: false } }))
    expect(button(box, 'Run once now').disabled).toBe(false)
    await act(async () => store.lead.changed({ method: 'lead/changed', params: { ...base, revision: 22 } }))
    expect(button(box, 'Run once now').disabled).toBe(false)
  } finally { act(() => root.unmount()); box.remove() }
})
it('lists a task with when it runs, and removes it whole', () => {
  const save = vi.fn(), box = mount(<LeadScheduleSettings label="Dex" schedule={schedule} pending={false} save={save} />)
  expect(box.textContent).toContain('Morning tidy')
  expect(box.textContent).toContain('Weekdays · 09:00')
  act(() => button(box, 'Remove').click())
  expect(save).toHaveBeenCalledWith({ version: 1, quiet: null, tasks: [] })
})

it('shows approved repeat runs and uses person controls without rewriting their contract', () => {
  const control = vi.fn(), contract = { ...leadContract, repeat: { every: 'mondays' as const, at: '09:00' } }
  const repeating: LeadSchedule = { version: 1, quiet: null, tasks: [{ ...schedule.tasks[0]!, every: 'mondays', approved: { contract, contractDigest: contract.digest }, perRunCaps: contract.caps,
    runs: [{ slot: 1, at: 1, state: 'started', logicalGoalId: 'goal-one', outcome: 'accepted', usdMicros: 1200000, rounds: 2 }, { slot: 2, at: 2, state: 'skipped', reason: 'The last run waits for you.' }] }] }
  const box = mount(<LeadScheduleSettings label="Dex" schedule={repeating} pending={false} save={vi.fn()} control={control} canRunNow />)
  expect(box.textContent).toContain('Approved once')
  act(() => button(box, 'Runs').click())
  expect(box.textContent).toContain('Accepted')
  expect(box.textContent).toContain('· 2 rounds')
  expect(box.textContent).not.toContain('$1.20')
  expect(box.textContent).toContain('The last run waits for you.')
  expect(box.textContent).toContain('Next run:')
  expect(box.textContent).not.toContain('The Lead has work open.')
  act(() => button(box, 'Pause').click())
  expect(control).toHaveBeenCalledWith('task-1', 'pause')
  act(() => button(box, 'Run once now').click())
  expect(control).toHaveBeenCalledWith('task-1', 'run-now')
  act(() => button(box, 'Stop').click())
  expect(control).toHaveBeenCalledWith('task-1', 'stop')
})

it('resumes a paused repeat and disables an immediate run while the Lead is busy', () => {
  const control = vi.fn(), task = { ...schedule.tasks[0]!, paused: true, runs: [] }
  const box = mount(<LeadScheduleSettings label="Dex" schedule={{ ...schedule, tasks: [task] }} pending={false} save={vi.fn()} control={control} canRunNow={false} />)
  act(() => button(box, 'Runs').click())
  expect(button(box, 'Run once now').disabled).toBe(true)
  expect(button(box, 'Run once now').title).toBe('The Lead has work open.')
  expect(box.querySelector('[data-repeat-runs]')?.textContent).toContain('The Lead has work open.')
  expect(box.textContent).toContain('Runs are skipped until you resume.')
  act(() => button(box, 'Resume').click())
  expect(control).toHaveBeenCalledWith('task-1', 'resume')
})

it('uses short dates without seconds and adds a year only for runs outside the current year', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 9, 30, 12))
  try {
    const task = { ...schedule.tasks[0]!, every: 'mondays' as const, runs: [
      { slot: new Date(2026, 9, 26, 9).getTime(), at: 1, state: 'started' as const },
      { slot: new Date(2025, 9, 27, 9).getTime(), at: 2, state: 'started' as const }
    ] }
    const box = mount(<LeadScheduleSettings label="Dex" schedule={{ ...schedule, tasks: [task] }} pending={false} save={vi.fn()} control={vi.fn()} canRunNow />)
    act(() => button(box, 'Runs').click())
    expect(box.textContent).toContain('Next run: Mon, Nov 2, 9:00 AM')
    expect(box.textContent).toContain('Mon, Oct 26, 9:00 AM')
    expect(box.textContent).toContain('Mon, Oct 27, 2025, 9:00 AM')
    expect(box.textContent).not.toContain('2026')
    expect(box.textContent).not.toContain('9:00:00')
  } finally { vi.useRealTimers() }
})

it('refreshes an open Runs view when a skipped slot changes only the schedule', async () => {
  vi.useFakeTimers()
  const store = createLeadFixtureStore('settings-runs')
  let current = schedule
  vi.spyOn(store.lead, 'readSchedule').mockImplementation(async () => current)
  const box = document.createElement('div'), root = createRoot(box); document.body.append(box)
  try {
    await act(async () => root.render(<StoreProvider store={store}><LeadPlanSettingsSection label="Dex" focus="repeat:task-1" /></StoreProvider>))
    expect(box.textContent).toContain('No runs yet')
    current = { ...schedule, tasks: [{ ...schedule.tasks[0]!, runs: [{ slot: 1, at: 1, state: 'skipped', reason: 'The last run waits for you.' }] }] }
    await act(async () => vi.advanceTimersByTimeAsync(30000))
    expect(box.textContent).toContain('The last run waits for you.')
  } finally { act(() => root.unmount()); box.remove(); vi.useRealTimers() }
})

it('offers project seeds without acting, then persists an accept or a dismissal in the schedule', () => {
  const save = vi.fn(), empty: LeadSchedule = { version: 1, quiet: { from: '22:00', to: '07:00' }, tasks: [] }
  const projects = [{ path: '/workspace/widgets', name: 'Widgets' }, { path: '/workspace/docs', name: 'Docs' }]
  const box = mount(<LeadScheduleSettings label="Dex" schedule={empty} projects={projects} pending={false} save={save} />)
  expect(box.textContent).toContain('Check CI on Widgets')
  expect(save).not.toHaveBeenCalled()
  act(() => button(box, 'Accept').click())
  const accepted = save.mock.calls[0]![0]
  expect(accepted.tasks).toHaveLength(1)
  expect(accepted.tasks[0]).toMatchObject({ project: '/workspace/widgets', every: 'weekdays', at: '09:00', enabled: true, lastRunAt: null })
  expect(accepted.quiet).toEqual(empty.quiet)
  expect(accepted.seedChoices).toContain('ci:/workspace/widgets')
  act(() => button(box, 'Dismiss').click())
  expect(save.mock.calls[1]![0]).toMatchObject({ tasks: [], seedChoices: ['ci:/workspace/widgets'] })
  const reopened = mount(<LeadScheduleSettings label="Dex" schedule={accepted} projects={projects} pending={false} save={save} />)
  expect(reopened.querySelectorAll('[data-lead-seed]')).toHaveLength(1)
  expect(reopened.querySelector('[data-lead-seed]')?.textContent).toContain('Docs')
})

it('lists a reminder that has not fired beside the tasks, with its time, and Cancel hands its id over', () => {
  const cancel = vi.fn(), empty: LeadSchedule = { version: 1, quiet: null, tasks: [] }
  const reminders = [
    { id: 'remind-2', text: 'Send the changelog to the team', for: 'person' as const, dueAt: new Date(2026, 10, 12, 9).getTime(), createdAt: 1, state: 'set' as const },
    { id: 'remind-1', text: 'Already done', for: 'person' as const, dueAt: 1, createdAt: 1, state: 'fired' as const, firedAt: 1 }
  ]
  const box = mount(<LeadScheduleSettings label="Dex" schedule={empty} pending={false} save={vi.fn()} reminders={reminders} cancelReminder={cancel} />)
  expect([...box.querySelectorAll('[data-lead-reminder]')].map(row => row.getAttribute('data-lead-reminder'))).toEqual(['remind-2'])
  const row = box.querySelector('[data-lead-reminder="remind-2"]')!
  expect(row.textContent).toContain('Send the changelog to the team')
  expect(row.textContent).toContain('Once, ')
  expect(box.textContent).not.toContain('No scheduled tasks')
  act(() => [...row.querySelectorAll('button')].find(one => one.textContent === 'Cancel')!.click())
  expect(cancel).toHaveBeenCalledWith('remind-2')
})

it("marks the Lead's own check-back as such, beside the person's reminders", () => {
  const empty: LeadSchedule = { version: 1, quiet: null, tasks: [] }
  const reminders = [{ id: 'remind-3', text: 'Check on Fix the retry status list', for: 'lead' as const, item: 'work-2', dueAt: new Date(2026, 10, 12, 9).getTime(), createdAt: 1, state: 'set' as const }]
  const box = mount(<LeadScheduleSettings label="Dex" schedule={empty} pending={false} save={vi.fn()} reminders={reminders} cancelReminder={vi.fn()} />)
  const row = box.querySelector('[data-lead-reminder="remind-3"]')!
  expect(row.textContent).toContain('Check-back')
  expect(row.textContent).not.toContain('Reminder')
})

it('#2982: a check-back a stop holds says that it waits for the person here too', () => {
  const empty: LeadSchedule = { version: 1, quiet: null, tasks: [] }
  const reminders = [{ id: 'remind-3', text: 'Check on Fix the retry status list', for: 'lead' as const, item: 'work-2', dueAt: 1, createdAt: 1, state: 'set' as const, held: true as const }]
  const box = mount(<LeadScheduleSettings label="Dex" schedule={empty} pending={false} save={vi.fn()} reminders={reminders} cancelReminder={vi.fn()} />)
  const row = box.querySelector('[data-lead-reminder="remind-3"]')!
  expect(row.textContent).toContain('Waits for you')
  expect(row.textContent).not.toContain('Once, ')
})
