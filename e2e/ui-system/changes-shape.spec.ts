import { expect, test } from '@playwright/test'

for (const theme of ['light', 'dark'] as const) {
  test(`a file can be staged, unstaged and discarded from the Changes pane in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme })
    await page.setViewportSize({ width: 412, height: 1000 })
    await page.goto('/preview.html?compact-panels')
    await page.evaluate(() => document.fonts.ready)
    const pane = page.locator('[data-frame-id="panel-changes-shape"]')
    await expect(pane.getByText('Not committed · 2')).toBeVisible()

    // Stage one: it leaves the working tree and shows in the staged view.
    await pane.getByRole('button', { name: /review\.ts/ }).first().click()
    await pane.getByRole('button', { name: 'Stage', exact: true }).click()
    await expect(pane.getByText('Not committed · 1')).toBeVisible()
    await pane.getByRole('switch', { name: 'Staged' }).click()
    await expect(pane.getByText('Staged · 2')).toBeVisible()
    // The row stays open across the switch.
    await expect(pane.getByRole('button', { name: 'Discard changes…' })).toHaveCount(0)
    await pane.getByRole('button', { name: 'Unstage', exact: true }).click()
    await expect(pane.getByText('Staged · 1')).toBeVisible()
    await pane.getByRole('switch', { name: 'Staged' }).click()
    await expect(pane.getByText('Not committed · 2')).toBeVisible()

    // Discard asks first, names the file, and Keep leaves everything as it was.
    await pane.getByRole('button', { name: /notes\.md/ }).first().click()
    await pane.getByRole('button', { name: 'Discard changes…' }).click()
    const dialog = page.getByRole('alertdialog')
    await expect(dialog).toContainText('notes.md')
    await expect(dialog).toContainText('Trash')
    await dialog.getByRole('button', { name: 'Keep' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(pane.getByText('Not committed · 2')).toBeVisible()

    await pane.getByRole('button', { name: 'Discard changes…' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes', exact: true }).click()
    await expect(pane.getByText('Not committed · 1')).toBeVisible()
  })
}
