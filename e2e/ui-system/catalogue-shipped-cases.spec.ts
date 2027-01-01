import { expect, test } from '@playwright/test'

const caseLabel = (page: import('@playwright/test').Page, label: string) =>
  page.getByText(label, { exact: true }).locator('..')

test('approval titles and body copy share their leading edge', async ({ page }) => {
  await page.goto('/design.html?view=room-side-by-side')
  const waiting = caseLabel(page, 'room — Side by side · two members, waiting for you')
  const dialog = waiting.getByRole('region', { name: 'Run this command?' })
  // The box they share rests as one line, so the tile has the room for the whole request.
  await expect(waiting.getByRole('button', { name: 'Review', exact: true })).toBeHidden()
  await expect(dialog).toBeVisible()
  const offset = await dialog.evaluate(surface => {
    const title = surface.querySelector('h2')!.getBoundingClientRect()
    const body = surface.querySelector('[data-slot="approval-reason"]')!.getBoundingClientRect()
    return Math.abs(title.left - body.left)
  })
  expect(offset).toBeLessThan(1)

  await page.goto('/preview.html?board-tool-approvals')
  const docked = page.locator('[data-frame-id="board-tool-approval-always"] [data-slot="approval-card"]')
  await expect(docked).toBeVisible()
  const dockedOffset = await docked.evaluate(surface => Math.abs(
    surface.querySelector('h2')!.getBoundingClientRect().left -
    surface.querySelector('[data-slot="approval-reason"]')!.getBoundingClientRect().left,
  ))
  expect(dockedOffset).toBeLessThan(1)
})

