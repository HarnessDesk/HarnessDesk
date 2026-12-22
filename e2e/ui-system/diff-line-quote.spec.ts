import { expect, test } from '@playwright/test'

for (const theme of ['light', 'dark'] as const) {
  test(`picked diff lines are quoted into the composer, with file and line numbers, in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme })
    await page.setViewportSize({ width: 412, height: 1000 })
    await page.goto('/preview.html?compact-panels')
    await page.evaluate(() => document.fonts.ready)
    // The preview has no conversation pane, so stand in for the composer: take
    // what is handed over and acknowledge it, as the real one does.
    await page.evaluate(() => {
      const sent: string[] = []
      ;(window as unknown as { __handed: string[] }).__handed = sent
      window.addEventListener('harnessdesk:compose', (event) => {
        const detail = (event as CustomEvent<{ text: string; onReceived: () => void }>).detail
        sent.push(detail.text)
        detail.onReceived()
      })
    })
    const pane = page.locator('[data-frame-id="panel-changes-quote"]')
    await pane.getByRole('button', { name: /review\.ts/ }).first().click()
    const table = pane.locator('table').first()
    const picks = table.getByRole('button', { name: /^Quote (removed )?line \d+$/ })
    await expect(picks.first()).toBeVisible()
    expect(await picks.count()).toBeGreaterThan(2)

    // Nothing is picked, so there is nothing to send.
    await expect(pane.getByRole('button', { name: 'Quote in message' })).toHaveCount(0)

    await picks.nth(0).click()
    await expect(picks.nth(0)).toHaveAttribute('aria-pressed', 'true')
    await expect(pane.getByText('1 line', { exact: true })).toBeVisible()
    await picks.nth(2).click({ modifiers: ['Shift'] })
    await expect(pane.getByText('3 lines', { exact: true })).toBeVisible()
    await expect(table.locator('tr[data-picked]')).toHaveCount(3)

    await pane.getByRole('button', { name: 'Clear' }).click()
    await expect(table.locator('tr[data-picked]')).toHaveCount(0)

    await table.getByRole('button', { name: 'Quote line 11', exact: true }).click()
    await table.getByRole('button', { name: 'Quote line 12', exact: true }).click({ modifiers: ['Shift'] })
    await pane.getByRole('button', { name: 'Quote in message' }).click()
    await expect.poll(() => page.evaluate(() => (window as unknown as { __handed: string[] }).__handed.length)).toBe(1)
    const text = await page.evaluate(() => (window as unknown as { __handed: string[] }).__handed[0]!)
    expect(text).toBe('src/review.ts:11–12\n```diff\n+const label = "Reviewed"\n+const hint = "Pick a line to quote it"\n```\n')
    // What was sent is let go: nothing stays picked.
    await expect(table.locator('tr[data-picked]')).toHaveCount(0)

    // A removed line is quoted by its number before the change, and says so.
    await table.getByRole('button', { name: 'Quote removed line 11', exact: true }).click()
    await pane.getByRole('button', { name: 'Quote in message' }).click()
    await expect.poll(() => page.evaluate(() => (window as unknown as { __handed: string[] }).__handed.length)).toBe(2)
    const removed = await page.evaluate(() => (window as unknown as { __handed: string[] }).__handed[1]!)
    expect(removed).toContain('(before the change)')
  })
}

for (const theme of ['light', 'dark'] as const) {
  test(`a hovered diff line shows a "+" that opens a note on it, in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme })
    await page.setViewportSize({ width: 412, height: 1000 })
    await page.goto('/preview.html?compact-panels')
    await page.evaluate(() => document.fonts.ready)
    const pane = page.locator('[data-frame-id="panel-changes-quote"]')
    await pane.getByRole('button', { name: /review\.ts/ }).first().click()
    const table = pane.locator('table').first()
    // Line 11, the hunk's first added line, keeps its + drawn; line 12 shows its own on hover
    // and the drawn one steps back, so one + shows at a time.
    const hint = table.getByRole('button', { name: 'Add a note on line 11', exact: true }).locator('xpath=..')
    await expect(hint).toHaveCSS('opacity', '1')
    const plus = table.getByRole('button', { name: 'Add a note on line 12', exact: true })
    const slot = plus.locator('xpath=..')
    await expect(slot).toHaveCSS('opacity', '0')
    await plus.hover()
    await expect(slot).toHaveCSS('opacity', '1')
    await expect(hint).toHaveCSS('opacity', '0')
    await table.screenshot({ path: `output/diff-line-note/hover-${theme}.png` })
    await plus.click()
    await expect(table.getByRole('button', { name: 'Quote line 12', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(pane.getByRole('textbox', { name: 'Note for the agent' })).toBeFocused()
    await pane.screenshot({ path: `output/diff-line-note/open-${theme}.png` })
  })
}

