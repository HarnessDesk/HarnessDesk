import { expect, test, type Page } from '@playwright/test'
import { openFrame } from './frame-contract-helpers'

const narrowPanel = async (page: Page) => {
  const panel = page.locator('[data-frame-region="right"]')
  const seam = page.getByRole('separator', { name: 'Resize the right panel' })
  const current = (await panel.boundingBox())!.width
  const handle = (await seam.boundingBox())!
  const x = handle.x + handle.width / 2, y = handle.y + handle.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + current - 320, y, { steps: 6 })
  await page.mouse.up()
  await expect.poll(async () => (await panel.boundingBox())!.width).toBe(320)
  return panel
}

test('all file actions fit inside the Changes side pane at 320px', async ({ page }) => {
  await openFrame(page, 'frame-wall=navigation&frame-review=1', 'light')
  await page.locator('[data-work-tool="changes"]:visible').click()
  const panel = await narrowPanel(page)
  await panel.getByRole('button', { name: /a\.ts/ }).first().click()
  const strip = panel.locator('[data-diff-strip]')
  for (const label of ['Open', 'Revise…', 'Stage', 'Discard changes…', 'Diff view options']) {
    await expect(strip.getByRole('button', { name: label, exact: true })).toBeVisible()
  }
  const clipped = await strip.evaluate(element => {
    const edge = element.getBoundingClientRect()
    const pane = element.closest('[data-frame-region="right"]')!.getBoundingClientRect()
    return [...element.querySelectorAll('button')].filter(button => {
      const box = button.getBoundingClientRect()
      return box.left < Math.max(edge.left, pane.left) - 0.5 || box.right > Math.min(edge.right, pane.right) + 0.5 || button.scrollWidth > button.clientWidth + 1
    }).map(button => button.textContent || button.getAttribute('aria-label'))
  })
  expect(clipped).toEqual([])
})

test('Review shows an inset keyboard ring and a recognizable note glyph', async ({ page }) => {
  await openFrame(page, 'frame-wall=changes-review', 'light')
  const review = page.locator('[data-page-destination="changes-review"]:visible')
  const first = review.locator('[data-review-entry]').first()
  await review.getByRole('searchbox', { name: 'Filter files' }).focus()
  await page.keyboard.press('Tab')
  await expect(first).toBeFocused()
  const ring = await first.evaluate(node => {
    const style = getComputedStyle(node)
    return {
      topLeft: parseFloat(style.borderTopLeftRadius),
      topRight: parseFloat(style.borderTopRightRadius),
      inset: style.outlineStyle === 'solid' && parseFloat(style.outlineOffset) <= -parseFloat(style.outlineWidth),
    }
  })
  expect(ring.topLeft).toBeGreaterThan(0)
  expect(ring.topRight).toBeGreaterThan(0)
  expect(ring.inset).toBe(true)
  const hint = review.locator('[data-note-hint]').first().getByRole('button', { name: /^Add a note on/ })
  await expect(hint.locator('svg.lucide-sticky-note')).toHaveCount(1)
})

