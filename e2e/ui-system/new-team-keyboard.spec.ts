import { expect, test } from '@playwright/test'

/*
 * A seat's panel is three open lists. Tab steps through them as it would
 * through three controls, and Escape gives focus back to the seat's button.
 * Tab from there must reach the next setting: it once jumped to the dialog's
 * close button instead, where an Enter closed the whole New Team (UX round
 * 12-15).
 */
test('Tab after a seat panel closes on Escape reaches the next setting, not the dialog’s close button', async ({ page }) => {
  await page.goto('/preview.html?race-entry=form&theme=light')
  const dialog = page.getByRole('dialog', { name: 'New Team', exact: true })
  await expect(dialog).toBeVisible()
  const configure = page.getByRole('button', { name: 'Configure Attempt B', exact: true })
  const panel = page.getByRole('group', { name: 'Attempt B configuration', exact: true })
  const picked = (field: string) => page.getByRole('group', { name: `${field} for Attempt B`, exact: true }).getByRole('menuitemradio', { checked: true })
  const instructions = panel.getByRole('combobox')
  const press = async (key: string, lands: typeof configure) => { await page.keyboard.press(key); await expect(lands).toBeFocused() }
  await configure.focus()
  await press('Enter', picked('Runtime'))
  await press('Tab', picked('Model'))
  await press('Tab', picked('Effort'))
  await press('Shift+Tab', picked('Model'))
  await press('Tab', picked('Effort'))
  await press('Tab', instructions)
  await press('Shift+Tab', picked('Effort'))
  await press('Escape', configure)
  await expect(panel).toHaveCount(0)
  const next = dialog.getByRole('button', { name: 'Details', exact: true })
  await press('Tab', next)
  // Off the end of the panel is the same next setting.
  await configure.focus()
  await press('Enter', picked('Runtime'))
  await press('Tab', picked('Model'))
  await press('Tab', picked('Effort'))
  await press('Tab', instructions)
  await press('Tab', next)
  await expect(panel).toHaveCount(0)
  await expect(dialog).toBeVisible()
})

/*
 * "How it runs" only draws what the rows above it set. Tab went through its
 * drawing, its link, two steps, three zoom buttons and the engine's link
 * before reaching anything below, and the second attempt's step was cut
 * short (UX round 12-15).
 */
test('Tab from the last seat passes over the plan drawing', async ({ page }) => {
  await page.goto('/preview.html?race-entry=form&theme=light')
  const dialog = page.getByRole('dialog', { name: 'New Team', exact: true })
  await expect(dialog.locator('[data-slot="flow-drawing"] [data-slot="flow-step"]').first()).toBeVisible()
  await page.getByRole('button', { name: 'Configure Attempt B', exact: true }).focus()
  const stops: string[] = []
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab')
    const stop = await page.evaluate(() => {
      const active = document.activeElement as HTMLElement
      return `${active.closest('[data-slot="flow-canvas"]') ? 'canvas:' : ''}${active.getAttribute('aria-label') ?? active.textContent?.trim().slice(0, 30)}`
    })
    stops.push(stop)
    if (stop === 'Start Team') break
  }
  expect(stops.filter(stop => stop.startsWith('canvas:'))).toEqual([])
  expect(stops).toContain('Start Team')
  expect(stops).toContain('Cancel')
  expect(stops.indexOf('Cancel')).toBeLessThan(stops.indexOf('Start Team'))
  // Every step of the drawing is whole: its words fit its card.
  const steps = dialog.locator('[data-slot="flow-drawing"] [data-slot="flow-step-surface"]')
  await expect(steps).toHaveCount(2)
  expect(await steps.evaluateAll(cards => cards.filter(card => card.scrollHeight > card.clientHeight + 1).map(card => card.textContent))).toEqual([])
})

/* A seat's Runtime menu opened 160px past the dialog's right edge (UX round 12-15). */
test('a seat’s panel opens inside the dialog, with all three lists in it', async ({ page }) => {
  await page.goto('/preview.html?race-entry=form&theme=light')
  const dialog = page.getByRole('dialog', { name: 'New Team', exact: true })
  await page.getByRole('button', { name: 'Configure Attempt B', exact: true }).click()
  const panel = page.locator('[data-slot="popover-popup"]').filter({ has: page.getByRole('group', { name: 'Attempt B configuration', exact: true }) })
  await expect(panel).toBeVisible()
  const frame = (await dialog.locator('[data-slot="modal-dialog-body"]').boundingBox())!
  const box = (await panel.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(frame.x)
  expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width)
  for (const field of ['Runtime', 'Model', 'Effort']) {
    const list = (await panel.getByRole('group', { name: `${field} for Attempt B`, exact: true }).boundingBox())!
    expect(list.x, field).toBeGreaterThanOrEqual(box.x)
    expect(list.x + list.width, field).toBeLessThanOrEqual(box.x + box.width)
    expect(list.y + list.height, field).toBeLessThanOrEqual(box.y + box.height)
  }
})

/* The task's label stayed under the dialog's head when Tab reached its box (UX round 12-15). */
test('Tab into the task brings its label into view with it', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 672 })
  await page.goto('/preview.html?race-entry=form&theme=light')
  const body = page.locator('[data-slot="modal-dialog-body"]')
  const label = page.locator('label', { hasText: 'What should both try?' })
  await expect(label).toBeVisible()
  // Scrolled just past the label, the box itself still showing.
  await body.evaluate((el, by) => { el.scrollTop = by }, await label.evaluate(node => node.getBoundingClientRect().height + 8))
  await page.getByRole('button', { name: 'Change', exact: true }).focus()
  await page.keyboard.press('Shift+Tab')
  await expect(page.getByLabel('What should both try?')).toBeFocused()
  const [labelBox, bodyBox] = [await label.boundingBox(), await body.boundingBox()]
  expect(labelBox!.y).toBeGreaterThanOrEqual(bodyBox!.y)
})

test('New Team tab order follows its footer from left to right', async ({ page }) => {
  await page.goto('/preview.html?race-entry=form&theme=light')
  const dialog = page.getByRole('dialog', { name: 'New Team' })
  const session = dialog.getByRole('button', { name: /^New session/ })
  const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true })
  const start = dialog.getByRole('button', { name: 'Start Team', exact: true })
  await expect(start).toBeEnabled()
  await session.focus()
  await page.keyboard.press('Tab')
  await expect(cancel).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(start).toBeFocused()
  expect((await cancel.boundingBox())!.x).toBeLessThan((await start.boundingBox())!.x)
})

test('the planned race is drawn whole, with no canvas controls', async ({ page }) => {
  for (const width of [1024, 1280]) {
    await page.setViewportSize({ width, height: 672 })
    await page.goto('/preview.html?race-entry=form&theme=dark')
    const drawing = page.locator('[data-slot="flow-drawing"]')
    await expect(drawing.locator('[data-step="referee"]')).toContainText('Planned decision')
    await expect(page.getByRole('dialog').locator('[data-slot="flow-canvas"]')).toHaveCount(0)
    const cut = await drawing.evaluate(node => {
      const frame = node.getBoundingClientRect()
      return [...node.querySelectorAll('[data-slot="flow-step"]')].filter(step => {
        const box = step.getBoundingClientRect()
        return box.left < frame.left - 1 || box.right > frame.right + 1 || box.top < frame.top - 1 || box.bottom > frame.bottom + 1
      }).map(step => step.getAttribute('data-step'))
    })
    expect(cut, `steps cut off at ${width}px`).toEqual([])
  }
})
