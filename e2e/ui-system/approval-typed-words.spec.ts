import { expect, test } from '@playwright/test'

/**
 * Words typed as a request comes up belong to the message box.
 *
 * A card hears a key before it types, and hands the keyboard back to the box
 * at that moment. That the same key then types its letter into the box, and
 * not into nothing, is the browser's doing, so only a browser can say it.
 */
for (const theme of ['light', 'dark'] as const) {
  test(`a request over the chat takes nothing of a sentence, and answers after it (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(`/preview.html?frame-wall=conversation&frame-fix9-command-waiting=1&theme=${theme}`)
    const card = page.locator('[data-slot="approval-dialog-scope"]').getByRole('dialog')
    const composer = page.locator('[data-slot="composer-text"]').first()
    const numbers = card.locator('[data-slot="keycap"]')
    await expect(card).toBeFocused()
    await expect(numbers.first()).toBeVisible()

    // It comes up over the box a person has just put the caret in.
    await composer.focus()
    await card.focus()
    await page.keyboard.type('Bump 2 files, then 1 more', { delay: 30 })
    await expect(composer).toHaveValue('Bump 2 files, then 1 more')
    await expect(card).toBeVisible()
    // No digit answers now, and the card does not say that one does.
    await expect(composer).toBeFocused()
    await expect(numbers.first()).toBeHidden()

    // A message not sent yet keeps the keyboard, however long the pause.
    await page.waitForTimeout(2_500)
    await expect(composer).toBeFocused()

    // With the box empty the card has the keyboard again after a pause, and shows it.
    await composer.fill('')
    await expect(card).toBeFocused({ timeout: 6_000 })
    await expect(numbers.first()).toBeVisible()
    // A list goes on with a digit, which is not an answer: the next letter takes it along.
    await page.waitForTimeout(900)
    await page.keyboard.type('2. bump the version', { delay: 60 })
    await expect(composer).toHaveValue('2. bump the version')
    await expect(card).toBeVisible()

    // Answered in the middle of a sentence, it gives the keyboard back, and the sentence goes on.
    await card.getByRole('button', { name: 'Allow', exact: true }).click()
    await expect(card).toBeHidden()
    await expect(composer).toBeFocused()
    await page.keyboard.type(' now', { delay: 30 })
    await expect(composer).toHaveValue('2. bump the version now')
  })
}
