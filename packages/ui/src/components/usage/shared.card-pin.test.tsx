import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { runtimeId, type UsageLane, type UsageReport } from '@harnessdesk/protocol'

import { Card, Runway } from './shared'
import { HostTimeProvider } from '../../state/host-time-context'

/**
 * A pin picks which window a card leads with; it never changes the account's
 * standing, which the host decides for the phone without ever seeing the pin.
 * The window that decides — the first to run dry, or the lowest — is named
 * when it is not the headline, rather than pinning its "runs out" on it.
 */

const NOW = new Date('2026-08-22T12:00:00').getTime()
const HOUR = 3_600_000

const lane = (over: Partial<UsageLane> & Pick<UsageLane, 'id' | 'usedPercent'>): UsageLane => ({
  label: over.label ?? over.id,
  windowMinutes: 300,
  resetsAt: NOW + 4 * HOUR,
  ...over,
})

const report = (lanes: readonly UsageLane[]): UsageReport => ({
  runtime: runtimeId('claude'),
  account: 'jane.doe@acme.dev',
  plan: 'Max 20x',
  lanes,
  credits: null,
  spend: null,
  reached: null,
  source: { kind: 'runtime', label: 'from its own API' },
  fetchedAt: NOW,
  staleAfterMs: 5 * 60_000,
  error: null,
})

const textOf = (subject: UsageReport, pinLaneId: string): string => {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(
    <Card report={subject} info={null} preference={{ pinLaneId }} now={NOW} onRefresh={() => {}} onStopTracking={() => {}} />,
  )
  return host.textContent ?? ''
}

describe('Card with a pinned lane', () => {
  it('says Short when the binding Session runs out, and names it under a pinned Weekly', () => {
    const text = textOf(
      report([
        lane({ id: 'session', label: 'Session', usedPercent: 60 }),
        lane({ id: 'weekly', label: 'Weekly', usedPercent: 10, windowMinutes: 10_080, resetsAt: NOW + 24 * HOUR }),
      ]),
      'weekly',
    )
    expect(text).toContain('May run out early')
    expect(text).toMatch(/Session runs out ~/)
    expect(text).not.toMatch(/Weekly · Runs out/)
  })

  it('says Short for a fast-burning Weekly behind a healthy Session, whichever is pinned', () => {
    const lanes = [
      lane({ id: 'session', label: 'Session', usedPercent: 10 }),
      lane({ id: 'weekly', label: 'Weekly', usedPercent: 90, windowMinutes: 10_080, resetsAt: NOW + 24 * HOUR }),
    ]
    // Pinned, the Weekly is the headline and its own sentence says the time.
    const pinned = textOf(report(lanes), 'weekly')
    expect(pinned).toContain('May run out early')
    expect(pinned).toMatch(/Runs out ~/)
    // Not pinned, the Session leads and the sentence names the Weekly.
    const unpinned = textOf(report(lanes), 'session')
    expect(unpinned).toContain('May run out early')
    expect(unpinned).toMatch(/Weekly runs out ~/)
  })

  it('names a low window that is not the headline, even past the rows the card draws', () => {
    const text = textOf(
      report([
        lane({ id: 'session', label: 'Session', usedPercent: 10, resetsAt: NOW + 4.5 * HOUR }),
        lane({ id: 'a', label: 'A', usedPercent: 10, resetsAt: NOW + 4.5 * HOUR }),
        lane({ id: 'b', label: 'B', usedPercent: 10, resetsAt: NOW + 4.5 * HOUR }),
        lane({ id: 'c', label: 'C', usedPercent: 10, resetsAt: NOW + 4.5 * HOUR }),
        lane({ id: 'weekly', label: 'Weekly', usedPercent: 85, windowMinutes: 10_080, resetsAt: NOW + 160 * HOUR }),
      ]),
      'session',
    )
    expect(text).toContain('Low')
    expect(text).toContain('Weekly 15% left')
  })

  it('leads with the balance, not a healthy key window, when the source says the credits are what it hit', () => {
    const key = lane({ id: 'key', label: 'Key limit', usedPercent: 20 })
    const debt: UsageReport = { ...report([key]), credits: { remaining: -0.4, unit: 'USD' }, reached: 'credits' }
    const text = textOf(debt, '')
    expect(text).toContain('Overdrawn')
    expect(text).toContain('overdrawn')
    // The window is still a row, but its 80% is not the headline beside Overdrawn.
    expect(text).not.toMatch(/80%\s*left/)
  })
})

it('uses the row inset only for Settings usage cards', () => {
  const render = (inset?: 'row') => renderToStaticMarkup(
    <Card report={report([lane({ id: 'session', usedPercent: 10 })])} info={null} preference={{}} now={NOW}
      onRefresh={() => {}} onStopTracking={() => {}} contentInset={inset} />,
  )
  const settings = document.createElement('div'); settings.innerHTML = render('row')
  const dashboard = document.createElement('div'); dashboard.innerHTML = render()
  expect(settings.querySelector('[data-slot="card"]')?.getAttribute('style')).toContain('--card-content-inset:var(--hd-inset-row)')
  expect(dashboard.querySelector('[data-slot="card"]')?.getAttribute('style')).toContain('--card-content-inset:var(--hd-inset-card)')
  expect([...settings.querySelectorAll('[data-slot="card-content"]')].length).toBeGreaterThanOrEqual(2)
})


it('renders Host-time runway for a narrow interval and withholds it across a reset', () => {
  const reading = report([lane({ id: 'session', usedPercent: 60 })])
  const render = (interval: { lowerMs: number; upperMs: number } | null) => renderToStaticMarkup(
    <HostTimeProvider interval={interval}>
      <Runway reports={[reading]} now={NOW + 30 * 60_000} accountsByRuntime={{}} accountPrefs={{}} />
    </HostTimeProvider>,
  )
  const narrow = render({ lowerMs: NOW, upperMs: NOW + 1 })
  expect(narrow).toContain('Will it last')
  expect(narrow).toContain('burn-down')
  expect(render(null)).not.toContain('burn-down')
  expect(render({ lowerMs: NOW + 4 * HOUR - 1, upperMs: NOW + 4 * HOUR + 1 })).not.toContain('burn-down')
})
