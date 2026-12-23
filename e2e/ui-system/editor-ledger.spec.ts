import { expect, test } from '@playwright/test'
import { openFrame } from './frame-contract-helpers'

for (const theme of ['light', 'dark'] as const) {
  test(`Explorer keeps file endings and Go to file shows what Return opens in ${theme}`, async ({ page }) => {
    await openFrame(page, 'frame-wall=conversation&frame-editor-mode=ledger', theme, 1280)
    await page.getByRole('radio', { name: 'All', exact: true }).click()
    for (const end of ['client', 'server']) {
      const name = `Storefront-release-candidate-${end}`
      const row = page.getByRole('button', { name, exact: true })
      await expect(row).toHaveAttribute('title', `/work/storefront-branch/${name}`)
      const suffix = row.locator('[data-part="tail"]')
      await expect(suffix).toContainText(end)
      expect(await suffix.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    }
    const file = page.getByRole('button', { name: 'checkout.ts', exact: true })
    const head = file.locator('[data-part="head"]')
    expect(await head.evaluate(node => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight)).toBe(true)
    await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click()
    await page.getByRole('button', { name: 'Open file', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Go to file' })
    const field = dialog.getByRole('searchbox')
    const announcement = dialog.getByRole('status')
    await field.fill('missing-file-name')
    await expect(announcement).toHaveText('No files match.')
    await field.fill('.ts')
    await expect(dialog.locator('button[aria-current]')).toHaveAccessibleName('src/auth.ts')
    await expect(announcement).toContainText('src/auth.ts')
    await field.press('ArrowDown')
    await expect(announcement).toContainText('src/checkout.ts')
    await expect(field).toBeFocused()
    await expect(dialog.locator('button[aria-current]')).toHaveAccessibleName('src/checkout.ts')
    await field.press('Enter')
    await expect(page.getByRole('tab', { name: 'checkout.ts', exact: true })).toBeVisible()
  })

  test(`delimited files scroll within Preview without fragmenting identifiers in ${theme}`, async ({ page }) => {
    await openFrame(page, 'frame-wall=conversation&frame-editor-mode=ledger', theme, 1024)
    await page.keyboard.press('Meta+p')
    const field = page.getByRole('searchbox', { name: 'Find a file' })
    await field.fill('ledger')
    await expect(page.getByRole('dialog').getByText('ledger.tsv', { exact: true })).toBeVisible()
    await field.press('Enter')
    const main = page.locator('[data-slot="editor-main"]')
    const table = main.getByRole('table')
    await expect(table).toBeVisible()
    for (const width of [1024, 1280, 1512]) {
      await page.setViewportSize({ width, height: 800 })
      const bounds = await table.evaluate(node => {
        const box = node.parentElement!
        const row = node.querySelector('tbody tr')!
        const lines = [...row.querySelectorAll('td')].map(cell => {
          const range = new Range()
          range.selectNodeContents(cell.querySelector('span') ?? cell)
          return new Set([...range.getClientRects()].map(box => Math.round(box.top))).size
        })
        return { lines, scroll: box.scrollWidth > box.clientWidth, overflow: document.documentElement.scrollWidth - innerWidth }
      })
      expect(bounds.overflow).toBe(0)
      expect(bounds.scroll).toBe(true)
      for (const column of [0, 2, 3, 4, 5]) expect(bounds.lines[column]).toBe(1)
    }
    await expect(main.locator('[data-slot="table-container"]')).toHaveAttribute('data-scroll-affordance', '')
    const last = table.getByRole('rowheader', { name: '40', exact: true })
    const edge = await last.evaluate(node => node.getBoundingClientRect().left)
    await table.evaluate(node => node.parentElement!.scrollTo(node.scrollWidth, node.scrollHeight))
    await expect(last).toBeInViewport()
    expect(await last.evaluate(node => node.getBoundingClientRect().left)).toBeCloseTo(edge, 0)
    await expect(table.getByRole('columnheader', { name: 'detail' })).toBeInViewport()
    await expect(table.locator('tbody tr:last-child td:last-child')).toBeInViewport()
    await main.getByText('Source', { exact: true }).click()
    await expect(main.locator('.cm-content')).toContainText('#2713 MERGED')
    const reopen = async (path: string) => {
      await page.keyboard.press('Meta+p')
      await field.fill(path)
      await expect(page.getByRole('dialog').getByText(path, { exact: true })).toBeVisible()
      await field.press('Enter')
      await expect(field).toHaveCount(0)
    }
    await reopen('ledger.tsv')
    await expect(main.getByRole('radio', { name: 'Source', exact: true })).toBeChecked()
    // The clean table has no diff. Choose Changes on a modified file.
    await reopen('src/checkout.ts')
    const changes = main.getByRole('radio', { name: /^Changes/ })
    await changes.click()
    await reopen('src/checkout.ts')
    await expect(changes).toBeChecked()
  })
}

for (const theme of ['light', 'dark'] as const) {
  test(`Quick Open reveals the file behind a narrow Conversation and retains its draft in ${theme}`, async ({ page }) => {
    await openFrame(page, 'frame-wall=conversation&frame-editor-mode=ledger', theme, 720)
    await page.setViewportSize({ width: 720, height: 520 })
    const composer = page.locator('[data-frame-region="right"] textarea:visible')
    await composer.fill('Review row 40')
    await page.keyboard.press('Meta+p')
    const search = page.getByRole('searchbox', { name: 'Find a file' })
    await search.fill('ledger')
    await expect(page.getByRole('dialog').getByText('ledger.tsv', { exact: true })).toBeVisible()
    await search.press('Enter')
    await expect(page.getByRole('table', { name: 'File contents as a table' })).toBeVisible()
    await expect(page.getByRole('tab', { name: 'ledger.tsv', exact: true })).toBeFocused()
    await page.locator('[data-slot="editor-main"]').getByText('Source', { exact: true }).click({ trial: true })
    await page.locator('[data-work-tool="conversation"]:visible').click()
    await expect(composer).toHaveValue('Review row 40')
    await page.getByRole('button', { name: 'Back to editor', exact: true }).click()
    await expect(page.getByRole('table', { name: 'File contents as a table' })).toBeVisible()
  })
}

for (const theme of ['light', 'dark'] as const) {
  test(`a short conversation stays at the top until Jump to latest in ${theme}`, async ({ page }) => {
    await openFrame(page, 'frame-wall=conversation&frame-editor-mode=ledger', theme, 720)
    await page.setViewportSize({ width: 720, height: 520 })
    const transcript = page.locator('[data-live-transcript]:visible')
    await expect(transcript).toBeVisible()
    await expect.poll(() => transcript.evaluate(node => node.scrollTop)).toBeGreaterThan(0)
    const range = await transcript.evaluate(node => node.scrollHeight - node.clientHeight)
    expect(range).toBeLessThan(120)
    await transcript.hover()
    const step = async (pixels: number) => {
      // Wait for each gesture to finish so follow has a chance to run between steps.
      const gesture = await transcript.evaluateHandle(node => ({
        ended: new Promise<void>(resolve => node.addEventListener('scrollend', () => resolve(), { once: true })),
      }))
      await page.mouse.wheel(0, pixels)
      await gesture.evaluate(step => step.ended)
      await gesture.dispose()
    }
    expect(range).toBeGreaterThan(40)
    await step(-20)
    await expect(page.getByRole('button', { name: 'Jump to latest' })).toBeVisible({ timeout: 3000 })
    const first = await transcript.evaluate(node => node.scrollTop)
    expect(first).toBeLessThan(range - 5)
    await step(-20)
    expect(await transcript.evaluate(node => node.scrollTop)).toBeLessThan(first - 5)
    await step(500)
    await expect(transcript).toHaveAttribute('data-following-end', '')
    await page.mouse.wheel(0, -500)
    const jump = page.getByRole('button', { name: 'Jump to latest' })
    await expect(jump).toBeVisible({ timeout: 3000 })
    await expect.poll(() => transcript.evaluate(node => node.scrollTop)).toBeLessThanOrEqual(1)
    await jump.click()
    await expect(jump).toBeHidden()
    await expect.poll(() => transcript.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)).toBeLessThanOrEqual(1)
  })
}

for (const width of [1280, 1800]) {
  test(`Go to file clears only floating Details at ${width}px`, async ({ page }) => {
    const duplicateKeys: string[] = []
    page.on('console', message => {
      if (message.type() === 'error' && message.text().includes('two children with the same key')) duplicateKeys.push(message.text())
    })
    await openFrame(page, 'frame-wall=conversation&frame-editor-mode=ledger', 'light', width)
    const floating = width === 1280
    const shell = page.locator('[data-rail-open][data-rail-floats]')
    await expect(shell).toHaveAttribute('data-rail-open', 'true')
    await expect(shell).toHaveAttribute('data-rail-floats', String(floating))
    await page.keyboard.press('Meta+p')
    const field = page.getByRole('searchbox', { name: 'Find a file' })
    await field.fill('ledger')
    await expect(page.getByRole('dialog').getByText('ledger.tsv', { exact: true })).toBeVisible()
    await field.press('Enter')
    await expect(page.getByRole('table', { name: 'File contents as a table' })).toBeVisible()
    await expect(shell).toHaveAttribute('data-rail-open', String(!floating), { timeout: 2000 })
    await expect(page.locator('[data-frame-region="right"] textarea:visible')).toBeVisible()
    expect(duplicateKeys).toEqual([])
    const selected = page.getByRole('tab', { name: 'ledger.tsv', exact: true })
    await expect(selected).toBeFocused()
    expect(await selected.evaluate(tab => {
      const style = getComputedStyle(tab)
      return parseFloat(style.outlineWidth) > 0 && parseFloat(style.outlineOffset) <= -parseFloat(style.outlineWidth)
    })).toBe(true)
    await page.keyboard.press('Enter')
    await expect(selected).toBeVisible()
  })
}

for (const width of [720, 1440]) {
  test(`Go to file opens from Explorer and gives the selected tab focus at ${width}px`, async ({ page }) => {
    await openFrame(page, 'frame-wall=conversation&frame-editor-mode=ledger', width === 720 ? 'dark' : 'light', width)
    if (width === 720) {
      await page.getByRole('button', { name: 'Back to editor', exact: true }).click()
      await page.getByRole('button', { name: 'Show sidebar', exact: true }).click()
    }
    const open = page.getByRole('button', { name: 'Go to file', exact: true })
    const search = page.getByRole('searchbox', { name: 'Find a file' })
    await open.click()
    await search.press('Escape')
    await expect(open).toBeFocused()
    await open.press('Enter')
    await search.fill('ledger')
    await expect(page.getByRole('dialog').getByText('ledger.tsv', { exact: true })).toBeVisible()
    await search.press('Enter')
    const tab = page.getByRole('tab', { name: 'ledger.tsv', exact: true })
    await expect(tab).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(search).toHaveCount(0)
    await page.locator('[data-slot="editor-main"]').getByText('Source', { exact: true }).click({ trial: true })
    if (width === 1440) {
      await open.click()
      await search.fill('auth')
      await page.getByRole('dialog').getByText('src/auth.ts', { exact: true }).click()
      await expect(page.getByRole('tab', { name: 'auth.ts', exact: true })).toBeFocused()
    }
  })
}

test('Explorer keeps the draft after opening a file behind a swapped tool', async ({ page }) => {
  await openFrame(page, 'frame-wall=conversation&frame-editor-mode=ledger', 'light', 1800)
  const draft = page.locator('[data-frame-region="right"] textarea:visible')
  await draft.fill('Keep this note')
  await page.getByRole('button', { name: 'Swap pane into main', exact: true }).click()
  await page.getByRole('button', { name: 'Close Chat', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Show Chat', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'checkout.ts', exact: true }).click()
  await expect(page.getByRole('tab', { name: 'checkout.ts', exact: true })).toBeVisible()
  await expect(draft).toHaveValue('Keep this note')
})

test('Explorer expands shortened names when the sidebar grows', async ({ page }) => {
  await openFrame(page, 'frame-wall=conversation&frame-editor-mode=ledger', 'light', 1440)
  await page.getByRole('radio', { name: 'All', exact: true }).click()
  const name = 'Storefront-release-candidate-client'
  const text = page.getByRole('button', { name, exact: true }).locator('[data-part="tail"]')
  const divider = page.getByRole('separator', { name: 'Resize the sidebar' })
  const box = (await divider.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + 80)
  await page.mouse.down()
  await page.mouse.move(202, box.y + 80, { steps: 8 })
  await expect(text).toContainText('…')
  await page.mouse.move(465, box.y + 80, { steps: 8 })
  await page.mouse.up()
  await expect(text).toHaveText(name)
})

for (const [width, source] of [[720, 'Go to file'], [720, 'Explorer'], [1000, 'Go to file']] as const) {
  test(`${source} reveals the file and keeps only a docked adjacent reader at ${width}px`, async ({ page }) => {
    await openFrame(page, 'frame-wall=conversation&frame-editor-mode=conversation', 'light', 720)
    await page.setViewportSize({ width: 720, height: 520 })
    await page.getByRole('button', { name: 'Show sidebar', exact: true }).click()
    await page.getByRole('button', { name: /Draft the 2.5/ }).first().click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Open on the right' }).click()
    await expect(page.getByRole('button', { name: 'Close adjacent conversation' })).toBeVisible()
    await page.keyboard.press('Meta+b')
    await page.getByRole('button', { name: 'Editor mode', exact: true }).click()
    if (width !== 720) await page.setViewportSize({ width, height: 720 })
    const reader = page.getByRole('button', { name: 'Close adjacent conversation' })
    await expect(reader).toBeAttached()
    const tab = page.getByRole('tab', { name: 'checkout.ts', exact: true })
    if (source === 'Go to file') {
      await page.getByRole('button', { name: 'Go to file', exact: true }).click()
      const field = page.getByRole('searchbox', { name: 'Find a file' })
      await field.fill('checkout')
      await expect(page.getByRole('dialog').getByText('src/checkout.ts', { exact: true })).toBeVisible()
      await field.press('Enter')
      await expect(tab).toBeFocused()
    } else {
      await page.getByRole('button', { name: 'checkout.ts', exact: true }).click()
      await page.keyboard.press('Meta+b')
    }
    await expect(tab).toBeVisible()
    await tab.click({ trial: true })
    if (width === 720) await expect(reader).toHaveCount(0)
    else await expect(reader).toBeVisible()
  })
}
