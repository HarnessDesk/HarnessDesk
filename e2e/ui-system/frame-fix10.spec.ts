import { selectFrameTab } from './frame-actions'
import { expect, test, type Page } from '@playwright/test'
import { choosePage } from './page-choice'
import { installFramePreviewFixture, setFrameLook } from './frame-preview-fixture'

test.use({ screenshot: 'off', trace: 'off', video: 'off' })
const openFrame = async (page: Page, query: string, theme: 'light' | 'dark' = 'light') => {
  await installFramePreviewFixture(page)
  await page.goto(`/preview.html?${query}&theme=${theme}`)
  await page.evaluate(async () => { await document.fonts.ready })
  await page.waitForFunction(() => Boolean((window as Window & { __hdFrameWall?: unknown }).__hdFrameWall))
}

{

  for (const [item0, theme] of (['light', 'dark'] as const).entries()) test(`FIX10 partly read spend agrees across ranges and keeps rowless days unknown [item ${[item0].join('-')}]`, async ({ page }) => {

    await openFrame(page, 'frame-wall=dashboard&frame-view=spend&frame-fix10-ledger=partial', theme)
    await choosePage(page, 'Measure', 'Cost')
    await page.getByRole('button', { name: 'Usage details', exact: true }).click()
    const cost = page.getByRole('region', { name: 'Usage by day', exact: true })
    await expect(cost.locator('[data-slot="stat"]').filter({ hasText: 'Last 7 days' })).toContainText('$23.09')
    await expect(cost.locator('[data-slot="stat"]').filter({ hasText: 'Last 7 days' })).toContainText('3 of 7 days with history')
    await expect(cost.locator('[data-slot="stat"]').filter({ hasText: 'Today' })).toContainText('No record yet')
    await choosePage(page, 'How far back', '7d')
    await expect(cost.locator('[data-slot="chart-title"]').first()).toHaveText('$23.09')
    await expect(cost).toContainText('3 of 7 days with usage')
    await expect(cost.locator('[data-slot="stat"]').filter({ hasText: 'Today' })).toContainText('No record yet')


  })
}


{

  for (const [item0, theme] of (['light', 'dark'] as const).entries()) test(`FIX10 stopped Team agrees while its waiting turn finishes [item ${[item0].join('-')}]`, async ({ page }) => {

    await openFrame(page, 'frame-wall=team&frame-fix10-stop=1', theme)
    await selectFrameTab(page, 'run')
    await page.getByRole('button', { name: 'Stop run…', exact: true }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Stop run', exact: true }).click()
    await selectFrameTab(page, 'overview')
    const room = page.getByRole('button', { name: 'Room Retry the checkout call', exact: true })
    await expect(room).toHaveAttribute('title', /Stopping/)
    await expect(room).not.toHaveAttribute('title', /Working/)
    await expect(page.locator('[data-slot="team-overview"] [aria-label="Run"]')).toContainText('Stopping')
    await expect(page.locator('[data-slot="run-view"] [data-step-row="researcher"][data-presentation="activity"]')).toHaveAttribute('data-flow-state', 'stopping')
    await page.evaluate(() => (window as Window & { __hdFrameWall: { finishStoppedTurn(): void } }).__hdFrameWall.finishStoppedTurn())
    await expect(room).toHaveAttribute('title', /Stopped/)
    await expect(room.locator('..').getByRole('img', { name: 'Working', exact: true })).toHaveCount(0)
    // Who stopped it is said once, on the card under the Flow, so the line above it goes.
    await expect(page.locator('[data-slot="run-view"]')).toContainText('Stopped by you')
    await expect(page.locator('[data-slot="team-overview"] [aria-label="Run"]')).not.toContainText('Stopp')
    await expect(page.locator('[data-slot="run-view"] [data-step-row="researcher"][data-presentation="activity"]')).toHaveAttribute('data-flow-state', 'stopped')


  })
}


{

  for (const [item0, theme] of (['light', 'dark'] as const).entries()) test(`FIX10 Activity figure labels use sentence case [item ${[item0].join('-')}]`, async ({ page }) => {

    await openFrame(page, 'frame-wall=dashboard&frame-view=activity&frame-empty-usage=1', theme)
    const activity = page.getByRole('region', { name: 'When it ran', exact: true })
    await expect(activity.locator('[data-slot="stat-label"]')).toHaveText(['Tokens', 'Days with records'])
    await choosePage(page, 'Show by', 'By hour')
    await expect(activity.locator('[data-slot="stat-label"]')).toHaveText(['Tokens, last 12 months', 'Days with records'])


  })
}


{

  for (const [item0, theme] of (['light', 'dark'] as const).entries()) test(`FIX10 waiting command has no running description before Allow [item ${[item0].join('-')}]`, async ({ page }) => {

    await openFrame(page, 'frame-wall=conversation&frame-fix9-command-waiting=1', theme)
    const transcript = page.locator('[data-live-transcript]')
    await expect(transcript).toContainText('Waiting for approval · List files in storefront')
    await expect(transcript).not.toContainText('Listing files')
    // Said at the step and by the request's own card, and nowhere else on the screen.
    await expect(transcript.locator('[data-slot="turn-work-live"]')).toHaveCount(0)
    await expect(page.getByText(/waiting for approval/i).filter({ visible: true })).toHaveCount(1)
    await expect(page.locator('[data-chat-request]')).toBeVisible()


  })
}


{

  for (const [item0, theme] of (['light', 'dark'] as const).entries()) test(`FIX10 theme thumbnails keep their selected rows visible and neutral [item ${[item0].join('-')}]`, async ({ page }) => {

    await openFrame(page, 'frame-wall=settings&frame-section=appearance', theme)
    for (const face of ['studio', 'desk'] as const) {
      await setFrameLook(page, face)
      for (const accent of ['Violet', 'Green']) {
        await page.getByRole('radio', { name: accent, exact: true }).click()
        await expect.poll(() => page.locator('body').getAttribute('data-hd-interface')).toBe(face === 'desk' ? null : face)
        const colors = await page.getByRole('radiogroup', { name: 'Theme', exact: true }).locator('svg g').evaluateAll(groups => groups.map(group => {
          const fill = (selector: string) => getComputedStyle(group.querySelector(selector)!).fill
          return { selected: fill('rect[x="10"][y="30"]'), rail: fill('rect[x="0"][width="64"]'), ink: fill('rect[x="186"][y="118"]') }
        }))
        expect(colors).toHaveLength(4)
        const rgb = (color: string) => color.match(/[\d.]+/g)!.slice(0, 3).map(Number)
        const luminance = (color: string) => rgb(color).map(channel => { const value = channel / 255; return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4 }).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index]!, 0)
        for (const color of colors) {
          const selected = luminance(color.selected), rail = luminance(color.rail)
          expect((Math.max(selected, rail) + 0.05) / (Math.min(selected, rail) + 0.05)).toBeGreaterThanOrEqual(3)
        }
        for (const color of colors) {
          expect(color.selected).toBe(color.ink)
          expect(Math.max(...rgb(color.selected)) - Math.min(...rgb(color.selected))).toBeLessThanOrEqual(8)
        }
      }
    }


  })
}
