import { expect, test } from '@playwright/test'

/**
 * Round 8 of the blind test: at 1280×840 the New Team dialog's independence
 * question pushed Who does what under the footer, the answer was jargon
 * ("Treat reviewer as independent"), and the note that followed showed the
 * role's key (`roles.reviewer`). The plan's cards stand in view, the answer
 * says what the person vouches for, and no key reaches the text.
 */
test('New Team asks plainly and keeps who does what in view at 1280×840', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 840 })
  await page.goto('/preview.html?team-start=fix-and-review&theme=light&ask=independent')
  const plan = page.getByRole('region', { name: 'Who does what' })
  await expect(plan).toBeVisible()
  await page.getByRole('textbox', { name: 'What should they do?' }).fill('Add one blank line to the end of README.md')

  const answer = page.getByRole('button', { name: 'Yes, a different company', exact: true })
  await expect(answer).toHaveAttribute('title', /never count as independent unless you say so/)
  await expect(page.locator('#team-start-reason')).toHaveText('Answer “One question before it starts” first.')

  const body = page.locator('[data-slot="modal-dialog-body"]')
  const cardsInView = async () => {
    const bottom = (await body.boundingBox())!.y + (await body.boundingBox())!.height
    for (const card of await plan.locator('.react-flow__node').all()) {
      const box = (await card.boundingBox())!
      // The card's head and its seat control: the part that says who it is.
      expect(box.y + 96).toBeLessThanOrEqual(bottom)
    }
  }
  await cardsInView()

  await answer.click()
  const warning = page.locator('[data-slot="alert"]').filter({ hasText: 'Worth reading first' })
  await expect(warning).toContainText('You said the agent on the reviewer step runs a model from a different company than the agent on the fixer step.')
  await expect(page.getByRole('dialog')).not.toContainText('roles.reviewer')
  await expect(page.getByRole('button', { name: 'Start Team', exact: true })).toBeEnabled()
  await cardsInView()
})
