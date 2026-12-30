import type { Locator } from '@playwright/test'

/**
 * An answer takes no press of the pointer until it has stood where it is
 * (`useAnswerPress`). So a spec does as a person does: brings it into view,
 * reads it, then presses. A click that scrolls and presses at once is refused.
 */
export const pressAnswer = async (answer: Locator): Promise<void> => {
  await answer.scrollIntoViewIfNeeded()
  await answer.page().waitForTimeout(900)
  await answer.click()
}
