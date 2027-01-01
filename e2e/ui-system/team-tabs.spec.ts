import { settleFrameBar, VIEW_ROW } from './bar-places'
import { selectTeamPage, teamBar } from './team-frame-actions'
import { expect, test } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { FRAME } from '../../packages/ui/src/design/frame'

for (const theme of ['light', 'dark'] as const) {
  for (const width of [1440, 360]) {
    test(`Team views and the chat layout share the bar at ${width} in ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 })
      await page.emulateMedia({ colorScheme: theme })
      await page.goto(`/preview.html?comparison-verdict=combined&theme=${theme}`)
      const frame = page.locator('[data-frame-id="comparison-combined"]')
      await selectTeamPage(frame, 'room')
      const header = teamBar(frame), tiles = frame.locator('[data-slot="side-by-side-tile"]')
      await expect(tiles).toHaveCount(2)
      await settleFrameBar(header)
      const bar = (await header.locator('..').boundingBox())!, title = (await header.locator('[data-topbar-title]').boundingBox())!
      expect.soft(bar.height).toBe(FRAME.bar.height)
      expect.soft(await header.locator('..').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
      // The split takes the whole view: nothing stands between it and the bar.
      const body = (await frame.locator('[data-slot="room-body"]').boundingBox())!
      expect.soft(body.y).toBeCloseTo(bar.y + bar.height, 0)
      if (width === 1440) {
        expect.soft((await tiles.first().boundingBox())!.y).toBeCloseTo(bar.y + bar.height, 0)
        const views = (await header.getByRole('tablist', { name: 'Team views', exact: true }).boundingBox())!
        const layout = (await header.getByRole('button', { name: /^(Together|Split)$/ }).boundingBox())!
        expect.soft(views.x).toBeGreaterThanOrEqual(title.x + title.width)
        expect.soft(layout.x).toBeGreaterThanOrEqual(views.x + views.width)
        expect.soft(layout.y + layout.height / 2).toBeCloseTo(views.y + views.height / 2, 0)
        expect.soft(layout.x + layout.width).toBeLessThanOrEqual(bar.x + bar.width)
        await expect(header.getByRole('tab')).toHaveCount(3)
      } else {
        // Too narrow for all of it: the layout is the first rows of More, and one button says the view that is on.
        await expect(header.getByRole('button', { name: /^(Together|Split)$/ })).toHaveCount(0)
        await expect(header.getByRole('tab')).toHaveCount(0)
        const view = header.getByRole('button', { name: 'Team views: Chat', exact: true })
        await expect(view).toBeVisible()
        const box = (await view.boundingBox())!
        expect.soft(box.x).toBeGreaterThanOrEqual(title.x + title.width)
        expect.soft(box.x + box.width).toBeLessThanOrEqual(bar.x + bar.width)
        await view.click()
        expect.soft((await page.getByRole('menuitemradio').allInnerTexts()).map(text => text.split('\n')[0]!.trim())).toEqual(['Work', 'Tasks', 'Chat'])
        await page.keyboard.press('Escape')
        await header.getByRole('button', { name: 'More', exact: true }).click()
        await expect(page.getByRole('menuitemradio', { name: 'Split', exact: true })).toHaveAttribute('aria-checked', 'true')
        await expect(page.getByRole('menuitemradio', { name: 'Together', exact: true })).toHaveAttribute('aria-checked', 'false')
        await page.keyboard.press('Escape')
      }
      // Every destination stays reachable at both widths.
      await selectTeamPage(frame, 'findings')
      await expect(frame.locator(VIEW_ROW).getByRole('button', { name: /^Findings(?:\s|$)/ })).toHaveAttribute('aria-pressed', 'true')
    })
  }

  test(`Team Chat and Work preview frames in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.emulateMedia({ colorScheme: theme })
    await page.goto(`/preview.html?comparison-verdict=combined&theme=${theme}`)
    const frame = page.locator('[data-frame-id="comparison-combined"]')
    await selectTeamPage(frame, 'room')
    await expect(frame.locator('[data-slot="side-by-side-tile"]')).toHaveCount(2)
    const directory = process.env.TEAM_TABS_SHOTS_DIR
    for (const tab of ['room', 'overview']) {
      if (tab === 'overview') await selectTeamPage(frame, 'overview')
      await expect(frame.locator(`[data-bar-tab="${tab}"]`)).toHaveAttribute('data-active', '')
      await page.evaluate(() => document.fonts.ready)
      if (directory) {
        mkdirSync(directory, { recursive: true })
        await frame.screenshot({ path: `${directory}/${tab}-${theme}.png` })
      }
    }
  })
}
