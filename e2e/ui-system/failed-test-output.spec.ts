import { expect, test } from '@playwright/test'

import { openFrame } from './frame-contract-helpers'

test('the failed test report leads with the assertion and scrolls with the transcript', async ({ page }) => {
  await openFrame(page, 'frame-wall=conversation&frame-failed-test=1', 'light', 1024)
  await page.locator('[data-work-tool="browser"]').click()
  await page.getByRole('button', { name: /Ran node --test/ }).click()
  const report = page.locator('[data-slot="code-block-body"]').filter({ hasText: 'AssertionError' })
  await expect(report).toHaveText(/^✖ failing tests:.*expected two, received one.*ℹ fail 1/s)
  const layout = await report.evaluate(node => ({
    overflow: getComputedStyle(node).overflowY,
    clientHeight: node.clientHeight,
    scrollHeight: node.scrollHeight,
  }))
  expect(layout.overflow).toBe('visible')
  expect(layout.scrollHeight).toBe(layout.clientHeight)
})
