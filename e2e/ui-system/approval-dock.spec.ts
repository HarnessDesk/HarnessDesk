import { expect, test } from '@playwright/test'
import { FRAME } from '../../packages/ui/src/design/frame'

for (const height of [480, 520]) test(`the request, queue and composer fit at 480 by ${height} with window chrome`, async ({ page }) => {
  await page.setViewportSize({ width: 480, height })
  await page.goto(`/preview.html?frame-wall=conversation&frame-approval-dock=edit&theme=${height === 480 ? 'dark' : 'light'}`)
  const pane = page.locator('[data-frame-region="main"]')
  const dock = pane.locator('[data-slot="conversation-dock"]')
  const card = dock.locator('[data-slot="approval-card"]')
  const composer = dock.locator('[data-slot="composer-text"]')
  const evidence = card.locator('[data-part="decision-evidence"]')
  await expect(dock.getByText('3 waiting', { exact: true })).toBeVisible()
  if (height === 520) {
    expect(await pane.boundingBox()).toMatchObject({ width: 480, height: height - FRAME.bar.height })
    await expect(dock.getByRole('button', { name: 'Show messages' })).toBeInViewport({ ratio: 1 })
  }
  await expect(composer).toBeInViewport({ ratio: 1 })
  await expect(dock.getByRole('button', { name: /^Stop/ })).toBeInViewport({ ratio: 1 })
  const review = dock.locator('[data-slot="approval-review"]')
  const compact = height === 480 && await review.isVisible()
  if (compact) await review.click()
  const title = card.getByRole('heading', { name: 'Apply these changes?' })
  const allow = card.getByRole('button', { name: 'Allow once' })
  await expect(title).toBeInViewport({ ratio: 1 })
  await expect(allow).toBeInViewport({ ratio: 1 })
  expect(await evidence.evaluate(node => node.scrollHeight)).toBeGreaterThan(await evidence.evaluate(node => node.clientHeight))
  await expect(card).toHaveAttribute('data-more-evidence', '')
  await evidence.evaluate(node => { node.scrollTop = node.scrollHeight })
  await expect(evidence.locator('tr').filter({ hasText: /return 400$/ })).toBeInViewport()
  await expect(card).not.toHaveAttribute('data-more-evidence')
  await expect(title).toBeInViewport({ ratio: 1 })
  await expect(allow).toBeInViewport({ ratio: 1 })
  if (compact) await card.getByRole('button', { name: 'Back', exact: true }).click()
  await composer.click()
  await page.keyboard.type('2 more cart cases')
  await expect(composer).toHaveValue('2 more cart cases')
  await expect(compact ? review : card).toBeVisible()
})

test('queued messages can be sent, edited, moved and removed while the request waits', async ({ page }) => {
  await page.goto('/preview.html?frame-wall=conversation&frame-approval-dock=edit')
  const dock = page.locator('[data-slot="conversation-dock"]')
  const card = dock.locator('[data-slot="approval-card"]')
  const composer = dock.locator('[data-slot="composer-text"]')
  const rows = dock.getByRole('list', { name: 'Waiting messages' }).getByRole('listitem')
  await dock.getByRole('button', { name: 'Show messages' }).click()
  await expect(rows).toHaveCount(3)
  await composer.fill('2 more cart cases')
  await composer.press('Enter')
  await expect(rows).toHaveCount(4)
  await expect(rows.last()).toContainText('2 more cart cases')
  await rows.last().getByRole('button', { name: 'Edit queued message' }).click()
  const edit = dock.getByRole('textbox', { name: 'Edit queued message' })
  await edit.fill('3 more cart cases')
  await edit.press('Enter')
  await expect(rows.last()).toContainText('3 more cart cases')
  await rows.last().getByRole('button', { name: 'Edit queued message' }).press('Alt+ArrowUp')
  await expect(rows.nth(2)).toContainText('3 more cart cases')
  await rows.nth(2).getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(rows).toHaveCount(3)
  await expect(dock.getByText('3 more cart cases', { exact: true })).toHaveCount(0)
  await expect(card).toBeVisible()
  const stop = dock.getByRole('button', { name: /^Stop/ })
  await stop.click()
  await expect(stop).toHaveCount(0)
})

