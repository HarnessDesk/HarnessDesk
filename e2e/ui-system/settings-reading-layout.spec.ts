import { expect, test } from '@playwright/test'
import { contrastRatio, openFrame } from './frame-contract-helpers'

for (const theme of ['light', 'dark'] as const) {
  test(`neutral switch tracks have at least 3:1 contrast in both states in ${theme}`, async ({ page }) => {
    await openFrame(page, 'frame-wall=settings&frame-section=notifications', theme)
    const toggle = page.getByRole('switch').first()
    await expect(toggle).toBeEnabled()
    const colors = () => toggle.evaluate(element => {
      const track = getComputedStyle(element).backgroundColor
      const ground = getComputedStyle(element.closest('[data-slot="rows"]')!).backgroundColor
      return { track, ground }
    })
    const first = await colors()
    await toggle.click()
    await toggle.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)))
    const second = await colors()
    const ratios = [contrastRatio(first.track, first.ground), contrastRatio(second.track, second.ground)]
    await test.info().attach('Track contrasts', { body: JSON.stringify(ratios), contentType: 'application/json' })
    expect(Math.min(...ratios)).toBeGreaterThanOrEqual(3)
    expect(contrastRatio(first.track, second.track)).toBeGreaterThanOrEqual(2)
  })
}

test('Appearance uses the existing selection ring on the current theme card', async ({ page }) => {
  await openFrame(page, 'frame-wall=settings&frame-section=appearance', 'dark')
  const themes = page.getByRole('radiogroup', { name: 'Theme', exact: true })
  const light = themes.getByRole('radio', { name: 'Light', exact: true })
  await expect(themes.getByRole('radio', { checked: true })).not.toHaveCSS('box-shadow', 'none')
  await expect(light).toHaveCSS('box-shadow', 'none')
  await light.click()
  await expect(light).toBeChecked()
  await expect(light).not.toHaveCSS('box-shadow', 'none')
  await expect(themes.getByRole('radio', { checked: false }).first()).toHaveCSS('box-shadow', 'none')
})

test('Model controls stand on their label’s line and descriptions balance when they wrap', async ({ page }) => {
  await openFrame(page, 'frame-wall=settings&frame-section=models', 'dark', 1040)
  const models = page.locator('[data-page-destination="settings"]:visible')
  const title = models.getByRole('heading', { name: /^Models ·/ })
  const head = title.locator('xpath=ancestor::*[@data-section-head][1]')
  const box = (await title.boundingBox())!
  for (const button of await head.getByRole('button').all()) {
    const action = (await button.boundingBox())!
    // Every section head's rule: the label keeps its step over the card, and its controls end where it does.
    expect(box.y + box.height).toBeCloseTo(action.y + action.height, 0)
  }
  await expect(models.locator('[data-slot="row-desc"]').first()).toHaveCSS('text-wrap-style', 'balance')
})

test('shortcut caps share height, type and a right edge', async ({ page }) => {
  await openFrame(page, 'frame-wall=settings&frame-section=shortcuts', 'dark')
  const caps = page.locator('[data-page-destination="settings"]:visible [data-slot="keycap"]')
  await expect(caps.first()).toBeVisible()
  const measures = await caps.evaluateAll(nodes => nodes.map(node => ({
    font: getComputedStyle(node).fontSize,
    height: node.getBoundingClientRect().height,
    right: node.getBoundingClientRect().right,
    trailing: !node.nextElementSibling,
  })))
  expect(new Set(measures.map(({ font, height }) => `${font}/${height}`)).size).toBe(1)
  const ends = measures.filter(cap => cap.trailing).map(cap => cap.right)
  expect(Math.max(...ends) - Math.min(...ends)).toBeLessThanOrEqual(1)
})

test('keyboard zoom leaves only the selected Settings row marked as selected', async ({ page }) => {
  await openFrame(page, 'frame-wall=settings&frame-section=appearance', 'light')
  const sidebar = page.locator('[data-left-settings]')
  const general = sidebar.getByRole('button', { name: 'General', exact: true })
  await general.hover()
  const pointer = (await general.boundingBox())!
  const point = { x: pointer.x + pointer.width / 2, y: pointer.y + pointer.height / 2 }
  for (const scale of [1.1, 1.25]) {
    await page.keyboard.press('Meta+=')
    await expect.poll(() => page.evaluate(() => Number(document.documentElement.style.zoom))).toBe(scale)
    const states = await sidebar.locator('[data-sidebar="menu-button"]').evaluateAll(async (rows, { x, y }) => {
      await Promise.all(rows.flatMap(row => row.getAnimations().map(animation => animation.finished.catch(() => {}))))
      const hit = document.elementFromPoint(x, y)?.closest('[data-sidebar="menu-button"]')
      return rows.map(row => ({
        label: row.textContent, selected: row.getAttribute('data-active') === 'true',
        hit: row === hit, hover: row.matches(':hover'), focus: row.matches(':focus-visible'),
        fill: getComputedStyle(row).backgroundColor,
      }))
    }, point)
    expect(states.filter(row => !row.selected && !row.hover && !row.focus)
      .every(row => row.fill === 'rgba(0, 0, 0, 0)')).toBe(true)
    expect(states.filter(row => row.selected).map(row => row.label?.trim())).toEqual(['Appearance'])
    await test.info().attach(`Sidebar after zoom to ${scale}`, { body: JSON.stringify(states), contentType: 'application/json' })
  }
  await page.mouse.move(1000, 850)
  await expect(general).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
})
