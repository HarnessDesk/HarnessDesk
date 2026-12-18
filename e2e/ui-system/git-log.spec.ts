import { expect, test } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { emptyGitFixture } from './git-table-fixture'

for (const theme of ['light', 'dark'] as const) {
  test(`Git resize targets own their column edge and detail seam (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.emulateMedia({ colorScheme: theme })
    await page.goto(`/preview.html?frame-wall=conversation&frame-tool=git&theme=${theme}`)
    const grip = page.getByRole('separator', { name: 'Resize the Graph column', exact: true })
    await expect(grip).toBeVisible()
    const geometry = await grip.evaluate(el => {
      const box = el.getBoundingClientRect(), column = el.parentElement!.getBoundingClientRect()
      return { position: getComputedStyle(el).position, width: box.width, height: box.height,
        columnHeight: column.height, before: column.right - box.left, after: box.right - column.right }
    })
    expect(geometry.position).toBe('absolute')
    expect([geometry.width, geometry.before, geometry.after]).toEqual([9, 4, 5])
    expect(geometry.height).toBe(geometry.columnHeight)
    const before = Number(await grip.getAttribute('aria-valuenow'))
    await grip.press('ArrowRight')
    await expect(grip).toHaveAttribute('aria-valuenow', String(before + 4))
    await grip.press('Home')
    await expect(grip).toHaveAttribute('aria-valuenow', '0')
    await expect(grip).toHaveAttribute('data-tight', '')
    expect(await grip.evaluate(el => {
      const box = el.getBoundingClientRect(), column = el.parentElement!.getBoundingClientRect()
      return [box.width, box.left - column.left]
    })).toEqual([9, 0])
    await page.getByRole('grid', { name: 'Commits', exact: true }).locator('[role="row"][aria-selected]').first().click()
    const detail = page.getByRole('separator', { name: 'Resize the commit detail', exact: true })
    await expect(detail).toBeVisible()
    expect(await detail.evaluate(el => {
      const box = el.getBoundingClientRect(), panel = el.parentElement!.getBoundingClientRect()
      return { position: getComputedStyle(el).position, edges: [box.left - panel.left, box.right - panel.right, box.top - panel.top], height: box.height }
    })).toEqual({ position: 'absolute', edges: [0, 0, -3], height: 4 })
    const ratio = Number(await detail.getAttribute('aria-valuenow'))
    await detail.press('ArrowUp')
    await expect(detail).toHaveAttribute('aria-valuenow', String(ratio - 2))
  })

  test(`Page Up and Page Down scroll only the Git history (${theme})`, async ({ page }) => {
    await page.goto(`/preview.html?theme=${theme}`)
    await page.locator('select').filter({ has: page.locator('option[value="git tools"]') }).selectOption('git tools')
    const frame = page.locator('[data-frame-id="tools-git"]')
    const grid = frame.getByRole('grid', { name: 'Commits' })
    const list = grid.getByRole('rowgroup')
    await expect(grid.locator('[role="row"][aria-selected]')).toHaveCount(9)
    // The gallery can reflow while the Git pane is open. Disable document
    // scroll anchoring so the outer witness measures only keyboard scrolling.
    await page.evaluate(() => { document.documentElement.style.overflowAnchor = 'none' })
    // The same windowed log in a short pane, so its real rowgroup overflows.
    await list.evaluate(el => { el.style.flex = 'none'; el.style.height = '78px' })
    await grid.focus()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    const active = await grid.getAttribute('aria-activedescendant')
    await expect(grid.locator('[aria-selected="true"]')).toHaveAttribute('id', active!)
    await expect(frame.getByRole('separator', { name: 'Resize the commit detail' })).toBeVisible()
    const { pageTop, remaining } = await page.evaluate(() => ({
      pageTop: window.scrollY,
      remaining: document.documentElement.scrollHeight - window.scrollY - window.innerHeight,
    }))
    expect(pageTop).toBeGreaterThan(0)
    expect(remaining).toBeGreaterThan(0)
    await page.keyboard.press('PageDown')
    await expect.poll(() => list.evaluate(el => el.scrollTop)).toBe(78)
    await expect(grid).toHaveAttribute('aria-activedescendant', active!)
    await expect(grid.locator('[aria-selected="true"]')).toHaveAttribute('id', active!)
    // A keyboard leak moves the page by a viewport; a 1px reflow of the gallery is rounding, not scrolling.
    expect(Math.abs(await page.evaluate(() => window.scrollY) - pageTop)).toBeLessThanOrEqual(1)
    await page.keyboard.press('PageUp')
    await expect.poll(() => list.evaluate(el => el.scrollTop)).toBe(0)
    await page.keyboard.press('PageUp')
    expect(await list.evaluate(el => el.scrollTop)).toBe(0)
    for (let index = 0; index < 4; index++) await page.keyboard.press('PageDown')
    await expect.poll(() => list.evaluate(el => el.scrollTop)).toBe(156)
    // A keyboard leak moves the page by a viewport; a 1px reflow of the gallery is rounding, not scrolling.
    expect(Math.abs(await page.evaluate(() => window.scrollY) - pageTop)).toBeLessThanOrEqual(1)
    await expect(grid).toBeFocused()
    // Exercise Chromium's implicit scroll-container Tab stop on the real overflow.
    let leftPane = false
    for (let index = 0; index < 30; index++) {
      await page.keyboard.press('Tab')
      expect(await list.evaluate(el => document.activeElement === el)).toBe(false)
      leftPane = await frame.evaluate(el => !el.contains(document.activeElement))
      if (leftPane) break
    }
    expect(leftPane).toBe(true)
  })

  test(`the Git and Library logs keep their table geometry (${theme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme })
    await page.goto(`/preview.html?theme=${theme}`)
    await page.locator('select').filter({ has: page.locator('option[value="git tools"]') }).selectOption('git tools')
    const frame = page.locator('[data-frame-id="tools-git"]')
    const grid = frame.getByRole('grid', { name: 'Commits' })
    const header = grid.locator('[data-slot="table-header"]')
    const rows = grid.locator('[role="row"][aria-selected]')
    await expect(rows).toHaveCount(9)
    expect(await header.evaluate(el => el.getBoundingClientRect().height)).toBe(28)
    expect(await rows.first().evaluate(el => el.getBoundingClientRect().height)).toBe(26)
    expect(await header.getByRole('columnheader').first().evaluate(el => {
      const style = getComputedStyle(el.querySelector('[data-slot="text"]')!)
      return [style.fontSize, style.fontWeight]
    })).toEqual(['12px', '400'])
    expect(await header.getByRole('columnheader').first().locator('[data-slot="text"]').evaluate(el => {
      const probe = document.createElement('span')
      probe.style.color = 'var(--hd-table-head-ink)'
      el.append(probe)
      const matches = getComputedStyle(el).color === getComputedStyle(probe).color
      probe.remove()
      return matches
    })).toBe(true)
    expect(await rows.first().evaluate(el => getComputedStyle(el).borderBottomWidth)).toBe('1px')
    await rows.nth(1).click()
    await expect(rows.nth(1)).toHaveAttribute('aria-selected', 'true')
    expect(await rows.nth(1).evaluate(el => {
      const probe = document.createElement('div')
      probe.style.background = 'var(--hd-selected)'
      el.append(probe)
      const matches = getComputedStyle(el).backgroundColor === getComputedStyle(probe).backgroundColor
      probe.remove()
      return matches
    })).toBe(true)
    expect(await rows.first().locator('[data-role="row"]').evaluate(el => getComputedStyle(el).fontSize)).toBe('13px')
    const merge = rows.locator('[data-role="row"]').filter({ hasText: "Merge branch" })
    expect(await merge.evaluate(el => {
      const probe = document.createElement('span')
      probe.style.color = 'var(--hd-secondary-foreground)'
      el.append(probe)
      const matches = getComputedStyle(el).color === getComputedStyle(probe).color
      probe.remove()
      return [matches, getComputedStyle(el).fontWeight]
    })).toEqual([true, '400'])
    const chips = rows.locator('[data-slot="chip"]')
    for (const chip of await chips.all()) {
      expect(await chip.evaluate(el => [el.getBoundingClientRect().height, getComputedStyle(el).borderRadius])).toEqual([18, '5px'])
    }
    await expect(frame.getByText('Remotes · 2', { exact: true })).toBeVisible()
    await grid.focus()
    await page.keyboard.press('End')
    await expect(grid).toHaveAttribute('aria-activedescendant', /git-commit-/)
    await page.keyboard.press('Enter')
    await expect(rows.last()).toHaveAttribute('aria-selected', 'true')

    const library = page.locator('[data-frame-id="coverage-library"] [data-page-destination="library"]:visible')
    await expect(library.getByRole('listitem')).toHaveCount(7)
    await expect(library.locator('[data-slot="separator"]')).toHaveCount(0)
    const item = library.getByRole('listitem').first()
    expect(await item.evaluate(el => getComputedStyle(el).alignItems)).toBe('center')
    expect(await item.locator('[data-slot="text"][data-role="meta"]').first().evaluate(el => getComputedStyle(el).fontVariantNumeric)).toBe('tabular-nums')
    expect(await item.getByRole('button', { name: 'Restore…' }).getAttribute('data-variant')).toBe('outline')
    await page.locator('select').filter({ has: page.locator('option[value="worktree manager"]') }).selectOption('worktree manager')
    const dialog = page.getByRole('dialog', { name: 'Worktrees', exact: true })
    for (const label of ['Here', 'Main checkout', 'Session', 'Locked', '2 uncommitted']) {
      await expect(dialog.getByText(label, { exact: true })).toBeVisible()
    }
  })

  for (const empty of [false, true]) {
    test(`Git ${empty ? 'empty' : 'populated'} history has valid grid roles (${theme})`, async ({ page }) => {
      if (empty) await emptyGitFixture(page)
      await page.goto(`/preview.html?theme=${theme}`)
      await page.locator('select').filter({ has: page.locator('option[value="git tools"]') }).selectOption('git tools')
      const frame = page.locator('[data-frame-id="tools-git"]')
      const grid = frame.getByRole('grid', { name: 'Commits' })
      if (empty) {
        await expect(frame.getByText('No commits yet — the history starts with the first one.')).toBeVisible()
        await expect(grid.getByRole('rowgroup')).toHaveCount(0)
      } else {
        await expect(grid.locator('[role="row"][aria-selected]')).toHaveCount(9)
        expect(await grid.locator('[role="row"][aria-selected]').evaluateAll(rows => rows.every(row => row.tagName === 'DIV'))).toBe(true)
      }
      const result = await new AxeBuilder({ page }).include('[data-frame-id="tools-git"]')
        .withRules(['aria-allowed-role', 'aria-required-children', 'aria-required-parent', 'aria-valid-attr', 'aria-valid-attr-value']).analyze()
      expect(result.violations).toEqual([])
    })
  }
}

