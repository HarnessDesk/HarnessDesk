import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.goto('/preview.html?header-status')
})

for (const dismiss of ['row', 'outside'] as const) {
  test(`pointer ${dismiss} dismissal leaves returned header focus quiet`, async ({ page }) => {
    const trigger = page.locator('header button[aria-label*=" — "]').first()
    await trigger.click()
    const menu = page.getByRole('menu')
    await expect(menu).toBeVisible()
    if (dismiss === 'row') await menu.getByRole('menuitem').first().click()
    else await page.locator('h2').click()
    await expect(menu).toHaveCount(0)
    await expect(trigger).toBeFocused()
    await expect(page.locator('[data-slot="hover-card-content"]')).toHaveCount(0)
  })
}

test('keyboard focus and menu Escape still open the labelled card', async ({ page }) => {
  const group = page.locator('header [role="group"][aria-label="Conversation status"]')
  // The page can finish loading before the scene is drawn, and a Tab pressed then goes nowhere.
  await expect(group).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(group).toBeFocused()
  await expect(page.locator('[data-slot="hover-card-content"]')).toBeVisible()
  const trigger = page.locator('header button[aria-label*=" — "]').first()
  await page.keyboard.press('Tab')
  await expect(trigger).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menu')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await expect(page.locator('[data-slot="hover-card-content"]')).toBeVisible()
})

