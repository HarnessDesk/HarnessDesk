import { expect } from '@playwright/test'
import { FRAME } from '../../packages/ui/src/design/frame'
import { namesItself } from './bar-places'
import { LEAD_STATES, titleFits, type LeadReading, type LeadState } from './frame-contract-leads-snapshot'

/**
 * B10: a non-work page's name stands over its content column, in the bar or in a centred page's own head, and
 * the fixed lead follows the window's state — as pure functions over a lead reading
 * (`frame-contract-leads-snapshot.ts`). Each assertion and message is the one
 * the live check made; `lead-contract-rules.spec.ts` breaks each of them.
 */

/** An overlay steps aside first; the lead carries exactly the window's controls. */
export const checkLeadButtons = (reading: Pick<LeadReading, 'returnToMain' | 'leadButtons' | 'settings' | 'barWidth'>, away: boolean) => {
  if (reading.returnToMain) {
    expect(reading.returnToMain.barButtons, 'the overlay bar has no buttons but Return to main').toBe(0)
    expect(reading.returnToMain.visible, 'Return to main is visible').toBe(true)
  }
  // Settings carries its own way out; every other destination carries history while the sidebar is away: in the
  // lead, and in More under one width. The width alone decides, so it is the same on every page.
  const names = !away ? [] : reading.settings ? ['Show sidebar', 'Back'] : reading.barWidth < FRAME.bar.narrow ? ['Show sidebar'] : ['Show sidebar', 'Back', 'Forward']
  expect(reading.leadButtons).toHaveLength(names.length)
  expect(reading.leadButtons).toEqual(names)
}

/** The current Settings route is named once, and no work title stands in the bar. */
export const checkQuietSettings = (reading: LeadReading) => {
  expect(reading.barTitles, 'Settings puts no work title in the bar').toBe(0)
  expect(reading.settingsHeadings, 'the Settings page has one title').toHaveLength(1)
  expect(reading.settingsHeadings[0]).toMatch(/\S/)
  expect(reading.barHeight).toBe(FRAME.bar.height)
}

/** A page is named once, over its text edge: by a centred page itself, else by the bar, where the name follows the window's controls when they stand in front. */
export const checkContentTitle = (reading: LeadReading) => {
  const content = reading.content
  if (!content) return false
  expect(reading.barTitles, 'a page has no work title beside its name').toBe(0)
  const own = namesItself(content.measure, reading.barWidth)
  expect(content.pageHeads, own ? 'a centred page names itself once' : 'the page draws no head beside the name in the bar').toBe(own ? 1 : 0)
  expect(content.headings, own ? 'the bar leaves the name to the page' : 'the bar names the page once').toBe(own ? 0 : 1)
  if (own || content.leadRight === null) expect(content.headingX!, "the name stands over the page's text edge").toBeCloseTo(content.edge, 0)
  else expect(content.headingX!, "the name follows the window's controls").toBeGreaterThanOrEqual(content.leadRight)
  return true
}

/**
 * The whole B10 lead contract for one destination in one window state;
 * returns the bar title's place measurements when the bar carries the title.
 */
export const checkLead = (reading: LeadReading, referenceX: number, state: LeadState) => {
  const { away } = LEAD_STATES[state]
  checkLeadButtons(reading, away)
  if (away) expect(reading.workTools, 'a non-work page has no work tools').toBe(0)
  if (reading.settings) checkQuietSettings(reading)
  if (checkContentTitle(reading)) return null
  const origin = reading.placeX!
  if (state === 'standing') {
    expect(Math.abs(origin - referenceX), `${reading.destination}: origin ${origin}, work ${referenceX}`).toBeLessThanOrEqual(1)
    return null
  }
  const title = reading.title!
  expect(title.attached, 'the bar carries a title').toBe(true)
  expect(titleFits(title), 'title fits its intrinsic words or protects the long-title floor').toBe(true)
  // Bars slot 2 and the approved Agent/Settings drawing put the parent
  // before the child. Pin that entire place origin, and separately keep
  // the child's intrinsic title room; work title-x stays in B6.
  expect(Math.abs(origin - referenceX), `${reading.destination} place origin`).toBeLessThanOrEqual(1)
  return { destination: reading.destination, origin, childX: title.x, titleWidth: title.width }
}
