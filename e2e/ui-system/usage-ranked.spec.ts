import { expect, test } from '@playwright/test'

test('the Spend model pivot keeps 8px dots in comfortable table leads', async ({ page }) => {
  await page.goto('/preview.html?view=spend')
  const dashboard = page.locator('[data-frame-id="dashboard-overview"] [data-page-destination="dashboard"]:visible')
  await dashboard.getByRole('combobox', { name: 'Group spend by' }).selectOption('model')
  const dots = dashboard.locator('[data-slot="table-cell-lead"] [data-slot="series-dot"]')
  await expect(dots.first()).toBeVisible()
  const sizes = await dots.evaluateAll(nodes => nodes.map(node => {
    const style = getComputedStyle(node)
    const dot = node.getBoundingClientRect(); const lead = node.closest('[data-slot="table-cell-lead"]')!.getBoundingClientRect()
    return { width: style.width, height: style.height, lead: lead.width, dx: Math.abs((dot.left + dot.right - lead.left - lead.right) / 2), dy: Math.abs((dot.top + dot.bottom - lead.top - lead.bottom) / 2) }
  }))
  for (const size of sizes) {
    expect(size.width).toBe('8px'); expect(size.height).toBe('8px')
    expect(size.lead).toBe(32)
    expect(size.dx).toBeLessThan(1); expect(size.dy).toBeLessThan(1)
  }
})

test('Spend keeps every ranked measure heading inside its column at 720px', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 900 })
  await page.goto('/preview.html?view=spend')
  const dashboard = page.locator('[data-frame-id="dashboard-overview"] [data-page-destination="dashboard"]:visible')
  await dashboard.getByRole('combobox', { name: 'Measure' }).selectOption('turns')
  const table = dashboard.locator('[data-dashboard-table="ranked"]')
  await expect(table.getByRole('columnheader', { name: 'Known turns share' })).toBeVisible()
  const widths = await table.locator('th').evaluateAll(headings =>
    headings.map(heading => ({ label: heading.textContent, width: heading.clientWidth, content: heading.scrollWidth })))
  for (const { label, width, content } of widths) expect(content, label ?? '').toBeLessThanOrEqual(width + 1)
})
