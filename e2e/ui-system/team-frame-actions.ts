import { expectTitleRoom } from './title-contract'
import { expect, type Locator, type Page } from '@playwright/test'

/** Canonical Team slots, scoped to one synthetic fixture's shell. */
export const teamBar = (frame: Locator): Locator => frame.locator('[data-slot="top-bar"]:visible').first()

/** The same rail action is direct on a wide bar and in More on a crowded one. */
export const toggleTeamRail = async (frame: Locator): Promise<void> => {
  const bar = teamBar(frame)
  const direct = bar.getByRole('button', { name: 'Toggle rail', exact: true })
  if (await direct.isVisible()) await direct.click()
  else {
    await bar.getByRole('button', { name: 'More', exact: true }).click()
    const action = frame.page().getByRole('menuitemradio', { name: 'Toggle rail', exact: true })
    await expect(action).toHaveCount(1)
    await action.click()
    await expect(action).toBeHidden()
  }
}

/** Body controls sit behind the floating rail until the person puts it away. */
export const closeFloatingTeamRail = async (frame: Locator): Promise<void> => {
  const shell = await frame.getAttribute('data-slot') === 'fixed-shell'
    ? frame : frame.locator('[data-slot="fixed-shell"]:visible').first()
  if (await shell.count() && await shell.getAttribute('data-rail-floats') === 'true' && await shell.getAttribute('data-rail-open') === 'true') {
    await toggleTeamRail(frame)
    await expect(shell).toHaveAttribute('data-rail-open', 'false')
  }
}

/** Select the real destination without prescribing a content fixture's width. */
export const selectTeamDestination = async (frame: Locator, value: string): Promise<void> => {
  await closeFloatingTeamRail(frame)
  if (value === 'runs' || value === 'receipt') {
    await teamBar(frame).getByRole('button', { name: 'More', exact: true }).click()
    await frame.page().getByRole('menuitem', { name: value === 'runs' ? 'Run history' : 'Receipt', exact: true }).click()
    return
  }
  const primary = value === 'run' || value === 'work' ? 'overview' : value === 'findings' ? 'board' : value
  const tab = frame.locator(`[data-team-page="${primary}"]:visible`)
  await tab.click()
  await expect(tab).toHaveAttribute('aria-selected', 'true')
  if (value === 'board' || value === 'findings') {
    const findings = frame.locator('[data-slot="task-navigation"]').getByRole('button', { name: /^Findings(?:\s|$)/ })
    if (value === 'findings') await findings.click()
    await expect(findings).toHaveAttribute('aria-pressed', String(value === 'findings'))
  }
}

export const selectTeamPage = async (frame: Locator, value: string): Promise<void> => {
  const bar = teamBar(frame)
  await expectTitleRoom(bar.locator('[data-topbar-title]'))
  await selectTeamDestination(frame, value)
}

export const teamDetails = async (frame: Locator): Promise<Locator> => {
  const body = frame.locator('[data-frame-region="rail"] [data-slot="tool-body"]:visible').filter({has:frame.page().getByText('Seats',{exact:true})})
  const shell = await frame.getAttribute('data-slot') === 'fixed-shell'
    ? frame : frame.locator('[data-slot="fixed-shell"]:visible').first()
  if (await shell.getAttribute('data-rail-open') !== 'true') await toggleTeamRail(frame)
  await expect(body).toHaveCount(1)
  return body
}

/**
 * The Team Run card's head is where the Run's state is said; no row in the
 * facts beneath repeats it. Its value reads Running, Needs you, Done, Stopped
 * or No Run.
 */
export const teamRunState = (body: Locator): Locator => body.locator('section[aria-label="Run"]').first()
  .getByRole('button', { name: 'Run', exact: true }).locator('[data-slot="tool-section-value"]')

/** Assert the Run card says `state` in its head and that no State row says it again. */
export const expectTeamRunState = async (body: Locator, state: string): Promise<void> => {
  await expect(teamRunState(body)).toHaveText(state)
  await expect(body.locator('[aria-label="Team Run facts"] dt').filter({ hasText: /^State$/ })).toHaveCount(0)
}

export const teamSeats = async (frame: Locator): Promise<Locator> => {
  const body = await teamDetails(frame)
  const seats = body.locator('[data-slot="tool-section"]').filter({ has: frame.page().getByText('Seats', { exact: true }) })
  await expect(seats).toHaveCount(1)
  return seats
}

export const seatActions = async (frame: Locator, name: string): Promise<Locator> => {
  const seats = await teamSeats(frame)
  const actions = frame.page().getByRole('button', { name: `Actions for ${name}`, exact: true })
  // A row at rest shows its state; its menu button comes with the pointer or the keyboard.
  const row = seats.locator('[data-slot="list-row"]').filter({ has: actions })
  await row.hover()
  await row.getByRole('button', { name: `Actions for ${name}`, exact: true }).click()
  return frame.page().getByRole('menu').filter({ has: frame.page().getByRole('menuitem', { name: /^Open conversation(?:\s|$)/ }) })
}

/** A finding's row leads with its title; the literal id is the title's own hover text. */
export const findingRow = (scope: Locator | Page, id: string): Locator =>
  scope.getByRole('button').filter({ has: ('page' in scope ? scope.page() : scope).locator(`[data-slot="row-title"] [title="#${id}"]`) })

export const closeTeamDetails = async (frame: Locator): Promise<void> => {
  if (await frame.locator('[data-frame-region="rail"] [data-slot="tool-body"]:visible').count()) {
    await toggleTeamRail(frame)
    await expect(frame.locator('[data-frame-region="rail"] [data-slot="tool-body"]:visible')).toHaveCount(0)
  }
}
