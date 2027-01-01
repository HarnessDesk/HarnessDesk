import { expect, test } from '@playwright/test'
import { FRAME } from '../../packages/ui/src/design/frame'
import { checkLead } from './frame-contract-leads-rules'
import type { LeadReading, LeadState } from './frame-contract-leads-snapshot'

/**
 * The B10 lead rules run in Node, over a reading. Each case breaks one fact
 * of a synthesised reading — shaped like the ones the browser takes — and
 * expects the rule to fail with its own message. No browser starts.
 */

const reference = 280
const barTitled: LeadReading = {
  destination: 'dashboard-overview', settings: false, returnToMain: null,
  leadButtons: ['Show sidebar', 'Back', 'Forward'], barWidth: 1440, workTools: 0, barTitles: 1, settingsHeadings: [], barHeight: null,
  content: null, title: { attached: true, width: 120, intrinsic: 120, x: reference + 20 }, placeX: reference,
}
const settings: LeadReading = {
  ...barTitled, destination: 'settings-general', settings: true, leadButtons: ['Show sidebar', 'Back'], barTitles: 0,
  settingsHeadings: ['General'], barHeight: FRAME.bar.height,
  content: { measure: 'settings', headings: 0, pageHeads: 1, headingX: 300, edge: 300, leadRight: 310 }, title: null, placeX: null,
}
/** Settings under a bar too narrow for a second head: the bar names it, after the window's controls. */
const narrowSettings: LeadReading = { ...settings, barWidth: FRAME.bar.narrow - 1, content: { ...settings.content!, headings: 1, pageHeads: 0, headingX: 324, edge: 24 } }
const canvas: LeadReading = { ...barTitled, destination: 'changes-review', barTitles: 0, content: { measure: 'wide', headings: 1, pageHeads: 0, headingX: 110, edge: 24, leadRight: 104 }, title: null, placeX: null }
/** The sidebar stands: nothing is in front of the name, which stands over the page's edge. */
const standing = (reading: LeadReading): LeadReading => ({ ...reading, leadButtons: [], title: null,
  content: reading.content && { ...reading.content, headingX: reading.content.headingX === null ? null : reading.content.edge, leadRight: null } })

