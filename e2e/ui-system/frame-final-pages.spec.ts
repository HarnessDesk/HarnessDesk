import { expect, test } from '@playwright/test'
import { ownPageName, pageName } from './bar-places'

for (const theme of ['light', 'dark'] as const) {
  test(`final imported history shows its empty collection in ${theme}`, async ({ page }) => {
    await page.goto(`/preview.html?frame-wall=settings&frame-section=history&theme=${theme}`)
    await expect(page.getByText('Nothing imported yet', { exact: true })).toBeVisible()
    await expect(page.getByText('Import history from a runtime’s settings page.', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0)
  })
  test(`final preview dial retains each selected page in ${theme}`, async ({ page }) => {
    await page.goto(`/preview.html?capability-lists=stress&theme=${theme}`)
    const dial = page.getByRole('combobox', { name: 'settings page', exact: true })
    const frame = page.locator('[data-frame-id="settings-sheet"]')
    for (const [section, title, retained] of [['library', 'Customize', 'library'], ['plugins', 'Customize', 'plugins'], ['extensions', 'Extensions', 'extensions'], ['skills', 'Customize', 'library'], ['hooks', 'Hooks', 'hooks'], ['general', 'General', 'general']] as const) {
      await dial.selectOption(section)
      await expect(frame.locator('[data-topbar-title]')).toHaveCount(0)
      // The two wide pages are named in the bar, Settings' own pages on the page.
      await expect(pageName(frame)).toHaveText(title)
      await expect(ownPageName(frame)).toHaveCount(title === 'Customize' ? 0 : 1)
      await expect(dial).toHaveValue(retained)
    }
  })
}
