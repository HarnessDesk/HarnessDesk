import { expect, test, type Page } from '@playwright/test'
import { openBox } from './composer-box'
import { openFrame } from './frame-contract-helpers'

const widestSplit = async (page: Page) => {
  const seam = page.getByRole('separator', { name: 'Resize the right panel' })
  await seam.focus()
  await seam.press('End')
}

test('a pending decision stays in reach when Changes takes the main area', async ({ page }) => {
  await openFrame(page, 'frame-wall=conversation&frame-browser-ask=browser', 'light', 1280)
  await page.locator('[data-work-tool="changes"]:visible').click()
  const dialog = page.locator('[data-frame-region="main"] [data-slot="approval-card"]')
  const allowTurn = { name: 'Allow for this turn', exact: true }
  const decision = page.getByRole('button', allowTurn)
  await expect(dialog.getByRole('button', allowTurn)).toBeVisible()
  await expect(decision).toHaveCount(1)
  await page.setViewportSize({ width: 760, height: 850 })
  const side = page.locator('[data-frame-region="right"]')
  const card = side.locator('[data-slot="approval-card"]')
  await expect(card).toBeVisible()
  await expect(decision).toHaveCount(1)
  await expect(card.getByText('Run JavaScript in the page', { exact: true })).toBeVisible()
  await expect(card.locator('[data-slot="approval-code"]')).toHaveText('document.title')
  const once = card.getByRole('button', allowTurn)
  await once.focus()
  await expect(once).toBeFocused()
  await expect(once).toBeInViewport()
  expect(await page.locator('[data-slot="fixed-shell"]').evaluate(node => node.scrollLeft)).toBe(0)
  await page.setViewportSize({ width: 1280, height: 850 })
  await expect(dialog.getByRole('button', allowTurn)).toBeVisible()
  await expect(decision).toHaveCount(1)
})

for (const theme of ['light', 'dark'] as const) {
  test(`browser permission keeps each pair of answers together in a narrow split in ${theme}`, async ({ page }) => {
    await openFrame(page, 'frame-wall=conversation&frame-browser-ask=resize', theme, 1280)
    const scope = page.locator('[data-slot="approval-card"][data-chat-request]')
    await expect(scope).toBeVisible()
    await expect(scope.getByText('Resize the page to 375 × 812 px', { exact: true })).toBeVisible()
    await expect(scope.getByText('It can read and change every site open in it, including sign-ins.', { exact: true })).toBeVisible()
    const actions = scope.locator('[data-part="decision-actions"]')
    const buttons = actions.getByRole('button')
    await expect(buttons).toHaveCount(4)
    for (const width of [560, 660]) {
      await test.step(`at a ${width}px pane width`, async () => {
        await scope.evaluate((node, width) => { node.style.width = `${width}px` }, width)
        const [deny, reason, conversation, once] = await buttons.evaluateAll(nodes => nodes.map(node => {
          const { x, y, width } = node.getBoundingClientRect()
          return { x, y, width, variant: (node as HTMLElement).dataset.variant }
        }))
        expect(deny!.y).toBe(reason!.y)
        expect(conversation!.y).toBe(once!.y)
        expect(once!.x).toBeGreaterThan(conversation!.x)
        expect(once!.width).toBeLessThan((await actions.boundingBox())!.width / 2)
        for (const button of [deny, reason, conversation, once]) expect(button!.variant).toBe('secondary')
      })
    }
  })
}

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

test('expanding Browser from the widest dock gives it more room immediately', async ({ page }) => {
  await openFrame(page, 'frame-wall=conversation', 'dark', 1440)
  await page.locator('[data-work-tool="browser"]:visible').click()
  const tool = page.locator('[data-frame-region="right"]')
  await widestSplit(page)
  const before = (await tool.boundingBox())!.width
  await tool.getByRole('button', { name: 'Swap pane into main' }).click()
  await expect.poll(async () => (await tool.boundingBox())!.width).toBeGreaterThan(before)
  await tool.getByRole('button', { name: 'Show Chat' }).click()
  await expect(page.getByRole('button', { name: 'Close Chat' })).toBeFocused()
  await page.getByRole('button', { name: 'Swap back' }).click()
  await expect.poll(async () => (await tool.boundingBox())!.width).toBe(before)
})

