import { expect, test } from '@playwright/test'

const toolWall = process.env.FRAME_TOOL_WALL_DIR ?? 'output/frame-wall/tool-bodies'

/** The driving fact is the activity card's, said once, and the footer is
 * omitted while it has nothing else to say, at each supported panel width.
 * Drive state comes from a real host-shaped in-flight tool item in the
 * isolated frame fixture. */
for (const theme of ['light', 'dark'] as const) for (const state of ['idle', 'driven'] as const) {
  test(`the Browser facts stay whole in ${state} ${theme} at supported panel widths`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.emulateMedia({ colorScheme: theme })
    await page.goto(`/preview.html?frame-wall=conversation${state === 'driven' ? '&frame-browser-driving=1' : ''}&theme=${theme}`)
    await page.locator('[data-work-tool="browser"]').click()
    const panel = page.locator('[data-frame-region="right"]')
    const footer = page.locator('[data-slot="tool-footer"]')
    const activity = page.locator('[data-slot="tool-pane-activity"]')
    if (state === 'driven') await expect(activity).toBeVisible()
    else await expect(activity).toHaveCount(0)
    // A "Being driven" line under the card said it twice (K12).
    await expect(footer).toHaveCount(0)
    for (const width of [320, 400, 640]) {
      const seam = page.getByRole('separator', { name: 'Resize the right panel' })
      const current = (await panel.boundingBox())!.width
      const handle = (await seam.boundingBox())!
      await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
      await page.mouse.down()
      await page.mouse.move(handle.x + handle.width / 2 + current - width, handle.y + handle.height / 2, { steps: 6 })
      await page.mouse.up()
      await expect.poll(async () => (await panel.boundingBox())!.width).toBe(width)
      if (state === 'driven') {
      await expect(activity).toBeVisible()
      const held = await activity.evaluate(element => {
        const box = element.getBoundingClientRect()
        return { height: box.height, sideways: element.scrollWidth > element.clientWidth + 0.5 }
      })
      expect(held.height).toBeGreaterThan(0)
      expect(held.sideways, `${state}: the activity card fits at ${width}`).toBe(false)
      }
      await expect(footer).toHaveCount(0)
      // The composer measures its compact controls after a live seam resize.
      // Wait for the real controls, not merely the panel's synchronous box.
      await expect.poll(async () => page.locator('[data-slot="workbench-main"]').evaluate(main => {
        const edge = main.getBoundingClientRect()
        return [...main.querySelectorAll('[data-slot="composer-tools"] button')].every(button => {
          const box = button.getBoundingClientRect()
          return box.width === 0 || box.left >= edge.left - 0.5 && box.right <= edge.right + 0.5
        })
      }), `${state}: composer controls stay inside main at ${width}`).toBe(true)
      await page.screenshot({ path: `${toolWall}/browser-${state}-${width}-${theme}.png` })
    }
  })
}

/** The seam's grab is a step either side of its rule. Clipped by the pane, its
 * outer half was gone: a press just left of the line, where the cursor still
 * said "resize", landed on the chat and selected its text (K12). */
test('a press just outside the right seam\'s rule still resizes the pane', async ({ page }) => {
  // Wide enough that the pane has room to grow: at 1024 beside a full sidebar it is held at its minimum.
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/preview.html?frame-wall=conversation&frame-browser-driving=1&theme=light')
  await page.locator('[data-work-tool="browser"]').click()
  const panel = page.locator('[data-frame-region="right"]')
  const seam = page.getByRole('separator', { name: 'Resize the right panel' })
  const line = (await seam.boundingBox())!
  const y = line.y + line.height / 2
  const hits = await page.evaluate(({ x, y }) => [-3, -2, -1, 0, 1, 2, 3].map(step =>
    document.elementFromPoint(x + step, y)?.closest('[data-slot="panel-seam"]') !== null), { x: line.x + line.width / 2, y })
  expect(hits).toEqual([true, true, true, true, true, true, true])
  const before = (await panel.boundingBox())!.width
  const from = line.x + line.width / 2 - 3
  await page.mouse.move(from, y)
  await page.mouse.down()
  await page.mouse.move(from - 40, y, { steps: 6 })
  await page.mouse.up()
  await expect.poll(async () => (await panel.boundingBox())!.width).toBe(before + 40)
  expect(await page.evaluate(() => getSelection()?.toString() ?? '')).toBe('')
})
