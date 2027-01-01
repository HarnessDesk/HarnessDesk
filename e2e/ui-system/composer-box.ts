import { expect, type Locator, type Page } from '@playwright/test'

/**
 * A box nobody writes in is one line, and its tools are out of sight until it
 * opens (docs/decisions.md, "A box nobody writes in is one line"). This opens
 * one as a person does, with a press on its words, and waits until its tools
 * take a press. A new chat's box is open already.
 */
export const openThisBox = async (box: Locator) => {
  if (await box.getAttribute('data-resting') !== null) await box.locator('[data-slot="composer-text"]').click()
  await expect(box).not.toHaveAttribute('data-resting')
  // The second half of a double press belongs to the line that was there.
  await expect(box).not.toHaveAttribute('data-opening')
}

/** The first one in view. */
export const openBox = (scope: Page | Locator) => openThisBox(scope.locator('[data-slot="composer"]:visible').first())
