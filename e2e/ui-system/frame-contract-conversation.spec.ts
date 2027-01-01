import { expect, test } from '@playwright/test'
import { openBox } from './composer-box'
import { WALL_THEMES } from './frame-wall-destinations'
import { openFrame, expectTrailingChildGaps, expectSubmenuChevrons } from './frame-contract-helpers'
import { FRAME } from '../../packages/ui/src/design/frame'


// Contract runs measure the preview; the final wall owns images and recordings.
test.use({ screenshot: 'off', trace: 'off', video: 'off' })


for (const theme of WALL_THEMES) for (const width of [1440, 720]) {
  test(`Frame transcript overflow stays inside main at ${width} in ${theme}`, async ({ page }) => {
    await openFrame(page, 'frame-wall=conversation&frame-overflow=1', theme, width)
    const main = page.locator('[data-slot="workbench-main"]')
    const longToken = 'x'.repeat(600)
    await expect(main).toContainText(longToken)
    expect(await main.evaluate(node => node.scrollWidth)).toBe(await main.evaluate(node => node.clientWidth))
  })
}

for (const recovery of ['folder', 'worktree'] as const) {
  test(`a missing ${recovery} replaces the composer on its exact edges`, async ({ page }) => {
    for (const width of [1440, 760]) {
      await openFrame(page, 'frame-wall=conversation', 'light', width)
      const dock = page.locator('[data-slot="conversation-dock"]:visible')
      const composer = dock.locator('[data-slot="composer"]')
      await expect(composer).toBeVisible()
      const input = (await composer.boundingBox())!
      await openFrame(page, `frame-wall=conversation&frame-recovery=${recovery}`, 'light', width)
      const card = recovery === 'folder' ? dock.getByRole('status') : dock.locator('[data-slot="decision-notice"]')
      await expect(card).toBeVisible()
      await expect(composer).toHaveCount(0)
      const notice = (await card.boundingBox())!
      expect(notice.x).toBeCloseTo(input.x, 0)
      expect(notice.width).toBeCloseTo(input.width, 0)
      expect(notice.y + notice.height).toBeCloseTo(input.y + input.height, 0)
    }
  })
}

