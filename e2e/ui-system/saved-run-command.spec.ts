import { expect, test, type Locator } from '@playwright/test'

const box = (control: Locator) => control.evaluate(element => {
  const { left, right, top, height } = element.getBoundingClientRect()
  return { left, right, center: top + height / 2 }
})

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
    const run = commands.getByRole('textbox', { name: 'Run command', exact: true })
    const setup = commands.getByRole('textbox', { name: 'Setup command', exact: true })
    const save = commands.getByRole('button', { name: 'Save', exact: true })
    const saveSetup = commands.getByRole('button', { name: 'Save setup', exact: true })
    await expect(run).toHaveValue('pnpm dev')
    await expect(setup).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    const [runBox, setupBox, saveBox, saveSetupBox, startBox] = await Promise.all([
      box(run), box(setup), box(save), box(saveSetup), box(commands.getByRole('button', { name: 'Run', exact: true })),
    ])
    expect(Math.abs(runBox.left - setupBox.left)).toBeLessThanOrEqual(0.5)
    expect(Math.abs(runBox.right - setupBox.right)).toBeLessThanOrEqual(0.5)
    expect(Math.abs(saveBox.left - saveSetupBox.left)).toBeLessThanOrEqual(0.5)
    expect(Math.abs(runBox.center - saveBox.center)).toBeLessThanOrEqual(0.5)
    expect(Math.abs(runBox.center - startBox.center)).toBeLessThanOrEqual(0.5)
    expect(Math.abs(setupBox.center - saveSetupBox.center)).toBeLessThanOrEqual(0.5)
    await run.fill('npm run dev')
    await save.click()
    await expect(save).toBeDisabled()
    await page.screenshot({ path: `output/saved-run-command/settings-${theme}.png` })
  })
}
