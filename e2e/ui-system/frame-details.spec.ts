import { expect, test } from '@playwright/test'
import { FRAME } from '../../packages/ui/src/design/frame'
import { WALL_THEMES, WALL_TIME } from './frame-wall-destinations'

// Step 6 supplements the destination wall with real Details edge states.
for (const theme of WALL_THEMES) {
  for (const state of ['active', 'complete', 'cleared', 'asked', 'armed', 'automatic'] as const) {
    test(`Details preserves ${state} evidence in ${theme}`, async ({ page }) => {
      await page.clock.setFixedTime(WALL_TIME)
      await page.emulateMedia({ colorScheme: theme })
      const draft = state === 'armed' || state === 'automatic'
      const destination = draft ? 'draft' : 'conversation'
      await page.goto(`/preview.html?frame-wall=${destination}&frame-details-case=${state}&theme=${theme}`)
      const toggle = page.getByRole('button', { name: 'Toggle rail', exact: true })
      if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
      const body = page.locator('[data-frame-region="rail"] [data-slot="tool-body"]:visible')
      await expect(body).toBeVisible()
      if (state === 'armed') {
        const facts = body.getByRole('region', { name: 'Starts in', exact: true })
        const details = facts.getByRole('button', { name: 'Details', exact: true })
        await expect(details).toHaveAttribute('aria-expanded', 'false')
        await details.click()
        await expect(details).toHaveAttribute('aria-expanded', 'true')
        await expect(body).toContainText('Source folder; the worktree is made when the message goes')
        await expect(body).toContainText('harnessdesk/checkout-retry')
      } else if (state === 'automatic') {
        // The composer's New worktree, said the same way here: never the project's own branch.
        const facts = body.getByLabel('Workspace facts', { exact: true })
        await expect(facts.locator('[data-slot="chip"]').first()).toHaveText('new worktree')
        await expect(facts).toContainText('New branch')
      } else {
        await expect(body.getByRole('region', { name: 'Sub-agents', exact: true })).toContainText(state === 'active' ? '1 working · 2 done' : '3 done')
        const plan = body.locator('[data-slot="checklist-item"]')
        if (state === 'cleared') {
          await expect(plan).toHaveCount(0)
          await expect(body.getByRole('region', { name: 'Plan', exact: true })).toHaveCount(0)
          await expect(body).not.toContainText('No plan yet.')
        } else {
          const summary = body.getByRole('region', { name: 'Plan', exact: true }).getByRole('button')
          await expect(summary).toHaveAccessibleName(state === 'complete' ? 'Plan complete' : 'Check the long account-recovery path and retry behavior')
          await summary.click()
          await expect(plan).toHaveCount(3)
          expect(await plan.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-state'))))
            .toEqual(state === 'complete' ? ['done', 'done', 'done'] : ['done', 'active', 'pending'])
          await summary.click()
        }
        if (state === 'asked') await expect(body).toContainText('Asked, not held')
      }
      const workspaceFacts = body.getByLabel('Workspace facts', { exact: true })
      await expect(workspaceFacts.locator('dt')).toHaveText(['Folder', 'Branch'])
      const conversation = body.getByRole('region', { name: 'Conversation', exact: true })
      await expect(conversation.getByLabel('Conversation facts', { exact: true }).locator('dt')).toHaveText([draft ? 'Runtime' : 'Agent'])
      if (!draft) await expect(conversation.getByRole('button', { name: /Held/i })).toBeVisible()
      const keyWidths = await workspaceFacts.locator('dt').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().width))
      for (const width of keyWidths) expect(width).toBe(FRAME.summaryKey.icon)
      await page.evaluate(async () => { await document.fonts.ready })
      await page.screenshot({ path: `output/frame-wall/B3-details-${state}-1440-${theme}.png` })
      await page.setViewportSize({ width: 720, height: 900 })
      // Wait for the preview store's resize frame before reading its geometry.
      // D1 floats the card rail under the bar, eight from the window edge;
      // its own toggle leaves the conversation available beside the sheet.
      const main = page.locator('[data-slot="workbench-main"]')
      await expect(main).not.toHaveAttribute('inert')
      const rail = page.locator('[data-frame-region="rail"]:visible')
      if (draft) {
        // A new session's page reflows: its Details take a row of their own below it, never over its actions.
        const under = async () => {
          const [page_, facts] = [(await page.locator('[data-frame-region="main"]').boundingBox())!, (await rail.boundingBox())!]
          return { below: Math.abs(facts.y - page_.y - page_.height) <= 1, width: facts.width === page_.width, whole: facts.y + facts.height <= 900 }
        }
        await expect.poll(under).toEqual({ below: true, width: true, whole: true })
        expect(await main.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        await expect(body).toBeVisible()
        await page.screenshot({ path: `output/frame-wall/B3-details-${state}-720-${theme}.png` })
        return
      }
      await expect.poll(async () => (await rail.boundingBox())!.y).toBe(FRAME.bar.height + FRAME.rail.inset)
      const box = (await rail.boundingBox())!
      expect(box.x + box.width).toBe(720 - FRAME.rail.inset)
      const limit = await rail.evaluate((node, inset) => {
        const main = node.closest('[data-slot="fixed-shell"]')!.querySelector('[data-frame-region="main"]')!.getBoundingClientRect()
        const clearance = Number.parseFloat(getComputedStyle(node).getPropertyValue('--hd-composer-clearance')) || 0
        return main.bottom - Math.max(clearance, inset)
      }, FRAME.rail.inset)
      // The sheet fits its content and caps its bottom above the measured
      // composer; short cards do not stretch down to the window edge.
      expect(box.y + box.height).toBeLessThanOrEqual(limit)
      expect(box.height).toBeGreaterThan(0)
      expect(box.width).toBe(FRAME.infoCard.width)
      expect(await main.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      await expect(body).toBeVisible()
      await page.screenshot({ path: `output/frame-wall/B3-details-${state}-720-${theme}.png` })
      if (state === 'active') {
        await expect(body.locator('[data-slot="tool-scroll"]')).toHaveCount(1)
        const subagents = body.getByRole('region', { name: 'Sub-agents', exact: true })
        const reveal = subagents.getByRole('button', { name: '1 working · 2 done', exact: true })
        await expect(reveal).toHaveAttribute('aria-expanded', 'false')
        await reveal.click()
        await expect(reveal).toHaveAttribute('aria-expanded', 'true')
        const reviewer = subagents.getByText('Recovery reviewer', { exact: true }).last()
        await reviewer.scrollIntoViewIfNeeded()
        await expect(reviewer).toBeInViewport()
        await page.screenshot({ path: `output/frame-wall/B3-details-subagents-720-${theme}.png` })
      }
    })
  }
  test(`ToolBody catalogue in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme })
    await page.goto(`/design.html?view=tool-body&theme=${theme}`)
    // Icon-row facts, a card named by a sentence, a list of findings, then the two keyed bodies.
    await expect(page.locator('[data-slot="tool-body"]')).toHaveCount(5)
    await page.evaluate(async () => { await document.fonts.ready })
    await page.screenshot({ path: `output/frame-wall/B3-toolbody-catalogue-${theme}.png`, fullPage: true })
  })
}

test('the latest-turn row opens its files again after filtering or visiting History', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 900 })
  await page.goto('/preview.html?frame-wall=conversation&frame-details-case=active')
  const rail = page.locator('[data-frame-region="rail"]')
  const toggle = page.getByRole('button', { name: 'Toggle rail', exact: true })
  const changes = rail.getByRole('button', { name: 'Open latest turn changes' })
  const openLatestTurn = async () => {
    if (!await changes.isVisible()) await toggle.click()
    await changes.click()
  }
  const panel = page.locator('[data-frame-region="right"]')
  await openLatestTurn()
  await expect(panel.getByText('This turn · 2 files', { exact: true })).toBeVisible()
  const filter = panel.getByPlaceholder('Filter files')
  await filter.fill('unknown-file')
  await expect(panel.getByText('This turn · 2 files', { exact: true })).toHaveCount(0)
  await openLatestTurn()
  await expect(filter).toHaveValue('')
  await expect(panel.getByText('This turn · 2 files', { exact: true })).toBeVisible()
  await panel.getByRole('tab', { name: 'History', exact: true }).click()
  await openLatestTurn()
  await expect(panel.getByRole('tablist', { name: 'Changes view' }).getByRole('tab', { name: 'Changes', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(panel.getByText('This turn · 2 files', { exact: true })).toBeVisible()
})
