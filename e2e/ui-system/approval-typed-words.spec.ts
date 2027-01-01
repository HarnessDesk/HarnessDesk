import { expect, test, type Locator, type Page } from '@playwright/test'
import { FRAME } from '../../packages/ui/src/design/frame'

import { selectFrameTab } from './frame-actions'

/**
 * Words typed as a request comes up belong to the message box.
 *
 * A card hears a key before it types, and hands the keyboard back to the box
 * at that moment. That the same key then types its letter into the box, and
 * not into nothing, is the browser's doing, so only a browser can say it.
 */
for (const theme of ['light', 'dark'] as const) {
  test(`a request above the message box takes nothing of a sentence, and answers after it (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(`/preview.html?frame-wall=conversation&frame-fix9-command-waiting=1&theme=${theme}`)
    const card = page.locator('[data-slot="conversation-dock"] [data-slot="approval-card"]')
    const composer = page.locator('[data-slot="composer-text"]').first()
    const numbers = card.locator('[data-slot="keycap"]')
    await expect(card).toBeFocused()
    await expect(numbers.first()).toBeVisible()

    await composer.click()
    await page.keyboard.type('2 more cart cases', { delay: 30 })
    await expect(composer).toHaveValue('2 more cart cases')
    await expect(card).toBeVisible()
    await composer.fill('')

    // A letter typed on the card goes back to the message box.
    await composer.focus()
    await card.focus()
    await page.keyboard.type('Bump 2 files, then 1 more', { delay: 30 })
    await expect(composer).toHaveValue('Bump 2 files, then 1 more')
    await expect(card).toBeVisible()
    // No digit answers now, and the card does not say that one does.
    await expect(composer).toBeFocused()
    await expect(numbers.first()).toBeHidden()

    // A message not sent yet keeps the keyboard, however long the pause.
    await page.waitForTimeout(2_500)
    await expect(composer).toBeFocused()

    // With the box empty the card has the keyboard again after a pause, and shows it.
    await composer.fill('')
    await expect(card).toBeFocused({ timeout: 6_000 })
    await expect(numbers.first()).toBeVisible()
    // A list goes on with a digit, which is not an answer: the next letter takes it along.
    await page.waitForTimeout(900)
    await page.keyboard.type('2. bump the version', { delay: 60 })
    await expect(composer).toHaveValue('2. bump the version')
    await expect(card).toBeVisible()

    // Answered in the middle of a sentence, it gives the keyboard back, and the sentence goes on.
    await card.getByRole('button', { name: 'Allow once', exact: true }).click()
    await expect(card).toBeHidden()
    await expect(composer).toBeFocused()
    await page.keyboard.type(' now', { delay: 30 })
    await expect(composer).toHaveValue('2. bump the version now')
  })
}

/**
 * A chat and its request need not stand together, so the message box is found
 * by its chat, wherever in the window it is.
 */
const editor = 'frame-wall=conversation&frame-approval-dock=command&frame-no-queue&frame-editor=source&frame-approval-arrival=1'
const arrive = (page: Page) => page.evaluate(() => { window.dispatchEvent(new Event('preview:request-edit')) })
const places: readonly { where: string; url: string; frame?: string; box: string; open?: (page: Page) => Promise<void>; arrives?: true }[] = [
  { where: 'a chat alone', url: 'frame-wall=conversation&frame-approval-dock=command&frame-no-queue&frame-approval-arrival=1', box: '[data-slot="conversation-dock"]', arrives: true },
  { where: 'Editor mode', url: editor, box: '[data-frame-region="right"]', arrives: true },
  { where: 'Side by side', url: 'isolate&side-by-side&approval-dock', frame: '[data-frame-id="side-by-side-two"]', box: '[data-shared-composer]',
    open: page => page.locator('[data-frame-id="side-by-side-two"] [data-side-by-side-container]').evaluate(node => { node.style.height = '680px' }) },
  { where: 'a tile that fills the grid', url: 'isolate&side-by-side&approval-dock', frame: '[data-frame-id="side-by-side-two"]', box: '[data-slot="side-by-side-tile"][data-expanded]',
    open: async page => {
      await page.getByRole('button', { name: 'Beta actions' }).first().click()
      await page.getByRole('menuitem', { name: 'Expand Beta' }).click()
    } },
  { where: 'the Team page', url: 'frame-wall=team&frame-fix8-stop=1', box: '[data-frame-region="main"]', open: page => selectFrameTab(page, 'room') },
  { where: 'a Team member’s chat', url: 'frame-wall=team&frame-fix8-stop=1', box: '[data-frame-region="main"]',
    open: async page => {
      await selectFrameTab(page, 'room')
      await page.locator('[data-slot="approval-card"]').getByRole('button', { name: 'Open conversation' }).click()
      await expect(page.locator('[data-chat-request]')).toBeVisible()
    } },
]
for (const { where, url, frame, box, open, arrives } of places) for (const words of ['2 more cart cases', 'also check the cart']) {
  test(`"${words}" typed as a request comes up is the message: ${where}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`/preview.html?${url}`)
    const scope = frame ? page.locator(frame) : page.locator('body')
    await open?.(page)
    const card = scope.locator('[data-slot="approval-card"]').filter({ visible: true })
    const composer = scope.locator(`${box} [data-slot="composer-text"]`).filter({ visible: true })
    if (!arrives) await expect(card).toBeVisible()
    await composer.click()
    if (arrives) {
      await arrive(page)
      await expect(card).toBeFocused()
    }
    // Long enough for a digit on the card to be taken as an answer.
    await page.waitForTimeout(1_500)
    await page.keyboard.type(words, { delay: 40 })
    await expect(composer).toHaveValue(words)
    await page.waitForTimeout(700)
    await expect(card).toBeVisible()
    await expect(composer).toBeFocused()
  })
}