for (const theme of ['light', 'dark'] as const) {
  for (const width of [480, 600, 760]) {
    test(`long local and remote refs leave room for the subject at ${width}px (${theme})`, async ({ page }) => {
      await page.goto(`/preview.html?theme=${theme}`)
      await page.locator('select').filter({ has: page.locator('option[value="git tools"]') }).selectOption('git tools')
      const frame = page.locator('[data-frame-id="tools-git"]')
      await frame.evaluate((el, width) => { el.style.width = `${width}px` }, width)
      const row = frame.getByRole('grid', { name: 'Commits' }).locator('[role="row"][aria-selected]').first()
      await expect(row.locator('[data-slot="chip"]')).toHaveCount(2)
      await expect.poll(() => row.evaluate(el => {
        const subject = el.querySelector('[role="gridcell"]:has([data-role="row"])')!.getBoundingClientRect()
        const text = el.querySelector('[data-role="row"]')!.getBoundingClientRect()
        const chips = [...el.querySelectorAll('[data-slot="chip"]')].map(chip => chip.getBoundingClientRect())
        return text.width >= 40 && chips.every(chip => chip.left >= subject.left && chip.right <= subject.right)
      })).toBe(true)
    })
  }
}

for(const theme of ['light','dark'] as const) {
 test(`the default Graph header is readable in ${theme}`,async({page})=>{
  await page.goto(`/preview.html?frame-wall=conversation&frame-tool=git&theme=${theme}`)
  const header=page.getByRole('columnheader',{name:/Graph/}).first()
  await expect(header).toBeVisible()
  const label=header.locator('[data-slot="text"]')
  await expect(label).toHaveText('Graph')
  expect(await label.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true)
 })
}
