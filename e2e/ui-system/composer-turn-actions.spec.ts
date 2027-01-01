import { expect, test, type Locator } from '@playwright/test'

import { openBox } from './composer-box'
import { openFrame } from './frame-contract-helpers'

const expectBesideModel = async (control: Locator) => {
  await expect.poll(() => control.evaluate(button => {
    const tools = button.closest('[data-slot="composer-tools"]')!
    const model = tools.querySelector('[data-composer-track="model"] button')!
    const gap = Number.parseFloat(getComputedStyle(tools).columnGap)
    return Math.abs(button.getBoundingClientRect().left - model.getBoundingClientRect().right - gap)
  }), { message: 'the model picker and the first corner action are one toolbar gap apart' }).toBeLessThanOrEqual(1)
}

const readFolds = (tools: Locator) => tools.locator('[data-composer-track]').evaluateAll(tracks =>
  tracks.map(track => {
    const name = track.getAttribute('data-composer-track')
    const trigger = name === 'permissions' || name === 'mode'
      ? track.querySelector<HTMLElement>('button, [data-slot="chip"]')
      : null
    return {
      name,
      folded: track.getAttribute('data-folded'),
      tight: track.getAttribute('data-tight'),
      fitted: track.getAttribute('data-fitted'),
      text: trigger?.innerText.trim() ?? null,
    }
  }))

for (const width of [1024, 1440]) {
  test(`finishing a turn leaves the model picker in place at ${width}px`, async ({ page }) => {
    await openFrame(page, 'frame-wall=conversation&frame-browser-driving=1&frame-composer-turn=1', 'light', width)
    if (width === 1024) await page.locator('[data-work-tool="browser"]').click()
    const tools = page.locator('[data-slot="composer-tools"]:visible')
    const model = tools.locator('[data-composer-track="model"] button').first()
    const corner = tools.locator('[data-composer-track="send"]')
    const text = page.locator('[data-slot="composer-text"]:visible')
    const stop = corner.getByRole('button', { name: 'Stop', exact: true })
    const send = corner.getByRole('button', { name: 'Send', exact: true })
    const add = tools.getByRole('button', { name: 'Add to this turn', exact: true })
    const queue = tools.getByRole('button', { name: 'Queue for after this turn', exact: true })
    // At rest the box is one line: Stop stands on it, the picker does not.
    await expect(page.locator('[data-slot="composer"]:visible').getByRole('button', { name: 'Stop', exact: true })).toBeVisible()
    await expect(model).toBeHidden()
    await openBox(page)
    await expect(model).toBeVisible()
    await expect(text).toHaveValue('')
    await expect(stop).toBeVisible()
    await expectBesideModel(stop)
    const beforeTyping = await tools.boundingBox()
    const folds = await readFolds(tools)
    await text.fill('A follow-up question')
    const words = add.locator('[data-slot="composer-steer-label"]')
    if (width === 1440) await expect(words).toBeVisible()
    else await expect(words).toBeHidden()
    // A narrow corner has no room for a fourth control while the turn runs.
    const later = tools.getByRole('button', { name: 'Send later', exact: true })
    if (width === 1440) await expect(later).toBeVisible()
    else await expect(later).toBeHidden()
    await expectBesideModel(corner.locator('button:visible').first())
    const toolbar = await tools.boundingBox()
    expect(toolbar!.height).toBeCloseTo(beforeTyping!.height, 0)
    await expect.poll(() => readFolds(tools)).toEqual(folds)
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
    await page.mouse.move(aim.x + aim.width / 2, aim.y + aim.height / 2)
    const before = (await model.boundingBox())!
    await page.evaluate(() => {
      const frame = window as Window & { __hdFrameWall: { finishComposerTurn: () => void } }
      frame.__hdFrameWall.finishComposerTurn()
    })
    await expect(add).toHaveCount(0)
    await expect(send).toBeEnabled()
    await expect(later).toBeVisible()
    await expect.poll(() => readFolds(tools)).toEqual(folds)
    await expect.poll(async () => Math.abs((await model.boundingBox())!.x - before.x)).toBeLessThanOrEqual(0.5)
    await page.mouse.click(aim.x + aim.width / 2, aim.y + aim.height / 2)
    await expect(model).toHaveAttribute('aria-expanded', 'false')
    await expect(text).toHaveValue('A follow-up question')

    await page.mouse.move(width - 1, 899)
    await expectBesideModel(later)
    await expect.poll(() => readFolds(tools)).toEqual(folds)
    await text.fill('')
    await expect(later).toHaveCount(0)
    await expect(send).toBeDisabled()
    await expectBesideModel(send)
    await expect.poll(() => readFolds(tools)).toEqual(folds)
  })
}