for (const pinned of [true, false]) test(`the transcript keeps its place as the request arrives, grows and goes (${pinned ? 'end' : 'earlier'})`, async ({ page }) => {
  await page.goto('/preview.html?frame-wall=conversation&frame-approval-dock=edit&frame-approval-arrival=1')
  const thread = page.locator('[data-live-transcript]')
  const card = page.locator('[data-slot="conversation-dock"] [data-slot="approval-card"]')
  const distance = () => thread.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)
  await expect.poll(distance).toBeLessThan(2)
  if (!pinned) {
    await thread.hover()
    await page.mouse.wheel(0, -700)
    await expect(thread).not.toHaveAttribute('data-following-end')
  }
  const anchor = pinned ? undefined : await thread.getByText(/^Cart review note \d+$/).evaluateAll(notes => {
    for (const note of notes) {
      const thread = note.closest('[data-live-transcript]')!
      const view = thread.getBoundingClientRect()
      const box = note.getBoundingClientRect()
      if (box.top >= view.top && box.bottom <= view.bottom) return { text: note.textContent!, offset: Math.round(box.top - view.top) }
    }
    throw new Error('Expected a visible transcript line')
  })
  const check = async () => {
    if (!anchor) await expect.poll(distance).toBeLessThan(2)
    else {
      const offset = () => thread.getByText(anchor.text, { exact: true }).evaluate(node =>
        Math.round(node.getBoundingClientRect().top - node.closest('[data-live-transcript]')!.getBoundingClientRect().top))
      await expect.poll(offset).toBe(anchor.offset)
    }
  }
  await page.evaluate(() => window.dispatchEvent(new Event('preview:request-edit')))
  await expect(card).toBeVisible()
  await check()
  // Keyboard activation exercises the same height change as pressing the button.
  const reason = card.getByRole('button', { name: 'Decline with a reason…' })
  await page.waitForTimeout(750)
  await reason.press('Enter')
  await expect(card.locator('[data-slot="approval-deny-reason"]')).toBeVisible()
  await check()
  await page.waitForTimeout(750)
  await card.getByRole('button', { name: 'Allow once' }).press('Enter')
  await expect(card).toHaveCount(0)
  await check()
})

test('long answer labels fit on one line at 14px when the card has room', async ({ page }) => {
  await page.goto('/preview.html?frame-wall=conversation&frame-approval-dock=edit')
  const card = page.locator('[data-slot="conversation-dock"] [data-slot="approval-card"]')
  const names = ['Decline with a reason…', 'Yes, allow all edits during this session', 'Allow once']
  for (const name of names) await expect(card.getByRole('button', { name, exact: true })).toBeVisible()
  /** What the row of answers lacks to hold every label on one line. */
  const lacking = await card.getByRole('button', { name: 'Allow once', exact: true }).evaluate(element => {
    const row = element.parentElement!
    const answers = [...row.querySelectorAll<HTMLElement>('button')]
    const before = answers.map(answer => answer.style.cssText)
    for (const answer of answers) answer.style.cssText = 'white-space: nowrap !important; flex: none !important; width: max-content !important; max-width: none !important; transition: none !important'
    const need = answers.reduce((sum, answer) => sum + answer.getBoundingClientRect().width, 0) + (answers.length - 1) * parseFloat(getComputedStyle(row).columnGap)
    answers.forEach((answer, index) => { answer.style.cssText = before[index]! })
    return need - row.clientWidth
  })
  // A Linux machine draws the four labels a few per cent wider than a Mac, and the card is no wider there: one of them
  // may take a second line, for that much and no more.
  expect(lacking).toBeLessThanOrEqual(24)
  const lines: number[] = []
  for (const name of names) {
    const read = await card.getByRole('button', { name, exact: true }).evaluate(element => {
      const range = document.createRange()
      const words = [...element.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())!
      range.selectNodeContents(words)
      return { lines: range.getClientRects().length, font: getComputedStyle(element).fontSize }
    })
    expect(read.font, name).toBe('14px')
    lines.push(read.lines)
  }
  if (lacking <= 0) expect(lines).toEqual([1, 1, 1])
  else expect(lines.reduce((sum, count) => sum + count, 0), `${lacking}px too little`).toBeLessThanOrEqual(4)
})