test('the review scenes reopen the rail and open the folder actions menu', async ({ page }) => {
  const source = readFileSync('script/shots/shoot.mjs', 'utf8')
  const helper = source.match(/const openGitMenu = async \(\) => \{([\s\S]*?)\n  \}/)?.[1]
  expect(helper).toBeDefined()
  const selectors = [...helper!.matchAll(/press\(\{ selector: '([^']+)'/g)].map(match => match[1]!)
  expect(selectors).toHaveLength(2)
  const visibility = helper!.match(/const shown = await cdp\.json\(`([^`]+)`\)/)?.[1]
  expect(visibility).toBeDefined()
  const railShown = () => page.evaluate(expression => Boolean(window.eval(expression)), visibility!)
  await page.goto('/preview.html?frame-wall=conversation')
  const railToggle = page.locator(selectors[0]!)
  await expect(railToggle).toHaveAttribute('aria-pressed', 'true')
  expect(await railShown()).toBe(true)
  await railToggle.click()
  await expect(railToggle).toHaveAttribute('aria-pressed', 'false')
  expect(await railShown()).toBe(false)
  await railToggle.click()
  await expect(railToggle).toHaveAttribute('aria-pressed', 'true')
  expect(await railShown()).toBe(true)
  const branch = page.locator('[aria-label="Workspace facts"] [data-slot="summary-item"]')
    .filter({ has: page.locator('dt', { hasText: /^Branch$/ }) })
  // A branch is said whole and wraps; its start and its end matter equally.
  await expect(branch.locator('[data-slot="summary-value"]')).toHaveText('main')
  await expect(branch.locator('[data-slot="middle-truncate"]')).toHaveCount(0)
  const trigger = page.locator(selectors[1]!)
  await expect(trigger).toHaveAccessibleName('Folder actions')
  await trigger.click()
  await expect(page.getByRole('menu').getByRole('menuitem', { name: /^Changes/ })).toBeVisible()
})

test('a reduced-motion narrow header keeps running distinct from idle', async ({ page }) => {
  await page.setViewportSize({ width: 460, height: 900 })
  const bar = page.locator('[data-frame-id="header-status-conversation"] header')
  const dot = bar.locator('[data-slot="header-status-reading"]').filter({ has: page.locator('[data-slot="dot"]') }).first().locator('[data-slot="dot"]')
  const idle = await dot.evaluate((node) => getComputedStyle(node).borderRadius)
  await page.goto('/preview.html?header-status&running')
  await expect(dot).toHaveAttribute('data-pulse', '')
  expect(await dot.evaluate((node) => getComputedStyle(node).animationName)).toBe('none')
  expect(await dot.evaluate((node) => getComputedStyle(node).borderRadius)).not.toBe(idle)
})

test('a phone header keeps room for slightly wider text metrics', async ({ page }) => {
  await page.setViewportSize({ width: 340, height: 800 })
  await page.evaluate(async () => { await document.fonts.ready })
  const bar = page.locator('[data-frame-id="header-status-conversation"] header')
  // CI's text metrics used five more pixels than this Mac. Keep that margin.
  await bar.getByRole('group', { name: 'Conversation status', exact: true }).evaluate((node) => { (node as HTMLElement).style.paddingRight = '5px' })
  expect(await bar.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0)
  const promoted = bar.locator('button:has([data-plan-popup="promoted"])')
  await expect(promoted).toHaveCount(2)
  await expect(promoted.nth(0)).toBeHidden()
  await expect(promoted.nth(1)).toBeHidden()
  await expect(bar.locator('button:has([data-plan-popup="anchor"])')).toBeVisible()
  const roster = bar.locator('button:has([data-plan-popup="rest"])')
  await expect(roster).toBeVisible()
  await roster.click()
  await expect(page.getByRole('menuitem', { name: /Beta/ }).first()).toBeVisible()
  await expect(page.getByRole('menuitem', { name: /Gamma/ }).first()).toBeVisible()
})

test('a phone header keeps the same margin with wider font metrics', async ({ page }) => {
  await page.setViewportSize({ width: 340, height: 800 })
  await page.evaluate(() => document.fonts.ready)
  await page.locator('body').evaluate(node => (node as HTMLElement).style.setProperty('--hd-font-family', 'monospace'))
  const bar = page.locator('[data-frame-id="header-status-conversation"] header')
  await bar.getByRole('group', { name: 'Conversation status', exact: true }).evaluate(node => {
    const group = node as HTMLElement
    group.style.paddingRight = '5px'
  })
  expect(await bar.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0)
})

test('every grouped header Tab stop has an unclipped focus ring', async ({ page }) => {
  const group = page.locator('header [role="group"][aria-label="Conversation status"]')
  const stops = 1 + await group.locator('button').count()
  expect(stops).toBe(6)
  for (let index = 0; index < stops; index++) {
    await page.keyboard.press('Tab')
    const clipped = await group.evaluate((node) => {
      const target = document.activeElement as HTMLElement
      if (!node.contains(target)) throw new Error('Tab left the status group')
      const style = getComputedStyle(target)
      const outset = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset)
      if (style.outlineStyle === 'none' || outset < 4) throw new Error('No full focus ring')
      const ring = target.getBoundingClientRect()
      const cuts: string[] = []
      for (let ancestor = target.parentElement; ancestor; ancestor = ancestor.parentElement) {
        const css = getComputedStyle(ancestor)
        const box = ancestor.getBoundingClientRect()
        if (/hidden|clip|auto|scroll/.test(css.overflowX) && (ring.left - outset < box.left || ring.right + outset > box.right)) cuts.push(`${ancestor.dataset['slot']}: horizontal`)
        if (/hidden|clip|auto|scroll/.test(css.overflowY) && (ring.top - outset < box.top || ring.bottom + outset > box.bottom)) cuts.push(`${ancestor.dataset['slot']}: vertical`)
      }
      return cuts
    })
    expect(clipped).toEqual([])
  }
})

test('a keyboard-opened plan menu stays above a closed status card', async ({ page }) => {
  await page.clock.install()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  // Observe through Base UI's 420ms delayed focus-open, not just the close on click.
  await page.clock.runFor(650)
  await expect(page.locator('[data-slot="hover-card-content"]')).toHaveCount(0)
})

test('a pointer-opened menu returns quietly after Escape', async ({ page }) => {
  await page.clock.install()
  const trigger = page.locator('header button[aria-label*=" — "]').first()
  await trigger.click()
  await expect(page.getByRole('menu')).toBeVisible()
  // Test returned focus with the pointer away, without a pending trigger hover.
  await page.mouse.move(0, 0)
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await page.clock.runFor(650)
  await expect(page.locator('[data-slot="hover-card-content"]')).toHaveCount(0)
})

test('a folded group never adds a second native tooltip', async ({ page }) => {
  await page.setViewportSize({ width: 460, height: 900 })
  const group = page.locator('header [role="group"][aria-label="Conversation status"]')
  await group.hover()
  await expect(page.locator('[data-slot="hover-card-content"]')).toBeVisible()
  await expect(group.locator('[title]')).toHaveCount(0)
})