test('a digit alone still answers a request that stands apart from its chat', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/preview.html?${editor}`)
  const card = page.locator('[data-chat-request]')
  await page.locator('[data-frame-region="right"] [data-slot="composer-text"]').click()
  await arrive(page)
  await expect(card).toBeFocused()
  await page.waitForTimeout(1_500)
  await page.keyboard.press('2')
  await expect(card).toHaveCount(0)
})

/**
 * The keyboard belongs to the words that are being written. A card gets it only
 * when the person goes there.
 */
const list = async (page: Page, composer: Locator) => {
  await composer.click()
  await page.keyboard.type('1. check the empty cart', { delay: 15 })
  await page.keyboard.press('Shift+Enter')
  await page.waitForTimeout(1_100)
  await page.keyboard.type('2. check the totals', { delay: 60 })
  await page.waitForTimeout(600)
  await expect(composer).toHaveValue('1. check the empty cart\n2. check the totals')
  await expect(composer).toBeFocused()
}

test('a list typed after a look at the card stays in the box as the box grows over the card’s room', async ({ page }) => {
  test.setTimeout(120_000)
  let folded = 0
  for (const height of [300, 310, 320, 330, 340, 350, 360]) {
    await page.setViewportSize({ width: 480, height: height + FRAME.bar.height })
    await page.goto('/preview.html?frame-wall=conversation&frame-sidebar-hidden=1&frame-approval-dock=kind-command&frame-no-queue')
    await page.evaluate(() => document.fonts.ready)
    const card = page.locator('[data-chat-request]')
    const review = page.locator('[data-slot="approval-review"]')
    await page.waitForTimeout(800)
    if (!await card.isVisible()) continue
    await card.getByText('pnpm test', { exact: true }).click()
    await list(page, page.locator('[data-slot="composer-text"]'))
    // It gives way to the box and folds, as one nobody pressed does.
    await expect(card.getByRole('button', { name: 'Back', exact: true })).toHaveCount(0)
    if (await review.isVisible()) folded += 1
    await expect(card).toHaveCount(1)
  }
  expect(folded).toBeGreaterThan(0)
})

test('the same in four tiles, over the box they share', async ({ page }) => {
  test.setTimeout(120_000)
  let folded = 0
  // Around the height where two written lines take the card's last room: every row over the tiles is part of it,
  // and the box rests as one line and opens over the air it keeps.
  for (const height of [670, 675, 680, 685, 690, 695]) {
    await page.setViewportSize({ width: 1180, height: 1_100 })
    await page.goto('/preview.html?isolate&side-by-side&approval-dock=4')
    await page.evaluate(() => document.fonts.ready)
    const frame = page.locator('[data-frame-id="side-by-side-four"]')
    await frame.locator('[data-side-by-side-container]').evaluate((node, px) => { node.style.height = `${px}px` }, height)
    const tile = frame.locator('[data-slot="side-by-side-tile"][aria-label="Beta"]')
    const card = tile.locator('[data-chat-request]')
    // The Team keeps the draft of the height before.
    const composer = frame.locator('[data-shared-composer] [data-slot="composer-text"]')
    await composer.fill('')
    await page.waitForTimeout(1_300)
    if (!await card.isVisible()) continue
    await card.getByText('pnpm test', { exact: true }).click()
    await list(page, composer)
    await expect(card.getByRole('button', { name: 'Back', exact: true })).toHaveCount(0)
    if (await tile.locator('[data-slot="approval-review"]').isVisible()) folded += 1
    await expect(card).toHaveCount(1)
  }
  expect(folded).toBeGreaterThan(0)
})

test('words begun in Review own the digits after them, and Backspace takes a letter back', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 280 })
  await page.goto('/preview.html?frame-wall=conversation&frame-sidebar-hidden=1&frame-approval-dock=kind-asks-command&frame-no-queue')
  const card = page.locator('[data-chat-request]')
  const composer = page.locator('[data-slot="composer-text"]')
  await page.locator('[data-slot="approval-review"]').click()
  await page.locator('[data-part="decision-evidence"]').evaluate(node => { node.scrollTop = node.scrollHeight })
  await page.waitForTimeout(800)
  await card.locator('pre').click()
  await expect(card.locator('[data-slot="keycap"]').first()).toBeAttached()
  await page.keyboard.type('addd', { delay: 40 })
  await page.waitForTimeout(1_300)
  await page.keyboard.press('Backspace')
  await page.keyboard.type(' ')
  await expect(card).toHaveAttribute('data-words', '')
  await page.waitForTimeout(1_300)
  await page.keyboard.type('2 more cases', { delay: 60 })
  await page.waitForTimeout(700)
  await expect(card).toBeVisible()
  await card.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(composer).toHaveValue('add 2 more cases')
})

test('the numbers are gone from the answers while words stand in the message box', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/preview.html?frame-wall=conversation&frame-fix9-command-waiting=1')
  const card = page.locator('[data-chat-request]')
  const composer = page.locator('[data-slot="composer-text"]').first()
  const numbers = card.locator('[data-slot="keycap"]')
  await expect(card).toBeFocused()
  await expect(numbers.first()).toBeVisible()
  await composer.fill('add a case')
  await card.focus()
  await expect(card).toBeFocused()
  await expect(numbers.first()).toBeHidden()
  await expect(numbers.last()).toBeHidden()
  await composer.fill('')
  await card.focus()
  await expect(numbers.first()).toBeVisible()
})
