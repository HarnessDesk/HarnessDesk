import { expect, test } from '@playwright/test'

for (const { width, height } of [{ width: 1200, height: 850 }, { width: 760, height: 500 }]) {
  test(`Remove worktree keeps its heading and buttons in place at ${width} × ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await page.goto('/preview.html?dirty-check')
    await page.getByRole('combobox', { name: 'dialog', exact: true }).selectOption('remove')
    const dialog = page.getByRole('alertdialog', { name: 'Remove worktree' })
    const title = dialog.getByRole('heading', { name: 'Remove worktree' })
    const close = dialog.getByRole('button', { name: 'Close', exact: true })
    const keep = dialog.getByRole('button', { name: 'Keep', exact: true })
    await expect(dialog.getByText('Checking for unsaved work…')).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Remove worktree', exact: true })).toBeDisabled()
    await page.evaluate(() => document.fonts.ready)
    const tops = async () => Promise.all([title, close, keep].map(async item => (await item.boundingBox())!.y))
    const before = await tops()
    await page.evaluate(() => window.dispatchEvent(new Event('preview:worktree-checked')))
    await expect(dialog.getByText(/This would discard/)).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Discard changes and remove' })).toBeEnabled()
    for (const [index, top] of (await tops()).entries()) {
      expect(Math.abs(top - before[index]!)).toBeLessThanOrEqual(1)
    }
    await keep.click()
    await expect(dialog).toBeHidden()
  })
}
