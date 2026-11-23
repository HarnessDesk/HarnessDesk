import { expect, test } from '@playwright/test'
import { openFrame } from './frame-contract-helpers'

// Contract runs measure the preview; the final wall owns images and recordings.
test.use({ screenshot: 'off', trace: 'off', video: 'off' })

const QUERY = 'frame-wall=changes-review&frame-review-scene=long'
const REVIEW = '[data-page-destination="changes-review"]:visible'

for (const theme of ['light', 'dark'] as const) {
  test(`the review's file list stays in view and J and K step between files in ${theme}`, async ({ page }) => {
    await openFrame(page, QUERY, theme)
    const review = page.locator(REVIEW)
    const aside = review.locator('[data-slot="page-aside"]')
    await expect(aside).toHaveCSS('position', 'sticky')
    const top = (path: string) => review.locator(`[data-review-file="${path}"]`).evaluate(node => node.getBoundingClientRect().top)

    // Jump to the last file from the list: it is a long way down, and the list is still there.
    await aside.getByRole('button', { name: /d\.ts/ }).click()
    await expect(review.getByRole('searchbox', { name: 'Filter files', exact: true })).toBeInViewport()
    await expect(aside.getByRole('button', { name: /d\.ts/ })).toBeInViewport()
    const edge = await top('src/d.ts')
    expect(await top('src/c.ts')).toBeLessThan(edge)

    // K steps back one file, J forward again, and J at the last file stays put.
    await page.keyboard.press('k')
    await expect.poll(() => top('src/c.ts')).toBeCloseTo(edge, -1)
    await page.keyboard.press('j')
    await expect.poll(() => top('src/d.ts')).toBeCloseTo(edge, -1)
    await page.keyboard.press('j')
    expect(await top('src/d.ts')).toBeCloseTo(edge, -1)

    // Typing a J into the filter types it: the key is not taken from a field.
    const filter = review.getByRole('searchbox', { name: 'Filter files', exact: true })
    await filter.click()
    await page.keyboard.type('jk')
    await expect(filter).toHaveValue('jk')
    await expect(review.locator('[data-review-file]')).toHaveCount(0)
  })
}

test('when the columns fold, the file list leads the diffs', async ({ page }) => {
  await openFrame(page, QUERY, 'light', 720)
  const review = page.locator(REVIEW)
  const list = (await review.locator('[data-slot="page-aside"]').boundingBox())!
  const first = (await review.locator('[data-review-file="docs/guide.md"]').boundingBox())!
  expect(list.y + list.height).toBeLessThanOrEqual(first.y)
})

test('a long list is bounded to the scrolling box, not the window', async ({ page }) => {
  await openFrame(page, QUERY, 'light')
  await page.setViewportSize({ width: 1440, height: 380 })
  const review = page.locator(REVIEW)
  await review.locator('[data-review-file="src/d.ts"]').scrollIntoViewIfNeeded()
  const aside = review.locator('[data-slot="page-aside"]')
  const edges = await aside.evaluate(node => {
    let box: Element | null = node.parentElement
    while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement
    return { aside: node.getBoundingClientRect().bottom, box: box!.getBoundingClientRect().bottom, scrolls: node.scrollHeight > node.clientHeight }
  })
  expect(edges.scrolls).toBe(true)
  expect(edges.aside).toBeLessThanOrEqual(edges.box)
})
