import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { markResetSinceRead, runtimeId, type UsageReport } from '@harnessdesk/protocol'
import { Card } from './shared'
import { NOT_REPORTING_TITLE } from '../../lib/usage'

const report: UsageReport = {
  runtime: runtimeId('alpha'), account: 'dev@example.com', plan: 'Pro',
  lanes: [{ id: 'weekly', label: 'Weekly', usedPercent: 25, windowMinutes: 10080, resetsAt: null }],
  credits: null, spend: null, reached: null, source: { kind: 'runtime', label: 'from the agent' },
  fetchedAt: 0, staleAfterMs: 60000, error: null,
}
const render = (input: UsageReport, onDetails?: () => void) => {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(<Card report={input} info={null} now={0} onRefresh={() => {}} onStopTracking={() => {}} onDetails={onDetails} />)
  return host
}
describe('plan card windows', () => {
  it('gives a no-quota Overview card the same surface and header slots as a metered card', () => {
    const overview = () => {}
    const metered = render(report, overview).querySelector('article')!
    const unmetered = render({ ...report, plan: null, lanes: [], notReporting: true }, overview).querySelector('article')!
    expect(unmetered.getAttribute('data-variant')).toBe(metered.getAttribute('data-variant'))
    expect(unmetered.querySelector('[data-slot="account-head"]')?.lastElementChild?.textContent).toBe('Not reporting')
    expect(unmetered.querySelector('[data-slot="account-foot"]')?.textContent).toContain('Details')
  })

  it('shows adapter plan presentation with its raw type in the title', () => {
    const host = render({ ...report, plan: 'self_serve_business_prolite', planLabel: 'Business Pro Lite' })
    expect(host.textContent).toContain('Business Pro Lite')
    expect(host.textContent).not.toContain('Self Serve')
    expect(host.querySelector('[title="self_serve_business_prolite"]')?.textContent).toContain('Business Pro Lite')
  })
  it('names the only window in the headline and draws its meter once', () => {
    const host = render(report)
    expect(host.textContent).toContain('left · Weekly')
    expect(host.textContent?.match(/Weekly/g)).toHaveLength(1)
    expect(host.querySelectorAll('[role="progressbar"]')).toHaveLength(1)
    expect(host.querySelectorAll('[data-slot="usage-meter-row"]')).toHaveLength(0)
  })
  it('shows no figure or fill from a read that never answered, under its Unknown chip: it reported, so it is not silent', () => {
    const host = render({ ...report, lanes: [{ ...report.lanes[0]!, usageKnown: false }], error: { message: 'HTTP 503' } as UsageReport['error'] })
    expect(host.textContent).toContain('Unknown')
    expect(host.textContent).not.toContain('Not reporting')
    expect(host.textContent).toContain('—')
    expect(host.textContent).not.toContain('75%')
    expect(host.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBeNull()
  })
  it('says Not reporting for the stand-in of a tracked agent nothing answered for', () => {
    const host = render({ ...report, account: null, plan: null, lanes: [], source: { kind: 'runtime', label: 'no source available' }, notReporting: true })
    expect(host.textContent).toContain('Not reporting')
    expect(host.textContent).not.toContain('Unknown')
  })
  it('says Not reporting once, in its chip, with one sentence that says why rather than repeating it', () => {
    const host = render({ ...report, account: null, plan: null, lanes: [], source: { kind: 'runtime', label: 'no source available' }, notReporting: true })
    expect(host.textContent?.match(/not reporting/gi)).toHaveLength(1)
    expect(host.querySelector('[data-slot="chip"]')?.textContent).toBe('Not reporting')
    // The word says itself on hover, as every other standing chip does (blind test round 20).
    expect(host.querySelector('[data-slot="chip"]')?.getAttribute('title')).toBe(NOT_REPORTING_TITLE)
    // No empty figure row: the dash and its word were the chip said again.
    expect(host.textContent).not.toContain('—')
    // "reports no plan usage" is false of an agent that usually reports and did not this time.
    expect(host.textContent).not.toContain('reports no plan usage')
    expect(host.textContent).toContain('Nothing came back when it was last asked.')
  })
  it('keeps the last good reading when a refresh fails: its figure, its standing marked stale, and that it failed (#2094)', () => {
    const host = render({ ...report, error: { message: 'HTTP 503' } as UsageReport['error'] })
    expect(host.textContent).toContain('75%')
    expect(host.textContent).not.toContain('Unknown')
    expect(host.querySelector('[data-slot="chip"][data-stale]')?.textContent).toContain('Ready')
    expect(host.textContent).toContain("Couldn't read usage: HTTP 503")
    expect(host.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('75')
  })
  it('draws no figure and says when it was read once the host marks a window as refilled since the reading', () => {
    const read = Date.UTC(2026, 11, 2, 12)
    const host = document.createElement('div')
    const marked: UsageReport = { ...report, fetchedAt: read, stale: 'reset',
      lanes: [{ ...report.lanes[0]!, usedPercent: 3, resetsAt: read + 6 * 86_400_000, usageKnown: false }] }
    host.innerHTML = renderToStaticMarkup(<Card report={marked} info={null} now={read + 7 * 86_400_000} onRefresh={() => {}} onStopTracking={() => {}} />)
    expect(host.textContent).not.toContain('97%')
    expect(host.textContent).not.toContain('Ready')
    expect([...host.querySelectorAll('[data-slot="chip"]')].map(chip => chip.textContent)).toContain('Not current')
    expect(host.textContent).toContain('Not read since Dec 2 — the window has reset since')
  })
  it('a short window that refilled since the reading loses only its own figure: the Weekly still in its window leads (review, 2026-12-09)', () => {
    const HOUR = 3_600_000
    const read = Date.UTC(2026, 11, 9, 12)
    const now = read + 3 * HOUR
    const marked = markResetSinceRead({ ...report, fetchedAt: read, reached: 'session', lanes: [
      { id: 'session', label: 'Session', usedPercent: 100, windowMinutes: 300, resetsAt: read + 2 * HOUR },
      { id: 'weekly', label: 'Weekly', usedPercent: 30, windowMinutes: 10080, resetsAt: read + 72 * HOUR },
    ] }, now)
    const host = document.createElement('div')
    host.innerHTML = renderToStaticMarkup(<Card report={marked} info={null} now={now} onRefresh={() => {}} onStopTracking={() => {}} />)
    expect(host.textContent).toContain('70%')
    expect(host.textContent).not.toContain('Not current')
    expect(host.textContent).not.toContain('Out')
    const rows = [...host.querySelectorAll('[data-slot="usage-meter-row"]')]
    expect(rows).toHaveLength(1)
    expect(rows[0]?.textContent).toContain('Session')
    expect(rows[0]?.textContent).toContain('Reset since it was read')
    expect(rows[0]?.textContent).not.toContain('0%')
  })
  it('lists the windows the headline does not already say', () => {
    const host = render({ ...report, lanes: [
      { id: 'session', label: 'Session', usedPercent: 10, windowMinutes: 300, resetsAt: null },
      ...report.lanes,
    ] })
    expect(host.querySelectorAll('[data-slot="usage-meter-row"]')).toHaveLength(1)
    expect(host.querySelectorAll('[role="progressbar"]')).toHaveLength(2)
  })
})
