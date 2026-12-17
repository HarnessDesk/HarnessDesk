import { expect, test } from '@playwright/test'
import { openFrame } from './frame-contract-helpers'

test('a pending decision stays in reach when Changes takes the main area', async ({ page }) => {
  await openFrame(page, 'frame-wall=conversation&frame-browser-ask=browser', 'light', 1280)
  await page.locator('[data-work-tool="changes"]:visible').click()
  const dialog = page.locator('[data-frame-region="main"]').getByRole('dialog')
  const allowOnce = { name: 'Allow once', exact: true }
  const decision = page.getByRole('button', allowOnce)
  await expect(dialog.getByRole('button', allowOnce)).toBeVisible()
  await expect(decision).toHaveCount(1)
  await page.setViewportSize({ width: 760, height: 850 })
  const side = page.locator('[data-frame-region="right"]')
  const card = side.locator('[data-slot="approval-card"]')
  await expect(card).toBeVisible()
  await expect(decision).toHaveCount(1)
  await expect(card.getByText('Run JavaScript in the page', { exact: true })).toBeVisible()
  await expect(card.locator('[data-slot="approval-code"]')).toHaveText('document.title')
  const once = card.getByRole('button', allowOnce)
  await once.focus()
  await expect(once).toBeFocused()
  await expect(once).toBeInViewport()
  expect(await page.locator('[data-slot="fixed-shell"]').evaluate(node => node.scrollLeft)).toBe(0)
  await page.setViewportSize({ width: 1280, height: 850 })
  await expect(dialog.getByRole('button', allowOnce)).toBeVisible()
  await expect(decision).toHaveCount(1)
})

test('closing Chat after a swap gives the open Browser the reading width', async ({ page }) => {
  await openFrame(page, 'frame-wall=conversation', 'light', 1440)
  await page.locator('[data-work-tool="browser"]:visible').click()
  const tool = page.locator('[data-frame-region="right"]')
  await tool.getByRole('textbox', { name: 'Address' }).fill('https://example.com/preview')
  await page.route('https://example.com/preview', route => route.fulfill({ body: 'Preview' }))
  await tool.getByRole('textbox', { name: 'Address' }).press('Enter')
  await tool.getByRole('button', { name: 'Swap pane into main' }).click()
  const chat = page.locator('[data-frame-region="main"]')
  const before = (await tool.boundingBox())!.width
  await chat.getByRole('button', { name: 'Close Chat' }).click()
  await expect(chat).toBeHidden()
  await expect(tool.getByRole('textbox', { name: 'Address' })).toHaveValue('https://example.com/preview')
  await expect.poll(async () => (await tool.boundingBox())!.width).toBeGreaterThan(before)
  await tool.getByRole('button', { name: 'Show Chat' }).click()
  await expect(chat).toBeVisible()
  await expect(chat.getByRole('button', { name: 'Close Chat' })).toBeFocused()
})

test('Background tasks keeps its heading and wraps a long task name beside Clear', async ({ page }) => {
  await openFrame(page, 'frame-wall=conversation&frame-status=tasks-crowded', 'light', 1024)
  const card = page.getByRole('region', { name: 'Background tasks', exact: true })
  await expect(card.getByRole('button', { name: 'Clear', exact: true })).toBeVisible()
  const heading = card.locator('[title="Background tasks"]').last()
  await expect(heading).toBeVisible()
  expect(await heading.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
  const label = card.getByText('Check the storefront preview after rebuilding the checkout and refreshing the fixture', { exact: true })
  await expect(label).toBeVisible()
  expect(await label.evaluate(node => {
    const box = node.getBoundingClientRect()
    const row = node.closest('[data-slot="inspector-row"]')!.getBoundingClientRect()
    return box.right <= row.right && node.scrollHeight <= node.clientHeight + 1 && node.scrollWidth <= node.clientWidth + 1
      && box.height > parseFloat(getComputedStyle(node).lineHeight)
  })).toBe(true)
})

for (const [tool, name] of [['browser', 'Browser'], ['terminal', 'Terminal']]) {
  test(`closing the last ${name} tool tab returns the conversation width`, async ({ page }) => {
    await openFrame(page, 'frame-wall=conversation', 'light', 1440)
    await page.locator(`[data-work-tool="${tool}"]:visible`).click()
    const panel = page.locator('[data-frame-region="right"]')
    const chat = page.locator('[data-frame-region="main"]')
    await expect(panel).toBeVisible()
    const before = (await chat.boundingBox())!.width
    await panel.getByRole('button', { name: 'Close selected tab', exact: true }).click()
    await expect(panel).toBeHidden()
    await expect.poll(async () => (await chat.boundingBox())!.width).toBeGreaterThan(before)
  })
}
