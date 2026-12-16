import { expect, test } from '@playwright/test'

import { openFrame } from './frame-contract-helpers'

test('Review opened with the command palette moves keyboard focus from the terminal', async ({ page }) => {
  await openFrame(page, 'frame-wall=navigation&frame-review=1&frame-review-scene=long&frame-terminal=1', 'light')
  const terminal = page.locator('[data-terminal-id] .xterm-helper-textarea')
  await terminal.focus()
  await expect(terminal).toBeFocused()
  await page.keyboard.press('Meta+k')
  const palette = page.getByRole('dialog', { name: 'Command palette' })
  await palette.getByPlaceholder('Search sessions, files, teams, agents, commands…').fill('Review changes')
  await page.keyboard.press('Enter')
  await expect(palette).toBeHidden()

  const review = page.locator('[data-page-destination="changes-review"]:visible')
  await expect(review.locator('[data-review-entry]').first()).toBeFocused()
})