test('History fits on its first narrow paint and keeps the graph when a detail closes', async ({ page }) => {
  await page.addInitScript(() => {
    const sample = () => {
      const grid = document.querySelector<HTMLElement>('[role="grid"][aria-label="Commits"]')
      if (grid && grid.clientWidth > 0 && grid.clientWidth < 470) {
        grid.dataset.firstHistoryColumns = [...grid.querySelectorAll('[role="columnheader"]')].map(node => node.textContent).join(',')
      } else requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  })
  await openFrame(page, 'frame-wall=conversation&frame-tool=git', 'light', 1024)
  const grid = page.getByRole('grid', { name: 'Commits' })
  await expect(grid).toHaveAttribute('data-first-history-columns', 'Graph,Description')
  await page.getByRole('searchbox', { name: 'Search history' }).focus()
  await page.keyboard.press('Tab')
  // A native search-mode control can come before the one-stop grid.
  if (!(await grid.evaluate(node => node === document.activeElement))) await page.keyboard.press('Tab')
  await expect(grid).toBeFocused()
  expect(await grid.evaluate(node => parseFloat(getComputedStyle(node).outlineOffset))).toBeLessThan(0)
  await page.keyboard.press('ArrowDown')
  const commit = await grid.getAttribute('aria-activedescendant')
  expect(commit).toBeTruthy()
  await page.keyboard.press('Enter')
  const close = page.getByRole('button', { name: 'Close the commit', exact: true })
  await expect(close).toBeVisible()
  await close.focus()
  await page.keyboard.press('Escape')
  await expect(close).toHaveCount(0)
  await expect(grid).toBeFocused()
  await expect(grid).toHaveAttribute('aria-activedescendant', commit!)
})

test('Worktrees keeps both removal controls in place when the inventory changes the label', async ({ page }) => {
  let finishInventory!: () => void
  const inventory = new Promise<void>(resolve => { finishInventory = resolve })
  await page.exposeFunction('waitForWorktreeInventory', () => inventory)
  await page.route('**/src/preview/harness.tsx*', async route => {
    const response = await route.fetch()
    const source = await response.text()
    // Answered ahead of the preview's own answer, so what that one holds does not matter here.
    const own = 'if (method === "git/worktreeInventory") return'
    const body = source.replace(own, `if (method === "git/worktreeInventory") {
      await window.waitForWorktreeInventory();
      return { changes: [], ignored: ["build.log"], changeCount: 0, ignoredCount: 1, stateId: "preview" };
    }
    ${own}`)
    if (body === source) throw new Error('Preview worktree inventory answer missing')
    await route.fulfill({ response, body })
  })
  await openFrame(page, 'frame-wall=conversation&frame-tool=git', 'light')
  await page.getByRole('button', { name: 'More repository actions' }).click()
  await page.getByRole('menuitem', { name: /Worktrees/ }).click()
  const worktrees = page.getByRole('dialog', { name: 'Worktrees' })
  const linked = worktrees.getByRole('listitem').filter({ hasText: 'feature/inventory.reconciliation.retry' })
  const branch = linked.getByTitle('feature/inventory.reconciliation.retry')
  const icon = linked.locator('svg.lucide-git-branch').first()
  const [rowBox, branchBox, pathBox, iconBox] = await Promise.all([
    linked.locator('[data-slot="row"]').boundingBox(),
    branch.boundingBox(),
    linked.locator('[data-slot="row-desc"]').boundingBox(),
    icon.boundingBox(),
  ])
  // Record rows center the mark against both lines of copy.
  expect(Math.abs((rowBox!.y + rowBox!.height / 2) - (iconBox!.y + iconBox!.height / 2))).toBeLessThanOrEqual(1)
  expect(iconBox!.x + iconBox!.width).toBeLessThan(branchBox!.x)
  expect(branchBox!.y + branchBox!.height).toBeLessThanOrEqual(pathBox!.y)
  await linked.getByRole('button', { name: 'Actions for feature/inventory.reconciliation.retry' }).click()
  await page.getByRole('menuitem', { name: 'Remove…', exact: true }).click()
  const confirm = page.getByRole('alertdialog', { name: 'Remove worktree' })
  const keep = confirm.getByRole('button', { name: 'Keep' })
  const remove = confirm.getByRole('button', { name: 'Remove', exact: true })
  await expect(remove).toBeDisabled()
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  const before = await Promise.all([keep.boundingBox(), remove.boundingBox()])
  finishInventory()
  const discard = confirm.getByRole('button', { name: 'Remove and discard' })
  await expect(discard).toBeEnabled()
  await expect.poll(async () => {
    const after = await Promise.all([keep.boundingBox(), discard.boundingBox()])
    return Math.max(...after.flatMap((box, index) => [
      Math.abs(box!.x - before[index]!.x), Math.abs(box!.y - before[index]!.y), Math.abs(box!.width - before[index]!.width),
    ]))
  }).toBeLessThanOrEqual(1)
})