test('a diff that takes notes says how to add one', async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 1000 })
  await page.goto('/preview.html?compact-panels')
  const pane = page.locator('[data-frame-id="panel-changes-quote"]')
  await pane.getByRole('button', { name: /review\.ts/ }).first().click()
  const tip = pane.locator('[data-line-note-tip]')
  await expect(tip).toHaveCount(1)
  await expect(tip).toContainText('Click a line number to add a note for the agent.')
  // Picked lines' actions take the tip's own row, which stays until a note or
  // Got it: the lines under the pointer do not move between the click and the
  // shift-click the tip teaches.
  const line = pane.locator('table').first().getByRole('button', { name: 'Quote line 11', exact: true })
  const before = (await line.boundingBox())!.y
  await line.click()
  await expect(tip).toHaveAttribute('data-yielding', '')
  expect((await line.boundingBox())!.y).toBe(before)
  await pane.locator('table').first().getByRole('button', { name: 'Quote line 12', exact: true }).click({ modifiers: ['Shift'] })
  await expect(pane.getByText('2 lines', { exact: true })).toBeVisible()
  expect((await line.boundingBox())!.y).toBe(before)
  await expect(pane.getByRole('button', { name: 'Quote in message' })).toHaveAttribute('title', /as a quote/)
  await expect(pane.getByRole('button', { name: 'Add note…' })).toHaveAttribute('title', /Pins a note to these lines/)
  await pane.getByRole('button', { name: 'Clear' }).click()
  await expect(tip).toBeVisible()
  await expect(tip).not.toHaveAttribute('data-yielding')
  expect((await line.boundingBox())!.y).toBe(before)
  // Got it puts it away for good; that is the host's preference, which this
  // preview does not keep, so the Vitest suite holds it (DiffView.quote.test).
  await expect(tip.getByRole('button', { name: 'Got it' })).toHaveAttribute('title', 'Don’t show this tip again')
})

test('what can be done with picked lines stays in view while the diff scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 1000 })
  await page.goto('/preview.html?compact-panels')
  await page.evaluate(() => document.fonts.ready)
  const pane = page.locator('[data-frame-id="panel-changes-quote"]')
  await pane.getByRole('button', { name: /review\.ts/ }).first().click()
  await pane.locator('table').first().getByRole('button', { name: /^Quote (removed )?line \d+$/ }).first().click()
  const clear = pane.getByRole('button', { name: 'Clear' })
  await expect(clear).toBeVisible()
  // The nearest ancestor that scrolls, made short enough that the lines run past it.
  const gone = await clear.evaluate((button) => {
    let scroller = button.parentElement!
    while (!/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement!
    scroller.style.flex = 'none'
    scroller.style.height = '200px'
    const bar = button.parentElement!, table = scroller.querySelector('table')!
    scroller.scrollTop += table.getBoundingClientRect().top - scroller.getBoundingClientRect().top + 40
    const view = scroller.getBoundingClientRect(), at = bar.getBoundingClientRect()
    return { tableAbove: table.getBoundingClientRect().top < view.top, barIn: at.top >= view.top - 1 && at.bottom <= view.bottom }
  })
  expect(gone).toEqual({ tableAbove: true, barIn: true })
})
