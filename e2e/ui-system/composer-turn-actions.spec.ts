import { expect, test } from '@playwright/test'

import { openFrame } from './frame-contract-helpers'

for (const width of [1024, 1440]) {
  test(`finishing a turn leaves the model picker in place at ${width}px`, async ({ page }) => {
    await openFrame(page, 'frame-wall=conversation&frame-browser-driving=1&frame-composer-turn=1', 'light', width)
    if (width === 1024) await page.locator('[data-work-tool="browser"]').click()
    const tools = page.locator('[data-slot="composer-tools"]:visible')
    const model = tools.locator('[data-composer-track="model"] button').first()
    const add = tools.getByRole('button', { name: 'Add to this turn', exact: true })
    const queue = tools.getByRole('button', { name: 'Queue for after this turn', exact: true })
    await expect(model).toBeVisible()
    const beforeTyping = await tools.boundingBox()
    const modelBeforeTyping = await model.boundingBox()
    await page.locator('[data-slot="composer-text"]:visible').fill('A follow-up question')
    const words = add.locator('[data-slot="composer-steer-label"]')
    if (width === 1440) await expect(words).toBeVisible()
    else await expect(words).toBeHidden()
    // A narrow corner has no room for a fourth control while the turn runs.
    const later = tools.getByRole('button', { name: 'Send later', exact: true })
    if (width === 1440) await expect(later).toBeVisible()
    else await expect(later).toBeHidden()
    const [toolbar, modelAfterTyping] = await Promise.all([tools.boundingBox(), model.boundingBox()])
    expect(toolbar!.height).toBeCloseTo(beforeTyping!.height, 0)
    expect(modelAfterTyping!.x).toBeCloseTo(modelBeforeTyping!.x, 0)
    expect(await add.locator('svg').innerHTML()).not.toBe(await queue.locator('svg').innerHTML())
    await expect(add).toHaveAttribute('title', /Add to this turn/)
    await expect(queue).toHaveAttribute('title', /Queue for after this turn/)
    await add.hover()
    await expect(page.getByRole('tooltip').filter({ hasText: 'Add to this turn' })).toBeVisible()
    await add.focus()
    await page.keyboard.press('Tab')
    await expect(queue).toBeFocused()
    await expect(page.getByRole('tooltip').filter({ hasText: 'Queue for after this turn' })).toBeVisible()
    const aim = (await add.boundingBox())!
    const before = (await model.boundingBox())!
    await page.evaluate(() => {
      const frame = window as Window & { __hdFrameWall: { finishComposerTurn: () => void } }
      frame.__hdFrameWall.finishComposerTurn()
    })
    await expect(add).toHaveCount(0)
    await expect(tools.getByRole('button', { name: 'Send', exact: true })).toBeEnabled()
    await expect(later).toBeVisible()
    await expect.poll(async () => Math.abs((await model.boundingBox())!.x - before.x)).toBeLessThanOrEqual(0.5)
    await page.mouse.click(aim.x + aim.width / 2, aim.y + aim.height / 2)
    await expect(model).toHaveAttribute('aria-expanded', 'false')
    await expect(page.locator('[data-slot="composer-text"]:visible')).toHaveValue('A follow-up question')
  })
}
