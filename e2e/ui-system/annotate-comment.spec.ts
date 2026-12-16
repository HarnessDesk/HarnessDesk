import { expect, test } from '@playwright/test'

import { ANNOTATE_SOURCE, annotateCall } from '../../packages/ui/src/lib/annotate'
import { openFrame } from './frame-contract-helpers'

for (const width of [300, 800]) {
  test(`five lines of page comment fit at ${width}px`, async ({ page }) => {
    const height = 320
    await page.setViewportSize({ width, height })
    await page.setContent('<button style="position:fixed;right:12px;bottom:12px">Page target</button>')
    const target = (await page.getByRole('button', { name: 'Page target' }).boundingBox())!
    await page.evaluate(ANNOTATE_SOURCE)
    await page.evaluate(annotateCall('start'))
    await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2)

    const field = page.getByPlaceholder('Add a comment…')
    await expect(field).toBeFocused()
    const lines = ['First line', 'Second line', 'Third line', 'Fourth line', 'Fifth line']
    for (const [index, line] of lines.entries()) {
      if (index > 0) await page.keyboard.press('Shift+Enter')
      await page.keyboard.type(line)
    }
    await expect(field).toHaveValue(lines.join('\n'))
    const add = page.getByRole('button', { name: 'Add comment', exact: true })
    const bubble = field.locator('..')
    for (const element of [bubble, add]) {
      const { x, y, width: w, height: h } = (await element.boundingBox())!
      expect(x).toBeGreaterThanOrEqual(0)
      expect(y).toBeGreaterThanOrEqual(0)
      expect(x + w).toBeLessThanOrEqual(width)
      expect(y + h).toBeLessThanOrEqual(height)
    }
    const box = (await bubble.boundingBox())!
    expect(box.y + box.height).toBeLessThanOrEqual(target.y)
    await add.click()
    await expect(field).toBeHidden()
  })
}

test('the annotation bar keeps its actions inside a 320px pane', async ({ page }) => {
  await page.addInitScript(() => {
    window.harnessdesk = {
      platform: 'fixture', openExternal: () => {}, setTitle: () => {}, onShortcut: () => () => {},
      browserReady: () => {}, annotateInPage: async () => null,
    }
  })
  await openFrame(page, 'frame-wall=conversation', 'light')
  await page.locator('[data-work-tool="browser"]').click()
  const pane = page.locator('[data-frame-region="right"]')
  const seam = page.getByRole('separator', { name: 'Resize the right panel' })
  const handle = (await seam.boundingBox())!
  const initialWidth = (await pane.boundingBox())!.width
  const x = handle.x + handle.width / 2
  const y = handle.y + handle.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + initialWidth - 320, y, { steps: 6 })
  await page.mouse.up()
  await expect.poll(async () => (await pane.boundingBox())!.width).toBe(320)

  const address = pane.getByRole('textbox', { name: 'Address', exact: true })
  await address.fill(new URL('/design.html', page.url()).href)
  await address.press('Enter')
  await pane.getByRole('button', { name: 'Annotate the page' }).click()
  const bar = pane.locator('[data-slot="tool-pane-bar"][data-variant="annotate"]')
  await expect(bar.getByRole('button', { name: 'Add to message' })).toBeVisible()
  await expect(bar.locator('[data-annotation-hint]')).toBeHidden()
  const fits = await bar.evaluate(node => {
    const bounds = node.getBoundingClientRect()
    return Array.from(node.querySelectorAll('button')).every(button => {
      const box = button.getBoundingClientRect()
      return box.left >= bounds.left && box.right <= bounds.right && box.top >= bounds.top && box.bottom <= bounds.bottom
    })
  })
  expect(fits).toBe(true)
  await bar.getByRole('button', { name: 'Stop annotating' }).press('Escape')
  await expect(bar).toBeHidden()
  await expect(pane).toBeVisible()
  const annotate = pane.getByRole('button', { name: 'Annotate the page' })
  await expect(annotate).toHaveAttribute('aria-pressed', 'false')
  await expect(annotate).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(pane.locator('[data-slot="work-tools"]')).toHaveAttribute('data-open', 'false')
})