for (const width of [256, 320]) test(`a ${width}px waiting tile keeps its member name on one line`, async ({ page }) => {
  await page.goto('/design.html?view=room-side-by-side')
  const narrow = caseLabel(page, 'room — Side by side · narrow tabs with a waiting mark')
  const tile = narrow.locator('[data-slot="side-by-side-tile"][aria-label="Beta"]')
  await expect(tile).toBeVisible()
  if (width === 256) await tile.evaluate(element => {
    (element.parentElement!.parentElement as HTMLElement).style.width = '256px'
  })
  await page.evaluate(async () => { await document.fonts.ready })
  await expect.poll(() => tile.evaluate(element => element.getBoundingClientRect().width)).toBe(width)
  // The tile's chosen identity is its nickname; the reusable Agent is a separate fact.
  // Where one chat fits, the names over it are its head: the tile draws no second one.
  // (A waiting approval card inside the tile has a header of its own.)
  await expect(tile.locator('header[data-slot="bar"]')).toHaveCount(0)
  const header = narrow.locator('[data-slot="side-by-side-names"]')
  const lines = await header.getByRole('tab', { name: 'Beta' }).getByText('Beta', { exact: true }).evaluate(element => {
    const range = document.createRange()
    range.selectNodeContents(element)
    return new Set([...range.getClientRects()].map(rect => rect.top)).size
  })
  expect(lines).toBe(1)
  expect(await header.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
})

test('the catalogue renders shipped composer slots and Side by side cases', async ({ page }) => {
  await page.goto('/design.html?view=composer-fixed-slots')
  await expect(page.locator('[data-composer-layout="live"] [data-composer-track="model"]').first()).toBeVisible()

  await page.goto('/design.html?view=room-side-by-side')
  const pressed=caseLabel(page,'Team bar — Side by side · pressed')
  const toggle=pressed.getByRole('button',{name:'Side by side',exact:true})
  await expect(toggle).toHaveAttribute('aria-pressed','true')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed','false')
  const refused=caseLabel(page,'Team bar — Side by side · disabled with its reason')
  const disabled=refused.getByRole('button',{name:'Side by side',exact:true})
  await expect(disabled).toBeDisabled()
  await expect(disabled).toHaveAttribute('title','Seat an Agent to show conversations side by side')
  await expect(refused.locator('[data-slot="list-row-subtitle"]')).toHaveCount(0)

  const two = caseLabel(page, 'room — Side by side · two members, grid without a composer')
  await expect(two.locator('[data-slot="side-by-side-tile"]')).toHaveCount(2)
  await expect(two.locator('[data-slot="composer"]')).toHaveCount(0)
  await expect(two.locator('[data-slot="approval-card"]')).toHaveCount(0)

  const four = caseLabel(page, 'room — Side by side · four members, tile states and ceiling')
  await expect(four.locator('[data-slot="side-by-side-tile"]')).toHaveCount(4)
  const tile = (nickname: string) => four.locator(`[data-slot="side-by-side-tile"][aria-label="${nickname}"]`)
  await expect(tile('Alpha').getByText('Working', { exact: true })).toBeVisible()
  await expect(tile('Alpha').getByText('Edit', { exact: true })).toBeVisible()
  await expect(four.locator('[data-slot="approval-card"]')).toHaveCount(0)
  await expect(tile('Beta').getByText('Done', { exact: true })).toBeVisible()
  await expect(tile('Gamma').getByText('Stopped', { exact: true })).toBeVisible()
  await expect(tile('Delta').getByText(/Working|Waiting for you|Done|Stopped/)).toHaveCount(0)
  // A ready member is a conversation nobody has used yet, not one whose messages failed to restore.
  await expect(tile('Delta').getByText('Nothing to show')).toHaveCount(0)
  await expect(tile('Delta').getByText('What should we build?')).toBeVisible()

  const narrow = caseLabel(page, 'room — Side by side · narrow tabs')
  await expect(narrow.getByRole('tablist', { name: 'Side by side tiles' })).toBeVisible()
  await expect(narrow.getByRole('tab')).toHaveCount(4)
  await expect(narrow.locator('[data-slot="approval-card"]')).toHaveCount(0)
})

test('the waiting grid case renders the shipped card and badge', async ({ page }) => {
  await page.goto('/design.html?view=room-side-by-side')
  const waiting = caseLabel(page, 'room — Side by side · two members, waiting for you')
  await expect(waiting.locator('[data-slot="side-by-side-tile"]')).toHaveCount(2)
  const beta = waiting.locator('[data-slot="side-by-side-tile"][aria-label="Beta"]')
  await expect(beta.getByText('Waiting', { exact: true })).toBeVisible()
  await expect(beta.getByText('Run this command?', { exact: true }).filter({ visible: true })).toBeVisible()
  // It stands whole in its tile: what is asked, where, and the answers.
  const card = beta.getByRole('region', { name: 'Run this command?' })
  await expect(card.getByText('pnpm test', { exact: true })).toBeVisible()
  await expect(card.getByText('/workspace/demo-client', { exact: false })).toBeVisible()
  for (const name of ['Decline', 'Decline with a reason…', 'Allow once']) await expect(card.getByRole('button', { name, exact: true })).toBeVisible()
  await expect(beta.getByRole('button', { name: 'Review', exact: true })).toBeHidden()
})

test('the waiting tab case renders the shipped mark and card', async ({ page }) => {
  await page.goto('/design.html?view=room-side-by-side')
  const waitingTabs = caseLabel(page, 'room — Side by side · narrow tabs with a waiting mark')
  await expect(waitingTabs.getByRole('tab', { name: 'Beta waiting for you' }).getByLabel('waiting for you')).toBeVisible()
  await expect(waitingTabs.getByRole('region', { name: 'Run this command?' })).toBeVisible()
})

test('the catalogue renders refused and partial TurnFiles states', async ({ page }) => {
  await page.goto('/design.html?view=code')
  const refused = caseLabel(page, 'Undo refused: the unrecoverable file is named and the rest can be put back')
  await expect(refused).toBeVisible()
  await expect(refused.getByRole('button', { name: 'Undo the rest' })).toBeVisible()
  await expect(refused.getByRole('button', { name: /empty\.tsdeleted/ })).toBeVisible()
  await expect(page.getByText('Cannot put back /workspace/src/empty.ts: the runtime recorded no content for it. Nothing was changed.')).toBeVisible()

  const partial = caseLabel(page, 'partial Undo: Close stays greyed until the half changed turn is resolved')
  await expect(partial).toBeVisible()
  await expect(partial.getByRole('button', { name: 'Undo' })).toBeVisible()
  await expect(partial.getByRole('button', { name: 'Close' })).toBeDisabled()
})
