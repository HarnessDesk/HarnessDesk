import { expect, test } from '@playwright/test'
import { pressAnswer } from './press-answer'

for (const theme of ['light', 'dark']) test(`a moved attempt offers another review and names both short commits in ${theme}`, async ({ page }) => {
  await page.goto('/preview.html?comparison-verdict=review-again')
  await page.getByRole('combobox', { name: 'theme', exact: true }).selectOption(theme)
  const frame = page.locator('[data-frame-id="comparison-review-again"]')
  await frame.getByRole('button', { name: 'Pick an attempt…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Pick the better attempt' })
  await dialog.getByRole('radio').filter({ hasText: 'Attempt A' }).click()
  await expect(dialog.getByRole('button', { name: 'Review again', exact: true })).toHaveCount(0)
  await dialog.getByRole('radio').filter({ hasText: 'Attempt B' }).click()
  await expect(dialog).toContainText('The review approved ccccccc, but this attempt has moved to bbbbbbb since.')
  await dialog.getByRole('radio').filter({ hasText: 'Approve and merge' }).click()
  await expect(dialog.getByRole('button', { name: 'I merged it', exact: true })).toBeVisible()
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  await page.screenshot({ path: `output/task-2320/review-again-${theme}.png`, animations: 'disabled' })
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  await dialog.getByRole('button', { name: 'Review again', exact: true }).click()
  await expect(dialog).toHaveCount(0)
})

for (const theme of ['light', 'dark'] as const) test(`a race that waits for a pick says so in one line over the shared box in ${theme}`, async ({ page }) => {
  await page.goto('/preview.html?comparison-verdict=person-choice')
  await page.getByRole('combobox', { name: 'theme', exact: true }).selectOption(theme)
  const frame = page.locator('[data-frame-id="comparison-person-choice"]')
  const waiting = frame.locator('[data-shared-composer] [data-comparison-waiting]')
  await expect(waiting).toHaveCount(1)
  await expect(waiting).toHaveRole('status')
  await expect(waiting).toContainText('Your pick is next')
  const strip = (await waiting.boundingBox())!, box = (await frame.locator('[data-shared-composer] [data-slot="composer"]').boundingBox())!
  expect(strip.height, 'one low line').toBe(36)
  expect([strip.x, strip.width], "the box's own width").toEqual([box.x, box.width])
  expect(strip.y + strip.height).toBeLessThanOrEqual(box.y)
  // Nothing goes on until it is answered, so it offers its answer and no way to put it away.
  await expect(waiting.getByRole('button')).toHaveText(['Pick an attempt…'])
  // Where one chat fits, the names over it say which attempt is which.
  await frame.locator('[data-side-by-side-container]').evaluate(node => { node.style.width = '700px' })
  const names = frame.locator('[data-slot="side-by-side-names"]').getByRole('tab')
  await expect(names).toHaveCount(2)
  await expect(names.nth(0)).toContainText(/^A/)
  await expect(names.nth(1)).toContainText(/^B/)
  await expect(frame.locator('[data-comparison-waiting]')).toBeVisible()
})