test('Side by side puts the one pending request in its tile and hands words to the shared composer', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 840 })
  await page.goto('/preview.html?isolate&side-by-side&approval-dock')
  const frame = page.locator('[data-frame-id="side-by-side-two"]')
  await frame.locator('[data-side-by-side-container]').evaluate(node => { node.style.height = '680px' })
  const tile = frame.locator('[data-slot="side-by-side-tile"][aria-label="Beta"]')
  const card = tile.locator('[data-slot="conversation-dock"] [data-slot="approval-card"]')
  const composer = frame.locator('[data-shared-composer] [data-slot="composer-text"]')
  await expect(card).toBeVisible()
  await expect(frame.locator('[data-slot="approval-card"]')).toHaveCount(1)
  await expect(card.getByRole('button', { name: 'Allow once' })).toBeInViewport({ ratio: 1 })
  await expect(card.getByText('pnpm test', { exact: true })).toBeInViewport()
  await composer.fill('Check ')
  await card.focus()
  await page.keyboard.type('another cart case')
  await expect(composer).toHaveValue('Check another cart case')
  await expect(card).toBeVisible()
})


test('a reason half written is still there after the tile showed its browser', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 840 })
  await page.goto('/preview.html?isolate&side-by-side&approval-dock')
  const frame = page.locator('[data-frame-id="side-by-side-two"]')
  await frame.locator('[data-side-by-side-container]').evaluate(node => { node.style.height = '680px' })
  const tile = frame.locator('[data-slot="side-by-side-tile"][aria-label="Beta"]')
  const reason = tile.locator('[data-slot="approval-deny-reason"]')
  await expect(tile.locator('[data-chat-request]')).toBeVisible()
  // It has to stand for a moment before a press counts.
  await page.waitForTimeout(750)
  await tile.getByRole('button', { name: 'Decline with a reason…' }).click()
  await reason.fill('run only the cart te')
  await tile.getByRole('button', { name: 'Show the browser' }).click()
  await expect(reason).toHaveCount(0)
  await tile.getByRole('button', { name: 'Back to the conversation' }).click()
  await expect(reason).toHaveValue('run only the cart te')
})

test('Review in a short tile uses its column and leaves the shared message box in reach', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 670 })
  await page.goto('/preview.html?isolate&side-by-side&approval-dock=4')
  const frame = page.locator('[data-frame-id="side-by-side-four"]')
  const tile = frame.locator('[data-slot="side-by-side-tile"][aria-label="Beta"]')
  const review = tile.locator('[data-slot="approval-review"]')
  const card = tile.locator('[data-chat-request]')
  const box = frame.locator('[data-shared-composer] [data-slot="composer-text"]')
  await expect(review).toBeInViewport({ ratio: 1 })
  await expect(card).toBeHidden()
  await review.click()
  await expect(card.getByText('pnpm test', { exact: true })).toBeInViewport({ ratio: 1 })
  await expect(card.getByRole('button', { name: 'Allow once', exact: true })).toBeInViewport({ ratio: 1 })
  const message = (await box.boundingBox())!
  const reviewCard = (await card.boundingBox())!
  expect(reviewCard.y + reviewCard.height).toBeLessThanOrEqual(message.y)
  await card.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(review).toBeFocused()
})
