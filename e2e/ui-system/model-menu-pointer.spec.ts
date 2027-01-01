import { expect, test, type Page } from '@playwright/test'
import { openBox } from './composer-box'

/*
  A model is taken by clicking it — in the "More models" flyout and in the
  search results alike.

  A usability sitting reported that clicks in both places chose nothing and
  only the keyboard worked. These drive a real pointer (move, press, release,
  the way a hand and the sitting's driver both do) rather than a synthetic
  element click, so a menu that swallowed the press or closed on the way
  to the row would fail here.
*/

const control = (page: Page) => page.locator('[data-preview="composer"] button[title$="odel and reasoning"]').first()

async function openMenu(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/preview.html?composer')
  await control(page).scrollIntoViewIfNeeded()
  await openBox(page.locator('[data-preview="composer"]'))
  await control(page).click()
  await expect(page.getByRole('menuitem', { name: /^More models/ })).toBeVisible()
}

async function pressOn(page: Page, box: { x: number; y: number; width: number; height: number }) {
  await page.mouse.move(box.x + 40, box.y + box.height / 2, { steps: 6 })
  await page.mouse.down()
  await page.mouse.up()
}

test('a model in the More models flyout is taken by clicking it', async ({ page }) => {
  await openMenu(page)
  const more = (await page.getByRole('menuitem', { name: /^More models/ }).boundingBox())!
  await page.mouse.move(more.x + more.width - 40, more.y + more.height / 2, { steps: 4 })
  const pick = page.locator('[data-slot="dropdown-menu-sub-content"]').getByRole('menuitemradio', { name: /^GPT-5\.6-Terra/ }).first()
  await expect(pick).toBeVisible()
  // Sideways out of the row at its own height, into the flyout, then to the model.
  const flyout = (await page.locator('[data-slot="dropdown-menu-sub-content"]').boundingBox())!
  await page.mouse.move(Math.min(Math.max(more.x + more.width - 40, flyout.x + 24), flyout.x + flyout.width - 24), more.y + more.height / 2, { steps: 8 })
  await pressOn(page, (await pick.boundingBox())!)
  await expect(page.getByRole('menuitem', { name: /^More models/ })).toBeHidden()
  await expect.poll(() => control(page).textContent()).toContain('GPT-5.6-Terra')
})

test('a model in the search results is taken by clicking it', async ({ page }) => {
  await openMenu(page)
  await page.keyboard.type('5.6-luna')
  const pick = page.getByRole('menuitemradio', { name: /^GPT-5\.6-Luna/ }).first()
  await expect(pick).toBeVisible()
  await pressOn(page, (await pick.boundingBox())!)
  await expect(pick).toBeHidden()
  await expect.poll(() => control(page).textContent()).toContain('GPT-5.6-Luna')
})
