import { expect, test } from '@playwright/test'

for (const theme of ['light', 'dark'] as const) test(`a transcript local server opens in the Browser pane in ${theme}`, async ({ page }) => {
  await page.goto(`/preview.html?frame-wall=conversation&frame-local-server=1&theme=${theme}`)
  await page.getByRole('link', { name: 'Open local app' }).click()
  await expect(page.getByRole('textbox', { name: 'Address', exact: true })).toHaveValue('http://localhost:5733/')
  await expect(page.locator('[data-frame-region="right"]')).toBeVisible()
  expect(page.context().pages()).toHaveLength(1)
  await page.screenshot({ path: `output/local-server/browser-${theme}.png` })
})
