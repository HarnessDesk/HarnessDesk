import { expect, test } from '@playwright/test'
import { FRAME } from '../../packages/ui/src/design/frame'
import { openFrame } from './frame-contract-helpers'
import { toggleTeamRail } from './team-frame-actions'

for (const scale of [1, 1.25]) {
  test.describe(`${scale * 100}% text`, () => {
    // Desktop text size zooms the whole window. Match its CSS viewport and
    // render each CSS pixel at the corresponding scale in Chromium.
    test.use({ deviceScaleFactor: scale })

    test('Team Work aligns its name in the bar, Flow, status and activity with the rail open and closed', async ({ page }) => {
      await openFrame(page, 'frame-wall=team-run-recorded', 'light', Math.floor(1320 / scale))
      const shell = page.locator('[data-slot="fixed-shell"]')
      const main = shell.locator('[data-frame-region="main"]')
      const rail = shell.getByRole('complementary', { name: 'Details', exact: true })
      const edges = [
        shell.locator('[data-slot="top-bar"] [data-topbar-title] [data-slot="text"]'),
        main.locator('[data-slot="flow-graph"]'),
        main.getByRole('heading', { name: 'Flow', exact: true }),
        main.getByRole('heading', { name: 'Recent activity', exact: true }),
      ]
      for (const edge of edges) await expect(edge).toBeVisible()
      await expect(rail).toBeVisible()

      const mainBox = (await main.boundingBox())!
      const railBox = (await rail.boundingBox())!
      expect.soft(Math.abs(mainBox.x + mainBox.width - railBox.x), 'main ends where the rail column starts').toBeLessThan(1)
      expect.soft(Math.abs(mainBox.y - railBox.y), 'rail sits alongside main').toBeLessThan(1)
      const checkAlignment = async (state: string) => {
        const lefts = await Promise.all(edges.map(async edge => (await edge.boundingBox())!.x))
        expect.soft(Math.max(...lefts) - Math.min(...lefts), state).toBeLessThan(1)
        // The buttons down the page end on one edge with the Flow. So does the act in the bar over
        // it, unless the window's tools stand there: over a page with no rail it ends before them.
        const bar = shell.locator('[data-slot="top-bar"]')
        const [flow, act, record] = await Promise.all([
          main.locator('[data-slot="flow-graph"]'),
          bar.getByRole('button', { name: 'Stop run…', exact: true }),
          main.getByRole('button', { name: 'Full record', exact: true }),
        ].map(async edge => { const box = (await edge.boundingBox())!; return box.x + box.width }))
        expect.soft(Math.abs(flow! - record!), `${state}, right edges`).toBeLessThan(1)
        const tools = (await bar.locator('[data-topbar="tools"] button:visible').first().boundingBox())!.x
        expect.soft(Math.abs(act! - Math.min(flow!, tools - FRAME.bar.actGap)), `${state}, the act in the bar`).toBeLessThan(1.5)
      }
      await checkAlignment('with rail open')
      await toggleTeamRail(shell)
      await expect(rail).toBeHidden()
      await checkAlignment('with rail closed')
    })

    test('a narrow Team keeps Work and its Details visible in separate rows', async ({ page }) => {
      await openFrame(page, 'frame-wall=team-run-recorded', 'light', Math.floor(650 / scale))
      const shell = page.locator('[data-slot="fixed-shell"]')
      const main = shell.locator('[data-frame-region="main"]')
      const title = shell.locator('[data-slot="top-bar"] [data-topbar-title]')
      const rail = shell.getByRole('complementary', { name: 'Details', exact: true })
      await expect(title).toBeInViewport()
      await expect(rail).toBeInViewport()
      const mainBox = (await main.boundingBox())!
      const railBox = (await rail.boundingBox())!
      expect(railBox.y).toBeGreaterThanOrEqual(mainBox.y + mainBox.height - 1)
      const activity = main.getByRole('button', { name: 'Full record', exact: true })
      await activity.click({ trial: true })
      await toggleTeamRail(shell)
      await expect(rail).toBeHidden()
      expect((await main.boundingBox())!.height).toBeGreaterThan(mainBox.height)
    })
  })
}

test('empty stacked Teams lanes take only their heading height', async ({ page }) => {
  await openFrame(page, 'frame-wall=teams', 'light', 720)
  const board = page.locator('[data-slot="teams-board"]')
  await page.getByRole('searchbox', { name: 'Search Teams' }).fill('Document the release checklist')
  const working = board.locator('[data-slot="teams-board-column"][aria-label="Working"]')
  const ready = board.locator('[data-slot="teams-board-column"][aria-label="Ready to wrap"]')
  await expect(working.locator('[data-team-row]')).toHaveCount(0)
  const wrapped = ready.getByRole('button', { name: 'Wrapped · 1', exact: true })
  await wrapped.click()
  await expect(ready.getByRole('button', { name: 'Open Document the release checklist' })).toBeVisible()

  const headingHeight = await working.evaluate(lane => {
    const style = getComputedStyle(lane)
    return lane.querySelector('header')!.getBoundingClientRect().height
      + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
      + parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth)
  })
  expect.soft((await working.boundingBox())!.height).toBeCloseTo(headingHeight, 0)
  expect((await ready.boundingBox())!.height).toBeGreaterThan(headingHeight)

  await page.setViewportSize({ width: 1440, height: 900 })
  await expect.poll(async () => {
    const [empty, occupied] = await Promise.all([working.boundingBox(), ready.boundingBox()])
    return {
      sameRow: Math.abs(empty!.y - occupied!.y) <= 1,
      narrower: empty!.width < occupied!.width,
      headingOnly: Math.abs(empty!.height - headingHeight) <= 1,
    }
  }).toEqual({ sameRow: true, narrower: true, headingOnly: true })
})
