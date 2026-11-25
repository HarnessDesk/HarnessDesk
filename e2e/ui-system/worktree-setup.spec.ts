import { expect, test } from '@playwright/test'
for (const theme of ['light', 'dark']) {
  test(`the default new-worktree draft also offers setup in ${theme}`, async ({ page }) => {
    await page.goto(`/preview.html?frame-wall=draft&frame-worktree-setup=default&frame-setup-command=1&theme=${theme}`)
    await expect(page.locator('[data-terminal-id]')).toHaveCount(0)
    await page.getByRole('button', { name: 'Run setup', exact: true }).click()
    await expect(page.locator('[data-terminal-id="frame-pty"]')).toBeVisible()
  })
  test(`setup starts only on click before the first turn in ${theme}`, async ({ page }) => {
    await page.goto(`/preview.html?frame-wall=draft&frame-worktree-setup=1&frame-setup-command=1&theme=${theme}`)
    const run = page.getByRole('button', { name: 'Run setup', exact: true })
    await expect(run).toBeVisible()
    await expect(page.locator('[data-terminal-id]')).toHaveCount(0)
    await page.screenshot({ path: `output/worktree-setup/offer-${theme}.png` })
    await run.click()
    await expect(page.locator('[data-terminal-id="frame-pty"]')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Stop command', exact: true })).toBeVisible()
    await expect(page.getByText('Synthetic page fixture has no answer for workspace/open', { exact: true })).toHaveCount(0)
    await page.screenshot({ path: `output/worktree-setup/running-${theme}.png` })
    await page.getByRole('button', { name: 'Stop command', exact: true }).click()
    await expect(page.getByText('Finished.', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Run again', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Stop command', exact: true })).toBeVisible()
  })
  test(`missing setup opens the project editor in ${theme}`, async ({ page }) => {
    await page.goto(`/preview.html?frame-wall=draft&frame-worktree-setup=1&theme=${theme}`)
    await page.getByRole('button', { name: 'Save setup command', exact: true }).click()
    await expect(page.getByRole('textbox', { name: 'Setup command', exact: true })).toBeVisible()
    await expect(page.locator('[data-terminal-id]')).toHaveCount(0)
    await page.getByRole('textbox', { name: 'Setup command', exact: true }).fill('pnpm install --frozen-lockfile')
    await page.getByRole('button', { name: 'Save setup', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Save setup', exact: true })).toBeDisabled()
  })
}
