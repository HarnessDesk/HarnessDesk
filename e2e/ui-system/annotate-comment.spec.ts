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
    await expect(field).toHaveCSS('color-scheme', 'light')
    await expect(field).toHaveCSS('overflow-y', 'hidden')
    await field.fill([...lines, 'Sixth line', 'Seventh line'].join('\n'))
    await expect(field).toHaveCSS('overflow-y', 'auto')
    await field.fill(lines.join('\n'))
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
  await pane.getByRole('button', { name: 'Size: Responsive' }).click()
  await page.getByRole('menuitemradio', { name: /^Mobile\b/ }).click()
  const preview = pane.locator('webview:visible')
  // The page takes the phone's shape, 375 by 812, a moment after the choice.
  await expect.poll(() => preview.evaluate(node => { const box = node.getBoundingClientRect(); return Math.round(box.height / box.width * 375) })).toBe(812)
  const before = await preview.boundingBox()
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
  expect(await preview.boundingBox()).toEqual(before)
  await bar.getByRole('button', { name: 'Stop annotating' }).press('Escape')
  await expect(bar).toBeHidden()
  expect(await preview.boundingBox()).toEqual(before)
  await expect(pane).toBeVisible()
  const annotate = pane.getByRole('button', { name: 'Annotate the page' })
  await expect(annotate).toHaveAttribute('aria-pressed', 'false')
  await expect(annotate).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(pane.locator('[data-slot="work-tools"]')).toHaveAttribute('data-open', 'false')
})

test('attaching a page comment keeps the guest steady and both remove targets inside the composer', async ({ page }) => {
  await page.addInitScript(() => {
    window.harnessdesk = {
      platform: 'fixture', openExternal: () => {}, setTitle: () => {}, onShortcut: () => () => {},
      browserReady: () => {},
      annotateInPage: async (_id, code) => code.includes('.list(') ? [{
        n: 1, kind: 'element',
        comment: 'Leave enough vertical space before the first checkout retry card so the heading and the explanation can both be read.',
        rect: { x: 10, y: 50, width: 100, height: 30 }, viewport: { width: 375, height: 812 },
      }] : true,
    }
  })
  await openFrame(page, 'frame-wall=conversation&frame-browser-attachments=1', 'dark', 1024)
  await page.locator('[data-work-tool="browser"]:visible').click()
  const panel = page.locator('[data-frame-region="right"]')
  const address = panel.getByRole('textbox', { name: 'Address', exact: true })
  await address.fill(new URL('/design.html', page.url()).href)
  await address.press('Enter')
  await panel.getByRole('button', { name: 'Size: Responsive' }).click()
  await page.getByRole('menuitemradio', { name: /^Mobile\b/ }).click()
  const guest = panel.locator('webview:visible')
  await guest.evaluate(node => {
    const image = document.createElement('canvas').toDataURL()
    Object.assign(node, {
      getWebContentsId: () => 1,
      getTitle: () => 'Checkout preview',
      getURL: () => node.getAttribute('src'),
      capturePage: async () => ({ toDataURL: () => image }),
    })
    node.dispatchEvent(new Event('dom-ready'))
  })
  const before = await guest.boundingBox()
  await panel.getByRole('button', { name: 'Annotate the page' }).click()
  const attach = panel.getByRole('button', { name: 'Add to message' })
  await expect(attach).toBeEnabled()
  expect(await guest.boundingBox()).toEqual(before)
  await attach.click()
  await expect(attach).toHaveCount(0)
  expect(await guest.boundingBox()).toEqual(before)

  const composer = page.locator('[data-slot="composer"]:visible')
  const comment = composer.getByRole('button', { name: /^Remove Page comment:/ })
  const image = composer.getByRole('button', { name: 'Remove Checkout preview — annotated', exact: true })
  const read = composer.getByRole('button', { name: /^Page comment:/ })
  await read.press('Enter')
  const note = page.getByRole('dialog', { name: 'Attached note' })
  await expect(note.getByText(/so the heading and the explanation can both be read\./)).toBeVisible()
  await note.getByRole('button', { name: 'Done' }).click()
  await expect(read).toBeFocused()
  await expect(comment).toBeVisible()
  await expect(image).toBeVisible()
  for (const [button, parent] of [[comment, '[data-slot="composer"]'], [image, '[data-slot="attachment"]']] as const) {
    expect(await button.evaluate((node, selector) => {
      const edge = node.closest(selector)!.getBoundingClientRect()
      const box = node.getBoundingClientRect()
      return box.left >= edge.left && box.right <= edge.right && box.top >= edge.top && box.bottom <= edge.bottom
    }, parent)).toBe(true)
    await button.click()
  }
  await expect(comment).toHaveCount(0)
  await expect(image).toHaveCount(0)
})