for (const theme of ['light', 'dark'] as const) test(`the model keeps its name and disclosure in the narrowest Browser split in ${theme}`, async ({ page }) => {
  await openFrame(page, 'frame-wall=conversation&frame-composer-values=1&frame-fix6-model=long', theme, 1280)
  await page.setViewportSize({ width: 1280, height: 840 })
  await page.locator('[data-work-tool="browser"]:visible').click()
  await widestSplit(page)
  await openBox(page)
  const track = page.locator('[data-composer-track="model"]:visible')
  const model = track.getByRole('button', { name: /GPT-6\.2-Sol/ })
  const label = model.locator('[data-role="row"]')
  const name = 'GPT-6.2-Sol with extended context for repository review'
  await expect(label).toHaveText(name)
  const words = await label.evaluate(node => ({ width: node.clientWidth, full: node.scrollWidth, overflow: getComputedStyle(node).textOverflow }))
  expect(words.width).toBeGreaterThan(20)
  expect(words.full).toBeGreaterThan(words.width)
  expect(words.overflow).toBe('ellipsis')
  const chevron = model.locator('svg.lucide-chevron-right')
  expect((await chevron.boundingBox())!.x + (await chevron.boundingBox())!.width).toBeLessThanOrEqual((await track.boundingBox())!.x + (await track.boundingBox())!.width + 1)
  await model.click()
  // The whole name, and the mark that says the agent starts on it.
  await expect(page.getByRole('menuitemradio', { name: `${name} Default`, exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(model).toBeFocused()
})

test('fenced code advertises horizontal scrolling at the widest docked split', async ({ page }) => {
  await openFrame(page, 'frame-wall=conversation&frame-long-code=1', 'dark', 1440)
  await page.locator('[data-work-tool="browser"]:visible').click()
  await widestSplit(page)
  const block = page.locator('[data-code-block]').filter({ hasText: 'END_OF_LINE' })
  const scroll = block.locator('[data-scroll-affordance]')
  await expect(scroll).toBeVisible()
  expect(await scroll.evaluate(node => node.scrollWidth - node.clientWidth)).toBeGreaterThan(0)
  await scroll.evaluate(node => { node.scrollLeft = node.scrollWidth })
  expect(await scroll.evaluate(node => node.scrollLeft + node.clientWidth)).toBeGreaterThanOrEqual(await scroll.evaluate(node => node.scrollWidth - 1))
  await expect(block.getByRole('button', { name: 'Copy this code' })).toBeInViewport()
})

test('the merge decision keeps its secondary actions together at 125% text size', async ({ page }) => {
  await openFrame(page, 'merge-back=uncommitted', 'light', 1280)
  const card = page.locator('[data-slot="decision-notice"]')
  await card.evaluate(node => {
    document.documentElement.style.zoom = '1.25'
    node.style.width = '310px'
  })
  const review = card.getByRole('button', { name: 'Review first' })
  const defer = card.getByRole('button', { name: 'Not now' })
  await expect(review).toBeVisible()
  await expect(defer).toBeVisible()
  expect((await review.boundingBox())!.y).toBe((await defer.boundingBox())!.y)
})

test('Background tasks keeps its heading and gives a long task name one line, whole once open', async ({ page }) => {
  await openFrame(page, 'frame-wall=conversation&frame-status=tasks-crowded', 'light', 1024)
  const card = page.getByRole('region', { name: 'Background tasks', exact: true })
  await expect(card.getByRole('button', { name: 'Clear', exact: true })).toBeVisible()
  const heading = card.locator('[title="Background tasks"]').last()
  await expect(heading).toBeVisible()
  expect(await heading.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
  const name = 'Check the storefront preview after rebuilding the checkout and refreshing the fixture'
  const label = card.getByText(name, { exact: true })
  const lines = () => label.evaluate(node => {
    const box = node.getBoundingClientRect(), row = node.closest('[data-tool-row-line]')!.getBoundingClientRect(), style = getComputedStyle(node)
    return { count: Math.round((box.height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)) / parseFloat(style.lineHeight)), inside: box.right <= row.right, whole: node.scrollWidth <= node.clientWidth + 1 }
  })
  expect(await lines()).toEqual({ count: 1, inside: true, whole: false })
  const fold = card.getByRole('button', { name: `Log for ${name}`, exact: true })
  await expect(fold).toHaveAttribute('title', new RegExp(name))
  await fold.click()
  const open = await lines()
  expect(open).toMatchObject({ inside: true, whole: true })
  expect(open.count).toBeGreaterThan(1)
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

test('Details leaves the conversation and turn actions reachable at 640px', async ({ page }) => {
  await openFrame(page, 'frame-wall=conversation', 'light', 640)
  const rail = page.locator('[data-frame-region="rail"]:visible')
  const main = page.locator('[data-frame-region="main"]:visible')
  await expect(rail).toBeVisible()
  const undo = main.getByRole('button', { name: 'Undo', exact: true }).last()
  await expect(undo).toBeVisible()
  const reading = (await main.boundingBox())!
  const details = (await rail.boundingBox())!
  expect(details.x >= reading.x + reading.width - 1 || details.y >= reading.y + reading.height - 1).toBe(true)
  await undo.click({ trial: true })
  await expect(rail).toBeVisible()
})
