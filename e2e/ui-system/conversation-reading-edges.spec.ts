import { expect, test } from '@playwright/test'
import { openFrame } from './frame-contract-helpers'

for (const width of [1024, 1440]) {
  test(`sent timestamps and the turn work align with their messages at ${width}px`, async ({ page }) => {
    await openFrame(page, 'frame-wall=conversation', 'light', width)
    const timestamp = page.locator('[data-part="prompt"] [data-slot="message-footer"] > [data-role="meta"]:visible').first()
    const bubble = timestamp.locator('xpath=../..').locator('[data-slot="bubble"]')
    const work = page.locator('[data-slot="turn-work-header"] [data-state]:visible').first()
    const reply = page.locator('[data-slot="bubble"][data-variant="ghost"] [data-role="prose"]:visible').first()
    await expect(timestamp).toBeVisible()
    await expect(work).toBeVisible()
    const [timeBox, bubbleBox, workBox, replyBox] = await Promise.all(
      [timestamp, bubble, work, reply].map(node => node.boundingBox()),
    )
    expect(timeBox!.x + timeBox!.width).toBeCloseTo(bubbleBox!.x + bubbleBox!.width, 0)
    expect(workBox!.x).toBeCloseTo(replyBox!.x, 0)
  })
}

test('the draft toolbar keeps the folder and model readable in a split', async ({ page }) => {
  await openFrame(page, 'frame-wall=draft&frame-composer-values=1&frame-fix6-folder=pricing-service', 'light', 1024)
  await page.locator('[data-work-tool="browser"]').click()
  const row = page.locator('[data-slot="composer-tools"]:visible').last()
  const folder = row.getByRole('button', { name: 'pricing-service', exact: true })
  const model = row.locator('[data-composer-track="model"] button').first()
  await expect(folder).toHaveAttribute('title', '/work/pricing-service')
  await expect(model).toHaveAccessibleName(/GPT-6\.2-Sol/)
  await expect(model).toHaveAttribute('title', /GPT-6\.2-Sol/)
  for (const control of [folder, model]) {
    const word = control.locator('[data-role="row"]').first()
    await expect(word).toBeVisible()
    expect((await word.boundingBox())!.width).toBeGreaterThan(16)
  }
  expect(await row.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
})
