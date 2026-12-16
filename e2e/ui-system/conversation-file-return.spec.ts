import { expect, test } from '@playwright/test'
import { openFrame } from './frame-contract-helpers'

test('returning from a transcript file link restores the reading position', async ({ page }) => {
  await openFrame(page, 'frame-wall=conversation&frame-editor=reading', 'light')
  const main = page.locator('[data-frame-region="main"]')
  const transcript = main.locator('[data-live-transcript]')
  const link = transcript.getByRole('link', { name: 'README.md:3', exact: true })
  // By wheel, as a reader would: a scroll the page makes itself does not stop the transcript following its end.
  await transcript.hover()
  await page.mouse.wheel(0, -1400)
  await expect(link).toBeInViewport()
  await expect.poll(() => transcript.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeGreaterThan(1000)
  const before = await transcript.evaluate(node => node.scrollTop)
  expect(before).toBeGreaterThan(200)
  await link.click()
  await expect(main.locator('.cm-linkedLine')).toHaveText('Read the checkout notes before editing.')
  await page.getByRole('button', { name: 'Conversation mode', exact: true }).click()
  await expect.poll(async () => Math.abs(await transcript.evaluate(node => node.scrollTop) - before)).toBeLessThanOrEqual(1)
  await expect(link).toBeInViewport()
})
