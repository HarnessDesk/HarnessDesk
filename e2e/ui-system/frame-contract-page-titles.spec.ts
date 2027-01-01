import fs from 'node:fs/promises'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { FRAME } from '../../packages/ui/src/design/frame'
import { pageName, settleFrameBar } from './bar-places'
import { openFrame, resolvedPx } from './frame-contract-helpers'
import { expectPageHead } from './frame-page-contract'

test.use({ screenshot: 'off', trace: 'off', video: 'off' })
const scenes = [
  ['settings-account-usage', 'frame-wall=settings&frame-detail=account', 'Alpha'],
  ['teams', 'frame-wall=teams', 'Teams'],
  ['library', 'frame-wall=library', 'Customize'],
  ['agents', 'frame-wall=agents', 'Agents'],
  ['dashboard', 'frame-wall=dashboard', 'Dashboard'],
  ['plugins', 'frame-wall=plugins', 'Customize'],
  ['session', 'frame-wall=conversation', null],
] as const
const record = async (page: Page, name: string) => {
  const directory = process.env.PAGE_TITLE_FRAMES
  if (!directory) return
  await fs.mkdir(directory, { recursive: true })
  await page.screenshot({ path: path.join(directory, `${name}.png`) })
  const bar = page.locator('[data-slot="top-bar"]:visible').locator('..')
  const geometry = await bar.evaluate(node => ({ height: node.getBoundingClientRect().height,
    text: node.textContent, controls: [...node.querySelectorAll('button')].map(button => ({
      name: button.getAttribute('aria-label') ?? button.getAttribute('title') ?? button.textContent,
      x: button.getBoundingClientRect().x, width: button.getBoundingClientRect().width,
    })) }))
  await fs.writeFile(path.join(directory, `${name}.json`), JSON.stringify(geometry, null, 2))
}
for (const theme of ['light', 'dark'] as const) for (const width of [1100, 1800]) {
  for (const [scene, query, title] of scenes) test(`page title ${scene} ${width} ${theme}`, async ({ page }) => {
    await openFrame(page, query, theme, width)
    await record(page, `${scene}-${width}-${theme}`)
    const bar = page.locator('[data-slot="top-bar"]:visible')
    expect((await bar.locator('..').boundingBox())!.height).toBe(FRAME.bar.height)
    if (title === null) {
      await expect(bar.locator('[data-topbar-place-menu]')).toBeVisible()
      await expect(page.locator('[data-page-destination]:visible h1')).toHaveCount(0)
      return
    }
    expect(await bar.locator('[data-topbar-title]').count()).toBe(0)
    const column = page.locator('[data-page-destination]:visible [data-slot="page"]').first()
    await expect(page.locator('[data-page-destination]:visible')).toHaveAccessibleName(/\S/)
    const heading = pageName(page)
    await expect(heading).toHaveText(title)
    // The name over the page's first words, the act on its line, the first block under its head.
    await expectPageHead(column)
    const style = await heading.evaluate(node => { const css = getComputedStyle(node); return [css.fontSize, css.lineHeight, css.fontWeight] })
    const weight = await heading.evaluate(node => getComputedStyle(node).getPropertyValue('--hd-weight-semibold').trim())
    // Settings names itself in the page, in the wordmark's size; the others are named in the bar.
    expect(style).toEqual(scene.startsWith('settings-') ? ['20px', '28px', weight] : ['16px', '24px', weight])
    const gap = await column.evaluate(node => parseFloat(getComputedStyle(node).rowGap))
    expect(gap).toBe(await resolvedPx(page, '--hd-page-stack'))
  })
  test(`long page title keeps its verb ${width} ${theme}`, async ({ page }) => {
    await openFrame(page, 'frame-wall=library', theme, width)
    const bar = page.locator('[data-slot="top-bar"]:visible')
    const title = bar.getByRole('heading', { level: 1 })
    const action = page.getByRole('button', { name: 'Add skill', exact: true })
    const before = (await action.boundingBox())!
    await title.evaluate(node => { node.textContent = 'Library of shared skills and server configurations with a deliberately long page name' })
    // The name gives way first; a bar with no room left then gives search back to the page.
    await page.evaluate(() => window.dispatchEvent(new Event('resize')))
    await settleFrameBar(bar)
    const after = (await action.boundingBox())!, heading = (await title.boundingBox())!, views = (await bar.getByRole('tablist').boundingBox())!
    expect(after.x).toBeCloseTo(before.x, 1)
    expect(after.width).toBeCloseTo(before.width, 1)
    expect(heading.x + heading.width).toBeLessThanOrEqual(views.x)
    expect(views.x + views.width).toBeLessThanOrEqual(after.x)
    expect(await bar.locator('..').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    await expect(page.getByRole('searchbox', { name: 'Search skills', exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await record(page, `library-long-title-${width}-${theme}`)
  })
  for (const [scene, query] of scenes.slice(0, 2)) test(`page title scroll and collapsed rail ${scene} ${width} ${theme}`, async ({ page }) => {
    await openFrame(page, query, theme, width)
    await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Show sidebar', exact: true })).toBeVisible()
    const bar = page.locator('[data-slot="top-bar"]:visible').locator('..')
    await expect.poll(async () => (await bar.boundingBox())!.x).toBe(0)
    const heading = pageName(page)
    await expect(heading).toHaveCount(1)
    const own = scene.startsWith('settings-')
    // The sidebar's controls stand in front now: a name in the bar follows them, and the page keeps its place under it.
    await settleFrameBar(page.locator('[data-slot="top-bar"]:visible'))
    await expectPageHead(page.locator('[data-page-destination]:visible [data-slot="page"]').first())
    const before = await bar.evaluate(node => ({ html: node.innerHTML, box: node.getBoundingClientRect().toJSON() }))
    await record(page, `${scene}-${width}-${theme}-collapsed`)
    if (process.env.PAGE_TITLE_FRAMES) await page.screenshot({ path: path.join(process.env.PAGE_TITLE_FRAMES, `${scene}-${width}-${theme}-bar.png`), clip: { x: 0, y: 0, width, height: FRAME.bar.height } })
    const scroll = page.locator('[data-page-destination]:visible')
    // Use the real scroll owner; a short board needs a shorter viewport to scroll.
    await page.setViewportSize({ width, height: 360 })
    const first = page.locator('[data-page-destination]:visible [data-slot="page"]').first().locator(':scope > *').first()
    const top = (await first.boundingBox())!.y
    await scroll.evaluate(node => { node.scrollTop = node.scrollHeight })
    await expect.poll(async () => (await first.boundingBox())!.y).toBeLessThan(top)
    // What scrolls is the page, with its own head where it has one: the bar stays, exactly as it was.
    if (own) await expect(heading).not.toBeInViewport()
    else await expect(heading).toBeInViewport()
    const after = await bar.evaluate(node => ({ html: node.innerHTML, box: node.getBoundingClientRect().toJSON() }))
    expect(after).toEqual(before)
    await record(page, `${scene}-${width}-${theme}-scrolled`)
  })
}