/** A rule's failure as a person reads it: the matcher's colour codes highlight inside quoted values. */
const failure = (run: () => void): string | null => {
  try {
    run()
  } catch (error) {
    return (error as Error).message.replace(/\u001b\[[0-9;]*m/g, '')
  }
  return null
}

test('well-formed readings pass in every window state', () => {
  for (const state of ['wide', 'narrow'] as LeadState[]) {
    expect(checkLead(barTitled, reference, state)).toEqual({ destination: 'dashboard-overview', origin: reference, childX: reference + 20, titleWidth: 120 })
    expect(checkLead(settings, reference, state)).toBeNull()
    expect(checkLead(narrowSettings, reference, state)).toBeNull()
    expect(checkLead(canvas, reference, state)).toBeNull()
  }
  expect(checkLead(standing(barTitled), reference, 'standing')).toBeNull()
  expect(checkLead({ ...standing(settings) }, reference, 'standing')).toBeNull()
  expect(checkLead({ ...barTitled, barWidth: FRAME.bar.narrow - 1, leadButtons: ['Show sidebar'] }, reference, 'narrow')).not.toBeNull()
  expect(checkLead({ ...barTitled, returnToMain: { barButtons: 0, visible: true } }, reference, 'wide')).not.toBeNull()
})

const breaks: [string, () => unknown, RegExp][] = [
  ['an overlay bar with buttons of its own', () => checkLead({ ...barTitled, returnToMain: { barButtons: 2, visible: true } }, reference, 'wide'), /the overlay bar has no buttons but Return to main/],
  ['a hidden Return to main', () => checkLead({ ...barTitled, returnToMain: { barButtons: 0, visible: false } }, reference, 'wide'), /Return to main is visible/],
  ['a lead without history', () => checkLead({ ...barTitled, leadButtons: ['Show sidebar'] }, reference, 'wide'), /toHaveLength/],
  ['lead controls out of order', () => checkLead({ ...barTitled, leadButtons: ['Back', 'Show sidebar', 'Forward'] }, reference, 'narrow'), /toEqual/],
  ['Settings carrying history', () => checkLead({ ...settings, leadButtons: ['Show sidebar', 'Back', 'Forward'] }, reference, 'wide'), /toHaveLength/],
  ['a standing lead with controls', () => checkLead({ ...standing(barTitled), leadButtons: ['Show sidebar'] }, reference, 'standing'), /toHaveLength/],
  ['work tools on a non-work page', () => checkLead({ ...barTitled, workTools: 1 }, reference, 'wide'), /a non-work page has no work tools/],
  ['a narrow lead that still draws history', () => checkLead({ ...barTitled, barWidth: FRAME.bar.narrow - 1 }, reference, 'narrow'), /toHaveLength/],
  ['a lead that gives up history with room for it', () => checkLead({ ...barTitled, barWidth: FRAME.bar.narrow, leadButtons: ['Show sidebar'] }, reference, 'narrow'), /toHaveLength/],
  ['Settings with a work title in the bar', () => checkLead({ ...settings, barTitles: 1 }, reference, 'wide'), /Settings puts no work title in the bar/],
  ['Settings without a title', () => checkLead({ ...settings, settingsHeadings: [] }, reference, 'narrow'), /the Settings page has one title/],
  ['Settings with an empty title', () => checkLead(standing({ ...settings, settingsHeadings: [' '] }), reference, 'standing'), /toMatch/],
  ['Settings bar height', () => checkLead({ ...settings, barHeight: FRAME.bar.height + 4 }, reference, 'wide'), new RegExp(String(FRAME.bar.height))],
  ['a page with a work title beside its name', () => checkLead({ ...canvas, barTitles: 1 }, reference, 'wide'), /a page has no work title beside its name/],
  ['a wide page that draws a head of its own', () => checkLead({ ...canvas, content: { ...canvas.content!, pageHeads: 1 } }, reference, 'wide'), /the page draws no head beside the name in the bar/],
  ['a narrow window with a second head', () => checkLead({ ...narrowSettings, content: { ...narrowSettings.content!, pageHeads: 1 } }, reference, 'narrow'), /the page draws no head beside the name in the bar/],
  ['a centred page that does not name itself', () => checkLead({ ...settings, content: { ...settings.content!, pageHeads: 0, headingX: null } }, reference, 'wide'), /a centred page names itself once/],
  ['a centred page the bar names too', () => checkLead({ ...settings, content: { ...settings.content!, headings: 1 } }, reference, 'wide'), /the bar leaves the name to the page/],
  ['an unnamed canvas', () => checkLead({ ...canvas, content: { ...canvas.content!, headings: 0, headingX: null } }, reference, 'wide'), /the bar names the page once/],
  ['a page a narrow bar does not name', () => checkLead({ ...narrowSettings, content: { ...narrowSettings.content!, headings: 0, headingX: null } }, reference, 'narrow'), /the bar names the page once/],
  ['a name off the page edge', () => checkLead({ ...standing(settings), content: { ...standing(settings).content!, headingX: 330 } }, reference, 'standing'), /the name stands over the page's text edge/],
  ["a centred page's name off its edge beside the window's controls", () => checkLead({ ...settings, content: { ...settings.content!, headingX: 330 } }, reference, 'wide'), /the name stands over the page's text edge/],
  ["a name under the window's controls", () => checkLead({ ...canvas, content: { ...canvas.content!, headingX: 100 } }, reference, 'wide'), /the name follows the window's controls/],
  ['a bar with no title', () => checkLead({ ...barTitled, title: { attached: false, width: 0, intrinsic: 0, x: 0 } }, reference, 'wide'), /the bar carries a title/],
  ['a short title clipped', () => checkLead({ ...barTitled, title: { ...barTitled.title!, width: 100 } }, reference, 'narrow'), /title fits its intrinsic words or protects the long-title floor/],
  ['a long title under its floor', () => checkLead({ ...barTitled, title: { ...barTitled.title!, width: FRAME.bar.titleMin - 20, intrinsic: 500 } }, reference, 'wide'), /title fits its intrinsic words or protects the long-title floor/],
  ['a long title past its ceiling', () => checkLead({ ...barTitled, title: { ...barTitled.title!, width: FRAME.bar.titleMax + 20, intrinsic: 500 } }, reference, 'wide'), /title fits its intrinsic words or protects the long-title floor/],
  ['a place origin off the work origin', () => checkLead({ ...barTitled, placeX: reference + 2 }, reference, 'wide'), /dashboard-overview place origin/],
  ['a standing place origin off the work origin', () => checkLead({ ...standing(barTitled), placeX: reference - 2 }, reference, 'standing'), /dashboard-overview: origin 278, work 280/],
]

for (const [name, run, message] of breaks) test(`the lead rules catch ${name}`, () => {
  const said = failure(run)
  expect(said, 'the rule fails').not.toBeNull()
  expect(said).toMatch(message)
})
