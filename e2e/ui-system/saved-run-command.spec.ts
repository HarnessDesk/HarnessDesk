import { expect, test } from '@playwright/test'
for (const theme of ['light', 'dark']) {
  test(`a saved command runs and stops in the terminal in ${theme}`, async ({ page }) => {
    await page.goto(`/preview.html?frame-wall=conversation&frame-run-command=1&theme=${theme}`)
    await expect(page.getByRole('button', { name: 'Run', exact: true })).toBeVisible()
    await expect(page.locator('[data-terminal-id]')).toHaveCount(0)
    await page.getByRole('button', { name: 'Run', exact: true }).click()
    await expect(page.locator('[data-terminal-id="frame-pty"]')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Stop command', exact: true })).toBeVisible()
    await page.screenshot({ path: `output/saved-run-command/running-${theme}.png` })
    await page.getByRole('button', { name: 'Stop command', exact: true }).click()
    await expect(page.getByText('Finished.', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Run again', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Run again', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Stop command', exact: true })).toBeVisible()
  })
  test(`a project saves its one run command in ${theme}`, async ({ page }) => {
    await page.goto(`/preview.html?frame-wall=settings&frame-detail=project&frame-run-command=1&theme=${theme}`)
    const commands = page.locator('section[aria-label="Commands"]')
    await expect(commands.getByRole('textbox', { name: 'Run command', exact: true })).toHaveValue('pnpm dev')
    await commands.getByRole('textbox', { name: 'Run command', exact: true }).fill('npm run dev')
    await commands.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(commands.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
    await page.screenshot({ path: `output/saved-run-command/settings-${theme}.png` })
  })
}
