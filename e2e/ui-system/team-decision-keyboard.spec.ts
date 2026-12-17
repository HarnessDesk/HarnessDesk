import { expect, test } from '@playwright/test'

for (const theme of ['light', 'dark']) {
  test(`an attempt keeps its focus and diff action at a short height in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 672 })
    await page.goto('/preview.html?comparison-verdict=review-again&long-attempt&hold-attempts')
    await page.getByRole('combobox', { name: 'theme', exact: true }).selectOption(theme)
    await page.locator('[data-frame-id="comparison-review-again"]').getByRole('button', { name: 'Pick an attempt…' }).click()
    const chooser = page.getByRole('dialog', { name: 'Pick the better attempt' })
    await expect(chooser.getByRole('status')).toContainText('Loading attempts…')
    await expect(chooser.getByRole('radiogroup', { name: 'Answer' })).toHaveCount(0)
    const before = (await chooser.boundingBox())!
    await page.evaluate(() => window.dispatchEvent(new Event('show-fixture-attempts')))
    const attempts = chooser.getByRole('radiogroup', { name: 'Attempts' })
    const a = attempts.getByRole('radio').filter({ hasText: 'Attempt A' })
    const b = attempts.getByRole('radio').filter({ hasText: 'Attempt B' })
    await expect(a).toBeVisible()
    const after = (await chooser.boundingBox())!
    expect(after.y).toBeCloseTo(before.y, 0)
    expect(after.height).toBeCloseTo(before.height, 0)
    await a.focus()
    await page.keyboard.press('ArrowDown')
    await expect(b).toBeFocused()
    await expect(b).toHaveAttribute('aria-checked', 'true')
    expect(await b.evaluate(row => {
      const style = getComputedStyle(row)
      return style.outlineStyle !== 'none' && parseFloat(style.outlineOffset) < 0
    })).toBe(true)
    await chooser.getByRole('radio').filter({ hasText: 'Approve and merge' }).click()
    const diff = chooser.getByRole('button', { name: 'Show diff', exact: true })
    const footer = chooser.locator('[data-slot="dialog-footer"]')
    await expect(footer.getByRole('button', { name: 'Show diff' })).toBeVisible()
    await diff.click()
    await expect(page.getByRole('dialog', { name: / → / })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: / → / })).toHaveCount(0)
    await expect(diff).toBeFocused()
    await expect(b).toHaveAttribute('aria-checked', 'true')
  })
}

test('long prompts leave both attempt names readable on Tasks', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/preview.html?comparison-verdict=review-again&long-attempt')
  const frame = page.locator('[data-frame-id="comparison-review-again"]')
  await frame.locator('[data-team-page="board"]').click()
  for (const [id, letter] of [[1, 'A'], [2, 'B']] as const) {
    const card = frame.locator(`[data-slot="board-card"][data-task-target="${id}"]`)
    await expect(card.getByRole('heading').getByText(`Attempt ${letter}`, { exact: true })).toBeVisible()
    const prompt = card.locator('[data-slot="board-card-note"]')
    await expect(prompt).toContainText('Compare the retry checks on a failing request.')
    await expect(prompt).toHaveCSS('-webkit-line-clamp', '2')
    await expect(card.getByRole('button', { name: 'Show all' })).toBeVisible()
  }
})