// Frame fix: transcript, composer and right-panel owner findings.
for (const theme of WALL_THEMES) {
  test(`Frame fix 2 project view uses one submenu chevron size and ink in ${theme}`, async ({ page }) => {
    await openFrame(page, 'frame-wall=left-work', theme, 1280)
    await page.getByRole('button', { name: 'How this list is shown', exact: true }).click()
    const menu = page.locator('[role="menu"]:visible').last()
    const submenus = menu.locator('[data-slot="dropdown-menu-sub-trigger"]')
    await expect(submenus).toHaveCount(2)
    await expect(submenus.nth(0)).toContainText('Recency')
    await expect(submenus.nth(1)).toContainText('All')
    await expectSubmenuChevrons(page, menu)
  })

  test(`Frame fix 2 Work in separates a selected value from its check in ${theme}`, async ({ page }) => {
    await openFrame(page, 'frame-wall=draft&frame-work-in=linked', theme, 1280)
    const track = page.locator('[data-composer-track="work-in"]')
    await track.getByRole('button').and(page.getByTitle(/^Starts in/)).click()
    const menu = page.locator('[data-popup-kind]:visible').last()
    const main = menu.locator('[data-menu-row]').filter({ hasText: 'Main checkout' })
    await expect(main.locator('[data-menu-trailing]')).toContainText('main')
    await expect(main.locator('[data-menu-trailing] svg')).toBeVisible()
    await expectTrailingChildGaps(page, menu)
  })

  test(`Work in keeps each attempt and model inside the menu in ${theme}`, async ({ page }) => {
    await openFrame(page, 'frame-wall=draft&frame-work-in=race', theme, 1024)
    const trigger = page.locator('[data-composer-track="work-in"]').getByRole('button').and(page.getByTitle(/^Starts in/))
    await trigger.focus()
    await page.keyboard.press('Enter')
    const menu = page.getByRole('menu').filter({ hasText: 'Continue earlier work' })
    for (const [attempt, model] of [['A', 'Model 1'], ['B', 'Model 2']]) {
      const row = menu.getByRole('menuitemradio', { name: new RegExp(`^Attempt ${attempt} ·`) })
      await expect(row).toHaveCount(1)
      await expect(row).toHaveAttribute('title', /each missing configuration value/)
      await expect(row.locator('[data-menu-badge]')).toHaveText(model)
      const layout = await row.evaluate(node => {
        const label = node.querySelector('[data-menu-label] > :not([data-menu-badge])')!
        const badge = node.querySelector('[data-menu-badge]')!
        const bounds = node.getBoundingClientRect()
        const labelBox = label.getBoundingClientRect()
        const badgeBox = badge.getBoundingClientRect()
        const style = getComputedStyle(label)
        return {
          ellipsis: style.textOverflow,
          direction: style.direction,
          clipped: label.clientWidth > 0 && label.scrollWidth > label.clientWidth,
          sameLine: labelBox.right < badgeBox.left && Math.abs(labelBox.y - badgeBox.y) < badgeBox.height / 2,
          inset: bounds.right - badgeBox.right,
        }
      })
      expect(layout).toMatchObject({ ellipsis: 'ellipsis', direction: 'ltr', clipped: true, sameLine: true })
      expect(layout.inset).toBeGreaterThan(0)
    }
  })

  test(`Frame composer keeps short control values whole at 1280 in ${theme}`, async ({ page }) => {
    await openFrame(page, 'frame-wall=draft&frame-composer-labels=1', theme, 1280)
    // Keep the full-value contract's original main width beside the standing sidebar.
    const rail = page.getByRole('button', { name: 'Toggle rail', exact: true })
    if (await rail.getAttribute('aria-expanded') === 'true') await rail.click()
    await expect.poll(async () => (await page.locator('[data-frame-region="main"]').boundingBox())!.width).toBe(1280 - FRAME.sidebar.width)
    const tools = page.locator('[data-slot="composer-tools"]:visible').last()
    for (const [trackName, value] of [['permissions', 'Workspace'], ['mode', 'Default']] as const) {
      const track = tools.locator(`[data-composer-track="${trackName}"]`)
      const trigger = track.getByRole('button')
      if (trackName === 'mode') {
        // A chosen draft Mode keeps its whole label while the toolbar has room.
        await expect(track).not.toHaveAttribute('data-folded')
        await expect(trigger).toHaveAccessibleName('Collaboration mode: Default')
        await expect(trigger).toHaveAttribute('title', 'Collaboration mode: Default')
        await expect(trigger.locator('svg').first()).toBeVisible()
        const label = trigger.locator('[data-slot="text"][data-role="row"]')
        await expect(label).toHaveText(value)
        const dimensions = await label.evaluate(node => ({ width: node.clientWidth, scroll: node.scrollWidth }))
        expect(dimensions.scroll, 'mode label should fit without ellipsis').toBeLessThanOrEqual(dimensions.width)
      } else {
        await expect(trigger).toContainText(value)
        const label = trigger.locator('[data-slot="text"][data-role="row"]')
        const dimensions = await label.evaluate(node => ({ width: node.clientWidth, scroll: node.scrollWidth }))
        expect(dimensions.scroll, `${trackName} label should fit without ellipsis`).toBeLessThanOrEqual(dimensions.width)
      }
    }
    await openFrame(page, 'frame-wall=conversation&frame-composer-values=1', theme, 1280)
    if (await rail.getAttribute('aria-expanded') === 'true') await rail.click()
    await expect.poll(async () => (await page.locator('[data-frame-region="main"]').boundingBox())!.width).toBe(1280 - FRAME.sidebar.width)
    await openBox(page)
    const mode = page.locator('[data-composer-track="mode"]:visible').last()
    await expect(mode).toContainText('Default')
    const label = mode.locator('[data-slot="composer-fact"] > [data-slot="text"]:not(.sr-only)')
    const dimensions = await label.evaluate(node => ({ width: node.clientWidth, scroll: node.scrollWidth }))
    expect(dimensions.scroll, 'a live Mode retains its whole selected value').toBeLessThanOrEqual(dimensions.width)
  })

  test(`Frame empty conversation state centers its heading and sentence in ${theme}`, async ({ page }) => {
    await openFrame(page, 'frame-wall=draft', theme)
    const empty = page.locator('[data-slot="conversation-empty-state"]:visible').first()
    const centers = await empty.evaluate(node => {
      const read = (selector: string) => {
        const target = node.querySelector(selector)!
        const range = document.createRange(); range.selectNodeContents(target)
        const box = range.getBoundingClientRect()
        return box.left + box.width / 2
      }
      return { heading: read('[data-role="page"]'), sentence: read('[data-role="prose"]') }
    })
    expect(Math.abs(centers.heading - centers.sentence)).toBeLessThanOrEqual(1)
    expect(await empty.locator('[data-role="prose"]').evaluate(node => getComputedStyle(node).textAlign)).toBe('center')
  })

  test(`Frame message actions rest hidden and appear on message hover or focus in ${theme}`, async ({ page }) => {
    await openFrame(page, 'frame-wall=conversation&frame-conversation-actions=1', theme)
    const userMessage = page.locator('[data-part="prompt"] [data-slot="message"]').first()
    const userActions = page.locator('[data-message-actions="user"]').first()
    const answerMessage = page.locator('[data-part="answer"] [data-slot="message"]').first()
    const answerActions = page.locator('[data-message-actions="assistant"]').last()
    await expect(userActions).toHaveCSS('opacity', '0')
    await expect(answerActions).toHaveCSS('opacity', '0')
    const userBox = (await userMessage.boundingBox())!
    await page.mouse.move(userBox.x + userBox.width / 2, userBox.y + userBox.height / 2)
    await expect(userActions).toHaveCSS('opacity', '1')
    const answerButton = answerActions.getByRole('button').first()
    await answerButton.focus()
    await expect(answerActions).toHaveCSS('opacity', '1')
    const answerBox = (await answerMessage.boundingBox())!
    await page.mouse.move(answerBox.x + answerBox.width / 2, answerBox.y + answerBox.height / 2)
    await expect(answerActions).toHaveCSS('opacity', '1')
  })

  {

    for (const [item0, width] of ([1100, 720]).entries()) test(`Frame rail keeps its standing or sheet geometry and leaves main available in ${theme} [item ${[item0].join('-')}]`, async ({ page }) => {

      await openFrame(page, 'frame-wall=conversation', theme, width)
      const top = page.locator('[data-slot="top-bar"]:visible')
      const toggle = top.getByRole('button', { name: 'Toggle rail', exact: true })
      if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
      const main = page.locator('[data-frame-region="main"]')
      const panel = page.locator('[data-frame-region="rail"]:visible')
      await expect(panel).toBeVisible()
      await expect(main).toBeVisible()
      await expect(main).not.toHaveAttribute('inert')
      const box = (await panel.boundingBox())!, mainBox = (await main.boundingBox())!
      if (await page.locator('[data-slot="fixed-shell"]').getAttribute('data-rail-stacked') === 'true') {
        // A narrow window keeps the conversation's width: Details takes the room below it.
        expect(width).toBeLessThan(FRAME.fold.railFloats)
        expect(box.width).toBe(width)
        expect(mainBox.width).toBe(width)
        expect(box.y).toBeGreaterThanOrEqual(mainBox.y + mainBox.height)
        expect(box.y + box.height).toBe(900)
        return
      }
      expect(box.width).toBe(FRAME.infoCard.width)
      if (await page.locator('[data-slot="fixed-shell"]').getAttribute('data-rail-floats') === 'true') {
        expect(box.x + box.width).toBe(width - FRAME.rail.inset)
        expect(box.y).toBe(FRAME.bar.height + FRAME.rail.inset)
        // Floating cards fit their contents and stop above the live composer.
        const limit = await panel.evaluate((node, inset) => {
          const main = node.closest('[data-slot="fixed-shell"]')!.querySelector('[data-frame-region="main"]')!.getBoundingClientRect()
          const clearance = Number.parseFloat(getComputedStyle(node).getPropertyValue('--hd-composer-clearance')) || 0
          return main.bottom - Math.max(clearance, inset)
        }, FRAME.rail.inset)
        expect(box.y + box.height).toBeLessThanOrEqual(limit)
        expect(box.height).toBeGreaterThan(0)
        const firstFold = panel.locator('[data-slot="tool-section-fold"]').first()
        await expect(firstFold).toHaveAttribute('aria-expanded', 'true')
        await firstFold.click()
        await expect.poll(async () => (await panel.boundingBox())!.height).toBeLessThan(box.height)
      } else {
        expect(mainBox.x + mainBox.width).toBe(box.x)
        expect(box.y).toBe(FRAME.bar.height)
        expect(box.y + box.height).toBe(900)
      }


    })
  }

  test(`Frame draft Details show only recorded facts in ${theme}`, async ({ page }) => {
    await openFrame(page, 'frame-wall=draft', theme)
    const toggle = page.getByRole('button', { name: 'Toggle rail', exact: true })
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
    const panel = page.locator('[data-frame-region="rail"] [data-slot="tool-body"]:visible')
    await expect(panel.locator('[aria-label="Conversation facts"]')).toBeVisible()
    await expect(panel).not.toContainText('reported for this draft')
    await expect(panel.getByText('No plan yet.', { exact: true })).toHaveCount(0)
    await expect(panel.locator('[aria-label="Plan"]')).toHaveCount(0)
    // Before any usage is known the card head says nothing about context and
    // no Context row stands in for it.
    await expect(panel.getByText('No usage yet', { exact: true })).toHaveCount(0)
    await expect(panel.locator('[aria-label="Conversation facts"] dt').filter({ hasText: /^Context$/ })).toHaveCount(0)
    await expect(panel.getByRole('region', { name: 'Starts in', exact: true }).locator('[data-slot="tool-section-value"]')).toHaveCount(0)
  })

  {

    for (const [item0, tool] of (['changes', 'agents', 'activity', 'trajectory'] as const).entries()) test(`Frame empty right panel tools have no rest-state footer facts in ${theme} [item ${[item0].join('-')}]`, async ({ page }) => {

      await openFrame(page, `frame-wall=conversation&frame-tool=${tool}`, theme)
      const footer = page.locator('[data-slot="tool-footer"]:visible, [data-slot="content-footer"]:visible')
      const footerText = (await footer.allTextContents()).join(' ')
      expect(footerText).not.toMatch(/0 started|0 files(?:\s*·\s*against main)?|0 events|0 sessions|0m measured/i)

      await openFrame(page, 'frame-wall=conversation', theme)
      const top = page.locator('[data-slot="top-bar"]:visible')
      await top.getByRole('button', { name: 'Browser', exact: true }).click()
      const browserFooter = page.locator('[data-slot="tool-footer"]:visible, [data-slot="content-footer"]:visible')
      const browserFooterText = (await browserFooter.allTextContents()).join(' ')
      expect(browserFooterText).not.toMatch(/Idle|Never your own browser profile/i)
    })
  }

  test(`Frame Usage is named once in its empty popover in ${theme}`, async ({ page }) => {
    await openFrame(page, 'frame-wall=draft', theme)
    const tools = page.locator('[data-slot="composer-tools"]:visible').last()
    const usage = tools.getByRole('button', { name: 'Usage', exact: true })
    await expect(usage).toHaveAccessibleName('Usage')
    await expect(usage).toHaveAttribute('title', 'Usage')
    await expect(usage).toHaveText('')
    await expect(tools.locator('[data-composer-track="context"]')).toHaveAttribute('data-folded', 'true')
    await expect(usage.locator('[data-slot="progress"]')).toHaveAttribute('data-unknown', '')
    await usage.click()
    const card = page.locator('[data-popup-kind="info-card"]:visible').last()
    await expect(card.getByText('Usage', { exact: true })).toHaveCount(1)
    await expect(card.getByText('No usage yet', { exact: true })).toHaveCount(1)
  })
}
