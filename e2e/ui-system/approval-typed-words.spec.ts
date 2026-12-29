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

    // The sentence has paused: the card has the keyboard again, and shows it.
    await expect(card).toBeFocused({ timeout: 6_000 })
    await expect(numbers.first()).toBeVisible()
    await page.keyboard.type(' at 2', { delay: 30 })
    await expect(composer).toHaveValue('Bump 2 files, then 1 more at 2')
    await expect(card).toBeVisible()
  })
}