for (const theme of ['light', 'dark'] as const) {
  test(`the decision scrolls long recorded text above the shared composer in ${theme}`, async ({ page }) => {
    await page.goto('/preview.html?comparison-verdict=long-reason')
    await page.getByRole('combobox', {name:'theme', exact:true}).selectOption(theme)
    const frame = page.locator('[data-frame-id="comparison-long-reason"]')
    const decision = frame.locator('[data-slot="comparison-decision"]')
    await expect(decision).toContainText('The judge picked A')
    const grid = frame.locator('[data-slot="side-by-side-grid"]')
    const top = (await grid.boundingBox())!.y
    const words = decision.getByLabel('Judge reason')
    await expect(words).toHaveAttribute('tabindex','0')
    expect(await words.evaluate(node => {node.scrollTop=node.scrollHeight;return node.scrollHeight>node.clientHeight&&node.scrollTop>0})).toBe(true)
    await expect(decision.getByRole('button',{name:'Merge A into main'})).toBeVisible()
    expect((await grid.boundingBox())!.y).toBe(top)
    const textarea = frame.locator('[data-shared-composer] textarea')
    expect((await decision.boundingBox())!.y+(await decision.boundingBox())!.height).toBeLessThan((await textarea.boundingBox())!.y)
    const dock = frame.locator('[data-shared-composer]')
    expect(await dock.evaluate(node => node.scrollHeight <= node.clientHeight + 1)).toBe(true)
    const send = dock.getByRole('button', {name:'Send',exact:true})
    expect((await send.boundingBox())!.y+(await send.boundingBox())!.height).toBeLessThanOrEqual((await grid.boundingBox())!.y+(await grid.boundingBox())!.height)
  })
  test(`a browser tile reaches the bottom under the floating decision and composer in ${theme}`, async ({ page }) => {
    await page.goto('/preview.html?comparison-verdict=combined')
    await page.getByRole('combobox',{name:'theme',exact:true}).selectOption(theme)
    const frame=page.locator('[data-frame-id="comparison-combined"]')
    for(const width of [1200,841]) {
      await frame.locator('[data-side-by-side-container]').evaluate((node,px)=>{node.style.width=`${px}px`},width)
      const tiles=frame.locator('[data-slot="side-by-side-tile"]')
      await expect(tiles.nth(0).getByRole('button',{name:'Back to the conversation',exact:true})).toBeVisible()
      await expect(tiles.nth(0).locator('iframe')).toBeVisible()
      await expect(tiles.nth(0).locator(':scope > header')).toContainText('Picked')
      await expect(tiles.nth(1).locator(':scope > header')).toContainText('Not kept')
      await expect(tiles.nth(0).locator('[data-slot="tool-pane-header"]')).toHaveCount(0)
      await expect(tiles.nth(0).locator('[data-variant="address-slim"]')).toBeVisible()
      await expect.poll(() => tiles.nth(0).evaluate(tile => {
        const browser = tile.querySelector('iframe')!.closest('[data-slot="tool-pane"]')!
        return Math.abs(browser.getBoundingClientRect().bottom - tile.getBoundingClientRect().bottom)
      })).toBeLessThanOrEqual(1)
      await expect.poll(() => frame.evaluate(node =>
        node.querySelector('[data-mode="browser"]')!.getBoundingClientRect().bottom
          - node.querySelector('[data-shared-composer]')!.getBoundingClientRect().top,
      )).toBeGreaterThan(1)
      await frame.scrollIntoViewIfNeeded()
      expect(await frame.evaluate(node => {
        const dock = node.querySelector('[data-shared-composer]')!
        const decision = dock.querySelector('[data-slot="comparison-decision"]')!
        const shell = dock.querySelector('[data-slot="composer"]')!
        const grid = dock.parentElement!.getBoundingClientRect()
        const card = decision.getBoundingClientRect()
        const box = shell.getBoundingClientRect()
        const probe = document.createElement('div')
        probe.style.backgroundColor = 'var(--hd-background)'
        dock.append(probe)
        const decisionGround = getComputedStyle(probe).backgroundColor
        probe.style.backgroundColor = 'var(--hd-card)'
        const composerGround = getComputedStyle(probe).backgroundColor
        probe.remove()
        const through = (x: number, y: number) => {
          const hit = document.elementFromPoint(x, y)
          return hit !== null && !dock.contains(hit)
        }
        const onCard = (element: Element) => {
          const rect = element.getBoundingClientRect()
          return element.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
        }
        return {
          decisionSurface: getComputedStyle(decision).backgroundColor === decisionGround,
          composerSurface: getComputedStyle(shell).backgroundColor === composerGround,
          opaque: decisionGround !== 'rgba(0, 0, 0, 0)' && composerGround !== 'rgba(0, 0, 0, 0)',
          besideBrowser: through(grid.left + 10, box.top + box.height / 2),
          besideTranscript: through(grid.right - 10, box.top + box.height / 2),
          gap: box.top > card.bottom && through(card.left + card.width / 2, (card.bottom + box.top) / 2),
          decisionHit: onCard(decision),
          composerHit: onCard(shell),
        }
      })).toEqual({ decisionSurface: true, composerSurface: true, opaque: true, besideBrowser: true, besideTranscript: true, gap: true, decisionHit: true, composerHit: true })
      if (width === 1200) {
        await tiles.nth(0).frameLocator('iframe').getByRole('button', { name: 'Add a note' }).click()
        await expect(tiles.nth(0).frameLocator('iframe').getByText('1 note saved')).toBeVisible()
        await frame.locator('[data-shared-composer] textarea').fill('Compare the retry budget.')
        await tiles.nth(1).evaluate(tile => tile.addEventListener('click', () => tile.setAttribute('data-clicked-through-dock', ''), { once: true }))
        const point = await frame.evaluate(node => {
          const tile = node.querySelectorAll('[data-slot="side-by-side-tile"]')[1]!.getBoundingClientRect()
          const shell = node.querySelector('[data-shared-composer] [data-slot="composer"]')!.getBoundingClientRect()
          return { x: tile.right - 10, y: shell.top + shell.height / 2 }
        })
        await page.mouse.click(point.x, point.y)
        await expect(tiles.nth(1)).toHaveAttribute('data-clicked-through-dock', '')
      }
    }
    await pressAnswer(frame.getByRole('button',{name:'Keep B instead'}))
    await expect(frame.locator('[data-slot="comparison-decision"]')).toContainText('You picked B')
    await expect(frame.getByRole('button',{name:'Merge B into main'})).toBeEnabled()
  })
  test(`the tile header stays one line with its state and actions in ${theme}`, async ({ page }) => {
    await page.goto('/preview.html?comparison-verdict=approval')
    await page.getByRole('combobox',{name:'theme',exact:true}).selectOption(theme)
    const frame=page.locator('[data-frame-id="comparison-approval"]')
    await frame.locator('[data-side-by-side-container]').evaluate(node=>{node.style.width='841px'})
    const header=frame.locator('[data-slot="side-by-side-tile"]').nth(1).locator(':scope > header')
    await expect(header).toContainText('Waiting')
    await expect(header).toContainText('Not kept')
    await expect(header.getByRole('button',{name:'Show the browser',exact:true})).toBeVisible()
    expect(await header.evaluate(bar=>{
      const own=bar.getBoundingClientRect()
      return [...bar.querySelectorAll('[data-slot="chip"],button,[data-role="row"]')].every(node=>{const rect=node.getBoundingClientRect();return rect.top>=own.top&&rect.bottom<=own.bottom&&rect.right<=own.right})
    })).toBe(true)
  })
  test(`a saved merge becomes a summary and attempts can be restored in ${theme}`,async({page})=>{
    await page.goto('/preview.html?comparison-verdict=merged')
    await page.getByRole('combobox',{name:'theme',exact:true}).selectOption(theme)
    const frame=page.locator('[data-frame-id="comparison-merged"]')
    await expect(frame.locator('[data-slot="comparison-summary"]')).toContainText('A is in main')
    await expect(frame.locator('[data-slot="side-by-side-grid"]')).toHaveCount(0)
    await frame.getByRole('button',{name:'Show the attempts'}).click()
    await expect(frame.locator('[data-slot="side-by-side-grid"]')).toBeVisible()
    await expect(frame.locator('[data-slot="comparison-decision"]')).toHaveCount(0)
  })
  test(`a stopped Run cannot merge or change its pick in ${theme}`,async({page})=>{
    await page.goto('/preview.html?comparison-verdict=stopped')
    await page.getByRole('combobox',{name:'theme',exact:true}).selectOption(theme)
    const decision=page.locator('[data-slot="comparison-decision"]')
    await expect(decision).toContainText('The judge picked A')
    await expect(decision.getByRole('button',{name:/^Merge /})).toHaveCount(0)
    await expect(decision.getByRole('button',{name:'Refresh merge destination'})).toHaveCount(0)
    await expect(decision.getByRole('button',{name:'Compare changes'})).toBeEnabled()
    await expect(decision.getByRole('button',{name:'Keep B instead'})).toHaveCount(0)
  })
}

test('a long merge destination wraps inside the decision in a narrow pane', async ({ page }) => {
  await page.goto('/preview.html?comparison-verdict=combined')
  const card = page.locator('[data-slot="comparison-decision"]')
  const action = card.getByRole('button', { name: 'Merge A into main' })
  await expect(action).toBeEnabled()
  // Exercise the component with an unbroken ref and a pane narrower than the window.
  await card.evaluate(node => { node.style.maxWidth = '288px' })
  const label = 'Merge A into feature/' + '修正键盘焦点-repair'.repeat(14)
  await action.evaluate((node, text) => { node.textContent = text }, label)
  const longAction = card.getByRole('button', { name: label })
  expect(await longAction.evaluate(node => {
    const card = node.closest('[data-slot="comparison-decision"]')!
    return node.scrollHeight <= node.clientHeight + 1 && card.scrollWidth <= card.clientWidth + 1
      && node.getBoundingClientRect().right <= card.getBoundingClientRect().right
  })).toBe(true)
})
