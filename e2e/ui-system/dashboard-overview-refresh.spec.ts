import { expect, test } from '@playwright/test'

test('Overview plan cards keep their grid positions when refreshed readings change urgency', async ({ page }) => {
  await page.goto('/preview.html')
  await page.evaluate(async () => {
    const { mountDashboardD10 } = await import('/src/preview/dashboard-d10-fixture.tsx' as string)
    const container = document.createElement('div')
    container.id = 'root'
    document.body.replaceChildren(container)
    mountDashboardD10(container, { changeOnRefresh: true })
  })
  const dashboard = page.locator('[data-page-destination="dashboard"]:visible')
  const accounts = dashboard.getByRole('region', { name: 'What is left', exact: true })
  const north = accounts.getByRole('article').filter({ hasText: 'dev@example.com' })
  const south = accounts.getByRole('article').filter({ hasText: 'analyst@example.com' })
  const position = (card: typeof north) => card.evaluate(element => {
    const box = element.getBoundingClientRect()
    const grid = element.parentElement!.getBoundingClientRect()
    return [Math.round(box.x - grid.x), Math.round(box.y - grid.y)]
  })
  await expect(north.getByText('11%', { exact: true })).toBeVisible()
  await expect(south.getByText('89%', { exact: true })).toBeVisible()
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  const northBefore = await position(north)
  const southBefore = await position(south)
  expect(northBefore[0]).toBeLessThan(southBefore[0]!)

  await page.locator('[data-slot="top-bar"]:visible').getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(north.getByText('80%', { exact: true })).toBeVisible()
  await expect(south.getByText('5%', { exact: true })).toBeVisible()
  await expect.poll(() => position(north)).toEqual(northBefore)
  await expect.poll(() => position(south)).toEqual(southBefore)
})

test('a late warning arrives inside the page without moving the name or the views', async ({ page }) => {
  await page.goto('/preview.html')
  await page.evaluate(async () => {
    const { mountDashboardD10 } = await import('/src/preview/dashboard-d10-fixture.tsx' as string)
    const container = document.createElement('div')
    container.id = 'root'
    document.body.replaceChildren(container)
    mountDashboardD10(container, { lateWarning: true })
  })
  const dashboard = page.locator('[data-page-destination="dashboard"]:visible')
  const bar = page.locator('[data-slot="top-bar"]:visible')
  const title = bar.getByRole('heading', { name: 'Dashboard', exact: true })
  const tabs = bar.getByRole('tablist', { name: 'Dashboard views' })
  await expect(dashboard.getByText('89%', { exact: true }).first()).toBeVisible()
  const notice = page.locator('[data-slot="notice-strip"]').filter({ hasText: /will run out before it refills/ })
  await expect(notice).toHaveCount(0)
  await page.evaluate(() => document.fonts.ready)
  const positions = () => tabs.getByRole('tab').evaluateAll(nodes => nodes.map(tab => {
    const { x, y, width } = tab.getBoundingClientRect()
    return { x, y, width }
  }))
  const before = await positions()
  const titleTop = (await title.boundingBox())!.y
  await page.locator('[data-slot="top-bar"]:visible').getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(notice).toBeVisible()
  await expect(dashboard.locator('[data-slot="notice-strip"]')).toHaveCount(1)
  await expect(bar.getByLabel('Plans with little or no room')).toHaveText('1 low')
  expect(await positions()).toEqual(before)
  expect((await title.boundingBox())!.y).toBe(titleTop)
  const box = (await notice.boundingBox())!
  const tabBox = (await tabs.boundingBox())!
  expect(box.y).toBeGreaterThan(tabBox.y + tabBox.height)
  const opaque = await notice.evaluate(node => {
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')!
    context.fillStyle = getComputedStyle(node).backgroundColor
    context.fillRect(0, 0, 1, 1)
    return context.getImageData(0, 0, 1, 1).data[3]
  })
  expect(opaque).toBe(255)
  await dashboard.evaluate(node => { node.scrollTop = node.scrollHeight })
  await expect.poll(async () => (await notice.boundingBox())!.y).toBeLessThan(box.y)
})

test('a quota warning that leaves above the reader keeps the scrolled Spend chart in place', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 580 })
  await page.goto('/preview.html')
  await page.evaluate(async () => {
    const { mountDashboardD10 } = await import('/src/preview/dashboard-d10-fixture.tsx' as string)
    const container = document.createElement('div')
    container.id = 'root'
    document.body.replaceChildren(container)
    mountDashboardD10(container, { lateWarning: true })
  })
  const dashboard = page.locator('[data-page-destination="dashboard"]:visible')
  await page.locator('[data-slot="top-bar"]:visible').getByRole('button', { name: 'Refresh', exact: true }).click()
  const notice = dashboard.locator('[data-slot="notice-strip"]').filter({ hasText: /will run out before it refills/ })
  await expect(notice).toBeVisible()
  await page.locator('[data-slot="top-bar"]:visible').getByRole('tab', { name: 'Spend', exact: true }).click()
  const chart = dashboard.getByRole('heading', { name: 'Usage by day', exact: true })
  await expect(chart).toBeVisible()
  // The warning is the page's first block, so a reader who has scrolled past
  // it is reading what is under it when it goes.
  const dismiss = notice.getByRole('button', { name: 'Dismiss', exact: true })
  const height = await notice.evaluate(node => {
    const view = node.closest<HTMLElement>('[data-page-destination="dashboard"]')!
    view.scrollTop = node.getBoundingClientRect().bottom - view.getBoundingClientRect().top + 40
    return node.getBoundingClientRect().height
  })
  await expect.poll(() => dashboard.evaluate(node => node.scrollTop)).toBeGreaterThan(height)
  const top = (await chart.boundingBox())!.y
  const hasMenu = await dismiss.getAttribute('aria-haspopup') === 'menu'
  // Pressed without the pointer, which would scroll the warning back into view first.
  await dismiss.evaluate((button: HTMLElement) => button.click())
  if (hasMenu) await page.getByRole('menuitem', { name: 'Dismiss', exact: true }).evaluate((row: HTMLElement) => row.click())
  await expect(notice).toHaveCount(0)
  expect(Math.abs((await chart.boundingBox())!.y - top)).toBeLessThanOrEqual(1)
})
