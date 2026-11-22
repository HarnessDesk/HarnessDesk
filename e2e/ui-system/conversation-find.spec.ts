import { expect, test } from '@playwright/test'

/**
 * ⌘F in a conversation, driven rather than described.
 *
 * The match list and the folds opening are held by `Conversation.find.test.tsx`.
 * What only a browser can answer is whether the chord reaches the pane under
 * real focus, whether the bar takes the keys it promises, and whether the
 * highlight the Custom Highlight API paints is actually registered.
 */

const frame = '[data-frame-id="conversation-composer"]'

test('⌘F opens the find bar, counts, walks, and Escape closes it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 800 })
  await page.goto('/preview.html')
  await page.evaluate(async () => { await document.fonts.ready })
  await page.waitForTimeout(600)

  const transcript = page.locator(`${frame} [data-slot="conversation-thread"]`)
  await transcript.click({ position: { x: 4, y: 4 } })
  // The most common word in the frame's own transcript, so the test needs no fixture of its own.
  const word = await transcript.evaluate((element) => {
    const counts = new Map<string, number>()
    for (const found of (element.textContent ?? '').toLowerCase().match(/[a-z]{5,}/g) ?? []) counts.set(found, (counts.get(found) ?? 0) + 1)
    return [...counts.entries()].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1])[0]?.[0] ?? ''
  })
  expect(word).not.toBe('')

  // The gallery has no app shell and no focused pane, so ⌘F's own hops (the chord
  // to the event, the focus test) are held by `shortcuts.test.ts` and
  // `Conversation.find.test.tsx`. Here the event a search hit raises is sent to
  // this conversation, which opens the same bar.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('harnessdesk:find', { detail: { key: 'codex\u0000s1', query: '' } })))
  const box = page.locator(frame).getByRole('textbox', { name: 'Find in conversation' })
  await expect(box).toBeVisible()
  await box.click()
  await expect(box).toBeFocused()

  await box.fill(word)
  const count = page.locator(`${frame} [data-find-count]`)
  await expect(count).toHaveText(/^1\/\d+$/)
  const total = Number((await count.textContent())!.split('/')[1])
  expect(total).toBeGreaterThanOrEqual(2)
  expect(await page.evaluate(() => (CSS as unknown as { highlights?: Map<string, unknown> }).highlights?.has('hd-find'))).toBe(true)

  await box.press('Enter')
  await expect(count).toHaveText(`2/${total}`)
  await box.press('Shift+Enter')
  await expect(count).toHaveText(`1/${total}`)
  await box.press('Shift+Enter')
  await expect(count).toHaveText(`${total}/${total}`)

  await box.fill('zzzzzzzzzz')
  await expect(count).toHaveText('No results')

  await box.press('Escape')
  await expect(box).toHaveCount(0)
  expect(await page.evaluate(() => (CSS as unknown as { highlights?: Map<string, unknown> }).highlights?.has('hd-find'))).toBe(false)
})
