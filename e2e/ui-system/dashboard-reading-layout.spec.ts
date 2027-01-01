import { expect, test, type Locator } from '@playwright/test'
import { contrastRatio, openFrame } from './frame-contract-helpers'
import { choosePage } from './page-choice'

const edge = async (locator: Locator) => {
  const box = (await locator.boundingBox())!
  return box.x + box.width
}

test('Dashboard reserves the scroll gutter and Plans aligns the filter with its table', async ({ page }) => {
  await openFrame(page, 'frame-wall=dashboard&frame-view=overview', 'light', 1240)
  const dashboard = page.locator('[data-page-destination="dashboard"]:visible')
  const bar = page.locator('[data-slot="top-bar"]:visible')
  const options = bar.locator('[data-bar-act]')
  const before = await edge(options)
  await expect(dashboard).toHaveCSS('scrollbar-gutter', 'stable')
  for (const name of ['Plans', 'Spend', 'Activity', 'Projects', 'Overview']) {
    await bar.getByRole('tab', { name, exact: true }).click()
    expect(await edge(options)).toBeCloseTo(before, 0)
    if (name === 'Activity') {
      await choosePage(dashboard, 'Show by', 'By hour')
      expect(await edge(options)).toBeCloseTo(before, 0)
    }
    if (name === 'Plans') {
      const filters = dashboard.getByRole('radiogroup', { name: 'Filter accounts by shape' })
      expect(await edge(filters)).toBeCloseTo(await edge(dashboard.locator('[data-slot="plans-table"]')), 0)
    }
  }
})

test('Dashboard tabs draw their whole focus ring at 125%', async ({ page }) => {
  // Wide enough at 125% for the bar to keep all five views.
  await openFrame(page, 'frame-wall=dashboard&frame-view=overview', 'light', 1500)
  await page.evaluate(() => { document.documentElement.style.zoom = '1.25' })
  const tabs = page.getByRole('tablist', { name: 'Dashboard views' })
  await page.keyboard.press('Tab')
  await tabs.getByRole('tab', { name: 'Overview', exact: true }).focus()
  await page.keyboard.press('ArrowRight')
  const focused = tabs.getByRole('tab', { name: 'Plans', exact: true })
  await expect(focused).toBeFocused()
  const { painted, fits } = await focused.evaluate(tab => {
    const style = getComputedStyle(tab)
    const reach = (parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset)) * 1.25
    const box = tab.getBoundingClientRect(), bar = tab.closest('[data-slot="top-bar"]')!.parentElement!.getBoundingClientRect()
    // The ring reaches past its strip into the bar: whatever clips the tab must leave the bar whole.
    let clip = tab.parentElement
    while (clip && getComputedStyle(clip).overflow === 'visible') clip = clip.parentElement
    const cut = clip?.getBoundingClientRect() ?? bar
    const top = Math.max(cut.top, bar.top), bottom = Math.min(cut.bottom, bar.bottom)
    return { painted: parseFloat(style.outlineWidth) > 0,
      fits: box.top - reach >= top - 0.5 && box.bottom + reach <= bottom + 0.5 }
  })
  expect(painted && fits).toBe(true)
})

