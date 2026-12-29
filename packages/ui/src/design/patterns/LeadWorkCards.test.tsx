import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, afterEach, expect, test } from 'vitest'

import { LeadAgentPicker, LeadAwayAsk, LeadJobList, LeadProof, type LeadProofRow } from '../index'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const host = document.createElement('div')
document.body.append(host)
const root = createRoot(host)

afterEach(async () => { await act(() => root.render(null)) })
afterAll(async () => { await act(() => root.unmount()); host.remove() })

const ROWS: readonly LeadProofRow[] = [
  { id: 'one', text: 'A coupon takes its amount off', look: 'shown', label: 'Tests passed' },
  { id: 'two', text: 'The words fit <b>the shop</b>', look: 'opinion', label: 'Beta: yes', open: true },
  { id: 'three', text: 'The field is easy to find', look: 'missing', label: 'Not shown', open: true, byLook: true },
]
const presses = () => [...host.querySelectorAll('button')]

test('without a callback every card only shows', async () => {
  await act(() => root.render(<>
    <LeadProof id="work" title="Add coupons" count="1 of 3 shown" rows={ROWS} />
    <LeadProof id="other" title="Tidy the page" />
    <LeadJobList jobs={[{ id: 'job', title: 'Send the receipt', mark: null, facts: ['mailer', '1 of 2 shown'], look: 'working' }]} />
    <LeadAgentPicker label="Dex" name="Alpha" model="Large" mark={null} agents={[{ id: 'alpha', name: 'Alpha', mark: null }]} />
    <LeadAwayAsk id="alpha" agent="Alpha" label="Dex" />
  </>))
  expect(presses()).toEqual([])
  expect(host.querySelector('[data-lead-proof="work"]')!.textContent).toContain('1 of 3 shown')
  expect(host.querySelector('[data-lead-proof="other"]')!.textContent).toContain('Not checked')
  expect(host.querySelector('[data-lead-job="job"]')!.textContent).toBe('Send the receiptmailer · 1 of 2 shown')
  expect(host.querySelector('[data-composer-track="agent"]')!.textContent).toBe('AlphaLarge')
})

test('asks while a line is open and can be settled here, and not when it only opens things', async () => {
  const asks = () => host.querySelector('[data-asks]') !== null
  await act(() => root.render(<LeadProof id="work" title="Add coupons" rows={ROWS} onChecked={() => {}} actions={<button>Open chat</button>} />))
  expect(asks()).toBe(true)
  expect(presses().filter(one => one.matches('[data-answer]')).map(one => one.textContent)).toEqual(['I checked it', 'I checked it'])
  await act(() => root.render(<LeadProof id="work" title="Add coupons" rows={ROWS} actions={<button>Open chat</button>} />))
  expect(asks()).toBe(false)
  await act(() => root.render(<LeadProof id="work" title="Add coupons" rows={ROWS.slice(0, 1)} onChecked={() => {}} actions={<button>Open chat</button>} />))
  expect(asks()).toBe(false)
})

test('words go in as text, and each press names its row', async () => {
  const said: string[] = []
  await act(() => root.render(<LeadProof id="work" title="Add coupons" rows={ROWS} onCheck={row => said.push(`check ${row}`)} onChecked={row => said.push(`checked ${row}`)} onNotNeeded={row => said.push(`not needed ${row}`)} />))
  expect(host.querySelector('b')).toBeNull()
  expect(host.textContent).toContain('The words fit <b>the shop</b>')
  // What only a person can see offers no check, and a row that is settled offers nothing.
  expect(presses().map(one => one.textContent)).toEqual(['Check it', 'I checked it', 'Not needed', 'I checked it', 'Not needed'])
  for (const one of presses()) await act(() => { one.click() })
  expect(said).toEqual(['check two', 'checked two', 'not needed two', 'checked three', 'not needed three'])
  await act(() => root.render(<LeadProof id="work" title="Add coupons" rows={ROWS} busy="two" onCheck={() => {}} onChecked={() => {}} />))
  expect(presses().every(one => one.disabled)).toBe(true)
})
