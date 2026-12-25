import path from 'node:path'

import { expect, test, type Page } from '@playwright/test'

import { installFramePreviewFixture } from './frame-preview-fixture'
import { WALL_TIME } from './frame-wall-destinations'

/**
 * What went wrong in the page or a window of it, from before the page opens. A
 * window whose app never starts leaves nothing else to read.
 */
const listen = (page: Page): readonly string[] => {
  const heard: string[] = []
  page.on('pageerror', error => heard.push(`error: ${error.message}`))
  page.on('console', message => { if (message.type() === 'error') heard.push(`console: ${message.text()}`) })
  page.on('requestfailed', request => heard.push(`request failed: ${request.url()} ${request.failure()?.errorText ?? ''}`))
  return heard
}

/**
 * The scene's steps start when the window's app mounts, and the board creates
 * that window after its own page has loaded, so `goto` has not waited for it.
 * The window loads the whole app again with the HTTP cache off (the fixture's
 * route), which takes as long as the runner takes: wait for the app to say its
 * steps began, on its own long limit, and only then time the steps.
 */
const STARTS_WITHIN = 45_000
const waitForScene = async (page: Page, title: string, heard: readonly string[]) => {
  const window = (await (await page.locator(`iframe[title="${title}"]`).elementHandle())!.contentFrame())!
  await window.waitForURL(/\/preview\.html\?/, { waitUntil: 'load' })
  const root = window.locator('html')
  await expect(root).toHaveAttribute('data-scene-steps', /^(running|done|failed)$/, { timeout: STARTS_WITHIN }).catch((error: Error) => {
    throw new Error(`The window "${title}" loaded and its app did not start.\n${heard.join('\n') || 'The page reported nothing.'}\n\n${error.message}`)
  })
  await expect(root).toHaveAttribute('data-scene-steps', 'done', { timeout: 15_000 })
  return page.frameLocator(`iframe[title="${title}"]`)
}

// Opt in to the controlled delay; adding it to a cold CI server would compound its load.
if (process.env.GUIDES_DELAY_REGRESSION === '1' && process.env.UI_SYSTEM_SERVER !== 'static') test('a slow iframe startup does not consume the scene steps deadline', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 })
  await page.clock.setFixedTime(WALL_TIME)
  await installFramePreviewFixture(page)
  // Longer than the steps' own deadline, so a startup timed with it fails here.
  test.setTimeout(90_000)
  let delayed = false
  await page.route('**/src/preview/main.tsx*', async route => {
    delayed = true
    await new Promise(resolve => setTimeout(resolve, 16_000))
    await route.continue()
  })
  await page.addInitScript(() => {
    if (!new URLSearchParams(location.search).has('steps')) return
    const raf = window.requestAnimationFrame.bind(window)
    window.requestAnimationFrame = callback => raf(time => { setTimeout(() => callback(time), 500) })
  })
  const heard = listen(page)
  await page.goto('/review.html?themes=light&guides=lines&scene=conversation-details-no-background')
  const frame = await waitForScene(page, 'Details, no background list (light)', heard)
  expect(delayed).toBe(true)
  await expect(frame.locator('[aria-label="Conversation facts"]')).toBeVisible()
})

/**
 * Every window the board shows loads the whole app, about 1,450 modules on the dev server. Two at once, on top of the
 * board's own, can pass the number of requests the browser holds, and the window under test then never starts. Only
 * that window is measured here, so a neighbour in view opens on an empty page.
 */
const onlyMeasuredWindow = (page: Page) => page.route(/\/preview\.html\?/, route =>
  new URL(route.request().url()).searchParams.has('frame-no-background') ? route.fallback() : route.fulfill({ contentType: 'text/html', body: '' }))

for (const theme of ['light', 'dark'] as const) {
  test(`review board reports the measured Details frame in ${theme}`, async ({ page }) => {
    test.setTimeout(90_000)
    await page.setViewportSize({ width: 1600, height: 1000 })
    await page.emulateMedia({ colorScheme: theme })
    await page.clock.setFixedTime(WALL_TIME)
    await installFramePreviewFixture(page)
    await onlyMeasuredWindow(page)
    const heard = listen(page)
    await page.goto(`/review.html?themes=${theme}&guides=lines&scene=conversation-details-no-background`)
    const frame = await waitForScene(page, `Details, no background list (${theme})`, heard)
    const scene = page.locator(`[data-scene="conversation-details-no-background"][data-theme="${theme}"]`)
    const measured = async () => frame.locator('body').evaluate(() => {
      const report = (window as any).__hdGuides.current
      return report.reduce((all: number[], one: any) => all.map((n, i) => n + one[['offLine', 'overflow', 'offScale'][i]].length), [0, 0, 0]) as number[]
    })
    const check = async () => {
      await expect.poll(async () => {
        const [lines, overflow, scale] = await measured()
        return scene.getByText(`${lines} off-line · ${overflow} overflow · ${scale} off-scale`, { exact: true }).count()
      }).toBe(1)
    }
    await check()
    const facts = frame.locator('[aria-label="Conversation facts"]')
    await expect(facts).toBeVisible()
    await expect(facts).not.toHaveText('')
    const recordedFacts = (await facts.textContent())!
    await expect(frame.locator('[data-slot="empty-state"]')).toHaveCount(0)
    if (process.env.REVIEW_BOARD_FRAMES) await page.screenshot({ path: path.join(process.env.REVIEW_BOARD_FRAMES, `board-${theme}-as-is.png`), animations: 'disabled' })
    await page.getByRole('radio', { name: 'fixed', exact: true }).click()
    await expect(scene.getByText(/\d+ fixed/)).toBeVisible()
    await expect(facts).toHaveText(recordedFacts)
    await expect(frame.locator('[data-slot="empty-state"]')).toHaveCount(0)
    await check()
    if (process.env.REVIEW_BOARD_FRAMES) await page.screenshot({ path: path.join(process.env.REVIEW_BOARD_FRAMES, `board-${theme}-fixed.png`), animations: 'disabled' })
    await page.getByRole('radio', { name: 'as is', exact: true }).click()
    await expect(scene.getByText(/\d+ fixed/)).toHaveCount(0)
    await expect(facts).toHaveText(recordedFacts)
    await expect(frame.locator('[data-slot="empty-state"]')).toHaveCount(0)
    // Appearance changes leave the scene mounted: the guides must follow the
    // new palette without a pointer move, resize, or remount.
    await frame.locator('body').evaluate(() => {
      const stroke = CanvasRenderingContext2D.prototype.strokeRect
      CanvasRenderingContext2D.prototype.strokeRect = function (...args) {
        ;(window as any).__guideEdge = this.strokeStyle
        stroke.apply(this, args)
      }
      document.body.dataset.hdPalette = 'shadcn'
      document.body.dataset.hdAccent = 'violet'
      document.body.dataset.hdCorners = 'square'
      document.body.dataset.hdInterface = 'studio'
    })
    await expect.poll(async () => frame.locator('body').evaluate(() => {
      const ctx = document.createElement('canvas').getContext('2d')!
      ctx.strokeStyle = getComputedStyle(document.body).getPropertyValue('--hd-accent').trim()
      return (window as any).__guideEdge === ctx.strokeStyle
    })).toBe(true)
    await check()
    if (process.env.REVIEW_BOARD_FRAMES) await page.screenshot({ path: path.join(process.env.REVIEW_BOARD_FRAMES, `board-${theme}-appearance.png`), animations: 'disabled' })
  })
}
