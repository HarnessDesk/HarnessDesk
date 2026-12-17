import { expect, test } from '@playwright/test'

/**
 * Round 8 of the blind test: at 1280×840 the New Team dialog's independence
 * question pushed Who does what under the footer, the answer was jargon
 * ("Treat reviewer as independent"), and the note that followed showed the
 * role's key (`roles.reviewer`). Each step's agent control stands in view, the answer
 * says what the person vouches for, and no key reaches the text.
 */
test('New Team asks plainly and keeps who does what in view at 1280×840', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 840 })
  await page.goto('/preview.html?team-start=fix-and-review&theme=light&ask=independent')
  const plan = page.getByRole('region', { name: 'Who does what' })
  await expect(plan).toBeVisible()
  await page.getByRole('textbox', { name: 'What should they do?' }).fill('Add one blank line to the end of README.md')

  const answer = page.getByRole('button', { name: 'Yes, a different kind', exact: true })
  await expect(answer).toHaveAttribute('title', /never count as independent unless you say so/)
  await expect(page.locator('#team-start-reason')).toHaveText('Answer “One question before it starts” first.')

  const body = page.locator('[data-slot="modal-dialog-body"]')
  const cardsInView = async () => {
    const bottom = (await body.boundingBox())!.y + (await body.boundingBox())!.height
    // Each step's row and its agent control, the part that says who it is; the
    // "How it runs" graph under them is a summary and may scroll.
    const controls = await plan.getByRole('button', { name: /^Configure / }).all()
    expect(controls.length).toBeGreaterThan(0)
    for (const control of controls) {
      const box = (await control.boundingBox())!
      expect(box.y + box.height).toBeLessThanOrEqual(bottom)
    }
  }
  await cardsInView()

  await answer.click()
  const warning = page.locator('[data-slot="alert"]').filter({ hasText: 'Worth reading first' })
  await expect(warning).toContainText('You said Runtime 3’s model is made by a different company than Runtime 2’s.')
  await expect(page.getByRole('dialog')).not.toContainText('roles.reviewer')
  await expect(page.getByRole('button', { name: 'Start Team', exact: true })).toBeEnabled()
  await cardsInView()
})

test('a seat settings popup holds still while its validation notice arrives', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 840 })
  await page.goto('/preview.html?team-start=fix-and-review&theme=light&ask=independent&hold-validation')
  await page.getByRole('button', { name: 'Yes, a different kind', exact: true }).click()
  await page.getByRole('button', { name: 'Configure Writes', exact: true }).click()
  const runtime = page.getByRole('button', { name: 'Runtime for Writes', exact: true })
  await expect(runtime).toBeVisible()
  const before = (await runtime.boundingBox())!
  await page.evaluate(() => window.dispatchEvent(new Event('show-fixture-validation')))
  await expect(page.getByText(/You said Runtime 3’s model/)).toBeVisible()
  const after = (await runtime.boundingBox())!
  expect(after.x).toBeCloseTo(before.x, 0)
  expect(after.y).toBeCloseTo(before.y, 0)
})