test('Overview figures share an inset through selection and the token breakdown stays whole at 125%', async ({ page }) => {
  await openFrame(page, 'frame-wall=dashboard&frame-view=overview', 'light', 1280)
  await page.evaluate(() => { document.documentElement.style.zoom = '1.25' })
  const strip = page.locator('[aria-label="What it cost, in brief"] [data-slot="stat-row"]')
  const tokens = strip.getByRole('button', { name: /^Tokens/ })
  const insets = () => strip.locator(':scope > *').evaluateAll(tiles => tiles.map(tile => {
    const label = tile.querySelector('[data-slot="stat-label"]')!.getBoundingClientRect()
    const box = tile.getBoundingClientRect()
    return [label.x - box.x, label.y - box.y]
  }))
  await expect(tokens).toHaveAttribute('aria-pressed', 'true')
  const before = await insets()
  expect(before).toHaveLength(4)
  for (const inset of before) expect(inset).toEqual(before[0])
  await strip.getByRole('button', { name: /^Usage cost/ }).click()
  expect(await insets()).toEqual(before)
  await expect(tokens).toContainText(/%\s*cached/)
  const shares = tokens.locator('[data-slot="stat-caption-part"]')
  await expect(shares).toHaveCount(3)
  expect(await shares.evaluateAll(parts => parts.every(part => {
    const range = document.createRange()
    range.selectNodeContents(part)
    return range.getClientRects().length === 1 &&
      part.getBoundingClientRect().bottom < part.closest('button')!.getBoundingClientRect().bottom
  }))).toBe(true)
})

test('Activity and Projects keep readings aligned across their first lines', async ({ page }) => {
  await openFrame(page, 'frame-wall=dashboard&frame-view=activity', 'light', 1440)
  const facts = page.locator('[data-slot="stat-row"]').filter({ hasText: 'Busiest day' }).last()
  await expect(facts).toBeVisible()
  const firstLines = await facts.locator('[data-role="metric"]').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().y))
  expect(firstLines).toHaveLength(4)
  expect(Math.max(...firstLines) - Math.min(...firstLines)).toBeLessThanOrEqual(0.5)
  await expect(facts.getByText(/^Best: .*days?$/)).toBeVisible()

  await page.getByRole('tab', { name: 'Projects', exact: true }).click()
  const row = page.locator('[data-dashboard-table="projects"] tbody tr').first()
  await expect(row.getByRole('progressbar')).toBeVisible()
  const baselines = await row.getByRole('cell').evaluateAll(cells => cells
    .filter(cell => cell.getBoundingClientRect().width > 0)
    .map(cell => {
      const visibleName = cell.querySelector('[data-slot="middle-truncate"] [data-part="head"], [data-slot="middle-truncate"] [data-part="tail"]')
      const text = document.createTreeWalker(visibleName ?? cell, NodeFilter.SHOW_TEXT)
      let first = text.nextNode()
      while (first && !first.textContent?.trim()) first = text.nextNode()
      const marker = document.createElement('span')
      marker.style.cssText = 'display:inline-block;width:0;height:0'
      first!.parentNode!.insertBefore(marker, first)
      const baseline = marker.getBoundingClientRect().bottom
      marker.remove()
      return baseline
    }))
  expect(baselines.length).toBeGreaterThan(2)
  expect(Math.max(...baselines) - Math.min(...baselines)).toBeLessThanOrEqual(1)
})

for (const theme of ['light', 'dark'] as const) {
  test(`Activity levels remain distinct from an empty cell in ${theme}`, async ({ page }) => {
    await openFrame(page, 'frame-wall=dashboard&frame-view=activity', theme)
    const chart = page.locator('[data-slot="chart-frame"]').filter({ has: page.locator('[data-level="4"]') }).first()
    const legend = chart.locator('[data-role="meta"]:has(> [data-level="4"])').first()
    await expect(legend.locator('[data-level]')).toHaveCount(5)
    const fills = await legend.locator('[data-level]').evaluateAll(cells => cells.map(cell => getComputedStyle(cell).backgroundColor))
    const ratios = fills.slice(1).map((fill, index) => contrastRatio(fill, fills[index]!))
    await test.info().attach('Adjacent heat levels', { body: JSON.stringify(ratios), contentType: 'application/json' })
    expect(ratios[0]).toBeGreaterThanOrEqual(1.5)
    expect(Math.min(...ratios)).toBeGreaterThanOrEqual(1.25)
    for (let level = 0; level <= 4; level++) {
      const cells = chart.locator('[tabindex="0"]').locator(`[data-level="${level}"]`)
      if (await cells.count()) await expect(cells.first()).toHaveCSS('background-color', fills[level]!)
    }
  })
}
